// apps/worker/src/workers/project-loop/generators.ts
//
// LLM generators for the Project Loops reconciliation pass. Each generator
// produces ProposedSuggestion[] whose `operations` are declarative tool calls
// (validated against the real ChatToolExecutor write-tool arg shapes) that the
// web app replays on approval.
//
// Current families: doc_org, doc_outdated, drift, and task_conflict. Drift is
// informational; task_conflict only writes reversible metadata flags.

import type {
	LoopOperation,
	ProjectLoopBrief,
	ProjectSuggestionEvidenceRef,
	ProjectSuggestionEvidenceType,
	ProjectSuggestionPreview,
	ProposedSuggestion
} from '@buildos/shared-types';
import { THINKING_LOG_TYPE_KEY } from '@buildos/shared-agent-ops/ontology/thinking-log';
import type { SmartLLMService } from '../../lib/services/smart-llm-service';
import { PROJECT_LOOP_JSON_PROVIDER_ORDER_RESOLVED } from '../../config/projectLoops';
import { generateEnglishProjectReview } from './reviewLanguage';
import { DetectorOutputUnusableError } from './detectorFailure';
import { type ProjectDriftEvidence, renderDriftEvidence } from './driftEvidence';
import { PROJECT_REVIEW_CLIPPED_TEXT_RULE, clipForPrompt } from './promptText';
import {
	CLEANUP_ASK_GUIDANCE,
	CLEANUP_SYNTHESIS_OUTPUT,
	type CleanupSynthesisItem,
	type CleanupSynthesisResult,
	buildHeuristicCleanupSynthesis,
	describeCleanupItems,
	parseCleanupSynthesis
} from './cleanupSynthesis';
import {
	type DriftFixDocument,
	type DriftFixGoal,
	buildDriftFix,
	buildRecordFix
} from './driftFixes';

/** Field budgets for prompt lines. Goals and short descriptions are rarely cut at all. */
const PROMPT_CLIP = Object.freeze({
	projectDescription: 600,
	goalDescription: 400,
	documentDescription: 300,
	taskDescription: 240,
	startHereSection: 1_600
});

/**
 * LLM usage/cost event emitted by the smart-llm service on each call. Relocated
 * here (previously imported from the now-removed homework engine) so the
 * project-loop worker owns its own dependency surface.
 */
export interface UsageEvent {
	model: string;
	promptTokens: number;
	completionTokens: number;
	totalTokens: number;
	inputCost: number;
	outputCost: number;
	totalCost: number;
}

export interface LoopDocument {
	id: string;
	title: string;
	type_key: string | null;
	state_key: string | null;
	description: string | null;
	updated_at: string | null;
	parent_id: string | null;
	/** Body length; 0 means an empty placeholder (tasker 112). */
	content_chars?: number | null;
	/** Has a live public page: archiving it takes the page offline. */
	is_public?: boolean;
}

export interface LoopTask {
	id: string;
	title: string;
	description: string | null;
	type_key?: string | null;
	state_key: string | null;
	priority?: number | null;
	start_at?: string | null;
	due_at?: string | null;
	updated_at: string | null;
	goal_names?: string[];
}

export interface LoopPlan {
	name: string;
	state_key: string | null;
}

/** START HERE's authored sections, when the project has one (managed regions excluded). */
export interface LoopStartHere {
	currentState: string | null;
	decisions: string | null;
	openQuestions: string | null;
}

export interface LoopPriorDecision {
	title: string;
	kind: string;
	status: string;
	reason?: string | null;
	note?: string | null;
	decided_at?: string | null;
}

/** A finding already in the project's cleanup change set (tasker 112). */
export interface LoopTrackedFinding {
	kind: string;
	title: string;
	/** Names of the records it is about. */
	about: string[];
}

export interface LoopContext {
	projectId: string;
	projectName: string;
	projectDescription: string | null;
	projectTypeKey?: string | null;
	goals: Array<{
		id?: string;
		name: string;
		description: string | null;
		state_key?: string | null;
	}>;
	/** The most recently touched documents, described in full. */
	documents: LoopDocument[];
	/**
	 * Every other live document, one compact line each, so the stalest documents stay in view
	 * (tasker 112: a 40-document window hid them).
	 */
	moreDocuments?: LoopDocument[];
	/** The live START HERE document's id; never proposed for archiving. */
	startHereDocumentId?: string | null;
	/**
	 * The project's pinned "Shared with sub-projects" folder. It is how sub-projects see the
	 * parent's documents, it looks like an empty placeholder, and a 2026-12-03 audit dry run
	 * proposed archiving it in two projects. Never archived or moved.
	 */
	sharedFolderDocumentId?: string | null;
	/** Open findings the roll-up already carries; the checks look for new ones. */
	tracked?: LoopTrackedFinding[];
	docStructureSummary: string;
	tasks: LoopTask[];
	priorDecisions: LoopPriorDecision[];
	/** Plans or phases, oldest first. Optional so older callers and fixtures keep working. */
	plans?: LoopPlan[];
	startHere?: LoopStartHere | null;
}

interface RawSuggestion {
	title?: string;
	rationale?: string;
	why_now?: string;
	confidence?: number;
	evidence_refs?: RawEvidenceRef[];
	preview?: RawPreview;
	reversible?: boolean;
	operations?: Array<{ tool?: string; args?: Record<string, unknown>; label?: string }>;
	undo_operations?: Array<{ tool?: string; args?: Record<string, unknown>; label?: string }>;
}

interface RawSuggestionEnvelope {
	suggestions?: RawSuggestion[];
}

interface RawBriefEnvelope {
	brief?: Partial<ProjectLoopBrief>;
}

type ProjectLoopOperationType =
	| 'project_loop_brief'
	| 'project_loop_doc_organization'
	| 'project_loop_outdated_docs'
	| 'project_loop_drift'
	| 'project_loop_task_conflicts';

interface RawEvidenceRef {
	entity_type?: string;
	entity_id?: string;
	title?: string;
	reason?: string;
	excerpt?: string;
	updated_at?: string;
}

interface RawPreview {
	kind?: string;
	summary?: string;
	before?: string | string[];
	after?: string | string[];
	impact?: string;
}

const EVIDENCE_TYPES = new Set<ProjectSuggestionEvidenceType>([
	'project',
	'goal',
	'document',
	'task',
	'calendar_event',
	'external',
	'unknown'
]);

const PREVIEW_KINDS = new Set<NonNullable<ProjectSuggestionPreview['kind']>>([
	'doc_tree',
	'outdated_flag',
	'task_merge',
	'drift',
	'brief',
	'generic'
]);

const TASK_CONFLICT_KINDS = new Set(['duplicate', 'contradiction', 'blocked_by']);
const TASK_PAIR_STOP_WORDS = new Set([
	'a',
	'an',
	'and',
	'are',
	'as',
	'at',
	'be',
	'by',
	'for',
	'from',
	'in',
	'into',
	'is',
	'of',
	'on',
	'or',
	'our',
	'the',
	'to',
	'with'
]);
export interface TaskConflictCandidatePair {
	taskAId: string;
	taskBId: string;
	score: number;
	reasons: string[];
}

function normalizeEntityIds(ids: Array<string | null | undefined>): string[] {
	return Array.from(
		new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0))
	).sort();
}

function taskPairKey(a: string, b: string): string {
	return [a, b].sort().join('|');
}

// Normalizes a title into a stable identity key for suppression (suggestionSuppressionKey).
// It never decides what a task means; the conflict shortlist is Jev's (taskPairs.ts).
function tokenizeTaskText(value: string | null | undefined): string[] {
	if (!value) return [];
	return Array.from(
		new Set(
			value
				.toLowerCase()
				.replace(/[^a-z0-9\s-]/g, ' ')
				.split(/[\s-]+/)
				.map((token) => token.trim())
				.filter((token) => token.length >= 3 && !TASK_PAIR_STOP_WORDS.has(token))
		)
	);
}

/**
 * Stable, order-insensitive identity for a suggestion, derived from the entities
 * its operations target — NOT its (regenerated-every-run) title. Two runs that
 * flag the same task pair or the same document produce the same key, so a fresh
 * proposal can be matched against already-open / already-decided suggestions and
 * dropped before insert. Operation-free kinds (drift, audit_recommendation) fall
 * back to their evidence-ref entities, then to normalized title tokens, so every
 * finding that cites the same entities or regenerates the same title still keys
 * identically across runs. Returns null only when a suggestion has no
 * operations, no evidence, and no usable title. See
 * project-loops-flow-audit-2026-07-04 §3/§4 and tasker/28 WP-2.
 */
