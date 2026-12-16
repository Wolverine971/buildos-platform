// apps/web/src/lib/services/agentic-chat-v2/worker-turn-preparation.server.ts
import { randomUUID } from 'node:crypto';
import { PROJECT_FOLLOW_UP, readProjectFollowUp } from '@buildos/agentic-chat-runtime/context';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
	RECENT_SUBPROJECTS,
	recentSubprojectIds,
	projectChatParentId,
	AGENTIC_CHAT_INPUT_ARTIFACT_VERSION,
	AGENTIC_CHAT_INPUT_RETENTION_MS,
	AGENTIC_CHAT_LIVE_VISION_MAX_IMAGE_BYTES,
	AGENTIC_CHAT_LIVE_VISION_MAX_IMAGES,
	AGENTIC_CHAT_LIVE_VISION_MAX_RENDER_WIDTH,
	AGENTIC_CHAT_LIVE_VISION_MAX_SIGNED_URL_TTL_SECONDS,
	AGENTIC_CHAT_REQUEST_HASH_VERSION,
	AGENTIC_CHAT_WORKER_CONTRACT_VERSION,
	buildAgenticChatToolSurfaceV1,
	hashCanonicalAdmissionRequestV1,
	hashTurnInputArtifactContentV1,
	normalizeAgenticChatText,
	normalizeTurnInputArtifactContentV1,
	shouldUseAgenticChatLiveVisionV1,
	validateTurnInputArtifactV1,
	type AgentChatTransportContextV1,
	type AgenticChatContextUsageSnapshotV1,
	type AgenticChatDomainMetadataSnapshotV1,
	type AgenticChatHistoryStateV1,
	type AgenticChatSessionEventSnapshotV1,
	type AgenticChatToolSurfaceV1,
	isChatSavedTextCandidate,
	type ChatAttachmentRef,
	type ChatContextType,
	type ChatSavedTextRowV1,
	type ChatSession,
	type ChatToolDefinition,
	type Database,
	type FrozenHistoryMessageV1,
	type Json,
	type JsonObject,
	type LastTurnContext,
	type ProjectFocus,
	type TurnInputArtifactContentV1
} from '@buildos/shared-types';
import {
	getToolDiscoveryPolicyVersion,
	getToolRegistry
} from '@buildos/agentic-chat-runtime/catalog';
import {
	applyActiveDomainSignalsOverlay,
	buildLitePromptEnvelope,
	LITE_PROMPT_VARIANT,
	resolveLitePromptTurnSituation,
	type LitePromptContextInventory,
	type LitePromptEnvelope,
	type LitePromptSection,
	type LitePromptToolsSummary
} from '$lib/services/agentic-chat-lite/prompt';
import { listOutcomeCards } from '$lib/services/agentic-chat/tools/outcome-cards/catalog';
import {
	mergeDomainSessionState,
	type DomainSessionState
} from '$lib/services/agentic-chat/tools/domains/domain-session-state';
import { type DomainSensingResult } from '$lib/services/agentic-chat/tools/domains/domain-sensing';
import { getDomainIdsForSkillReference } from '$lib/services/agentic-chat/tools/domains/domain-used-signals';
import { listAllSkills } from '$lib/services/agentic-chat/tools/skills/registry';
import {
	isFocusedTableContextPayload,
	resolveFocusedTableSkillPreload,
	resolveOperationalPlaybookCandidates,
	resolveSkillGatePreload,
	resolveUserLaunchSkillPreload,
	type OperationalPlaybookCandidate,
	type SkillGatePreload
} from '$lib/services/agentic-chat/tools/domains/skill-gate-preload';
import { buildEntityResolutionHint } from './entity-resolution';
import { checkDailyBriefAccess, checkProjectAccess } from './access-checks';
import {
	appendAttachmentContextToMessage,
	buildAttachmentOnlyDisplayText,
	freezeChatAttachmentsForArtifact,
	normalizeChatAttachmentsForAdmission,
	sanitizeAttachmentRefsForMetadata
} from './attachments';
import { isStripeEnabled } from '$lib/server/stripe-config';
import { composeFastChatHistory, DEFAULT_HISTORY_LOOKBACK_MESSAGES } from './history-composer';
import { buildFastContextUsageSnapshot } from './context-usage';
import { buildLastTurnContinuityHint } from './last-turn-context';
import { loadSessionLastTurnContext } from './last-turn-context.server';
import {
	inspectPreparedPromptAdmissionLineage,
	inspectPreparedPromptForWorkerAdmission
} from './prepared-prompt-consumer.server';
import {
	inspectPreparedAdmissionLease,
	inspectPreparedAdmissionLeaseContent
} from './prepared-admission-lease.server';
import {
	buildPreparedPromptSurfaceKey,
	getPreparedPromptSurface,
	type PreparedPromptSurface
} from './prepared-prompt-cache';
import { resolveFastChatScaffoldConfigFromEnv } from './scaffold-variant';
import {
	projectWorkerFrozenHistorySnapshot,
	type LoadedSkillExecutionSummaryRow
} from './session-service';
import { CHAT_CONTINUITY_EXECUTION_FILTER } from './shared-document-edit-card-history';
import { loadFastChatPromptContext } from './context-loader';
import { resolveMaterializedFastChatContext } from './materialized-context-cache.server';
import { loadValidatedChatAttachments } from './stream-attachments';
import { buildProposalFocusSystemMessage } from './stream-route/prompt-context';
import { buildPendingTurnContractSystemMessage } from './turn-contract';
import { resolveFastChatTurnPreparation } from './turn-preparation';
import { applyEmailSurfaceMount, hasActiveEmailConnection } from './email-surface-mount.server';
import {
	applySavedTextSurfaceMount,
	shouldMountSavedTextTool
} from './saved-texts/saved-text-mount';
import {
	loadChatSavedTexts,
	saveChatSavedText,
	scheduleMissingSavedTexts,
	type EnqueueSavedTextLabel
} from './saved-texts/saved-text-store.server';
import { loadSavedTextContents } from './saved-texts/saved-text-preload.server';
import {
	ATTACHED_FILES_METADATA_KEY,
	attachedFilesToMetadata,
	type ChatAttachedFileV1
} from './saved-texts/attached-files';
import type { FastChatHistoryMessage } from './types';
import type { ChatHistorySnapshot } from './turn-admission';
import type { AgenticChatWorkerAdmissionRpcArgs } from './worker-turn-admission.server';
import { buildWorkerPromptScaffold, resolveWorkerPromptTools } from './worker-prompt-surface';
import { runAfterResponse } from '$lib/server/background';
import { createLogger } from '$lib/utils/logger';
import {
	KNOWLEDGE_FOCUS_METADATA_KEY,
	KNOWLEDGE_SELECTION_METADATA_KEY
} from '@buildos/shared-agent-ops/knowledge';
import { loadKnowledgeFocusForTurn, loadKnowledgeSelectionForTurn } from './knowledge-focus.server';

const logger = createLogger('AgenticChat:WorkerPreparation');

const WORKER_TURNS_ENDPOINT = '/api/agent/v2/turns';
const HISTORY_LIMIT = positiveInt(
	process.env.FASTCHAT_HISTORY_LOOKBACK_MESSAGES,
	DEFAULT_HISTORY_LOOKBACK_MESSAGES,
	50
);
const HISTORY_COMPRESSION_THRESHOLD = positiveInt(
	process.env.FASTCHAT_HISTORY_COMPRESSION_THRESHOLD_MESSAGES,
	8,
	50
);
const HISTORY_TAIL_MESSAGES = positiveInt(process.env.FASTCHAT_HISTORY_TAIL_MESSAGES, 4, 50);
const HISTORY_MAX_SUMMARY_CHARS = positiveInt(
	process.env.FASTCHAT_HISTORY_MAX_SUMMARY_CHARS,
	420,
	20_000
);
const HISTORY_MAX_MESSAGE_CHARS = positiveInt(
	process.env.FASTCHAT_HISTORY_MAX_MESSAGE_CHARS,
	1200,
	100_000
);
const CONTEXT_SHIFT_HINT_TTL_MS = positiveInt(
	process.env.FASTCHAT_CONTEXT_SHIFT_HINT_TTL_MS,
	120_000,
	3_600_000
);
const MAX_ATTACHMENTS = positiveInt(process.env.AGENT_CHAT_MAX_IMAGE_ATTACHMENTS_PER_TURN, 4, 16);
const ATTACHMENT_TEXT_MAX_CHARS = positiveInt(
	process.env.AGENT_CHAT_ATTACHMENT_TEXT_MAX_CHARS,
	2200,
	20_000
);
const ATTACHMENT_CONTEXT_MAX_CHARS = positiveInt(
	process.env.AGENT_CHAT_ATTACHMENT_CONTEXT_MAX_CHARS,
	7000,
	100_000
);
const LIVE_VISION_ENABLED = process.env.AGENT_CHAT_LIVE_VISION_ENABLED === 'true';
let cachedDomainReferenceMaps:
	| Pick<AgenticChatDomainMetadataSnapshotV1, 'skillDomainIds' | 'outcomeCardDomainIds'>
	| undefined;
const LIVE_VISION_MAX_IMAGES = positiveInt(
	process.env.AGENT_CHAT_LIVE_VISION_MAX_IMAGES_PER_TURN,
	2,
	AGENTIC_CHAT_LIVE_VISION_MAX_IMAGES
);
const LIVE_VISION_MAX_IMAGE_BYTES = positiveInt(
	process.env.AGENT_CHAT_LIVE_VISION_MAX_IMAGE_BYTES,
	8 * 1024 * 1024,
	AGENTIC_CHAT_LIVE_VISION_MAX_IMAGE_BYTES
);
const LIVE_VISION_RENDER_WIDTH = positiveInt(
	process.env.AGENT_CHAT_LIVE_VISION_RENDER_WIDTH,
	1600,
	AGENTIC_CHAT_LIVE_VISION_MAX_RENDER_WIDTH
);
const LIVE_VISION_SIGNED_URL_TTL_SECONDS = positiveInt(
	process.env.AGENT_CHAT_LIVE_VISION_SIGNED_URL_TTL_SECONDS,
	900,
	AGENTIC_CHAT_LIVE_VISION_MAX_SIGNED_URL_TTL_SECONDS
);
const TEMP_IMAGE_MAX_BYTES = positiveInt(
	process.env.AGENT_CHAT_IMAGE_MAX_BYTES,
	25 * 1024 * 1024,
	100 * 1024 * 1024
);
const TEMP_IMAGE_TTL_SECONDS = positiveInt(
	process.env.AGENT_CHAT_TEMPORARY_IMAGE_TTL_SECONDS,
	24 * 60 * 60,
	7 * 24 * 60 * 60
);
const STORAGE_BUCKET = 'onto-assets';
const TEMP_ATTACHMENT_PATH_PREFIX = 'users';
/**
 * User-message metadata keys recording the server-selected skill preload.
 * They are the worker lane's only durable trace of a preload: the lane never
 * executes skill_load, so no chat_tool_executions row exists. They are
 * telemetry, and the one-shot craft preloads dedupe against them.
 */
