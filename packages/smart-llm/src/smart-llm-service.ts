// packages/smart-llm/src/smart-llm-service.ts

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@buildos/shared-types';
import type {
	ErrorLogger,
	JSONProfile,
	JSONRequestOptions,
	JSONUsageEvent,
	OpenRouterResponse,
	TextGenerationOptions,
	TextGenerationResult,
	TextGenerationUsage,
	TextProfile,
	TranscriptionOptions,
	TranscriptionResult
} from './types';
import {
	TEXT_MODELS,
	EMPTY_CONTENT_RETRY_INSTRUCTION,
	EMPTY_CONTENT_RETRY_MIN_TOKENS,
	EMPTY_CONTENT_RETRY_BUFFER_TOKENS,
	EMPTY_CONTENT_RETRY_MAX_TOKENS,
	TRUNCATED_CONTENT_RETRY_MAX_TOKENS,
	JSON_PROFILE_MODELS,
	KIMI_CODING_MODEL,
	KIMI_EXPERIMENT_MODEL,
	KIMI_K3_MODEL,
	LAST_RESORT_MODEL,
	QWEN_37_PLUS_EXPERIMENT_MODEL,
	QWEN_38_27B_FREE_MODEL,
	resolveModelPricingProfile
} from './model-config';
import {
	LLMRequestCancelledError,
	LLMRequestTimeoutError,
	OpenRouterEmptyContentError,
	buildOpenRouterEmptyContentError,
	buildOpenRouterTruncatedContentError,
	OpenRouterTruncatedContentError,
	hasOpenRouterGenerationId,
	isOpenRouterDefinitivePreGenerationRejection,
	isOpenRouterModelAvailabilityError,
	safeLlmErrorDiagnostic,
	safeLlmErrorForLogging,
	safeLlmErrorMessage,
	shouldFailoverToNextOpenRouterModel
} from './errors';
import {
	constrainFreeModelRoute,
	ensureMinimumTextModels,
	ensureToolCompatibleModels,
	estimateResponseLength,
	pickEmergencyTextModel,
	selectJSONModels,
	selectTextModels,
	supportsJsonMode
} from './model-selection';
import { OpenRouterClient } from './openrouter-client';
import {
	SmartLlmIncidentRecorder,
	smartLlmIncidentsDisabled,
	type IncidentWriteClient,
	type SmartLlmIncidentContext
} from './llm-call-incidents';
import {
	buildOpenRouterChatCompletionBody,
	OPENROUTER_NO_DATA_COLLECTION_PROVIDER,
	type OpenRouterPrivacyMode
} from './openrouter-request';
import {
	cleanJSONResponse,
	createThinkingTokenState,
	flushThinkingTokens,
	enhanceSystemPromptForJSON,
	extractTextFromChoice,
	normalizeStreamingContent,
	repairTruncatedJSONResponse,
	unrepeatedJSONResponse
} from './response-parsing';
import { planJSONRequestSpend } from './spend-guard';
import { ToolCallAssembler, resolveToolCallAssemblerProfile } from './tool-call-assembler';
import {
	coerceAudioInput,
	encodeAudioToBase64,
	getAudioFormatForInput,
	isRetryableTranscriptionError,
	sleep
} from './transcription-utils';
import { LLMUsageLogger, type UsageLogger, type UsageLogParams } from './usage-logger';

export type {
	AudioInput,
	ErrorLogger,
	JSONProfile,
	ModelProfile,
	JSONRequestOptions,
	JSONSpendReservationEvent,
	JSONUsageEvent,
	TextGenerationOptions,
	TextGenerationUsage,
	TextGenerationResult,
	TextProfile,
	TranscriptionProvider,
	TranscriptionOptions,
	TranscriptionResult
} from './types';

export type SmartLLMConfig = {
	apiKey: string;
	httpReferer?: string;
	appName?: string;
	supabase?: SupabaseClient<Database>;
	errorLogger?: ErrorLogger;
	usageLogger?: UsageLogger;
	fetch?: typeof fetch;
	enforceUserId?: boolean;
	openrouter?: {
		timeoutMs?: number;
		transforms?: string[];
		middleOutEnabled?: boolean;
		middleOutMinChars?: number;
		/**
		 * Evaluation-only escape hatch for anonymized fixtures whose frozen model pin has no ZDR
		 * endpoint. Production callers must leave this false so requests retain `zdr: true`.
		 * Maps to the builder's `privacy: 'evaluation_only_non_zdr'`.
		 */
		evaluationOnlyAllowNonZdr?: boolean;
	};
	/**
	 * Record calls that time out, fail, or come back empty in `llm_call_incidents`.
	 * Off unless set, and `supabase` must be a service-role client (the table has
	 * no user grants); the worker turns it on. `drain` leaves a timed-out request
	 * running up to 2 minutes to record how it ended: long-lived processes only.
	 * SMART_LLM_INCIDENTS=off turns capture off for the process.
	 */
	incidents?: false | { drain?: boolean };
};

// Every model call goes through OpenRouter under the private provider policy.
// The direct Moonshot route was removed in tasker 103 (it bypassed ZDR).
type ProviderRoute = {
	provider: 'openrouter';
	requestModel: string;
	apiUrl: string;
};

const DEFAULT_HTTP_REFERER = 'https://build-os.com';
const DEFAULT_APP_NAME = 'BuildOS Smart LLM';
const MOONSHOT_REASONING_CONTENT_FALLBACK = '[reasoning omitted]';
const OPENROUTER_TOOL_STREAM_REASONING = { effort: 'low', exclude: false } as const;
const OPENROUTER_TRANSCRIPTION_API_URL = 'https://openrouter.ai/api/v1/audio/transcriptions';
/** Don't start a transcription attempt with less time than this left on the deadline. */
const MIN_TRANSCRIPTION_ATTEMPT_MS = 3_000;
const MAX_TRANSCRIPTION_VOCABULARY_CHARS = 400;
const MAX_TRANSCRIPTION_CONTEXT_CHARS = 500;

/**
 * Prompt for the transcription model: expected names/terms plus the words
 * spoken just before this audio. Both steer spelling and keep a long
 * dictation, transcribed in segments, reading as one piece.
 */
export function buildTranscriptionPrompt(vocabularyTerms?: string, context?: string): string {
	const terms = vocabularyTerms
		?.replace(/\s+/g, ' ')
		.trim()
		.slice(0, MAX_TRANSCRIPTION_VOCABULARY_CHARS);
	const previous = context?.replace(/\s+/g, ' ').trim().slice(-MAX_TRANSCRIPTION_CONTEXT_CHARS);
	const parts: string[] = [];
	if (terms) parts.push(`Names and terms that may appear: ${terms}.`);
	if (previous) parts.push(previous);
	return parts.join('\n\n');
}
const CANONICAL_MODEL_ALIASES: Record<string, string> = {
	'kimi-k2.7-code': KIMI_CODING_MODEL,
	'kimi-k2-7-code': KIMI_CODING_MODEL,
	'moonshotai/kimi-k2.7-code-20260612': KIMI_CODING_MODEL,
	'kimi-k2.6': KIMI_EXPERIMENT_MODEL,
	'kimi-k2-6': KIMI_EXPERIMENT_MODEL,
	'kimi-k3': KIMI_K3_MODEL,
	'qwen/qwen3.7-plus-20260602': QWEN_37_PLUS_EXPERIMENT_MODEL
};

// ============================================
// MAIN SERVICE CLASS
// ============================================

export class SmartLLMService {
	private apiKey: string;
	private apiUrl = 'https://openrouter.ai/api/v1/chat/completions';
	private costTracking = new Map<string, number>();
	private performanceMetrics = new Map<string, number[]>();
	private errorLogger?: ErrorLogger;
	private openRouterClient: OpenRouterClient;
	private usageLogger: UsageLogger;
	private fetchImpl: typeof fetch;
	private enforceUserId: boolean;
	private middleOutEnabled: boolean;
	private middleOutMinChars: number;
	private baseTransforms: string[];
	private defaultTimeoutMs?: number;
	private openRouterPrivacy: OpenRouterPrivacyMode;
	private incidentRecorder: SmartLlmIncidentRecorder | null;

	// Optional: For logging and metrics
	private supabase?: SupabaseClient<Database>;

	// Configuration
	private httpReferer: string;
	private appName: string;

	constructor(config: SmartLLMConfig) {
		this.httpReferer = config.httpReferer || DEFAULT_HTTP_REFERER;
		this.appName = config.appName || DEFAULT_APP_NAME;
		this.supabase = config.supabase;
		this.errorLogger = config.errorLogger;
		this.apiKey = config.apiKey;
		if (!this.apiKey) {
			throw new Error('Missing apiKey for SmartLLMService');
		}
		this.fetchImpl = config.fetch ?? globalThis.fetch;
		this.enforceUserId = config.enforceUserId ?? false;
		this.middleOutEnabled = config.openrouter?.middleOutEnabled ?? true;
		this.middleOutMinChars = config.openrouter?.middleOutMinChars ?? 60000;
		this.baseTransforms = config.openrouter?.transforms ?? [];
		this.defaultTimeoutMs = config.openrouter?.timeoutMs;
		this.openRouterPrivacy = config.openrouter?.evaluationOnlyAllowNonZdr
			? 'evaluation_only_non_zdr'
			: 'zdr';

		this.openRouterClient = new OpenRouterClient({
			apiKey: this.apiKey,
			apiUrl: this.apiUrl,
			httpReferer: this.httpReferer,
			appName: this.appName,
			fetchImpl: this.fetchImpl
		});

		this.incidentRecorder =
			!config.incidents || !this.supabase || smartLlmIncidentsDisabled()
				? null
				: new SmartLlmIncidentRecorder({
						// The table is not in the generated database types yet.
						client: this.supabase as unknown as IncidentWriteClient,
						drain: config.incidents?.drain === true
					});

		this.usageLogger =
			config.usageLogger ||
			new LLMUsageLogger({
				supabase: this.supabase,
				errorLogger: this.errorLogger
			});
	}

	protected logUsageToDatabase(params: UsageLogParams): Promise<void> {
		return this.usageLogger.logUsageToDatabase(params);
	}

	protected hasUsageLoggingBackend(): boolean {
		return Boolean(this.supabase);
	}

	private async yieldToEventLoop(): Promise<void> {
		const setImmediateFn =
			typeof (globalThis as typeof globalThis & { setImmediate?: unknown }).setImmediate ===
			'function'
				? (globalThis as typeof globalThis & { setImmediate: (cb: () => void) => void })
						.setImmediate
				: null;
		if (setImmediateFn) {
			await new Promise<void>((resolve) => setImmediateFn(resolve));
			return;
		}
		await new Promise<void>((resolve) => setTimeout(resolve, 0));
	}

	private requireUserId(userId: string | undefined, operation: string): void {
		if (!this.enforceUserId) return;
		if (userId && userId.trim().length > 0) return;
		throw new Error(`SmartLLMService requires userId for ${operation}`);
	}

	private getContentLength(content: unknown): number {
		if (typeof content === 'string') {
			return content.length;
		}
		if (Array.isArray(content)) {
			let total = 0;
			for (const part of content) {
				total += this.getContentLength(part);
			}
			return total;
		}
		if (!content || typeof content !== 'object') {
			return 0;
		}
		const value = content as {
			type?: string;
			text?: string | { value?: string };
			value?: string;
			content?: string;
		};
		if (typeof value.text === 'string') return value.text.length;
		if (value.text && typeof value.text.value === 'string') return value.text.value.length;
		if (typeof value.value === 'string') return value.value.length;
		if (typeof value.content === 'string') return value.content.length;
		return 0;
	}

	private resolveTransforms(messages: Array<{ content: unknown }>): string[] | undefined {
		const transforms = [...this.baseTransforms];
		if (this.middleOutEnabled) {
			const totalLength = messages.reduce(
				(sum, message) => sum + this.getContentLength(message.content),
				0
			);
			if (totalLength >= this.middleOutMinChars) {
				if (!transforms.includes('middle-out')) {
					transforms.push('middle-out');
				}
			}
		}
		return transforms.length > 0 ? transforms : undefined;
	}

	private canonicalizeModelId(model: string): string {
		const normalized = model.trim().toLowerCase();
		return CANONICAL_MODEL_ALIASES[normalized] ?? model;
	}

	private isKimiModel(model: string | undefined): boolean {
		if (!model) return false;
		const normalized = model.trim().toLowerCase();
		return normalized.startsWith('moonshotai/kimi') || normalized.startsWith('kimi-k');
	}

	private resolveProviderRoute(model: string): ProviderRoute {
		return {
			provider: 'openrouter',
			requestModel: model,
			apiUrl: this.apiUrl
		};
	}

	private buildProviderHeaders(): Record<string, string> {
		return {
			Authorization: `Bearer ${this.apiKey}`,
			'Content-Type': 'application/json',
			'HTTP-Referer': this.httpReferer,
			'X-Title': this.appName
		};
	}

	private ensureMoonshotReasoningContent(messages: any[]): any[] {
		let mutated = false;
		const updated = messages.map((message) => {
			if (!message || typeof message !== 'object') {
				return message;
			}

			const role = (message as { role?: unknown }).role;
			if (role !== 'assistant') {
				return message;
			}

			let next = message;
			let localMutated = false;
			const hasToolCalls =
				Array.isArray((next as { tool_calls?: unknown[] }).tool_calls) &&
				(next as { tool_calls: unknown[] }).tool_calls.length > 0;
			if (hasToolCalls) {
				const currentReasoningContent = (next as { reasoning_content?: unknown })
					.reasoning_content;
				const resolvedReasoningContent =
					this.resolveReasoningContentForMoonshotToolMessage(currentReasoningContent);
				if (resolvedReasoningContent !== currentReasoningContent) {
					next = {
						...next,
						reasoning_content: resolvedReasoningContent
					};
					localMutated = true;
				}
			}

			if (localMutated) {
				mutated = true;
			}
			return next;
		});

		return mutated ? updated : messages;
	}

	private resolveReasoningContentForMoonshotToolMessage(reasoningContent: unknown): string {
		if (typeof reasoningContent === 'string' && reasoningContent.trim().length > 0) {
			return reasoningContent;
		}
		return MOONSHOT_REASONING_CONTENT_FALLBACK;
	}

	private async callChatCompletions(params: {
		model: string;
		models?: string[];
		messages: Array<{ role: string; content: string }>;
		temperature?: number;
		max_tokens?: number;
		timeoutMs?: number;
		signal?: AbortSignal;
		response_format?: { type: string };
		reasoning?: unknown;
		stream?: boolean;
		transforms?: string[];
		providerMaxPrice?: { prompt: number; completion: number; request: 0 };
		providerRouting?: JSONRequestOptions['providerRouting'];
		/** Who and what the call is for, so a failure can be recorded as an incident. */
		incident?: Omit<SmartLlmIncidentContext, 'modelRequested' | 'modelsRouted'>;
	}): Promise<{
		response: OpenRouterResponse;
		route: ProviderRoute;
	}> {
		const route = this.resolveProviderRoute(params.model);
		const temperature = params.temperature ?? 0.7;

		// OpenRouter's top-level `provider` object supports order, only, ignore,
		// allow_fallbacks, require_parameters, sort, data_collection, and max_price
		// (openrouter.ai/docs/features/provider-routing). A stale comment lower in
		// this file claimed otherwise for months and was deleted 2026-08-27; the
		// service's own ZDR guarantee below is proof it works, since that is
		// `data_collection: 'deny'` riding this exact field.
		//
		// Prefix caches are per-provider: the same model served by two upstreams
		// keeps two separate caches. Callers running multi-pass loops should pin
		// `order` + `allow_fallbacks: false` for the life of a turn so passes 2..N
		// land on the provider that already holds the prefix.
		//
		// Callers may steer among providers; the request builder writes the
		// privacy policy last, so no caller key can relax it.
		const provider = {
			...((params.providerRouting ?? {}) as Record<string, unknown>),
			...(params.providerMaxPrice ? { max_price: params.providerMaxPrice } : {})
		};

		const response = await this.openRouterClient.callOpenRouter({
			model: route.requestModel,
			models: params.models,
			messages: params.messages,
			temperature,
			max_tokens: params.max_tokens,
			timeoutMs: params.timeoutMs,
			signal: params.signal,
			response_format: params.response_format,
			reasoning: params.reasoning,
			stream: params.stream,
			transforms: params.transforms,
			provider,
			privacy: this.openRouterPrivacy,
			observe:
				this.incidentRecorder && params.incident
					? this.incidentRecorder.observerFor({
							...params.incident,
							modelRequested: route.requestModel,
							modelsRouted: params.models
						})
					: undefined
		});
		response.model = response.model ? this.canonicalizeModelId(response.model) : params.model;
		return { response, route };
	}

