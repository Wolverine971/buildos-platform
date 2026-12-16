// apps/web/src/routes/api/agent/v2/prewarm/+server.ts
// Prewarm is best-effort but can legitimately cross the app-wide 10 second
// function default while loading project context. Give it a dedicated Vercel
// function and keep an application deadline well inside this platform limit.
export const config = {
	maxDuration: 60,
	memory: 1024,
	split: true
};

import { DEFAULT_HISTORY_LOOKBACK_MESSAGES } from '$lib/services/agentic-chat-v2/history-composer';
import type { RequestHandler } from './$types';
import type {
	ChatContextType,
	ChatSession,
	Json,
	JsonObject,
	ProjectFocus
} from '@buildos/shared-types';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { ApiResponse } from '$lib/utils/api-response';
import { createLogger } from '$lib/utils/logger';
import {
	composeFastChatHistory,
	createFastChatSessionService,
	loadFastChatPromptContext,
	type FastAgentPrewarmRequest
} from '$lib/services/agentic-chat-v2';
import { getGatewaySurfaceForProfile } from '@buildos/agentic-chat-runtime/catalog';
import {
	applyEmailSurfaceMount,
	hasActiveEmailConnection
} from '$lib/services/agentic-chat-v2/email-surface-mount.server';
import {
	isProjectScopedContext,
	normalizeFastContextType,
	resolveEffectiveEntityId,
	resolveEffectiveProjectId
} from '$lib/services/agentic-chat-v2/scope';
import {
	buildLitePromptEnvelope,
	LITE_PROMPT_VARIANT
} from '$lib/services/agentic-chat-lite/prompt';
import {
	FASTCHAT_CONTEXT_CACHE_VERSION,
	buildFastChatContextCacheKey,
	withoutFastChatContextCache,
	type FastChatContextCache
} from '$lib/services/agentic-chat-v2/context-cache';
import {
	buildPreparedPromptKey,
	buildPreparedPromptResponse,
	buildPreparedPromptSurface,
	compactPreparedPromptContextPayload,
	getPreparedPromptTtlMs,
	isPreparedPromptPrewarmEnabled,
	resolveDefaultPreparedSurfaceProfile,
	resolvePreparedSurfaceProfiles,
	sha256Json,
	type PreparedPromptResponse,
	type PreparedPromptSurface
} from '$lib/services/agentic-chat-v2/prepared-prompt-cache';
import { writePreparedPromptContent } from '$lib/services/agentic-chat-v2/prepared-prompt-store.server';
import { buildLastTurnContinuityHint } from '$lib/services/agentic-chat-v2/last-turn-context';
import { loadSessionLastTurnContext } from '$lib/services/agentic-chat-v2/last-turn-context.server';
import { parseJsonRequest } from '$lib/utils/request-validation';
import { resolveFastChatScaffoldConfigFromEnv } from '$lib/services/agentic-chat-v2/scaffold-variant';
import { agenticChatProjectFocusSchema } from '$lib/services/agentic-chat-v2/stream-request';
import { resolveMaterializedFastChatContext } from '$lib/services/agentic-chat-v2/materialized-context-cache.server';
import {
	buildWorkerPromptScaffold,
	resolveWorkerPromptTools
} from '$lib/services/agentic-chat-v2/worker-prompt-surface';
import {
	applySavedTextSurfaceMount,
	shouldMountSavedTextTool
} from '$lib/services/agentic-chat-v2/saved-texts/saved-text-mount';
import {
	loadChatSavedTexts,
	scheduleMissingSavedTexts
} from '$lib/services/agentic-chat-v2/saved-texts/saved-text-store.server';
import { loadSavedTextContents } from '$lib/services/agentic-chat-v2/saved-texts/saved-text-preload.server';
import type { StoredChatMessage } from '$lib/services/agentic-chat-v2/session-service';
import { runAfterResponse } from '$lib/server/background';

