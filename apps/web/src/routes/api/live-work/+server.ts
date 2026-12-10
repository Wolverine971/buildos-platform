// apps/web/src/routes/api/live-work/+server.ts
/**
 * GET /api/live-work
 * What is happening right now on the viewer's projects: who has each one open and
 * which agents are working in it. One project with `?project=<id>` (add `recent=1`
 * for work finished in the last hour), otherwise every project the viewer is on.
 * The service scopes everything to the viewer's own memberships.
 *
 * PATCH /api/live-work  { hidden: boolean }
 * Whether teammates can see when the viewer is in a project.
 */

import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { ensureActorId } from '$lib/services/ontology/ontology-projects.service';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { loadLiveWork, setPresenceHidden } from '$lib/server/live-work.service';

export const GET: RequestHandler = async ({ url, request, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');

	const projectId = url.searchParams.get('project');
	if (projectId && !isValidUUID(projectId)) return ApiResponse.badRequest('Invalid project ID');

	try {
		const actorId = await ensureActorId(locals.supabase as any, user.id);
		const live = await loadLiveWork({
			// Teammates' presence, agents and chats are private to their owners; the
			// service reads only projects this viewer is a member of and reduces
			// anything that is not theirs to one line.
			admin: createAdminSupabaseClient(),
			viewerUserId: user.id,
			viewerActorId: actorId,
			projectId: projectId ?? undefined,
			includeRecent: url.searchParams.get('recent') === '1'
		});
		// Read every few seconds while a screen is open. `at` (when it was read) changes every
		// time and the reader ignores it, so it stays out of the fingerprint: an unchanged
		// picture answers with an empty 304.
		const { at: _readAt, ...unchanged } = live;
		return ApiResponse.revalidated(request, { live }, { fingerprintOf: unchanged });
	} catch (error) {
		console.error('[Live Work API] load failed:', error);
		return ApiResponse.internalError(error, 'Failed to load live activity');
	}
};

export const PATCH: RequestHandler = async ({ request, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');

	const body = (await request.json().catch(() => null)) as { hidden?: unknown } | null;
	if (typeof body?.hidden !== 'boolean')
		return ApiResponse.badRequest('hidden must be true or false');

	try {
		const actorId = await ensureActorId(locals.supabase as any, user.id);
		await setPresenceHidden({
			admin: createAdminSupabaseClient(),
			userId: user.id,
			actorId,
			hidden: body.hidden
		});
		return ApiResponse.success({ hidden: body.hidden });
	} catch (error) {
		console.error('[Live Work API] visibility update failed:', error);
		return ApiResponse.internalError(error, 'Failed to save that setting');
	}
};
