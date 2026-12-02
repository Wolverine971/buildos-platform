// apps/web/src/lib/components/project/project-page-data-controller.ts
import type {
	Document,
	Goal,
	Milestone,
	OntoEvent,
	Plan,
	Project,
	Risk,
	Task
} from '$lib/types/onto';
import type { OntologyImageAsset } from '$lib/components/ontology/image-assets/types';
import type { Database } from '@buildos/shared-types';
import type { ProjectLogEntryWithMeta } from '@buildos/shared-types';
import { requireApiData } from '$lib/utils/api-client-helpers';
import type {
	ProjectActiveTaskBucketKey,
	ProjectEventsCoverage,
	ProjectTasksCoverage
} from '$lib/types/project-full-data';
import type { ProjectGoalConnectionOverview } from '$lib/types/goal-connection-summary';
import type { DocStructure, OntoDocument } from '$lib/types/onto-api';

export type ProjectDocumentTree = {
	structure: DocStructure;
	documents: Record<string, OntoDocument>;
	unlinked: OntoDocument[];
	archived: OntoDocument[];
};

export async function fetchProjectDocumentTree(projectId: string): Promise<ProjectDocumentTree> {
	const data = await requestApiDataRecord(
		`/api/onto/projects/${projectId}/doc-tree?include_content=false`,
		'Failed to load project documents'
	);
	const structure = requireRecord(data.structure, 'Invalid document tree');
	return {
		structure: {
			...structure,
			version: requireNumber(structure.version, 'Invalid document tree version'),
			root: requireArray<DocStructure['root'][number]>(
				structure.root,
				'Invalid document tree root'
			)
		},
		documents: requireRecord(data.documents, 'Invalid documents') as Record<
			string,
			OntoDocument
		>,
		unlinked: requireArray<OntoDocument>(data.unlinked, 'Invalid unlinked documents'),
		archived: requireArray<OntoDocument>(data.archived ?? [], 'Invalid archived documents')
	};
}

export type OntoEventWithSync = OntoEvent & {
	onto_event_sync?: Database['public']['Tables']['onto_event_sync']['Row'][];
};

export type ProjectNotificationSettings = {
	project_id: string;
	member_count: number;
	is_shared_project: boolean;
	project_default_enabled: boolean;
	member_enabled: boolean;
	effective_enabled: boolean;
	member_overridden: boolean;
	can_manage_default: boolean;
};

export type ProjectMemberRow = {
	actor_id: string;
	actor: {
		id: string;
		user_id: string | null;
		name: string | null;
		email: string | null;
	} | null;
};

export type ProjectPublicPageCounts = {
	total: number;
	live: number;
};

export type ProjectFullData = {
	project?: Project;
	tasks?: Task[];
	pulse_tasks?: Task[];
	tasks_coverage?: ProjectTasksCoverage;
	documents?: Document[];
	images?: OntologyImageAsset[];
	plans?: Plan[];
	goals?: Goal[];
	milestones?: Milestone[];
	risks?: Risk[];
	events?: OntoEventWithSync[];
	events_coverage?: ProjectEventsCoverage;
	context_document?: Document | null;
	public_page_counts?: ProjectPublicPageCounts;
	current_actor_id?: string | null;
};

export type ProjectTaskBucketPage = {
	bucket: ProjectActiveTaskBucketKey;
	tasks: Task[];
	total: number;
	hasMore: boolean;
	offset: number;
	nextOffset: number | null;
};

export type DeferredProjectFullData =
	| { ok: true; data: ProjectFullData }
	| { ok: false; error: string };

export type ProjectFullDataProfile = 'classic' | 'v2-initial';

export type ProjectFullDataOptions = {
	profile?: ProjectFullDataProfile;
};

type JsonRecord = Record<string, unknown>;

export type ProjectActivityLogPage = {
	logs: ProjectLogEntryWithMeta[];
	total: number;
	hasMore: boolean;
};

export type ProjectBriefSummary = {
	id: string;
	brief_content: string;
	metadata: Record<string, unknown> | null;
	created_at: string;
	brief_date: string | null;
	daily_brief_id: string | null;
	executive_summary: string | null;
	priority_actions: string[] | null;
};

