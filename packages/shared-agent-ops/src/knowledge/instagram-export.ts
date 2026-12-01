// packages/shared-agent-ops/src/knowledge/instagram-export.ts
//
// Instagram's "Download your information" export, read for the people in it:
//
//   connections/followers_and_following/followers_N.json   who follows you (username only)
//   connections/followers_and_following/following.json     who you follow (username only)
//   your_instagram_activity/messages/inbox/<thread>/message_N.json   DMs: the other person's
//                                                          display name, and nothing else used
//
// Mutual follows are kept (one-way follows are mostly brands and famous accounts), and so is
// everyone you've had a one-on-one DM with. The export never pairs a username with a display
// name, so a DM name is linked to a username only when exactly one followed account spells it
// ("Quillon Varga" → quillon.varga). Message text is never read past the participant list, and
// the whole file is read in the browser: only names and usernames reach the server.
//
// Parses Instagram's JSON shapes and handle syntax only: structured values, not language.

import type { ImportedContact, ParsedContactFile } from './contacts-import';
import { personNameTokens } from './normalize';

export interface InstagramExportFile {
	/** Path inside the export, e.g. "connections/followers_and_following/following.json". */
	path: string;
	text: string;
}

export interface InstagramExportStats {
	followers: number;
	following: number;
	mutual: number;
	/** People you've had a one-on-one DM with. */
	dm_people: number;
	/** DM people whose username was found from their name. */
	dm_linked: number;
}

/** Which export files hold people; everything else in the ZIP is never opened. */
export function isInstagramPeopleFile(path: string): boolean {
	const p = path.toLowerCase();
	if (/(^|\/)connections\/followers_and_following\/(followers_\d+|following)\.json$/.test(p))
		return true;
	return /(^|\/)messages\/inbox\/[^/]+\/message_1\.json$/.test(p);
}

/** Does this ZIP listing look like an Instagram export? */
export function isInstagramExport(paths: string[]): boolean {
	return paths.some((p) =>
		/(^|\/)connections\/followers_and_following\/(followers_\d+|following)\.json$/i.test(p)
	);
}

/**
 * Instagram writes UTF-8 text as if each byte were a Latin-1 character ("JosÃ©" for "José").
 * Turn it back when every character fits in a byte and the bytes are valid UTF-8.
 */
