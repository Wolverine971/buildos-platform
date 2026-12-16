// apps/worker/src/workers/agentic-chat/host/config.ts
import {
	DEFAULT_ORCHESTRATION_TOKEN_BUDGET,
	parseChatWorkflowPrototypeUsers
} from '@buildos/shared-types';
import {
	DEEPSEEK_V4_FLASH_MODEL,
	DEEPSEEK_V4_FLASH_ZDR_PROVIDER_IGNORE,
	DEEPSEEK_V4_FLASH_ZDR_PROVIDER_ORDER,
	DEEPSEEK_V41_FLASH_MODEL,
	DEEPSEEK_V41_FLASH_1214_MODEL,
	GLM_53_MODEL,
	isDeepSeekV41FlashModel,
	PARETO_MODEL,
	QWEN_38_27B_FREE_MODEL
} from '@buildos/smart-llm';

import {
	type AgenticChatConsumerConfig,
	DEFAULT_AGENTIC_CHAT_CONSUMER_CONFIG,
	validateAgenticChatConsumerConfig,
	validateAgenticChatDrainTimeout
} from './consumer';
import {
	type AgenticChatOpenAiCompatibleRouteV1,
	type AgenticChatOpenRouterProviderRoutingV1,
	DEFAULT_AGENTIC_CHAT_RESPONSE_HEADERS_TIMEOUT_MS
} from '../provider/openrouter-client';
import type { JevToolSelectionMode } from '../provider/jev-tool-selector';
import type { AgenticChatWorkflowReasoningPolicyV1 } from '../workflow/contracts';
import {
	DEFAULT_AGENTIC_CHAT_MAX_TOOL_CALLS,
	DEFAULT_AGENTIC_CHAT_MAX_TOOL_CONCURRENCY,
	DEFAULT_AGENTIC_CHAT_MAX_TOOL_ROUNDS,
	DEFAULT_AGENTIC_CHAT_PROVIDER_BUDGET_MS
} from '../turn/executor-contracts';
import {
	type AgenticChatPublisherConfig,
	DEFAULT_AGENTIC_CHAT_PUBLISHER_CONFIG,
	validateAgenticChatPublisherConfig
} from '../stream/stream-publisher';

const DEFAULT_OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
const PARETO_RESPONSE_HEADERS_TIMEOUT_MS = 10_000;
// Provider preference for the acting model (DeepSeek v4 Flash), measured on
// production passes 2026-09-04 to 09-09 (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08
// F78, lane K). Per-pass p50: DeepInfra 5.3 s, Alibaba 5.3 s, StreamLake 7.3 s
// (n=4), NextBit 7.8 s, Azure 21.5 s at 112 ms per output token and roughly
// 1.5-4x the cheap tier's price. The previous order named DeepSeek and
// Cloudflare, which OpenRouter no longer lists for this model, so the
// effective policy was "Alibaba, then whatever". GMICloud ($0.091/M, 99.5%
// uptime) never served a call under that order. StreamLake stays last until
// its p90 holds: 2026-08-27 canaries saw long-tail final synthesis there.
// Azure is ignored outright for the acting route; it is the endpoint the
// snapshot-id pin (F77) kept detouring to. DigitalOcean stays outside the
// order but is not ignored (2026-08-27: measure same-turn cache hits first).
// Do not use `only`: an allowlist forfeits the availability the ordered
// preference already keeps, and the semantic reviewer builds its own routing.
// Mid-stream recovery is owned by the adapter's atomic buffered-pass retry.
// 2026-09-24 (tasker 103): every request now requires ZDR, so the order names
// only hosts on OpenRouter's /endpoints/zdr list for V4 Flash. GMICloud,
// Alibaba, and StreamLake are not on it; NextBit (p50 7.8 s above),
// Open Inference, and Parasail are. DeepInfra, NextBit, and Open Inference
// support tool_choice=required; Parasail does not.
// 2026-11-05 (tasker 151): NextBit and Open Inference stopped serving V4 Flash, so
// the shared order (model-config.ts, evidence there) is now Relace, Parasail,
// DeepInfra, Fireworks, Venice, and V4 Flash also ignores SiliconFlow, Mancer,
// Wafer and DigitalOcean. Production chat acts on V4.1 Flash (below), so
// this order applies when AGENTIC_CHAT_OPENROUTER_MODEL is V4 Flash (local dev).
const DEFAULT_OPENROUTER_PROVIDER_POOL = DEEPSEEK_V4_FLASH_ZDR_PROVIDER_ORDER;
const DEFAULT_OPENROUTER_PROVIDER_IGNORE = Object.freeze(['azure']);
const DEFAULT_OPENROUTER_PROVIDER_ROUTING = Object.freeze({
	allow_fallbacks: true,
	order: DEFAULT_OPENROUTER_PROVIDER_POOL,
	ignore: DEFAULT_OPENROUTER_PROVIDER_IGNORE
});
// Provider evidence is per model: the V4 Flash ignore list is measured on V4 Flash
// and must not hide hosts from another model's pool.
const DEEPSEEK_V4_FLASH_PROVIDER_IGNORE = Object.freeze([
	...DEFAULT_OPENROUTER_PROVIDER_IGNORE,
	...DEEPSEEK_V4_FLASH_ZDR_PROVIDER_IGNORE
]);
const DEEPSEEK_V4_FLASH_PROVIDER_ROUTING = Object.freeze({
	allow_fallbacks: true,
	order: DEFAULT_OPENROUTER_PROVIDER_POOL,
	ignore: DEEPSEEK_V4_FLASH_PROVIDER_IGNORE
});

