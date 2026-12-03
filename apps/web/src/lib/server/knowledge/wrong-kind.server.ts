// apps/web/src/lib/server/knowledge/wrong-kind.server.ts
//
// "Saved as the wrong kind?" (tasker 174): organizations that are really a person you have.
// Free: the rules live in @buildos/shared-agent-ops/knowledge (wrong-kind.ts) and use no model.
// Reads, all filtered by owner: the names of your people and organizations, the pairs you
// called different, and the record links of only the entries a name rule paired up.

import {
	pickWrongKind,
	wrongKindPairs,
	type KnowledgeDataClient,
	type WrongKindEntry,
	type WrongKindSuspect
} from '@buildos/shared-agent-ops/knowledge';

const PAGE = 1000;
const MAX_PAGES = 20;
const CHUNK = 150;

export async function readWrongKind(
	db: KnowledgeDataClient,
	userId: string,
	only?: string
): Promise<WrongKindSuspect[]> {
	const entries: WrongKindEntry[] = [];
	for (let page = 0; page < MAX_PAGES; page++) {
		const { data, error } = await db
			.from('knowledge_entities')
			.select('id, kind, name')
			.eq('owner_user_id', userId)
			.eq('status', 'active')
			.in('kind', ['person', 'org'])
			.order('id')
			.range(page * PAGE, page * PAGE + PAGE - 1);
		if (error) throw new Error(`Read names: ${error.message}`);
		entries.push(...((data ?? []) as WrongKindEntry[]));
		if (!data || data.length < PAGE) break;
	}
	const candidates = wrongKindPairs(entries, { only });
	if (!candidates.length) return [];

	const ids = [...new Set(candidates.flatMap((pair) => [pair.org_id, pair.person_id]))];
	const different = new Set<string>();
	const recordsOf = new Map<string, Set<string>>();
	for (let i = 0; i < ids.length; i += CHUNK) {
		const chunk = ids.slice(i, i + CHUNK);
		const [rejected, links] = await Promise.all([
			db
				.from('knowledge_merge_candidates')
				.select('entity_a, entity_b')
				.eq('owner_user_id', userId)
				.eq('status', 'rejected')
				.in('entity_a', chunk)
				.limit(5000),
			db
				.from('knowledge_record_links')
				.select('entity_id, record_kind, record_id')
				.eq('owner_user_id', userId)
				.in('entity_id', chunk)
				.limit(20000)
		]);
		if (rejected.error) throw new Error(`Read answers: ${rejected.error.message}`);
		if (links.error) throw new Error(`Read records: ${links.error.message}`);
		for (const row of (rejected.data ?? []) as Array<{ entity_a: string; entity_b: string }>)
			different.add(`${row.entity_a}|${row.entity_b}`);
		for (const row of (links.data ?? []) as Array<{
			entity_id: string;
			record_kind: string;
			record_id: string;
		}>) {
			const set = recordsOf.get(row.entity_id) ?? new Set<string>();
			set.add(`${row.record_kind}:${row.record_id}`);
			recordsOf.set(row.entity_id, set);
		}
	}
	const pairs = candidates.filter(
		(pair) =>
			!different.has(`${pair.org_id}|${pair.person_id}`) &&
			!different.has(`${pair.person_id}|${pair.org_id}`)
	);
	return pickWrongKind(entries, pairs, (orgId, personId) => {
		const mine = recordsOf.get(orgId);
		const theirs = recordsOf.get(personId);
		if (!mine || !theirs) return 0;
		let count = 0;
		for (const key of mine) if (theirs.has(key)) count += 1;
		return count;
	});
}