export type ProjectBriefsPage = {
	briefs: ProjectBriefSummary[];
	total: number;
	hasMore: boolean;
};

export type ProjectRecentChatSummary = {
	id: string;
	title: string;
	summary: string | null;
	chat_topics: string[];
	context_type: string;
	entity_id: string | null;
	message_count: number;
	status: string;
	focus_label: string | null;
	focus_type: string | null;
	created_at: string | null;
	updated_at: string | null;
	last_message_at: string | null;
	last_activity_at: string | null;
};

export type ProjectRecentChatsPage = {
	chats: ProjectRecentChatSummary[];
	total: number;
	hasMore: boolean;
};

export type GeneratedProjectNextStep = {
	next_step_short: string;
	next_step_long: string;
	next_step_source: 'ai' | 'user' | null;
	next_step_updated_at: string | null;
};

export type ProjectStartHereRecoveryResult = {
	document: Document;
	created: boolean;
	versionRecorded: boolean | null;
	refreshQueued: boolean;
	refreshJobId: string | null;
};

function isRecord(value: unknown): value is JsonRecord {
	return typeof value === 'object' && value !== null;
}

function requireRecord(value: unknown, fallback: string): JsonRecord {
	if (!isRecord(value)) {
		throw new Error(fallback);
	}
	return value;
}

function requireArray<T>(value: unknown, fallback: string): T[] {
	if (!Array.isArray(value)) {
		throw new Error(fallback);
	}
	return value as T[];
}

function requireBoolean(value: unknown, fallback: string): boolean {
	if (typeof value !== 'boolean') {
		throw new Error(fallback);
	}
	return value;
}

function requireNumber(value: unknown, fallback: string): number {
	if (typeof value === 'number' && Number.isFinite(value)) {
		return value;
	}
	throw new Error(fallback);
}

function requireString(value: unknown, fallback: string): string {
	if (typeof value !== 'string' || value.trim().length === 0) {
		throw new Error(fallback);
	}
	return value;
}

function readNullableString(value: unknown, fallback: string): string | null {
	if (value === null || value === undefined) {
		return null;
	}
	if (typeof value !== 'string') {
		throw new Error(fallback);
	}
	return value;
}

function buildProjectFullUrl(projectId: string, options: ProjectFullDataOptions = {}): string {
	const base = `/api/onto/projects/${projectId}/full`;
	if (!options.profile || options.profile === 'classic') return base;
	const params = new URLSearchParams({ profile: options.profile });
	return `${base}?${params.toString()}`;
}

async function requestApiDataRecord(
	url: string,
	fallbackMessage: string,
	init?: RequestInit
): Promise<JsonRecord> {
	const response = await fetch(url, init);
	const payload = await requireApiData<unknown>(response, fallbackMessage);
	return requireRecord(payload, fallbackMessage);
}

function parseProjectNotificationSettings(
	value: unknown,
	fallbackMessage: string
): ProjectNotificationSettings {
	const settings = requireRecord(value, fallbackMessage);
	return {
		project_id: requireString(settings.project_id, fallbackMessage),
		member_count: requireNumber(settings.member_count, fallbackMessage),
		is_shared_project: requireBoolean(settings.is_shared_project, fallbackMessage),
		project_default_enabled: requireBoolean(settings.project_default_enabled, fallbackMessage),
		member_enabled: requireBoolean(settings.member_enabled, fallbackMessage),
		effective_enabled: requireBoolean(settings.effective_enabled, fallbackMessage),
		member_overridden: requireBoolean(settings.member_overridden, fallbackMessage),
		can_manage_default: requireBoolean(settings.can_manage_default, fallbackMessage)
	};
}

export async function fetchProjectFullData(
	projectId: string,
	options: ProjectFullDataOptions = {}
): Promise<ProjectFullData> {
	const data = await requestApiDataRecord(
		buildProjectFullUrl(projectId, options),
		'Failed to load project data'
	);
	if (!isRecord(data.project)) {
		throw new Error('Invalid project data response');
	}
	return data as ProjectFullData;
}

