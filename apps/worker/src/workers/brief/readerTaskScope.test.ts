// apps/worker/src/workers/brief/readerTaskScope.test.ts
/**
 * The brief tells a person what THEY should do today. In a project someone else owns,
 * only tasks assigned to them, or theirs and unassigned, count as their to-dos; the
 * rest stays as project context. (Matt, an editor in DJ's "The Cadre", got DJ's
 * jobs as his day, 2026-12-09.)
 */
import { describe, expect, it, vi } from 'vitest';

import {
	ASSIGNEE_QUERY_BATCH_SIZE,
	isProjectOwnedByReader,
	isSharedProjectTaskReadersToDo,
	scopeTasksToReader
} from './readerTaskScope';
import {
	OntologyBriefDataLoader,
	collectOthersTaskIds,
	createEmptyCalendarBriefSection
} from './ontologyBriefDataLoader';
import { extractPriorityActions } from './priorityActionFormatting';
import { OntologyProjectBriefPrompt } from './ontologyPrompts';
import type {
	GoalProgress,
	OntoEdge,
	OntoProject,
	OntoProjectWithRelations,
	OntoTask
} from './ontologyBriefTypes';

const MATT = { actorId: 'actor-matt', userId: 'user-matt' };
const DJ_ACTOR = 'actor-dj';
const BRIEF_DATE = '2026-12-09';
const DUE_TODAY = '2026-12-09T15:00:00Z';
const OVERDUE = '2026-12-01T15:00:00Z';

type Row = Record<string, any>;
type Tables = Record<string, Row[]>;

/** In-memory Supabase stand-in: applies eq/is/in filters; other filters pass through. */
function fakeDb(tables: Tables, failing: Set<string> = new Set()) {
	const calls: Array<{ table: string; inValues: unknown[] }> = [];
	const from = (table: string) => {
		const rows = tables[table] ?? [];
		const filters: Array<(row: Row) => boolean> = [];
		const call = { table, inValues: [] as unknown[] };
		calls.push(call);
		const result = () =>
			failing.has(table)
				? { data: null, error: { message: `${table} unavailable` } }
				: { data: rows.filter((row) => filters.every((f) => f(row))), error: null };
		const builder: any = {
			select: () => builder,
			eq: (col: string, val: unknown) => (filters.push((r) => r[col] === val), builder),
			is: (col: string, val: unknown) => (
				filters.push((r) => (r[col] ?? null) === val),
				builder
			),
			in: (col: string, vals: unknown[]) => {
				call.inValues = vals;
				filters.push((r) => vals.includes(r[col]));
				return builder;
			},
			or: () => builder,
			not: () => builder,
			gte: () => builder,
			order: () => builder,
			limit: () => builder,
			upsert: () => Promise.resolve({ error: null }),
			then: (resolve: (value: unknown) => void, reject?: (reason: unknown) => void) =>
				Promise.resolve(result()).then(resolve, reject)
		};
		return builder;
	};
	return { client: { from } as any, calls };
}

function task(overrides: Partial<OntoTask> & { id: string; project_id: string }): OntoTask {
	return {
		title: overrides.id,
		state_key: 'todo',
		type_key: 'task.execute',
		priority: 1,
		due_at: DUE_TODAY,
		due_date: null,
		start_at: null,
		start_date: null,
		completed_at: null,
		description: null,
		deleted_at: null,
		archived_at: null,
		created_by: DJ_ACTOR,
		created_at: '2026-12-01T00:00:00Z',
		updated_at: '2026-12-08T00:00:00Z',
		...overrides
	} as OntoTask;
}

function project(overrides: Partial<OntoProject> & { id: string }): OntoProject {
	return {
		name: overrides.id,
		kind: 'project',
		state_key: 'active',
		type_key: 'project.generic',
		description: null,
		next_step_short: null,
		next_step_long: null,
		created_at: '2026-11-01T00:00:00Z',
		updated_at: '2026-12-08T00:00:00Z',
		created_by: MATT.actorId,
		deleted_at: null,
		archived_at: null,
		...overrides
	} as OntoProject;
}

// The Cadre: DJ owns it, Matt joined as an editor.
const cadreTasks = [
	task({ id: 'dj-job', project_id: 'cadre' }),
	task({ id: 'dj-overdue', project_id: 'cadre', due_at: OVERDUE }),
	task({ id: 'assigned-to-matt', project_id: 'cadre' }),
	task({ id: 'matt-added', project_id: 'cadre', created_by: MATT.actorId }),
	task({ id: 'matt-added-given-to-dj', project_id: 'cadre', created_by: MATT.actorId }),
	task({ id: 'cadre-done', project_id: 'cadre', state_key: 'done', due_at: null })
];
const cadreAssignees = [
	{ task_id: 'assigned-to-matt', assignee_actor_id: MATT.actorId },
	{ task_id: 'matt-added-given-to-dj', assignee_actor_id: DJ_ACTOR }
];
// Matt's own project, including a task he gave to someone else: still his to watch.
const ownTasks = [
	task({ id: 'own-1', project_id: 'own', created_by: MATT.actorId }),
	task({ id: 'own-given-away', project_id: 'own', created_by: MATT.actorId })
];

