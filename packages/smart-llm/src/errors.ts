// packages/smart-llm/src/errors.ts

import type { OpenRouterMessageContentSummary, OpenRouterResponse } from './types';

export class LLMRequestTimeoutError extends Error {
	public override name = 'LLMRequestTimeoutError';

	constructor(
		public readonly timeoutMs: number,
		public readonly requestedModel: string,
		public openrouter?: { generationId: string | null }
	) {
		super(`LLM request timed out after ${timeoutMs}ms (${requestedModel})`);
	}
}

export class LLMRequestCancelledError extends Error {
	public override name = 'LLMRequestCancelledError';

	constructor(public readonly reason: string) {
		super(`LLM request cancelled: ${reason}`);
	}
}

export class OpenRouterEmptyContentError extends Error {
	public override name = 'OpenRouterEmptyContentError';
	public details: Record<string, unknown>;

	constructor(message: string, details: Record<string, unknown>) {
		super(message);
		this.details = details;
	}
}

/**
 * Text that stopped at `max_tokens` (`finish_reason: 'length'`). A fragment is
 * not an answer: 2026-09-25 prod shipped 22 of 22 daily-brief executive
 * summaries cut mid-sentence because reasoning spent the 600-token budget and
 * `generateText` returned the ~20 visible tokens as success. Subclassing the
 * empty-content error keeps its retry and diagnostic handling.
 */
export class OpenRouterTruncatedContentError extends OpenRouterEmptyContentError {
	public override name = 'OpenRouterTruncatedContentError';
}

export function buildOpenRouterTruncatedContentError(params: {
	operation: string;
	requestedModel: string;
	response: OpenRouterResponse;
	visibleTextLength: number;
}): OpenRouterTruncatedContentError {
	const { operation, requestedModel, response, visibleTextLength } = params;
	const actualModel = response.model || requestedModel;
	const completionTokens = response.usage?.completion_tokens ?? null;
	const reasoningTokens = response.usage?.completion_tokens_details?.reasoning_tokens ?? null;
	return new OpenRouterTruncatedContentError(
		`OpenRouter output hit max_tokens (finish_reason=length, model=${actualModel}, provider=${response.provider ?? 'unknown'}, completion_tokens=${completionTokens ?? 'unknown'}, reasoning_tokens=${reasoningTokens ?? 'unknown'}, requestId=${response.id})`,
		{
			operation,
			requestedModel,
			actualModel,
			provider: response.provider ?? null,
			requestId: response.id ?? null,
			inferredCause: 'truncated_at_max_tokens',
			finishReason: 'length',
			visibleTextLength,
			usage: {
				completion_tokens: completionTokens,
				reasoning_tokens: reasoningTokens
			}
		}
	);
}

export type SafeLlmErrorDiagnostic = {
	name: string;
	category:
		| 'cancelled'
		| 'timeout'
		| 'rate_limited'
		| 'client_error'
		| 'server_error'
		| 'network_error'
		| 'invalid_response'
		| 'provider_error';
	status?: number;
	code?: string | number;
};

const SAFE_LLM_ERROR_NAMES = new Set([
	'AbortError',
	'Error',
	'FetchError',
	'LLMRequestCancelledError',
	'LLMRequestTimeoutError',
	'OpenRouterEmptyContentError',
	'OpenRouterHTTPError',
	'OpenRouterTruncatedContentError',
	'SyntaxError',
	'TimeoutError',
	'TranscriptionTimeoutError',
	'TypeError'
]);
const SAFE_LLM_ERROR_CODES = new Set([
	'ABORT_ERR',
	'EAI_AGAIN',
	'ECONNREFUSED',
	'ECONNRESET',
	'ENOTFOUND',
	'ETIMEDOUT',
	'UND_ERR_ABORTED',
	'UND_ERR_CONNECT_TIMEOUT',
	'UND_ERR_HEADERS_TIMEOUT',
	'UND_ERR_SOCKET',
	'insufficient_quota',
	'invalid_request_error',
	'model_not_found',
	'rate_limit_exceeded'
]);
const SAFE_LLM_NETWORK_CODES = new Set([
	'EAI_AGAIN',
	'ECONNREFUSED',
	'ECONNRESET',
	'ENOTFOUND',
	'ETIMEDOUT',
	'UND_ERR_CONNECT_TIMEOUT',
	'UND_ERR_HEADERS_TIMEOUT',
	'UND_ERR_SOCKET'
]);
const SAFE_LLM_CLIENT_CODES = new Set([
	'insufficient_quota',
	'invalid_request_error',
	'model_not_found'
]);

