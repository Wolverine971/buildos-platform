// packages/shared-types/src/project-activity.types.ts
/**
 * Project Activity Logging & Next Steps Types
 *
 * This module defines types for:
 * - Activity logging (onto_project_logs table)
 * - Next step recommendations (onto_projects columns)
 * - Entity reference parsing for embedding links in markdown
 *
 * @see /docs/archive/apps/web/docs/features/project-activity-logging/IMPLEMENTATION_PLAN.md
 */

import type { Json } from './database.schema';

// =============================================================================
// Entity Type Definitions
// =============================================================================

/**
 * Types of entities that can be logged in project activity
 * Maps to ontology tables: onto_tasks, onto_documents, etc.
 */
export type ProjectLogEntityType =
	| 'project'
	| 'task'
	| 'note'
	| 'document'
	| 'goal'
	| 'milestone'
	| 'risk'
	| 'plan'
	| 'event'
	| 'requirement'
	| 'source'
	| 'edge';

/**
 * Actions that can be performed on entities
 */
export type ProjectLogAction = 'created' | 'updated' | 'deleted';

/**
 * What a log row did, in the words people read. The `action` column allows only
 * created/updated/deleted, so archiving and restoring ride on an `updated` or
 * `deleted` row as `after_data.archive_change`. Readers that ignore the marker
 * keep showing the row's action.
 */
export type ProjectLogChange = ProjectLogAction | 'archived' | 'restored';
export type ProjectLogArchiveChange = 'archived' | 'restored';

export const PROJECT_LOG_ARCHIVE_CHANGE_KEY = 'archive_change';

function logRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

/**
 * Archive or restore, when a before/after pair both carry `archived_at` and it
 * went from empty to set (or back). Null for every other change.
 */
export function archiveChangeBetween(
	before: unknown,
	after: unknown
): ProjectLogArchiveChange | null {
	const from = logRecord(before);
	const to = logRecord(after);
	if (!from || !to || !('archived_at' in from) || !('archived_at' in to)) return null;
	const wasArchived = Boolean(from.archived_at);
	const isArchived = Boolean(to.archived_at);
	if (wasArchived === isArchived) return null;
	return isArchived ? 'archived' : 'restored';
}

/** The change a log row records: its action, or archived/restored when marked. */
export function projectLogChange(row: { action: string; after_data?: unknown }): string {
	const marker = logRecord(row.after_data)?.[PROJECT_LOG_ARCHIVE_CHANGE_KEY];
	return marker === 'archived' || marker === 'restored' ? marker : row.action;
}

/**
 * Source of the change - how was this modification made
 */
export type ProjectLogChangeSource =
	| 'chat'
	| 'form'
	| 'brain_dump'
	| 'api'
	| 'agent_call'
	/** BuildOS filed new work under its plan, milestone or goal (link filer). */
	| 'link_filer';

/**
 * Who a change came through. Stored on the row (`change_channel`) since 2026-12-04.
 * Before that, chat, connector, background-run and BuildOS's own changes all carried
 * change_source 'agent_call' and every reader guessed the difference its own way.
 */
export type ProjectLogChangeChannel =
	/** The person, by hand in the app. */
	| 'person'
	/** The person's in-app chat. */
	| 'chat'
	/** The person's connected agent (Claude, ChatGPT, Codex). */
	| 'connector'
	/** A background agent run the person started, or its Inbox approval. */
	| 'agent_run'
	/** BuildOS's own workers (auto-filing, cleanup, freshness). */
	| 'buildos';

export const PROJECT_LOG_CHANGE_CHANNELS: readonly ProjectLogChangeChannel[] = [
	'person',
	'chat',
	'connector',
	'agent_run',
	'buildos'
];

/** The columns of a log row that say who a change came through. */
export type ProjectLogChannelFields = {
	change_channel?: string | null;
	change_source?: string | null;
	chat_session_id?: string | null;
	external_agent_caller_id?: string | null;
	agent_run_id?: string | null;
};

function storedProjectLogChannel(value: unknown): ProjectLogChangeChannel | null {
	return typeof value === 'string' &&
		(PROJECT_LOG_CHANGE_CHANNELS as readonly string[]).includes(value)
		? (value as ProjectLogChangeChannel)
		: null;
}

/**
 * The channel for a change, from what is known about it. Writers use it to fill
 * `change_channel`; readers use it for rows that have none. The stored value wins.
 * Null when nothing tells: an 'agent_call' with no run, agent or chat id.
 *
 * Order matters: BuildOS's auto-filing keeps the chat session that triggered it, and
 * a connector write can carry a chat id, so the more specific ids are read first.
 */
