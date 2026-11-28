// apps/web/src/lib/server/knowledge/linkedin-match.server.ts
//
// "Match to LinkedIn": which of the user's people came from LinkedIn, which only from their
// phone, and which LinkedIn person each phone contact probably is. Reads with the caller's own
// client (RLS + owner filters). Free: names and employers, no model. Nothing merges here; the
// card and the match pass call the normal merge endpoint once the owner says "same person".

import {
	linkedInMatchQueue,
	searchPeopleByName,
	findSimilarPeople,
	type KnowledgeEntitySummary,
	type KnowledgeReviewAbout,
	type KnowledgeStore
} from '@buildos/shared-agent-ops/knowledge';
import type {
	LinkedInCandidate,
	LinkedInQueueItem,
	LinkedInQueuePage
} from '$lib/components/knowledge/knowledge-client';
import { knowledgeDb } from './knowledge.server';

const PAGE = 500;

type Person = { id: string; name: string; employerIds: string[] };

async function readAll<T>(build: () => any): Promise<T[]> {
	const out: T[] = [];
	for (let from = 0; ; from += PAGE) {
		const { data, error } = await build().range(from, from + PAGE - 1);
		if (error) throw error;
		const rows = (data ?? []) as T[];
		out.push(...rows);
		if (rows.length < PAGE) break;
	}
	return out;
}

interface Pools {
	people: Map<string, Person>;
	/** Person id → LinkedIn slug. */
	linkedin: Map<string, string>;
	/** Phone contacts with no LinkedIn. */
	phoneOnly: Person[];
	rejected: Map<string, Set<string>>;
}

async function loadPools(supabase: unknown, store: KnowledgeStore, userId: string): Promise<Pools> {
	const db = knowledgeDb(supabase);
	const { data: self, error: selfError } = await db
		.from('knowledge_entities')
		.select('id')
		.eq('owner_user_id', userId)
		.eq('is_self', true)
		.maybeSingle();
	if (selfError) throw selfError;
	const selfId = (self?.id as string | undefined) ?? null;

	const [list, keys, phoneFacts, rejectedRows] = await Promise.all([
		store.listPeopleForNearMatch(),
		readAll<{ entity_id: string; key_value: string }>(() =>
			db
				.from('knowledge_entity_keys')
				.select('entity_id, key_value')
				.eq('owner_user_id', userId)
				.eq('key_type', 'linkedin')
				.order('id')
		),
		selfId
			? readAll<{ object_entity_id: string | null }>(() =>
					db
						.from('knowledge_facts')
						.select('object_entity_id')
						.eq('entity_id', selfId)
						.eq('predicate', 'knows')
						.eq('status', 'active')
						.eq('qualifiers->>via', 'phone')
						.order('id')
				)
			: Promise.resolve([]),
		readAll<{ entity_a: string; entity_b: string }>(() =>
			db
				.from('knowledge_merge_candidates')
				.select('entity_a, entity_b')
				.eq('owner_user_id', userId)
				.eq('status', 'rejected')
				.order('id')
		)
	]);

	const people = new Map(list.map((p) => [p.id, p]));
	const linkedin = new Map<string, string>();
	for (const key of keys)
		if (people.has(key.entity_id) && key.key_value.startsWith('in/'))
			linkedin.set(key.entity_id, key.key_value);
	const phoneOnly: Person[] = [];
	const seen = new Set<string>();
	for (const fact of phoneFacts) {
		const id = fact.object_entity_id;
		if (!id || seen.has(id) || linkedin.has(id)) continue;
		seen.add(id);
		const person = people.get(id);
		if (person) phoneOnly.push(person);
	}
	const rejected = new Map<string, Set<string>>();
	const note = (a: string, b: string) => {
		const set = rejected.get(a);
		if (set) set.add(b);
		else rejected.set(a, new Set([b]));
	};
	for (const row of rejectedRows) {
		note(row.entity_a, row.entity_b);
		note(row.entity_b, row.entity_a);
	}
	return { people, linkedin, phoneOnly, rejected };
}

