// packages/agentic-chat-runtime/src/tools/overview-reads.ts
//
// Shared overview/utility read tools (Phase 4 Slice 18 S3-T5). These are the
// get_field_info / get_workspace_overview / get_project_overview
// implementations extracted from the legacy web
// apps/web/src/lib/services/agentic-chat/tools/core/executors/utility-executor.ts
// as free functions over the shared read context, so web (RLS user client) and
// the worker (service-role client + explicit actor scoping via the access
// port) produce byte-identical payloads. The pure payload builders already
// live in ./overview-helper (T1); this module adds the data loaders and the
// tool entry points.

import {
	buildProjectOverviewPayload,
	buildWorkspaceOverviewPayload,
	resolveProjectMatch,
	type EventRow,
	type MilestoneRow,
	type PlanRow,
	type ProjectLogRow,
	type ProjectMemberRow,
	type ProjectRow,
	type RiskRow,
	type TaskRow
} from './overview-helper';
import {
	PROJECT_HIERARCHY_SUB_PROJECT_LIMIT,
	projectHierarchyFieldsV1,
	type ProjectHierarchyIndexV1
} from '@buildos/shared-types';
import {
	filterReadableProjectSummaries,
	type AgenticChatToolProjectSummaryV1
} from './access-port';
import { ENTITY_FIELD_INFO } from './entity-field-info';
import type { AgenticChatSharedReadContextV1 } from './ontology-reads';
import { loadProjectHierarchyIndex } from './project-hierarchy-reads';

// ============================================
// ARG TYPES (mirrors the legacy web executor args)
// ============================================

export interface SharedGetFieldInfoArgs {
	entity_type: string;
	field_name?: string;
}

export interface SharedGetWorkspaceOverviewArgs {
	project_limit?: number;
}

export interface SharedGetProjectOverviewArgs {
	project_id?: string;
	query?: string;
}

// ============================================
// PROJECT SUMMARY MAPPING (byte-identical to the legacy web executor)
// ============================================

function mapProjectSummaryToOverviewRow(summary: {
	id: string;
	name: string;
	state_key: string;
	description: string | null;
	next_step_short: string | null;
	updated_at: string;
	task_count: number;
	document_count: number;
	plan_count: number;
	goal_count: number;
}): ProjectRow {
	return {
		id: summary.id,
		name: summary.name,
		state_key: summary.state_key,
		description: summary.description ?? null,
		// The summaries RPC carries no start_at/end_at. loadOverviewProjectData
		// fetches them and mergeProjectScheduleDates fills them in.
		start_at: null,
		end_at: null,
		next_step_short: summary.next_step_short ?? null,
		updated_at: summary.updated_at ?? null,
		task_count: summary.task_count,
		document_count: summary.document_count,
		plan_count: summary.plan_count,
		goal_count: summary.goal_count
	};
}

type OverviewProjectSummary = Parameters<typeof mapProjectSummaryToOverviewRow>[0];

// ============================================
// DATA LOADERS
// ============================================

/**
 * The user's Workspace (loose notes, docs and tasks; onto_projects.kind 'workspace')
 * is not a project: overviews list it apart and never count it (tasker 146).
 */
function isWorkspaceSummary(summary: AgenticChatToolProjectSummaryV1): boolean {
	return summary.kind === 'workspace';
}

/** The one line an overview carries about the Workspace (counts from its summary row). */
export type OverviewWorkspaceLineV1 = {
	project_id: string;
	task_count: number;
	document_count: number;
	note: string;
};

function workspaceLine(
	summaries: readonly AgenticChatToolProjectSummaryV1[]
): OverviewWorkspaceLineV1 | null {
	const workspace = summaries.find(isWorkspaceSummary);
	if (!workspace) return null;
	const counted = (value: unknown) =>
		typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
	return {
		project_id: String(workspace.id),
		task_count: counted(workspace.task_count),
		document_count: counted(workspace.document_count),
		note: 'Loose notes, docs and tasks. Not a project; not counted above.'
	};
}