// Explicit route experiments keep model-specific measurements out of unrelated defaults.
// OpenRouter routing contract: https://openrouter.ai/docs/guides/routing/provider-selection
function resolveProviderRouting(
	environment: Record<string, string | undefined>
): AgenticChatOpenRouterProviderRoutingV1 {
	const isPareto = environment.AGENTIC_CHAT_OPENROUTER_MODEL?.trim() === PARETO_MODEL;
	// Pareto has one Unbiased endpoint. Do not carry the DeepSeek-specific
	// provider order/ignore policy into this explicit local quality experiment.
	if (isPareto) return { allow_fallbacks: true };

	const isV41 = isDeepSeekV41FlashModel(environment.AGENTIC_CHAT_OPENROUTER_MODEL?.trim() ?? '');
	// Morph took 44.6s on a narrow final answer and exhausted a 90s attempt
	// on another short answer in the Sep 11 QA runs. Other fallbacks stay open.
	// Sep 13: Modal opened promptly but took 58.1s to generate 1,253 tokens.
	// A header timeout cannot catch that outlier. Keep other fallbacks available.
	const isV4Flash = environment.AGENTIC_CHAT_OPENROUTER_MODEL?.trim() === DEEPSEEK_V4_FLASH_MODEL;
	// Dec 14 production battery (September snapshot, throughput sort): Parasail never
	// answered in under 4.3s (15 passes, median 5.5s; CoreWeave's median was 1.9s), and
	// 9 of 96 actor requests hit the 5s header cutoff with no host attached. Five of the
	// seven retries that then succeeded were Parasail answering at 4.5-6.5s. One turn lost
	// both attempts and saved nothing. The evidence is for this snapshot only: December
	// has five tool hosts and Parasail is one of them.
	const isSeptemberV41 =
		environment.AGENTIC_CHAT_OPENROUTER_MODEL?.trim() === DEEPSEEK_V41_FLASH_MODEL;
	// Dec 15 writer battery (September snapshot): every document edit Makora returned
	// carried the document id and nothing else. 8 of 8 `update_onto_document` calls with
	// its `chatcmpl-tool-` call ids lost `section_edits`; 0 of 21 from the other hosts
	// did. Each lost call failed validation, the repair pass on Makora lost it again, and
	// the edit landed only when a retry reached another host: 28 to 44 seconds for a
	// one-section rewrite. Makora was also slow (median 3.8s against 2.1s). Same scope as
	// Parasail: measured on this snapshot only.
	const ignoredProviders = isV41
		? ['azure', 'morph', 'modal', ...(isSeptemberV41 ? ['parasail', 'makora'] : [])]
		: isV4Flash
			? DEEPSEEK_V4_FLASH_PROVIDER_IGNORE
			: DEFAULT_OPENROUTER_PROVIDER_IGNORE;
	const order = environment.AGENTIC_CHAT_OPENROUTER_PROVIDER_ORDER?.trim();
	const sort = environment.AGENTIC_CHAT_OPENROUTER_PROVIDER_SORT?.trim();
	if (order && sort) throw new Error('Choose a provider order or sort, not both');
	if (sort) {
		if (sort !== 'latency' && sort !== 'throughput' && sort !== 'price')
			throw new Error('Invalid AGENTIC_CHAT_OPENROUTER_PROVIDER_SORT');
		return { allow_fallbacks: true, ignore: ignoredProviders, sort };
	}
	if (order) {
		const providers = order.split(',').map((value) => value.trim());
		if (
			providers.length > 16 ||
			providers.some((value) => !/^[a-z0-9][a-z0-9/_-]{0,63}$/.test(value))
		)
			throw new Error('Invalid AGENTIC_CHAT_OPENROUTER_PROVIDER_ORDER');
		return {
			allow_fallbacks: true,
			ignore: ignoredProviders,
			order: [...new Set(providers)]
		};
	}
	// V4.1 is a different endpoint pool from the V4 measurements above.
	// Sep 11 QA: throughput sorting completed all five-task/three-link turns
	// in 52–54s, narrow edits in 18–30s, and document edits in 21–26s (3 each).
	// Fixed ordering had repeated long-tail misses. Preserve fallback availability
	// and explicit overrides; these samples do not establish a latency guarantee.
	if (isV41) {
		return {
			allow_fallbacks: true,
			ignore: ignoredProviders,
			sort: 'throughput'
		};
	}
	if (
		[GLM_53_MODEL, QWEN_38_27B_FREE_MODEL].some(
			(model) => model === environment.AGENTIC_CHAT_OPENROUTER_MODEL?.trim()
		)
	) {
		return { allow_fallbacks: true, require_parameters: true };
	}
	return isV4Flash ? DEEPSEEK_V4_FLASH_PROVIDER_ROUTING : DEFAULT_OPENROUTER_PROVIDER_ROUTING;
}

