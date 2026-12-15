// packages/smart-llm/src/model-config.test.ts
import { describe, expect, it } from 'vitest';
import {
	ACTIVE_RUNTIME_MODEL_IDS,
	DEEPSEEK_V41_FLASH_MODEL,
	DEEPSEEK_V41_FLASH_1017_MODEL,
	DEEPSEEK_V41_FLASH_1214_MODEL,
	DEEPSEEK_V4_FLASH_MODEL,
	DEEPSEEK_V4_FLASH_ZDR_PROVIDER_IGNORE,
	DEEPSEEK_V4_FLASH_ZDR_PROVIDER_ORDER,
	DEEPSEEK_V4_PRO_MODEL,
	GLM_52_MODEL,
	GLM_53_MODEL,
	GLM_53_FLASH_MODEL,
	GPT_6_LUNA_MODEL,
	GROK_47_MODEL,
	KIMI_CODING_MODEL,
	KIMI_K3_MODEL,
	MINIMAX_M3_MODEL,
	modelSupportsCapability,
	NEX_N2_MINI_MODEL,
	PARETO_MODEL,
	POOLSIDE_LAGUNA_XS_21_MODEL,
	QWEN_38_27B_FREE_MODEL,
	resolveModelPricingProfile,
	TENCENT_HY3_MODEL,
	TENCENT_HY3_PREVIEW_MODEL,
	XIAOMI_MIMO_V25_MODEL,
	XIAOMI_MIMO_V26_FLASH_MODEL
} from './model-config';