async function loadOverviewProjectRows(
	context: AgenticChatSharedReadContextV1,
	params: {
		projectLimit: number;
		query?: string;
		projectId?: string;
	}
): Promise<{
	projects: ProjectRow[];
	maybeMore: boolean;
	totalProjects: number;
	/** Every project the viewer can open (unfiltered): the hierarchy's visibility set. */
	accessible: AgenticChatToolProjectSummaryV1[];
	workspace: OverviewWorkspaceLineV1 | null;
}> {
	const projectSummaries = await context.access.resolveProjectSummaries();
	const workspace = workspaceLine(projectSummaries);
	// Direct project_id lookups bypass the paused filter (legacy behavior);
	// list/query flows use the single shared paused-project predicate and leave
	// the Workspace out (it is not a project and never counts as one).
	const visibleSummaries = (params.projectId
		? projectSummaries
		: filterReadableProjectSummaries(projectSummaries).filter(
				(summary) => !isWorkspaceSummary(summary)
			)) as unknown as OverviewProjectSummary[];
	const sortedProjects = [...visibleSummaries]
		.sort((a, b) => {
			const aTs = a.updated_at ? Date.parse(a.updated_at) : Number.NEGATIVE_INFINITY;
			const bTs = b.updated_at ? Date.parse(b.updated_at) : Number.NEGATIVE_INFINITY;
			return bTs - aTs;
		})
		.map((summary) => mapProjectSummaryToOverviewRow(summary));

	if (params.projectId) {
		const project = sortedProjects.find((row) => row.id === params.projectId);
		return {
			projects: project ? [project] : [],
			maybeMore: false,
			totalProjects: project ? 1 : 0,
			accessible: projectSummaries,
			workspace
		};
	}

	const normalizedQuery =
		typeof params.query === 'string' && params.query.trim().length > 0
			? params.query.trim().toLocaleLowerCase()
			: null;
	const rows = normalizedQuery
		? sortedProjects.filter((row) => row.name.toLocaleLowerCase().includes(normalizedQuery))
		: sortedProjects;

	return {
		projects: rows.slice(0, params.projectLimit),
		maybeMore: rows.length > params.projectLimit,
		totalProjects: rows.length,
		accessible: projectSummaries,
		workspace
	};
}

/**
 * Task rows fetched per overview project. Overview counts only open tasks, so
 * rows are ordered open-first; past the cap the payload says it was truncated
 * instead of silently undercounting.
 */
const OVERVIEW_TASKS_PER_PROJECT = 250;
const OVERVIEW_TASK_FETCH_CAP = 2000;

function overviewTaskFetchLimit(projectCount: number): number {
	return Math.min(
		OVERVIEW_TASK_FETCH_CAP,
		Math.max(1, projectCount) * OVERVIEW_TASKS_PER_PROJECT
	);
}

/** The project schedule the summaries RPC does not return, keyed by project id. */
export type OverviewProjectScheduleRow = {
	id: string;
	start_at: string | null;
	end_at: string | null;
};

/**
 * Fill a summary-derived project row's start_at/end_at from the schedule rows
 * read off `onto_projects`. Local to the overview payloads so the shared
 * project-summary type keeps its shape.
 */
function mergeProjectScheduleDates(
	project: ProjectRow,
	schedules: readonly OverviewProjectScheduleRow[]
): ProjectRow {
	const schedule = schedules.find((row) => String(row.id) === String(project.id));
	if (!schedule) return project;
	return {
		...project,
		start_at: schedule.start_at ?? null,
		end_at: schedule.end_at ?? null
	};
}

