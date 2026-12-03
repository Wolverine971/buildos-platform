// apps/web/src/routes/api/chat/proposal-cards/[id]/details/+server.ts
//
// GET ?session_id=  (proposal-card rail)
//
// The text that belongs to a card and is too large to ride on it: for the document changes
// card, each document's before and after and the comparison written before the draft. The
// card in the chat carries only fingerprints of this text; the browser asks for it when a
// row is opened. Read-only. Answers only the person whose chat turn made the card, and only
// while they can still read the project.
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { readProposalCardDetails } from '$lib/server/proposal-cards/proposal-card.service';
import { isUuid, proposalCardFailureResponse } from '$lib/server/proposal-cards/proposal-card-http';

export const GET: RequestHandler = async ({ params, locals, url }) => {
	const { user } = await locals.safeGetSession();
	if (!user?.id) return ApiResponse.unauthorized();
	if (!isUuid(params.id)) return ApiResponse.badRequest('Invalid card ID');
	const sessionId = url.searchParams.get('session_id');
	if (!isUuid(sessionId)) return ApiResponse.badRequest('session_id is required');

	const result = await readProposalCardDetails({
		cardId: params.id,
		sessionId,
		userId: user.id,
		userClient: locals.supabase,
		admin: createAdminSupabaseClient()
	});
	if (!result.ok) return proposalCardFailureResponse(result);
	return ApiResponse.success({ details: result.details });
};
