// packages/shared-agent-ops/src/knowledge/wrong-kind.ts
//
// "Saved as the wrong kind?": organizations that are really a person already in the graph.
// "Holland" came from a class schedule row and was saved as an organization; it was Steve
// Holland, the instructor (tasker 174, 2026-12-03).
//
// Free and cheap on purpose: no model, only the name fields and which records each entry was
// saved from. Two rules, measured on a real graph of 1,142 organizations and 1,561 people:
//   - same name: an organization whose name of two or more words is exactly a person's name
//     ("Jordan Peterson" saved twice, once as each kind);
//   - name word: a one-word organization that is a person's first or last name, and both were
//     saved from the same task or document ("Logan" and Logan Valcarce, named together 3 times).
// Name matching alone flagged 33 pairs, mostly contacts filed under a unit ("Recon Bresnan"),
// so the second rule needs the shared record. Together they flagged 4, all real.
//
// Comparing two name fields word by word is structure, not meaning: nothing here reads prose.
// The caller reads the names, the links of the few entries a name rule pairs up, and the pairs
// the owner already called different. Nothing here writes.

export interface WrongKindEntry {
	id: string;
	kind: string;
	name: string;
}

export type WrongKindRule = 'same_name' | 'name_word';

export interface WrongKindPair {
	org_id: string;
	person_id: string;
	rule: WrongKindRule;
}

export interface WrongKindPerson {
	id: string;
	name: string;
	rule: WrongKindRule;
	/** Tasks and documents both were saved from. */
	shared_records: number;
}

export interface WrongKindSuspect {
	org_id: string;
	org_name: string;
	/** Likeliest first. At most `WRONG_KIND_PEOPLE`. */
	people: WrongKindPerson[];
}

export const WRONG_KIND_PEOPLE = 3;
/** A word that starts this many saved people's names is a label they were filed under ("Recon"). */
const LABEL_WORD_PEOPLE = 3;
const MIN_WORD = 3;

function wordsOf(name: string): string[] {
	return name
		.normalize('NFD')
		.replace(/\p{M}+/gu, '')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim()
		.split(' ')
		.filter(Boolean);
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
	const list = map.get(key);
	if (list) list.push(value);
	else map.set(key, [value]);
}

/**
 * Organization and person pairs a name rule ties together. One pass over the names: an index of
 * people by full name, first word and last word, then one lookup per organization. With `only`,
 * just the pairs of that one organization. `exclude` drops pairs the owner called different.
 */
export function wrongKindPairs(
	entries: readonly WrongKindEntry[],
	options: { only?: string; exclude?: (orgId: string, personId: string) => boolean } = {}
): WrongKindPair[] {
	const byFull = new Map<string, string[]>();
	const byFirst = new Map<string, string[]>();
	const byLast = new Map<string, string[]>();
	for (const entry of entries) {
		if (entry.kind !== 'person') continue;
		const words = wordsOf(entry.name);
		if (words.length < 2) continue;
		push(byFull, words.join(' '), entry.id);
		push(byFirst, words[0]!, entry.id);
		push(byLast, words[words.length - 1]!, entry.id);
	}
	const out: WrongKindPair[] = [];
	for (const org of entries) {
		if (org.kind !== 'org' || (options.only && org.id !== options.only)) continue;
		const words = wordsOf(org.name);
		const found = new Map<string, WrongKindRule>();
		if (words.length >= 2) {
			for (const id of byFull.get(words.join(' ')) ?? []) found.set(id, 'same_name');
		} else if (words.length === 1 && words[0]!.length >= MIN_WORD) {
			const word = words[0]!;
			for (const id of byLast.get(word) ?? []) found.set(id, 'name_word');
			const first = byFirst.get(word) ?? [];
			if (first.length < LABEL_WORD_PEOPLE)
				for (const id of first) if (!found.has(id)) found.set(id, 'name_word');
		}
		for (const [personId, rule] of found)
			if (!options.exclude?.(org.id, personId))
				out.push({ org_id: org.id, person_id: personId, rule });
	}
	return out;
}

/**
 * Keep the pairs worth asking about and group them by organization: a same-name pair always, a
 * name-word pair only when both were saved from the same record. `shared` counts those records.
 */
export function pickWrongKind(
	entries: readonly WrongKindEntry[],
	pairs: readonly WrongKindPair[],
	shared: (orgId: string, personId: string) => number
): WrongKindSuspect[] {
	const names = new Map(entries.map((entry) => [entry.id, entry.name]));
	const byOrg = new Map<string, WrongKindPerson[]>();
	for (const pair of pairs) {
		const count = shared(pair.org_id, pair.person_id);
		if (pair.rule === 'name_word' && count < 1) continue;
		const name = names.get(pair.person_id);
		if (!name || !names.has(pair.org_id)) continue;
		push(byOrg, pair.org_id, {
			id: pair.person_id,
			name,
			rule: pair.rule,
			shared_records: count
		});
	}
	return [...byOrg.entries()]
		.map(([orgId, people]) => ({
			org_id: orgId,
			org_name: names.get(orgId)!,
			people: people
				.sort(
					(a, b) =>
						b.shared_records - a.shared_records ||
						(a.rule === b.rule ? 0 : a.rule === 'same_name' ? -1 : 1) ||
						a.name.localeCompare(b.name)
				)
				.slice(0, WRONG_KIND_PEOPLE)
		}))
		.sort(
			(a, b) =>
				b.people[0]!.shared_records - a.people[0]!.shared_records ||
				a.org_name.localeCompare(b.org_name)
		);
}

/** "Named together in 3 of your records" or "Same name as a person you have". */
export function wrongKindReason(person: WrongKindPerson): string {
	if (person.shared_records)
		return person.shared_records === 1
			? 'Named together in one of your records'
			: `Named together in ${person.shared_records} of your records`;
	return 'Same name as a person you have';
}
