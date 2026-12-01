// apps/web/src/lib/server/knowledge/account-board.server.ts
//
// The accounts board (/knowledge/accounts): every person with what is in each column (phone,
// LinkedIn, Instagram, Facebook), what the owner said they are not on, and which other rows are
// probably the same person. Reads with the caller's own client (RLS + owner filters), seven
// queries in parallel. Free: names, handles and employers, no model. Nothing merges here; the
// board calls the normal merge endpoint once the owner says "same".

import {
	ACCOUNT_PLATFORMS,
	buildAccountRows,
	isAccountPlatform,
	suggestAccounts,
	type AccountPlatform
} from '@buildos/shared-agent-ops/knowledge';
import type { AccountBoard, AccountBoardRow } from '$lib/components/knowledge/knowledge-client';
import { knowledgeDb } from './knowledge.server';

const PAGE = 1000;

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

type Json = Record<string, unknown> | null;

export async function loadAccountBoard(supabase: unknown, userId: string): Promise<AccountBoard> {
	const db = knowledgeDb(supabase);
	const { data: self, error: selfError } = await db
		.from('knowledge_entities')
		.select('id')
		.eq('owner_user_id', userId)
		.eq('is_self', true)
		.maybeSingle();
	if (selfError) throw selfError;
	const selfId = (self?.id as string | undefined) ?? null;

	const [people, works, facts, linkedinKeys, knows, absences, rejectedRows] = await Promise.all([
		readAll<{ id: string; name: string; summary: string | null }>(() =>
			db
				.from('knowledge_entities')
				.select('id, name, summary')
				.eq('owner_user_id', userId)
				.eq('kind', 'person')
				.eq('status', 'active')
				.eq('is_self', false)
				.order('id')
		),
		readAll<{ entity_id: string; object_entity_id: string | null }>(() =>
			db
				.from('knowledge_facts')
				.select('entity_id, object_entity_id')
				.eq('owner_user_id', userId)
				.eq('predicate', 'works_at')
				.eq('status', 'active')
				.order('id')
		),
		readAll<{
			entity_id: string;
			predicate: string;
			value_text: string | null;
			qualifiers: Json;
		}>(() =>
			db
				.from('knowledge_facts')
				.select('entity_id, predicate, value_text, qualifiers')
				.eq('owner_user_id', userId)
				.in('predicate', ['phone', 'profile_url'])
				.eq('status', 'active')
				.order('id')
		),
		readAll<{ entity_id: string; key_value: string }>(() =>
			db
				.from('knowledge_entity_keys')
				.select('entity_id, key_value')
				.eq('owner_user_id', userId)
				.eq('key_type', 'linkedin')
				.order('id')
		),
		selfId
			? readAll<{
					object_entity_id: string | null;
					qualifiers: Json;
					knowledge_fact_sources?: Array<{
						qualifiers: Json;
						source: { meta: Json } | null;
					}>;
				}>(() =>
					db
						.from('knowledge_facts')
						.select(
							'object_entity_id, qualifiers, knowledge_fact_sources(qualifiers,source:knowledge_sources(meta))'
						)
						.eq('entity_id', selfId)
						.eq('predicate', 'knows')
						.eq('status', 'active')
						.order('id')
				)
			: Promise.resolve([]),
		readAll<{ entity_id: string; platform: string }>(() =>
			db
				.from('knowledge_account_absences')
				.select('entity_id, platform')
				.eq('owner_user_id', userId)
				.order('entity_id')
		).catch((error) => {
			// Before the migration lands the board still works, just without "not on" answers.
			const code = (error as { code?: string })?.code;
			if (code === '42P01' || code === 'PGRST205') return [];
			throw error;
		}),
		readAll<{ entity_a: string; entity_b: string }>(() =>
			db
				.from('knowledge_merge_candidates')
				.select('entity_a, entity_b')
				.eq('owner_user_id', userId)
				.eq('status', 'rejected')
				.order('id')
		)
	]);

	const employers = new Map<string, string[]>();
	for (const w of works) {
		if (!w.object_entity_id) continue;
		const list = employers.get(w.entity_id);
		if (list) list.push(w.object_entity_id);
		else employers.set(w.entity_id, [w.object_entity_id]);
	}
	const rows = buildAccountRows({
		people: people.map((p) => ({ id: p.id, name: p.name, employerIds: employers.get(p.id) })),
		facts,
		linkedinKeys,
		knows: knows.flatMap((edge) => [
			edge,
			...(edge.knowledge_fact_sources ?? []).flatMap((c) => {
				const format = c.source?.meta?.format;
				const via =
					c.qualifiers?.via ??
					(
						{
							vcard: 'phone',
							google_csv: 'phone',
							linkedin_csv: 'linkedin',
							instagram_zip: 'instagram'
						} as Record<string, string>
					)[String(format)];
				return typeof via === 'string'
					? [
							{
								object_entity_id: edge.object_entity_id,
								qualifiers: { ...c.qualifiers, via }
							}
						]
					: [];
			})
		]),
		absences
	});
	const rejected = new Map<string, Set<string>>();
	for (const r of rejectedRows)
		for (const [a, b] of [
			[r.entity_a, r.entity_b],
			[r.entity_b, r.entity_a]
		] as const)
			rejected.set(a, (rejected.get(a) ?? new Set()).add(b));
	const suggestions = suggestAccounts(rows, rejected);

	const summaries = new Map(people.map((p) => [p.id, p.summary]));
	const linked = Object.fromEntries(ACCOUNT_PLATFORMS.map((p) => [p, 0])) as Record<
		AccountPlatform,
		number
	>;
	const pairs = new Set<string>();
	const out: AccountBoardRow[] = rows.map((row) => {
		for (const p of row.has) linked[p] += 1;
		const list = suggestions.get(row.id) ?? [];
		for (const s of list) pairs.add([row.id, s.id].sort().join('|'));
		return {
			id: row.id,
			name: row.name,
			summary: summaries.get(row.id) ?? null,
			has: row.has,
			weak: row.weak ?? [],
			values: row.values,
			handles: row.handles ?? {},
			absent: (row.absent ?? []).filter(isAccountPlatform),
			...(rejected.has(row.id) ? { different_from: [...rejected.get(row.id)!] } : {}),
			suggestions: list
		};
	});
	return {
		rows: out,
		counts: { people: out.length, to_review: pairs.size, linked }
	};
}
