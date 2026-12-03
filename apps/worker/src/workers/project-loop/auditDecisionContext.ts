// apps/worker/src/workers/project-loop/auditDecisionContext.ts
//
// The facts an audit decision card needs beyond the nightly review's context (2026-12-03):
// who is on the project (to name an owner), who each task is assigned to, the owner's other
// projects (to move a task where it belongs), and how stale each goal is. Loaded only for the
// Complete Project Audit. A failed read loses only these facts, so the audit asks fewer kinds
// of questions instead of failing.
import { supabase } from '../../lib/supabase';
import type { LoopContext } from './generators';

export type AuditMember = {
	actor_id: string;
	name: string;
	/** The audit's own user: "you" on the card. */
	is_you: boolean;
};

export type AuditOtherProject = { id: string; name: string };

export type AuditGoalFacts = {
	id: string;
	name: string;
	state_key: string | null;
	updated_at: string | null;
	target_date: string | null;
	/** Open tasks linked to the goal. */
	open_task_count: number;
};

export type AuditDecisionFacts = {
	members: AuditMember[];
	otherProjects: AuditOtherProject[];
	goals: AuditGoalFacts[];
	/** Assignee actor ids per task id, for the tasks in the context. */
	assigneesByTaskId: Map<string, string[]>;
	/** Today's date (UTC, YYYY-MM-DD), so proposed due dates are in the future. */
	today: string;
};

/** Other projects offered as destinations; the most recently updated first. */
const MAX_OTHER_PROJECTS = 25;

export function emptyAuditDecisionFacts(
	today = new Date().toISOString().slice(0, 10)
): AuditDecisionFacts {
	return { members: [], otherProjects: [], goals: [], assigneesByTaskId: new Map(), today };
}

/**
 * An actor created without a name was named after its email. Structural check on an address
 * shape: never show an email to the model or on a card.
 */
function displayName(raw: unknown): string | null {
	const name = typeof raw === 'string' ? raw.trim() : '';
	return name && !name.includes('@') ? name : null;
}

function one<T>(value: T | T[] | null | undefined): T | null {
	return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}