	private incidentContext(
		options: Pick<
			JSONRequestOptions,
			'operationType' | 'userId' | 'projectId' | 'chatSessionId' | 'turnRunId'
		>,
		role: SmartLlmIncidentContext['role'],
		attempt: number
	): Omit<SmartLlmIncidentContext, 'modelRequested' | 'modelsRouted'> {
		return {
			operationType: options.operationType || 'other',
			userId: options.userId ?? null,
			projectId: options.projectId ?? null,
			chatSessionId: options.chatSessionId ?? null,
			turnRunId: options.turnRunId ?? null,
			role,
			attempt
		};
	}

	private isLikelyTruncatedJSONError(error: unknown, cleaned: string): boolean {
		if (!(error instanceof SyntaxError)) return false;

		const normalizedMessage = error.message.toLowerCase();
		if (
			normalizedMessage.includes('unterminated string') ||
			normalizedMessage.includes('unexpected end of json input') ||
			normalizedMessage.includes('unexpected end of data')
		) {
			return true;
		}

		const positionMatch = normalizedMessage.match(/position (\d+)/);
		if (!positionMatch?.[1]) return false;
		const position = Number.parseInt(positionMatch[1], 10);
		if (!Number.isFinite(position)) return false;

		return cleaned.length - position <= 8;
	}

	private parseCleanedJSON<T = unknown>(options: {
		cleaned: string;
		allowTruncatedJsonRecovery: boolean;
	}): { value: T; cleaned: string; repaired: boolean } {
		const { cleaned, allowTruncatedJsonRecovery } = options;

		try {
			return {
				value: JSON.parse(cleaned) as T,
				cleaned,
				repaired: false
			};
		} catch (error) {
			if (allowTruncatedJsonRecovery && this.isLikelyTruncatedJSONError(error, cleaned)) {
				const repaired = repairTruncatedJSONResponse(cleaned);
				if (repaired) {
					try {
						return {
							value: JSON.parse(repaired) as T,
							cleaned: repaired,
							repaired: true
						};
					} catch {
						// Fall through to throw the original parse error.
					}
				}
			}
			// The whole answer written twice, both copies saying the same thing: read one.
			const once = unrepeatedJSONResponse(cleaned);
			if (once) {
				console.warn('Read one copy of a JSON response that was written more than once');
				return { value: JSON.parse(once) as T, cleaned: once, repaired: false };
			}
			throw error;
		}
	}

	// ============================================
	// JSON RESPONSE METHOD
	// ============================================

