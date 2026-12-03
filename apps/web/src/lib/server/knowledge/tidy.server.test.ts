// apps/web/src/lib/server/knowledge/tidy.server.test.ts
//
// The paid half of Tidy up (tasker 174).
//   failure                                            trigger
//   someone runs it all day                            the daily limit is checked before any read
//   a read retries or falls back and costs twice       every read is one capped attempt
//   the spend hides in the ledger                      each read names its own operation
//   the limit silently stops counting                  the ledger cannot be read: refuse
import { beforeEach, describe, expect, it, vi } from 'vitest';

const proposeTidy = vi.fn();
const readTidyGraphRows = vi.fn();
vi.mock('@buildos/shared-agent-ops/knowledge', () => ({
	buildTidyGraph: (rows: unknown) => ({ rows }),
	readTidyGraphRows: (...args: unknown[]) => readTidyGraphRows(...args),
	proposeTidy: (...args: unknown[]) => proposeTidy(...args)
}));
vi.mock('$lib/services/smart-llm-service', () => ({ SmartLLMService: class {} }));

import { TIDY_DAILY_RUNS, TidyLimitError, runTidy, tidyRunsToday } from './tidy.server';

const USER = '11111111-1111-4111-8111-111111111111';
const ORG = '44444444-4444-4444-8444-444444444444';

function ledger(count: number | null, error: unknown = null) {
	const filters: Record<string, unknown> = {};
	const query: any = {
		select: () => query,
		eq: (key: string, value: unknown) => ((filters[key] = value), query),
		gte: (key: string, value: unknown) => ((filters[key] = value), query),
		then: (resolve: any) => resolve({ count, error })
	};
	return { admin: { from: vi.fn(() => query), rpc: vi.fn() }, filters };
}

beforeEach(() => {
	proposeTidy.mockReset();
	readTidyGraphRows.mockReset();
	readTidyGraphRows.mockResolvedValue({ orgs: [], facts: [], links: [] });
});

describe('runTidy', () => {
	it("counts today's runs by the gather read, for this person only", async () => {
		const { admin, filters } = ledger(4);
		expect(await tidyRunsToday(admin, USER)).toBe(4);
		expect(filters.user_id).toBe(USER);
		expect(filters.operation_type).toBe('knowledge_tidy_gather');
		expect(String(filters.request_started_at)).toMatch(/T00:00:00\.000Z$/);
	});

	it('refuses at the daily limit before reading anything', async () => {
		const { admin } = ledger(TIDY_DAILY_RUNS);
		await expect(
			runTidy({ db: {} as never, admin, userId: USER, entityId: ORG, llm: {} as never })
		).rejects.toBeInstanceOf(TidyLimitError);
		expect(readTidyGraphRows).not.toHaveBeenCalled();
		expect(proposeTidy).not.toHaveBeenCalled();
	});

	it('refuses when the ledger cannot be read', async () => {
		const { admin } = ledger(null, { message: 'down' });
		await expect(
			runTidy({ db: {} as never, admin, userId: USER, entityId: ORG, llm: {} as never })
		).rejects.toThrow(/usage/);
		expect(proposeTidy).not.toHaveBeenCalled();
	});

	it('makes each read one capped attempt on the fast model and adds up the cost', async () => {
		const { admin } = ledger(2);
		const getJSONResponse = vi.fn(async (options: any) => {
			await options.onUsage({ totalCost: 0.001 });
			return { ok: options.operationType };
		});
		proposeTidy.mockImplementation(async (_graph, _id, ask) => {
			await ask('gather', { system: 'S1', user: 'U1' });
			await ask('sort', { system: 'S2', user: 'U2' });
			await ask('names', { system: 'S3', user: 'U3' });
			return { looked_at: 3 };
		});
		const run = await runTidy({
			db: { marker: 'user client' } as never,
			admin,
			userId: USER,
			entityId: ORG,
			llm: { getJSONResponse } as never
		});
		expect(readTidyGraphRows).toHaveBeenCalledWith({ marker: 'user client' }, USER);
		expect(run.proposal).toEqual({ looked_at: 3 });
		expect(run.cost_usd).toBeCloseTo(0.003);
		expect(run.runs_left).toBe(TIDY_DAILY_RUNS - 3);
		const calls = getJSONResponse.mock.calls.map(([options]) => options);
		expect(calls.map((c) => c.operationType)).toEqual([
			'knowledge_tidy_gather',
			'knowledge_tidy_sort',
			'knowledge_tidy_names'
		]);
		for (const call of calls) {
			expect(call).toMatchObject({
				userId: USER,
				profile: 'fast',
				reasoning: { enabled: false }
			});
			expect(call.spendLimit.maxCostUsd).toBeLessThanOrEqual(0.01);
			// A capped request is one attempt: no retry options may ride along.
			expect(call.validation).toBeUndefined();
			expect(call.models).toBeUndefined();
		}
		expect(calls[0]).toMatchObject({ systemPrompt: 'S1', userPrompt: 'U1' });
	});
});