export async function fetchProjectSnapshot(
	projectId: string,
	options: ProjectFullDataOptions = {}
): Promise<ProjectFullData> {
	const data = await requestApiDataRecord(
		buildProjectFullUrl(projectId, options),
		'Failed to refresh data'
	);
	if (!isRecord(data.project)) {
		throw new Error('Invalid project snapshot response');
	}
	return data as ProjectFullData;
}

export async function fetchProjectDocument(documentId: string): Promise<Document> {
	const data = await requestApiDataRecord(
		`/api/onto/documents/${documentId}`,
		'Failed to load document'
	);
	const document = requireRecord(data.document, 'Invalid document response');
	return document as Document;
}

export async function recoverProjectStartHere(
	projectId: string
): Promise<ProjectStartHereRecoveryResult> {
	const data = await requestApiDataRecord(
		`/api/onto/projects/${projectId}/start-here`,
		'Failed to create project memory',
		{ method: 'POST' }
	);
	const document = requireRecord(data.document, 'Invalid project memory response') as Document;
	const versionRecorded =
		data.version_recorded === null
			? null
			: requireBoolean(data.version_recorded, 'Invalid project memory response');

	return {
		document,
		created: requireBoolean(data.created, 'Invalid project memory response'),
		versionRecorded,
		refreshQueued: requireBoolean(data.refresh_queued, 'Invalid project memory response'),
		refreshJobId: readNullableString(data.refresh_job_id, 'Invalid project memory response')
	};
}

/** Creates a plain to-do task in a project (no model call): the same endpoint as the task form. */
export async function createProjectTask(options: {
	projectId: string;
	title: string;
}): Promise<Task> {
	const data = await requestApiDataRecord('/api/onto/tasks/create', 'Failed to create task', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			project_id: options.projectId,
			title: options.title,
			state_key: 'todo'
		})
	});
	return requireRecord(data.task, 'Invalid task response') as Task;
}

export async function fetchProjectTask(taskId: string): Promise<Task> {
	const data = await requestApiDataRecord(`/api/onto/tasks/${taskId}`, 'Failed to load task');
	const task = requireRecord(data.task, 'Invalid task response');
	return task as Task;
}

export async function fetchProjectTaskBucket(options: {
	projectId: string;
	bucket: ProjectActiveTaskBucketKey;
	offset: number;
	limit?: number;
	asOf?: string;
}): Promise<ProjectTaskBucketPage> {
	const { projectId, bucket, offset, limit = 20, asOf } = options;
	const params = new URLSearchParams({
		bucket,
		offset: String(offset),
		limit: String(limit)
	});
	if (asOf) params.set('asOf', asOf);
	const data = await requestApiDataRecord(
		`/api/onto/projects/${projectId}/tasks?${params.toString()}`,
		'Failed to load more tasks',
		{ credentials: 'same-origin' }
	);
	const responseBucket = requireString(data.bucket, 'Invalid project task page response');
	if (responseBucket !== bucket) {
		throw new Error('Invalid project task page response');
	}
	const nextOffsetValue = data.nextOffset;
	return {
		bucket,
		tasks: requireArray<Task>(data.tasks, 'Invalid project task page response'),
		total: requireNumber(data.total, 'Invalid project task page response'),
		hasMore: requireBoolean(data.hasMore, 'Invalid project task page response'),
		offset: requireNumber(data.offset, 'Invalid project task page response'),
		nextOffset:
			nextOffsetValue === null
				? null
				: requireNumber(nextOffsetValue, 'Invalid project task page response')
	};
}

export async function fetchProjectPlan(planId: string): Promise<Plan> {
	const data = await requestApiDataRecord(`/api/onto/plans/${planId}`, 'Failed to load plan');
	const plan = requireRecord(data.plan, 'Invalid plan response');
	return plan as Plan;
}

export async function fetchProjectGoal(goalId: string): Promise<Goal> {
	const data = await requestApiDataRecord(`/api/onto/goals/${goalId}`, 'Failed to load goal');
	const goal = requireRecord(data.goal, 'Invalid goal response');
	return goal as Goal;
}

