// apps/web/src/routes/api/onto/projects/[id]/join-request/+server.ts
//
// "Ask to join" a nested project the viewer isn't in (tasker 177). Only members of
// its parent can see it or ask; for anyone else every answer reads as "nothing here".
//
// GET    → { status: 'locked', project_name, parent_id, parent_name, owner_name, request }
//          or { status: 'none' }. Used by the 403 page for a direct link.
// POST   { note? } → asks the nested project's owner (bell + email). Answers with
//          status sent | already_pending | declined_recently | rate_limited | not_found
//          and a plain sentence to show.
// DELETE → cancels a waiting request.
//
// The RPCs check auth.uid() and membership themselves; this runs on the user's client.

import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { asRecord, peopleRpcErrorResponse } from '$lib/server/people/people-api';
import { sendPeopleRequestReceivedEmail } from '$lib/server/people/people-emails';
import { joinRequestOutcome, readNestedJoinState } from '$lib/components/project/nested-join';

const NOTE_MAX = 500;

export const GET: RequestHandler = async ({ params, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	if (!isValidUUID(params.id)) return ApiResponse.badRequest('Invalid project ID');

	const { data, error } = await (locals.supabase as any).rpc('get_nested_project_join_state', {
		p_project_id: params.id
	});
	// Before the migration, or on any failure: nothing to offer.
	if (error) return ApiResponse.success({ status: 'none' });
	return ApiResponse.success(readNestedJoinState(data));
};

export const POST: RequestHandler = async ({ params, request, locals, url }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	const origin = request.headers.get('origin');
	if (origin && origin !== url.origin) return ApiResponse.forbidden('Invalid origin');
	if (!isValidUUID(params.id)) return ApiResponse.badRequest('Invalid project ID');

	const body = asRecord(await request.json().catch(() => null));
	if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') {
		return ApiResponse.badRequest('The note must be text');
	}
	const note = typeof body.note === 'string' ? body.note.trim() : '';
	if (note.length > NOTE_MAX) {
		return ApiResponse.badRequest(`The note can be at most ${NOTE_MAX} characters`);
	}

	const { data, error } = await (locals.supabase as any).rpc('request_nested_project_join', {
		p_project_id: params.id,
		...(note ? { p_note: note } : {})
	});
	if (error) return peopleRpcErrorResponse(error, 'Could not send your request');

	const result = asRecord(data);
	const status = typeof result.status === 'string' ? result.status : 'error';
	const ownerName = typeof result.owner_name === 'string' ? result.owner_name : null;
	if (status === 'sent' && typeof result.request_id === 'string') {
		await sendPeopleRequestReceivedEmail(result.request_id);
	}
	const outcome = joinRequestOutcome(status, ownerName);
	return ApiResponse.success({
		status,
		request: outcome.request,
		owner_name: ownerName,
		message: outcome.message,
		tone: outcome.tone
	});
};

export const DELETE: RequestHandler = async ({ params, request, locals, url }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	const origin = request.headers.get('origin');
	if (origin && origin !== url.origin) return ApiResponse.forbidden('Invalid origin');
	if (!isValidUUID(params.id)) return ApiResponse.badRequest('Invalid project ID');

	const { data, error } = await (locals.supabase as any).rpc('cancel_nested_project_join', {
		p_project_id: params.id
	});
	if (error) return peopleRpcErrorResponse(error, 'Could not cancel your request');
	const result = asRecord(data);
	return ApiResponse.success({
		status: result.status === 'canceled' ? 'canceled' : 'not_pending'
	});
};
