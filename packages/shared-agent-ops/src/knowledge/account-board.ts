// packages/shared-agent-ops/src/knowledge/account-board.ts
//
// The accounts board: one row per person, one column per place you know them from (phone,
// LinkedIn, Instagram, Facebook). The same person often sits in two rows, "Porras (Lcpl)" from
// the phone and "@d.porras81" from Instagram, and this suggests which rows are one person so the
// owner can say "same" once.
//
// Free: it compares the structured name field (the "Might also be" rules in similar-people.ts)
// and handles against names. Handles are a structured format (letters, digits, dots and
// underscores), so reading "quillon.varga" as "Quillon Varga" parses syntax, not language.
// Nothing here merges; every suggestion is a question for the owner.

import { canonicalFirstName } from './import-near-matches';
import { personNameTokens } from './normalize';
import { describeSocialProfile } from './social-profiles';
import { findSimilarPeople, type SimilarRule } from './similar-people';

export const ACCOUNT_PLATFORMS = ['phone', 'linkedin', 'instagram', 'facebook'] as const;
export type AccountPlatform = (typeof ACCOUNT_PLATFORMS)[number];

export const ACCOUNT_PLATFORM_LABELS: Record<AccountPlatform, string> = {
	phone: 'Phone',
	linkedin: 'LinkedIn',
	instagram: 'Instagram',
	facebook: 'Facebook'
};

export function isAccountPlatform(value: unknown): value is AccountPlatform {
	return typeof value === 'string' && (ACCOUNT_PLATFORMS as readonly string[]).includes(value);
}

export interface AccountPerson {
	id: string;
	name: string;
	employerIds?: string[];
	/** Places this person is already linked to. */
	has: AccountPlatform[];
	/**
	 * Of those, places known only from where you know them (an Instagram DM with no username, a
	 * LinkedIn connection with no profile link). They don't stop a pairing: the other row brings
	 * the username.
	 */
	weak?: AccountPlatform[];
	/** Their handle where one is known: "d.porras81", "jane-doe". */
	handles?: Partial<Record<'instagram' | 'facebook' | 'linkedin', string>>;
	/** Places the owner said this person is not on. */
	absent?: AccountPlatform[];
}

export type AccountRule = SimilarRule | 'handle';

export interface AccountMatch {
	rule: AccountRule;
	/** Short, user-facing: "@quillon.varga spells this name". */
	reason: string;
	score: number;
}

export interface AccountSuggestion extends AccountMatch {
	id: string;
	/** What saying "same" would add to this row. */
	adds: AccountPlatform[];
}

/** First-name-only and one-word guesses sit here; they count only when they are the one guess. */
export const ACCOUNT_MIN_SCORE = 0.4;

/** A bucket bigger than this is a very common word; comparing inside it is all noise. */
const MAX_BUCKET = 400;

/** The letters of a handle, digits and separators dropped: "d.porras81" → "dporras". */
function handleLetters(handle: string): string {
	return handle
		.normalize('NFD')
		.replace(/\p{M}+/gu, '')
		.toLowerCase()
		.replace(/[^a-z]/g, '');
}

/** "d.porras81" → ["porras"]: the handle's parts with digits dropped, two letters or more. */
function handleParts(handle: string): string[] {
	return handle
		.toLowerCase()
		.split(/[^a-z\d]+/)
		.map((part) => part.replace(/\d+/g, ''))
		.filter((part) => part.length > 1);
}

/**
 * Does this handle spell this name? Strongest first:
 *   quillonvarga / quillon.varga   first and last name both in it     0.85
 *   qvarga / quillonv              first initial + last, or first + last initial   0.6
 *   d.porras81 for "Porras"        a one-word name (5+ letters) in it 0.45
 * Null when the handle does not spell the name.
 */
