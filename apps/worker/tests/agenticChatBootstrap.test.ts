// apps/worker/tests/agenticChatBootstrap.test.ts
import { describe, expect, it, vi } from 'vitest';
import type { AgenticChatWorkerCapacityEvidenceV1 } from '../src/workers/agentic-chat/host/capacity';
import type { AgenticChatConsumerRuntimeHealth } from '../src/workers/agentic-chat/host/consumer-runtime';
import {
	ALL_AGENTIC_CHAT_MUTATION_CAPABILITIES_V1,
	AGENTIC_CHAT_MUTATION_CAPABILITY_TOOLS_V1
} from '../src/workers/agentic-chat/mutations/tool-catalog';
import {
	GLM_53_FLASH_MODEL,
	GPT_56_LUNA_MODEL,
	GPT_6_LUNA_MODEL,
	JSON_PROFILE_MODELS
} from '@buildos/smart-llm';
import { loadAgenticChatConfig } from '../src/workers/agentic-chat/host/config';
import {
	AGENTIC_CHAT_SEMANTIC_REVIEWER_DEFAULT_EXCLUDED_MODELS,
	AGENTIC_CHAT_SEMANTIC_REVIEWER_PROVIDER_ORDER,
	AGENTIC_CHAT_SEMANTIC_REVIEWER_REQUEST_TIMEOUT_MS,
	buildAgenticChatSemanticReviewerRoutes,
	DEFAULT_AGENTIC_CHAT_SEMANTIC_REVIEWER_MODEL,
	createAgenticChatBootstrap,
	summarizeAgenticChatCalendarCredentialsV1,
	summarizeAgenticChatEffectiveSettingsV1,
	summarizeAgenticChatMutationCapabilitiesV1,
	type AgenticChatBootstrapCompositionPort
} from '../src/workers/agentic-chat/host/bootstrap';

function environment(): NodeJS.ProcessEnv {
	return {
		PRIVATE_OPENROUTER_API_KEY: 'provider-secret',
		AGENTIC_CHAT_OPENROUTER_MODEL: 'provider/primary',
		AGENTIC_CHAT_OPENROUTER_FALLBACK_MODELS: 'provider/fallback',
		// Retired rollout values may remain during the compatible deployment.
		// The code-owned reviewed catalog must win regardless of their contents.
		AGENTIC_CHAT_MUTATION_PROVIDER_CAPABILITIES: 'updateOntoTask,moveDocumentInTree',
		AGENTIC_CHAT_MUTATION_ADAPTER_CAPABILITIES: 'updateOntoTask,moveDocumentInTree'
	};
}

function client() {
	return {
		rpc: vi.fn(),
		from: vi.fn(),
		channel: vi.fn(),
		removeChannel: vi.fn()
	};
}

function health(
	state: AgenticChatConsumerRuntimeHealth['state'],
	healthy = state === 'running'
): AgenticChatConsumerRuntimeHealth {
	return {
		healthy,
		...(healthy ? {} : { reason: `runtime_${state}` }),
		state,
		activeTurns: 0,
		progress: null,
		realtime: {
			healthy: true,
			status: 'idle',
			activeChannels: 0,
			lastTransitionAt: null,
			consecutiveFailures: 0
		},
		recovery: {
			healthy: true,
			state: 'running',
			lastSweepStartedAt: null,
			lastSweepFinishedAt: null,
			lastSuccessfulSweepAt: null,
			consecutiveSweepFailures: 0,
			lastError: null,
			lastCandidateCount: 0,
			lastAttentionRequiredCount: 0,
			lastParkedCount: 0
		},
		queue: {
			healthy,
			...(healthy ? {} : { reason: 'queue_not_started' }),
			startedAt: healthy ? new Date(0).toISOString() : null,
			lastSuccessfulClaimAt: healthy ? new Date(0).toISOString() : null,
			lastPollSuccessAt: healthy ? new Date(0).toISOString() : null,
			consecutiveClaimFailures: 0,
			processingBatch: false,
			draining: state === 'stopping' || state === 'stopped'
		}
	};
}

function evidence(): AgenticChatWorkerCapacityEvidenceV1 {
	return {
		observedAtMs: 1_000,
		queue: { oldestReadyJobAgeMs: 0 },
		provider: { available: true },
		publisher: { healthy: true, pendingBytes: 0 }
	};
}

