// apps/web/src/routes/api/onto/projects/[id]/document-shares/+server.ts
/**
 * GET: which of this project's documents are open to someone outside it (by link, by invite,
 * or a request waiting), for the marks on the document list. Anyone in the project may read
 * it; it carries counts only, never who.
 */
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { requireProjectMemberAccess } from '$lib/server/ontology-project-access';
import { projectShareMarks } from '$lib/server/document-share.service';
import { createAdminSupabaseClient } from '$lib/supabase/admin';

export const GET: RequestHandler = async ({ locals, params }) => {
	const access = await requireProjectMemberAccess({
		locals,
		projectId: params.id,
		requiredAccess: 'read'
	});
	if (!access.ok) return access.response;
	try {
		const marks = await projectShareMarks(
			createAdminSupabaseClient() as never,
			access.projectId
		);
		return ApiResponse.success({ marks });
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not load which documents are shared.');
	}
};
