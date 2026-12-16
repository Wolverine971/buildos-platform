// apps/web/src/routes/api/artifacts/[id]/+server.ts
//
// GET ?v=<number>  The artifact, its versions and one version's page (the current one by
//                  default), for the window that opens over the chat or the project.
// DELETE          Remove an artifact from its project (its versions are kept).
// PATCH { deleted: false }  Put it back.
// All run as the signed-in person: row security decides what they can read, and the database
// functions check they may edit the project.
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { loadArtifactView, setArtifactDeleted } from '$lib/server/artifacts/artifact.service';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GET: RequestHandler = async ({ params, locals, url }) => {
	const { user } = await locals.safeGetSession();
	if (!user?.id) return ApiResponse.unauthorized();
	if (!UUID_PATTERN.test(params.id)) return ApiResponse.badRequest('Invalid artifact ID');
	const requested = Number(url.searchParams.get('v'));
	const version = Number.isInteger(requested) && requested >= 1 ? requested : null;
	try {
		const artifact = await loadArtifactView(locals.supabase, params.id.toLowerCase(), version);
		if (!artifact)
			return ApiResponse.error(
				'This artifact was not found, or you don’t have access to it.',
				404
			);
		return ApiResponse.success({ artifact });
	} catch (cause) {
		console.error('[artifacts] read failed', cause);
		return ApiResponse.error('This artifact could not be loaded. Try again.', 500);
	}
};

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
