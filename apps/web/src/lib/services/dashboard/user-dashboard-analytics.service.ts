// apps/web/src/lib/services/dashboard/user-dashboard-analytics.service.ts
/**
 * Builds dashboard analytics payload for authenticated users.
 * Focus: project activity + recent entity updates + chat session context.
 */

import type { TypedSupabaseClient } from '@buildos/supabase-client';
import type { ChatSession, Database } from '@buildos/shared-types';
import type { ServerTiming } from '$lib/server/server-timing';
import {
	ensureActorId,
	fetchProjectSummaries,
	isWorkspaceProject,
	type OntologyProjectSummary
} from '$lib/services/ontology/ontology-projects.service';
import type {
	UserDashboardAnalytics,
	DashboardChatSessionActivity,
	DashboardProjectActivity,
	DashboardTaskActivity,
	DashboardDocumentActivity,
	DashboardGoalActivity,
	DashboardActivityAction
} from '$lib/types/dashboard-analytics';
import { createEmptyUserDashboardAnalytics } from '$lib/types/dashboard-analytics';

type TaskRow = Pick<
	Database['public']['Tables']['onto_tasks']['Row'],
	| 'id'
	| 'project_id'
	| 'title'
	| 'state_key'
	| 'updated_at'
	| 'due_at'
	| 'created_at'
	| 'completed_at'
>;

type DocumentRow = Pick<
	Database['public']['Tables']['onto_documents']['Row'],
	'id' | 'project_id' | 'title' | 'state_key' | 'updated_at' | 'created_at'
>;

type GoalRow = Pick<
	Database['public']['Tables']['onto_goals']['Row'],
	| 'id'
	| 'project_id'
	| 'name'
	| 'state_key'
	| 'updated_at'
	| 'target_date'
	| 'created_at'
	| 'completed_at'
>;

const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT_LIST_LIMIT = 12;
const ACTIVE_TASK_STATES = ['todo', 'in_progress', 'blocked'] as const;
const TERMINAL_PROJECT_STATES = new Set([
	'done',
	'completed',
	'canceled',
	'cancelled',
	'closed',
	'archived',
	'abandoned',
	'paused'
]);

