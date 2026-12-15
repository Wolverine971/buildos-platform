// packages/smart-llm/src/model-config.ts

import type { JSONProfile, ModelCapabilities, ModelProfile, TextProfile } from './types';

export const KIMI_EXPERIMENT_MODEL = 'moonshotai/kimi-k2.6' as const;
export const KIMI_CODING_MODEL = 'moonshotai/kimi-k2.7-code' as const;
export const KIMI_EXPERIMENT_MODELS = [KIMI_EXPERIMENT_MODEL, KIMI_CODING_MODEL] as const;
export const KIMI_K3_MODEL = 'moonshotai/kimi-k3' as const;
export const PARETO_MODEL = 'unbiased/pareto' as const;
export const QWEN_37_PLUS_EXPERIMENT_MODEL = 'qwen/qwen3.7-plus' as const;
export const GPT_6_LUNA_MODEL = 'openai/gpt-6-luna' as const;
/** Retired from the Agentic Chat reviewer default (DJ 2026-09-25); explicit-only, never in automatic lanes. */
export const GPT_56_LUNA_MODEL = 'openai/gpt-5.6-luna' as const;
export const GROK_47_MODEL = 'x-ai/grok-4.7' as const;
export const DEEPSEEK_V4_FLASH_MODEL = 'deepseek/deepseek-v4-flash' as const;
export const DEEPSEEK_V41_FLASH_MODEL = 'deepseek/deepseek-v4.1-flash' as const;
export const DEEPSEEK_V41_FLASH_CANONICAL = 'deepseek/deepseek-v4.1-flash-20260910' as const;
export const DEEPSEEK_V41_FLASH_1017_MODEL = 'deepseek/deepseek-v4.1-flash-1017' as const;
export const DEEPSEEK_V41_FLASH_1017_CANONICAL = 'deepseek/deepseek-v4.1-flash-20261017' as const;
export const DEEPSEEK_V41_FLASH_1214_MODEL = 'deepseek/deepseek-v4.1-flash-1214' as const;
export const DEEPSEEK_V41_FLASH_1214_CANONICAL = 'deepseek/deepseek-v4.1-flash-20261214' as const;

// A full snapshot on a receipt may be a different model from the request's primary.
// Only map known releases. Never infer a routing destination by stripping the date.
const flashRequestIds = new Map<string, string>([
	[DEEPSEEK_V41_FLASH_CANONICAL, DEEPSEEK_V41_FLASH_MODEL],
	[DEEPSEEK_V41_FLASH_1017_CANONICAL, DEEPSEEK_V41_FLASH_1017_MODEL],
	[DEEPSEEK_V41_FLASH_1214_CANONICAL, DEEPSEEK_V41_FLASH_1214_MODEL]
]);

export function deepSeekV41FlashRequestId(snapshot: string): string | undefined {
	return flashRequestIds.get(snapshot);
}

export function isDeepSeekV41FlashModel(model: string): boolean {
	return (
		model === DEEPSEEK_V41_FLASH_1017_MODEL ||
		model === DEEPSEEK_V41_FLASH_1214_MODEL ||
		/^deepseek\/deepseek-v4\.1-flash(?:-\d{8})?$/.test(model)
	);
}
/**
 * V4 Flash hosts on OpenRouter's /endpoints/zdr list, fastest measured first.
 * Every request already requires ZDR; a non-ZDR host in an `order` would only be
 * a dead preference. A fixed order also keeps a turn's rounds on one host, so
 * rounds 2+ hit its prompt cache (54-89% cached vs 0 when rounds hop hosts).
 *
 * 2026-11-05 (tasker 151), 30 days of our V4 Flash calls in `llm_usage_logs`,
 * output tok/s p50 / p10 on calls with >=200 output tokens:
 *   Relace 133 / 65 (fp4; cheapest input $0.045/M, $0.45/M out)
 *   Parasail 74 / 40 ($0.14 / $0.28)
 *   DeepInfra 38 / 26 ($0.09 / $0.18; cheapest overall)
 *   Fireworks: no calls yet ($0.105 / $0.21). Added unmeasured because it is the
 *     only ZDR host here besides Venice that serves `tool_choice: none`; recheck
 *     its tok/s after a week of traffic.
 *   Venice 30 / 20 (slow; last resort). DigitalOcean 26 / 16: ignored, see below.
 * Dropped: NextBit (last served 2026-09-27) and Open Inference (2026-10-19) no
 * longer list V4 Flash at all. Novita (104 / 74) and Crusoe (203 / 110) were fast
 * but no longer list V4 Flash either; re-add them if they come back on the ZDR list.
 * `tool_choice: none` is served only by Fireworks, Venice, SiliconFlow, Wafer and
 * Azure, so a tool-free pass that sends it skips Relace/Parasail/DeepInfra.
 */
export const DEEPSEEK_V4_FLASH_ZDR_PROVIDER_ORDER: readonly string[] = Object.freeze([
	'relace',
	'parasail',
	'deepinfra',
	'fireworks',
	'venice'
]);
/**
 * ZDR V4 Flash hosts we never want, even as a fallback (2026-11-05):
 * SiliconFlow's slowest tenth runs at 15-25 tok/s (31 s decide rounds in the lab);
 * Mancer has no prompt cache and was a 2026-08 timeout host; Wafer charges $0.60/M
 * input (13x Relace) and its continuations missed the cache in QA. DigitalOcean
 * was a 2026-08-22 project-loop timeout host and is the slowest left (16 tok/s p10).
 */