export function fixInstagramText(value: string): string {
	if (!/[\u0080-ÿ]/.test(value) || /[^\u0000-ÿ]/.test(value)) return value;
	try {
		const bytes = Uint8Array.from(value, (c) => c.charCodeAt(0));
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch {
		return value;
	}
}

const HANDLE = /^[a-z0-9._]{1,30}$/;

function handleFrom(entry: unknown): string | null {
	if (!entry || typeof entry !== 'object') return null;
	const e = entry as { title?: unknown; string_list_data?: unknown };
	const data = Array.isArray(e.string_list_data)
		? (e.string_list_data[0] as Record<string, unknown>)
		: null;
	const fromHref =
		typeof data?.href === 'string'
			? (data.href.replace(/\/+$/, '').split('/').at(-1) ?? '')
			: '';
	const raw =
		(typeof e.title === 'string' && e.title) ||
		(typeof data?.value === 'string' && data.value) ||
		fromHref;
	const handle = raw.trim().replace(/^@/, '').toLowerCase();
	return HANDLE.test(handle) ? handle : null;
}

function readJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

function handlesIn(value: unknown): string[] {
	const list = Array.isArray(value)
		? value
		: value && typeof value === 'object'
			? (Object.values(value).find(Array.isArray) ?? [])
			: [];
	return (list as unknown[]).flatMap((e) => {
		const h = handleFrom(e);
		return h ? [h] : [];
	});
}

export const INSTAGRAM_PROFILE_BASE = 'https://instagram.com/';

/**
 * The people in an Instagram export, as contacts for the normal import: mutual follows (named
 * "@username" until a DM gives their name) and DM people (with their username when one followed
 * account spells their name).
 */
export function parseInstagramExport(
	files: InstagramExportFile[],
	ownerName?: string
): ParsedContactFile & {
	instagram: InstagramExportStats;
} {
	const followers = new Set<string>();
	const following = new Set<string>();
	const threads: Array<{ id: string; names: string[] }> = [];
	for (const file of files) {
		const path = file.path.toLowerCase();
		if (/followers_\d+\.json$/.test(path))
			for (const h of handlesIn(readJson(file.text))) followers.add(h);
		else if (/following\.json$/.test(path))
			for (const h of handlesIn(readJson(file.text))) following.add(h);
		else if (/message_1\.json$/.test(path)) {
			const json = readJson(file.text) as { participants?: unknown } | null;
			const names = (Array.isArray(json?.participants) ? json.participants : []).flatMap(
				(p: unknown) => {
					const name = (p as { name?: unknown } | null)?.name;
					return typeof name === 'string' && name.trim()
						? [fixInstagramText(name.trim())]
						: [];
				}
			);
			if (names.length) threads.push({ id: path.split('/').at(-2)!, names });
		}
	}

	// Infer the owner only if a single participant occurs in every one-on-one conversation.
	const direct = threads.filter((t) => t.names.length === 2 && new Set(t.names).size === 2);
	const seen = new Map<string, number>();
	for (const thread of direct)
		for (const name of thread.names) seen.set(name, (seen.get(name) ?? 0) + 1);
	const common = [...seen].filter(([, count]) => count === direct.length).map(([name]) => name);
	const self =
		ownerName && seen.has(ownerName) ? ownerName : common.length === 1 ? common[0] : null;
	const ownerCandidates =
		self || !direct.length ? [] : (common.length ? common : [...seen.keys()]).sort();

	const dmPeople = threads.flatMap(({ id, names }) => {
		if (!self || names.length !== 2 || !names.includes(self)) return [];
		const other = names.find((name) => name !== self);
		return other && other !== 'Instagram User' ? [{ id, name: other }] : [];
	});

	const mutual = [...followers].filter((h) => following.has(h)).sort();
	const known = [...new Set([...followers, ...following])];
	const contacts = new Map<
		string,
		ImportedContact & { instagram: NonNullable<ImportedContact['instagram']> }
	>();
	const forHandle = (handle: string) => {
		let contact = contacts.get(handle);
		if (!contact) {
			contact = {
				name: `@${handle}`,
				emails: [],
				phones: [],
				addresses: [],
				urls: [{ label: 'instagram', value: `${INSTAGRAM_PROFILE_BASE}${handle}` }],
				instagram: {
					handle,
					mutual: followers.has(handle) && following.has(handle),
					dm: false
				}
			};
			contacts.set(handle, contact);
		}
		return contact;
	};
	for (const handle of mutual) forHandle(handle);

	let linked = 0;
	const nameOnly: ImportedContact[] = [];
	// An inferred join requires exact spelling and one participant and one account in both directions.
	const handlesBySpelling = new Map<string, string[]>();
	for (const h of known) {
		const key = h.replace(/[._]/g, '');
		handlesBySpelling.set(key, [...(handlesBySpelling.get(key) ?? []), h]);
	}
	const spelling = (name: string) => {
		const parts = personNameTokens(name);
		return parts.length >= 2 ? parts.join('') : '';
	};
	const counts = new Map<string, number>();
	for (const { name } of dmPeople)
		counts.set(spelling(name), (counts.get(spelling(name)) ?? 0) + 1);
	for (const { id, name } of dmPeople) {
		const key = spelling(name);
		const strong = handlesBySpelling.get(key) ?? [];
		if (strong.length === 1 && counts.get(key) === 1) {
			const contact = forHandle(strong[0]!);
			contact.name = name;
			contact.sourceId = id;
			contact.instagram.dm = true;
			linked += 1;
			continue;
		}
		nameOnly.push({
			sourceId: id,
			name,
			emails: [],
			phones: [],
			addresses: [],
			urls: [],
			instagram: { mutual: false, dm: true }
		});
	}

	return {
		format: 'instagram_zip',
		contacts: [...contacts.values(), ...nameOnly],
		skipped: self ? direct.filter((t) => !t.names.includes(self)).length : direct.length,
		...(ownerCandidates.length ? { ownerCandidates } : {}),
		instagram: {
			followers: followers.size,
			following: following.size,
			mutual: mutual.length,
			dm_people: dmPeople.length,
			dm_linked: linked
		}
	};
}
