// apps/web/src/lib/components/agent/agent-chat-session.ts
import {
	KNOWLEDGE_FOCUS_METADATA_KEY,
	readKnowledgeFocusRef,
	type KnowledgeFocusRef
} from '@buildos/shared-agent-ops/knowledge';
import type { RestoreHistoryWindow } from '$lib/types/chat-session-restore';
import {
	buildGuidedSearchTrailFromResult,
	buildWebContentFlagTrailFromResult,
	buildWebNavigateTrailFromResult
} from './agent-chat-tool-progress';
import type { PendingChangeViewV1 } from '$lib/services/agentic-chat-v2/pending-change';
import {
	readAgentChatWorkflowProgress,
	workflowMessageTurnId,
	workflowThinkingStatus,
	type AgentChatWorkflowProgress
} from './agent-chat-workflow';
// apps/web/src/lib/components/agent/agent-chat-session.ts
import { dev } from '$app/environment';
import type {
	ChatAttachmentRef,
	ChatContextType,
	ChatRole,
	ChatSession,
	ChatToolExecution
} from '@buildos/shared-types';
import type { ProjectFocus } from '$lib/types/agent-chat-enhancement';
import { compareVoiceNotesInGroup, type VoiceNote } from '$lib/types/voice-notes';
import type { FastAgentPrewarmRequest } from '$lib/services/agentic-chat-v2';
import type { FastChatContextWarmReceipt } from '$lib/services/agentic-chat-v2/context-cache';
import {
	buildProjectWideFocus as buildScopeProjectWideFocus,
	isAgenticChatContextType,
	isProjectScopedContext,
	normalizeAgenticChatContextType,
	normalizeProjectFocus
} from '$lib/services/agentic-chat-v2/scope';
import type {
	ActivityEntry,
	AgentTimelineItem,
	CreatedEntityRef,
	ThinkingBlockMessage,
	UIMessage
} from './agent-chat.types';
import {
	createToolPresenter,
	extractCreatedEntityFromResult,
	isQueryTargetTool,
	toAwaitingChoiceAction,
	toAwaitingChoiceVerb,
	toFailureAction,
	toolResultAwaitsUser,
	toPastTenseAction,
	type ToolActivityLine
} from './agent-chat-tool-presenter';
import { describeToolOutcome } from './agent-chat-tool-outcome';
import type { ContextSelectionEventV1 } from '@buildos/shared-types';
import { CONTEXT_SELECTION_METADATA_KEY, normalizeContextSelection } from './agent-chat-turn-cards';
import { isInternalAgenticControlToolName } from './agent-chat.constants';
import { formatElapsedDuration } from './agent-chat-formatters';
import { timelineItemsFromMessages, restoreTimelineToolDetails } from './agent-chat-timeline';
import { buildFreshnessCardUIMessage, isFreshnessCardMetadata } from './freshness-radar-card';
import {
	buildDocumentChangeCards,
	extractDocumentChangeReceipt,
	type DocumentChangeCard,
	type DocumentChangeReceipt
} from './document-change-cards';
import {
	buildTableChangeCards,
	extractTableChangeReceipt,
	type TableChangeCard,
	type TableChangeReceipt
} from './table-change-cards';
import {
	buildKnowledgeTray,
	extractGuidedSearch,
	type GuidedSearchView,
	type KnowledgeTray
} from './knowledge-search-tray';

export type PreparedPromptClient = {
	id: string;
	key: string;
	expires_at: string;
	cache_key: string;
	prompt_variant?: string;
	default_surface_profile?: string;
	prepared_surface_profiles?: string[];
	system_prompt_sha256?: string;
};

type LoadedChatMessage = {
	id: string;
	session_id?: string;
	user_id?: string;
	role: 'user' | 'assistant' | string;
	content: string;
	created_at: string;
	metadata?: Record<string, any>;
	attachments?: ChatAttachmentRef[];
	tool_calls?: any;
	tool_call_id?: string;
};

type LoadedChatTurnRun = {
	id: string;
	session_id?: string;
	user_id?: string;
	stream_run_id?: string | null;
	client_turn_id?: string | null;
	status?: string | null;
	finished_reason?: string | null;
	request_message?: string | null;
	assistant_message_id?: string | null;
	started_at?: string | null;
	finished_at?: string | null;
	created_at?: string | null;
	updated_at?: string | null;
};

type LoadedChatSessionPayload = {
	session: ChatSession;
	messages?: LoadedChatMessage[];
	toolExecutions?: LoadedChatToolExecution[];
	turnRuns?: LoadedChatTurnRun[];
	timelineItems?: AgentTimelineItem[];
	/** Turn cards: the context finder's picks per turn (turn events, kept 7 days). */
	contextSelections?: unknown[];
	/** The user's words each write came from, by provider tool-call id (turn events, 7 days). */
	sourceQuotes?: Record<string, unknown>;
	/**
	 * Current body hash of each document a turn in this chat edited, by document id. A rebuilt
	 * change card whose pre-edit hash equals it is no longer in place, so it reads Undone.
	 */
	documentHashes?: Record<string, unknown>;
	truncated?: boolean;
	historyWindow?: Partial<Pick<RestoreHistoryWindow, 'toolsTruncated' | 'eventsTruncated'>>;
	voiceNotes?: VoiceNote[];
	pendingChange?: PendingChangeViewV1 | null;
};

type LoadedChatToolExecution = Pick<
	ChatToolExecution,
	| 'id'
	| 'message_id'
	| 'client_turn_id'
	| 'tool_name'
	| 'tool_category'
	| 'gateway_op'
	| 'help_path'
	| 'sequence_index'
	| 'arguments'
	| 'result'
	| 'result_count'
	| 'zero_result'
	| 'execution_time_ms'
	| 'tokens_consumed'
	| 'success'
	| 'error_message'
	| 'requires_user_action'
	| 'affected_entities'
	| 'created_at'
> &
	Partial<Pick<ChatToolExecution, 'provider_tool_call_id'>>;

type RestoredToolActivitySource = {
	id: string;
	source: 'tool_execution' | 'metadata_trace';
	messageId?: string | null;
	clientTurnId?: string | null;
	toolName: string;
	toolCategory?: string | null;
	gatewayOp?: string | null;
	helpPath?: string | null;
	sequenceIndex?: number | null;
	arguments?: unknown;
	argumentPreview?: string | null;
	result?: unknown;
	resultPreview?: string | null;
	resultCount?: number | null;
	zeroResult?: boolean | null;
	success: boolean;
	errorMessage?: string | null;
	requiresUserAction?: boolean | null;
	affectedEntities?: unknown;
	durationMs?: number | null;
	tokensConsumed?: number | null;
	createdAt?: string | null;
	/** The user's words this write came from (`from_quote`), when it was kept. */
	sourceQuote?: string | null;
};

