// apps/web/src/routes/api/onto/projects/[id]/for-you/+server.ts
/**
 * GET: what in this project is the signed-in person's to do, for the "For you" line people see
 * on the Overview of a project someone else owns: open tasks assigned to them, and who owns the
 * project. Read with the person's own session, so RLS decides what they can see.
 */
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { ensureActorId } from '$lib/services/ontology/ontology-projects.service';
import { isValidUUID } from '$lib/utils/operations/validation-utils';

const OPEN_STATES = new Set(['todo', 'in_progress', 'blocked']);
const LIMIT = 50;

type AssignedRow = {
	task: {
		id: string;
		title: string | null;
		state_key: string | null;
		due_at: string | null;
		deleted_at: string | null;
		archived_at: string | null;
	} | null;
};

export type ProjectForYouTask = {
	id: string;
	title: string;
	state_key: string;
	due_at: string | null;
};

export type ProjectForYou = {
	owner_name: string | null;
	tasks: ProjectForYouTask[];
};

export const GET: RequestHandler = async ({ params, locals }) => {
	const session = await locals.safeGetSession();
	if (!session?.user) return ApiResponse.unauthorized('Authentication required');
	const projectId = params.id;
	if (!projectId || !isValidUUID(projectId)) return ApiResponse.badRequest('Invalid project ID');

	const supabase = locals.supabase;
	try {
		const actorId = await ensureActorId(supabase, session.user.id);
		const [assigned, project] = await Promise.all([
			supabase
				.from('onto_task_assignees')
				.select(
					'task:onto_tasks!onto_task_assignees_task_id_fkey(id, title, state_key, due_at, deleted_at, archived_at)'
				)
				.eq('project_id', projectId)
				.eq('assignee_actor_id', actorId)
				.limit(LIMIT),
			supabase
				.from('onto_projects')
				.select('id, owner:onto_actors!onto_projects_created_by_fkey(name)')
				.eq('id', projectId)
				.maybeSingle()
		]);
		if (assigned.error) throw assigned.error;
		if (project.error) throw project.error;
		if (!project.data) return ApiResponse.notFound('Project');

		const tasks = ((assigned.data ?? []) as unknown as AssignedRow[])
			.map((row) => row.task)
			.filter(
				(task): task is NonNullable<AssignedRow['task']> =>
					Boolean(task?.id) &&
					!task!.deleted_at &&
					!task!.archived_at &&
					OPEN_STATES.has(task!.state_key ?? '')
			)
			.map((task) => ({
				id: task.id,
				title: task.title?.trim() || 'Untitled task',
				state_key: task.state_key ?? 'todo',
				due_at: task.due_at
			}))
			// Soonest due first; undated last.
			.sort((a, b) => {
				if (a.due_at && b.due_at) return a.due_at.localeCompare(b.due_at);
				return a.due_at ? -1 : b.due_at ? 1 : 0;
			});

		const owner = (project.data as { owner?: { name?: string | null } | null }).owner;
		return ApiResponse.success({
			owner_name: owner?.name?.trim() || null,
			tasks
		} satisfies ProjectForYou);
	} catch (error) {
		console.error('[Project For You API] Failed:', error);
		return ApiResponse.internalError(error, 'Failed to load your tasks');
	}
};
