// apps/worker/src/workers/agentic-chat/tools/document-drafter-port.ts
//
// The chat worker's model calls for propose_document_changes, through SmartLLM so every call
// is logged against the chat turn that asked for it. The prompts and the reading of the
// answers are the runtime package's (document-drafter.ts, document-draft-checker.ts).
//
// Per rewritten document: one draft, then two checks of it by two different model families.
//
// Models, measured 2026-12-03 (apps/worker/scripts/document-draft-check-bench.ts):
//   - Drafting moved from DeepSeek V4 Flash to GPT-6 Luna. On seven real questionnaires the
//     Flash drafts came back unchanged for five; on made-up sheets with known answers Flash
//     got 9 of 38 wrong and Luna 1 of 20.
//   - One Flash checker alone waved through 2 of 26 planted mistakes; Luna and Flash having
//     to agree stopped all 26. So there are two checkers and neither is optional.
// Hidden reasoning is off everywhere: the answer formats make the model write its evidence
// down before its verdict, and long hidden reasoning is what stalled the Dec 3 questionnaire
// chat (9,000 reasoning tokens, no output, twice).
import {
	createDocumentDraftCheckerV1,
	createDocumentDrafterV1,
	type DocumentDraftCheckerPortV1,
	type DocumentDrafterPortV1
} from '@buildos/agentic-chat-runtime/tools';
import { DEEPSEEK_V4_FLASH_MODEL, GPT_6_LUNA_MODEL } from '@buildos/smart-llm';
import { SmartLLMService } from '../../../lib/services/smart-llm-service';

/** Room for a whole document plus the comparison written before it. */
const DRAFT_MAX_TOKENS = 14_000;
/** Room for a verdict with its quotes on every changed line (up to 80 lines). */
const CHECK_MAX_TOKENS = 10_000;
/** One draft. The tool stops starting new drafts well before the turn's own deadline. */
export const AGENTIC_CHAT_DOCUMENT_DRAFT_TIMEOUT_MS = 60_000;
/**
 * One check call. A check is split into calls of about a dozen lines, which take 2 to 5
 * seconds; two tries of this length still fit inside the tool's own 30 second cut-off.
 */
export const AGENTIC_CHAT_DOCUMENT_CHECK_TIMEOUT_MS = 14_000;
/**
 * A check call that fails is asked once more of the SAME model. SmartLLM's own repair asks a
 * different model, whose answer the family rule below throws away. Seen in production
 * 2026-12-03: three of four GPT-6 Luna checks came back unreadable (the answer written
 * twice), each was re-asked of GLM, and three good drafts were shown as "Not checked".
 */
export const AGENTIC_CHAT_DOCUMENT_CHECK_ATTEMPTS = 2;

/** First choice for drafting; the 'powerful' JSON lane follows as fallback. */
export const AGENTIC_CHAT_DOCUMENT_DRAFT_MODEL = GPT_6_LUNA_MODEL;
/**
 * The two checkers: different model families, so one model's blind spot is not both
 * checkers' blind spot. SmartLLM adds its lane's other models as fallbacks, and those lanes
 * overlap (the fast lane's second model is Luna). So an answer only counts when it came from
 * the checker's own family; anything else fails the check and the draft is shown unchecked.
 */
export const AGENTIC_CHAT_DOCUMENT_CHECK_MODELS = [
	{ model: GPT_6_LUNA_MODEL, profile: 'powerful' },
	{ model: DEEPSEEK_V4_FLASH_MODEL, profile: 'fast' }
] as const;

export type WorkerDocumentDraftUsage = {
	userId: string;
	sessionId: string;
	turnRunId: string;
	projectId: string | null;
};

export type WorkerDocumentDrafterFactory = (
	usage: WorkerDocumentDraftUsage
) => DocumentDrafterPortV1;

export type WorkerDocumentDraftCheckersFactory = (
	usage: WorkerDocumentDraftUsage
) => DocumentDraftCheckerPortV1[];

