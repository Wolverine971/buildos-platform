// apps/web/src/routes/api/knowledge/tidy/apply/+server.ts
//
// Apply the tidy-up the owner approved (tasker 174): merges, filings, renames and hides, as one
// batch that Undo can put back. Free: no model. Only the owner's own organizations.
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import {
	TidyInputError,
	TidyStoreError,
	applyTidy,
	parseTidyApplyInput
} from '@buildos/shared-agent-ops/knowledge';
import {
	knowledgeDb,
	knowledgeErrorResponse,
	knowledgeStoreFor
} from '$lib/server/knowledge/knowledge.server';
import { widenTagsToName } from '$lib/server/knowledge/tag-widening.server';

export const config = { maxDuration: 60 };

export const POST: RequestHandler = async ({ request, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return ApiResponse.badRequest('Invalid JSON');
	}
	try {
		const input = parseTidyApplyInput(body);
		const db = knowledgeDb(locals.supabase);
		const result = await applyTidy(
			{ db, store: knowledgeStoreFor(locals.supabase, user.id) as never, userId: user.id },
			input
		);
		// A merged card now owns the folded entries' tags; widen any that sat on part of its
		// name. Best effort, the same as after a single merge.
		for (const id of result.kept_ids)
			await widenTagsToName(db, user.id, id).catch((error) => {
				console.warn('[knowledge] widening tags after tidy failed', error);
			});
		return ApiResponse.success(result);
	} catch (error) {
		if (error instanceof TidyInputError) return ApiResponse.badRequest(error.message);
		if (error instanceof TidyStoreError && error.code === 'INVALID')
			return ApiResponse.badRequest(error.message);
		return knowledgeErrorResponse(error, 'Could not apply the tidy-up');
	}
};
