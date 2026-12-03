// apps/worker/tests/agentRunProposalExpiry.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../src/lib/supabase', () => ({ supabase: { from: mocks.from } }));

import {
	expireUnreviewedProposals,
	UNREVIEWED_PROPOSAL_EXPIRED_ERROR
} from '../src/workers/agent-run/agentRunProposalExpiry';

/** A chainable query that records every filter and resolves to `result`. */
function query(result: unknown) {
	const calls: Array<[string, unknown[]]> = [];
	const chain: Record<string, unknown> = {
		calls,
		then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve)
	};
	for (const method of ['select', 'update', 'eq', 'is', 'lt', 'in', 'order', 'limit']) {
		chain[method] = (...args: unknown[]) => {
			calls.push([method, args]);
			return chain;
		};
	}
	return chain as typeof chain & { calls: Array<[string, unknown[]]> };
}

const NOW = new Date('2026-12-03T00:00:00.000Z');

describe('expireUnreviewedProposals', () => {
	beforeEach(() => mocks.from.mockReset());

	it('closes only runs that waited more than 14 days and are not mid-approval', async () => {
		const read = query({ data: [{ id: 'run-1' }, { id: 'run-2' }], error: null });
		const write = query({ data: [{ id: 'run-1' }, { id: 'run-2' }], error: null });
		mocks.from.mockReturnValueOnce(read).mockReturnValueOnce(write);

		expect(await expireUnreviewedProposals(NOW)).toEqual({ expired: 2 });

		expect(read.calls).toContainEqual(['eq', ['status', 'proposal_ready']]);
		expect(read.calls).toContainEqual(['is', ['commit_started_at', null]]);
		expect(read.calls).toContainEqual(['lt', ['created_at', '2026-11-19T00:00:00.000Z']]);
		expect(write.calls).toContainEqual([
			'update',
			[
				{
					status: 'cancelled',
					error: UNREVIEWED_PROPOSAL_EXPIRED_ERROR,
					completed_at: NOW.toISOString()
				}
			]
		]);
		expect(write.calls).toContainEqual(['in', ['id', ['run-1', 'run-2']]]);
		// The write re-checks the state, so a review that lands in between wins.
		expect(write.calls).toContainEqual(['eq', ['status', 'proposal_ready']]);
		expect(write.calls).toContainEqual(['is', ['commit_started_at', null]]);
	});

	it('writes nothing when no run is old enough, and reports a read error', async () => {
		mocks.from.mockReturnValueOnce(query({ data: [], error: null }));
		expect(await expireUnreviewedProposals(NOW)).toEqual({ expired: 0 });
		expect(mocks.from).toHaveBeenCalledTimes(1);

		mocks.from.mockReturnValueOnce(query({ data: null, error: { message: 'boom' } }));
		expect(await expireUnreviewedProposals(NOW)).toEqual({ expired: 0, error: 'boom' });
	});
});
