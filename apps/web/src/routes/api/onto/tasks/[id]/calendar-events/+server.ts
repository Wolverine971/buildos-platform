// apps/web/src/routes/api/onto/tasks/[id]/calendar-events/+server.ts
/**
 * GET /api/onto/tasks/[id]/calendar-events
 *
 * The task's calendar events as the person about to archive or delete it sees them: who created
 * each (whoever created it owns it), whether it is on their calendar and whether that calendar
 * is view-only, how many teammates have a copy, and the default choice. The archive/delete
 * confirm shows these; DELETE /api/onto/tasks/[id] applies the choices.
 */
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { ensureActorId } from '$lib/services/ontology/ontology-projects.service';
import { listTaskCalendarEvents } from '$lib/server/ontology/task-calendar-removal';

export const GET: RequestHandler = async ({ params, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	const taskId = params.id;
	if (!taskId || !isValidUUID(taskId)) return ApiResponse.badRequest('Invalid task ID');
	const supabase = locals.supabase;

	try {
		const actorId = await ensureActorId(supabase, user.id);
		const { data: task, error } = await supabase
			.from('onto_tasks')
			.select('id, project_id')
			.eq('id', taskId)
			.is('deleted_at', null)
			.maybeSingle();
		if (error) return ApiResponse.error('Failed to load task', 500);
		if (!task) return ApiResponse.notFound('Task');
		const { data: canRead } = await supabase.rpc('current_actor_has_project_member_access', {
			p_project_id: task.project_id,
			p_required_access: 'read'
		});
		if (!canRead) return ApiResponse.forbidden('Access denied');

		const events = await listTaskCalendarEvents({ supabase, taskId, userId: user.id, actorId });
		return ApiResponse.success({ events });
	} catch (err) {
		console.error('[Task calendar-events] failed:', err);
		return ApiResponse.internalError(err, 'Failed to load calendar events');
	}
};
