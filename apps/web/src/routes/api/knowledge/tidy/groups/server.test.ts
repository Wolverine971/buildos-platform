// apps/web/src/routes/api/knowledge/tidy/groups/server.test.ts
//
// GET /api/knowledge/tidy/groups (tasker 174): look-alike organizations, grouped. Free.
//   failure                                                  trigger
//   a pair the owner called different keeps coming back      rejected pairs are excluded
//   the strip opens the tidy-up on the weakest name          the entry is the most-mentioned name
import { describe, expect, it, vi } from 'vitest';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORGS = [
	{ id: id(1), name: 'Marine Corps' },
	{ id: id(2), name: 'US Marine Corps' },
	{ id: id(3), name: 'United States Marine Corps' },
	{ id: id(4), name: 'Murtech' },
	{ id: id(5), name: 'Murtech, Inc' },
	{ id: id(6), name: 'Vercel' }
];
let rejected: Array<{ entity_a: string; entity_b: string }> = [];
const DB = {
	from: vi.fn((table: string) => {
		const query: any = {
			select: () => query,
			eq: () => query,
			in: () => query,
			order: () => query,
			limit: () => query,
			range: () => query,
			then: (resolve: any) =>
				resolve({
					data:
						table === 'knowledge_entities'
							? ORGS
							: table === 'knowledge_merge_candidates'
								? rejected
								: // "US Marine Corps" is the name the records use most.
									[
										{ entity_id: id(2) },
										{ entity_id: id(2) },
										{ entity_id: id(1) }
									],
					error: null
				})
		};
		return query;
	}),
	rpc: vi.fn()
};
vi.mock('$lib/server/knowledge/knowledge.server', () => ({ knowledgeDb: () => DB }));

import { GET } from './+server';

const get = async (user: { id: string } | null = { id: id(900) }) => {
	const response = await GET({
		locals: { safeGetSession: async () => ({ user }), supabase: {} }
	} as any);
	return { status: response.status, body: await response.json() };
};

describe('GET /api/knowledge/tidy/groups', () => {
	it('needs a session', async () => {
		expect((await get(null)).status).toBe(401);
	});

	it('groups look-alikes, biggest first, and starts each from the most-mentioned name', async () => {
		rejected = [];
		const { status, body } = await get();
		expect(status).toBe(200);
		expect(body.data.total).toBe(2);
		expect(body.data.groups[0]).toEqual({
			entry_id: id(2),
			names: ['Marine Corps', 'United States Marine Corps', 'US Marine Corps'],
			size: 3
		});
		expect(body.data.groups[1].names).toEqual(['Murtech', 'Murtech, Inc']);
	});

	it('a pair the owner called different no longer forms a group', async () => {
		rejected = [{ entity_a: id(4), entity_b: id(5) }];
		const { body } = await get();
		expect(body.data.total).toBe(1);
	});
});
