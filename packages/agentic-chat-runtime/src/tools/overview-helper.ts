// packages/agentic-chat-runtime/src/tools/overview-helper.ts
import type { ProjectHierarchyRefV1 } from '@buildos/shared-types';
import { projectLogAuthorLabel, readProjectLogChannel } from '@buildos/shared-types';
import { buildActivityLogSummary } from './activity-log-summary';

/**
 * Where a project sits in the hierarchy (tasker 122), already filtered to
 * projects the viewer can open. Absent fields mean "nothing to say".
 */
export type ProjectHierarchyFields = {
	parent?: ProjectHierarchyRefV1;
	sub_project_count?: number;
	sub_projects?: ProjectHierarchyRefV1[];
};

export type ProjectRow = ProjectHierarchyFields & {
	id: string;
	name: string;
	state_key: string | null;
	description?: string | null;
	start_at?: string | null;
	end_at?: string | null;
	next_step_short?: string | null;
	updated_at: string | null;
	task_count?: number | null;
	document_count?: number | null;
	plan_count?: number | null;
	goal_count?: number | null;
};

export type TaskRow = {
	id: string;
	project_id: string;
	title: string | null;
	state_key: string | null;
	priority?: number | null;
	due_at?: string | null;
	completed_at?: string | null;
	updated_at?: string | null;
};

export type MilestoneRow = {
	id: string;
	project_id: string;
	title: string | null;
	state_key: string | null;
	due_at?: string | null;
	completed_at?: string | null;
	updated_at?: string | null;
};

export type PlanRow = {
	id: string;
	project_id: string;
	name: string | null;
	state_key: string | null;
	updated_at?: string | null;
};

export type RiskRow = {
	id: string;
	project_id: string;
	title: string | null;
	state_key: string | null;
	impact?: string | null;
	updated_at?: string | null;
};

export type EventRow = {
	id: string;
	project_id: string;
	title: string | null;
	state_key?: string | null;
	start_at?: string | null;
	end_at?: string | null;
	updated_at?: string | null;
};

export type ProjectLogRow = {
	project_id: string;
	entity_type: string;
	entity_id: string;
	action: string;
	created_at: string;
	changed_by?: string | null;
	changed_by_actor_id?: string | null;
	change_source?: string | null;
	/** Who the change came through, when the row recorded it (2026-12-04). */
	change_channel?: string | null;
	agent_run_id?: string | null;
	chat_session_id?: string | null;
	external_agent_caller_id?: string | null;
	after_data?: Record<string, unknown> | null;
	before_data?: Record<string, unknown> | null;
};

export type ProjectMemberRow = {
	id: string;
	project_id: string;
	actor_id: string;
	role_key: string | null;
	access: string | null;
	role_name?: string | null;
	role_description?: string | null;
	created_at?: string | null;
	actor?: unknown;
};

type OverviewProjectCounts = {
	active_tasks: number;
	blocked_tasks: number;
	overdue_tasks: number;
	due_soon_tasks: number;
	open_milestones: number;
	open_plans: number;
	open_risks: number;
	upcoming_events: number;
	collaborators: number;
};

type OverviewEntityCounts = {
	tasks: number;
	documents: number;
	plans: number;
	goals: number;
	collaborators: number;
};

type OverviewEntityTotals = OverviewEntityCounts & { projects: number };

type OverviewActivity = {
	entity_type: string;
	entity_id: string;
	action: string;
	title: string | null;
	description: string;
	changed_by: string | null;
	changed_by_actor_id: string | null;
	change_source: string | null;
	/**
	 * Who made the change, in words: "Jane", "Jane via BuildOS chat", "Jane's
	 * connected agent", "Jane's background run", "BuildOS". Null when the person is
	 * not a current member (the ids above still say who). Before 2026-12-04 the chat
	 * got ids only, so "what did Jane change?" could not be answered by name.
	 */
	changed_by_label: string | null;
	/** person, chat, connector, agent_run, buildos, agent (unnamed) or unknown. */
	changed_through: string;
	/** True when the person the chat is working for made the change. */
	changed_by_is_current_user?: boolean;
	created_at: string;
};