describe('isProjectOwnedByReader', () => {
	it('counts the actor id and the older user id as the reader, and a missing creator as theirs', () => {
		expect(isProjectOwnedByReader(MATT.actorId, MATT)).toBe(true);
		expect(isProjectOwnedByReader(MATT.userId, MATT)).toBe(true);
		expect(isProjectOwnedByReader(null, MATT)).toBe(true);
		expect(isProjectOwnedByReader(DJ_ACTOR, MATT)).toBe(false);
	});
});

describe('isSharedProjectTaskReadersToDo', () => {
	it('is assigned to the reader, or theirs with no one assigned', () => {
		const mine = new Set([MATT.actorId]);
		const djs = new Set([DJ_ACTOR]);
		expect(isSharedProjectTaskReadersToDo(task({ id: 'a', project_id: 'p' }), mine, MATT)).toBe(
			true
		);
		expect(isSharedProjectTaskReadersToDo(task({ id: 'a', project_id: 'p' }), djs, MATT)).toBe(
			false
		);
		expect(
			isSharedProjectTaskReadersToDo(
				task({ id: 'a', project_id: 'p', created_by: MATT.actorId }),
				djs,
				MATT
			)
		).toBe(false);
		expect(
			isSharedProjectTaskReadersToDo(
				task({ id: 'a', project_id: 'p', created_by: MATT.userId }),
				undefined,
				MATT
			)
		).toBe(true);
		expect(
			isSharedProjectTaskReadersToDo(task({ id: 'a', project_id: 'p' }), undefined, MATT)
		).toBe(false);
	});
});

describe('scopeTasksToReader', () => {
	const projects = [
		{ id: 'cadre', created_by: DJ_ACTOR },
		{ id: 'own', created_by: MATT.actorId }
	];

	it('keeps every task in the reader’s own projects and only their share of shared ones', async () => {
		const db = fakeDb({ onto_task_assignees: cadreAssignees });
		const result = await scopeTasksToReader({
			supabase: db.client,
			tasks: [...cadreTasks, ...ownTasks],
			projects,
			reader: MATT
		});

		expect(result.tasks.map((t) => t.id)).toEqual([
			'assigned-to-matt',
			'matt-added',
			'own-1',
			'own-given-away'
		]);
		expect([...result.scopedProjectIds]).toEqual(['cadre']);
		// One read, only for the shared project's tasks.
		const assigneeCalls = db.calls.filter((c) => c.table === 'onto_task_assignees');
		expect(assigneeCalls).toHaveLength(1);
		expect(assigneeCalls[0].inValues).toEqual(cadreTasks.map((t) => t.id));
	});

	it('makes no assignee read when the reader owns every project', async () => {
		const db = fakeDb({ onto_task_assignees: [] });
		const result = await scopeTasksToReader({
			supabase: db.client,
			tasks: ownTasks,
			projects,
			reader: MATT
		});
		expect(result.tasks).toEqual(ownTasks);
		expect(db.calls).toHaveLength(0);
	});

	it('hides nothing and logs when the assignee read fails', async () => {
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const db = fakeDb({}, new Set(['onto_task_assignees']));
		const result = await scopeTasksToReader({
			supabase: db.client,
			tasks: [...cadreTasks, ...ownTasks],
			projects,
			reader: MATT
		});
		expect(result.tasks).toHaveLength(cadreTasks.length + ownTasks.length);
		expect(result.scopedProjectIds.size).toBe(0);
		expect(errorSpy).toHaveBeenCalled();
		errorSpy.mockRestore();
	});

	it('splits a large shared project into batches', async () => {
		const many = Array.from({ length: ASSIGNEE_QUERY_BATCH_SIZE + 5 }, (_, i) =>
			task({ id: `t${i}`, project_id: 'cadre' })
		);
		const db = fakeDb({
			onto_task_assignees: [{ task_id: 't3', assignee_actor_id: MATT.actorId }]
		});
		const result = await scopeTasksToReader({
			supabase: db.client,
			tasks: many,
			projects,
			reader: MATT
		});
		expect(db.calls.map((c) => c.inValues.length)).toEqual([ASSIGNEE_QUERY_BATCH_SIZE, 5]);
		expect(result.tasks.map((t) => t.id)).toEqual(['t3']);
	});
});

// ============================================================================
// The whole brief: load, then prepare
// ============================================================================

