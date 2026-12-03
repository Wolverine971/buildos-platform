// apps/web/src/lib/server/project-suggestion-actions.service.ts
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import {
	isValidUUID,
	type BuildosAgentAllowedOp,
	type Json,
	type LoopOperation,
	type ProjectSuggestion,
	type ProjectSuggestionDecisionChoice,
	type ProjectSuggestionFeedback,
	type ProjectSuggestionResult
} from '@buildos/shared-types';
import {
	runGatewayWriteOp,
	type GatewayWriteOpResult,
	type TaskSyncPort
} from '@buildos/shared-agent-ops/gateway/op-execution-gateway';
import { assertNoDurableTextViolations } from '@buildos/agentic-chat-runtime/loop';
import {
	quarantineProjectSuggestionInboxItem,
	readDocumentArchiveChildrenMode,
	readProjectSuggestionStructuralFingerprint,
	syncInboxItemForProjectAudit,
	syncInboxItemForProjectSuggestion,
	verifyProjectSuggestionIntegrity,
	type DocumentArchiveChildrenMode,
	type ProjectCleanupOperationTool,
	type ProjectSuggestionIntegrityCode
} from '@buildos/shared-agent-ops';
import { archiveDocumentInTree } from '$lib/services/ontology/doc-structure.service';
import { logUpdateAsync } from '$lib/services/async-activity-logger';
import { archiveTaskCanonical } from '$lib/server/task-archive.service';
import { buildSuggestionReceipt } from '$lib/server/suggestion-receipt';
import { isProjectSuggestionFresh } from '$lib/server/project-loop-snapshot.service';
import { decisionChoiceStamp } from '@buildos/shared-agent-ops/project-cleanup';
import { finalizeProjectLoopRunIfComplete } from '$lib/server/project-loop-run.service';
import { captureServerEvent } from '$lib/server/posthog';
import { runAfterResponse } from '$lib/server/background';
import { recordFreshnessBundleOutcome } from '$lib/server/freshness-radar.service';

type AnySupabase = any;

/** `choose`: pick one answer on a decision card (audit, 2026-12-03); needs `choiceId`. */
export type ProjectSuggestionDecisionAction = 'approve' | 'address' | 'dismiss' | 'choose';

/** What the owner chose on a decision card, read from the stored decision only. */
function storedDecisionChoice(
	preview: unknown,
	choiceId: string | null | undefined
): ProjectSuggestionDecisionChoice | null {
	const decision = isJsonObject(preview) ? preview.decision : null;
	if (!isJsonObject(decision) || !Array.isArray(decision.choices) || !choiceId) return null;
	const choice = decision.choices.find(
		(candidate) => isJsonObject(candidate) && candidate.id === choiceId
	);
	if (!isJsonObject(choice)) return null;
	return {
		id: choiceId,
		label: typeof choice.label === 'string' ? choice.label : choiceId,
		description: typeof choice.description === 'string' ? choice.description : null,
		does: typeof choice.does === 'string' ? choice.does : '',
		operations: Array.isArray(choice.operations) ? (choice.operations as LoopOperation[]) : [],
		undo_operations: Array.isArray(choice.undo_operations)
			? (choice.undo_operations as LoopOperation[])
			: [],
		...(choice.keep === true ? { keep: true } : {})
	};
}

/** Every answer's changes on a stored decision card, in order: what the audit stamped. */
function storedDecisionOperations(preview: unknown): LoopOperation[] {
	const decision = isJsonObject(preview) ? preview.decision : null;
	if (!isJsonObject(decision) || !Array.isArray(decision.choices)) return [];
	return decision.choices.flatMap((choice) =>
		isJsonObject(choice) && Array.isArray(choice.operations)
			? (choice.operations as LoopOperation[])
			: []
	);
}

export type ProjectSuggestionDecisionOutcome =
	| {
			ok: true;
			suggestion: Record<string, unknown>;
			result?: ProjectSuggestionResult;
			alreadyDecided?: boolean;
			superseded?: boolean;
	  }
	| {
			ok: false;
			status: number;
			message: string;
			/** Set when approval stopped at the integrity check. */
			code?: ProjectSuggestionIntegrityCode;
	  };

/**
 * Suggestion-lifecycle telemetry (audit Tier 1 #6). Pairs with the worker's
 * `project_suggestion_generated` so we can see whether the loop's output is
 * accepted, dismissed, superseded by staleness, or fails on apply. Never throws.
 */
function emitSuggestionDecisionEvent(
	userId: string,
	event:
		| 'project_suggestion_accepted'
		| 'project_suggestion_addressed'
		| 'project_suggestion_dismissed'
		| 'project_suggestion_superseded_freshness'
		| 'project_suggestion_application_failed',
	suggestion: Record<string, unknown>,
	extra?: Record<string, unknown>
): void {
	runAfterResponse(
		captureServerEvent(userId, event, {
			project_id: suggestion.project_id ?? null,
			suggestion_id: suggestion.id ?? null,
			run_id: suggestion.run_id ?? null,
			kind: suggestion.kind ?? null,
			risk_tier: suggestion.risk_tier ?? null,
			...extra
		}),
		`suggestion telemetry ${event}`
	);
}

async function syncProjectSuggestionInboxItemNow(
	suggestion: Record<string, unknown>
): Promise<void> {
	try {
		const admin = createAdminSupabaseClient();
		await syncInboxItemForProjectSuggestion({
			supabase: admin as any,
			suggestion
		});
	} catch (error) {
		console.warn(
			`[AI Inbox] Failed to sync project suggestion ${suggestion.id}:`,
			error instanceof Error ? error.message : error
		);
	}
}

async function syncProjectAuditInboxItem(audit: Record<string, unknown>): Promise<void> {
	try {
		const admin = createAdminSupabaseClient();
		await syncInboxItemForProjectAudit({
			supabase: admin as any,
			audit
		});
	} catch (error) {
		console.warn(
			`[AI Inbox] Failed to sync project audit ${audit.id}:`,
			error instanceof Error ? error.message : error
		);
	}
}

async function loadSuggestion(params: {
	supabase: AnySupabase;
	projectId: string;
	suggestionId: string;
}): Promise<Record<string, unknown> | null> {
	const { data, error } = await params.supabase
		.from('project_suggestions')
		.select('*')
		.eq('id', params.suggestionId)
		.eq('project_id', params.projectId)
		.maybeSingle();
	if (error) throw error;
	return data ?? null;
}

async function loadRunChatSessionId(params: {
	supabase: AnySupabase;
	runId: string;
}): Promise<string | null> {
	const { data, error } = await params.supabase
		.from('project_loop_runs')
		.select('chat_session_id')
		.eq('id', params.runId)
		.maybeSingle();
	if (error) throw error;
	return typeof data?.chat_session_id === 'string' ? data.chat_session_id : null;
}