	async getJSONResponse<T = any>(options: JSONRequestOptions): Promise<T> {
		this.requireUserId(options.userId, 'getJSONResponse');
		const requestStartedAt = new Date();
		const startTime = performance.now();
		const profile = options.profile || 'balanced';

		// Select models based on explicit request first, then profile and requirements.
		const requestedModels = [
			options.model,
			...(Array.isArray(options.models) ? options.models : [])
		]
			.map((model) => model?.trim())
			.filter((model): model is string => Boolean(model));
		// The caller's profile is authoritative: no prompt keyword scan may upgrade it.
		const profileModels = selectJSONModels(profile, undefined, options.requirements);
		let preferredModels = constrainFreeModelRoute(
			requestedModels.length > 0
				? Array.from(new Set([...requestedModels, ...profileModels]))
				: profileModels
		);

		// Add JSON-specific instructions to system prompt
		const enhancedSystemPrompt = enhanceSystemPromptForJSON(options.systemPrompt);
		const messages = [
			{ role: 'system', content: enhancedSystemPrompt },
			{ role: 'user', content: options.userPrompt }
		];
		const transforms = this.resolveTransforms(messages);
		const spendPlan = options.spendLimit
			? planJSONRequestSpend({
					models: preferredModels,
					systemPrompt: enhancedSystemPrompt,
					userPrompt: options.userPrompt,
					requestedMaxTokens: options.maxTokens ?? 8192,
					maxCostUsd: options.spendLimit.maxCostUsd,
					minOutputTokens: options.spendLimit.minOutputTokens,
					safetyMultiplier: options.spendLimit.safetyMultiplier
				})
			: null;
		if (spendPlan) {
			// A budgeted request is one reserved attempt. Fallbacks and repair
			// retries would be separate paid calls without separate reservations.
			preferredModels = [spendPlan.model];
			const spendRoute = this.resolveProviderRoute(spendPlan.model);
			await options.onSpendReservation?.({
				model: spendPlan.model,
				provider: spendRoute.provider,
				maxTokens: spendPlan.maxTokens,
				estimatedInputTokens: spendPlan.estimatedInputTokens,
				reservedCostUsd: spendPlan.reservedCostUsd,
				providerMaxPrice: spendPlan.providerMaxPrice
			});
		}

		let lastError: Error | null = null;
		let retryCount = 0;
		const maxRetries = options.validation?.maxRetries ?? 2;
		const allowTruncatedJsonRecovery = options.validation?.allowTruncatedJsonRecovery === true;
		const baseModel = preferredModels[0] || LAST_RESORT_MODEL;
		const maxAttempts = Math.max(preferredModels.length, 1);
		const attemptedModels = new Set<string>();
		let lastResponse: OpenRouterResponse | null = null;
		let lastRequestedModel = baseModel;
		let lastRequestApiUrl = this.apiUrl;
		let lastProvider: string | undefined;
		let lastBillingProvider: string | undefined;
		let usageReported = false;
		// Billed responses already written as their own intermediate usage row.
		const loggedBilledResponses = new Set<OpenRouterResponse>();
		const maxTokens = spendPlan?.maxTokens ?? options.maxTokens ?? 8192;
		const logSupersededResponse = async (
			supersededResponse: OpenRouterResponse | null,
			error: unknown,
			attempt: number
		) => {
			if (
				!this.isBilledResponse(supersededResponse) ||
				loggedBilledResponses.has(supersededResponse)
			) {
				return;
			}
			loggedBilledResponses.add(supersededResponse);
			this.logBilledIntermediateAttempt({
				options,
				response: supersededResponse,
				requestedModel: lastRequestedModel,
				baseModel,
				error,
				operation: 'OpenRouter JSON request',
				requestStartedAt,
				startTime,
				maxTokens,
				profile,
				attempt: attempt + 1
			});
			const actualModel = supersededResponse.model || lastRequestedModel;
			const cost = this.resolveResponseCost(
				actualModel,
				[lastRequestedModel, baseModel],
				supersededResponse.usage
			);
			const reportedCost = supersededResponse.usage?.cost;
			const hasReportedCost =
				typeof reportedCost === 'number' &&
				Number.isFinite(reportedCost) &&
				reportedCost >= 0;
			const hasTokenUsage =
				typeof supersededResponse.usage?.prompt_tokens === 'number' &&
				typeof supersededResponse.usage?.completion_tokens === 'number';
			// Report before dispatching another paid attempt so cumulative budgets
			// can cancel the request. The response set also prevents double counting
			// when a repair fails before it produces its own response.
			await options.onUsage?.({
				model: actualModel,
				billingProvider: lastBillingProvider,
				provider: supersededResponse.provider || lastProvider,
				providerRequestId: supersededResponse.id,
				promptTokens: supersededResponse.usage?.prompt_tokens || 0,
				completionTokens: supersededResponse.usage?.completion_tokens || 0,
				totalTokens: supersededResponse.usage?.total_tokens || 0,
				inputCost: cost.inputCost,
				outputCost: cost.outputCost,
				totalCost: cost.totalCost,
				costSource: hasReportedCost ? 'provider_reported' : 'catalog_estimate',
				billingDisposition: hasReportedCost || hasTokenUsage ? 'settled' : 'uncertain'
			});
		};

		// Make the OpenRouter API call with model routing + local fallbacks
		try {
			for (let attempt = 0; attempt < maxAttempts; attempt++) {
				// Caller cancellation (worker timeout/shutdown): stop immediately,
				// never burn another paid attempt on work nobody owns anymore.
				if (options.signal?.aborted) {
					throw new LLMRequestCancelledError(
						options.signal.reason instanceof Error
							? options.signal.reason.message
							: 'caller cancelled'
					);
				}
				const remainingModels = (
					preferredModels.length > 0 ? preferredModels : [baseModel]
				).filter((model) => !attemptedModels.has(model));
				// Repair and provider routing may already have consumed the rest of
				// the route. Never fall back to dispatching the failed base model again.
				if (remainingModels.length === 0) break;
				const requestedModel = remainingModels[0]!;
				lastRequestedModel = requestedModel;

				const routingCandidates = [
					requestedModel,
					...remainingModels.filter((model) => model !== requestedModel)
				];
				const useJsonMode = supportsJsonMode(requestedModel);
				const routingModels = useJsonMode
					? routingCandidates.filter((model) => supportsJsonMode(model))
					: routingCandidates;
				const modelsForRequest =
					routingModels.length > 0 ? routingModels : [requestedModel];

				try {
					attemptedModels.add(requestedModel);
					const completion = await this.callChatCompletions({
						model: requestedModel, // Primary model with fallback
						models: modelsForRequest, // Filtered models for fallback routing
						messages,
						temperature: options.temperature ?? 0.2,
						response_format: useJsonMode ? { type: 'json_object' } : undefined,
						reasoning: options.reasoning,
						max_tokens: maxTokens,
						timeoutMs: options.timeoutMs ?? this.defaultTimeoutMs,
						signal: options.signal,
						transforms,
						providerMaxPrice: spendPlan?.providerMaxPrice,
						providerRouting: options.providerRouting,
						incident: this.incidentContext(options, 'attempt', attempt + 1)
					});
					const response = completion.response;
					lastRequestApiUrl = completion.route.apiUrl;
					lastProvider = response.provider || completion.route.provider;
					lastBillingProvider = completion.route.provider;

					lastResponse = response;
					if (response.model) attemptedModels.add(response.model);

					// Guard against malformed response
					if (!response.choices || response.choices.length === 0) {
						throw buildOpenRouterEmptyContentError({
							operation: 'getJSONResponse',
							requestedModel,
							response,
							extractedText: null
						});
					}

					const choice = response.choices[0];
					const content = extractTextFromChoice(choice);
					if (!content || content.trim().length === 0) {
						throw buildOpenRouterEmptyContentError({
							operation: 'getJSONResponse',
							requestedModel,
							response,
							choice,
							extractedText: content
						});
					}

					// Parse the response
					let result: T;
					let cleaned = ''; // Declare outside try block for error logging
					let responseForLogging = response;
					let actualModel = response.model || requestedModel;
					let retryModelUsed: string | null = null;

					try {
						// Clean and parse JSON
						cleaned = cleanJSONResponse(content);
						const parsed = this.parseCleanedJSON<T>({
							cleaned,
							allowTruncatedJsonRecovery
						});
						result = parsed.value;
						cleaned = parsed.cleaned;
						if (parsed.repaired) {
							console.warn(`Recovered truncated JSON response from ${actualModel}`);
						}
					} catch (parseError) {
						// Log only structural diagnostics. Parser messages and nearby
						// response slices can contain model output or user prompt material.
						const actualModelForError = response.model || requestedModel || 'unknown';
						const positionMatch =
							parseError instanceof SyntaxError
								? parseError.message.match(/position (\d+)/)
								: null;
						console.error(`JSON parse error with ${actualModelForError}:`, {
							...safeLlmErrorDiagnostic(parseError),
							responseChars: cleaned.length,
							...(positionMatch?.[1]
								? { errorPosition: Number.parseInt(positionMatch[1], 10) }
								: {})
						});

						// Preserve the free-only route and skip every model already tried,
						// including the actual model selected by provider-side routing.
						const repairModels =
							baseModel === QWEN_38_27B_FREE_MODEL
								? [baseModel]
								: JSON_PROFILE_MODELS.powerful;
						const retryModel = repairModels.find(
							(model) => !attemptedModels.has(model)
						);
						if (
							!spendPlan &&
							options.validation?.retryOnParseError &&
							retryCount < maxRetries &&
							retryModel
						) {
							retryCount++;
							console.log(
								`Retrying JSON validation (attempt ${retryCount}/${maxRetries})`
							);
							// The malformed response was billed and is now superseded by the
							// repair call (or by cancellation); record it before moving on.
							await logSupersededResponse(response, parseError, attempt);

							let cleanedRetry = ''; // Declare outside try block for error logging
							const retryModels = [retryModel];
							try {
								// Try again with powerful profile
								if (options.signal?.aborted) {
									throw new LLMRequestCancelledError(
										options.signal.reason instanceof Error
											? options.signal.reason.message
											: 'caller cancelled'
									);
								}
								lastRequestedModel = retryModel;
								// The repair call is a real model attempt. Exclude it from the outer
								// failover loop if repair fails so route overlap cannot dispatch it twice.
								attemptedModels.add(retryModel);
								const retryCompletion = await this.callChatCompletions({
									model: retryModel,
									models: retryModels,
									messages,
									temperature: 0.1, // Lower temperature for retry
									response_format: supportsJsonMode(retryModel)
										? { type: 'json_object' }
										: undefined,
									reasoning: options.reasoning,
									max_tokens: maxTokens,
									timeoutMs: options.timeoutMs ?? this.defaultTimeoutMs,
									signal: options.signal,
									transforms,
									providerRouting: options.providerRouting,
									incident: this.incidentContext(
										options,
										'json_repair',
										attempt + 1
									)
								});
								const retryResponse = retryCompletion.response;
								lastResponse = retryResponse;
								if (retryResponse.model) attemptedModels.add(retryResponse.model);
								lastRequestApiUrl = retryCompletion.route.apiUrl;
								lastProvider =
									retryResponse.provider || retryCompletion.route.provider;
								lastBillingProvider = retryCompletion.route.provider;

								// Guard against malformed retry response
								if (!retryResponse.choices || retryResponse.choices.length === 0) {
									throw buildOpenRouterEmptyContentError({
										operation: 'getJSONResponse_retry',
										requestedModel: retryModel,
										response: retryResponse,
										extractedText: null
									});
								}

								const retryChoice = retryResponse.choices[0];
								const retryContent = extractTextFromChoice(retryChoice);
								if (!retryContent || retryContent.trim().length === 0) {
									throw buildOpenRouterEmptyContentError({
										operation: 'getJSONResponse_retry',
										requestedModel: retryModel,
										response: retryResponse,
										choice: retryChoice,
										extractedText: retryContent
									});
								}

								cleanedRetry = cleanJSONResponse(retryContent);
								const parsedRetry = this.parseCleanedJSON<T>({
									cleaned: cleanedRetry,
									allowTruncatedJsonRecovery
								});
								result = parsedRetry.value;
								cleanedRetry = parsedRetry.cleaned;
								if (parsedRetry.repaired) {
									console.warn(
										`Recovered truncated JSON response from retry model ${
											retryResponse.model || retryModel
										}`
									);
								}
								responseForLogging = retryResponse;
								actualModel = retryResponse.model || retryModel;
								retryModelUsed = retryModel;
							} catch (retryError) {
								// If retry also fails, throw original error with context
								console.error(
									`Retry also failed after ${retryCount} attempts:`,
									safeLlmErrorDiagnostic(retryError)
								);
								// Preserve ownership cancellation and any accepted/typed timeout
								// from the paid repair call. Replacing either with the original
								// parse error could dispatch another paid attempt after lost work.
								if (
									retryError instanceof LLMRequestCancelledError ||
									retryError instanceof LLMRequestTimeoutError ||
									hasOpenRouterGenerationId(retryError)
								) {
									throw retryError;
								}
								// The outer model loop still has a chance to recover. Logging here created
								// actionable incidents for intermediate failures even when a later model
								// succeeded; terminal failures are logged by the outer catch below.
								throw parseError;
							}
						} else {
							// Log parse failure without retry
							if (this.errorLogger) {
								await this.errorLogger.logAPIError(
									safeLlmErrorForLogging(parseError, 'OpenRouter JSON parsing'),
									lastRequestApiUrl,
									'POST',
									options.userId,
									{
										operation: 'getJSONResponse_parse_failure',
										errorType: 'llm_json_parse_failure',
										modelUsed: actualModelForError,
										responseLength: cleaned.length,
										retryDisabled: !options.validation?.retryOnParseError,
										llmErrorDiagnostic: safeLlmErrorDiagnostic(parseError)
									}
								);
							}
							throw parseError;
						}
					}

					// Track metrics
					const duration = performance.now() - startTime;
					const requestCompletedAt = new Date();
					this.trackPerformance(actualModel, duration);
					this.trackCost(actualModel, responseForLogging.usage);

					// Calculate costs
					const pricing = resolveModelPricingProfile(actualModel, [
						requestedModel,
						baseModel
					]);
					const modelConfig = pricing?.profile;
					const inputCost = modelConfig
						? ((responseForLogging.usage?.prompt_tokens || 0) / 1_000_000) *
							modelConfig.cost
						: 0;
					const outputCost = modelConfig
						? ((responseForLogging.usage?.completion_tokens || 0) / 1_000_000) *
							modelConfig.outputCost
						: 0;
					const reportedTotalCost =
						typeof responseForLogging.usage?.cost === 'number' &&
						Number.isFinite(responseForLogging.usage.cost) &&
						responseForLogging.usage.cost >= 0
							? responseForLogging.usage.cost
							: null;
					const hasSuccessTokenUsage =
						typeof responseForLogging.usage?.prompt_tokens === 'number' &&
						typeof responseForLogging.usage?.completion_tokens === 'number';
					// A 200 without a usage object is not proof the call was free.
					// Budgeted calls keep their conservative reservation instead of
					// settling at $0; the reconciler resolves the true cost later.
					const missingBudgetedUsage =
						Boolean(spendPlan) && !hasSuccessTokenUsage && reportedTotalCost === null;
					const totalCost = missingBudgetedUsage
						? (spendPlan?.reservedCostUsd ?? 0)
						: (reportedTotalCost ?? inputCost + outputCost);
					const costSource: JSONUsageEvent['costSource'] = missingBudgetedUsage
						? 'reservation'
						: reportedTotalCost === null
							? 'catalog_estimate'
							: 'provider_reported';

					console.log(`JSON Response Success:
				Model: ${actualModel}
				Duration: ${duration.toFixed(0)}ms
				Tokens: ${responseForLogging.usage?.total_tokens || 'unknown'}
				Cost: ${this.calculateCost(actualModel, responseForLogging.usage)}
			`);

					const usageEvent = {
						model: actualModel,
						billingProvider: lastBillingProvider,
						provider: responseForLogging.provider || lastProvider,
						providerRequestId: responseForLogging.id,
						promptTokens: responseForLogging.usage?.prompt_tokens || 0,
						completionTokens: responseForLogging.usage?.completion_tokens || 0,
						totalTokens: responseForLogging.usage?.total_tokens || 0,
						inputCost: missingBudgetedUsage ? totalCost : inputCost,
						outputCost: missingBudgetedUsage ? 0 : outputCost,
						totalCost,
						costSource,
						billingDisposition: missingBudgetedUsage ? 'uncertain' : 'settled'
					} satisfies JSONUsageEvent;

					if (typeof options.onUsage === 'function') {
						usageReported = true;
						await options.onUsage(usageEvent);
					}

					// Log to database (async, non-blocking)
					const cachedTokens =
						responseForLogging.usage?.prompt_tokens_details?.cached_tokens || 0;
					const openrouterFields = this.extractOpenRouterUsageFields(
						responseForLogging.usage
					);
					const modelsAttempted = Array.from(
						new Set<string>([
							...attemptedModels,
							requestedModel,
							actualModel,
							...(retryModelUsed ? [retryModelUsed] : [])
						])
					);
					this.usageLogger
						.logUsageToDatabase({
							userId: options.userId,
							operationType: options.operationType || 'other',
							modelRequested: baseModel,
							modelUsed: actualModel,
							provider: responseForLogging.provider || modelConfig?.provider,
							promptTokens: responseForLogging.usage?.prompt_tokens || 0,
							completionTokens: responseForLogging.usage?.completion_tokens || 0,
							totalTokens: responseForLogging.usage?.total_tokens || 0,
							inputCost,
							outputCost,
							totalCost,
							responseTimeMs: Math.round(duration),
							requestStartedAt,
							requestCompletedAt,
							status: 'success',
							temperature: options.temperature,
							maxTokens,
							profile,
							streaming: false,
							projectId: options.projectId,
							brainDumpId: options.brainDumpId,
							taskId: options.taskId,
							briefId: options.briefId,
							chatSessionId: options.chatSessionId,
							turnRunId: options.turnRunId,
							streamRunId: options.streamRunId,
							clientTurnId: options.clientTurnId,
							openrouterRequestId: responseForLogging.id,
							openrouterCacheStatus: cachedTokens > 0 ? 'hit' : 'miss',
							reasoningTokens: openrouterFields.reasoningTokens,
							cachedPromptTokens: openrouterFields.cachedPromptTokens,
							cacheWriteTokens: openrouterFields.cacheWriteTokens,
							openrouterUsageCost: openrouterFields.openrouterUsageCost,
							openrouterByok: openrouterFields.openrouterByok,
							openrouterUpstreamInferenceCost:
								openrouterFields.openrouterUpstreamInferenceCost,
							metadata: {
								...options.metadata,
								retryCount,
								preferredModels,
								requestedModel,
								modelsAttempted,
								attempts: attempt + 1,
								retryModelUsed,
								pricingModel: pricing?.modelId ?? null,
								cachedTokens,
								reasoningTokens:
									responseForLogging.usage?.completion_tokens_details
										?.reasoning_tokens || 0,
								systemFingerprint: responseForLogging.system_fingerprint
							}
						})
						.catch((err) =>
							console.error('Failed to log usage:', safeLlmErrorDiagnostic(err))
						);

					return result;
				} catch (error) {
					lastError = error as Error;
					attemptedModels.add(requestedModel);
					const shouldRetry =
						!(error instanceof LLMRequestCancelledError) &&
						!hasOpenRouterGenerationId(error) &&
						(error instanceof OpenRouterEmptyContentError ||
							error instanceof SyntaxError ||
							shouldFailoverToNextOpenRouterModel(error));

					if (
						attempt < maxAttempts - 1 &&
						preferredModels.some((model) => !attemptedModels.has(model)) &&
						shouldRetry
					) {
						await logSupersededResponse(lastResponse, error, attempt);
						console.warn('OpenRouter JSON response retrying after failure', {
							attempt: attempt + 1,
							maxAttempts,
							model: requestedModel,
							error: safeLlmErrorDiagnostic(lastError)
						});
						continue;
					}

					throw error;
				}
			}

			throw lastError ?? new Error('OpenRouter JSON response failed');
		} catch (error) {
			lastError = error as Error;
			const duration = performance.now() - startTime;
			const requestCompletedAt = new Date();
			const openrouterErrorDetails =
				(error as any)?.openrouter && typeof (error as any).openrouter === 'object'
					? (error as any).openrouter
					: undefined;
			const errorGenerationId =
				typeof openrouterErrorDetails?.generationId === 'string' &&
				openrouterErrorDetails.generationId.trim()
					? openrouterErrorDetails.generationId.trim()
					: undefined;
			// A repair/failover request can fail after an earlier response was parsed.
			// Prefer the terminal error's accepted generation so reconciliation does
			// not attribute that timeout to the preceding malformed response.
			const failureProviderRequestId = errorGenerationId ?? lastResponse?.id;
			const modelsAttempted = Array.from(attemptedModels);
			const terminalAttemptFailed =
				lastError instanceof LLMRequestTimeoutError ||
				lastError instanceof LLMRequestCancelledError ||
				Boolean(errorGenerationId);
			// A response retained from an earlier parse/failover attempt does not
			// describe the terminal request. Reusing it here would mark an accepted
			// timeout as settled and keep the real generation out of reconciliation.
			// A response already recorded as its own intermediate row must not be
			// counted again on the terminal row.
			const failureResponse =
				terminalAttemptFailed || (lastResponse && loggedBilledResponses.has(lastResponse))
					? null
					: lastResponse;
			const lastModel = terminalAttemptFailed
				? lastRequestedModel || baseModel
				: failureResponse?.model || lastRequestedModel || baseModel;
			const failureProvider = terminalAttemptFailed
				? this.resolveProviderRoute(lastRequestedModel || baseModel).provider
				: failureResponse?.provider || lastProvider;
			const definitivePreGenerationRejection =
				isOpenRouterDefinitivePreGenerationRejection(error);
			const failurePricing = resolveModelPricingProfile(lastModel, [
				lastRequestedModel,
				baseModel
			]);
			const failurePromptTokens =
				failureResponse?.usage?.prompt_tokens ??
				(spendPlan ? spendPlan.estimatedInputTokens : 0);
			const failureCompletionTokens =
				failureResponse?.usage?.completion_tokens ?? (spendPlan ? spendPlan.maxTokens : 0);
			const failureTotalTokens =
				failureResponse?.usage?.total_tokens ??
				failurePromptTokens + failureCompletionTokens;
			const hasFailureTokenUsage =
				typeof failureResponse?.usage?.prompt_tokens === 'number' &&
				typeof failureResponse.usage.completion_tokens === 'number';
			const failureInputCost =
				hasFailureTokenUsage && failurePricing
					? (failurePromptTokens / 1_000_000) * failurePricing.profile.cost
					: 0;
			const failureOutputCost =
				hasFailureTokenUsage && failurePricing
					? (failureCompletionTokens / 1_000_000) * failurePricing.profile.outputCost
					: 0;
			const failureReportedCost =
				typeof failureResponse?.usage?.cost === 'number' &&
				Number.isFinite(failureResponse.usage.cost) &&
				failureResponse.usage.cost >= 0
					? failureResponse.usage.cost
					: null;
			const failureTotalCost = definitivePreGenerationRejection
				? 0
				: (failureReportedCost ??
					(hasFailureTokenUsage && failurePricing
						? failureInputCost + failureOutputCost
						: (spendPlan?.reservedCostUsd ?? 0)));
			const failureCostSource: JSONUsageEvent['costSource'] =
				failureReportedCost !== null
					? 'provider_reported'
					: hasFailureTokenUsage && failurePricing
						? 'catalog_estimate'
						: 'reservation';
			const accountedFailureInputCost = definitivePreGenerationRejection
				? 0
				: hasFailureTokenUsage && failurePricing
					? failureInputCost
					: failureTotalCost;
			const accountedFailureOutputCost =
				!definitivePreGenerationRejection && hasFailureTokenUsage && failurePricing
					? failureOutputCost
					: 0;
			const accountedFailurePromptTokens = definitivePreGenerationRejection
				? 0
				: failurePromptTokens;
			const accountedFailureCompletionTokens = definitivePreGenerationRejection
				? 0
				: failureCompletionTokens;
			const accountedFailureTotalTokens = definitivePreGenerationRejection
				? 0
				: failureTotalTokens;
			const billingDisposition: JSONUsageEvent['billingDisposition'] =
				definitivePreGenerationRejection
					? 'released'
					: failureReportedCost !== null || hasFailureTokenUsage
						? 'settled'
						: 'uncertain';
			if (
				(spendPlan || this.isBilledResponse(failureResponse)) &&
				!usageReported &&
				typeof options.onUsage === 'function'
			) {
				// Non-budgeted calls also report terminal billed responses, once.
				// A strict-budget call has no unreserved retry. If the provider
				// returned usage, settle to it; otherwise charge the full reservation
				// because a lost/timeout response may still have been accepted.
				usageReported = true;
				await options.onUsage({
					model: lastModel,
					billingProvider: lastBillingProvider,
					provider: failureProvider,
					providerRequestId: failureProviderRequestId,
					promptTokens: accountedFailurePromptTokens,
					completionTokens: accountedFailureCompletionTokens,
					totalTokens: accountedFailureTotalTokens,
					inputCost: accountedFailureInputCost,
					outputCost: accountedFailureOutputCost,
					totalCost: failureTotalCost,
					costSource: failureCostSource,
					billingDisposition
				});
			}
			const safeErrorDiagnostic = safeLlmErrorDiagnostic(error);
			const safeErrorMessage = safeLlmErrorMessage(error, 'OpenRouter JSON request');

			console.error('OpenRouter request failed:', safeErrorDiagnostic);

			// Log to error tracking system
			if (this.errorLogger) {
				await this.errorLogger.logAPIError(
					safeLlmErrorForLogging(error, 'OpenRouter JSON request'),
					lastRequestApiUrl,
					'POST',
					options.userId,
					{
						operation: 'getJSONResponse',
						errorType: 'llm_api_request_failure',
						modelRequested: baseModel,
						profile,
						isTimeout: lastError instanceof LLMRequestTimeoutError,
						projectId: options.projectId,
						brainDumpId: options.brainDumpId,
						taskId: options.taskId,
						attempts: modelsAttempted.length,
						modelsAttempted,
						lastRequestedModel,
						lastModel,
						openrouterRequestId: failureProviderRequestId,
						openrouterProvider: failureProvider,
						llmErrorDiagnostic: safeErrorDiagnostic
					}
				);
			}

			// Log failure to database
			this.usageLogger
				.logUsageToDatabase({
					userId: options.userId,
					operationType: options.operationType || 'other',
					modelRequested: baseModel,
					modelUsed: lastModel,
					provider: failureProvider,
					promptTokens: accountedFailurePromptTokens,
					completionTokens: accountedFailureCompletionTokens,
					totalTokens: accountedFailureTotalTokens,
					inputCost: accountedFailureInputCost,
					outputCost: accountedFailureOutputCost,
					totalCost: failureTotalCost,
					responseTimeMs: Math.round(duration),
					requestStartedAt,
					requestCompletedAt,
					status: lastError instanceof LLMRequestTimeoutError ? 'timeout' : 'failure',
					errorMessage: safeErrorMessage,
					temperature: options.temperature,
					maxTokens,
					profile,
					streaming: false,
					projectId: options.projectId,
					brainDumpId: options.brainDumpId,
					taskId: options.taskId,
					briefId: options.briefId,
					chatSessionId: options.chatSessionId,
					turnRunId: options.turnRunId,
					streamRunId: options.streamRunId,
					clientTurnId: options.clientTurnId,
					metadata: {
						...options.metadata,
						preferredModels,
						attempts: modelsAttempted.length,
						modelsAttempted,
						lastRequestedModel,
						lastModel,
						billingDisposition,
						openrouterRequestId: failureProviderRequestId,
						openrouterProvider: failureProvider,
						llmErrorDiagnostic: safeErrorDiagnostic
					}
				})
				.catch((err) => console.error('Failed to log error:', safeLlmErrorDiagnostic(err)));

			if (
				lastError instanceof LLMRequestTimeoutError ||
				lastError instanceof LLMRequestCancelledError
			) {
				(
					lastError as Error & {
						attemptedModels?: string[];
					}
				).attemptedModels = modelsAttempted;
				throw lastError;
			}

			const wrappedError = new Error(
				definitivePreGenerationRejection
					? 'No eligible model endpoint was available'
					: 'Failed to generate valid JSON'
			);
			(wrappedError as Error & { cause?: unknown }).cause = {
				llmErrorDiagnostic: safeErrorDiagnostic,
				...(errorGenerationId ? { openrouter: { generationId: errorGenerationId } } : {})
			};
			throw wrappedError;
		}
	}

