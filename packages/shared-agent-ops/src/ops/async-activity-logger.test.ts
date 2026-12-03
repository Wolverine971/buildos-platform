// packages/shared-agent-ops/src/ops/async-activity-logger.test.ts
import { describe, expect, it, vi } from 'vitest';
import { logArchiveAsync, logUpdateAsync } from './async-activity-logger';

function fakeSupabase() {
	const insert = vi.fn(async () => ({ error: null }));
	return { client: { from: vi.fn(() => ({ insert })) } as any, insert };
}

describe('archive marker on activity rows', () => {
	it('marks an update whose archived_at went from empty to set', async () => {
		const { client, insert } = fakeSupabase();
		await logUpdateAsync(
			client,
			'p1',
			'task',
			't1',
			{ title: 'Old', archived_at: null },
			{ title: 'Old', archived_at: '2026-12-03T00:41:20Z' },
			'u1',
			'agent_call'
		);
		expect(insert.mock.calls[0][0]).toMatchObject({
			action: 'updated',
			after_data: { title: 'Old', archive_change: 'archived' }
		});
	});

	it('marks a restore, and leaves plain updates alone', async () => {
		const { client, insert } = fakeSupabase();
		await logUpdateAsync(
			client,
			'p1',
			'task',
			't1',
			{ archived_at: '2026-12-01' },
			{ archived_at: null },
			'u1'
		);
		await logUpdateAsync(client, 'p1', 'task', 't1', { title: 'a' }, { title: 'b' }, 'u1');
		expect(insert.mock.calls[0][0].after_data.archive_change).toBe('restored');
		expect(insert.mock.calls[1][0].after_data).toEqual({ title: 'b' });
	});

	it('logs a board archive as a marked delete that keeps the title', async () => {
		const { client, insert } = fakeSupabase();
		await logArchiveAsync(client, 'p1', 'task', 't1', { title: 'Old' }, 'u1', 'form');
		expect(insert.mock.calls[0][0]).toMatchObject({
			action: 'deleted',
			before_data: { title: 'Old' },
			after_data: { title: 'Old', archive_change: 'archived' }
		});
	});
});