export type AgenticChatProviderConfig = {
	routes: readonly AgenticChatOpenAiCompatibleRouteV1[];
	/** Acting-only response-header budget; reviewer clients keep their own default. */
	responseHeadersTimeoutMs?: number;
	/** Explicit reviewer policy; no implicit model fallbacks when configured. */
	reviewer?: { model: string; fallbackModels: readonly string[] };
};

type AgenticChatBaseConfig = {
	/**
	 * AGENTIC_CHAT_WORKFLOW_PROTOTYPE_USER_IDS: the durable project-review cohort. Web admission
	 * applies it before writing a v4 turn; worker preparation re-checks it. The name predates
	 * the retired `/workflow` prototype and is kept because web reads the same variable.
	 */
	workflowPrototypeUserIds?: string[];
	/** Tasker 86: worker preparation for raw v4 review turns. Default off. */
	workflowV4PreparationEnabled?: boolean;
	/** Tasker 87: durable workflow model execution. Default off; requires preparation. */
	workflowV4ExecutionEnabled?: boolean;
	specialistWorkflowsEnabled?: boolean;
	documentReadToolsEnabled?: boolean;
	documentEvidenceHandoffEnabled?: boolean;
	publishedSpecialistsEnabled?: boolean;
	projectReviewV2Enabled?: boolean;
	projectReviewV3Enabled?: boolean;
	/** Jev ranks project records and sections for published specialist reviews. Default off. */
	contextFinderEnabled?: boolean;
	/** Workflow steps whose hidden reasoning is off. Default: none (definitions' `low`). */
	workflowReasoning?: AgenticChatWorkflowReasoningPolicyV1;
	liveVisionEnabled: boolean;
	consumptionBillingEnabled: boolean;
	consumer: AgenticChatConsumerConfig;
	publisher: AgenticChatPublisherConfig;
	providerBudgetMs: number;
	maxProviderRounds: number;
	orchestrationTokenBudget: number;
	/** Jev opening-pass tool narrowing: on (default), shadow (log only), or off. */
	jevToolSelection: 'off' | JevToolSelectionMode;
	/**
	 * AGENTIC_CHAT_HOLD_UNCOMMISSIONED_WRITES (default off): when Jev (on mode)
	 * scores the message below the write-commission threshold, the turn offers
	 * the acting model no mutation schema. Off until the commission shadow log
	 * (provider_commission_observed) justifies it.
	 */
	holdUncommissionedWrites?: boolean;
	maxToolCalls: number;
	maxToolConcurrency: number;
	/**
	 * AGENTIC_CHAT_PROVIDER_INCIDENTS (privacy switch): a model request that stalls or
	 * fails is written in full to `llm_call_incidents` (request, response bytes, timing).
	 * Default on; `false` captures nothing.
	 */
	providerIncidentsEnabled?: boolean;
};

export type AgenticChatConfig = AgenticChatBaseConfig & {
	enabled: true;
	provider: AgenticChatProviderConfig;
};