const logger = createLogger('API:AgentPrewarmV2');
const FASTCHAT_SCAFFOLD = resolveFastChatScaffoldConfigFromEnv(process.env);
const PREWARM_BUDGET_EXCEEDED = Symbol('prewarm_budget_exceeded');
const PREWARM_RESPONSE_BUDGET_MS = Math.min(
	parsePositiveInt(process.env.FASTCHAT_PREWARM_RESPONSE_BUDGET_MS, 20_000),
	config.maxDuration * 1000 - 5_000
);
const fastAgentPrewarmRequestSchema = z
	.object({
		context_type: z.string().optional(),
		projectFocus: agenticChatProjectFocusSchema.nullable().optional(),
		entity_id: z.string().nullable().optional(),
		prepare_prompt: z.boolean().optional(),
		session_id: z.string().optional(),
		ensure_session: z.boolean().optional(),
		// Continuity is read server-side from the session (as admission does).
		// Tabs opened before that change still send a copy; accept and drop it.
		lastTurnContext: z
			.unknown()
			.optional()
			.transform(() => undefined)
	})
	.strict()
	.superRefine((value, context) => {
		const contextType = normalizeFastContextType(value.context_type);
		const entityId = value.entity_id?.trim();
		if (
			entityId &&
			(isProjectScopedContext(contextType) ||
				contextType === 'ontology' ||
				contextType === 'daily_brief') &&
			!z.string().uuid().safeParse(entityId).success
		) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['entity_id'],
				message: 'Project and focus entity identifiers must be UUIDs'
			});
		}
	});

const FASTCHAT_HISTORY_LOOKBACK_MESSAGES = parsePositiveInt(
	process.env.FASTCHAT_HISTORY_LOOKBACK_MESSAGES,
	DEFAULT_HISTORY_LOOKBACK_MESSAGES
);
const FASTCHAT_HISTORY_COMPRESSION_THRESHOLD_MESSAGES = parsePositiveInt(
	process.env.FASTCHAT_HISTORY_COMPRESSION_THRESHOLD_MESSAGES,
	8
);
const FASTCHAT_HISTORY_TAIL_MESSAGES = parsePositiveInt(
	process.env.FASTCHAT_HISTORY_TAIL_MESSAGES,
	4
);
const FASTCHAT_HISTORY_MAX_SUMMARY_CHARS = parsePositiveInt(
	process.env.FASTCHAT_HISTORY_MAX_SUMMARY_CHARS,
	420
);
const FASTCHAT_HISTORY_MAX_MESSAGE_CHARS = parsePositiveInt(
	process.env.FASTCHAT_HISTORY_MAX_MESSAGE_CHARS,
	1200
);

function parsePositiveInt(value: string | undefined, fallback: number): number {
	if (!value) return fallback;
	const parsed = Number.parseInt(value, 10);
	if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
	return parsed;
}

