// packages/agentic-chat-runtime/src/tools/artifact-data.ts
//
// The data an artifact page reads (window.Page.data) when it is built on a project. The
// server reads the rows and works out every total here, in code. The writer model is shown
// only the shape (field names, category values, a few rows, the totals); the full rows go
// straight into the page, so a number on a page is never something a model typed.
//
// The pack is a frozen copy taken when the page is drafted. It holds task, milestone, goal
// and plan titles and dates: nothing from document bodies, no emails, no ids.
//
// The worker reads with a service-role client, so the access check here is the only barrier.
import { ARTIFACT_LIMITS } from '@buildos/shared-agent-ops/artifacts';
import type { AgenticChatSharedReadContextV1 } from './ontology-reads';

const TASK_LOAD_LIMIT = 1_000;
const TASK_LIST_LIMIT = 400;
const MILESTONE_LIMIT = 100;
const GOAL_LIMIT = 60;
const PLAN_LIMIT = 60;
const TITLE_MAX = 160;
const DESCRIPTION_MAX = 400;

export type ArtifactProjectDataV1 = {
	project: {
		name: string;
		description: string | null;
		status: string | null;
		/** The user's civil date when the page was drafted. Overdue is judged against it. */
		today: string;
	};
	summary: {
		total_tasks: number;
		done: number;
		in_progress: number;
		blocked: number;
		not_started: number;
		overdue: number;
		due_next_7_days: number;
		done_last_7_days: number;
		percent_done: number;
		milestones_total: number;
		milestones_done: number;
		goals_total: number;
	};
	tasks: Array<{
		title: string;
		status: string;
		priority: number | null;
		due: string | null;
		start: string | null;
		completed: string | null;
		owner: string | null;
	}>;
	milestones: Array<{
		title: string;
		status: string;
		due: string | null;
		completed: string | null;
	}>;
	goals: Array<{ name: string; status: string; target_date: string | null }>;
	plans: Array<{ name: string; status: string }>;
	/** Present only when a list was cut to fit. Plain sentences the page may show. */
	notes?: string[];
};

type TaskRow = {
	id: string;
	title: string | null;
	state_key: string | null;
	priority: number | null;
	due_at: string | null;
	due_date: string | null;
	start_at: string | null;
	start_date: string | null;
	completed_at: string | null;
};

/** YYYY-MM-DD in the user's timezone (UTC when unknown). */
export function civilDate(instant: Date, timezone: string | null): string {
	try {
		return new Intl.DateTimeFormat('en-CA', {
			timeZone: timezone ?? 'UTC',
			year: 'numeric',
			month: '2-digit',
			day: '2-digit'
		}).format(instant);
	} catch {
		return instant.toISOString().slice(0, 10);
	}
}

function dayOf(
	plain: string | null,
	instant: string | null,
	timezone: string | null
): string | null {
	if (plain) return plain.slice(0, 10);
	if (!instant) return null;
	const parsed = new Date(instant);
	return Number.isNaN(parsed.getTime()) ? null : civilDate(parsed, timezone);
}

function addDays(day: string, days: number): string {
	const date = new Date(`${day}T12:00:00Z`);
	date.setUTCDate(date.getUTCDate() + days);
	return date.toISOString().slice(0, 10);
}

const clip = (value: string | null | undefined, max: number): string =>
	(value ?? '').trim().slice(0, max);

/** Open work first (earliest due first, undated last), then finished work, newest first. */
function byRelevance(
	a: ArtifactProjectDataV1['tasks'][number],
	b: ArtifactProjectDataV1['tasks'][number]
): number {
	const aDone = a.status === 'done';
	const bDone = b.status === 'done';
	if (aDone !== bDone) return aDone ? 1 : -1;
	if (aDone) return (b.completed ?? '').localeCompare(a.completed ?? '');
	return (a.due ?? '9999-12-31').localeCompare(b.due ?? '9999-12-31');
}

/**
 * Builds the project data pack. Throws when the user cannot read the project (the access
 * port's own error) or a read fails.
 */
