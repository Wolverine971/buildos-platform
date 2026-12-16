// apps/web/src/lib/components/agent/agent-chat-tool-presenter.ts
//
// Tool display presenter for AgentChatModal.
// Extracts ~1,000 LOC of tool-name → display-string logic, entity-name
// resolution, calendar formatting, and mutation tracking out of the modal
// into a testable factory. See:
//   docs/archive/apps/web/docs/features/agentic-chat/PROPOSAL_2026-04-18_GOD-COMPONENT-DECOMPOSITION.md
//
// Usage:
//   const presenter = createToolPresenter({
//     getContextType: () => selectedContextType,
//     getEntityId: () => selectedEntityId,
//     getContextLabel: () => selectedContextLabel,
//     getProjectFocus: () => projectFocus,
//     getResolvedProjectFocus: () => resolvedProjectFocus,
//     toast: toastService,
//     isDev: dev
//   });
//   presenter.formatToolMessage(toolName, args, 'pending');

import type { ChatContextType } from '@buildos/shared-types';
import type { ProjectFocus } from '$lib/types/agent-chat-enhancement';
import type {
	CreatedEntityRef,
	DataMutation,
	DataMutationSummary,
	DocumentMutationEvent
} from './agent-chat.types';
import {
	extractSkillPathFromSkillLoadArgs,
	formatSkillActivityContent
} from './agent-chat-skill-activity';
import { isProjectContext } from './agent-chat-session';
import type { DocumentChangeReceipt } from './document-change-cards';
import { buildTableChangeToastMessage, type TableChangeReceipt } from './table-change-cards';
import {
	savedTextActivityInfoFromRecord,
	savedTextOrdinalFromArgs,
	savedTextReadDescriptor,
	type ChatSavedTextActivityInfo
} from './chat-saved-texts';

export type OntologyEntityKind =
	| 'project'
	| 'task'
	| 'goal'
	| 'plan'
	| 'document'
	| 'milestone'
	| 'risk'
	| 'event';

export interface NormalizedToolDisplay {
	toolName: string;
	args: string | Record<string, any>;
	gatewayOp?: string;
	originalToolName: string;
}

/** Present-tense (gerund) action + optional target — the single per-tool display atom. */
export interface ToolDisplayDescriptor {
	action: string;
	target?: string;
}

export type ToolActivityTone = 'pending' | 'done' | 'failed' | 'awaiting';

/**
 * One tool activity line, split so the thinking block can style the verb, the
 * thing it touched, and the error apart. `text` is the same line as plain text
 * (what `formatToolMessage` returns) for exports and the Tools tab.
 */
export interface ToolActivityLine {
	verb: string;
	target?: string;
	/** The target is what was searched for, not an entity name. */
	quoted?: boolean;
	tone: ToolActivityTone;
	error?: string;
	text: string;
}

export interface ToolPresenterContext {
	getContextType: () => ChatContextType | null;
	getEntityId: () => string | undefined;
	getContextLabel: () => string | null;
	getProjectFocus: () => ProjectFocus | null;
	getResolvedProjectFocus: () => ProjectFocus | null;
	toast?: {
		success: (msg: string) => void;
		error: (msg: string) => void;
		/** Rich "<title> updated · +X −Y" toast with an expandable diff. */
		documentChange?: (change: DocumentChangeReceipt) => void;
	};
	onDocumentMutation?: (event: DocumentMutationEvent) => void;
	/**
	 * Tasker 178: the label and file names of this chat's saved text with this number, so a
	 * live read line names the text the person pasted. The number is never shown.
	 */
	getSavedText?: (ordinal: number | null) => ChatSavedTextActivityInfo | null;
	isDev?: boolean;
}

export interface ToolPresenter {
	// Display
	formatToolMessage(
		toolName: string,
		args: string | Record<string, any>,
		status: 'pending' | 'completed' | 'awaiting_user' | 'failed',
		errorMessage?: string
	): string;
	/** `formatToolMessage` split into styled parts; `.text` is the same string. */
	formatToolLine(
		toolName: string,
		args: string | Record<string, any>,
		status: 'pending' | 'completed' | 'awaiting_user' | 'failed',
		errorMessage?: string
	): ToolActivityLine;
	/**
	 * Single source of tool-display truth. Returns the present-tense action + optional
	 * target for a tool. `formatToolMessage` (live path) calls this with no opts; the
	 * restored session path passes `genericPrefix: true` (CRUD-prefix fallback for
	 * unknown tools), `resultRecord` (result-backed targets for the 3 tools whose name
	 * lives in the payload, not the args), and `gatewayOp` (op-routed prefix detection).
	 * Returns null only when no formatter matches and no generic prefix applies.
	 */
	describeToolDisplay(
		toolName: string,
		args: Record<string, any> | null | undefined,
		opts?: {
			resultRecord?: Record<string, any> | null;
			genericPrefix?: boolean;
			gatewayOp?: string | null;
		}
	): ToolDisplayDescriptor | null;
	formatErrorMessage(error: unknown, maxLength?: number): string | undefined;
	normalizeToolDisplayPayload(
		toolName: string,
		args: string | Record<string, any>
	): NormalizedToolDisplay;

	// Entity name cache
	cacheEntityName(kind: OntologyEntityKind | 'entity', id: string, name: string): void;
	resolveEntityName(
		kind: OntologyEntityKind | undefined,
		id?: string,
		candidateName?: string
	): string | undefined;
	indexEntitiesFromPayload(payload: Record<string, any>): void;
	indexEntitiesFromToolResult(toolResult: unknown): void;
	/** For a successful create_onto_* tool, pull out the new entity (kind/id/name/projectId). */
	extractCreatedEntity(
		toolName: string | undefined,
		args: string | Record<string, unknown> | undefined,
		toolResult: unknown
	): CreatedEntityRef | null;

	// Mutation tracking
	recordDataMutation(
		toolName: string | undefined,
		args: string | Record<string, unknown> | undefined,
		success: boolean,
		toolResult?: { result?: any; data?: any },
		metadata?: { turnId?: string | null }
	): void;
	resetMutationTracking(): void;
	buildMutationSummary(
		extra: Pick<DataMutationSummary, 'hasMessagesSent' | 'sessionId'>
	): DataMutationSummary;

	// Side-effectful display
	showToolResultToast(
		toolName: string,
		args: string | Record<string, unknown>,
		success: boolean
	): void;
	/** Toast for a document body edit that carries a change receipt. */
	showDocumentChangeToast(change: DocumentChangeReceipt): void;
	/** "Job applications · +3 rows · 7 cells" toast for a table write's change receipt. */
	showTableChangeToast(change: TableChangeReceipt): void;

	// Catalog (exposed for callers that still gate on the set directly)
	readonly MUTATION_TRACKED_TOOLS: ReadonlySet<string>;
	readonly DATA_MUTATION_TOOLS: ReadonlySet<string>;
}

// ---------------------------------------------------------------------------
// Tool catalog — single source of truth for mutation tracking + toasting.
// `toast` tools trigger a user-visible toast on completion.
// `trackMutation` tools bump the mutation counter / affected-project set.
// ---------------------------------------------------------------------------

interface ToolCatalogEntry {
	toast: boolean;
	trackMutation: boolean;
}

const SCAN_WINDOW_LABELS: Record<string, string> = {
	today: 'today',
	last_24_hours: 'last 24 hours',
	last_3_days: 'last 3 days',
	last_7_days: 'last 7 days',
	last_14_days: 'last 14 days'
};

// Tools whose display target is the text that was searched for. The line
// quotes it ("Cadre") so it never reads as the name of a project or task.
/** Tools whose target is a name the person gave (a saved text's label), shown without quotes. */
const UNQUOTED_TARGET_TOOLS: ReadonlySet<string> = new Set(['read_saved_text']);

const QUERY_TARGET_TOOLS: ReadonlySet<string> = new Set([
	'search_ontology',
	'search_all_projects',
	'search_buildos',
	'search_project',
	'list_onto_projects',
	'search_onto_projects',
	'search_onto_tasks',
	'search_onto_documents',
	'search_onto_goals',
	'search_onto_plans',
	'search_onto_milestones',
	'search_onto_risks',
	'search_onto_assets',
	'search_tasks',
	'domain_search',
	'outcome_card_search',
	'work_capability_search',
	'skill_search',
	'resource_search',
	'tool_search',
	'web_search'
]);

export function isQueryTargetTool(toolName: string): boolean {
	return QUERY_TARGET_TOOLS.has(toolName);
}

const TOOL_CATALOG: Record<string, ToolCatalogEntry> = {
	// Ontology writes — both toast + track
	create_onto_project: { toast: true, trackMutation: true },
	update_onto_project: { toast: true, trackMutation: true },
	create_onto_task: { toast: true, trackMutation: true },
	update_onto_task: { toast: true, trackMutation: true },
	delete_onto_task: { toast: true, trackMutation: true },
	create_onto_goal: { toast: true, trackMutation: true },
	update_onto_goal: { toast: true, trackMutation: true },
	delete_onto_goal: { toast: true, trackMutation: true },
	create_onto_plan: { toast: true, trackMutation: true },
	update_onto_plan: { toast: true, trackMutation: true },
	delete_onto_plan: { toast: true, trackMutation: true },
	create_onto_document: { toast: true, trackMutation: true },
	update_onto_document: { toast: true, trackMutation: true },
	delete_onto_document: { toast: true, trackMutation: true },
	create_onto_milestone: { toast: false, trackMutation: true },
	update_onto_milestone: { toast: true, trackMutation: true },
	delete_onto_milestone: { toast: false, trackMutation: true },
	create_onto_risk: { toast: false, trackMutation: true },
	update_onto_risk: { toast: true, trackMutation: true },
	delete_onto_risk: { toast: false, trackMutation: true },
	create_calendar_event: { toast: true, trackMutation: true },
	update_calendar_event: { toast: true, trackMutation: true },
	delete_calendar_event: { toast: true, trackMutation: true },
	set_project_calendar: { toast: true, trackMutation: true },
	move_document_in_tree: { toast: true, trackMutation: true },
	// No entity kind maps to an asset, so the receipt triggers a full project refresh.
	update_onto_asset: { toast: true, trackMutation: true },
	// BuildOS Tables (2026-10-04). A row/column change with a table_change receipt
	// gets the rich "+N rows · M cells" toast and an Undo card instead.
	create_onto_table: { toast: true, trackMutation: true },
	update_onto_table: { toast: true, trackMutation: true },
	update_onto_table_rows: { toast: true, trackMutation: true },

	// Tracked but no user-facing toast (quieter effects)
	create_task_document: { toast: false, trackMutation: true },
	move_onto_task: { toast: false, trackMutation: true },
	link_onto_entities: { toast: false, trackMutation: true },
	unlink_onto_edge: { toast: false, trackMutation: true },
	tag_onto_entity: { toast: false, trackMutation: true },

	// Classified but untracked: the handoff only queues a background Agent Run,
	// whose own writes surface through the run review/commit path.
	delegate_task: { toast: false, trackMutation: false },
	// Personal knowledge graph (tasker 160): the user's own graph, not a project. A toast
	// says it was saved or research started; tracking only counts the change (no project).
	record_knowledge: { toast: true, trackMutation: true },
	enrich_knowledge: { toast: true, trackMutation: true },
	// Knowledge in shared projects (tasker 168): the toast says the ask went out (or why
	// not); the owner decides in BuildOS.
	request_knowledge_access: { toast: true, trackMutation: true }
};