export function handleMatchesName(handle: string, name: string): AccountMatch | null {
	const letters = handleLetters(handle);
	if (letters.length < 3) return null;
	const tokens = personNameTokens(name).map(handleLetters).filter(Boolean);
	if (!tokens.length) return null;
	const at = `@${handle.replace(/^@/, '')}`;
	if (tokens.length >= 2) {
		const first = tokens[0]!;
		const last = tokens[tokens.length - 1]!;
		if (
			first.length >= 3 &&
			last.length >= 3 &&
			letters.includes(first) &&
			letters.includes(last)
		)
			return { rule: 'handle', reason: `${at} spells this name`, score: 0.85 };
		if (
			last.length >= 4 &&
			(letters === first[0] + last ||
				letters === first + last[0] ||
				letters === last + first[0] ||
				letters === `${last}${first}`)
		)
			return {
				rule: 'handle',
				reason: `${at} could be short for this name`,
				score: 0.6
			};
		return null;
	}
	const only = tokens[0]!;
	if (only.length >= 5 && letters.includes(only))
		return { rule: 'handle', reason: `${at} has “${only}” in it`, score: 0.45 };
	return null;
}

/** The name a row is shown and compared by: "@d.porras81" compares as its handle's parts. */
function comparableName(person: AccountPerson): string {
	const handle = displayHandle(person);
	return handle && isHandleName(person)
		? handleParts(handle).join(' ') || person.name
		: person.name;
}

function displayHandle(person: AccountPerson): string | undefined {
	return person.handles?.instagram ?? person.handles?.facebook;
}

/** A row named by its handle ("@d.porras81"), as an Instagram import names people it can't. */
export function isHandleName(person: {
	name: string;
	handles?: AccountPerson['handles'];
}): boolean {
	const name = person.name.trim().replace(/^@/, '').toLowerCase();
	return Object.values(person.handles ?? {}).some((h) => h?.toLowerCase() === name);
}

function bucketKeys(person: AccountPerson): string[] {
	const keys = new Set<string>();
	const tokens = personNameTokens(comparableName(person));
	for (const t of tokens) keys.add(`w:${t}`);
	if (tokens[0]) keys.add(`f:${canonicalFirstName(tokens[0]).slice(0, 3)}`);
	if (tokens.length >= 2) keys.add(`i:${tokens[0]![0]}${tokens[tokens.length - 1]!.slice(0, 3)}`);
	const handle = displayHandle(person);
	if (handle) {
		const letters = handleLetters(handle);
		// Where a name's first-name stem or initial+surname would meet a run-together handle.
		if (letters.length >= 3) keys.add(`f:${letters.slice(0, 3)}`);
		if (letters.length >= 4) keys.add(`i:${letters.slice(0, 4)}`);
		for (const part of handleParts(handle)) keys.add(`w:${part}`);
	}
	return [...keys];
}

/** On this platform with a number, handle or link, not just "you DM them". */
function strongOn(person: AccountPerson, p: AccountPlatform): boolean {
	return person.has.includes(p) && !person.weak?.includes(p);
}

/** What `other` would bring to `person`: a new place, or the handle for one known only by DM. */
export function accountAdds(person: AccountPerson, other: AccountPerson): AccountPlatform[] {
	return other.has.filter(
		(p) => !person.has.includes(p) || (!strongOn(person, p) && strongOn(other, p))
	);
}

export function accountsConflict(a: AccountPerson, b: AccountPerson): boolean {
	// Actual profile values can conflict. A person can have more than one phone.
	for (const platform of ['linkedin', 'instagram', 'facebook'] as const) {
		const left = a.handles?.[platform],
			right = b.handles?.[platform];
		if (left && right && left.toLowerCase() !== right.toLowerCase()) return true;
	}
	if (a.has.some((p) => b.absent?.includes(p))) return true;
	return b.has.some((p) => a.absent?.includes(p));
}

/**
 * For every row, the other rows that are probably the same person, best first. `rejected` holds
 * pairs already answered "not them" (by id, both directions). Only rows that share a name word,
 * a first-name stem or a handle stem are compared, so this stays cheap for thousands of people.
 * Rows that can't be the same person (both have LinkedIn, or one was marked "not on" the other's
 * place) are never paired.
 */
