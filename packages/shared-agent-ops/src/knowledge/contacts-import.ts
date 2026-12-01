// packages/shared-agent-ops/src/knowledge/contacts-import.ts
//
// Parsers for contact exports: phone vCards (.vcf, iPhone/Android/iCloud/Google), LinkedIn's
// Connections.csv, and Google Contacts CSV. These are structured file formats; the regex here
// parses syntax, never meaning. planContactImport turns parsed contacts into one
// KnowledgeWriteBatch for KnowledgeStore.record.

import {
	collapseWhitespace,
	linkedinKey,
	normalizeEmail,
	normalizePhone,
	normalizeUrl
} from './normalize';
import { sha256 } from 'js-sha256';
import { socialProfileKey } from './social-profiles';
import type { KnowledgeWriteBatch, KnowledgeWriteEntity, KnowledgeWriteFact } from './types';

export type ContactFileFormat = 'vcard' | 'linkedin_csv' | 'google_csv' | 'instagram_zip';

const CONTACT_FILE_FORMATS: readonly ContactFileFormat[] = [
	'vcard',
	'linkedin_csv',
	'google_csv',
	'instagram_zip'
];

export interface ImportedContactValue {
	value: string;
	label?: string;
}

export interface ImportedContact {
	name: string;
	sourceId?: string;
	givenName?: string;
	familyName?: string;
	nickname?: string;
	org?: string;
	title?: string;
	emails: ImportedContactValue[];
	phones: ImportedContactValue[];
	urls: ImportedContactValue[];
	addresses: ImportedContactValue[];
	linkedinUrl?: string;
	birthday?: string;
	note?: string;
	/** ISO date the connection was made (LinkedIn "Connected On"). */
	connectedOn?: string;
	/** A business card (dentist, bank, restaurant): saved as an organization, not a person. */
	isCompany?: boolean;
	/** From an Instagram export: their username, and how you know them there. */
	instagram?: { handle?: string; mutual: boolean; dm: boolean };
}

export interface ParsedContactFile {
	/** Local preview only: select the owner of tied Instagram threads before naming DM contacts. */
	ownerCandidates?: string[];
	format: ContactFileFormat;
	contacts: ImportedContact[];
	skipped: number;
}

export const MAX_IMPORT_CONTACTS = 10_000;

export const CONTACT_FORMAT_LABELS: Record<ContactFileFormat, string> = {
	vcard: 'Phone contacts (vCard)',
	linkedin_csv: 'LinkedIn connections',
	google_csv: 'Google Contacts',
	instagram_zip: 'Instagram'
};

export interface ContactFileSummary {
	format: ContactFileFormat;
	format_label: string;
	contacts: number;
	skipped: number;
	with_email: number;
	with_phone: number;
	with_company: number;
	/** Business cards in the file: these become organizations. */
	companies: number;
	capped: boolean;
	sample: Array<{ name: string; detail: string | null }>;
}

/** What a parsed file holds: the import preview, computed where the file was parsed. */
export function summarizeContactFile(parsed: ParsedContactFile): ContactFileSummary {
	return {
		format: parsed.format,
		format_label: CONTACT_FORMAT_LABELS[parsed.format],
		contacts: parsed.contacts.length,
		skipped: parsed.skipped,
		with_email: parsed.contacts.filter((c) => c.emails.length).length,
		with_phone: parsed.contacts.filter((c) => c.phones.length).length,
		with_company: parsed.contacts.filter((c) => c.org && !c.isCompany).length,
		companies: parsed.contacts.filter((c) => c.isCompany).length,
		capped: parsed.format !== 'linkedin_csv' && parsed.contacts.length >= MAX_IMPORT_CONTACTS,
		sample: parsed.contacts.slice(0, 5).map((c) => ({
			name: c.name,
			detail:
				c.title && c.org
					? `${c.title} at ${c.org}`
					: (c.org ?? c.title ?? c.emails[0]?.value ?? null)
		}))
	};
}

/**
 * Contacts parsed in the browser and sent as JSON, checked back into shape. Anything malformed
 * is dropped; values are capped like the parsers cap them. Returns null when the payload is not
 * a contact list at all.
 */
