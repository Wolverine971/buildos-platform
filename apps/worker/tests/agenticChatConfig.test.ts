// apps/worker/tests/agenticChatConfig.test.ts
import { describe, expect, it } from 'vitest';
import { GLM_53_MODEL, PARETO_MODEL, QWEN_38_27B_FREE_MODEL } from '@buildos/smart-llm';
import { loadAgenticChatConfig } from '../src/workers/agentic-chat/host/config';
import {
	AGENTIC_CHAT_WORKFLOW_FALLBACK_MODELS_V1,
	AGENTIC_CHAT_WORKFLOW_PRICING_SNAPSHOTS_V1,
	AGENTIC_CHAT_WORKFLOW_PROVIDER_ROUTING_V1,
	buildAgenticChatWorkflowRoutesV1
} from '../src/workers/agentic-chat/workflow/workflow-dispatch';

const DEDICATED_PROVIDER_ENV: NodeJS.ProcessEnv = {
	PRIVATE_OPENROUTER_API_KEY: 'provider-secret',
	AGENTIC_CHAT_OPENROUTER_MODEL: 'deepseek/deepseek-v4-flash'
};

it('keeps deployed one-second fallback settings and defaults healthy wake polling to five seconds', () => {
	expect(
		loadAgenticChatConfig({ ...DEDICATED_PROVIDER_ENV, CHAT_POLL_INTERVAL_MS: '1000' }).consumer
	).toMatchObject({ pollIntervalMs: 1000, idlePollIntervalMs: 5000 });
	expect(
		loadAgenticChatConfig({ ...DEDICATED_PROVIDER_ENV, CHAT_IDLE_POLL_INTERVAL_MS: '1000' })
			.consumer
	).toMatchObject({ pollIntervalMs: 1000, idlePollIntervalMs: 1000 });
	expect(() =>
		loadAgenticChatConfig({ ...DEDICATED_PROVIDER_ENV, CHAT_IDLE_POLL_INTERVAL_MS: '0' })
	).toThrow('CHAT_IDLE_POLL_INTERVAL_MS');
});

