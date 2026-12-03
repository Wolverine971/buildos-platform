// apps/web/src/routes/api/knowledge/entities/[id]/tree/server.test.ts
//
// GET /api/knowledge/entities/:id/tree (tasker 174).
//   failure                                              trigger
//   someone signed out reads who is tied to what         no session
//   a bad id reaches the database                        an id that is not a UUID
//   someone else's entry answers                         the reader finds nothing
//   a page the card asked for is not the page it gets    offset / limit in the query
//   a database without the tree breaks the card          the reader answers "unavailable"
import { beforeEach, describe, expect, it, vi } from 'vitest';

const readOrgContext = vi.fn();
const DB = { from: vi.fn(), rpc: vi.fn() };
vi.mock('@buildos/shared-agent-ops/knowledge', () => ({
	readOrgContext: (...args: unknown[]) => readOrgContext(...args)
}));
vi.mock('$lib/server/knowledge/knowledge.server', () => ({
	knowledgeDb: () => DB,
	UUID_PATTERN: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
}));

import { GET } from './+server';

const USER = '11111111-1111-4111-8111-111111111111';
const ORG = '44444444-4444-4444-8444-444444444444';
const CONTEXT = {
	center: { id: ORG, kind: 'org', name: 'Recon' },
	paths: [],
	orgs: [],
	links: [],
	people: [],
	people_total: 0,
	ties: [],
	suggestions: []
};

async function get(id: string, query = '', user: { id: string } | null = { id: USER }) {
	const url = new URL(`https://build-os.com/api/knowledge/entities/${id}/tree${query}`);
	const locals = { safeGetSession: async () => ({ user }), supabase: {} };
	const response = await GET({ params: { id }, url, locals } as any);
	return { status: response.status, body: await response.json() };
}

beforeEach(() => {
	readOrgContext.mockReset();
	readOrgContext.mockResolvedValue(CONTEXT);
});

describe('GET /api/knowledge/entities/:id/tree', () => {
	it('needs a session', async () => {
		expect((await get(ORG, '', null)).status).toBe(401);
		expect(readOrgContext).not.toHaveBeenCalled();
	});

	it('refuses an id that is not one before any read', async () => {
		expect((await get('recon')).status).toBe(400);
		expect(readOrgContext).not.toHaveBeenCalled();
	});

	it('reads as the signed-in user, first page by default', async () => {
		const answer = await get(ORG);
		expect(answer.status).toBe(200);
		expect(answer.body.data).toEqual(CONTEXT);
		expect(readOrgContext).toHaveBeenCalledWith(DB, USER, ORG, { limit: 30, offset: 0 });
	});

	it('passes the page asked for, and ignores one that is not a whole number', async () => {
		await get(ORG, '?offset=30&limit=50');
		expect(readOrgContext).toHaveBeenLastCalledWith(DB, USER, ORG, { limit: 50, offset: 30 });
		await get(ORG, '?offset=-5&limit=lots');
		expect(readOrgContext).toHaveBeenLastCalledWith(DB, USER, ORG, { limit: 30, offset: 0 });
	});

	it('is not found for an entry the reader cannot see', async () => {
		readOrgContext.mockResolvedValue(null);
		expect((await get(ORG)).status).toBe(404);
	});

	it('passes "unavailable" through so the card can fall back', async () => {
		readOrgContext.mockResolvedValue({ ...CONTEXT, unavailable: true });
		const answer = await get(ORG);
		expect(answer.status).toBe(200);
		expect(answer.body.data.unavailable).toBe(true);
	});

	it('answers a server error without the database message when the read fails', async () => {
		readOrgContext.mockRejectedValue(new Error('relation "knowledge_facts" is on fire'));
		const answer = await get(ORG);
		expect(answer.status).toBe(500);
		expect(JSON.stringify(answer.body)).not.toContain('on fire');
	});
});
