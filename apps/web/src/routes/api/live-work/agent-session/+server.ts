// apps/web/src/routes/api/live-work/agent-session/+server.ts
/**
 * GET /api/live-work/agent-session?project=<id>&agent=<callerId>
 * One connected agent (Claude Code, Codex, ...) in one project over the last day: what
 * it read and changed, plus what it said it was doing when it is the viewer's own.
 * 404 for a project the viewer is not on, or an agent whose person is not on it.
 */

import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { ensureActorId } from '$lib/services/ontology/ontology-projects.service';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { loadAgentSession } from '$lib/server/agent-session.service';

export const GET: RequestHandler = async ({ url, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');

	const projectId = url.searchParams.get('project') ?? '';
	const callerId = url.searchParams.get('agent') ?? '';
	if (!isValidUUID(projectId)) return ApiResponse.badRequest('Invalid project ID');
	if (!isValidUUID(callerId)) return ApiResponse.badRequest('Invalid agent ID');

	try {
		const actorId = await ensureActorId(locals.supabase as any, user.id);
		const session = await loadAgentSession({
			// Call records are private to the agent's person; the service checks that the
			// viewer and the agent's person are both on the project first, and reads a
			// teammate's agent's status reports never.
			admin: createAdminSupabaseClient(),
			viewerUserId: user.id,
			viewerActorId: actorId,
			projectId,
			callerId
		});
		if (!session) return ApiResponse.notFound('Agent');
		return ApiResponse.success({ session });
	} catch (error) {
		console.error('[Agent Session API] load failed:', error);
		return ApiResponse.internalError(error, 'Failed to load this agent’s work');
	}
};
