// apps/web/src/routes/api/onto/projects/[id]/team/+server.ts
/**
 * GET /api/onto/projects/[id]/team
 * The overview's Team section: members with their connected agents, a grouped
 * feed of recent changes and agent reads, the latest comments (with unread), and
 * what changed since the viewer last opened the project. Members only.
 *
 * Also records this open, so "since you last looked" is right even when the page
 * load's own record has not landed yet.
 */

import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { requireProjectMemberAccess } from '$lib/server/ontology-project-access';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { loadProjectTeam } from '$lib/server/project-team.service';
import { logOntologyApiError } from '../../../shared/error-logging';

export const GET: RequestHandler = async ({ params, locals }) => {
	const access = await requireProjectMemberAccess({ locals, projectId: params.id });
	if (!access.ok) return access.response;

	const { error: openError } = await (locals.supabase as any).rpc('record_project_open', {
		p_project_id: access.projectId
	});
	if (openError) {
		console.warn('[Project Team API] record_project_open failed:', openError.message);
	}

	try {
		const team = await loadProjectTeam({
			// Members' agents, visit times and other people's rows are private to their
			// owners; membership was checked above and the service scopes every query.
			admin: createAdminSupabaseClient(),
			projectId: access.projectId,
			viewerActorId: access.actorId
		});
		return ApiResponse.success({ team });
	} catch (error) {
		await logOntologyApiError({
			supabase: locals.supabase,
			error,
			endpoint: '/api/onto/projects/[id]/team',
			method: 'GET',
			userId: access.userId,
			projectId: access.projectId,
			operation: 'project_team_load'
		});
		return ApiResponse.internalError(error, 'Failed to load the project team');
	}
};