export function inferProjectLogChannel(row: ProjectLogChannelFields): ProjectLogChangeChannel | null {
	const stored = storedProjectLogChannel(row.change_channel);
	if (stored) return stored;
	if (row.agent_run_id) return 'agent_run';
	if (row.external_agent_caller_id) return 'connector';
	if (row.change_source === 'link_filer') return 'buildos';
	if (row.chat_session_id || row.change_source === 'chat') return 'chat';
	if (
		row.change_source === 'form' ||
		row.change_source === 'api' ||
		row.change_source === 'brain_dump'
	) {
		return 'person';
	}
	return null;
}

/**
 * A row's channel for display. `agent` is an old 'agent_call' row that recorded no
 * id (some agent acting for the person, which one is not known); `unknown` is a row
 * with no source at all.
 */
export type ProjectLogChannelRead = ProjectLogChangeChannel | 'agent' | 'unknown';

export function readProjectLogChannel(row: ProjectLogChannelFields): ProjectLogChannelRead {
	return inferProjectLogChannel(row) ?? (row.change_source === 'agent_call' ? 'agent' : 'unknown');
}

/**
 * The short "through what" note for a change, or null when the person's name says it
 * all. One wording for every screen. `label` stands alone ("Background run"); `via`
 * reads after the word via ("via a background run").
 */
export function projectLogChannelNote(
	row: ProjectLogChannelFields,
	options: { agentName?: string | null; form?: 'label' | 'via' } = {}
): string | null {
	const via = options.form === 'via';
	switch (readProjectLogChannel(row)) {
		case 'chat':
			return 'BuildOS chat';
		case 'connector':
			return options.agentName?.trim() || (via ? 'a connected agent' : 'Connected agent');
		case 'agent_run':
			return via ? 'a background run' : 'Background run';
		case 'buildos':
			return 'BuildOS';
		case 'agent':
			return via ? 'an agent' : 'An agent';
		case 'person':
			if (row.change_source !== 'brain_dump') return null;
			return via ? 'brain dump' : 'Brain dump';
		default:
			return null;
	}
}

/**
 * One line for who made a change: "Jane", "Jane via BuildOS chat", "Jane's Claude",
 * "Jane's background run", "BuildOS". Agents always act for a person, so the person
 * is named with them. Pass "You" as the name for the viewer's own changes.
 */
export function projectLogAuthorLabel(
	row: ProjectLogChannelFields,
	personName: string | null | undefined,
	agentName?: string | null
): string {
	const channel = readProjectLogChannel(row);
	if (channel === 'buildos') return 'BuildOS';
	const name = personName?.trim() || 'Someone';
	const possessive = name === 'You' ? 'Your' : `${name}'s`;
	switch (channel) {
		case 'chat':
			return `${name} via BuildOS chat`;
		case 'connector':
			return `${possessive} ${agentName?.trim() || 'connected agent'}`;
		case 'agent_run':
			return `${possessive} background run`;
		case 'agent':
			return `${possessive} agent`;
		default:
			return name;
	}
}

/**
 * Who generated the next step
 */
export type NextStepSource = 'ai' | 'user';

// =============================================================================
// Database Row Types (mirrors onto_project_logs table)
// =============================================================================

/**
 * A single activity log entry for a project
 * Stored in onto_project_logs table
 */
export interface ProjectLogEntry {
	id: string;
	project_id: string;
	entity_type: ProjectLogEntityType;
	entity_id: string;
	action: ProjectLogAction;
	before_data: Json | null;
	after_data: Json | null;
	changed_by: string;
	changed_by_actor_id?: string | null;
	changed_by_name?: string | null;
	external_agent_caller_id?: string | null;
	agent_call_session_id?: string | null;
	change_source: ProjectLogChangeSource | null;
	change_channel?: ProjectLogChangeChannel | null;
	agent_run_id?: string | null;
	chat_session_id: string | null;
	created_at: string;
}

/**
 * Input for creating a new log entry
 */
export interface ProjectLogInsert {
	project_id: string;
	entity_type: ProjectLogEntityType;
	entity_id: string;
	action: ProjectLogAction;
	before_data?: Json | null;
	after_data?: Json | null;
	changed_by: string;
	changed_by_actor_id?: string | null;
	external_agent_caller_id?: string | null;
	agent_call_session_id?: string | null;
	change_source?: ProjectLogChangeSource | null;
	change_channel?: ProjectLogChangeChannel | null;
	agent_run_id?: string | null;
	chat_session_id?: string | null;
}

/**
 * Next step fields on onto_projects
 */
export interface ProjectNextStep {
	next_step_short: string | null;
	next_step_long: string | null;
	next_step_updated_at: string | null;
	next_step_source: NextStepSource | null;
}