	// ============================================
	// TEXT GENERATION METHOD
	// ============================================

	private async performTextGeneration(
		options: TextGenerationOptions
	): Promise<TextGenerationResult> {
		this.requireUserId(options.userId, 'generateText');
		const requestStartedAt = new Date();
		const startTime = performance.now();
		const profile = options.profile || 'balanced';
		const baseSystemPrompt =
			options.systemPrompt ||
			'You are an expert writer who creates clear, engaging, and well-structured content.';
		let forceFinalAnswerOnly = false;
		let maxTokensOverride = options.maxTokens || 4096;
		let overrideModel: string | null = null;

		// Estimate response length
		const estimatedLength = estimateResponseLength(options.prompt);

		// An explicit caller order wins over the profile lane.
		const explicitModels = Array.from(
			new Set((options.models ?? []).map((model) => model.trim()).filter(Boolean))
		);
		const preferredModels = ensureMinimumTextModels(
			explicitModels.length > 0
				? explicitModels
				: selectTextModels(profile, estimatedLength, options.requirements)
		);

		// Make the OpenRouter API call with model routing
		const baseModel = preferredModels[0] || LAST_RESORT_MODEL;
		const maxAttempts = Math.max(preferredModels.length, 1);
		const attemptedModels = new Set<string>();
		let lastResponse: OpenRouterResponse | null = null;
		let lastFinishReason: string | undefined;
		let lastError: Error | null = null;
		let lastRequestApiUrl = this.apiUrl;
		let lastRequestedModel = baseModel;
		// Billed responses already written as their own intermediate usage row.
		const loggedBilledResponses = new Set<OpenRouterResponse>();

		try {
			for (let attempt = 0; attempt < maxAttempts; attempt++) {
				// Caller cancellation: never burn another paid attempt on work
				// nobody owns anymore (mirrors getJSONResponse).
				if (options.signal?.aborted) {
					throw new LLMRequestCancelledError(
						options.signal.reason instanceof Error
							? options.signal.reason.message
							: 'caller cancelled'
					);
				}
				const remainingModels = preferredModels.filter(
					(model) => !attemptedModels.has(model)
				);
				const requestedModel =
					overrideModel && !attemptedModels.has(overrideModel)
						? overrideModel
						: remainingModels[0] || baseModel;
				lastRequestedModel = requestedModel;
				const routingModels = [
					requestedModel,
					...remainingModels.filter((model) => model !== requestedModel)
				];

				let attemptResponse: OpenRouterResponse | null = null;

				try {
					const systemPrompt = forceFinalAnswerOnly
						? `${baseSystemPrompt}\n\n${EMPTY_CONTENT_RETRY_INSTRUCTION}`
						: baseSystemPrompt;
					const messages = [
						{
							role: 'system',
							content: systemPrompt
						},
						{ role: 'user', content: options.prompt }
					];
					const transforms = this.resolveTransforms(messages);
					const attemptCompletion = await this.callChatCompletions({
						model: requestedModel, // Primary model with fallback
						models: routingModels.length > 0 ? routingModels : [requestedModel],
						messages,
						temperature: options.temperature ?? 0.7,
						max_tokens: maxTokensOverride,
						timeoutMs: options.timeoutMs ?? this.defaultTimeoutMs,
						signal: options.signal,
						...(options.reasoning ? { reasoning: options.reasoning } : {}),
						// This path parses one JSON completion body. Requesting SSE here
						// would make the client call response.json() on an event stream.
						stream: false,
						transforms,
						incident: this.incidentContext(options, 'attempt', attempt + 1)
					});
					attemptResponse = attemptCompletion.response;
					lastRequestApiUrl = attemptCompletion.route.apiUrl;

					lastResponse = attemptResponse;
					lastFinishReason = attemptResponse.choices?.[0]?.finish_reason;

					// Guard against malformed response
					if (!attemptResponse.choices || attemptResponse.choices.length === 0) {
						throw buildOpenRouterEmptyContentError({
							operation: 'generateText',
							requestedModel,
							response: attemptResponse,
							extractedText: null
						});
					}

					const choice = attemptResponse.choices[0];
					const content = extractTextFromChoice(choice);
					if (!content || content.trim().length === 0) {
						throw buildOpenRouterEmptyContentError({
							operation: 'generateText',
							requestedModel,
							response: attemptResponse,
							choice,
							extractedText: content
						});
					}
					if (choice.finish_reason === 'length') {
						throw buildOpenRouterTruncatedContentError({
							operation: 'generateText',
							requestedModel,
							response: attemptResponse,
							visibleTextLength: content.length
						});
					}

					const actualModel = attemptResponse.model || requestedModel;
					const modelsAttempted = Array.from(new Set([...attemptedModels, actualModel]));

					// Track metrics
					const duration = performance.now() - startTime;
					const requestCompletedAt = new Date();
					this.trackPerformance(actualModel, duration);
					this.trackCost(actualModel, attemptResponse.usage);

					// Calculate costs
					const pricing = resolveModelPricingProfile(actualModel, [
						requestedModel,
						baseModel
					]);
					const modelConfig = pricing?.profile;
					const inputCost = modelConfig
						? ((attemptResponse.usage?.prompt_tokens || 0) / 1_000_000) *
							modelConfig.cost
						: 0;
					const outputCost = modelConfig
						? ((attemptResponse.usage?.completion_tokens || 0) / 1_000_000) *
							modelConfig.outputCost
						: 0;

					console.log(`Text Generation Success:
				Model: ${actualModel}
				Duration: ${duration.toFixed(0)}ms
				Length: ${content.length} chars
				Cost: ${this.calculateCost(actualModel, attemptResponse.usage)}
			`);

					const usageEvent = {
						model: actualModel,
						promptTokens: attemptResponse.usage?.prompt_tokens || 0,
						completionTokens: attemptResponse.usage?.completion_tokens || 0,
						totalTokens: attemptResponse.usage?.total_tokens || 0,
						inputCost,
						outputCost,
						totalCost: inputCost + outputCost
					};

					if (typeof options.onUsage === 'function') {
						await options.onUsage(usageEvent);
					}

					// Log to database (async, non-blocking)
					const cachedTokens =
						attemptResponse.usage?.prompt_tokens_details?.cached_tokens || 0;
					const openrouterFields = this.extractOpenRouterUsageFields(
						attemptResponse.usage
					);
					this.usageLogger
						.logUsageToDatabase({
							userId: options.userId,
							operationType: options.operationType || 'other',
							modelRequested: baseModel,
							modelUsed: actualModel,
							provider: attemptResponse.provider || modelConfig?.provider,
							promptTokens: attemptResponse.usage?.prompt_tokens || 0,
							completionTokens: attemptResponse.usage?.completion_tokens || 0,
							totalTokens: attemptResponse.usage?.total_tokens || 0,
							inputCost,
							outputCost,
							totalCost: inputCost + outputCost,
							responseTimeMs: Math.round(duration),
							requestStartedAt,
							requestCompletedAt,
							status: 'success',
							temperature: options.temperature,
							maxTokens: options.maxTokens,
							profile,
							streaming: false,
							projectId: options.projectId,
							brainDumpId: options.brainDumpId,
							taskId: options.taskId,
							briefId: options.briefId,
							chatSessionId: options.chatSessionId,
							turnRunId: options.turnRunId,
							streamRunId: options.streamRunId,
							clientTurnId: options.clientTurnId,
							openrouterRequestId: attemptResponse.id,
							openrouterCacheStatus: cachedTokens > 0 ? 'hit' : 'miss',
							reasoningTokens: openrouterFields.reasoningTokens,
							cachedPromptTokens: openrouterFields.cachedPromptTokens,
							cacheWriteTokens: openrouterFields.cacheWriteTokens,
							openrouterUsageCost: openrouterFields.openrouterUsageCost,
							openrouterByok: openrouterFields.openrouterByok,
							openrouterUpstreamInferenceCost:
								openrouterFields.openrouterUpstreamInferenceCost,
							metadata: {
								...options.metadata,
								estimatedLength,
								preferredModels,
								contentLength: content.length,
								cachedTokens,
								attempts: attempt + 1,
								modelsAttempted,
								finishReason: attemptResponse.choices?.[0]?.finish_reason ?? null,
								pricingModel: pricing?.modelId ?? null,
								reasoningTokens:
									attemptResponse.usage?.completion_tokens_details
										?.reasoning_tokens || 0,
								systemFingerprint: attemptResponse.system_fingerprint
							}
						})
						.catch((err) =>
							console.error('Failed to log usage:', safeLlmErrorDiagnostic(err))
						);

					const usage: TextGenerationUsage | undefined = attemptResponse.usage
						? {
								promptTokens: attemptResponse.usage.prompt_tokens || 0,
								completionTokens: attemptResponse.usage.completion_tokens || 0,
								totalTokens: attemptResponse.usage.total_tokens || 0
							}
						: undefined;

					return {
						text: content,
						usage,
						model: actualModel
					};
				} catch (error) {
					lastError = error as Error;
					attemptedModels.add(requestedModel);
					if (attemptResponse?.model && attemptResponse.model !== requestedModel) {
						attemptedModels.add(attemptResponse.model);
					}
					const failedModel = attemptResponse?.model || requestedModel;
					const emptyContentDetails =
						error instanceof OpenRouterEmptyContentError
							? (error.details as {
									inferredCause?: string;
									finishReason?: string;
									usage?: { reasoning_tokens?: number };
								})
							: undefined;
					const inferredCause =
						typeof emptyContentDetails?.inferredCause === 'string'
							? emptyContentDetails.inferredCause
							: null;
					const finishReason =
						typeof emptyContentDetails?.finishReason === 'string'
							? emptyContentDetails.finishReason
							: null;

					if (error instanceof OpenRouterTruncatedContentError) {
						// Stay on the caller's model order (no emergency jump): the
						// next model gets room for reasoning plus a whole answer.
						forceFinalAnswerOnly = true;
						const reasoningTokens =
							typeof emptyContentDetails?.usage?.reasoning_tokens === 'number'
								? emptyContentDetails.usage.reasoning_tokens
								: 0;
						const targetMaxTokens = Math.min(
							Math.max(
								maxTokensOverride * 2,
								reasoningTokens + EMPTY_CONTENT_RETRY_MIN_TOKENS
							),
							TRUNCATED_CONTENT_RETRY_MAX_TOKENS
						);
						if (maxTokensOverride < targetMaxTokens) {
							maxTokensOverride = targetMaxTokens;
						}
					} else if (error instanceof OpenRouterEmptyContentError) {
						forceFinalAnswerOnly = true;
						const reasoningTokens =
							typeof emptyContentDetails?.usage?.reasoning_tokens === 'number'
								? emptyContentDetails.usage.reasoning_tokens
								: null;
						const targetMaxTokens =
							reasoningTokens && reasoningTokens > 0
								? Math.min(
										Math.max(
											reasoningTokens + EMPTY_CONTENT_RETRY_BUFFER_TOKENS,
											EMPTY_CONTENT_RETRY_MIN_TOKENS
										),
										EMPTY_CONTENT_RETRY_MAX_TOKENS
									)
								: EMPTY_CONTENT_RETRY_MIN_TOKENS;
						if (maxTokensOverride < targetMaxTokens) {
							maxTokensOverride = targetMaxTokens;
						}
						if (!overrideModel || attemptedModels.has(overrideModel)) {
							overrideModel = pickEmergencyTextModel(
								preferredModels,
								attemptedModels
							);
						}
					}

					// Same retry rule as getJSONResponse: never retry a caller
					// cancellation or an accepted (billed) generation, and only fail
					// over on invalid output or errors a different model can fix.
					const shouldRetry =
						!(error instanceof LLMRequestCancelledError) &&
						!hasOpenRouterGenerationId(error) &&
						(error instanceof OpenRouterEmptyContentError ||
							error instanceof SyntaxError ||
							shouldFailoverToNextOpenRouterModel(error));

					if (attempt < maxAttempts - 1 && shouldRetry) {
						if (
							this.isBilledResponse(attemptResponse) &&
							!loggedBilledResponses.has(attemptResponse)
						) {
							loggedBilledResponses.add(attemptResponse);
							this.logBilledIntermediateAttempt({
								options,
								response: attemptResponse,
								requestedModel,
								baseModel,
								error,
								operation: 'OpenRouter text generation',
								requestStartedAt,
								startTime,
								maxTokens: maxTokensOverride,
								profile,
								attempt: attempt + 1
							});
						}
						console.warn('OpenRouter text generation retrying after failure', {
							attempt: attempt + 1,
							maxAttempts,
							model: failedModel,
							error: safeLlmErrorDiagnostic(lastError),
							inferredCause,
							finishReason,
							overrideModel,
							maxTokens: maxTokensOverride,
							forceFinalAnswerOnly
						});
						continue;
					}

					throw lastError;
				}
			}

			throw lastError ?? new Error('OpenRouter text generation failed');
		} catch (error) {
			const duration = performance.now() - startTime;
			const requestCompletedAt = new Date();
			const modelsAttempted = Array.from(attemptedModels);
			const openrouterErrorDetails =
				(error as any)?.openrouter && typeof (error as any).openrouter === 'object'
					? (error as any).openrouter
					: undefined;
			const errorGenerationId =
				typeof openrouterErrorDetails?.generationId === 'string' &&
				openrouterErrorDetails.generationId.trim()
					? openrouterErrorDetails.generationId.trim()
					: undefined;
			// A timeout/cancel/accepted-generation failure did not produce the
			// retained response, and a response already written as an intermediate
			// row must not be counted twice (mirrors getJSONResponse).
			const terminalAttemptFailed =
				error instanceof LLMRequestTimeoutError ||
				error instanceof LLMRequestCancelledError ||
				Boolean(errorGenerationId);
			const failureResponse =
				terminalAttemptFailed || (lastResponse && loggedBilledResponses.has(lastResponse))
					? null
					: lastResponse;
			const lastModel =
				failureResponse?.model ||
				lastRequestedModel ||
				modelsAttempted[modelsAttempted.length - 1] ||
				baseModel;
			const failureCost = failureResponse
				? this.resolveResponseCost(
						lastModel,
						[lastRequestedModel, baseModel],
						failureResponse.usage
					)
				: { inputCost: 0, outputCost: 0, totalCost: 0, pricingModel: null };
			const failureProviderRequestId = errorGenerationId ?? lastResponse?.id;
			const safeErrorDiagnostic = safeLlmErrorDiagnostic(error);
			const safeErrorMessage = safeLlmErrorMessage(error, 'OpenRouter text generation');

			console.error('OpenRouter text generation failed:', safeErrorDiagnostic);

			// Log to error tracking system
			if (this.errorLogger) {
				await this.errorLogger.logAPIError(
					safeLlmErrorForLogging(error, 'OpenRouter text generation'),
					lastRequestApiUrl,
					'POST',
					options.userId,
					{
						operation: 'generateText',
						errorType: 'llm_text_generation_failure',
						modelRequested: baseModel,
						profile,
						estimatedLength,
						isTimeout: error instanceof LLMRequestTimeoutError,
						projectId: options.projectId,
						brainDumpId: options.brainDumpId,
						taskId: options.taskId,
						attempts: modelsAttempted.length,
						modelsAttempted,
						lastModel,
						lastFinishReason,
						openrouterRequestId: failureProviderRequestId,
						openrouterProvider: lastResponse?.provider,
						openrouterNativeFinishReason:
							lastResponse?.choices?.[0]?.native_finish_reason ?? null,
						llmErrorDiagnostic: safeErrorDiagnostic
					}
				);
			}

			// Log failure to database
			this.usageLogger
				.logUsageToDatabase({
					userId: options.userId,
					operationType: options.operationType || 'other',
					modelRequested: baseModel,
					modelUsed: lastModel,
					provider: failureResponse?.provider,
					// The failed response was still billed (e.g. empty content with usage).
					promptTokens: failureResponse?.usage?.prompt_tokens || 0,
					completionTokens: failureResponse?.usage?.completion_tokens || 0,
					totalTokens: failureResponse?.usage?.total_tokens || 0,
					inputCost: failureCost.inputCost,
					outputCost: failureCost.outputCost,
					totalCost: failureCost.totalCost,
					responseTimeMs: Math.round(duration),
					requestStartedAt,
					requestCompletedAt,
					status: error instanceof LLMRequestTimeoutError ? 'timeout' : 'failure',
					errorMessage: safeErrorMessage,
					temperature: options.temperature,
					maxTokens: options.maxTokens,
					profile,
					streaming: false,
					openrouterRequestId: errorGenerationId ?? failureResponse?.id,
					projectId: options.projectId,
					brainDumpId: options.brainDumpId,
					taskId: options.taskId,
					briefId: options.briefId,
					chatSessionId: options.chatSessionId,
					turnRunId: options.turnRunId,
					streamRunId: options.streamRunId,
					clientTurnId: options.clientTurnId,
					metadata: {
						...options.metadata,
						estimatedLength,
						preferredModels,
						attempts: modelsAttempted.length,
						modelsAttempted,
						lastFinishReason,
						pricingModel: failureCost.pricingModel,
						openrouterRequestId: failureProviderRequestId,
						openrouterProvider: lastResponse?.provider,
						openrouterNativeFinishReason:
							lastResponse?.choices?.[0]?.native_finish_reason ?? null,
						llmErrorDiagnostic: safeErrorDiagnostic
					}
				})
				.catch((err) => console.error('Failed to log error:', safeLlmErrorDiagnostic(err)));

			// Typed timeout/cancel errors carry the accepted generation id and tell
			// callers not to retry; wrapping them would hide both (mirrors JSON path).
			if (
				error instanceof LLMRequestTimeoutError ||
				error instanceof LLMRequestCancelledError
			) {
				(error as Error & { attemptedModels?: string[] }).attemptedModels = modelsAttempted;
				throw error;
			}

			throw new Error('Failed to generate text');
		}
	}