function classifySafeLlmError(
	error: unknown,
	name: string,
	status: number | undefined,
	code: string | number | undefined
): SafeLlmErrorDiagnostic['category'] {
	if (error instanceof LLMRequestCancelledError || name === 'LLMRequestCancelledError') {
		return 'cancelled';
	}
	if (
		error instanceof LLMRequestTimeoutError ||
		name === 'LLMRequestTimeoutError' ||
		name === 'AbortError' ||
		name === 'TimeoutError' ||
		name === 'TranscriptionTimeoutError'
	) {
		return 'timeout';
	}
	if (status === 429 || code === 'rate_limit_exceeded') return 'rate_limited';
	if (typeof status === 'number' && status >= 500) return 'server_error';
	if (
		(typeof status === 'number' && status >= 400) ||
		(typeof code === 'string' && SAFE_LLM_CLIENT_CODES.has(code))
	) {
		return 'client_error';
	}
	if (typeof code === 'string' && SAFE_LLM_NETWORK_CODES.has(code)) return 'network_error';
	if (
		error instanceof SyntaxError ||
		error instanceof OpenRouterEmptyContentError ||
		name === 'SyntaxError' ||
		name === 'OpenRouterEmptyContentError' ||
		name === 'OpenRouterTruncatedContentError'
	) {
		return 'invalid_response';
	}
	return 'provider_error';
}

/**
 * Provider errors may retain request headers, request bodies, prompts, or raw
 * response data. Reduce them to a fixed semantic allowlist before logging,
 * persisting, or returning them to an interactive client.
 */
export function safeLlmErrorDiagnostic(error: unknown): SafeLlmErrorDiagnostic {
	const candidate =
		error && typeof error === 'object'
			? (error as {
					name?: unknown;
					code?: unknown;
					status?: unknown;
					openrouter?: { httpStatus?: unknown; errorCode?: unknown };
				})
			: null;
	const rawName = candidate?.name;
	const name =
		typeof rawName === 'string' && SAFE_LLM_ERROR_NAMES.has(rawName)
			? rawName
			: 'ProviderError';
	const rawStatus = candidate?.status ?? candidate?.openrouter?.httpStatus;
	const status =
		typeof rawStatus === 'number' &&
		Number.isInteger(rawStatus) &&
		rawStatus >= 100 &&
		rawStatus <= 599
			? rawStatus
			: undefined;
	const rawCode = candidate?.code ?? candidate?.openrouter?.errorCode;
	const code =
		(typeof rawCode === 'number' && Number.isFinite(rawCode)) ||
		(typeof rawCode === 'string' && SAFE_LLM_ERROR_CODES.has(rawCode))
			? rawCode
			: undefined;
	const category = classifySafeLlmError(error, name, status, code);

	return {
		name,
		category,
		...(status !== undefined ? { status } : {}),
		...(code !== undefined ? { code } : {})
	};
}

export function safeLlmErrorMessage(error: unknown, operation: string): string {
	const diagnostic = safeLlmErrorDiagnostic(error);
	const attributes = [
		diagnostic.category,
		diagnostic.status === undefined ? null : `status=${diagnostic.status}`,
		diagnostic.code === undefined ? null : `code=${diagnostic.code}`
	].filter(Boolean);
	return `${operation} failed (${attributes.join(', ')})`;
}

export function safeLlmErrorForLogging(error: unknown, operation: string): Error {
	const diagnostic = safeLlmErrorDiagnostic(error);
	const safeError = new Error(safeLlmErrorMessage(error, operation));
	safeError.name = diagnostic.name;
	return safeError;
}

/** Keep provider correlation identifiers useful without retaining arbitrary header text. */
export function safeProviderIdentifier(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	return trimmed.length > 0 && trimmed.length <= 200 && /^[A-Za-z0-9._:/-]+$/.test(trimmed)
		? trimmed
		: null;
}