export function readParsedContactPayload(value: unknown): ParsedContactFile | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const raw = value as Record<string, unknown>;
	const format = raw.format;
	if (!CONTACT_FILE_FORMATS.includes(format as ContactFileFormat)) return null;
	const fileFormat = format as ContactFileFormat;
	if (!Array.isArray(raw.contacts)) return null;
	const text = (v: unknown, max = 500): string | undefined =>
		typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
	const values = (v: unknown): ImportedContactValue[] =>
		(Array.isArray(v) ? v : []).slice(0, 20).flatMap((item) => {
			const entry = item as Record<string, unknown> | null;
			const value = text(entry?.value);
			if (!value) return [];
			const label = text(entry?.label, 60);
			return [label ? { value, label } : { value }];
		});
	const contacts: ImportedContact[] = [];
	for (const item of fileFormat === 'linkedin_csv'
		? raw.contacts
		: raw.contacts.slice(0, MAX_IMPORT_CONTACTS)) {
		if (!item || typeof item !== 'object') continue;
		const c = item as Record<string, unknown>;
		const name = text(c.name, 300);
		if (!name) continue;
		const contact: ImportedContact = {
			name,
			emails: values(c.emails),
			phones: values(c.phones),
			urls: values(c.urls),
			addresses: values(c.addresses)
		};
		for (const key of [
			'sourceId',
			'givenName',
			'familyName',
			'nickname',
			'org',
			'title',
			'linkedinUrl',
			'birthday',
			'connectedOn'
		] as const) {
			const v = text(c[key], 300);
			if (v) contact[key] = v;
		}
		const note = text(c.note, 4000);
		if (note) contact.note = note;
		if (c.isCompany === true) contact.isCompany = true;
		if (fileFormat === 'instagram_zip' && c.instagram && typeof c.instagram === 'object') {
			const ig = c.instagram as Record<string, unknown>;
			const handle =
				typeof ig.handle === 'string' && /^[a-z0-9._]{1,30}$/.test(ig.handle)
					? ig.handle
					: undefined;
			contact.instagram = {
				...(handle ? { handle } : {}),
				mutual: ig.mutual === true,
				dm: ig.dm === true
			};
		}
		contacts.push(contact);
	}
	const skipped =
		typeof raw.skipped === 'number' && raw.skipped >= 0 ? Math.floor(raw.skipped) : 0;
	return { format: fileFormat, contacts, skipped };
}

export function detectContactFileFormat(fileName: string, text: string): ContactFileFormat | null {
	const head = text.slice(0, 4000);
	if (/BEGIN:VCARD/i.test(head) || /\.vcf$/i.test(fileName)) return 'vcard';
	const lines = head
		.split(/\r?\n/)
		.slice(0, 12)
		.map((line) => line.toLowerCase());
	if (lines.some((line) => line.startsWith('first name,last name,url,'))) return 'linkedin_csv';
	if (lines.some((line) => line.includes('connected on') && line.includes('first name'))) {
		return 'linkedin_csv';
	}
	if (
		lines.some(
			(line) =>
				(line.includes('e-mail 1 - value') || line.includes('phone 1 - value')) &&
				line.includes('name')
		)
	) {
		return 'google_csv';
	}
	return null;
}

export function parseContactFile(fileName: string, text: string): ParsedContactFile | null {
	const clean = text.replace(/^﻿/, '');
	const format = detectContactFileFormat(fileName, clean);
	if (!format) return null;
	const parsed =
		format === 'vcard'
			? parseVCards(clean)
			: format === 'linkedin_csv'
				? parseLinkedInConnections(clean)
				: parseGoogleContactsCsv(clean);
	return { format, ...parsed };
}

// ---------------------------------------------------------------------------
// vCard

interface VCardLine {
	group: string | null;
	name: string;
	params: Record<string, string[]>;
	value: string;
}

function unfoldVCard(text: string): string[] {
	const lines = text
		.replace(/\r\n/g, '\n')
		.replace(/\r/g, '\n')
		.replace(/\n[ \t]/g, '')
		.split('\n');
	// vCard 2.1 quoted-printable values continue onto the next line after a trailing "=".
	const out: string[] = [];
	for (const line of lines) {
		const last = out[out.length - 1];
		if (
			last !== undefined &&
			last.endsWith('=') &&
			/ENCODING=QUOTED-PRINTABLE/i.test(last.slice(0, last.indexOf(':') + 1 || undefined))
		) {
			out[out.length - 1] = last + '\n' + line;
		} else {
			out.push(line);
		}
	}
	return out;
}