function composition(): AgenticChatBootstrapCompositionPort & {
	runtime: AgenticChatBootstrapCompositionPort['runtime'] & {
		start: ReturnType<typeof vi.fn>;
		stop: ReturnType<typeof vi.fn>;
		wake: ReturnType<typeof vi.fn>;
		setWakeChannelHealthy: ReturnType<typeof vi.fn>;
		getHealth: ReturnType<typeof vi.fn>;
	};
	capacity: { collect: ReturnType<typeof vi.fn> };
} {
	let runtimeState: AgenticChatConsumerRuntimeHealth['state'] = 'idle';
	const runtime = {
		start: vi.fn(async () => {
			runtimeState = 'running';
		}),
		stop: vi.fn(async () => {
			runtimeState = 'stopped';
		}),
		wake: vi.fn(async () => undefined),
		setWakeChannelHealthy: vi.fn(),
		getHealth: vi.fn(() => health(runtimeState, runtimeState === 'running'))
	};
	return {
		runtime,
		capacity: { collect: vi.fn(async () => evidence()) }
	};
}

describe('Agentic Chat operational bootstrap', () => {
	it('uses an explicit cheap reviewer without hidden Luna or acting-provider fallbacks', () => {
		const config = loadAgenticChatConfig({
			...environment(),
			AGENTIC_CHAT_REVIEWER_MODEL: GLM_53_FLASH_MODEL
		});
		const routes = buildAgenticChatSemanticReviewerRoutes(
			config.provider.routes,
			config.provider.reviewer
		);
		expect(routes[0]).toMatchObject({ model: GLM_53_FLASH_MODEL, fallbackModels: [] });
		expect(routes[0]?.providerRouting).toEqual({ allow_fallbacks: true });
	});

	it('keeps reviewer fallbacks explicit', () => {
		const config = loadAgenticChatConfig({
			...environment(),
			AGENTIC_CHAT_REVIEWER_MODEL: GLM_53_FLASH_MODEL,
			AGENTIC_CHAT_REVIEWER_FALLBACK_MODELS: GPT_6_LUNA_MODEL
		});
		expect(
			buildAgenticChatSemanticReviewerRoutes(
				config.provider.routes,
				config.provider.reviewer
			)[0]?.fallbackModels
		).toEqual([GPT_6_LUNA_MODEL]);
	});

	it.each([
		{ AGENTIC_CHAT_REVIEWER_FALLBACK_MODELS: GPT_6_LUNA_MODEL },
		{ AGENTIC_CHAT_REVIEWER_MODEL: ' ' },
		{
			AGENTIC_CHAT_REVIEWER_MODEL: GLM_53_FLASH_MODEL,
			AGENTIC_CHAT_REVIEWER_FALLBACK_MODELS: GLM_53_FLASH_MODEL
		}
	])('rejects invalid explicit reviewer configuration: %j', (reviewerEnvironment) => {
		expect(() => loadAgenticChatConfig({ ...environment(), ...reviewerEnvironment })).toThrow(
			/AGENTIC_CHAT_REVIEWER/
		);
	});

	it.each(['primary', 'fallback'])('rejects a reviewer overlapping the acting %s', (kind) => {
		const config = loadAgenticChatConfig({
			...environment(),
			AGENTIC_CHAT_REVIEWER_MODEL: GLM_53_FLASH_MODEL,
			...(kind === 'primary'
				? { AGENTIC_CHAT_OPENROUTER_MODEL: GLM_53_FLASH_MODEL }
				: { AGENTIC_CHAT_OPENROUTER_FALLBACK_MODELS: GLM_53_FLASH_MODEL })
		});
		expect(() =>
			buildAgenticChatSemanticReviewerRoutes(config.provider.routes, config.provider.reviewer)
		).toThrow('semantic reviewer cannot be the acting model');
	});

	it('rejects uncatalogued reviewer models instead of silently selecting Luna', () => {
		const config = loadAgenticChatConfig({
			...environment(),
			AGENTIC_CHAT_REVIEWER_MODEL: 'unknown/model'
		});
		expect(() =>
			buildAgenticChatSemanticReviewerRoutes(config.provider.routes, config.provider.reviewer)
		).toThrow('catalogued tool-capable');
	});
	it('derives a distinct reviewed tool-capable route without new configuration', () => {
		const routes = buildAgenticChatSemanticReviewerRoutes([
			{
				id: 'openrouter',
				kind: 'openrouter',
				baseUrl: 'https://openrouter.ai/api/v1',
				apiKey: 'provider-secret',
				model: 'deepseek/deepseek-v4-flash',
				fallbackModels: []
			}
		]);

		expect(routes[0]).toMatchObject({
			id: 'openrouter_semantic_reviewer',
			kind: 'openrouter',
			model: GPT_6_LUNA_MODEL
		});
		// GPT-5.6 is retired from the default chain (DJ 2026-09-25).
		expect(routes[0]?.fallbackModels).not.toContain(GPT_56_LUNA_MODEL);
		expect(routes[0]?.fallbackModels?.length).toBeGreaterThan(0);
		expect(routes[0]?.model).not.toBe('deepseek/deepseek-v4-flash');
		expect(routes[0]?.apiKey).toBe('provider-secret');
	});

	// 2026-09-04: GLM 5.3 Flash approved a dependency correction without
	// declaring its endpoints. It stays out of the default chain; an explicit
	// policy (evaluated by the operator) may still name it.
	it('keeps the documented bad reviewer out of the default fallback chain', () => {
		const routes = buildAgenticChatSemanticReviewerRoutes([
			{
				id: 'openrouter',
				kind: 'openrouter',
				baseUrl: 'https://openrouter.ai/api/v1',
				apiKey: 'provider-secret',
				model: 'deepseek/deepseek-v4-flash',
				fallbackModels: []
			}
		]);

		expect(AGENTIC_CHAT_SEMANTIC_REVIEWER_DEFAULT_EXCLUDED_MODELS.has(GLM_53_FLASH_MODEL)).toBe(
			true
		);
		expect(routes[0]?.model).toBe(GPT_6_LUNA_MODEL);
		expect(routes[0]?.fallbackModels).not.toContain(GLM_53_FLASH_MODEL);
		expect(routes[0]?.fallbackModels?.length).toBeGreaterThan(0);
		expect(
			[...JSON_PROFILE_MODELS.powerful, ...JSON_PROFILE_MODELS.maximum].includes(
				GLM_53_FLASH_MODEL
			)
		).toBe(true);
	});

	it('does not carry the acting route provider ignore onto the reviewer', () => {
		const routes = buildAgenticChatSemanticReviewerRoutes(
			[
				{
					id: 'openrouter',
					kind: 'openrouter',
					baseUrl: 'https://openrouter.ai/api/v1',
					apiKey: 'provider-secret',
					model: 'deepseek/deepseek-v4-flash',
					fallbackModels: [],
					providerRouting: {
						allow_fallbacks: true,
						order: ['deepinfra', 'gmicloud', 'alibaba', 'streamlake'],
						ignore: ['azure', 'digitalocean']
					}
				}
			],
			{ model: GPT_6_LUNA_MODEL, fallbackModels: [] }
		);

		expect(routes[0]?.providerRouting).toEqual({
			allow_fallbacks: true,
			order: ['azure']
		});
	});

	it('derives the reviewer route from the shipped acting defaults without losing Azure', () => {
		const config = loadAgenticChatConfig(environment());
		const routes = buildAgenticChatSemanticReviewerRoutes(
			config.provider.routes,
			config.provider.reviewer
		);
		expect(config.provider.routes[0]?.providerRouting?.ignore).toEqual(['azure']);
		expect(routes[0]?.providerRouting).toEqual({
			allow_fallbacks: true,
			order: ['azure']
		});
	});

	it("routes the reviewer to Azure, Luna's only ZDR host, instead of the acting order", () => {
		const routes = buildAgenticChatSemanticReviewerRoutes(
			[
				{
					id: 'openrouter',
					kind: 'openrouter',
					baseUrl: 'https://openrouter.ai/api/v1',
					apiKey: 'provider-secret',
					model: 'deepseek/deepseek-v4-flash',
					fallbackModels: ['z-ai/glm-5.1'],
					providerRouting: {
						allow_fallbacks: true,
						order: ['deepinfra', 'deepseek', 'alibaba', 'cloudflare'],
						ignore: ['digitalocean']
					}
				}
			],
			{ model: GPT_6_LUNA_MODEL, fallbackModels: [] }
		);

		// Provider evidence is per model: the acting route's `ignore` describes
		// the acting model's endpoints and does not carry over (the acting route
		// now ignores Azure, which is the reviewer's own fallback endpoint).
		expect(routes[0]?.providerRouting).toEqual({
			allow_fallbacks: true,
			order: ['azure']
		});
		expect(routes[0]?.providerRouting).not.toHaveProperty('ignore');
		expect(AGENTIC_CHAT_SEMANTIC_REVIEWER_PROVIDER_ORDER).toEqual(['azure']);
		expect(routes[0]?.providerRouting?.order).not.toContain('openai');
		expect(routes[0]?.providerRouting?.order).not.toContain('openai/fast');
		expect(routes[0]?.providerRouting?.order).not.toContain('deepinfra');
		expect(routes[0]?.fallbackModels).not.toContain('deepseek/deepseek-v4-flash');
		expect(routes[0]?.fallbackModels).not.toContain('z-ai/glm-5.1');
	});

	// Tasker 108 (DJ 2026-09-25): gpt-6-luna's Azure ZDR endpoints recovered and
	// it costs about half of gpt-5.6-luna per review.
	it('defaults the reviewer to GPT-6 Luna, and an explicit pin keeps no hidden fallbacks', () => {
		expect(DEFAULT_AGENTIC_CHAT_SEMANTIC_REVIEWER_MODEL).toBe(GPT_6_LUNA_MODEL);
		const config = loadAgenticChatConfig({
			...environment(),
			AGENTIC_CHAT_REVIEWER_MODEL: GPT_6_LUNA_MODEL
		});
		const routes = buildAgenticChatSemanticReviewerRoutes(
			config.provider.routes,
			config.provider.reviewer
		);
		expect(routes[0]).toMatchObject({ model: GPT_6_LUNA_MODEL, fallbackModels: [] });
		expect(routes[0]?.providerRouting).toEqual({ allow_fallbacks: true, order: ['azure'] });
	});

	it('gives the reviewer client a shorter request timeout than the acting client', () => {
		expect(AGENTIC_CHAT_SEMANTIC_REVIEWER_REQUEST_TIMEOUT_MS).toBe(45_000);
		expect(AGENTIC_CHAT_SEMANTIC_REVIEWER_REQUEST_TIMEOUT_MS).toBeLessThan(90_000);
	});

	it('fails at startup instead of reviewing with an acting model', () => {
		expect(() =>
			buildAgenticChatSemanticReviewerRoutes([
				{
					id: 'openrouter',
					kind: 'openrouter',
					baseUrl: 'https://openrouter.ai/api/v1',
					apiKey: 'provider-secret',
					model: GPT_56_LUNA_MODEL,
					fallbackModels: [
						...JSON_PROFILE_MODELS.powerful,
						...JSON_PROFILE_MODELS.maximum
					]
				}
			])
		).toThrow('semantic reviewer cannot be the acting model');
	});

	it('fails before construction when the dedicated service is not configured', () => {
		const database = client();
		const createComposition = vi.fn();
		expect(() =>
			createAgenticChatBootstrap({
				client: database as never,
				environment: {},
				createComposition
			})
		).toThrow('PRIVATE_OPENROUTER_API_KEY');

		expect(createComposition).not.toHaveBeenCalled();
		expect(database.rpc).not.toHaveBeenCalled();
		expect(database.from).not.toHaveBeenCalled();
		expect(database.channel).not.toHaveBeenCalled();
	});

	it('constructs the validated composition and owns idempotent start and drain', async () => {
		const hosted = composition();
		const createComposition = vi.fn(() => hosted);
		const fetchImpl = vi.fn();
		const bootstrap = createAgenticChatBootstrap({
			client: client() as never,
			environment: environment(),
			fetchImpl: fetchImpl as never,
			createComposition
		});

		expect(createComposition).toHaveBeenCalledWith(
			expect.objectContaining({
				config: expect.objectContaining({
					enabled: true,
					consumer: expect.objectContaining({ concurrency: 1 }),
					provider: expect.objectContaining({
						routes: [
							expect.objectContaining({
								id: 'openrouter',
								model: 'provider/primary',
								fallbackModels: ['provider/fallback']
							})
						]
					})
				}),
				fetchImpl
			})
		);
		expect(bootstrap.getHealth()).toMatchObject({
			enabled: true,
			healthy: false,
			state: 'ready',
			reason: 'ready'
		});
		const names = AGENTIC_CHAT_MUTATION_CAPABILITY_TOOLS_V1.map(([capability]) => capability);
		const toolNames = AGENTIC_CHAT_MUTATION_CAPABILITY_TOOLS_V1.map(([, toolName]) => toolName);
		expect(bootstrap.getHealth().mutationCapabilities).toEqual({
			provider: { count: names.length, names },
			adapter: { count: names.length, names },
			advertisedMutationToolNames: toolNames
		});
		const firstStart = bootstrap.start();
		const secondStart = bootstrap.start();
		expect(secondStart).toBe(firstStart);
		await expect(firstStart).resolves.toBe('started');
		expect(hosted.runtime.start).toHaveBeenCalledOnce();
		expect(bootstrap.getHealth()).toMatchObject({
			enabled: true,
			healthy: true,
			state: 'running'
		});
		await expect(bootstrap.collectCapacityEvidence()).resolves.toEqual(evidence());
		hosted.capacity.collect.mockRejectedValueOnce(new Error('capacity unavailable'));
		await expect(bootstrap.collectCapacityEvidence()).resolves.toBeNull();
		await expect(bootstrap.wake()).resolves.toBe(true);
		expect(hosted.runtime.wake).toHaveBeenCalledOnce();

		const firstStop = bootstrap.stop();
		const secondStop = bootstrap.stop();
		expect(secondStop).toBe(firstStop);
		await firstStop;
		expect(hosted.runtime.stop).toHaveBeenCalledOnce();
		expect(bootstrap.getHealth()).toMatchObject({
			healthy: true,
			state: 'stopped',
			reason: 'stopped'
		});
		await expect(bootstrap.collectCapacityEvidence()).resolves.toBeNull();
	});

	it('constructs the real provider and hosted composition inertly without provider or database I/O', async () => {
		const database = client();
		const fetchImpl = vi.fn();
		const bootstrap = createAgenticChatBootstrap({
			client: database as never,
			environment: environment(),
			fetchImpl: fetchImpl as never
		});

		expect(bootstrap.getHealth()).toMatchObject({ state: 'ready', healthy: false });
		await expect(bootstrap.collectCapacityEvidence()).resolves.toBeNull();
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(database.rpc).not.toHaveBeenCalled();
		expect(database.from).not.toHaveBeenCalled();
		expect(database.channel).not.toHaveBeenCalled();
		await bootstrap.stop();
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it('starts the admission wake listener only once the runtime can claim, and stops it first', async () => {
		const hosted = composition();
		let onWake: (() => unknown) | null = null;
		let onHealth: ((healthy: boolean) => void) | undefined;
		const queueWake = {
			start: vi.fn((handler: () => unknown, healthHandler?: (healthy: boolean) => void) => {
				onWake = handler;
				onHealth = healthHandler;
			}),
			stop: vi.fn(async () => undefined),
			getHealth: vi.fn(() => ({
				status: 'subscribed' as const,
				wakesReceived: 3,
				wakesCoalesced: 1,
				lastWakeAt: null,
				consecutiveFailures: 0
			}))
		};
		const bootstrap = createAgenticChatBootstrap({
			client: client() as never,
			environment: environment(),
			createComposition: () => hosted,
			queueWake
		});
		expect(queueWake.start).not.toHaveBeenCalled();

		await bootstrap.start();
		expect(queueWake.start).toHaveBeenCalledOnce();
		expect(hosted.runtime.setWakeChannelHealthy).toHaveBeenLastCalledWith(false);
		onHealth!(true);
		expect(hosted.runtime.setWakeChannelHealthy).toHaveBeenLastCalledWith(true);
		onHealth!(false);
		expect(hosted.runtime.setWakeChannelHealthy).toHaveBeenLastCalledWith(false);
		expect(hosted.runtime.start.mock.invocationCallOrder[0]).toBeLessThan(
			queueWake.start.mock.invocationCallOrder[0]!
		);
		await onWake!();
		expect(hosted.runtime.wake).toHaveBeenCalledOnce();
		expect(bootstrap.getHealth()).toMatchObject({
			healthy: true,
			queueWake: { status: 'subscribed', wakesReceived: 3 }
		});

		await bootstrap.stop();
		expect(queueWake.stop).toHaveBeenCalledOnce();
		expect(queueWake.stop.mock.invocationCallOrder[0]).toBeLessThan(
			hosted.runtime.stop.mock.invocationCallOrder[0]!
		);
	});

	it('never starts the wake listener when the runtime fails to start', async () => {
		const hosted = composition();
		hosted.runtime.start.mockRejectedValueOnce(new Error('queue unavailable'));
		const queueWake = {
			start: vi.fn(),
			stop: vi.fn(async () => undefined),
			getHealth: vi.fn(() => {
				throw new Error('health unavailable');
			})
		};
		const bootstrap = createAgenticChatBootstrap({
			client: client() as never,
			environment: environment(),
			createComposition: () => hosted,
			queueWake
		});

		await expect(bootstrap.start()).rejects.toThrow('queue unavailable');
		expect(queueWake.start).not.toHaveBeenCalled();
		// A broken wake health read is informational only.
		expect(bootstrap.getHealth()).toMatchObject({ state: 'failed', queueWake: null });
	});

	it.each([
		{ label: 'subscribes by default', value: undefined, subscribes: true },
		{ label: 'stays on polling when switched off', value: 'off', subscribes: false }
	])('default admission wake $label', async ({ value, subscribes }) => {
		const hosted = composition();
		const database = client();
		const channel: { on: ReturnType<typeof vi.fn>; subscribe: ReturnType<typeof vi.fn> } = {
			on: vi.fn(() => channel),
			subscribe: vi.fn(() => channel)
		};
		database.channel.mockImplementation(() => channel);
		database.removeChannel.mockImplementation(async () => 'ok');
		const bootstrap = createAgenticChatBootstrap({
			client: database as never,
			environment: {
				...environment(),
				...(value === undefined ? {} : { AGENTIC_CHAT_QUEUE_WAKE: value })
			},
			createComposition: () => hosted
		});

		expect(database.channel).not.toHaveBeenCalled();
		await bootstrap.start();
		await vi.waitFor(() => {
			if (subscribes) expect(database.channel).toHaveBeenCalledOnce();
		});
		if (subscribes) {
			expect(database.channel).toHaveBeenCalledWith('agentic-chat-queue:wake', {
				config: { private: true, broadcast: { self: false } }
			});
			expect(bootstrap.getHealth().queueWake).toMatchObject({ status: 'connecting' });
		} else {
			expect(database.channel).not.toHaveBeenCalled();
			expect(bootstrap.getHealth().queueWake).toBeNull();
		}
		await bootstrap.stop();
		if (subscribes) expect(database.removeChannel).toHaveBeenCalledWith(channel);
	});

	it('fails closed on startup error and never exposes capacity evidence', async () => {
		const hosted = composition();
		hosted.runtime.start.mockRejectedValueOnce(new Error('queue unavailable'));
		const bootstrap = createAgenticChatBootstrap({
			client: client() as never,
			environment: environment(),
			createComposition: () => hosted
		});

		await expect(bootstrap.start()).rejects.toThrow('queue unavailable');
		expect(bootstrap.getHealth()).toMatchObject({
			enabled: true,
			healthy: false,
			state: 'failed',
			reason: 'queue unavailable'
		});
		await expect(bootstrap.collectCapacityEvidence()).resolves.toBeNull();
		expect(hosted.capacity.collect).not.toHaveBeenCalled();
		await expect(bootstrap.start()).rejects.toThrow('cannot start from failed');
		await bootstrap.stop();
		expect(hosted.runtime.stop).toHaveBeenCalledOnce();
	});

	it('waits for an in-progress startup before draining the runtime', async () => {
		const hosted = composition();
		let resolveStart!: () => void;
		hosted.runtime.start.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					resolveStart = resolve;
				})
		);
		const bootstrap = createAgenticChatBootstrap({
			client: client() as never,
			environment: environment(),
			createComposition: () => hosted
		});

		const starting = bootstrap.start();
		const stopping = bootstrap.stop();
		expect(hosted.runtime.stop).not.toHaveBeenCalled();
		resolveStart();
		await starting;
		await stopping;
		expect(hosted.runtime.stop).toHaveBeenCalledOnce();
		expect(bootstrap.getHealth()).toMatchObject({ state: 'stopped', healthy: true });
	});
});