	// Overload signatures for compatibility with LLMService interface
	async generateText(params: {
		systemPrompt: string;
		prompt: string;
		temperature?: number;
		maxTokens?: number;
		timeoutMs?: number;
		signal?: AbortSignal;
		userId?: string;
		operationType: string;
		profile?: TextProfile; // Added profile parameter
	}): Promise<string>;
	async generateText(options: TextGenerationOptions): Promise<string>;
	async generateText(
		optionsOrParams:
			| TextGenerationOptions
			| {
					systemPrompt: string;
					prompt: string;
					temperature?: number;
					maxTokens?: number;
					timeoutMs?: number;
					signal?: AbortSignal;
					userId?: string;
					operationType: string;
					profile?: TextProfile; // Added profile parameter
			  }
	): Promise<string> {
		// Both shapes are TextGenerationOptions. Rebuilding the object here used
		// to drop every field it did not list (projectId, briefId, metadata,
		// models) whenever a caller passed a systemPrompt.
		const result = await this.performTextGeneration(optionsOrParams);
		return result.text;
	}

	async generateTextDetailed(options: TextGenerationOptions): Promise<TextGenerationResult> {
		return this.performTextGeneration(options);
	}

	// ============================================
	// PERFORMANCE AND COST TRACKING
	// ============================================

	private trackPerformance(model: string, duration: number): void {
		const history = this.performanceMetrics.get(model) || [];
		history.push(duration);

		// Keep last 20 measurements
		if (history.length > 20) {
			history.shift();
		}

		this.performanceMetrics.set(model, history);
	}

	private trackCost(model: string, usage?: any): void {
		if (!usage) return;

		const modelConfig = resolveModelPricingProfile(model)?.profile;
		if (!modelConfig) return;

		const inputCost = ((usage.prompt_tokens || 0) / 1_000_000) * modelConfig.cost;
		const outputCost = ((usage.completion_tokens || 0) / 1_000_000) * modelConfig.outputCost;
		const totalCost = inputCost + outputCost;

		const current = this.costTracking.get(model) || 0;
		this.costTracking.set(model, current + totalCost);
	}

	private calculateCost(model: string, usage?: any): string {
		if (!usage) return 'N/A';

		const modelConfig = resolveModelPricingProfile(model)?.profile;
		if (!modelConfig) return 'Unknown';

		const inputCost = ((usage.prompt_tokens || 0) / 1_000_000) * modelConfig.cost;
		const outputCost = ((usage.completion_tokens || 0) / 1_000_000) * modelConfig.outputCost;
		const totalCost = inputCost + outputCost;

		return `$${totalCost.toFixed(6)}`;
	}

	private describePromptCacheStatus(usage: any): string | undefined {
		if (!usage || typeof usage !== 'object') return undefined;

		const promptTokens =
			typeof usage.prompt_tokens === 'number' && Number.isFinite(usage.prompt_tokens)
				? usage.prompt_tokens
				: undefined;
		const cachedTokens =
			typeof usage?.prompt_tokens_details?.cached_tokens === 'number' &&
			Number.isFinite(usage.prompt_tokens_details.cached_tokens)
				? usage.prompt_tokens_details.cached_tokens
				: 0;

		if (cachedTokens <= 0) {
			return promptTokens !== undefined ? 'no cache' : undefined;
		}

		if (!promptTokens || promptTokens <= 0) {
			return `cached ${cachedTokens} prompt tokens`;
		}

		const hitRate = Math.round((cachedTokens / promptTokens) * 1000) / 10;
		return `${hitRate}% cache hit`;
	}

	private extractOpenRouterUsageFields(usage: any): {
		reasoningTokens?: number;
		cachedPromptTokens?: number;
		cacheWriteTokens?: number;
		openrouterUsageCost?: number;
		openrouterByok?: boolean;
		openrouterUpstreamInferenceCost?: number;
	} {
		if (!usage || typeof usage !== 'object') return {};

		const num = (value: unknown): number | undefined =>
			typeof value === 'number' && Number.isFinite(value) ? value : undefined;

		return {
			reasoningTokens: num(usage.completion_tokens_details?.reasoning_tokens),
			cachedPromptTokens: num(usage.prompt_tokens_details?.cached_tokens),
			cacheWriteTokens: num(usage.prompt_tokens_details?.cache_write_tokens),
			openrouterUsageCost: num(usage.cost),
			openrouterByok: typeof usage.is_byok === 'boolean' ? usage.is_byok : undefined,
			openrouterUpstreamInferenceCost: num(usage.cost_details?.upstream_inference_cost)
		};
	}

	/** A response carrying usage or a generation id was billed, even if BuildOS rejected it. */
	private isBilledResponse(
		response: OpenRouterResponse | null | undefined
	): response is OpenRouterResponse {
		if (!response) return false;
		const usage = response.usage;
		const hasUsage =
			typeof usage?.prompt_tokens === 'number' ||
			typeof usage?.completion_tokens === 'number' ||
			typeof usage?.cost === 'number';
		const hasGenerationId = typeof response.id === 'string' && response.id.trim().length > 0;
		return hasUsage || hasGenerationId;
	}

	private resolveResponseCost(
		model: string,
		fallbackModels: Array<string | null | undefined>,
		usage: OpenRouterResponse['usage']
	): { inputCost: number; outputCost: number; totalCost: number; pricingModel: string | null } {
		const pricing = resolveModelPricingProfile(model, fallbackModels);
		const inputCost = pricing
			? ((usage?.prompt_tokens || 0) / 1_000_000) * pricing.profile.cost
			: 0;
		const outputCost = pricing
			? ((usage?.completion_tokens || 0) / 1_000_000) * pricing.profile.outputCost
			: 0;
		const reportedCost =
			typeof usage?.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0
				? usage.cost
				: null;
		return {
			inputCost,
			outputCost,
			totalCost: reportedCost ?? inputCost + outputCost,
			pricingModel: pricing?.modelId ?? null
		};
	}

	/**
	 * Record a billed attempt that was superseded by another paid call (parse
	 * repair or model failover). Only the final attempt reaches the success or
	 * terminal-failure row, so without this the intermediate spend is invisible.
	 */
	private logBilledIntermediateAttempt(params: {
		options: Pick<
			TextGenerationOptions,
			| 'userId'
			| 'operationType'
			| 'temperature'
			| 'projectId'
			| 'brainDumpId'
			| 'taskId'
			| 'briefId'
			| 'chatSessionId'
			| 'turnRunId'
			| 'streamRunId'
			| 'clientTurnId'
			| 'metadata'
		>;
		response: OpenRouterResponse;
		requestedModel: string;
		baseModel: string;
		error: unknown;
		operation: string;
		requestStartedAt: Date;
		startTime: number;
		maxTokens?: number;
		profile: string;
		attempt: number;
	}): void {
		const { options, response, requestedModel, baseModel, error } = params;
		const actualModel = response.model || requestedModel;
		const cost = this.resolveResponseCost(
			actualModel,
			[requestedModel, baseModel],
			response.usage
		);
		const openrouterFields = this.extractOpenRouterUsageFields(response.usage);
		const invalidResponse =
			error instanceof SyntaxError || error instanceof OpenRouterEmptyContentError;
		this.usageLogger
			.logUsageToDatabase({
				userId: options.userId,
				operationType: options.operationType || 'other',
				modelRequested: baseModel,
				modelUsed: actualModel,
				provider: response.provider,
				promptTokens: response.usage?.prompt_tokens || 0,
				completionTokens: response.usage?.completion_tokens || 0,
				totalTokens: response.usage?.total_tokens || 0,
				inputCost: cost.inputCost,
				outputCost: cost.outputCost,
				totalCost: cost.totalCost,
				responseTimeMs: Math.round(performance.now() - params.startTime),
				requestStartedAt: params.requestStartedAt,
				requestCompletedAt: new Date(),
				status: invalidResponse ? 'invalid_response' : 'failure',
				errorMessage: safeLlmErrorMessage(error, params.operation),
				temperature: options.temperature,
				maxTokens: params.maxTokens,
				profile: params.profile,
				streaming: false,
				projectId: options.projectId,
				brainDumpId: options.brainDumpId,
				taskId: options.taskId,
				briefId: options.briefId,
				chatSessionId: options.chatSessionId,
				turnRunId: options.turnRunId,
				streamRunId: options.streamRunId,
				clientTurnId: options.clientTurnId,
				openrouterRequestId: response.id,
				reasoningTokens: openrouterFields.reasoningTokens,
				cachedPromptTokens: openrouterFields.cachedPromptTokens,
				cacheWriteTokens: openrouterFields.cacheWriteTokens,
				openrouterUsageCost: openrouterFields.openrouterUsageCost,
				openrouterByok: openrouterFields.openrouterByok,
				openrouterUpstreamInferenceCost: openrouterFields.openrouterUpstreamInferenceCost,
				metadata: {
					...options.metadata,
					intermediateAttempt: true,
					attempt: params.attempt,
					requestedModel,
					pricingModel: cost.pricingModel,
					finishReason: response.choices?.[0]?.finish_reason ?? null,
					llmErrorDiagnostic: safeLlmErrorDiagnostic(error)
				}
			})
			.catch((err) =>
				console.error('Failed to log intermediate usage:', safeLlmErrorDiagnostic(err))
			);
	}

	// ============================================
	// REPORTING METHODS
	// ============================================

	getPerformanceReport(): Map<
		string,
		{
			avg: number;
			min: number;
			max: number;
			count: number;
		}
	> {
		const report = new Map();

		this.performanceMetrics.forEach((history, model) => {
			if (history.length === 0) return;

			report.set(model, {
				avg: history.reduce((a, b) => a + b, 0) / history.length,
				min: Math.min(...history),
				max: Math.max(...history),
				count: history.length
			});
		});

		return report;
	}

	getCostReport(): { byModel: Map<string, number>; total: number } {
		let total = 0;
		this.costTracking.forEach((cost) => (total += cost));

		return {
			byModel: new Map(this.costTracking),
			total
		};
	}

	// ============================================
	// TRANSCRIPTION METHODS (OPENROUTER SPEECH-TO-TEXT API)
	// ============================================

	async transcribeAudio(options: TranscriptionOptions): Promise<TranscriptionResult> {
		this.requireUserId(options.userId, 'transcribeAudio');
		const requestStartedAt = new Date();
		const startTime = performance.now();
		const timeoutMs = options.timeoutMs ?? 30000;
		const maxRetries = options.maxRetries ?? 2;
		const initialRetryDelayMs = options.initialRetryDelayMs ?? 1000;
		const models = (options.models || []).map((model) => model.trim()).filter(Boolean);

		if (!this.apiKey) {
			throw new Error('OpenRouter API key not configured');
		}
		if (models.length === 0) {
			throw new Error('OpenRouter transcription models not configured');
		}

		const audioInput = coerceAudioInput(options.audio, options.audioFile);
		const audioFormat = getAudioFormatForInput(audioInput);
		const base64Audio = await encodeAudioToBase64(audioInput);
		const prompt = buildTranscriptionPrompt(options.vocabularyTerms, options.context);
		const promptProvider = prompt
			? {
					...OPENROUTER_NO_DATA_COLLECTION_PROVIDER,
					// Provider-specific fields ride in provider.options keyed by provider
					// slug; only the serving provider's entry is forwarded.
					options: { openai: { prompt }, groq: { prompt } }
				}
			: null;
		// If a provider refuses the prompt option, fall back to plain transcription
		// (today's behavior) rather than failing the request.
		let sendPrompt = promptProvider !== null;
		const deadlineAt =
			options.deadlineMs && options.deadlineMs > 0
				? performance.now() + options.deadlineMs
				: Number.POSITIVE_INFINITY;

		let lastError: Error | null = null;
		let deadlineExceeded = false;

		outer: for (const model of models) {
			for (let attempt = 0; attempt <= maxRetries; attempt++) {
				try {
					if (attempt > 0) {
						const delay = initialRetryDelayMs * Math.pow(2, attempt - 1);
						if (performance.now() + delay + MIN_TRANSCRIPTION_ATTEMPT_MS > deadlineAt) {
							deadlineExceeded = true;
							break outer;
						}
						await sleep(delay);
					}
					const remainingMs = deadlineAt - performance.now();
					if (remainingMs < MIN_TRANSCRIPTION_ATTEMPT_MS) {
						deadlineExceeded = true;
						break outer;
					}

					const response = await this.openRouterClient.callOpenRouterTranscription({
						model,
						inputAudio: {
							data: base64Audio,
							format: audioFormat
						},
						temperature: 0,
						singleAttempt: options.singleAttempt,
						// Integer ms: AbortSignal.timeout rejects fractional delays in Node.
						timeoutMs: Math.floor(Math.min(timeoutMs, remainingMs)),
						provider:
							sendPrompt && promptProvider
								? promptProvider
								: OPENROUTER_NO_DATA_COLLECTION_PROVIDER
					});

					const transcript = response.text?.trim() ?? '';
					if (!transcript && !options.allowEmptyTranscript) {
						throw new Error('OpenRouter returned empty transcript');
					}

					return {
						text: transcript,
						durationMs: Math.round(performance.now() - startTime),
						audioDuration: null,
						model: response.model || model,
						service: 'openrouter',
						requestId: response.requestId
					};
				} catch (error) {
					lastError = error as Error;
					const status = (error as { status?: number } | null)?.status;
					if (
						options.singleAttempt ||
						(options.stopOnProviderLimit && (status === 402 || status === 429))
					) {
						break outer;
					}
					if (sendPrompt && (status === 400 || status === 422)) {
						sendPrompt = false;
						attempt -= 1; // same attempt, no backoff, without the prompt
						continue;
					}

					if (!isRetryableTranscriptionError(error) || attempt === maxRetries) {
						break;
					}
				}
			}
		}

		if (deadlineExceeded && (!lastError || lastError.name === 'TranscriptionTimeoutError')) {
			const timeoutError = new Error('Transcription ran out of time') as Error & {
				name: string;
			};
			timeoutError.name = 'TranscriptionTimeoutError';
			lastError = timeoutError;
		}

		if (this.errorLogger) {
			await this.errorLogger.logAPIError(
				safeLlmErrorForLogging(lastError, 'OpenRouter transcription'),
				OPENROUTER_TRANSCRIPTION_API_URL,
				'POST',
				options.userId,
				{
					operation: 'transcribeAudio',
					errorType: 'openrouter_transcription_failure',
					modelsTried: models.join(', '),
					timeoutMs,
					requestStartedAt: requestStartedAt.toISOString(),
					llmErrorDiagnostic: safeLlmErrorDiagnostic(lastError)
				}
			);
		}

		const terminalError = safeLlmErrorForLogging(lastError, 'OpenRouter transcription');
		const terminalDiagnostic = safeLlmErrorDiagnostic(lastError);
		(terminalError as Error & { cause?: unknown }).cause = {
			llmErrorDiagnostic: terminalDiagnostic
		};
		// Callers branch on HTTP status/code (e.g. /api/transcribe maps 429 and
		// 402 to user-facing messages). Carry the allowlisted values across.
		if (terminalDiagnostic.status !== undefined) {
			(terminalError as Error & { status?: number }).status = terminalDiagnostic.status;
		}
		if (terminalDiagnostic.code !== undefined) {
			(terminalError as Error & { code?: string | number }).code = terminalDiagnostic.code;
		}
		throw terminalError;
	}