const DATA_MUTATION_TOOLS_SET: ReadonlySet<string> = new Set(
	Object.entries(TOOL_CATALOG)
		.filter(([, entry]) => entry.toast)
		.map(([name]) => name)
);

const MUTATION_TRACKED_TOOLS_SET: ReadonlySet<string> = new Set(
	Object.entries(TOOL_CATALOG)
		.filter(([, entry]) => entry.trackMutation)
		.map(([name]) => name)
);

/** Every tool with an explicit catalog decision (tracked, toasted, or deliberately neither). */
export const CATALOGED_TOOL_NAMES: ReadonlySet<string> = new Set(Object.keys(TOOL_CATALOG));

const DOCUMENT_MUTATION_TOOLS = new Set([
	'create_onto_document',
	'update_onto_document',
	'delete_onto_document',
	'create_task_document',
	'move_document_in_tree',
	// A table is a document (type document.table); open views refresh the same way.
	'create_onto_table',
	'update_onto_table',
	'update_onto_table_rows'
]);

/** Table writes: the entity they change is the table document (`table_id`). */
const TABLE_MUTATION_TOOLS = new Set([
	'create_onto_table',
	'update_onto_table',
	'update_onto_table_rows'
]);

// ---------------------------------------------------------------------------
// Entity-name constants
// ---------------------------------------------------------------------------

const ENTITY_NAME_FIELDS = ['name', 'title', 'text', 'summary', 'label'] as const;

const ENTITY_SINGULAR_KEYS: Record<string, OntologyEntityKind> = {
	project: 'project',
	task: 'task',
	goal: 'goal',
	plan: 'plan',
	document: 'document',
	milestone: 'milestone',
	risk: 'risk',
	event: 'event'
};

const ENTITY_PLURAL_KEYS: Record<string, OntologyEntityKind> = {
	projects: 'project',
	tasks: 'task',
	goals: 'goal',
	plans: 'plan',
	documents: 'document',
	milestones: 'milestone',
	risks: 'risk',
	events: 'event'
};

const PROPOSAL_PROJECT_KEYS = [
	'project',
	'to_parent',
	'from_parent',
	'source',
	'destination',
	// Workspace filing card: the project the items go to.
	'target'
] as const;

const PROPOSAL_CARD_KINDS_WITH_PROJECTS = new Set([
	'project_parent',
	'project_combine',
	'workspace_file',
	'project_move',
	'document_tree',
	'document_changes',
	'artifact'
]);

// create_onto_* tool name → the entity kind it produces.
const CREATE_TOOL_KINDS: Record<string, OntologyEntityKind> = {
	create_onto_project: 'project',
	create_onto_task: 'task',
	create_onto_goal: 'goal',
	create_onto_plan: 'plan',
	create_onto_document: 'document',
	create_onto_milestone: 'milestone',
	create_onto_risk: 'risk',
	// A new table is a new document; its chip opens it like any document.
	create_onto_table: 'document'
};

// ---------------------------------------------------------------------------
// Verb tables
// ---------------------------------------------------------------------------

const TOOL_ACTION_PAST_TENSE: Record<string, string> = {
	Querying: 'Queried',
	Reading: 'Read',
	Resolving: 'Resolved',
	Running: 'Ran',
	Setting: 'Set',
	// Proposal tools change nothing. A finished one without a card (blocked, or
	// already in place) only checked, so it must not read "Nested"/"Combined".
	Nesting: 'Checked nesting',
	Detaching: 'Checked detaching',
	Combining: 'Checked combining',
	// The Workspace cards (tasker 146) likewise only check and propose.
	Sorting: 'Checked sorting',
	Starting: 'Checked starting',
	// Knowledge research only starts here; it finishes in the background.
	Beginning: 'Started'
};

const TOOL_ACTION_BASE_FORM: Record<string, string> = {
	Running: 'run',
	Creating: 'create',
	Updating: 'update',
	Deleting: 'delete',
	Executing: 'execute',
	Loading: 'load',
	Checking: 'check',
	Searching: 'search',
	Listing: 'list',
	Reading: 'read',
	Setting: 'set',
	Switching: 'switch',
	Visiting: 'visit',
	Resolving: 'resolve',
	Querying: 'query',
	Tagging: 'tag',
	Reorganizing: 'reorganize',
	Committing: 'commit',
	Delegating: 'delegate',
	Moving: 'move',
	// The generic rule would strip "ing" and leave "combin".
	Combining: 'combine',
	Saving: 'save',
	Beginning: 'start'
};

// ---------------------------------------------------------------------------
// Calendar-date parsing
// ---------------------------------------------------------------------------

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME_REGEX = /T\d{2}:\d{2}/;
const EXPLICIT_TIMEZONE_SUFFIX_REGEX = /(Z|[+-]\d{2}(?::?\d{2})?)$/i;
const EXPLICIT_TIME_REGEX =
	/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}(?::?\d{2})?)$/i;

// ---------------------------------------------------------------------------
// Pure helpers (no presenter state)
// ---------------------------------------------------------------------------

function normalizeEntityLabel(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

const LIST_ITEMS_KIND_LABELS: Record<string, string> = {
	task: 'tasks',
	document: 'documents',
	goal: 'goals',
	plan: 'plans',
	milestone: 'milestones'
};

/** "Listing tasks", "Listing my overdue tasks": built from the tool's own enum arguments. */
function listItemsAction(args: any): string {
	const label = LIST_ITEMS_KIND_LABELS[args?.kind] ?? 'items';
	if (args?.kind !== 'task') return `Listing ${label}`;
	const mine = args?.assigned_to_me === true ? 'my ' : '';
	const state = args?.state === 'overdue' ? 'overdue ' : args?.state === 'done' ? 'done ' : '';
	return `Listing ${mine}${state}${label}`;
}

function toPastTenseAction(action: string): string {
	const [verb, ...rest] = action.split(' ');
	if (!verb) return action;
	const pastVerb =
		TOOL_ACTION_PAST_TENSE[verb] ?? (verb.endsWith('ing') ? `${verb.slice(0, -3)}ed` : verb);
	return [pastVerb, ...rest].join(' ');
}

/**
 * "Reading q3 Plan.xlsx" becomes "read q3 Plan.xlsx": only the verb changes. The rest is kept
 * as written, so names (a file, PDF, BuildOS, Workspace) are not lowercased.
 */
function toFailureAction(action: string): string {
	const [verb, ...rest] = action.split(' ');
	if (!verb) return action.toLowerCase();
	const baseVerb =
		TOOL_ACTION_BASE_FORM[verb] ??
		(verb.toLowerCase().endsWith('ing') ? verb.toLowerCase().slice(0, -3) : verb.toLowerCase());
	return [baseVerb, ...rest].join(' ');
}

function arrayCount(value: unknown): number {
	return Array.isArray(value) ? value.length : 0;
}

function plural(count: number, noun: string): string {
	return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** "Sam Lee, Palantir +2" from record_knowledge's entities (names, never ids). */
function knowledgeEntityNames(entities: unknown): string | undefined {
	if (!Array.isArray(entities)) return undefined;
	const names = entities
		.map((entity) => normalizeEntityLabel(entity?.name))
		.filter((name): name is string => Boolean(name));
	if (names.length === 0) return undefined;
	const shown = names.slice(0, 2).join(', ');
	return names.length > 2 ? `${shown} +${names.length - 2}` : shown;
}

/** "Grouping table rows" / "Totaling table rows" / "Reading table rows" from structured args. */
function tableReadAction(args: Record<string, any> | null | undefined): string {
	if (typeof args?.group_by === 'string' && args.group_by.trim()) return 'Grouping table rows';
	if (arrayCount(args?.aggregates) > 0) return 'Totaling table rows';
	if (arrayCount(args?.filters) > 0 || (typeof args?.search === 'string' && args.search.trim()))
		return 'Filtering table rows';
	return 'Reading table rows';
}

/** "Adding 3 rows" / "Updating 2 rows" / "Deleting 1 row" — counts from the call's arrays. */
function tableRowsAction(args: Record<string, any> | null | undefined): string {
	const added = arrayCount(args?.add);
	const updated = arrayCount(args?.update);
	const deleted = arrayCount(args?.delete);
	const parts = [
		added > 0 ? `adding ${plural(added, 'row')}` : null,
		updated > 0 ? `updating ${plural(updated, 'row')}` : null,
		deleted > 0 ? `deleting ${plural(deleted, 'row')}` : null
	].filter((part): part is string => part !== null);
	if (parts.length === 0) return 'Updating table rows';
	const text = parts.join(', ');
	return `${text.charAt(0).toUpperCase()}${text.slice(1)} in table`;
}

function tableUpdateAction(args: Record<string, any> | null | undefined): string {
	if (args?.archived === true) return 'Archiving table';
	const changes = Array.isArray(args?.column_changes) ? args.column_changes : [];
	if (changes.length > 0) {
		const adds = changes.filter((change: any) => change?.action === 'add').length;
		if (adds === changes.length)
			return adds === 1 ? 'Adding a column' : `Adding ${adds} columns`;
		return changes.length === 1 ? 'Changing a column' : `Changing ${changes.length} columns`;
	}
	if (arrayCount(args?.fill_ai_columns) > 0) return 'Filling question column';
	return 'Updating table';
}

/**
 * A tool result that holds a change for the user to decide (the shared-doc
 * confirm card, a task-move preview) instead of reporting a finished one. Reads
 * the structured `requires_user_action` flag at any of the result's wrappings.
 */
export function toolResultAwaitsUser(toolResult: unknown): boolean {
	const isObject = (value: unknown): value is Record<string, unknown> =>
		Boolean(value) && typeof value === 'object' && !Array.isArray(value);
	if (!isObject(toolResult)) return false;
	const nested = isObject(toolResult.result) ? toolResult.result : null;
	return [toolResult, nested, toolResult.data, nested?.result].some(
		(candidate) => isObject(candidate) && candidate.requires_user_action === true
	);
}

/** Verb for a held change: nothing was saved, the user chooses next. */
export function toAwaitingChoiceVerb(action: string): string {
	return `Needs your choice to ${toFailureAction(action)}`;
}

/** Activity line for a held change: nothing was saved, the user chooses next. */
export function toAwaitingChoiceAction(action: string, target?: string): string {
	const label = toAwaitingChoiceVerb(action);
	return target ? `${label}: "${target}"` : label;
}

function formatErrorMessage(error: unknown, maxLength = 160): string | undefined {
	if (!error) return undefined;

	let message = '';
	if (typeof error === 'string') {
		message = error;
	} else if (error instanceof Error && error.message) {
		message = error.message;
	} else if (typeof error === 'object') {
		const candidate = (error as { message?: unknown }).message;
		if (typeof candidate === 'string') {
			message = candidate;
		} else {
			try {
				message = JSON.stringify(error);
			} catch {
				message = String(error);
			}
		}
	} else {
		message = String(error);
	}

	const trimmed = message.trim();
	if (!trimmed) return undefined;
	if (trimmed.length <= maxLength) return trimmed;
	return `${trimmed.slice(0, Math.max(0, maxLength - 3))}...`;
}

function formatErrorSuffix(errorMessage?: string): string {
	if (!errorMessage) return '';
	return ` - ${errorMessage}`;
}

function truncateDisplayLabel(value: unknown, maxLength = 96): string | undefined {
	const label = normalizeEntityLabel(value);
	if (!label) return undefined;
	if (label.length <= maxLength) return label;
	return `${label.slice(0, Math.max(0, maxLength - 3))}...`;
}

function shortIdLabel(value: unknown): string | undefined {
	const label = normalizeEntityLabel(value);
	if (!label) return undefined;
	if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(label)) {
		return label.slice(0, 8);
	}
	return label.length > 18 ? `${label.slice(0, 18)}...` : label;
}

function normalizeCalendarTimeZone(value: unknown): string | undefined {
	const tz = normalizeEntityLabel(value);
	if (!tz) return undefined;
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: tz });
		return tz;
	} catch {
		return undefined;
	}
}

