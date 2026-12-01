// apps/web/src/lib/components/knowledge/read-contact-export.ts
//
// Read a contact export in the browser: a phone vCard, a Google Contacts CSV, LinkedIn's export
// (Connections.csv, alone or in its ZIP) or Instagram's "Download your information" ZIP. Only the
// people in it are sent on; an Instagram ZIP is mostly photos and DMs, and only its follower
// lists and DM participant names are opened (message text is never read).
import {
	isInstagramExport,
	isInstagramPeopleFile,
	parseContactFile,
	parseInstagramExport,
	type ParsedContactFile
} from '@buildos/shared-agent-ops/knowledge';
import { listZipEntries, readZipEntry, type ZipEntry } from './zip-entries';

const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_ZIPPED_CSV_BYTES = 32 * 1024 * 1024;
/** Follower lists and DM headers of a large account come to a few MB; this is far past that. */
const MAX_INSTAGRAM_JSON_BYTES = 200 * 1024 * 1024;

export async function readContactExport(
	file: File,
	ownerName?: string
): Promise<ParsedContactFile> {
	const parsed = /\.zip$/i.test(file.name)
		? await readZip(file, ownerName)
		: await readText(file);
	if (!parsed.contacts.length && !parsed.ownerCandidates?.length)
		throw new Error('No contacts with names were found in this file.');
	return parsed;
}

async function readText(file: File): Promise<ParsedContactFile> {
	if (file.size > MAX_FILE_BYTES) throw new Error('Choose a file smaller than 100 MB.');
	const parsed = parseContactFile(file.name, await file.text());
	if (!parsed)
		throw new Error(
			'Choose a LinkedIn or Instagram export, a phone vCard (.vcf), or a Google Contacts CSV.'
		);
	return parsed;
}

async function readZip(file: File, ownerName?: string): Promise<ParsedContactFile> {
	let entries: ZipEntry[];
	try {
		entries = await listZipEntries(file);
	} catch {
		throw new Error('Could not open this ZIP. Unzip it and choose the file inside.');
	}
	const names = entries.map((e) => e.name);
	if (isInstagramExport(names)) return readInstagram(file, entries, ownerName);

	const connections = entries.filter(
		(e) => e.name.split('/').at(-1)?.toLowerCase() === 'connections.csv'
	);
	if (!connections.length)
		throw new Error(
			'This ZIP has no Connections.csv or Instagram followers. Request Connections in your LinkedIn export, or Followers and following in your Instagram one.'
		);
	if (connections.length > 1)
		throw new Error('This ZIP has multiple Connections.csv files. Unzip it and choose one.');
	const entry = connections[0]!;
	if (Math.max(entry.size, entry.compressedSize) > MAX_ZIPPED_CSV_BYTES)
		throw new Error(
			'Connections.csv is too large to open inside a ZIP. Unzip it and choose the CSV.'
		);
	let text: string;
	try {
		text = new TextDecoder().decode(await readZipEntry(file, entry));
	} catch {
		throw new Error('Could not open this ZIP. Unzip it and choose Connections.csv.');
	}
	const parsed = parseContactFile('Connections.csv', text);
	if (parsed?.format !== 'linkedin_csv')
		throw new Error('Connections.csv is missing its LinkedIn column headers.');
	return parsed;
}

async function readInstagram(
	file: File,
	entries: ZipEntry[],
	ownerName?: string
): Promise<ParsedContactFile> {
	const wanted = entries.filter((e) => isInstagramPeopleFile(e.name));
	const total = wanted.reduce((sum, e) => sum + e.size, 0);
	if (total > MAX_INSTAGRAM_JSON_BYTES)
		throw new Error(
			'This Instagram export is larger than expected. Export only Followers and following and Messages.'
		);
	if (!wanted.some((e) => /following\.json$/i.test(e.name)))
		throw new Error(
			'This Instagram export has no following list. Include Followers and following when you download it.'
		);
	const decoder = new TextDecoder();
	const files: Array<{ path: string; text: string }> = [];
	try {
		// A few at a time: hundreds of small reads finish fastest a handful in flight.
		for (let i = 0; i < wanted.length; i += 16) {
			const group = wanted.slice(i, i + 16);
			const texts = await Promise.all(group.map((e) => readZipEntry(file, e)));
			group.forEach((e, j) => files.push({ path: e.name, text: decoder.decode(texts[j]) }));
		}
	} catch {
		throw new Error('Could not read this Instagram export. Download it again as JSON.');
	}
	return parseInstagramExport(files, ownerName);
}
