// apps/web/src/routes/api/agent-runs/[id]/revise/+server.ts
//
// Send a job's proposed changes back with a note: the proposal is dismissed and a
// revision run starts, which brings a new proposal back for review
// ($lib/server/agent-runs/revise.ts).
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { reviseAgentRun } from '$lib/server/agent-runs/revise';

export const config = { maxDuration: 60 };

export const POST: RequestHandler = async ({ params, request, locals: { safeGetSession } }) => {
	const { user } = await safeGetSession();
	if (!user) return ApiResponse.unauthorized();

	const payload = await request.json().catch(() => null);
	const outcome = await reviseAgentRun({
		admin: createAdminSupabaseClient(),
		userId: user.id,
		runId: params.id,
		note: payload?.note
	});
	if (!outcome.ok) return ApiResponse.error(outcome.message, outcome.status, outcome.code);
	return ApiResponse.success({
		run_id: outcome.runId,
		revision_run_id: outcome.revisionRunId
	});
};