type OverviewCollaborator = {
	actor_id: string | null;
	display_name: string;
	email: string | null;
	role_key: string | null;
	role_name: string | null;
	role_description: string | null;
	access: string | null;
	is_current_user: boolean;
	joined_at: string | null;
};

type OverviewProjectSummary = {
	project_id: string;
	name: string;
	parent?: ProjectHierarchyRefV1;
	sub_project_count?: number;
	state_key: string | null;
	description: string | null;
	next_step_short: string | null;
	updated_at: string | null;
	counts: OverviewProjectCounts;
	entity_counts: OverviewEntityCounts;
	next_milestone: { id: string; title: string | null; due_at: string | null } | null;
	next_event: { id: string; title: string | null; start_at: string | null } | null;
	recent_activity: OverviewActivity[];
};

type WorkspaceOverviewPayload = {
	generated_at: string;
	scope: 'workspace';
	projects_returned: number;
	maybe_more: boolean;
	snapshot: {
		returned_projects: number;
		total_accessible_projects: number;
		project_limit: number;
		has_more_projects: boolean;
		totals_scope: 'returned_projects';
	};
	totals: OverviewProjectCounts & { projects: number };
	entity_totals: OverviewEntityTotals;
	projects: OverviewProjectSummary[];
	message: string;
};

type ProjectMatchCandidate = {
	project_id: string;
	name: string;
	state_key: string | null;
	updated_at: string | null;
};

type ProjectOverviewPayload = {
	generated_at: string;
	scope: 'project';
	match:
		| { status: 'resolved'; project_id: string; query: string | null }
		| { status: 'not_found'; query: string; candidates: [] }
		| { status: 'ambiguous'; query: string; candidates: ProjectMatchCandidate[] };
	project?: ProjectHierarchyFields & {
		id: string;
		name: string;
		state_key: string | null;
		description: string | null;
		start_at: string | null;
		end_at: string | null;
		next_step_short: string | null;
		updated_at: string | null;
	};
	counts?: OverviewProjectCounts;
	entity_counts?: OverviewEntityCounts;
	tasks?: Array<{
		id: string;
		title: string | null;
		state_key: string | null;
		priority: number | null;
		due_at: string | null;
		updated_at: string | null;
	}>;
	milestones?: Array<{
		id: string;
		title: string | null;
		state_key: string | null;
		due_at: string | null;
		updated_at: string | null;
	}>;
	collaborators?: {
		count: number;
		members: OverviewCollaborator[];
		truncated: boolean;
	};
	risks?: Array<{
		id: string;
		title: string | null;
		state_key: string | null;
		impact: string | null;
		updated_at: string | null;
	}>;
	upcoming_events?: Array<{
		id: string;
		title: string | null;
		start_at: string | null;
		end_at: string | null;
	}>;
	recent_activity?: OverviewActivity[];
	message: string;
};

type BuildWorkspaceOverviewParams = {
	projects: ProjectRow[];
	tasks: TaskRow[];
	milestones: MilestoneRow[];
	plans?: PlanRow[];
	risks: RiskRow[];
	events: EventRow[];
	projectLogs: ProjectLogRow[];
	members?: ProjectMemberRow[];
	maybeMore: boolean;
	totalProjects?: number;
	projectLimit?: number;
	now?: Date;
};

type BuildProjectOverviewParams = {
	project: ProjectRow;
	query?: string | null;
	tasks: TaskRow[];
	milestones: MilestoneRow[];
	plans?: PlanRow[];
	risks: RiskRow[];
	events: EventRow[];
	projectLogs: ProjectLogRow[];
	members?: ProjectMemberRow[];
	currentActorId?: string | null;
	now?: Date;
};

const COMPLETED_STATE_KEYS = new Set([
	'done',
	'completed',
	'closed',
	'archived',
	'cancelled',
	'canceled',
	'mitigated'
]);