export async function fetchProjectRisk(riskId: string): Promise<Risk> {
	const data = await requestApiDataRecord(`/api/onto/risks/${riskId}`, 'Failed to load risk');
	const risk = requireRecord(data.risk, 'Invalid risk response');
	return risk as Risk;
}

export async function fetchProjectMilestone(milestoneId: string): Promise<Milestone> {
	const data = await requestApiDataRecord(
		`/api/onto/milestones/${milestoneId}`,
		'Failed to load milestone'
	);
	const milestone = requireRecord(data.milestone, 'Invalid milestone response');
	return milestone as Milestone;
}

export async function fetchProjectMembers(projectId: string): Promise<{
	members: ProjectMemberRow[];
	actorId: string | null;
}> {
	const data = await requestApiDataRecord(
		`/api/onto/projects/${projectId}/members`,
		'Failed to load project members',
		{
			method: 'GET',
			credentials: 'same-origin'
		}
	);
	const members = requireArray<ProjectMemberRow>(
		data.members,
		'Invalid project members response'
	);
	const actorId =
		data.actorId === null || data.actorId === undefined
			? null
			: requireString(data.actorId, 'Invalid project members response');
	return { members, actorId };
}

export async function fetchProjectEvents(projectId: string): Promise<OntoEventWithSync[]> {
	const data = await requestApiDataRecord(
		`/api/onto/projects/${projectId}/events`,
		'Failed to load events'
	);
	return requireArray<OntoEventWithSync>(data.events, 'Invalid project events response');
}

export async function fetchProjectNotificationSettings(
	projectId: string
): Promise<ProjectNotificationSettings> {
	const data = await requestApiDataRecord(
		`/api/onto/projects/${projectId}/notification-settings`,
		'Failed to load notification settings',
		{
			method: 'GET',
			credentials: 'same-origin'
		}
	);
	return parseProjectNotificationSettings(
		data.settings,
		'Invalid project notification settings response'
	);
}

export async function updateProjectNotificationSettings(options: {
	projectId: string;
	memberEnabled: boolean;
}): Promise<ProjectNotificationSettings> {
	const { projectId, memberEnabled } = options;
	const data = await requestApiDataRecord(
		`/api/onto/projects/${projectId}/notification-settings`,
		'Failed to update notification settings',
		{
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			credentials: 'same-origin',
			body: JSON.stringify({ member_enabled: memberEnabled })
		}
	);
	return parseProjectNotificationSettings(
		data.settings,
		'Invalid project notification settings response'
	);
}

export async function fetchProjectLogs(options: {
	projectId: string;
	limit: number;
	offset: number;
}): Promise<ProjectActivityLogPage> {
	const { projectId, limit, offset } = options;
	const params = new URLSearchParams({
		limit: String(limit),
		offset: String(offset)
	});
	const data = await requestApiDataRecord(
		`/api/onto/projects/${projectId}/logs?${params.toString()}`,
		'Failed to fetch logs'
	);

	return {
		logs: requireArray<ProjectLogEntryWithMeta>(data.logs, 'Invalid project logs response'),
		total: requireNumber(data.total, 'Invalid project logs response'),
		hasMore: requireBoolean(data.hasMore, 'Invalid project logs response')
	};
}

export async function fetchProjectBriefs(options: {
	projectId: string;
	limit: number;
	offset: number;
}): Promise<ProjectBriefsPage> {
	const { projectId, limit, offset } = options;
	const params = new URLSearchParams({
		limit: String(limit),
		offset: String(offset)
	});
	const data = await requestApiDataRecord(
		`/api/onto/projects/${projectId}/briefs?${params.toString()}`,
		'Failed to fetch briefs'
	);

	return {
		briefs: requireArray<ProjectBriefSummary>(data.briefs, 'Invalid project briefs response'),
		total: requireNumber(data.total, 'Invalid project briefs response'),
		hasMore: requireBoolean(data.hasMore, 'Invalid project briefs response')
	};
}

