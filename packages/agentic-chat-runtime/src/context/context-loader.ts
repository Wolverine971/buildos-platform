// packages/agentic-chat-runtime/src/context/context-loader.ts
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ChatContextType, Database, ProjectFamilyV1 } from '@buildos/shared-types';
import {
	buildProjectHierarchyIndexV1,
	Constants,
	parseProjectFamilyV1
} from '@buildos/shared-types';
import type { ProjectFocus } from '@buildos/shared-types';
import { buildFocusedDocumentContent } from './focused-document-context';
import {
	isTableTypeKey,
	normalizeTableSchema,
	summarizeTableForContext,
	type LoadedTable,
	type TableRow
} from '@buildos/shared-agent-ops/tables';
import type { DocStructure } from '@buildos/shared-agent-ops/ontology/onto-api';
import type {
	DailyBriefContextData,
	DailyBriefMentionedEntity,
	DailyBriefProjectBrief,
	EntityContextData,
	FastChatEventWindow,
	FastChatProjectIntelligence,
	FastChatProjectSignalSummary,
	FastChatRecentChange,
	FastChatWorkSignal,
	GlobalContextData,
	GlobalContextProjectBundle,
	GlobalProjectIndexEntry,
	LightDocument,
	LightEvent,
	LightGoal,
	LightMilestone,
	LightPlan,
	LightProjectMember,
	LightProject,
	ProjectStartHereDocument,
	LightTask,
	ProjectContextData,
	ProjectTableContext,
	ProjectTaskRollup,
	LinkedEdge,
	CalendarViewContext,
	CalendarViewEvent,
	ViewerProjectRef,
	YouAreHereFrame
} from './context-models';
import { buildDocStructureSummary, collectDocStructureIds } from './context-models';
import type { MasterPromptContext } from './prompt-context';
import { isValidIanaTimezone } from '@buildos/shared-agent-ops/dates/civil-date';
import {
	ensureActorId,
	ensureWorkspaceProjectId,
	fetchProjectSummaries
} from '@buildos/shared-agent-ops/ontology/ontology-projects.service';
import { resolveEffectiveProjectId, resolveRpcContextType } from './scope';
import {
	START_HERE_CONTEXT_LOAD_MAX_CHARS,
	START_HERE_DOCUMENT_TYPE_KEY
} from '@buildos/shared-agent-ops/ontology/start-here';
import { pickStartHereDocument } from '../tools/start-here-selector';
import { loadProjectStewardPacket } from './steward-packet';
import { loadGlobalLayOfTheLand } from './lay-of-the-land';
import {
	keepOpenProjectSteps,
	loadEventFrame,
	loadProjectFrame,
	startFocusPlaceLookup,
	type FrameReport
} from './you-are-here-frame';

const GLOBAL_CONTEXT_PROJECT_LIMIT = 8;
const GLOBAL_CONTEXT_GOAL_LIMIT = 2;
const GLOBAL_CONTEXT_MILESTONE_LIMIT = 2;
const GLOBAL_CONTEXT_PLAN_LIMIT = 2;
// Row cap for the open-task rollup query (one query over every accessible
// project, open tasks only). Above this the counts are reported as a floor.
const GLOBAL_TASK_ROLLUP_ROW_LIMIT = 2000;
const FASTCHAT_CONTEXT_RPC = 'load_fastchat_context';
const FASTCHAT_EVENT_WINDOW_PAST_DAYS = 7;
const FASTCHAT_EVENT_WINDOW_FUTURE_DAYS = 14;
const DAY_IN_MS = 24 * 60 * 60 * 1000;
const CONTEXT_RELEVANCE_DUE_SOON_DAYS = 7;
const PROJECT_INTELLIGENCE_DUE_SOON_DAYS = 7;
const PROJECT_INTELLIGENCE_UPCOMING_DAYS = 30;
const PROJECT_INTELLIGENCE_RECENT_CHANGES_DAYS = 7;
const PROJECT_INTELLIGENCE_RECENT_CHANGES_MAX_LOOKBACK_DAYS = 21;
const PROJECT_INTELLIGENCE_GLOBAL_ATTENTION_LIMIT = 16;
const PROJECT_INTELLIGENCE_PROJECT_ATTENTION_LIMIT = 12;
const PROJECT_INTELLIGENCE_GLOBAL_PROJECT_LIMIT = 8;
const PROJECT_INTELLIGENCE_MIN_YEAR = 2020;
const PROJECT_INTELLIGENCE_MAX_YEAR = 2100;
const PROJECT_CONTEXT_GOAL_LIMIT = 12;
const PROJECT_CONTEXT_MILESTONE_LIMIT = 12;
const PROJECT_CONTEXT_PLAN_LIMIT = 12;
const PROJECT_CONTEXT_TASK_LIMIT = 18;
const PROJECT_CONTEXT_DOCUMENT_LIMIT = 20;
const PROJECT_CONTEXT_EVENT_LIMIT = 16;
const GLOBAL_CONTEXT_ENTITY_FETCH_LIMIT = GLOBAL_CONTEXT_PROJECT_LIMIT * 4;
/** Other projects named in a project chat (names and ids only). */
const OTHER_PROJECTS_CONTEXT_LIMIT = 12;
/** A calendar chat's opening view: BuildOS events from a day back to two weeks out. */
const CALENDAR_VIEW_PAST_HOURS = 24;
const CALENDAR_VIEW_FUTURE_DAYS = 14;
const CALENDAR_VIEW_EVENT_LIMIT = 40;
const CALENDAR_VIEW_DESCRIPTION_MAX_CHARS = 600;
const START_HERE_CANDIDATE_FETCH_LIMIT = 20;
/** Table documents listed for the Knowledge Map (BuildOS Tables, 2026-10-04). */
const PROJECT_TABLES_CONTEXT_LIMIT = 40;
const PROJECT_TABLE_COLUMNS_CONTEXT_LIMIT = 12;
/** Rows shown for a focused table; the rest are one read_table_rows call away. */
const FOCUSED_TABLE_SAMPLE_ROWS = 15;
const FOCUSED_TABLE_SUMMARY_MAX_CHARS = 3_000;
type LoadedProjectTable = ProjectTableContext & { schema: ReturnType<typeof normalizeTableSchema> };
const TABLE_DOCUMENT_SELECT = 'id, title, description, type_key, updated_at, table:props->table';
type FocusedTableLoad = { table: LoadedProjectTable; rows: TableRow[] };
const TABLE_ROW_SELECT =
	'id, row_number, position, cells, cell_meta, version, created_by, updated_by, created_at, updated_at';
const PROJECT_DESCRIPTION_MAX_CHARS = 320;
const ENTITY_DESCRIPTION_MAX_CHARS = 220;
const TASK_DESCRIPTION_MAX_CHARS = 280;
const EVENT_DESCRIPTION_MAX_CHARS = 180;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type FastChatContextLoadSource =
	| 'rpc'
	| 'rpc_null_fallback'
	| 'rpc_error_fallback'
	| 'fallback'
	| 'none'
	| 'unknown_cached';

type ProjectRow = Database['public']['Tables']['onto_projects']['Row'];
type ProjectSelectRow = Pick<
	ProjectRow,
	| 'id'
	| 'name'
	| 'state_key'
	| 'description'
	| 'start_at'
	| 'end_at'
	| 'next_step_short'
	| 'updated_at'
> & {
	doc_structure?: ProjectRow['doc_structure'] | null;
};
type GoalRow = Database['public']['Tables']['onto_goals']['Row'];
type MilestoneRow = Database['public']['Tables']['onto_milestones']['Row'];
type PlanRow = Database['public']['Tables']['onto_plans']['Row'];
type TaskRow = Database['public']['Tables']['onto_tasks']['Row'];
type DocumentRow = Database['public']['Tables']['onto_documents']['Row'];
type ContextDocumentRow = Pick<
	DocumentRow,
	'id' | 'title' | 'state_key' | 'created_at' | 'updated_at'
>;
type ProjectStartHereDocumentRow = Pick<
	DocumentRow,
	'id' | 'title' | 'content' | 'created_at' | 'updated_at'
>;
type ProjectStartHereDocumentCandidateRow = Pick<
	DocumentRow,
	'id' | 'title' | 'props' | 'created_at' | 'updated_at'
>;
type EventRow = Database['public']['Tables']['onto_events']['Row'];
type ActorRow = Database['public']['Tables']['onto_actors']['Row'];
type ProjectLogRow = Database['public']['Tables']['onto_project_logs']['Row'];
type OntologyDailyBriefRow = Database['public']['Tables']['ontology_daily_briefs']['Row'];
type OntologyProjectBriefRow = Database['public']['Tables']['ontology_project_briefs']['Row'];
type OntologyBriefEntityRow = Database['public']['Tables']['ontology_brief_entities']['Row'];
type ProjectMemberBaseRow = Pick<
	Database['public']['Tables']['onto_project_members']['Row'],
	| 'id'
	| 'project_id'
	| 'actor_id'
	| 'role_key'
	| 'access'
	| 'role_name'
	| 'role_description'
	| 'created_at'
>;
type ProjectMemberRow = ProjectMemberBaseRow & {
	actor_name?: string | null;
	actor_email?: string | null;
	actor?: Pick<ActorRow, 'id' | 'name' | 'email'> | null;
};

export type LoadContextParams = {
	supabase: SupabaseClient<Database>;
	userId: string;
	contextType: ChatContextType;
	entityId?: string | null;
	projectFocus?: ProjectFocus | null;
	/**
	 * Also resolve the user's Workspace id for a project context, so a project
	 * chat can send an item the user says is not for this project to the
	 * Workspace. Needs the user-scoped client (the web loaders pass one); global
	 * contexts always resolve it.
	 */
	includeWorkspace?: boolean;
	onError?: (event: {
		stage: string;
		error: unknown;
		metadata?: Record<string, unknown>;
	}) => void;
};

type FastChatContextEntityCounts = {
	goals_total?: number | null;
	milestones_total?: number | null;
	plans_total?: number | null;
	tasks_total?: number | null;
	documents_total?: number | null;
	document_linked_total?: number | null;
	document_unlinked_total?: number | null;
	events_total?: number | null;
};

type FastChatContextRpcResponse = {
	projects?: ProjectSelectRow[];
	project?: ProjectSelectRow | null;
	goals?: Array<GoalRow & { project_id?: string }>;
	milestones?: Array<MilestoneRow & { project_id?: string }>;
	plans?: Array<PlanRow & { project_id?: string }>;
	tasks?: Array<TaskRow & { project_id?: string }>;
	documents?: Array<ContextDocumentRow & { project_id?: string }>;
	events?: Array<EventRow & { project_id?: string }>;
	members?: ProjectMemberRow[];
	project_logs?: ProjectLogRow[];
	focus_entity_full?: Record<string, unknown> | null;
	focus_entity_type?: string | null;
	focus_entity_id?: string | null;
	linked_entities?: Record<string, Array<Record<string, unknown>>>;
	linked_edges?: LinkedEdge[];
	entity_counts?: FastChatContextEntityCounts | null;
	project_intelligence?: FastChatProjectIntelligence | null;
};

type FastChatContextRpcLoadResult = {
	payload: FastChatContextRpcResponse | null;
	fallbackSource: Extract<
		FastChatContextLoadSource,
		'rpc_null_fallback' | 'rpc_error_fallback'
	> | null;
};

type LinkedEntityConfig = {
	table: keyof Database['public']['Tables'];
	select: string;
	map: (row: any) => Record<string, unknown>;
};

type FocusEntityConfig = LinkedEntityConfig & {
	projectScoped?: boolean;
};

function isUuid(value: string | null | undefined): value is string {
	return typeof value === 'string' && UUID_PATTERN.test(value);
}

function mapDocumentFocus(row: DocumentRow): Record<string, unknown> {
	const content = typeof row.content === 'string' ? row.content : null;
	return {
		id: row.id,
		project_id: row.project_id,
		title: row.title,
		description: truncateText(row.description, ENTITY_DESCRIPTION_MAX_CHARS),
		state_key: row.state_key,
		type_key: row.type_key,
		...buildFocusedDocumentContent(content),
		created_at: row.created_at,
		updated_at: row.updated_at
	};
}

const LINKED_ENTITY_CONFIG: Record<string, LinkedEntityConfig> = {
	project: {
		table: 'onto_projects',
		select: 'id, name, state_key, description, start_at, end_at, next_step_short, updated_at',
		map: (row: ProjectRow) => ({
			id: row.id,
			name: row.name,
			description: row.description,
			state_key: row.state_key,
			start_at: row.start_at,
			end_at: row.end_at,
			updated_at: row.updated_at
		})
	},
	task: {
		table: 'onto_tasks',
		select: 'id, title, description, state_key, priority, start_at, due_at, completed_at, updated_at',
		map: (row: TaskRow) => ({
			id: row.id,
			title: row.title,
			description: row.description,
			state_key: row.state_key,
			priority: row.priority,
			start_at: row.start_at,
			due_at: row.due_at,
			completed_at: row.completed_at,
			updated_at: row.updated_at
		})
	},
	plan: {
		table: 'onto_plans',
		select: 'id, name, description, state_key, updated_at',
		map: (row: PlanRow) => ({
			id: row.id,
			name: row.name,
			description: row.description,
			state_key: row.state_key,
			updated_at: row.updated_at
		})
	},
	goal: {
		table: 'onto_goals',
		select: 'id, name, description, state_key, target_date, completed_at, updated_at',
		map: (row: GoalRow) => ({
			id: row.id,
			name: row.name,
			description: row.description,
			state_key: row.state_key,
			target_date: row.target_date,
			completed_at: row.completed_at,
			updated_at: row.updated_at
		})
	},
	milestone: {
		table: 'onto_milestones',
		select: 'id, title, description, state_key, due_at, completed_at, updated_at',
		map: (row: MilestoneRow) => ({
			id: row.id,
			title: row.title,
			description: row.description,
			state_key: row.state_key,
			due_at: row.due_at,
			completed_at: row.completed_at,
			updated_at: row.updated_at
		})
	},
	document: {
		table: 'onto_documents',
		select: 'id, title, description, state_key, updated_at',
		map: (row: DocumentRow) => ({
			id: row.id,
			title: row.title,
			description: row.description,
			state_key: row.state_key,
			updated_at: row.updated_at
		})
	},
	event: {
		table: 'onto_events',
		select: 'id, title, description, state_key, start_at, end_at, all_day, location, updated_at',
		map: (row: EventRow) => ({
			id: row.id,
			title: row.title,
			description: row.description,
			state_key: row.state_key,
			start_at: row.start_at,
			end_at: row.end_at,
			all_day: row.all_day,
			location: row.location,
			updated_at: row.updated_at
		})
	},
	risk: {
		table: 'onto_risks',
		select: 'id, title, content, state_key, impact, probability, updated_at',
		map: (row: any) => ({
			id: row.id,
			title: row.title,
			content: row.content,
			state_key: row.state_key,
			impact: row.impact,
			probability: row.probability,
			updated_at: row.updated_at
		})
	}
};

const FOCUS_ENTITY_CONFIG: Record<string, FocusEntityConfig> = {
	task: {
		...LINKED_ENTITY_CONFIG.task!,
		select: 'id, project_id, title, description, state_key, priority, start_at, due_at, completed_at, updated_at',
		projectScoped: true
	},
	plan: {
		...LINKED_ENTITY_CONFIG.plan!,
		select: 'id, project_id, name, description, state_key, updated_at',
		projectScoped: true
	},
	goal: {
		...LINKED_ENTITY_CONFIG.goal!,
		select: 'id, project_id, name, description, state_key, target_date, completed_at, updated_at',
		projectScoped: true
	},
	milestone: {
		...LINKED_ENTITY_CONFIG.milestone!,
		select: 'id, project_id, title, description, state_key, due_at, completed_at, updated_at',
		projectScoped: true
	},
	document: {
		table: 'onto_documents',
		select: 'id, project_id, title, description, state_key, type_key, content, created_at, updated_at',
		map: mapDocumentFocus,
		projectScoped: true
	},
	event: {
		...LINKED_ENTITY_CONFIG.event!,
		select: 'id, project_id, title, description, state_key, start_at, end_at, all_day, location, updated_at',
		projectScoped: true
	},
	risk: {
		...LINKED_ENTITY_CONFIG.risk!,
		select: 'id, project_id, title, content, state_key, impact, probability, updated_at',
		projectScoped: true
	},
	requirement: {
		table: 'onto_requirements',
		select: 'id, project_id, text, priority, updated_at',
		map: (row: any) => ({
			id: row.id,
			project_id: row.project_id,
			text: row.text,
			priority: row.priority,
			updated_at: row.updated_at
		}),
		projectScoped: true
	}
};

