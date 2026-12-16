// apps/web/src/routes/api/artifacts/[id]/restore/+server.ts
//
// POST { version }  Bring an older version of an artifact back as the newest. Runs as the
// signed-in person; the database function checks they may edit the project.
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { restoreArtifactVersion } from '$lib/server/artifacts/artifact.service';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const POST: RequestHandler = async ({ params, locals, request }) => {
	const { user } = await locals.safeGetSession();
	if (!user?.id) return ApiResponse.unauthorized();
	if (!UUID_PATTERN.test(params.id)) return ApiResponse.badRequest('Invalid artifact ID');
	let version: unknown;
	try {
		version = ((await request.json()) as { version?: unknown })?.version;
	} catch {
		return ApiResponse.badRequest('version is required');
	}
	if (typeof version !== 'number' || !Number.isInteger(version) || version < 1)
		return ApiResponse.badRequest('version is required');

	const result = await restoreArtifactVersion(locals.supabase, params.id.toLowerCase(), version);
	if (!result.ok) return ApiResponse.error(result.message, result.status);
	return ApiResponse.success({ version: result.version ?? null });
};