export function suggestAccounts(
	people: AccountPerson[],
	rejected: Map<string, Set<string>> = new Map(),
	options: { perRow?: number; minScore?: number } = {}
): Map<string, AccountSuggestion[]> {
	const perRow = options.perRow ?? 3;
	const minScore = options.minScore ?? ACCOUNT_MIN_SCORE;
	const buckets = new Map<string, AccountPerson[]>();
	const keysOf = new Map<string, string[]>();
	for (const person of people) {
		const keys = bucketKeys(person);
		keysOf.set(person.id, keys);
		for (const key of keys) {
			const list = buckets.get(key);
			if (list) list.push(person);
			else buckets.set(key, [person]);
		}
	}

	const out = new Map<string, AccountSuggestion[]>();
	for (const person of people) {
		if (!person.has.length) continue;
		const pool = new Map<string, AccountPerson>();
		for (const key of keysOf.get(person.id) ?? []) {
			const list = buckets.get(key) ?? [];
			if (list.length > MAX_BUCKET) continue;
			for (const other of list)
				if (other.id !== person.id && other.has.length && !accountsConflict(person, other))
					pool.set(other.id, other);
		}
		if (!pool.size) continue;
		const exclude = rejected.get(person.id);
		const found = new Map<string, AccountMatch>();
		const named = findSimilarPeople(
			{ id: person.id, name: comparableName(person), employerIds: person.employerIds },
			[...pool.values()].map((o) => ({
				id: o.id,
				name: comparableName(o),
				employerIds: o.employerIds
			})),
			{ limit: perRow * 2, exclude }
		);
		for (const m of named) found.set(m.id, m);
		const oneWordGuesses: Array<[string, AccountMatch]> = [];
		for (const other of pool.values()) {
			if (exclude?.has(other.id)) continue;
			const mine = displayHandle(person);
			const theirs = displayHandle(other);
			const match =
				(theirs ? handleMatchesName(theirs, person.name) : null) ??
				(mine ? handleMatchesName(mine, other.name) : null);
			if (!match) continue;
			if (match.score < 0.5) {
				oneWordGuesses.push([other.id, match]);
				continue;
			}
			const had = found.get(other.id);
			if (!had || had.score < match.score) found.set(other.id, match);
		}
		// "Porras" in a handle counts only when one handle has it, like a first-name-only guess.
		if (oneWordGuesses.length === 1) {
			const [id, match] = oneWordGuesses[0]!;
			if (!found.has(id)) found.set(id, match);
		}
		const suggestions = [...found.entries()]
			.filter(([, m]) => m.score >= minScore)
			.map(([id, m]) => {
				const other = pool.get(id)!;
				return { id, ...m, adds: accountAdds(person, other) };
			})
			.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
			.slice(0, perRow);
		if (suggestions.length) out.set(person.id, suggestions);
	}

	// A weak guess (a first name alone, a one-word name in a handle) counts only when it is the
	// one such guess on both sides: "Joseph" from a DM pairs with no one when you know five
	// Josephs, though each Joseph alone sees just one "Joseph".
	const weakPartners = new Map<string, Set<string>>();
	const addWeak = (a: string, b: string) =>
		weakPartners.set(a, (weakPartners.get(a) ?? new Set()).add(b));
	for (const [id, list] of out)
		for (const s of list)
			if (s.score < 0.5) {
				addWeak(id, s.id);
				addWeak(s.id, id);
			}
	for (const [id, list] of out) {
		const kept = list.filter(
			(s) =>
				s.score >= 0.5 ||
				((weakPartners.get(id)?.size ?? 0) <= 1 && (weakPartners.get(s.id)?.size ?? 0) <= 1)
		);
		if (kept.length) out.set(id, kept);
		else out.delete(id);
	}
	return out;
}

/**
 * Which of two rows keeps its name when they merge: LinkedIn's formal name first, then the
 * phone's, then any real name over a handle. The other name becomes an "also known as".
 */
export function accountKeepFirst<T extends AccountPerson>(a: T, b: T): [keep: T, merge: T] {
	const rank = (p: AccountPerson) =>
		(p.has.includes('linkedin') ? 8 : 0) +
		(p.has.includes('phone') ? 4 : 0) +
		(isHandleName(p) ? 0 : 2) +
		p.has.length * 0.1;
	return rank(b) > rank(a) ? [b, a] : [a, b];
}