const BRIEF_ENTITY_KIND_BY_PATH_SEGMENT: Record<string, string> = {
	project: 'project',
	projects: 'project',
	task: 'task',
	tasks: 'task',
	goal: 'goal',
	goals: 'goal',
	plan: 'plan',
	plans: 'plan',
	document: 'document',
	documents: 'document',
	milestone: 'milestone',
	milestones: 'milestone',
	risk: 'risk',
	risks: 'risk',
	event: 'event',
	events: 'event'
};

function asRecord(value: unknown): Record<string, unknown> | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return null;
	}
	return value as Record<string, unknown>;
}

function parseBriefEntityFromHref(
	href: string,
	projectNameById: Map<string, string | null>
): DailyBriefMentionedEntity | null {
	if (!href || !href.startsWith('/')) return null;

	const normalizedHref = href.split('#')[0]?.split('?')[0] ?? href;
	const pathSegments = normalizedHref.split('/').filter(Boolean);
	if (pathSegments.length < 2) return null;

	let root = pathSegments[0];
	let offset = 0;
	if (root === 'onto' && pathSegments[1] === 'projects') {
		root = 'projects';
		offset = 1;
	}

	if (root !== 'projects') return null;

	const projectId = pathSegments[offset + 1];
	if (!projectId) return null;

	const typeSegment = pathSegments[offset + 2];
	const entitySegment = pathSegments[offset + 3];

	if (!typeSegment) {
		return {
			entity_kind: 'project',
			entity_id: projectId,
			project_id: projectId,
			project_name: projectNameById.get(projectId) ?? null,
			role: 'mentioned',
			source: 'markdown_link_fallback'
		};
	}

	const entityKind = BRIEF_ENTITY_KIND_BY_PATH_SEGMENT[typeSegment];
	if (!entityKind) return null;

	const entityId = entitySegment ?? projectId;
	return {
		entity_kind: entityKind,
		entity_id: entityId,
		project_id: projectId,
		project_name: projectNameById.get(projectId) ?? null,
		role: 'mentioned',
		source: 'markdown_link_fallback'
	};
}

function extractFallbackBriefEntities(params: {
	executiveSummary: string;
	projectBriefs: DailyBriefProjectBrief[];
}): DailyBriefMentionedEntity[] {
	const projectNameById = new Map<string, string | null>();
	for (const projectBrief of params.projectBriefs) {
		projectNameById.set(projectBrief.project_id, projectBrief.project_name ?? null);
	}

	const combinedMarkdown = [
		params.executiveSummary,
		...params.projectBriefs.map((projectBrief) => projectBrief.brief_content)
	].join('\n\n');

	const linkPattern = /\[[^\]]+\]\((\/[^)\s]+)\)/g;
	const unique = new Map<string, DailyBriefMentionedEntity>();
	let match: RegExpExecArray | null = linkPattern.exec(combinedMarkdown);

	while (match) {
		const href = match[1];
		if (!href) {
			match = linkPattern.exec(combinedMarkdown);
			continue;
		}
		const parsed = parseBriefEntityFromHref(href, projectNameById);
		if (parsed) {
			const key = [
				parsed.entity_kind,
				parsed.entity_id,
				parsed.project_id ?? 'none',
				parsed.source
			].join('|');
			if (!unique.has(key)) {
				unique.set(key, parsed);
			}
		}
		match = linkPattern.exec(combinedMarkdown);
	}

	return Array.from(unique.values());
}

function buildMentionedEntityCounts(entities: DailyBriefMentionedEntity[]): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const entity of entities) {
		const key = entity.entity_kind;
		counts[key] = (counts[key] ?? 0) + 1;
	}
	return counts;
}

const DEFAULT_MEMBER_ROLE_PROFILE = {
	owner: {
		role_name: 'Project Owner',
		role_description: 'Owns project direction, decision-making, and final approval.'
	},
	editor: {
		role_name: 'Collaborator',
		role_description:
			'Contributes actively by creating, editing, and coordinating project work.'
	},
	viewer: {
		role_name: 'Observer',
		role_description: 'Tracks progress and context, with read-only access to project work.'
	}
} as const;

function asArray<T>(value: unknown): T[] {
	return Array.isArray(value) ? (value as T[]) : [];
}

function buildFastChatEventWindow(now: Date = new Date()): FastChatEventWindow {
	const nowAt = now.toISOString();
	return {
		timezone: 'UTC',
		now_at: nowAt,
		start_at: new Date(
			now.getTime() - FASTCHAT_EVENT_WINDOW_PAST_DAYS * DAY_IN_MS
		).toISOString(),
		end_at: new Date(
			now.getTime() + FASTCHAT_EVENT_WINDOW_FUTURE_DAYS * DAY_IN_MS
		).toISOString(),
		past_days: FASTCHAT_EVENT_WINDOW_PAST_DAYS,
		future_days: FASTCHAT_EVENT_WINDOW_FUTURE_DAYS
	};
}

function filterEventsToWindow(events: EventRow[], eventWindow: FastChatEventWindow): EventRow[] {
	const windowStartMs = Date.parse(eventWindow.start_at);
	const windowEndMs = Date.parse(eventWindow.end_at);
	if (!Number.isFinite(windowStartMs) || !Number.isFinite(windowEndMs)) {
		return events;
	}

	return events.filter((event) => {
		const startAtMs = Date.parse(event.start_at);
		return Number.isFinite(startAtMs) && startAtMs >= windowStartMs && startAtMs <= windowEndMs;
	});
}

function resolveEntityName(entity: Record<string, unknown> | null | undefined): string | null {
	if (!entity) return null;
	const candidate =
		entity.title ??
		entity.name ??
		entity.text ??
		entity.goal ??
		entity.milestone ??
		entity.summary;
	return typeof candidate === 'string' ? candidate : null;
}

const STRIP_ENTITY_FIELDS = new Set([
	'type_key',
	'facet_context',
	'facet_scale',
	'facet_stage',
	'progress_percent',
	'plan_ids',
	'goal_ids'
]);

function stripEntityFields(
	entity: Record<string, unknown> | null | undefined
): Record<string, unknown> {
	if (!entity) return {};
	const result: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(entity)) {
		if (STRIP_ENTITY_FIELDS.has(key)) continue;
		result[key] = value;
	}
	return result;
}

function sanitizeFocusEntity(
	focusType: string | null | undefined,
	entity: Record<string, unknown> | null | undefined
): Record<string, unknown> {
	if (!entity || !focusType) return {};
	const config = FOCUS_ENTITY_CONFIG[focusType];
	if (!config) return stripEntityFields(entity);
	const mapped = config.map(entity as any);
	if (
		typeof entity.project_id === 'string' &&
		!Object.prototype.hasOwnProperty.call(mapped, 'project_id')
	) {
		mapped.project_id = entity.project_id;
	}
	return mapped;
}

function mapProject(
	row: ProjectSelectRow,
	options?: {
		includeDocStructure?: boolean;
		truncateDepth?: number;
	}
): LightProject {
	return {
		id: row.id,
		name: row.name,
		state_key: row.state_key,
		description: truncateText(row.description, PROJECT_DESCRIPTION_MAX_CHARS),
		start_at: row.start_at,
		end_at: row.end_at,
		next_step_short: truncateText(row.next_step_short, ENTITY_DESCRIPTION_MAX_CHARS),
		updated_at: row.updated_at,
		doc_structure: options?.includeDocStructure
			? buildDocStructureSummary(
					row.doc_structure as DocStructure | null,
					undefined,
					options?.truncateDepth
				)
			: undefined
	};
}

function mapGoal(row: GoalRow): LightGoal {
	return {
		id: row.id,
		name: row.name,
		description: truncateText(row.description, ENTITY_DESCRIPTION_MAX_CHARS),
		state_key: row.state_key,
		target_date: row.target_date,
		completed_at: row.completed_at,
		updated_at: row.updated_at
	};
}

function mapMilestone(row: MilestoneRow): LightMilestone {
	return {
		id: row.id,
		title: row.title,
		description: truncateText(row.description, ENTITY_DESCRIPTION_MAX_CHARS),
		state_key: row.state_key,
		due_at: row.due_at,
		completed_at: row.completed_at,
		updated_at: row.updated_at
	};
}

function mapPlan(row: PlanRow): LightPlan {
	return {
		id: row.id,
		name: row.name,
		description: truncateText(row.description, ENTITY_DESCRIPTION_MAX_CHARS),
		state_key: row.state_key,
		task_count: null,
		completed_task_count: null,
		updated_at: row.updated_at
	};
}

function mapTask(row: TaskRow): LightTask {
	return {
		id: row.id,
		title: row.title,
		description: truncateText(row.description, TASK_DESCRIPTION_MAX_CHARS),
		state_key: row.state_key,
		priority: row.priority,
		start_at: row.start_at,
		due_at: row.due_at,
		completed_at: row.completed_at,
		updated_at: row.updated_at
	};
}

function mapEvent(row: EventRow): LightEvent {
	return {
		id: row.id,
		title: row.title,
		description: truncateText(row.description, EVENT_DESCRIPTION_MAX_CHARS),
		state_key: row.state_key,
		start_at: row.start_at,
		end_at: row.end_at,
		all_day: row.all_day,
		location: row.location,
		updated_at: row.updated_at
	};
}

function mapDocument(row: ContextDocumentRow, linkedDocIds: Set<string>): LightDocument {
	const inDocStructure = linkedDocIds.has(row.id);
	return {
		id: row.id,
		title: row.title ?? 'Untitled document',
		state_key: row.state_key,
		created_at: row.created_at,
		updated_at: row.updated_at,
		in_doc_structure: inDocStructure,
		is_unlinked: !inDocStructure
	};
}

function mapStartHereDocument(row: ProjectStartHereDocumentRow): ProjectStartHereDocument {
	const content = typeof row.content === 'string' ? row.content : '';
	const truncatedContent =
		content.length > START_HERE_CONTEXT_LOAD_MAX_CHARS
			? content.slice(0, START_HERE_CONTEXT_LOAD_MAX_CHARS).trimEnd()
			: content;

	return {
		id: row.id,
		title: row.title ?? 'START HERE',
		content: truncatedContent,
		content_truncated: truncatedContent.length < content.length,
		updated_at: row.updated_at
	};
}