export const SKILL_PRELOADED_ID_METADATA_KEY = 'skill_preloaded_id';
export const SKILL_PRELOAD_SOURCE_METADATA_KEY = 'skill_preload_source';
/**
 * The skill a "Try in BuildOS" launch chose, kept on the session it created so every later turn
 * in that chat renders it again. The worker cannot load skills itself, so without this the
 * playbook vanished after the first turn.
 */
export const SESSION_LAUNCH_SKILL_METADATA_KEY = 'launch_skill_id';
const SCAFFOLD = resolveFastChatScaffoldConfigFromEnv(process.env);
// The dedicated worker executes the reviewed direct/control surface only. It
// cannot run the web-owned dynamic skill discovery tools, so its prompt must
// never commission those calls. Trusted server-selected skill preloads remain
// available through the per-turn domain overlay below.
const WORKER_PROMPT_SCAFFOLD = buildWorkerPromptScaffold(SCAFFOLD.prompt);

type FastChatSupabaseClient = SupabaseClient<Database>;

export type AgenticChatWorkerCommandInput = {
	clientTurnId: string;
	streamRunId: string;
	sessionId: string | null;
	context: AgentChatTransportContextV1;
	message: string;
	attachments: ChatAttachmentRef[];
	projectFocus: ProjectFocus | null;
	/**
	 * The knowledge entry this chat is about (a person, an organization…), picked by the user.
	 * Only an id: the entry and everything known about it are loaded with the user's own access.
	 */
	knowledgeFocus?: { entityId: string } | null;
	/**
	 * Guided search: knowledge entries the user ticked under an earlier search result before
	 * sending this message. Only ids; each is loaded with the user's own access.
	 */
	knowledgeSelection?: { entityIds: string[] } | null;
	voiceNoteGroupId: string | null;
	preparedPromptKey: string | null;
	/**
	 * The skill a chat launch named (public "Try in BuildOS" link), sent on the
	 * launch's first turn only. A request, never trusted: preparation preloads
	 * it only after it resolves in the skill registry.
	 */
	requestedSkillId?: string | null;
	/**
	 * Tasker 178: files the composer put into this message (name, kind, a PDF's saved file
	 * id), from what the composer did. Stored in the user message metadata as attached_files,
	 * so a later save can name the file. Not hashed.
	 */
	attachedFiles?: ChatAttachedFileV1[];
};

export type AgenticChatWorkerLeaseAuthority = {
	decisionId: string;
	mode: 'worker_realtime';
	contractVersion: typeof AGENTIC_CHAT_WORKER_CONTRACT_VERSION;
};

export type AgenticChatWorkerPreparationResult = {
	args: AgenticChatWorkerAdmissionRpcArgs;
	preparedPromptUsed: boolean;
	preparedAdmissionLease: {
		requested: boolean;
		hit: boolean;
		missReason: string | null;
		inspectionMs: number;
	};
};

export type AgenticChatWorkerPreparationErrorCode =
	| 'invalid_command'
	| 'access_denied'
	| 'session_conflict'
	| 'knowledge_scope_unavailable'
	| 'capability_unavailable'
	| 'database_error'
	| 'protocol_error';

export class AgenticChatWorkerPreparationError extends Error {
	constructor(
		readonly code: AgenticChatWorkerPreparationErrorCode,
		message: string
	) {
		super(message);
		this.name = 'AgenticChatWorkerPreparationError';
	}
}

export type AgenticChatWorkerPreparationDependencies = {
	createId?: () => string;
	nowMs?: () => number;
	liveVisionEnabled?: boolean;
	hasActiveEmailConnection?: (input: {
		serviceClient: FastChatSupabaseClient;
		userId: string;
		nowMs: number;
	}) => Promise<boolean>;
	/** The chat's saved texts, oldest first. Must never throw (fail closed to []). */
	loadChatSavedTexts?: (input: {
		serviceClient: FastChatSupabaseClient;
		sessionId: string;
		userId: string;
	}) => Promise<ChatSavedTextRowV1[]>;
	/** The no-wait step: the stored text of small saved texts. Must never throw. */
	loadSavedTextContents?: typeof loadSavedTextContents;
	/** Self-heal save, scheduled after the response. Must never throw. */
	saveChatSavedText?: typeof saveChatSavedText;
	/** Self-heal label retry for a stale pending row. Errors are logged, never thrown. */
	enqueueSavedTextLabel?: EnqueueSavedTextLabel;
};

type AgenticChatWorkerPreparationInput = {
	userClient: FastChatSupabaseClient;
	serviceClient: FastChatSupabaseClient;
	userId: string;
	command: AgenticChatWorkerCommandInput;
	lease: AgenticChatWorkerLeaseAuthority;
	/** Turn-run `source`; scripted harness traffic is tagged so metrics can exclude it. */
	source?: 'live_ui' | 'harness';
	/**
	 * Prepared-lease race retry: hash the key's lineage exactly as any resend of
	 * this clientTurnId will, but never adopt the prepared content. Nulling the key
	 * instead made a later identical resend hash differently (idempotency conflict).
	 */
	preparedPromptLineageOnly?: boolean;
	dependencies?: AgenticChatWorkerPreparationDependencies;
};

/**
 * Build the one trusted value accepted by the atomic worker admission adapter.
 * The browser supplies only command intent and a separately verified lease;
 * ownership, context, history, prompt content, hashes, capacity, and durable
 * identities are all derived here.
 */
export async function prepareAgenticChatWorkerAdmission(
	input: AgenticChatWorkerPreparationInput
): Promise<AgenticChatWorkerPreparationResult> {
	const access: ContextAccessCheck = { verified: Promise.resolve() };
	try {
		return await prepareWorkerAdmission(input, access);
	} catch (error) {
		// Admission reads start beside the access check instead of after it. When
		// the check ran first, a denial was the error every request saw, so it
		// still outranks any failure from a read that raced it.
		await access.verified;
		throw error;
	}
}

/**
 * The context access check, once started. Its rejection is observed on
 * creation, so a request that fails elsewhere first never leaks it as an
 * unhandled rejection.
 */
type ContextAccessCheck = { verified: Promise<void> };