export interface AgentChatSessionSnapshot {
	session: ChatSession;
	contextType: ChatContextType;
	selectedEntityId?: string;
	selectedContextLabel: string;
	projectFocus: ProjectFocus | null;
	/** The knowledge entry (person, organization…) the chat was started about, if any. */
	knowledgeFocus: KnowledgeFocusRef | null;
	messages: UIMessage[];
	timelineItems: AgentTimelineItem[];
	voiceNotesByGroupId: Record<string, VoiceNote[]>;
	turnRuns: LoadedChatTurnRun[];
	activeTurnRun: LoadedChatTurnRun | null;
	/** Changes a failed write left owed, in this chat's scope ("didn't finish" strip). */
	pendingChange: PendingChangeViewV1 | null;
}

const DEFAULT_CHAT_SESSION_TITLES = [
	'Agent Session',
	'Project Assistant',
	'Calendar Assistant',
	'Brief Chat',
	'General Assistant',
	'New Project Creation',
	'Project Audit',
	'Project Forecast',
	'Daily Brief Settings',
	'Chat session',
	'Untitled Chat'
].map((title) => title.toLowerCase());

export function isProjectContext(context: ChatContextType | null | undefined): boolean {
	return isProjectScopedContext(context);
}

export function normalizeSessionContextType(context: string | null | undefined): ChatContextType {
	const normalized = normalizeAgenticChatContextType(context);
	return isAgenticChatContextType(normalized) ? normalized : 'global';
}

export function buildProjectWideFocus(
	projectId: string,
	projectName?: string | null
): ProjectFocus {
	return buildScopeProjectWideFocus(projectId, projectName);
}

export function buildProjectFocusLabel(focus: ProjectFocus): string {
	const projectName = focus.projectName?.trim() || 'Project';
	if (focus.focusType === 'project-wide') return projectName;
	const entityName = focus.focusEntityName?.trim();
	const focusType = focus.focusType.charAt(0).toUpperCase() + focus.focusType.slice(1);
	return `${entityName || focusType} (${projectName})`;
}

function normalizeProjectFocusClient(focus?: ProjectFocus | null): ProjectFocus | null {
	return normalizeProjectFocus(focus);
}

function isPlaceholderSessionTitle(title?: string | null): boolean {
	const normalized = title?.trim().toLowerCase();
	if (!normalized) return true;
	return DEFAULT_CHAT_SESSION_TITLES.includes(normalized);
}

export function deriveSessionTitle(session: ChatSession | null | undefined): string | null {
	if (!session) return null;
	const rawTitle = session.title?.trim() ?? '';
	const autoTitle = session.auto_title?.trim() ?? '';

	if (rawTitle && !isPlaceholderSessionTitle(rawTitle)) {
		return rawTitle;
	}

	if (autoTitle) {
		return autoTitle;
	}

	return rawTitle || null;
}

/**
 * HTTP failure from an agent endpoint with a message safe to surface
 * directly in the chat error banner. `message` is status-aware: a 402
 * consumption freeze carries the server's billing guidance instead of a
 * generic "try again".
 */
export class AgentRequestError extends Error {
	status: number;
	code: string | null;

	constructor(message: string, status: number, code: string | null = null) {
		super(message);
		this.name = 'AgentRequestError';
		this.status = status;
		this.code = code;
	}
}

function describeAgentRequestFailure(
	status: number,
	serverMessage: string | null,
	fallback: string
): string {
	if (status === 402) {
		return serverMessage ?? 'Upgrade required to continue. Your workspace remains readable.';
	}
	if (status === 401) {
		return 'Your session has expired. Refresh the page and sign in again.';
	}
	if (status === 429) {
		return (
			serverMessage ??
			"You're sending requests too quickly — wait a few seconds and try again."
		);
	}
	if (status >= 400 && status < 500 && serverMessage) {
		return serverMessage;
	}
	return fallback;
}

/** Reads the ApiResponse-style error body (`{ error, code }`) off a failed response. */
export async function buildAgentRequestError(
	response: Response,
	fallback: string
): Promise<AgentRequestError> {
	let serverMessage: string | null = null;
	let code: string | null = null;
	try {
		const body = await response.json();
		if (body && typeof body === 'object') {
			const record = body as Record<string, unknown>;
			serverMessage =
				typeof record.error === 'string'
					? record.error
					: typeof record.message === 'string'
						? record.message
						: null;
			code = typeof record.code === 'string' ? record.code : null;
		}
	} catch {
		/* non-JSON error body */
	}
	return new AgentRequestError(
		describeAgentRequestFailure(response.status, serverMessage, fallback),
		response.status,
		code
	);
}

export async function prewarmAgentContext(
	payload: FastAgentPrewarmRequest,
	options: { signal?: AbortSignal } = {}
): Promise<{
	session: ChatSession | null;
	prewarmedContext: FastChatContextWarmReceipt | null;
	preparedPrompt: PreparedPromptClient | null;
	preparedPromptsEnabled: boolean;
	reason: string | null;
} | null> {
	try {
		const response = await fetch('/api/agent/v2/prewarm', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json'
			},
			signal: options.signal,
			body: JSON.stringify(payload)
		});
		if (!response.ok) {
			// Throw so session bootstrap can surface the status-specific message
			// (402 freeze, 401 expiry). The background prewarm orchestrator
			// catches and logs.
			throw await buildAgentRequestError(
				response,
				'Unable to prepare a chat session right now.'
			);
		}

		const result = await response.json();
		if (!result?.success) {
			return null;
		}

		const session = result?.data?.session ?? null;
		const prewarmedContext = result?.data?.prewarmed_context ?? null;
		const preparedPrompt = result?.data?.prepared_prompt ?? null;
		const reason = typeof result?.data?.reason === 'string' ? result.data.reason : null;
		return {
			session: session as ChatSession | null,
			prewarmedContext: prewarmedContext as FastChatContextWarmReceipt | null,
			preparedPrompt: preparedPrompt as PreparedPromptClient | null,
			preparedPromptsEnabled: result?.data?.prepared_prompts_enabled !== false,
			reason
		};
	} catch (err) {
		if ((err as DOMException)?.name === 'AbortError' || err instanceof AgentRequestError) {
			throw err;
		}
		if (dev) {
			console.warn('[AgentChat] Prewarm failed:', err);
		}
		return null;
	}
}

export interface ActiveTurnRunProbeResult {
	hasActiveTurnRun: boolean;
	activeTurnRunId: string | null;
}