function briefTables(): Tables {
	return {
		onto_project_members: [
			{ project_id: 'cadre', actor_id: MATT.actorId, removed_at: null },
			{ project_id: 'own', actor_id: MATT.actorId, removed_at: null }
		],
		onto_projects: [
			project({ id: 'cadre', name: 'The Cadre', created_by: DJ_ACTOR }),
			project({ id: 'own', name: 'Matt Side Project', created_by: MATT.actorId })
		],
		onto_project_logs: [],
		onto_tasks: [...cadreTasks, ...ownTasks],
		onto_task_assignees: cadreAssignees,
		onto_goals: [],
		onto_plans: [],
		onto_milestones: [],
		onto_risks: [],
		onto_documents: [],
		onto_requirements: [],
		onto_edges: []
	};
}

async function loadAndPrepare(tables: Tables, failing: Set<string> = new Set()) {
	const db = fakeDb(tables, failing);
	const loader = new OntologyBriefDataLoader(db.client);
	const projectsData = await loader.loadUserOntologyData(
		MATT.userId,
		MATT.actorId,
		new Date(`${BRIEF_DATE}T12:00:00Z`),
		'UTC'
	);
	const briefData = loader.prepareBriefData(
		projectsData,
		BRIEF_DATE,
		'UTC',
		createEmptyCalendarBriefSection()
	);
	return { projectsData, briefData };
}

const ids = (tasks: OntoTask[]) => tasks.map((t) => t.id).sort();

describe('daily brief for a member of someone else’s project', () => {
	it('lists only the member’s tasks as due today and overdue, and keeps the rest as context', async () => {
		const { projectsData, briefData } = await loadAndPrepare(briefTables());

		const cadre = projectsData.find((d) => d.project.id === 'cadre')!;
		expect(cadre.isShared).toBe(true);
		expect(ids(cadre.tasks)).toEqual(ids(cadreTasks));
		expect(ids(cadre.readerTasks!)).toEqual(['assigned-to-matt', 'matt-added']);
		expect(projectsData.find((d) => d.project.id === 'own')!.readerTasks).toBeUndefined();

		// The reader's day: their Cadre tasks plus everything in their own project.
		expect(ids(briefData.todaysTasks)).toEqual([
			'assigned-to-matt',
			'matt-added',
			'own-1',
			'own-given-away'
		]);
		expect(briefData.overdueTasks).toEqual([]);
		expect(briefData.highPriorityCount).toBe(4);

		const cadreBrief = briefData.projects.find((p) => p.project.id === 'cadre')!;
		expect(cadreBrief.tasksScopedToReader).toBe(true);
		expect(ids(cadreBrief.todaysTasks)).toEqual(['assigned-to-matt', 'matt-added']);
		expect(cadreBrief.overdueTasks).toEqual([]);
		// Context still covers the whole project.
		expect(cadreBrief.openTaskCount).toBe(5);
		expect(ids(cadreBrief.recentlyUpdatedTasks)).toEqual(
			ids(cadreTasks.filter((t) => t.state_key !== 'done'))
		);

		const ownBrief = briefData.projects.find((p) => p.project.id === 'own')!;
		expect(ownBrief.tasksScopedToReader).toBe(false);

		// Start Here never names DJ's work.
		const startHere = extractPriorityActions(briefData).map((a) => a.text);
		expect(startHere).not.toContain('dj-job');
		expect(startHere).not.toContain('dj-overdue');
		expect(startHere).not.toContain('matt-added-given-to-dj');
	});

	it('shows an owner every task in their own project, as before', async () => {
		const tables = briefTables();
		// Same data, read by DJ: The Cadre is his.
		tables.onto_project_members = [
			{ project_id: 'cadre', actor_id: DJ_ACTOR, removed_at: null }
		];
		tables.onto_projects = tables.onto_projects.filter((p) => p.id === 'cadre');
		tables.onto_tasks = cadreTasks;
		const db = fakeDb(tables);
		const loader = new OntologyBriefDataLoader(db.client);
		const projectsData = await loader.loadUserOntologyData(
			'user-dj',
			DJ_ACTOR,
			new Date(`${BRIEF_DATE}T12:00:00Z`),
			'UTC'
		);
		const briefData = loader.prepareBriefData(
			projectsData,
			BRIEF_DATE,
			'UTC',
			createEmptyCalendarBriefSection()
		);

		const cadre = projectsData.find((d) => d.project.id === 'cadre')!;
		expect(cadre.isShared).toBe(false);
		expect(cadre.readerTasks).toBeUndefined();
		expect(ids(briefData.todaysTasks)).toEqual(
			ids(cadreTasks.filter((t) => t.state_key !== 'done' && t.due_at === DUE_TODAY))
		);
		expect(ids(briefData.overdueTasks)).toEqual(['dj-overdue']);
		expect(db.calls.some((c) => c.table === 'onto_task_assignees')).toBe(false);
	});

	it('treats a project stored under the older user id as the reader’s own', async () => {
		const tables = briefTables();
		tables.onto_projects = [project({ id: 'own', name: 'Legacy', created_by: MATT.userId })];
		const { projectsData, briefData } = await loadAndPrepare(tables);
		expect(projectsData[0].isShared).toBe(false);
		expect(projectsData[0].readerTasks).toBeUndefined();
		expect(ids(briefData.todaysTasks)).toEqual(['own-1', 'own-given-away']);
	});

	it('hides nothing when the assignee read fails', async () => {
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { projectsData, briefData } = await loadAndPrepare(
			briefTables(),
			new Set(['onto_task_assignees'])
		);
		expect(projectsData.every((d) => d.readerTasks === undefined)).toBe(true);
		expect(ids(briefData.overdueTasks)).toEqual(['dj-overdue']);
		expect(briefData.todaysTasks).toHaveLength(6);
		expect(briefData.projects.find((p) => p.project.id === 'cadre')!.tasksScopedToReader).toBe(
			false
		);
		expect(errorSpy).toHaveBeenCalled();
		errorSpy.mockRestore();
	});

	it('keeps tasks that unblock others out of Start Here unless they are the reader’s', () => {
		const relations = (
			overrides: Partial<OntoProjectWithRelations>
		): OntoProjectWithRelations => ({
			project: project({ id: 'cadre', created_by: DJ_ACTOR }),
			isShared: true,
			activityLogs: [],
			startHere: null,
			tasks: [],
			goals: [],
			plans: [],
			milestones: [],
			risks: [],
			documents: [],
			requirements: [],
			edges: [],
			taskDependencies: new Map(),
			goalProgress: new Map(),
			recentUpdates: { tasks: [], goals: [], documents: [] },
			...overrides
		});
		const undated = { due_at: null, priority: 5 };
		const blocker = task({ id: 'dj-blocker', project_id: 'cadre', ...undated });
		const mattBlocker = task({ id: 'matt-blocker', project_id: 'cadre', ...undated });
		const waiting = task({ id: 'waiting', project_id: 'cadre', ...undated });
		const edge = (src: string): OntoEdge =>
			({
				id: `e-${src}`,
				project_id: 'cadre',
				src_id: 'waiting',
				src_kind: 'task',
				dst_id: src,
				dst_kind: 'task',
				rel: 'depends_on'
			}) as OntoEdge;
		const loader = new OntologyBriefDataLoader({} as never);
		const briefData = loader.prepareBriefData(
			[
				relations({
					tasks: [blocker, mattBlocker, waiting],
					readerTasks: [mattBlocker],
					edges: [edge('dj-blocker'), edge('matt-blocker')]
				})
			],
			BRIEF_DATE,
			'UTC',
			createEmptyCalendarBriefSection()
		);
		expect(briefData.projects[0].unblockingTasks.map((t) => t.id)).toEqual(['matt-blocker']);
	});
});