	// ============================================
	// STATIC HELPER FOR QUICK PROFILE SELECTION
	// ============================================

	static selectProfile(context: {
		taskCount?: number;
		complexity?: 'simple' | 'moderate' | 'complex';
		priority?: 'speed' | 'quality' | 'cost';
		isProduction?: boolean;
	}): { json: JSONProfile; text: TextProfile } {
		const {
			taskCount = 5,
			complexity = 'moderate',
			priority = 'cost',
			isProduction = true
		} = context;

		// JSON profile selection
		let jsonProfile: JSONProfile = 'balanced';
		if (priority === 'speed' && complexity === 'simple') {
			jsonProfile = 'fast';
		} else if (priority === 'quality' || complexity === 'complex') {
			jsonProfile = isProduction ? 'powerful' : 'balanced';
		} else if (taskCount > 20) {
			jsonProfile = 'balanced'; // DeepSeek handles scale well
		}

		// Text profile selection
		let textProfile: TextProfile = 'balanced';
		if (priority === 'speed') {
			textProfile = 'speed';
		} else if (priority === 'quality') {
			textProfile = isProduction ? 'quality' : 'balanced';
		}

		return { json: jsonProfile, text: textProfile };
	}

	// ============================================
	// STREAMING TEXT METHOD FOR CHAT
	// ============================================

