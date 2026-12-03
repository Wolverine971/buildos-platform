// apps/worker/tests/projectContextSnapshotFreshness.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	processProjectContextSnapshotJob,
	queueProjectContextSnapshot
} from '../src/workers/ontology/projectContextSnapshotWorker';
import { classifyQueueError } from '../src/lib/queueErrors';

const mocks = vi.hoisted(() => ({
	from: vi.fn(),
	rpc: vi.fn(),
	projectRow: { state_key: 'active' } as Record<string, unknown> | null,
	inserts: [] as Array<{ table: string; row: unknown }>
}));
vi.mock('../src/lib/supabase', () => ({ supabase: mocks }));

describe('snapshot cache invalidation', () => {
	it('keeps a new chat revision separate from an older queued project snapshot', async () => {
		mocks.rpc.mockResolvedValue({ error: null });
		await queueProjectContextSnapshot({ projectId: 'project', userId: 'user' });
		await queueProjectContextSnapshot({
			projectId: 'project',
			userId: 'user',
			force: true,
			revisionKey: 'classified-session-job'
		});
		expect(mocks.rpc.mock.calls.map(([, args]) => args.p_dedup_key)).toEqual([
			'project-context-snapshot-project',
			'project-context-snapshot-project-classified-session-job'
		]);
		expect(mocks.rpc.mock.calls[1]?.[1].p_metadata.force).toBe(true);
	});
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.projectRow = { state_key: 'active' };
		mocks.inserts = [];
		mocks.from.mockImplementation((table: string) => {
			const query = {
				select: vi.fn(),
				eq: vi.fn(),
				maybeSingle: vi.fn(),
				insert: vi.fn((row: unknown) => {
					mocks.inserts.push({ table, row });
					return Promise.resolve({ error: null });
				})
			};
			query.select.mockReturnValue(query);
			query.eq.mockReturnValue(query);
			query.maybeSingle.mockResolvedValue({
				data:
					table === 'onto_projects'
						? mocks.projectRow
						: { computed_at: new Date().toISOString() },
				error: null
			});
			return query;
		});
		// Stop at the graph fetch; this test exercises the real TTL decision.
		mocks.rpc.mockResolvedValue({ error: { message: 'graph-fetch-reached' } });
	});
	it('retains the read-cache TTL for ordinary refreshes', async () => {
		const job = {
			id: 'snapshot',
			userId: 'user',
			data: { projectId: 'project', force: false },
			log: vi.fn()
		} as unknown as Parameters<typeof processProjectContextSnapshotJob>[0];
		expect(await processProjectContextSnapshotJob(job)).toMatchObject({ skipped: true });
		expect(mocks.rpc).not.toHaveBeenCalled();
	});
	it('rebuilds a recent snapshot for forced chat-close work', async () => {
		const job = {
			id: 'snapshot',
			userId: 'user',
			data: { projectId: 'project', force: true, reason: 'chat_session_close' },
			log: vi.fn()
		} as unknown as Parameters<typeof processProjectContextSnapshotJob>[0];
		await expect(processProjectContextSnapshotJob(job)).rejects.toThrow('graph-fetch-reached');
		expect(mocks.rpc).toHaveBeenCalledWith('load_project_graph_context', {
			p_project_id: 'project'
		});
	});
	it('finishes quietly, without a retry, when the project was deleted after queueing', async () => {
		mocks.projectRow = null;
		const job = {
			id: 'snapshot',
			userId: 'user',
			data: { projectId: 'deleted-project', force: true },
			log: vi.fn()
		} as unknown as Parameters<typeof processProjectContextSnapshotJob>[0];
		await expect(processProjectContextSnapshotJob(job)).resolves.toMatchObject({
			success: true,
			skipped: true,
			reason: 'project_not_found'
		});
		expect(mocks.rpc).not.toHaveBeenCalled();
		// A metrics row would hit the deleted project's foreign key.
		expect(mocks.inserts).toEqual([]);
	});
	it('fails a job with no project id once instead of retrying it', async () => {
		const job = {
			id: 'snapshot',
			userId: 'user',
			data: { force: false },
			log: vi.fn()
		} as unknown as Parameters<typeof processProjectContextSnapshotJob>[0];
		const error = await processProjectContextSnapshotJob(job).catch((caught) => caught);
		expect(classifyQueueError(error)).toMatchObject({
			kind: 'permanent',
			code: 'invalid_job_payload'
		});
		expect(mocks.from).not.toHaveBeenCalled();
	});
});