function normalizeOptionalText(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

function truncateText(value: string | null | undefined, maxChars: number): string | null {
	if (typeof value !== 'string') return value ?? null;
	const trimmed = value.trim();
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

const COMPLETED_STATE_KEYS = new Set([
	'done',
	'completed',
	'closed',
	'archived',
	'cancelled',
	'canceled',
	'abandoned'
]);

function normalizeStateKey(value: string | null | undefined): string {
	return (value ?? '').trim().toLowerCase();
}

function isCompletedByState(stateKey: string | null | undefined): boolean {
	return COMPLETED_STATE_KEYS.has(normalizeStateKey(stateKey));
}

function dueProximityBucket(
	value: string | null | undefined,
	nowMs: number,
	dueSoonDays: number = CONTEXT_RELEVANCE_DUE_SOON_DAYS
): number {
	const dueMs = parseTimestamp(value);
	if (dueMs === null) return 3;
	if (dueMs < nowMs) return 0;
	if (dueMs <= nowMs + dueSoonDays * DAY_IN_MS) return 1;
	return 2;
}

function compareNullableNumberDesc(
	a: number | null | undefined,
	b: number | null | undefined
): number {
	const aNum = typeof a === 'number' && Number.isFinite(a) ? a : null;
	const bNum = typeof b === 'number' && Number.isFinite(b) ? b : null;
	if (aNum === null && bNum === null) return 0;
	if (aNum === null) return 1;
	if (bNum === null) return -1;
	return bNum - aNum;
}

function documentRecencyTimestamp(row: ContextDocumentRow): number {
	return Math.max(toTimestamp(row.updated_at), toTimestamp(row.created_at));
}

function resolveEntityCount(value: unknown, fallback: number): number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0
		? Math.floor(value)
		: fallback;
}

function limitByStartAt<T extends { start_at: string | null }>(rows: T[], limit: number): T[] {
	if (rows.length <= limit) return rows;
	return [...rows]
		.sort((a, b) => toTimestamp(a.start_at) - toTimestamp(b.start_at))
		.slice(0, limit);
}

function isTaskCompleted(row: TaskRow): boolean {
	return Boolean(row.completed_at) || isCompletedByState(row.state_key);
}

function isGoalCompleted(row: GoalRow): boolean {
	return Boolean(row.completed_at) || isCompletedByState(row.state_key);
}

function isMilestoneCompleted(row: MilestoneRow): boolean {
	return Boolean(row.completed_at) || isCompletedByState(row.state_key);
}

function isPlanCompleted(row: PlanRow): boolean {
	return isCompletedByState(row.state_key);
}

function taskStateBucket(row: TaskRow): number {
	const state = normalizeStateKey(row.state_key);
	if (state === 'in_progress') return 0;
	if (state === 'blocked') return 1;
	if (state === 'todo' || state === 'pending') return 2;
	if (state === 'draft' || state === 'backlog') return 3;
	return 4;
}

function goalStateBucket(row: GoalRow): number {
	const state = normalizeStateKey(row.state_key);
	if (state === 'active' || state === 'in_progress') return 0;
	if (state === 'todo' || state === 'pending' || state === 'draft') return 1;
	if (state === 'blocked') return 2;
	return 3;
}

function milestoneStateBucket(row: MilestoneRow): number {
	const state = normalizeStateKey(row.state_key);
	if (state === 'missed') return 0;
	if (state === 'in_progress') return 1;
	if (state === 'pending' || state === 'todo') return 2;
	if (state === 'draft') return 3;
	return 4;
}

function planStateBucket(row: PlanRow): number {
	const state = normalizeStateKey(row.state_key);
	if (state === 'active' || state === 'in_progress') return 0;
	if (state === 'blocked') return 1;
	if (state === 'todo' || state === 'pending' || state === 'draft') return 2;
	return 3;
}

function limitTasksForContext(rows: TaskRow[], limit: number, nowMs: number): TaskRow[] {
	return [...rows]
		.sort((a, b) => {
			const aCompleted = isTaskCompleted(a);
			const bCompleted = isTaskCompleted(b);
			if (aCompleted !== bCompleted) return aCompleted ? 1 : -1;

			if (!aCompleted && !bCompleted) {
				const dueDelta =
					dueProximityBucket(a.due_at, nowMs) - dueProximityBucket(b.due_at, nowMs);
				if (dueDelta !== 0) return dueDelta;

				const stateDelta = taskStateBucket(a) - taskStateBucket(b);
				if (stateDelta !== 0) return stateDelta;

				const priorityDelta = compareNullableNumberDesc(a.priority, b.priority);
				if (priorityDelta !== 0) return priorityDelta;
			} else {
				const completedDelta = toTimestamp(b.completed_at) - toTimestamp(a.completed_at);
				if (completedDelta !== 0) return completedDelta;
			}

			const updatedDelta = toTimestamp(b.updated_at) - toTimestamp(a.updated_at);
			if (updatedDelta !== 0) return updatedDelta;

			const startDelta = toTimestamp(a.start_at) - toTimestamp(b.start_at);
			if (startDelta !== 0) return startDelta;

			return a.id.localeCompare(b.id);
		})
		.slice(0, Math.max(0, limit));
}

function limitGoalsForContext(rows: GoalRow[], limit: number, nowMs: number): GoalRow[] {
	return [...rows]
		.sort((a, b) => {
			const aCompleted = isGoalCompleted(a);
			const bCompleted = isGoalCompleted(b);
			if (aCompleted !== bCompleted) return aCompleted ? 1 : -1;

			if (!aCompleted && !bCompleted) {
				const targetDelta =
					dueProximityBucket(a.target_date, nowMs) -
					dueProximityBucket(b.target_date, nowMs);
				if (targetDelta !== 0) return targetDelta;

				const stateDelta = goalStateBucket(a) - goalStateBucket(b);
				if (stateDelta !== 0) return stateDelta;
			} else {
				const completedDelta = toTimestamp(b.completed_at) - toTimestamp(a.completed_at);
				if (completedDelta !== 0) return completedDelta;
			}

			const updatedDelta = toTimestamp(b.updated_at) - toTimestamp(a.updated_at);
			if (updatedDelta !== 0) return updatedDelta;

			return a.id.localeCompare(b.id);
		})
		.slice(0, Math.max(0, limit));
}

function limitMilestonesForContext(
	rows: MilestoneRow[],
	limit: number,
	nowMs: number
): MilestoneRow[] {
	return [...rows]
		.sort((a, b) => {
			const aCompleted = isMilestoneCompleted(a);
			const bCompleted = isMilestoneCompleted(b);
			if (aCompleted !== bCompleted) return aCompleted ? 1 : -1;

			if (!aCompleted && !bCompleted) {
				const dueDelta =
					dueProximityBucket(a.due_at, nowMs) - dueProximityBucket(b.due_at, nowMs);
				if (dueDelta !== 0) return dueDelta;

				const stateDelta = milestoneStateBucket(a) - milestoneStateBucket(b);
				if (stateDelta !== 0) return stateDelta;
			} else {
				const completedDelta = toTimestamp(b.completed_at) - toTimestamp(a.completed_at);
				if (completedDelta !== 0) return completedDelta;
			}

			const updatedDelta = toTimestamp(b.updated_at) - toTimestamp(a.updated_at);
			if (updatedDelta !== 0) return updatedDelta;

			return a.id.localeCompare(b.id);
		})
		.slice(0, Math.max(0, limit));
}

function limitPlansForContext(rows: PlanRow[], limit: number): PlanRow[] {
	return [...rows]
		.sort((a, b) => {
			const aCompleted = isPlanCompleted(a);
			const bCompleted = isPlanCompleted(b);
			if (aCompleted !== bCompleted) return aCompleted ? 1 : -1;

			const stateDelta = planStateBucket(a) - planStateBucket(b);
			if (stateDelta !== 0) return stateDelta;

			const updatedDelta = toTimestamp(b.updated_at) - toTimestamp(a.updated_at);
			if (updatedDelta !== 0) return updatedDelta;

			return a.id.localeCompare(b.id);
		})
		.slice(0, Math.max(0, limit));
}

function limitGlobalGoalsForContext(rows: GoalRow[], nowMs: number): GoalRow[] {
	return limitGoalsForContext(
		rows.filter((row) => !isGoalCompleted(row)),
		GLOBAL_CONTEXT_GOAL_LIMIT,
		nowMs
	);
}

function limitGlobalMilestonesForContext(rows: MilestoneRow[], nowMs: number): MilestoneRow[] {
	return limitMilestonesForContext(
		rows.filter((row) => !isMilestoneCompleted(row)),
		GLOBAL_CONTEXT_MILESTONE_LIMIT,
		nowMs
	);
}

function limitGlobalPlansForContext(rows: PlanRow[]): PlanRow[] {
	return limitPlansForContext(
		rows.filter((row) => !isPlanCompleted(row)),
		GLOBAL_CONTEXT_PLAN_LIMIT
	);
}

function limitDocumentsForContext(
	rows: ContextDocumentRow[],
	linkedDocIds: Set<string>,
	limit: number
): ContextDocumentRow[] {
	if (rows.length === 0) return [];

	return [...rows]
		.sort((a, b) => {
			const aLinked = linkedDocIds.has(a.id);
			const bLinked = linkedDocIds.has(b.id);
			if (aLinked !== bLinked) return aLinked ? 1 : -1;

			const recencyDelta = documentRecencyTimestamp(b) - documentRecencyTimestamp(a);
			if (recencyDelta !== 0) return recencyDelta;

			return (a.title ?? '').localeCompare(b.title ?? '');
		})
		.slice(0, Math.max(0, limit));
}

function buildEntityScopeMeta(params: {
	returned: number;
	totalMatching: number;
	limit: number | null;
	selectionStrategy: string;
	filters?: Record<string, unknown>;
}) {
	return {
		returned: params.returned,
		total_matching: params.totalMatching,
		limit: params.limit,
		is_complete: params.returned >= params.totalMatching,
		selection_strategy: params.selectionStrategy,
		filters: params.filters
	};
}

function buildProjectContextData(params: {
	source: 'rpc' | 'fallback';
	projectRow: ProjectSelectRow;
	goals: GoalRow[];
	milestones: MilestoneRow[];
	plans: PlanRow[];
	tasks: TaskRow[];
	documents: ContextDocumentRow[];
	events: EventRow[];
	members: ProjectMemberRow[];
	projectLogs?: ProjectLogRow[];
	eventWindow: FastChatEventWindow;
	entityCounts?: FastChatContextEntityCounts | null;
	projectIntelligence?: FastChatProjectIntelligence | null;
}): ProjectContextData {
	const nowMs = parseTimestamp(params.eventWindow.now_at) ?? Date.now();
	const rawDocStructure = params.projectRow.doc_structure as DocStructure | null | undefined;
	const doc_structure = buildDocStructureSummary(rawDocStructure);
	const linkedDocIds = new Set(collectDocStructureIds(rawDocStructure));

	const goalRows = limitGoalsForContext(params.goals, PROJECT_CONTEXT_GOAL_LIMIT, nowMs);
	const milestoneRows = limitMilestonesForContext(
		params.milestones,
		PROJECT_CONTEXT_MILESTONE_LIMIT,
		nowMs
	);
	const planRows = limitPlansForContext(params.plans, PROJECT_CONTEXT_PLAN_LIMIT);
	const taskRows = limitTasksForContext(params.tasks, PROJECT_CONTEXT_TASK_LIMIT, nowMs);
	const windowedEvents = filterEventsToWindow(params.events, params.eventWindow);
	const eventRows = limitByStartAt(windowedEvents, PROJECT_CONTEXT_EVENT_LIMIT);
	const documentRows = limitDocumentsForContext(
		params.documents,
		linkedDocIds,
		PROJECT_CONTEXT_DOCUMENT_LIMIT
	);
	const mappedProject = mapProject(params.projectRow, { includeDocStructure: false });
	const fallbackUnlinkedTotal = params.documents.filter(
		(row) => !linkedDocIds.has(row.id)
	).length;
	const fallbackLinkedTotal = Math.max(0, params.documents.length - fallbackUnlinkedTotal);
	const entityCounts = params.entityCounts ?? null;
	const goalTotalMatching = resolveEntityCount(entityCounts?.goals_total, params.goals.length);
	const milestoneTotalMatching = resolveEntityCount(
		entityCounts?.milestones_total,
		params.milestones.length
	);
	const planTotalMatching = resolveEntityCount(entityCounts?.plans_total, params.plans.length);
	const taskTotalMatching = resolveEntityCount(entityCounts?.tasks_total, params.tasks.length);
	const eventTotalMatching = resolveEntityCount(
		entityCounts?.events_total,
		windowedEvents.length
	);
	const documentTotalMatching = resolveEntityCount(
		entityCounts?.documents_total,
		params.documents.length
	);
	const unlinkedTotal = resolveEntityCount(
		entityCounts?.document_unlinked_total,
		fallbackUnlinkedTotal
	);
	const linkedTotal = resolveEntityCount(
		entityCounts?.document_linked_total,
		fallbackLinkedTotal
	);

	return {
		project: mappedProject,
		doc_structure,
		start_here: null,
		goals: goalRows.map(mapGoal),
		milestones: milestoneRows.map(mapMilestone),
		plans: planRows.map(mapPlan),
		tasks: taskRows.map(mapTask),
		documents: documentRows.map((row) => mapDocument(row, linkedDocIds)),
		events: eventRows.map(mapEvent),
		events_window: params.eventWindow,
		members: sortProjectMembers(params.members.map(mapProjectMember)),
		project_intelligence:
			params.projectIntelligence ??
			buildProjectIntelligenceSnapshot({
				scope: 'project',
				source: params.source === 'rpc' ? 'load_fastchat_context' : 'fallback',
				projects: [mappedProject],
				goals: params.goals,
				milestones: params.milestones,
				tasks: params.tasks,
				events: params.events,
				logs: params.projectLogs ?? [],
				projectId: mappedProject.id,
				projectName: mappedProject.name,
				// Extend title fallback with plans/documents that aren't on the
				// snapshot's core inputs. Recent-change entries referencing these
				// kinds would otherwise fall back to the literal kind ("document").
				titlesByKindId: buildEntityTitleLookup({
					plans: params.plans,
					documents: params.documents
				})
			}),
		context_meta: {
			generated_at: new Date().toISOString(),
			source: params.source,
			cache_age_seconds: 0,
			entity_scopes: {
				goals: buildEntityScopeMeta({
					returned: goalRows.length,
					totalMatching: goalTotalMatching,
					limit: PROJECT_CONTEXT_GOAL_LIMIT,
					selectionStrategy: 'goal_priority_v1',
					filters: {
						deleted: 'excluded',
						states: 'all',
						due_soon_days: CONTEXT_RELEVANCE_DUE_SOON_DAYS
					}
				}),
				milestones: buildEntityScopeMeta({
					returned: milestoneRows.length,
					totalMatching: milestoneTotalMatching,
					limit: PROJECT_CONTEXT_MILESTONE_LIMIT,
					selectionStrategy: 'milestone_priority_v1',
					filters: {
						deleted: 'excluded',
						states: 'all',
						due_soon_days: CONTEXT_RELEVANCE_DUE_SOON_DAYS
					}
				}),
				plans: buildEntityScopeMeta({
					returned: planRows.length,
					totalMatching: planTotalMatching,
					limit: PROJECT_CONTEXT_PLAN_LIMIT,
					selectionStrategy: 'plan_priority_v1',
					filters: {
						deleted: 'excluded',
						states: 'all'
					}
				}),
				tasks: buildEntityScopeMeta({
					returned: taskRows.length,
					totalMatching: taskTotalMatching,
					limit: PROJECT_CONTEXT_TASK_LIMIT,
					selectionStrategy: 'task_priority_v1',
					filters: {
						deleted: 'excluded',
						states: 'all',
						due_soon_days: CONTEXT_RELEVANCE_DUE_SOON_DAYS
					}
				}),
				events: buildEntityScopeMeta({
					returned: eventRows.length,
					totalMatching: eventTotalMatching,
					limit: PROJECT_CONTEXT_EVENT_LIMIT,
					selectionStrategy: 'start_at_asc_windowed',
					filters: {
						deleted: 'excluded',
						start_at_window: {
							start_at: params.eventWindow.start_at,
							end_at: params.eventWindow.end_at,
							past_days: params.eventWindow.past_days,
							future_days: params.eventWindow.future_days
						}
					}
				}),
				documents: {
					...buildEntityScopeMeta({
						returned: documentRows.length,
						totalMatching: documentTotalMatching,
						limit: PROJECT_CONTEXT_DOCUMENT_LIMIT,
						selectionStrategy: 'unlinked_first_recent_activity_desc',
						filters: {
							deleted: 'excluded',
							include_unlinked: true
						}
					}),
					unlinked_total: unlinkedTotal,
					linked_total: linkedTotal
				}
			}
		}
	};
}

function getDefaultRoleProfile(roleKey: string | null | undefined): {
	role_name: string;
	role_description: string;
} {
	const normalized = normalizeOptionalText(roleKey)?.toLowerCase();
	if (normalized === 'owner') return DEFAULT_MEMBER_ROLE_PROFILE.owner;
	if (normalized === 'editor') return DEFAULT_MEMBER_ROLE_PROFILE.editor;
	return DEFAULT_MEMBER_ROLE_PROFILE.viewer;
}

function mapProjectMember(row: ProjectMemberRow): LightProjectMember {
	const roleKey = normalizeOptionalText(row.role_key) ?? 'viewer';
	const defaults = getDefaultRoleProfile(roleKey);
	const actorName =
		normalizeOptionalText(row.actor_name) ?? normalizeOptionalText(row.actor?.name);
	const actorEmail =
		normalizeOptionalText(row.actor_email) ?? normalizeOptionalText(row.actor?.email);
	const roleName = normalizeOptionalText(row.role_name) ?? defaults.role_name;
	const roleDescription =
		normalizeOptionalText(row.role_description) ?? defaults.role_description;

	return {
		id: row.id,
		actor_id: row.actor_id,
		actor_name: actorName,
		actor_email: actorEmail,
		role_key: roleKey,
		access: row.access,
		role_name: roleName,
		role_description: roleDescription,
		created_at: row.created_at ?? null
	};
}

function sortProjectMembers(members: LightProjectMember[]): LightProjectMember[] {
	const roleOrder: Record<string, number> = { owner: 0, editor: 1, viewer: 2 };

	return [...members].sort((a, b) => {
		const roleDelta = (roleOrder[a.role_key] ?? 99) - (roleOrder[b.role_key] ?? 99);
		if (roleDelta !== 0) return roleDelta;

		const aTime = a.created_at ? Date.parse(a.created_at) : Number.POSITIVE_INFINITY;
		const bTime = b.created_at ? Date.parse(b.created_at) : Number.POSITIVE_INFINITY;
		return aTime - bTime;
	});
}

function extractTitle(payload: unknown): string | null {
	if (!payload || typeof payload !== 'object') return null;
	const record = payload as Record<string, unknown>;
	const candidate = record.title ?? record.name ?? record.text ?? record.summary;
	return normalizeOptionalText(candidate);
}

function buildGlobalContextMeta(params: {
	source: 'rpc' | 'fallback';
	projectCount: number;
	activeProjectCount: number;
	projectsReturned: number;
}): NonNullable<GlobalContextData['context_meta']> {
	return {
		generated_at: new Date().toISOString(),
		source: params.source,
		cache_age_seconds: 0,
		project_count: params.projectCount,
		active_project_count: params.activeProjectCount,
		projects_returned: params.projectsReturned,
		project_limit: GLOBAL_CONTEXT_PROJECT_LIMIT,
		includes_doc_structure: false,
		entity_limits_per_project: {
			goals: GLOBAL_CONTEXT_GOAL_LIMIT,
			milestones: GLOBAL_CONTEXT_MILESTONE_LIMIT,
			plans: GLOBAL_CONTEXT_PLAN_LIMIT
		}
	};
}

/**
 * Every accessible project as one index entry (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08
 * F115). The rollup is attached afterwards, with the bundles', by
 * attachGlobalTaskRollups.
 */
function buildGlobalProjectIndex(
	projects: LightProject[],
	hierarchyRows?: unknown
): GlobalProjectIndexEntry[] {
	const entries = projects.map((project) => ({
		id: project.id,
		name: project.name,
		state_key: project.state_key,
		next_step_short: project.next_step_short,
		updated_at: project.updated_at
	}));
	return hierarchyRows === undefined ? entries : withGlobalProjectParents(entries, hierarchyRows);
}

/**
 * Tasker 122: mark each index entry with its parent so the prompt can say
 * "part of X" / "includes N". The index is every project the viewer can open,
 * so a parent outside it is never recorded (the visibility rule).
 */
function withGlobalProjectParents(
	entries: GlobalProjectIndexEntry[],
	hierarchyRows: unknown
): GlobalProjectIndexEntry[] {
	const index = buildProjectHierarchyIndexV1(hierarchyRows, entries);
	if (index.parentOf.size === 0) return entries;
	return entries.map((entry) => {
		const parent = index.parentOf.get(entry.id);
		return parent ? { ...entry, parent_project_id: parent.id } : entry;
	});
}

/** The Workspace's id from `id, kind` rows, for when the ensure call failed. */
function workspaceIdFromKindRows(rows: unknown): string | null {
	if (!Array.isArray(rows)) return null;
	for (const row of rows) {
		if (
			row &&
			typeof row === 'object' &&
			(row as { kind?: unknown }).kind === 'workspace' &&
			typeof (row as { id?: unknown }).id === 'string'
		) {
			return (row as { id: string }).id;
		}
	}
	return null;
}

/**
 * The user's Workspace (onto_projects.kind 'workspace') keeps its index entry,
 * so its open tasks still show, marked so the prompt renders it as the home
 * for loose notes and tasks rather than as a project. The builders already
 * keep it out of the bundles and the counts. It never nests.
 */
function markGlobalWorkspace(
	data: GlobalContextData,
	workspaceId: string | null
): GlobalContextData {
	return {
		...data,
		workspace_project_id: workspaceId,
		project_index: workspaceId
			? data.project_index.map((entry) => {
					if (entry.id !== workspaceId) return entry;
					const { parent_project_id: _parent, ...rest } = entry;
					return { ...rest, kind: 'workspace' as const };
				})
			: data.project_index
	};
}

type ProjectIntelligenceProject = Pick<
	LightProject,
	'id' | 'name' | 'state_key' | 'next_step_short' | 'updated_at' | 'start_at' | 'end_at'
>;

type ProjectIntelligenceGoal = Pick<
	GoalRow,
	'id' | 'project_id' | 'name' | 'state_key' | 'target_date' | 'completed_at' | 'updated_at'
>;

type ProjectIntelligenceMilestone = Pick<
	MilestoneRow,
	'id' | 'project_id' | 'title' | 'state_key' | 'due_at' | 'completed_at' | 'updated_at'
>;

type ProjectIntelligenceTask = Pick<
	TaskRow,
	| 'id'
	| 'project_id'
	| 'title'
	| 'state_key'
	| 'priority'
	| 'start_at'
	| 'due_at'
	| 'completed_at'
	| 'updated_at'
>;

type ProjectIntelligenceEvent = Pick<
	EventRow,
	'id' | 'project_id' | 'title' | 'state_key' | 'start_at' | 'end_at' | 'updated_at'
>;

type ProjectIntelligenceWorkCandidate = FastChatWorkSignal & {
	dateMs: number;
};

function projectNameLookup(projects: ProjectIntelligenceProject[]): Map<string, string | null> {
	return new Map(projects.map((project) => [project.id, project.name ?? null]));
}

function projectLookup(
	projects: ProjectIntelligenceProject[]
): Map<string, ProjectIntelligenceProject> {
	return new Map(projects.map((project) => [project.id, project]));
}

function normalizeWorkTitle(value: string | null | undefined, fallback: string): string {
	const trimmed = normalizeOptionalText(value);
	return trimmed ?? fallback;
}

function resolveProjectIntelligenceLimit(scope: FastChatProjectIntelligence['scope']): number {
	return scope === 'global'
		? PROJECT_INTELLIGENCE_GLOBAL_ATTENTION_LIMIT
		: PROJECT_INTELLIGENCE_PROJECT_ATTENTION_LIMIT;
}

function resolveProjectSummaryLimit(scope: FastChatProjectIntelligence['scope']): number {
	return scope === 'global' ? PROJECT_INTELLIGENCE_GLOBAL_PROJECT_LIMIT : 1;
}

function daysDeltaFromMs(nowMs: number, targetMs: number): number {
	return Math.ceil((startOfUtcDayMs(targetMs) - startOfUtcDayMs(nowMs)) / DAY_IN_MS);
}

function startOfUtcDayMs(valueMs: number): number {
	const date = new Date(valueMs);
	return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function isSupportedProjectIntelligenceDateMs(valueMs: number): boolean {
	const year = new Date(valueMs).getUTCFullYear();
	return year >= PROJECT_INTELLIGENCE_MIN_YEAR && year <= PROJECT_INTELLIGENCE_MAX_YEAR;
}

function resolveWorkBucket(dateMs: number, nowMs: number): FastChatWorkSignal['bucket'] | null {
	if (dateMs < nowMs) return 'overdue';
	if (dateMs <= nowMs + PROJECT_INTELLIGENCE_DUE_SOON_DAYS * DAY_IN_MS) {
		return 'due_soon';
	}
	if (dateMs <= nowMs + PROJECT_INTELLIGENCE_UPCOMING_DAYS * DAY_IN_MS) {
		return 'upcoming';
	}
	return null;
}

function buildWorkCandidate(params: {
	kind: FastChatWorkSignal['kind'];
	id: string | null | undefined;
	projectId: string | null | undefined;
	projectName: string | null;
	title: string | null | undefined;
	stateKey: string | null | undefined;
	dateKind: FastChatWorkSignal['date_kind'];
	date: string | null | undefined;
	priority?: number | null;
	updatedAt?: string | null;
	nowMs: number;
	fallbackTitle: string;
}): ProjectIntelligenceWorkCandidate | null {
	const id = normalizeOptionalText(params.id);
	const projectId = normalizeOptionalText(params.projectId);
	const dateMs = parseTimestamp(params.date ?? null);
	if (!id || !projectId || dateMs === null) return null;
	if (!isSupportedProjectIntelligenceDateMs(dateMs)) return null;
	const bucket = resolveWorkBucket(dateMs, params.nowMs);
	if (!bucket) return null;

	return {
		kind: params.kind,
		id,
		project_id: projectId,
		project_name: params.projectName,
		title: normalizeWorkTitle(params.title, params.fallbackTitle),
		state_key: params.stateKey ?? null,
		date_kind: params.dateKind,
		date: new Date(dateMs).toISOString(),
		bucket,
		days_delta: daysDeltaFromMs(params.nowMs, dateMs),
		priority: params.priority ?? null,
		updated_at: params.updatedAt ?? null,
		dateMs
	};
}

function compareAttentionWork(
	left: ProjectIntelligenceWorkCandidate,
	right: ProjectIntelligenceWorkCandidate
): number {
	const bucketRank: Record<FastChatWorkSignal['bucket'], number> = {
		due_soon: 0,
		overdue: 1,
		upcoming: 2
	};
	const bucketDelta = bucketRank[left.bucket] - bucketRank[right.bucket];
	if (bucketDelta !== 0) return bucketDelta;
	if (left.dateMs !== right.dateMs) {
		return left.bucket === 'overdue' ? right.dateMs - left.dateMs : left.dateMs - right.dateMs;
	}
	const priorityDelta = (right.priority ?? -1) - (left.priority ?? -1);
	if (priorityDelta !== 0) return priorityDelta;
	return left.title.localeCompare(right.title);
}

function compareUpcomingWork(
	left: ProjectIntelligenceWorkCandidate,
	right: ProjectIntelligenceWorkCandidate
): number {
	if (left.dateMs !== right.dateMs) return left.dateMs - right.dateMs;
	return left.title.localeCompare(right.title);
}

function stripWorkCandidate(candidate: ProjectIntelligenceWorkCandidate): FastChatWorkSignal {
	const { dateMs: _dateMs, ...signal } = candidate;
	return signal;
}

function extractProjectLogTitle(row: ProjectLogRow): string | null {
	return extractTitle(row.after_data) ?? extractTitle(row.before_data);
}

/**
 * Build a kind+id → title lookup map from already-loaded entity rows.
 * Used as a fallback for recent-change titles when the project-log JSON
 * payload (after_data / before_data) doesn't expose a title field.
 */
function buildEntityTitleLookup(params: {
	projects?: Array<{ id: string; name?: string | null }>;
	goals?: Array<{ id: string; name?: string | null }>;
	milestones?: Array<{ id: string; title?: string | null }>;
	plans?: Array<{ id: string; name?: string | null }>;
	tasks?: Array<{ id: string; title?: string | null }>;
	documents?: Array<{ id: string; title?: string | null }>;
	events?: Array<{ id: string; title?: string | null }>;
	risks?: Array<{ id: string; title?: string | null }>;
}): Map<string, string> {
	const map = new Map<string, string>();
	const add = (kind: string, id: string, label: string | null | undefined): void => {
		const title = normalizeOptionalText(label);
		if (!id || !title) return;
		map.set(`${kind}:${id}`, title);
	};
	for (const project of params.projects ?? []) add('project', project.id, project.name);
	for (const goal of params.goals ?? []) add('goal', goal.id, goal.name);
	for (const milestone of params.milestones ?? [])
		add('milestone', milestone.id, milestone.title);
	for (const plan of params.plans ?? []) add('plan', plan.id, plan.name);
	for (const task of params.tasks ?? []) add('task', task.id, task.title);
	for (const document of params.documents ?? []) add('document', document.id, document.title);
	for (const event of params.events ?? []) add('event', event.id, event.title);
	for (const risk of params.risks ?? []) add('risk', risk.id, risk.title);
	return map;
}

function buildRecentChanges(params: {
	logs: ProjectLogRow[];
	projectNames: Map<string, string | null>;
	titlesByKindId?: Map<string, string>;
	nowMs: number;
}): FastChatRecentChange[] {
	const recentCutoffMs = params.nowMs - PROJECT_INTELLIGENCE_RECENT_CHANGES_DAYS * DAY_IN_MS;
	const fallbackCutoffMs =
		params.nowMs - PROJECT_INTELLIGENCE_RECENT_CHANGES_MAX_LOOKBACK_DAYS * DAY_IN_MS;
	const eligible = params.logs
		.filter((row) => row.action === 'created' || row.action === 'updated')
		.map((row) => ({ row, changedMs: parseTimestamp(row.created_at) }))
		.filter(
			(entry): entry is { row: ProjectLogRow; changedMs: number } =>
				entry.changedMs !== null && entry.changedMs >= fallbackCutoffMs
		);
	const recent = eligible.filter((entry) => entry.changedMs >= recentCutoffMs);
	const selectedWindow = recent.length > 0 ? recent : eligible;
	const titlesByKindId = params.titlesByKindId;

	return selectedWindow
		.sort((left, right) => right.changedMs - left.changedMs)
		.map(({ row, changedMs }) => {
			const logTitle = extractProjectLogTitle(row);
			const lookupTitle =
				!logTitle && titlesByKindId
					? (titlesByKindId.get(`${row.entity_type}:${row.entity_id}`) ?? null)
					: null;
			return {
				kind: row.entity_type,
				id: row.entity_id,
				project_id: row.project_id,
				project_name: params.projectNames.get(row.project_id) ?? null,
				title: logTitle ?? lookupTitle,
				action: row.action,
				changed_at: new Date(changedMs).toISOString()
			};
		});
}

function addProjectCounts(
	counts: Map<string, FastChatProjectSignalSummary['counts']>,
	projectId: string
): FastChatProjectSignalSummary['counts'] {
	const existing = counts.get(projectId);
	if (existing) return existing;
	const created = {
		overdue: 0,
		due_soon: 0,
		upcoming: 0,
		recent_changes: 0
	};
	counts.set(projectId, created);
	return created;
}

function buildProjectSignalSummaries(params: {
	projects: ProjectIntelligenceProject[];
	work: ProjectIntelligenceWorkCandidate[];
	recentChanges: FastChatRecentChange[];
	limit: number;
}): FastChatProjectSignalSummary[] {
	const counts = new Map<string, FastChatProjectSignalSummary['counts']>();
	for (const work of params.work) {
		const projectCounts = addProjectCounts(counts, work.project_id);
		if (work.bucket === 'overdue') projectCounts.overdue += 1;
		else if (work.bucket === 'due_soon') projectCounts.due_soon += 1;
		else projectCounts.upcoming += 1;
	}
	for (const change of params.recentChanges) {
		addProjectCounts(counts, change.project_id).recent_changes += 1;
	}

	return params.projects
		.map((project) => ({
			project,
			counts:
				counts.get(project.id) ??
				({
					overdue: 0,
					due_soon: 0,
					upcoming: 0,
					recent_changes: 0
				} satisfies FastChatProjectSignalSummary['counts'])
		}))
		.sort((left, right) => {
			const leftAttention =
				Math.min(left.counts.overdue, 5) +
				left.counts.due_soon * 6 +
				left.counts.upcoming * 2 +
				left.counts.recent_changes;
			const rightAttention =
				Math.min(right.counts.overdue, 5) +
				right.counts.due_soon * 6 +
				right.counts.upcoming * 2 +
				right.counts.recent_changes;
			if (leftAttention !== rightAttention) return rightAttention - leftAttention;
			return toTimestamp(right.project.updated_at) - toTimestamp(left.project.updated_at);
		})
		.slice(0, params.limit)
		.map(({ project, counts }) => ({
			project_id: project.id,
			project_name: project.name,
			state_key: project.state_key ?? null,
			next_step_short: project.next_step_short ?? null,
			updated_at: project.updated_at ?? null,
			counts
		}));
}

function normalizeProjectIntelligenceFromPayload(
	value: unknown
): FastChatProjectIntelligence | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const record = value as FastChatProjectIntelligence;
	if (!record.generated_at || !record.scope) return null;
	return record;
}

function buildProjectIntelligenceSnapshot(params: {
	scope: FastChatProjectIntelligence['scope'];
	source: FastChatProjectIntelligence['source'];
	projects: ProjectIntelligenceProject[];
	goals: ProjectIntelligenceGoal[];
	milestones: ProjectIntelligenceMilestone[];
	tasks: ProjectIntelligenceTask[];
	events: ProjectIntelligenceEvent[];
	logs: ProjectLogRow[];
	projectId?: string | null;
	projectName?: string | null;
	now?: Date;
	/**
	 * Optional kind+id → title map used as a fallback when project-log payloads
	 * don't expose titles. Callers typically build this from the entities they
	 * already loaded (documents, plans, etc.) via `buildEntityTitleLookup`.
	 */
	titlesByKindId?: Map<string, string>;
}): FastChatProjectIntelligence {
	const now = params.now ?? new Date();
	const nowMs = now.getTime();
	const projectNames = projectNameLookup(params.projects);
	const projectsById = projectLookup(params.projects);
	const work: ProjectIntelligenceWorkCandidate[] = [];

	for (const project of params.projects) {
		if (isCompletedByState(project.state_key)) continue;
		const dateKind: FastChatWorkSignal['date_kind'] | null = project.end_at
			? 'end_at'
			: project.start_at
				? 'start_at'
				: null;
		if (!dateKind) continue;
		const signal = buildWorkCandidate({
			kind: 'project',
			id: project.id,
			projectId: project.id,
			projectName: project.name,
			title: project.name,
			stateKey: project.state_key,
			dateKind,
			date: dateKind === 'end_at' ? project.end_at : project.start_at,
			updatedAt: project.updated_at,
			nowMs,
			fallbackTitle: 'Project'
		});
		if (signal) work.push(signal);
	}

	for (const goal of params.goals) {
		if (isGoalCompleted(goal as GoalRow)) continue;
		const signal = buildWorkCandidate({
			kind: 'goal',
			id: goal.id,
			projectId: goal.project_id,
			projectName: projectNames.get(goal.project_id) ?? null,
			title: goal.name,
			stateKey: goal.state_key,
			dateKind: 'target_date',
			date: goal.target_date,
			updatedAt: goal.updated_at,
			nowMs,
			fallbackTitle: 'Goal'
		});
		if (signal) work.push(signal);
	}

	for (const milestone of params.milestones) {
		if (isMilestoneCompleted(milestone as MilestoneRow)) continue;
		const signal = buildWorkCandidate({
			kind: 'milestone',
			id: milestone.id,
			projectId: milestone.project_id,
			projectName: projectNames.get(milestone.project_id) ?? null,
			title: milestone.title,
			stateKey: milestone.state_key,
			dateKind: 'due_at',
			date: milestone.due_at,
			updatedAt: milestone.updated_at,
			nowMs,
			fallbackTitle: 'Milestone'
		});
		if (signal) work.push(signal);
	}

	for (const task of params.tasks) {
		if (isTaskCompleted(task as TaskRow)) continue;
		const hasDueAt = Boolean(task.due_at);
		const date = task.due_at ?? task.start_at;
		if (!date) continue;
		const signal = buildWorkCandidate({
			kind: 'task',
			id: task.id,
			projectId: task.project_id,
			projectName: projectNames.get(task.project_id) ?? null,
			title: task.title,
			stateKey: task.state_key,
			dateKind: hasDueAt ? 'due_at' : 'start_at',
			date,
			priority: task.priority,
			updatedAt: task.updated_at,
			nowMs,
			fallbackTitle: 'Task'
		});
		if (signal) {
			if (!hasDueAt && signal.bucket !== 'upcoming') continue;
			work.push(signal);
		}
	}

	for (const event of params.events) {
		if (isCompletedByState(event.state_key)) continue;
		const eventProjectId = normalizeOptionalText(event.project_id);
		if (!eventProjectId) continue;
		const signal = buildWorkCandidate({
			kind: 'event',
			id: event.id,
			projectId: eventProjectId,
			projectName: projectNames.get(eventProjectId) ?? null,
			title: event.title,
			stateKey: event.state_key,
			dateKind: 'start_at',
			date: event.start_at,
			updatedAt: event.updated_at,
			nowMs,
			fallbackTitle: 'Event'
		});
		if (signal?.bucket === 'upcoming') work.push(signal);
	}

	// Always merge in project/goal/milestone/task/event titles from the
	// snapshot's own params (those are already required). Callers can pass an
	// extended `titlesByKindId` map that also covers documents/plans/risks.
	const baseTitleLookup = buildEntityTitleLookup({
		projects: params.projects,
		goals: params.goals,
		milestones: params.milestones,
		tasks: params.tasks,
		events: params.events
	});
	const titlesByKindId = params.titlesByKindId
		? new Map<string, string>([
				...baseTitleLookup.entries(),
				...params.titlesByKindId.entries()
			])
		: baseTitleLookup;

	const recentChanges = buildRecentChanges({
		logs: params.logs.filter((log) => projectsById.has(log.project_id)),
		projectNames,
		titlesByKindId,
		nowMs
	});
	const overdueOrDueSoon = work
		.filter((item) => item.bucket === 'overdue' || item.bucket === 'due_soon')
		.sort(compareAttentionWork);
	const upcomingWork = work
		.filter((item) => item.bucket === 'upcoming')
		.sort(compareUpcomingWork);
	const attentionLimit = resolveProjectIntelligenceLimit(params.scope);
	const projectSummaryLimit = resolveProjectSummaryLimit(params.scope);
	const projectSummaries = buildProjectSignalSummaries({
		projects: params.projects,
		work,
		recentChanges,
		limit: projectSummaryLimit
	});

	return {
		generated_at: now.toISOString(),
		scope: params.scope,
		project_id: params.projectId ?? null,
		project_name: params.projectName ?? null,
		timezone: 'UTC',
		windows: {
			due_soon_days: PROJECT_INTELLIGENCE_DUE_SOON_DAYS,
			upcoming_days: PROJECT_INTELLIGENCE_UPCOMING_DAYS,
			recent_changes_days: PROJECT_INTELLIGENCE_RECENT_CHANGES_DAYS,
			recent_changes_max_lookback_days: PROJECT_INTELLIGENCE_RECENT_CHANGES_MAX_LOOKBACK_DAYS
		},
		counts: {
			accessible_projects: params.scope === 'global' ? params.projects.length : undefined,
			projects_returned: projectSummaries.length,
			overdue_total: overdueOrDueSoon.filter((item) => item.bucket === 'overdue').length,
			due_soon_total: overdueOrDueSoon.filter((item) => item.bucket === 'due_soon').length,
			upcoming_total: upcomingWork.length,
			recent_change_total: recentChanges.length
		},
		overdue_or_due_soon: overdueOrDueSoon.slice(0, attentionLimit).map(stripWorkCandidate),
		upcoming_work: upcomingWork.slice(0, attentionLimit).map(stripWorkCandidate),
		recent_changes: recentChanges.slice(0, attentionLimit),
		project_summaries: projectSummaries,
		limits: {
			overdue_or_due_soon: attentionLimit,
			upcoming_work: attentionLimit,
			recent_changes: attentionLimit,
			project_summaries: projectSummaryLimit
		},
		maybe_more: {
			overdue_or_due_soon: overdueOrDueSoon.length > attentionLimit,
			upcoming_work: upcomingWork.length > attentionLimit,
			recent_changes: recentChanges.length > attentionLimit,
			project_summaries: params.projects.length > projectSummaryLimit
		},
		source: params.source
	};
}

/**
 * Mirrors `filterReadableProjectSummaries` in the runtime access port: the
 * overview tools count only non-paused projects, and the prompt labels both
 * numbers so "44 accessible" and "33 in the overview" stop contradicting.
 */
function countNonPausedProjects(projects: Array<{ state_key: string | null }>): number {
	return projects.filter((project) => project.state_key !== 'paused').length;
}

type TaskRollupRow = Pick<TaskRow, 'project_id' | 'state_key' | 'due_at' | 'completed_at'>;

// The open states the rollup query asks for. state_key is the `task_state`
// enum, so the filter may only name values the enum actually has: sending a
// legacy alias like "completed" makes Postgres reject the whole query with
// 22P02 and the rollup silently degrades to null on every turn. Derive the
// list from the generated enum and subtract the completed states, so a new
// enum value is counted as open until someone classifies it here rather than
// crashing the query. buildTaskRollups keeps COMPLETED_STATE_KEYS as the
// in-memory guard for rows that slip through on case or a stray completed_at.
const OPEN_TASK_STATE_KEYS = Constants.public.Enums.task_state.filter(
	(state) => !isCompletedByState(state)
);

function emptyTaskRollup(truncated: boolean): ProjectTaskRollup {
	return { open: 0, overdue: 0, in_progress: 0, blocked: 0, truncated };
}

function buildTaskRollups(params: {
	rows: TaskRollupRow[];
	projectIds: string[];
	nowMs: number;
	truncated: boolean;
}): Record<string, ProjectTaskRollup> {
	const rollups: Record<string, ProjectTaskRollup> = {};
	for (const projectId of params.projectIds) {
		rollups[projectId] = emptyTaskRollup(params.truncated);
	}
	for (const row of params.rows) {
		const rollup = rollups[row.project_id];
		if (!rollup) continue;
		const state = normalizeStateKey(row.state_key);
		if (row.completed_at || isCompletedByState(state)) continue;
		rollup.open += 1;
		if (state === 'in_progress') rollup.in_progress += 1;
		if (state === 'blocked') rollup.blocked += 1;
		const dueMs = parseTimestamp(row.due_at);
		if (dueMs !== null && dueMs < params.nowMs) rollup.overdue += 1;
	}
	return rollups;
}

/** A host supplies logging; clients and user identity remain per-call inputs. */
export type FastChatContextLoaderPorts = {
	logger: { warn(message: string, metadata?: Record<string, unknown>): void };
};

/** One table document row (`TABLE_DOCUMENT_SELECT`) as context data, or null. */
function toLoadedProjectTable(value: unknown): LoadedProjectTable | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const row = value as Record<string, unknown>;
	if (typeof row.id !== 'string' || !isTableTypeKey(row.type_key as string | null | undefined)) {
		return null;
	}
	const schema = normalizeTableSchema(row.table ?? null);
	const visible = schema.columns.filter((column) => column.hidden !== true);
	return {
		id: row.id,
		title: typeof row.title === 'string' && row.title.trim() ? row.title : 'Untitled table',
		description: typeof row.description === 'string' ? row.description : null,
		type_key: row.type_key as string,
		updated_at: typeof row.updated_at === 'string' ? row.updated_at : null,
		row_count: schema.row_count,
		column_count: visible.length,
		columns: visible.slice(0, PROJECT_TABLE_COLUMNS_CONTEXT_LIMIT).map((column) => column.name),
		schema
	};
}