/**
 * Parse the worker startup envelope without mutating process state.
 *
 * This configuration is constructed only by the dedicated chat-worker
 * entrypoint. Process ownership is the enablement boundary; missing provider
 * configuration fails startup instead of creating a healthy disabled service.
 */
export function loadAgenticChatConfig(
	environment: NodeJS.ProcessEnv = process.env
): AgenticChatConfig {
	if (isProductionProfile(environment.AGENTIC_CHAT_WORKER_PROFILE)) {
		requireExplicitProductionConfig(environment);
	}
	const liveVisionEnabled = parseBoolean(
		environment.AGENT_CHAT_LIVE_VISION_ENABLED,
		false,
		'AGENT_CHAT_LIVE_VISION_ENABLED'
	);
	const consumptionBillingEnabled = parseBoolean(
		environment.PRIVATE_ENABLE_CONSUMPTION_BILLING_GATE,
		false,
		'PRIVATE_ENABLE_CONSUMPTION_BILLING_GATE'
	);
	const workflowV4PreparationEnabled = parseBoolean(
		environment.AGENTIC_CHAT_WORKFLOW_V4_PREPARATION_ENABLED,
		false,
		'AGENTIC_CHAT_WORKFLOW_V4_PREPARATION_ENABLED'
	);
	const documentEvidenceHandoffEnabled = parseBoolean(
		environment.AGENTIC_CHAT_DOCUMENT_EVIDENCE_HANDOFF_ENABLED,
		false,
		'AGENTIC_CHAT_DOCUMENT_EVIDENCE_HANDOFF_ENABLED'
	);
	const projectReviewV3Enabled = parseBoolean(
		environment.AGENTIC_CHAT_PROJECT_REVIEW_V3_ENABLED,
		false,
		'AGENTIC_CHAT_PROJECT_REVIEW_V3_ENABLED'
	);
	const projectReviewV2Enabled = parseBoolean(
		environment.AGENTIC_CHAT_PROJECT_REVIEW_V2_ENABLED,
		false,
		'AGENTIC_CHAT_PROJECT_REVIEW_V2_ENABLED'
	);
	const publishedSpecialistsEnabled = parseBoolean(
		environment.AGENTIC_CHAT_PUBLISHED_SPECIALISTS_ENABLED,
		false,
		'AGENTIC_CHAT_PUBLISHED_SPECIALISTS_ENABLED'
	);
	const documentReadToolsEnabled = parseBoolean(
		environment.AGENTIC_CHAT_DOCUMENT_READ_TOOLS_ENABLED,
		false,
		'AGENTIC_CHAT_DOCUMENT_READ_TOOLS_ENABLED'
	);
	// AGENTIC_CHAT_JEV_SPECIALIST_SELECTION (the retired specialist-selection shadow) is
	// deliberately not read: a value left on a deployed service must not fail startup.
	const contextFinderEnabled = parseBoolean(
		environment.AGENTIC_CHAT_CONTEXT_FINDER_ENABLED,
		false,
		'AGENTIC_CHAT_CONTEXT_FINDER_ENABLED'
	);
	const workflowReasoning = parseWorkflowReasoningOffSteps(
		environment.AGENTIC_CHAT_WORKFLOW_REASONING_OFF_STEPS
	);
	// Retired switches, deliberately not read so a value left on a deployed service
	// cannot fail startup (tasker 136, after the 10-18 soak): AGENTIC_CHAT_LIVE_TEXT_PREVIEW,
	// AGENTIC_CHAT_DIRECT_WRITE_RECEIPT_TEXT, AGENTIC_CHAT_PROVIDER_HEDGING,
	// AGENTIC_CHAT_CONTEXT_FINDER_BROAD, AGENTIC_CHAT_PROVIDER_INCIDENT_DRAIN,
	// AGENTIC_CHAT_CONTEXT_FINDER_CHAT, AGENTIC_CHAT_CONTEXT_FINDER_GLOBAL and
	// AGENTIC_CHAT_CONTINUATION_REASONING. Each one's "on" behavior is now the only one.
	// Retired 2026-12-05 the same way: the two account allowlists
	// AGENTIC_CHAT_CONTEXT_FINDER_CHAT_USER_IDS and AGENTIC_CHAT_CARRY_USER_IDS. Every
	// account's chats now get picked context and the carry from the chat's last turns.
	const specialistWorkflowsEnabled = parseBoolean(
		environment.AGENTIC_CHAT_SPECIALIST_WORKFLOWS_ENABLED,
		false,
		'AGENTIC_CHAT_SPECIALIST_WORKFLOWS_ENABLED'
	);
	const workflowV4ExecutionEnabled = parseBoolean(
		environment.AGENTIC_CHAT_WORKFLOW_EXECUTION_ENABLED,
		false,
		'AGENTIC_CHAT_WORKFLOW_EXECUTION_ENABLED'
	);
	if (workflowV4ExecutionEnabled && !workflowV4PreparationEnabled) {
		throw new Error(
			'AGENTIC_CHAT_WORKFLOW_EXECUTION_ENABLED requires AGENTIC_CHAT_WORKFLOW_V4_PREPARATION_ENABLED'
		);
	}
	const consumer: AgenticChatConsumerConfig = {
		concurrency: parsePositiveInteger(
			environment.CHAT_CONCURRENCY,
			DEFAULT_AGENTIC_CHAT_CONSUMER_CONFIG.concurrency,
			'CHAT_CONCURRENCY'
		),
		pollIntervalMs: parsePositiveInteger(
			environment.CHAT_POLL_INTERVAL_MS,
			DEFAULT_AGENTIC_CHAT_CONSUMER_CONFIG.pollIntervalMs,
			'CHAT_POLL_INTERVAL_MS'
		),
		idlePollIntervalMs: parsePositiveInteger(
			environment.CHAT_IDLE_POLL_INTERVAL_MS,
			DEFAULT_AGENTIC_CHAT_CONSUMER_CONFIG.idlePollIntervalMs,
			'CHAT_IDLE_POLL_INTERVAL_MS'
		),
		workerTimeoutMs: parsePositiveInteger(
			environment.CHAT_WORKER_TIMEOUT_MS,
			DEFAULT_AGENTIC_CHAT_CONSUMER_CONFIG.workerTimeoutMs,
			'CHAT_WORKER_TIMEOUT_MS'
		),
		drainTimeoutMs: parsePositiveInteger(
			environment.CHAT_DRAIN_TIMEOUT_MS,
			DEFAULT_AGENTIC_CHAT_CONSUMER_CONFIG.drainTimeoutMs,
			'CHAT_DRAIN_TIMEOUT_MS'
		),
		// Turn-lease timing is one policy with the database's thresholds
		// (AGENTIC_CHAT_TURN_LEASE_POLICY_V1), not deployment configuration.
		// CHAT_STALLED_TIMEOUT_MS is retired: the database decides when a turn is dead.
		leaseRenewIntervalMs: DEFAULT_AGENTIC_CHAT_CONSUMER_CONFIG.leaseRenewIntervalMs,
		leaseSelfFenceAfterMs: DEFAULT_AGENTIC_CHAT_CONSUMER_CONFIG.leaseSelfFenceAfterMs,
		recoverySweepIntervalMs: DEFAULT_AGENTIC_CHAT_CONSUMER_CONFIG.recoverySweepIntervalMs
	};
	validateAgenticChatConsumerConfig(consumer);
	const publisher = loadPublisherConfig(environment);
	const providerBudgetMs = parsePositiveInteger(
		environment.CHAT_PROVIDER_BUDGET_MS,
		DEFAULT_AGENTIC_CHAT_PROVIDER_BUDGET_MS,
		'CHAT_PROVIDER_BUDGET_MS'
	);
	if (providerBudgetMs >= consumer.workerTimeoutMs) {
		throw new Error('CHAT_PROVIDER_BUDGET_MS must be below CHAT_WORKER_TIMEOUT_MS');
	}
	const maxProviderRounds = parsePositiveInteger(
		environment.CHAT_MAX_TOOL_ROUNDS,
		DEFAULT_AGENTIC_CHAT_MAX_TOOL_ROUNDS,
		'CHAT_MAX_TOOL_ROUNDS'
	);
	// Jev opening-pass tool narrowing (docs/research/jev-tool-selection-2026-09-18).
	// On by default: 0/64 eval misses, fail-open to the full surface, and the one-shot
	// surface repair restores omitted tools. `shadow` logs the selection without
	// changing the turn; `off` is the kill switch.
	const jevToolSelection = parseJevToolSelection(environment.AGENTIC_CHAT_JEV_TOOL_SELECTION);
	const holdUncommissionedWrites = parseBoolean(
		environment.AGENTIC_CHAT_HOLD_UNCOMMISSIONED_WRITES,
		false,
		'AGENTIC_CHAT_HOLD_UNCOMMISSIONED_WRITES'
	);
	const maxToolCalls = parsePositiveInteger(
		environment.CHAT_MAX_TOOL_CALLS,
		DEFAULT_AGENTIC_CHAT_MAX_TOOL_CALLS,
		'CHAT_MAX_TOOL_CALLS'
	);
	const maxToolConcurrency = parsePositiveInteger(
		environment.CHAT_MAX_TOOL_CONCURRENCY,
		DEFAULT_AGENTIC_CHAT_MAX_TOOL_CONCURRENCY,
		'CHAT_MAX_TOOL_CONCURRENCY'
	);
	const providerIncidentsEnabled = parseBoolean(
		environment.AGENTIC_CHAT_PROVIDER_INCIDENTS,
		true,
		'AGENTIC_CHAT_PROVIDER_INCIDENTS'
	);
	validateAgenticChatDrainTimeout(consumer.drainTimeoutMs);

	return {
		enabled: true,
		workflowPrototypeUserIds: parseChatWorkflowPrototypeUsers(
			environment.AGENTIC_CHAT_WORKFLOW_PROTOTYPE_USER_IDS
		),
		workflowV4PreparationEnabled,
		workflowV4ExecutionEnabled,
		specialistWorkflowsEnabled,
		documentReadToolsEnabled,
		publishedSpecialistsEnabled,
		projectReviewV2Enabled,
		projectReviewV3Enabled,
		documentEvidenceHandoffEnabled,
		contextFinderEnabled,
		workflowReasoning,
		liveVisionEnabled,
		consumptionBillingEnabled,
		consumer,
		publisher,
		providerBudgetMs,
		maxProviderRounds,
		orchestrationTokenBudget: parsePositiveInteger(
			environment.FASTCHAT_ORCHESTRATION_TOKEN_BUDGET,
			DEFAULT_ORCHESTRATION_TOKEN_BUDGET,
			'FASTCHAT_ORCHESTRATION_TOKEN_BUDGET'
		),
		jevToolSelection,
		holdUncommissionedWrites,
		maxToolCalls,
		maxToolConcurrency,
		providerIncidentsEnabled,
		provider: loadProviderConfig(environment)
	};
}

