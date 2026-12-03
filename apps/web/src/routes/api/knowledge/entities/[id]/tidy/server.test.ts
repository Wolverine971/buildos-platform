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
const readWrongKind = vi.fn();
vi.mock('$lib/server/knowledge/wrong-kind.server', () => ({
	readWrongKind: (...args: unknown[]) => readWrongKind(...args)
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
	const url = new URL(`https://build-os.com/api/knowledge/entities/${id}/tidy`);
	const response = await handler({ params: { id }, locals, url } as any);
	return { status: response.status, body: await response.json() };
}

beforeEach(() => {
	runTidy.mockReset();
	tidyRunsToday.mockReset();
	readWrongKind.mockReset();
	readWrongKind.mockResolvedValue([]);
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

describe('POST /api/knowledge/entities/:id/tidy?stream=1', () => {
	const stream = async (id: string, user: { id: string } | null = { id: USER }) => {
		const url = new URL(`https://build-os.com/api/knowledge/entities/${id}/tidy?stream=1`);
		const locals = { safeGetSession: async () => ({ user }), supabase: {} };
		const response = await POST({ params: { id }, locals, url } as any);
		const text = await response.text();
		return {
			response,
			lines: text
				.trim()
				.split('\n\n')
				.map((frame) => JSON.parse(frame.replace(/^data: /, '')))
		};
	};

	it('sends each step as it happens, then the proposal', async () => {
		runTidy.mockImplementation(async (input: any) => {
			input.onProgress({ step: 'scan', organizations: 1145, found: 32 });
			input.onProgress({ step: 'gather', state: 'start', names: 1145 });
			return { proposal: { looked_at: 65 }, cost_usd: 0.002, runs_left: 29 };
		});
		const { response, lines } = await stream(ORG);
		expect(response.headers.get('content-type')).toContain('text/event-stream');
		expect(lines).toEqual([
			{ type: 'progress', step: 'scan', organizations: 1145, found: 32 },
			{ type: 'progress', step: 'gather', state: 'start', names: 1145 },
			{ type: 'done', data: { proposal: { looked_at: 65 }, cost_usd: 0.002, runs_left: 29 } }
		]);
	});

	it('ends with the reason in plain words when the run fails or the day is used up', async () => {
		runTidy.mockRejectedValueOnce(new TidyLimitError("You have used today's 30 tidy-ups."));
		expect((await stream(ORG)).lines).toEqual([
			{ type: 'error', status: 429, message: "You have used today's 30 tidy-ups." }
		]);
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		runTidy.mockRejectedValueOnce(new Error('provider timeout'));
		const failed = (await stream(ORG)).lines;
		expect(failed).toHaveLength(1);
		expect(failed[0]).toMatchObject({ type: 'error', status: 500 });
		expect(failed[0].message).toContain('Nothing was changed');
		expect(failed[0].message).not.toContain('provider timeout');
	});

	it('still refuses before any stream starts', async () => {
		const url = new URL(`https://build-os.com/api/knowledge/entities/${ORG}/tidy?stream=1`);
		const locals = { safeGetSession: async () => ({ user: null }), supabase: {} };
		expect((await POST({ params: { id: ORG }, locals, url } as any)).status).toBe(401);
		expect(runTidy).not.toHaveBeenCalled();
	});
});

describe('GET /api/knowledge/entities/:id/tidy', () => {
	it('tells the screen how many are left and what one costs, for free', async () => {
		tidyRunsToday.mockResolvedValue(7);
		const { status, body } = await send(GET, ORG);
		expect(status).toBe(200);
		expect(body.data).toEqual({
			runs_left: 23,
			daily_runs: 30,
			estimate_usd: 0.002,
			wrong_kind: null
		});
		expect(runTidy).not.toHaveBeenCalled();
		expect((await send(GET, ORG, null)).status).toBe(401);
	});

	it('says when this organization looks like a person you have, and shrugs off a failed check', async () => {
		tidyRunsToday.mockResolvedValue(0);
		const suspect = {
			org_id: ORG,
			org_name: 'Holland',
			people: [{ id: 'p', name: 'Steve Holland', rule: 'name_word', shared_records: 1 }]
		};
		readWrongKind.mockResolvedValue([suspect]);
		const { body } = await send(GET, ORG);
		expect(body.data.wrong_kind).toEqual(suspect);
		// Only this organization is checked, with the signed-in person's own client.
		expect(readWrongKind).toHaveBeenCalledWith(DB, USER, ORG);

		readWrongKind.mockRejectedValue(new Error('timeout'));
		const failed = await send(GET, ORG);
		expect(failed.status).toBe(200);
		expect(failed.body.data.wrong_kind).toBeNull();
	});
});