function decodeQuotedPrintable(value: string): string {
	const bytes: number[] = [];
	const soft = value.replace(/=\n/g, '');
	for (let i = 0; i < soft.length; i++) {
		const ch = soft[i]!;
		if (ch === '=' && /^[0-9A-Fa-f]{2}$/.test(soft.slice(i + 1, i + 3))) {
			bytes.push(parseInt(soft.slice(i + 1, i + 3), 16));
			i += 2;
		} else {
			bytes.push(...new TextEncoder().encode(ch));
		}
	}
	return new TextDecoder().decode(new Uint8Array(bytes));
}

function unescapeVCardText(value: string): string {
	return value.replace(/\\([\\,;nN])/g, (_, ch: string) =>
		ch === 'n' || ch === 'N' ? '\n' : ch
	);
}

/** Split on separators not escaped with a backslash. */
function splitVCardComponents(value: string, separator: ';' | ','): string[] {
	const parts: string[] = [];
	let current = '';
	for (let i = 0; i < value.length; i++) {
		const ch = value[i]!;
		if (ch === '\\' && i + 1 < value.length) {
			current += ch + value[i + 1];
			i++;
		} else if (ch === separator) {
			parts.push(current);
			current = '';
		} else {
			current += ch;
		}
	}
	parts.push(current);
	return parts.map(unescapeVCardText);
}

function parseVCardLine(line: string): VCardLine | null {
	// The property part ends at the first colon outside a quoted parameter value.
	let inQuote = false;
	let colon = -1;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (ch === '"') inQuote = !inQuote;
		else if (ch === ':' && !inQuote) {
			colon = i;
			break;
		}
	}
	if (colon <= 0) return null;
	const head = line.slice(0, colon);
	let value = line.slice(colon + 1);
	const [nameWithGroup, ...rawParams] = head.split(';');
	if (!nameWithGroup) return null;
	const dot = nameWithGroup.indexOf('.');
	const group = dot > 0 ? nameWithGroup.slice(0, dot).toLowerCase() : null;
	const name = (dot > 0 ? nameWithGroup.slice(dot + 1) : nameWithGroup).toUpperCase();
	const params: Record<string, string[]> = {};
	for (const raw of rawParams) {
		const eq = raw.indexOf('=');
		const key = (eq > 0 ? raw.slice(0, eq) : 'TYPE').toUpperCase();
		const values = (eq > 0 ? raw.slice(eq + 1) : raw)
			.replace(/^"|"$/g, '')
			.split(',')
			.map((v) => v.trim().toLowerCase())
			.filter(Boolean);
		params[key] = [...(params[key] ?? []), ...values];
	}
	if ((params.ENCODING ?? []).includes('quoted-printable')) value = decodeQuotedPrintable(value);
	return { group, name, params, value };
}

const IGNORED_TYPE_LABELS = new Set(['pref', 'voice', 'internet', 'x400', 'msg', 'text']);

function typeLabel(line: VCardLine, groupLabels: Map<string, string>): string | undefined {
	if (line.group && groupLabels.has(line.group)) return groupLabels.get(line.group);
	const types = (line.params.TYPE ?? []).filter((t) => !IGNORED_TYPE_LABELS.has(t));
	return types[0];
}

function cleanAppleLabel(value: string): string {
	// Apple writes custom labels as _$!<Mobile>!$_ for built-in ones.
	return value.replace(/^_\$!<(.+)>!\$_$/, '$1').toLowerCase();
}

function parseVCardBirthday(value: string): string | undefined {
	const v = value.trim();
	// Apple uses 1604 as the year when none was given.
	if (/^1604-?\d{2}-?\d{2}/.test(v))
		return `--${v.replace(/-/g, '').slice(4, 6)}-${v.replace(/-/g, '').slice(6, 8)}`;
	if (/^\d{8}$/.test(v)) return `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`;
	if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
	if (/^--\d{2}-?\d{2}$/.test(v)) return v.replace(/^--(\d{2})-?(\d{2})$/, '--$1-$2');
	return undefined;
}