const BLOCKED_STATE_KEYS = new Set(['blocked']);
const UPCOMING_EVENT_DAYS = 14;
const DUE_SOON_DAYS = 7;
// Overview payloads are bounded at the source: a workspace scan of eight
// projects has to fit the model's tool budget without losing projects
// (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F113).
const ACTIVITY_LIMIT = 2;
const PROJECT_ACTIVITY_LIMIT = 5;
const MAX_DESCRIPTION_CHARS = 200;
const MAX_ACTIVITY_TEXT_CHARS = 200;
const PROJECT_TASK_LIMIT = 8;
const PROJECT_MILESTONE_LIMIT = 5;
const PROJECT_RISK_LIMIT = 5;
const PROJECT_EVENT_LIMIT = 5;
const PROJECT_COLLABORATOR_LIMIT = 20;

function normalizeStateKey(value: string | null | undefined): string {
	return (value ?? '').trim().toLowerCase();
}

function boundText(value: string | null | undefined, maxChars: number): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	if (!trimmed) return null;
	if (trimmed.length <= maxChars) return trimmed;
	return `${trimmed.slice(0, Math.max(0, maxChars - 3))}...`;
}

function toTimestamp(value: string | null | undefined): number {
	if (!value) return Number.NEGATIVE_INFINITY;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

function parseTimestamp(value: string | null | undefined): number | null {
	if (!value) return null;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) ? parsed : null;
}

function isCompleted(stateKey: string | null | undefined, completedAt?: string | null): boolean {
	return Boolean(completedAt) || COMPLETED_STATE_KEYS.has(normalizeStateKey(stateKey));
}

function isBlocked(stateKey: string | null | undefined): boolean {
	return BLOCKED_STATE_KEYS.has(normalizeStateKey(stateKey));
}

function isOverdue(dueAt: string | null | undefined, nowMs: number): boolean {
	const dueMs = parseTimestamp(dueAt);
	return dueMs !== null && dueMs < nowMs;
}

function isDueSoon(dueAt: string | null | undefined, nowMs: number): boolean {
	const dueMs = parseTimestamp(dueAt);
	if (dueMs === null || dueMs < nowMs) return false;
	return dueMs <= nowMs + DUE_SOON_DAYS * 24 * 60 * 60 * 1000;
}

function isUpcomingEvent(startAt: string | null | undefined, nowMs: number): boolean {
	const startMs = parseTimestamp(startAt);
	if (startMs === null || startMs < nowMs) return false;
	return startMs <= nowMs + UPCOMING_EVENT_DAYS * 24 * 60 * 60 * 1000;
}

function isOpenRisk(stateKey: string | null | undefined): boolean {
	return !COMPLETED_STATE_KEYS.has(normalizeStateKey(stateKey));
}

function isOpenPlan(stateKey: string | null | undefined): boolean {
	return !COMPLETED_STATE_KEYS.has(normalizeStateKey(stateKey));
}

function extractActivityTitle(row: ProjectLogRow): string | null {
	const afterTitle = extractTitle(row.after_data);
	if (afterTitle) return afterTitle;
	return extractTitle(row.before_data);
}

function extractTitle(value: unknown): string | null {
	if (!value || typeof value !== 'object') return null;
	const record = value as Record<string, unknown>;
	const candidate =
		record.title ?? record.name ?? record.text ?? record.summary ?? record.display_name;
	return typeof candidate === 'string' ? candidate : null;
}

function impactRank(value: string | null | undefined): number {
	switch ((value ?? '').trim().toLowerCase()) {
		case 'critical':
			return 0;
		case 'high':
			return 1;
		case 'medium':
			return 2;
		case 'low':
			return 3;
		default:
			return 4;
	}
}