/**
 * The focused-table prompt block. The context loader reads only the first rows, so the
 * stored row count is passed through for the header and the read-more hint.
 */
function summarizeFocusedTable(table: LoadedTable, rowCount: number): string {
	return summarizeTableForContext(table, {
		sampleRows: FOCUSED_TABLE_SAMPLE_ROWS,
		maxChars: FOCUSED_TABLE_SUMMARY_MAX_CHARS,
		totalRows: rowCount
	});
}

/**
 * Portable data loading and projection used by web admission and, later, workers.
 * The caller must supply the trusted acting user and a correctly scoped client.
 * Project RPC denial never falls back to ordinary table reads. This factory does
 * not grant access or make a service-role client safe for arbitrary user input.
 */
export function createFastChatContextLoader({ logger }: FastChatContextLoaderPorts) {
	function reportContextLoadError(
		onError: LoadContextParams['onError'],
		stage: string,
		error: unknown,
		metadata?: Record<string, unknown>
	): void {
		if (!onError) return;
		try {
			onError({ stage, error, metadata });
		} catch (callbackError) {
			logger.warn('FastChat context error callback failed', {
				stage,
				callbackError
			});
		}
	}

	/** The "You Are Here" reads report through the same callback as every other read. */
	function frameReporter(onError: LoadContextParams['onError']): FrameReport {
		return (stage, error, metadata) => reportContextLoadError(onError, stage, error, metadata);
	}

	/**
	 * One query for the open-task counts of every accessible project
	 * (turn-executor audit 2026-09-02, Finding 13 / F-02; widened from the eight
	 * bundled projects to all of them by AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08
	 * F115). The global RPC and its fallback load goals, milestones, and plans
	 * per project but no tasks, so a status question used to cost a
	 * get_workspace_overview round. Open tasks only, so the row cap covers a
	 * whole workspace; errors degrade to "no rollup" rather than failing the load.
	 */
	async function loadGlobalTaskRollups(
		supabase: SupabaseClient<Database>,
		projectIds: string[],
		onError?: LoadContextParams['onError']
	): Promise<Record<string, ProjectTaskRollup> | null> {
		if (projectIds.length === 0) return {};
		const { data, error } = await supabase
			.from('onto_tasks')
			.select('project_id, state_key, due_at, completed_at')
			.in('project_id', projectIds)
			.is('deleted_at', null)
			.is('archived_at', null)
			.is('completed_at', null)
			.in('state_key', OPEN_TASK_STATE_KEYS)
			.order('updated_at', { ascending: false })
			.limit(GLOBAL_TASK_ROLLUP_ROW_LIMIT);
		if (error) {
			logger.warn('Failed to load global task rollups', { error });
			reportContextLoadError(onError, 'query.global.task_rollups', error, {
				projectCount: projectIds.length
			});
			return null;
		}
		const rows = (data ?? []) as TaskRollupRow[];
		return buildTaskRollups({
			rows,
			projectIds,
			nowMs: Date.now(),
			truncated: rows.length >= GLOBAL_TASK_ROLLUP_ROW_LIMIT
		});
	}

	/**
	 * The user's Workspace id, created on first use (ensure_workspace_project
	 * resolves auth.uid(), so this needs the user-scoped client the web loader
	 * passes). Runs beside the global loads; a failure leaves the id null and
	 * the rest of the context unchanged.
	 */
	async function loadGlobalWorkspaceProjectId(
		supabase: SupabaseClient<Database>,
		onError?: LoadContextParams['onError']
	): Promise<string | null> {
		try {
			return await ensureWorkspaceProjectId(supabase as any);
		} catch (error) {
			reportContextLoadError(onError, 'rpc.ensure_workspace_project', error);
			return null;
		}
	}

	/**
	 * `id, parent_project_id, kind` for the global index (tasker 122). Organization
	 * only: any failure means an unlabeled index, never a failed load.
	 */
	async function loadGlobalProjectHierarchyRows(
		supabase: SupabaseClient<Database>,
		projectIds: string[],
		onError?: LoadContextParams['onError']
	): Promise<unknown[] | null> {
		if (projectIds.length === 0) return null;
		try {
			const { data, error } = await supabase
				.from('onto_projects')
				.select('id, parent_project_id, kind')
				.in('id', projectIds)
				.is('deleted_at', null);
			if (error) {
				reportContextLoadError(onError, 'query.global.project_hierarchy', error, {
					projectCount: projectIds.length
				});
				return null;
			}
			return Array.isArray(data) ? data : null;
		} catch (error) {
			reportContextLoadError(onError, 'query.global.project_hierarchy', error, {
				projectCount: projectIds.length
			});
			return null;
		}
	}

	async function attachGlobalTaskRollups(
		supabase: SupabaseClient<Database>,
		data: GlobalContextData,
		onError?: LoadContextParams['onError']
	): Promise<GlobalContextData> {
		const projectIds = Array.from(
			new Set([
				...data.project_index.map((entry) => entry.id),
				...data.projects.map((bundle) => bundle.project.id)
			])
		);
		if (projectIds.length === 0) return data;
		const rollups = await loadGlobalTaskRollups(supabase, projectIds, onError);
		if (!rollups) return data;
		return {
			...data,
			projects: data.projects.map((bundle) => ({
				...bundle,
				task_rollup: rollups[bundle.project.id] ?? null
			})),
			project_index: data.project_index.map((entry) => ({
				...entry,
				task_rollup: rollups[entry.id] ?? null
			}))
		};
	}

	function buildGlobalProjectBundles(params: {
		projects: LightProject[];
		goalsByProject: Record<string, LightGoal[]>;
		milestonesByProject: Record<string, LightMilestone[]>;
		plansByProject: Record<string, LightPlan[]>;
	}): GlobalContextProjectBundle[] {
		return params.projects.map((project) => ({
			project,
			goals: params.goalsByProject[project.id] ?? [],
			milestones: params.milestonesByProject[project.id] ?? [],
			plans: params.plansByProject[project.id] ?? []
		}));
	}

	function limitAndMapByProject<T extends { project_id: string }, U>(params: {
		rows: T[];
		projectIds: string[];
		limitRows: (rows: T[]) => T[];
		mapper: (row: T) => U;
	}): Record<string, U[]> {
		const grouped = new Map<string, T[]>();
		for (const row of params.rows) {
			const bucket = grouped.get(row.project_id);
			if (bucket) {
				bucket.push(row);
				continue;
			}
			grouped.set(row.project_id, [row]);
		}

		const result: Record<string, U[]> = {};
		for (const projectId of params.projectIds) {
			const bucket = grouped.get(projectId);
			if (!bucket || bucket.length === 0) continue;
			result[projectId] = params.limitRows(bucket).map(params.mapper);
		}
		return result;
	}

	function buildGlobalContextFromRpc(
		payload: FastChatContextRpcResponse,
		workspaceId: string | null = null
	): GlobalContextData {
		const allProjects = asArray<ProjectSelectRow>(payload.projects)
			.map((row) =>
				mapProject(row, {
					includeDocStructure: false
				})
			)
			.sort((a, b) => toTimestamp(b.updated_at) - toTimestamp(a.updated_at));
		// The Workspace keeps an index entry but is not a project: no bundle, no count.
		const realProjects = workspaceId
			? allProjects.filter((project) => project.id !== workspaceId)
			: allProjects;
		const lightProjects = realProjects.slice(0, GLOBAL_CONTEXT_PROJECT_LIMIT);
		const allProjectIds = allProjects.map((project) => project.id);

		if (allProjects.length === 0) {
			return {
				projects: [],
				project_index: [],
				project_intelligence:
					normalizeProjectIntelligenceFromPayload(payload.project_intelligence) ??
					buildProjectIntelligenceSnapshot({
						scope: 'global',
						source: 'load_fastchat_context',
						projects: [],
						goals: [],
						milestones: [],
						tasks: [],
						events: [],
						logs: []
					}),
				context_meta: buildGlobalContextMeta({
					source: 'rpc',
					projectCount: 0,
					activeProjectCount: 0,
					projectsReturned: 0
				})
			};
		}

		const projectIds = lightProjects.map((project) => project.id);
		const nowMs = Date.now();
		const goals = asArray<GoalRow & { project_id?: string }>(payload.goals).filter(
			(row): row is GoalRow & { project_id: string } =>
				typeof row.project_id === 'string' && allProjectIds.includes(row.project_id)
		);
		const milestones = asArray<MilestoneRow & { project_id?: string }>(
			payload.milestones
		).filter(
			(row): row is MilestoneRow & { project_id: string } =>
				typeof row.project_id === 'string' && allProjectIds.includes(row.project_id)
		);
		const plans = asArray<PlanRow & { project_id?: string }>(payload.plans).filter(
			(row): row is PlanRow & { project_id: string } =>
				typeof row.project_id === 'string' && allProjectIds.includes(row.project_id)
		);
		const tasks = asArray<TaskRow & { project_id?: string }>(payload.tasks).filter(
			(row): row is TaskRow & { project_id: string } =>
				typeof row.project_id === 'string' && allProjectIds.includes(row.project_id)
		);
		const events = asArray<EventRow & { project_id?: string }>(payload.events).filter(
			(row): row is EventRow & { project_id: string } =>
				typeof row.project_id === 'string' && allProjectIds.includes(row.project_id)
		);
		// payload.project_logs is deliberately not read (F115): recent changes come
		// from project_intelligence, and this branch only runs when it is present.

		const goalsByProject = limitAndMapByProject({
			rows: goals,
			projectIds,
			limitRows: (rows) => limitGlobalGoalsForContext(rows, nowMs),
			mapper: mapGoal
		});
		const milestonesByProject = limitAndMapByProject({
			rows: milestones,
			projectIds,
			limitRows: (rows) => limitGlobalMilestonesForContext(rows, nowMs),
			mapper: mapMilestone
		});
		const plansByProject = limitAndMapByProject({
			rows: plans,
			projectIds,
			limitRows: (rows) => limitGlobalPlansForContext(rows),
			mapper: mapPlan
		});
		return {
			projects: buildGlobalProjectBundles({
				projects: lightProjects,
				goalsByProject,
				milestonesByProject,
				plansByProject
			}),
			project_index: buildGlobalProjectIndex(allProjects),
			project_intelligence:
				normalizeProjectIntelligenceFromPayload(payload.project_intelligence) ??
				buildProjectIntelligenceSnapshot({
					scope: 'global',
					source: 'load_fastchat_context',
					projects: allProjects,
					goals,
					milestones,
					tasks,
					events,
					logs: []
				}),
			context_meta: buildGlobalContextMeta({
				source: 'rpc',
				projectCount: realProjects.length,
				activeProjectCount: countNonPausedProjects(realProjects),
				projectsReturned: lightProjects.length
			})
		};
	}

	function buildProjectContextFromRpc(
		payload: FastChatContextRpcResponse,
		eventWindow: FastChatEventWindow
	): ProjectContextData | null {
		const projectRow = payload.project;
		if (!projectRow) return null;

		return buildProjectContextData({
			source: 'rpc',
			projectRow,
			goals: asArray<GoalRow>(payload.goals),
			milestones: asArray<MilestoneRow>(payload.milestones),
			plans: asArray<PlanRow>(payload.plans),
			tasks: asArray<TaskRow>(payload.tasks),
			documents: asArray<ContextDocumentRow>(payload.documents),
			events: asArray<EventRow>(payload.events),
			members: asArray<ProjectMemberRow>(payload.members),
			projectLogs: asArray<ProjectLogRow>(payload.project_logs),
			eventWindow,
			entityCounts: payload.entity_counts,
			projectIntelligence: normalizeProjectIntelligenceFromPayload(
				payload.project_intelligence
			)
		});
	}

	function buildEntityContextFromRpc(params: {
		payload: FastChatContextRpcResponse;
		projectContext: ProjectContextData;
		focusType: ProjectFocus['focusType'];
		focusEntityId: string;
	}): { data: EntityContextData; focusEntityName?: string | null } {
		const { payload, projectContext, focusType, focusEntityId } = params;
		const rawFocus =
			payload.focus_entity_full && typeof payload.focus_entity_full === 'object'
				? (payload.focus_entity_full as Record<string, unknown>)
				: null;
		const focusEntityFull = sanitizeFocusEntity(focusType, rawFocus);
		const focusEntityName = resolveEntityName(focusEntityFull);
		const linked_entities =
			payload.linked_entities && typeof payload.linked_entities === 'object'
				? (payload.linked_entities as Record<string, Array<Record<string, unknown>>>)
				: {};
		const linked_edges = asArray<LinkedEdge>(payload.linked_edges);

		return {
			data: {
				...projectContext,
				focus_entity_type: focusType,
				focus_entity_id: focusEntityId,
				focus_entity_full: focusEntityFull ?? {},
				linked_entities,
				linked_edges
			},
			focusEntityName
		};
	}

	async function loadFastChatContextViaRpc(
		params: LoadContextParams
	): Promise<FastChatContextRpcLoadResult> {
		const { supabase, userId, contextType, entityId, projectFocus } = params;
		const rpcContextType = resolveRpcContextType({ contextType, projectFocus });
		if (!rpcContextType) return { payload: null, fallbackSource: null };

		const projectId = resolveEffectiveProjectId({ contextType, entityId, projectFocus });
		if (rpcContextType === 'project' && !projectId) {
			return { payload: null, fallbackSource: 'rpc_null_fallback' };
		}

		const focusType =
			projectFocus?.focusType && projectFocus.focusType !== 'project-wide'
				? projectFocus.focusType
				: null;
		const rawFocusEntityId = focusType ? (projectFocus?.focusEntityId ?? null) : null;
		const focusEntityId = isUuid(rawFocusEntityId) ? rawFocusEntityId : null;
		if (focusType && rawFocusEntityId && !focusEntityId) {
			reportContextLoadError(
				params.onError,
				'rpc.load_fastchat_context.invalid_focus_entity_id',
				new Error('Invalid focus entity id'),
				{ contextType, projectId, focusType, focusEntityId: rawFocusEntityId }
			);
		}

		const { data, error } = await supabase.rpc(FASTCHAT_CONTEXT_RPC, {
			p_context_type: rpcContextType,
			p_user_id: userId,
			p_project_id: projectId ?? undefined,
			p_focus_type: (focusEntityId ? focusType : null) ?? undefined,
			p_focus_entity_id: focusEntityId ?? undefined
		});

		if (error) {
			logger.warn('FastChat context RPC failed', {
				error,
				contextType,
				projectId,
				focusType
			});
			reportContextLoadError(params.onError, 'rpc.load_fastchat_context', error, {
				contextType,
				projectId,
				focusType,
				focusEntityId
			});
			return { payload: null, fallbackSource: 'rpc_error_fallback' };
		}

		if (!data || typeof data !== 'object') {
			reportContextLoadError(
				params.onError,
				'rpc.load_fastchat_context.empty_payload',
				new Error('FastChat context RPC returned no usable payload'),
				{ contextType, projectId, focusType, focusEntityId }
			);
			return { payload: null, fallbackSource: 'rpc_null_fallback' };
		}

		return { payload: data as FastChatContextRpcResponse, fallbackSource: null };
	}

	async function loadProjectStartHereDocument(
		supabase: SupabaseClient<Database>,
		projectId: string,
		onError?: LoadContextParams['onError']
	): Promise<ProjectStartHereDocument | null> {
		const { data: candidates, error: candidateError } = await supabase
			.from('onto_documents')
			.select('id, title, props, created_at, updated_at')
			.eq('project_id', projectId)
			.eq('type_key', START_HERE_DOCUMENT_TYPE_KEY)
			.is('deleted_at', null)
			.is('archived_at', null)
			.order('updated_at', { ascending: false })
			.limit(START_HERE_CANDIDATE_FETCH_LIMIT);

		if (candidateError) {
			logger.warn('Failed to load project Start Here candidates', {
				error: candidateError,
				projectId
			});
			reportContextLoadError(onError, 'query.project.start_here_candidates', candidateError, {
				projectId
			});
			return null;
		}

		const selected = pickStartHereDocument(
			(candidates ?? []) as ProjectStartHereDocumentCandidateRow[]
		);
		if (!selected?.id) return null;

		const { data: documentRow, error: documentError } = await supabase
			.from('onto_documents')
			.select('id, title, content, created_at, updated_at')
			.eq('id', selected.id)
			.eq('project_id', projectId)
			.eq('type_key', START_HERE_DOCUMENT_TYPE_KEY)
			.is('deleted_at', null)
			.is('archived_at', null)
			.maybeSingle();

		if (documentError) {
			logger.warn('Failed to load selected project Start Here document body', {
				error: documentError,
				projectId,
				documentId: selected.id
			});
			reportContextLoadError(onError, 'query.project.start_here_body', documentError, {
				projectId,
				documentId: selected.id
			});
			return null;
		}

		return documentRow
			? mapStartHereDocument(documentRow as ProjectStartHereDocumentRow)
			: null;
	}

	// Until the hierarchy migration (20260930130000) is applied the family RPC does
	// not exist; say so once per process instead of on every project turn.
	let projectFamilyRpcMissingReported = false;

	/**
	 * Project hierarchy, phase 1: the parent with its "Shared with sub-projects"
	 * shelf, and the sub-projects, as `onto_project_family_v1` returns them —
	 * already filtered to what this user can open. A signed-in client resolves
	 * its own actor. A service client (the worker's workflow preparation) is
	 * refused without one, so only then is the actor resolved and the call
	 * repeated. Fails open: any error means no family, never a failed load.
	 */
	async function loadProjectFamily(
		supabase: SupabaseClient<Database>,
		projectId: string,
		userId: string,
		onError?: LoadContextParams['onError']
	): Promise<ProjectFamilyV1 | null> {
		const call = (actorId: string | null) =>
			supabase.rpc('onto_project_family_v1', {
				p_project_id: projectId,
				...(actorId ? { p_actor_id: actorId } : {})
			});
		try {
			let result = await call(null);
			if (result.error?.code === '42501') {
				result = await call(await ensureActorId(supabase as any, userId));
			}
			if (result.error) {
				if (result.error.code === 'PGRST202') {
					if (!projectFamilyRpcMissingReported) {
						projectFamilyRpcMissingReported = true;
						logger.warn(
							'Project family RPC is not deployed; chat skips the hierarchy',
							{
								projectId
							}
						);
					}
					return null;
				}
				reportContextLoadError(onError, 'rpc.project_family', result.error, { projectId });
				return null;
			}
			const family = parseProjectFamilyV1(result.data);
			return family && (family.parent || family.children.length > 0) ? family : null;
		} catch (error) {
			reportContextLoadError(onError, 'rpc.project_family', error, { projectId });
			return null;
		}
	}

	/**
	 * Every project the person can open, with their role on each. One actor lookup
	 * and the same summaries call Workspace chat and the project list use, so the
	 * visibility rule cannot drift. Fails open: null means the prompt says nothing
	 * about roles or other projects, never a failed load.
	 */
	async function loadViewerProjects(
		supabase: SupabaseClient<Database>,
		userId: string,
		onError?: LoadContextParams['onError'],
		/** An actor lookup already under way, so a caller that also needs the id shares it. */
		actorIdPromise?: Promise<string>
	): Promise<{ actorId: string; projects: ViewerProjectRef[] } | null> {
		try {
			const actorId = await (actorIdPromise ?? ensureActorId(supabase as any, userId));
			const summaries = await fetchProjectSummaries(supabase as any, actorId);
			const projects = summaries
				// The Workspace is the person's own loose shelf, never an "other project".
				.filter((row) => row.kind !== 'workspace' && typeof row.id === 'string')
				.sort(
					(a, b) =>
						(Date.parse(String(b.updated_at ?? '')) || 0) -
						(Date.parse(String(a.updated_at ?? '')) || 0)
				)
				.map((row) => ({
					id: row.id,
					name: normalizeOptionalText(row.name) ?? 'Untitled project',
					state_key: normalizeOptionalText(row.state_key as string | null),
					shared_with_me: row.is_shared === true,
					my_role: row.access_role ?? null,
					my_access: row.access_level ?? null
				}));
			return { actorId, projects };
		} catch (error) {
			reportContextLoadError(onError, 'query.viewer_projects', error, { userId });
			return null;
		}
	}

	/**
	 * Who the chat is working for in this project, and the person's other projects
	 * by name. The member row wins for the role (it is this project's own record);
	 * the summaries row covers an owner with no member row.
	 */
	function withProjectViewerScope<T extends ProjectContextData>(
		data: T,
		viewer: { actorId: string; projects: ViewerProjectRef[] } | null
	): T {
		if (!viewer) return data;
		const projectId = data.project.id;
		const member = data.members.find((entry) => entry.actor_id === viewer.actorId) ?? null;
		const own = viewer.projects.find((entry) => entry.id === projectId) ?? null;
		const roleKey = member?.role_key ?? own?.my_role ?? null;
		const family = data.project_family ?? null;
		const familyIds = new Set<string>(
			[family?.parent?.id, ...(family?.children ?? []).map((child) => child.id)].filter(
				(id): id is string => typeof id === 'string'
			)
		);
		// The parent and sub-projects already render in Project Hierarchy.
		const others = viewer.projects.filter(
			(entry) => entry.id !== projectId && !familyIds.has(entry.id)
		);
		return {
			...data,
			viewer: {
				actor_id: viewer.actorId,
				role_key: roleKey,
				access: member?.access ?? own?.my_access ?? null,
				is_owner: roleKey === 'owner' || (own ? !own.shared_with_me : false)
			},
			other_projects:
				others.length > 0
					? {
							total: others.length,
							items: others.slice(0, OTHER_PROJECTS_CONTEXT_LIMIT)
						}
					: null
		};
	}

	/** Projects in the index that someone else owns, so Everything chat can say so. */
	function sharedProjectRefs(
		viewer: { actorId: string; projects: ViewerProjectRef[] } | null
	): ViewerProjectRef[] | null {
		if (!viewer) return null;
		return viewer.projects.filter((entry) => entry.shared_with_me);
	}

	function mapCalendarViewEvent(row: Record<string, unknown>): CalendarViewEvent | null {
		const id =
			normalizeOptionalText(row.event_id as string | null) ??
			normalizeOptionalText(row.calendar_item_id as string | null) ??
			normalizeOptionalText(row.id as string | null);
		const startAt = normalizeOptionalText(row.start_at as string | null);
		if (!id || !startAt) return null;
		return {
			id,
			title: normalizeOptionalText(row.title as string | null) ?? 'Untitled event',
			start_at: startAt,
			end_at: normalizeOptionalText(row.end_at as string | null),
			all_day: row.all_day === true,
			project_id: normalizeOptionalText(row.project_id as string | null),
			state_key: normalizeOptionalText(row.state_key as string | null)
		};
	}

	/**
	 * A calendar chat's opening view. Events come from `list_calendar_items`, the
	 * same call the Today and Calendar pages use, so the chat sees what the page
	 * shows (BuildOS events across every project the person can open). The event
	 * the chat was opened from is read by id, so it reaches the model as a record
	 * and not as words in the first message. Fails open on every read.
	 */
	async function loadCalendarView(
		supabase: SupabaseClient<Database>,
		openedEntityId: string | null,
		onError?: LoadContextParams['onError']
	): Promise<{ view: CalendarViewContext | null; frame: YouAreHereFrame | null }> {
		const now = Date.now();
		const windowStart = new Date(now - CALENDAR_VIEW_PAST_HOURS * 60 * 60 * 1000).toISOString();
		const windowEnd = new Date(now + CALENDAR_VIEW_FUTURE_DAYS * DAY_IN_MS).toISOString();
		const openedId = isUuid(openedEntityId) ? openedEntityId : null;
		// A real promise (a query builder sends its request each time it is awaited), so the
		// frame below can chain off this one read.
		const openedPromise: Promise<{ data: unknown; error: unknown }> = openedId
			? Promise.resolve(
					supabase
						.from('onto_events')
						.select(
							'id, title, start_at, end_at, all_day, project_id, state_key, location, description, owner_entity_type, owner_entity_id'
						)
						.eq('id', openedId)
						.is('deleted_at', null)
						.maybeSingle()
				)
			: Promise.resolve({ data: null, error: null });
		// Where the opened event sits (its project and the task it was made for). The path lookup
		// runs beside the two reads below; the task's own line is one read chained off the event.
		const framePromise: Promise<YouAreHereFrame | null> = openedId
			? loadEventFrame({
					supabase,
					eventId: openedId,
					opened: openedPromise,
					report: frameReporter(onError)
				})
			: Promise.resolve(null);
		const [itemsRes, openedRes, frame] = await Promise.all([
			supabase.rpc('list_calendar_items', {
				p_start: windowStart,
				p_end: windowEnd,
				p_include_events: true,
				p_include_task_range: false,
				p_include_task_start: false,
				p_include_task_due: false,
				// One past the cap, to know whether more exist.
				p_limit: CALENDAR_VIEW_EVENT_LIMIT + 1
			}),
			openedPromise,
			framePromise
		]);
		if (itemsRes.error) {
			reportContextLoadError(onError, 'rpc.calendar_view.items', itemsRes.error, {});
		}
		if (openedRes.error) {
			reportContextLoadError(onError, 'query.calendar_view.opened_event', openedRes.error, {
				eventId: openedId
			});
		}
		const rows = Array.isArray(itemsRes.data)
			? (itemsRes.data as Array<Record<string, unknown>>)
			: [];
		const events = rows
			.map(mapCalendarViewEvent)
			.filter((event): event is CalendarViewEvent => event !== null)
			.sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
		const openedRow = openedRes.data as Record<string, unknown> | null;
		const openedBase = openedRow
			? mapCalendarViewEvent(openedRow)
			: // An id that is not an event row (a calendar item id): take it from the list.
				(events.find((event) => event.id === openedId) ?? null);
		const description = normalizeOptionalText(openedRow?.description as string | null);
		const opened = openedBase
			? {
					...openedBase,
					location: normalizeOptionalText(openedRow?.location as string | null),
					description: description
						? description.slice(0, CALENDAR_VIEW_DESCRIPTION_MAX_CHARS)
						: null
				}
			: null;
		if (itemsRes.error && !opened) return { view: null, frame: null };
		return {
			view: {
				window_start: windowStart,
				window_end: windowEnd,
				events: events.slice(0, CALENDAR_VIEW_EVENT_LIMIT),
				truncated: events.length > CALENDAR_VIEW_EVENT_LIMIT,
				opened_event: opened
			},
			// Only beside the event it describes.
			frame: opened ? frame : null
		};
	}

	/**
	 * START HERE, the project family (hierarchy phase 1), and, for a user with an
	 * active steward on this project, the steward packet (project stewards beta).
	 * All load only after the project RPC (or the fallback loader) has authorized
	 * and returned the project, and they run side by side: a user without a
	 * steward or a family pays small reads that finish inside the START HERE
	 * round trips.
	 */
	async function attachProjectStartHere<T extends ProjectContextData | EntityContextData | null>(
		supabase: SupabaseClient<Database>,
		data: T,
		userId: string,
		onError?: LoadContextParams['onError']
	): Promise<T> {
		if (!data?.project?.id) return data;
		const projectId = data.project.id;
		const [startHere, steward, family, tables] = await Promise.all([
			loadProjectStartHereDocument(supabase, projectId, onError),
			loadProjectStewardPacket({
				supabase,
				userId,
				projectId,
				onError: (stage, error) =>
					reportContextLoadError(onError, stage, error, { projectId })
			}).catch((error: unknown) => {
				reportContextLoadError(onError, 'query.steward', error, { projectId });
				return null;
			}),
			loadProjectFamily(supabase, projectId, userId, onError),
			loadProjectTableDocuments(supabase, projectId, onError)
		]);
		const projectTables = tables?.map(({ schema: _schema, ...summary }) => summary) ?? [];
		if (!startHere && !steward && !family && projectTables.length === 0) {
			return data;
		}
		return {
			...data,
			...(startHere ? { start_here: startHere } : {}),
			...(steward ? { steward } : {}),
			...(family ? { project_family: family } : {}),
			...(projectTables.length > 0 ? { project_tables: projectTables } : {})
		} as T;
	}

	/**
	 * The focused table, when the focus is a table document (structured
	 * type_key on the already-loaded focus row, never the message text): its
	 * schema and first rows, loaded in parallel. Any other focus costs no query.
	 * Runs beside attachProjectStartHere, because the RPC path builds the focus
	 * entity after the project context. Fail-open: null keeps the plain preview.
	 */
	async function loadFocusedTableContext(
		supabase: SupabaseClient<Database>,
		focus: Record<string, unknown> | null | undefined,
		focusType: string | null | undefined,
		focusEntityId: string | null | undefined,
		onError?: LoadContextParams['onError']
	): Promise<FocusedTableLoad | null> {
		if (focusType !== 'document' || !focus) return null;
		if (!isTableTypeKey(focus.type_key as string | null | undefined)) return null;
		const tableId =
			typeof focus.id === 'string' && isUuid(focus.id)
				? focus.id
				: isUuid(focusEntityId)
					? focusEntityId
					: null;
		if (!tableId) return null;
		const [table, rows] = await Promise.all([
			loadTableDocumentById(supabase, tableId, onError),
			loadFocusedTableRows(supabase, tableId, onError)
		]);
		return table && rows ? { table, rows } : null;
	}

	function applyFocusedTableContext<T extends ProjectContextData | EntityContextData | null>(
		data: T,
		focused: FocusedTableLoad | null
	): T {
		if (!focused || !data || !('focus_entity_full' in data) || !data.focus_entity_full) {
			return data;
		}
		return {
			...data,
			focus_entity_full: withFocusedTableSummary(
				data.focus_entity_full,
				focused.table,
				focused.rows
			)
		} as T;
	}

	async function loadTableDocumentById(
		supabase: SupabaseClient<Database>,
		tableId: string,
		onError?: LoadContextParams['onError']
	): Promise<LoadedProjectTable | null> {
		try {
			const { data, error } = await (supabase as any)
				.from('onto_documents')
				.select(TABLE_DOCUMENT_SELECT)
				.eq('id', tableId)
				.is('deleted_at', null)
				.maybeSingle();
			if (error) {
				reportContextLoadError(onError, 'query.project.focus_table', error, { tableId });
				return null;
			}
			return toLoadedProjectTable(data);
		} catch (error) {
			reportContextLoadError(onError, 'query.project.focus_table', error, { tableId });
			return null;
		}
	}

	/**
	 * Every live table document in the project with its column schema (one small
	 * query reading only `props->table`). Fail-open: a failure drops the table
	 * lines from the Knowledge Map, nothing else.
	 */
	async function loadProjectTableDocuments(
		supabase: SupabaseClient<Database>,
		projectId: string,
		onError?: LoadContextParams['onError']
	): Promise<LoadedProjectTable[] | null> {
		try {
			const { data, error } = await (supabase as any)
				.from('onto_documents')
				.select(TABLE_DOCUMENT_SELECT)
				.eq('project_id', projectId)
				.like('type_key', 'document.table%')
				.is('deleted_at', null)
				.is('archived_at', null)
				.order('updated_at', { ascending: false })
				.limit(PROJECT_TABLES_CONTEXT_LIMIT);
			if (error) {
				reportContextLoadError(onError, 'query.project.tables', error, { projectId });
				return null;
			}
			if (!Array.isArray(data)) return null;
			return data
				.map((row: unknown) => toLoadedProjectTable(row))
				.filter((table): table is LoadedProjectTable => table !== null);
		} catch (error) {
			reportContextLoadError(onError, 'query.project.tables', error, { projectId });
			return null;
		}
	}

	/** The focused table's first rows in display order (never the whole table). */
	async function loadFocusedTableRows(
		supabase: SupabaseClient<Database>,
		documentId: string,
		onError?: LoadContextParams['onError']
	): Promise<TableRow[] | null> {
		try {
			// onto_document_rows is newer than the generated types (migration
			// 20261004230000); the query is typed loosely until `pnpm gen:all`.
			const { data, error } = await (supabase as any)
				.from('onto_document_rows')
				.select(TABLE_ROW_SELECT)
				.eq('document_id', documentId)
				.is('deleted_at', null)
				.order('position', { ascending: true })
				.order('row_number', { ascending: true })
				.limit(FOCUSED_TABLE_SAMPLE_ROWS);
			if (error) {
				reportContextLoadError(onError, 'query.project.focus_table_rows', error, {
					documentId
				});
				return null;
			}
			return Array.isArray(data) ? (data as TableRow[]) : null;
		} catch (error) {
			reportContextLoadError(onError, 'query.project.focus_table_rows', error, {
				documentId
			});
			return null;
		}
	}

	/**
	 * A focused table replaces the 16K markdown preview (its body is a generated
	 * projection of the rows) with the schema + row count + first rows, ≤3K chars.
	 */
	function withFocusedTableSummary(
		focus: Record<string, unknown>,
		table: LoadedProjectTable,
		rows: TableRow[]
	): Record<string, unknown> {
		const {
			content_preview: _preview,
			content_length: _length,
			content_truncated: _truncated,
			...rest
		} = focus;
		const summary = summarizeFocusedTable(
			{
				document: {
					id: table.id,
					project_id: typeof focus.project_id === 'string' ? focus.project_id : '',
					title: table.title,
					description: table.description,
					type_key: table.type_key,
					state_key: typeof focus.state_key === 'string' ? focus.state_key : null,
					updated_at: table.updated_at ?? ''
				},
				schema: table.schema,
				rows
			},
			table.row_count
		);
		return {
			...rest,
			table_summary: summary,
			table_row_count: table.row_count,
			table_rows_shown: Math.min(rows.length, table.row_count),
			table_columns: table.columns
		};
	}

	async function loadGlobalContextData(
		supabase: SupabaseClient<Database>,
		userId: string,
		onError?: LoadContextParams['onError'],
		ensuredWorkspaceId: string | null = null
	): Promise<GlobalContextData> {
		let projectSummaries: Array<{
			id: string;
			kind?: string | null;
			name: string;
			state_key: LightProject['state_key'];
			description: string | null;
			start_at?: string | null;
			end_at?: string | null;
			next_step_short: string | null;
			updated_at: string;
		}> | null = null;

		try {
			const actorId = await ensureActorId(supabase as any, userId);
			projectSummaries = await fetchProjectSummaries(supabase as any, actorId);
		} catch (error) {
			logger.warn('Failed to load global project summaries', { error });
			reportContextLoadError(onError, 'query.global.projects', error, { userId });
			return markGlobalWorkspace(
				{
					projects: [],
					project_index: [],
					project_intelligence: buildProjectIntelligenceSnapshot({
						scope: 'global',
						source: 'fallback',
						projects: [],
						goals: [],
						milestones: [],
						tasks: [],
						events: [],
						logs: []
					}),
					context_meta: buildGlobalContextMeta({
						source: 'fallback',
						projectCount: 0,
						activeProjectCount: 0,
						projectsReturned: 0
					})
				},
				ensuredWorkspaceId
			);
		}

		const sortedProjectSummaries = [...(projectSummaries ?? [])].sort((a, b) => {
			const aTs = a.updated_at ? Date.parse(a.updated_at) : Number.NEGATIVE_INFINITY;
			const bTs = b.updated_at ? Date.parse(b.updated_at) : Number.NEGATIVE_INFINITY;
			return bTs - aTs;
		});
		const workspaceId =
			ensuredWorkspaceId ??
			sortedProjectSummaries.find((project) => project.kind === 'workspace')?.id ??
			null;
		const summaryProjectIds = sortedProjectSummaries.map((project) => project.id);
		const projectDatesById = new Map<
			string,
			{ start_at: string | null; end_at: string | null }
		>();
		// Tasker 122: the same read carries parent_project_id for the index labels.
		let hierarchyRows: unknown[] | undefined;
		if (summaryProjectIds.length > 0) {
			const { data: dateRows, error: dateError } = await supabase
				.from('onto_projects')
				.select('id, start_at, end_at, parent_project_id')
				.in('id', summaryProjectIds)
				.is('deleted_at', null);
			if (dateError) {
				logger.warn('Failed to load global project dates', { error: dateError });
				reportContextLoadError(onError, 'query.global.project_dates', dateError, {
					projectCount: summaryProjectIds.length
				});
			} else {
				hierarchyRows = dateRows ?? [];
				for (const row of dateRows ?? []) {
					projectDatesById.set(row.id, {
						start_at: row.start_at ?? null,
						end_at: row.end_at ?? null
					});
				}
			}
		}

		const allProjects = sortedProjectSummaries.map((row) => {
			const directDates = projectDatesById.get(row.id);
			return {
				id: row.id,
				name: row.name,
				state_key: row.state_key as LightProject['state_key'],
				description: truncateText(row.description, PROJECT_DESCRIPTION_MAX_CHARS),
				start_at: directDates?.start_at ?? row.start_at ?? null,
				end_at: directDates?.end_at ?? row.end_at ?? null,
				next_step_short: normalizeOptionalText(row.next_step_short) ?? null,
				updated_at: row.updated_at
			};
		});
		// The Workspace keeps an index entry but is not a project: no bundle, no count.
		const realProjects = workspaceId
			? allProjects.filter((project) => project.id !== workspaceId)
			: allProjects;
		const lightProjects = realProjects.slice(0, GLOBAL_CONTEXT_PROJECT_LIMIT);
		const projectIds = lightProjects.map((project) => project.id);
		const allProjectIds = allProjects.map((project) => project.id);
		const nowMs = Date.now();

		if (allProjectIds.length === 0) {
			return markGlobalWorkspace(
				{
					projects: [],
					project_index: [],
					project_intelligence: buildProjectIntelligenceSnapshot({
						scope: 'global',
						source: 'fallback',
						projects: [],
						goals: [],
						milestones: [],
						tasks: [],
						events: [],
						logs: []
					}),
					context_meta: buildGlobalContextMeta({
						source: 'fallback',
						projectCount: realProjects.length,
						activeProjectCount: countNonPausedProjects(realProjects),
						projectsReturned: 0
					})
				},
				workspaceId
			);
		}

		const upcomingCutoffIso = new Date(
			nowMs + PROJECT_INTELLIGENCE_UPCOMING_DAYS * DAY_IN_MS
		).toISOString();

		// onto_project_logs is no longer queried here (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08
		// F115): its rows (with before/after JSONB) fed only the bundle
		// recent_activity that never rendered once intelligence existed. The
		// fallback snapshot therefore carries no recent changes.
		const [goalsRes, milestonesRes, plansRes, tasksRes, eventsRes] = await Promise.all([
			supabase
				.from('onto_goals')
				.select(
					'id, project_id, name, description, state_key, target_date, completed_at, updated_at'
				)
				.in('project_id', projectIds)
				.is('deleted_at', null)
				.is('archived_at', null)
				.order('updated_at', { ascending: false })
				.limit(GLOBAL_CONTEXT_ENTITY_FETCH_LIMIT),
			supabase
				.from('onto_milestones')
				.select(
					'id, project_id, title, description, state_key, due_at, completed_at, updated_at'
				)
				.in('project_id', projectIds)
				.is('deleted_at', null)
				.is('archived_at', null)
				.order('updated_at', { ascending: false })
				.limit(GLOBAL_CONTEXT_ENTITY_FETCH_LIMIT),
			supabase
				.from('onto_plans')
				.select('id, project_id, name, description, state_key, updated_at')
				.in('project_id', projectIds)
				.is('deleted_at', null)
				.is('archived_at', null)
				.order('updated_at', { ascending: false })
				.limit(GLOBAL_CONTEXT_ENTITY_FETCH_LIMIT),
			supabase
				.from('onto_tasks')
				.select(
					'id, project_id, title, description, state_key, priority, start_at, due_at, completed_at, updated_at'
				)
				.in('project_id', projectIds)
				.is('deleted_at', null)
				.is('archived_at', null)
				.or(`due_at.not.is.null,start_at.lte.${upcomingCutoffIso}`)
				.order('updated_at', { ascending: false })
				.limit(500),
			supabase
				.from('onto_events')
				.select(
					'id, project_id, title, description, state_key, start_at, end_at, all_day, location, updated_at'
				)
				.in('project_id', projectIds)
				.is('deleted_at', null)
				.gte('start_at', new Date(nowMs).toISOString())
				.lte('start_at', upcomingCutoffIso)
				.order('start_at', { ascending: true })
				.limit(200)
		]);

		if (goalsRes.error) {
			logger.warn('Failed to load global goals', { error: goalsRes.error });
			reportContextLoadError(onError, 'query.global.goals', goalsRes.error, {
				projectCount: projectIds.length
			});
		}
		if (milestonesRes.error)
			logger.warn('Failed to load global milestones', { error: milestonesRes.error });
		if (milestonesRes.error) {
			reportContextLoadError(onError, 'query.global.milestones', milestonesRes.error, {
				projectCount: projectIds.length
			});
		}
		if (plansRes.error) {
			logger.warn('Failed to load global plans', { error: plansRes.error });
			reportContextLoadError(onError, 'query.global.plans', plansRes.error, {
				projectCount: projectIds.length
			});
		}
		if (tasksRes.error) {
			logger.warn('Failed to load global task signals', { error: tasksRes.error });
			reportContextLoadError(onError, 'query.global.tasks', tasksRes.error, {
				projectCount: projectIds.length
			});
		}
		if (eventsRes.error) {
			logger.warn('Failed to load global event signals', { error: eventsRes.error });
			reportContextLoadError(onError, 'query.global.events', eventsRes.error, {
				projectCount: projectIds.length
			});
		}

		const goalRows = (goalsRes.data ?? []) as Array<GoalRow & { project_id: string }>;
		const milestoneRows = (milestonesRes.data ?? []) as Array<
			MilestoneRow & { project_id: string }
		>;
		const planRows = (plansRes.data ?? []) as Array<PlanRow & { project_id: string }>;
		const taskRows = (tasksRes.data ?? []) as Array<TaskRow & { project_id: string }>;
		const eventRows = (eventsRes.data ?? []) as Array<EventRow & { project_id: string }>;

		const goalsByProject = limitAndMapByProject({
			rows: goalRows,
			projectIds,
			limitRows: (rows) => limitGlobalGoalsForContext(rows, nowMs),
			mapper: mapGoal
		});
		const milestonesByProject = limitAndMapByProject({
			rows: milestoneRows,
			projectIds,
			limitRows: (rows) => limitGlobalMilestonesForContext(rows, nowMs),
			mapper: mapMilestone
		});
		const plansByProject = limitAndMapByProject({
			rows: planRows,
			projectIds,
			limitRows: (rows) => limitGlobalPlansForContext(rows),
			mapper: mapPlan
		});
		return markGlobalWorkspace(
			{
				projects: buildGlobalProjectBundles({
					projects: lightProjects,
					goalsByProject,
					milestonesByProject,
					plansByProject
				}),
				project_index: buildGlobalProjectIndex(allProjects, hierarchyRows),
				project_intelligence: buildProjectIntelligenceSnapshot({
					scope: 'global',
					source: 'fallback',
					projects: allProjects,
					goals: goalRows,
					milestones: milestoneRows,
					tasks: taskRows,
					events: eventRows,
					logs: []
				}),
				context_meta: buildGlobalContextMeta({
					source: 'fallback',
					projectCount: realProjects.length,
					activeProjectCount: countNonPausedProjects(realProjects),
					projectsReturned: lightProjects.length
				})
			},
			workspaceId
		);
	}

	async function loadDailyBriefContextData(params: {
		supabase: SupabaseClient<Database>;
		userId: string;
		briefId: string;
		onError?: LoadContextParams['onError'];
	}): Promise<DailyBriefContextData | null> {
		const { supabase, userId, briefId, onError } = params;

		const { data: briefRow, error: briefError } = await supabase
			.from('ontology_daily_briefs')
			.select(
				'id, brief_date, executive_summary, priority_actions, generation_status, llm_analysis, metadata'
			)
			.eq('id', briefId)
			.eq('user_id', userId)
			.maybeSingle();

		if (briefError || !briefRow) {
			if (briefError) {
				logger.warn('Failed to load daily brief context', { error: briefError, briefId });
				reportContextLoadError(onError, 'query.daily_brief.root', briefError, {
					userId,
					briefId
				});
			}
			return null;
		}

		const [projectBriefsRes, entitiesRes] = await Promise.all([
			supabase
				.from('ontology_project_briefs')
				.select(
					'id, project_id, brief_content, metadata, created_at, project:onto_projects(name)'
				)
				.eq('daily_brief_id', briefId)
				.order('created_at', { ascending: true }),
			supabase
				.from('ontology_brief_entities')
				.select(
					'id, entity_kind, entity_id, project_id, role, created_at, project:onto_projects(name)'
				)
				.eq('daily_brief_id', briefId)
				.order('created_at', { ascending: true })
		]);

		if (projectBriefsRes.error) {
			logger.warn('Failed to load daily brief project briefs', {
				error: projectBriefsRes.error,
				briefId
			});
			reportContextLoadError(
				onError,
				'query.daily_brief.project_briefs',
				projectBriefsRes.error,
				{
					briefId
				}
			);
		}

		if (entitiesRes.error) {
			logger.warn('Failed to load daily brief mentioned entities', {
				error: entitiesRes.error,
				briefId
			});
			reportContextLoadError(onError, 'query.daily_brief.entities', entitiesRes.error, {
				briefId
			});
		}

		const projectBriefs: DailyBriefProjectBrief[] = (projectBriefsRes.data ?? []).map((row) => {
			const projectBrief = row as OntologyProjectBriefRow & {
				project?: { name?: string | null } | null;
			};

			return {
				id: projectBrief.id,
				project_id: projectBrief.project_id,
				project_name: normalizeOptionalText(projectBrief.project?.name) ?? null,
				brief_content: projectBrief.brief_content ?? '',
				metadata: asRecord(projectBrief.metadata) ?? null,
				created_at: projectBrief.created_at
			};
		});

		const recentChanges = projectBriefs.flatMap((brief) => {
			const changes = Array.isArray(brief.metadata?.recentChanges)
				? brief.metadata.recentChanges
				: [];
			return changes
				.filter((change): change is Record<string, unknown> =>
					Boolean(change && typeof change === 'object' && !Array.isArray(change))
				)
				.map((change) => ({
					...change,
					project_id: brief.project_id,
					project_name: brief.project_name
				}));
		});

		const calendarEvents = projectBriefs.reduce(
			(acc, brief) => {
				const appendItems = (
					key: 'calendarToday' | 'calendarUpcoming',
					target: 'today' | 'upcoming'
				) => {
					const items = Array.isArray(brief.metadata?.[key]) ? brief.metadata[key] : [];
					for (const item of items) {
						if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
						acc[target].push({
							...(item as Record<string, unknown>),
							project_id: brief.project_id,
							project_name: brief.project_name
						});
					}
				};

				appendItems('calendarToday', 'today');
				appendItems('calendarUpcoming', 'upcoming');
				return acc;
			},
			{
				today: [] as Array<Record<string, unknown>>,
				upcoming: [] as Array<Record<string, unknown>>
			}
		);

		const mentionedEntitiesFromTable: DailyBriefMentionedEntity[] = (
			entitiesRes.data ?? []
		).map((row) => {
			const entityRow = row as OntologyBriefEntityRow & {
				project?: { name?: string | null } | null;
			};
			return {
				id: entityRow.id,
				entity_kind: entityRow.entity_kind,
				entity_id: entityRow.entity_id,
				project_id: entityRow.project_id,
				project_name: normalizeOptionalText(entityRow.project?.name) ?? null,
				role: entityRow.role,
				source: 'ontology_brief_entities'
			};
		});

		const executiveSummary = briefRow.executive_summary ?? '';
		const fallbackEntities = extractFallbackBriefEntities({
			executiveSummary,
			projectBriefs
		});
		const mentionedEntities =
			mentionedEntitiesFromTable.length > 0 ? mentionedEntitiesFromTable : fallbackEntities;

		return {
			brief_id: briefRow.id,
			brief_date: briefRow.brief_date,
			executive_summary: executiveSummary,
			priority_actions: briefRow.priority_actions ?? [],
			generation_status: briefRow.generation_status,
			llm_analysis: briefRow.llm_analysis,
			metadata: asRecord((briefRow as OntologyDailyBriefRow).metadata) ?? null,
			project_briefs: projectBriefs,
			recent_changes: recentChanges,
			calendar_events: calendarEvents,
			mentioned_entities: mentionedEntities,
			mentioned_entity_counts: buildMentionedEntityCounts(mentionedEntities)
		};
	}

	const PROMPT_CONTEXT_DEFAULT_TIMEZONE = 'UTC';
	// One line of the identity section; a longer or multi-line value is a
	// malformed profile, not a name, and must not reshape the prompt.
	const PROMPT_CONTEXT_DISPLAY_NAME_MAX_CHARS = 80;

	type UserPromptProfile = { timezone: string; userDisplayName: string | null };
	const DEFAULT_USER_PROMPT_PROFILE: UserPromptProfile = {
		timezone: PROMPT_CONTEXT_DEFAULT_TIMEZONE,
		userDisplayName: null
	};

	function normalizeDisplayName(value: unknown): string | null {
		if (typeof value !== 'string') return null;
		const collapsed = value.replace(/\s+/g, ' ').trim();
		if (!collapsed) return null;
		return collapsed.length > PROMPT_CONTEXT_DISPLAY_NAME_MAX_CHARS
			? collapsed.slice(0, PROMPT_CONTEXT_DISPLAY_NAME_MAX_CHARS).trimEnd()
			: collapsed;
	}

	/**
	 * Resolve the two profile values the prompt renders: the IANA zone the
	 * clock uses and the user's display name on the identity line. `users.timezone`
	 * is the centralized source of truth (see /api/users/calendar-preferences); a
	 * missing, blank, or invalid value falls back to UTC so the prompt always
	 * carries a usable zone. `users.name` (2026-09-21) is optional and renders as
	 * "the signed-in user" when absent. One query, never throws — a failed lookup
	 * must not fail the turn.
	 */
	async function resolveUserPromptProfile(
		supabase: LoadContextParams['supabase'],
		userId: string,
		onError: LoadContextParams['onError']
	): Promise<UserPromptProfile> {
		try {
			const { data, error } = await supabase
				.from('users')
				.select('timezone, name')
				.eq('id', userId)
				.maybeSingle();
			if (error) {
				reportContextLoadError(onError, 'users.timezone', error, { userId });
				return DEFAULT_USER_PROMPT_PROFILE;
			}
			const timezone = typeof data?.timezone === 'string' ? data.timezone.trim() : '';
			return {
				timezone:
					timezone && isValidIanaTimezone(timezone)
						? timezone
						: PROMPT_CONTEXT_DEFAULT_TIMEZONE,
				userDisplayName: normalizeDisplayName(data?.name)
			};
		} catch (error) {
			reportContextLoadError(onError, 'users.timezone', error, { userId });
			return DEFAULT_USER_PROMPT_PROFILE;
		}
	}

	async function loadFastChatPromptContext(
		params: LoadContextParams
	): Promise<MasterPromptContext> {
		// The profile lookup runs alongside the context load (no added latency)
		// and is attached after the fact so every return path below carries it,
		// including the daily_brief and early-return branches.
		const [profile, context] = await Promise.all([
			resolveUserPromptProfile(params.supabase, params.userId, params.onError),
			loadFastChatPromptContextBody(params)
		]);
		return { ...context, timezone: profile.timezone, userDisplayName: profile.userDisplayName };
	}

	async function loadFastChatPromptContextBody(
		params: LoadContextParams
	): Promise<MasterPromptContext> {
		const { supabase, userId, contextType, entityId, projectFocus } = params;
		const eventWindow = buildFastChatEventWindow();

		const projectId = resolveEffectiveProjectId({ contextType, entityId, projectFocus });
		const rawFocusType =
			projectFocus?.focusType && projectFocus.focusType !== 'project-wide'
				? projectFocus.focusType
				: null;
		const rawFocusEntityId = rawFocusType ? (projectFocus?.focusEntityId ?? null) : null;
		const focusEntityId = isUuid(rawFocusEntityId) ? rawFocusEntityId : null;
		const focusType = rawFocusType && focusEntityId ? rawFocusType : null;
		const focusEntityName = focusType ? (projectFocus?.focusEntityName ?? null) : null;

		const baseContext: MasterPromptContext = {
			contextType,
			entityId: entityId ?? null,
			projectId,
			projectName: projectFocus?.projectName ?? null,
			focusEntityType: focusType,
			focusEntityId,
			focusEntityName,
			contextLoadSource: 'none'
		};

		if (contextType === 'daily_brief') {
			if (!entityId) {
				return { ...baseContext, data: null };
			}

			// Brief chats can save notes and tasks too, so they carry the Workspace id
			// (tasker 146 F8), read beside the brief.
			const [briefData, workspaceId] = await Promise.all([
				loadDailyBriefContextData({
					supabase,
					userId,
					briefId: entityId,
					onError: params.onError
				}),
				loadGlobalWorkspaceProjectId(supabase, params.onError)
			]);
			const data =
				briefData && workspaceId
					? { ...briefData, workspace_project_id: workspaceId }
					: briefData;
			return {
				...baseContext,
				entityId,
				contextLoadSource: 'fallback',
				data
			};
		}

		// A calendar chat is Everything chat plus the calendar: the same project list
		// and pressing work, then BuildOS's events for the next two weeks and the
		// event it was opened from. Before 2026-12-04 it loaded only the Workspace id,
		// so it knew less than Everything chat and nothing about the calendar.
		if (contextType === 'calendar') {
			const [everything, calendar] = await Promise.all([
				loadFastChatPromptContextBody({
					...params,
					contextType: 'global',
					entityId: undefined,
					projectFocus: null
				}),
				loadCalendarView(supabase, entityId ?? null, params.onError)
			]);
			const everythingData =
				everything.data && typeof everything.data === 'object'
					? (everything.data as Record<string, unknown>)
					: null;
			const calendarView = calendar.view;
			if (!everythingData && !calendarView) return { ...baseContext, data: null };
			return {
				...baseContext,
				contextLoadSource: everything.contextLoadSource,
				data: {
					...(everythingData ?? {}),
					...(calendarView ? { calendar_view: calendarView } : {}),
					...(calendarView && calendar.frame ? { frame: calendar.frame } : {})
				} as MasterPromptContext['data']
			};
		}

		const rpcContextType = resolveRpcContextType({ contextType, projectFocus });
		let fallbackContextLoadSource: FastChatContextLoadSource = rpcContextType
			? 'rpc_null_fallback'
			: 'fallback';
		// The Workspace id is resolved (and the Workspace created on first use)
		// beside the context RPC, so it adds no round trip.
		const resolveWorkspace =
			rpcContextType === 'global' ||
			contextType === 'global' ||
			(rpcContextType === 'project' && params.includeWorkspace === true);
		const workspaceIdPromise: Promise<string | null> = resolveWorkspace
			? loadGlobalWorkspaceProjectId(supabase, params.onError)
			: Promise.resolve(null);
		// Workspace chat's opening view (tasker/146): recent conversations and the
		// Workspace shelf, read beside the RPC. Never throws.
		const layOfTheLandPromise =
			rpcContextType === 'global' || contextType === 'global'
				? loadGlobalLayOfTheLand({
						supabase,
						userId,
						workspaceId: workspaceIdPromise,
						onError: (source, error) =>
							reportContextLoadError(params.onError, source, error, { userId })
					})
				: null;
		layOfTheLandPromise?.catch(() => undefined);
		if (rpcContextType) {
			const [rpcResult, workspaceId] = await Promise.all([
				loadFastChatContextViaRpc(params),
				workspaceIdPromise
			]);
			const rpcPayload = rpcResult.payload;
			if (rpcResult.fallbackSource) {
				fallbackContextLoadSource = rpcResult.fallbackSource;
			}
			if (rpcPayload) {
				if (rpcContextType === 'global') {
					if (normalizeProjectIntelligenceFromPayload(rpcPayload.project_intelligence)) {
						const base = buildGlobalContextFromRpc(rpcPayload, workspaceId);
						// The RPC's project rows carry no parent or kind column, so they are
						// read here, beside the rollups (no added round trip).
						const [withRollups, hierarchyRows, viewerProjects] = await Promise.all([
							attachGlobalTaskRollups(supabase, base, params.onError),
							loadGlobalProjectHierarchyRows(
								supabase,
								base.project_index.map((entry) => entry.id),
								params.onError
							),
							loadViewerProjects(supabase, userId, params.onError)
						]);
						const sharedProjects = sharedProjectRefs(viewerProjects);
						const withParents =
							hierarchyRows === null
								? withRollups
								: {
										...withRollups,
										project_index: withGlobalProjectParents(
											withRollups.project_index,
											hierarchyRows
										)
									};
						const marked = markGlobalWorkspace(
							withParents,
							workspaceId ?? workspaceIdFromKindRows(hierarchyRows)
						);
						const layOfTheLand = layOfTheLandPromise ? await layOfTheLandPromise : null;
						const data = {
							...marked,
							...(layOfTheLand ? { lay_of_the_land: layOfTheLand } : {}),
							...(sharedProjects ? { shared_projects: sharedProjects } : {})
						};
						return { ...baseContext, contextLoadSource: 'rpc', data };
					}
					reportContextLoadError(
						params.onError,
						'rpc.load_fastchat_context.unusable_global_payload',
						new Error(
							'FastChat global RPC payload did not include project intelligence'
						),
						{ contextType, projectId }
					);
					fallbackContextLoadSource = 'rpc_null_fallback';
				} else {
					const builtProjectContext = buildProjectContextFromRpc(rpcPayload, eventWindow);
					// The Workspace beside this project (never when the chat is on the
					// Workspace itself): where an item the user says is not for this
					// project goes.
					const projectContext =
						builtProjectContext && workspaceId && workspaceId !== projectId
							? { ...builtProjectContext, workspace_project_id: workspaceId }
							: builtProjectContext;
					if (projectContext) {
						// One actor lookup, shared by the role read and the frame's "assigned
						// to you" list (both awaiters handle a failure themselves).
						const actorIdPromise = ensureActorId(supabase as any, userId);
						actorIdPromise.catch(() => undefined);
						// The focus counts only when the context read found it in this project. Nothing
						// about the focused item is read before that: the project read is what
						// authorizes it (a focus id from another project must cost no query).
						const focusLoaded =
							Boolean(focusType && focusEntityId) &&
							Boolean(rpcPayload.focus_entity_full) &&
							typeof rpcPayload.focus_entity_full === 'object';
						const [loadedProjectContext, focusedTable, viewerProjects, loadedFrame] =
							await Promise.all([
								attachProjectStartHere(
									supabase,
									projectContext,
									userId,
									params.onError
								),
								focusType && focusEntityId
									? loadFocusedTableContext(
											supabase,
											rpcPayload.focus_entity_full as Record<
												string,
												unknown
											> | null,
											focusType,
											focusEntityId,
											params.onError
										)
									: Promise.resolve(null),
								loadViewerProjects(
									supabase,
									userId,
									params.onError,
									actorIdPromise
								),
								loadProjectFrame({
									supabase,
									projectId: projectContext.project.id,
									focusKind: focusLoaded ? focusType : null,
									focusId: focusLoaded ? focusEntityId : null,
									focusPlace: focusLoaded
										? startFocusPlaceLookup(
												supabase,
												focusType,
												focusEntityId,
												frameReporter(params.onError)
											)
										: null,
									edges: asArray<LinkedEdge>(rpcPayload.linked_edges),
									linkedEntities:
										rpcPayload.linked_entities &&
										typeof rpcPayload.linked_entities === 'object'
											? rpcPayload.linked_entities
											: null,
									members: asArray<ProjectMemberRow>(rpcPayload.members),
									viewerActorId: actorIdPromise.catch(() => null),
									openTaskStates: OPEN_TASK_STATE_KEYS,
									report: frameReporter(params.onError)
								})
							]);
						const scopedProjectContext = withProjectViewerScope(
							loadedProjectContext,
							viewerProjects
						);
						// A path names this project, and its parent only when the hierarchy read
						// (already filtered to what the person can open) returned that parent.
						const frame = keepOpenProjectSteps(
							loadedFrame,
							new Set(
								[
									projectContext.project.id,
									loadedProjectContext.project_family?.parent?.id
								].filter((id): id is string => typeof id === 'string')
							)
						);
						// Absent when there is nothing to say, so a plain chat's context is unchanged.
						const projectContextWithStartHere = frame
							? { ...scopedProjectContext, frame }
							: scopedProjectContext;
						const resolvedProjectName =
							projectContextWithStartHere.project.name ??
							baseContext.projectName ??
							null;
						if (focusType && focusEntityId) {
							const { data, focusEntityName: resolvedFocusName } =
								buildEntityContextFromRpc({
									payload: rpcPayload,
									projectContext: projectContextWithStartHere,
									focusType,
									focusEntityId
								});
							return {
								...baseContext,
								projectId,
								projectName: resolvedProjectName,
								focusEntityName:
									resolvedFocusName ?? baseContext.focusEntityName ?? null,
								contextLoadSource: 'rpc',
								data: applyFocusedTableContext(data, focusedTable)
							};
						}

						return {
							...baseContext,
							projectId,
							projectName: resolvedProjectName,
							contextLoadSource: 'rpc',
							data: projectContextWithStartHere
						};
					}
					reportContextLoadError(
						params.onError,
						'rpc.load_fastchat_context.unusable_project_payload',
						new Error('FastChat project RPC payload did not include a project row'),
						{ contextType, projectId, focusType, focusEntityId }
					);
					fallbackContextLoadSource = 'rpc_null_fallback';
				}
			}

			// A project RPC is the authorization boundary. Falling back to ordinary
			// RLS-visible project rows here would widen member-only chat context to
			// authenticated users who can merely read a public project.
			if (rpcContextType === 'project') {
				return {
					...baseContext,
					contextLoadSource: fallbackContextLoadSource,
					data: null
				};
			}
		}

		if (contextType === 'global') {
			const withRollups = await attachGlobalTaskRollups(
				supabase,
				await loadGlobalContextData(
					supabase,
					userId,
					params.onError,
					await workspaceIdPromise
				),
				params.onError
			);
			const layOfTheLand = layOfTheLandPromise ? await layOfTheLandPromise : null;
			const sharedProjects = sharedProjectRefs(
				await loadViewerProjects(supabase, userId, params.onError)
			);
			const data = {
				...withRollups,
				...(layOfTheLand ? { lay_of_the_land: layOfTheLand } : {}),
				...(sharedProjects ? { shared_projects: sharedProjects } : {})
			};
			return { ...baseContext, contextLoadSource: fallbackContextLoadSource, data };
		}

		return { ...baseContext, data: null };
	}

	return { loadFastChatPromptContext };
}