function toNonNegativeInt(value: unknown): number {
	if (typeof value === 'number' && Number.isFinite(value)) {
		return Math.max(0, Math.floor(value));
	}
	if (typeof value === 'string') {
		const parsed = Number(value);
		if (Number.isFinite(parsed)) {
			return Math.max(0, Math.floor(parsed));
		}
	}
	return 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

function toTrimmedString(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

function toNullableString(value: unknown): string | null {
	return toTrimmedString(value);
}

const EPOCH_ISO = new Date(0).toISOString();

function toIsoTimestamp(value: unknown, fallback: string = EPOCH_ISO): string {
	const timestamp = toTrimmedString(value);
	if (!timestamp) return fallback;
	return Number.isNaN(Date.parse(timestamp)) ? fallback : timestamp;
}

function toBooleanFlag(value: unknown): boolean {
	if (typeof value === 'boolean') return value;
	if (typeof value === 'number') return value === 1;
	if (typeof value === 'string') {
		const normalized = value.trim().toLowerCase();
		return (
			normalized === 'true' ||
			normalized === '1' ||
			normalized === 't' ||
			normalized === 'yes'
		);
	}
	return false;
}

function normalizeRecentProjects(raw: unknown): DashboardProjectActivity[] {
	if (!Array.isArray(raw)) return [];

	return raw.flatMap((entry) => {
		if (!isRecord(entry)) return [];

		const id = toTrimmedString(entry.id) ?? toTrimmedString(entry.project_id);
		if (!id) return [];
		const parentProjectId = toTrimmedString(entry.parent_project_id);

		return [
			{
				id,
				name:
					toTrimmedString(entry.name) ??
					toTrimmedString(entry.project_name) ??
					'Untitled project',
				state_key: toTrimmedString(entry.state_key) ?? 'active',
				is_shared: toBooleanFlag(entry.is_shared),
				updated_at: toIsoTimestamp(entry.updated_at),
				task_count: toNonNegativeInt(entry.task_count),
				goal_count: toNonNegativeInt(entry.goal_count),
				document_count: toNonNegativeInt(entry.document_count),
				...(parentProjectId ? { parent_project_id: parentProjectId } : {})
			}
		];
	});
}

function normalizeRecentTasks(raw: unknown): DashboardTaskActivity[] {
	if (!Array.isArray(raw)) return [];

	return raw.flatMap((entry) => {
		if (!isRecord(entry)) return [];

		const id = toTrimmedString(entry.id);
		const projectId = toTrimmedString(entry.project_id);
		if (!id || !projectId) return [];

		const createdAt = toNullableString(entry.created_at);
		const completedAt = toNullableString(entry.completed_at);
		const updatedAt = toIsoTimestamp(entry.updated_at);

		return [
			{
				id,
				project_id: projectId,
				project_name: toTrimmedString(entry.project_name) ?? 'Unknown project',
				title: toTrimmedString(entry.title) ?? 'Untitled task',
				state_key: toTrimmedString(entry.state_key) ?? '',
				due_at: toNullableString(entry.due_at),
				created_at: createdAt,
				completed_at: completedAt,
				updated_at: updatedAt,
				action_label: inferActionLabel(createdAt, updatedAt, completedAt)
			}
		];
	});
}

function normalizeRecentDocuments(raw: unknown): DashboardDocumentActivity[] {
	if (!Array.isArray(raw)) return [];

	return raw.flatMap((entry) => {
		if (!isRecord(entry)) return [];

		const id = toTrimmedString(entry.id);
		const projectId = toTrimmedString(entry.project_id);
		if (!id || !projectId) return [];

		const createdAt = toNullableString(entry.created_at);
		const updatedAt = toIsoTimestamp(entry.updated_at);

		return [
			{
				id,
				project_id: projectId,
				project_name: toTrimmedString(entry.project_name) ?? 'Unknown project',
				title: toTrimmedString(entry.title) ?? 'Untitled document',
				state_key: toTrimmedString(entry.state_key) ?? '',
				created_at: createdAt,
				updated_at: updatedAt,
				action_label: inferActionLabel(createdAt, updatedAt, null)
			}
		];
	});
}

function normalizeRecentGoals(raw: unknown): DashboardGoalActivity[] {
	if (!Array.isArray(raw)) return [];

	return raw.flatMap((entry) => {
		if (!isRecord(entry)) return [];

		const id = toTrimmedString(entry.id);
		const projectId = toTrimmedString(entry.project_id);
		if (!id || !projectId) return [];

		const createdAt = toNullableString(entry.created_at);
		const completedAt = toNullableString(entry.completed_at);
		const updatedAt = toIsoTimestamp(entry.updated_at);

		return [
			{
				id,
				project_id: projectId,
				project_name: toTrimmedString(entry.project_name) ?? 'Unknown project',
				name: toTrimmedString(entry.name) ?? 'Untitled goal',
				state_key: toTrimmedString(entry.state_key) ?? '',
				target_date: toNullableString(entry.target_date),
				created_at: createdAt,
				completed_at: completedAt,
				updated_at: updatedAt,
				action_label: inferActionLabel(createdAt, updatedAt, completedAt)
			}
		];
	});
}

function normalizeRecentChatSessions(raw: unknown): DashboardChatSessionActivity[] {
	if (!Array.isArray(raw)) return [];

	return raw.flatMap((entry) => {
		if (!isRecord(entry)) return [];

		const id = toTrimmedString(entry.id);
		if (!id) return [];

		return [
			{
				id,
				title: toTrimmedString(entry.title) ?? UNTITLED_CHAT,
				summary: toNullableString(entry.summary),
				status: toTrimmedString(entry.status) ?? 'active',
				context_type: toNullableString(entry.context_type),
				entity_id: toNullableString(entry.entity_id),
				context_label: toTrimmedString(entry.context_label) ?? 'Chat session',
				project_id: toNullableString(entry.project_id),
				project_name: toNullableString(entry.project_name),
				message_count: toNonNegativeInt(entry.message_count),
				last_activity_at: toIsoTimestamp(entry.last_activity_at)
			}
		];
	});
}

function normalizeDashboardAnalyticsPayload(raw: unknown): UserDashboardAnalytics {
	const payload = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
	const snapshot =
		typeof payload.snapshot === 'object' && payload.snapshot !== null
			? (payload.snapshot as Record<string, unknown>)
			: {};
	const attention =
		typeof payload.attention === 'object' && payload.attention !== null
			? (payload.attention as Record<string, unknown>)
			: {};
	const recent =
		typeof payload.recent === 'object' && payload.recent !== null
			? (payload.recent as Record<string, unknown>)
			: {};

	const projects = normalizeRecentProjects(recent.projects);
	const tasks = normalizeRecentTasks(recent.tasks);
	const documents = normalizeRecentDocuments(recent.documents);
	const goals = normalizeRecentGoals(recent.goals);
	const chatSessions = normalizeRecentChatSessions(recent.chatSessions);

	return {
		snapshot: {
			totalProjects: toNonNegativeInt(snapshot.totalProjects),
			activeProjects: toNonNegativeInt(snapshot.activeProjects),
			totalTasks: toNonNegativeInt(snapshot.totalTasks),
			totalGoals: toNonNegativeInt(snapshot.totalGoals),
			totalDocuments: toNonNegativeInt(snapshot.totalDocuments),
			tasksUpdated24h: toNonNegativeInt(snapshot.tasksUpdated24h),
			tasksUpdated7d: toNonNegativeInt(snapshot.tasksUpdated7d),
			documentsUpdated24h: toNonNegativeInt(snapshot.documentsUpdated24h),
			documentsUpdated7d: toNonNegativeInt(snapshot.documentsUpdated7d),
			goalsUpdated24h: toNonNegativeInt(snapshot.goalsUpdated24h),
			goalsUpdated7d: toNonNegativeInt(snapshot.goalsUpdated7d),
			chatSessions24h: toNonNegativeInt(snapshot.chatSessions24h),
			chatSessions7d: toNonNegativeInt(snapshot.chatSessions7d)
		},
		attention: {
			overdueTasks: toNonNegativeInt(attention.overdueTasks),
			staleProjects7d: toNonNegativeInt(attention.staleProjects7d),
			staleProjects30d: toNonNegativeInt(attention.staleProjects30d)
		},
		recent: {
			projects,
			tasks,
			documents,
			goals,
			chatSessions
		}
	};
}

const CREATED_THRESHOLD_MS = 10_000;

function inferActionLabel(
	createdAt: string | null | undefined,
	updatedAt: string | null | undefined,
	completedAt: string | null | undefined
): DashboardActivityAction {
	if (completedAt) {
		const completedMs = Date.parse(completedAt);
		const updatedMs = Date.parse(updatedAt ?? '');
		if (!Number.isNaN(completedMs) && !Number.isNaN(updatedMs)) {
			if (Math.abs(completedMs - updatedMs) < CREATED_THRESHOLD_MS) return 'Completed';
		}
	}
	if (createdAt && updatedAt) {
		const createdMs = Date.parse(createdAt);
		const updatedMs = Date.parse(updatedAt);
		if (!Number.isNaN(createdMs) && !Number.isNaN(updatedMs)) {
			if (Math.abs(updatedMs - createdMs) < CREATED_THRESHOLD_MS) return 'Created';
		}
	}
	return 'Updated';
}

function normalizeStateKey(stateKey: string | null | undefined): string {
	return (stateKey ?? '').trim().toLowerCase();
}

function isActiveProjectState(stateKey: string | null | undefined): boolean {
	const normalized = normalizeStateKey(stateKey);
	if (!normalized) return true;
	return !TERMINAL_PROJECT_STATES.has(normalized);
}

function isoDaysAgo(days: number): string {
	return new Date(Date.now() - days * DAY_MS).toISOString();
}

function safeTimeMs(timestamp: string | null | undefined): number {
	if (!timestamp) return 0;
	const ms = Date.parse(timestamp);
	return Number.isNaN(ms) ? 0 : ms;
}

function normalizeTimestamp(...timestamps: Array<string | null | undefined>): string {
	for (const timestamp of timestamps) {
		if (timestamp && !Number.isNaN(Date.parse(timestamp))) {
			return timestamp;
		}
	}
	return new Date(0).toISOString();
}

const UNTITLED_CHAT = 'Untitled chat session';
/** The recent-chats panel shows four; a few spare cover rows it drops. */
const FIRST_MESSAGE_LOOKUPS = 6;

/**
 * Untitled chats with no summary get their first user message, so the recent-chats panel can
 * name them by what was asked instead of a generic label. One indexed limit-1 read per chat,
 * through the viewer's own client (RLS), and best-effort: a failed read just leaves it out.
 */
async function withFirstMessages(
	client: TypedSupabaseClient,
	sessions: DashboardChatSessionActivity[]
): Promise<DashboardChatSessionActivity[]> {
	const unnamed = sessions
		.filter((session) => session.title === UNTITLED_CHAT && !session.summary?.trim())
		.slice(0, FIRST_MESSAGE_LOOKUPS);
	if (unnamed.length === 0) return sessions;
	const found = new Map<string, string>();
	await Promise.all(
		unnamed.map(async (session) => {
			try {
				const { data } = await client
					.from('chat_messages')
					.select('content')
					.eq('session_id', session.id)
					.eq('role', 'user')
					.order('created_at', { ascending: true })
					.limit(1)
					.maybeSingle();
				const content = typeof data?.content === 'string' ? data.content.trim() : '';
				if (content) found.set(session.id, content.slice(0, 400));
			} catch {
				// Best-effort: the panel falls back to "Workspace chat" and a time.
			}
		})
	);
	if (found.size === 0) return sessions;
	return sessions.map((session) =>
		found.has(session.id) ? { ...session, first_message: found.get(session.id) } : session
	);
}

function resolveChatTitle(session: ChatSession): string {
	const title = session.title?.trim();
	if (title) return title;
	const autoTitle = session.auto_title?.trim();
	if (autoTitle) return autoTitle;
	return UNTITLED_CHAT;
}

function toContextLabel(
	contextType: string | null,
	entityId: string | null,
	projectById: Map<string, OntologyProjectSummary>
): {
	contextLabel: string;
	projectId: string | null;
	projectName: string | null;
} {
	const normalized = (contextType ?? 'global').toLowerCase();
	const project = entityId ? projectById.get(entityId) : undefined;
	const projectName = project?.name ?? null;
	const projectId = project?.id ?? null;

	if (normalized === 'project' || normalized.startsWith('project_')) {
		if (projectName) {
			return {
				contextLabel: `Chat session about project: ${projectName}`,
				projectId,
				projectName
			};
		}

		if (normalized === 'project_create') {
			return {
				contextLabel: 'Chat session about creating a project',
				projectId: null,
				projectName: null
			};
		}

		return {
			contextLabel: 'Chat session about a project',
			projectId: null,
			projectName: null
		};
	}

	const contextLabels: Record<string, string> = {
		global: 'Workspace chat',
		general: 'Workspace chat',
		calendar: 'Chat session about calendar',
		ontology: 'Chat session about ontology',
		daily_brief_update: 'Chat session about daily brief updates'
	};

	return {
		contextLabel:
			contextLabels[normalized] ?? `Chat session in ${normalized.replace(/_/g, ' ')}`,
		projectId: null,
		projectName: null
	};
}

function toChatActivity(
	sessions: ChatSession[],
	projectById: Map<string, OntologyProjectSummary>
): DashboardChatSessionActivity[] {
	return sessions.map((session) => {
		const { contextLabel, projectId, projectName } = toContextLabel(
			session.context_type,
			session.entity_id,
			projectById
		);

		return {
			id: session.id,
			title: resolveChatTitle(session),
			summary: session.summary,
			status: session.status,
			context_type: session.context_type,
			entity_id: session.entity_id,
			context_label: contextLabel,
			project_id: projectId,
			project_name: projectName,
			message_count: session.message_count ?? 0,
			last_activity_at: normalizeTimestamp(
				session.last_message_at,
				session.updated_at,
				session.created_at
			)
		};
	});
}

type ProjectParentLabel = { id: string; name: string };

/**
 * Parent labels for sub-projects. The analytics RPC doesn't report nesting, so
 * this reads it through the viewer's client: RLS returns only projects the
 * viewer can open, and a child is labeled only when its parent came back too.
 * A project becomes a parent only through onto_project_set_parent_atomic, which
 * always gives it a shared folder, so one small query returns every visible
 * child and hub. Runs alongside the RPC; fails open to no labels.
 */
async function loadProjectParentLabels(
	client: TypedSupabaseClient
): Promise<Map<string, ProjectParentLabel>> {
	const labels = new Map<string, ProjectParentLabel>();
	const { data, error } = await client
		.from('onto_projects')
		.select('id, name, parent_project_id')
		.is('deleted_at', null)
		.or('parent_project_id.not.is.null,shared_folder_document_id.not.is.null');
	if (error || !Array.isArray(data)) return labels;
	const rows = data as { id: string; name: string | null; parent_project_id: string | null }[];
	const names = new Map(rows.map((row) => [row.id, row.name]));
	for (const row of rows) {
		if (!row.parent_project_id || !names.has(row.parent_project_id)) continue;
		labels.set(row.id, {
			id: row.parent_project_id,
			name: names.get(row.parent_project_id) || 'Untitled project'
		});
	}
	return labels;
}

function withParentLabels(
	projects: DashboardProjectActivity[],
	labels: Map<string, ProjectParentLabel>
): DashboardProjectActivity[] {
	if (labels.size === 0) return projects;
	return projects.map((project) => {
		const parent = labels.get(project.id);
		return parent
			? { ...project, parent_project_id: parent.id, parent_project_name: parent.name }
			: project;
	});
}

async function countUpdatedRows(
	client: TypedSupabaseClient,
	table: 'onto_tasks' | 'onto_documents' | 'onto_goals',
	projectIds: string[],
	sinceIso: string
): Promise<number> {
	if (projectIds.length === 0) return 0;

	const { count, error } = await client
		.from(table)
		.select('id', { count: 'exact', head: true })
		.in('project_id', projectIds)
		.is('deleted_at', null)
		.gte('updated_at', sinceIso);

	if (error) {
		console.error(`[Dashboard Analytics] Failed to count ${table} updates:`, error);
		return 0;
	}

	return count ?? 0;
}

async function countRecentChatSessions(
	client: TypedSupabaseClient,
	userId: string,
	sinceIso: string
): Promise<number> {
	const { count, error } = await client
		.from('chat_sessions')
		.select('id', { count: 'exact', head: true })
		.eq('user_id', userId)
		.neq('status', 'archived')
		.gte('message_count', 1)
		.or(
			`last_message_at.gte.${sinceIso},updated_at.gte.${sinceIso},created_at.gte.${sinceIso}`
		);

	if (error) {
		console.error('[Dashboard Analytics] Failed to count recent chat sessions:', error);
		return 0;
	}

	return count ?? 0;
}

async function fetchRecentChatSessions(
	client: TypedSupabaseClient,
	userId: string,
	limit: number
): Promise<ChatSession[]> {
	const { data, error } = await client
		.from('chat_sessions')
		.select(
			'id, title, auto_title, summary, status, context_type, entity_id, message_count, created_at, updated_at, last_message_at'
		)
		.eq('user_id', userId)
		.neq('status', 'archived')
		.gte('message_count', 1)
		.order('last_message_at', { ascending: false, nullsFirst: false })
		.order('updated_at', { ascending: false, nullsFirst: false })
		.order('created_at', { ascending: false, nullsFirst: false })
		.limit(limit);

	if (error) {
		console.error('[Dashboard Analytics] Failed to fetch recent chat sessions:', error);
		return [];
	}

	return (data ?? []) as ChatSession[];
}

export async function getUserDashboardAnalytics(
	client: TypedSupabaseClient,
	userId: string,
	timing?: ServerTiming,
	actorIdOverride?: string | null,
	options: {
		/** Parent labels only decorate recent.projects; skip the query when that list isn't shown. */
		projectParents?: boolean;
	} = {}
): Promise<UserDashboardAnalytics> {
	const measure = <T>(name: string, fn: () => Promise<T> | T) =>
		timing ? timing.measure(name, fn) : fn();

	const payload = createEmptyUserDashboardAnalytics();
	const parentLabels =
		options.projectParents === false
			? Promise.resolve(new Map<string, ProjectParentLabel>())
			: Promise.resolve(
					measure('dashboard.db.project_parents', () => loadProjectParentLabels(client))
				).catch(() => new Map<string, ProjectParentLabel>());

	try {
		const actorId =
			actorIdOverride ??
			(await measure('dashboard.db.ensure_actor', () => ensureActorId(client, userId)));
		const { data: rpcPayload, error: rpcError } = await measure(
			'dashboard.db.analytics_rpc',
			() =>
				client.rpc('get_user_dashboard_analytics_v1', {
					p_actor_id: actorId,
					p_user_id: userId,
					p_recent_limit: RECENT_LIST_LIMIT
				})
		);

		if (!rpcError && rpcPayload) {
			const analytics = normalizeDashboardAnalyticsPayload(rpcPayload);
			analytics.recent.chatSessions = await withFirstMessages(
				client,
				analytics.recent.chatSessions
			);
			analytics.recent.projects = withParentLabels(
				analytics.recent.projects,
				await parentLabels
			);
			return analytics;
		}

		if (rpcError) {
			console.warn(
				'[Dashboard Analytics] Falling back to legacy analytics query path:',
				rpcError
			);
		}

		const projectSummaries = await measure('dashboard.db.projects.summary', () =>
			fetchProjectSummaries(client, actorId, timing)
		);
		const projectById = new Map(projectSummaries.map((project) => [project.id, project]));
		const projectIds = projectSummaries.map((project) => project.id);
		const nowMs = Date.now();

		// The Workspace (loose items) isn't a project: its tasks and docs count in the totals
		// and activity below, but not in project counts, staleness, or recent projects.
		const realProjects = projectSummaries.filter((project) => !isWorkspaceProject(project));
		payload.snapshot.totalProjects = realProjects.length;
		payload.snapshot.activeProjects = realProjects.filter((project) =>
			isActiveProjectState(project.state_key)
		).length;
		payload.snapshot.totalTasks = projectSummaries.reduce(
			(sum, project) => sum + (project.task_count ?? 0),
			0
		);
		payload.snapshot.totalGoals = projectSummaries.reduce(
			(sum, project) => sum + (project.goal_count ?? 0),
			0
		);
		payload.snapshot.totalDocuments = projectSummaries.reduce(
			(sum, project) => sum + (project.document_count ?? 0),
			0
		);

		payload.attention.staleProjects7d = realProjects.filter((project) => {
			const updatedAtMs = safeTimeMs(project.updated_at);
			return updatedAtMs > 0 && nowMs - updatedAtMs >= 7 * DAY_MS;
		}).length;
		payload.attention.staleProjects30d = realProjects.filter((project) => {
			const updatedAtMs = safeTimeMs(project.updated_at);
			return updatedAtMs > 0 && nowMs - updatedAtMs >= 30 * DAY_MS;
		}).length;

		payload.recent.projects = [...realProjects]
			.sort((a, b) => safeTimeMs(b.updated_at) - safeTimeMs(a.updated_at))
			.slice(0, RECENT_LIST_LIMIT)
			.map((project) => ({
				id: project.id,
				name: project.name,
				state_key: project.state_key,
				is_shared: project.is_shared,
				updated_at: project.updated_at,
				task_count: project.task_count,
				goal_count: project.goal_count,
				document_count: project.document_count
			}));

		const since24h = isoDaysAgo(1);
		const since7d = isoDaysAgo(7);
		const nowIso = new Date().toISOString();

		const [
			tasksUpdated24h,
			tasksUpdated7d,
			documentsUpdated24h,
			documentsUpdated7d,
			goalsUpdated24h,
			goalsUpdated7d,
			chatSessions24h,
			chatSessions7d,
			overdueTasksCount,
			recentTasksResult,
			recentDocumentsResult,
			recentGoalsResult,
			recentChatSessions
		] = await Promise.all([
			measure('dashboard.db.tasks.updated_24h', () =>
				countUpdatedRows(client, 'onto_tasks', projectIds, since24h)
			),
			measure('dashboard.db.tasks.updated_7d', () =>
				countUpdatedRows(client, 'onto_tasks', projectIds, since7d)
			),
			measure('dashboard.db.documents.updated_24h', () =>
				countUpdatedRows(client, 'onto_documents', projectIds, since24h)
			),
			measure('dashboard.db.documents.updated_7d', () =>
				countUpdatedRows(client, 'onto_documents', projectIds, since7d)
			),
			measure('dashboard.db.goals.updated_24h', () =>
				countUpdatedRows(client, 'onto_goals', projectIds, since24h)
			),
			measure('dashboard.db.goals.updated_7d', () =>
				countUpdatedRows(client, 'onto_goals', projectIds, since7d)
			),
			measure('dashboard.db.chat_sessions.updated_24h', () =>
				countRecentChatSessions(client, userId, since24h)
			),
			measure('dashboard.db.chat_sessions.updated_7d', () =>
				countRecentChatSessions(client, userId, since7d)
			),
			measure('dashboard.db.tasks.overdue', async () => {
				if (projectIds.length === 0) return 0;
				const { count, error } = await client
					.from('onto_tasks')
					.select('id', { count: 'exact', head: true })
					.in('project_id', projectIds)
					.is('deleted_at', null)
					.lt('due_at', nowIso)
					.in('state_key', [...ACTIVE_TASK_STATES]);

				if (error) {
					console.error('[Dashboard Analytics] Failed to count overdue tasks:', error);
					return 0;
				}

				return count ?? 0;
			}),
			measure('dashboard.db.tasks.recent', async () => {
				if (projectIds.length === 0) return [] as TaskRow[];
				const { data, error } = await client
					.from('onto_tasks')
					.select(
						'id, project_id, title, state_key, due_at, created_at, completed_at, updated_at'
					)
					.in('project_id', projectIds)
					.is('deleted_at', null)
					.order('updated_at', { ascending: false })
					.limit(RECENT_LIST_LIMIT);

				if (error) {
					console.error('[Dashboard Analytics] Failed to fetch recent tasks:', error);
					return [] as TaskRow[];
				}

				return (data ?? []) as TaskRow[];
			}),
			measure('dashboard.db.documents.recent', async () => {
				if (projectIds.length === 0) return [] as DocumentRow[];
				const { data, error } = await client
					.from('onto_documents')
					.select('id, project_id, title, state_key, created_at, updated_at')
					.in('project_id', projectIds)
					.is('deleted_at', null)
					.order('updated_at', { ascending: false })
					.limit(RECENT_LIST_LIMIT);

				if (error) {
					console.error('[Dashboard Analytics] Failed to fetch recent documents:', error);
					return [] as DocumentRow[];
				}

				return (data ?? []) as DocumentRow[];
			}),
			measure('dashboard.db.goals.recent', async () => {
				if (projectIds.length === 0) return [] as GoalRow[];
				const { data, error } = await client
					.from('onto_goals')
					.select(
						'id, project_id, name, state_key, target_date, created_at, completed_at, updated_at'
					)
					.in('project_id', projectIds)
					.is('deleted_at', null)
					.order('updated_at', { ascending: false, nullsFirst: false })
					.limit(RECENT_LIST_LIMIT);

				if (error) {
					console.error('[Dashboard Analytics] Failed to fetch recent goals:', error);
					return [] as GoalRow[];
				}

				return (data ?? []) as GoalRow[];
			}),
			measure('dashboard.db.chat_sessions.recent', () =>
				fetchRecentChatSessions(client, userId, RECENT_LIST_LIMIT)
			)
		]);

		payload.snapshot.tasksUpdated24h = tasksUpdated24h;
		payload.snapshot.tasksUpdated7d = tasksUpdated7d;
		payload.snapshot.documentsUpdated24h = documentsUpdated24h;
		payload.snapshot.documentsUpdated7d = documentsUpdated7d;
		payload.snapshot.goalsUpdated24h = goalsUpdated24h;
		payload.snapshot.goalsUpdated7d = goalsUpdated7d;
		payload.snapshot.chatSessions24h = chatSessions24h;
		payload.snapshot.chatSessions7d = chatSessions7d;
		payload.attention.overdueTasks = overdueTasksCount;

		payload.recent.tasks = recentTasksResult.map((task) => {
			const updatedAt = task.updated_at;
			return {
				id: task.id,
				project_id: task.project_id,
				project_name: projectById.get(task.project_id)?.name ?? 'Unknown project',
				title: task.title,
				state_key: task.state_key,
				due_at: task.due_at,
				created_at: task.created_at,
				completed_at: task.completed_at,
				updated_at: updatedAt,
				action_label: inferActionLabel(task.created_at, updatedAt, task.completed_at)
			};
		});

		payload.recent.documents = recentDocumentsResult.map((document) => {
			const updatedAt = document.updated_at;
			return {
				id: document.id,
				project_id: document.project_id,
				project_name: projectById.get(document.project_id)?.name ?? 'Unknown project',
				title: document.title,
				state_key: document.state_key,
				created_at: document.created_at,
				updated_at: updatedAt,
				action_label: inferActionLabel(document.created_at, updatedAt, null)
			};
		});

		payload.recent.goals = recentGoalsResult.map((goal) => {
			const updatedAt = goal.updated_at ?? new Date(0).toISOString();
			return {
				id: goal.id,
				project_id: goal.project_id,
				project_name: projectById.get(goal.project_id)?.name ?? 'Unknown project',
				name: goal.name,
				state_key: goal.state_key,
				target_date: goal.target_date,
				created_at: goal.created_at,
				completed_at: goal.completed_at,
				updated_at: updatedAt,
				action_label: inferActionLabel(goal.created_at, updatedAt, goal.completed_at)
			};
		});

		payload.recent.chatSessions = await withFirstMessages(
			client,
			toChatActivity(recentChatSessions, projectById)
		);
		payload.recent.projects = withParentLabels(payload.recent.projects, await parentLabels);

		return payload;
	} catch (error) {
		console.error('[Dashboard Analytics] Failed to build user analytics payload:', error);
		return payload;
	}
}