async function prepareWorkerAdmission(
	input: AgenticChatWorkerPreparationInput,
	access: ContextAccessCheck
): Promise<AgenticChatWorkerPreparationResult> {
	const createId = input.dependencies?.createId ?? randomUUID;
	const nowMs = input.dependencies?.nowMs?.() ?? Date.now();
	const nowIso = new Date(nowMs).toISOString();
	const turnRunId = canonicalGeneratedUuid(createId(), 'turn');
	if (!Number.isFinite(Date.parse(nowIso))) throw protocolError('Preparation time is invalid');

	const contextType = input.command.context.type as ChatContextType;
	const entityId = input.command.context.entityId;
	const projectId = input.command.context.projectId;
	// The request hash always takes lineage from the browser's key; only this key
	// may adopt prepared content.
	const preparedContentKey = input.preparedPromptLineageOnly
		? null
		: input.command.preparedPromptKey;
	const normalizedMessage = normalizeAgenticChatText(input.command.message);
	if (!normalizedMessage && input.command.attachments.length === 0) {
		throw invalidCommand('Message or attachment is required');
	}
	if (input.command.attachments.length > MAX_ATTACHMENTS) {
		throw invalidCommand(`At most ${MAX_ATTACHMENTS} image attachments are allowed`);
	}
	if (contextType === 'daily_brief' && !entityId) {
		throw invalidCommand('Daily brief context requires an entity');
	}

	// Admission reads run together (tasker 101: ~15 serial Supabase round trips
	// made gate admission ~2.4 s). The email lookup depends only on the user, so
	// it starts first. Nothing durable happens before the access check passes:
	// the snapshot publish is scheduled only after it, and the route creates the
	// turn only after this function returns.
	const emailConnectionRead = observed(
		(input.dependencies?.hasActiveEmailConnection ?? defaultHasActiveEmailConnection)({
			serviceClient: input.serviceClient,
			userId: input.userId,
			nowMs
		})
	);
	// Tasker 178: the chat's saved texts give both the history cards and the read tool
	// mount. One read, started beside the email lookup so it adds no wait. It is filtered
	// on this user, so a session id the user does not own reads nothing.
	const loadSavedTexts = (sessionId: string) =>
		observed(
			(input.dependencies?.loadChatSavedTexts ?? defaultLoadChatSavedTexts)({
				serviceClient: input.serviceClient,
				sessionId,
				userId: input.userId
			})
		);
	const requestedSessionSavedTextsRead = input.command.sessionId
		? loadSavedTexts(input.command.sessionId)
		: null;
	// A chat about one knowledge entry: its brief is read with the user's own client (an entry
	// they cannot see loads nothing) and never throws.
	const knowledgeFocusRead = loadKnowledgeFocusForTurn({
		userClient: input.userClient,
		userId: input.userId,
		entityId: input.command.knowledgeFocus?.entityId
	});
	// Entries ticked in the Entities tray for this message: same rules (own client, never throws).
	const knowledgeSelectionRead = loadKnowledgeSelectionForTurn({
		userClient: input.userClient,
		userId: input.userId,
		entityIds: input.command.knowledgeSelection?.entityIds
	});
	const preparedAdmissionLeaseStartedAt = Date.now();
	const preparedAdmissionLease = await inspectPreparedAdmissionLease({
		client: input.serviceClient,
		key: preparedContentKey,
		userId: input.userId,
		sessionId: input.command.sessionId,
		contextType,
		entityId,
		projectId,
		attachmentCount: input.command.attachments.length,
		nowMs
	});
	const preparedAdmissionLeaseInspectionMs = Math.max(
		0,
		Date.now() - preparedAdmissionLeaseStartedAt
	);
	if (!preparedAdmissionLease.hit) {
		access.verified = observed(
			verifyContextAccess({
				userClient: input.userClient,
				userId: input.userId,
				contextType,
				entityId,
				projectId
			})
		);
	}
	const attachmentRead = observed(
		loadValidatedChatAttachments({
			supabase: input.userClient,
			userId: input.userId,
			projectId,
			attachments: input.command.attachments,
			endpoint: WORKER_TURNS_ENDPOINT,
			httpMethod: 'POST',
			maxExtractedTextChars: ATTACHMENT_TEXT_MAX_CHARS,
			tempAttachmentPathPrefix: TEMP_ATTACHMENT_PATH_PREFIX,
			storageBucket: STORAGE_BUCKET,
			maxTempImageBytes: TEMP_IMAGE_MAX_BYTES,
			maxTempLifetimeSeconds: TEMP_IMAGE_TTL_SECONDS,
			nowMs,
			createAdminClient: () => input.serviceClient as never
		})
	);
	const sessionIntentRead: Promise<WorkerSessionIntent> = preparedAdmissionLease.hit
		? Promise.resolve({ session: preparedAdmissionLease.session, inlineMetadata: {} })
		: observed(
				resolveWorkerSessionIntent({
					serviceClient: input.serviceClient,
					userId: input.userId,
					requestedSessionId: input.command.sessionId,
					contextType,
					entityId,
					projectFocus: input.command.projectFocus
				})
			);

	const attachmentValidation = await attachmentRead;
	if ('error' in attachmentValidation) {
		if (attachmentValidation.error.status === 403) {
			throw accessDenied('One or more attachments are unavailable');
		}
		throw invalidCommand('One or more attachments are invalid');
	}
	const attachments = attachmentValidation.attachments;
	// With live vision off, image turns still run: the model receives the
	// attachment metadata and OCR text, and currentTurn.liveVision.requested is
	// false, so the worker never expects raw pixels. Refusing here blocked every
	// image turn from the one-engine cutover (2026-09-04) until 2026-09-22.
	const liveVisionEnabled = input.dependencies?.liveVisionEnabled ?? LIVE_VISION_ENABLED;
	const normalizedAttachments = normalizeChatAttachmentsForAdmission(attachments);
	const storedUserMessageContent =
		normalizedMessage || buildAttachmentOnlyDisplayText(attachments.length);
	const messageForModel = appendAttachmentContextToMessage(normalizedMessage, attachments, {
		maxChars: ATTACHMENT_CONTEXT_MAX_CHARS,
		rawMediaPassedToModel: false
	});

	const sessionIntent = await sessionIntentRead;
	// A canonical session found without a requested id (daily brief) reads its own.
	const savedTextsRead: Promise<ChatSavedTextRowV1[]> = !sessionIntent.session
		? Promise.resolve([])
		: requestedSessionSavedTextsRead && sessionIntent.session.id === input.command.sessionId
			? requestedSessionSavedTextsRead
			: loadSavedTexts(sessionIntent.session.id);
	const conversationSummary =
		typeof sessionIntent.session?.summary === 'string' ? sessionIntent.session.summary : null;
	const knowledgeFocus = await knowledgeFocusRead;
	const knowledgeSelection = await knowledgeSelectionRead;
	if (
		(input.command.knowledgeFocus && !knowledgeFocus) ||
		(input.command.knowledgeSelection && !knowledgeSelection)
	) {
		throw new AgenticChatWorkerPreparationError(
			'knowledge_scope_unavailable',
			'The requested knowledge scope could not be loaded in full'
		);
	}
	// A new chat remembers the entry it was started about, so it reopens about the same one.
	const agentMetadata =
		sessionIntent.session?.agent_metadata ??
		(knowledgeFocus
			? {
					...sessionIntent.inlineMetadata,
					[KNOWLEDGE_FOCUS_METADATA_KEY]: toJsonObject(knowledgeFocus.ref)
				}
			: sessionIntent.inlineMetadata);
	const turnPreparation = resolveFastChatTurnPreparation({
		contextType,
		entityId,
		projectId,
		projectFocus: input.command.projectFocus,
		latestUserMessage: messageForModel,
		conversationSummary,
		agentMetadata,
		contextShiftHintTtlMs: CONTEXT_SHIFT_HINT_TTL_MS,
		nowMs,
		scaffold: SCAFFOLD
	});
	const preparedWorkerSurfaceKey = buildPreparedPromptSurfaceKey(
		turnPreparation.selectedSurfaceProfile
	);
	// Only a session turn carrying a prepared key can adopt a prepared prompt,
	// which needs neither the history window nor fresh context. Every other turn
	// is certain to build both, so they start now, beside the access check and
	// the email lookup, instead of after them.
	const startAdmissionWindowReads = (session: ChatSession | null): AdmissionWindowReads => ({
		ownedHistory: session
			? observed(
					loadOwnedWorkerHistory({
						serviceClient: input.serviceClient,
						userId: input.userId,
						sessionId: session.id,
						limit: HISTORY_LIMIT
					})
				)
			: Promise.resolve(null),
		// One indexed read beside the history read, so it adds no wait. It never
		// throws: continuity is optional recall.
		lastTurnContext: session
			? loadSessionLastTurnContext({
					client: input.serviceClient,
					userId: input.userId,
					sessionId: session.id
				})
			: Promise.resolve(null),
		promptContext: observed(
			resolveTrustedPromptContext({
				userClient: input.userClient,
				serviceClient: input.serviceClient,
				userId: input.userId,
				contextType,
				entityId,
				projectId,
				projectFocus: input.command.projectFocus,
				turnPreparation
			})
		)
	});
	const mayAdoptPreparedPrompt =
		sessionIntent.session !== null &&
		(preparedAdmissionLease.hit || preparedContentKey !== null);
	let admissionWindowReads = mayAdoptPreparedPrompt
		? null
		: startAdmissionWindowReads(sessionIntent.session);
	const preparedLineageRead =
		sessionIntent.session && !preparedAdmissionLease.hit
			? observed(
					inspectPreparedPromptAdmissionLineage({
						supabase: input.serviceClient,
						key: input.command.preparedPromptKey,
						userId: input.userId,
						sessionId: sessionIntent.session.id,
						cacheKey: turnPreparation.cacheKey,
						surfaceProfile: preparedWorkerSurfaceKey
					})
				)
			: null;

	await access.verified;
	// A8: the Gmail read group is per-user, not per-context. Prewarm applies the
	// same decision to its prepared surfaces, so a connected user's prepared
	// prompt still matches on the tool list.
	const emailToolsMounted = await emailConnectionRead;
	const chatSavedTexts = await savedTextsRead;
	// Tasker 178: read_saved_text rides a chat that has a saved text. Prewarm wraps the
	// same two mounts in the same order, so a prepared prompt still matches on tools.
	const workerToolResolution = resolveWorkerPromptTools(
		applySavedTextSurfaceMount(
			applyEmailSurfaceMount(turnPreparation.tools, emailToolsMounted),
			shouldMountSavedTextTool(chatSavedTexts.length)
		)
	);
	const workerPromptTools = workerToolResolution.tools;
	if (workerToolResolution.unavailableToolNames.length > 0) {
		// The turn cannot run at all: there is no other engine to fall back to.
		// Log the exact tools that forced the refusal so the gap is diagnosable
		// from server logs instead of only from turn rows.
		logger.warn('Worker tool surface unavailable; refusing the turn', {
			unavailableToolNames: workerToolResolution.unavailableToolNames,
			contextType,
			surfaceProfile: turnPreparation.selectedSurfaceProfile
		});
		throw new AgenticChatWorkerPreparationError(
			'capability_unavailable',
			`Worker tool surface is unavailable: ${workerToolResolution.unavailableToolNames.join(', ')}`
		);
	}

	// Both lineage paths must apply the same acceptance conditions so a retry
	// of one clientTurnId hashes identically no matter which path resolves it.
	const preparedAdmissionLineage = sessionIntent.session
		? preparedAdmissionLease.hit
			? preparedAdmissionLease.row.cache_key === turnPreparation.cacheKey &&
				getPreparedPromptSurface(preparedAdmissionLease.row, preparedWorkerSurfaceKey)
				? {
						id: preparedAdmissionLease.row.id,
						acceptedSurfaceProfile: preparedWorkerSurfaceKey
					}
				: null
			: await preparedLineageRead
		: null;
	const requestHash = await hashCanonicalAdmissionRequestV1({
		version: AGENTIC_CHAT_REQUEST_HASH_VERSION,
		clientTurnId: input.command.clientTurnId,
		streamRunId: input.command.streamRunId,
		context: {
			type: contextType,
			entityId,
			projectId
		},
		message: storedUserMessageContent,
		attachments: normalizedAttachments,
		voiceNoteGroupId: input.command.voiceNoteGroupId,
		preparedPromptLineage: {
			id: preparedAdmissionLineage?.id ?? null,
			acceptedSurfaceProfile: preparedAdmissionLineage?.acceptedSurfaceProfile ?? null
		}
	});

	const preparedInspection = sessionIntent.session
		? preparedAdmissionLease.hit
			? inspectPreparedAdmissionLeaseContent({
					inspection: preparedAdmissionLease,
					cacheKey: turnPreparation.cacheKey,
					surfaceProfile: preparedWorkerSurfaceKey,
					contextType,
					tools: workerPromptTools,
					scaffold: WORKER_PROMPT_SCAFFOLD
				})
			: await inspectPreparedPromptForWorkerAdmission({
					supabase: input.serviceClient,
					key: preparedContentKey,
					userId: input.userId,
					sessionId: sessionIntent.session.id,
					cacheKey: turnPreparation.cacheKey,
					surfaceProfile: preparedWorkerSurfaceKey,
					contextType,
					tools: workerPromptTools,
					scaffold: WORKER_PROMPT_SCAFFOLD,
					nowMs
				})
		: ({ hit: false, reason: 'missing_key' } as const);

	const workerPromptToolNames = workerPromptTools
		.map((tool) => tool.function?.name ?? '')
		.filter(Boolean);
	let modelHistory: HistoryWithLineage[];
	let historySource: 'admission_window' | 'prepared_prompt';
	let preparedArtifact: TurnInputArtifactContentV1['prepared'];
	let preparedPromptId: string | null = null;
	let preparedContextPayloadSha256: string | null = null;
	let preparedSurfaceProfile: string | null = null;
	let historyState: AgenticChatHistoryStateV1;
	// Both history paths feed the same per-turn overlay below. A prepared hit
	// hands over its byte-bound surface; a miss hands over the freshly built
	// envelope.
	let preparedSurfaceForOverlay: PreparedPromptSurface | null = null;
	let envelopeForOverlay: LitePromptEnvelope | null = null;
	const chatParentId = projectChatParentId(contextType, projectId, entityId);
	let latestAssistantMetadata: unknown;
	let windowLoadedSkillIds: string[] = [];
	let windowLaunchSkillId: string | null = null;
	// The stored rows of the loaded window, for the saved-text self-heal. A prepared hit
	// loads no window, so it only retries stale labels (prewarm heals the messages).
	let savedTextWindowMessages: Array<{
		id: string;
		role: string;
		content: string;
		metadata: unknown;
	}> = [];

	if (preparedInspection.hit) {
		historySource = 'prepared_prompt';
		// A prepared prompt can predate the last delivered question. Only current,
		// server-owned message metadata can continue a project interview.
		if (chatParentId && sessionIntent.session) {
			const { data } = await input.serviceClient
				.from('chat_messages')
				.select('metadata')
				.eq('user_id', input.userId)
				.eq('session_id', sessionIntent.session.id)
				.eq('role', 'assistant')
				.order('created_at', { ascending: false })
				.order('id', { ascending: false })
				.limit(1)
				.maybeSingle();
			latestAssistantMetadata = data?.metadata;
		}
		modelHistory = preparedInspection.history.history.map((message) => ({
			...message,
			sourceMessageId: null
		}));
		historyState = preparedInspection.history.state;
		preparedPromptId = preparedInspection.row.id;
		preparedContextPayloadSha256 = canonicalSha256(
			preparedInspection.row.context_payload_sha256
		);
		preparedSurfaceProfile = preparedInspection.surfaceKey;
		preparedSurfaceForOverlay = preparedInspection.surface;
		preparedArtifact = {
			sourcePreparedPromptId: preparedPromptId,
			sourcePreparedSurface: {
				systemPromptSha256: canonicalSha256(
					preparedInspection.surface.system_prompt_sha256
				),
				promptSections: toJsonObjectArray(preparedInspection.surface.sections)
			},
			contextPayload: toJsonObject(preparedInspection.row.context_payload),
			conversationSummary: preparedInspection.row.conversation_summary ?? null,
			surfaceProfile: preparedSurfaceProfile,
			systemPrompt: preparedInspection.surface.system_prompt,
			promptSections: toJsonObjectArray(preparedInspection.surface.sections),
			toolSurface: buildToolSurface(turnPreparation.selectedSurfaceProfile, workerPromptTools)
		};
	} else {
		historySource = 'admission_window';
		// A prepared miss starts both reads here, together; every other turn
		// started them beside the access check.
		admissionWindowReads ??= startAdmissionWindowReads(sessionIntent.session);
		const ownedHistory = await admissionWindowReads.ownedHistory;
		const lastTurnContext = await admissionWindowReads.lastTurnContext;
		latestAssistantMetadata = ownedHistory?.latestAssistantMetadata;
		windowLoadedSkillIds = ownedHistory?.loadedSkillIds ?? [];
		windowLaunchSkillId = ownedHistory?.launchSkillId ?? null;
		// The no-wait step: small saved texts out of view ride the history whole. Prewarm reads
		// them the same way, so a ready-made prompt carries the same history.
		const savedTextContents =
			chatSavedTexts.length > 0 && sessionIntent.session
				? await (input.dependencies?.loadSavedTextContents ?? loadSavedTextContents)({
						client: input.serviceClient,
						sessionId: sessionIntent.session.id,
						userId: input.userId,
						savedTexts: chatSavedTexts,
						windowMessages: ownedHistory?.history ?? []
					})
				: null;
		const historyComposition = composeFastChatHistory({
			history: ownedHistory?.history ?? [],
			continuityHint: buildLastTurnContinuityHint(lastTurnContext),
			sessionSummary: conversationSummary,
			settings: {
				compressionThresholdMessages: HISTORY_COMPRESSION_THRESHOLD,
				tailMessagesWhenCompressed: HISTORY_TAIL_MESSAGES,
				maxSummaryChars: HISTORY_MAX_SUMMARY_CHARS,
				maxMessageChars: HISTORY_MAX_MESSAGE_CHARS
			},
			...(chatSavedTexts.length > 0 ? { savedTexts: chatSavedTexts } : {}),
			...(savedTextContents && savedTextContents.size > 0 ? { savedTextContents } : {})
		});
		savedTextWindowMessages = ownedHistory?.storedMessages ?? [];
		modelHistory = historyComposition.historyForModel.map((message) => ({
			...message,
			sourceMessageId: readHistorySourceMessageId(message)
		}));
		historyState = {
			strategy: historyComposition.strategy,
			compressed: historyComposition.compressed,
			rawHistoryCount: historyComposition.rawHistoryCount,
			historyForModelCount: historyComposition.historyForModel.length
		};
		const { context: trustedPromptContext, publishSnapshot } =
			await admissionWindowReads.promptContext;
		// The durable snapshot is a cache for later turns, so this turn does not
		// wait for its write. Access passed above, so it is safe to publish.
		if (publishSnapshot) {
			runAfterResponse(publishSnapshot(), 'agentic chat context snapshot publish');
		}
		const promptContext = {
			...trustedPromptContext,
			conversationSummary,
			entityResolutionHint: buildEntityResolutionHint(lastTurnContext),
			// Workspace chat leaves this chat out of its "recent conversations" (tasker/146).
			currentSessionId: sessionIntent.session?.id ?? null
		};
		envelopeForOverlay = buildLitePromptEnvelope({
			...promptContext,
			tools: workerPromptTools,
			projectCreateWorkflow: 'reviewed_shell',
			productSurface: WORKER_TURNS_ENDPOINT,
			conversationPosition: `worker admission ${input.command.streamRunId}`,
			currentUserMessage: messageForModel,
			domainSensingResult: null,
			scaffold: WORKER_PROMPT_SCAFFOLD
		});
		preparedArtifact = {
			sourcePreparedPromptId: null,
			contextPayload: toJsonObject(promptContext),
			conversationSummary,
			surfaceProfile: turnPreparation.selectedSurfaceProfile,
			systemPrompt: envelopeForOverlay.systemPrompt,
			promptSections: toJsonObjectArray(envelopeForOverlay.sections),
			toolSurface: buildToolSurface(turnPreparation.selectedSurfaceProfile, workerPromptTools)
		};
	}

	// Tasker 178 self-heal, after the response, on rows already in hand: save a long user
	// message of this window that has no row, and queue a stale pending label again. Access
	// passed above. Both are idempotent, so a re-prepared turn repeating them is harmless.
	if (sessionIntent.session) {
		scheduleMissingSavedTexts({
			adminClient: input.serviceClient,
			userId: input.userId,
			messages: savedTextWindowMessages,
			savedTexts: chatSavedTexts,
			schedule: runAfterResponse,
			save: input.dependencies?.saveChatSavedText,
			enqueueLabel: input.dependencies?.enqueueSavedTextLabel,
			nowMs
		});
	}

	// Skill preload and situational rules ride the artifact on BOTH history
	// paths (2026-09-02 turn executor audit, Finding 4 / lane D P0-2). A
	// prepared hit used to adopt the prewarmed prompt, which is built with
	// domainSensingResult: null and no overlay, so whether any skill fired was
	// a function of cache state. The prepared harness sha is computed from the
	// canonical envelope without sensing or a situation
	// (prepared-prompt-cache.ts buildPreparedPromptHarnessSha), so applying the
	// overlay after inspection leaves hits matching.
	//
	// The system prompt is rebuilt every turn and earlier turns' prompts are not
	// in the history, so an operational playbook (task/document/calendar write
	// rules) renders on every turn its intent fires. Only the one-shot craft
	// preloads dedupe, against the skills this window already showed; a
	// prepared hit skips the history query and so carries no such window
	// (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F69).
	const workerSkillPreload = resolveWorkerSkillPreload({
		surfaceProfile: turnPreparation.selectedSurfaceProfile,
		toolNames: workerPromptToolNames,
		turnDomainSensing: turnPreparation.turnDomainSensing,
		alreadyLoadedCraftSkillIds: windowLoadedSkillIds,
		// This turn's launch, else the one that started this chat (session metadata, or the
		// history window for a launch made inside an existing session).
		requestedSkillId:
			input.command.requestedSkillId ??
			readSessionLaunchSkillId(sessionIntent.session?.agent_metadata) ??
			windowLaunchSkillId,
		focusedTable: isFocusedTableContextPayload(preparedArtifact.contextPayload)
	});
	// An unresolved dynamic skill gate would ask the worker to call a tool it
	// cannot execute. Only carry domain sensing into the worker prompt after the
	// trusted preload has already satisfied that gate.
	const workerPromptDomainSensing = workerSkillPreload ? turnPreparation.turnDomainSensing : null;
	const turnSituation = resolveLitePromptTurnSituation({
		toolNames: workerPromptToolNames,
		// A pending semantic contract is the one structural write signal
		// admission has (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F44). The message
		// text never selects a block (AGENTS.md "Never classify language with
		// regex"); the worker adds write and research rules from structure.
		pendingTurnContract: turnPreparation.pendingTurnContract !== null,
		workerBound: WORKER_PROMPT_SCAFFOLD.dynamicSkillTools === false,
		// Tasker 178: a size rule on the stored message, never its wording. The overlay
		// runs on both history paths, so a prepared hit carries the line too.
		longMessageSaved: isChatSavedTextCandidate(storedUserMessageContent)
	});
	const overlayInput = {
		productSetup: { billingLive: isStripeEnabled(), emailAvailable: emailToolsMounted },
		currentUserMessage: messageForModel,
		projectCreateWorkflow: 'reviewed_shell' as const,
		conversationSummary,
		priorDomainIds: turnPreparation.priorDomainIds,
		priorOutcomeCardIds: turnPreparation.priorOutcomeCardIds,
		domainSensingResult: workerPromptDomainSensing,
		skillGatePreload: workerSkillPreload,
		turnSituation,
		// Rules for This Turn ride the artifact; the worker appends them after
		// the user message, so the system prompt is the same bytes every turn.
		turnRulesPlacement: 'after_user_message' as const,
		scaffold: WORKER_PROMPT_SCAFFOLD
	};
	const playbookCandidateSections = resolveWorkerPlaybookCandidates({
		surfaceProfile: turnPreparation.selectedSurfaceProfile,
		toolNames: workerPromptToolNames,
		preloadedSkillId: workerSkillPreload?.skillId ?? null
	}).map(playbookCandidateSection);
	if (envelopeForOverlay) {
		const envelope = applyActiveDomainSignalsOverlay(envelopeForOverlay, overlayInput);
		preparedArtifact = {
			...preparedArtifact,
			systemPrompt: envelope.systemPrompt,
			promptSections: [...toJsonObjectArray(envelope.sections), ...playbookCandidateSections]
		};
	} else if (preparedSurfaceForOverlay) {
		const overlaid = applyWorkerPromptOverlayToPreparedSurface({
			surface: preparedSurfaceForOverlay,
			contextType,
			overlayInput
		});
		preparedArtifact = {
			...preparedArtifact,
			systemPrompt: overlaid.systemPrompt,
			promptSections: [...overlaid.promptSections, ...playbookCandidateSections]
		};
	}

	// The focused entry's brief rides the artifact as one more appended section on both history
	// paths (the copy fence accepts appended sections). The worker places it after the user's
	// message, so it is fresh every turn and the system prompt keeps its bytes.
	if (knowledgeFocus) {
		preparedArtifact = {
			...preparedArtifact,
			promptSections: [...preparedArtifact.promptSections, knowledgeFocus.section]
		};
	}

	// The entries the user ticked for this message ride the same way: one appended section the
	// worker places after the user's message.
	if (knowledgeSelection) {
		preparedArtifact = {
			...preparedArtifact,
			promptSections: [...preparedArtifact.promptSections, knowledgeSelection.section]
		};
	}

	if (chatParentId && isRecord(latestAssistantMetadata)) {
		const recentIds = recentSubprojectIds(
			latestAssistantMetadata[RECENT_SUBPROJECTS],
			chatParentId
		);
		if (recentIds.length)
			preparedArtifact.promptSections.push({
				id: RECENT_SUBPROJECTS,
				parent_id: chatParentId,
				ids: recentIds
			});
	}
	if (contextType === 'project' && isRecord(latestAssistantMetadata)) {
		const followUp = readProjectFollowUp(latestAssistantMetadata[PROJECT_FOLLOW_UP], entityId);
		if (followUp)
			preparedArtifact.promptSections.push({ id: PROJECT_FOLLOW_UP, state: followUp });
	}

	// Pending commissions are current session state, not prepared-prompt state.
	// Append them after either history path so a cached/prepared turn cannot
	// silently lose an unfinished semantic contract during worker adoption.
	const historyBeforeSessionState = JSON.stringify(modelHistory);
	const pendingContractMessage = buildPendingTurnContractSystemMessage(
		turnPreparation.pendingTurnContract
	);
	if (pendingContractMessage) {
		modelHistory.push({
			role: 'system',
			content: pendingContractMessage,
			sourceMessageId: null
		});
	}
	// The AI-inbox / agent-run proposal brief is session state too (Finding 13):
	// the legacy path rendered it, the worker path never did, and a prepared
	// history never carries it. Same placement rule as the pending contract.
	const proposalFocusMessage = buildProposalFocusSystemMessage(
		sessionIntent.session?.agent_metadata ?? null
	);
	if (proposalFocusMessage) {
		modelHistory.push({
			role: 'system',
			content: proposalFocusMessage,
			sourceMessageId: null
		});
	}

	// Prepared lineage is a byte-copy claim, including history counts. Current
	// session state makes this an admission-owned window even when its base was
	// cached. Retain the cached prompt/context, but clear every prepared copy claim.
	if (
		historySource === 'prepared_prompt' &&
		JSON.stringify(modelHistory) !== historyBeforeSessionState
	) {
		historySource = 'admission_window';
		preparedPromptId = null;
		preparedContextPayloadSha256 = null;
		preparedSurfaceProfile = null;
		const { sourcePreparedSurface: _source, ...admissionPrepared } = preparedArtifact;
		preparedArtifact = { ...admissionPrepared, sourcePreparedPromptId: null };
	}

	// A newly created inline session must stay history/lineage free even when a
	// stale prepared key or continuity hint was submitted by the browser.
	if (!sessionIntent.session) {
		historySource = 'admission_window';
		modelHistory = [];
		preparedPromptId = null;
		preparedContextPayloadSha256 = null;
		preparedSurfaceProfile = null;
		preparedArtifact = { ...preparedArtifact, sourcePreparedPromptId: null };
		historyState = {
			strategy: 'raw_history',
			compressed: false,
			rawHistoryCount: 0,
			historyForModelCount: 0
		};
	}

	const frozenHistory = freezeHistory(modelHistory);
	historyState = {
		...historyState,
		// continuity_only describes exactly one hint, not a hint plus session state.
		strategy:
			historyState.strategy === 'continuity_only' && frozenHistory.length !== 1
				? 'raw_history'
				: historyState.strategy,
		historyForModelCount: frozenHistory.length
	};
	const sessionSnapshot = buildWorkerSessionEventSnapshot({
		session: sessionIntent.session,
		inlineAgentMetadata: turnPreparation.sessionMetadata
	});
	const contextUsageSnapshot = toJsonObject(
		buildFastContextUsageSnapshot({
			systemPrompt: preparedArtifact.systemPrompt,
			history: frozenHistory,
			userMessage: messageForModel
		})
	) as AgenticChatContextUsageSnapshotV1;
	const liveVisionRequested = shouldUseAgenticChatLiveVisionV1({
		message: normalizedMessage,
		attachmentCount: attachments.length,
		liveVisionEnabled
	});
	const liveVisionAttachmentCount = liveVisionRequested
		? Math.min(attachments.length, LIVE_VISION_MAX_IMAGES)
		: 0;
	const artifactContent = normalizeTurnInputArtifactContentV1({
		artifactVersion: AGENTIC_CHAT_INPUT_ARTIFACT_VERSION,
		historySource,
		history: frozenHistory,
		prepared: {
			...preparedArtifact,
			historyState,
			domainMetadata: freezeWorkerDomainMetadata({
				previousState: turnPreparation.previousDomainState,
				domainSensing: turnPreparation.turnDomainSensing,
				turnRunId,
				streamRunId: input.command.streamRunId,
				nowIso
			}),
			currentTurn: {
				message: normalizedMessage,
				attachmentContextMaxChars: ATTACHMENT_CONTEXT_MAX_CHARS,
				liveVision: {
					requested: liveVisionRequested,
					maxImages: LIVE_VISION_MAX_IMAGES,
					maxImageBytes: LIVE_VISION_MAX_IMAGE_BYTES,
					renderWidth: LIVE_VISION_RENDER_WIDTH,
					signedUrlTtlSeconds: LIVE_VISION_SIGNED_URL_TTL_SECONDS
				},
				attachments: freezeChatAttachmentsForArtifact(attachments)
			},
			sessionSnapshot,
			contextUsageSnapshot
		}
	});
	const artifactContentHash = await hashTurnInputArtifactContentV1(artifactContent);
	const artifactValidation = await validateTurnInputArtifactV1(
		{
			...artifactContent,
			createdAt: nowIso,
			retainUntil: new Date(nowMs + AGENTIC_CHAT_INPUT_RETENTION_MS).toISOString(),
			contentHash: artifactContentHash
		},
		{ excludedMessageId: null }
	);
	if (!artifactValidation.ok) {
		throw protocolError(`Prepared input artifact is invalid: ${artifactValidation.code}`);
	}

	const userMessageId = canonicalGeneratedUuid(createId(), 'message');
	const inputArtifactId = canonicalGeneratedUuid(createId(), 'artifact');
	const correlationId = canonicalGeneratedUuid(createId(), 'correlation');
	const userMessageMetadata: Record<string, Json | undefined> = {
		client_turn_id: input.command.clientTurnId,
		stream_run_id: input.command.streamRunId,
		idempotency_key: `chat-turn:${turnRunId}:user`
	};
	if (input.command.voiceNoteGroupId) {
		userMessageMetadata.voice_note_group_id = input.command.voiceNoteGroupId;
	}
	if (attachments.length > 0) {
		userMessageMetadata.attachment_count = attachments.length;
		userMessageMetadata.attachment_only = normalizedMessage.length === 0;
		userMessageMetadata.live_vision_requested = liveVisionRequested;
		userMessageMetadata.live_vision_attachment_count = liveVisionAttachmentCount;
		userMessageMetadata.attachments = sanitizeAttachmentRefsForMetadata(
			attachments
		) as unknown as Json;
	}
	// The entries this message was sent about, so the bubble can show them after a reload.
	if (knowledgeSelection) {
		userMessageMetadata[KNOWLEDGE_SELECTION_METADATA_KEY] =
			knowledgeSelection.refs as unknown as Json;
	}
	// Tasker 178: which files rode this message. A saved text made from it reads this back.
	if (input.command.attachedFiles?.length) {
		userMessageMetadata[ATTACHED_FILES_METADATA_KEY] = attachedFilesToMetadata(
			input.command.attachedFiles
		) as unknown as Json;
	}
	// Telemetry for the worker lane's skill routing (lane D P1-2) and the
	// continuity source for the next turn's ledger. The artifact's
	// domainMetadata snapshot rejects unknown keys, so the user message row and
	// the turn-run request payload carry it.
	if (workerSkillPreload) {
		userMessageMetadata[SKILL_PRELOADED_ID_METADATA_KEY] = workerSkillPreload.skillId;
		userMessageMetadata[SKILL_PRELOAD_SOURCE_METADATA_KEY] = workerSkillPreload.source;
	}
	const preparedAdmissionLeaseMetadata = {
		requested: input.command.preparedPromptKey !== null,
		hit: preparedAdmissionLease.hit,
		missReason: preparedAdmissionLease.hit ? null : preparedAdmissionLease.reason,
		inspectionMs: preparedAdmissionLeaseInspectionMs
	};
	const requestPayload = toJsonObject({
		message: storedUserMessageContent,
		sessionId: sessionIntent.session?.id ?? null,
		clientTurnId: input.command.clientTurnId,
		streamRunId: input.command.streamRunId,
		context: input.command.context,
		projectFocus: input.command.projectFocus,
		attachments: normalizedAttachments,
		voiceNoteGroupId: input.command.voiceNoteGroupId,
		promptVariant: LITE_PROMPT_VARIANT,
		surfaceProfile: turnPreparation.selectedSurfaceProfile,
		preparedPromptId,
		preparedAdmissionLease: preparedAdmissionLeaseMetadata,
		requestedSkillId: input.command.requestedSkillId ?? null,
		skillPreload: workerSkillPreload
			? {
					skillId: workerSkillPreload.skillId,
					source: workerSkillPreload.source
				}
			: null
	});
	return {
		args: {
			p_user_id: input.userId,
			p_session_id: sessionIntent.session?.id ?? null,
			p_turn_run_id: turnRunId,
			p_user_message_id: userMessageId,
			p_input_artifact_id: inputArtifactId,
			p_stream_run_id: input.command.streamRunId,
			p_client_turn_id: input.command.clientTurnId,
			p_request_hash: requestHash,
			p_request_hash_version: AGENTIC_CHAT_REQUEST_HASH_VERSION,
			p_transport_contract_version: input.lease.contractVersion,
			p_transport_decision_id: input.lease.decisionId,
			p_correlation_id: correlationId,
			p_context_type: contextType,
			p_entity_id: entityId,
			p_project_id: projectId,
			p_source: input.source ?? 'live_ui',
			p_gateway_enabled: true,
			p_request_message: storedUserMessageContent,
			p_request_payload: requestPayload as Json,
			p_request_payload_version: 'agentic_chat_request_v1',
			p_user_message_content: storedUserMessageContent,
			p_user_message_metadata: userMessageMetadata as Json,
			p_history_limit: HISTORY_LIMIT,
			p_history_source: artifactValidation.normalizedContent.historySource,
			p_artifact_history: artifactValidation.normalizedContent.history as unknown as Json,
			p_artifact_prepared: artifactValidation.normalizedContent.prepared as unknown as Json,
			p_artifact_content_hash: artifactValidation.contentHash,
			p_artifact_history_bytes: artifactValidation.historyBytes,
			p_artifact_content_bytes: artifactValidation.contentBytes,
			p_prepared_prompt_id: preparedPromptId,
			p_prepared_context_payload_sha256: preparedContextPayloadSha256,
			p_prepared_surface_profile: preparedSurfaceProfile,
			p_session_agent_metadata: toJsonObject(
				sessionIntent.session
					? {}
					: withSessionLaunchSkill(turnPreparation.sessionMetadata, workerSkillPreload)
			) as Json,
			// Kept true while the RPC parameter remains in the deployed contract.
			// Admission no longer treats transient worker pressure as a rejection.
			p_capacity_available: true
		},
		preparedPromptUsed: preparedPromptId !== null,
		preparedAdmissionLease: preparedAdmissionLeaseMetadata
	};
}