function isProductionProfile(value: string | undefined): boolean {
	if (value === undefined) return false;
	if (value === 'production') return true;
	throw new Error('AGENTIC_CHAT_WORKER_PROFILE must be exactly production when set');
}

const PRODUCTION_REQUIRED_CONFIG = Object.freeze([
	'CHAT_CONCURRENCY',
	'CHAT_POLL_INTERVAL_MS',
	'CHAT_WORKER_TIMEOUT_MS',
	'CHAT_PROVIDER_BUDGET_MS',
	'CHAT_DRAIN_TIMEOUT_MS',
	'CHAT_PUBLISHER_TURN_PENDING_SOFT_BYTES',
	'CHAT_PUBLISHER_TURN_PENDING_HARD_BYTES',
	'CHAT_PUBLISHER_WORKER_PENDING_SOFT_BYTES',
	'CHAT_PUBLISHER_WORKER_PENDING_HARD_BYTES',
	'CHAT_PUBLISHER_TURN_PENDING_SOFT_EVENTS',
	'CHAT_PUBLISHER_TURN_PENDING_HARD_EVENTS',
	'CHAT_PUBLISHER_WORKER_PENDING_SOFT_EVENTS',
	'CHAT_PUBLISHER_WORKER_PENDING_HARD_EVENTS',
	'AGENT_CHAT_LIVE_VISION_ENABLED'
] as const);