describe('Agentic Chat acting provider routing defaults', () => {
	it.each([GLM_53_MODEL, QWEN_38_27B_FREE_MODEL])(
		'does not reuse DeepSeek provider ordering for %s',
		(model) => {
			const config = loadAgenticChatConfig({
				...DEDICATED_PROVIDER_ENV,
				AGENTIC_CHAT_OPENROUTER_MODEL: model
			});
			expect(config.provider.routes[0]?.providerRouting).toEqual({
				allow_fallbacks: true,
				require_parameters: true
			});
		}
	);
	it('uses neutral routing and a measured header budget for the local Pareto experiment', () => {
		const config = loadAgenticChatConfig({
			...DEDICATED_PROVIDER_ENV,
			AGENTIC_CHAT_OPENROUTER_MODEL: PARETO_MODEL
		});

		expect(config.provider.routes[0]?.model).toBe(PARETO_MODEL);
		expect(config.provider.routes[0]?.providerRouting).toEqual({
			allow_fallbacks: true
		});
		expect(config.provider.responseHeadersTimeoutMs).toBe(10_000);
	});

	// Measured 2026-09-04 to 09-09 (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F78):
	// DeepInfra and Alibaba p50 5.3 s, StreamLake 7.3 s, Azure 21.5 s at 112 ms
	// per output token; DeepSeek and Cloudflare no longer list the model.
	// 2026-09-24 (tasker 103): the order names only V4 Flash ZDR hosts.
	// 2026-11-05 (tasker 151): fastest measured ZDR hosts first; NextBit and Open
	// Inference stopped serving V4 Flash; slow, uncached or overpriced hosts ignored.
	it('prefers ZDR endpoints, keeps fallbacks, and ignores Azure and the measured slow hosts', () => {
		const config = loadAgenticChatConfig(DEDICATED_PROVIDER_ENV);
		expect(config.provider.responseHeadersTimeoutMs).toBe(5_000);
		expect(config.provider.routes).toHaveLength(1);
		expect(config.provider.routes[0]?.providerRouting).toEqual({
			allow_fallbacks: true,
			order: ['relace', 'parasail', 'deepinfra', 'fireworks', 'venice'],
			ignore: ['azure', 'siliconflow', 'mancer', 'wafer', 'digitalocean']
		});
		for (const host of [
			'gmicloud',
			'alibaba',
			'streamlake',
			'baidu',
			'atlas-cloud',
			'nextbit',
			'open-inference'
		]) {
			expect(config.provider.routes[0]?.providerRouting?.order).not.toContain(host);
		}
	});

	it('keeps the V4 Flash ignore list off other models', () => {
		const routing = loadAgenticChatConfig({
			...DEDICATED_PROVIDER_ENV,
			AGENTIC_CHAT_OPENROUTER_MODEL: 'provider/other'
		}).provider.routes[0]?.providerRouting;
		expect(routing?.ignore).toEqual(['azure']);
	});

	it('never constrains the acting route with an allowlist', () => {
		const routing =
			loadAgenticChatConfig(DEDICATED_PROVIDER_ENV).provider.routes[0]?.providerRouting;
		expect(routing).not.toHaveProperty('only');
		expect(routing?.order).not.toContain('azure');
		expect(routing?.order).not.toContain('deepseek');
		expect(routing?.order).not.toContain('cloudflare');
	});
	it('defaults only December chat to September and respects explicit fallback settings', () => {
		const december = 'deepseek/deepseek-v4.1-flash-1214';
		const september = 'deepseek/deepseek-v4.1-flash';
		const fallbacks = (model: string, override?: string) =>
			loadAgenticChatConfig({
				...DEDICATED_PROVIDER_ENV,
				AGENTIC_CHAT_OPENROUTER_MODEL: model,
				AGENTIC_CHAT_OPENROUTER_FALLBACK_MODELS: override
			}).provider.routes[0]!.fallbackModels;
		expect(fallbacks(december)).toEqual([september]);
		expect(fallbacks(december, '')).toEqual([]);
		expect(fallbacks(december, 'provider/alternate')).toEqual(['provider/alternate']);
		expect(fallbacks(september)).toEqual([]);
		expect(fallbacks('deepseek/deepseek-v4.1-flash-1017')).toEqual([]);
	});

	it.each([
		'deepseek/deepseek-v4.1-flash',
		'deepseek/deepseek-v4.1-flash-1017',
		'deepseek/deepseek-v4.1-flash-1214'
	])('preserves V4.1 routing and explicit overrides for %s', (model) => {
		const environment = {
			...DEDICATED_PROVIDER_ENV,
			AGENTIC_CHAT_OPENROUTER_MODEL: model
		};
		// Parasail sat at the 5s header cutoff on the September snapshot (Dec 14 battery).
		// Makora returned document edits with their content missing (Dec 15 writer battery).
		const ignore =
			model === 'deepseek/deepseek-v4.1-flash'
				? ['azure', 'morph', 'modal', 'parasail', 'makora']
				: ['azure', 'morph', 'modal'];
		expect(loadAgenticChatConfig(environment).provider.routes[0]?.providerRouting).toEqual({
			allow_fallbacks: true,
			ignore,
			sort: 'throughput'
		});
		expect(loadAgenticChatConfig(environment).provider.routes[0]?.providerRouting).toEqual(
			loadAgenticChatConfig({
				...environment,
				AGENTIC_CHAT_OPENROUTER_PROVIDER_SORT: 'throughput'
			}).provider.routes[0]?.providerRouting
		);
		expect(
			loadAgenticChatConfig({
				...environment,
				AGENTIC_CHAT_OPENROUTER_PROVIDER_ORDER: 'deepinfra,gmicloud'
			}).provider.routes[0]?.providerRouting?.order
		).toEqual(['deepinfra', 'gmicloud']);
		for (const override of [
			{ AGENTIC_CHAT_OPENROUTER_PROVIDER_ORDER: 'novita,venice' },
			{ AGENTIC_CHAT_OPENROUTER_PROVIDER_SORT: 'latency' }
		]) {
			expect(
				loadAgenticChatConfig({ ...environment, ...override }).provider.routes[0]
					?.providerRouting
			).toMatchObject({ allow_fallbacks: true, ignore });
		}
	});
});