async function loadOverviewProjectData(
	context: AgenticChatSharedReadContextV1,
	projectIds: string[]
): Promise<{
	projectSchedules: OverviewProjectScheduleRow[];
	tasks: TaskRow[];
	milestones: MilestoneRow[];
	plans: PlanRow[];
	risks: RiskRow[];
	events: EventRow[];
	projectLogs: ProjectLogRow[];
	members: ProjectMemberRow[];
	tasksTruncated: boolean;
	taskFetchLimit: number;
}> {
	const taskFetchLimit = overviewTaskFetchLimit(projectIds.length);
	if (projectIds.length === 0) {
		return {
			projectSchedules: [],
			tasks: [],
			milestones: [],
			plans: [],
			risks: [],
			events: [],
			projectLogs: [],
			members: [],
			tasksTruncated: false,
			taskFetchLimit
		};
	}

	const supabaseAny = context.client as any;
	const now = new Date();
	const eventStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
	const eventEnd = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000).toISOString();

	const [
		projectsRes,
		tasksRes,
		milestonesRes,
		plansRes,
		risksRes,
		eventsRes,
		logsRes,
		membersRes
	] = await Promise.all([
		// The summaries RPC has no start_at/end_at columns, so the project's own
		// schedule is read here alongside its children. `projectIds` is already
		// access-filtered by the caller, exactly like every query below it.
		supabaseAny.from('onto_projects').select('id, start_at, end_at').in('id', projectIds),
		// Archived rows are out of the working set, like deleted ones.
		supabaseAny
			.from('onto_tasks')
			.select('id, project_id, title, state_key, priority, due_at, completed_at, updated_at')
			.in('project_id', projectIds)
			.is('deleted_at', null)
			.is('archived_at', null)
			.order('completed_at', { ascending: true, nullsFirst: true })
			.order('updated_at', { ascending: false })
			// One extra row detects truncation without a separate count query.
			.limit(taskFetchLimit + 1),
		supabaseAny
			.from('onto_milestones')
			.select('id, project_id, title, state_key, due_at, completed_at, updated_at')
			.in('project_id', projectIds)
			.is('deleted_at', null)
			.is('archived_at', null),
		supabaseAny
			.from('onto_plans')
			.select('id, project_id, name, state_key, updated_at')
			.in('project_id', projectIds)
			.is('deleted_at', null)
			.is('archived_at', null),
		supabaseAny
			.from('onto_risks')
			.select('id, project_id, title, state_key, impact, updated_at')
			.in('project_id', projectIds)
			.is('deleted_at', null)
			.is('archived_at', null),
		supabaseAny
			.from('onto_events')
			.select('id, project_id, title, state_key, start_at, end_at, updated_at')
			.in('project_id', projectIds)
			.is('deleted_at', null)
			.gte('start_at', eventStart)
			.lte('start_at', eventEnd),
		supabaseAny
			.from('onto_project_logs')
			.select(
				'project_id, entity_type, entity_id, action, created_at, changed_by, changed_by_actor_id, change_source, change_channel, agent_run_id, chat_session_id, external_agent_caller_id, after_data, before_data'
			)
			.in('project_id', projectIds)
			.order('created_at', { ascending: false })
			.limit(Math.max(12, projectIds.length * 6)),
		supabaseAny
			.from('onto_project_members')
			.select(
				'id, project_id, actor_id, role_key, access, role_name, role_description, created_at, actor:onto_actors!onto_project_members_actor_id_fkey(id, user_id, name, email)'
			)
			.in('project_id', projectIds)
			.is('removed_at', null)
	]);

	const failures = [
		['project schedules', projectsRes.error],
		['tasks', tasksRes.error],
		['milestones', milestonesRes.error],
		['plans', plansRes.error],
		['risks', risksRes.error],
		['events', eventsRes.error],
		['project activity', logsRes.error],
		['project collaborators', membersRes.error]
	].filter((entry) => entry[1]);
	if (failures.length > 0) {
		const [label, error] = failures[0]!;
		throw new Error(`Failed to load ${label} for overview: ${error.message}`);
	}

	const fetchedTasks: TaskRow[] = Array.isArray(tasksRes.data) ? tasksRes.data : [];
	const tasksTruncated = fetchedTasks.length > taskFetchLimit;
	return {
		projectSchedules: Array.isArray(projectsRes.data) ? projectsRes.data : [],
		tasks: tasksTruncated ? fetchedTasks.slice(0, taskFetchLimit) : fetchedTasks,
		milestones: Array.isArray(milestonesRes.data) ? milestonesRes.data : [],
		plans: Array.isArray(plansRes.data) ? plansRes.data : [],
		risks: Array.isArray(risksRes.data) ? risksRes.data : [],
		events: Array.isArray(eventsRes.data) ? eventsRes.data : [],
		projectLogs: Array.isArray(logsRes.data) ? logsRes.data : [],
		members: Array.isArray(membersRes.data) ? membersRes.data : [],
		tasksTruncated,
		taskFetchLimit
	};
}

