// apps/web/src/routes/api/knowledge/accounts/+server.ts
/**
 * GET /api/knowledge/accounts → the accounts board: every person with what is in each column
 * (phone, LinkedIn, Instagram, Facebook), what the owner said they are not on, and up to three
 * rows that are probably the same person. Free (names, handles, employers; no model). "Same"
 * goes through POST /api/knowledge/merge, "Not them" through PATCH /api/knowledge/merge, and
 * "Not on X" through POST /api/knowledge/accounts/absent.
 */
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { knowledgeErrorResponse } from '$lib/server/knowledge/knowledge.server';
import { loadAccountBoard } from '$lib/server/knowledge/account-board.server';

export const GET: RequestHandler = async ({ locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	try {
		return ApiResponse.success(await loadAccountBoard(locals.supabase, user.id));
	} catch (error) {
		return knowledgeErrorResponse(error, 'Could not load your accounts');
	}
};