async function describe(
	store: KnowledgeStore,
	ids: string[]
): Promise<{
	summaries: Map<string, KnowledgeEntitySummary>;
	about: Record<string, KnowledgeReviewAbout>;
}> {
	const [summaries, about] = await Promise.all([
		store.getSummaries(ids),
		store.describeForReview(ids)
	]);
	return { summaries, about };
}

/**
 * LinkedIn people this entry might be, for the picker on its card: look-alikes when `query` is
 * empty, else LinkedIn people whose name starts with the typed words.
 */
export async function linkedInCandidatesFor(
	supabase: unknown,
	store: KnowledgeStore,
	userId: string,
	entityId: string,
	query: string
): Promise<LinkedInCandidate[]> {
	const pools = await loadPools(supabase, store, userId);
	const target = pools.people.get(entityId);
	if (!target) return [];
	const linkedinPeople = [...pools.linkedin.keys()]
		.filter((id) => id !== entityId)
		.map((id) => pools.people.get(id)!)
		.filter(Boolean);
	const typed = query.trim();
	const picks: Array<{ id: string; reason: string | null; score: number | null }> = typed
		? searchPeopleByName(typed, linkedinPeople, 8).map((p) => ({
				id: p.id,
				reason: null,
				score: null
			}))
		: findSimilarPeople(target, linkedinPeople, {
				limit: 5,
				exclude: pools.rejected.get(entityId)
			}).map((m) => ({ id: m.id, reason: m.reason, score: m.score }));
	if (!picks.length) return [];
	const { summaries, about } = await describe(
		store,
		picks.map((p) => p.id)
	);
	return picks.flatMap((pick) => {
		const summary = summaries.get(pick.id);
		if (!summary || summary.id !== pick.id) return [];
		return [
			{
				...summary,
				linkedin: pools.linkedin.get(pick.id) ?? null,
				reason: pick.reason,
				score: pick.score,
				about: about[pick.id] ?? null
			}
		];
	});
}

/** The next phone contacts to match, likeliest first, leaving out the ones in `skip`. */
export async function linkedInQueuePage(
	supabase: unknown,
	store: KnowledgeStore,
	userId: string,
	options: { skip?: Set<string>; limit?: number; countOnly?: boolean } = {}
): Promise<LinkedInQueuePage> {
	const pools = await loadPools(supabase, store, userId);
	const linkedinPeople = [...pools.linkedin.keys()]
		.map((id) => pools.people.get(id)!)
		.filter(Boolean);
	const queue = linkedInMatchQueue(pools.phoneOnly, linkedinPeople, pools.rejected);
	const page = {
		phone_only: pools.phoneOnly.length,
		matchable: queue.length,
		items: [] as LinkedInQueueItem[]
	};
	if (options.countOnly) return page;
	const next = queue
		.filter((entry) => !options.skip?.has(entry.id))
		.slice(0, options.limit ?? 12);
	if (!next.length) return page;
	const ids = [...new Set(next.flatMap((e) => [e.id, ...e.candidates.map((c) => c.id)]))];
	const { summaries, about } = await describe(store, ids);
	page.items = next.flatMap((entry) => {
		const person = summaries.get(entry.id);
		if (!person || person.id !== entry.id) return [];
		const candidates = entry.candidates.flatMap((c) => {
			const summary = summaries.get(c.id);
			if (!summary || summary.id !== c.id) return [];
			return [
				{
					...summary,
					linkedin: pools.linkedin.get(c.id) ?? null,
					reason: c.reason,
					score: c.score,
					about: about[c.id] ?? null
				}
			];
		});
		return candidates.length
			? [{ person: { ...person, about: about[entry.id] ?? null }, candidates }]
			: [];
	});
	return page;
}