function formatDateOnlyLabel(raw: string): string {
	const [yearPart, monthPart, dayPart] = raw.split('-');
	const year = Number.parseInt(yearPart ?? '', 10);
	const month = Number.parseInt(monthPart ?? '', 10);
	const day = Number.parseInt(dayPart ?? '', 10);
	if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
		return raw;
	}

	const monthName = new Intl.DateTimeFormat('en-US', {
		month: 'short',
		timeZone: 'UTC'
	}).format(new Date(Date.UTC(2000, Math.max(0, month - 1), 1)));

	return `${monthName} ${day}, ${year}`;
}

function formatClockLabel(hour24: number, minute: number): string {
	const hour = ((hour24 % 24) + 24) % 24;
	const suffix = hour >= 12 ? 'PM' : 'AM';
	const hour12 = hour % 12 === 0 ? 12 : hour % 12;
	return `${hour12}:${String(minute).padStart(2, '0')} ${suffix}`;
}

function normalizeOffsetLabel(rawOffset: string): string {
	const upper = rawOffset.toUpperCase();
	if (upper === 'Z') {
		return 'UTC';
	}
	const normalized = upper.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
	return `UTC${normalized}`;
}

function formatExplicitTimezoneDateLabel(raw: string): string | undefined {
	const match = raw.match(EXPLICIT_TIME_REGEX);
	if (!match) {
		return undefined;
	}

	const yearPart = match[1];
	const monthPart = match[2];
	const dayPart = match[3];
	const hourPart = match[4];
	const minutePart = match[5];
	const offsetPart = match[6];
	if (!yearPart || !monthPart || !dayPart || !hourPart || !minutePart || !offsetPart) {
		return undefined;
	}

	const hour = Number.parseInt(hourPart, 10);
	const minute = Number.parseInt(minutePart, 10);
	if (!Number.isFinite(hour) || !Number.isFinite(minute)) {
		return undefined;
	}

	const dateLabel = formatDateOnlyLabel(`${yearPart}-${monthPart}-${dayPart}`);
	const timeLabel = formatClockLabel(hour, minute);
	return `${dateLabel}, ${timeLabel} ${normalizeOffsetLabel(offsetPart)}`;
}

function formatCalendarDateLabel(value: unknown, timeZone?: string): string | undefined {
	const raw = normalizeEntityLabel(value);
	if (!raw) return undefined;

	if (DATE_ONLY_REGEX.test(raw)) {
		return formatDateOnlyLabel(raw);
	}

	const hasExplicitTimezone = EXPLICIT_TIMEZONE_SUFFIX_REGEX.test(raw);
	if (!timeZone && hasExplicitTimezone) {
		const explicitLabel = formatExplicitTimezoneDateLabel(raw);
		if (explicitLabel) {
			return explicitLabel;
		}
	}

	const parsed = new Date(raw);
	if (Number.isNaN(parsed.getTime())) {
		return raw;
	}

	return new Intl.DateTimeFormat('en-US', {
		month: 'short',
		day: 'numeric',
		year: 'numeric',
		hour: 'numeric',
		minute: '2-digit',
		...(timeZone ? { timeZone } : {})
	}).format(parsed);
}

function extractEntityDisplayName(entity: Record<string, any>): string | undefined {
	for (const key of ENTITY_NAME_FIELDS) {
		const value = normalizeEntityLabel(entity[key]);
		if (value) return value;
	}
	return undefined;
}

function extractToolResultPayload(toolResult: unknown): Record<string, any> | null {
	if (!toolResult || typeof toolResult !== 'object') return null;
	const record = toolResult as Record<string, any>;
	// `result` is the canonical payload field; `data`/`tool_result` are legacy
	// aliases kept as read-side fallbacks only.
	const candidate =
		(record.result && typeof record.result === 'object' && record.result) ||
		(record.data && typeof record.data === 'object' && record.data) ||
		(record.tool_result && typeof record.tool_result === 'object' && record.tool_result);
	if (candidate) return candidate as Record<string, any>;

	const fallbackKeys = [
		'project',
		'projects',
		'task',
		'tasks',
		'goal',
		'goals',
		'plan',
		'plans',
		'document',
		'documents',
		'milestone',
		'milestones',
		'risk',
		'risks',
		'results',
		'context_shift'
	];
	if (fallbackKeys.some((key) => key in record)) {
		return record;
	}
	return null;
}

/**
 * Pull a created entity (kind/id/name/projectId) out of a successful `create_onto_*`
 * tool result. Module-level + self-contained so it can run both live (SSE path) and at
 * load time (re-deriving the side rail from persisted tool executions) — no cache/ctx.
 * `args` may be a JSON string or an already-parsed record.
 */
export function extractCreatedEntityFromResult(
	toolName: string | undefined,
	args: string | Record<string, unknown> | undefined,
	toolResult: unknown
): CreatedEntityRef | null {
	if (!toolName) return null;
	const kind = CREATE_TOOL_KINDS[toolName];
	if (!kind) return null;

	const argRecord: Record<string, unknown> =
		typeof args === 'string'
			? (() => {
					try {
						return JSON.parse(args) as Record<string, unknown>;
					} catch {
						return {};
					}
				})()
			: (args ?? {});

	const payload = extractToolResultPayload(toolResult);
	const nested = payload?.result as Record<string, any> | undefined;
	const record = [payload?.[kind], nested?.[kind], payload?.entity].find(
		(r): r is Record<string, any> => !!r && typeof r === 'object'
	);

	const id =
		normalizeEntityLabel(record?.id) ||
		normalizeEntityLabel(record?.[`${kind}_id`]) ||
		normalizeEntityLabel(payload?.entity_id) ||
		normalizeEntityLabel(nested?.id);
	if (!id) return null;

	const name =
		(record ? extractEntityDisplayName(record) : undefined) ||
		normalizeEntityLabel(argRecord.title) ||
		normalizeEntityLabel(argRecord.name) ||
		'Untitled';

	const projectId =
		kind === 'project'
			? id
			: normalizeEntityLabel(record?.project_id) ||
				normalizeEntityLabel(argRecord.project_id) ||
				normalizeEntityLabel(argRecord.projectId) ||
				null;

	return { kind, id, name, projectId };
}

// ---------------------------------------------------------------------------
// Restored-path helpers (cache-free) — used by describeToolDisplay for the
// session-snapshot fork. Pure + module-level: no presenter state. These derive
// targets from persisted args/result payloads where the live cache is absent,
// suppress raw UUIDs, and provide the CRUD-prefix fallback for unknown tools.
// ---------------------------------------------------------------------------

const RAW_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Whitespace-normalize + truncate a label, dropping bare UUIDs so ids never leak. */
function suppressRawLabel(value: unknown, maxLength = 90): string | undefined {
	if (typeof value !== 'string') return undefined;
	const normalized = value.replace(/\s+/g, ' ').trim();
	if (!normalized) return undefined;
	if (RAW_UUID_REGEX.test(normalized)) return undefined;
	if (normalized.length <= maxLength) return normalized;
	return `${normalized.slice(0, Math.max(0, maxLength - 3))}...`;
}

const RESTORED_TARGET_KEYS = [
	'title',
	'name',
	'project_name',
	'project_query',
	'task_title',
	'task_name',
	'goal_name',
	'plan_name',
	'document_title',
	'milestone_title',
	'risk_title',
	'event_title',
	'entity_name',
	'label',
	'skill',
	'reference',
	'resource',
	'domain',
	'outcomeCard',
	'outcome_card',
	'workCapability',
	'work_capability',
	'display_name',
	'query',
	'search',
	'url',
	'op',
	'action',
	'path',
	'skill_path'
];

const RESTORED_TARGET_NESTED_KEYS = [
	'project',
	'task',
	'goal',
	'plan',
	'document',
	'milestone',
	'risk',
	'event',
	'calendar_event',
	'entity',
	'data',
	'result'
];

/** Walk a persisted args/result record for the first human-readable target label. */
function extractGenericTarget(
	record: Record<string, any> | null | undefined,
	depth = 0
): string | undefined {
	if (!record || typeof record !== 'object' || depth > 2) return undefined;
	for (const key of RESTORED_TARGET_KEYS) {
		const label = suppressRawLabel(record[key]);
		if (label) return label;
	}
	for (const key of RESTORED_TARGET_NESTED_KEYS) {
		const nested = record[key];
		if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
			const label = extractGenericTarget(nested as Record<string, any>, depth + 1);
			if (label) return label;
		}
	}
	return undefined;
}

/** Document title pulled from args-then-result records (result wins when args are thin). */
function documentTitleFromRecords(
	...records: Array<Record<string, any> | null | undefined>
): string | undefined {
	for (const record of records) {
		if (!record) continue;
		const title =
			suppressRawLabel(record.document_title) ??
			suppressRawLabel(record.documentTitle) ??
			suppressRawLabel(record.title) ??
			suppressRawLabel((record.document as Record<string, any> | undefined)?.title);
		if (title) return title;
	}
	return undefined;
}

/** Document title + section, across args-then-result records. */
/**
 * "section: X" or "sections: X, Y +2" for read_document_section, which reads
 * several anchors per call (pipeline audit 2026-10-17 S8). Accepts anchor
 * strings (args) or `{ heading }` entries (the result's `sections`).
 */
function documentSectionListLabel(values: unknown): string | undefined {
	if (!Array.isArray(values)) return undefined;
	const labels = values
		.map((value) =>
			suppressRawLabel(
				value && typeof value === 'object'
					? (value as Record<string, unknown>).heading
					: value,
				40
			)
		)
		.filter((label): label is string => Boolean(label));
	if (labels.length === 0) return undefined;
	if (labels.length === 1) return `section: ${labels[0]}`;
	const shown = labels.slice(0, 3).join(', ');
	return `sections: ${shown}${labels.length > 3 ? ` +${labels.length - 3}` : ''}`;
}