function trimOptionalString(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

async function runWithPrewarmResponseBudget<T>(
	operation: Promise<T>
): Promise<T | typeof PREWARM_BUDGET_EXCEEDED> {
	let timeoutId: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<typeof PREWARM_BUDGET_EXCEEDED>((resolve) => {
		timeoutId = setTimeout(() => resolve(PREWARM_BUDGET_EXCEEDED), PREWARM_RESPONSE_BUDGET_MS);
	});

	try {
		return await Promise.race([operation, timeout]);
	} finally {
		if (timeoutId) clearTimeout(timeoutId);
	}
}

async function checkProjectAccess(
	supabase: any,
	projectId: string,
	userId: string
): Promise<boolean> {
	const { data: actorId, error: actorError } = await supabase.rpc('ensure_actor_for_user', {
		p_user_id: userId
	});
	if (actorError || !actorId) {
		logger.warn('Actor resolution failed during v2 prewarm', { error: actorError, projectId });
		return false;
	}

	const { data, error } = await supabase.rpc('current_actor_has_project_member_access', {
		p_project_id: projectId,
		p_required_access: 'read'
	});
	if (error) {
		logger.warn('Project access check failed during v2 prewarm', { error, projectId });
		return false;
	}
	return Boolean(data);
}

async function checkDailyBriefAccess(
	supabase: any,
	briefId: string,
	userId: string
): Promise<boolean> {
	const { data, error } = await supabase
		.from('ontology_daily_briefs')
		.select('id')
		.eq('id', briefId)
		.eq('user_id', userId)
		.maybeSingle();
	if (error) {
		logger.warn('Daily brief access check failed during v2 prewarm', {
			error,
			briefId,
			userId
		});
		return false;
	}
	return Boolean(data?.id);
}

function sessionForBrowser(session: ChatSession | null): ChatSession | null {
	return session
		? { ...session, agent_metadata: withoutFastChatContextCache(session.agent_metadata) }
		: null;
}

async function buildPreparedPrompt(params: {
	sourceSupabase: any;
	storeSupabase: any;
	session: ChatSession | null;
	userId: string;
	contextType: ChatContextType;
	entityId?: string | null;
	projectFocus?: ProjectFocus | null;
	cacheKey: string;
	prewarmedContext: FastChatContextCache;
	contextInvalidationToken?: string | null;
	emailToolsMounted: boolean;
}): Promise<PreparedPromptResponse | null> {
	const rowId = randomUUID();
	const { key, nonceSha256 } = buildPreparedPromptKey(rowId);
	const createdAt = new Date();
	const expiresAt = new Date(createdAt.getTime() + getPreparedPromptTtlMs()).toISOString();
	// Captured BEFORE the history query below: the history-currency guards
	// compare persisted message timestamps against this cutoff, and the row's
	// own created_at lands after surface assembly — late enough to hide a
	// message that arrived while this prompt was being built.
	const historyCutoffAt = createdAt.toISOString();
	const sessionService = createFastChatSessionService(params.sourceSupabase, {
		endpoint: '/api/agent/v2/prewarm',
		httpMethod: 'POST'
	});
	// Same source as worker admission's window path, read beside the history
	// so a prepared hit and a miss carry the same continuity hint.
	const lastTurnContextRead = params.session?.id
		? loadSessionLastTurnContext({
				client: params.storeSupabase,
				userId: params.userId,
				sessionId: params.session.id
			})
		: Promise.resolve(null);
	// Tasker 178: the same one read admission makes, beside the history read. It gives
	// the history cards and the read tool mount, so a prepared prompt carries the same
	// card and tool list a live turn would build. Never throws.
	const savedTextsRead = params.session?.id
		? loadChatSavedTexts(params.storeSupabase, params.session.id, params.userId)
		: Promise.resolve([]);
	// No loaded-skills ledger rides on the history: the worker prompt dropped it
	// (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F69), so a prepared hit and a miss
	// see the same history.
	let storedMessages: StoredChatMessage[] = [];
	// Message ids let the composer match saved texts, as admission's window does.
	const history = params.session?.id
		? await sessionService.loadRecentMessages(
				params.session.id,
				FASTCHAT_HISTORY_LOOKBACK_MESSAGES,
				{
					keepMessageIds: true,
					onStoredMessages: (messages) => {
						storedMessages = messages;
					}
				}
			)
		: [];
	const savedTexts = await savedTextsRead;
	// Self-heal, as admission does, on rows already in hand: a turn that adopts this ready-made
	// prompt loads no window, so prewarm is where a missed save or a stale label is caught.
	// After the response, never awaited; the session was read with this user's own client.
	if (params.session?.id) {
		scheduleMissingSavedTexts({
			adminClient: params.storeSupabase,
			userId: params.userId,
			messages: storedMessages,
			savedTexts,
			schedule: runAfterResponse
		});
	}
	// The no-wait step, read as admission reads it: small saved texts out of view ride whole.
	const savedTextContents =
		params.session?.id && savedTexts.length > 0
			? await loadSavedTextContents({
					client: params.storeSupabase,
					sessionId: params.session.id,
					userId: params.userId,
					savedTexts,
					windowMessages: history
				})
			: null;
	const conversationSummary =
		typeof params.session?.summary === 'string' ? params.session.summary : null;
	const historyComposition = composeFastChatHistory({
		history,
		continuityHint: buildLastTurnContinuityHint(await lastTurnContextRead),
		sessionSummary: conversationSummary,
		settings: {
			compressionThresholdMessages: FASTCHAT_HISTORY_COMPRESSION_THRESHOLD_MESSAGES,
			tailMessagesWhenCompressed: FASTCHAT_HISTORY_TAIL_MESSAGES,
			maxSummaryChars: FASTCHAT_HISTORY_MAX_SUMMARY_CHARS,
			maxMessageChars: FASTCHAT_HISTORY_MAX_MESSAGE_CHARS
		},
		...(savedTexts.length > 0 ? { savedTexts } : {}),
		...(savedTextContents && savedTextContents.size > 0 ? { savedTextContents } : {})
	});
	// The stored prepared history never carries message ids: admission nulls them on a hit
	// anyway, and the row keeps the shape it had before saved texts.
	const historyForModel = historyComposition.historyForModel.map(
		({ sourceMessageId: _sourceMessageId, ...message }) => message
	);
	const savedTextToolMounted = shouldMountSavedTextTool(savedTexts.length);

	const preparedContextPayload = {
		...compactPreparedPromptContextPayload(params.prewarmedContext.context),
		// Workspace chat leaves this chat out of its "recent conversations" (tasker/146).
		currentSessionId: params.session?.id ?? null
	};
	const promptContext = {
		...preparedContextPayload,
		conversationSummary
	};
	const defaultSurfaceProfile = resolveDefaultPreparedSurfaceProfile(params.contextType);
	// One prepared surface per profile since one-engine stage S8: every turn
	// executes on the worker, so only the worker scaffold is worth preparing.
	const preparedSurfaces: Record<string, PreparedPromptSurface> = {};
	const workerScaffold = buildWorkerPromptScaffold(FASTCHAT_SCAFFOLD.prompt);
	for (const surfaceProfile of resolvePreparedSurfaceProfiles(params.contextType)) {
		// Same mounts, same order as worker admission, so the tool lists match.
		const selectedTools = applySavedTextSurfaceMount(
			applyEmailSurfaceMount(
				getGatewaySurfaceForProfile(surfaceProfile, {
					leanDiscovery: FASTCHAT_SCAFFOLD.routing.leanDiscovery,
					// The same flag live turns read, so a prepared prompt matches the turn.
					reachTools: FASTCHAT_SCAFFOLD.routing.reachTools,
					artifactTools: FASTCHAT_SCAFFOLD.routing.artifactTools
				}),
				params.emailToolsMounted
			),
			savedTextToolMounted
		);
		const workerToolResolution = resolveWorkerPromptTools(selectedTools);
		if (workerToolResolution.unavailableToolNames.length > 0) {
			logger.warn('Skipping unavailable worker prepared-prompt surface', {
				contextType: params.contextType,
				surfaceProfile,
				unavailableToolNames: workerToolResolution.unavailableToolNames
			});
			continue;
		}
		const envelope = buildLitePromptEnvelope({
			...promptContext,
			tools: workerToolResolution.tools,
			projectCreateWorkflow: 'reviewed_shell',
			productSurface: '/api/agent/v2/turns',
			conversationPosition: `worker prepared prompt ${rowId}`,
			domainSensingResult: null,
			scaffold: workerScaffold
		});
		const surface = buildPreparedPromptSurface({
			surfaceProfile,
			contextType: params.contextType,
			contextPayload: preparedContextPayload,
			conversationSummary,
			tools: workerToolResolution.tools,
			envelope,
			scaffold: workerScaffold,
			createdAt: createdAt.toISOString()
		});
		preparedSurfaces[surface.surface_profile] = surface;
	}

	const { error } = await writePreparedPromptContent({
		supabase: params.storeSupabase,
		userId: params.userId,
		row: {
			id: rowId,
			user_id: params.userId,
			session_id: params.session?.id ?? null,
			context_type: params.contextType,
			entity_id: params.prewarmedContext.context.entityId ?? params.entityId ?? null,
			project_id:
				params.prewarmedContext.context.projectId ??
				resolveEffectiveProjectId({
					contextType: params.contextType,
					entityId: params.entityId,
					projectFocus: params.projectFocus
				}),
			project_focus: (params.projectFocus ?? null) as unknown as Json,
			cache_key: params.cacheKey,
			nonce_sha256: nonceSha256,
			prompt_variant: LITE_PROMPT_VARIANT,
			context_cache_version: FASTCHAT_CONTEXT_CACHE_VERSION,
			context_payload: preparedContextPayload as JsonObject,
			conversation_summary: conversationSummary,
			history_for_model: historyForModel as unknown as Json[],
			history_strategy: historyComposition.strategy,
			history_compressed: historyComposition.compressed,
			raw_history_count: historyComposition.rawHistoryCount,
			history_for_model_count: historyForModel.length,
			prepared_surfaces: preparedSurfaces as unknown as JsonObject,
			default_surface_profile: defaultSurfaceProfile,
			context_payload_sha256: sha256Json(preparedContextPayload),
			context_invalidation_token: params.contextInvalidationToken ?? null,
			history_cutoff_at: historyCutoffAt,
			expires_at: expiresAt
		}
	});

	if (error) {
		logger.warn('Failed to insert prepared prompt during v2 prewarm', {
			error,
			sessionId: params.session?.id,
			contextType: params.contextType
		});
		return null;
	}

	return buildPreparedPromptResponse({
		rowId,
		key,
		expiresAt,
		cacheKey: params.cacheKey,
		promptVariant: LITE_PROMPT_VARIANT,
		defaultSurfaceProfile,
		preparedSurfaces
	});
}

const handlePrewarmRequest: RequestHandler = async ({
	request,
	locals: { supabase, safeGetSession }
}) => {
	const { user } = await safeGetSession();
	if (!user?.id) {
		return ApiResponse.unauthorized();
	}

	const parsed = await parseJsonRequest(request, fastAgentPrewarmRequestSchema);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data as FastAgentPrewarmRequest;

	const contextType = normalizeFastContextType(body.context_type);
	const projectFocus = body.projectFocus ?? null;
	const entityId = resolveEffectiveEntityId({
		contextType,
		entityId: body.entity_id,
		projectFocus
	});
	const projectId = resolveEffectiveProjectId({ contextType, entityId, projectFocus });
	const shouldPreparePrompt = isPreparedPromptPrewarmEnabled() && body.prepare_prompt !== false;
	const serverStore = createAdminSupabaseClient();
	const preparedPromptStore = shouldPreparePrompt ? serverStore : null;
	const requiresEntityId = isProjectScopedContext(contextType) || contextType === 'daily_brief';
	if (requiresEntityId && !entityId) {
		return ApiResponse.success({ warmed: false, reason: 'missing_entity' });
	}

	if (projectId) {
		const allowed = await checkProjectAccess(supabase, projectId, user.id);
		if (!allowed) {
			return ApiResponse.success({ warmed: false, reason: 'project_not_accessible' });
		}
	}

	if (contextType === 'daily_brief' && entityId) {
		const allowed = await checkDailyBriefAccess(supabase, entityId, user.id);
		if (!allowed) {
			return ApiResponse.success({ warmed: false, reason: 'brief_not_accessible' });
		}
	}

	const sessionId = trimOptionalString(body.session_id);
	const ensureSession = body.ensure_session === true;
	let session: ChatSession | null = null;
	if (sessionId || ensureSession) {
		if (sessionId) {
			const { data, error } = await supabase
				.from('chat_sessions')
				.select('*')
				.eq('id', sessionId)
				.eq('user_id', user.id)
				.maybeSingle();
			if (error) {
				logger.warn('Session lookup failed during prewarm', { error, sessionId });
				return ApiResponse.success({ warmed: false, reason: 'session_unavailable' });
			}
			if (!data && !ensureSession) {
				return ApiResponse.success({ warmed: false, reason: 'session_not_found' });
			}
			session = data;
		}

		// Existing sessions are read once and never written by speculative warming.
		// Keep explicit session creation for older bootstrap callers.
		if (!session && ensureSession) {
			const sessionService = createFastChatSessionService(supabase, {
				endpoint: '/api/agent/v2/prewarm',
				httpMethod: 'POST'
			});
			const resolved = await sessionService.resolveSession({
				sessionId,
				userId: user.id,
				contextType,
				entityId: entityId ?? undefined,
				projectFocus
			});
			session = resolved.session;
		}
		if (
			session &&
			(session.context_type !== contextType ||
				(session.entity_id ?? null) !== (entityId ?? null))
		) {
			// The chat moved scope elsewhere (e.g. another device created a
			// project from it). Hand back the stored row so the browser adopts
			// its scope; warming the stale scope would only build a prompt the
			// next send can't use.
			return ApiResponse.success({
				warmed: false,
				reason: 'session_scope_mismatch',
				session: sessionForBrowser(session)
			});
		}
	}

	const cacheKey = buildFastChatContextCacheKey({
		contextType,
		entityId,
		projectFocus
	});
	const cachedContext = (session?.agent_metadata as Record<string, unknown> | null | undefined)
		?.fastchat_context_cache as FastChatContextCache | undefined;
	const contextResolution = await resolveMaterializedFastChatContext({
		sourceSupabase: supabase,
		storeSupabase: serverStore,
		userId: user.id,
		contextType,
		entityId,
		projectId,
		projectFocus,
		cacheKey,
		sessionCache: cachedContext,
		loadFresh: () =>
			loadFastChatPromptContext({
				supabase,
				userId: user.id,
				contextType,
				entityId,
				projectFocus,
				// Same as turn preparation: the Workspace id rides project contexts too.
				includeWorkspace: true,
				onError: ({ stage, error, metadata }) =>
					logger.warn('Chat context load stage failed', {
						stage,
						error,
						...metadata,
						contextType
					})
			}),
		onWarning: (message, error) =>
			logger.warn(message, { error, contextType, projectId, cacheKey })
	});
	const prewarmedContext = contextResolution.cache;

	// Prepared prompts are a latency optimization — any failure here must
	// degrade to a normal prewarm response, never fail the request. They are
	// session-bound: admission never consumes a session-less row, so none is built.
	let preparedPrompt = null;
	if (shouldPreparePrompt && preparedPromptStore && session) {
		try {
			preparedPrompt = await buildPreparedPrompt({
				sourceSupabase: supabase,
				storeSupabase: preparedPromptStore,
				session,
				userId: user.id,
				contextType,
				entityId,
				projectFocus,
				cacheKey,
				prewarmedContext,
				contextInvalidationToken: contextResolution.invalidationToken,
				// Must match what worker admission decides, or every prepared
				// prompt for a Gmail-connected user misses on a tool-list diff.
				emailToolsMounted: await hasActiveEmailConnection({
					supabase: serverStore,
					userId: user.id
				})
			});
		} catch (error) {
			logger.warn('Prepared prompt build failed during v2 prewarm; continuing without it', {
				error,
				sessionId: session?.id,
				contextType
			});
		}
	}

	return ApiResponse.success({
		warmed: true,
		cache_source: contextResolution.cacheSource,
		// The browser needs the session only to reconcile a changed scope (above)
		// or adopt an explicitly bootstrapped session. Avoid rehydrating stale focus.
		session: ensureSession ? sessionForBrowser(session) : null,
		prewarmed_context: {
			version: prewarmedContext.version,
			key: prewarmedContext.key,
			created_at: prewarmedContext.created_at
		},
		prepared_prompts_enabled: isPreparedPromptPrewarmEnabled(),
		prepared_prompt: preparedPrompt
	});
};

export const POST: RequestHandler = async (event) => {
	const result = await runWithPrewarmResponseBudget(Promise.resolve(handlePrewarmRequest(event)));
	if (result !== PREWARM_BUDGET_EXCEEDED) return result;

	logger.warn(
		'V2 prewarm exceeded its response budget; returning the normal cold-path fallback',
		{
			budgetMs: PREWARM_RESPONSE_BUDGET_MS
		}
	);
	return ApiResponse.success({
		warmed: false,
		reason: 'time_budget_exceeded'
	});
};
