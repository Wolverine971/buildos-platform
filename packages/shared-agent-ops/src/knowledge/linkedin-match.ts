// packages/shared-agent-ops/src/knowledge/linkedin-match.ts
//
// "Match to LinkedIn": people who came in from the phone and people who came in from LinkedIn
// are often the same person under two spellings ("Matt Solo" / "Matt Solowynsky"). This pairs
// them up so the owner can say "same person" once and the card ends up with the phone number
// and the LinkedIn link together.
//
// Free: compares the structured name field (and employers) with the same rules as "Might also
// be" (similar-people.ts). Nothing here merges; every pairing is a question for the owner.

import { canonicalFirstName } from './import-near-matches';
import { personNameTokens } from './normalize';
import { findSimilarPeople, type SimilarPerson, type SimilarPersonInput } from './similar-people';

/**
 * A first name alone counts only when exactly one LinkedIn person has it ("Bridget" → "Bridget
 * Dowling"): phone contacts are often saved by first name. Those rank below every name match.
 */
export const LINKEDIN_QUEUE_MIN_SCORE = 0.4;

export interface LinkedInQueueEntry {
	/** The phone contact. */
	id: string;
	name: string;
	/** Best first. */
	candidates: SimilarPerson[];
}

function bucketKeys(name: string): string[] {
	const tokens = personNameTokens(name);
	if (!tokens.length) return [];
	return [
		...new Set(tokens.map((t) => `w:${t}`)),
		`f:${canonicalFirstName(tokens[0]!).slice(0, 3)}`
	];
}

/**
 * Every phone contact with at least one likely LinkedIn twin, likeliest first. `rejected` holds
 * pairs already answered "not them" (by person id, both directions). Only LinkedIn people who
 * share a name word or a first-name stem with the contact are compared, so this stays cheap for
 * thousands of people.
 */
export function linkedInMatchQueue(
	phonePeople: SimilarPersonInput[],
	linkedinPeople: SimilarPersonInput[],
	rejected: Map<string, Set<string>> = new Map(),
	options: { perPerson?: number; minScore?: number } = {}
): LinkedInQueueEntry[] {
	const perPerson = options.perPerson ?? 3;
	const minScore = options.minScore ?? LINKEDIN_QUEUE_MIN_SCORE;
	const buckets = new Map<string, SimilarPersonInput[]>();
	for (const person of linkedinPeople)
		for (const key of bucketKeys(person.name)) {
			const list = buckets.get(key);
			if (list) list.push(person);
			else buckets.set(key, [person]);
		}
	const out: LinkedInQueueEntry[] = [];
	for (const person of phonePeople) {
		const pool = new Map<string, SimilarPersonInput>();
		for (const key of bucketKeys(person.name))
			for (const other of buckets.get(key) ?? []) pool.set(other.id, other);
		if (!pool.size) continue;
		const candidates = findSimilarPeople(person, [...pool.values()], {
			limit: perPerson,
			exclude: rejected.get(person.id)
		}).filter((m) => m.score >= minScore);
		if (candidates.length) out.push({ id: person.id, name: person.name, candidates });
	}
	return out.sort(
		(a, b) => b.candidates[0]!.score - a.candidates[0]!.score || a.name.localeCompare(b.name)
	);
}

/**
 * People whose name has every typed word as the start of one of its words: "matt so" finds
 * "Matt Solowynsky" and "Matthew Solomon". Name-field search, the typeahead in the picker.
 */
export function searchPeopleByName<T extends { name: string }>(
	query: string,
	people: T[],
	limit = 8
): T[] {
	const wanted = personNameTokens(query);
	if (!wanted.length) return [];
	const hits: Array<{ person: T; exact: number }> = [];
	for (const person of people) {
		const tokens = personNameTokens(person.name);
		if (!wanted.every((w) => tokens.some((t) => t.startsWith(w)))) continue;
		hits.push({ person, exact: wanted.filter((w) => tokens.includes(w)).length });
	}
	return hits
		.sort((a, b) => b.exact - a.exact || a.person.name.localeCompare(b.person.name))
		.slice(0, limit)
		.map((h) => h.person);
}
