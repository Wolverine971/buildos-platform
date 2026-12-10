// apps/web/src/routes/api/onto/projects/[id]/nest-visibility/+server.ts
//
// PUT { hidden: boolean } — the owner of a nested project hides it from people in the
// parent who aren't in it (they stop seeing its locked row), or shows it again
// (tasker 177). The RPC allows only the project's owner.

import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { asRecord, peopleRpcErrorResponse } from '$lib/server/people/people-api';

export const PUT: RequestHandler = async ({ params, request, locals, url }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	const origin = request.headers.get('origin');
	if (origin && origin !== url.origin) return ApiResponse.forbidden('Invalid origin');
	if (!isValidUUID(params.id)) return ApiResponse.badRequest('Invalid project ID');

	const body = asRecord(await request.json().catch(() => null));
	if (typeof body.hidden !== 'boolean')
		return ApiResponse.badRequest('hidden must be true or false');

	const { data, error } = await (locals.supabase as any).rpc('set_nested_project_hidden', {
		p_project_id: params.id,
		p_hidden: body.hidden
	});
	if (error) return peopleRpcErrorResponse(error, 'Could not save this');
	return ApiResponse.success({ hidden: asRecord(data).hidden === true });
};