describe('Start Here goals', () => {
	it('skips an at-risk goal in a project someone else owns', () => {
		const goal = (id: string, projectId: string) =>
			({
				goal: { id, project_id: projectId, name: id },
				status: 'behind'
			}) as GoalProgress;
		const actions = extractPriorityActions({
			overdueTasks: [],
			todaysTasks: [],
			projects: [
				{ project: project({ id: 'cadre' }), isShared: true, unblockingTasks: [] },
				{ project: project({ id: 'own' }), isShared: false, unblockingTasks: [] }
			],
			goals: [goal('cadre-goal', 'cadre'), goal('own-goal', 'own')]
		});
		expect(actions.map((a) => a.text)).toEqual(['Address goal: own-goal']);
	});
});

describe('collectOthersTaskIds', () => {
	it('names only tasks left out of a narrowed project', () => {
		expect(
			[
				...collectOthersTaskIds([
					{ tasks: cadreTasks, readerTasks: [cadreTasks[2]] },
					{ tasks: ownTasks }
				])
			].sort()
		).toEqual(ids(cadreTasks.filter((t) => t.id !== 'assigned-to-matt')));
	});
});

describe('project write-up prompt', () => {
	it('tells the model whose tasks the lists hold in a shared project', async () => {
		const { briefData } = await loadAndPrepare(briefTables());
		const cadre = briefData.projects.find((p) => p.project.id === 'cadre')!;
		const own = briefData.projects.find((p) => p.project.id === 'own')!;
		const prompt = (p: typeof cadre) =>
			OntologyProjectBriefPrompt.buildUserPrompt({
				date: BRIEF_DATE,
				timezone: 'UTC',
				project: p
			});
		expect(prompt(cadre)).toContain('## Whose Tasks');
		expect(prompt(own)).not.toContain('## Whose Tasks');
	});
});