function requireExplicitProductionConfig(environment: NodeJS.ProcessEnv): void {
	for (const name of PRODUCTION_REQUIRED_CONFIG) {
		const value = environment[name];
		if (value === undefined || value.trim() === '') {
			throw new Error(`${name} must be explicitly configured for the production profile`);
		}
	}
}

function loadPublisherConfig(environment: NodeJS.ProcessEnv): AgenticChatPublisherConfig {
	const config: AgenticChatPublisherConfig = {
		...DEFAULT_AGENTIC_CHAT_PUBLISHER_CONFIG,
		turnPendingSoftBytes: parsePositiveInteger(
			environment.CHAT_PUBLISHER_TURN_PENDING_SOFT_BYTES,
			DEFAULT_AGENTIC_CHAT_PUBLISHER_CONFIG.turnPendingSoftBytes,
			'CHAT_PUBLISHER_TURN_PENDING_SOFT_BYTES'
		),
		turnPendingHardBytes: parsePositiveInteger(
			environment.CHAT_PUBLISHER_TURN_PENDING_HARD_BYTES,
			DEFAULT_AGENTIC_CHAT_PUBLISHER_CONFIG.turnPendingHardBytes,
			'CHAT_PUBLISHER_TURN_PENDING_HARD_BYTES'
		),
		workerPendingSoftBytes: parsePositiveInteger(
			environment.CHAT_PUBLISHER_WORKER_PENDING_SOFT_BYTES,
			DEFAULT_AGENTIC_CHAT_PUBLISHER_CONFIG.workerPendingSoftBytes,
			'CHAT_PUBLISHER_WORKER_PENDING_SOFT_BYTES'
		),
		workerPendingHardBytes: parsePositiveInteger(
			environment.CHAT_PUBLISHER_WORKER_PENDING_HARD_BYTES,
			DEFAULT_AGENTIC_CHAT_PUBLISHER_CONFIG.workerPendingHardBytes,
			'CHAT_PUBLISHER_WORKER_PENDING_HARD_BYTES'
		),
		turnPendingSoftEvents: parsePositiveInteger(
			environment.CHAT_PUBLISHER_TURN_PENDING_SOFT_EVENTS,
			DEFAULT_AGENTIC_CHAT_PUBLISHER_CONFIG.turnPendingSoftEvents,
			'CHAT_PUBLISHER_TURN_PENDING_SOFT_EVENTS'
		),
		turnPendingHardEvents: parsePositiveInteger(
			environment.CHAT_PUBLISHER_TURN_PENDING_HARD_EVENTS,
			DEFAULT_AGENTIC_CHAT_PUBLISHER_CONFIG.turnPendingHardEvents,
			'CHAT_PUBLISHER_TURN_PENDING_HARD_EVENTS'
		),
		workerPendingSoftEvents: parsePositiveInteger(
			environment.CHAT_PUBLISHER_WORKER_PENDING_SOFT_EVENTS,
			DEFAULT_AGENTIC_CHAT_PUBLISHER_CONFIG.workerPendingSoftEvents,
			'CHAT_PUBLISHER_WORKER_PENDING_SOFT_EVENTS'
		),
		workerPendingHardEvents: parsePositiveInteger(
			environment.CHAT_PUBLISHER_WORKER_PENDING_HARD_EVENTS,
			DEFAULT_AGENTIC_CHAT_PUBLISHER_CONFIG.workerPendingHardEvents,
			'CHAT_PUBLISHER_WORKER_PENDING_HARD_EVENTS'
		)
	};
	validateAgenticChatPublisherConfig(config);
	return Object.freeze(config);
}