	/**
	 * Stream text responses for chat system with tool support
	 * Returns an async generator for real-time streaming
	 *
	 * WARNING (2026-07-09 diff-audit): the live agentic-chat stream does NOT use
	 * this method — it runs the full override in apps/web
	 * openrouter-v2-service.ts, which carries fixes this base method lacks:
	 * mid-stream error-frame handling (G7/D11), terminal done on streams that
	 * close without [DONE], abort/failure usage logging with token estimates,
	 * provider routing preferences, direct-provider + lane fallbacks, and
	 * reasoning_content/thinking delta channels. Do not point the chat
	 * orchestrator here without porting those first — see
	 * docs/archive/apps/web/docs/technical/audits/AGENTIC_CHAT_V2_SPEED_FIX_PLAN_2026-07-08.md (WP-6).
	 */
	async *streamText(options: {
		messages: Array<{
			role: string;
			content: unknown;
			tool_calls?: any[];
			tool_call_id?: string;
			reasoning_content?: string;
		}>;
		tools?: any[];
		tool_choice?: 'auto' | 'none' | 'required';
		userId: string;
		profile?: TextProfile;
		temperature?: number;
		maxTokens?: number;
		model?: string;
		models?: string[];
		sessionId?: string;
		messageId?: string;
		chatSessionId?: string;
		turnRunId?: string;
		streamRunId?: string;
		clientTurnId?: string;
		signal?: AbortSignal;
		operationType: string;
		/**
		 * OpenRouter provider steering (order / ignore / allow_fallbacks). The
		 * request builder writes the ZDR policy last, so this can't relax it.
		 */
		providerRouting?: JSONRequestOptions['providerRouting'];
		/** OpenRouter reasoning config. Defaults to low effort with tools, provider default
		 * without. Pass `{ enabled: false }` for fast structured answers. */
		reasoning?: unknown;
		// Context tracking for usage logging
		contextType?: string; // e.g., 'project', 'general', 'project_create', 'ontology'
		entityId?: string; // Optional entity ID for additional tracking
		projectId?: string; // Optional project ID for additional tracking
	}): AsyncGenerator<{
		type: 'text' | 'tool_call' | 'done' | 'error' | 'reasoning';
		content?: string;
		tool_call?: any;
		usage?: any;
		error?: string;
		finished_reason?: string;
		model?: string;
		provider?: string;
		request_id?: string;
		requestId?: string;
		system_fingerprint?: string;
		systemFingerprint?: string;
		reasoning_tokens?: number;
		reasoningTokens?: number;
		cache_status?: string;
		cacheStatus?: string;
		// Populated for type: 'reasoning'. Separate channel so reasoning never
		// pollutes the user-visible content buffer. See
		// docs/reports/agentic-chat-session-audit-fantasy-novel-2026-04-17.md.
		reasoning?: string;
		reasoning_details?: unknown[];
	}> {
		this.requireUserId(options.userId, 'streamText');
		const requestStartedAt = new Date();
		const startTime = performance.now();
		const profile = options.profile || 'speed'; // Default to speed for chat

		const needsToolSupport = Array.isArray(options.tools) && options.tools.length > 0;

		// Estimate total input length from all messages
		const totalInputLength = options.messages.reduce(
			(sum, msg) => sum + this.getContentLength(msg.content),
			0
		);
		const estimatedLength = estimateResponseLength(
			totalInputLength > 0 ? 'x'.repeat(totalInputLength) : 'default chat message'
		);

		// Select models optimized for chat streaming
		const profileModels = selectTextModels(
			profile,
			estimatedLength,
			{ maxLatency: 2000 } // Fast response for chat
		);
		const explicitModels = Array.from(
			new Set(
				[options.model, ...(options.models ?? [])]
					.map((model) => (typeof model === 'string' ? model.trim() : ''))
					.filter(Boolean)
			)
		);
		let preferredModels = constrainFreeModelRoute(
			explicitModels.length > 0
				? Array.from(new Set([...explicitModels, ...profileModels]))
				: profileModels
		);

		if (needsToolSupport) {
			preferredModels = ensureToolCompatibleModels(preferredModels);
		}
		const baseModel = preferredModels[0] || LAST_RESORT_MODEL;
		let resolvedModel = baseModel;
		let modelResolvedFromStream = false;
		let resolvedProvider = TEXT_MODELS[resolvedModel]?.provider;
		let providerResolvedFromStream = false;
		let lastRequestApiUrl = this.apiUrl;
		let lastRequestedModel = baseModel;
		let lastRoutingModels = [...preferredModels];
		let requestModelForStartedStream = baseModel;
		let routingModelsForStartedStream = [...preferredModels];
		let startedStreamAttempt = 0;

		try {
			const maxAttempts = Math.max(preferredModels.length, 1);
			const attemptedModels = new Set<string>();
			let response: Response | null = null;
			let lastError: Error | null = null;

			for (let attempt = 0; attempt < maxAttempts; attempt++) {
				const remainingModels = preferredModels.filter(
					(model) => !attemptedModels.has(model)
				);
				const requestedModel = remainingModels[0] || baseModel;
				const routingModels = [
					requestedModel,
					...remainingModels.filter((model) => model !== requestedModel)
				];
				lastRequestedModel = requestedModel;
				lastRoutingModels = routingModels;
				const route = this.resolveProviderRoute(requestedModel);
				lastRequestApiUrl = route.apiUrl;
				const providerLabel = 'OpenRouter';

				const messagesForRequest =
					needsToolSupport && this.isKimiModel(route.requestModel)
						? this.ensureMoonshotReasoningContent(options.messages)
						: options.messages;
				const transforms = needsToolSupport
					? undefined
					: this.resolveTransforms(messagesForRequest);
				const requestTemperature = options.temperature ?? 0.7;
				// Stable per session (never per pass/turn) so multi-pass turns and
				// follow-up turns land on the provider node holding the prompt prefix
				// cache. Regressed in the openrouter-v2 -> smart-llm refactor (D9).
				const cacheAffinityKey = options.chatSessionId || options.sessionId;
				const body: any = buildOpenRouterChatCompletionBody({
					model: route.requestModel,
					messages: messagesForRequest,
					temperature: requestTemperature,
					max_tokens: options.maxTokens ?? 2000,
					stream: true,
					models: routingModels,
					reasoning:
						options.reasoning ??
						(needsToolSupport ? OPENROUTER_TOOL_STREAM_REASONING : undefined),
					transforms,
					stream_options: { include_usage: true },
					session_id: cacheAffinityKey,
					prompt_cache_key: cacheAffinityKey,
					provider: options.providerRouting,
					privacy: this.openRouterPrivacy
				});

				// Add tools if provided
				if (needsToolSupport) {
					body.tools = this.normalizeToolsForRequest(options.tools);
					body.tool_choice = options.tool_choice || 'auto';
				}

				try {
					response = await this.fetchImpl(route.apiUrl, {
						method: 'POST',
						headers: this.buildProviderHeaders(),
						body: JSON.stringify(body),
						signal: options.signal
					});
				} catch (error) {
					lastError = error as Error;
					attemptedModels.add(requestedModel);
					if (attempt < maxAttempts - 1 && shouldFailoverToNextOpenRouterModel(error)) {
						console.warn(`${providerLabel} stream retrying after fetch error`, {
							attempt: attempt + 1,
							maxAttempts,
							model: requestedModel,
							error: safeLlmErrorDiagnostic(lastError)
						});
						continue;
					}
					throw error;
				}

				if (response.ok) {
					requestModelForStartedStream = requestedModel;
					routingModelsForStartedStream = routingModels;
					startedStreamAttempt = attempt + 1;
					resolvedModel = this.canonicalizeModelId(requestedModel);
					resolvedProvider = TEXT_MODELS[resolvedModel]?.provider;
					modelResolvedFromStream = false;
					providerResolvedFromStream = false;
					break;
				}

				const errorText = await response.text();
				const modelAvailabilityError = isOpenRouterModelAvailabilityError({
					status: response.status,
					message: errorText
				});
				const statusError = new Error(
					`${providerLabel} stream request failed (status=${response.status}).`
				) as Error & { status?: number; openrouter?: Record<string, unknown> };
				statusError.name = `${providerLabel}HTTPError`;
				statusError.status = response.status;
				statusError.openrouter = { modelAvailabilityError };
				lastError = statusError;
				attemptedModels.add(requestedModel);

				if (attempt < maxAttempts - 1 && shouldFailoverToNextOpenRouterModel(statusError)) {
					console.warn(`${providerLabel} stream retrying after failure`, {
						attempt: attempt + 1,
						maxAttempts,
						model: requestedModel,
						error: safeLlmErrorDiagnostic(statusError)
					});
					continue;
				}

				yield {
					type: 'error',
					error: safeLlmErrorMessage(statusError, `${providerLabel} stream request`)
				};
				return;
			}

			if (!response || !response.ok) {
				const providerLabel = 'OpenRouter';
				const message = safeLlmErrorMessage(lastError, `${providerLabel} stream request`);
				const operationType =
					options.operationType || this.buildChatStreamOperationType(options.contextType);

				if (this.errorLogger) {
					await this.errorLogger.logAPIError(
						safeLlmErrorForLogging(lastError, `${providerLabel} stream request`),
						lastRequestApiUrl,
						'POST',
						options.userId,
						{
							operation: 'streamText',
							errorType: 'llm_streaming_failure',
							sessionId: options.sessionId,
							messageId: options.messageId,
							statusCode: (lastError as any)?.status ?? response?.status,
							llmErrorDiagnostic: safeLlmErrorDiagnostic(lastError)
						}
					);
				}

				this.usageLogger
					.logUsageToDatabase({
						userId: options.userId,
						operationType,
						modelRequested: lastRequestedModel,
						modelUsed: resolvedModel || lastRequestedModel,
						promptTokens: 0,
						completionTokens: 0,
						totalTokens: 0,
						inputCost: 0,
						outputCost: 0,
						totalCost: 0,
						responseTimeMs: Math.round(performance.now() - startTime),
						requestStartedAt,
						requestCompletedAt: new Date(),
						status:
							safeLlmErrorDiagnostic(lastError).category === 'timeout'
								? 'timeout'
								: 'failure',
						errorMessage: message,
						temperature: options.temperature,
						maxTokens: options.maxTokens,
						profile,
						streaming: true,
						projectId: options.projectId || options.entityId,
						chatSessionId: options.chatSessionId || options.sessionId,
						turnRunId: options.turnRunId,
						streamRunId: options.streamRunId,
						clientTurnId: options.clientTurnId,
						metadata: {
							sessionId: options.sessionId,
							turnRunId: options.turnRunId,
							streamRunId: options.streamRunId,
							clientTurnId: options.clientTurnId,
							messageId: options.messageId,
							contextType: options.contextType,
							entityId: options.entityId,
							modelResolvedFromStream,
							providerResolvedFromStream,
							modelRequested: lastRequestedModel,
							modelsAttempted: lastRoutingModels,
							statusCode: (lastError as any)?.status ?? response?.status,
							llmErrorDiagnostic: safeLlmErrorDiagnostic(lastError)
						}
					})
					.catch((err) =>
						console.error('Failed to log error:', safeLlmErrorDiagnostic(err))
					);

				yield {
					type: 'error',
					error: message
				};
				return;
			}

			const responseRequestId =
				response.headers.get('x-request-id') ||
				response.headers.get('x-openrouter-request-id') ||
				response.headers.get('msh-request-id') ||
				undefined;
			const responseModelHeader =
				response.headers.get('x-openrouter-model') ||
				response.headers.get('x-model') ||
				response.headers.get('msh-model') ||
				undefined;
			const responseProviderHeader =
				response.headers.get('x-openrouter-provider') ||
				response.headers.get('x-provider') ||
				response.headers.get('msh-provider') ||
				undefined;
			const responseSystemFingerprintHeader =
				response.headers.get('x-openrouter-system-fingerprint') || undefined;

			if (typeof responseModelHeader === 'string' && responseModelHeader.trim().length > 0) {
				resolvedModel = this.canonicalizeModelId(responseModelHeader.trim());
				modelResolvedFromStream = true;
			}
			if (
				typeof responseProviderHeader === 'string' &&
				responseProviderHeader.trim().length > 0
			) {
				resolvedProvider = responseProviderHeader.trim();
				providerResolvedFromStream = true;
			}

			// Process SSE stream
			const reader = response.body?.getReader();
			if (!reader) {
				const operationType =
					options.operationType || this.buildChatStreamOperationType(options.contextType);

				if (this.errorLogger) {
					await this.errorLogger.logAPIError(
						'No response stream available',
						lastRequestApiUrl,
						'POST',
						options.userId,
						{
							operation: 'streamText',
							errorType: 'llm_streaming_failure',
							sessionId: options.sessionId,
							messageId: options.messageId
						}
					);
				}

				this.usageLogger
					.logUsageToDatabase({
						userId: options.userId,
						operationType,
						modelRequested: requestModelForStartedStream,
						modelUsed: resolvedModel || requestModelForStartedStream,
						promptTokens: 0,
						completionTokens: 0,
						totalTokens: 0,
						inputCost: 0,
						outputCost: 0,
						totalCost: 0,
						responseTimeMs: Math.round(performance.now() - startTime),
						requestStartedAt,
						requestCompletedAt: new Date(),
						status: 'failure',
						errorMessage: 'No response stream available',
						temperature: options.temperature,
						maxTokens: options.maxTokens,
						profile,
						streaming: true,
						projectId: options.projectId || options.entityId,
						chatSessionId: options.chatSessionId || options.sessionId,
						turnRunId: options.turnRunId,
						streamRunId: options.streamRunId,
						clientTurnId: options.clientTurnId,
						metadata: {
							sessionId: options.sessionId,
							turnRunId: options.turnRunId,
							streamRunId: options.streamRunId,
							clientTurnId: options.clientTurnId,
							messageId: options.messageId,
							contextType: options.contextType,
							entityId: options.entityId,
							modelResolvedFromStream,
							providerResolvedFromStream,
							modelRequested: requestModelForStartedStream,
							modelsAttempted: routingModelsForStartedStream,
							attempts: startedStreamAttempt || 1
						}
					})
					.catch((err) =>
						console.error('Failed to log error:', safeLlmErrorDiagnostic(err))
					);

				yield {
					type: 'error',
					error: 'No response stream available'
				};
				return;
			}

			const decoder = new TextDecoder();
			let buffer = '';
			const toolCallAssembler = new ToolCallAssembler({
				profile: resolveToolCallAssemblerProfile(resolvedProvider, resolvedModel),
				isCompleteJSON: (value) => this.isCompleteJSON(value)
			});
			let usage: any = null;
			const thinkingState = createThinkingTokenState();
			let linesSinceYield = 0;
			let lastYieldAt = Date.now();
			let streamRequestId: string | undefined = responseRequestId;
			let streamSystemFingerprint: string | undefined = responseSystemFingerprintHeader;
			let terminalFinishReason: string | undefined;

			// Debug instrumentation for reasoning / content channel attribution.
			// Enable explicitly in non-production environments. Only aggregate key
			// shapes and byte counts are retained; raw content, reasoning, tool args,
			// and stable request/user identifiers never enter the dump.
			const streamDebugEnabled =
				typeof process !== 'undefined' &&
				process.env.NODE_ENV !== 'production' &&
				process.env.LLM_STREAM_DEBUG === '1';
			const streamDebugStats: {
				chunkCount: number;
				contentChunks: number;
				contentChars: number;
				reasoningChunks: number;
				reasoningChars: number;
				reasoningDetailsChunks: number;
				reasoningDetailsItems: number;
				toolCallChunks: number;
				otherChunks: number;
				deltaKeyShapes: Record<string, number>;
			} = {
				chunkCount: 0,
				contentChunks: 0,
				contentChars: 0,
				reasoningChunks: 0,
				reasoningChars: 0,
				reasoningDetailsChunks: 0,
				reasoningDetailsItems: 0,
				toolCallChunks: 0,
				otherChunks: 0,
				deltaKeyShapes: {}
			};

			while (true) {
				const { done, value } = await reader.read();
				if (done) break;

				buffer += decoder.decode(value, { stream: true });
				const lines = buffer.split('\n');
				buffer = lines.pop() || '';

				for (const line of lines) {
					if (!line.trim() || !line.startsWith('data:')) continue;

					const data = line.slice(5).trimStart(); // Remove 'data:' prefix
					if (data === '[DONE]') {
						const trailingText = flushThinkingTokens(thinkingState);
						if (trailingText) yield { type: 'text', content: trailingText };
						// Stream completed
						const duration = performance.now() - startTime;
						const requestCompletedAt = new Date();

						const pendingToolCalls = toolCallAssembler.hasPending()
							? toolCallAssembler.drain()
							: [];
						for (const pending of pendingToolCalls) {
							if (!pending?.function?.name) continue;
							const shouldEmit =
								terminalFinishReason === 'tool_calls' ||
								this.isCompleteToolCallForFallbackEmission(pending);
							if (!shouldEmit) continue;
							if (this.shouldLogKimiToolCalls(resolvedModel, needsToolSupport)) {
								void this.writeKimiToolCallLog({
									model: resolvedModel,
									provider: resolvedProvider,
									toolCall: pending
								});
							}
							yield {
								type: 'tool_call',
								tool_call: pending
							};
						}

						// Log usage if available
						if (usage) {
							const actualModel =
								resolvedModel || preferredModels[0] || LAST_RESORT_MODEL;
							const pricing = resolveModelPricingProfile(actualModel, [
								requestModelForStartedStream,
								...routingModelsForStartedStream
							]);
							const modelConfig = pricing?.profile;
							const inputCost = modelConfig
								? ((usage.prompt_tokens || 0) / 1_000_000) * modelConfig.cost
								: 0;
							const outputCost = modelConfig
								? ((usage.completion_tokens || 0) / 1_000_000) *
									modelConfig.outputCost
								: 0;
							const provider = resolvedProvider ?? modelConfig?.provider;

							// Log to database (async, non-blocking)
							// Build operation type with context: chat_stream_${contextType}
							const operationType =
								options.operationType ||
								this.buildChatStreamOperationType(options.contextType);
							const cacheStatus = this.describePromptCacheStatus(usage);
							const openrouterFields = this.extractOpenRouterUsageFields(usage);

							this.usageLogger
								.logUsageToDatabase({
									userId: options.userId,
									operationType,
									modelRequested: requestModelForStartedStream,
									modelUsed: actualModel,
									provider,
									promptTokens: usage.prompt_tokens || 0,
									completionTokens: usage.completion_tokens || 0,
									totalTokens: usage.total_tokens || 0,
									inputCost,
									outputCost,
									totalCost: inputCost + outputCost,
									responseTimeMs: Math.round(duration),
									requestStartedAt,
									requestCompletedAt,
									status: 'success',
									temperature: options.temperature,
									maxTokens: options.maxTokens,
									profile,
									streaming: true,
									projectId: options.projectId,
									chatSessionId: options.chatSessionId || options.sessionId,
									turnRunId: options.turnRunId,
									streamRunId: options.streamRunId,
									clientTurnId: options.clientTurnId,
									openrouterCacheStatus: cacheStatus,
									reasoningTokens: openrouterFields.reasoningTokens,
									cachedPromptTokens: openrouterFields.cachedPromptTokens,
									cacheWriteTokens: openrouterFields.cacheWriteTokens,
									openrouterUsageCost: openrouterFields.openrouterUsageCost,
									openrouterByok: openrouterFields.openrouterByok,
									openrouterUpstreamInferenceCost:
										openrouterFields.openrouterUpstreamInferenceCost,
									metadata: {
										sessionId: options.sessionId,
										turnRunId: options.turnRunId,
										streamRunId: options.streamRunId,
										clientTurnId: options.clientTurnId,
										messageId: options.messageId,
										hasTools: !!options.tools,
										contextType: options.contextType,
										entityId: options.entityId,
										modelResolvedFromStream,
										providerResolvedFromStream,
										modelRequested: requestModelForStartedStream,
										modelsAttempted: routingModelsForStartedStream,
										attempts: startedStreamAttempt || 1,
										pricingModel: pricing?.modelId ?? null
									}
								})
								.catch((err) =>
									console.error(
										'Failed to log usage:',
										safeLlmErrorDiagnostic(err)
									)
								);
						}

						const reasoningTokens =
							typeof usage?.completion_tokens_details?.reasoning_tokens ===
								'number' &&
							Number.isFinite(usage.completion_tokens_details.reasoning_tokens)
								? usage.completion_tokens_details.reasoning_tokens
								: undefined;
						const cacheStatus = this.describePromptCacheStatus(usage);

						if (streamDebugEnabled) {
							void this.writeStreamDebugSummary({
								model: resolvedModel,
								provider: resolvedProvider,
								contextType: options.contextType,
								finishedReason: terminalFinishReason ?? 'stop',
								usageReasoningTokens: reasoningTokens,
								stats: streamDebugStats
							});
						}

						yield {
							type: 'done',
							usage,
							finished_reason: terminalFinishReason ?? 'stop',
							model: resolvedModel,
							provider: resolvedProvider,
							request_id: streamRequestId,
							requestId: streamRequestId,
							system_fingerprint: streamSystemFingerprint,
							systemFingerprint: streamSystemFingerprint,
							reasoning_tokens: reasoningTokens,
							reasoningTokens,
							cache_status: cacheStatus,
							cacheStatus
						};
						break;
					}

					try {
						const chunk = JSON.parse(data);

						if (typeof chunk?.id === 'string' && chunk.id.trim().length > 0) {
							streamRequestId = chunk.id;
						}
						if (
							typeof chunk?.system_fingerprint === 'string' &&
							chunk.system_fingerprint.trim().length > 0
						) {
							streamSystemFingerprint = chunk.system_fingerprint;
						}

						if (typeof chunk?.model === 'string' && chunk.model.trim().length > 0) {
							resolvedModel = this.canonicalizeModelId(chunk.model);
							modelResolvedFromStream = true;
							if (!providerResolvedFromStream) {
								resolvedProvider =
									TEXT_MODELS[resolvedModel]?.provider ?? resolvedProvider;
							}
							toolCallAssembler.setProfile(
								resolveToolCallAssemblerProfile(resolvedProvider, resolvedModel)
							);
						}
						if (
							typeof chunk?.provider === 'string' &&
							chunk.provider.trim().length > 0
						) {
							resolvedProvider = chunk.provider;
							providerResolvedFromStream = true;
							toolCallAssembler.setProfile(
								resolveToolCallAssemblerProfile(resolvedProvider, resolvedModel)
							);
						}

						// OpenAI-compatible include_usage streams send the final usage
						// payload as its own chunk with choices: [] just before [DONE].
						if (chunk.usage && typeof chunk.usage === 'object') {
							usage = chunk.usage;
						}

						// Handle different chunk types
						if (chunk.choices && chunk.choices[0]) {
							const choice = chunk.choices[0];
							const delta = choice.delta;
							if (
								typeof choice.finish_reason === 'string' &&
								choice.finish_reason.trim().length > 0
							) {
								terminalFinishReason = choice.finish_reason;
							}

							// Debug: record which fields this delta carried. The
							// shape key is a sorted, deduped list of delta keys
							// so we can quickly see things like "content" vs
							// "reasoning" vs "content+reasoning".
							if (streamDebugEnabled && delta && typeof delta === 'object') {
								streamDebugStats.chunkCount++;
								const keys = Object.keys(delta)
									.filter(
										(k) =>
											(delta as any)[k] !== null &&
											(delta as any)[k] !== undefined
									)
									.sort();
								const shapeKey = keys.length > 0 ? keys.join('+') : '<empty>';
								streamDebugStats.deltaKeyShapes[shapeKey] =
									(streamDebugStats.deltaKeyShapes[shapeKey] ?? 0) + 1;
							}

							if (delta.content) {
								const { text: filteredContent } = normalizeStreamingContent(
									delta.content,
									thinkingState
								);

								if (streamDebugEnabled) {
									streamDebugStats.contentChunks++;
									streamDebugStats.contentChars +=
										typeof filteredContent === 'string'
											? filteredContent.length
											: 0;
								}

								if (filteredContent) {
									yield {
										type: 'text',
										content: filteredContent
									};
								}
							}

							// Reasoning channel: OpenRouter exposes reasoning in two
							// shapes depending on the upstream model.
							//   - delta.reasoning: flat string (Grok, some OpenAI)
							//   - delta.reasoning_details: typed array
							//       [{type:"reasoning.text", text, id, format, ...}]
							// We capture both as a separate event so the orchestrator
							// never merges them into the user-visible content buffer.
							const rawReasoning = (delta as { reasoning?: unknown }).reasoning;
							const rawReasoningDetails = (delta as { reasoning_details?: unknown })
								.reasoning_details;
							const reasoningString =
								typeof rawReasoning === 'string' && rawReasoning.length > 0
									? rawReasoning
									: undefined;
							const reasoningDetailsArray =
								Array.isArray(rawReasoningDetails) && rawReasoningDetails.length > 0
									? (rawReasoningDetails as unknown[])
									: undefined;
							if (reasoningString || reasoningDetailsArray) {
								if (streamDebugEnabled) {
									if (reasoningString) {
										streamDebugStats.reasoningChunks++;
										streamDebugStats.reasoningChars += reasoningString.length;
									}
									if (reasoningDetailsArray) {
										streamDebugStats.reasoningDetailsChunks++;
										streamDebugStats.reasoningDetailsItems +=
											reasoningDetailsArray.length;
									}
								}
								yield {
									type: 'reasoning',
									reasoning: reasoningString,
									reasoning_details: reasoningDetailsArray
								};
							}

							if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) {
								if (streamDebugEnabled) {
									streamDebugStats.toolCallChunks++;
								}
								for (const toolCallDelta of delta.tool_calls) {
									if (!toolCallDelta) continue;
									toolCallAssembler.ingest(toolCallDelta);
								}
							}

							if (choice.finish_reason === 'tool_calls') {
								for (const pending of toolCallAssembler.drain()) {
									if (!pending?.function?.name) continue;
									if (
										this.shouldLogKimiToolCalls(resolvedModel, needsToolSupport)
									) {
										void this.writeKimiToolCallLog({
											model: resolvedModel,
											provider: resolvedProvider,
											toolCall: pending
										});
									}
									yield {
										type: 'tool_call',
										tool_call: pending
									};
								}
							}

							// Track usage
							if (choice.usage && typeof choice.usage === 'object') {
								usage = choice.usage;
							}
						}
					} catch (parseError) {
						console.error(
							'Failed to parse SSE chunk:',
							safeLlmErrorDiagnostic(parseError)
						);
						// Continue processing other chunks
					}

					linesSinceYield++;
					if (linesSinceYield >= 64 || Date.now() - lastYieldAt >= 16) {
						await this.yieldToEventLoop();
						linesSinceYield = 0;
						lastYieldAt = Date.now();
					}
				}
			}
			const trailingText = flushThinkingTokens(thinkingState);
			if (trailingText) yield { type: 'text', content: trailingText };
		} catch (error) {
			if (this.isAbortError(error)) {
				return;
			}

			const duration = performance.now() - startTime;
			const requestCompletedAt = new Date();

			const safeErrorDiagnostic = safeLlmErrorDiagnostic(error);
			const safeErrorMessage = safeLlmErrorMessage(error, 'LLM streaming');
			console.error('Streaming failed:', safeErrorDiagnostic);

			// Log error
			if (this.errorLogger) {
				await this.errorLogger.logAPIError(
					safeLlmErrorForLogging(error, 'LLM streaming'),
					lastRequestApiUrl,
					'POST',
					options.userId,
					{
						operation: 'streamText',
						errorType: 'llm_streaming_failure',
						sessionId: options.sessionId,
						messageId: options.messageId,
						llmErrorDiagnostic: safeErrorDiagnostic
					}
				);
			}

			// Log failure with context-aware operation type
			const operationType =
				options.operationType || this.buildChatStreamOperationType(options.contextType);
			const requestModelForFailureLog =
				startedStreamAttempt > 0 ? requestModelForStartedStream : lastRequestedModel;
			const routingModelsForFailureLog =
				startedStreamAttempt > 0 ? routingModelsForStartedStream : lastRoutingModels;

			this.usageLogger
				.logUsageToDatabase({
					userId: options.userId,
					operationType,
					modelRequested: requestModelForFailureLog,
					modelUsed: resolvedModel || requestModelForFailureLog,
					promptTokens: 0,
					completionTokens: 0,
					totalTokens: 0,
					inputCost: 0,
					outputCost: 0,
					totalCost: 0,
					responseTimeMs: Math.round(duration),
					requestStartedAt,
					requestCompletedAt,
					status: 'failure',
					errorMessage: safeErrorMessage,
					temperature: options.temperature,
					maxTokens: options.maxTokens,
					profile,
					streaming: true,
					projectId: options.projectId || options.entityId,
					chatSessionId: options.chatSessionId || options.sessionId,
					turnRunId: options.turnRunId,
					streamRunId: options.streamRunId,
					clientTurnId: options.clientTurnId,
					metadata: {
						sessionId: options.sessionId,
						turnRunId: options.turnRunId,
						streamRunId: options.streamRunId,
						clientTurnId: options.clientTurnId,
						messageId: options.messageId,
						contextType: options.contextType,
						entityId: options.entityId,
						modelResolvedFromStream,
						providerResolvedFromStream,
						modelRequested: requestModelForFailureLog,
						modelsAttempted: routingModelsForFailureLog,
						attempts: startedStreamAttempt || 1
					}
				})
				.catch((err) => console.error('Failed to log error:', safeLlmErrorDiagnostic(err)));

			yield {
				type: 'error',
				error: safeErrorMessage
			};
		}
	}

	private isAbortError(error: unknown): boolean {
		if (!error || typeof error !== 'object') {
			return false;
		}
		const maybeError = error as { name?: string; message?: string };
		return (
			maybeError.name === 'AbortError' ||
			(typeof maybeError.message === 'string' &&
				maybeError.message.toLowerCase().includes('aborted'))
		);
	}

	private isKimiExperimentModel(model?: string): boolean {
		if (!model) return false;
		const normalized = model.toLowerCase();
		return (
			normalized.startsWith(KIMI_K3_MODEL) ||
			normalized.startsWith('kimi-k3') ||
			normalized.startsWith(KIMI_CODING_MODEL) ||
			normalized.startsWith('kimi-k2.7-code') ||
			normalized.startsWith('kimi-k2-7-code') ||
			normalized.startsWith(KIMI_EXPERIMENT_MODEL) ||
			normalized.startsWith('kimi-k2.6') ||
			normalized.startsWith('kimi-k2-6')
		);
	}

	private shouldLogKimiToolCalls(model: string | undefined, hasTools: boolean): boolean {
		return (
			hasTools &&
			typeof process !== 'undefined' &&
			process.env.NODE_ENV !== 'production' &&
			process.env.KIMI_TOOL_CALL_LOG === '1' &&
			this.isKimiExperimentModel(model)
		);
	}

	private async writeKimiToolCallLog(payload: {
		model?: string;
		provider?: string;
		toolCall: unknown;
	}): Promise<void> {
		if (typeof process === 'undefined' || !process.versions || !process.versions.node) {
			return;
		}

		try {
			const [{ appendFile, mkdir, access, chmod, readdir, unlink }, path] = await Promise.all(
				[import('node:fs/promises'), import('node:path')]
			);

			const exists = async (target: string): Promise<boolean> => {
				try {
					await access(target);
					return true;
				} catch {
					return false;
				}
			};

			const resolveBaseDir = async (): Promise<string> => {
				const override =
					process.env.KIMI_TOOL_CALL_LOG_DIR || process.env.BUILDOS_PROMPT_DUMPS_DIR;
				if (override) {
					return path.resolve(override);
				}

				const markers = ['pnpm-workspace.yaml', 'turbo.json', '.git'];
				let current = process.cwd();
				for (let i = 0; i < 8; i++) {
					for (const marker of markers) {
						if (await exists(path.join(current, marker))) {
							return path.join(current, 'apps', 'web', '.prompt-dumps');
						}
					}
					const parent = path.dirname(current);
					if (parent === current) break;
					current = parent;
				}

				return path.resolve(process.cwd(), 'apps', 'web', '.prompt-dumps');
			};

			const baseDir = await resolveBaseDir();
			await mkdir(baseDir, { recursive: true, mode: 0o700 });
			await chmod(baseDir, 0o700);

			const date = new Date();
			const dateStamp = date.toISOString().slice(0, 10);
			const configuredRetentionDays = Number.parseInt(
				process.env.KIMI_TOOL_CALL_LOG_RETENTION_DAYS ?? '',
				10
			);
			const retentionDays =
				Number.isSafeInteger(configuredRetentionDays) && configuredRetentionDays > 0
					? Math.min(configuredRetentionDays, 30)
					: 2;
			const cutoff = new Date(date);
			cutoff.setUTCDate(cutoff.getUTCDate() - (retentionDays - 1));
			const cutoffDateStamp = cutoff.toISOString().slice(0, 10);
			for (const entry of await readdir(baseDir, { withFileTypes: true })) {
				const match = entry.isFile()
					? entry.name.match(/^kimi-tool-calls-(\d{4}-\d{2}-\d{2})\.jsonl$/)
					: null;
				if (match?.[1] && match[1] < cutoffDateStamp) {
					await unlink(path.join(baseDir, entry.name));
				}
			}
			const filePath = path.join(baseDir, `kimi-tool-calls-${dateStamp}.jsonl`);
			const toolCall =
				payload.toolCall && typeof payload.toolCall === 'object'
					? (payload.toolCall as Record<string, unknown>)
					: null;
			const fn =
				toolCall?.function && typeof toolCall.function === 'object'
					? (toolCall.function as Record<string, unknown>)
					: null;
			const rawArguments = fn?.arguments;
			let argumentChars = 0;
			let argumentsJsonValid: boolean | null = null;
			if (typeof rawArguments === 'string') {
				argumentChars = rawArguments.length;
				try {
					JSON.parse(rawArguments);
					argumentsJsonValid = true;
				} catch {
					argumentsJsonValid = false;
				}
			} else if (rawArguments !== undefined) {
				argumentChars = JSON.stringify(rawArguments).length;
				argumentsJsonValid = true;
			}
			const record = {
				timestamp: date.toISOString(),
				model: payload.model ?? null,
				provider: payload.provider ?? null,
				toolName: typeof fn?.name === 'string' ? fn.name : null,
				argumentChars,
				argumentsJsonValid
			};

			await appendFile(filePath, `${JSON.stringify(record)}\n`, {
				encoding: 'utf8',
				mode: 0o600
			});
			await chmod(filePath, 0o600);
			if (process.env.KIMI_TOOL_CALL_LOG_DEBUG === '1') {
				console.debug('[SmartLLMService] Logged Kimi tool call', {
					baseDir,
					filePath
				});
			}
		} catch (e) {
			// Ignore logging failures to avoid disrupting streaming.
			if (process.env.KIMI_TOOL_CALL_LOG_DEBUG === '1') {
				console.warn(
					'[SmartLLMService] Failed to log Kimi tool call',
					safeLlmErrorDiagnostic(e)
				);
			}
		}
	}

	/**
	 * LLM stream debug summary writer.
	 *
	 * Enabled explicitly in non-production with LLM_STREAM_DEBUG=1. Writes one JSONL line per
	 * completed stream to apps/web/.prompt-dumps/llm-stream-deltas-<date>.jsonl
	 * and also logs a compact summary to the console. Purpose: see exactly
	 * which delta channel a provider is using (content vs reasoning vs
	 * reasoning_details). Useful for diagnosing cases like Grok-4.1-fast
	 * routing its "thinking" prose through delta.content.
	 */
	private async writeStreamDebugSummary(payload: {
		model?: string;
		provider?: string;
		contextType?: string;
		finishedReason?: string;
		usageReasoningTokens?: number;
		stats: {
			chunkCount: number;
			contentChunks: number;
			contentChars: number;
			reasoningChunks: number;
			reasoningChars: number;
			reasoningDetailsChunks: number;
			reasoningDetailsItems: number;
			toolCallChunks: number;
			otherChunks: number;
			deltaKeyShapes: Record<string, number>;
		};
	}): Promise<void> {
		if (
			typeof process === 'undefined' ||
			process.env.NODE_ENV === 'production' ||
			process.env.LLM_STREAM_DEBUG !== '1'
		) {
			return;
		}
		try {
			// Always emit a compact console summary so developers can read it
			// without opening a file.
			console.debug('[LLM_STREAM_DEBUG] stream complete', {
				model: payload.model,
				provider: payload.provider,
				contextType: payload.contextType,
				finishedReason: payload.finishedReason,
				chunks: payload.stats.chunkCount,
				content: {
					chunks: payload.stats.contentChunks,
					chars: payload.stats.contentChars
				},
				reasoning: {
					chunks: payload.stats.reasoningChunks,
					chars: payload.stats.reasoningChars
				},
				reasoningDetails: {
					chunks: payload.stats.reasoningDetailsChunks,
					items: payload.stats.reasoningDetailsItems
				},
				deltaKeyShapes: payload.stats.deltaKeyShapes,
				usageReasoningTokens: payload.usageReasoningTokens
			});
		} catch {
			// swallow
		}

		if (typeof process === 'undefined' || !process.versions || !process.versions.node) {
			return;
		}

		try {
			const [{ appendFile, mkdir, access, chmod, readdir, unlink }, path] = await Promise.all(
				[import('node:fs/promises'), import('node:path')]
			);

			const exists = async (target: string): Promise<boolean> => {
				try {
					await access(target);
					return true;
				} catch {
					return false;
				}
			};

			const resolveBaseDir = async (): Promise<string> => {
				const override =
					process.env.LLM_STREAM_DEBUG_DIR || process.env.BUILDOS_PROMPT_DUMPS_DIR;
				if (override) {
					return path.resolve(override);
				}
				const markers = ['pnpm-workspace.yaml', 'turbo.json', '.git'];
				let current = process.cwd();
				for (let i = 0; i < 8; i++) {
					for (const marker of markers) {
						if (await exists(path.join(current, marker))) {
							return path.join(current, 'apps', 'web', '.prompt-dumps');
						}
					}
					const parent = path.dirname(current);
					if (parent === current) break;
					current = parent;
				}
				return path.resolve(process.cwd(), 'apps', 'web', '.prompt-dumps');
			};

			const baseDir = await resolveBaseDir();
			await mkdir(baseDir, { recursive: true, mode: 0o700 });
			await chmod(baseDir, 0o700);
			const date = new Date();
			const dateStamp = date.toISOString().slice(0, 10);
			const requestedRetentionDays = Number.parseInt(
				process.env.LLM_STREAM_DEBUG_RETENTION_DAYS ?? '',
				10
			);
			const retentionDays = Number.isFinite(requestedRetentionDays)
				? Math.min(30, Math.max(1, requestedRetentionDays))
				: 2;
			const cutoff = date.getTime() - retentionDays * 24 * 60 * 60 * 1000;
			const filePattern = /^llm-stream-deltas-(\d{4}-\d{2}-\d{2})\.jsonl$/;
			for (const entry of await readdir(baseDir)) {
				const match = filePattern.exec(entry);
				if (!match) continue;
				const timestamp = Date.parse(`${match[1]}T00:00:00.000Z`);
				if (Number.isFinite(timestamp) && timestamp < cutoff) {
					await unlink(path.join(baseDir, entry)).catch(() => undefined);
				}
			}
			const filePath = path.join(baseDir, `llm-stream-deltas-${dateStamp}.jsonl`);
			const record = {
				timestamp: date.toISOString(),
				model: payload.model ?? null,
				provider: payload.provider ?? null,
				contextType: payload.contextType ?? null,
				finishedReason: payload.finishedReason ?? null,
				usageReasoningTokens: payload.usageReasoningTokens ?? null,
				stats: {
					chunkCount: payload.stats.chunkCount,
					contentChunks: payload.stats.contentChunks,
					contentChars: payload.stats.contentChars,
					reasoningChunks: payload.stats.reasoningChunks,
					reasoningChars: payload.stats.reasoningChars,
					reasoningDetailsChunks: payload.stats.reasoningDetailsChunks,
					reasoningDetailsItems: payload.stats.reasoningDetailsItems,
					toolCallChunks: payload.stats.toolCallChunks,
					otherChunks: payload.stats.otherChunks,
					deltaKeyShapes: payload.stats.deltaKeyShapes
				}
			};
			await appendFile(filePath, `${JSON.stringify(record)}\n`, {
				encoding: 'utf8',
				mode: 0o600
			});
			await chmod(filePath, 0o600);
		} catch (e) {
			console.warn(
				'[LLM_STREAM_DEBUG] Failed to write debug summary',
				safeLlmErrorDiagnostic(e)
			);
		}
	}

	private isCompleteToolCallForFallbackEmission(toolCall: any): boolean {
		if (!toolCall || typeof toolCall !== 'object') return false;
		const fn = toolCall.function;
		if (!fn || typeof fn !== 'object') return false;
		if (typeof fn.name !== 'string' || fn.name.trim().length === 0) return false;

		const args = fn.arguments;
		if (typeof args === 'string') {
			const trimmed = args.trim();
			return trimmed.length > 0 && this.isCompleteJSON(trimmed);
		}
		return Boolean(args && typeof args === 'object');
	}

	private normalizeToolsForRequest(tools: any[] | undefined): any[] {
		if (!Array.isArray(tools) || tools.length === 0) {
			return [];
		}

		const normalized = tools
			.map((tool) => {
				if (!tool || typeof tool !== 'object') {
					return null;
				}

				if (tool.type === 'function' && tool.function?.name) {
					return {
						type: 'function',
						function: {
							name: tool.function.name,
							description: tool.function.description ?? '',
							parameters: tool.function.parameters ?? {
								type: 'object',
								properties: {}
							}
						}
					};
				}

				const name =
					typeof tool.name === 'string'
						? tool.name
						: typeof tool.function?.name === 'string'
							? tool.function.name
							: '';
				if (!name) {
					return null;
				}

				const description =
					typeof tool.description === 'string'
						? tool.description
						: typeof tool.function?.description === 'string'
							? tool.function.description
							: '';
				const parameters =
					tool.parameters && typeof tool.parameters === 'object'
						? tool.parameters
						: tool.function?.parameters && typeof tool.function.parameters === 'object'
							? tool.function.parameters
							: { type: 'object', properties: {} };

				return {
					type: 'function',
					function: {
						name,
						description,
						parameters
					}
				};
			})
			.filter(Boolean);

		return normalized.length > 0 ? (normalized as any[]) : tools;
	}

	/**
	 * Check if a string is complete valid JSON
	 */
	private isCompleteJSON(str: string): boolean {
		try {
			JSON.parse(str);
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * Build the operation type string for chat streaming based on context
	 *
	 * Format: chat_stream_${contextType}
	 * Examples:
	 *   - chat_stream_general
	 *   - chat_stream_project
	 *   - chat_stream_project_create
	 *   - chat_stream_project_task
	 *   - chat_stream_global
	 */
	private buildChatStreamOperationType(contextType?: string): string {
		if (!contextType) {
			return 'chat_stream';
		}

		// Normalize context type to lowercase and replace any invalid characters
		const normalizedContext = contextType.toLowerCase().replace(/[^a-z0-9_]/g, '_');

		return `chat_stream_${normalizedContext}`;
	}
}