describe('resolveModelPricingProfile', () => {
	it('upgrades GLM routes while retaining distinct historical receipt pricing', () => {
		const current = resolveModelPricingProfile('z-ai/glm-5.3-20260816');
		expect(current?.modelId).toBe(GLM_53_MODEL);
		expect(current?.profile.cost).toBe(1.4);
		expect(current?.profile.outputCost).toBe(4.4);
		expect(ACTIVE_RUNTIME_MODEL_IDS).toContain(GLM_53_MODEL);
		expect(ACTIVE_RUNTIME_MODEL_IDS).not.toContain(GLM_52_MODEL);
		expect(modelSupportsCapability(GLM_52_MODEL, 'tools')).toBe(false);
	});

	it('catalogs free Qwen with zero prices and explicit-only capabilities', () => {
		const result = resolveModelPricingProfile(QWEN_38_27B_FREE_MODEL);
		expect(result?.profile.cost).toBe(0);
		expect(result?.profile.outputCost).toBe(0);
		expect(result?.profile.capabilities).toMatchObject({
			tools: true,
			structuredOutputs: true,
			multimodal: true
		});
		expect(result?.profile.capabilities?.jsonMode).not.toBe(true);
		expect(result?.profile.limitations).toContain('not-default-production-routing');
		expect(ACTIVE_RUNTIME_MODEL_IDS).toContain(QWEN_38_27B_FREE_MODEL);
	});
	it('catalogs Pareto as a paid explicit-only tool model', () => {
		const result = resolveModelPricingProfile(PARETO_MODEL);

		expect(result?.modelId).toBe(PARETO_MODEL);
		expect(result?.profile.cost).toBe(2.5);
		expect(result?.profile.outputCost).toBe(7.5);
		expect(result?.profile.capabilities).toMatchObject({
			tools: true,
			multimodal: true,
			longContext: true
		});
		expect(result?.profile.capabilities?.jsonMode).not.toBe(true);
		expect(result?.profile.capabilities?.structuredOutputs).not.toBe(true);
		expect(result?.profile.limitations).toContain('non-zdr-endpoint');
		expect(result?.profile.limitations).toContain('no-response-format');
		expect(result?.profile.limitations).toContain('not-default-production-routing');
	});

	it('prices V4.1 Flash independently from V4, including provider snapshot ids', () => {
		for (const id of [DEEPSEEK_V41_FLASH_MODEL, 'deepseek/deepseek-v4.1-flash-20260910']) {
			const result = resolveModelPricingProfile(id);

			expect(result?.modelId).toBe(DEEPSEEK_V41_FLASH_MODEL);
			expect(result?.profile.cost).toBe(0.3);
			expect(result?.profile.outputCost).toBe(1.2);
			expect(result?.profile.capabilities).toMatchObject({
				jsonMode: true,
				structuredOutputs: true,
				tools: true,
				multimodal: true
			});
		}

		const oldFlash = resolveModelPricingProfile('deepseek/deepseek-v4-flash-20260423');
		expect(oldFlash?.modelId).toBe(DEEPSEEK_V4_FLASH_MODEL);
		expect(oldFlash?.profile.cost).toBe(0.098);
		expect(oldFlash?.profile.outputCost).toBe(0.196);
	});

	it('catalogs GLM 5.3 Flash at its launch-discount price with production capabilities', () => {
		const result = resolveModelPricingProfile(GLM_53_FLASH_MODEL);

		expect(result?.modelId).toBe(GLM_53_FLASH_MODEL);
		expect(result?.profile.cost).toBe(0.075);
		expect(result?.profile.outputCost).toBe(0.25);
		expect(result?.profile.capabilities).toMatchObject({
			jsonMode: true,
			structuredOutputs: true,
			tools: true,
			reasoning: true,
			multimodal: true,
			longContext: true
		});
		expect(result?.profile.limitations).toContain('launch-discount-temporary');
		expect(result?.profile.limitations).toContain('not-balanced-production-routing');
	});

	it('catalogs MiMo 2.6 Flash as an active ZDR fallback', () => {
		const result = resolveModelPricingProfile('xiaomi/mimo-v2.6-flash-20260921');

		expect(result?.modelId).toBe(XIAOMI_MIMO_V26_FLASH_MODEL);
		expect(result?.profile.cost).toBe(0.14);
		expect(result?.profile.outputCost).toBe(0.28);
		expect(result?.profile.smartness).toBe(4.95);
		expect(result?.profile.smartness).toBeGreaterThan(
			resolveModelPricingProfile(XIAOMI_MIMO_V25_MODEL)!.profile.smartness
		);
		expect(result?.profile.capabilities).toMatchObject({
			jsonMode: true,
			structuredOutputs: true,
			tools: true,
			reasoning: true,
			multimodal: true,
			longContext: true
		});
		expect(ACTIVE_RUNTIME_MODEL_IDS).toContain(XIAOMI_MIMO_V26_FLASH_MODEL);
	});

	it('prices the October chat snapshot separately for request and receipt IDs', () => {
		for (const id of [DEEPSEEK_V41_FLASH_1017_MODEL, 'deepseek/deepseek-v4.1-flash-20261017']) {
			const result = resolveModelPricingProfile(id);
			expect(result?.modelId).toBe(DEEPSEEK_V41_FLASH_1017_MODEL);
			expect(result?.profile.outputCost).toBe(0.6);
		}
	});

	it('prices December Flash separately for both request and receipt IDs', () => {
		for (const id of [
			'deepseek/deepseek-v4.1-flash-1214',
			'deepseek/deepseek-v4.1-flash-20261214'
		]) {
			expect(resolveModelPricingProfile(id)).toMatchObject({
				modelId: DEEPSEEK_V41_FLASH_1214_MODEL,
				profile: {
					id: DEEPSEEK_V41_FLASH_1214_MODEL,
					cost: 0.29,
					outputCost: 1.2,
					capabilities: { tools: true, structuredOutputs: true, reasoning: true }
				}
			});
		}
	});

	it('normalizes provider date-suffixed model ids for pricing', () => {
		const result = resolveModelPricingProfile('deepseek/deepseek-v4-flash-20260423');

		expect(result?.modelId).toBe(DEEPSEEK_V4_FLASH_MODEL);
		expect(result?.profile.cost).toBeGreaterThan(0);
		expect(result?.profile.outputCost).toBeGreaterThan(0);
	});

	it('matches configured snapshot aliases when providers return compact dates', () => {
		const result = resolveModelPricingProfile('qwen/qwen3.7-plus-20260602');

		expect(result?.modelId).toBe('qwen/qwen3.7-plus');
		expect(result?.profile.cost).toBeGreaterThan(0);
		expect(result?.profile.outputCost).toBeGreaterThan(0);
	});

	it('normalizes DeepSeek V4 dated endpoint ids for pricing', () => {
		const flash = resolveModelPricingProfile('deepseek/deepseek-v4-flash-20260423');
		const pro = resolveModelPricingProfile('deepseek/deepseek-v4-pro-20260423');

		expect(flash?.modelId).toBe(DEEPSEEK_V4_FLASH_MODEL);
		expect(flash?.profile.cost).toBe(0.098);
		expect(flash?.profile.outputCost).toBe(0.196);
		expect(pro?.modelId).toBe(DEEPSEEK_V4_PRO_MODEL);
		expect(pro?.profile.cost).toBe(0.435);
		expect(pro?.profile.outputCost).toBe(0.87);
	});

	it('normalizes newly added OpenRouter endpoint ids for pricing', () => {
		const glm = resolveModelPricingProfile('z-ai/glm-5.2-20260616');
		const glmFlash = resolveModelPricingProfile('z-ai/glm-5.3-flash-20260826');
		const minimax = resolveModelPricingProfile('minimax/minimax-m3-20260531');
		const mimo = resolveModelPricingProfile('xiaomi/mimo-v2.5-20260422');
		const hy3 = resolveModelPricingProfile('tencent/hy3-preview-20260421');
		const currentHy3 = resolveModelPricingProfile('tencent/hy3-20260706');
		const nex = resolveModelPricingProfile('nex-agi/nex-n2-mini');
		const poolside = resolveModelPricingProfile('poolside/laguna-xs-2.1-20260625');

		expect(glm?.modelId).toBe(GLM_52_MODEL);
		expect(glm?.profile.cost).toBe(0.9226);
		expect(glm?.profile.outputCost).toBe(2.8996);
		expect(glmFlash?.modelId).toBe(GLM_53_FLASH_MODEL);
		expect(glmFlash?.profile.cost).toBe(0.075);
		expect(glmFlash?.profile.outputCost).toBe(0.25);
		expect(minimax?.modelId).toBe(MINIMAX_M3_MODEL);
		expect(minimax?.profile.cost).toBe(0.3);
		expect(minimax?.profile.outputCost).toBe(1.2);
		expect(mimo?.modelId).toBe(XIAOMI_MIMO_V25_MODEL);
		expect(mimo?.profile.cost).toBe(0.14);
		expect(mimo?.profile.outputCost).toBe(0.28);
		expect(hy3?.modelId).toBe(TENCENT_HY3_PREVIEW_MODEL);
		expect(hy3?.profile.cost).toBe(0.066);
		expect(hy3?.profile.outputCost).toBe(0.26);
		expect(currentHy3?.modelId).toBe(TENCENT_HY3_MODEL);
		expect(currentHy3?.profile.cost).toBe(0.2);
		expect(currentHy3?.profile.outputCost).toBe(0.8);
		expect(nex?.modelId).toBe(NEX_N2_MINI_MODEL);
		expect(nex?.profile.cost).toBe(0.025);
		expect(nex?.profile.outputCost).toBe(0.1);
		expect(poolside?.modelId).toBe(POOLSIDE_LAGUNA_XS_21_MODEL);
		expect(poolside?.profile.cost).toBe(0.06);
		expect(poolside?.profile.outputCost).toBe(0.12);
	});

	it('normalizes Kimi coding endpoint ids for pricing', () => {
		const result = resolveModelPricingProfile('moonshotai/kimi-k2.7-code-20260612');

		expect(result?.modelId).toBe(KIMI_CODING_MODEL);
		expect(result?.profile.cost).toBe(0.75);
		expect(result?.profile.outputCost).toBe(3.5);
	});

	it('prices the premium evaluation and maximum-work roster', () => {
		const luna = resolveModelPricingProfile(GPT_6_LUNA_MODEL);
		const grok = resolveModelPricingProfile(GROK_47_MODEL);
		const kimi = resolveModelPricingProfile(KIMI_K3_MODEL);

		expect(luna?.profile.cost).toBe(0.1);
		expect(luna?.profile.outputCost).toBe(0.5);
		expect(grok?.modelId).toBe(GROK_47_MODEL);
		expect(grok?.profile.cost).toBe(1.6);
		expect(grok?.profile.outputCost).toBe(4.8);
		expect(kimi?.profile.cost).toBe(3);
		expect(kimi?.profile.outputCost).toBe(15);
	});

	// Tasker 103: GPT-5.6 Luna is the explicit semantic-reviewer default (its
	// Azure ZDR endpoints are healthy) but never joins an automatic lane.
	it('keeps GPT-5.6 Luna priced and tool-capable but out of automatic lanes', () => {
		const previousLuna = resolveModelPricingProfile('openai/gpt-5.6-luna-20260709');

		expect(previousLuna?.modelId).toBe('openai/gpt-5.6-luna');
		expect(previousLuna?.profile.cost).toBe(0.2);
		expect(previousLuna?.profile.outputCost).toBe(1.2);
		expect(ACTIVE_RUNTIME_MODEL_IDS).not.toContain('openai/gpt-5.6-luna');
		expect(modelSupportsCapability('openai/gpt-5.6-luna', 'tools')).toBe(true);
	});

	it('falls back to a requested model when the resolved model is not configured', () => {
		const result = resolveModelPricingProfile('provider/unknown-model', [
			DEEPSEEK_V4_FLASH_MODEL
		]);

		expect(result?.modelId).toBe(DEEPSEEK_V4_FLASH_MODEL);
	});
});