function parseBoolean(value: string | undefined, fallback: boolean, name: string): boolean {
	if (value === undefined || value.trim() === '') return fallback;
	if (value === 'true') return true;
	if (value === 'false') return false;
	throw new Error(`${name} must be exactly true or false`);
}

const WORKFLOW_STEP_KEYS = ['planner', 'project_analyst', 'risk_reviewer', 'editor'] as const;

/** `all`, or a comma list of workflow steps whose hidden reasoning is switched off. */
function parseWorkflowReasoningOffSteps(
	value: string | undefined
): AgenticChatWorkflowReasoningPolicyV1 {
	const trimmed = value?.trim() ?? '';
	if (!trimmed) return Object.freeze({});
	const steps = trimmed === 'all' ? WORKFLOW_STEP_KEYS : trimmed.split(',').map((s) => s.trim());
	const policy: Partial<Record<(typeof WORKFLOW_STEP_KEYS)[number], 'none'>> = {};
	for (const step of steps) {
		if (!(WORKFLOW_STEP_KEYS as readonly string[]).includes(step))
			throw new Error(
				'AGENTIC_CHAT_WORKFLOW_REASONING_OFF_STEPS must be all or a comma list of planner, project_analyst, risk_reviewer, editor'
			);
		policy[step as (typeof WORKFLOW_STEP_KEYS)[number]] = 'none';
	}
	return Object.freeze(policy);
}

function parseJevToolSelection(value: string | undefined): 'off' | JevToolSelectionMode {
	const normalized = value?.trim() ?? '';
	if (normalized === '') return 'on';
	if (normalized === 'off' || normalized === 'shadow' || normalized === 'on') return normalized;
	throw new Error('AGENTIC_CHAT_JEV_TOOL_SELECTION must be exactly off, shadow, or on');
}

function parsePositiveInteger(value: string | undefined, fallback: number, name: string): number {
	if (value === undefined || value.trim() === '') return fallback;
	if (!/^\d+$/.test(value)) throw new Error(`${name} must be a positive integer`);
	const parsed = Number(value);
	if (!Number.isSafeInteger(parsed) || parsed < 1) {
		throw new Error(`${name} must be a positive safe integer`);
	}
	return parsed;
}