export function parseVCards(text: string): { contacts: ImportedContact[]; skipped: number } {
	const lines = unfoldVCard(text);
	const contacts: ImportedContact[] = [];
	let skipped = 0;
	let card: VCardLine[] | null = null;

	for (const rawLine of lines) {
		const line = rawLine.trimEnd();
		if (/^BEGIN:VCARD$/i.test(line)) {
			card = [];
			continue;
		}
		if (/^END:VCARD$/i.test(line)) {
			if (card) {
				const contact = vcardToContact(card);
				if (contact) contacts.push(contact);
				else skipped++;
			}
			card = null;
			if (contacts.length >= MAX_IMPORT_CONTACTS) break;
			continue;
		}
		if (card && line) {
			const parsed = parseVCardLine(line);
			if (parsed) card.push(parsed);
		}
	}
	return { contacts, skipped };
}

function vcardToContact(lines: VCardLine[]): ImportedContact | null {
	const groupLabels = new Map<string, string>();
	for (const line of lines) {
		if (line.name === 'X-ABLABEL' && line.group) {
			groupLabels.set(line.group, cleanAppleLabel(unescapeVCardText(line.value)));
		}
	}

	const contact: ImportedContact = { name: '', emails: [], phones: [], urls: [], addresses: [] };
	let fn = '';
	let structured: string[] = [];
	let showAsCompany = false;
	const notes: string[] = [];

	for (const line of lines) {
		const label = typeLabel(line, groupLabels);
		switch (line.name) {
			case 'UID':
				contact.sourceId = unescapeVCardText(line.value).trim().slice(0, 300);
				break;
			case 'FN':
				fn = collapseWhitespace(unescapeVCardText(line.value));
				break;
			case 'N':
				structured = splitVCardComponents(line.value, ';').map((part) =>
					collapseWhitespace(part)
				);
				break;
			case 'NICKNAME': {
				const nick = collapseWhitespace(unescapeVCardText(line.value));
				if (nick) contact.nickname = nick;
				break;
			}
			case 'ORG': {
				const org = splitVCardComponents(line.value, ';')
					.map((part) => collapseWhitespace(part))
					.filter(Boolean)[0];
				if (org) contact.org = org;
				break;
			}
			case 'TITLE': {
				const title = collapseWhitespace(unescapeVCardText(line.value));
				if (title) contact.title = title;
				break;
			}
			case 'TEL': {
				const value = collapseWhitespace(unescapeVCardText(line.value));
				if (value) contact.phones.push({ value, ...(label ? { label } : {}) });
				break;
			}
			case 'EMAIL': {
				const value = collapseWhitespace(unescapeVCardText(line.value));
				if (value) contact.emails.push({ value, ...(label ? { label } : {}) });
				break;
			}
			case 'URL': {
				const value = collapseWhitespace(unescapeVCardText(line.value));
				if (value) contact.urls.push({ value, ...(label ? { label } : {}) });
				break;
			}
			case 'X-SOCIALPROFILE': {
				const value = collapseWhitespace(unescapeVCardText(line.value));
				const platform = (line.params.TYPE ?? [])[0];
				if (value) contact.urls.push({ value, ...(platform ? { label: platform } : {}) });
				break;
			}
			case 'ADR': {
				const parts = splitVCardComponents(line.value, ';')
					.map((part) => collapseWhitespace(part))
					.filter(Boolean);
				if (parts.length)
					contact.addresses.push({
						value: parts.join(', '),
						...(label ? { label } : {})
					});
				break;
			}
			case 'BDAY': {
				const birthday = parseVCardBirthday(line.value);
				if (birthday) contact.birthday = birthday;
				break;
			}
			case 'NOTE': {
				const note = unescapeVCardText(line.value).trim();
				if (note) notes.push(note);
				break;
			}
			// Apple marks a business card ("Show as company") with this property.
			case 'X-ABSHOWAS':
				showAsCompany = line.value.trim().toUpperCase() === 'COMPANY';
				break;
		}
	}

	const [family = '', given = '', middle = '', prefix = '', suffix = ''] = structured;
	if (given) contact.givenName = given;
	if (family) contact.familyName = family;
	const structuredName = collapseWhitespace([prefix, given, middle, family, suffix].join(' '));
	contact.name =
		fn || structuredName || contact.nickname || contact.org || contact.emails[0]?.value || '';
	if (notes.length) contact.note = notes.join('\n\n').slice(0, 4000);
	// A card with a company and no person's name (other phones don't write Apple's marker).
	const nameless = !given && !family && !contact.nickname;
	if (contact.org && (showAsCompany || (nameless && (!fn || sameText(fn, contact.org))))) {
		contact.isCompany = true;
		contact.name = contact.org;
		delete contact.title;
	}

	for (const url of contact.urls) {
		if (/linkedin\.com\/(in|pub)\//i.test(url.value)) {
			contact.linkedinUrl = url.value;
			break;
		}
	}

	const hasDetail =
		contact.emails.length > 0 ||
		contact.phones.length > 0 ||
		contact.urls.length > 0 ||
		contact.org;
	if (!contact.name || (!hasDetail && !contact.name)) return null;
	return contact;
}