function llmFromEnv(appName: string): SmartLLMService | undefined {
	const apiKey =
		process.env.PRIVATE_OPENROUTER_API_KEY?.trim() || process.env.OPENROUTER_API_KEY?.trim();
	if (!apiKey) return undefined;
	return new SmartLLMService({
		httpReferer: (process.env.PUBLIC_APP_URL || 'https://build-os.com').trim(),
		appName
	});
}

const usageFields = (usage: WorkerDocumentDraftUsage) => ({
	userId: usage.userId,
	chatSessionId: usage.sessionId,
	turnRunId: usage.turnRunId,
	...(usage.projectId ? { projectId: usage.projectId } : {})
});

/** Unset without an OpenRouter key: the tool then says drafting is unavailable. */
export function createWorkerDocumentDrafterFactoryFromEnv():
	| WorkerDocumentDrafterFactory
	| undefined {
	const llm = llmFromEnv('BuildOS Chat Document Drafts');
	if (!llm) return undefined;
	return (usage) =>
		createDocumentDrafterV1(({ systemPrompt, userPrompt, signal }) =>
			llm.getJSONResponse<unknown>({
				systemPrompt,
				userPrompt,
				model: AGENTIC_CHAT_DOCUMENT_DRAFT_MODEL,
				profile: 'powerful',
				temperature: 0.1,
				maxTokens: DRAFT_MAX_TOKENS,
				timeoutMs: AGENTIC_CHAT_DOCUMENT_DRAFT_TIMEOUT_MS,
				reasoning: { enabled: false },
				validation: { retryOnParseError: true, maxRetries: 1 },
				operationType: 'agentic_chat_document_draft',
				...usageFields(usage),
				signal
			})
		);
}

/** Unset without an OpenRouter key: drafts then go on the card marked as not checked. */
export function createWorkerDocumentDraftCheckersFactoryFromEnv():
	| WorkerDocumentDraftCheckersFactory
	| undefined {
	const llm = llmFromEnv('BuildOS Chat Document Draft Checks');
	if (!llm) return undefined;
	return (usage) =>
		AGENTIC_CHAT_DOCUMENT_CHECK_MODELS.map(({ model, profile }) =>
			createDocumentDraftCheckerV1(({ systemPrompt, userPrompt, signal }) =>
				askAgainOnFailure(
					async () => {
						let answeredBy: string | null = null;
						const answer = await llm.getJSONResponse<unknown>({
							systemPrompt,
							userPrompt,
							model,
							profile,
							temperature: 0,
							maxTokens: CHECK_MAX_TOKENS,
							timeoutMs: AGENTIC_CHAT_DOCUMENT_CHECK_TIMEOUT_MS,
							reasoning: { enabled: false },
							validation: { retryOnParseError: false },
							operationType: 'agentic_chat_document_draft_check',
							...usageFields(usage),
							onUsage: (event) => {
								answeredBy = event.model;
							},
							signal
						});
						if (!sameModelFamily(answeredBy, model)) {
							throw new Error(
								`Draft check meant for ${model} was answered by ${answeredBy ?? 'an unknown model'}`
							);
						}
						return answer;
					},
					AGENTIC_CHAT_DOCUMENT_CHECK_ATTEMPTS,
					signal
				)
			)
		);
}

/** Runs `ask` up to `attempts` times, stopping early once the caller has cancelled. */
export async function askAgainOnFailure<T>(
	ask: () => Promise<T>,
	attempts: number,
	signal?: AbortSignal
): Promise<T> {
	let failure: unknown;
	for (let attempt = 1; attempt <= attempts; attempt++) {
		try {
			return await ask();
		} catch (error) {
			failure = error;
			// Cancelled or out of time: asking again would only run past the cut-off.
			if (signal?.aborted) break;
		}
	}
	throw failure;
}

/** "openai/gpt-6-luna" and "openai/gpt-6-luna-20261101" are one family; "deepseek/…" is not. */
export function sameModelFamily(answeredBy: string | null, wanted: string): boolean {
	if (!answeredBy) return false;
	return answeredBy.split('/')[0] === wanted.split('/')[0];
}