export const DEEPSEEK_V4_FLASH_ZDR_PROVIDER_IGNORE: readonly string[] = Object.freeze([
	'siliconflow',
	'mancer',
	'wafer',
	'digitalocean'
]);
export const DEEPSEEK_V4_PRO_MODEL = 'deepseek/deepseek-v4-pro' as const;
export const MINIMAX_M3_MODEL = 'minimax/minimax-m3' as const;
export const XIAOMI_MIMO_V25_MODEL = 'xiaomi/mimo-v2.5' as const;
export const XIAOMI_MIMO_V26_FLASH_MODEL = 'xiaomi/mimo-v2.6-flash' as const;
export const TENCENT_HY3_PREVIEW_MODEL = 'tencent/hy3-preview' as const;
export const TENCENT_HY3_MODEL = 'tencent/hy3' as const;
export const TENCENT_HY4_FLASH_MODEL = 'tencent/hy4-flash' as const;
/** Historical receipt pricing only; active routes use GLM_53_MODEL. */
export const GLM_52_MODEL = 'z-ai/glm-5.2' as const;
export const GLM_53_MODEL = 'z-ai/glm-5.3' as const;
export const QWEN_38_27B_FREE_MODEL = 'qwen/qwen3.8-27b:free' as const;
export const GLM_53_FLASH_MODEL = 'z-ai/glm-5.3-flash' as const;
export const NEX_N2_MINI_MODEL = 'nex-agi/nex-n2-mini' as const;
export const POOLSIDE_LAGUNA_XS_21_MODEL = 'poolside/laguna-xs-2.1' as const;
export const GEMINI_37_FLASH_MODEL = 'google/gemini-3.7-flash' as const;
export const GEMINI_31_FLASH_LITE_MODEL = 'google/gemini-3.1-flash-lite' as const;
export const ACTIVE_EXPERIMENT_MODEL = GLM_53_FLASH_MODEL;
export const ACTIVE_EXPERIMENT_MODELS = [
	GLM_53_FLASH_MODEL,
	GPT_6_LUNA_MODEL,
	GROK_47_MODEL
] as const;
export const MAXIMUM_WORK_MODEL = KIMI_K3_MODEL;
// Universal last-resort fallback used only when lane resolution yields no models.
// Deliberately decoupled from ACTIVE_EXPERIMENT_MODEL so rotating the current
// experiment never silently changes the global safety net. DeepSeek V4 Flash is a
// stable, widely available, strong tool-caller present across the text/json/tool lanes.
export const LAST_RESORT_MODEL = DEEPSEEK_V4_FLASH_MODEL;
export const AGENT_STATE_RECONCILIATION_MODEL = DEEPSEEK_V4_FLASH_MODEL;
export const AGENT_STATE_RECONCILIATION_MODELS = [AGENT_STATE_RECONCILIATION_MODEL] as const;

const deepSeekV41FlashProfile: ModelProfile = {
	id: DEEPSEEK_V41_FLASH_MODEL,
	name: 'DeepSeek V4.1 Flash',
	// Keep heuristic quality/speed scores at the V4 baseline until a
	// representative BuildOS evaluation establishes a routing advantage.
	speed: 4.6,
	smartness: 4.85,
	creativity: 4.3,
	// DeepInfra's ZDR endpoint supports forced tools and JSON schemas.
	// Budget its $0.30/$1.20 rate, not DeepSeek's time-dependent off-peak
	// $0.15/$0.60 price (that endpoint does not support required tools).
	cost: 0.3,
	outputCost: 1.2,
	provider: 'deepseek',
	bestFor: [
		'agentic-workflows',
		'coding-assistants',
		'json-mode',
		'structured-output',
		'tool-calling',
		'multimodal',
		'1m-context'
	],
	limitations: [
		'new-endpoint',
		'provider-price-variable',
		'forced-tools-provider-dependent',
		'not-default-production-routing'
	],
	capabilities: {
		jsonMode: true,
		structuredOutputs: true,
		tools: true,
		reasoning: true,
		multimodal: true,
		longContext: true
	}
};