function buildProjectCounts(params: {
	tasks: TaskRow[];
	milestones: MilestoneRow[];
	plans: PlanRow[];
	risks: RiskRow[];
	events: EventRow[];
	members?: ProjectMemberRow[];
	nowMs: number;
}): OverviewProjectCounts {
	const { tasks, milestones, plans, risks, events, members = [], nowMs } = params;
	return {
		active_tasks: tasks.filter((task) => !isCompleted(task.state_key, task.completed_at))
			.length,
		blocked_tasks: tasks.filter(
			(task) => !isCompleted(task.state_key, task.completed_at) && isBlocked(task.state_key)
		).length,
		overdue_tasks: tasks.filter(
			(task) =>
				!isCompleted(task.state_key, task.completed_at) && isOverdue(task.due_at, nowMs)
		).length,
		due_soon_tasks: tasks.filter(
			(task) =>
				!isCompleted(task.state_key, task.completed_at) && isDueSoon(task.due_at, nowMs)
		).length,
		open_milestones: milestones.filter(
			(milestone) => !isCompleted(milestone.state_key, milestone.completed_at)
		).length,
		open_plans: plans.filter((plan) => isOpenPlan(plan.state_key)).length,
		open_risks: risks.filter((risk) => isOpenRisk(risk.state_key)).length,
		upcoming_events: events.filter((event) => isUpcomingEvent(event.start_at, nowMs)).length,
		collaborators: members.length
	};
}