function documentSectionFromRecords(
	...records: Array<Record<string, any> | null | undefined>
): string | undefined {
	const documentTitle = documentTitleFromRecords(...records);
	let section: string | undefined;
	for (const record of records) {
		if (!record) continue;
		const single =
			suppressRawLabel(record.heading) ??
			suppressRawLabel(record.section_title) ??
			suppressRawLabel(record.sectionTitle) ??
			suppressRawLabel(record.anchor);
		section = single
			? `section: ${single}`
			: (documentSectionListLabel(record.sections) ??
				documentSectionListLabel(record.anchors));
		if (section) break;
	}
	if (documentTitle && section) return `${documentTitle} · ${section}`;
	return documentTitle ?? section;
}

/** Best-guess entity noun for an unknown tool, from its name + gateway op. */
function entityNounFromToolName(toolName: string, gatewayOp: string): string {
	const source = `${toolName} ${gatewayOp}`.toLowerCase();
	if (source.includes('project')) return 'project';
	if (source.includes('task')) return 'task';
	if (source.includes('goal')) return 'goal';
	if (source.includes('plan')) return 'plan';
	if (source.includes('document')) return 'document';
	if (source.includes('milestone')) return 'milestone';
	if (source.includes('risk')) return 'risk';
	if (source.includes('calendar') || source.includes('event')) return 'calendar event';
	if (source.includes('skill')) return 'skill';
	if (source.includes('context')) return 'chat context';
	if (source.includes('relationship') || source.includes('link_')) return 'relationship';
	return 'tool';
}