export const MODEL_CATALOG: Record<string, ModelProfile> = {
	[PARETO_MODEL]: {
		id: PARETO_MODEL,
		name: 'Pareto',
		speed: 3,
		smartness: 4.9,
		creativity: 4.6,
		cost: 2.5,
		outputCost: 7.5,
		provider: 'unbiased',
		bestFor: [
			'dev-trial',
			'agentic-workflows',
			'coding-assistants',
			'tool-calling',
			'multimodal',
			'262k-context'
		],
		limitations: [
			'composite-model',
			'not-default-production-routing',
			'single-provider',
			'non-zdr-endpoint',
			'provider-retention-up-to-30-days',
			'tool-choice-auto-only',
			'no-response-format',
			'model-composition-may-change'
		],
		capabilities: {
			tools: true,
			multimodal: true,
			longContext: true
		}
	},
	[DEEPSEEK_V41_FLASH_MODEL]: deepSeekV41FlashProfile,
	[DEEPSEEK_V41_FLASH_1017_MODEL]: {
		...deepSeekV41FlashProfile,
		id: DEEPSEEK_V41_FLASH_1017_MODEL,
		name: 'DeepSeek V4.1 Flash 1017',
		// Undiscounted DeepInfra FP8 rates; actual provider receipts take precedence.
		cost: 0.2,
		outputCost: 0.6
	},
	[DEEPSEEK_V41_FLASH_1214_MODEL]: {
		...deepSeekV41FlashProfile,
		id: DEEPSEEK_V41_FLASH_1214_MODEL,
		name: 'DeepSeek V4.1 Flash 1214',
		// Undiscounted Crusoe FP8 ZDR rates (2026-12-14). Provider receipts take precedence.
		cost: 0.29,
		outputCost: 1.2
	},
	[GLM_53_FLASH_MODEL]: {
		id: GLM_53_FLASH_MODEL,
		name: 'GLM 5.3 Flash',
		speed: 3.5,
		smartness: 5,
		creativity: 4.6,
		// OpenRouter/Z.AI launch pricing is 50% off the standard $0.15/$0.50
		// rates. The spend guard's 2x safety multiplier still admits the full-price
		// endpoint while reserving enough budget if the promotion ends.
		cost: 0.075,
		outputCost: 0.25,
		provider: 'z-ai',
		bestFor: [
			'dev-experiment',
			'long-horizon-software-engineering',
			'agentic-workflows',
			'complex-reasoning',
			'json-mode',
			'structured-output',
			'tool-calling',
			'multimodal',
			'1m-context',
			'quality-value-profile'
		],
		limitations: [
			'launch-discount-temporary',
			'provider-price-variable',
			'reasoning-verbosity',
			'not-balanced-production-routing'
		],
		capabilities: {
			jsonMode: true,
			structuredOutputs: true,
			tools: true,
			reasoning: true,
			multimodal: true,
			longContext: true
		}
	},
	[GEMINI_37_FLASH_MODEL]: {
		id: GEMINI_37_FLASH_MODEL,
		name: 'Gemini 3.7 Flash',
		speed: 4.5,
		smartness: 4.95,
		creativity: 4.6,
		cost: 0.375,
		outputCost: 1.875,
		provider: 'google',
		bestFor: [
			'agentic-workflows',
			'knowledge-work',
			'agentic-coding',
			'json-mode',
			'structured-output',
			'tool-calling',
			'multimodal',
			'document-understanding',
			'computer-use',
			'1m-context',
			'quality-value-profile'
		],
		limitations: [
			'launch-discount-temporary',
			'single-zdr-provider-family',
			'temperature-unsupported-on-zdr-routes'
		],
		capabilities: {
			jsonMode: true,
			structuredOutputs: true,
			tools: true,
			reasoning: true,
			multimodal: true,
			longContext: true
		}
	},
	[GEMINI_31_FLASH_LITE_MODEL]: {
		id: GEMINI_31_FLASH_LITE_MODEL,
		name: 'Gemini 3.1 Flash Lite',
		speed: 4.7,
		smartness: 4.5,
		creativity: 4.2,
		cost: 0.25,
		outputCost: 1.5,
		provider: 'google',
		bestFor: [
			'ultra-fast',
			'high-volume-text',
			'json-mode',
			'tool-calling',
			'classification',
			'lightweight-routing',
			'1m-context'
		],
		limitations: ['provider-availability-variable'],
		capabilities: {
			jsonMode: true,
			structuredOutputs: true,
			tools: true,
			reasoning: true,
			multimodal: true,
			longContext: true
		}
	},
	[DEEPSEEK_V4_FLASH_MODEL]: {
		id: DEEPSEEK_V4_FLASH_MODEL,
		name: 'DeepSeek V4 Flash',
		speed: 4.6,
		smartness: 4.85,
		creativity: 4.3,
		cost: 0.098,
		outputCost: 0.196,
		provider: 'deepseek',
		bestFor: [
			'low-cost-agentic-workflows',
			'coding-assistants',
			'json-mode',
			'tool-calling',
			'long-context',
			'1m-context',
			'high-throughput'
		],
		limitations: ['new-endpoint', 'text-only'],
		capabilities: {
			jsonMode: true,
			tools: true,
			reasoning: true,
			longContext: true
		}
	},
	[DEEPSEEK_V4_PRO_MODEL]: {
		id: DEEPSEEK_V4_PRO_MODEL,
		name: 'DeepSeek V4 Pro',
		speed: 2.8,
		smartness: 5,
		creativity: 4.5,
		cost: 0.435,
		outputCost: 0.87,
		provider: 'deepseek',
		bestFor: [
			'frontier-open-source-reasoning',
			'long-horizon-agentic-workflows',
			'full-codebase-analysis',
			'complex-coding',
			'large-scale-synthesis',
			'1m-context'
		],
		limitations: ['higher-cost-than-flash', 'text-only', 'reasoning-tokens-can-increase-cost'],
		capabilities: {
			jsonMode: true,
			tools: true,
			reasoning: true,
			longContext: true
		}
	},
	[GLM_52_MODEL]: {
		id: GLM_52_MODEL,
		name: 'GLM 5.2 (historical pricing)',
		speed: 3.1,
		smartness: 5,
		cost: 0.9226,
		outputCost: 2.8996,
		provider: 'z-ai',
		bestFor: [],
		limitations: ['not-default-production-routing', 'historical-pricing-only']
	},
	[GLM_53_MODEL]: {
		id: GLM_53_MODEL,
		name: 'GLM 5.3',
		speed: 3.1,
		smartness: 5,
		creativity: 4.6,
		// Standard rates; provider discounts are temporary.
		cost: 1.4,
		outputCost: 4.4,
		provider: 'z-ai',
		bestFor: [
			'long-horizon-agentic-workflows',
			'project-level-software-engineering',
			'complex-multi-step-automation',
			'json-mode',
			'structured-output',
			'tool-calling',
			'parallel-tool-calls',
			'1m-context',
			'quality-profile'
		],
		limitations: [
			'higher-cost-than-defaults',
			'text-only',
			'reasoning-tokens-can-increase-cost',
			'always-on-reasoning'
		],
		capabilities: {
			jsonMode: true,
			structuredOutputs: true,
			tools: true,
			reasoning: true,
			longContext: true
		}
	},
	[QWEN_38_27B_FREE_MODEL]: {
		id: QWEN_38_27B_FREE_MODEL,
		name: 'Qwen3.8 27B (free)',
		speed: 3.5,
		smartness: 4.2,
		creativity: 4,
		cost: 0,
		outputCost: 0,
		provider: 'qwen',
		bestFor: ['dev-trial', 'multimodal', 'structured-output', 'tool-calling', '262k-context'],
		limitations: ['not-default-production-routing', 'free-rate-limits', 'single-provider'],
		// ModelRun advertises schema output, but not json_object response format.
		capabilities: {
			structuredOutputs: true,
			tools: true,
			reasoning: true,
			multimodal: true,
			longContext: true
		}
	},
	[TENCENT_HY3_PREVIEW_MODEL]: {
		id: TENCENT_HY3_PREVIEW_MODEL,
		name: 'Tencent Hy3 Preview',
		speed: 4.4,
		smartness: 4.65,
		creativity: 4.1,
		cost: 0.066,
		outputCost: 0.26,
		provider: 'tencent',
		bestFor: [
			'ultra-low-cost-agentic-workflows',
			'tool-calling',
			'coding-assistants',
			'fast-text-generation',
			'configurable-reasoning',
			'262k-context'
		],
		limitations: ['preview-model', 'text-only', 'no-json-response-format', '262k-context'],
		capabilities: {
			tools: true,
			reasoning: true,
			longContext: true
		}
	},
	[TENCENT_HY3_MODEL]: {
		id: TENCENT_HY3_MODEL,
		name: 'Tencent Hy3',
		speed: 4.4,
		smartness: 4.75,
		creativity: 4.2,
		cost: 0.2,
		outputCost: 0.8,
		provider: 'tencent',
		bestFor: [
			'low-cost-agentic-workflows',
			'tool-calling',
			'coding-assistants',
			'fast-text-generation',
			'configurable-reasoning',
			'262k-context'
		],
		limitations: [
			'text-only',
			'no-json-response-format',
			'not-default-production-routing',
			'non-zdr-endpoint',
			'262k-context'
		],
		capabilities: {
			tools: true,
			reasoning: true,
			longContext: true
		}
	},
	[TENCENT_HY4_FLASH_MODEL]: {
		id: TENCENT_HY4_FLASH_MODEL,
		name: 'Tencent Hy4 Flash',
		speed: 4.4,
		smartness: 4.75,
		creativity: 4.2,
		// Fireworks and DeepInfra both list ZDR routes at this rate.
		cost: 0.07,
		outputCost: 0.281,
		provider: 'tencent',
		bestFor: ['low-cost-agentic-workflows', 'tool-calling', 'structured-output', '1m-context'],
		capabilities: {
			jsonMode: true,
			structuredOutputs: true,
			tools: true,
			reasoning: true,
			multimodal: true,
			longContext: true
		}
	},
	[MINIMAX_M3_MODEL]: {
		id: MINIMAX_M3_MODEL,
		name: 'MiniMax M3',
		speed: 3.8,
		smartness: 4.9,
		creativity: 4.5,
		cost: 0.3,
		outputCost: 1.2,
		provider: 'minimax',
		bestFor: [
			'long-horizon-agentic-workflows',
			'coding-assistants',
			'tool-calling',
			'multimodal',
			'image-video-understanding',
			'json-mode',
			'long-output',
			'1m-advertised-context'
		],
		limitations: ['new-model', 'openrouter-endpoint-512k-prompt-cap'],
		capabilities: {
			jsonMode: true,
			tools: true,
			reasoning: true,
			multimodal: true,
			longContext: true
		}
	},
	[NEX_N2_MINI_MODEL]: {
		id: NEX_N2_MINI_MODEL,
		name: 'Nex-N2-Mini',
		speed: 4.2,
		smartness: 4.65,
		creativity: 4.2,
		cost: 0.025,
		outputCost: 0.1,
		provider: 'nex-agi',
		bestFor: [
			'ultra-low-cost-json',
			'structured-output',
			'tool-calling',
			'lightweight-agentic-workflows',
			'image-understanding',
			'262k-context'
		],
		limitations: ['single-provider-nex-agi', 'new-model', 'limited-benchmark-history'],
		capabilities: {
			jsonMode: true,
			structuredOutputs: true,
			tools: true,
			reasoning: true,
			multimodal: true,
			longContext: true
		}
	},
	[POOLSIDE_LAGUNA_XS_21_MODEL]: {
		id: POOLSIDE_LAGUNA_XS_21_MODEL,
		name: 'Poolside Laguna XS 2.1',
		speed: 4.3,
		smartness: 4.4,
		creativity: 4.1,
		cost: 0.06,
		outputCost: 0.12,
		provider: 'poolside',
		bestFor: [
			'low-cost-coding-agent',
			'text-tool-calling',
			'fast-code-assistance',
			'262k-context'
		],
		limitations: [
			'single-provider-poolside',
			'no-json-response-format',
			'no-structured-outputs',
			'limited-benchmark-history'
		],
		capabilities: {
			tools: true,
			reasoning: true,
			longContext: true
		}
	},
	[XIAOMI_MIMO_V25_MODEL]: {
		id: XIAOMI_MIMO_V25_MODEL,
		name: 'Xiaomi MiMo-V2.5',
		speed: 4.2,
		smartness: 4.75,
		creativity: 4.3,
		cost: 0.14,
		outputCost: 0.28,
		provider: 'xiaomi',
		bestFor: [
			'low-cost-omnimodal',
			'agentic-workflows',
			'json-mode',
			'tool-calling',
			'image-video-audio-understanding',
			'long-document-context',
			'1m-context'
		],
		limitations: ['no-active-endpoints'],
		capabilities: {
			jsonMode: true,
			tools: true,
			reasoning: true,
			multimodal: true,
			longContext: true
		}
	},
	[XIAOMI_MIMO_V26_FLASH_MODEL]: {
		id: XIAOMI_MIMO_V26_FLASH_MODEL,
		name: 'Xiaomi MiMo-V2.6-Flash',
		// Xiaomi's launch scorecard places Flash near frontier agent models:
		// DeepSWE 67.9, AutomationBench 52.3, and Toolathlon 73.6. Keep it
		// below independently validated premium models until broader telemetry lands.
		// https://mimo.mi.com/docs/en-US/news/latest/v2-6
		speed: 4.5,
		smartness: 4.95,
		creativity: 4.5,
		cost: 0.14,
		outputCost: 0.28,
		provider: 'xiaomi',
		bestFor: [
			'low-cost-omnimodal',
			'agentic-workflows',
			'long-horizon-coding',
			'json-mode',
			'structured-output',
			'tool-calling',
			'image-video-audio-understanding',
			'1m-context',
			'quality-value-profile'
		],
		// Cohere and DeepInfra serve structured output and forced tools with ZDR.
		capabilities: {
			jsonMode: true,
			structuredOutputs: true,
			tools: true,
			reasoning: true,
			multimodal: true,
			longContext: true
		}
	},
	[QWEN_37_PLUS_EXPERIMENT_MODEL]: {
		id: QWEN_37_PLUS_EXPERIMENT_MODEL,
		name: 'Qwen 3.7 Plus',
		speed: 3.5,
		smartness: 4.98,
		creativity: 4.6,
		cost: 0.32,
		outputCost: 1.28,
		provider: 'qwen',
		bestFor: [
			'agentic-coding',
			'repo-level-problem-solving',
			'front-end-development',
			'complex-reasoning',
			'multimodal',
			'structured-output',
			'tool-calling',
			'1m-context',
			'historical-comparison'
		],
		limitations: [
			'reasoning-tokens-can-increase-cost',
			'not-default-production-routing',
			'demoted-after-production-evaluation'
		],
		capabilities: {
			jsonMode: true,
			structuredOutputs: true,
			tools: true,
			reasoning: true,
			multimodal: true,
			longContext: true
		}
	},
	[GPT_6_LUNA_MODEL]: {
		id: GPT_6_LUNA_MODEL,
		name: 'GPT-6 Luna',
		speed: 4,
		smartness: 5,
		creativity: 4.8,
		// OpenRouter standard rates verified 2026-09-24:
		// https://openrouter.ai/openai/gpt-6-luna
		cost: 0.1,
		outputCost: 0.5,
		provider: 'openai',
		bestFor: [
			'premium-reasoning',
			'agentic-coding',
			'complex-synthesis',
			'structured-output',
			'tool-calling',
			'multimodal',
			'1m-context',
			'quality-profile'
		],
		// Automatic lanes since 2026-09-25 (replaced Gemini 3.7 Flash; tasker 108).
		limitations: ['no-temperature-parameter', 'azure-only-zdr-endpoint'],
		capabilities: {
			jsonMode: true,
			structuredOutputs: true,
			tools: true,
			reasoning: true,
			multimodal: true,
			longContext: true
		}
	},
	// Kept out of automatic lanes and out of the reviewer default (DJ 2026-09-25);
	// only an explicit AGENTIC_CHAT_REVIEWER_MODEL policy can still name it.
	[GPT_56_LUNA_MODEL]: {
		id: GPT_56_LUNA_MODEL,
		name: 'GPT-5.6 Luna',
		speed: 4,
		smartness: 5,
		creativity: 4.8,
		// Standard OpenAI/OpenRouter rates verified 2026-09-04:
		// https://developers.openai.com/api/docs/models/gpt-5.6-luna
		cost: 0.2,
		outputCost: 1.2,
		provider: 'openai',
		bestFor: ['semantic-review', 'tool-calling', 'structured-output'],
		limitations: ['no-temperature-parameter', 'explicit-only'],
		capabilities: {
			jsonMode: true,
			structuredOutputs: true,
			tools: true,
			reasoning: true,
			multimodal: true,
			longContext: true
		}
	},
	[GROK_47_MODEL]: {
		id: GROK_47_MODEL,
		name: 'Grok 4.7',
		// Independent AA testing puts 4.7 at 46.4 on the Intelligence Index and
		// fourth on its native-harness Coding Agent Index. OpenRouter discounts the
		// standard endpoint below xAI list price, but doubles rates above 200k input.
		// https://openrouter.ai/x-ai/grok-4.7
		speed: 4,
		smartness: 5,
		creativity: 4.9,
		cost: 1.6,
		outputCost: 4.8,
		provider: 'x-ai',
		bestFor: [
			'premium-reasoning',
			'long-running-agents',
			'agentic-coding',
			'visual-application-development',
			'professional-knowledge-work',
			'document-and-presentation-creation',
			'complex-synthesis',
			'structured-output',
			'tool-calling',
			'multimodal',
			'500k-context',
			'quality-profile'
		],
		limitations: [
			'higher-cost-than-defaults',
			'premium-evaluation-lane',
			'long-prompts-double-price',
			'high-reasoning-token-use',
			'launch-telemetry-limited'
		],
		capabilities: {
			jsonMode: true,
			structuredOutputs: true,
			tools: true,
			reasoning: true,
			multimodal: true,
			longContext: true
		}
	},
	[KIMI_K3_MODEL]: {
		id: KIMI_K3_MODEL,
		name: 'Kimi K3',
		speed: 3,
		smartness: 5,
		creativity: 4.9,
		cost: 3,
		outputCost: 15,
		provider: 'moonshotai',
		bestFor: [
			'maximum-quality-reasoning',
			'long-horizon-agentic-workflows',
			'agentic-coding',
			'complex-synthesis',
			'structured-output',
			'tool-calling',
			'multimodal',
			'1m-context',
			'explicit-maximum-profile'
		],
		limitations: [
			'high-cost',
			'mandatory-max-reasoning',
			'no-temperature-parameter',
			'single-provider',
			'launch-capacity-variable',
			'requires-full-reasoning-history',
			'not-default-production-routing'
		],
		capabilities: {
			jsonMode: true,
			structuredOutputs: true,
			tools: true,
			reasoning: true,
			multimodal: true,
			longContext: true
		}
	},
	[KIMI_EXPERIMENT_MODEL]: {
		id: KIMI_EXPERIMENT_MODEL,
		name: 'Kimi K2.6',
		speed: 3.4,
		smartness: 5,
		creativity: 4.8,
		cost: 0.95,
		outputCost: 4,
		provider: 'moonshotai',
		bestFor: [
			'long-horizon-coding',
			'coding-driven-ui-generation',
			'multi-agent-orchestration',
			'agentic-workflows',
			'multimodal',
			'structured-output',
			'tool-calling',
			'262k-context'
		],
		capabilities: {
			jsonMode: true,
			structuredOutputs: true,
			tools: true,
			reasoning: true,
			multimodal: true,
			longContext: true
		}
	},
	[KIMI_CODING_MODEL]: {
		id: KIMI_CODING_MODEL,
		name: 'Kimi K2.7 Code',
		speed: 3.2,
		smartness: 5,
		creativity: 4.7,
		cost: 0.75,
		outputCost: 3.5,
		provider: 'moonshotai',
		bestFor: [
			'long-horizon-coding',
			'agentic-task-decomposition',
			'multi-turn-coding-dialogue',
			'complex-reasoning',
			'multimodal',
			'structured-output',
			'tool-calling',
			'262k-context'
		],
		limitations: ['high-output-cost', 'always-thinking', 'reserve-for-quality-profile'],
		capabilities: {
			jsonMode: true,
			structuredOutputs: true,
			tools: true,
			reasoning: true,
			multimodal: true,
			longContext: true
		}
	}
};