export type OpenRouterErrorMetadata = {
	status?: number;
	message?: string;
	error?: Record<string, unknown> | null;
	metadata?: Record<string, unknown> | null;
	providerName?: string | null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === 'object';

const getStringField = (value: Record<string, unknown> | null, key: string): string | undefined => {
	if (!value) return undefined;
	const field = value[key];
	return typeof field === 'string' ? field : undefined;
};

export function parseOpenRouterErrorMetadata(error: unknown): OpenRouterErrorMetadata {
	if (!error || typeof error !== 'object') {
		return {};
	}

	const maybeError = error as {
		status?: number;
		message?: string;
		openrouter?: unknown;
		details?: unknown;
	};
	const openrouter = isRecord(maybeError.openrouter)
		? (maybeError.openrouter as Record<string, unknown>)
		: null;
	const detailsRoot = isRecord(maybeError.details)
		? (maybeError.details as Record<string, unknown>)
		: null;
	const detailsError = isRecord(detailsRoot?.error)
		? (detailsRoot.error as Record<string, unknown>)
		: detailsRoot;
	const errorObject = isRecord(openrouter?.error)
		? (openrouter?.error as Record<string, unknown>)
		: detailsError;
	const metadata = isRecord(errorObject?.metadata)
		? (errorObject?.metadata as Record<string, unknown>)
		: isRecord(openrouter?.metadata)
			? (openrouter?.metadata as Record<string, unknown>)
			: null;
	const providerName =
		getStringField(metadata, 'provider_name') ??
		getStringField(openrouter, 'providerName') ??
		getStringField(openrouter, 'provider_name') ??
		null;
	const message =
		getStringField(errorObject, 'message') ??
		(typeof maybeError.message === 'string' ? maybeError.message : undefined);

	return {
		status: maybeError.status,
		message,
		error: errorObject,
		metadata,
		providerName
	};
}

export function isOpenRouterProviderError(error: unknown): boolean {
	if (
		error &&
		typeof error === 'object' &&
		(error as { openrouter?: { providerError?: unknown } }).openrouter?.providerError === true
	) {
		return true;
	}
	const metadata = parseOpenRouterErrorMetadata(error);
	const message = typeof metadata.message === 'string' ? metadata.message.toLowerCase() : '';

	if (message.includes('provider returned error')) {
		return true;
	}

	return Boolean(metadata.providerName);
}

export function isRetryableOpenRouterError(error: unknown): boolean {
	if (!error || typeof error !== 'object') {
		return false;
	}
	if (error instanceof LLMRequestCancelledError) {
		return false;
	}
	if (error instanceof LLMRequestTimeoutError) {
		return true;
	}

	const maybeError = error as { status?: number; message?: string; code?: string; name?: string };
	const status = maybeError.status;

	if (status === 408 || status === 409 || status === 429) {
		return true;
	}

	if (status && status >= 400 && status < 500) {
		return false;
	}

	if (status && status >= 500 && status < 600) {
		return true;
	}

	const code = typeof maybeError.code === 'string' ? maybeError.code.toUpperCase() : '';
	if (
		code === 'ETIMEDOUT' ||
		code === 'ECONNRESET' ||
		code === 'ECONNREFUSED' ||
		code === 'EAI_AGAIN' ||
		code === 'UND_ERR_CONNECT_TIMEOUT' ||
		code === 'UND_ERR_HEADERS_TIMEOUT' ||
		code === 'UND_ERR_SOCKET' ||
		code === 'UND_ERR_ABORTED'
	) {
		return true;
	}

	if (maybeError.name === 'AbortError' || maybeError.name === 'TimeoutError') {
		return true;
	}

	const message = typeof maybeError.message === 'string' ? maybeError.message.toLowerCase() : '';
	if (message.includes('timeout') || message.includes('timed out')) {
		return true;
	}
	if (
		message.includes('terminated') ||
		message.includes('aborted') ||
		message.includes('connection reset') ||
		message.includes('socket hang up') ||
		message.includes('fetch failed') ||
		message.includes('network error')
	) {
		return true;
	}
	if (message.includes('rate limit')) {
		return true;
	}
	if (message.includes('provider returned error')) {
		return false;
	}

	return false;
}

const MODEL_FAILOVER_MESSAGE_PATTERNS = [
	/\bmodel\b.*\b(not found|unknown|unavailable|deprecated|retired|disabled)\b/i,
	/\bmodel\b.*\bdoes not exist\b/i,
	/\bnot a valid model\b/i,
	/\bno endpoints found\b/i,
	/\bno provider.*available\b/i,
	/\bnot available for your account\b/i,
	/\baccess to model\b.*\bdenied\b/i,
	/\bprovider does not serve\b.*\bmodel\b/i
];

export function isOpenRouterModelAvailabilityError(error: unknown): boolean {
	if (
		error &&
		typeof error === 'object' &&
		(error as { openrouter?: { modelAvailabilityError?: unknown } }).openrouter
			?.modelAvailabilityError === true
	) {
		return true;
	}
	const metadata = parseOpenRouterErrorMetadata(error);
	const status = metadata.status;
	const message = typeof metadata.message === 'string' ? metadata.message : '';
	const normalizedMessage = message.toLowerCase();

	if (status === 404 || status === 410) {
		return true;
	}

	if (
		MODEL_FAILOVER_MESSAGE_PATTERNS.some((pattern) => pattern.test(normalizedMessage)) &&
		status !== 401
	) {
		return true;
	}

	return false;
}

export function shouldFailoverToNextOpenRouterModel(error: unknown): boolean {
	return isRetryableOpenRouterError(error) || isOpenRouterModelAvailabilityError(error);
}

/** True when OpenRouter returned a generation id, meaning paid work may have started. */
export function hasOpenRouterGenerationId(error: unknown): boolean {
	if (!error || typeof error !== 'object') return false;
	const generationId = (error as { openrouter?: Record<string, unknown> }).openrouter
		?.generationId;
	return typeof generationId === 'string' && generationId.trim().length > 0;
}

/**
 * A 404/410 model-route rejection without a generation id happened before any
 * provider accepted paid work, so a strict reservation can be safely released.
 * Timeouts, 5xx responses, and errors carrying a generation id remain uncertain.
 */
export function isOpenRouterDefinitivePreGenerationRejection(error: unknown): boolean {
	if (!error || typeof error !== 'object') return false;
	const candidate = error as {
		status?: number;
		openrouter?: Record<string, unknown>;
	};
	const status =
		typeof candidate.status === 'number'
			? candidate.status
			: typeof candidate.openrouter?.httpStatus === 'number'
				? candidate.openrouter.httpStatus
				: undefined;
	const generationId = candidate.openrouter?.generationId;
	const message = parseOpenRouterErrorMetadata(error).message ?? '';
	const explicitlyRouteRejected =
		candidate.openrouter?.modelAvailabilityError === true ||
		MODEL_FAILOVER_MESSAGE_PATTERNS.some((pattern) => pattern.test(message));
	return (
		(status === 404 || status === 410) &&
		(typeof generationId !== 'string' || generationId.trim().length === 0) &&
		explicitlyRouteRejected
	);
}

export function summarizeOpenRouterMessageContent(
	content: unknown
): OpenRouterMessageContentSummary {
	const contentType =
		content === undefined
			? 'undefined'
			: content === null
				? 'null'
				: Array.isArray(content)
					? 'array'
					: (typeof content as OpenRouterMessageContentSummary['contentType']);

	if (contentType === 'string') {
		const value = content as string;
		return {
			contentType,
			stringLength: value.length,
			trimmedStringLength: value.trim().length
		};
	}

	if (contentType === 'object') {
		const keys = Object.keys(content as Record<string, unknown>);
		return {
			contentType,
			objectKeys: keys.slice(0, 25)
		};
	}

	if (contentType !== 'array') {
		return { contentType };
	}

	const partTypeCounts: Record<string, number> = {};
	const textLengthByType: Record<string, number> = {};
	let reasoningTextLength = 0;
	let nonReasoningTextLength = 0;

	const reasoningTypes = new Set(['reasoning', 'analysis', 'thinking', 'system']);
	const parts = content as unknown[];

	for (const part of parts) {
		let partType = 'unknown';
		let partTextLength = 0;

		if (typeof part === 'string') {
			partType = 'string';
			partTextLength = part.length;
		} else if (part && typeof part === 'object') {
			const partValue = part as {
				type?: string;
				text?: string | { value?: string };
				value?: string;
				content?: string;
			};
			if (typeof partValue.type === 'string' && partValue.type.trim().length > 0) {
				partType = partValue.type.trim().toLowerCase();
			}
			if (typeof partValue.text === 'string') {
				partTextLength = partValue.text.length;
			} else if (partValue.text && typeof partValue.text.value === 'string') {
				partTextLength = partValue.text.value.length;
			} else if (typeof partValue.value === 'string') {
				partTextLength = partValue.value.length;
			} else if (typeof partValue.content === 'string') {
				partTextLength = partValue.content.length;
			}
		}

		partTypeCounts[partType] = (partTypeCounts[partType] || 0) + 1;
		textLengthByType[partType] = (textLengthByType[partType] || 0) + partTextLength;

		if (reasoningTypes.has(partType)) {
			reasoningTextLength += partTextLength;
		} else {
			nonReasoningTextLength += partTextLength;
		}
	}

	return {
		contentType,
		partCount: parts.length,
		partTypeCounts,
		textLengthByType,
		reasoningTextLength,
		nonReasoningTextLength
	};
}

export function buildOpenRouterEmptyContentError(params: {
	operation: string;
	requestedModel: string;
	response: OpenRouterResponse;
	choice?: OpenRouterResponse['choices'][0];
	extractedText: string | null;
}): OpenRouterEmptyContentError {
	const { operation, requestedModel, response, choice, extractedText } = params;
	const actualModel = response.model || requestedModel;

	const toolCallsRaw = choice?.message?.tool_calls;
	const toolCalls = Array.isArray(toolCallsRaw) ? toolCallsRaw : [];
	const toolCallNames = toolCalls
		.map((call) => call?.function?.name)
		.filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
		.slice(0, 10);

	const contentSummary = summarizeOpenRouterMessageContent(choice?.message?.content);
	const finishReason = choice?.finish_reason;
	const nativeFinishReason = choice?.native_finish_reason;

	let inferredCause: string = 'unknown';
	if (toolCalls.length > 0) {
		inferredCause = 'tool_calls_without_text';
	} else if (
		contentSummary.contentType === 'null' ||
		contentSummary.contentType === 'undefined'
	) {
		inferredCause = 'null_content';
	} else if (
		contentSummary.contentType === 'string' &&
		(contentSummary.trimmedStringLength ?? 0) === 0
	) {
		inferredCause = 'empty_string';
	} else if (
		contentSummary.contentType === 'array' &&
		(contentSummary.nonReasoningTextLength ?? 0) === 0 &&
		(contentSummary.reasoningTextLength ?? 0) > 0
	) {
		inferredCause = 'reasoning_only';
	} else if (finishReason === 'length') {
		inferredCause = 'length_without_text';
	}

	const details: Record<string, unknown> = {
		operation,
		inferredCause,
		requestedModel,
		actualModel,
		openrouterProvider: response.provider ?? null,
		openrouterRequestId: response.id,
		finishReason: finishReason ?? null,
		nativeFinishReason: nativeFinishReason ?? null,
		systemFingerprint: response.system_fingerprint ?? null,
		messageRole: choice?.message?.role ?? null,
		toolCallCount: toolCalls.length,
		toolCallNames,
		contentSummary,
		extractedTextLength: typeof extractedText === 'string' ? extractedText.length : null,
		choiceTextLength: typeof choice?.text === 'string' ? choice.text.length : null,
		usage: response.usage
			? {
					prompt_tokens: response.usage.prompt_tokens ?? null,
					completion_tokens: response.usage.completion_tokens ?? null,
					total_tokens: response.usage.total_tokens ?? null,
					reasoning_tokens:
						response.usage.completion_tokens_details?.reasoning_tokens ?? null
				}
			: null,
		openrouterError: response.error ?? null
	};

	const message = `OpenRouter returned empty content (cause=${inferredCause}, finish_reason=${finishReason ?? 'unknown'}, model=${actualModel}, provider=${response.provider ?? 'unknown'}, requestId=${response.id})`;
	return new OpenRouterEmptyContentError(message, details);
}