describe('summarizeAgenticChatEffectiveSettingsV1', () => {
	it('changes only the actor and its fallback when moving production chat to December Flash', () => {
		const settings = (model: string) =>
			summarizeAgenticChatEffectiveSettingsV1(
				loadAgenticChatConfig({
					PRIVATE_OPENROUTER_API_KEY: 'provider-secret',
					AGENTIC_CHAT_OPENROUTER_MODEL: model
				})
			);
		const september = 'deepseek/deepseek-v4.1-flash';
		const december = 'deepseek/deepseek-v4.1-flash-1214';
		expect(settings(december)).toEqual({
			...settings(september),
			actingModel: december,
			actingFallbackModels: [september]
		});
	});

	it('reports the models and switches the worker runs with, never secrets or user ids', () => {
		const config = loadAgenticChatConfig({
			...environment(),
			AGENTIC_CHAT_CONTEXT_FINDER_CHAT_USER_IDS:
				'11111111-1111-4111-8111-111111111111,22222222-2222-4222-8222-222222222222'
		});
		const settings = summarizeAgenticChatEffectiveSettingsV1(config);
		const reviewerRoute = buildAgenticChatSemanticReviewerRoutes(config.provider.routes)[0]!;

		expect(settings).toMatchObject({
			version: 1,
			actingModel: 'provider/primary',
			actingFallbackModels: ['provider/fallback'],
			reviewer: {
				source: 'code_default',
				model: DEFAULT_AGENTIC_CHAT_SEMANTIC_REVIEWER_MODEL,
				fallbackModels: [...reviewerRoute.fallbackModels!]
			},
			switches: {
				jevToolSelection: 'on',
				providerIncidents: true
			},
			limits: { maxToolRounds: 16, maxToolCalls: 40, orchestrationTokenBudget: 80_000 }
		});
		// Retired with tasker 136: always on, so no longer a switch to report.
		for (const key of [
			'liveTextPreview',
			'directWriteReceiptText',
			'providerHedging',
			'contextFinderBroad',
			'providerIncidentDrain',
			'continuationReasoning',
			'contextFinderChat',
			'contextFinderGlobal',
			// Retired 2026-12-05: every account gets picked context.
			'contextFinderChatUsers'
		])
			expect(settings.switches).not.toHaveProperty(key);
		const serialized = JSON.stringify(settings);
		expect(serialized).not.toContain('provider-secret');
		expect(serialized).not.toContain('11111111-1111-4111-8111-111111111111');
		expect(serialized).not.toContain('https://');
	});

	it('says when the reviewer comes from AGENTIC_CHAT_REVIEWER_MODEL', () => {
		const config = loadAgenticChatConfig({
			...environment(),
			AGENTIC_CHAT_REVIEWER_MODEL: GPT_56_LUNA_MODEL
		});
		expect(summarizeAgenticChatEffectiveSettingsV1(config).reviewer).toEqual({
			source: 'env',
			model: GPT_56_LUNA_MODEL,
			fallbackModels: []
		});
	});

	it('is on the bootstrap health the /health endpoint serves', () => {
		const bootstrap = createAgenticChatBootstrap({
			client: {} as never,
			environment: environment(),
			createComposition: () =>
				({
					runtime: {
						start: vi.fn(async () => undefined),
						stop: vi.fn(async () => undefined),
						wake: vi.fn(async () => undefined),
						getHealth: vi.fn(() => ({ healthy: false })),
						setWakeChannelHealthy: vi.fn()
					},
					capacity: { collect: vi.fn(async () => null) }
				}) as unknown as AgenticChatBootstrapCompositionPort,
			queueWake: null
		});
		expect(bootstrap.getHealth().settings).toMatchObject({
			version: 1,
			actingModel: 'provider/primary'
		});
	});
});

