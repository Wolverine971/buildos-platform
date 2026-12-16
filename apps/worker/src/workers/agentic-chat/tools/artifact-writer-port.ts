// apps/worker/src/workers/agentic-chat/tools/artifact-writer-port.ts
//
// The chat worker's model call for draft_artifact (an interactive page for a project),
// through SmartLLM so every call is logged against the chat turn that asked for it. The
// rules the writer follows and the reading of its answer are the shared package's
// (packages/shared-agent-ops/src/artifacts).
//
// Model, measured 2026-12-16 (apps/web/scripts/artifact-lab, 9 calls, $0.0143 in all):
// DeepSeek V4.1 Flash wrote five usable pages first time, each in 6 to 11 seconds for about
// a tenth of a cent, and placed both edits exactly. Hidden reasoning is OFF: with it on the
// same pages took 30 to 42 seconds and cost four times as much for no visible gain.
// GPT-6 Luna follows as the fallback when DeepSeek is unavailable; it has not been measured
// on pages.
//
// The answer is plain text, not JSON: long code inside a JSON string is where low-cost
// models break. A page that hits the token limit is thrown out by SmartLLM, never shown cut.
import type { ArtifactWriterPortV1 } from '@buildos/agentic-chat-runtime/tools';
import { DEEPSEEK_V41_FLASH_1214_MODEL, GPT_6_LUNA_MODEL } from '@buildos/smart-llm';
import { SmartLLMService } from '../../../lib/services/smart-llm-service';

export const AGENTIC_CHAT_ARTIFACT_WRITER_MODELS = [
	DEEPSEEK_V41_FLASH_1214_MODEL,
	GPT_6_LUNA_MODEL
] as const;
/** A page is about 3,000 tokens; this leaves room for a long one. */
const ARTIFACT_MAX_TOKENS = 16_000;
/** One writer call. The tool allows itself two inside its three-minute cut-off. */
export const AGENTIC_CHAT_ARTIFACT_WRITE_TIMEOUT_MS = 75_000;
export const AGENTIC_CHAT_ARTIFACT_OPERATION_TYPE = 'agentic_chat_artifact_write';

export type WorkerArtifactWriterUsage = {
	userId: string;
	sessionId: string;
	turnRunId: string;
	projectId: string | null;
};

export type WorkerArtifactWriterFactory = (
	usage: WorkerArtifactWriterUsage
) => ArtifactWriterPortV1;

/**
 * One writer for one turn. Exported so the paid check (scripts/artifact-writer-live.ts) makes
 * exactly the call production makes. `onCost` reports what a call cost, in dollars.
 */
export function workerArtifactWriterFor(
	llm: SmartLLMService,
	usage: {
		userId: string;
		sessionId?: string | null;
		turnRunId?: string | null;
		projectId?: string | null;
	},
	onCost?: (dollars: number, model: string) => void
): ArtifactWriterPortV1 {
	return async ({ systemPrompt, userPrompt, signal }) => {
		const result = await llm.generateTextDetailed({
			systemPrompt,
			prompt: userPrompt,
			models: [...AGENTIC_CHAT_ARTIFACT_WRITER_MODELS],
			temperature: 0.3,
			maxTokens: ARTIFACT_MAX_TOKENS,
			timeoutMs: AGENTIC_CHAT_ARTIFACT_WRITE_TIMEOUT_MS,
			reasoning: { enabled: false },
			operationType: AGENTIC_CHAT_ARTIFACT_OPERATION_TYPE,
			userId: usage.userId,
			...(usage.sessionId ? { chatSessionId: usage.sessionId } : {}),
			...(usage.turnRunId ? { turnRunId: usage.turnRunId } : {}),
			...(usage.projectId ? { projectId: usage.projectId } : {}),
			...(onCost ? { onUsage: (event) => onCost(event.totalCost, event.model) } : {}),
			signal
		});
		return { text: result.text, model: result.model ?? null };
	};
}

/** Unset without an OpenRouter key: the tool then says pages are unavailable. */
export function createWorkerArtifactWriterFactoryFromEnv():
	| WorkerArtifactWriterFactory
	| undefined {
	const apiKey =
		process.env.PRIVATE_OPENROUTER_API_KEY?.trim() || process.env.OPENROUTER_API_KEY?.trim();
	if (!apiKey) return undefined;
	const llm = new SmartLLMService({
		httpReferer: (process.env.PUBLIC_APP_URL || 'https://build-os.com').trim(),
		appName: 'BuildOS Chat Artifacts'
	});
	return (usage) => workerArtifactWriterFor(llm, usage);
}