/**
 * Tasker 122: the parent (when the viewer can open it) and readable
 * sub-projects. A null index (lookup failed) leaves the row unchanged.
 */
function withProjectHierarchy(
	project: ProjectRow,
	hierarchy: ProjectHierarchyIndexV1 | null,
	subProjectLimit = 0
): ProjectRow {
	const fields = projectHierarchyFieldsV1(hierarchy, String(project.id), { subProjectLimit });
	return Object.keys(fields).length > 0 ? { ...project, ...fields } : project;
}

/** Flag a payload whose task-derived counts come from a capped task read. */
function withTaskTruncation(
	payload: Record<string, any>,
	related: { tasksTruncated: boolean; taskFetchLimit: number }
): Record<string, any> {
	if (!related.tasksTruncated) return payload;
	return {
		...payload,
		tasks_truncated: true,
		task_fetch_limit: related.taskFetchLimit
	};
}

// ============================================
// FIELD INFO
// ============================================

/**
 * Get field schema information for an entity type. Pure lookup over the
 * static ENTITY_FIELD_INFO catalog; needs no host context.
 */
export function getFieldInfo(args: SharedGetFieldInfoArgs): {
	entity_type: string;
	fields: Record<string, unknown>;
	message: string;
} {
	const { entity_type, field_name } = args;

	// Validate entity_type is provided
	if (!entity_type || entity_type === 'undefined' || entity_type === 'null') {
		const validTypes = Object.keys(ENTITY_FIELD_INFO).join(', ');
		throw new Error(
			`The 'entity_type' parameter is required to specify which entity's field schema to return. ` +
				`This helps you understand what properties are available when creating or updating entities. ` +
				`Valid types: ${validTypes}. Example: get_field_info({ entity_type: "ontology_project" })`
		);
	}

	const schema = ENTITY_FIELD_INFO[entity_type];
	if (!schema) {
		throw new Error(
			`Unknown entity type: ${entity_type}. Valid types: ${Object.keys(ENTITY_FIELD_INFO).join(', ')}`
		);
	}

	if (field_name) {
		const field = schema[field_name];
		if (!field) {
			// Tasker 122: "Available fields: …" read as proof that a field does not
			// exist, and on 10-16 chat told the owner projects can't nest because
			// parent_project_id was missing here. This list is curated, not the schema.
			throw new Error(
				`Field "${field_name}" is not in the curated field guide for "${entity_type}". This does not mean the field doesn't exist. Curated fields: ${Object.keys(schema).join(', ')}`
			);
		}

		return {
			entity_type,
			fields: { [field_name]: field },
			message: `Field information for ${entity_type}.${field_name}`
		};
	}

	return {
		entity_type,
		fields: schema,
		message: `Commonly-used fields for ${entity_type}`
	};
}

// ============================================
// OVERVIEW TOOLS
// ============================================

