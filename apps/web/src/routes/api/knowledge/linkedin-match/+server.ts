// apps/web/src/routes/api/knowledge/linkedin-match/+server.ts
/**
 * GET /api/knowledge/linkedin-match?count=1        → { phone_only, matchable } only
 * GET /api/knowledge/linkedin-match?skip=a,b,c     → the next phone contacts with a likely
 *                                                     LinkedIn twin, likeliest first, each with
 *                                                     up to three candidates and what tells them
 *                                                     apart. `skip` = ones skipped this session.
 * Free (names and employers, no model). Merging goes through POST /api/knowledge/merge.
 */
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import {
	knowledgeErrorResponse,
	knowledgeStoreFor,
	UUID_PATTERN
} from '$lib/server/knowledge/knowledge.server';
import { linkedInQueuePage } from '$lib/server/knowledge/linkedin-match.server';

const MAX_SKIP = 300;

export const GET: RequestHandler = async ({ url, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	const skip = (url.searchParams.get('skip') ?? '')
		.split(',')
		.filter((id) => UUID_PATTERN.test(id))
		.slice(0, MAX_SKIP);
	try {
		const store = knowledgeStoreFor(locals.supabase, user.id);
		return ApiResponse.success(
			await linkedInQueuePage(locals.supabase, store, user.id, {
				skip: new Set(skip),
				countOnly: url.searchParams.get('count') === '1'
			})
		);
	} catch (error) {
		return knowledgeErrorResponse(error, 'Could not look for LinkedIn matches');
	}
};