describe('DeepSeek V4 Flash ZDR provider lists', () => {
	// 2026-11-05 snapshot of OpenRouter's /endpoints/zdr list for V4 Flash. A host
	// missing from it is a dead preference (every request requires ZDR).
	const ZDR_HOSTS_2026_11_05 = [
		'azure',
		'deepinfra',
		'digitalocean',
		'fireworks',
		'mancer',
		'parasail',
		'relace',
		'siliconflow',
		'venice',
		'wafer'
	];

	it('names only ZDR hosts, fastest measured first, and never a host it also ignores', () => {
		expect(DEEPSEEK_V4_FLASH_ZDR_PROVIDER_ORDER[0]).toBe('relace');
		for (const host of [
			...DEEPSEEK_V4_FLASH_ZDR_PROVIDER_ORDER,
			...DEEPSEEK_V4_FLASH_ZDR_PROVIDER_IGNORE
		]) {
			expect(ZDR_HOSTS_2026_11_05).toContain(host);
		}
		for (const host of DEEPSEEK_V4_FLASH_ZDR_PROVIDER_IGNORE) {
			expect(DEEPSEEK_V4_FLASH_ZDR_PROVIDER_ORDER).not.toContain(host);
		}
		expect(new Set(DEEPSEEK_V4_FLASH_ZDR_PROVIDER_ORDER).size).toBe(
			DEEPSEEK_V4_FLASH_ZDR_PROVIDER_ORDER.length
		);
	});

	it('drops hosts that stopped serving V4 Flash', () => {
		for (const gone of ['nextbit', 'open-inference', 'novita', 'crusoe']) {
			expect(DEEPSEEK_V4_FLASH_ZDR_PROVIDER_ORDER).not.toContain(gone);
		}
	});
});