/**
 * Use the ownership-checked worker gateway: ordinary authenticated clients
 * cannot select chat_turn_runs under RLS. An empty result from that legacy
 * query incorrectly announced completion while worker turns were still active.
 * Returns null on failure so callers keep polling with backoff.
 */
export async function probeActiveTurnRun(
	sessionId: string,
	options: { signal?: AbortSignal } = {}
): Promise<ActiveTurnRunProbeResult | null> {
	try {
		const response = await fetch(
			`/api/agent/v2/turns?session_id=${encodeURIComponent(sessionId)}`,
			{
				cache: 'no-store',
				signal: options.signal
			}
		);
		if (!response.ok) return null;
		const result = await response.json().catch(() => null);
		const turns: unknown = result?.data?.turns;
		if (result?.success !== true || !Array.isArray(turns) || turns.length > 8) return null;
		// A malformed receipt is unknown, never proof that the turn finished.
		for (const turn of turns) {
			if (
				!isRecord(turn) ||
				(turn.status !== 'queued' && turn.status !== 'running') ||
				!isRecord(turn.handle) ||
				turn.handle.sessionId !== sessionId ||
				!stringValue(turn.handle.turnRunId)
			)
				return null;
		}
		const active = turns[0];
		return {
			hasActiveTurnRun: Boolean(active),
			activeTurnRunId: active ? active.handle.turnRunId : null
		};
	} catch (err) {
		if ((err as DOMException)?.name === 'AbortError') {
			throw err;
		}
		return null;
	}
}

// The browser timezone sync lives in a small util so the root layout can run it on
// every signed-in page load without pulling this module into the initial bundle.
import { resolveBrowserTimezone, syncBrowserTimezone } from '$lib/utils/browser-timezone-sync';
export { resolveBrowserTimezone, syncBrowserTimezone };

const AGENT_TURNS_WARMUP_URL = '/api/agent/v2/turns?warm=1';
/** A booted function instance stays warm for minutes; reopening inside this window skips the GET. */
const AGENT_TURNS_WARMUP_REUSE_MS = 60_000;
let lastTurnsWarmupAtMs: number | null = null;

/**
 * Boots the turn-admission function before the first send (S12). It is a
 * separate Vercel function from prewarm, and its cold start cost ~1.3 s on the
 * first send after idle. Fire-and-forget: never awaited, never throws. Returns
 * whether a request was started.
 */
export function warmAgentChatTurnRoute(
	options: { signal?: AbortSignal; nowMs?: number } = {}
): boolean {
	const nowMs = options.nowMs ?? Date.now();
	if (options.signal?.aborted) return false;
	if (lastTurnsWarmupAtMs !== null && nowMs - lastTurnsWarmupAtMs < AGENT_TURNS_WARMUP_REUSE_MS) {
		return false;
	}
	lastTurnsWarmupAtMs = nowMs;
	try {
		void fetch(AGENT_TURNS_WARMUP_URL, {
			method: 'GET',
			cache: 'no-store',
			credentials: 'same-origin',
			signal: options.signal
		}).catch(() => {
			// Closed before it landed, or offline: let the next open try again.
			lastTurnsWarmupAtMs = null;
		});
	} catch {
		lastTurnsWarmupAtMs = null;
		return false;
	}
	return true;
}

export function resetAgentChatTurnRouteWarmupForTests(): void {
	lastTurnsWarmupAtMs = null;
}

/**
 * Opening the chat warms what the first turn needs before the user sends: the
 * browser timezone, and the turn-admission function (prewarm's POST runs in a
 * different function, so it never warmed this one).
 */