export async function buildArtifactProjectData(
	context: AgenticChatSharedReadContextV1,
	projectId: string,
	now: Date = new Date()
): Promise<ArtifactProjectDataV1> {
	await context.access.assertProjectAccess(projectId, 'read');
	const { client, signal, timezone } = context;
	const live = <Q extends { is: (column: string, value: null) => Q }>(query: Q): Q =>
		query.is('deleted_at', null).is('archived_at', null);
	const withSignal = <Q>(query: Q): Q => {
		const candidate = query as { abortSignal?: (signal: AbortSignal) => Q };
		return signal && candidate.abortSignal ? candidate.abortSignal(signal) : query;
	};

	const [project, tasks, milestones, goals, plans] = await Promise.all([
		withSignal(
			client
				.from('onto_projects')
				.select('id, name, description, state_key')
				.eq('id', projectId)
				.limit(1)
		),
		withSignal(
			live(
				client
					.from('onto_tasks')
					.select(
						'id, title, state_key, priority, due_at, due_date, start_at, start_date, completed_at'
					)
					.eq('project_id', projectId)
			)
				.order('created_at', { ascending: false })
				.limit(TASK_LOAD_LIMIT)
		),
		withSignal(
			live(
				client
					.from('onto_milestones')
					.select('title, state_key, due_at, due_date, completed_at')
					.eq('project_id', projectId)
			)
				.order('due_at', { ascending: true, nullsFirst: false })
				.limit(MILESTONE_LIMIT)
		),
		withSignal(
			live(
				client
					.from('onto_goals')
					.select('name, state_key, target_date')
					.eq('project_id', projectId)
			)
				.order('created_at', { ascending: true })
				.limit(GOAL_LIMIT)
		),
		withSignal(
			live(client.from('onto_plans').select('name, state_key').eq('project_id', projectId))
				.order('created_at', { ascending: true })
				.limit(PLAN_LIMIT)
		)
	]);
	for (const read of [project, tasks, milestones, goals, plans]) {
		if (read.error) throw new Error(`Could not read the project's data: ${read.error.message}`);
	}
	const projectRow = (project.data ?? [])[0];
	if (!projectRow) throw new Error('That project could not be found.');
	const taskRows = (tasks.data ?? []) as TaskRow[];

	// Owners: the first person each task is assigned to, by name. Best effort.
	const owners = new Map<string, string>();
	if (taskRows.length) {
		const assigned = await withSignal(
			client
				.from('onto_task_assignees')
				.select('task_id, assignee_actor_id, created_at')
				.eq('project_id', projectId)
				.order('created_at', { ascending: true })
				.limit(TASK_LOAD_LIMIT * 2)
		);
		const actorIds = [...new Set((assigned.data ?? []).map((row) => row.assignee_actor_id))];
		if (!assigned.error && actorIds.length) {
			const actors = await withSignal(
				client.from('onto_actors').select('id, name').in('id', actorIds.slice(0, 200))
			);
			const names = new Map((actors.data ?? []).map((actor) => [actor.id, actor.name]));
			for (const row of assigned.data ?? []) {
				const name = names.get(row.assignee_actor_id);
				if (name && !owners.has(row.task_id)) owners.set(row.task_id, clip(name, 80));
			}
		}
	}

	const today = civilDate(now, timezone);
	const weekAhead = addDays(today, 7);
	const weekAgo = addDays(today, -7);
	const allTasks = taskRows.map((row) => ({
		title: clip(row.title, TITLE_MAX) || 'Untitled task',
		status: row.state_key ?? 'todo',
		priority: typeof row.priority === 'number' ? row.priority : null,
		due: dayOf(row.due_date, row.due_at, timezone),
		start: dayOf(row.start_date, row.start_at, timezone),
		completed: dayOf(null, row.completed_at, timezone),
		owner: owners.get(row.id) ?? null
	}));
	const open = allTasks.filter((task) => task.status !== 'done');
	const done = allTasks.length - open.length;
	const milestoneRows = (milestones.data ?? []).map((row) => ({
		title: clip(row.title, TITLE_MAX) || 'Untitled milestone',
		status: row.state_key ?? 'pending',
		due: dayOf(row.due_date, row.due_at, timezone),
		completed: dayOf(null, row.completed_at, timezone)
	}));

	const data: ArtifactProjectDataV1 = {
		project: {
			name: clip(projectRow.name, TITLE_MAX) || 'Project',
			description: clip(projectRow.description, DESCRIPTION_MAX) || null,
			status: projectRow.state_key ?? null,
			today
		},
		summary: {
			total_tasks: allTasks.length,
			done,
			in_progress: allTasks.filter((task) => task.status === 'in_progress').length,
			blocked: allTasks.filter((task) => task.status === 'blocked').length,
			not_started: allTasks.filter((task) => task.status === 'todo').length,
			overdue: open.filter((task) => task.due !== null && task.due < today).length,
			due_next_7_days: open.filter(
				(task) => task.due !== null && task.due >= today && task.due <= weekAhead
			).length,
			done_last_7_days: allTasks.filter(
				(task) =>
					task.status === 'done' && task.completed !== null && task.completed >= weekAgo
			).length,
			percent_done: allTasks.length ? Math.round((done / allTasks.length) * 100) : 0,
			milestones_total: milestoneRows.length,
			milestones_done: milestoneRows.filter((row) => row.status === 'completed').length,
			goals_total: (goals.data ?? []).length
		},
		tasks: [...allTasks].sort(byRelevance).slice(0, TASK_LIST_LIMIT),
		milestones: milestoneRows,
		goals: (goals.data ?? []).map((row) => ({
			name: clip(row.name, TITLE_MAX) || 'Untitled goal',
			status: row.state_key ?? 'draft',
			target_date: row.target_date ? String(row.target_date).slice(0, 10) : null
		})),
		plans: (plans.data ?? []).map((row) => ({
			name: clip(row.name, TITLE_MAX) || 'Untitled plan',
			status: row.state_key ?? 'draft'
		}))
	};

	const notes: string[] = [];
	if (taskRows.length >= TASK_LOAD_LIMIT) {
		notes.push(
			`This project has more than ${TASK_LOAD_LIMIT} tasks. Totals cover the newest ${TASK_LOAD_LIMIT}.`
		);
	}
	// Cut the task list until the pack fits, keeping open work (it sorts first).
	let listed = data.tasks.length;
	while (JSON.stringify(data).length > ARTIFACT_LIMITS.dataChars && listed > 20) {
		listed = Math.floor(listed * 0.75);
		data.tasks = data.tasks.slice(0, listed);
	}
	if (data.tasks.length < allTasks.length) {
		notes.push(
			`The task list shows ${data.tasks.length} of ${allTasks.length} tasks: open work first. The totals count all of them.`
		);
	}
	if (notes.length) data.notes = notes;
	return data;
}