function freezeWorkerDomainMetadata(input: {
	previousState: DomainSessionState | null;
	domainSensing: Parameters<typeof mergeDomainSessionState>[1] | null;
	turnRunId: string;
	streamRunId: string;
	nowIso: string;
}): AgenticChatDomainMetadataSnapshotV1 {
	const emptyState: DomainSessionState = {
		version: 1,
		updated_at: input.nowIso,
		active_domains: [],
		active_outcome_cards: [],
		coverage_gaps: [],
		research_backlog: [],
		used_domains: [],
		unknown_domain_interests: [],
		workflow_gap_candidates: [],
		recent_observations: []
	};
	const state = input.domainSensing
		? mergeDomainSessionState(input.previousState, input.domainSensing, {
				now: input.nowIso,
				turnRunId: input.turnRunId,
				streamRunId: input.streamRunId
			})
		: (input.previousState ?? emptyState);
	const { skillDomainIds, outcomeCardDomainIds } = getWorkerDomainReferenceMaps();
	return {
		version: 1,
		sensingApplied: input.domainSensing !== null,
		state: toJsonObject(state),
		skillDomainIds,
		outcomeCardDomainIds
	};
}

function getWorkerDomainReferenceMaps(): Pick<
	AgenticChatDomainMetadataSnapshotV1,
	'skillDomainIds' | 'outcomeCardDomainIds'