export function modelSupportsCapability(
	modelId: string,
	capability: keyof ModelCapabilities
): boolean {
	return MODEL_CATALOG[modelId]?.capabilities?.[capability] === true;
}

// Reviewed 2026-09-21 against OpenRouter model pages/API and production
// telemetry. Keep models without response_format out of JSON routes, keep
// premium candidates out of automatic lanes, and reserve K3 for an explicit
// maximum profile. In December Hy4 Flash and MiMo 2.6 Flash replaced their
// predecessors in the same fallback slots after ZDR hosts became available.
// 2026-09-24 (tasker 103): Poolside Laguna XS 2.1 and Nex N2 Mini have no ZDR
// endpoint, so every request forced to ZDR failed over past them. They stay in
// the catalog for historical pricing only; keep them out of automatic lanes.
// 2026-09-25 (DJ, tasker 108): Gemini 3.7 Flash left every automatic lane; GPT-6 Luna
// ($0.10/$0.50 per M on Azure ZDR vs $0.375/$1.875) takes its place. Gemini stays in
// the catalog for historical pricing and explicit use only.
const OPENROUTER_TEXT_ROUTE = [
	DEEPSEEK_V4_FLASH_MODEL,
	GPT_6_LUNA_MODEL,
	TENCENT_HY4_FLASH_MODEL,
	XIAOMI_MIMO_V26_FLASH_MODEL,
	GEMINI_31_FLASH_LITE_MODEL,
	DEEPSEEK_V4_PRO_MODEL
] as const;
const OPENROUTER_JSON_ROUTE = [
	DEEPSEEK_V4_FLASH_MODEL,
	GPT_6_LUNA_MODEL,
	XIAOMI_MIMO_V26_FLASH_MODEL,
	GEMINI_31_FLASH_LITE_MODEL,
	DEEPSEEK_V4_PRO_MODEL,
	MINIMAX_M3_MODEL
] as const;
const OPENROUTER_TOOL_ROUTE = [
	DEEPSEEK_V4_FLASH_MODEL,
	GPT_6_LUNA_MODEL,
	TENCENT_HY4_FLASH_MODEL,
	XIAOMI_MIMO_V26_FLASH_MODEL,
	DEEPSEEK_V4_PRO_MODEL,
	GLM_53_MODEL,
	MINIMAX_M3_MODEL
] as const;
const OPENROUTER_MULTIMODAL_ROUTE = [
	GPT_6_LUNA_MODEL,
	XIAOMI_MIMO_V26_FLASH_MODEL,
	GEMINI_31_FLASH_LITE_MODEL,
	MINIMAX_M3_MODEL
] as const;
const EMERGENCY_TEXT_ROUTE = [
	DEEPSEEK_V4_FLASH_MODEL,
	XIAOMI_MIMO_V26_FLASH_MODEL,
	GEMINI_31_FLASH_LITE_MODEL,
	TENCENT_HY4_FLASH_MODEL,
	DEEPSEEK_V4_PRO_MODEL
] as const;
const JSON_FAST_ROUTE = [
	DEEPSEEK_V4_FLASH_MODEL,
	GPT_6_LUNA_MODEL,
	XIAOMI_MIMO_V26_FLASH_MODEL,
	GEMINI_31_FLASH_LITE_MODEL
] as const;
const JSON_POWERFUL_ROUTE = [
	GPT_6_LUNA_MODEL,
	GLM_53_FLASH_MODEL,
	GLM_53_MODEL,
	DEEPSEEK_V4_PRO_MODEL,
	GROK_47_MODEL,
	DEEPSEEK_V4_FLASH_MODEL
] as const;
const JSON_MAXIMUM_ROUTE = [
	KIMI_K3_MODEL,
	GPT_6_LUNA_MODEL,
	GROK_47_MODEL,
	GLM_53_FLASH_MODEL,
	GLM_53_MODEL,
	DEEPSEEK_V4_PRO_MODEL
] as const;
const TEXT_SPEED_ROUTE = [
	DEEPSEEK_V4_FLASH_MODEL,
	TENCENT_HY4_FLASH_MODEL,
	XIAOMI_MIMO_V26_FLASH_MODEL,
	GEMINI_31_FLASH_LITE_MODEL,
	DEEPSEEK_V4_PRO_MODEL
] as const;
const TEXT_QUALITY_ROUTE = [
	GPT_6_LUNA_MODEL,
	GLM_53_FLASH_MODEL,
	DEEPSEEK_V4_PRO_MODEL,
	GROK_47_MODEL,
	MINIMAX_M3_MODEL,
	DEEPSEEK_V4_FLASH_MODEL
] as const;
const TEXT_CREATIVE_ROUTE = [
	GLM_53_FLASH_MODEL,
	GPT_6_LUNA_MODEL,
	GROK_47_MODEL,
	MINIMAX_M3_MODEL,
	DEEPSEEK_V4_PRO_MODEL
] as const;
const TEXT_MAXIMUM_ROUTE = [
	KIMI_K3_MODEL,
	GPT_6_LUNA_MODEL,
	GROK_47_MODEL,
	GLM_53_FLASH_MODEL,
	GLM_53_MODEL,
	DEEPSEEK_V4_PRO_MODEL
] as const;