export function suggestionSuppressionKey(input: {
	kind: string;
	operations: LoopOperation[] | null | undefined;
	evidence_refs?: ProjectSuggestionEvidenceRef[] | null;
	title?: string | null;
}): string | null {
	const ops = Array.isArray(input.operations) ? input.operations : [];
	switch (input.kind) {
		case 'task_conflict': {
			const taskIds: Array<string | null> = [];
			for (const op of ops) {
				const args = (op?.args ?? {}) as Record<string, unknown>;
				taskIds.push(typeof args.task_id === 'string' ? args.task_id : null);
				const props =
					args.props && typeof args.props === 'object'
						? (args.props as Record<string, unknown>)
						: null;
				taskIds.push(
					props && typeof props.loop_conflict_with_task_id === 'string'
						? props.loop_conflict_with_task_id
						: null
				);
			}
			const ids = normalizeEntityIds(taskIds);
			if (ids.length) return `task_conflict:${ids.join('|')}`;
			break;
		}
		case 'doc_org':
		case 'doc_outdated': {
			const docIds = normalizeEntityIds(
				ops.map((op) => {
					const args = (op?.args ?? {}) as Record<string, unknown>;
					return typeof args.document_id === 'string' ? args.document_id : null;
				})
			);
			if (docIds.length) return `${input.kind}:${docIds.join('|')}`;
			break;
		}
	}

	const evidenceIds = normalizeEntityIds(
		(Array.isArray(input.evidence_refs) ? input.evidence_refs : []).map((ref) =>
			ref && typeof ref === 'object' && typeof ref.entity_id === 'string'
				? ref.entity_id
				: null
		)
	);
	if (evidenceIds.length) return `${input.kind}:ev:${evidenceIds.join('|')}`;

	const titleTokens = tokenizeTaskText(input.title ?? null).sort();
	if (titleTokens.length) return `${input.kind}:t:${titleTokens.join('|')}`;

	return null;
}