/** CRUD-prefix fallback descriptor for tools with no explicit formatter. */
function genericPrefixDescriptor(
	toolName: string,
	gatewayOp?: string | null
): ToolDisplayDescriptor | null {
	const name = toolName.toLowerCase();
	const op = gatewayOp?.toLowerCase() ?? '';
	const entity = entityNounFromToolName(name, op);
	if (name.startsWith('create_') || op.endsWith('.create'))
		return { action: `Creating ${entity}` };
	if (name.startsWith('update_') || op.endsWith('.update'))
		return { action: `Updating ${entity}` };
	if (name.startsWith('delete_') || op.endsWith('.delete'))
		return { action: `Deleting ${entity}` };
	if (name.startsWith('search_') || op.includes('.search'))
		return { action: `Searching ${entity}` };
	if (name.startsWith('list_') || op.includes('.list')) return { action: `Listing ${entity}` };
	if (name.startsWith('get_') || op.includes('.read')) return { action: `Loading ${entity}` };
	return null;
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function createToolPresenter(ctx: ToolPresenterContext): ToolPresenter {
	const entityNameCache = new Map<string, string>();
	const mutatedProjectIds = new Set<string>();
	const mutations: DataMutation[] = [];
	let mutationCount = 0;

	function cacheEntityName(kind: OntologyEntityKind | 'entity', id: string, name: string): void {
		const normalizedId = normalizeEntityLabel(id);
		const normalizedName = normalizeEntityLabel(name);
		if (!normalizedId || !normalizedName) return;
		if (normalizedId === normalizedName) return;
		entityNameCache.set(`${kind}:${normalizedId}`, normalizedName);
		entityNameCache.set(`entity:${normalizedId}`, normalizedName);
	}

	function getCachedEntityName(
		kind: OntologyEntityKind | 'entity' | undefined,
		id?: string
	): string | undefined {
		const normalizedId = normalizeEntityLabel(id);
		if (!normalizedId) return undefined;
		if (kind) {
			const typed = entityNameCache.get(`${kind}:${normalizedId}`);
			if (typed) return typed;
		}
		return entityNameCache.get(`entity:${normalizedId}`);
	}

	function resolveContextEntityName(
		kind: OntologyEntityKind | undefined,
		id?: string
	): string | undefined {
		const normalizedId = normalizeEntityLabel(id);
		if (!normalizedId) return undefined;

		const contextType = ctx.getContextType();
		const resolvedFocus = ctx.getResolvedProjectFocus();
		const selectedEntityId = ctx.getEntityId();
		const selectedContextLabel = ctx.getContextLabel();
		const projectFocus = ctx.getProjectFocus();

		if (kind === 'project' || isProjectContext(contextType)) {
			if (resolvedFocus?.projectId === normalizedId && resolvedFocus?.projectName) {
				return normalizeEntityLabel(resolvedFocus.projectName);
			}
			if (
				isProjectContext(contextType) &&
				selectedEntityId === normalizedId &&
				selectedContextLabel
			) {
				return normalizeEntityLabel(selectedContextLabel);
			}
		}

		if (
			projectFocus?.focusEntityId === normalizedId &&
			projectFocus?.focusEntityName &&
			projectFocus?.focusType &&
			projectFocus.focusType !== 'project-wide'
		) {
			return normalizeEntityLabel(projectFocus.focusEntityName);
		}

		if (selectedEntityId === normalizedId && selectedContextLabel) {
			return normalizeEntityLabel(selectedContextLabel);
		}

		return undefined;
	}

	function resolveEntityName(
		kind: OntologyEntityKind | undefined,
		id?: string,
		candidateName?: string
	): string | undefined {
		const direct = normalizeEntityLabel(candidateName);
		if (direct) return direct;
		if (!id) return undefined;
		return (
			resolveContextEntityName(kind, id) ||
			getCachedEntityName(kind, id) ||
			getCachedEntityName('entity', id)
		);
	}

	function buildEntityTarget(
		name?: string,
		id?: string,
		kind?: OntologyEntityKind
	): string | undefined {
		return resolveEntityName(kind, id, name);
	}

	function indexEntityRecord(kind: OntologyEntityKind, entity: Record<string, any>): void {
		const id =
			normalizeEntityLabel(entity.id) ||
			normalizeEntityLabel(entity[`${kind}_id`]) ||
			normalizeEntityLabel(entity.entity_id);
		const name = extractEntityDisplayName(entity);
		if (id && name) {
			cacheEntityName(kind, id, name);
		}

		const projectId = normalizeEntityLabel(entity.project_id);
		const projectName = normalizeEntityLabel(entity.project_name);
		if (projectId && projectName) {
			cacheEntityName('project', projectId, projectName);
		}
	}

	function indexEntityResults(results: unknown[]): void {
		for (const result of results) {
			if (!result || typeof result !== 'object') continue;
			const entry = result as Record<string, any>;
			const id = normalizeEntityLabel(entry.entity_id) || normalizeEntityLabel(entry.id);
			const kind =
				normalizeEntityLabel(entry.entity_type) || normalizeEntityLabel(entry.type);
			const name = normalizeEntityLabel(entry.entity_name) || extractEntityDisplayName(entry);
			if (id && name) {
				cacheEntityName((kind as OntologyEntityKind) ?? 'entity', id, name);
			}
		}
	}

	function indexEntitiesFromPayload(payload: Record<string, any>): void {
		if (!payload) return;

		const contextShift =
			payload.context_shift && typeof payload.context_shift === 'object'
				? (payload.context_shift as Record<string, any>)
				: null;
		if (contextShift) {
			const shiftId = normalizeEntityLabel(contextShift.entity_id);
			const shiftName = normalizeEntityLabel(contextShift.entity_name);
			const shiftType = normalizeEntityLabel(contextShift.entity_type);
			if (shiftId && shiftName) {
				cacheEntityName((shiftType as OntologyEntityKind) ?? 'entity', shiftId, shiftName);
			}
		}

		if (payload.project_id && payload.project_name) {
			cacheEntityName('project', payload.project_id, payload.project_name);
		}

		if (payload.document_id && (payload.title || payload.document_title)) {
			cacheEntityName(
				'document',
				payload.document_id,
				payload.title ?? payload.document_title
			);
		}

		for (const [key, kind] of Object.entries(ENTITY_SINGULAR_KEYS)) {
			const entity = payload[key];
			if (entity && typeof entity === 'object') {
				indexEntityRecord(kind, entity as Record<string, any>);
			}
		}

		for (const [key, kind] of Object.entries(ENTITY_PLURAL_KEYS)) {
			const entities = payload[key];
			if (Array.isArray(entities)) {
				for (const entity of entities) {
					if (entity && typeof entity === 'object') {
						indexEntityRecord(kind, entity as Record<string, any>);
					}
				}
			}
		}

		if (Array.isArray(payload.results)) {
			indexEntityResults(payload.results);
		}
		// A sub-project search also returns its parent's matches (parent-project-search.ts).
		if (Array.isArray(payload.parent_project?.results)) {
			indexEntityResults(payload.parent_project.results);
		}

		// Project proposal cards name every project they would touch (the new
		// parent, the merge destination) in `model_view`.
		const modelView = payload.model_view;
		if (
			PROPOSAL_CARD_KINDS_WITH_PROJECTS.has(payload.kind) &&
			modelView &&
			typeof modelView === 'object'
		) {
			for (const key of PROPOSAL_PROJECT_KEYS) {
				const entity = (modelView as Record<string, any>)[key];
				if (entity && typeof entity === 'object') {
					indexEntityRecord('project', entity as Record<string, any>);
				}
			}
		}

		const nestedResult = payload.result;
		if (nestedResult && typeof nestedResult === 'object' && nestedResult !== payload) {
			indexEntitiesFromPayload(nestedResult as Record<string, any>);
		}
	}

	function indexEntitiesFromToolResult(toolResult: unknown): void {
		const payload = extractToolResultPayload(toolResult);
		if (!payload) return;
		indexEntitiesFromPayload(payload);
	}

	function formatCalendarRangeTarget(args: Record<string, any> | undefined): string | undefined {
		if (!args || typeof args !== 'object') return undefined;

		const rawTimeMin = args.time_min ?? args.timeMin;
		const rawTimeMax = args.time_max ?? args.timeMax;
		const timeZone = normalizeCalendarTimeZone(args.timezone);
		const timeMin = formatCalendarDateLabel(rawTimeMin, timeZone);
		const timeMax = formatCalendarDateLabel(rawTimeMax, timeZone);
		if (!timeMin && !timeMax) return undefined;

		const rangeLabel = `${timeMin ?? 'Start: now'} to ${timeMax ?? 'End: open'}`;
		const details: string[] = [];

		const projectTarget = resolveEntityName('project', args.project_id ?? args.projectId);
		if (projectTarget) {
			details.push(projectTarget);
		} else {
			const scope =
				normalizeEntityLabel(args.calendar_scope) ??
				normalizeEntityLabel(args.calendarScope);
			if (scope) {
				details.push(`scope: ${scope}`);
			}
		}

		const query = normalizeEntityLabel(args.query) ?? normalizeEntityLabel(args.q);
		if (query) {
			details.push(`query: ${query}`);
		}
		const hasTimeBoundary =
			(typeof rawTimeMin === 'string' && DATE_TIME_REGEX.test(rawTimeMin)) ||
			(typeof rawTimeMax === 'string' && DATE_TIME_REGEX.test(rawTimeMax));
		if (timeZone && hasTimeBoundary) {
			details.push(`tz: ${timeZone}`);
		}

		if (details.length > 0) {
			return `${rangeLabel} · ${details.join(' · ')}`;
		}
		return rangeLabel;
	}

	function firstDisplayLabel(...values: unknown[]): string | undefined {
		for (const value of values) {
			const label = normalizeEntityLabel(value);
			if (label) return label;
		}
		return undefined;
	}

	function joinDisplayParts(...values: unknown[]): string | undefined {
		const parts = values
			.map((value) => normalizeEntityLabel(value))
			.filter((value): value is string => Boolean(value));
		return parts.length > 0 ? parts.join(' · ') : undefined;
	}

	function searchWithScopeTarget(
		args: Record<string, any> | undefined,
		options: { capabilityKey?: string } = {}
	): string | undefined {
		if (!args || typeof args !== 'object') return undefined;
		const query = firstDisplayLabel(args.query, args.q, args.search);
		const domain = firstDisplayLabel(args.domain, args.skill);
		const capability = firstDisplayLabel(
			args[options.capabilityKey ?? 'buildosCapability'],
			args.buildos_capability,
			args.capability,
			args.kind,
			args.entity,
			args.group
		);
		const scope = joinDisplayParts(domain, capability);
		if (scope && query) return `${scope}: ${query}`;
		return query || scope;
	}

	function loadTarget(
		args: Record<string, any> | undefined,
		...keys: string[]
	): string | undefined {
		if (!args || typeof args !== 'object') return undefined;
		for (const key of keys) {
			const label = firstDisplayLabel(args[key]);
			if (label) return label;
		}
		return undefined;
	}

	function skillReferenceTarget(args: Record<string, any> | undefined): string | undefined {
		if (!args || typeof args !== 'object') return undefined;
		const skill = firstDisplayLabel(args.skill, args.id, args.path);
		const reference = firstDisplayLabel(args.reference, args.reference_id, args.module);
		if (skill && reference) return `${skill} · ${reference}`;
		return reference || skill;
	}

	function corsairToolTarget(args: Record<string, any> | undefined): string | undefined {
		if (!args || typeof args !== 'object') return undefined;
		return firstDisplayLabel(args.name, args.reason);
	}

	function delegatedTaskTarget(args: Record<string, any> | undefined): string | undefined {
		if (!args || typeof args !== 'object') return undefined;
		const label = truncateDisplayLabel(args.label) ?? truncateDisplayLabel(args.goal);
		const mode = firstDisplayLabel(args.scope_mode, args.context_type);
		if (label && mode) return `${label} · ${mode}`;
		return label || mode;
	}

	function changeSetTarget(args: Record<string, any> | undefined): string | undefined {
		if (!args || typeof args !== 'object') return undefined;
		const run = shortIdLabel(args.run_id);
		const defaultDecision = firstDisplayLabel(args.default_decision);
		if (run && defaultDecision) return `run ${run} · ${defaultDecision}`;
		return run ? `run ${run}` : defaultDecision;
	}

	function libriCapabilityTarget(args: Record<string, any> | undefined): string | undefined {
		if (!args || typeof args !== 'object') return undefined;
		const query = firstDisplayLabel(args.query, args.capability, args.name);
		const domain = firstDisplayLabel(args.domain, args.category, args.kind);
		if (domain && query) return `${domain}: ${query}`;
		return query || domain;
	}

	function webVisitTarget(args: Record<string, any> | undefined): string | undefined {
		if (!args || typeof args !== 'object') return undefined;
		const url = firstDisplayLabel(args.url);
		const modeDetails = joinDisplayParts(args.mode, args.output_format ?? args.outputFormat);
		if (url && modeDetails) return `${url} · ${modeDetails}`;
		return url || modeDetails;
	}

	function webNavigateTarget(args: Record<string, any> | undefined): string | undefined {
		if (!args || typeof args !== 'object') return undefined;
		let site: string | undefined;
		try {
			site =
				typeof args.url === 'string'
					? new URL(args.url).hostname.replace(/^www\./, '')
					: undefined;
		} catch {
			site = firstDisplayLabel(args.url);
		}
		const goal = firstDisplayLabel(args.goal);
		if (site && goal) return `${site} · ${goal}`;
		return site || goal;
	}

	function resolveProjectNameFromArgs(args: Record<string, any> | undefined): string | undefined {
		if (!args || typeof args !== 'object') return undefined;
		return resolveEntityName(
			'project',
			args.project_id ?? args.projectId,
			args.project_name ?? args.projectName ?? args.project?.name
		);
	}

	function resolveDocumentNameFromArgs(
		args: Record<string, any> | undefined
	): string | undefined {
		if (!args || typeof args !== 'object') return undefined;
		return resolveEntityName(
			'document',
			args.document_id ?? args.documentId,
			args.document_title ?? args.documentTitle ?? args.title ?? args.document?.title
		);
	}

	function documentSectionTarget(args: Record<string, any> | undefined): string | undefined {
		if (!args || typeof args !== 'object') return undefined;
		const documentName = resolveDocumentNameFromArgs(args);
		const single = firstDisplayLabel(
			args.heading,
			args.section_title,
			args.sectionTitle,
			args.anchor
		);
		const section = single ? `section: ${single}` : documentSectionListLabel(args.anchors);
		if (documentName && section) return `${documentName} · ${section}`;
		if (documentName) return documentName;
		return section;
	}

	function resolveProjectTarget(args: Record<string, any> | undefined): string | undefined {
		if (!args || typeof args !== 'object') return undefined;
		return (
			resolveProjectNameFromArgs(args) ||
			firstDisplayLabel(args.query, args.project_query, args.search, args.project?.name)
		);
	}

	function searchTarget(args: Record<string, any> | undefined): string | undefined {
		if (!args || typeof args !== 'object') return undefined;
		return firstDisplayLabel(args.query, args.search, args.q);
	}

	function projectScopedSearchAction(args: Record<string, any> | undefined): string {
		const projectName = resolveProjectNameFromArgs(args);
		return projectName ? `Searching ${projectName}` : 'Searching project';
	}

	function fieldInfoTarget(args: Record<string, any> | undefined): string | undefined {
		if (!args || typeof args !== 'object') return undefined;
		const entityType = firstDisplayLabel(args.entity_type, args.entityType);
		const fieldName = firstDisplayLabel(args.field_name, args.fieldName, args.field);
		if (entityType && fieldName) return `${entityType}.${fieldName}`;
		return entityType || fieldName;
	}

	function contactTarget(args: Record<string, any> | undefined): string | undefined {
		if (!args || typeof args !== 'object') return undefined;
		return firstDisplayLabel(
			args.display_name,
			args.name,
			args.query,
			args.relationship_label,
			args.method_type,
			args.contact_id,
			args.candidate_id
		);
	}

	function linkedEntityTarget(args: Record<string, any> | undefined): string | undefined {
		if (!args || typeof args !== 'object') return undefined;
		return (
			resolveEntityName(args.entity_kind as OntologyEntityKind, args.entity_id) ||
			resolveEntityName(args.entity_type as OntologyEntityKind, args.entity_id) ||
			resolveEntityName(args.src_kind as OntologyEntityKind, args.src_id)
		);
	}

	// -------------------------------------------------------------------------
	// TOOL_DISPLAY_FORMATTERS — closure over resolveEntityName / buildEntityTarget
	// -------------------------------------------------------------------------

	const TOOL_DISPLAY_FORMATTERS: Record<
		string,
		(args: any) => { action: string; target?: string }
	> = {
		search_ontology: (args) => ({
			action: 'Searching workspace',
			target: args?.query || args?.search
		}),
		search_all_projects: (args) => ({
			action: 'Searching all projects',
			target: searchTarget(args)
		}),
		search_buildos: (args) => ({
			action: 'Searching all projects',
			target: searchTarget(args)
		}),
		search_project: (args) => ({
			action: projectScopedSearchAction(args),
			target: searchTarget(args)
		}),
		list_onto_projects: (args) => ({
			action: 'Listing projects',
			target: args?.search
		}),
		search_onto_projects: (args) => ({
			action: 'Searching projects',
			target: args?.search || args?.query
		}),
		get_onto_project_details: (args) => ({
			action: 'Loading project',
			target: resolveEntityName('project', args?.project_id)
		}),
		create_onto_project: (args) => ({
			action: 'Creating project',
			target: args?.project?.name
		}),
		update_onto_project: (args) => ({
			action: 'Updating project',
			target: buildEntityTarget(args?.project_name ?? args?.name, args?.project_id, 'project')
		}),
		list_onto_tasks: (args) => ({
			action: 'Listing tasks',
			target: resolveEntityName('project', args?.project_id)
		}),
		// Reach reads (2026-12-05): open any id, list one kind of thing under any place.
		open_item: (args) => {
			const target = resolveEntityName(undefined, args?.id);
			return target ? { action: 'Opening', target } : { action: 'Opening item' };
		},
		list_items: (args) => ({
			action: listItemsAction(args),
			target:
				args?.under === 'everything' ? undefined : resolveEntityName(undefined, args?.under)
		}),
		search_onto_tasks: (args) => ({
			action: 'Searching tasks',
			target: searchTarget(args)
		}),
		get_onto_task_details: (args) => ({
			action: 'Loading task',
			target: resolveEntityName('task', args?.task_id)
		}),
		create_onto_task: (args) => ({
			action: 'Creating task',
			target: args?.title || args?.task_name || args?.name
		}),
		update_onto_task: (args) => ({
			action: 'Updating task',
			target: buildEntityTarget(args?.task_title ?? args?.title, args?.task_id, 'task')
		}),
		move_onto_task: (args) => ({
			action: 'Moving task between projects',
			target: resolveEntityName('task', args?.task_id)
		}),
		// Proposal cards (tasker 122): the tool only proposes; the result awaits the
		// user's click, so the line reads "Needs your choice to …", never "Updated".
		propose_project_parent: (args) => {
			const child = resolveEntityName('project', args?.project_id);
			const parent = args?.parent_project_id
				? resolveEntityName('project', args.parent_project_id)
				: undefined;
			return {
				action: args?.parent_project_id ? 'Nesting project' : 'Detaching project',
				target: child && parent ? `${child} → ${parent}` : child
			};
		},
		propose_project_combine: (args) => {
			const source = resolveEntityName('project', args?.source_project_id);
			const destination = resolveEntityName('project', args?.destination_project_id);
			return {
				action: 'Combining projects',
				target:
					source && destination ? `${source} → ${destination}` : (source ?? destination)
			};
		},
		// The rearrange card: a proposal, never "Moved".
		propose_document_tree: (args) => {
			const moves = arrayCount(args?.placements);
			const folders = arrayCount(args?.folders);
			const parts = [
				moves > 0 ? plural(moves, 'document') : null,
				folders > 0 ? plural(folders, 'new folder') : null
			].filter(Boolean);
			return {
				action: 'Proposing a document rearrangement',
				target: parts.length > 0 ? parts.join(', ') : undefined
			};
		},
		// The document changes card: drafts on a card, never "Updated".
		propose_document_changes: (args) => {
			const count = arrayCount(args?.changes);
			return {
				action: 'Drafting document changes',
				target: count > 0 ? plural(count, 'document') : undefined
			};
		},
		// Workspace cards (tasker 146): "Needs your choice to sort workspace items into a
		// project", never "Moved".
		list_workspace_suggestions: () => ({ action: 'Checking Workspace suggestions' }),
		propose_workspace_filing: (args) => {
			const count = arrayCount(args?.items);
			const target = resolveEntityName('project', args?.target_project_id);
			return {
				action: 'Sorting Workspace items into a project',
				target: target
					? count > 0
						? `${plural(count, 'item')} → ${target}`
						: target
					: undefined
			};
		},
		// The move card: "Needs your choice", never "Moved".
		propose_move_to_project: (args) => {
			const count = arrayCount(args?.items);
			const target = resolveEntityName('project', args?.destination_project_id);
			return {
				action: 'Proposing a move to another project',
				target: target
					? count > 0
						? `${plural(count, 'item')} → ${target}`
						: target
					: undefined
			};
		},
		// An artifact: a page is written and shown on a card. "Making", never "Saved".
		draft_artifact: (args) => ({
			action:
				typeof args?.based_on === 'string' && args.based_on
					? 'Changing the artifact'
					: 'Making an artifact',
			target: normalizeEntityLabel(args?.title)
		}),
		propose_workspace_project: (args) => ({
			action: 'Starting a project from Workspace items',
			target: normalizeEntityLabel(args?.name)
		}),
		// Personal knowledge graph (tasker 160): plain words, "your knowledge".
		search_knowledge: (args) => ({
			action: 'Searching your knowledge',
			target: normalizeEntityLabel(args?.query)
		}),
		get_knowledge_entity: () => ({ action: 'Reading a knowledge entry' }),
		query_knowledge: (args) => ({
			action: 'Looking through your knowledge',
			target: normalizeEntityLabel(args?.start?.search)
		}),
		record_knowledge: (args) => ({
			action: 'Saving to your knowledge',
			target: knowledgeEntityNames(args?.entities)
		}),
		enrich_knowledge: (args) => {
			const count = arrayCount(args?.entity_ids);
			return {
				action:
					count > 1
						? `Beginning research on ${count} entries`
						: 'Beginning research on 1 entry'
			};
		},
		// Guided search (2026-11-22): inside the graph, then one hop out on the web.
		find_in_knowledge: (args) => ({
			action: 'Searching your knowledge',
			target: normalizeEntityLabel(args?.goal)
		}),
		explore_knowledge: (args) => ({
			action: 'Searching outside BuildOS',
			target: normalizeEntityLabel(args?.goal)
		}),
		// Knowledge in shared projects (tasker 168): other members' People, and the ask.
		get_project_knowledge_lens: (args) => ({
			action: 'Checking who your teammates know',
			target: resolveEntityName('project', args?.project_id)
		}),
		request_knowledge_access: (args) => ({
			action: args?.what === 'all' ? 'Asking to see more' : 'Asking for contact details'
		}),
		delete_onto_task: (args) => ({
			action: 'Deleting task',
			target: resolveEntityName('task', args?.task_id)
		}),
		list_onto_goals: (args) => ({
			action: 'Listing goals',
			target: resolveEntityName('project', args?.project_id)
		}),
		get_onto_goal_details: (args) => ({
			action: 'Loading goal',
			target: resolveEntityName('goal', args?.goal_id)
		}),
		create_onto_goal: (args) => ({
			action: 'Creating goal',
			target: args?.name
		}),
		update_onto_goal: (args) => ({
			action: 'Updating goal',
			target: buildEntityTarget(args?.goal_name ?? args?.name, args?.goal_id, 'goal')
		}),
		delete_onto_goal: (args) => ({
			action: 'Deleting goal',
			target: resolveEntityName('goal', args?.goal_id)
		}),
		list_onto_plans: (args) => ({
			action: 'Listing plans',
			target: resolveEntityName('project', args?.project_id)
		}),
		get_onto_plan_details: (args) => ({
			action: 'Loading plan',
			target: resolveEntityName('plan', args?.plan_id)
		}),
		create_onto_plan: (args) => ({
			action: 'Creating plan',
			target: args?.name
		}),
		update_onto_plan: (args) => ({
			action: 'Updating plan',
			target: buildEntityTarget(args?.plan_name ?? args?.name, args?.plan_id, 'plan')
		}),
		delete_onto_plan: (args) => ({
			action: 'Deleting plan',
			target: resolveEntityName('plan', args?.plan_id)
		}),
		list_onto_documents: (args) => ({
			action: 'Listing documents',
			target: resolveEntityName('project', args?.project_id)
		}),
		list_onto_milestones: (args) => ({
			action: 'Listing milestones',
			target: resolveEntityName('project', args?.project_id)
		}),
		list_onto_risks: (args) => ({
			action: 'Listing risks',
			target: resolveEntityName('project', args?.project_id)
		}),
		search_onto_documents: (args) => ({
			action: 'Searching documents',
			target: searchTarget(args)
		}),
		search_onto_goals: (args) => ({
			action: 'Searching goals',
			target: searchTarget(args)
		}),
		search_onto_plans: (args) => ({
			action: 'Searching plans',
			target: searchTarget(args)
		}),
		search_onto_milestones: (args) => ({
			action: 'Searching milestones',
			target: searchTarget(args)
		}),
		search_onto_risks: (args) => ({
			action: 'Searching risks',
			target: searchTarget(args)
		}),
		get_onto_document_details: (args) => ({
			action: 'Loading document',
			target: resolveEntityName('document', args?.document_id)
		}),
		get_document_outline: (args) => ({
			action: 'Reading document outline',
			target: resolveDocumentNameFromArgs(args)
		}),
		read_document_section: (args) => ({
			action: 'Reading document section',
			target: documentSectionTarget(args)
		}),
		// Tasker 178: a long paste or attached file of this chat, named by its label or file
		// name. The short name in the arguments ("S1") is only a lookup key.
		read_saved_text: (args) =>
			savedTextReadDescriptor(
				args,
				ctx.getSavedText?.(savedTextOrdinalFromArgs(args)) ?? null
			),
		get_onto_milestone_details: (args) => ({
			action: 'Loading milestone',
			target: resolveEntityName('milestone', args?.milestone_id)
		}),
		get_onto_risk_details: (args) => ({
			action: 'Loading risk',
			target: resolveEntityName('risk', args?.risk_id)
		}),
		create_onto_document: (args) => ({
			action: 'Creating document',
			target: args?.title || args?.name
		}),
		create_onto_milestone: (args) => ({
			action: 'Creating milestone',
			target: args?.title || args?.name
		}),
		create_onto_risk: (args) => ({
			action: 'Creating risk',
			target: args?.title || args?.name
		}),
		update_onto_document: (args) => ({
			action: 'Updating document',
			target: buildEntityTarget(
				args?.document_title ?? args?.title,
				args?.document_id,
				'document'
			)
		}),
		update_onto_milestone: (args) => ({
			action: 'Updating milestone',
			target: buildEntityTarget(
				args?.milestone_title ?? args?.title,
				args?.milestone_id,
				'milestone'
			)
		}),
		update_onto_risk: (args) => ({
			action: 'Updating risk',
			target: buildEntityTarget(args?.risk_title ?? args?.title, args?.risk_id, 'risk')
		}),
		delete_onto_document: (args) => ({
			action: 'Deleting document',
			target: resolveEntityName('document', args?.document_id)
		}),
		delete_onto_project: (args) => ({
			action: 'Deleting project',
			target: resolveEntityName('project', args?.project_id)
		}),
		delete_onto_milestone: (args) => ({
			action: 'Deleting milestone',
			target: resolveEntityName('milestone', args?.milestone_id)
		}),
		delete_onto_risk: (args) => ({
			action: 'Deleting risk',
			target: resolveEntityName('risk', args?.risk_id)
		}),
		list_task_documents: (args) => ({
			action: 'Listing task documents',
			target: resolveEntityName('task', args?.task_id)
		}),
		create_task_document: (args) => ({
			action: 'Attaching document to task',
			target: resolveEntityName('task', args?.task_id)
		}),
		get_document_tree: (args) => ({
			action: 'Loading document tree',
			target: resolveEntityName('project', args?.project_id)
		}),
		move_document_in_tree: (args) => ({
			action: 'Moving document in tree',
			target: resolveEntityName('document', args?.document_id)
		}),
		search_onto_assets: (args) => ({
			action: 'Searching files',
			target: searchTarget(args)
		}),
		get_onto_asset: () => ({ action: 'Opening file' }),
		read_onto_asset_pages: (args) => ({
			action: 'Reading PDF',
			target:
				typeof args?.start_page === 'number'
					? typeof args?.end_page === 'number' && args.end_page > args.start_page
						? `pages ${args.start_page} to ${args.end_page}`
						: `page ${args.start_page}`
					: undefined
		}),
		update_onto_asset: (args) => ({
			action:
				typeof args?.document_id === 'string'
					? 'Filing image'
					: args?.document_id === null
						? 'Moving image to the Images shelf'
						: 'Updating image',
			target:
				typeof args?.document_id === 'string'
					? resolveEntityName('document', args.document_id)
					: normalizeEntityLabel(args?.caption)
		}),
		get_document_path: (args) => ({
			action: 'Loading document path',
			target: resolveEntityName('document', args?.document_id)
		}),
		// BuildOS Tables (2026-10-04). Plain words: table, rows, columns.
		get_onto_table_details: (args) => ({
			action: 'Opening table',
			target: resolveEntityName('document', args?.table_id)
		}),
		read_table_rows: (args) => ({
			action: tableReadAction(args),
			target: resolveEntityName('document', args?.table_id)
		}),
		create_onto_table: (args) => ({
			action: 'Creating table',
			target: args?.title || args?.name
		}),
		update_onto_table: (args) => ({
			action: tableUpdateAction(args),
			target: buildEntityTarget(args?.title, args?.table_id, 'document')
		}),
		update_onto_table_rows: (args) => ({
			action: tableRowsAction(args),
			target: resolveEntityName('document', args?.table_id)
		}),
		get_onto_project_graph: (args) => ({
			action: 'Loading project graph',
			target: resolveEntityName('project', args?.project_id)
		}),
		get_project_cleanup: (args) => ({
			action: 'Checking project cleanup',
			target: resolveEntityName('project', args?.project_id)
		}),
		reorganize_onto_project_graph: (args) => ({
			action: 'Reorganizing project graph',
			target: resolveEntityName('project', args?.project_id)
		}),
		link_onto_entities: (args) => ({
			action: 'Linking entities',
			target: resolveEntityName(args?.src_kind as OntologyEntityKind, args?.src_id)
		}),
		unlink_onto_edge: (args) => ({
			action: 'Unlinking entities',
			target: resolveEntityName(args?.src_kind as OntologyEntityKind, args?.src_id)
		}),
		get_entity_relationships: (args) => ({
			action: 'Loading relationships',
			target: linkedEntityTarget(args)
		}),
		get_linked_entities: (args) => ({
			action: 'Loading linked entities',
			target: linkedEntityTarget(args)
		}),
		get_field_info: (args) => ({
			action: 'Loading field guidance',
			target: fieldInfoTarget(args)
		}),
		get_workspace_overview: () => ({
			action: 'Loading workspace overview'
		}),
		get_project_overview: (args) => ({
			action: 'Loading project overview',
			target: resolveProjectTarget(args)
		}),
		search_user_contacts: (args) => ({
			action: 'Searching contacts',
			target: contactTarget(args)
		}),
		upsert_user_contact: (args) => ({
			action: 'Updating contact',
			target: contactTarget(args)
		}),
		list_user_contact_candidates: (args) => ({
			action: 'Listing contact candidates',
			target: firstDisplayLabel(args?.status)
		}),
		resolve_user_contact_candidate: (args) => ({
			action: 'Resolving contact candidate',
			target: firstDisplayLabel(args?.action, args?.candidate_id)
		}),
		link_user_contact: (args) => ({
			action: 'Linking contact',
			target: firstDisplayLabel(args?.link_type, args?.entity_type)
		}),
		domain_search: (args) => ({
			action: 'Searching domains',
			target: searchWithScopeTarget(args)
		}),
		domain_load: (args) => ({
			action: 'Loading domain',
			target: loadTarget(args, 'domain', 'domain_id', 'id')
		}),
		outcome_card_search: (args) => ({
			action: 'Searching outcome cards',
			target: searchWithScopeTarget(args)
		}),
		outcome_card_load: (args) => ({
			action: 'Loading outcome card',
			target: loadTarget(args, 'outcomeCard', 'outcome_card', 'id')
		}),
		work_capability_search: (args) => ({
			action: 'Searching outcome cards',
			target: searchWithScopeTarget(args, { capabilityKey: 'workCapability' })
		}),
		work_capability_load: (args) => ({
			action: 'Loading outcome card',
			target: loadTarget(args, 'workCapability', 'work_capability', 'outcomeCard', 'id')
		}),
		skill_search: (args) => ({
			action: 'Searching skills',
			target: searchWithScopeTarget(args)
		}),
		resource_search: (args) => ({
			action: 'Searching resources',
			target: searchWithScopeTarget(args)
		}),
		resource_load: (args) => ({
			action: 'Loading resource',
			target: loadTarget(args, 'resource', 'resource_id', 'id')
		}),
		skill_reference_load: (args) => ({
			action: 'Loading skill reference',
			target: skillReferenceTarget(args)
		}),
		tool_search: (args) => ({
			action: 'Searching tools',
			target: firstDisplayLabel(args?.query, args?.capability, args?.entity, args?.group)
		}),
		tool_schema: (args) => ({
			action: 'Loading tool schema',
			target: firstDisplayLabel(args?.op)
		}),
		web_search: (args) => ({
			action: 'Searching web',
			target: args?.query
		}),
		web_visit: (args) => ({
			action: 'Visiting web page',
			target: webVisitTarget(args)
		}),
		web_navigate: (args) => ({
			action: 'Navigating web',
			target: webNavigateTarget(args)
		}),
		libri_overview: (args) => ({
			action: 'Loading Libri overview',
			target: joinDisplayParts(args?.domain, args?.include_domains ?? args?.includeDomains)
		}),
		libri_search_capabilities: (args) => ({
			action: 'Searching Libri capabilities',
			target: libriCapabilityTarget(args)
		}),
		libri_get_capability_schema: (args) => ({
			action: 'Loading Libri capability schema',
			target: libriCapabilityTarget(args)
		}),
		resolve_libri_resource: (args) => ({
			action: 'Resolving library resource',
			target: libriCapabilityTarget(args)
		}),
		query_libri_library: (args) => ({
			action: 'Querying library',
			target:
				libriCapabilityTarget(args) ??
				firstDisplayLabel(args?.query, args?.category, args?.action)
		}),
		list_corsair_mcp_tools: () => ({
			action: 'Listing Corsair tools'
		}),
		call_corsair_mcp_tool: (args) => ({
			action: 'Calling Corsair tool',
			target: corsairToolTarget(args)
		}),
		tag_onto_entity: (args) => ({
			action: 'Tagging entity',
			target: buildEntityTarget(
				args?.entity_name ?? args?.title ?? args?.name,
				args?.entity_id,
				args?.entity_type as OntologyEntityKind
			)
		}),
		get_buildos_overview: () => ({
			action: 'Loading BuildOS overview'
		}),
		get_buildos_usage_guide: () => ({
			action: 'Loading BuildOS usage guide'
		}),
		delegate_task: (args) => ({
			action: args?.schedule ? 'Scheduling a background job' : 'Delegating background agent',
			target: delegatedTaskTarget(args)
		}),
		commit_change_set: (args) => ({
			action: 'Committing agent change set',
			target: changeSetTarget(args)
		}),
		fetch_project_data: (args) => ({
			action: 'Fetching project',
			target: buildEntityTarget(args.project_name, args.project_id, 'project')
		}),
		search_tasks: (args) => ({
			action: 'Searching tasks',
			target: args.query
		}),
		get_calendar_events: (args) => ({
			action: 'Loading calendar',
			target: args.date
		}),
		get_external_account_status: (args) => ({
			action: 'Checking connected account',
			target: args?.email_address ?? args?.emailAddress
		}),
		request_email_account_connection: (args) => ({
			action: 'Preparing Gmail connection',
			target: args?.email_address ?? args?.emailAddress
		}),
		list_email_accounts: () => ({
			action: 'Listing connected inboxes'
		}),
		scan_email_inbox: (args) => ({
			action: 'Scanning inbox for relevant email',
			target:
				typeof args?.looking_for === 'string' && args.looking_for.trim()
					? args.looking_for.trim().slice(0, 60)
					: (SCAN_WINDOW_LABELS[args?.window as string] ?? 'today')
		}),
		search_email_messages: () => ({
			action: 'Searching connected inboxes'
		}),
		get_email_message: () => ({
			action: 'Opening email message'
		}),
		list_calendar_events: (args) => ({
			action: 'Listing calendar events',
			target:
				formatCalendarRangeTarget(args) ||
				resolveEntityName('project', args?.project_id) ||
				args?.calendar_scope
		}),
		get_calendar_event_details: (args) => ({
			action: 'Loading calendar event',
			target: resolveEntityName('event', args?.onto_event_id || args?.event_id)
		}),
		create_calendar_event: (args) => ({
			action: 'Creating calendar event',
			target: args?.title
		}),
		update_calendar_event: (args) => ({
			action: 'Updating calendar event',
			target: resolveEntityName('event', args?.onto_event_id || args?.event_id)
		}),
		delete_calendar_event: (args) => ({
			action: 'Deleting calendar event',
			target: resolveEntityName('event', args?.onto_event_id || args?.event_id)
		}),
		get_project_calendar: (args) => ({
			action: 'Loading project calendar',
			target: resolveEntityName('project', args?.project_id)
		}),
		set_project_calendar: (args) => ({
			action: 'Updating project calendar',
			target: resolveEntityName('project', args?.project_id)
		})
	};

	// -------------------------------------------------------------------------
	// Formatters
	// -------------------------------------------------------------------------

	function normalizeToolDisplayPayload(
		toolName: string,
		argsJson: string | Record<string, any>
	): NormalizedToolDisplay {
		return {
			toolName,
			args: argsJson,
			originalToolName: toolName
		};
	}

	function describeToolDisplay(
		toolName: string,
		args: Record<string, any> | null | undefined,
		opts?: {
			resultRecord?: Record<string, any> | null;
			genericPrefix?: boolean;
			gatewayOp?: string | null;
		}
	): ToolDisplayDescriptor | null {
		const argsObj = (args ?? {}) as Record<string, any>;
		const formatter = TOOL_DISPLAY_FORMATTERS[toolName];

		// A restored read of a saved text: the stored trace keeps its label and file names
		// (never the text), and they decide the verb as well as the target.
		if (toolName === 'read_saved_text' && opts?.resultRecord) {
			const info =
				savedTextActivityInfoFromRecord(opts.resultRecord) ??
				ctx.getSavedText?.(savedTextOrdinalFromArgs(argsObj)) ??
				null;
			const descriptor = savedTextReadDescriptor(argsObj, info);
			const target = opts.genericPrefix
				? suppressRawLabel(descriptor.target)
				: descriptor.target;
			return { action: descriptor.action, target: target ?? undefined };
		}

		if (formatter) {
			const descriptor = formatter(argsObj);
			let target = descriptor.target;
			const resultRecord = opts?.resultRecord;
			// The 3 tools whose display name lives in the RESULT payload, not the args.
			// Cache-free (restored) the args-only formatter can't resolve it, so fall
			// back to (or, for section reads, prefer) the persisted result record.
			if (resultRecord) {
				if (toolName === 'get_project_overview') {
					target = target ?? extractGenericTarget(resultRecord);
				} else if (toolName === 'get_document_outline') {
					target = target ?? documentTitleFromRecords(argsObj, resultRecord);
				} else if (toolName === 'read_document_section') {
					target = documentSectionFromRecords(argsObj, resultRecord) ?? target;
				}
			}
			// Restored path only: normalize + drop bare UUIDs so ids never leak into
			// labels. The live path passes no opts, so its output stays byte-identical.
			if (opts?.genericPrefix) {
				target = suppressRawLabel(target);
			}
			return { action: descriptor.action, target: target ?? undefined };
		}

		if (opts?.genericPrefix) {
			const generic = genericPrefixDescriptor(toolName, opts.gatewayOp);
			if (!generic) return null;
			const target =
				extractGenericTarget(argsObj) ??
				(opts.resultRecord ? extractGenericTarget(opts.resultRecord) : undefined);
			return { action: generic.action, target: target ?? undefined };
		}

		return null;
	}

	function plainLine(text: string, tone: ToolActivityTone, error?: string): ToolActivityLine {
		return { verb: text, tone, text, ...(error ? { error } : {}) };
	}

	function formatToolLine(
		toolName: string,
		argsJson: string | Record<string, any>,
		status: 'pending' | 'completed' | 'awaiting_user' | 'failed',
		errorMessage?: string
	): ToolActivityLine {
		const errorSuffix = status === 'failed' ? formatErrorSuffix(errorMessage) : '';
		const error = status === 'failed' ? errorMessage || undefined : undefined;
		const tone: ToolActivityTone =
			status === 'pending'
				? 'pending'
				: status === 'failed'
					? 'failed'
					: status === 'awaiting_user'
						? 'awaiting'
						: 'done';
		if (toolName === 'skill_load') {
			const skillPath = extractSkillPathFromSkillLoadArgs(argsJson);
			if (status === 'pending') {
				return plainLine(
					skillPath
						? formatSkillActivityContent({
								type: 'skill_activity',
								action: 'requested',
								path: skillPath,
								via: 'skill_load'
							})
						: 'Loading skill',
					tone
				);
			}
			if (status === 'completed') {
				return plainLine(
					skillPath
						? formatSkillActivityContent({
								type: 'skill_activity',
								action: 'loaded',
								path: skillPath,
								via: 'skill_load'
							})
						: 'Skill loaded',
					tone
				);
			}
			return {
				verb: 'Failed to load skill',
				...(skillPath ? { target: skillPath } : {}),
				tone,
				...(error ? { error } : {}),
				text: skillPath
					? `Failed to load skill ${skillPath}${errorSuffix}`
					: `Failed to load skill${errorSuffix}`
			};
		}

		const unknownToolLine = (): ToolActivityLine => {
			if (status === 'pending') return plainLine(`Using tool: ${toolName}`, tone);
			if (status === 'completed') return plainLine(`Tool ${toolName} completed`, tone);
			if (status === 'awaiting_user')
				return plainLine(`Tool ${toolName} needs your choice`, tone);
			return {
				...plainLine(`Tool ${toolName} failed`, tone, error),
				text: `Tool ${toolName} failed${errorSuffix}`
			};
		};

		if (!TOOL_DISPLAY_FORMATTERS[toolName]) return unknownToolLine();

		let descriptor: ToolDisplayDescriptor | null;
		try {
			const args = typeof argsJson === 'string' ? JSON.parse(argsJson) : argsJson;
			descriptor = describeToolDisplay(toolName, args);
		} catch (e) {
			if (ctx.isDev) {
				console.error('[AgentChat] Error parsing tool arguments:', e);
			}
			return plainLine(`Using tool: ${toolName}`, tone);
		}
		// Unreachable while the formatter exists; preserves the unknown-tool contract.
		if (!descriptor) return unknownToolLine();

		const { action, target } = descriptor;
		const verb =
			status === 'pending'
				? action
				: status === 'completed'
					? toPastTenseAction(action)
					: status === 'awaiting_user'
						? toAwaitingChoiceVerb(action)
						: `Failed to ${toFailureAction(action)}`;
		let text: string;
		if (!target) {
			text = status === 'pending' ? `${verb}...` : `${verb}${errorSuffix}`;
		} else if (UNQUOTED_TARGET_TOOLS.has(toolName)) {
			text = `${verb}: ${target}${errorSuffix}`;
		} else {
			text = `${verb}: "${target}"${errorSuffix}`;
		}
		return {
			verb,
			...(target ? { target } : {}),
			...(target && QUERY_TARGET_TOOLS.has(toolName) ? { quoted: true } : {}),
			tone,
			...(error ? { error } : {}),
			text
		};
	}

	function formatToolMessage(
		toolName: string,
		argsJson: string | Record<string, any>,
		status: 'pending' | 'completed' | 'awaiting_user' | 'failed',
		errorMessage?: string
	): string {
		return formatToolLine(toolName, argsJson, status, errorMessage).text;
	}

	// -------------------------------------------------------------------------
	// Mutation tracking
	// -------------------------------------------------------------------------

	function safeParseArgs(argsJson: string | Record<string, unknown> | undefined) {
		if (!argsJson) return {};
		if (typeof argsJson === 'string') {
			try {
				return JSON.parse(argsJson) as Record<string, unknown>;
			} catch (e) {
				if (ctx.isDev) {
					console.warn('[AgentChat] Failed to parse tool args for mutation tracking', e);
				}
				return {};
			}
		}
		return argsJson;
	}

	function resolveProjectId(
		args: Record<string, unknown>,
		toolResult?: { result?: any; data?: any }
	): string | undefined {
		const argsProjectId = args?.project_id;
		if (typeof argsProjectId === 'string' && argsProjectId.length > 0) {
			return argsProjectId;
		}

		// `result` is the canonical payload field; `data` is the legacy alias
		// removed from the wire 2026-06-10.
		const data = toolResult?.result ?? toolResult?.data;
		const dataProjectId =
			data?.project_id ??
			data?.project?.id ??
			data?.task?.project_id ??
			data?.goal?.project_id ??
			data?.plan?.project_id ??
			data?.document?.project_id ??
			data?.milestone?.project_id ??
			data?.risk?.project_id ??
			data?.event?.project_id;
		if (typeof dataProjectId === 'string' && dataProjectId.length > 0) {
			return dataProjectId;
		}

		if (isProjectContext(ctx.getContextType()) && ctx.getEntityId()) {
			return ctx.getEntityId();
		}

		return undefined;
	}

	function resolveDocumentMutationId(
		toolName: string,
		args: Record<string, unknown>,
		toolResult?: { result?: any; data?: any }
	): string | undefined {
		if (!DOCUMENT_MUTATION_TOOLS.has(toolName)) return undefined;

		const payload = toolResult?.result ?? toolResult?.data;
		const nestedResult =
			payload?.result && typeof payload.result === 'object' ? payload.result : undefined;
		const candidates = [
			args.document_id,
			args.documentId,
			TABLE_MUTATION_TOOLS.has(toolName) ? args.table_id : undefined,
			payload?.document?.id,
			payload?.document_id,
			payload?.entity_id,
			nestedResult?.document?.id,
			nestedResult?.document_id
		];

		for (const candidate of candidates) {
			const id = normalizeEntityLabel(candidate);
			if (id) return id;
		}
		return undefined;
	}

	function extractCreatedEntity(
		toolName: string | undefined,
		argsJson: string | Record<string, unknown> | undefined,
		toolResult: unknown
	): CreatedEntityRef | null {
		const base = extractCreatedEntityFromResult(toolName, argsJson, toolResult);
		if (!base) return null;

		// Live-path enrichment the standalone can't do: fall back to the name cache and
		// the current project context when the result payload was thin.
		const args = safeParseArgs(argsJson);
		const name =
			base.name !== 'Untitled'
				? base.name
				: (resolveEntityName(base.kind as OntologyEntityKind, base.id) ?? base.name);
		const projectId =
			base.projectId ??
			(base.kind === 'project'
				? base.id
				: (resolveProjectId(
						args,
						(toolResult ?? undefined) as { result?: any; data?: any }
					) ?? null));

		return { ...base, name, projectId };
	}

	function recordDataMutation(
		toolName: string | undefined,
		argsJson: string | Record<string, unknown> | undefined,
		success: boolean,
		toolResult?: { result?: any; data?: any },
		metadata?: { turnId?: string | null }
	): void {
		if (!toolName || !success || !MUTATION_TRACKED_TOOLS_SET.has(toolName)) return;

		const resultPayload = toolResult?.result ?? toolResult?.data;
		if (toolName === 'create_onto_project' && resultPayload?.clarifications?.length) {
			return;
		}
		if (
			resultPayload?.requires_user_action === true ||
			resultPayload?.status === 'already_moved'
		) {
			return;
		}

		const args = safeParseArgs(argsJson);
		const projectId = resolveProjectId(args, toolResult);
		const projectIds = new Set(projectId ? [projectId] : []);

		mutationCount += 1;
		if (projectId) {
			mutatedProjectIds.add(projectId);
		}

		const documentId = resolveDocumentMutationId(toolName, args, toolResult);
		if (documentId) {
			ctx.onDocumentMutation?.({
				entityKind: 'document',
				entityId: documentId,
				projectId: projectId ?? null,
				toolName,
				turnId: metadata?.turnId ?? null
			});
		}

		if (toolName === 'move_onto_task') {
			for (const candidate of [
				args.expected_source_project_id,
				args.destination_project_id
			]) {
				if (typeof candidate === 'string' && candidate.length > 0) {
					mutatedProjectIds.add(candidate);
					projectIds.add(candidate);
				}
			}
		}

		const match =
			/^(create|update|delete|move)_onto_(project|task|document|goal|plan|milestone|risk)$/.exec(
				toolName
			);
		const entityKind: DataMutation['entityKind'] = match
			? (match[2] as DataMutation['entityKind'])
			: toolName === 'create_task_document' ||
				  toolName === 'move_document_in_tree' ||
				  TABLE_MUTATION_TOOLS.has(toolName)
				? 'document'
				: /^(create|update|delete)_calendar_event$/.test(toolName)
					? 'event'
					: null;
		const operation = (match?.[1] ?? toolName.split('_')[0]) as DataMutation['operation'];
		const payload = resultPayload?.result ?? resultPayload;
		const entityId =
			entityKind === 'document'
				? documentId
				: entityKind
					? [
							args[`${entityKind}_id`],
							payload?.[entityKind]?.id,
							payload?.[`${entityKind}_id`],
							payload?.entity_id,
							payload?.id
						]
							.map(normalizeEntityLabel)
							.find(Boolean)
					: undefined;
		mutations.push({
			entityKind,
			entityId: entityId ?? null,
			operation: ['create', 'update', 'delete', 'move'].includes(operation)
				? operation
				: 'other',
			projectIds: Array.from(projectIds)
		});
	}

	function resetMutationTracking(): void {
		mutationCount = 0;
		mutatedProjectIds.clear();
		mutations.length = 0;
	}

	function buildMutationSummary(
		extra: Pick<DataMutationSummary, 'hasMessagesSent' | 'sessionId'>
	): DataMutationSummary {
		return {
			hasChanges: mutationCount > 0,
			totalMutations: mutationCount,
			affectedProjectIds: Array.from(mutatedProjectIds),
			mutations: mutations.slice(),
			hasMessagesSent: extra.hasMessagesSent,
			sessionId: extra.sessionId ?? null,
			contextType: ctx.getContextType() ?? null,
			entityId: ctx.getEntityId() ?? null
		};
	}

	// -------------------------------------------------------------------------
	// Side-effect: toast
	// -------------------------------------------------------------------------

	function showToolResultToast(
		toolName: string,
		argsJson: string | Record<string, unknown>,
		success: boolean
	): void {
		if (!DATA_MUTATION_TOOLS_SET.has(toolName)) return;
		const toast = ctx.toast;
		if (!toast) return;

		const formatter = TOOL_DISPLAY_FORMATTERS[toolName];
		if (!formatter) return;

		try {
			const args = typeof argsJson === 'string' ? JSON.parse(argsJson) : argsJson;
			const { action, target } = formatter(args);
			const pastTense = toPastTenseAction(action);

			if (success) {
				const message = target ? `${pastTense}: "${target}"` : pastTense;
				toast.success(message);
			} else {
				const failureAction = toFailureAction(action);
				const message = target
					? `Failed to ${failureAction}: "${target}"`
					: `Failed to ${failureAction}`;
				toast.error(message);
			}
		} catch (e) {
			if (ctx.isDev) {
				console.error('[AgentChat] Error showing tool result toast:', e);
			}
		}
	}

	function showDocumentChangeToast(change: DocumentChangeReceipt): void {
		const toast = ctx.toast;
		if (!toast) return;
		if (toast.documentChange) {
			toast.documentChange(change);
			return;
		}
		const title = change.title?.trim();
		toast.success(title ? `Updated document: "${title}"` : 'Updated document');
	}

	function showTableChangeToast(change: TableChangeReceipt): void {
		ctx.toast?.success(buildTableChangeToastMessage(change));
	}

	return {
		formatToolMessage,
		formatToolLine,
		describeToolDisplay,
		formatErrorMessage,
		normalizeToolDisplayPayload,
		cacheEntityName,
		resolveEntityName,
		indexEntitiesFromPayload,
		indexEntitiesFromToolResult,
		extractCreatedEntity,
		recordDataMutation,
		resetMutationTracking,
		buildMutationSummary,
		showToolResultToast,
		showDocumentChangeToast,
		showTableChangeToast,
		MUTATION_TRACKED_TOOLS: MUTATION_TRACKED_TOOLS_SET,
		DATA_MUTATION_TOOLS: DATA_MUTATION_TOOLS_SET
	};
}

// Re-export helpers that some tests may want without a factory
export {
	formatErrorMessage,
	formatCalendarDateLabel,
	formatDateOnlyLabel,
	formatExplicitTimezoneDateLabel,
	normalizeCalendarTimeZone,
	toPastTenseAction,
	toFailureAction
};
