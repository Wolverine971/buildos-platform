// apps/worker/src/workers/agentic-chat/tools/document-drafter-port.ts
//
// The chat worker's drafter for propose_document_changes: one JSON completion per document,
// through SmartLLM so every call is logged against the chat turn that asked for it. The prompt
// and the reading of the answer are the runtime package's (document-drafter.ts).
//
// The model comes from the code-level 'balanced' JSON lane (DeepSeek V4 Flash first, with
// fallbacks). Hidden reasoning is off: the answer format already makes the model write its
// comparison down before the document, and on this model long hidden reasoning is what
// stalled the Dec 3 questionnaire chat (9,000 reasoning tokens, no output, twice).
import {
	createDocumentDrafterV1,
	type DocumentDrafterPortV1
} from '@buildos/agentic-chat-runtime/tools';
import { SmartLLMService } from '../../../lib/services/smart-llm-service';

/** Room for a whole document plus the comparison written before it. */
const DRAFT_MAX_TOKENS = 14_000;
/** One draft. The tool stops starting new drafts well before the turn's own deadline. */
export const AGENTIC_CHAT_DOCUMENT_DRAFT_TIMEOUT_MS = 60_000;

export type WorkerDocumentDraftUsage = {
	userId: string;
	sessionId: string;
	turnRunId: string;
	projectId: string | null;
};

export type WorkerDocumentDrafterFactory = (
	usage: WorkerDocumentDraftUsage
) => DocumentDrafterPortV1;

/** Unset without an OpenRouter key: the tool then says drafting is unavailable. */
export function createWorkerDocumentDrafterFactoryFromEnv():
	| WorkerDocumentDrafterFactory
	| undefined {
	const apiKey =
		process.env.PRIVATE_OPENROUTER_API_KEY?.trim() || process.env.OPENROUTER_API_KEY?.trim();
	if (!apiKey) return undefined;
	const llm = new SmartLLMService({
		httpReferer: (process.env.PUBLIC_APP_URL || 'https://build-os.com').trim(),
		appName: 'BuildOS Chat Document Drafts'
	});
	return (usage) =>
		createDocumentDrafterV1(({ systemPrompt, userPrompt, signal }) =>
			llm.getJSONResponse<unknown>({
				systemPrompt,
				userPrompt,
				userId: usage.userId,
				profile: 'balanced',
				temperature: 0.1,
				maxTokens: DRAFT_MAX_TOKENS,
				timeoutMs: AGENTIC_CHAT_DOCUMENT_DRAFT_TIMEOUT_MS,
				reasoning: { enabled: false },
				validation: { retryOnParseError: true, maxRetries: 1 },
				operationType: 'agentic_chat_document_draft',
				chatSessionId: usage.sessionId,
				turnRunId: usage.turnRunId,
				...(usage.projectId ? { projectId: usage.projectId } : {}),
				signal
			})
		);
}