export const ACTIVE_RUNTIME_MODEL_IDS = Array.from(
	new Set<string>([
		// Explicit-only local quality trial. Pareto is a mutable composite route with
		// one non-ZDR provider and no response-format support, so automatic lanes stay off.
		PARETO_MODEL,
		// Free dev selection; never included in automatic profiles.
		QWEN_38_27B_FREE_MODEL,
		// Explicitly selectable while launch compatibility/capacity is evaluated.
		// Keep automatic lanes and the old Flash fallback independent of this ID.
		DEEPSEEK_V41_FLASH_MODEL,
		DEEPSEEK_V41_FLASH_1017_MODEL,
		DEEPSEEK_V41_FLASH_1214_MODEL,
		...OPENROUTER_TEXT_ROUTE,
		...OPENROUTER_JSON_ROUTE,
		...OPENROUTER_TOOL_ROUTE,
		...OPENROUTER_MULTIMODAL_ROUTE,
		...EMERGENCY_TEXT_ROUTE,
		...JSON_POWERFUL_ROUTE,
		...JSON_MAXIMUM_ROUTE,
		...TEXT_QUALITY_ROUTE,
		...TEXT_CREATIVE_ROUTE,
		...TEXT_MAXIMUM_ROUTE
	])
);
export const ACTIVE_RUNTIME_MODEL_SET = new Set<string>(ACTIVE_RUNTIME_MODEL_IDS);
export const JSON_MODELS: Record<string, ModelProfile> = Object.fromEntries(
	ACTIVE_RUNTIME_MODEL_IDS.filter((modelId) => {
		const capabilities = MODEL_CATALOG[modelId]?.capabilities;
		return capabilities?.jsonMode === true || capabilities?.structuredOutputs === true;
	}).map((modelId) => [modelId, MODEL_CATALOG[modelId]])
) as Record<string, ModelProfile>;
export const TEXT_MODELS: Record<string, ModelProfile> = Object.fromEntries(
	ACTIVE_RUNTIME_MODEL_IDS.map((modelId) => [modelId, MODEL_CATALOG[modelId]])
) as Record<string, ModelProfile>;

