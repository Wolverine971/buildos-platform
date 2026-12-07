// apps/web/src/routes/api/onto/documents/shared-by-me/+server.ts
/** GET: documents the signed-in person shared that someone outside the project can open. */
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { listSharedByMe } from '$lib/server/document-share.service';

export const GET: RequestHandler = async ({ locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized();
	try {
		return ApiResponse.success({ documents: await listSharedByMe(locals) });
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not load the documents you shared.');
	}
};
