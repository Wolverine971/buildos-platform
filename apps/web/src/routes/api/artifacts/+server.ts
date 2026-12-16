// apps/web/src/routes/api/artifacts/+server.ts
//
// GET ?project_id=<id>  The project's saved artifacts for its Artifacts shelf, most recently
//                       changed first. Read as the signed-in person: row security hides a
//                       project they cannot read (an empty list) and removed artifacts.
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { listProjectArtifacts } from '$lib/server/artifacts/artifact.service';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GET: RequestHandler = async ({ locals, url }) => {
	const { user } = await locals.safeGetSession();
	if (!user?.id) return ApiResponse.unauthorized();
	const projectId = url.searchParams.get('project_id') ?? '';
	if (!UUID_PATTERN.test(projectId)) return ApiResponse.badRequest('Invalid project ID');
	try {
		const artifacts = await listProjectArtifacts(locals.supabase, projectId.toLowerCase());
		return ApiResponse.success({ artifacts });
	} catch (cause) {
		console.error('[artifacts] list failed', cause);
		return ApiResponse.error('Artifacts could not be loaded.', 500);
	}
};
