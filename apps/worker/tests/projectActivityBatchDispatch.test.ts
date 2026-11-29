// apps/worker/tests/projectActivityBatchDispatch.test.ts
import { beforeEach, expect, it, vi } from 'vitest';
import { workerMemoryTables } from './helpers/workerMemoryTables';
import { processProjectActivityBatchFlushJob } from '../src/workers/notification/projectActivityBatchWorker';
const io = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock('@buildos/supabase-client', () => ({ createServiceClient: () => io }));
const job = { userId: 'recipient', data: { batch_id: 'batch' } } as any;
beforeEach(() => {
	vi.resetAllMocks();
	io.from.mockImplementation(
		workerMemoryTables({
			project_notification_batches: [
				{ id: 'batch', recipient_user_id: 'recipient', users: { deletion_status: null } }
			],
			users: [{ id: 'recipient', deletion_status: null }]
		}).from
	);
	io.rpc.mockResolvedValue({ data: [{ status: 'flushed' }], error: null });
});

// Failure: a stale job flushes another recipient's batch.
// Trigger: a foreign or missing batch ID is queued under a valid user.
// Expected: no flush call for either record.
it.each(['foreign', 'missing', 'deleted'])('leaves a %s batch alone', async (change) => {
	if (change === 'deleted')
		io.from.mockImplementation(
			workerMemoryTables({
				project_notification_batches: [
					{
						id: 'batch',
						recipient_user_id: 'recipient',
						users: { deletion_status: 'processing' }
					}
				]
			}).from
		);
	await processProjectActivityBatchFlushJob(
		change === 'foreign'
			? { ...job, userId: 'other' }
			: change === 'missing'
				? { ...job, data: { batch_id: 'gone' } }
				: job
	);
	expect(io.rpc).not.toHaveBeenCalled();
});

// Failure: a batch job completes when its flush never succeeded.
// Trigger: missing metadata, a rejected RPC, an empty result, or a failed database outcome.
// Expected: the processor rejects and only valid requests reach the RPC.
it.each(['no_id', 'error', 'empty', 'failed'])(
	'propagates a batch failure (%s)',
	async (change) => {
		io.rpc.mockResolvedValue(
			change === 'error'
				? { error: { message: 'offline' } }
				: { data: change === 'empty' ? [] : [{ status: 'failed', message: 'empty batch' }] }
		);
		await expect(
			processProjectActivityBatchFlushJob(change === 'no_id' ? { ...job, data: {} } : job)
		).rejects.toThrow();
		expect(io.rpc).toHaveBeenCalledTimes(change === 'no_id' ? 0 : 1);
	}
);
