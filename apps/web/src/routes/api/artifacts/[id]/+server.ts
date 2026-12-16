// apps/web/src/routes/api/artifacts/[id]/+server.ts
//
// DELETE          Remove an artifact from its project (its versions are kept).
// PATCH { deleted: false }  Put it back.
// Both run as the signed-in person; the database function checks they may edit the project.
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { setArtifactDeleted } from '$lib/server/artifacts/artifact.service';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const DELETE: RequestHandler = async ({ params, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user?.id) return ApiResponse.unauthorized();
	if (!UUID_PATTERN.test(params.id)) return ApiResponse.badRequest('Invalid artifact ID');
	const result = await setArtifactDeleted(locals.supabase, params.id.toLowerCase(), true);
	if (!result.ok) return ApiResponse.error(result.message, result.status);
	return ApiResponse.success({ deleted: true });
};

export const PATCH: RequestHandler = async ({ params, locals, request }) => {
	const { user } = await locals.safeGetSession();
	if (!user?.id) return ApiResponse.unauthorized();
	if (!UUID_PATTERN.test(params.id)) return ApiResponse.badRequest('Invalid artifact ID');
	let deleted: unknown;
	try {
		deleted = ((await request.json()) as { deleted?: unknown })?.deleted;
	} catch {
		return ApiResponse.badRequest('deleted is required');
	}
	if (deleted !== false) return ApiResponse.badRequest('Only { deleted: false } is supported');
	const result = await setArtifactDeleted(locals.supabase, params.id.toLowerCase(), false);
	if (!result.ok) return ApiResponse.error(result.message, result.status);
	return ApiResponse.success({ deleted: false });
};
