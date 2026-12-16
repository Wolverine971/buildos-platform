// apps/web/src/routes/api/agent/v2/saved-texts/[id]/save-to-project/+server.ts
/**
 * POST /api/agent/v2/saved-texts/<id>/save-to-project
 *
 * Tasker 178: the "Save to project" button under a long message. Copies the message text,
 * exactly as stored, into a normal document in the chat's project (or the person's Workspace)
 * by code, with no model call. Safe to repeat: a second tap returns the same document.
 * Owner only; another person's saved text answers the same as a missing one.
 */
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { shouldSkipProjectLoopBurst } from '$lib/server/project-loop-burst.service';
import { UUID_PATTERN, saveSavedTextToProject } from '../../saved-texts.server';

export const POST: RequestHandler = async ({ params, locals, request }) => {
	const { user } = await locals.safeGetSession();
	if (!user?.id) return ApiResponse.unauthorized();

	const savedTextId = params.id?.trim() ?? '';
	if (!UUID_PATTERN.test(savedTextId)) {
		return ApiResponse.notFound('Saved text');
	}

	try {
		const result = await saveSavedTextToProject({
			supabase: locals.supabase,
			admin: createAdminSupabaseClient(),
			userId: user.id,
			savedTextId,
			// The document create route's rule; this button sends no review context.
			skipProjectLoopBurst: shouldSkipProjectLoopBurst(request, null)
		});
		if (!result.ok) return ApiResponse.error(result.message, result.status);
		return ApiResponse.success(result.value);
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not save this text to the project');
	}
};