export async function getWorkspaceOverview(
	context: AgenticChatSharedReadContextV1,
	args: SharedGetWorkspaceOverviewArgs = {}
): Promise<Record<string, any>> {
	const projectLimit = Math.max(1, Math.min(20, Math.floor(args.project_limit ?? 8)));
	const { projects, maybeMore, totalProjects, accessible, workspace } =
		await loadOverviewProjectRows(context, { projectLimit });
	const withWorkspace = (payload: Record<string, any>) =>
		workspace ? { ...payload, workspace } : payload;
	if (projects.length === 0) {
		return withWorkspace(
			buildWorkspaceOverviewPayload({
				projects: [],
				tasks: [],
				milestones: [],
				plans: [],
				risks: [],
				events: [],
				projectLogs: [],
				members: [],
				maybeMore: false,
				totalProjects,
				projectLimit
			})
		);
	}

	const projectIds = projects.map((project) => String(project.id));
	const [related, hierarchy] = await Promise.all([
		loadOverviewProjectData(context, projectIds),
		loadProjectHierarchyIndex(context, accessible)
	]);
	const payload = buildWorkspaceOverviewPayload({
		projects: projects.map((project) =>
			withProjectHierarchy(
				mergeProjectScheduleDates(project, related.projectSchedules),
				hierarchy
			)
		),
		tasks: related.tasks,
		milestones: related.milestones,
		plans: related.plans,
		risks: related.risks,
		events: related.events,
		projectLogs: related.projectLogs,
		members: related.members,
		maybeMore,
		totalProjects,
		projectLimit
	});
	return withWorkspace(withTaskTruncation(payload, related));
}

export async function getProjectOverview(
	context: AgenticChatSharedReadContextV1,
	args: SharedGetProjectOverviewArgs = {}
): Promise<Record<string, any>> {
	const directProjectId =
		typeof args.project_id === 'string' && args.project_id.trim().length > 0
			? args.project_id.trim()
			: undefined;
	const query =
		typeof args.query === 'string' && args.query.trim().length > 0 ? args.query.trim() : '';

	if (!directProjectId && !query) {
		throw new Error('get_project_overview requires project_id or query');
	}

	const { projects, accessible } = await loadOverviewProjectRows(context, {
		projectLimit: directProjectId ? 1 : 6,
		query: directProjectId ? undefined : query,
		projectId: directProjectId
	});

	if (directProjectId) {
		const project = projects[0];
		if (!project) {
			return {
				generated_at: new Date().toISOString(),
				scope: 'project',
				match: {
					status: 'not_found',
					query: directProjectId,
					candidates: []
				},
				message: 'No accessible project matched that project_id.'
			};
		}

		const [related, hierarchy] = await Promise.all([
			loadOverviewProjectData(context, [String(project.id)]),
			loadProjectHierarchyIndex(context, accessible)
		]);
		return withTaskTruncation(
			buildProjectOverviewPayload({
				project: withProjectHierarchy(
					mergeProjectScheduleDates(project, related.projectSchedules),
					hierarchy,
					PROJECT_HIERARCHY_SUB_PROJECT_LIMIT
				),
				tasks: related.tasks,
				milestones: related.milestones,
				plans: related.plans,
				risks: related.risks,
				events: related.events,
				projectLogs: related.projectLogs,
				members: related.members,
				currentActorId: await context.access.getActorId()
			}),
			related
		);
	}

	const match = resolveProjectMatch(projects, query);
	if (match.status === 'not_found') {
		return {
			generated_at: new Date().toISOString(),
			scope: 'project',
			match: {
				status: 'not_found',
				query,
				candidates: []
			},
			message: `No accessible project matched "${query}".`
		};
	}
	if (match.status === 'ambiguous') {
		return {
			generated_at: new Date().toISOString(),
			scope: 'project',
			match: {
				status: 'ambiguous',
				query,
				candidates: match.candidates
			},
			message: `Multiple accessible projects matched "${query}".`
		};
	}

	const [related, hierarchy] = await Promise.all([
		loadOverviewProjectData(context, [match.project.id]),
		loadProjectHierarchyIndex(context, accessible)
	]);
	return withTaskTruncation(
		buildProjectOverviewPayload({
			project: withProjectHierarchy(
				mergeProjectScheduleDates(match.project, related.projectSchedules),
				hierarchy,
				PROJECT_HIERARCHY_SUB_PROJECT_LIMIT
			),
			query,
			tasks: related.tasks,
			milestones: related.milestones,
			plans: related.plans,
			risks: related.risks,
			events: related.events,
			projectLogs: related.projectLogs,
			members: related.members,
			currentActorId: await context.access.getActorId()
		}),
		related
	);
}