const PROVIDER_VERSION_SUFFIX_PATTERNS = [/-\d{8}$/, /-\d{4}-\d{2}-\d{2}$/, /-\d{2}-\d{2}$/];

export function normalizeProviderModelIdForPricing(modelId: string): string {
	let normalized = modelId.trim();
	const flashRequestId = deepSeekV41FlashRequestId(normalized);
	if (flashRequestId) return flashRequestId;
	for (const pattern of PROVIDER_VERSION_SUFFIX_PATTERNS) {
		normalized = normalized.replace(pattern, '');
	}
	return normalized;
}

export function resolveModelPricingProfile(
	modelId: string | null | undefined,
	fallbackModelIds: Array<string | null | undefined> = []
): { modelId: string; profile: ModelProfile } | null {
	const candidates = [modelId, ...fallbackModelIds]
		.filter((candidate): candidate is string => typeof candidate === 'string')
		.map((candidate) => candidate.trim())
		.filter(Boolean);

	for (const candidate of candidates) {
		const direct = MODEL_CATALOG[candidate];
		if (direct) {
			return { modelId: candidate, profile: direct };
		}

		const normalized = normalizeProviderModelIdForPricing(candidate);
		if (normalized !== candidate) {
			const normalizedProfile = MODEL_CATALOG[normalized];
			if (normalizedProfile) {
				return { modelId: normalized, profile: normalizedProfile };
			}

			for (const [catalogModelId, catalogProfile] of Object.entries(MODEL_CATALOG)) {
				if (normalizeProviderModelIdForPricing(catalogModelId) === normalized) {
					return { modelId: catalogModelId, profile: catalogProfile };
				}
			}
		}
	}

	return null;
}

