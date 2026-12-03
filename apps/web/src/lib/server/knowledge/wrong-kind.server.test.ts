// apps/web/src/lib/server/knowledge/wrong-kind.server.test.ts
//
// readWrongKind (tasker 174): "Saved as the wrong kind?" from the owner's own rows, no model.
//   failure                                                  trigger
//   it reads every record link in the graph (slow, costly)   links read beyond the paired ids
//   a pair answered "It's an organization" comes back        rejected pairs not excluded
//   a one-word organization is called a person by name alone no shared record required
import { describe, expect, it } from 'vitest';
import { readWrongKind } from './wrong-kind.server';

const USER = 'user-1';
const ENTRIES = [
	{ id: 'holland', kind: 'org', name: 'Holland' },
	{ id: 'steve', kind: 'person', name: 'Steve Holland' },
	{ id: 'grace', kind: 'org', name: 'Grace' },
	{ id: 'mia', kind: 'person', name: 'Mia Grace' },
	{ id: 'vercel', kind: 'org', name: 'Vercel' }
];
const LINKS = [
	{ entity_id: 'holland', record_kind: 'document', record_id: 'd1' },
	{ entity_id: 'steve', record_kind: 'document', record_id: 'd1' },
	{ entity_id: 'mia', record_kind: 'task', record_id: 't1' },
	{ entity_id: 'vercel', record_kind: 'task', record_id: 't1' }
];

function fakeDb(rejected: Array<{ entity_a: string; entity_b: string }> = []) {
	const reads: Array<{ table: string; filters: Record<string, unknown> }> = [];
	const from = (table: string) => {
		const filters: Record<string, unknown> = {};
		reads.push({ table, filters });
		const rows = () => {
			if (table === 'knowledge_entities') return ENTRIES;
			if (table === 'knowledge_merge_candidates')
				return rejected.filter((r) => (filters.entity_a as string[]).includes(r.entity_a));
			return LINKS.filter((l) => (filters.entity_id as string[]).includes(l.entity_id));
		};
		const query: any = {
			select: () => query,
			eq: (key: string, value: unknown) => ((filters[key] = value), query),
			in: (key: string, value: unknown) => ((filters[key] = value), query),
			order: () => query,
			range: () => query,
			limit: () => query,
			then: (resolve: any) => resolve({ data: rows(), error: null })
		};
		return query;
	};
	return { db: { from, rpc: () => null }, reads };
}

describe('readWrongKind', () => {
	it('finds the organization that is a person, reading links only for paired entries', async () => {
		const { db, reads } = fakeDb();
		expect(await readWrongKind(db, USER)).toEqual([
			{
				org_id: 'holland',
				org_name: 'Holland',
				people: [
					{ id: 'steve', name: 'Steve Holland', rule: 'name_word', shared_records: 1 }
				]
			}
		]);
		const links = reads.find((r) => r.table === 'knowledge_record_links')!;
		expect([...(links.filters.entity_id as string[])].sort()).toEqual([
			'grace',
			'holland',
			'mia',
			'steve'
		]);
		expect(reads.every((r) => r.filters.owner_user_id === USER)).toBe(true);
	});

	it('never asks again about a pair called different', async () => {
		const { db } = fakeDb([{ entity_a: 'holland', entity_b: 'steve' }]);
		expect(await readWrongKind(db, USER)).toEqual([]);
	});

	it('reads nothing more when no name pairs up', async () => {
		const { db, reads } = fakeDb();
		expect(await readWrongKind(db, USER, 'vercel')).toEqual([]);
		expect(reads.map((r) => r.table)).toEqual(['knowledge_entities']);
	});
});
