// apps/web/src/routes/api/onto/documents/shared-with-me/+server.ts
/** GET: the documents other people shared with the signed-in person's email address. */
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { listSharedWithMe } from '$lib/server/document-share.service';

export const GET: RequestHandler = async ({ locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized();
	try {
		return ApiResponse.success({ documents: await listSharedWithMe(locals) });
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not load documents shared with you.');
	}
};