const MODEL_ROUTES = {
	openRouterV2: {
		text: OPENROUTER_TEXT_ROUTE,
		json: OPENROUTER_JSON_ROUTE,
		toolCalling: OPENROUTER_TOOL_ROUTE,
		toolCallingExacto: OPENROUTER_TOOL_ROUTE,
		multimodal: OPENROUTER_MULTIMODAL_ROUTE
	},
	tasks: {
		projectNextStep: OPENROUTER_JSON_ROUTE
	},
	agentRecommendations: {
		brainDumps: {
			contextExtraction: OPENROUTER_JSON_ROUTE,
			taskExtraction: OPENROUTER_JSON_ROUTE,
			clarification: OPENROUTER_TEXT_ROUTE
		},
		// Agentic chat routing lives in the chat worker
		// (apps/worker/src/workers/agentic-chat/provider/openrouter-client.ts),
		// not in a static recommendation here.
		dailyBriefs: {
			projectBrief: OPENROUTER_TEXT_ROUTE,
			generation: OPENROUTER_TEXT_ROUTE,
			summary: OPENROUTER_TEXT_ROUTE
		}
	},
	toolCalling: OPENROUTER_TOOL_ROUTE,
	emergencyTextFallbacks: EMERGENCY_TEXT_ROUTE,
	jsonProfiles: {
		fast: JSON_FAST_ROUTE,
		balanced: OPENROUTER_JSON_ROUTE,
		powerful: JSON_POWERFUL_ROUTE,
		maximum: JSON_MAXIMUM_ROUTE
	},
	textProfiles: {
		speed: TEXT_SPEED_ROUTE,
		balanced: OPENROUTER_TEXT_ROUTE,
		quality: TEXT_QUALITY_ROUTE,
		creative: TEXT_CREATIVE_ROUTE,
		maximum: TEXT_MAXIMUM_ROUTE
	}
} as const;

