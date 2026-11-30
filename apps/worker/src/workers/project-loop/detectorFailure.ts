// apps/worker/src/workers/project-loop/detectorFailure.ts
import {
	LLMRequestCancelledError,
	LLMRequestTimeoutError,
	OpenRouterEmptyContentError,
	isOpenRouterProviderError,
	parseOpenRouterErrorMetadata
} from '@buildos/smart-llm';
import { ProjectReviewLanguageError } from './reviewLanguage';

export type DetectorSkipReason =
	| 'cost_cap'
	| 'provider_timeout'
	| 'provider_error'
	| 'invalid_response'
	| 'unusable_output'
	| 'invalid_language'
	| 'finder_unavailable';

export type SkippedLens = {
	label: string;
	kind: string | null;
	reason: DetectorSkipReason;
	detail?: string;
	providerRequestId?: string | null;
};

/** A lens whose Jev shortlist could not be built; it reports as not run, never as clean. */
export class DetectorFinderUnavailableError extends Error {
	constructor(lens: string) {
		super(`${lens}: the relevance finder was unavailable`);
		this.name = 'DetectorFinderUnavailableError';
	}
}

/**
 * A lens whose model answered, but none of what it proposed survived sanitizing (invented ids,
 * tools outside the allowlist, missing targets). It reports as not checked, never as a tidy
 * project.
 */
export class DetectorOutputUnusableError extends Error {
	constructor(lens: string, proposed: number) {
		super(
			`${lens}: none of the ${proposed} proposed change${proposed === 1 ? '' : 's'} could be used`
		);
		this.name = 'DetectorOutputUnusableError';
	}
}

/**
 * The safe diagnostic smart-llm leaves on a failed call. `getJSONResponse` rethrows a terminal
 * failure as a generic Error whose `cause` is `{ llmErrorDiagnostic }`: the original error's
 * class and HTTP status survive only there, as fixed fields (never as message text).
 */
function llmErrorDiagnostic(error: unknown): { category?: unknown; status?: unknown } | null {
	if (!error || typeof error !== 'object') return null;
	const diagnostic = (error as { llmErrorDiagnostic?: unknown }).llmErrorDiagnostic;
	return diagnostic && typeof diagnostic === 'object'
		? (diagnostic as { category?: unknown; status?: unknown })
		: null;
}

/** The model answered, but with nothing usable: unparseable JSON or empty or cut-off content. */
function isInvalidModelResponse(error: unknown): boolean {
	return (
		error instanceof SyntaxError ||
		error instanceof OpenRouterEmptyContentError ||
		llmErrorDiagnostic(error)?.category === 'invalid_response'
	);
}

/**
 * Detector isolation is intentionally narrow: a provider timeout, transient
 * upstream response, exhausted language retry, or an answer that is still
 * malformed JSON or empty after the repair retries may degrade a single lens
 * (it reports as not checked; the other lenses' output is kept).
 * Cancellation, database failures, and local invariants must still stop the run.
 */
export function classifyDetectorFailure(error: unknown): DetectorSkipReason | null {
	if (error instanceof LLMRequestCancelledError) return null;
	if (error instanceof DetectorFinderUnavailableError) return 'finder_unavailable';
	if (error instanceof DetectorOutputUnusableError) return 'unusable_output';
	if (error instanceof ProjectReviewLanguageError) return 'invalid_language';
	if (error instanceof LLMRequestTimeoutError) return 'provider_timeout';
	if (isInvalidModelResponse(error)) return 'invalid_response';

	const directMetadata = parseOpenRouterErrorMetadata(error);
	const cause =
		error && typeof error === 'object' ? (error as { cause?: unknown }).cause : undefined;
	const candidate =
		directMetadata.status !== undefined || isOpenRouterProviderError(error) ? error : cause;
	if (candidate instanceof LLMRequestCancelledError) return null;
	if (candidate instanceof LLMRequestTimeoutError) return 'provider_timeout';
	if (isInvalidModelResponse(candidate)) return 'invalid_response';
	const diagnosticStatus = llmErrorDiagnostic(candidate)?.status;
	const status =
		parseOpenRouterErrorMetadata(candidate).status ??
		(typeof diagnosticStatus === 'number' ? diagnosticStatus : undefined);
	if (
		status === 408 ||
		status === 429 ||
		(status !== undefined && status >= 500 && status < 600)
	) {
		return 'provider_error';
	}

	// OpenRouter can return an embedded provider error in a successful HTTP
	// response. With no HTTP status to inspect, its provider metadata is the LLM
	// pedigree that keeps this boundary from swallowing arbitrary application errors.
	if (status === undefined && isOpenRouterProviderError(candidate)) return 'provider_error';

	return null;
}

// runGenerator labels → suggestion kinds, so a generator that did not finish never ages
// the findings it produced on earlier runs (no evidence either way this run).
export const GENERATOR_LABEL_TO_KIND: Record<string, string> = {
	'doc organization': 'doc_org',
	'outdated docs': 'doc_outdated',
	drift: 'drift',
	'task conflicts': 'task_conflict'
};

export const GENERATOR_LABEL_TO_USER_FACING_LENS: Record<string, string> = {
	'doc organization': 'document organization',
	'outdated docs': 'outdated documents',
	drift: 'drift',
	'task conflicts': 'task conflicts'
};

export function getErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function getProviderRequestId(error: unknown): string | null {
	let candidate = error;
	const seen = new Set<object>();
	while (candidate && typeof candidate === 'object' && !seen.has(candidate)) {
		seen.add(candidate);
		const record = candidate as {
			openrouter?: { generationId?: unknown };
			cause?: unknown;
		};
		const generationId = record.openrouter?.generationId;
		if (typeof generationId === 'string' && generationId.trim()) return generationId;
		candidate = record.cause;
	}
	return null;
}

export function buildSkippedLensSummary(skippedLenses: SkippedLens[]): string {
	if (!skippedLenses.length) return '';
	const sentences: string[] = [];
	const costCapLabels = skippedLenses
		.filter((lens) => lens.reason === 'cost_cap')
		.map((lens) => lens.label);
	if (costCapLabels.length) {
		sentences.push(`Skipped ${costCapLabels.join(', ')} after cost cap.`);
	}
	for (const lens of skippedLenses.filter((item) => item.reason !== 'cost_cap')) {
		const userFacingLens = GENERATOR_LABEL_TO_USER_FACING_LENS[lens.label] ?? lens.label;
		sentences.push(`The ${userFacingLens} check didn't finish this pass.`);
	}
	return sentences.join(' ');
}
