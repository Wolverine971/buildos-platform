// apps/web/src/lib/server/knowledge/tidy.server.ts
//
// The paid half of "Tidy up around one entry" (tasker 174): two or three small model reads that
// turn one organization into a proposal the owner approves. The logic and the wording of the
// reads live in @buildos/shared-agent-ops/knowledge (tidy.ts); this file supplies the model,
// the per-read spend cap and the daily limit.
//
// Only a press of the button starts a run. Nothing here writes to the graph.

import {
	buildTidyGraph,
	proposeTidy,
	readTidyGraphRows,
	readTidyRecordInfo,
	type KnowledgeDataClient,
	type TidyProgress,
	type TidyProposal,
	type TidyStep
} from '@buildos/shared-agent-ops/knowledge';
import { SmartLLMService } from '$lib/services/smart-llm-service';

/** Runs one person may start in a day. Measured 2026-12-02: about $0.002 a run. */
export const TIDY_DAILY_RUNS = 30;
/** What one run is expected to cost, shown before the press. */
export const TIDY_ESTIMATE_USD = 0.002;

/** One reserved attempt each: a capped read never retries or falls back to another model. */
const STEPS: Record<TidyStep, { operation: string; capUsd: number; timeoutMs: number }> = {
	gather: { operation: 'knowledge_tidy_gather', capUsd: 0.01, timeoutMs: 30_000 },
	sort: { operation: 'knowledge_tidy_sort', capUsd: 0.01, timeoutMs: 60_000 },
	names: { operation: 'knowledge_tidy_names', capUsd: 0.005, timeoutMs: 20_000 }
};

type JsonCaller = Pick<SmartLLMService, 'getJSONResponse'>;

export class TidyLimitError extends Error {}

/** Runs started since midnight UTC. Each run makes exactly one gather read. */
export async function tidyRunsToday(admin: KnowledgeDataClient, userId: string): Promise<number> {
	const since = new Date();
	since.setUTCHours(0, 0, 0, 0);
	const { count, error } = await admin
		.from('llm_usage_logs')
		.select('id', { count: 'exact', head: true })
		.eq('user_id', userId)
		.eq('operation_type', STEPS.gather.operation)
		.gte('request_started_at', since.toISOString());
	// The limit guards spend. If the ledger cannot be read, refuse rather than run uncounted.
	if (error) throw new Error(`Could not read today's usage: ${error.message}`);
	return count ?? 0;
}

export interface TidyRun {
	proposal: TidyProposal;
	cost_usd: number;
	runs_left: number;
}

export async function runTidy(input: {
	/** The signed-in person's client: they only ever read their own organizations. */
	db: KnowledgeDataClient;
	/** The service client, for the usage ledger only. */
	admin: KnowledgeDataClient;
	userId: string;
	entityId: string;
	llm?: JsonCaller;
	/** Hears each step as it starts and ends, for the screen that is waiting. */
	onProgress?: (progress: TidyProgress) => void;
}): Promise<TidyRun> {
	const used = await tidyRunsToday(input.admin, input.userId);
	if (used >= TIDY_DAILY_RUNS)
		throw new TidyLimitError(
			`You have used today's ${TIDY_DAILY_RUNS} tidy-ups. They come back tomorrow.`
		);
	const graph = buildTidyGraph(await readTidyGraphRows(input.db, input.userId));
	const llm: JsonCaller =
		input.llm ??
		new SmartLLMService({
			supabase: input.admin as never,
			httpReferer: 'https://build-os.com',
			appName: 'BuildOS Knowledge'
		});
	let cost = 0;
	const proposal = await proposeTidy(
		graph,
		input.entityId,
		(step, prompt) =>
			llm.getJSONResponse<unknown>({
				systemPrompt: prompt.system,
				userPrompt: prompt.user,
				userId: input.userId,
				profile: 'fast',
				temperature: 0.1,
				// The fast model returns cut-off JSON when it reasons (see the task reader).
				reasoning: { enabled: false },
				maxTokens: 8000,
				timeoutMs: STEPS[step].timeoutMs,
				operationType: STEPS[step].operation,
				metadata: { entityId: input.entityId },
				spendLimit: { maxCostUsd: STEPS[step].capUsd },
				onUsage: (usage) => {
					cost += usage.totalCost;
				}
			}),
		input.onProgress,
		// Free: titles of the tasks and documents a bare-word entry was saved from.
		(keys) => readTidyRecordInfo(input.db, keys)
	);
	return { proposal, cost_usd: cost, runs_left: Math.max(0, TIDY_DAILY_RUNS - used - 1) };
}