async function loadVerifiedInboxStructuralFingerprint(params: {
	supabase: AnySupabase;
	suggestionId: string;
}): Promise<string | null> {
	const { data, error } = await params.supabase
		.from('inbox_items')
		.select('source_status')
		.eq('source_type', 'project_suggestion')
		.eq('source_ref_id', params.suggestionId)
		.maybeSingle();
	if (error) throw error;
	return readProjectSuggestionStructuralFingerprint(data?.source_status);
}

const FEEDBACK_REASONS = new Set<ProjectSuggestionFeedback['reason']>([
	'not_relevant',
	'wrong_evidence',
	'intentional',
	'too_risky',
	'other'
]);
const UNRESOLVED_AUDIT_SUGGESTION_STATUSES = new Set([
	'pending',
	'approved',
	'delegated',
	'failed'
]);

function sanitizeFeedback(value: unknown): ProjectSuggestionFeedback | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	const reason = FEEDBACK_REASONS.has(record.reason as ProjectSuggestionFeedback['reason'])
		? (record.reason as ProjectSuggestionFeedback['reason'])
		: undefined;
	const note =
		typeof record.note === 'string' && record.note.trim()
			? record.note.trim().slice(0, 1000)
			: undefined;
	if (!reason && !note) return null;
	return {
		...(reason ? { reason } : {}),
		...(note ? { note } : {}),
		created_at: new Date().toISOString()
	};
}