function sameText(a: string, b: string): boolean {
	return collapseWhitespace(a).toLowerCase() === collapseWhitespace(b).toLowerCase();
}

// ---------------------------------------------------------------------------
// CSV

/** RFC 4180 CSV: quoted fields may contain commas, quotes ("") and newlines. */
export function parseCsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = '';
	let inQuotes = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (inQuotes) {
			if (ch === '"') {
				if (text[i + 1] === '"') {
					field += '"';
					i++;
				} else {
					inQuotes = false;
				}
			} else {
				field += ch;
			}
			continue;
		}
		if (ch === '"') inQuotes = true;
		else if (ch === ',') {
			row.push(field);
			field = '';
		} else if (ch === '\n' || ch === '\r') {
			if (ch === '\r' && text[i + 1] === '\n') i++;
			row.push(field);
			rows.push(row);
			row = [];
			field = '';
		} else {
			field += ch;
		}
	}
	if (field || row.length) {
		row.push(field);
		rows.push(row);
	}
	return rows;
}

const MONTHS: Record<string, string> = {
	jan: '01',
	feb: '02',
	mar: '03',
	apr: '04',
	may: '05',
	jun: '06',
	jul: '07',
	aug: '08',
	sep: '09',
	oct: '10',
	nov: '11',
	dec: '12'
};

/** LinkedIn writes "16 Nov 2026" (older exports: "11/16/26"). */
export function parseLinkedInDate(value: string): string | undefined {
	const v = value.trim();
	const dmy = v.match(/^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})$/);
	if (dmy) {
		const month = MONTHS[dmy[2]!.toLowerCase()];
		if (month) return validIsoDay(`${dmy[3]}-${month}-${dmy[1]!.padStart(2, '0')}`);
	}
	const mdy = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
	if (mdy) {
		const year = mdy[3]!.length === 2 ? `20${mdy[3]}` : mdy[3];
		return validIsoDay(`${year}-${mdy[1]!.padStart(2, '0')}-${mdy[2]!.padStart(2, '0')}`);
	}
	return undefined;
}

function headerIndex(rows: string[][], required: string[]): number {
	return rows.findIndex((row) => {
		const cells = row.map((cell) => cell.trim().toLowerCase());
		return required.every((name) => cells.includes(name));
	});
}

export function parseLinkedInConnections(text: string): {
	contacts: ImportedContact[];
	skipped: number;
} {
	const rows = parseCsv(text);
	const at = headerIndex(rows, ['first name', 'last name']);
	if (at < 0) return { contacts: [], skipped: 0 };
	const header = rows[at]!.map((cell) => cell.trim().toLowerCase());
	const col = (name: string) => header.indexOf(name);
	const iFirst = col('first name');
	const iLast = col('last name');
	const iUrl = col('url');
	const iEmail = col('email address');
	const iCompany = col('company');
	const iPosition = col('position');
	const iConnected = col('connected on');

	const contacts: ImportedContact[] = [];
	let skipped = 0;
	for (const row of rows.slice(at + 1)) {
		if (row.every((cell) => !cell.trim())) continue;
		const cell = (i: number) => (i >= 0 ? collapseWhitespace(row[i] ?? '') : '');
		const given = cell(iFirst);
		const family = cell(iLast);
		const name = collapseWhitespace(`${given} ${family}`);
		if (!name) {
			skipped++;
			continue;
		}
		const url = cell(iUrl);
		const email = cell(iEmail);
		const contact: ImportedContact = {
			name,
			...(given ? { givenName: given } : {}),
			...(family ? { familyName: family } : {}),
			emails: email ? [{ value: email }] : [],
			phones: [],
			urls: [],
			addresses: []
		};
		if (url) contact.linkedinUrl = url;
		const company = cell(iCompany);
		if (company) contact.org = company;
		const position = cell(iPosition);
		if (position) contact.title = position;
		const connected = parseLinkedInDate(cell(iConnected));
		if (connected) contact.connectedOn = connected;
		contacts.push(contact);
	}
	return { contacts, skipped };
}