export async function warmAgentChatStreamTransport(
	options: { signal?: AbortSignal } = {}
): Promise<boolean> {
	if (options.signal?.aborted) return false;
	warmAgentChatTurnRoute({ signal: options.signal });
	try {
		return await syncBrowserTimezone();
	} catch (err) {
		if (dev) {
			console.warn('[AgentChat] Chat warmup failed:', err);
		}
		return false;
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stringValue(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

function numberValue(value: unknown): number | null {
	if (typeof value === 'number' && Number.isFinite(value)) return value;
	if (typeof value === 'string') {
		const parsed = Number.parseFloat(value);
		return Number.isFinite(parsed) ? parsed : null;
	}
	return null;
}

function parseRecord(value: unknown): Record<string, unknown> | null {
	if (isRecord(value)) return value;
	if (typeof value !== 'string') return null;
	try {
		const parsed = JSON.parse(value);
		return isRecord(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

function compactLabel(value: unknown, maxLength = 90): string | null {
	const raw = stringValue(value);
	if (!raw) return null;
	const normalized = raw.replace(/\s+/g, ' ').trim();
	if (
		/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
			normalized
		)
	) {
		return null;
	}
	if (normalized.length <= maxLength) return normalized;
	return `${normalized.slice(0, Math.max(0, maxLength - 3))}...`;
}

/**
 * Cache-free presenter for the restored (session-snapshot) path. Shares the single
 * per-tool display table in agent-chat-tool-presenter with the live streaming path.
 * Context getters return null/undefined so entity names resolve only from the
 * persisted args/result payloads (no live name cache, no project focus).
 */
let restoredToolPresenter: ReturnType<typeof createToolPresenter> | null = null;
function getRestoredToolPresenter(): ReturnType<typeof createToolPresenter> {
	if (!restoredToolPresenter) {
		restoredToolPresenter = createToolPresenter({
			getContextType: () => null,
			getEntityId: () => undefined,
			getContextLabel: () => null,
			getProjectFocus: () => null,
			getResolvedProjectFocus: () => null,
			isDev: false
		});
	}
	return restoredToolPresenter;
}

/**
 * Presenter for one restored chat: it learns entity names from every stored
 * tool result first, so a line whose args hold only an id ("Listed goals")
 * still names its project when another call in the chat loaded it.
 */
function createRestoredNamePresenter(
	sources: RestoredToolActivitySource[]
): ReturnType<typeof createToolPresenter> {
	const presenter = createToolPresenter({
		getContextType: () => null,
		getEntityId: () => undefined,
		getContextLabel: () => null,
		getProjectFocus: () => null,
		getResolvedProjectFocus: () => null,
		isDev: false
	});
	for (const source of sources) {
		if (!source.success) continue;
		const record = parseRecord(source.result) ?? parseRecord(source.resultPreview);
		if (record) presenter.indexEntitiesFromPayload(record);
	}
	return presenter;
}

function formatRestoredToolActivity(
	source: RestoredToolActivitySource,
	presenter: ReturnType<typeof createToolPresenter> = getRestoredToolPresenter()
): { content: string; line: Omit<ToolActivityLine, 'text'>; outcome?: string } {
	const args = parseRecord(source.arguments) ?? parseRecord(source.argumentPreview) ?? {};
	const resultRecord = parseRecord(source.result) ?? parseRecord(source.resultPreview);
	const formattedDuration = formatElapsedDuration(source.durationMs);
	const durationSuffix = formattedDuration ? ` (${formattedDuration})` : '';
	const error = source.errorMessage ? compactLabel(source.errorMessage, 120) : undefined;
	const errorSuffix = error ? ` - ${error}` : '';

	const descriptor = presenter.describeToolDisplay(source.toolName, args, {
		resultRecord,
		genericPrefix: true,
		gatewayOp: source.gatewayOp ?? null
	});

	if (!descriptor) {
		// Tool has no formatter and no CRUD prefix: keep a readable last-resort label.
		const readable = source.toolName.replace(/_/g, ' ');
		if (source.success) {
			const verb = `Used ${readable}`;
			return { content: `${verb}${durationSuffix}`, line: { verb, tone: 'done' } };
		}
		const verb = `Failed to run ${readable}`;
		return {
			content: `${verb}${errorSuffix}`,
			line: { verb, tone: 'failed', ...(error ? { error } : {}) }
		};
	}

	const target = descriptor.target;
	const targetParts = target
		? { target, ...(isQueryTargetTool(source.toolName) ? { quoted: true } : {}) }
		: {};
	// A saved text's label reads as a name, so it is shown without quotes (tasker 178).
	const targetSuffix = !target
		? ''
		: source.toolName === 'read_saved_text'
			? `: ${target}`
			: `: "${target}"`;
	if (
		source.success &&
		(source.requiresUserAction === true || toolResultAwaitsUser(resultRecord))
	) {
		return {
			content: `${toAwaitingChoiceAction(descriptor.action, target)}${durationSuffix}`,
			line: {
				verb: toAwaitingChoiceVerb(descriptor.action),
				tone: 'awaiting',
				...targetParts
			}
		};
	}
	if (source.success) {
		const verb = toPastTenseAction(descriptor.action);
		const outcome = describeToolOutcome(source.toolName, resultRecord);
		return {
			content: `${verb}${targetSuffix}${durationSuffix}`,
			line: { verb, tone: 'done', ...targetParts },
			...(outcome ? { outcome } : {})
		};
	}
	const verb = `Failed to ${toFailureAction(descriptor.action)}`;
	return {
		content: `${verb}${targetSuffix}${errorSuffix}`,
		line: { verb, tone: 'failed', ...targetParts, ...(error ? { error } : {}) }
	};
}

function sortRestoredToolSources(
	left: RestoredToolActivitySource,
	right: RestoredToolActivitySource
): number {
	const leftSequence = left.sequenceIndex ?? Number.POSITIVE_INFINITY;
	const rightSequence = right.sequenceIndex ?? Number.POSITIVE_INFINITY;
	if (leftSequence !== rightSequence) return leftSequence - rightSequence;

	const leftTime = left.createdAt ? new Date(left.createdAt).getTime() : 0;
	const rightTime = right.createdAt ? new Date(right.createdAt).getTime() : 0;
	if (leftTime !== rightTime) return leftTime - rightTime;

	return left.id.localeCompare(right.id);
}

/**
 * The quote a stored write came from. The worker keeps it on the execution's first affected
 * record (`affected_entities[0].source_quote`; a held write stores none). Before that, and for
 * turns from the last 7 days, the turn's `tool_call` event has it, keyed by provider tool-call
 * id. Absent in both means the row restores without a quote.
 */
function storedSourceQuote(
	execution: LoadedChatToolExecution,
	sourceQuotes: Record<string, unknown>
): string | null {
	const affected = Array.isArray(execution.affected_entities) ? execution.affected_entities : [];
	const candidates = [
		...affected.map((entity) => (isRecord(entity) ? entity.source_quote : null)),
		execution.provider_tool_call_id ? sourceQuotes[execution.provider_tool_call_id] : null
	];
	for (const candidate of candidates) {
		if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
	}
	return null;
}

function mapToolExecutionsToSources(
	toolExecutions: LoadedChatToolExecution[] | undefined,
	sourceQuotes: Record<string, unknown> = {}
): RestoredToolActivitySource[] {
	return (toolExecutions ?? [])
		.filter(
			(execution) =>
				execution?.id &&
				execution?.tool_name &&
				// Live turns hide worker review controls; a reload must too.
				!isInternalAgenticControlToolName(execution.tool_name)
		)
		.map((execution) => ({
			id: execution.id,
			source: 'tool_execution' as const,
			messageId: execution.message_id,
			clientTurnId: execution.client_turn_id,
			toolName: execution.tool_name,
			toolCategory: execution.tool_category,
			gatewayOp: execution.gateway_op,
			helpPath: execution.help_path,
			sequenceIndex: execution.sequence_index,
			arguments: execution.arguments,
			result: execution.result,
			resultCount: execution.result_count,
			zeroResult: execution.zero_result,
			success: execution.success === true,
			errorMessage: execution.error_message,
			requiresUserAction: execution.requires_user_action,
			affectedEntities: execution.affected_entities,
			durationMs: execution.execution_time_ms,
			tokensConsumed: execution.tokens_consumed,
			createdAt: execution.created_at,
			sourceQuote: storedSourceQuote(execution, sourceQuotes)
		}));
}

function parseMetadataToolTrace(
	messageId: string,
	metadata?: Record<string, any>
): RestoredToolActivitySource[] {
	const trace = metadata?.fastchat_tool_trace_v1;
	if (!Array.isArray(trace)) return [];

	return trace
		.map((entry, index): RestoredToolActivitySource | null => {
			if (!isRecord(entry)) return null;
			const toolName = stringValue(entry.tool_name) ?? stringValue(entry.toolName);
			if (!toolName || isInternalAgenticControlToolName(toolName)) return null;
			const toolCallId = stringValue(entry.tool_call_id) ?? stringValue(entry.toolCallId);
			return {
				id: toolCallId ?? `${messageId}-trace-${index}`,
				source: 'metadata_trace',
				messageId,
				toolName,
				gatewayOp: stringValue(entry.op) ?? stringValue(entry.gateway_op),
				sequenceIndex: index + 1,
				argumentPreview: stringValue(entry.arguments_preview),
				resultPreview: stringValue(entry.result_preview),
				success: entry.success !== false,
				errorMessage: stringValue(entry.error),
				durationMs: numberValue(entry.duration_ms)
			};
		})
		.filter((entry): entry is RestoredToolActivitySource => Boolean(entry));
}

function addToolSourcesByKey(
	map: Map<string, RestoredToolActivitySource[]>,
	key: string | null | undefined,
	source: RestoredToolActivitySource
): void {
	if (!key) return;
	const existing = map.get(key) ?? [];
	existing.push(source);
	map.set(key, existing);
}

function uniqueToolSources(sources: RestoredToolActivitySource[]): RestoredToolActivitySource[] {
	const seen = new Set<string>();
	const unique: RestoredToolActivitySource[] = [];
	for (const source of sources) {
		const key = `${source.source}:${source.id}`;
		if (seen.has(key)) continue;
		seen.add(key);
		unique.push(source);
	}
	return unique;
}

function buildRestoredToolBlock(params: {
	idSuffix: string;
	timestamp?: string | null;
	sources: RestoredToolActivitySource[];
	/** The turn these tool calls ran in; "Working from" chips key their read ticks on it. */
	turnRunId?: string | null;
	/** Name-aware presenter for the whole chat (see createRestoredNamePresenter). */
	presenter?: ReturnType<typeof createToolPresenter>;
	/** The turn's context-finder receipt, kept as a hidden activity for turn cards. */
	contextSelection?: ContextSelectionEventV1 | null;
}): ThinkingBlockMessage | null {
	const sortedSources = uniqueToolSources(params.sources).sort(sortRestoredToolSources);
	// A turn that only got context (no tool ran) still restores its context list.
	if (sortedSources.length === 0 && !params.contextSelection) return null;

	const activities: ActivityEntry[] = sortedSources.map((source) => {
		const formatted = formatRestoredToolActivity(source, params.presenter);
		return {
			id: `restored-tool-${source.source}-${source.id}`,
			content: formatted.content,
			timestamp: new Date(source.createdAt ?? params.timestamp ?? Date.now()),
			activityType: 'tool_call',
			status: source.success ? 'completed' : 'failed',
			toolCallId: source.id,
			metadata: {
				restored: true,
				line: formatted.line,
				...(formatted.outcome ? { outcome: formatted.outcome } : {}),
				source: source.source,
				toolName: source.toolName,
				toolCategory: source.toolCategory ?? undefined,
				gatewayOp: source.gatewayOp ?? undefined,
				helpPath: source.helpPath ?? undefined,
				toolExecutionId: source.source === 'tool_execution' ? source.id : undefined,
				toolCallId: source.source === 'metadata_trace' ? source.id : undefined,
				arguments: source.arguments ?? source.argumentPreview,
				result: source.result ?? source.resultPreview,
				resultCount: source.resultCount ?? undefined,
				zeroResult: source.zeroResult ?? undefined,
				requiresUserAction: source.requiresUserAction ?? undefined,
				affectedEntities: source.affectedEntities ?? undefined,
				error: source.errorMessage ?? undefined,
				status: source.success ? 'completed' : 'failed',
				durationMs: source.durationMs ?? undefined,
				tokensConsumed: source.tokensConsumed ?? undefined,
				...(source.sourceQuote ? { sourceQuote: source.sourceQuote } : {}),
				...(source.toolName === 'web_navigate'
					? { progressSteps: buildWebNavigateTrailFromResult(source.result) }
					: source.toolName === 'find_in_knowledge' ||
						  source.toolName === 'explore_knowledge'
						? {
								// Stored results may be a JSON string.
								progressSteps: buildGuidedSearchTrailFromResult(
									parseRecord(source.result)
								)
							}
						: source.toolName === 'web_search' || source.toolName === 'web_visit'
							? (() => {
									// Only a flagged page leaves a line under these.
									const flags = buildWebContentFlagTrailFromResult(
										parseRecord(source.result)
									);
									return flags.length ? { progressSteps: flags } : {};
								})()
							: {})
			}
		};
	});
	if (params.contextSelection) {
		activities.unshift({
			id: `restored-selection-${params.idSuffix}`,
			content: 'Context picked',
			timestamp: new Date(params.timestamp ?? sortedSources[0]?.createdAt ?? Date.now()),
			activityType: 'ontology_loaded',
			metadata: { restored: true, [CONTEXT_SELECTION_METADATA_KEY]: params.contextSelection }
		});
	}
	const timestamp = params.timestamp ?? sortedSources[0]?.createdAt ?? new Date().toISOString();
	const failedCount = activities.filter((activity) => activity.status === 'failed').length;
	const toolCount = activities.filter((activity) => activity.activityType === 'tool_call').length;

	return {
		id: `restored-tools-${params.idSuffix}`,
		type: 'thinking_block',
		role: 'system' as ChatRole,
		content:
			failedCount > 0
				? `Restored ${toolCount} tool call${toolCount === 1 ? '' : 's'} with ${failedCount} failure${failedCount === 1 ? '' : 's'}`
				: `Restored ${toolCount} tool call${toolCount === 1 ? '' : 's'}`,
		timestamp: new Date(timestamp),
		created_at: timestamp,
		...(params.turnRunId ? { metadata: { turn_run_id: params.turnRunId } } : {}),
		activities,
		status: 'completed',
		isCollapsed: true
	};
}

function mapLoadedMessageToUI(msg: LoadedChatMessage): UIMessage {
	return {
		id: msg.id,
		session_id: msg.session_id,
		user_id: msg.user_id,
		type: msg.role === 'user' ? 'user' : 'assistant',
		role: msg.role as ChatRole,
		content: msg.content,
		timestamp: new Date(msg.created_at),
		created_at: msg.created_at,
		metadata: msg.metadata as Record<string, any> | undefined,
		attachments: Array.isArray(msg.attachments) ? msg.attachments : undefined,
		tool_calls: msg.tool_calls,
		tool_call_id: msg.tool_call_id
	};
}

function restoredWorkflowBlock(
	msg: LoadedChatMessage,
	workflow: AgentChatWorkflowProgress
): ThinkingBlockMessage {
	const fallback =
		msg.role === 'assistant'
			? msg.metadata?.interrupted
				? 'cancelled'
				: 'completed'
			: 'active';
	const status = workflowThinkingStatus(workflow, fallback);
	return {
		id: `restored-workflow-${msg.id}`,
		type: 'thinking_block',
		content: 'Project review',
		timestamp: new Date(msg.created_at),
		metadata: { turn_run_id: workflowMessageTurnId(msg.metadata) },
		isCollapsed: false,
		status,
		activities: [
			{
				id: `workflow-${msg.id}`,
				content: 'Project review',
				timestamp: new Date(msg.created_at),
				activityType: 'state_change',
				status: status === 'error' ? 'failed' : 'completed',
				metadata: { workflow, restored: true, durableWorkflow: true }
			}
		]
	};
}

/**
 * Turn-run id for a restored assistant turn: the id on the assistant row, else
 * the id its client turn maps to (the turn's context selection, joined onto its
 * user message, or a recent turn run), else the turn run that wrote this message.
 */
function createRestoredTurnRunResolver(
	messages: LoadedChatMessage[],
	turnRuns: LoadedChatTurnRun[]
): (msg: LoadedChatMessage, sources: RestoredToolActivitySource[]) => string | null {
	const byClientTurn = new Map<string, string>();
	const byAssistantMessage = new Map<string, string>();
	for (const run of turnRuns) {
		if (run.client_turn_id) byClientTurn.set(run.client_turn_id, run.id);
		if (run.assistant_message_id) byAssistantMessage.set(run.assistant_message_id, run.id);
	}
	for (const msg of messages) {
		const selection = msg.metadata?.context_selection;
		if (
			isRecord(selection) &&
			typeof selection.client_turn_id === 'string' &&
			typeof selection.turn_run_id === 'string'
		) {
			byClientTurn.set(selection.client_turn_id, selection.turn_run_id);
		}
	}
	return (msg, sources) => {
		const clientTurnIds = [
			stringValue(msg.metadata?.client_turn_id),
			...sources.map((source) => source.clientTurnId)
		];
		return (
			workflowMessageTurnId(msg.metadata) ??
			clientTurnIds
				.map((clientTurnId) => (clientTurnId ? byClientTurn.get(clientTurnId) : undefined))
				.find((turnRunId): turnRunId is string => Boolean(turnRunId)) ??
			byAssistantMessage.get(msg.id) ??
			null
		);
	};
}

function mapLoadedMessagesToUI(
	loadedMessages: LoadedChatMessage[] | undefined,
	toolExecutions: LoadedChatToolExecution[] | undefined,
	turnRuns: LoadedChatTurnRun[] = [],
	contextSelections: unknown[] = [],
	sourceQuotes: Record<string, unknown> = {}
): UIMessage[] {
	const selectionByTurn = new Map<string, ContextSelectionEventV1>();
	for (const raw of contextSelections) {
		// Normalized, not just parsed: keeps what each record was handed as (card, text, line).
		const selection = normalizeContextSelection(raw);
		if (selection) selectionByTurn.set(selection.turn_run_id, selection);
	}
	const messages = (loadedMessages ?? []).filter(
		(msg) => msg.role === 'user' || msg.role === 'assistant'
	);
	const restoredTurnRunId = createRestoredTurnRunResolver(messages, turnRuns);
	const loadedMessageIds = new Set(messages.map((message) => message.id));
	const toolSources = mapToolExecutionsToSources(toolExecutions, sourceQuotes).filter(
		(source) => !source.messageId || loadedMessageIds.has(source.messageId)
	);
	const toolLinePresenter = createRestoredNamePresenter(toolSources);
	const sourcesByMessageId = new Map<string, RestoredToolActivitySource[]>();
	const sourcesByClientTurnId = new Map<string, RestoredToolActivitySource[]>();
	for (const source of toolSources) {
		addToolSourcesByKey(sourcesByMessageId, source.messageId, source);
		addToolSourcesByKey(sourcesByClientTurnId, source.clientTurnId, source);
	}

	const usedSourceIds = new Set<string>();
	const uiMessages: UIMessage[] = [];
	// Ids already turned into chips, so an entity never gets a duplicate chip.
	const seenCreatedIds = new Set<string>();
	const seenDocumentChangeIds = new Set<string>();
	const seenTableChangeIds = new Set<string>();
	const seenKnowledgeTrayIds = new Set<string>();
	const assistantWorkflowTurns = new Set(
		messages.flatMap((msg) => {
			const turnId = workflowMessageTurnId(msg.metadata);
			return msg.role === 'assistant' &&
				turnId &&
				readAgentChatWorkflowProgress(msg.metadata?.chat_workflow_v1)
				? [turnId]
				: [];
		})
	);

	for (const msg of messages) {
		// Freshness radar card (Tasker 88): an injected assistant row that renders as a card.
		if (msg.role === 'assistant' && isFreshnessCardMetadata(msg.metadata)) {
			uiMessages.push(buildFreshnessCardUIMessage(msg));
			continue;
		}
		let createdForTurn: CreatedEntityRef[] = [];
		let documentChangesForTurn: DocumentChangeCard[] = [];
		let tableChangesForTurn: TableChangeCard[] = [];
		let knowledgeTrayForTurn: KnowledgeTray | null = null;
		if (msg.role === 'assistant') {
			const metadata = msg.metadata as Record<string, any> | undefined;
			const workflow = readAgentChatWorkflowProgress(metadata?.chat_workflow_v1);
			if (workflow) {
				uiMessages.push(restoredWorkflowBlock(msg, workflow));
			}
			const clientTurnId = stringValue(metadata?.client_turn_id);
			const directSources = [
				...(sourcesByMessageId.get(msg.id) ?? []),
				...(clientTurnId ? (sourcesByClientTurnId.get(clientTurnId) ?? []) : [])
			].filter((source) => !usedSourceIds.has(`${source.source}:${source.id}`));

			const blockSources =
				directSources.length > 0 ? directSources : parseMetadataToolTrace(msg.id, metadata);

			for (const source of blockSources) {
				usedSourceIds.add(`${source.source}:${source.id}`);
			}
			const turnRunId = restoredTurnRunId(msg, blockSources);
			const contextSelection = turnRunId ? selectionByTurn.get(turnRunId) : null;
			if (blockSources.length > 0 || contextSelection) {
				const restoredBlock = buildRestoredToolBlock({
					idSuffix: msg.id,
					timestamp: msg.created_at,
					sources: blockSources,
					turnRunId,
					presenter: toolLinePresenter,
					contextSelection
				});
				if (restoredBlock) {
					uiMessages.push(restoredBlock);
				}
			}

			createdForTurn = deriveCreatedEntitiesFromSources(directSources, seenCreatedIds);
			documentChangesForTurn = deriveDocumentChangeCardsFromSources(
				directSources,
				seenDocumentChangeIds
			);
			tableChangesForTurn = deriveTableChangeCardsFromSources(
				directSources,
				seenTableChangeIds
			);
			knowledgeTrayForTurn = deriveKnowledgeTrayFromSources(
				directSources,
				seenKnowledgeTrayIds
			);
		}

		uiMessages.push(mapLoadedMessageToUI(msg));
		if (msg.role === 'user') {
			const workflow = readAgentChatWorkflowProgress(msg.metadata?.chat_workflow_v1);
			const turnId = workflowMessageTurnId(msg.metadata);
			if (workflow && (!turnId || !assistantWorkflowTurns.has(turnId))) {
				uiMessages.push(restoredWorkflowBlock(msg, workflow));
			}
		}

		// Inline chips for whatever this turn created, placed right after its reply.
		if (createdForTurn.length > 0) {
			uiMessages.push(buildCreatedEntitiesMessage(createdForTurn, msg.id, msg.created_at));
		}
		// Same for the documents it edited: change cards with diff + Undo.
		if (documentChangesForTurn.length > 0) {
			uiMessages.push(
				buildDocumentChangesMessage(documentChangesForTurn, msg.id, msg.created_at)
			);
		}
		// And the tables it wrote: counts, sample diffs, Undo.
		if (tableChangesForTurn.length > 0) {
			uiMessages.push(buildTableChangesMessage(tableChangesForTurn, msg.id, msg.created_at));
		}
		// And what a guided search brought back: the selectable Entities tray.
		if (knowledgeTrayForTurn) {
			uiMessages.push(
				buildKnowledgeEntitiesMessage(knowledgeTrayForTurn, msg.id, msg.created_at)
			);
		}
	}

	const unlinkedSources = toolSources.filter(
		(source) => !source.messageId && !usedSourceIds.has(`${source.source}:${source.id}`)
	);
	const unlinkedBlock = buildRestoredToolBlock({
		idSuffix: 'unlinked',
		timestamp: unlinkedSources[0]?.createdAt,
		sources: unlinkedSources,
		presenter: toolLinePresenter
	});
	if (unlinkedBlock) {
		uiMessages.push(unlinkedBlock);
	}
	const unlinkedCreated = deriveCreatedEntitiesFromSources(unlinkedSources, seenCreatedIds);
	if (unlinkedCreated.length > 0) {
		uiMessages.push(buildCreatedEntitiesMessage(unlinkedCreated, 'unlinked'));
	}
	const unlinkedDocumentChanges = deriveDocumentChangeCardsFromSources(
		unlinkedSources,
		seenDocumentChangeIds
	);
	if (unlinkedDocumentChanges.length > 0) {
		uiMessages.push(buildDocumentChangesMessage(unlinkedDocumentChanges, 'unlinked'));
	}
	const unlinkedTableChanges = deriveTableChangeCardsFromSources(
		unlinkedSources,
		seenTableChangeIds
	);
	if (unlinkedTableChanges.length > 0) {
		uiMessages.push(buildTableChangesMessage(unlinkedTableChanges, 'unlinked'));
	}

	return uiMessages;
}

function groupVoiceNotesByGroupId(voiceNotes: VoiceNote[]): Record<string, VoiceNote[]> {
	const grouped: Record<string, VoiceNote[]> = {};
	for (const note of voiceNotes) {
		if (!note.group_id) continue;
		const existing = grouped[note.group_id] ?? [];
		existing.push(note);
		grouped[note.group_id] = existing;
	}

	for (const groupId of Object.keys(grouped)) {
		grouped[groupId] = grouped[groupId]!.sort(compareVoiceNotesInGroup);
	}

	return grouped;
}

/**
 * Pull successful created entities out of a turn's restored tool sources (in source
 * order = creation order), skipping ids already surfaced earlier in the conversation.
 */
function deriveCreatedEntitiesFromSources(
	sources: RestoredToolActivitySource[],
	seen: Set<string>
): CreatedEntityRef[] {
	const out: CreatedEntityRef[] = [];
	for (const source of sources) {
		if (!source.success) continue;
		const created = extractCreatedEntityFromResult(
			source.toolName,
			parseRecord(source.arguments) ?? undefined,
			source.result
		);
		if (created && !seen.has(created.id)) {
			seen.add(created.id);
			out.push(created);
		}
	}
	return out;
}

/** Build the inline "created entities" chip message placed after a turn's reply. */
function buildCreatedEntitiesMessage(
	entities: CreatedEntityRef[],
	idSuffix: string,
	timestamp?: string | null
): UIMessage {
	return {
		id: `created-${idSuffix}`,
		type: 'created_entities',
		content: '',
		data: { entities },
		timestamp: timestamp ? new Date(timestamp) : new Date(),
		created_at: timestamp ?? undefined
	};
}

/**
 * Rebuild a turn's document change cards from its stored tool results (source order
 * = edit order). Restored cards do not know whether Undo already ran; the Undo
 * endpoint is idempotent against the pre-edit hash and reports it as undone.
 */
function deriveDocumentChangeCardsFromSources(
	sources: RestoredToolActivitySource[],
	seen: Set<string>
): DocumentChangeCard[] {
	const receipts: DocumentChangeReceipt[] = [];
	for (const source of [...sources].sort(sortRestoredToolSources)) {
		if (!source.success) continue;
		const receipt = extractDocumentChangeReceipt(parseRecord(source.result));
		if (receipt) receipts.push(receipt);
	}
	const cards = buildDocumentChangeCards(receipts).filter((card) => !seen.has(card.id));
	for (const card of cards) seen.add(card.id);
	return cards;
}

/**
 * A reloaded chat does not remember that Undo ran, but the document does: when its body is
 * back at the hash it had before the turn's edits, the change is no longer in place. Cards in
 * that state read Undone (and so do their step row and the receipt). A document edited again
 * since matches neither hash and keeps "Updated".
 */
export function markUndoneDocumentChanges(
	messages: UIMessage[],
	documentHashes: Record<string, unknown>
): UIMessage[] {
	return messages.map((message) => {
		if (message.type !== 'document_changes') return message;
		const changes = (message.data as { changes?: DocumentChangeCard[] } | undefined)?.changes;
		if (!Array.isArray(changes)) return message;
		let changed = false;
		const marked = changes.map((card) => {
			if (card.undone || documentHashes[card.documentId] !== card.beforeHash) return card;
			changed = true;
			return { ...card, undone: true };
		});
		return changed ? { ...message, data: { ...message.data, changes: marked } } : message;
	});
}

function buildDocumentChangesMessage(
	changes: DocumentChangeCard[],
	idSuffix: string,
	timestamp?: string | null
): UIMessage {
	return {
		id: `document-changes-${idSuffix}`,
		type: 'document_changes',
		content: '',
		data: { changes },
		timestamp: timestamp ? new Date(timestamp) : new Date(),
		created_at: timestamp ?? undefined
	};
}

/**
 * Rebuild a turn's table change cards from its stored tool results (source order
 * = write order), from the structured `table_change` receipt only. Restored
 * cards do not know whether Undo already ran; a second Undo is refused by the
 * endpoint's revision/row conflict check and the card says so.
 */
function deriveTableChangeCardsFromSources(
	sources: RestoredToolActivitySource[],
	seen: Set<string>
): TableChangeCard[] {
	const receipts: TableChangeReceipt[] = [];
	for (const source of [...sources].sort(sortRestoredToolSources)) {
		if (!source.success) continue;
		const receipt = extractTableChangeReceipt(parseRecord(source.result));
		if (receipt) receipts.push(receipt);
	}
	const cards = buildTableChangeCards(receipts).filter((card) => !seen.has(card.id));
	for (const card of cards) seen.add(card.id);
	return cards;
}

/**
 * Rebuild a turn's Entities tray from its stored guided-search results (source order = search
 * order). A stored result replayed under another message never shows its tray twice.
 */
function deriveKnowledgeTrayFromSources(
	sources: RestoredToolActivitySource[],
	seen: Set<string>
): KnowledgeTray | null {
	const views: GuidedSearchView[] = [];
	for (const source of [...sources].sort(sortRestoredToolSources)) {
		if (!source.success) continue;
		// Deduped by the stored result itself, not by what it returned: asking the same
		// question again later is a new tray even when the same entries come back.
		if (seen.has(source.id)) continue;
		const view = extractGuidedSearch(parseRecord(source.result));
		if (!view) continue;
		seen.add(source.id);
		views.push(view);
	}
	return buildKnowledgeTray(views);
}

export function buildKnowledgeEntitiesMessage(
	tray: KnowledgeTray,
	idSuffix: string,
	timestamp?: string | null
): UIMessage {
	return {
		id: `knowledge-entities-${idSuffix}`,
		type: 'knowledge_entities',
		content: '',
		data: { tray },
		timestamp: timestamp ? new Date(timestamp) : new Date(),
		created_at: timestamp ?? undefined
	};
}

export function buildTableChangesMessage(
	changes: TableChangeCard[],
	idSuffix: string,
	timestamp?: string | null
): UIMessage {
	return {
		id: `table-changes-${idSuffix}`,
		type: 'table_changes',
		content: '',
		data: { changes },
		timestamp: timestamp ? new Date(timestamp) : new Date(),
		created_at: timestamp ?? undefined
	};
}

export function buildAgentChatSessionSnapshot(
	payload: LoadedChatSessionPayload
): AgentChatSessionSnapshot {
	const {
		session,
		messages: loadedMessages,
		toolExecutions,
		turnRuns: loadedTurnRuns = [],
		timelineItems: loadedTimelineItems,
		contextSelections = [],
		sourceQuotes = {},
		documentHashes = {},
		truncated,
		historyWindow,
		voiceNotes = [],
		pendingChange = null
	} = payload;
	const turnRuns = Array.isArray(loadedTurnRuns) ? loadedTurnRuns : [];
	const contextType = normalizeSessionContextType(session.context_type);
	const selectedEntityId = session.entity_id || undefined;
	const sessionTitle = deriveSessionTitle(session) || 'Resumed Chat';
	const metadataFocus = normalizeProjectFocusClient(
		(session.agent_metadata as { focus?: ProjectFocus | null })?.focus
	);

	const knowledgeFocus = readKnowledgeFocusRef(
		(session.agent_metadata as Record<string, unknown> | null)?.[KNOWLEDGE_FOCUS_METADATA_KEY]
	);

	let projectFocus: ProjectFocus | null = null;
	let selectedContextLabel = sessionTitle;
	if (isProjectContext(contextType)) {
		if (metadataFocus) {
			projectFocus = metadataFocus;
			selectedContextLabel = buildProjectFocusLabel(metadataFocus);
		} else if (selectedEntityId) {
			projectFocus = buildProjectWideFocus(selectedEntityId, selectedContextLabel);
		}
	}

	let messages = mapLoadedMessagesToUI(
		loadedMessages,
		toolExecutions,
		turnRuns,
		Array.isArray(contextSelections) ? contextSelections : [],
		sourceQuotes && typeof sourceQuotes === 'object' ? sourceQuotes : {}
	);
	messages = markUndoneDocumentChanges(
		messages,
		documentHashes && typeof documentHashes === 'object' ? documentHashes : {}
	);
	const timelineItems = Array.isArray(loadedTimelineItems)
		? restoreTimelineToolDetails(loadedTimelineItems, toolExecutions ?? [])
		: timelineItemsFromMessages(session.id, messages);
	const activeTurnRun =
		turnRuns.find((run) => run.status === 'queued' || run.status === 'running') ?? null;

	const activityTruncated = historyWindow?.toolsTruncated || historyWindow?.eventsTruncated;
	if (truncated || activityTruncated) {
		const truncationNote: UIMessage = {
			id: crypto.randomUUID(),
			type: 'activity',
			role: 'system' as ChatRole,
			content: [
				truncated
					? 'Note: This conversation has been truncated to show the most recent messages.'
					: null,
				activityTruncated ? 'Some older activity details are omitted from this view.' : null
			]
				.filter(Boolean)
				.join(' '),
			timestamp: new Date(),
			created_at: new Date().toISOString()
		};
		messages = [truncationNote, ...messages];
	}

	if (activeTurnRun) {
		const activeTurnNote: UIMessage = {
			id: `active-turn-${activeTurnRun.id}`,
			type: 'activity',
			role: 'system' as ChatRole,
			content:
				'BuildOS is still finishing the latest response. This view will refresh shortly.',
			timestamp: new Date(),
			created_at: new Date().toISOString()
		};
		messages = [...messages, activeTurnNote];
	}

	if (messages.length === 0) {
		const welcomeMessage: UIMessage = {
			id: crypto.randomUUID(),
			type: 'assistant',
			role: 'system' as ChatRole,
			content: session.summary
				? `Resuming your conversation. Here's where we left off:\n\n**Summary:** ${session.summary}\n\nHow can I help you continue?`
				: "Welcome back! I've restored your previous conversation. How can I help you continue?",
			timestamp: new Date(),
			created_at: new Date().toISOString()
		};
		messages = [...messages, welcomeMessage];
	}

	return {
		session,
		contextType,
		selectedEntityId: projectFocus?.projectId || selectedEntityId,
		selectedContextLabel,
		projectFocus,
		knowledgeFocus,
		messages,
		timelineItems,
		voiceNotesByGroupId: groupVoiceNotesByGroupId(voiceNotes),
		turnRuns,
		activeTurnRun,
		pendingChange
	};
}

export async function loadAgentChatSessionSnapshot(
	sessionId: string,
	options: { signal?: AbortSignal } = {}
): Promise<AgentChatSessionSnapshot> {
	const response = await fetch(`/api/chat/sessions/${sessionId}?includeVoiceNotes=1`, {
		cache: 'no-store',
		signal: options.signal
	});
	const result = await response.json().catch(() => null);

	if (!response.ok || !result?.success) {
		throw new Error(result?.error || 'Failed to load chat session');
	}

	return buildAgentChatSessionSnapshot(result.data as LoadedChatSessionPayload);
}