> {
	if (cachedDomainReferenceMaps) return cachedDomainReferenceMaps;
	cachedDomainReferenceMaps = {
		skillDomainIds: Object.fromEntries(
			listAllSkills()
				.map(
					(skill) =>
						[skill.id, sortedUnique(getDomainIdsForSkillReference(skill.id))] as const
				)
				.sort(([left], [right]) => left.localeCompare(right))
		),
		outcomeCardDomainIds: Object.fromEntries(
			listOutcomeCards()
				.map((card) => [card.id, sortedUnique(card.domainIds)] as const)
				.sort(([left], [right]) => left.localeCompare(right))
		)
	};
	return cachedDomainReferenceMaps;
}

function sortedUnique(values: string[]): string[] {
	return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

async function defaultLoadChatSavedTexts(input: {
	serviceClient: FastChatSupabaseClient;
	sessionId: string;
	userId: string;
}): Promise<ChatSavedTextRowV1[]> {
	return loadChatSavedTexts(input.serviceClient, input.sessionId, input.userId);
}

async function defaultHasActiveEmailConnection(input: {
	serviceClient: FastChatSupabaseClient;
	userId: string;
	nowMs: number;
}): Promise<boolean> {
	return hasActiveEmailConnection({
		supabase: input.serviceClient,
		userId: input.userId,
		nowMs: input.nowMs
	});
}

type WorkerSessionIntent = {
	session: ChatSession | null;
	inlineMetadata: JsonObject;
};

type AdmissionWindowReads = {
	ownedHistory: Promise<Awaited<ReturnType<typeof loadOwnedWorkerHistory>> | null>;
	lastTurnContext: Promise<LastTurnContext | null>;
	promptContext: ReturnType<typeof resolveTrustedPromptContext>;
};

/**
 * Start a read now and await it later, where the serial order awaited it.
 * Marks the rejection observed, so a read that loses the race to an earlier
 * failure is dropped instead of surfacing as an unhandled rejection; awaiting
 * the returned promise still throws.
 */
function observed<T>(read: Promise<T>): Promise<T> {
	const pending = Promise.resolve(read);
	pending.catch(() => undefined);
	return pending;
}

function buildWorkerSessionEventSnapshot(input: {
	session: ChatSession | null;
	inlineAgentMetadata: unknown;
}): AgenticChatSessionEventSnapshotV1 {
	const metadata = input.session ? input.session.agent_metadata : input.inlineAgentMetadata;
	// This snapshot only hydrates the chat UI. Summary and domain state have
	// separate execution snapshots; copying the row duplicates them (and caches)
	// into every immutable artifact and public session event. Pick before cloning.
	return toJsonObject({
		title: input.session?.title,
		auto_title: input.session?.auto_title,
		context_type: input.session?.context_type,
		entity_id: input.session?.entity_id,
		agent_metadata: isRecord(metadata)
			? {
					focus: metadata.focus,
					[KNOWLEDGE_FOCUS_METADATA_KEY]: metadata[KNOWLEDGE_FOCUS_METADATA_KEY]
				}
			: {}
	}) as AgenticChatSessionEventSnapshotV1;
}

async function resolveWorkerSessionIntent(params: {
	serviceClient: FastChatSupabaseClient;
	userId: string;
	requestedSessionId: string | null;
	contextType: ChatContextType;
	entityId: string | null;
	projectFocus: ProjectFocus | null;
}): Promise<WorkerSessionIntent> {
	if (params.requestedSessionId) {
		const { data, error } = await params.serviceClient
			.from('chat_sessions')
			.select('*')
			.eq('id', params.requestedSessionId)
			.eq('user_id', params.userId)
			.maybeSingle();
		if (error) throw databaseError('Worker session lookup failed');
		if (!data) throw sessionConflict('Worker session is unavailable');
		if (
			data.context_type !== params.contextType ||
			(data.entity_id ?? null) !== params.entityId
		) {
			throw sessionConflict('Worker session scope does not match');
		}
		return { session: data, inlineMetadata: {} };
	}

	if (params.contextType === 'daily_brief' && params.entityId) {
		const { data, error } = await params.serviceClient
			.from('chat_sessions')
			.select('*')
			.eq('user_id', params.userId)
			.eq('context_type', 'daily_brief')
			.eq('entity_id', params.entityId)
			.eq('status', 'active')
			.order('updated_at', { ascending: false })
			.limit(1)
			.maybeSingle();
		if (error) throw databaseError('Canonical worker session lookup failed');
		if (data) return { session: data, inlineMetadata: {} };
	}

	return {
		session: null,
		inlineMetadata: params.projectFocus ? toJsonObject({ focus: params.projectFocus }) : {}
	};
}

async function verifyContextAccess(params: {
	userClient: FastChatSupabaseClient;
	userId: string;
	contextType: ChatContextType;
	entityId: string | null;
	projectId: string | null;
}): Promise<void> {
	if (params.contextType === 'daily_brief' && params.entityId) {
		const access = await checkDailyBriefAccess(
			params.userClient,
			params.entityId,
			params.userId,
			undefined,
			{ endpoint: WORKER_TURNS_ENDPOINT, httpMethod: 'POST' }
		);
		if (!access.allowed) throw accessDenied('Daily brief access denied');
	}
	if (params.projectId) {
		const access = await checkProjectAccess(params.userClient, params.projectId, undefined, {
			userId: params.userId,
			endpoint: WORKER_TURNS_ENDPOINT,
			httpMethod: 'POST'
		});
		if (!access.allowed) throw accessDenied('Project access denied');
	}
}

type HistoryWithLineage = FastChatHistoryMessage & { sourceMessageId: string | null };

async function loadOwnedWorkerHistory(params: {
	serviceClient: FastChatSupabaseClient;
	userId: string;
	sessionId: string;
	limit: number;
}): Promise<{
	history: HistoryWithLineage[];
	/** The loaded rows as stored (content exactly as chat_messages holds it). */
	storedMessages: Array<{ id: string; role: string; content: string; metadata: unknown }>;
	latestAssistantMetadata: unknown;
	loadedSkillIds: string[];
	launchSkillId: string | null;
}> {
	const { data, error } = await params.serviceClient
		.from('chat_messages')
		.select('id, role, content, metadata, created_at')
		.eq('session_id', params.sessionId)
		.eq('user_id', params.userId)
		.order('created_at', { ascending: false })
		.order('id', { ascending: false })
		.limit(params.limit);
	if (error || !Array.isArray(data)) throw databaseError('Worker history lookup failed');

	const allowedRoles = new Set(['user', 'assistant', 'system']);
	const rows = data
		.filter(
			(row): row is typeof row & { id: string; role: FastChatHistoryMessage['role'] } =>
				typeof row.id === 'string' && allowedRoles.has(row.role)
		)
		.slice()
		.reverse();
	const ids = rows.map((row) => row.id);
	const attachmentRowsRead = observed(
		loadHistoryAttachmentRows({
			serviceClient: params.serviceClient,
			userId: params.userId,
			sessionId: params.sessionId,
			messageIds: ids,
			limit: params.limit
		})
	);

	const interruptedMessageIds = rows
		.filter((row) => row.role === 'assistant' && isInterruptedMessageMetadata(row.metadata))
		.map((row) => row.id);
	const assistantMessageIds = rows.filter((row) => row.role === 'assistant').map((row) => row.id);
	// All three reads need only the message ids, so they run together; awaiting
	// them in the old order keeps the old error precedence.
	const interruptedToolExecutionsRead = observed(
		loadHistoryToolExecutions({
			serviceClient: params.serviceClient,
			messageIds: interruptedMessageIds,
			limit: Math.min(Math.max(params.limit * 32, 64), 1600)
		})
	);
	const continuityToolExecutionsRead = observed(
		loadHistoryToolExecutions({
			serviceClient: params.serviceClient,
			messageIds: assistantMessageIds,
			limit: params.limit * 6,
			continuityOnly: true
		})
	);
	const attachmentRows = await attachmentRowsRead;
	const interruptedToolExecutions = await interruptedToolExecutionsRead;
	const continuityToolExecutions = await continuityToolExecutionsRead;

	return {
		storedMessages: rows.map((row) => ({
			id: row.id,
			role: row.role,
			content: row.content,
			metadata: row.metadata
		})),
		latestAssistantMetadata: rows.filter((row) => row.role === 'assistant').at(-1)?.metadata,
		history: projectWorkerFrozenHistorySnapshot({
			messages: rows.map((row) => ({
				id: row.id,
				role: row.role,
				content: row.content,
				metadata: row.metadata,
				created_at: row.created_at
			})),
			attachments: attachmentRows,
			interrupted_tool_executions: interruptedToolExecutions,
			loaded_skill_executions: continuityToolExecutions
		}),
		loadedSkillIds: collectWindowLoadedSkillIds({
			userRows: rows,
			continuityRows: continuityToolExecutions
		}),
		launchSkillId: findWindowLaunchSkillId(rows)
	};
}

function readSessionLaunchSkillId(agentMetadata: unknown): string | null {
	if (!isRecord(agentMetadata)) return null;
	const raw = agentMetadata[SESSION_LAUNCH_SKILL_METADATA_KEY];
	return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

/** The launched skill recorded on an earlier user message in this window, if any. */
function findWindowLaunchSkillId(
	userRows: ReadonlyArray<{ role: string; metadata: unknown }>
): string | null {
	for (const row of userRows) {
		if (row.role !== 'user' || !isRecord(row.metadata)) continue;
		if (row.metadata[SKILL_PRELOAD_SOURCE_METADATA_KEY] !== 'user_launch') continue;
		const raw = row.metadata[SKILL_PRELOADED_ID_METADATA_KEY];
		if (typeof raw === 'string' && raw.trim()) return raw.trim();
	}
	return null;
}

function withSessionLaunchSkill(
	sessionMetadata: Record<string, unknown>,
	preload: SkillGatePreload | null
): Record<string, unknown> {
	if (preload?.source !== 'user_launch') return sessionMetadata;
	return { ...sessionMetadata, [SESSION_LAUNCH_SKILL_METADATA_KEY]: preload.skillId };
}

/**
 * Skill ids whose playbook already rendered inside the history window: real
 * skill_load executions (legacy-started sessions) plus the worker preloads
 * recorded on user messages. Read here, out of band, so no loaded-skills
 * ledger has to ride the prompt for the dedupe to work.
 */
function collectWindowLoadedSkillIds(params: {
	userRows: ReadonlyArray<{ role: string; metadata: unknown }>;
	continuityRows: ReadonlyArray<LoadedSkillExecutionSummaryRow>;
}): string[] {
	const ids = new Set<string>();
	for (const row of params.continuityRows) {
		if (!row.success || row.tool_name !== 'skill_load') continue;
		const result = row.result;
		if (!isRecord(result) || Array.isArray(result)) continue;
		const id = typeof result.id === 'string' ? result.id.trim() : '';
		if (result.type === 'skill' && id) ids.add(id);
	}
	for (const row of params.userRows) {
		if (row.role !== 'user' || !isRecord(row.metadata)) continue;
		const raw = row.metadata[SKILL_PRELOADED_ID_METADATA_KEY];
		const id = typeof raw === 'string' ? raw.trim() : '';
		if (id) ids.add(id);
	}
	return [...ids];
}

/**
 * Operational write playbooks this surface can honor, as artifact sections
 * the worker picks from (provider/turn-rules.ts). Capability only; a skill
 * already in this turn's rules is excluded.
 */
function resolveWorkerPlaybookCandidates(params: {
	surfaceProfile: string;
	toolNames: string[];
	preloadedSkillId: string | null;
}): OperationalPlaybookCandidate[] {
	if (!SCAFFOLD.routing.skillPreload) return [];
	if (params.surfaceProfile === 'project_create') return [];
	return resolveOperationalPlaybookCandidates({
		toolNames: params.toolNames,
		excludeSkillIds: params.preloadedSkillId ? [params.preloadedSkillId] : []
	});
}

/** The candidate as an appended artifact section (append-only past the prepared copy fence). */
function playbookCandidateSection(candidate: OperationalPlaybookCandidate): JsonObject {
	return toJsonObject({
		id: 'operational_playbook_candidate',
		title: 'Rules for This Turn',
		kind: 'dynamic',
		source: 'lite.operational_playbook_candidate',
		content: candidate.content,
		slots: {
			skillId: candidate.skillId,
			entityKind: candidate.entityKind,
			examples: candidate.examples
		},
		chars: candidate.content.length,
		estimatedTokens: Math.ceil(candidate.content.length / 4)
	});
}

function resolveWorkerSkillPreload(params: {
	surfaceProfile: string;
	toolNames: string[];
	turnDomainSensing: DomainSensingResult | null;
	alreadyLoadedCraftSkillIds: string[];
	requestedSkillId: string | null;
	/** The chat's focused entity is a table document (BuildOS Tables). */
	focusedTable?: boolean;
}): SkillGatePreload | null {
	if (!SCAFFOLD.routing.skillPreload) return null;
	// Operational write playbooks are no longer chosen here: admission ships
	// them as candidates (resolveWorkerPlaybookCandidates) and the worker picks
	// one from Jev's structured write commission, after the user message
	// (audit 2026-10-17 Q1). The message never selects a playbook.
	// A skill the user picked at launch leads; the worker's operational
	// playbook, if any, follows it in the same Rules for This Turn block. An
	// unknown id, or a skill whose tools are not mounted, is ignored.
	const launched = resolveUserLaunchSkillPreload({
		skillId: params.requestedSkillId,
		toolNames: params.toolNames
	}).preload;
	// The shell has child creates but lacks the rest of each write playbook.
	// Only an explicitly chosen, tool-free playbook is safe here.
	if (params.surfaceProfile === 'project_create') {
		return launched?.materializedToolNames.length === 0 ? launched : null;
	}
	if (launched) return launched;
	// A table in focus brings its own playbook (structured focus, not text).
	const focusedTable = resolveFocusedTableSkillPreload({
		focusedTable: params.focusedTable === true,
		toolNames: params.toolNames
	});
	if (focusedTable) return focusedTable;
	return resolveSkillGatePreload(params.turnDomainSensing, {
		productivityOnly: true,
		allowFollowupSkillLoad: false,
		alreadyLoadedSkillIds: params.alreadyLoadedCraftSkillIds,
		mountedToolNames: params.toolNames
	});
}

/**
 * A prepared surface stores its section summaries without content, so the
 * overlay cannot re-render the whole prompt. Run it against an empty section
 * list, then append whatever it produced to the byte-bound prompt. Appending
 * (rather than splicing before the final contract) keeps the cached prefix
 * identical to the prewarmed bytes.
 */
function applyWorkerPromptOverlayToPreparedSurface(params: {
	surface: PreparedPromptSurface;
	contextType: ChatContextType;
	overlayInput: Parameters<typeof applyActiveDomainSignalsOverlay>[1];
}): { systemPrompt: string; promptSections: JsonObject[] } {
	const { surface } = params;
	const baseSections = Array.isArray(surface.sections) ? surface.sections : [];
	const baseEnvelope: LitePromptEnvelope = {
		promptVariant: LITE_PROMPT_VARIANT,
		systemPrompt: surface.system_prompt,
		sections: [],
		contextInventory:
			surface.context_inventory ??
			({
				focus: { contextType: params.contextType }
			} as unknown as LitePromptContextInventory),
		toolsSummary:
			surface.tools_summary ??
			({
				contextType: params.contextType,
				discoveryTools: [],
				directTools: [],
				totalTools: 0
			} as unknown as LitePromptToolsSummary)
	};
	const overlaid = applyActiveDomainSignalsOverlay(baseEnvelope, params.overlayInput);
	const overlaySections = (Array.isArray(overlaid?.sections) ? overlaid.sections : []).filter(
		(section): section is LitePromptSection =>
			isRecord(section) &&
			typeof section.title === 'string' &&
			typeof section.content === 'string'
	);
	if (overlaySections.length === 0) {
		return {
			systemPrompt: surface.system_prompt,
			promptSections: toJsonObjectArray(baseSections)
		};
	}
	// Sections the worker appends after the user message stay out of the
	// prompt: the prepared prompt is then reused byte-for-byte (the copy fence
	// accepts an identical prompt with appended sections).
	const promptOverlaySections = overlaySections.filter(
		(section) => section.slots?.placement !== 'after_user_message'
	);
	const rendered = promptOverlaySections
		.map((section) => [`## ${section.title}`, '', section.content].join('\n'))
		.join('\n\n');
	return {
		systemPrompt: rendered ? `${surface.system_prompt}\n\n${rendered}` : surface.system_prompt,
		promptSections: toJsonObjectArray([...baseSections, ...overlaySections])
	};
}

async function loadHistoryAttachmentRows(params: {
	serviceClient: FastChatSupabaseClient;
	userId: string;
	sessionId: string;
	messageIds: string[];
	limit: number;
}): Promise<ChatHistorySnapshot['attachments']> {
	if (params.messageIds.length === 0) return [];
	const { data: loadedAttachmentRows, error: attachmentError } = await (
		params.serviceClient as any
	)
		.from('chat_message_attachments')
		.select(
			'message_id, asset_id, project_id, attachment_kind, media_type, role, display_order, metadata, asset:onto_assets(id, project_id, storage_bucket, storage_path, original_filename, content_type, file_size_bytes, width, height, checksum_sha256, ocr_status, extraction_summary, extracted_text)'
		)
		.in('message_id', params.messageIds)
		.eq('session_id', params.sessionId)
		.order('display_order', { ascending: true })
		.limit(params.limit * 8);
	if (attachmentError || !Array.isArray(loadedAttachmentRows)) {
		throw databaseError('Worker history attachment lookup failed');
	}
	return dropUnreadableHistoryAssets({
		serviceClient: params.serviceClient,
		userId: params.userId,
		rows: loadedAttachmentRows as ChatHistorySnapshot['attachments']
	});
}

/**
 * Attachment rows are written by the user, so their asset_id is not proof the
 * user can read that asset. The service client joins any asset, so keep only
 * assets whose project the chat's user can still read (owner or active member).
 */
async function dropUnreadableHistoryAssets(params: {
	serviceClient: FastChatSupabaseClient;
	userId: string;
	rows: ChatHistorySnapshot['attachments'];
}): Promise<ChatHistorySnapshot['attachments']> {
	const assetProjectId = (row: unknown): string | null => {
		const asset = (row as { asset?: unknown }).asset;
		const value = Array.isArray(asset) ? asset[0] : asset;
		const projectId = isRecord(value) ? value.project_id : null;
		return typeof projectId === 'string' ? projectId : null;
	};
	const hasAsset = (row: unknown): boolean => {
		const asset = (row as { asset?: unknown }).asset;
		return Array.isArray(asset) ? asset.length > 0 : asset != null;
	};
	if (!params.rows.some(hasAsset)) return params.rows;
	const projectIds = Array.from(
		new Set(params.rows.map(assetProjectId).filter((id): id is string => id !== null))
	);

	const readable = new Set<string>();
	if (projectIds.length > 0) {
		const { data: actor, error: actorError } = await (params.serviceClient as any)
			.from('onto_actors')
			.select('id')
			.eq('user_id', params.userId)
			.maybeSingle();
		if (actorError) throw databaseError('Worker history attachment access lookup failed');
		if (actor?.id) {
			const checks = await Promise.all(
				projectIds.map(async (projectId) => {
					const { data, error } = await (params.serviceClient as any).rpc(
						'actor_has_project_member_access',
						{
							p_actor_id: actor.id,
							p_project_id: projectId,
							p_required_access: 'read'
						}
					);
					if (error) {
						throw databaseError('Worker history attachment access lookup failed');
					}
					return data === true ? projectId : null;
				})
			);
			for (const projectId of checks) if (projectId) readable.add(projectId);
		}
	}
	return params.rows.filter((row) => {
		if (!hasAsset(row)) return true;
		const projectId = assetProjectId(row);
		return projectId !== null && readable.has(projectId);
	});
}

async function loadHistoryToolExecutions(params: {
	serviceClient: FastChatSupabaseClient;
	messageIds: string[];
	limit: number;
	continuityOnly?: boolean;
}): Promise<ChatHistorySnapshot['interrupted_tool_executions']> {
	if (params.messageIds.length === 0) return [];
	let query = params.serviceClient
		.from('chat_tool_executions')
		.select(
			'message_id, provider_tool_call_id, tool_name, gateway_op, sequence_index, success, error_message, arguments, result'
		)
		.in('message_id', params.messageIds);
	if (params.continuityOnly) {
		query = query.or(CHAT_CONTINUITY_EXECUTION_FILTER).eq('success', true);
	}
	const { data, error } = await query
		.order('sequence_index', { ascending: true })
		.limit(params.limit);
	if (error || !Array.isArray(data)) {
		throw databaseError('Worker history tool execution lookup failed');
	}
	return data as ChatHistorySnapshot['interrupted_tool_executions'];
}

function isInterruptedMessageMetadata(value: unknown): boolean {
	if (!isRecord(value)) return false;
	return (
		value.interrupted === true ||
		value.finished_reason === 'cancelled' ||
		typeof value.interrupted_reason === 'string'
	);
}

async function resolveTrustedPromptContext(params: {
	userClient: FastChatSupabaseClient;
	serviceClient: FastChatSupabaseClient;
	userId: string;
	contextType: ChatContextType;
	entityId: string | null;
	projectId: string | null;
	projectFocus: ProjectFocus | null;
	turnPreparation: ReturnType<typeof resolveFastChatTurnPreparation>;
}) {
	const cached = params.turnPreparation.cachedContext;
	const cacheKey = params.turnPreparation.cacheKey;
	const resolution = await resolveMaterializedFastChatContext({
		sourceSupabase: params.userClient,
		storeSupabase: params.serviceClient,
		userId: params.userId,
		contextType: params.contextType,
		entityId: params.entityId,
		projectId: params.projectId,
		projectFocus: params.projectFocus,
		cacheKey,
		sessionCache: params.turnPreparation.bypassContextCacheForShiftHint ? null : cached,
		loadFresh: () =>
			loadFastChatPromptContext({
				supabase: params.userClient,
				userId: params.userId,
				contextType: params.contextType,
				entityId: params.entityId ?? undefined,
				projectFocus: params.projectFocus ?? undefined,
				// The user's Workspace id rides project contexts too (user client).
				includeWorkspace: true,
				// A failed stage degrades the context rather than failing the turn;
				// log it so a steward's "not loaded" facts are traceable.
				onError: ({ stage, error, metadata }) =>
					logger.warn('Chat context load stage failed', {
						stage,
						error,
						...metadata,
						contextType: params.contextType
					})
			}),
		// Admission may start this before its access check settles; the caller
		// publishes the snapshot only after the check passes.
		deferSnapshotWrite: true,
		onWarning: (message, error) =>
			logger.warn(message, {
				error,
				contextType: params.contextType,
				projectId: params.projectId,
				cacheKey
			})
	});
	return { context: resolution.cache.context, publishSnapshot: resolution.publishSnapshot };
}

function freezeHistory(history: HistoryWithLineage[]): FrozenHistoryMessageV1[] {
	return history.map((message) => ({
		sourceMessageId: message.sourceMessageId,
		role: message.role,
		content: message.content,
		attachments: freezeChatAttachmentsForArtifact(message.attachments ?? []),
		toolCalls: (message.tool_calls ?? []).map((toolCall) => toJsonObject(toolCall)),
		toolCallId: message.tool_call_id ?? null
	}));
}

function readHistorySourceMessageId(message: FastChatHistoryMessage): string | null {
	const value = (message as FastChatHistoryMessage & { sourceMessageId?: unknown })
		.sourceMessageId;
	return typeof value === 'string' ? value : null;
}

function buildToolSurface(
	surfaceProfile: string,
	tools: ChatToolDefinition[]
): AgenticChatToolSurfaceV1 {
	return buildAgenticChatToolSurfaceV1({
		surfaceProfile,
		definitions: tools,
		registryVersion: getToolRegistry().version,
		discoveryPolicyVersion: getToolDiscoveryPolicyVersion()
	});
}

function toJsonObject(value: unknown): JsonObject {
	const serialized = JSON.stringify(value ?? {});
	const parsed = JSON.parse(serialized) as unknown;
	if (!isRecord(parsed)) throw protocolError('Trusted JSON object is invalid');
	return parsed as JsonObject;
}

function toJsonObjectArray(value: unknown): JsonObject[] {
	const serialized = JSON.stringify(value ?? []);
	const parsed = JSON.parse(serialized) as unknown;
	if (!Array.isArray(parsed) || parsed.some((entry) => !isRecord(entry))) {
		throw protocolError('Trusted JSON object array is invalid');
	}
	return parsed as JsonObject[];
}

function canonicalSha256(value: unknown): string {
	if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) {
		throw protocolError('Prepared prompt integrity digest is invalid');
	}
	return value;
}

function canonicalGeneratedUuid(value: string, label: string): string {
	if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
		throw protocolError(`Generated ${label} id is invalid`);
	}
	return value.toLowerCase();
}

function positiveInt(value: string | undefined, fallback: number, maximum: number): number {
	if (!value) return fallback;
	const parsed = Number.parseInt(value, 10);
	return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= maximum ? parsed : fallback;
}

function isRecord(value: unknown): value is Record<string, any> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalidCommand(message: string): AgenticChatWorkerPreparationError {
	return new AgenticChatWorkerPreparationError('invalid_command', message);
}

function accessDenied(message: string): AgenticChatWorkerPreparationError {
	return new AgenticChatWorkerPreparationError('access_denied', message);
}

function sessionConflict(message: string): AgenticChatWorkerPreparationError {
	return new AgenticChatWorkerPreparationError('session_conflict', message);
}

function databaseError(message: string): AgenticChatWorkerPreparationError {
	return new AgenticChatWorkerPreparationError('database_error', message);
}

function protocolError(message: string): AgenticChatWorkerPreparationError {
	return new AgenticChatWorkerPreparationError('protocol_error', message);
}