/** The seven export columns, normalized for the atomic LinkedIn import. */
export function linkedInImportRow(contact: ImportedContact) {
	const url = contact.linkedinUrl ? normalizeUrl(contact.linkedinUrl) : null;
	const key = url ? linkedinKey(url) : null;
	return {
		name: collapseWhitespace(contact.name).slice(0, 300),
		given_name: contact.givenName ? collapseWhitespace(contact.givenName) : null,
		profile_url: key ? url : null,
		linkedin_key: key,
		email: contact.emails[0] ? normalizeEmail(contact.emails[0].value) : null,
		company: contact.org ? collapseWhitespace(contact.org).slice(0, 300) : null,
		title: contact.title?.trim().slice(0, 300) || null,
		connected_on: contact.connectedOn ? validIsoDay(contact.connectedOn) : null
	};
}

function validIsoDay(value: string): string | undefined {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
	const time = Date.parse(value);
	return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
		? value
		: undefined;
}

export function parseGoogleContactsCsv(text: string): {
	contacts: ImportedContact[];
	skipped: number;
} {
	const rows = parseCsv(text);
	const at = rows.findIndex((row) =>
		row.some((cell) => /^(e-mail 1 - value|phone 1 - value)$/i.test(cell.trim()))
	);
	if (at < 0) return { contacts: [], skipped: 0 };
	const header = rows[at]!.map((cell) => cell.trim().toLowerCase());
	const find = (...names: string[]) => header.findIndex((h) => names.includes(h));
	const iName = find('name');
	const iFirst = find('first name', 'given name');
	const iMiddle = find('middle name', 'additional name');
	const iLast = find('last name', 'family name');
	const iNick = find('nickname');
	const iOrg = find('organization name', 'organization 1 - name');
	const iTitle = find('organization title', 'organization 1 - title');
	const iBirthday = find('birthday');
	const iNotes = find('notes');

	const contacts: ImportedContact[] = [];
	let skipped = 0;
	for (const row of rows.slice(at + 1)) {
		if (row.every((cell) => !cell.trim())) continue;
		const cell = (i: number) => (i >= 0 ? collapseWhitespace(row[i] ?? '') : '');
		const given = cell(iFirst);
		const family = cell(iLast);
		const name =
			cell(iName) ||
			collapseWhitespace([given, cell(iMiddle), family].join(' ')) ||
			cell(iNick);
		const contact: ImportedContact = {
			name: name || cell(iOrg),
			...(given ? { givenName: given } : {}),
			...(family ? { familyName: family } : {}),
			emails: [],
			phones: [],
			urls: [],
			addresses: []
		};
		if (!contact.name) {
			skipped++;
			continue;
		}
		const nick = cell(iNick);
		if (nick) contact.nickname = nick;
		const org = cell(iOrg);
		if (org) contact.org = org;
		const title = cell(iTitle);
		if (title) contact.title = title;
		// No person's name, only a company: a business card.
		if (org && !name) contact.isCompany = true;
		const birthday = cell(iBirthday);
		if (/^\d{4}-\d{2}-\d{2}$/.test(birthday)) contact.birthday = birthday;
		else if (/^--\d{2}-\d{2}$/.test(birthday)) contact.birthday = birthday;
		const notes = cell(iNotes);
		if (notes) contact.note = notes.slice(0, 4000);

		// Repeating groups: "E-mail 1 - Type" / "E-mail 1 - Value", "Phone 2 - Value", ...
		header.forEach((h, i) => {
			const m = h.match(/^(e-mail|phone|website|address) (\d+) - (value|formatted)$/);
			if (!m) return;
			const raw = row[i] ?? '';
			// Newer exports say "- Label", older ones "- Type".
			const labelIndex =
				[`${m[1]} ${m[2]} - label`, `${m[1]} ${m[2]} - type`]
					.map((name) => header.indexOf(name))
					.find((i) => i >= 0) ?? -1;
			const label =
				labelIndex >= 0
					? collapseWhitespace(row[labelIndex] ?? '')
							.replace(/^\* /, '')
							.toLowerCase()
					: '';
			// Google joins several values in one cell with " ::: ".
			for (const part of raw.split(' ::: ')) {
				const value = collapseWhitespace(part);
				if (!value) continue;
				const entry = { value, ...(label ? { label } : {}) };
				if (m[1] === 'e-mail') contact.emails.push(entry);
				else if (m[1] === 'phone') contact.phones.push(entry);
				else if (m[1] === 'website') contact.urls.push(entry);
				else if (m[3] === 'formatted') contact.addresses.push(entry);
			}
		});
		const li = contact.urls.find((u) => /linkedin\.com\/(in|pub)\//i.test(u.value));
		if (li) contact.linkedinUrl = li.value;
		contacts.push(contact);
		if (contacts.length >= MAX_IMPORT_CONTACTS) break;
	}
	return { contacts, skipped };
}

// ---------------------------------------------------------------------------
// Plan

/** Which batch refs one contact became: the import endpoint reads its receipt through these. */
export interface ContactImportRef {
	/** The person's ref; absent for a business card. */
	person?: string;
	/** Their employer's ref, or the business card's own organization. */
	org?: string;
}

export interface ContactImportPlan {
	batch: KnowledgeWriteBatch;
	/** One entry per contact, in the order given. */
	refs: ContactImportRef[];
}

const PROFILE_PLATFORMS = [
	'linkedin',
	'twitter',
	'x',
	'instagram',
	'facebook',
	'github',
	'youtube',
	'tiktok'
];

/**
 * Turn parsed contacts into one write batch. Each contact becomes a private person the user
 * knows (from their own entity, via the import's channel); a company becomes an org they work
 * at, and a business card becomes an org of its own. Identity keys (email, phone, LinkedIn) let
 * a re-import or a later chat mention land on the same person.
 */
export function planContactImport(
	contacts: ImportedContact[],
	options: { format: ContactFileFormat; sourceRef?: string }
): KnowledgeWriteBatch {
	return planContactImportWithRefs(contacts, options).batch;
}

export function planContactImportWithRefs(
	contacts: ImportedContact[],
	options: { format: ContactFileFormat; sourceRef?: string }
): ContactImportPlan {
	const via =
		options.format === 'linkedin_csv'
			? 'linkedin'
			: options.format === 'instagram_zip'
				? 'instagram'
				: 'phone';
	const sourceRef = options.sourceRef ?? 'import';
	const entities: KnowledgeWriteEntity[] = [
		{ ref: 'self', self: true, kind: 'person', name: 'Me' }
	];
	const facts: KnowledgeWriteFact[] = [];
	const orgRefs = new Map<string, string>();
	const sources = [sourceRef];
	const refs: ContactImportRef[] = [];

	const orgRefFor = (name: string): string => {
		const orgKey = name.toLowerCase();
		let orgRef = orgRefs.get(orgKey);
		if (!orgRef) {
			orgRef = `o${orgRefs.size}`;
			orgRefs.set(orgKey, orgRef);
			entities.push({ ref: orgRef, kind: 'org', name });
		}
		return orgRef;
	};

	/** Ways to reach someone and where to find them: the same for a person and a business. */
	const contactDetails = (ref: string, contact: ImportedContact) => {
		for (const email of contact.emails) {
			facts.push({
				subject: ref,
				predicate: 'email',
				value: email.value,
				...(email.label ? { qualifiers: { label: email.label } } : {}),
				sources
			});
		}
		for (const phone of contact.phones) {
			facts.push({
				subject: ref,
				predicate: 'phone',
				value: phone.value,
				...(phone.label ? { qualifiers: { label: phone.label } } : {}),
				sources
			});
		}
		for (const address of contact.addresses) {
			facts.push({
				subject: ref,
				predicate: 'address',
				value: address.value,
				...(address.label ? { qualifiers: { label: address.label } } : {}),
				sources
			});
		}
		if (contact.linkedinUrl) {
			facts.push({
				subject: ref,
				predicate: 'profile_url',
				value: contact.linkedinUrl,
				qualifiers: { platform: 'linkedin' },
				sources
			});
		}
		for (const url of contact.urls) {
			if (url.value === contact.linkedinUrl) continue;
			const normalized = normalizeUrl(url.value);
			if (!normalized) continue;
			const label = url.label?.toLowerCase();
			const isProfile = label && PROFILE_PLATFORMS.includes(label);
			facts.push({
				subject: ref,
				predicate: isProfile ? 'profile_url' : 'homepage',
				value: url.value,
				...(isProfile ? { qualifiers: { platform: label } } : {}),
				sources
			});
		}
		if (contact.note) {
			facts.push({ subject: ref, predicate: 'note', value: contact.note, sources });
		}
	};

	contacts.forEach((contact, index) => {
		if (contact.isCompany) {
			// A business card: one organization holding its own phone, address and website.
			const orgRef = orgRefFor(contact.org ?? contact.name);
			contactDetails(orgRef, contact);
			refs.push({ org: orgRef });
			return;
		}

		const ref = `c${index}`;
		const keys: KnowledgeWriteEntity['keys'] = [];
		for (const email of contact.emails) {
			const v = normalizeEmail(email.value);
			if (v) keys.push({ type: 'email', value: v });
		}
		for (const phone of contact.phones) {
			const v = normalizePhone(phone.value);
			if (v && v.startsWith('+')) keys.push({ type: 'phone', value: v });
		}
		if (contact.linkedinUrl) keys.push({ type: 'linkedin', value: contact.linkedinUrl });
		// An Instagram, Facebook or X link is who someone is there: a re-import lands on them.
		for (const url of contact.urls) {
			const key = socialProfileKey(url.value);
			if (key && !keys.some((k) => k.type === key.type && k.value === key.value))
				keys.push(key);
		}

		if (contact.sourceId) {
			const prefix = options.format === 'instagram_zip' ? 'instagram-thread' : options.format;
			keys.push({ type: 'external', value: prefix + ':' + sha256(contact.sourceId) });
		}
		// A replay can retrieve its own separate observation even when other identifiers disagree.
		const rowData = JSON.stringify(contact, (_key, value) =>
			value && typeof value === 'object' && !Array.isArray(value)
				? Object.fromEntries(
						Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
					)
				: value
		);
		keys.push({
			type: 'external',
			value: 'contact-row:' + options.format + ':' + sha256(rowData)
		});

		const summary =
			contact.title && contact.org
				? `${contact.title} at ${contact.org}`
				: (contact.title ?? contact.org ?? undefined);
		entities.push({
			ref,
			kind: 'person',
			name: contact.name,
			...(summary ? { summary } : {}),
			...(keys.length ? { keys } : {})
		});

		facts.push({
			subject: 'self',
			predicate: 'knows',
			object: ref,
			qualifiers: {
				via,
				...(contact.connectedOn ? { since: contact.connectedOn } : {}),
				...(contact.instagram?.mutual ? { mutual: true } : {}),
				...(contact.instagram?.dm ? { dm: true } : {})
			},
			sources
		});
		if (options.format === 'linkedin_csv' && contact.connectedOn) {
			facts.push({
				subject: ref,
				predicate: 'connected_on',
				value: contact.connectedOn,
				sources
			});
		}
		if (contact.nickname && contact.nickname !== contact.name) {
			facts.push({ subject: ref, predicate: 'alias', value: contact.nickname, sources });
		}
		contactDetails(ref, contact);
		if (contact.title && !contact.org) {
			facts.push({ subject: ref, predicate: 'headline', value: contact.title, sources });
		}
		if (contact.birthday) {
			facts.push({ subject: ref, predicate: 'birthday', value: contact.birthday, sources });
		}
		let orgRef: string | undefined;
		if (contact.org) {
			orgRef = orgRefFor(contact.org);
			facts.push({
				subject: ref,
				predicate: 'works_at',
				object: orgRef,
				qualifiers: {
					...(contact.title ? { title: contact.title } : {}),
					current: true
				},
				sources
			});
			if (contact.title) {
				facts.push({
					subject: ref,
					predicate: 'headline',
					value: `${contact.title} at ${contact.org}`,
					sources
				});
			}
		}
		refs.push({ person: ref, ...(orgRef ? { org: orgRef } : {}) });
	});

	return { batch: { entities, facts }, refs };
}