describe('summarizeAgenticChatMutationCapabilitiesV1', () => {
	const moveDocumentInTree = AGENTIC_CHAT_MUTATION_CAPABILITY_TOOLS_V1.find(
		([capability]) => capability === 'moveDocumentInTree'
	)?.[1];
	const updateOntoTask = AGENTIC_CHAT_MUTATION_CAPABILITY_TOOLS_V1.find(
		([capability]) => capability === 'updateOntoTask'
	)?.[1];
	it('reports counts and catalog-ordered names for the unified capability surface', () => {
		const capabilities = { updateOntoTask: true, moveDocumentInTree: true };

		const expectedNames = AGENTIC_CHAT_MUTATION_CAPABILITY_TOOLS_V1.filter(
			([capability]) => capability === 'updateOntoTask' || capability === 'moveDocumentInTree'
		).map(([capability]) => capability);
		const expectedToolNames = AGENTIC_CHAT_MUTATION_CAPABILITY_TOOLS_V1.filter(
			([capability]) => capability === 'updateOntoTask' || capability === 'moveDocumentInTree'
		).map(([, toolName]) => toolName);

		expect(summarizeAgenticChatMutationCapabilitiesV1(capabilities)).toEqual({
			provider: { count: 2, names: expectedNames },
			adapter: { count: 2, names: expectedNames },
			advertisedMutationToolNames: expectedToolNames
		});
		expect(summarizeAgenticChatMutationCapabilitiesV1(capabilities)).toEqual({
			provider: { count: 2, names: ['moveDocumentInTree', 'updateOntoTask'] },
			adapter: { count: 2, names: ['moveDocumentInTree', 'updateOntoTask'] },
			advertisedMutationToolNames: [moveDocumentInTree, updateOntoTask]
		});
	});

	it('keeps provider advertisement and adapter installation identical by construction', () => {
		const summary = summarizeAgenticChatMutationCapabilitiesV1(
			ALL_AGENTIC_CHAT_MUTATION_CAPABILITIES_V1
		);

		expect(summary.provider).toEqual(summary.adapter);
		expect(summary.provider.count).toBe(AGENTIC_CHAT_MUTATION_CAPABILITY_TOOLS_V1.length);
		expect(summary.advertisedMutationToolNames).toHaveLength(
			AGENTIC_CHAT_MUTATION_CAPABILITY_TOOLS_V1.length
		);
	});

	it('treats an undefined capability map as no capabilities enabled', () => {
		expect(summarizeAgenticChatMutationCapabilitiesV1(undefined)).toEqual({
			provider: { count: 0, names: [] },
			adapter: { count: 0, names: [] },
			advertisedMutationToolNames: []
		});
	});
});