function truncate(value: unknown, max = 240): string | undefined {
	if (typeof value !== 'string') return undefined;
	const text = value.trim();
	if (!text) return undefined;
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function stringList(value: unknown, maxItems = 4): string[] | undefined {
	const raw = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
	const items = raw
		.map((item) => truncate(item, 180))
		.filter((item): item is string => Boolean(item))
		.slice(0, maxItems);
	return items.length ? items : undefined;
}

function sanitizeEvidenceRefs(rawRefs: unknown, ctx: LoopContext): ProjectSuggestionEvidenceRef[] {
	if (!Array.isArray(rawRefs)) return [];

	const documentsById = new Map(allDocuments(ctx).map((d) => [d.id, d]));
	const tasksById = new Map(ctx.tasks.map((t) => [t.id, t]));
	const goalsById = new Map(
		ctx.goals.filter((g) => g.id).map((g) => [g.id as string, g] as const)
	);
	const refs: ProjectSuggestionEvidenceRef[] = [];

	for (const raw of rawRefs.slice(0, 6)) {
		if (!raw || typeof raw !== 'object') continue;
		const ref = raw as RawEvidenceRef;
		const entityType = EVIDENCE_TYPES.has(ref.entity_type as ProjectSuggestionEvidenceType)
			? (ref.entity_type as ProjectSuggestionEvidenceType)
			: 'unknown';
		let entityId = typeof ref.entity_id === 'string' ? ref.entity_id : undefined;

		let knownTitle: string | undefined;
		// Goal and project refs keep only real ids (tasker 112: the model invented "goal-1").
		if (entityType === 'goal' && entityId) {
			const goal = goalsById.get(entityId);
			if (goal) knownTitle = goal.name;
			else entityId = undefined;
		}
		if (entityType === 'project') {
			entityId = ctx.projectId;
			knownTitle = ctx.projectName;
		}
		let knownUpdatedAt: string | null | undefined;
		if (entityType === 'document') {
			if (!entityId || !documentsById.has(entityId)) continue;
			const doc = documentsById.get(entityId);
			knownTitle = doc?.title;
			knownUpdatedAt = doc?.updated_at;
		}
		if (entityType === 'task') {
			if (!entityId || !tasksById.has(entityId)) continue;
			const task = tasksById.get(entityId);
			knownTitle = task?.title;
			knownUpdatedAt = task?.updated_at;
		}

		const title = truncate(knownTitle ?? ref.title, 160);
		if (!title) continue;

		refs.push({
			entity_type: entityType,
			...(entityId ? { entity_id: entityId } : {}),
			title,
			...(truncate(ref.reason, 220) ? { reason: truncate(ref.reason, 220) } : {}),
			...(truncate(ref.excerpt, 240) ? { excerpt: truncate(ref.excerpt, 240) } : {}),
			...(knownUpdatedAt || ref.updated_at
				? { updated_at: knownUpdatedAt ?? ref.updated_at }
				: {})
		});
	}

	return refs;
}

function sanitizePreview(rawPreview: unknown): ProjectSuggestionPreview | undefined {
	if (!rawPreview || typeof rawPreview !== 'object') return undefined;
	const raw = rawPreview as RawPreview;
	const summary = truncate(raw.summary, 260);
	if (!summary) return undefined;
	const kind = PREVIEW_KINDS.has(raw.kind as NonNullable<ProjectSuggestionPreview['kind']>)
		? (raw.kind as NonNullable<ProjectSuggestionPreview['kind']>)
		: 'generic';

	return {
		kind,
		summary,
		...(stringList(raw.before) ? { before: stringList(raw.before) } : {}),
		...(stringList(raw.after) ? { after: stringList(raw.after) } : {}),
		...(truncate(raw.impact, 220) ? { impact: truncate(raw.impact, 220) } : {})
	};
}

export type SanitizeOperationParams = {
	projectId: string;
	allowedTools: Set<string>;
	knownDocIds?: Set<string>;
	knownTaskIds?: Set<string>;
};

/**
 * Other names a model may give a move's parent. The integrity check, auto-apply and approval
 * read only new_parent_id, so a move that names its parent only this way would be shown and
 * applied as a move to the top level.
 */
const MOVE_PARENT_ALIAS_ARGS = [
	'parent_id',
	'parentId',
	'new_parent_title',
	'parent_title',
	'new_parent_name'
] as const;

/**
 * One document move, built from the three fields a move has. Nothing else the model wrote is
 * kept. Null when the document or the parent is not one the pass was shown.
 */
export function buildDocumentMoveArgs(
	raw: Record<string, unknown>,
	params: SanitizeOperationParams
): Record<string, unknown> | null {
	const documentId = typeof raw.document_id === 'string' ? raw.document_id : null;
	if (!documentId) return null;
	if (params.knownDocIds && !params.knownDocIds.has(documentId)) return null;

	const rawParent = raw.new_parent_id;
	let newParentId: string | null = null;
	if (typeof rawParent === 'string' && rawParent.trim()) {
		if (params.knownDocIds && !params.knownDocIds.has(rawParent)) return null;
		newParentId = rawParent;
	} else if (rawParent === null || rawParent === undefined || typeof rawParent === 'string') {
		// No parent means the top level, unless the model named the parent some other way.
		if (MOVE_PARENT_ALIAS_ARGS.some((key) => raw[key] !== undefined && raw[key] !== null)) {
			return null;
		}
	} else {
		return null;
	}

	return {
		project_id: params.projectId,
		document_id: documentId,
		new_parent_id: newParentId,
		new_position:
			typeof raw.new_position === 'number' &&
			Number.isInteger(raw.new_position) &&
			raw.new_position >= 0
				? raw.new_position
				: 0
	};
}

/**
 * One task-conflict flag, built from the task id and the four loop_* props. A flag can never
 * carry a status, title, description, date or any other change, whatever the model wrote.
 * Null when the task is unknown, no other task is named, or the kind is not a known one.
 */
function buildTaskConflictFlagArgs(
	raw: Record<string, unknown>,
	params: SanitizeOperationParams
): Record<string, unknown> | null {
	const taskId = typeof raw.task_id === 'string' ? raw.task_id : null;
	if (!taskId) return null;
	if (params.knownTaskIds && !params.knownTaskIds.has(taskId)) return null;
	const props =
		raw.props && typeof raw.props === 'object' && !Array.isArray(raw.props)
			? (raw.props as Record<string, unknown>)
			: null;
	const otherTaskId =
		typeof props?.loop_conflict_with_task_id === 'string'
			? props.loop_conflict_with_task_id
			: null;
	if (!props || !otherTaskId) return null;
	const rawKind = props.loop_conflict_kind;
	if (
		rawKind !== undefined &&
		rawKind !== null &&
		!(typeof rawKind === 'string' && TASK_CONFLICT_KINDS.has(rawKind))
	) {
		return null;
	}
	const reason = truncate(props.loop_conflict_reason, 300);
	return {
		project_id: params.projectId,
		task_id: taskId,
		props: {
			loop_flagged_conflict: true,
			...(typeof rawKind === 'string' ? { loop_conflict_kind: rawKind } : {}),
			loop_conflict_with_task_id: otherTaskId,
			...(reason ? { loop_conflict_reason: reason } : {})
		}
	};
}

/**
 * Turn a model-proposed operation set into operations code wrote. Each tool's arguments are
 * rebuilt from a fixed list of fields (a document move, a task-conflict flag), the way the
 * drift and outdated checks build theirs, so no argument the model added rides along to
 * approval. project_id is always the loop's project. Operations that use a disallowed tool
 * or reference an unknown document or task are dropped.
 */
function sanitizeOperations(
	rawOps: RawSuggestion['operations'],
	params: SanitizeOperationParams
): LoopOperation[] {
	if (!Array.isArray(rawOps)) return [];
	const ops: LoopOperation[] = [];
	for (const raw of rawOps) {
		if (!raw || typeof raw.tool !== 'string') continue;
		if (!params.allowedTools.has(raw.tool)) continue;
		const rawArgs = operationArgs(raw);
		const args =
			raw.tool === 'move_document_in_tree'
				? buildDocumentMoveArgs(rawArgs, params)
				: raw.tool === 'update_onto_task'
					? buildTaskConflictFlagArgs(rawArgs, params)
					: null;
		if (!args) continue;

		ops.push({
			tool: raw.tool,
			args,
			label: typeof raw.label === 'string' ? raw.label : undefined
		});
	}
	return ops;
}

/**
 * A suggestion's title and preview describe every operation the model
 * proposed. When sanitizing drops any of them (an invented id, a disallowed
 * tool, a missing target), approving the rest would apply less than the card
 * says, so the whole suggestion is dropped (null) instead of shipping part of it.
 */
function sanitizeCompleteOperations(
	generator: Exclude<ProjectLoopOperationType, 'project_loop_brief'>,
	suggestion: RawSuggestion,
	params: Parameters<typeof sanitizeOperations>[1]
): LoopOperation[] | null {
	const operations = sanitizeOperations(suggestion.operations, params);
	const proposedCount = Array.isArray(suggestion.operations) ? suggestion.operations.length : 0;
	if (operations.length < proposedCount) {
		console.warn(
			`[ProjectLoops] ${generator} dropped a suggestion: ${proposedCount - operations.length} of ${proposedCount} proposed operations were invalid`,
			{ projectId: params.projectId }
		);
		return null;
	}
	return operations;
}

/** Whether a raw suggestion proposes any change at all (it lists at least one operation). */
function proposesChange(suggestion: RawSuggestion | null | undefined): boolean {
	return Boolean(
		suggestion &&
			typeof suggestion === 'object' &&
			Array.isArray(suggestion.operations) &&
			suggestion.operations.length > 0
	);
}

/**
 * The model answered with changes but sanitizing kept none of them. Returning an empty list
 * would read as "this check found nothing" and the project as tidy, so the check reports as
 * not checked instead (the pass skips it like a timeout; see detectorFailure.ts). A reply
 * that proposes no change at all is still a clean result.
 */
function assertSomeProposalKept(
	lens: string,
	raw: readonly RawSuggestion[],
	keptCount: number
): void {
	const proposed = raw.filter(proposesChange).length;
	if (proposed > 0 && keptCount === 0) throw new DetectorOutputUnusableError(lens, proposed);
}

async function callGenerator(params: {
	llm: SmartLLMService;
	userId: string;
	chatSessionId?: string;
	ctx: LoopContext;
	runId?: string;
	generator: Exclude<ProjectLoopOperationType, 'project_loop_brief'>;
	systemPrompt: string;
	userPrompt: string;
	signal?: AbortSignal;
	onUsage: (event: UsageEvent) => Promise<void>;
}): Promise<RawSuggestion[]> {
	const providerOrder = Array.isArray(PROJECT_LOOP_JSON_PROVIDER_ORDER_RESOLVED)
		? PROJECT_LOOP_JSON_PROVIDER_ORDER_RESOLVED
		: [];
	const result = await generateEnglishProjectReview({
		systemPrompt: `${params.systemPrompt}\n${PROJECT_REVIEW_CLIPPED_TEXT_RULE}`,
		sourceNames: reviewSourceNames(params.ctx),
		signal: params.signal,
		generate: (systemPrompt, languageAttempt) =>
			params.llm.getJSONResponse<RawSuggestionEnvelope>({
				systemPrompt,
				userPrompt: params.userPrompt,
				userId: params.userId,
				profile: 'balanced',
				maxTokens: 4096,
				signal: params.signal,
				providerRouting: providerOrder.length
					? { order: providerOrder, allow_fallbacks: true }
					: undefined,
				validation: { retryOnParseError: true, maxRetries: 2 },
				operationType: params.generator,
				projectId: params.ctx.projectId,
				chatSessionId: params.chatSessionId,
				metadata: {
					project_loop: true,
					project_review_language: 'en',
					project_review_language_attempt: languageAttempt,
					project_loop_run_id: params.runId ?? null,
					project_loop_generator: params.generator,
					onto_project_id: params.ctx.projectId
				},
				onUsage: params.onUsage
			})
	});
	return Array.isArray(result?.suggestions) ? result.suggestions : [];
}

/**
 * Output cap for the roll-up call. Its JSON carries a verdict per item plus groups and, since
 * 2026-10-29, the pre-written asks (about 100–150 tokens each), so a 40-item list can pass 5k
 * tokens. Raised from 4096 so the JSON is not cut off; billing follows tokens actually used.
 */
const CLEANUP_ROLLUP_MAX_TOKENS = 8192;

async function callBriefGenerator(params: {
	llm: SmartLLMService;
	userId: string;
	chatSessionId?: string;
	ctx: LoopContext;
	runId?: string;
	systemPrompt: string;
	userPrompt: string;
	signal?: AbortSignal;
	onUsage: (event: UsageEvent) => Promise<void>;
}): Promise<Partial<ProjectLoopBrief> | null> {
	const providerOrder = Array.isArray(PROJECT_LOOP_JSON_PROVIDER_ORDER_RESOLVED)
		? PROJECT_LOOP_JSON_PROVIDER_ORDER_RESOLVED
		: [];
	const result = await generateEnglishProjectReview({
		systemPrompt: `${params.systemPrompt}\n${PROJECT_REVIEW_CLIPPED_TEXT_RULE}`,
		sourceNames: reviewSourceNames(params.ctx),
		signal: params.signal,
		generate: (systemPrompt, languageAttempt) =>
			params.llm.getJSONResponse<RawBriefEnvelope>({
				systemPrompt,
				userPrompt: params.userPrompt,
				userId: params.userId,
				profile: 'balanced',
				maxTokens: CLEANUP_ROLLUP_MAX_TOKENS,
				signal: params.signal,
				providerRouting: providerOrder.length
					? { order: providerOrder, allow_fallbacks: true }
					: undefined,
				validation: { retryOnParseError: true, maxRetries: 2 },
				operationType: 'project_loop_brief',
				projectId: params.ctx.projectId,
				chatSessionId: params.chatSessionId,
				metadata: {
					project_loop: true,
					project_review_language: 'en',
					project_review_language_attempt: languageAttempt,
					project_loop_brief: true,
					project_loop_run_id: params.runId ?? null,
					project_loop_generator: 'project_loop_brief',
					onto_project_id: params.ctx.projectId
				},
				onUsage: params.onUsage
			})
	});
	return result?.brief && typeof result.brief === 'object' ? result.brief : null;
}

function reviewSourceNames(ctx: LoopContext): string[] {
	return [
		ctx.projectName,
		...ctx.goals.map((goal) => goal.name),
		...ctx.documents.map((doc) => doc.title),
		...ctx.tasks.map((task) => task.title)
	];
}

function describeDocuments(documents: LoopDocument[]): string {
	if (!documents.length) return '(none)';
	return documents
		.map((d) => {
			const parent = d.parent_id ? ` parent=${d.parent_id}` : ' parent=ROOT';
			const desc = d.description
				? ` — ${clipForPrompt(d.description, PROMPT_CLIP.documentDescription)}`
				: '';
			return `- [${d.id}] "${d.title}" (type=${d.type_key ?? 'n/a'}, state=${d.state_key ?? 'n/a'}, updated=${d.updated_at ?? 'n/a'}${parent}${documentFacts(d)})${desc}`;
		})
		.join('\n');
}

function documentFacts(d: LoopDocument): string {
	const size =
		typeof d.content_chars === 'number'
			? d.content_chars === 0
				? ', EMPTY'
				: `, ${d.content_chars} chars`
			: '';
	return `${size}${d.is_public ? ', HAS A LIVE PUBLIC PAGE' : ''}`;
}

/** Every other live document, one line each: stale ones are usually here. */
function describeMoreDocuments(documents: LoopDocument[] | undefined): string {
	if (!documents?.length) return '';
	return [
		'',
		`Older documents (${documents.length}, compact):`,
		...documents.map(
			(d) =>
				`- [${d.id}] "${d.title}" (type=${d.type_key ?? 'n/a'}, updated=${d.updated_at?.slice(0, 10) ?? 'n/a'}${d.parent_id ? ` parent=${d.parent_id}` : ''}${documentFacts(d)})`
		)
	].join('\n');
}

function allDocuments(ctx: LoopContext): LoopDocument[] {
	return [...ctx.documents, ...(ctx.moreDocuments ?? [])];
}

function describeTasks(tasks: LoopTask[]): string {
	if (!tasks.length) return '(none)';
	return tasks
		.map((t) => {
			const desc = t.description
				? ` — ${clipForPrompt(t.description, PROMPT_CLIP.taskDescription)}`
				: '';
			const metadata = [
				`state=${t.state_key ?? 'n/a'}`,
				t.type_key ? `type=${t.type_key}` : null,
				t.priority !== null && t.priority !== undefined ? `priority=${t.priority}` : null,
				t.start_at ? `start=${t.start_at}` : null,
				t.due_at ? `due=${t.due_at}` : null,
				t.updated_at ? `updated=${t.updated_at}` : 'updated=n/a',
				t.goal_names?.length ? `goals=${t.goal_names.join(', ')}` : null
			].filter(Boolean);
			return `- [${t.id}] "${t.title}" (${metadata.join(', ')})${desc}`;
		})
		.join('\n');
}

function describeTaskConflictCandidatePairs(
	pairs: TaskConflictCandidatePair[],
	ctx: LoopContext
): string {
	if (!pairs.length) return '(none)';
	const taskById = new Map(ctx.tasks.map((task) => [task.id, task]));
	return pairs
		.map((pair, index) => {
			const taskA = taskById.get(pair.taskAId);
			const taskB = taskById.get(pair.taskBId);
			return `- Pair ${index + 1}: [${pair.taskAId}] "${taskA?.title ?? 'Unknown'}" <-> [${pair.taskBId}] "${taskB?.title ?? 'Unknown'}" (signals=${pair.reasons.join('; ')}, score=${pair.score})`;
		})
		.join('\n');
}

function describePriorDecisions(decisions: LoopPriorDecision[] | undefined): string {
	if (!decisions?.length) return '(none)';
	return decisions
		.map((decision) => {
			const note = truncate(decision.note, 180);
			const reason = truncate(decision.reason, 80);
			const feedback = [
				reason ? `reason=${reason}` : null,
				note ? `note=${note}` : null
			].filter(Boolean);
			const suffix = feedback.length ? ` — ${feedback.join('; ')}` : '';
			const decidedAt = decision.decided_at ? `, decided=${decision.decided_at}` : '';
			return `- ${decision.kind}: "${decision.title}" (${decision.status}${decidedAt})${suffix}`;
		})
		.join('\n');
}

function priorDecisionContext(ctx: LoopContext): string {
	const tracked = ctx.tracked?.length
		? [
				'',
				"Already in the project's cleanup list (carried across reviews until resolved). Do not raise these again unless something materially new changes them:",
				...ctx.tracked.map(
					(finding) =>
						`- ${finding.kind}: "${finding.title}"${
							finding.about.length
								? ` (about ${finding.about
										.slice(0, 4)
										.map((name) => `"${name}"`)
										.join(', ')})`
								: ''
						}`
				)
			].join('\n')
		: '';
	return `Decisions the user made on earlier review items:\n${describePriorDecisions(ctx.priorDecisions)}${tracked}`;
}

export function docMoveUndoOperations(
	operations: LoopOperation[],
	ctx: LoopContext
): LoopOperation[] {
	const parentById = new Map(allDocuments(ctx).map((doc) => [doc.id, doc.parent_id]));
	const undo: LoopOperation[] = [];
	for (const op of operations) {
		if (op.tool !== 'move_document_in_tree') continue;
		const documentId = typeof op.args.document_id === 'string' ? op.args.document_id : null;
		if (!documentId || !parentById.has(documentId)) continue;
		undo.push({
			tool: 'move_document_in_tree',
			args: {
				document_id: documentId,
				new_parent_id: parentById.get(documentId) ?? null,
				new_position: 0,
				project_id: ctx.projectId
			},
			label: 'Move document back to its previous parent'
		});
	}
	return undo;
}

function taskConflictUndoOperations(
	operations: LoopOperation[],
	ctx: LoopContext
): LoopOperation[] {
	return operations
		.map((op) => (typeof op.args.task_id === 'string' ? op.args.task_id : null))
		.filter((taskId): taskId is string =>
			Boolean(taskId && ctx.tasks.some((task) => task.id === taskId))
		)
		.map((taskId) => ({
			tool: 'update_onto_task',
			args: {
				task_id: taskId,
				project_id: ctx.projectId,
				props: {
					loop_flagged_conflict: false,
					loop_conflict_kind: null,
					loop_conflict_with_task_id: null,
					loop_conflict_reason: null
				}
			},
			label: 'Remove task-conflict flag'
		}));
}

function taskConflictPair(
	operation: LoopOperation
): { taskId: string; otherTaskId: string } | null {
	if (operation.tool !== 'update_onto_task') return null;
	const taskId = typeof operation.args.task_id === 'string' ? operation.args.task_id : null;
	const props =
		operation.args.props && typeof operation.args.props === 'object'
			? (operation.args.props as Record<string, unknown>)
			: null;
	const otherTaskId =
		props && typeof props.loop_conflict_with_task_id === 'string'
			? props.loop_conflict_with_task_id
			: null;
	const kind =
		props && typeof props.loop_conflict_kind === 'string' ? props.loop_conflict_kind : null;

	if (!taskId || !otherTaskId || taskId === otherTaskId) return null;
	if (kind && !TASK_CONFLICT_KINDS.has(kind)) return null;
	return { taskId, otherTaskId };
}

function filterTaskConflictOperations(
	operations: LoopOperation[],
	params: {
		knownTaskIds: Set<string>;
		evidenceRefs: ProjectSuggestionEvidenceRef[];
		candidatePairKeys: Set<string>;
	}
): LoopOperation[] {
	const evidenceTaskIds = new Set(
		params.evidenceRefs
			.filter((ref) => ref.entity_type === 'task' && typeof ref.entity_id === 'string')
			.map((ref) => ref.entity_id as string)
	);

	return operations.filter((operation) => {
		const pair = taskConflictPair(operation);
		if (!pair) return false;
		if (!params.knownTaskIds.has(pair.taskId) || !params.knownTaskIds.has(pair.otherTaskId)) {
			return false;
		}
		if (!params.candidatePairKeys.has(taskPairKey(pair.taskId, pair.otherTaskId))) return false;
		return evidenceTaskIds.has(pair.taskId) && evidenceTaskIds.has(pair.otherTaskId);
	});
}

/**
 * The roll-up call (tasker 112), which replaced the v2 manager brief: it judges the whole cleanup list.
 * It sees every open item with the current state of what it touches and returns verdicts,
 * merges, sections and groups by handle. Falls back to code's defaults when the call fails.
 */
export async function generateProjectCleanupSynthesis(params: {
	llm: SmartLLMService;
	ctx: LoopContext;
	items: CleanupSynthesisItem[];
	closedThisPass: string[];
	userId: string;
	chatSessionId?: string;
	runId?: string;
	uncheckedLenses?: string[];
	generatedAt: string;
	signal?: AbortSignal;
	onUsage: (event: UsageEvent) => Promise<void>;
}): Promise<CleanupSynthesisResult> {
	if (!params.items.length)
		return buildHeuristicCleanupSynthesis({ items: [], generatedAt: params.generatedAt });
	const uncheckedLenses = [...new Set(params.uncheckedLenses ?? [])];
	const systemPrompt = [
		"You keep one project's cleanup list for its owner. The list carries findings across reviews until they are done or no longer true.",
		'For EVERY item below, decide:',
		'- verdict "still_true" when the finding still holds given the current state shown, or "resolved" with a reason when the current state shows it no longer applies. Do not resolve an item just because it is old.',
		'- section: "safe_cleanup" for a verified change the owner can apply without thinking twice; "needs_call" when it needs their judgment (direction, goals, public pages, anything between projects); "note" when approving it changes nothing. Use only the sections listed for that item.',
		'- summary: one plain sentence on why it is worth doing now.',
		'Merge two items only when they are the same finding about the same records, or the same audit recommendation raised twice (keep the older one).',
		'Group items the owner would decide together, for example "Archive 6 old drafts" or "Tidy the Research folder". Every group lists item ids of one section.',
		'bottom_line says in one sentence what this list is about; recommendation names the one thing to do first. Use ordinary language. Name the records. Never invent an id, record, or fact.',
		'Item ids (i1, i2, ...) are only for the JSON fields that ask for them. Never write them in titles, summaries, reasons, bottom_line or recommendation; name the item instead.',
		'Attention: none=nothing useful; minor=notes only; decision=changes or calls wait on the owner; urgent=blocked work or a material consequence.',
		'next_best_action is the one concrete step that moves the project forward now, independent of the cleanup list: pick work from the earliest unfinished phase, preferably an existing open task. Use null when the evidence does not show one.',
		CLEANUP_ASK_GUIDANCE,
		'',
		CLEANUP_SYNTHESIS_OUTPUT
	].join('\n');
	const userPrompt = [
		PROJECT_HEADER(params.ctx),
		'',
		'Where the project is now (START HERE):',
		describeStartHere(params.ctx.startHere),
		'',
		'Plans or phases:',
		describePlans(params.ctx.plans),
		'',
		'Open tasks:',
		describeTasks(params.ctx.tasks),
		'',
		...(uncheckedLenses.length
			? [
					'Checks NOT run this pass (do not resolve items of these kinds for lack of a new finding):',
					uncheckedLenses.join(', '),
					''
				]
			: []),
		...(params.closedThisPass.length
			? [
					'Closed by code this pass (already off the list):',
					...params.closedThisPass.map((line) => `- ${line}`),
					''
				]
			: []),
		'Cleanup list:',
		describeCleanupItems(params.items),
		'',
		priorDecisionContext({ ...params.ctx, tracked: [] })
	].join('\n');

	try {
		const raw = await callBriefGenerator({
			llm: params.llm,
			userId: params.userId,
			chatSessionId: params.chatSessionId,
			ctx: params.ctx,
			runId: params.runId,
			systemPrompt,
			userPrompt,
			signal: params.signal,
			onUsage: params.onUsage
		});
		if (!raw) throw new Error('empty roll-up response');
		return parseCleanupSynthesis({ raw, items: params.items, generatedAt: params.generatedAt });
	} catch (error) {
		if (params.signal?.aborted) throw error;
		console.warn(
			'[ProjectReviews] cleanup roll-up failed, keeping every item open:',
			error instanceof Error ? error.message : error
		);
		return buildHeuristicCleanupSynthesis({
			items: params.items,
			generatedAt: params.generatedAt
		});
	}
}

const PROJECT_HEADER = (ctx: LoopContext): string => {
	const goals = ctx.goals.length
		? ctx.goals
				.map(
					(g) =>
						`- ${g.id ? `[${g.id}] ` : ''}${g.name}${g.state_key ? ` (state=${g.state_key})` : ''}${g.description ? `: ${clipForPrompt(g.description, PROMPT_CLIP.goalDescription)}` : ''}`
				)
				.join('\n')
		: '(none)';
	const description = ctx.projectDescription
		? clipForPrompt(ctx.projectDescription, PROMPT_CLIP.projectDescription)
		: '(none)';
	return `Project: ${ctx.projectName}${ctx.projectTypeKey ? ` (type=${ctx.projectTypeKey})` : ''}\nDescription: ${description}\nGoals:\n${goals}`;
};

function describePlans(plans: LoopPlan[] | undefined): string {
	if (!plans?.length) return '(none)';
	return plans.map((plan) => `- ${plan.name} (state=${plan.state_key ?? 'n/a'})`).join('\n');
}

function describeStartHere(startHere: LoopStartHere | null | undefined): string {
	if (!startHere) return '(no START HERE document)';
	const parts = [
		startHere.currentState
			? `Current state:\n${clipForPrompt(startHere.currentState, PROMPT_CLIP.startHereSection, { keepLines: true })}`
			: null,
		startHere.openQuestions
			? `Open questions:\n${clipForPrompt(startHere.openQuestions, PROMPT_CLIP.startHereSection, { keepLines: true })}`
			: null
	].filter(Boolean);
	return parts.length ? parts.join('\n\n') : '(START HERE has no current state yet)';
}

/**
 * DOC ORGANIZATION (tier 2)
 * Proposes nesting/reordering of EXISTING documents in the project's doc tree.
 * v1 only moves existing documents under existing documents — it does not create
 * new container documents (that requires resolving a not-yet-created id at replay
 * time). Each suggestion bundles the move operations for one logical grouping.
 */
export async function generateDocOrganization(params: {
	llm: SmartLLMService;
	ctx: LoopContext;
	userId: string;
	chatSessionId?: string;
	runId?: string;
	signal?: AbortSignal;
	onUsage: (event: UsageEvent) => Promise<void>;
}): Promise<ProposedSuggestion[]> {
	const { ctx } = params;
	if (ctx.documents.length < 3) return []; // nothing meaningful to organize

	const systemPrompt = [
		'You are a BuildOS project librarian. You reorganize a flat pile of project',
		'documents into a clean, shallow hierarchy by nesting related documents under',
		'a natural "hub" document and ordering siblings sensibly.',
		'',
		'Rules:',
		'- You may ONLY move EXISTING documents. Do not invent documents or ids.',
		'- A parent must be one of the existing document ids provided.',
		'- Prefer shallow trees (1-2 levels). Group only when there is a clear theme.',
		'- Do NOT propose a move that keeps a document exactly where it already is.',
		'- Do NOT re-raise a previously reviewed decision unless materially new evidence changes the recommendation.',
		'- Each suggestion = one coherent grouping, with its move operations.',
		'',
		'The only tool you may emit is move_document_in_tree with args:',
		'{ "document_id": "<uuid>", "new_parent_id": "<uuid|null>", "new_position": <int> }',
		'(project_id is added automatically — do not include it.)',
		'',
		'Return ONLY JSON: { "suggestions": [ {',
		'  "title": string,            // e.g. "Group research notes under \\"Research\\""',
		'  "why_now": string,          // why this surfaced in this review',
		'  "rationale": string,        // why this grouping helps',
		'  "confidence": number,       // 0..1',
		'  "evidence_refs": [ { "entity_type": "document", "entity_id": "<uuid>", "reason": string } ],',
		'  "preview": { "kind": "doc_tree", "summary": string, "before": [string], "after": [string], "impact": string },',
		'  "operations": [ { "tool": "move_document_in_tree", "args": {…}, "label": string } ]',
		'} ] }',
		'If the documents are already well organized, return { "suggestions": [] }.'
	].join('\n');

	const userPrompt = `${PROJECT_HEADER(ctx)}\n\nCurrent document tree:\n${ctx.docStructureSummary}\n\nDocuments:\n${describeDocuments(ctx.documents)}${describeMoreDocuments(ctx.moreDocuments)}\n\n${priorDecisionContext(ctx)}`;

	const raw = await callGenerator({
		llm: params.llm,
		userId: params.userId,
		chatSessionId: params.chatSessionId,
		ctx: params.ctx,
		runId: params.runId,
		generator: 'project_loop_doc_organization',
		systemPrompt,
		userPrompt,
		signal: params.signal,
		onUsage: params.onUsage
	});

	const knownDocIds = new Set(allDocuments(ctx).map((d) => d.id));
	const allowedTools = new Set(['move_document_in_tree']);

	const suggestions: ProposedSuggestion[] = [];
	for (const s of raw) {
		if (!s || typeof s !== 'object') continue;
		const operations = sanitizeCompleteOperations('project_loop_doc_organization', s, {
			projectId: ctx.projectId,
			allowedTools,
			knownDocIds
		});
		if (!operations?.length || !s.title) continue;
		suggestions.push({
			kind: 'doc_org',
			risk_tier: 2,
			title: s.title.slice(0, 200),
			rationale: s.rationale,
			why_now: truncate(s.why_now, 220),
			confidence: typeof s.confidence === 'number' ? s.confidence : undefined,
			evidence_refs: sanitizeEvidenceRefs(s.evidence_refs, ctx),
			preview: sanitizePreview(s.preview),
			freshness_state: 'fresh',
			reversible: true,
			operations,
			undo_operations: docMoveUndoOperations(operations, ctx)
		});
	}
	assertSomeProposalKept('document organization', raw, suggestions.length);
	return suggestions;
}

/**
 * OUTDATED RECORDS (tier 1)
 * Finds documents and open tasks the project has moved past and proposes archiving each one
 * (tasker 112; tasker 113's single archive meaning). One suggestion per record, or per folder
 * archived with everything under it, so the cleanup card can apply them one by one. Labels and
 * previews come from code; the live START HERE and the thinking log are never proposed.
 */
export async function generateOutdatedDocs(params: {
	llm: SmartLLMService;
	ctx: LoopContext;
	userId: string;
	chatSessionId?: string;
	runId?: string;
	signal?: AbortSignal;
	onUsage: (event: UsageEvent) => Promise<void>;
}): Promise<ProposedSuggestion[]> {
	const { ctx } = params;
	const documents = allDocuments(ctx);
	if (documents.length === 0 && ctx.tasks.length === 0) return [];

	const systemPrompt = [
		'You are a BuildOS project archivist. Find records the project has clearly moved past and',
		'propose archiving them. Archived records leave the working view and can be restored.',
		'',
		'Good candidates:',
		'- EMPTY placeholder documents with nothing under them and no recent activity;',
		'- old drafts, plans, or notes a newer document has replaced (name the newer one);',
		'- duplicate copies of a document, including an older duplicate START HERE;',
		'- a folder whose whole subject is finished or abandoned (archive it with everything under it);',
		'- open tasks that are obsolete: already done elsewhere, replaced by another task, or about a',
		'  direction the project dropped.',
		'',
		'Rules:',
		'- Be conservative. Only propose what the evidence shows the project no longer needs.',
		'- Never propose the documents marked NEVER ARCHIVE.',
		'- A document with a live public page may be proposed, but say so in the rationale.',
		'- Do not re-raise records the user already decided on, or records already in the cleanup list.',
		'- One suggestion per record. For a folder, use children "archive_children" to archive',
		'  everything under it, or "promote_children" to keep its children and move them up a level.',
		'',
		'Each operation is written exactly like one of these (project_id is added automatically):',
		'  { "tool": "archive_onto_document", "args": { "document_id": "<uuid>", "children": "archive_children" } }',
		'  { "tool": "archive_onto_task", "args": { "task_id": "<uuid>" } }',
		'',
		'Return ONLY JSON: { "suggestions": [ {',
		'  "title": string,        // e.g. "Archive \\"Q1 launch plan\\" (replaced by \\"Q2 plan\\")"',
		'  "why_now": string,',
		'  "rationale": string,    // why the project no longer needs it',
		'  "confidence": number,   // 0..1',
		'  "evidence_refs": [ { "entity_type": "document"|"task", "entity_id": "<uuid>", "reason": string } ],',
		'  "operations": [ exactly ONE operation shaped as above ]',
		'} ] }',
		'If nothing is clearly finished with, return { "suggestions": [] }.'
	].join('\n');

	const protectedIds = protectedDocumentIds(ctx);
	const protectedLines = documents
		.filter((doc) => protectedIds.has(doc.id))
		.map((doc) => `- [${doc.id}] "${doc.title}"`);
	const userPrompt = [
		PROJECT_HEADER(ctx),
		'',
		'Current document tree:',
		ctx.docStructureSummary,
		'',
		'Documents:',
		describeDocuments(ctx.documents) + describeMoreDocuments(ctx.moreDocuments),
		...(protectedLines.length ? ['', 'NEVER ARCHIVE:', ...protectedLines] : []),
		'',
		'Open tasks:',
		ctx.tasks.length
			? ctx.tasks
					.map(
						(t) =>
							`- [${t.id}] "${t.title}" (state=${t.state_key ?? 'n/a'}, updated=${t.updated_at ?? 'n/a'})${t.description ? ` — ${clipForPrompt(t.description, PROMPT_CLIP.taskDescription)}` : ''}`
					)
					.join('\n')
			: '(none)',
		'',
		priorDecisionContext(ctx)
	].join('\n');

	const raw = await callGenerator({
		llm: params.llm,
		userId: params.userId,
		chatSessionId: params.chatSessionId,
		ctx: params.ctx,
		runId: params.runId,
		generator: 'project_loop_outdated_docs',
		systemPrompt,
		userPrompt,
		signal: params.signal,
		onUsage: params.onUsage
	});

	const suggestions: ProposedSuggestion[] = [];
	const proposed = new Set<string>();
	const dropped = new Map<string, number>();
	const drop = (reason: string) => dropped.set(reason, (dropped.get(reason) ?? 0) + 1);
	for (const s of raw) {
		const rawOps = Array.isArray(s.operations) ? s.operations : [];
		if (!rawOps.length) drop('no_operation');
		// One item per record: a suggestion that archives several records is split, so each can
		// be applied on its own; the roll-up groups them again on the card.
		const split = rawOps.length > 1;
		for (const rawOp of rawOps) {
			const result = buildArchiveOperation(rawOp, ctx, protectedIds);
			if ('rejected' in result) {
				drop(result.rejected);
				continue;
			}
			const archive = result;
			if (proposed.has(archive.targetId)) {
				drop('duplicate');
				continue;
			}
			const title = split || !s.title ? archive.operation.label : s.title;
			if (!title) {
				drop('no_title');
				continue;
			}
			proposed.add(archive.targetId);
			suggestions.push({
				kind: 'doc_outdated',
				risk_tier: 1,
				title: title.slice(0, 200),
				rationale: s.rationale,
				why_now: truncate(s.why_now, 220),
				confidence: typeof s.confidence === 'number' ? s.confidence : undefined,
				evidence_refs: sanitizeEvidenceRefs(s.evidence_refs, ctx),
				preview: {
					kind: 'outdated_flag',
					summary: archive.operation.label ?? title,
					...(archive.after.length ? { after: archive.after } : {}),
					impact: archive.impact
				},
				freshness_state: 'fresh',
				// Archived records can be restored; no replayable unarchive exists, so no undo ops.
				reversible: true,
				operations: [archive.operation],
				undo_operations: []
			});
		}
	}
	if (dropped.size) {
		// Visible in the worker log: a check that answered but kept nothing is a defect, not a
		// tidy project (tasker 112 acceptance: every proposal was dropped silently).
		console.warn(
			`[ProjectLoops] outdated check kept ${suggestions.length}, dropped ${[...dropped]
				.map(([reason, count]) => `${count} ${reason}`)
				.join(', ')}`,
			{ projectId: ctx.projectId }
		);
	}
	// Every proposed archive was refused: report the check as not checked, not a tidy project.
	assertSomeProposalKept('project_loop_outdated_docs', raw, suggestions.length);
	return suggestions;
}

/** The live START HERE and every thinking log: archiving either breaks the project's memory. */
export function protectedDocumentIds(ctx: LoopContext): Set<string> {
	const ids = new Set<string>();
	if (ctx.startHereDocumentId) ids.add(ctx.startHereDocumentId);
	if (ctx.sharedFolderDocumentId) ids.add(ctx.sharedFolderDocumentId);
	for (const doc of allDocuments(ctx)) {
		if (doc.type_key === THINKING_LOG_TYPE_KEY) ids.add(doc.id);
	}
	return ids;
}

/**
 * One archive of a record the pass was shown. The model picks the record and, for a folder, the
 * children mode; code writes the label and refuses anything that would take a protected
 * document with it.
 */
export type ArchiveProposal = {
	operation: LoopOperation;
	targetId: string;
	after: string[];
	impact: string;
};

/** The operation's arguments, whether the model wrapped them in "args" or wrote them flat. */
function operationArgs(raw: unknown): Record<string, unknown> {
	if (!raw || typeof raw !== 'object') return {};
	const record = raw as Record<string, unknown>;
	if (record.args && typeof record.args === 'object')
		return record.args as Record<string, unknown>;
	const { tool: _tool, label: _label, ...flat } = record;
	return flat;
}

export function buildArchiveOperation(
	rawOp: unknown,
	ctx: LoopContext,
	protectedIds: Set<string>
): ArchiveProposal | { rejected: string } {
	const raw = rawOp && typeof rawOp === 'object' ? (rawOp as { tool?: unknown }) : null;
	const args = operationArgs(rawOp);
	if (raw?.tool === 'archive_onto_task') {
		const taskId = typeof args.task_id === 'string' ? args.task_id : null;
		const task = taskId ? ctx.tasks.find((t) => t.id === taskId) : undefined;
		if (!taskId || !task) return { rejected: 'unknown_record' };
		return {
			operation: {
				tool: 'archive_onto_task',
				args: { project_id: ctx.projectId, task_id: taskId },
				label: `Archive task "${task.title}"`
			},
			targetId: taskId,
			after: [],
			impact: 'The task leaves the board. It can be restored from the archive.'
		};
	}
	if (raw?.tool !== 'archive_onto_document') return { rejected: 'unsupported_tool' };
	const documents = allDocuments(ctx);
	const documentId = typeof args.document_id === 'string' ? args.document_id : null;
	const document = documentId ? documents.find((d) => d.id === documentId) : undefined;
	if (!documentId || !document) return { rejected: 'unknown_record' };
	if (protectedIds.has(documentId)) return { rejected: 'protected' };
	const children = args.children === 'promote_children' ? 'promote_children' : 'archive_children';
	const descendants = descendantDocuments(documentId, documents);
	if (children === 'archive_children' && descendants.some((d) => protectedIds.has(d.id)))
		return { rejected: 'protected' };
	const archivesTree = children === 'archive_children' && descendants.length > 0;
	// Promote moves only the direct children up a level; their own children go with them.
	const directChildren = descendants.filter((d) => d.parent_id === documentId).length;
	return {
		operation: {
			tool: 'archive_onto_document',
			args: { project_id: ctx.projectId, document_id: documentId, children },
			label: archivesTree
				? `Archive "${document.title}" and the ${descendants.length} document${descendants.length === 1 ? '' : 's'} under it`
				: `Archive "${document.title}"`
		},
		targetId: documentId,
		after: archivesTree
			? descendants.slice(0, 8).map((d) => `Also archived: "${d.title}"`)
			: [],
		impact:
			directChildren > 0 && children === 'promote_children'
				? `The ${directChildren} document${directChildren === 1 ? '' : 's'} under it move${directChildren === 1 ? 's' : ''} up a level and stay${directChildren === 1 ? 's' : ''}. It can be restored from the archive.`
				: 'It leaves the document tree. It can be restored from the archive.'
	};
}

function descendantDocuments(rootId: string, documents: LoopDocument[]): LoopDocument[] {
	const childrenByParent = new Map<string, LoopDocument[]>();
	for (const doc of documents) {
		if (!doc.parent_id) continue;
		const list = childrenByParent.get(doc.parent_id) ?? [];
		list.push(doc);
		childrenByParent.set(doc.parent_id, list);
	}
	const found: LoopDocument[] = [];
	const queue = [...(childrenByParent.get(rootId) ?? [])];
	const seen = new Set<string>([rootId]);
	while (queue.length) {
		const doc = queue.shift() as LoopDocument;
		if (seen.has(doc.id)) continue;
		seen.add(doc.id);
		found.push(doc);
		queue.push(...(childrenByParent.get(doc.id) ?? []));
	}
	return found;
}

/**
 * DRIFT (tier 2 informational)
 * Surfaces evidence-backed mismatches between the stated project intent and
 * the current docs/tasks. Drift items are no-op review decisions: applying them
 * acknowledges the item; dismissing with feedback teaches later runs.
 *
 * With `evidence` (driftEvidence.ts) the pass reads what changed recently next to the
 * sections Jev found on the same subjects, so it can see that one document still lists as
 * open what another has since decided. Without it, it sees the document list only.
 */
export async function generateDrift(params: {
	llm: SmartLLMService;
	ctx: LoopContext;
	userId: string;
	chatSessionId?: string;
	runId?: string;
	evidence?: ProjectDriftEvidence | null;
	/** Subjects the freshness radar already tracks; the prompt says not to raise them. */
	radarConcerns?: RadarConcernSubject[];
	signal?: AbortSignal;
	onUsage: (event: UsageEvent) => Promise<void>;
}): Promise<ProposedSuggestion[]> {
	const { ctx } = params;
	if (ctx.documents.length === 0 && ctx.tasks.length === 0) return [];
	const evidence =
		params.evidence?.related.length || params.evidence?.changes.length ? params.evidence : null;
	const radarConcerns = params.radarConcerns ?? [];

	const systemPrompt = [
		'You are a BuildOS project reviewer. Find PROJECT DRIFT: places where',
		'the stated goals/description and the current documents or tasks appear',
		'to point in different directions, contain stale assumptions, or leave an',
		'important decision unresolved.',
		...(evidence
			? [
					'',
					'You also get RECENT CHANGES and the sections elsewhere in the project that cover the same subjects.',
					'Most drift is a change that did not propagate. Compare each recent change with the related sections and report where one still says what a change decided, renamed, replaced, or finished:',
					'an item still listed as open or undecided after it was decided, a count or status that no longer matches, a plan step that contradicts a later decision, or material duplicated in two places after a restructure.',
					'Also report contradictions between two related sections even when neither is a recent change.',
					'In rationale, quote the stale words and the words that supersede them, with the document titles. In evidence_refs, cite every document or record involved, with the stale one first.',
					'',
					'ONE-CLICK FIX: when one place is plainly stale and another records the newer truth, include ONE update_onto_document operation that corrects the stale document with exact-text edits.',
					'- Copy each old_text character for character from RECENT CHANGES or RELATED SECTIONS above, as a whole line or bullet, long enough to be unique in that document.',
					'- new_text is the corrected text; use "" to delete a line that no longer belongs. Up to 5 edits, all in one document shown above.',
					"- Keep the author's wording and formatting; change only what is stale. Never edit a managed status or map block.",
					"- Leave operations empty when the fix needs the user's judgment, for example when two statements disagree and neither is clearly newer.",
					'- Name the document you would edit in the title.'
				]
			: []),
		'',
		'GOAL OR PROJECT FIX: when the stale place is a goal or the project itself, you may instead include ONE operation:',
		'- update_onto_goal { "goal_id": "<goal id shown above>", "name": string } to rename a goal, or { "goal_id": "<id>", "state_key": "active"|"achieved"|"abandoned"|"draft" } when its status is plainly out of date;',
		'- update_onto_project { "description": string } when the description no longer says what the project is, or { "type_key": "project.<realm>.<initiative>" } when its type is plainly wrong.',
		"One change per operation. Leave operations empty when the change needs the user's judgment.",
		...(radarConcerns.length
			? [
					'',
					'The freshness radar already tracks these records as possibly out of date. Do not raise them again:',
					...radarConcerns.map(
						(concern) => `- ${concern.kind} ${concern.id} "${concern.title}"`
					)
				]
			: []),
		'',
		'Rules:',
		'- Be conservative. Only raise drift that is supported by specific evidence.',
		evidence
			? '- The only writes you may propose are the one-click fixes above. Items without one are informational review decisions.'
			: '- The only write you may propose is the goal or project fix above. Items without one are informational review decisions.',
		'- Prefer 0-3 high-signal items; one item per stale place.',
		'- Attach evidence_refs from documents, tasks, goals, or project.',
		'- Do NOT re-raise previously reviewed drift unless materially new evidence changes the assessment.',
		'',
		'Return ONLY JSON: { "suggestions": [ {',
		'  "title": string,',
		'  "why_now": string,',
		'  "rationale": string,',
		'  "confidence": number,',
		'  "evidence_refs": [ { "entity_type": "project"|"goal"|"document"|"task", "entity_id": "<uuid optional>", "title": string, "reason": string } ],',
		'  "preview": { "kind": "drift", "summary": string, "before": [string], "after": [string], "impact": string },',
		evidence
			? '  "operations": [] | [ { "tool": "update_onto_document", "args": { "document_id": "<uuid>", "edits": [ { "old_text": string, "new_text": string } ] } } ] | [ { "tool": "update_onto_goal"|"update_onto_project", "args": {…} } ]'
			: '  "operations": [] | [ { "tool": "update_onto_goal"|"update_onto_project", "args": {…} } ]',
		'} ] }',
		'If no clear drift exists, return { "suggestions": [] }.'
	].join('\n');

	const userPrompt = [
		PROJECT_HEADER(ctx),
		'',
		'Documents:',
		describeDocuments(ctx.documents),
		'',
		'Open tasks:',
		describeTasks(ctx.tasks),
		...(evidence ? ['', renderDriftEvidence(evidence)] : []),
		'',
		priorDecisionContext(ctx)
	].join('\n');

	const raw = await callGenerator({
		llm: params.llm,
		userId: params.userId,
		chatSessionId: params.chatSessionId,
		ctx: params.ctx,
		runId: params.runId,
		generator: 'project_loop_drift',
		systemPrompt,
		userPrompt,
		signal: params.signal,
		onUsage: params.onUsage
	});

	// Jev can surface records older than the loop's recent-document window; the model may
	// cite anything it was shown.
	const refCtx = evidence ? withDriftEvidenceRecords(ctx, evidence) : ctx;
	const fixDocuments = new Map<string, DriftFixDocument>(
		Object.entries(evidence?.documents ?? {}).map(([id, doc]) => [id, { id, ...doc }])
	);
	const fixGoals = new Map<string, DriftFixGoal>(
		ctx.goals
			.filter((goal) => goal.id)
			.map((goal) => [
				goal.id as string,
				{ id: goal.id as string, name: goal.name, state_key: goal.state_key ?? null }
			])
	);
	const suggestions: ProposedSuggestion[] = [];
	for (const s of raw.slice(0, 5)) {
		if (!s.title) continue;
		const evidenceRefs = sanitizeEvidenceRefs(s.evidence_refs, refCtx);
		if (!evidenceRefs.length) continue;
		let preview = sanitizePreview(s.preview);
		let operations: LoopOperation[] = [];
		let undoOperations: LoopOperation[] = [];
		const recordFix =
			Array.isArray(s.operations) &&
			s.operations.length === 1 &&
			(s.operations[0]?.tool === 'update_onto_goal' ||
				s.operations[0]?.tool === 'update_onto_project');
		if (recordFix || (evidence && Array.isArray(s.operations) && s.operations.length)) {
			const result = recordFix
				? buildRecordFix({
						projectId: ctx.projectId,
						rawOperations: s.operations,
						goals: fixGoals,
						project: {
							id: ctx.projectId,
							description: ctx.projectDescription,
							type_key: ctx.projectTypeKey ?? null
						}
					})
				: buildDriftFix({
						projectId: ctx.projectId,
						rawOperations: s.operations,
						documents: fixDocuments
					});
			if ('fix' in result) {
				operations = result.fix.operations;
				undoOperations = result.fix.undoOperations;
				// The preview shows exactly what approval changes, not the model's paraphrase.
				preview = {
					kind: 'drift',
					summary: preview?.summary ?? s.title.slice(0, 200),
					before: result.fix.before,
					after: result.fix.after,
					...(preview?.impact ? { impact: preview.impact } : {})
				};
			} else {
				// Not safe to apply as proposed; the finding still stands on its evidence.
				console.warn(
					`[ProjectLoops] drift fix dropped (${result.rejected}); keeping the finding informational`,
					{ projectId: ctx.projectId }
				);
			}
		}
		suggestions.push({
			kind: 'drift',
			risk_tier: 2,
			title: s.title.slice(0, 200),
			rationale: s.rationale,
			why_now: truncate(s.why_now, 220),
			confidence: typeof s.confidence === 'number' ? s.confidence : undefined,
			evidence_refs: evidenceRefs,
			preview,
			freshness_state: 'fresh',
			reversible: true,
			operations,
			undo_operations: undoOperations
		});
	}
	return suggestions;
}

/** A record the freshness radar has an open concern about (tasker 106 roll-up). */
export type RadarConcernSubject = { kind: string; id: string; title: string };

/**
 * One owner per stale record. The freshness radar owns "this record lags a newer decision"
 * (tasker 106), so the loop drops a drift or outdated-doc finding whose stale subject the radar
 * already tracks: the document a fix or flag would change, or the first-cited (stale) record.
 */
export function withoutRadarOwnedFindings(
	suggestions: ProposedSuggestion[],
	concerns: readonly RadarConcernSubject[]
): { kept: ProposedSuggestion[]; dropped: number } {
	if (!concerns.length) return { kept: suggestions, dropped: 0 };
	const owned = new Set(concerns.map((concern) => concern.id));
	const kept = suggestions.filter((suggestion) => {
		if (suggestion.kind !== 'drift' && suggestion.kind !== 'doc_outdated') return true;
		const targets = suggestion.operations
			.map((operation) => {
				const args = operation.args as Record<string, unknown>;
				return args?.document_id ?? args?.task_id;
			})
			.filter((id): id is string => typeof id === 'string');
		const staleSubject = targets[0] ?? suggestion.evidence_refs?.[0]?.entity_id;
		return !(staleSubject && owned.has(staleSubject));
	});
	return { kept, dropped: suggestions.length - kept.length };
}

function withDriftEvidenceRecords(ctx: LoopContext, evidence: ProjectDriftEvidence): LoopContext {
	const documentIds = new Set(ctx.documents.map((doc) => doc.id));
	const taskIds = new Set(ctx.tasks.map((task) => task.id));
	const documents = [...ctx.documents];
	const tasks = [...ctx.tasks];
	const shown = [
		...evidence.changes.map((change) => ({
			kind: 'document',
			id: change.documentId,
			title: change.documentTitle
		})),
		...evidence.related
	];
	for (const item of shown) {
		if (item.kind === 'document' && !documentIds.has(item.id)) {
			documentIds.add(item.id);
			documents.push({
				id: item.id,
				title: item.title,
				type_key: null,
				state_key: null,
				description: null,
				updated_at: null,
				parent_id: null
			});
		}
		if (item.kind === 'task' && !taskIds.has(item.id)) {
			taskIds.add(item.id);
			tasks.push({
				id: item.id,
				title: item.title,
				description: null,
				state_key: null,
				updated_at: null
			});
		}
	}
	return { ...ctx, documents, tasks };
}

/**
 * TASK CONFLICTS (tier 1)
 * Flags duplicate/contradictory open tasks non-destructively. The operation
 * writes conflict metadata to one task; it does not delete, merge, or complete.
 */
export async function generateTaskConflicts(params: {
	llm: SmartLLMService;
	ctx: LoopContext;
	userId: string;
	chatSessionId?: string;
	runId?: string;
	/** Jev's shortlist (taskPairs.ts); the pass classifies only these pairs. */
	candidatePairs: TaskConflictCandidatePair[];
	signal?: AbortSignal;
	onUsage: (event: UsageEvent) => Promise<void>;
}): Promise<ProposedSuggestion[]> {
	const { ctx } = params;
	if (ctx.tasks.length < 2) return [];
	const candidatePairs = params.candidatePairs;
	if (!candidatePairs.length) return [];
	const candidatePairKeys = new Set(
		candidatePairs.map((pair) => taskPairKey(pair.taskAId, pair.taskBId))
	);

	const systemPrompt = [
		'You are a BuildOS task reviewer. Find open tasks that appear duplicated,',
		'contradictory, or mutually blocking by classifying the provided candidate pairs',
		'against the task list and project goals.',
		'',
		'Rules:',
		'- Be conservative. Prefer no suggestion over a weak match.',
		'- Do not delete, merge, or mark tasks done.',
		'- Do NOT re-raise a task conflict that was already reviewed unless materially new evidence changes the conflict.',
		'- Only raise conflicts from the candidate pairs listed in the prompt.',
		'- Do not treat parent/subtask relationships or intentionally parallel work as duplicates.',
		'- For each conflict, emit one non-destructive update_onto_task operation',
		'  that flags ONE task with props:',
		'  { "loop_flagged_conflict": true, "loop_conflict_kind": "duplicate|contradiction|blocked_by", "loop_conflict_with_task_id": "<other task id>", "loop_conflict_reason": "<short reason>" }',
		'- Only use task ids provided in the task list.',
		'',
		'Return ONLY JSON: { "suggestions": [ {',
		'  "title": string,',
		'  "why_now": string,',
		'  "rationale": string,',
		'  "confidence": number,',
		'  "evidence_refs": [ { "entity_type": "task", "entity_id": "<uuid>", "reason": string } ],',
		'  "preview": { "kind": "task_merge", "summary": string, "before": [string], "after": [string], "impact": string },',
		'  "operations": [ { "tool": "update_onto_task", "args": { "task_id": "<uuid>", "props": {…} }, "label": string } ]',
		'} ] }',
		'If no clear conflicts exist, return { "suggestions": [] }.'
	].join('\n');

	const userPrompt = `${PROJECT_HEADER(ctx)}\n\nOpen tasks:\n${describeTasks(ctx.tasks)}\n\nCandidate pairs to classify:\n${describeTaskConflictCandidatePairs(candidatePairs, ctx)}\n\n${priorDecisionContext(ctx)}`;

	const raw = await callGenerator({
		llm: params.llm,
		userId: params.userId,
		chatSessionId: params.chatSessionId,
		ctx: params.ctx,
		runId: params.runId,
		generator: 'project_loop_task_conflicts',
		systemPrompt,
		userPrompt,
		signal: params.signal,
		onUsage: params.onUsage
	});

	const knownTaskIds = new Set(ctx.tasks.map((task) => task.id));
	const allowedTools = new Set(['update_onto_task']);

	const suggestions: ProposedSuggestion[] = [];
	for (const s of raw) {
		if (!s || typeof s !== 'object') continue;
		const sanitizedOperations = sanitizeCompleteOperations('project_loop_task_conflicts', s, {
			projectId: ctx.projectId,
			allowedTools,
			knownTaskIds
		});
		if (!sanitizedOperations) continue;
		const evidenceRefs = sanitizeEvidenceRefs(s.evidence_refs, ctx);
		if (evidenceRefs.filter((ref) => ref.entity_type === 'task').length < 2) continue;
		const operations = filterTaskConflictOperations(sanitizedOperations, {
			knownTaskIds,
			evidenceRefs,
			candidatePairKeys
		});
		// A conflict filter drop means the model proposed something unusable;
		// never ship the surviving remainder as if it were the whole suggestion.
		if (
			operations.length !== 1 ||
			operations.length !== sanitizedOperations.length ||
			!s.title
		) {
			continue;
		}
		suggestions.push({
			kind: 'task_conflict',
			risk_tier: 1,
			title: s.title.slice(0, 200),
			rationale: s.rationale,
			why_now: truncate(s.why_now, 220),
			confidence: typeof s.confidence === 'number' ? s.confidence : undefined,
			evidence_refs: evidenceRefs,
			preview: sanitizePreview(s.preview),
			freshness_state: 'fresh',
			reversible: true,
			operations,
			undo_operations: taskConflictUndoOperations(operations, ctx)
		});
	}
	assertSomeProposalKept('task conflicts', raw, suggestions.length);
	return suggestions;
}