/** What a row shows in each column: a number, a handle, or "DM" for an Instagram chat. */
export interface AccountRow extends AccountPerson {
	values: Partial<Record<AccountPlatform, string>>;
}

export interface AccountRowSources {
	people: Array<{ id: string; name: string; employerIds?: string[] }>;
	/** Active phone and profile_url facts of those people. */
	facts: Array<{
		entity_id: string;
		predicate: string;
		value_text: string | null;
		qualifiers?: Record<string, unknown> | null;
	}>;
	/** LinkedIn identity keys ("in/jane-doe"). */
	linkedinKeys: Array<{ entity_id: string; key_value: string }>;
	/** The owner's `knows` facts: where they know each person from. */
	knows: Array<{ object_entity_id: string | null; qualifiers?: Record<string, unknown> | null }>;
	absences: Array<{ entity_id: string; platform: string }>;
}

/**
 * One row per person with what is in each column. A person is on a platform when the card has
 * it (a phone number, a profile link, a LinkedIn key) or the owner knows them from there (an
 * Instagram DM with no username still counts as Instagram).
 */
export function buildAccountRows(src: AccountRowSources): AccountRow[] {
	const rows = new Map<string, AccountRow>();
	for (const p of src.people)
		rows.set(p.id, {
			id: p.id,
			name: p.name,
			...(p.employerIds?.length ? { employerIds: p.employerIds } : {}),
			has: [],
			weak: [],
			handles: {},
			absent: [],
			values: {}
		});
	const put = (row: AccountRow, platform: AccountPlatform, value: string, strong = true) => {
		if (!row.has.includes(platform)) row.has.push(platform);
		if (!strong) {
			if (!row.weak!.includes(platform)) row.weak!.push(platform);
		} else row.weak = row.weak!.filter((p) => p !== platform);
		// A real handle or number beats a placeholder such as "DM".
		if (strong || !row.values[platform]) row.values[platform] = value;
	};
	for (const f of src.facts) {
		const row = rows.get(f.entity_id);
		if (!row || !f.value_text) continue;
		if (f.predicate === 'phone') {
			if (!row.values.phone) put(row, 'phone', f.value_text);
			continue;
		}
		if (f.predicate !== 'profile_url') continue;
		const platform =
			typeof f.qualifiers?.platform === 'string' ? f.qualifiers.platform : undefined;
		const profile = describeSocialProfile(f.value_text, platform);
		if (!profile) continue;
		if (
			profile.platform === 'linkedin' ||
			profile.platform === 'instagram' ||
			profile.platform === 'facebook'
		) {
			put(row, profile.platform, profile.handle.replace(/^@/, ''));
			row.handles![profile.platform] = profile.handle.replace(/^@/, '');
		}
	}
	for (const k of src.linkedinKeys) {
		const row = rows.get(k.entity_id);
		if (!row || !k.key_value.startsWith('in/')) continue;
		const slug = k.key_value.slice(3);
		if (!row.handles!.linkedin) row.handles!.linkedin = slug;
		if (!row.values.linkedin) put(row, 'linkedin', slug);
	}
	for (const k of src.knows) {
		const row = k.object_entity_id ? rows.get(k.object_entity_id) : undefined;
		const via = k.qualifiers?.via;
		if (!row || typeof via !== 'string') continue;
		if (via === 'phone' && !row.has.includes('phone')) put(row, 'phone', 'Contact', false);
		if (via === 'linkedin' && !row.has.includes('linkedin'))
			put(row, 'linkedin', 'Connected', false);
		if (via === 'instagram' && !row.has.includes('instagram'))
			put(row, 'instagram', 'DM', false);
	}
	for (const a of src.absences) {
		const row = rows.get(a.entity_id);
		if (row && isAccountPlatform(a.platform) && !row.absent!.includes(a.platform))
			row.absent!.push(a.platform);
	}
	for (const row of rows.values())
		row.has.sort((a, b) => ACCOUNT_PLATFORMS.indexOf(a) - ACCOUNT_PLATFORMS.indexOf(b));
	return [...rows.values()];
}