function normalizeCount(value: number | null | undefined): number {
	return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

function buildEntityCounts(project: ProjectRow, collaboratorCount: number): OverviewEntityCounts {
	return {
		tasks: normalizeCount(project.task_count),
		documents: normalizeCount(project.document_count),
		plans: normalizeCount(project.plan_count),
		goals: normalizeCount(project.goal_count),
		collaborators: normalizeCount(collaboratorCount)
	};
}

function normalizeActor(value: unknown): Record<string, unknown> | null {
	if (!value) return null;
	if (Array.isArray(value)) {
		const first = value[0];
		return first && typeof first === 'object' && !Array.isArray(first)
			? (first as Record<string, unknown>)
			: null;
	}
	return typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function serializeCollaborator(
	member: ProjectMemberRow,
	currentActorId?: string | null
): OverviewCollaborator {
	const actor = normalizeActor(member.actor);
	const name = typeof actor?.name === 'string' && actor.name.trim() ? actor.name.trim() : null;
	const email =
		typeof actor?.email === 'string' && actor.email.trim() ? actor.email.trim() : null;
	const displayName =
		name ?? email ?? (member.actor_id === currentActorId ? 'You' : 'Project member');

	return {
		actor_id: member.actor_id ?? null,
		display_name: displayName,
		email,
		role_key: member.role_key ?? null,
		role_name: member.role_name?.trim() || null,
		role_description: member.role_description?.trim() || null,
		access: member.access ?? null,
		is_current_user: Boolean(currentActorId && member.actor_id === currentActorId),
		joined_at: member.created_at ?? null
	};
}

function sortCollaborators(currentActorId?: string | null) {
	return (left: ProjectMemberRow, right: ProjectMemberRow) => {
		if (currentActorId) {
			if (left.actor_id === currentActorId && right.actor_id !== currentActorId) return -1;
			if (right.actor_id === currentActorId && left.actor_id !== currentActorId) return 1;
		}

		const roleOrder: Record<string, number> = { owner: 0, editor: 1, viewer: 2 };
		const roleDelta =
			(roleOrder[left.role_key ?? ''] ?? 99) - (roleOrder[right.role_key ?? ''] ?? 99);
		if (roleDelta !== 0) return roleDelta;

		const leftLabel = serializeCollaborator(left, currentActorId).display_name;
		const rightLabel = serializeCollaborator(right, currentActorId).display_name;
		return leftLabel.localeCompare(rightLabel);
	};
}

function sortTasks(tasks: TaskRow[], nowMs: number): TaskRow[] {
	return [...tasks].sort((a, b) => {
		const aCompleted = isCompleted(a.state_key, a.completed_at);
		const bCompleted = isCompleted(b.state_key, b.completed_at);
		if (aCompleted !== bCompleted) return aCompleted ? 1 : -1;
		if (!aCompleted && !bCompleted) {
			const aOverdue = isOverdue(a.due_at, nowMs);
			const bOverdue = isOverdue(b.due_at, nowMs);
			if (aOverdue !== bOverdue) return aOverdue ? -1 : 1;

			const aBlocked = isBlocked(a.state_key);
			const bBlocked = isBlocked(b.state_key);
			if (aBlocked !== bBlocked) return aBlocked ? -1 : 1;

			const aDueSoon = isDueSoon(a.due_at, nowMs);
			const bDueSoon = isDueSoon(b.due_at, nowMs);
			if (aDueSoon !== bDueSoon) return aDueSoon ? -1 : 1;

			const aPriority =
				typeof a.priority === 'number' ? a.priority : Number.NEGATIVE_INFINITY;
			const bPriority =
				typeof b.priority === 'number' ? b.priority : Number.NEGATIVE_INFINITY;
			if (aPriority !== bPriority) return bPriority - aPriority;
		}

		return toTimestamp(b.updated_at) - toTimestamp(a.updated_at);
	});
}

function sortMilestones(milestones: MilestoneRow[], nowMs: number): MilestoneRow[] {
	return [...milestones].sort((a, b) => {
		const aCompleted = isCompleted(a.state_key, a.completed_at);
		const bCompleted = isCompleted(b.state_key, b.completed_at);
		if (aCompleted !== bCompleted) return aCompleted ? 1 : -1;

		const aDue = parseTimestamp(a.due_at);
		const bDue = parseTimestamp(b.due_at);
		if (aDue !== null && bDue !== null && aDue !== bDue) return aDue - bDue;
		if (aDue !== null && bDue === null) return -1;
		if (aDue === null && bDue !== null) return 1;

		const aOverdue = isOverdue(a.due_at, nowMs);
		const bOverdue = isOverdue(b.due_at, nowMs);
		if (aOverdue !== bOverdue) return aOverdue ? -1 : 1;

		return toTimestamp(b.updated_at) - toTimestamp(a.updated_at);
	});
}

function sortRisks(risks: RiskRow[]): RiskRow[] {
	return [...risks].sort((a, b) => {
		const aClosed = !isOpenRisk(a.state_key);
		const bClosed = !isOpenRisk(b.state_key);
		if (aClosed !== bClosed) return aClosed ? 1 : -1;
		const rankDelta = impactRank(a.impact) - impactRank(b.impact);
		if (rankDelta !== 0) return rankDelta;
		return toTimestamp(b.updated_at) - toTimestamp(a.updated_at);
	});
}

function sortEvents(events: EventRow[]): EventRow[] {
	return [...events].sort((a, b) => {
		const startDelta = toTimestamp(a.start_at) - toTimestamp(b.start_at);
		if (startDelta !== 0) return startDelta;
		return toTimestamp(b.updated_at) - toTimestamp(a.updated_at);
	});
}

/** The member who made a change: by actor when the row has one, else by user. */
function memberForLog(row: ProjectLogRow, members: ProjectMemberRow[]): ProjectMemberRow | null {
	return (
		members.find(
			(member) =>
				(row.changed_by_actor_id && member.actor_id === row.changed_by_actor_id) ||
				(row.changed_by && normalizeActor(member.actor)?.user_id === row.changed_by)
		) ?? null
	);
}

function activityAuthor(
	row: ProjectLogRow,
	people: { members: ProjectMemberRow[]; currentActorId?: string | null }
): Pick<OverviewActivity, 'changed_by_label' | 'changed_through' | 'changed_by_is_current_user'> {
	const channel = readProjectLogChannel(row);
	const member = memberForLog(row, people.members);
	const actor = member ? normalizeActor(member.actor) : null;
	const name = typeof actor?.name === 'string' && actor.name.trim() ? actor.name.trim() : null;
	return {
		// BuildOS's own work needs no person; anything else needs a name to say.
		changed_by_label: name || channel === 'buildos' ? projectLogAuthorLabel(row, name) : null,
		changed_through: channel,
		...(people.currentActorId && member
			? { changed_by_is_current_user: member.actor_id === people.currentActorId }
			: {})
	};
}

function buildActivity(
	rows: ProjectLogRow[],
	limit: number,
	people: { members: ProjectMemberRow[]; currentActorId?: string | null } = { members: [] }
): OverviewActivity[] {
	return [...rows]
		.sort((a, b) => toTimestamp(b.created_at) - toTimestamp(a.created_at))
		.slice(0, limit)
		.map((row) => {
			const summary = buildActivityLogSummary({
				action: row.action,
				entity_type: row.entity_type,
				entity_id: row.entity_id,
				entity_name: extractActivityTitle(row),
				before_data: row.before_data,
				after_data: row.after_data
			});

			return {
				entity_type: row.entity_type,
				entity_id: row.entity_id,
				action: row.action,
				title: extractActivityTitle(row) ?? summary.title,
				description: boundText(summary.description, MAX_ACTIVITY_TEXT_CHARS) ?? '',
				changed_by: row.changed_by ?? null,
				changed_by_actor_id: row.changed_by_actor_id ?? null,
				change_source: row.change_source ?? null,
				...activityAuthor(row, people),
				created_at: row.created_at
			};
		});
}

function groupByProjectId<T extends { project_id: string }>(rows: T[]): Map<string, T[]> {
	const map = new Map<string, T[]>();
	for (const row of rows) {
		const bucket = map.get(row.project_id);
		if (bucket) {
			bucket.push(row);
			continue;
		}
		map.set(row.project_id, [row]);
	}
	return map;
}

export function buildWorkspaceOverviewPayload(
	params: BuildWorkspaceOverviewParams
): WorkspaceOverviewPayload {
	const now = params.now ?? new Date();
	const nowMs = now.getTime();
	const tasksByProject = groupByProjectId(params.tasks);
	const milestonesByProject = groupByProjectId(params.milestones);
	const plansByProject = groupByProjectId(params.plans ?? []);
	const risksByProject = groupByProjectId(params.risks);
	const eventsByProject = groupByProjectId(params.events);
	const logsByProject = groupByProjectId(params.projectLogs);
	const membersByProject = groupByProjectId(params.members ?? []);

	const projects = params.projects.map((project) => {
		const tasks = tasksByProject.get(project.id) ?? [];
		const milestones = milestonesByProject.get(project.id) ?? [];
		const plans = plansByProject.get(project.id) ?? [];
		const risks = risksByProject.get(project.id) ?? [];
		const events = (eventsByProject.get(project.id) ?? []).filter((event) =>
			isUpcomingEvent(event.start_at, nowMs)
		);
		const members = membersByProject.get(project.id) ?? [];
		const recentActivity = buildActivity(logsByProject.get(project.id) ?? [], ACTIVITY_LIMIT, {
			members
		});
		const counts = buildProjectCounts({
			tasks,
			milestones,
			plans,
			risks,
			events,
			members,
			nowMs
		});
		const entityCounts = buildEntityCounts(project, counts.collaborators);
		const nextMilestone = sortMilestones(
			milestones.filter(
				(milestone) => !isCompleted(milestone.state_key, milestone.completed_at)
			),
			nowMs
		)[0];
		const nextEvent = sortEvents(events)[0];

		return {
			project_id: project.id,
			name: project.name,
			...(project.parent ? { parent: project.parent } : {}),
			...(project.sub_project_count ? { sub_project_count: project.sub_project_count } : {}),
			state_key: project.state_key,
			description: boundText(project.description, MAX_DESCRIPTION_CHARS),
			next_step_short: boundText(project.next_step_short, MAX_DESCRIPTION_CHARS),
			updated_at: project.updated_at,
			counts,
			entity_counts: entityCounts,
			next_milestone: nextMilestone
				? {
						id: nextMilestone.id,
						title: nextMilestone.title ?? null,
						due_at: nextMilestone.due_at ?? null
					}
				: null,
			next_event: nextEvent
				? {
						id: nextEvent.id,
						title: nextEvent.title ?? null,
						start_at: nextEvent.start_at ?? null
					}
				: null,
			recent_activity: recentActivity
		};
	});

	const totals = projects.reduce<WorkspaceOverviewPayload['totals']>(
		(acc, project) => {
			acc.projects += 1;
			acc.active_tasks += project.counts.active_tasks;
			acc.blocked_tasks += project.counts.blocked_tasks;
			acc.overdue_tasks += project.counts.overdue_tasks;
			acc.due_soon_tasks += project.counts.due_soon_tasks;
			acc.open_milestones += project.counts.open_milestones;
			acc.open_plans += project.counts.open_plans;
			acc.open_risks += project.counts.open_risks;
			acc.upcoming_events += project.counts.upcoming_events;
			acc.collaborators += project.counts.collaborators;
			return acc;
		},
		{
			projects: 0,
			active_tasks: 0,
			blocked_tasks: 0,
			overdue_tasks: 0,
			due_soon_tasks: 0,
			open_milestones: 0,
			open_plans: 0,
			open_risks: 0,
			upcoming_events: 0,
			collaborators: 0
		}
	);
	const entityTotals = projects.reduce<OverviewEntityTotals>(
		(acc, project) => {
			acc.projects += 1;
			acc.tasks += project.entity_counts.tasks;
			acc.documents += project.entity_counts.documents;
			acc.plans += project.entity_counts.plans;
			acc.goals += project.entity_counts.goals;
			acc.collaborators += project.entity_counts.collaborators;
			return acc;
		},
		{
			projects: 0,
			tasks: 0,
			documents: 0,
			plans: 0,
			goals: 0,
			collaborators: 0
		}
	);

	const projectLabel = projects.length === 1 ? 'project' : 'projects';
	const totalProjects = Math.max(params.totalProjects ?? projects.length, projects.length);
	const projectLimit = Math.max(params.projectLimit ?? projects.length, projects.length);
	const snapshotMessage =
		projects.length === 0
			? `Workspace overview prepared for 0 of ${totalProjects} accessible ${totalProjects === 1 ? 'project' : 'projects'}. Returned snapshot totals cover no projects.`
			: `Workspace overview prepared for ${projects.length} of ${totalProjects} accessible ${totalProjects === 1 ? 'project' : 'projects'}. Returned snapshot totals cover these ${projectLabel}.`;
	return {
		generated_at: now.toISOString(),
		scope: 'workspace',
		projects_returned: projects.length,
		maybe_more: params.maybeMore,
		snapshot: {
			returned_projects: projects.length,
			total_accessible_projects: totalProjects,
			project_limit: projectLimit,
			has_more_projects: params.maybeMore,
			totals_scope: 'returned_projects'
		},
		totals,
		entity_totals: entityTotals,
		projects,
		message: snapshotMessage
	};
}

export function resolveProjectMatch(
	projects: ProjectRow[],
	query: string
):
	| { status: 'resolved'; project: ProjectRow }
	| { status: 'not_found'; candidates: [] }
	| { status: 'ambiguous'; candidates: ProjectMatchCandidate[] } {
	const normalizedQuery = query.trim().toLowerCase();
	if (!normalizedQuery) {
		return { status: 'not_found', candidates: [] };
	}

	const exactMatches = projects.filter(
		(project) => project.name.trim().toLowerCase() === normalizedQuery
	);
	if (exactMatches.length === 1) {
		return { status: 'resolved', project: exactMatches[0]! };
	}
	if (exactMatches.length > 1) {
		return {
			status: 'ambiguous',
			candidates: exactMatches.map((project) => ({
				project_id: project.id,
				name: project.name,
				state_key: project.state_key,
				updated_at: project.updated_at
			}))
		};
	}

	if (projects.length === 1) {
		return { status: 'resolved', project: projects[0]! };
	}

	if (projects.length === 0) {
		return {
			status: 'not_found',
			candidates: []
		};
	}

	return {
		status: 'ambiguous',
		candidates: projects.map((project) => ({
			project_id: project.id,
			name: project.name,
			state_key: project.state_key,
			updated_at: project.updated_at
		}))
	};
}

export function buildProjectOverviewPayload(
	params: BuildProjectOverviewParams
): ProjectOverviewPayload {
	const now = params.now ?? new Date();
	const nowMs = now.getTime();
	const upcomingEvents = sortEvents(
		params.events.filter((event) => isUpcomingEvent(event.start_at, nowMs))
	).slice(0, PROJECT_EVENT_LIMIT);
	const counts = buildProjectCounts({
		tasks: params.tasks,
		milestones: params.milestones,
		plans: params.plans ?? [],
		risks: params.risks,
		events: upcomingEvents,
		members: params.members ?? [],
		nowMs
	});
	const tasks = sortTasks(
		params.tasks.filter((task) => !isCompleted(task.state_key, task.completed_at)),
		nowMs
	)
		.slice(0, PROJECT_TASK_LIMIT)
		.map((task) => ({
			id: task.id,
			title: task.title ?? null,
			state_key: task.state_key,
			priority: typeof task.priority === 'number' ? task.priority : null,
			due_at: task.due_at ?? null,
			updated_at: task.updated_at ?? null
		}));
	const milestones = sortMilestones(
		params.milestones.filter(
			(milestone) => !isCompleted(milestone.state_key, milestone.completed_at)
		),
		nowMs
	)
		.slice(0, PROJECT_MILESTONE_LIMIT)
		.map((milestone) => ({
			id: milestone.id,
			title: milestone.title ?? null,
			state_key: milestone.state_key,
			due_at: milestone.due_at ?? null,
			updated_at: milestone.updated_at ?? null
		}));
	const risks = sortRisks(params.risks.filter((risk) => isOpenRisk(risk.state_key)))
		.slice(0, PROJECT_RISK_LIMIT)
		.map((risk) => ({
			id: risk.id,
			title: risk.title ?? null,
			state_key: risk.state_key,
			impact: risk.impact ?? null,
			updated_at: risk.updated_at ?? null
		}));
	const recentActivity = buildActivity(params.projectLogs, PROJECT_ACTIVITY_LIMIT, {
		members: params.members ?? [],
		currentActorId: params.currentActorId
	});
	const allCollaborators = [...(params.members ?? [])].sort(
		sortCollaborators(params.currentActorId)
	);
	const collaboratorMembers = allCollaborators
		.slice(0, PROJECT_COLLABORATOR_LIMIT)
		.map((member) => serializeCollaborator(member, params.currentActorId));
	const entityCounts = buildEntityCounts(params.project, allCollaborators.length);

	return {
		generated_at: now.toISOString(),
		scope: 'project',
		match: {
			status: 'resolved',
			project_id: params.project.id,
			query: params.query ?? null
		},
		project: {
			id: params.project.id,
			name: params.project.name,
			...(params.project.parent ? { parent: params.project.parent } : {}),
			...(params.project.sub_project_count
				? {
						sub_project_count: params.project.sub_project_count,
						sub_projects: params.project.sub_projects ?? []
					}
				: {}),
			state_key: params.project.state_key,
			description: boundText(params.project.description, MAX_DESCRIPTION_CHARS),
			start_at: params.project.start_at ?? null,
			end_at: params.project.end_at ?? null,
			next_step_short: boundText(params.project.next_step_short, MAX_DESCRIPTION_CHARS),
			updated_at: params.project.updated_at
		},
		counts,
		entity_counts: entityCounts,
		tasks,
		milestones,
		collaborators: {
			count: allCollaborators.length,
			members: collaboratorMembers,
			truncated: allCollaborators.length > collaboratorMembers.length
		},
		risks,
		upcoming_events: upcomingEvents.map((event) => ({
			id: event.id,
			title: event.title ?? null,
			start_at: event.start_at ?? null,
			end_at: event.end_at ?? null
		})),
		recent_activity: recentActivity,
		message: `Project overview prepared for ${params.project.name}.`
	};
}