it('supports explicit measured provider experiments without changing the default route', () => {
	expect(
		loadAgenticChatConfig({
			...DEDICATED_PROVIDER_ENV,
			AGENTIC_CHAT_OPENROUTER_PROVIDER_SORT: 'latency'
		}).provider.routes[0]?.providerRouting
	).toEqual({
		allow_fallbacks: true,
		ignore: ['azure', 'siliconflow', 'mancer', 'wafer', 'digitalocean'],
		sort: 'latency'
	});
	expect(
		loadAgenticChatConfig({
			...DEDICATED_PROVIDER_ENV,
			AGENTIC_CHAT_OPENROUTER_PROVIDER_ORDER: 'gmicloud,deepinfra'
		}).provider.routes[0]?.providerRouting
	).toEqual({
		allow_fallbacks: true,
		ignore: ['azure', 'siliconflow', 'mancer', 'wafer', 'digitalocean'],
		order: ['gmicloud', 'deepinfra']
	});
	expect(() =>
		loadAgenticChatConfig({
			...DEDICATED_PROVIDER_ENV,
			AGENTIC_CHAT_OPENROUTER_PROVIDER_ORDER: 'deepinfra',
			AGENTIC_CHAT_OPENROUTER_PROVIDER_SORT: 'latency'
		})
	).toThrow(/order or sort/);
	expect(() =>
		loadAgenticChatConfig({
			...DEDICATED_PROVIDER_ENV,
			AGENTIC_CHAT_OPENROUTER_PROVIDER_SORT: 'fastest'
		})
	).toThrow(/Invalid/);
});

describe('workflow v4 flag matrix (Tasker 86 preparation, Tasker 87 execution)', () => {
	const load = (flags: NodeJS.ProcessEnv) =>
		loadAgenticChatConfig({ ...DEDICATED_PROVIDER_ENV, ...flags });

	it('defaults both off', () => {
		const config = load({});
		expect(config.workflowV4PreparationEnabled).toBe(false);
		expect(config.workflowV4ExecutionEnabled).toBe(false);
	});
	it('ignores the retired specialist-selection shadow flag whatever its value', () => {
		for (const value of ['shadow', 'on', 'nonsense']) {
			const config = load({ AGENTIC_CHAT_JEV_SPECIALIST_SELECTION: value });
			expect(config).not.toHaveProperty('jevSpecialistSelection');
		}
	});

	it('allows preparation alone and preparation with execution', () => {
		expect(load({ AGENTIC_CHAT_WORKFLOW_V4_PREPARATION_ENABLED: 'true' })).toMatchObject({
			workflowV4PreparationEnabled: true,
			workflowV4ExecutionEnabled: false
		});
		expect(
			load({
				AGENTIC_CHAT_WORKFLOW_V4_PREPARATION_ENABLED: 'true',
				AGENTIC_CHAT_WORKFLOW_EXECUTION_ENABLED: 'true'
			})
		).toMatchObject({ workflowV4PreparationEnabled: true, workflowV4ExecutionEnabled: true });
	});

	it('refuses to start with execution on while preparation is off', () => {
		expect(() => load({ AGENTIC_CHAT_WORKFLOW_EXECUTION_ENABLED: 'true' })).toThrow(
			/requires AGENTIC_CHAT_WORKFLOW_V4_PREPARATION_ENABLED/
		);
		expect(() =>
			load({
				AGENTIC_CHAT_WORKFLOW_V4_PREPARATION_ENABLED: 'false',
				AGENTIC_CHAT_WORKFLOW_EXECUTION_ENABLED: 'true'
			})
		).toThrow(/requires/);
	});

	it.each(['TRUE', '1', 'yes', ' true'])('accepts only exact true or false (%s)', (value) => {
		expect(() =>
			load({
				AGENTIC_CHAT_WORKFLOW_V4_PREPARATION_ENABLED: 'true',
				AGENTIC_CHAT_WORKFLOW_EXECUTION_ENABLED: value
			})
		).toThrow(/exactly true or false/);
	});

	it('pins the workflow client to priced models on the configured OpenRouter credential', () => {
		const routes = load({}).provider.routes;
		const [route] = buildAgenticChatWorkflowRoutesV1(routes);
		expect(route).toMatchObject({
			id: 'openrouter-workflow',
			kind: 'openrouter',
			apiKey: routes[0]!.apiKey,
			baseUrl: routes[0]!.baseUrl,
			model: 'deepseek/deepseek-v4.1-flash',
			fallbackModels: [...AGENTIC_CHAT_WORKFLOW_FALLBACK_MODELS_V1]
		});
		for (const model of [route!.model, ...(route!.fallbackModels ?? [])]) {
			expect(AGENTIC_CHAT_WORKFLOW_PRICING_SNAPSHOTS_V1[model]).toBeDefined();
		}
		// Chat's provider policy is measured for chat's model; the workflow owns its own.
		expect(route!.providerRouting).toEqual(AGENTIC_CHAT_WORKFLOW_PROVIDER_ROUTING_V1);
		expect(route!.providerRouting).not.toEqual(routes[0]!.providerRouting);
		expect(() => buildAgenticChatWorkflowRoutesV1(routes, {})).toThrow(/pricing snapshots/);
	});
});

