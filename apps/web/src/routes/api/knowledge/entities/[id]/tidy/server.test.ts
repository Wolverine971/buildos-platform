// apps/web/src/routes/api/knowledge/entities/[id]/tidy/server.test.ts
//
// GET and POST /api/knowledge/entities/:id/tidy (tasker 174). POST costs money.
//   failure                                              trigger
//   someone signed out starts a paid read                no session
//   a paid read starts for someone else's entry          the entry is not the caller's
//   a paid read starts for a person or a hidden entry    kind or status is wrong
//   the daily limit reads as a server error              the limit answers 429 with its words
import { beforeEach, describe, expect, it, vi } from 'vitest';

const runTidy = vi.fn();
const tidyRunsToday = vi.fn();
// Hoisted with the mock below, which needs the class before the imports run.
const { TidyLimitError } = vi.hoisted(() => ({ TidyLimitError: class extends Error {} }));
let entry: unknown = null;
const DB = {
	from: vi.fn(() => {
		const query: any = {
			select: () => query,
			eq: () => query,
			maybeSingle: async () => ({ data: entry, error: null })
		};
		return query;
	}),
	rpc: vi.fn()
};
vi.mock('$lib/server/knowledge/tidy.server', () => ({
	TIDY_DAILY_RUNS: 30,
	TIDY_ESTIMATE_USD: 0.002,
	TidyLimitError,
	runTidy: (...args: unknown[]) => runTidy(...args),
	tidyRunsToday: (...args: unknown[]) => tidyRunsToday(...args)
}));
vi.mock('$lib/supabase/admin', () => ({ createAdminSupabaseClient: () => ({ admin: true }) }));
vi.mock('$lib/server/knowledge/knowledge.server', () => ({
	knowledgeDb: (client: unknown) => ((client as any)?.admin ? client : DB),
	UUID_PATTERN: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
}));

import { GET, POST } from './+server';

const USER = '11111111-1111-4111-8111-111111111111';
const ORG = '44444444-4444-4444-8444-444444444444';

async function send(handler: any, id: string, user: { id: string } | null = { id: USER }) {
	const locals = { safeGetSession: async () => ({ user }), supabase: {} };
	const response = await handler({ params: { id }, locals } as any);
	return { status: response.status, body: await response.json() };
}

beforeEach(() => {
	runTidy.mockReset();
	tidyRunsToday.mockReset();
	entry = { id: ORG, kind: 'org', status: 'active' };
});

describe('POST /api/knowledge/entities/:id/tidy', () => {
	it('needs a session and a real id before anything is read or paid for', async () => {
		expect((await send(POST, ORG, null)).status).toBe(401);
		expect((await send(POST, 'usmc')).status).toBe(400);
		expect(runTidy).not.toHaveBeenCalled();
	});

	it("never starts a read for an entry that is not the caller's own active organization", async () => {
		entry = null;
		expect((await send(POST, ORG)).status).toBe(404);
		entry = { id: ORG, kind: 'person', status: 'active' };
		expect((await send(POST, ORG)).status).toBe(400);
		entry = { id: ORG, kind: 'org', status: 'hidden' };
		expect((await send(POST, ORG)).status).toBe(400);
		expect(runTidy).not.toHaveBeenCalled();
	});

	it('answers with the proposal and what it cost', async () => {
		runTidy.mockResolvedValue({ proposal: { looked_at: 65 }, cost_usd: 0.002, runs_left: 29 });
		const { status, body } = await send(POST, ORG);
		expect(status).toBe(200);
		expect(body.data).toEqual({ proposal: { looked_at: 65 }, cost_usd: 0.002, runs_left: 29 });
		expect(runTidy).toHaveBeenCalledWith(
			expect.objectContaining({ db: DB, userId: USER, entityId: ORG })
		);
	});

	it('says the daily limit in its own words', async () => {
		runTidy.mockRejectedValue(new TidyLimitError("You have used today's 30 tidy-ups."));
		const { status, body } = await send(POST, ORG);
		expect(status).toBe(429);
		expect(JSON.stringify(body)).toContain("You have used today's 30 tidy-ups.");
	});

	it('a failed read changes nothing and says so', async () => {
		runTidy.mockRejectedValue(new Error('provider timeout'));
		const { status, body } = await send(POST, ORG);
		expect(status).toBe(500);
		expect(JSON.stringify(body)).toContain('Nothing was changed');
	});
});

describe('GET /api/knowledge/entities/:id/tidy', () => {
	it('tells the screen how many are left and what one costs, for free', async () => {
		tidyRunsToday.mockResolvedValue(7);
		const { status, body } = await send(GET, ORG);
		expect(status).toBe(200);
		expect(body.data).toEqual({ runs_left: 23, daily_runs: 30, estimate_usd: 0.002 });
		expect(runTidy).not.toHaveBeenCalled();
		expect((await send(GET, ORG, null)).status).toBe(401);
	});
});