export const OPENROUTER_V2_TEXT_MODELS = [...MODEL_ROUTES.openRouterV2.text];
export const OPENROUTER_V2_JSON_MODELS = [...MODEL_ROUTES.openRouterV2.json];
export const OPENROUTER_V2_TOOL_MODELS = [...MODEL_ROUTES.openRouterV2.toolCalling];
export const OPENROUTER_V2_TOOL_MODELS_EXACTO = [...MODEL_ROUTES.openRouterV2.toolCallingExacto];
export const OPENROUTER_V2_MULTIMODAL_MODELS = [...MODEL_ROUTES.openRouterV2.multimodal];
export const PROJECT_NEXT_STEP_MODELS = [...MODEL_ROUTES.tasks.projectNextStep];
export const AGENTIC_MODEL_RECOMMENDATIONS = MODEL_ROUTES.agentRecommendations;

export const TOOL_CALLING_MODEL_ORDER = [...MODEL_ROUTES.toolCalling];
export const TOOL_CALLING_MODEL_SET = new Set<string>(
	ACTIVE_RUNTIME_MODEL_IDS.filter((modelId) => modelSupportsCapability(modelId, 'tools'))
);
export const MAXIMUM_WORK_MODEL_ORDER = [...MODEL_ROUTES.textProfiles.maximum];

export const EMPTY_CONTENT_RETRY_INSTRUCTION =
	'Return only the final answer. Do not include analysis or reasoning.';
export const EMPTY_CONTENT_RETRY_MIN_TOKENS = 1200;
export const EMPTY_CONTENT_RETRY_BUFFER_TOKENS = 256;
export const EMPTY_CONTENT_RETRY_MAX_TOKENS = 2048;
/**
 * Ceiling for the one budget increase after a `finish_reason: length` text
 * response: room for the reasoning already spent plus a full answer.
 */
export const TRUNCATED_CONTENT_RETRY_MAX_TOKENS = 8192;
export const EMERGENCY_TEXT_FALLBACKS = [...MODEL_ROUTES.emergencyTextFallbacks];

export const JSON_PROFILE_MODELS: Record<JSONProfile, string[]> = {
	fast: [...MODEL_ROUTES.jsonProfiles.fast],
	balanced: [...MODEL_ROUTES.jsonProfiles.balanced],
	powerful: [...MODEL_ROUTES.jsonProfiles.powerful],
	maximum: [...MODEL_ROUTES.jsonProfiles.maximum],
	custom: []
};

export const TEXT_PROFILE_MODELS: Record<TextProfile, string[]> = {
	speed: [...MODEL_ROUTES.textProfiles.speed],
	balanced: [...MODEL_ROUTES.textProfiles.balanced],
	quality: [...MODEL_ROUTES.textProfiles.quality],
	creative: [...MODEL_ROUTES.textProfiles.creative],
	maximum: [...MODEL_ROUTES.textProfiles.maximum],
	custom: []
};
