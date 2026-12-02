// apps/web/src/routes/api/onto/assets/[id]/ocr/reprocess/server.test.ts
import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from './+server';

const ports = vi.hoisted(() => ({ rpc: vi.fn(), access: vi.fn() }));
vi.mock('$lib/supabase/admin', () => ({ createAdminSupabaseClient: () => ({ rpc: ports.rpc }) }));
vi.mock('../../../shared', () => ({ ensureAssetAccess: ports.access }));

function reprocess(force: unknown) {
	return POST({
		params: { id: 'asset' },
		locals: { supabase: {}, safeGetSession: async () => ({ user: { id: 'requester' } }) },
		request: new Request('https://test.invalid', {
			method: 'POST',
			body: JSON.stringify({ force_overwrite: force })
		})
	} as unknown as Parameters<typeof POST>[0]);
}

beforeEach(() => {
	vi.clearAllMocks();
	ports.access.mockResolvedValue({ asset: { project_id: 'project', ocr_version: 4 } });
	ports.rpc.mockResolvedValue({ data: 'public-job-id', error: null });
});

// Failure: a fresh read overwrites a correction without the user's explicit choice.
// Trigger: ordinary re-read, explicit overwrite, or an untyped "false" from a client.
// Expected: a single version-bound request with the session user and exact boolean, or early rejection.
it.each([false, true, 'false'])('authorizes a re-read for force=%j', async (force) => {
	const response = await reprocess(force);
	if (typeof force !== 'boolean') {
		expect(response.status).toBe(400);
		expect(ports.rpc).not.toHaveBeenCalled();
		return;
	}
	expect(response.status).toBe(200);
	expect(ports.access).toHaveBeenCalledWith({}, 'asset', 'requester', 'write');
	expect(ports.rpc).toHaveBeenCalledExactlyOnceWith('enqueue_asset_ocr_read', {
		p_asset_id: 'asset',
		p_project_id: 'project',
		p_user_id: 'requester',
		p_expected_version: 4,
		p_reprocess: true,
		p_force_overwrite: force
	});
	expect((await response.json()).data).toMatchObject({ queued: true, jobId: 'public-job-id' });
});