// Calendar reads run on this service, so its calendar credentials must be on
// this service. Production shipped without them and every calendar read blamed
// Google; startup now has to say the variable names out loud.
describe('summarizeAgenticChatCalendarCredentialsV1', () => {
	const configured: NodeJS.ProcessEnv = {
		PRIVATE_CALENDAR_TOKEN_ENCRYPTION_KEY_V1: 'x'.repeat(32),
		PRIVATE_GOOGLE_CALENDAR_CLIENT_ID: 'calendar-client',
		PRIVATE_GOOGLE_CALENDAR_CLIENT_SECRET: 'calendar-secret',
		PRIVATE_GOOGLE_CLIENT_ID: 'shared-client',
		PRIVATE_GOOGLE_CLIENT_SECRET: 'shared-secret'
	};

	it('reports configured when every calendar variable is present', () => {
		expect(summarizeAgenticChatCalendarCredentialsV1(configured)).toEqual({
			status: 'configured',
			missing: []
		});
	});

	it('names every missing variable and never a value', () => {
		const summary = summarizeAgenticChatCalendarCredentialsV1({});
		expect(summary.missing).toEqual([
			'PRIVATE_CALENDAR_TOKEN_ENCRYPTION_KEY_V1',
			'PRIVATE_GOOGLE_CALENDAR_CLIENT_ID',
			'PRIVATE_GOOGLE_CALENDAR_CLIENT_SECRET',
			'PRIVATE_GOOGLE_CLIENT_ID',
			'PRIVATE_GOOGLE_CLIENT_SECRET'
		]);
		expect(summary.status).toBe(`missing:${summary.missing.join(',')}`);
	});

	it('treats a blank variable as missing and half a pair as missing', () => {
		expect(
			summarizeAgenticChatCalendarCredentialsV1({
				...configured,
				PRIVATE_CALENDAR_TOKEN_ENCRYPTION_KEY_V1: '   ',
				PRIVATE_GOOGLE_CLIENT_SECRET: undefined
			}).missing
		).toEqual(['PRIVATE_CALENDAR_TOKEN_ENCRYPTION_KEY_V1', 'PRIVATE_GOOGLE_CLIENT_SECRET']);
	});

	it('publishes the calendar credential status on bootstrap health without failing startup', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		try {
			const bootstrap = createAgenticChatBootstrap({
				client: client() as never,
				environment: environment(),
				createComposition: () => composition()
			});
			expect(bootstrap.getHealth().calendarCredentials).toContain(
				'missing:PRIVATE_CALENDAR_TOKEN_ENCRYPTION_KEY_V1'
			);
			const logged = warn.mock.calls
				.map(([entry]) => String(entry))
				.filter((entry) => entry.includes('agentic_chat_calendar_credentials_missing'));
			expect(logged).toHaveLength(1);
			expect(logged[0]).toContain('credentials_not_configured');
		} finally {
			warn.mockRestore();
		}
	});
});