export async function fetchProjectGoalConnectionOverview(
	projectId: string
): Promise<ProjectGoalConnectionOverview> {
	const data = await requestApiDataRecord(
		`/api/onto/projects/${projectId}/goal-connections`,
		'Failed to load goal connections'
	);
	const overview = requireRecord(data.overview, 'Invalid goal connections response');
	const taskCoverage = requireRecord(overview.tasks, 'Invalid goal connections response');

	return {
		project_id: requireString(overview.project_id, 'Invalid goal connections response'),
		goals: requireArray(overview.goals, 'Invalid goal connections response'),
		tasks: {
			total: requireNumber(taskCoverage.total, 'Invalid goal connections response'),
			connected: requireNumber(taskCoverage.connected, 'Invalid goal connections response'),
			project_level: requireNumber(
				taskCoverage.project_level,
				'Invalid goal connections response'
			)
		}
	};
}

export async function fetchProjectRecentChats(options: {
	projectId: string;
	limit: number;
	offset: number;
	/** The project is the viewer's Workspace: also list their Workspace chats. */
	includeWorkspaceChats?: boolean;
}): Promise<ProjectRecentChatsPage> {
	const { projectId, limit, offset, includeWorkspaceChats = false } = options;
	const params = new URLSearchParams({
		limit: String(limit),
		offset: String(offset)
	});
	if (includeWorkspaceChats) params.set('include', 'workspace_chats');
	const data = await requestApiDataRecord(
		`/api/onto/projects/${projectId}/recent-chats?${params.toString()}`,
		'Failed to fetch recent chats'
	);

	return {
		chats: requireArray<ProjectRecentChatSummary>(
			data.chats,
			'Invalid project recent chats response'
		),
		total: requireNumber(data.total, 'Invalid project recent chats response'),
		hasMore: requireBoolean(data.hasMore, 'Invalid project recent chats response')
	};
}

export async function generateProjectNextStep(
	projectId: string
): Promise<GeneratedProjectNextStep> {
	const data = await requestApiDataRecord(
		`/api/onto/projects/${projectId}/next-step/generate`,
		'Failed to generate next step',
		{
			method: 'POST',
			headers: { 'Content-Type': 'application/json' }
		}
	);

	const nextStepShort = requireString(data.next_step_short, 'Invalid next step response');
	const nextStepLong = readNullableString(data.next_step_long, 'Invalid next step response');
	const nextStepSource =
		data.next_step_source === 'ai' || data.next_step_source === 'user'
			? data.next_step_source
			: null;

	return {
		next_step_short: nextStepShort,
		next_step_long: nextStepLong ?? nextStepShort,
		next_step_source: nextStepSource,
		next_step_updated_at: readNullableString(
			data.next_step_updated_at,
			'Invalid next step response'
		)
	};
}

export async function moveProjectDocument(options: {
	projectId: string;
	documentId: string;
	newParentId: string | null;
	newPosition: number;
}): Promise<JsonRecord> {
	const { projectId, documentId, newParentId, newPosition } = options;
	return requestApiDataRecord(
		`/api/onto/projects/${projectId}/doc-tree/move`,
		'Failed to move document',
		{
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				document_id: documentId,
				new_parent_id: newParentId,
				new_position: newPosition
			})
		}
	);
}

export async function archiveProjectDocument(options: {
	documentId: string;
	mode: 'archive_children' | 'promote_children' | 'unlink_children';
}): Promise<JsonRecord> {
	const { documentId, mode } = options;
	return requestApiDataRecord(`/api/onto/documents/${documentId}`, 'Failed to archive document', {
		method: 'PATCH',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			action: 'archive',
			archive_children_mode: mode
		})
	});
}

export async function updateProjectMilestoneState(options: {
	milestoneId: string;
	stateKey: string;
}): Promise<JsonRecord> {
	const { milestoneId, stateKey } = options;
	return requestApiDataRecord(
		`/api/onto/milestones/${milestoneId}`,
		'Failed to update milestone',
		{
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ state_key: stateKey })
		}
	);
}

export async function deleteProject(projectId: string): Promise<JsonRecord> {
	return requestApiDataRecord(`/api/onto/projects/${projectId}`, 'Failed to delete project', {
		method: 'DELETE'
	});
}