export async function loadAuditDecisionFacts(params: {
	ctx: LoopContext;
	userId: string;
}): Promise<AuditDecisionFacts> {
	const facts = emptyAuditDecisionFacts();
	const { ctx, userId } = params;
	const read = async <T>(label: string, run: () => Promise<T>): Promise<T | null> => {
		try {
			return await run();
		} catch (error) {
			console.warn(
				`[ProjectAudits] Decision facts (${label}) unavailable for ${ctx.projectId}:`,
				error instanceof Error ? error.message : error
			);
			return null;
		}
	};

	const [members, youActorId] = await Promise.all([
		read('members', async () => {
			const { data, error } = await supabase
				.from('onto_project_members')
				.select(
					'actor_id, actor:onto_actors!onto_project_members_actor_id_fkey(id, user_id, name, kind)'
				)
				.eq('project_id', ctx.projectId)
				.is('removed_at', null);
			if (error) throw new Error(error.message);
			return (data ?? []) as Array<{ actor_id: string; actor: unknown }>;
		}),
		read('actor', async () => {
			const { data, error } = await supabase
				.from('onto_actors')
				.select('id')
				.eq('user_id', userId)
				.limit(1)
				.maybeSingle();
			if (error) throw new Error(error.message);
			return (data?.id as string | undefined) ?? null;
		})
	]);

	for (const row of members ?? []) {
		const actor = one(row.actor as Record<string, unknown> | Record<string, unknown>[] | null);
		// People only: an agent is not someone to hand a deadline to.
		if (actor && typeof actor.kind === 'string' && actor.kind !== 'human') continue;
		const isYou =
			Boolean(youActorId && row.actor_id === youActorId) || actor?.user_id === userId;
		const name = displayName(actor?.name) ?? (isYou ? 'You' : null);
		if (!name) continue;
		facts.members.push({ actor_id: row.actor_id, name, is_you: isYou });
	}

	const taskIds = ctx.tasks.map((task) => task.id);
	const goalIds = ctx.goals.map((goal) => goal.id).filter((id): id is string => Boolean(id));

	const [assignees, goals, edges, projects] = await Promise.all([
		taskIds.length
			? read('assignees', async () => {
					const { data, error } = await supabase
						.from('onto_task_assignees')
						.select('task_id, assignee_actor_id')
						.eq('project_id', ctx.projectId)
						.in('task_id', taskIds);
					if (error) throw new Error(error.message);
					return (data ?? []) as Array<{ task_id: string; assignee_actor_id: string }>;
				})
			: Promise.resolve([]),
		goalIds.length
			? read('goals', async () => {
					const { data, error } = await supabase
						.from('onto_goals')
						.select('id, name, state_key, updated_at, created_at, target_date')
						.in('id', goalIds)
						.is('deleted_at', null)
						.is('archived_at', null);
					if (error) throw new Error(error.message);
					return (data ?? []) as Array<Record<string, unknown>>;
				})
			: Promise.resolve([]),
		goalIds.length
			? read('goal links', async () => {
					const { data, error } = await supabase
						.from('onto_edges')
						.select('src_id, src_kind, dst_id, dst_kind, rel')
						.eq('project_id', ctx.projectId)
						.in('rel', ['supports_goal', 'has_task']);
					if (error) throw new Error(error.message);
					return (data ?? []) as Array<Record<string, unknown>>;
				})
			: Promise.resolve([]),
		youActorId
			? read('projects', async () => {
					const { data, error } = await supabase
						.from('onto_project_members')
						.select(
							'project:onto_projects!inner(id, name, kind, updated_at, deleted_at, archived_at)'
						)
						.eq('actor_id', youActorId)
						.is('removed_at', null)
						.in('access', ['admin', 'write']);
					if (error) throw new Error(error.message);
					return (data ?? []) as Array<{ project: unknown }>;
				})
			: Promise.resolve([])
	]);

	for (const row of assignees ?? []) {
		const list = facts.assigneesByTaskId.get(row.task_id) ?? [];
		if (!list.includes(row.assignee_actor_id)) list.push(row.assignee_actor_id);
		facts.assigneesByTaskId.set(row.task_id, list);
	}

	// Open tasks per goal: tasks reach goals as task→supports_goal→goal or goal→has_task→task.
	const openTaskIds = new Set(taskIds);
	const tasksByGoal = new Map<string, Set<string>>();
	for (const edge of edges ?? []) {
		const taskId =
			edge.src_kind === 'task' ? edge.src_id : edge.dst_kind === 'task' ? edge.dst_id : null;
		const goalId =
			edge.src_kind === 'goal' ? edge.src_id : edge.dst_kind === 'goal' ? edge.dst_id : null;
		if (typeof taskId !== 'string' || typeof goalId !== 'string') continue;
		if (!openTaskIds.has(taskId)) continue;
		const set = tasksByGoal.get(goalId) ?? new Set<string>();
		set.add(taskId);
		tasksByGoal.set(goalId, set);
	}
	for (const goal of goals ?? []) {
		if (typeof goal.id !== 'string') continue;
		facts.goals.push({
			id: goal.id,
			name: typeof goal.name === 'string' && goal.name.trim() ? goal.name : 'Untitled goal',
			state_key: typeof goal.state_key === 'string' ? goal.state_key : null,
			updated_at:
				typeof goal.updated_at === 'string'
					? goal.updated_at
					: typeof goal.created_at === 'string'
						? goal.created_at
						: null,
			target_date: typeof goal.target_date === 'string' ? goal.target_date : null,
			open_task_count: tasksByGoal.get(goal.id)?.size ?? 0
		});
	}

	const seen = new Set<string>([ctx.projectId]);
	const others: Array<AuditOtherProject & { updated_at: string }> = [];
	for (const row of projects ?? []) {
		const project = one(
			row.project as Record<string, unknown> | Record<string, unknown>[] | null
		);
		if (!project || typeof project.id !== 'string' || seen.has(project.id)) continue;
		if (project.deleted_at || project.archived_at) continue;
		seen.add(project.id);
		others.push({
			id: project.id,
			// The Workspace holds loose items; it is a fine place to send a task too.
			name:
				project.kind === 'workspace'
					? 'Workspace'
					: typeof project.name === 'string' && project.name.trim()
						? project.name
						: 'Untitled project',
			updated_at: typeof project.updated_at === 'string' ? project.updated_at : ''
		});
	}
	facts.otherProjects = others
		.sort((a, b) => b.updated_at.localeCompare(a.updated_at))
		.slice(0, MAX_OTHER_PROJECTS)
		.map(({ id, name }) => ({ id, name }));

	return facts;
}