it('parses host-owned workflow reasoning: default none, all, a step list, or a refusal', () => {
	const load = (value?: string) =>
		loadAgenticChatConfig({
			...DEDICATED_PROVIDER_ENV,
			...(value === undefined ? {} : { AGENTIC_CHAT_WORKFLOW_REASONING_OFF_STEPS: value })
		}).workflowReasoning;
	expect(load()).toEqual({});
	expect(load('all')).toEqual({
		planner: 'none',
		project_analyst: 'none',
		risk_reviewer: 'none',
		editor: 'none'
	});
	expect(load('planner, editor')).toEqual({ planner: 'none', editor: 'none' });
	expect(() => load('reviewer')).toThrow(/REASONING_OFF_STEPS/);
});

it('keeps shared document evidence off until explicitly enabled', () => {
	expect(loadAgenticChatConfig(DEDICATED_PROVIDER_ENV).documentEvidenceHandoffEnabled).toBe(
		false
	);
	expect(
		loadAgenticChatConfig({
			...DEDICATED_PROVIDER_ENV,
			AGENTIC_CHAT_DOCUMENT_EVIDENCE_HANDOFF_ENABLED: 'true'
		}).documentEvidenceHandoffEnabled
	).toBe(true);
});

// Tasker 136: the soaked kill switches are gone. A value still set on a deployed
// service (even a malformed one) must neither fail startup nor turn anything off.
it('ignores the retired kill switches, whatever a deployed service still has set', () => {
	const retired = {
		AGENTIC_CHAT_LIVE_TEXT_PREVIEW: 'false',
		AGENTIC_CHAT_DIRECT_WRITE_RECEIPT_TEXT: 'yes',
		AGENTIC_CHAT_PROVIDER_HEDGING: 'false',
		AGENTIC_CHAT_CONTEXT_FINDER_BROAD: 'off',
		AGENTIC_CHAT_PROVIDER_INCIDENT_DRAIN: 'false',
		AGENTIC_CHAT_CONTEXT_FINDER_CHAT: 'shadow',
		AGENTIC_CHAT_CONTEXT_FINDER_GLOBAL: 'loud',
		AGENTIC_CHAT_CONTINUATION_REASONING: 'replay'
	};
	const config = loadAgenticChatConfig({ ...DEDICATED_PROVIDER_ENV, ...retired });
	expect(config).toEqual(loadAgenticChatConfig(DEDICATED_PROVIDER_ENV));
	for (const key of [
		'liveTextPreviewEnabled',
		'directWriteReceiptTextEnabled',
		'providerHedgingEnabled',
		'contextFinderBroadEnabled',
		'providerIncidentDrainEnabled',
		'contextFinderChat',
		'contextFinderGlobal',
		'continuationReasoning'
	])
		expect(config).not.toHaveProperty(key);
});

it('keeps the incident-capture privacy switch', () => {
	const load = (value?: string) =>
		loadAgenticChatConfig({
			...DEDICATED_PROVIDER_ENV,
			...(value === undefined ? {} : { AGENTIC_CHAT_PROVIDER_INCIDENTS: value })
		}).providerIncidentsEnabled;
	expect(load()).toBe(true);
	expect(load('false')).toBe(false);
	expect(() => load('off')).toThrow(
		'AGENTIC_CHAT_PROVIDER_INCIDENTS must be exactly true or false'
	);
});