function loadProviderConfig(environment: NodeJS.ProcessEnv): AgenticChatProviderConfig {
	const apiKey = canonicalRequiredValue(
		environment.PRIVATE_OPENROUTER_API_KEY,
		'PRIVATE_OPENROUTER_API_KEY',
		2_048
	);
	const model = canonicalRequiredValue(
		environment.AGENTIC_CHAT_OPENROUTER_MODEL,
		'AGENTIC_CHAT_OPENROUTER_MODEL',
		256
	);
	// The December launch has fewer ZDR tool hosts. Keep September available
	// for chat only. An explicit list replaces it and an empty list disables it.
	const fallbackModels = parseFallbackModels(
		environment.AGENTIC_CHAT_OPENROUTER_FALLBACK_MODELS ??
			(model === DEEPSEEK_V41_FLASH_1214_MODEL ? DEEPSEEK_V41_FLASH_MODEL : undefined),
		model
	);
	const baseUrl = cleanHttpsBaseUrl(
		environment.AGENTIC_CHAT_OPENROUTER_BASE_URL ?? DEFAULT_OPENROUTER_BASE_URL
	);
	const route = Object.freeze({
		id: 'openrouter',
		kind: 'openrouter' as const,
		baseUrl,
		apiKey,
		model,
		fallbackModels,
		providerRouting: resolveProviderRouting(environment)
	});
	const reviewerModelValue = environment.AGENTIC_CHAT_REVIEWER_MODEL;
	if (!reviewerModelValue && environment.AGENTIC_CHAT_REVIEWER_FALLBACK_MODELS) {
		throw new Error(
			'AGENTIC_CHAT_REVIEWER_FALLBACK_MODELS requires AGENTIC_CHAT_REVIEWER_MODEL'
		);
	}
	const reviewerModel =
		reviewerModelValue === undefined
			? null
			: canonicalRequiredValue(reviewerModelValue, 'AGENTIC_CHAT_REVIEWER_MODEL', 256);
	return Object.freeze({
		routes: Object.freeze([route]),
		responseHeadersTimeoutMs:
			model === PARETO_MODEL
				? PARETO_RESPONSE_HEADERS_TIMEOUT_MS
				: DEFAULT_AGENTIC_CHAT_RESPONSE_HEADERS_TIMEOUT_MS,
		...(reviewerModel
			? {
					reviewer: Object.freeze({
						model: reviewerModel,
						fallbackModels: parseFallbackModels(
							environment.AGENTIC_CHAT_REVIEWER_FALLBACK_MODELS,
							reviewerModel,
							'AGENTIC_CHAT_REVIEWER_FALLBACK_MODELS'
						)
					})
				}
			: {})
	});
}

function parseFallbackModels(
	value: string | undefined,
	primaryModel: string,
	name = 'AGENTIC_CHAT_OPENROUTER_FALLBACK_MODELS'
): readonly string[] {
	if (value === undefined || value === '') return Object.freeze([]);
	const entries = value.split(',');
	if (entries.some((entry) => !entry)) {
		throw new Error(`${name} must be a comma-separated canonical model list`);
	}
	const models = entries.map((entry) => canonicalRequiredValue(entry, name, 256));
	if (models.length > 3) {
		throw new Error(`${name} supports at most three models`);
	}
	if (new Set(models).size !== models.length || models.includes(primaryModel)) {
		throw new Error(`${name} must be unique and exclude the primary model`);
	}
	return Object.freeze(models);
}

function canonicalRequiredValue(
	value: string | undefined,
	name: string,
	maximumLength: number
): string {
	if (
		value === undefined ||
		!value ||
		value !== value.trim() ||
		value.length > maximumLength ||
		/[\r\n]/.test(value)
	) {
		throw new Error(`${name} must be a nonempty canonical value`);
	}
	return value;
}

function cleanHttpsBaseUrl(value: string): string {
	if (!value || value !== value.trim()) {
		throw new Error('AGENTIC_CHAT_OPENROUTER_BASE_URL must be a clean HTTPS base URL');
	}
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new Error('AGENTIC_CHAT_OPENROUTER_BASE_URL must be a clean HTTPS base URL');
	}
	if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
		throw new Error('AGENTIC_CHAT_OPENROUTER_BASE_URL must be a clean HTTPS base URL');
	}
	return value.replace(/\/+$/, '');
}
