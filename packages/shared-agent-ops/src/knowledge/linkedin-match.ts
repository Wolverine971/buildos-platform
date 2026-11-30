// packages/shared-agent-ops/src/knowledge/linkedin-match.ts
//
// Name search for the LinkedIn… picker on a card ("matt so" → "Matt Solowynsky"). Pairing
// people across phone, LinkedIn and Instagram lives in account-board.ts.

import { personNameTokens } from './normalize';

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
