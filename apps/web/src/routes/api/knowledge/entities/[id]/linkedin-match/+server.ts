// apps/web/src/routes/api/knowledge/entities/[id]/linkedin-match/+server.ts
/**
 * GET /api/knowledge/entities/:id/linkedin-match?q=matt
 *   The LinkedIn picker on a person's card: the user's LinkedIn people who look like this one
 *   (no `q`), or whose name starts with the typed words. Free (names and employers, no model).
 */
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import {
	knowledgeErrorResponse,
	knowledgeStoreFor,
	UUID_PATTERN
} from '$lib/server/knowledge/knowledge.server';
import { linkedInCandidatesFor } from '$lib/server/knowledge/linkedin-match.server';

export const GET: RequestHandler = async ({ params, url, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	if (!UUID_PATTERN.test(params.id)) return ApiResponse.badRequest('Invalid id');
	const query = (url.searchParams.get('q') ?? '').slice(0, 100);
	try {
		const store = knowledgeStoreFor(locals.supabase, user.id);
		const people = await linkedInCandidatesFor(
			locals.supabase,
			store,
			user.id,
			params.id,
			query
		);
		return ApiResponse.success({ people });
	} catch (error) {
		return knowledgeErrorResponse(error, 'Could not look for LinkedIn matches');
	}
};