// =============================================================================
// Entity Reference Types (for embedding links in next_step_long)
// =============================================================================

/**
 * Supported entity types for embedded references
 * Extends ProjectLogEntityType with 'user' for @mentions
 */
export type EntityReferenceType = ProjectLogEntityType | 'user' | 'document';

/**
 * A parsed entity reference from next_step_long markdown
 * Format in markdown: [[type:id|displayText]]
 *
 * @example
 * // Markdown: "Complete the [[task:abc123|project brief]]"
 * // Parsed: { type: 'task', id: 'abc123', displayText: 'project brief' }
 */
export interface EntityReference {
	type: EntityReferenceType;
	id: string;
	displayText: string;
}

/**
 * Result of parsing next_step_long markdown
 */
export interface ParsedNextStepLong {
	/** Original markdown with entity references */
	markdown: string;
	/** Extracted entity references for rendering as links */
	entities: EntityReference[];
}

// =============================================================================
// API Request/Response Types
// =============================================================================

/**
 * Request to update a project's next step manually
 */
export interface UpdateNextStepRequest {
	next_step_short: string;
	next_step_long: string;
}

/**
 * Response containing activity logs with pagination
 */
export interface ProjectLogsResponse {
	logs: ProjectLogEntry[];
	total: number;
	hasMore: boolean;
}

/**
 * Options for querying project logs
 */
export interface ProjectLogsQueryOptions {
	limit?: number;
	offset?: number;
	entityType?: ProjectLogEntityType;
	action?: ProjectLogAction;
	startDate?: string;
	endDate?: string;
}

// =============================================================================
// Worker/Job Types
// =============================================================================

/**
 * Payload for the extended chat classification job
 * Includes activity logging and next step generation
 */
export interface ChatClassificationExtendedPayload {
	sessionId: string;
	userId: string;
	projectId?: string;
	/** Whether to generate activity logs from the chat */
	generateActivityLogs?: boolean;
	/** Whether to update project next steps */
	updateNextSteps?: boolean;
}

/**
 * Result from the chat classification job
 */
export interface ChatClassificationExtendedResult {
	title?: string;
	topics?: string[];
	/** Activity logs generated from the chat session */
	activityLogs?: ProjectLogInsert[];
	/** Updated next steps for the project */
	nextStep?: {
		short: string;
		long: string;
	};
}

/**
 * Context provided to the LLM for next step generation
 */
export interface NextStepGenerationContext {
	projectId: string;
	projectName: string;
	projectDescription?: string;
	templateType?: string;
	/** Active goals for goal-first recommendations */
	goals?: Array<{
		id: string;
		name: string;
		type_key?: string | null;
		props?: Json | null;
	}>;
	/** Recently completed tasks to preserve momentum */
	recentCompletedTasks?: Array<{
		id: string;
		title: string;
		state_key?: string | null;
		completed_at?: string | null;
	}>;
	/** Links between tasks and goals for goal-aligned next steps */
	taskGoalLinks?: Array<{
		taskId: string;
		goalId: string;
		rel: string;
	}>;
	/** Recent activity on the project */
	recentActivity?: ProjectLogEntry[];
	/** Previous next step (for continuity) */
	previousNextStep?: {
		short: string | null;
		long: string | null;
	};
}

// =============================================================================
// UI Component Types
// =============================================================================

/**
 * Props for rendering an entity reference as a clickable link
 */
export interface EntityReferenceProps {
	reference: EntityReference;
	onClick: (ref: EntityReference) => void;
}

/**
 * Activity log entry with additional display metadata
 */
export interface ProjectLogEntryWithMeta extends ProjectLogEntry {
	/** Display name of the user who made the change */
	changed_by_name?: string;
	/** Display name of the API key / external caller that made the change */
	external_agent_caller_name?: string | null;
	/** Provider for the external caller, such as openclaw */
	external_agent_provider?: string | null;
	/** Final display label for the actor, including external-agent attribution */
	actor_display_name?: string | null;
	/** Whether the actor display label refers to a user or an external agent */
	actor_type?: 'user' | 'external_agent';
	/** What the outside agent is: "Codex", "Claude Code", "ChatGPT" */
	agent_kind?: string | null;
	/** The name the owner gave the agent's connection, when it differs from agent_kind */
	agent_connection_name?: string | null;
	/** Who owns the outside agent */
	agent_owner_name?: string | null;
	/** True when the agent belongs to the person viewing the log */
	agent_owner_is_viewer?: boolean;
	/** The "via ..." note ("BuildOS chat", "brain dump"); null when the actor says it all */
	source_label?: string | null;
	/** Display name of the entity that was changed */
	entity_name?: string;
	/** Formatted date string */
	formatted_date?: string;
}