function linkedSuggestionStatus(link: Record<string, unknown>): string | null {
	const nested = link.project_suggestions;
	if (Array.isArray(nested)) {
		const first = nested[0];
		return first && typeof first === 'object'
			? typeof (first as Record<string, unknown>).status === 'string'
				? ((first as Record<string, unknown>).status as string)
				: null
			: null;
	}
	if (nested && typeof nested === 'object') {
		const status = (nested as Record<string, unknown>).status;
		return typeof status === 'string' ? status : null;
	}
	return null;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// Loop operation replay (suggestion approval + freshness undo)
// ---------------------------------------------------------------------------

/**
 * The only stored operations approval and undo may replay, each mapped to the
 * reviewed gateway op it runs as. This is the complete set of tools the
 * producers emit, inverses included:
 *   - project-loop generators (apps/worker/src/workers/project-loop/generators.ts
 *     `allowedTools` + `docMoveUndoOperations` / `outdatedFlagUndoOperations` /
 *     `taskConflictUndoOperations`): move_document_in_tree, update_onto_document,
 *     update_onto_task;
 *   - freshness radar (apps/worker/src/workers/freshness-radar/combine.ts `toolFor`
 *     + `undoPayloadFor` / `draftUndoOperation`): update_onto_task, update_onto_goal,
 *     update_onto_milestone;
 *   - the Project cleanup change set (Tasker 112): update_onto_project here, plus
 *     the two archives in REPLAYABLE_ARCHIVE_OPERATION_TOOLS.
 * Together they equal the set Project Review's integrity check can resolve
 * (packages/shared-agent-ops/src/proposal-context/verify-operations.ts). No
 * deletes, calendar, email, or external tools: anything else is refused before
 * any write.
 */
export const REPLAYABLE_LOOP_OPERATION_OPS = Object.freeze({
	update_onto_task: 'onto.task.update',
	update_onto_document: 'onto.document.update',
	update_onto_goal: 'onto.goal.update',
	update_onto_milestone: 'onto.milestone.update',
	move_document_in_tree: 'onto.document.tree.move',
	update_onto_project: 'onto.project.update'
} as const satisfies Record<string, BuildosAgentAllowedOp>);

/**
 * Archives have no gateway op. They replay through the canonical paths the web
 * app itself uses: the document tree archive (`archiveDocumentInTree`) and the
 * board's task archive (`archiveTaskCanonical`).
 */
export const REPLAYABLE_ARCHIVE_OPERATION_TOOLS = Object.freeze([
	'archive_onto_document',
	'archive_onto_task'
] as const satisfies readonly ProjectCleanupOperationTool[]);

/**
 * Moving a task to another of the owner's projects (audit decision cards, 2026-12-03). No
 * gateway op: it runs the cross-project Organize mover, which checks edit access to both
 * projects and records an undoable batch.
 */
export const REPLAYABLE_MOVE_TASK_TOOL = 'move_onto_task_to_project' as const;

type GatewayReplayTool = keyof typeof REPLAYABLE_LOOP_OPERATION_OPS;
type ArchiveReplayTool = (typeof REPLAYABLE_ARCHIVE_OPERATION_TOOLS)[number];
type MoveTaskReplayTool = typeof REPLAYABLE_MOVE_TASK_TOOL;

export type ReplayableLoopOperationTool =
	| GatewayReplayTool
	| ArchiveReplayTool
	| MoveTaskReplayTool;

function isArchiveReplayTool(tool: unknown): tool is ArchiveReplayTool {
	return (
		typeof tool === 'string' &&
		(REPLAYABLE_ARCHIVE_OPERATION_TOOLS as readonly string[]).includes(tool)
	);
}

export function isReplayableLoopOperationTool(tool: unknown): tool is ReplayableLoopOperationTool {
	return (
		typeof tool === 'string' &&
		(Object.prototype.hasOwnProperty.call(REPLAYABLE_LOOP_OPERATION_OPS, tool) ||
			isArchiveReplayTool(tool) ||
			tool === REPLAYABLE_MOVE_TASK_TOOL)
	);
}

function unreplayableToolMessage(tool: unknown): string {
	const name = typeof tool === 'string' && tool.trim() ? tool.trim() : '(missing tool)';
	return `Operation ${name} cannot be replayed from a review item; nothing was changed.`;
}

// The fields each legacy tool forwarded to its /api/onto route, so a replay writes
// exactly what approval wrote before. Anything else in stored args is ignored.
const TASK_UPDATE_FIELDS = [
	'task_id',
	'title',
	'description',
	'type_key',
	'state_key',
	'priority',
	'goal_id',
	'supporting_milestone_id',
	'start_at',
	'due_at',
	'props',
	'assignee_actor_ids',
	'assignee_handles'
] as const;
const GOAL_UPDATE_FIELDS = [
	'goal_id',
	'name',
	'description',
	'type_key',
	'state_key',
	'priority',
	'target_date',
	'measurement_criteria',
	'props'
] as const;
const MILESTONE_UPDATE_FIELDS = [
	'milestone_id',
	'title',
	'due_at',
	'state_key',
	'description',
	'props'
] as const;
const DOCUMENT_UPDATE_FIELDS = [
	'document_id',
	'title',
	'type_key',
	'state_key',
	'description',
	'content',
	'edits',
	'section_edits',
	'update_strategy',
	'merge_instructions',
	'props'
] as const;

function pickDefined(
	source: Record<string, unknown>,
	fields: readonly string[]
): Record<string, unknown> {
	const picked: Record<string, unknown> = {};
	for (const field of fields) {
		if (source[field] !== undefined) picked[field] = source[field];
	}
	return picked;
}

/** The legacy document tool accepted nested and renamed fields; keep reading them. */
function documentUpdateArgs(args: Record<string, unknown>): Record<string, unknown> {
	const merged: Record<string, unknown> = { ...args };
	for (const nested of [args.document, args.updates, args.document_update]) {
		if (!isJsonObject(nested)) continue;
		for (const [key, value] of Object.entries(nested)) {
			if (merged[key] === undefined) merged[key] = value;
		}
	}
	if (merged.title === undefined && typeof merged.name === 'string') merged.title = merged.name;
	if (merged.description === undefined && typeof merged.summary === 'string') {
		merged.description = merged.summary;
	}
	if (merged.type_key === undefined && typeof merged.type === 'string') {
		merged.type_key = merged.type;
	}
	if (merged.content === undefined) {
		const body = [merged.body_markdown, merged.body, merged.text, merged.markdown].find(
			(value) => typeof value === 'string'
		);
		if (body !== undefined) merged.content = body;
	}

	const picked = pickDefined(merged, DOCUMENT_UPDATE_FIELDS);
	// An empty or non-object props patch was never sent; the gateway would count it as a change.
	if (!isJsonObject(picked.props) || Object.keys(picked.props).length === 0) delete picked.props;
	return picked;
}

function documentTreeMoveArgs(
	args: Record<string, unknown>,
	projectId: string
): Record<string, unknown> {
	const nestedDocument = isJsonObject(args.document) ? args.document.id : undefined;
	const documentId =
		args.document_id ?? args.id ?? args.doc_id ?? args.documentId ?? nestedDocument;
	const rawParentId = args.new_parent_id ?? args.parent_id ?? args.parentId;
	const rawParentTitle = args.new_parent_title ?? args.parent_title ?? args.new_parent_name;
	const rawPosition = args.new_position ?? args.position;

	let newParentId: string | null = null;
	let newParentTitle: string | null = null;
	if (typeof rawParentId === 'string' && rawParentId.trim()) {
		// A non-UUID parent was always treated as a grouping title.
		if (isValidUUID(rawParentId.trim())) newParentId = rawParentId.trim();
		else newParentTitle = rawParentId.trim();
	}
	if (!newParentId && !newParentTitle && typeof rawParentTitle === 'string') {
		newParentTitle = rawParentTitle.trim() || null;
	}

	return {
		project_id: projectId,
		document_id: documentId,
		new_parent_id: newParentId,
		...(newParentTitle ? { new_parent_title: newParentTitle } : {}),
		new_position: typeof rawPosition === 'number' ? rawPosition : 0
	};
}

const PROJECT_UPDATE_FIELDS = ['name', 'description', 'type_key'] as const;

// ---------------------------------------------------------------------------
// Per-kind argument allow-lists (Project Review audit 2026-11-14, F7)
//
// Two review kinds have exactly one shape of change: a task-conflict suggestion flags a task
// (four loop_* props), and a document-organization suggestion moves a document. The worker
// builds those operations from fixed fields
// (apps/worker/src/workers/project-loop/generators.ts: buildTaskConflictFlagArgs,
// buildDocumentMoveArgs). Replay applies the same lists, so a row stored before that, or
// edited since, cannot carry a status, title, description, date, or a parent named any other
// way into approval. Other kinds (the freshness radar's task updates, drift fixes) keep the
// field lists above.
// ---------------------------------------------------------------------------

/** The only props a task-conflict flag writes. */
const TASK_CONFLICT_PROP_KEYS = [
	'loop_flagged_conflict',
	'loop_conflict_kind',
	'loop_conflict_with_task_id',
	'loop_conflict_reason'
] as const;

/** The only arguments a document-organization move carries, besides the project fence. */
const DOCUMENT_MOVE_ARG_KEYS = ['document_id', 'new_parent_id', 'new_position'] as const;

/**
 * The arguments a suggestion of this kind may replay for this tool, and the names of any
 * stored arguments left out. `undefined`: this kind and tool have no allow-list (replayed as
 * stored). `null`: nothing of the allowed shape is left, so the batch is refused.
 */
function suggestionKindArgs(
	suggestionKind: string | undefined,
	tool: GatewayReplayTool,
	args: Record<string, unknown>
): { args: Record<string, unknown>; dropped: string[] } | null | undefined {
	if (suggestionKind === 'task_conflict' && tool === 'update_onto_task') {
		const storedProps = isJsonObject(args.props) ? args.props : {};
		const props = pickDefined(storedProps, TASK_CONFLICT_PROP_KEYS);
		if (Object.keys(props).length === 0) return null;
		return {
			args: { task_id: args.task_id, props },
			dropped: [
				...Object.keys(args).filter(
					(key) => key !== 'task_id' && key !== 'project_id' && key !== 'props'
				),
				...Object.keys(storedProps)
					.filter((key) => !(TASK_CONFLICT_PROP_KEYS as readonly string[]).includes(key))
					.map((key) => `props.${key}`)
			]
		};
	}
	if (suggestionKind === 'doc_org' && tool === 'move_document_in_tree') {
		const parent = args.new_parent_id;
		// Only an existing document or the top level: never a parent named by title, which
		// the tree move would create.
		if (
			parent !== null &&
			parent !== undefined &&
			!(typeof parent === 'string' && isValidUUID(parent.trim()))
		) {
			return null;
		}
		return {
			args: pickDefined(args, DOCUMENT_MOVE_ARG_KEYS),
			dropped: Object.keys(args).filter(
				(key) =>
					key !== 'project_id' &&
					!(DOCUMENT_MOVE_ARG_KEYS as readonly string[]).includes(key)
			)
		};
	}
	return undefined;
}

function gatewayArgsFor(
	tool: GatewayReplayTool,
	args: Record<string, unknown>,
	projectId: string
): Record<string, unknown> {
	switch (tool) {
		case 'update_onto_project':
			// The fence is the only project a replay may update.
			return { ...pickDefined(args, PROJECT_UPDATE_FIELDS), project_id: projectId };
		case 'update_onto_task':
			return {
				...pickDefined(args, TASK_UPDATE_FIELDS),
				// A replay never creates calendar events unless the operation asked for it.
				calendar_sync: args.calendar_sync === 'auto' ? 'auto' : 'none'
			};
		case 'update_onto_goal':
			return pickDefined(args, GOAL_UPDATE_FIELDS);
		case 'update_onto_milestone':
			return pickDefined(args, MILESTONE_UPDATE_FIELDS);
		case 'update_onto_document':
			return documentUpdateArgs(args);
		case 'move_document_in_tree':
			return documentTreeMoveArgs(args, projectId);
	}
}

type PreparedLoopOperation =
	| {
			tool: GatewayReplayTool;
			op: BuildosAgentAllowedOp;
			args: Record<string, unknown>;
	  }
	| {
			tool: 'archive_onto_document';
			op: null;
			args: { document_id: string; mode: DocumentArchiveChildrenMode };
	  }
	| {
			tool: 'archive_onto_task';
			op: null;
			args: { task_id: string };
	  }
	| {
			tool: MoveTaskReplayTool;
			op: null;
			args: { task_id: string; destination_project_id: string };
	  };

/** Archive arguments, validated before any write; null refuses the whole batch. */
function prepareArchiveOperation(
	tool: ArchiveReplayTool,
	args: Record<string, unknown>
): PreparedLoopOperation | null {
	if (tool === 'archive_onto_task') {
		const taskId = typeof args.task_id === 'string' ? args.task_id.trim() : '';
		return isValidUUID(taskId) ? { tool, op: null, args: { task_id: taskId } } : null;
	}
	const documentId = typeof args.document_id === 'string' ? args.document_id.trim() : '';
	const mode = readDocumentArchiveChildrenMode(args.children);
	return isValidUUID(documentId) && mode
		? { tool, op: null, args: { document_id: documentId, mode } }
		: null;
}

/**
 * Validate the whole batch before anything is written: every tool must be
 * replayable and every operation must target one project, which becomes the
 * gateway's read and write fence.
 */
function prepareLoopOperations(
	operations: readonly LoopOperation[],
	expectedProjectId: string | undefined,
	suggestionKind?: string
):
	| {
			ok: true;
			projectId: string;
			prepared: PreparedLoopOperation[];
			/** Stored arguments a kind's allow-list left out, as `tool.argument`. */
			droppedArgs: string[];
	  }
	| { ok: false; tool: string; error: string } {
	for (const operation of operations) {
		if (!isReplayableLoopOperationTool(operation?.tool)) {
			return {
				ok: false,
				tool: typeof operation?.tool === 'string' ? operation.tool : '(missing tool)',
				error: unreplayableToolMessage(operation?.tool)
			};
		}
		if (!isJsonObject(operation.args)) {
			return {
				ok: false,
				tool: operation.tool,
				error: `Operation ${operation.tool} has no arguments; nothing was changed.`
			};
		}
	}

	// The fence only narrows the gateway's project set; the gateway still resolves
	// the project from the user's memberships and checks write access itself.
	let projectId = expectedProjectId;
	for (const operation of operations) {
		const operationProjectId = operation.args.project_id;
		if (operationProjectId === undefined || operationProjectId === null) continue;
		if (typeof operationProjectId !== 'string' || !operationProjectId.trim()) {
			return {
				ok: false,
				tool: operation.tool,
				error: `Operation ${operation.tool} has an invalid project_id; nothing was changed.`
			};
		}
		projectId ??= operationProjectId;
		if (operationProjectId !== projectId) {
			return {
				ok: false,
				tool: operation.tool,
				error: `Operation ${operation.tool} targets a different project; nothing was changed.`
			};
		}
	}
	if (!projectId || !projectId.trim()) {
		return {
			ok: false,
			tool: operations[0]?.tool ?? '(missing tool)',
			error: 'Replayed operations must name their project; nothing was changed.'
		};
	}
	const fence: string = projectId;

	const prepared: PreparedLoopOperation[] = [];
	const droppedArgs: string[] = [];
	for (const operation of operations) {
		const tool = operation.tool as ReplayableLoopOperationTool;
		if (tool === REPLAYABLE_MOVE_TASK_TOOL) {
			const taskId =
				typeof operation.args.task_id === 'string' ? operation.args.task_id.trim() : '';
			const destination =
				typeof operation.args.destination_project_id === 'string'
					? operation.args.destination_project_id.trim()
					: '';
			if (!isValidUUID(taskId) || !isValidUUID(destination) || destination === fence) {
				return {
					ok: false,
					tool,
					error: `Operation ${tool} has invalid arguments; nothing was changed.`
				};
			}
			prepared.push({
				tool,
				op: null,
				args: { task_id: taskId, destination_project_id: destination }
			});
			continue;
		}
		if (isArchiveReplayTool(tool)) {
			const archive = prepareArchiveOperation(tool, operation.args);
			if (!archive) {
				return {
					ok: false,
					tool,
					error: `Operation ${tool} has invalid arguments; nothing was changed.`
				};
			}
			prepared.push(archive);
			continue;
		}
		const allowed = suggestionKindArgs(suggestionKind, tool, operation.args);
		if (allowed === null) {
			return {
				ok: false,
				tool,
				error: `Operation ${tool} has invalid arguments; nothing was changed.`
			};
		}
		if (allowed) droppedArgs.push(...allowed.dropped.map((name) => `${tool}.${name}`));
		prepared.push({
			tool,
			op: REPLAYABLE_LOOP_OPERATION_OPS[tool],
			args: gatewayArgsFor(tool, allowed?.args ?? operation.args, fence)
		});
	}

	return { ok: true, projectId: fence, prepared, droppedArgs };
}

// A doc-tree move reloads the latest tree on every attempt, so one retry after a
// concurrent structure edit is safe (the legacy move tool did the same).
const STRUCTURE_VERSION_CONFLICT_PREFIX = 'Structure version conflict';

async function createReplayTaskSync(supabase: AnySupabase): Promise<TaskSyncPort> {
	// Loaded only when an operation opts into calendar sync, which no producer does today.
	const { TaskEventSyncService } = await import('$lib/services/ontology/task-event-sync.service');
	return new TaskEventSyncService(supabase);
}

export type LoopOperationReplayResult = {
	appliedCount: number;
	errors: Array<{ tool: string; error: string }>;
	/** Per-operation success, aligned with the input operations. */
	outcomes: boolean[];
	/**
	 * Set when the suggestion kind's allow-list left stored arguments out: less was written
	 * than the stored operations describe.
	 */
	trimmed?: true;
};

/**
 * Replay stored loop operations through the reviewed write gateway
 * (`runGatewayWriteOp`, the path the worker's freshness auto-apply uses),
 * sequentially, never throwing. Used by suggestion approval and by the freshness
 * radar's undo (Tasker 88).
 *
 * The batch is refused before any write when a tool is outside
 * REPLAYABLE_LOOP_OPERATION_OPS or the operations do not share one project. The
 * gateway runs on the caller's user-scoped client, fenced to that project, and
 * checks the user's write access itself. Gateway writes never queue a Project
 * Review burst, so replays need no review-suppression context.
 */
export async function replayLoopOperations(params: {
	supabase: AnySupabase;
	userId: string;
	chatSessionId: string | null;
	operations: LoopOperation[];
	operationId: string;
	operationKind?: string;
	/** The project every operation must target. Derived from the operations when omitted. */
	projectId?: string;
	/**
	 * The kind of the suggestion being approved. A task-conflict or document-organization
	 * suggestion replays only its kind's fixed arguments; omit for undo and other replays.
	 */
	suggestionKind?: string;
	/** @deprecated Ignored: replays no longer self-fetch /api/onto routes. */
	fetchFn?: typeof fetch;
}): Promise<LoopOperationReplayResult> {
	const { operations } = params;
	const batch = prepareLoopOperations(operations, params.projectId, params.suggestionKind);
	if (!batch.ok) {
		console.warn(
			`[ProjectSuggestions] Refused replay ${params.operationId} (${params.operationKind ?? 'suggestion_apply'}): ${batch.error}`
		);
		return {
			appliedCount: 0,
			errors: [{ tool: batch.tool, error: batch.error }],
			outcomes: operations.map(() => false)
		};
	}

	if (batch.droppedArgs.length) {
		// Names only: the values are stored model output.
		console.warn(
			`[ProjectSuggestions] Replay ${params.operationId} left out arguments a ${params.suggestionKind} suggestion cannot carry: ${batch.droppedArgs.join(', ')}`
		);
	}

	const errors: Array<{ tool: string; error: string }> = [];
	const outcomes: boolean[] = [];
	let appliedCount = 0;
	let taskSync: TaskSyncPort | undefined;

	// Archives need the caller's actor; resolve it once per batch, not per archive.
	let actorIdPromise: Promise<string | null> | undefined;
	const resolveActorId = () =>
		(actorIdPromise ??= ensureReplayActorId(params.supabase, params.userId));

	for (const operation of batch.prepared) {
		try {
			if (operation.tool === REPLAYABLE_MOVE_TASK_TOOL) {
				const moved = await replayMoveTaskOperation({
					supabase: params.supabase,
					userId: params.userId,
					sourceProjectId: batch.projectId,
					taskId: operation.args.task_id,
					destinationProjectId: operation.args.destination_project_id
				});
				if (moved.ok) {
					appliedCount += 1;
					outcomes.push(true);
				} else {
					errors.push({ tool: operation.tool, error: moved.error });
					outcomes.push(false);
				}
				continue;
			}
			if (operation.op === null) {
				const archived = await replayArchiveOperation({
					supabase: params.supabase,
					userId: params.userId,
					projectId: batch.projectId,
					chatSessionId: params.chatSessionId,
					operation,
					resolveActorId
				});
				if (archived.ok) {
					appliedCount += 1;
					outcomes.push(true);
				} else {
					errors.push({ tool: operation.tool, error: archived.error });
					outcomes.push(false);
				}
				continue;
			}
			if (operation.tool !== 'move_document_in_tree') {
				assertNoDurableTextViolations(operation.args, operation.tool);
			}
			if (operation.args.calendar_sync === 'auto') {
				taskSync ??= await createReplayTaskSync(params.supabase);
			}
			const run = () =>
				runGatewayWriteOp({
					admin: params.supabase,
					userId: params.userId,
					scope: {
						mode: 'read_write',
						allowed_ops: [operation.op],
						project_ids: [batch.projectId],
						write_project_ids: [batch.projectId]
					},
					op: operation.op,
					args: operation.args,
					chatSessionId: params.chatSessionId ?? undefined,
					...(operation.args.calendar_sync === 'auto' ? { taskSync } : {})
				});
			let result: GatewayWriteOpResult = await run();
			if (
				!result.ok &&
				operation.tool === 'move_document_in_tree' &&
				result.error?.message.startsWith(STRUCTURE_VERSION_CONFLICT_PREFIX)
			) {
				result = await run();
			}

			if (result.ok) {
				appliedCount += 1;
				outcomes.push(true);
				emitReplayTaskCompleted(params.userId, batch.projectId, operation, result);
			} else {
				errors.push({
					tool: operation.tool,
					error: result.error?.message ?? 'Operation failed'
				});
				outcomes.push(false);
			}
		} catch (error) {
			errors.push({
				tool: operation.tool,
				error: error instanceof Error ? error.message : 'Operation threw'
			});
			outcomes.push(false);
		}
	}

	return {
		appliedCount,
		errors,
		outcomes,
		...(batch.droppedArgs.length ? { trimmed: true as const } : {})
	};
}

/**
 * Move one task to another project through the Organize mover (the Workspace's "Move to"),
 * on the caller's client, so edit access to both projects is checked and the move is one
 * undoable batch. Loaded lazily: the mover pulls in the Organize and Workspace services.
 */
async function replayMoveTaskOperation(params: {
	supabase: AnySupabase;
	userId: string;
	sourceProjectId: string;
	taskId: string;
	destinationProjectId: string;
}): Promise<{ ok: true; batchId: string } | { ok: false; error: string }> {
	try {
		const { moveItems } = await import('$lib/server/workspace/workspace.service');
		const receipt = await moveItems({
			session: params.supabase,
			admin: createAdminSupabaseClient(),
			userId: params.userId,
			sourceId: params.sourceProjectId,
			destinationId: params.destinationProjectId,
			items: [{ entity: 'task', id: params.taskId }]
		});
		return receipt.moved > 0
			? { ok: true, batchId: receipt.batch_id }
			: { ok: false, error: 'The task could not be moved.' };
	} catch (error) {
		return {
			ok: false,
			error: error instanceof Error ? error.message : 'The task could not be moved.'
		};
	}
}

// Same change source the gateway records for every other replayed operation.
const REPLAY_CHANGE_SOURCE = 'agent_call' as const;

/**
 * Archive one document or task through the canonical web path, on the caller's
 * user-scoped client. The document archive RPC checks project write access
 * itself; the task archive checks it the way the board's DELETE route does.
 * Like gateway replays, these never queue a Project Review burst.
 */
async function ensureReplayActorId(supabase: AnySupabase, userId: string): Promise<string | null> {
	const { data, error } = await supabase.rpc('ensure_actor_for_user', { p_user_id: userId });
	return !error && typeof data === 'string' && data ? data : null;
}

async function replayArchiveOperation(params: {
	supabase: AnySupabase;
	userId: string;
	projectId: string;
	chatSessionId: string | null;
	operation: Extract<PreparedLoopOperation, { tool: ArchiveReplayTool }>;
	resolveActorId: () => Promise<string | null>;
}): Promise<{ ok: true } | { ok: false; error: string }> {
	const { supabase, userId, projectId, operation } = params;
	const actorId = await params.resolveActorId();
	if (!actorId) {
		return { ok: false, error: 'Failed to resolve user actor; nothing was archived.' };
	}
	if (operation.tool === 'archive_onto_task') {
		const result = await archiveTaskCanonical({
			supabase,
			userId,
			actorId,
			taskId: operation.args.task_id,
			projectId,
			changeSource: REPLAY_CHANGE_SOURCE,
			chatSessionId: params.chatSessionId
		});
		return result.ok ? { ok: true } : { ok: false, error: result.error };
	}

	const documentId = operation.args.document_id;
	const { data: document, error: documentError } = await supabase
		.from('onto_documents')
		.select('id, project_id, title, state_key, type_key, updated_at')
		.eq('id', documentId)
		.is('deleted_at', null)
		.maybeSingle();
	if (documentError) {
		return { ok: false, error: `Failed to load document: ${documentError.message}` };
	}
	if (!document || document.project_id !== projectId || !document.updated_at) {
		return { ok: false, error: 'Document not found in this project.' };
	}

	try {
		// No retry on a version conflict: a retry would re-read the tree and could
		// archive children the user was never shown.
		const archived = await archiveDocumentInTree(
			supabase,
			projectId,
			documentId,
			{ mode: operation.args.mode, expectedUpdatedAt: document.updated_at as string },
			actorId
		);
		logUpdateAsync(
			supabase,
			projectId,
			'document',
			documentId,
			{ title: document.title, state_key: document.state_key, type_key: document.type_key },
			{
				title: archived.document.title,
				state_key: archived.document.state_key,
				type_key: archived.document.type_key
			},
			userId,
			REPLAY_CHANGE_SOURCE,
			params.chatSessionId ?? undefined
		);
		return { ok: true };
	} catch (error) {
		const message = error instanceof Error ? error.message : 'Failed to archive document';
		if (message.includes('document_archive_access_denied')) {
			return { ok: false, error: 'You do not have write access to this project.' };
		}
		return { ok: false, error: message };
	}
}

/** The task route emitted task_completed on a transition to done; keep that signal. */
function emitReplayTaskCompleted(
	userId: string,
	projectId: string,
	operation: PreparedLoopOperation,
	result: GatewayWriteOpResult
): void {
	if (operation.tool !== 'update_onto_task' || operation.args.state_key === undefined) return;
	const task = result.data?.task;
	if (!isJsonObject(task) || task.state_key !== 'done') return;
	runAfterResponse(
		captureServerEvent(userId, 'task_completed', {
			task_id: typeof task.id === 'string' ? task.id : operation.args.task_id,
			project_id: projectId
		}),
		'replay task_completed telemetry'
	);
}

export async function refreshLinkedAuditSuggestionCounts(params: {
	supabase: AnySupabase;
	suggestionId: string;
}): Promise<void> {
	const { data: links, error: linksError } = await params.supabase
		.from('project_audit_suggestions')
		.select('audit_id')
		.eq('suggestion_id', params.suggestionId);
	if (linksError) {
		console.warn(
			`[ProjectSuggestions] Failed to load linked audits for suggestion ${params.suggestionId}:`,
			linksError.message
		);
		return;
	}

	const auditIds = Array.from(
		new Set(
			((links ?? []) as Record<string, unknown>[])
				.map((link) => (typeof link.audit_id === 'string' ? link.audit_id : null))
				.filter((id): id is string => Boolean(id))
		)
	);
	for (const auditId of auditIds) {
		const { data: auditLinks, error: auditLinksError } = await params.supabase
			.from('project_audit_suggestions')
			.select('project_suggestions(status)')
			.eq('audit_id', auditId);
		if (auditLinksError) {
			console.warn(
				`[ProjectSuggestions] Failed to load audit suggestion statuses for audit ${auditId}:`,
				auditLinksError.message
			);
			continue;
		}

		const rows = (auditLinks ?? []) as Record<string, unknown>[];
		const unresolvedCount = rows.filter((link) =>
			UNRESOLVED_AUDIT_SUGGESTION_STATUSES.has(linkedSuggestionStatus(link) ?? '')
		).length;
		const { error: updateError } = await params.supabase
			.from('project_audits')
			.update({
				generated_suggestion_count: rows.length,
				unresolved_suggestion_count: unresolvedCount
			})
			.eq('id', auditId);
		if (updateError) {
			console.warn(
				`[ProjectSuggestions] Failed to refresh audit suggestion counts for audit ${auditId}:`,
				updateError.message
			);
			continue;
		}

		// The parent audit is a packet around its child recommendations. Once every
		// child has reached a terminal decision, close the packet automatically so
		// users are not left with a second, meaningless "mark reviewed" chore.
		if (rows.length > 0 && unresolvedCount === 0) {
			const { data: reviewedAudit, error: reviewError } = await params.supabase
				.from('project_audits')
				.update({
					status: 'reviewed',
					reviewed_at: new Date().toISOString()
				})
				.eq('id', auditId)
				.eq('status', 'ready')
				.select('*')
				.maybeSingle();
			if (reviewError) {
				console.warn(
					`[ProjectSuggestions] Failed to close completed audit ${auditId}:`,
					reviewError.message
				);
				continue;
			}
			if (reviewedAudit) {
				await syncProjectAuditInboxItem(reviewedAudit as Record<string, unknown>);
			}
		}
	}
}

export async function decideProjectSuggestion(params: {
	supabase: AnySupabase;
	userId: string;
	projectId: string;
	suggestionId: string;
	action: ProjectSuggestionDecisionAction;
	feedback?: unknown;
	/**
	 * The structural fingerprint of the verified change the user was shown (the
	 * Project cleanup card sends the one it displayed). Used instead of the one
	 * stored on the suggestion's inbox row; approval then applies only if the
	 * change still verifies to exactly that.
	 */
	expectedStructuralFingerprint?: string | null;
	/**
	 * A batch caller (the Project cleanup card) syncs the project's inbox card once after
	 * the whole batch; every per-decision sync would rebuild the same card (tasker 112).
	 */
	deferInboxSync?: boolean;
	/** For `choose`: the id of the answer picked on the decision card. */
	choiceId?: string | null;
	/**
	 * For `choose`: the stamp of the answer the Inbox showed. When it no longer matches the
	 * stored answer (a later audit rewrote the card), the pick is refused as changed.
	 */
	expectedChoiceStamp?: string | null;
	/** @deprecated Ignored: approval replays through the write gateway, not /api/onto. */
	fetchFn?: typeof fetch;
}): Promise<ProjectSuggestionDecisionOutcome> {
	const { supabase, userId, projectId, suggestionId } = params;
	let action = params.action;
	const syncProjectSuggestionInboxItem = params.deferInboxSync
		? async (_suggestion: Record<string, unknown>): Promise<void> => undefined
		: syncProjectSuggestionInboxItemNow;
	const nowIso = new Date().toISOString();

	let current: Record<string, unknown> | null;
	try {
		current = await loadSuggestion({ supabase, projectId, suggestionId });
	} catch (error) {
		return {
			ok: false,
			status: 500,
			message: error instanceof Error ? error.message : 'Failed to load suggestion'
		};
	}

	if (!current) {
		return { ok: false, status: 404, message: 'Suggestion not found' };
	}
	if (current.status !== 'pending') {
		await syncProjectSuggestionInboxItem(current);
		return { ok: true, suggestion: current, alreadyDecided: true };
	}
	let proposedOperations: LoopOperation[] = Array.isArray(current.operations)
		? (current.operations as LoopOperation[])
		: [];

	// A decision card carries no operations of its own: the picked answer's operations are
	// verified and replayed as if they were the row's, and "Keep as is" is a dismissal the
	// next audit reads as the owner's answer.
	let chosen: ProjectSuggestionDecisionChoice | null = null;
	if (action === 'choose') {
		chosen = storedDecisionChoice(current.preview, params.choiceId);
		if (!chosen) {
			return { ok: false, status: 400, message: 'That answer is not on this card.' };
		}
		if (chosen.keep) {
			action = 'dismiss';
			params = {
				...params,
				feedback: { reason: 'intentional', note: 'Kept as is (audit question).' }
			};
		} else if (!chosen.operations.length) {
			return { ok: false, status: 422, message: 'That answer has nothing to apply.' };
		} else if (
			params.expectedChoiceStamp?.trim() &&
			params.expectedChoiceStamp.trim() !== decisionChoiceStamp(chosen)
		) {
			return {
				ok: false,
				status: 409,
				message:
					'This question changed since you saw it, so nothing was changed. Look again.'
			};
		} else {
			proposedOperations = chosen.operations;
		}
	}

	if (action === 'address') {
		const feedback = sanitizeFeedback(params.feedback);
		if (!feedback?.note) {
			return {
				ok: false,
				status: 400,
				message: 'A one-line response is required to address this finding'
			};
		}
		const addressedFeedback: ProjectSuggestionFeedback = {
			...feedback,
			reason: 'other',
			created_at: nowIso
		};
		const { data: updated, error: updateError } = await supabase
			.from('project_suggestions')
			.update({
				status: 'addressed',
				decided_at: nowIso,
				user_feedback: addressedFeedback as unknown as Json
			})
			.eq('id', suggestionId)
			.eq('project_id', projectId)
			.eq('status', 'pending')
			.select('*')
			.maybeSingle();
		if (updateError) return { ok: false, status: 500, message: updateError.message };
		if (!updated) {
			const latest = await loadSuggestion({ supabase, projectId, suggestionId });
			if (latest) await syncProjectSuggestionInboxItem(latest);
			return latest
				? { ok: true, suggestion: latest, alreadyDecided: true }
				: { ok: false, status: 404, message: 'Suggestion not found' };
		}
		await syncProjectSuggestionInboxItem(updated);
		await refreshLinkedAuditSuggestionCounts({ supabase, suggestionId });
		await finalizeProjectLoopRunIfComplete(supabase, (updated as { run_id?: string }).run_id);
		if (updated.kind === 'freshness_update') {
			// The roll-up's concerns close with the item, so the next scan does not re-raise them.
			await recordFreshnessBundleOutcome({
				admin: createAdminSupabaseClient(),
				suggestion: updated,
				action: 'address'
			});
		}
		emitSuggestionDecisionEvent(userId, 'project_suggestion_addressed', updated, {
			has_note: true
		});
		return { ok: true, suggestion: updated };
	}

	if (action === 'dismiss') {
		// Always record feedback on a dismissal. When the surface sends no reason
		// or note (e.g. the dashboard inbox modal), synthesize an implicit one so
		// the row still qualifies for the loop's prior-decision memory instead of
		// being an invisible bare rejection.
		const feedback: ProjectSuggestionFeedback = sanitizeFeedback(params.feedback) ?? {
			reason: 'dismissed_without_note',
			created_at: nowIso
		};
		const { data: updated, error: updateError } = await supabase
			.from('project_suggestions')
			.update({
				status: 'rejected',
				decided_at: nowIso,
				user_feedback: feedback as unknown as Json
			})
			.eq('id', suggestionId)
			.eq('project_id', projectId)
			.eq('status', 'pending')
			.select('*')
			.maybeSingle();
		if (updateError) return { ok: false, status: 500, message: updateError.message };
		if (!updated) {
			const latest = await loadSuggestion({ supabase, projectId, suggestionId });
			if (latest) await syncProjectSuggestionInboxItem(latest);
			return latest
				? { ok: true, suggestion: latest, alreadyDecided: true }
				: { ok: false, status: 404, message: 'Suggestion not found' };
		}
		await syncProjectSuggestionInboxItem(updated);
		await refreshLinkedAuditSuggestionCounts({ supabase, suggestionId });
		await finalizeProjectLoopRunIfComplete(supabase, (updated as { run_id?: string }).run_id);
		if (updated.kind === 'freshness_update') {
			await recordFreshnessBundleOutcome({
				admin: createAdminSupabaseClient(),
				suggestion: updated,
				action: 'dismiss'
			});
		}
		emitSuggestionDecisionEvent(userId, 'project_suggestion_dismissed', updated, {
			reason: feedback.reason ?? null,
			has_note: Boolean(feedback.note)
		});
		return { ok: true, suggestion: updated };
	}

	if (proposedOperations.length === 0) {
		return {
			ok: false,
			status: 422,
			message:
				'This item is a finding, not an executable proposal. Address it, chat about it, or dismiss it.'
		};
	}

	// Resolve every target and destination again immediately before approval.
	// This is deliberately separate from the display-time verification: entities
	// can be moved, archived, deleted, or transferred after the inbox was read.
	const admin = createAdminSupabaseClient();
	const shownFingerprint =
		typeof params.expectedStructuralFingerprint === 'string' &&
		params.expectedStructuralFingerprint.trim()
			? params.expectedStructuralFingerprint.trim()
			: null;
	let expectedStructuralFingerprint: string | null;
	try {
		// A decision answer is verified fresh here; the row's stored stamp covers no answer.
		expectedStructuralFingerprint =
			shownFingerprint ??
			(chosen
				? null
				: await loadVerifiedInboxStructuralFingerprint({
						supabase: admin,
						suggestionId
					}));
	} catch (error) {
		return {
			ok: false,
			status: 500,
			message:
				error instanceof Error
					? `Failed to load proposal verification state: ${error.message}`
					: 'Failed to load proposal verification state'
		};
	}
	const integrity = await verifyProjectSuggestionIntegrity(admin as any, {
		projectId,
		operations: proposedOperations,
		title: typeof current.title === 'string' ? current.title : null,
		preview:
			current.preview &&
			typeof current.preview === 'object' &&
			!Array.isArray(current.preview)
				? (current.preview as Record<string, unknown>)
				: null,
		expectedStructuralFingerprint
	});
	if (!integrity.ok) {
		if (shownFingerprint && integrity.diagnostic.code === 'EXPECTED_STATE_CHANGED') {
			// The card the user approved from is stale, not the proposal: it still
			// verifies, just not to what was shown. Keep it open for re-review.
			return {
				ok: false,
				status: 409,
				code: integrity.diagnostic.code,
				message: 'This change was updated after you opened it. Review the new version.'
			};
		}
		try {
			await quarantineProjectSuggestionInboxItem({
				supabase: admin as any,
				suggestion: current,
				diagnostic: integrity.diagnostic
			});
		} catch (error) {
			console.warn(
				`[ProjectSuggestions] Failed to quarantine invalid proposal ${suggestionId}:`,
				error instanceof Error ? error.message : error
			);
		}
		return {
			ok: false,
			status: 409,
			code: integrity.diagnostic.code,
			message: `This proposal can no longer be applied safely (${integrity.diagnostic.code}). Rerun Project Review.`
		};
	}

	// Refuse any tool outside the replay allowlist before the claim or any entity
	// write. The integrity check above should already reject these; this keeps the
	// write boundary closed even if its resolvable-tool list ever grows.
	const unreplayable = proposedOperations.find(
		(operation) => !isReplayableLoopOperationTool(operation?.tool)
	);
	if (unreplayable) {
		return {
			ok: false,
			status: 422,
			message: `This proposal includes an operation BuildOS cannot apply (${
				typeof unreplayable?.tool === 'string' ? unreplayable.tool : 'unknown'
			}). Chat about it or dismiss it.`
		};
	}

	const suggestionBeforeClaim = current as unknown as ProjectSuggestion;
	// A decision card is stamped with the state of every record any of its answers touches
	// (the row's own operations are empty). A record changed since the audit asked, say a task
	// finished by hand, means the question may no longer fit: the pick is refused as changed.
	if ((chosen || !expectedStructuralFingerprint) && suggestionBeforeClaim.source_fingerprint) {
		let fresh: boolean;
		try {
			fresh = await isProjectSuggestionFresh(
				supabase,
				projectId,
				chosen
					? {
							source_fingerprint: suggestionBeforeClaim.source_fingerprint,
							operations: storedDecisionOperations(current.preview)
						}
					: suggestionBeforeClaim
			);
		} catch (error) {
			return {
				ok: false,
				status: 500,
				message:
					error instanceof Error
						? `Failed to check suggestion freshness: ${error.message}`
						: 'Failed to check suggestion freshness'
			};
		}

		if (!fresh) {
			const result: ProjectSuggestionResult = {
				ok: false,
				applied_operations: 0,
				errors: [
					{
						tool: 'freshness_guard',
						error: 'Project changed since this review item was generated. Rerun Project Review.'
					}
				]
			};
			const { data: updated, error: updateError } = await supabase
				.from('project_suggestions')
				.update({
					status: 'superseded',
					freshness_state: 'changed',
					decided_at: nowIso,
					result: result as unknown as Json
				})
				.eq('id', suggestionId)
				.eq('project_id', projectId)
				.eq('status', 'pending')
				.select('*')
				.maybeSingle();
			if (updateError) return { ok: false, status: 500, message: updateError.message };
			if (updated) {
				await syncProjectSuggestionInboxItem(updated);
				await refreshLinkedAuditSuggestionCounts({ supabase, suggestionId });
				await finalizeProjectLoopRunIfComplete(
					supabase,
					(updated as { run_id?: string }).run_id
				);
				emitSuggestionDecisionEvent(
					userId,
					'project_suggestion_superseded_freshness',
					updated
				);
				return { ok: true, suggestion: updated, result, superseded: true };
			}
			const latest = await loadSuggestion({ supabase, projectId, suggestionId });
			if (latest) await syncProjectSuggestionInboxItem(latest);
			return latest
				? { ok: true, suggestion: latest, alreadyDecided: true }
				: { ok: false, status: 404, message: 'Suggestion not found' };
		}
	}

	const { data: claimed, error: claimError } = await supabase
		.from('project_suggestions')
		.update({
			status: 'approved',
			decided_at: nowIso,
			// The picked answer becomes the row's change, so the trail, receipt and any undo
			// read what was actually applied.
			...(chosen
				? {
						operations: chosen.operations as unknown as Json,
						undo_operations: chosen.undo_operations as unknown as Json
					}
				: {})
		})
		.eq('id', suggestionId)
		.eq('project_id', projectId)
		.eq('status', 'pending')
		.select('*')
		.maybeSingle();
	if (claimError) return { ok: false, status: 500, message: claimError.message };
	if (!claimed) {
		const latest = await loadSuggestion({ supabase, projectId, suggestionId });
		if (latest) await syncProjectSuggestionInboxItem(latest);
		return latest
			? { ok: true, suggestion: latest, alreadyDecided: true }
			: { ok: false, status: 404, message: 'Suggestion not found' };
	}
	await syncProjectSuggestionInboxItem(claimed);

	const suggestion = claimed as unknown as ProjectSuggestion;
	// Loop suggestions replay in their run's chat session. Freshness bundles (Tasker 88) have
	// no run: they carry the trigger chat session themselves.
	let chatSessionId: string | null = suggestion.run_id ? null : suggestion.chat_session_id;
	if (suggestion.run_id) {
		try {
			chatSessionId = await loadRunChatSessionId({ supabase, runId: suggestion.run_id });
		} catch (error) {
			console.warn(
				`[ProjectSuggestions] Failed to load loop chat session ${suggestion.run_id}:`,
				error instanceof Error ? error.message : error
			);
		}
	}
	const operations: LoopOperation[] = Array.isArray(suggestion.operations)
		? suggestion.operations
		: [];
	const replay = await replayLoopOperations({
		supabase,
		userId,
		chatSessionId,
		operations,
		operationId: `project_suggestion:${suggestionId}`,
		projectId,
		suggestionKind: typeof suggestion.kind === 'string' ? suggestion.kind : undefined
	});
	const { appliedCount, errors } = replay;
	// What was written, with the before values the check read from live state a moment ago.
	// The verified list describes the stored operations, so when the kind's allow-list wrote
	// less than that, no receipt is kept rather than one that overstates.
	const receipt = replay.trimmed
		? []
		: buildSuggestionReceipt({
				operations,
				verified: integrity.summary.operations,
				applied: replay.outcomes
			});

	const result: ProjectSuggestionResult = {
		ok: errors.length === 0,
		applied_operations: appliedCount,
		execution_policy: 'prevalidated_sequential',
		partial_failure: appliedCount > 0 && errors.length > 0,
		...(errors.length ? { errors } : {}),
		...(receipt.length ? { receipt } : {}),
		...(chosen ? { chosen_choice_id: chosen.id } : {})
	};

	const { data: updated, error: updateError } = await supabase
		.from('project_suggestions')
		.update({
			status: result.ok ? 'applied' : 'failed',
			applied_at: result.ok ? nowIso : null,
			result: result as unknown as Json
		})
		.eq('id', suggestionId)
		.eq('project_id', projectId)
		.select('*')
		.single();

	if (updateError || !updated) {
		return {
			ok: false,
			status: 500,
			message: updateError?.message ?? 'Failed to update suggestion result'
		};
	}

	await syncProjectSuggestionInboxItem(updated);
	await refreshLinkedAuditSuggestionCounts({ supabase, suggestionId });
	await finalizeProjectLoopRunIfComplete(supabase, (updated as { run_id?: string }).run_id);
	await recordFreshnessBundleOutcome({
		admin,
		suggestion: updated,
		action: 'approve',
		result,
		operationOutcomes: replay.outcomes
	});
	emitSuggestionDecisionEvent(
		userId,
		result.ok ? 'project_suggestion_accepted' : 'project_suggestion_application_failed',
		updated,
		{ applied_operations: result.applied_operations, error_count: errors.length }
	);
	return { ok: true, suggestion: updated, result };
}
