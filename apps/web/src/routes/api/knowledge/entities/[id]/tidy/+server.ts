// apps/web/src/routes/api/knowledge/entities/[id]/tidy/+server.ts
//
// "Tidy up around this organization" (tasker 174).
//   GET   free: how many runs are left today and what one costs, for the screen before the press.
//   POST  PAID: two or three small model reads; answers with a proposal. Changes nothing.
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { knowledgeDb, UUID_PATTERN } from '$lib/server/knowledge/knowledge.server';
import {
	TIDY_DAILY_RUNS,
	TIDY_ESTIMATE_USD,
	TidyLimitError,
	runTidy,
	tidyRunsToday
} from '$lib/server/knowledge/tidy.server';

// The sort read takes about 20 seconds on a large family.
export const config = { maxDuration: 120 };

export const GET: RequestHandler = async ({ params, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	if (!UUID_PATTERN.test(params.id)) return ApiResponse.badRequest('Invalid id');
	try {
		const used = await tidyRunsToday(knowledgeDb(createAdminSupabaseClient()), user.id);
		return ApiResponse.success({
			runs_left: Math.max(0, TIDY_DAILY_RUNS - used),
			daily_runs: TIDY_DAILY_RUNS,
			estimate_usd: TIDY_ESTIMATE_USD
		});
	} catch (error) {
		return ApiResponse.internalError(error, "Could not check today's tidy-ups");
	}
};

export const POST: RequestHandler = async ({ params, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	if (!UUID_PATTERN.test(params.id)) return ApiResponse.badRequest('Invalid id');
	const db = knowledgeDb(locals.supabase);
	try {
		const { data: entry, error } = await db
			.from('knowledge_entities')
			.select('id, kind, status')
			.eq('id', params.id)
			.eq('owner_user_id', user.id)
			.maybeSingle();
		if (error) return ApiResponse.databaseError(error);
		if (!entry) return ApiResponse.notFound('Entry');
		if (entry.kind !== 'org' || entry.status !== 'active')
			return ApiResponse.badRequest('Tidy up works on your own organizations.');
		const run = await runTidy({
			db,
			admin: knowledgeDb(createAdminSupabaseClient()),
			userId: user.id,
			entityId: params.id
		});
		return ApiResponse.success(run);
	} catch (error) {
		if (error instanceof TidyLimitError) return ApiResponse.error(error.message, 429);
		return ApiResponse.internalError(
			error,
			'The read did not finish, so there is nothing to review. Nothing was changed.'
		);
	}
};
