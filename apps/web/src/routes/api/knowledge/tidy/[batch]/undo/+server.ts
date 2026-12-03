// apps/web/src/routes/api/knowledge/tidy/[batch]/undo/+server.ts
//
// Undo one tidy-up batch (tasker 174): hides, renames, filings and merges are put back,
// newest first. Free: no model.
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { TidyStoreError, undoTidy } from '@buildos/shared-agent-ops/knowledge';
import {
	knowledgeDb,
	knowledgeErrorResponse,
	knowledgeStoreFor,
	UUID_PATTERN
} from '$lib/server/knowledge/knowledge.server';

export const config = { maxDuration: 60 };

export const POST: RequestHandler = async ({ params, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	if (!UUID_PATTERN.test(params.batch)) return ApiResponse.badRequest('Invalid id');
	try {
		const result = await undoTidy(
			{
				db: knowledgeDb(locals.supabase),
				store: knowledgeStoreFor(locals.supabase, user.id) as never,
				userId: user.id
			},
			params.batch
		);
		return ApiResponse.success(result);
	} catch (error) {
		if (error instanceof TidyStoreError) {
			if (error.code === 'NOT_FOUND') return ApiResponse.notFound('Tidy-up');
			if (error.code === 'INVALID' || error.code === 'UNAVAILABLE')
				return ApiResponse.badRequest(error.message);
		}
		return knowledgeErrorResponse(error, 'Could not undo the tidy-up');
	}
};
