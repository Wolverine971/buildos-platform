// apps/web/src/routes/api/onto/projects/[id]/presence/+server.ts
/**
 * POST /api/onto/projects/[id]/presence  { viewing?: { type, id } | null, leaving?: boolean }
 * The "still here" check-in a member's browser sends while a project is open, and
 * the "left" note it sends when the tab is hidden or closed. Members only. Feeds
 * the live marks teammates see (see $lib/server/live-work.service).
 */

import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { requireProjectMemberAccess } from '$lib/server/ontology-project-access';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { recordProjectPresence } from '$lib/server/live-work.service';

export const POST: RequestHandler = async ({ params, request, locals }) => {
	const access = await requireProjectMemberAccess({ locals, projectId: params.id });
	if (!access.ok) return access.response;

	// sendBeacon posts text/plain, so read the body as text either way.
	let body: { viewing?: { type?: unknown; id?: unknown } | null; leaving?: unknown } = {};
	try {
		const text = await request.text();
		if (text) body = JSON.parse(text);
	} catch {
		return ApiResponse.badRequest('Invalid body');
	}
	const viewing =
		body.viewing &&
		typeof body.viewing.type === 'string' &&
		typeof body.viewing.id === 'string' &&
		isValidUUID(body.viewing.id)
			? { type: body.viewing.type, id: body.viewing.id }
			: null;

	try {
		await recordProjectPresence({
			// The visits table is service-role only; membership was checked above and
			// the write is keyed to this member's own row.
			admin: createAdminSupabaseClient(),
			projectId: access.projectId,
			userId: access.userId,
			actorId: access.actorId,
			viewing,
			leaving: body.leaving === true
		});
		return ApiResponse.success({ ok: true });
	} catch (error) {
		console.error('[Project Presence API] check-in failed:', error);
		return ApiResponse.internalError(error, 'Failed to record presence');
	}
};
