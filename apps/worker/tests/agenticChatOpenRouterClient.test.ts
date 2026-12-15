// apps/worker/tests/agenticChatOpenRouterClient.test.ts
import { streamBufferedProviderPass } from '../src/workers/agentic-chat/provider/provider-pass';
import {
	outputBudgetInstruction,
	outputBudgetSignal,
	reportedReasoningTokens
} from '../src/workers/agentic-chat/provider/output-budget';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DOCUMENT_READ_TOOL } from '@buildos/agentic-chat-runtime/specialists';
import { QWEN_38_27B_FREE_MODEL } from '@buildos/smart-llm';
import {
	AGENTIC_CHAT_ACTING_MAX_TOKENS,
	AgenticChatLlmUsageObserver,
	AgenticChatOpenRouterClient,
	createStableAgenticChatProviderUsageLogIdV1,
	type AgenticChatOpenAiCompatibleRouteV1,
	type AgenticChatProviderUsageObservationV1
} from '../src/workers/agentic-chat/provider/openrouter-client';
import type { AgenticChatTurnProviderClientEventV1 } from '../src/workers/agentic-chat/provider/contracts';
import type { AgenticChatExecutionObservationInputV1 } from '../src/workers/agentic-chat/effects/execution-observation';
import { AgenticChatPendingEffectsRegistry } from '../src/workers/agentic-chat/effects/pending-effects';
import { AGENTIC_CHAT_MUTATION_SURFACE_AUDIT_V1 } from '../src/workers/agentic-chat/mutations/tool-catalog';
import { AGENTIC_CHAT_PRODUCTION_READ_TOOL_NAMES_V1 } from '../src/workers/agentic-chat/tools/execution-adapter';

const USER_ID = '10000000-0000-4000-8000-000000000001';
const SESSION_ID = '20000000-0000-4000-8000-000000000002';
const TURN_RUN_ID = '30000000-0000-4000-8000-000000000003';
const QUEUE_JOB_ID = '40000000-0000-4000-8000-000000000004';
const PROCESSING_TOKEN = '50000000-0000-4000-8000-000000000005';

afterEach(() => {
	vi.useRealTimers();
});

function input(signal = new AbortController().signal) {
	return {
		messages: [
			{ role: 'system', content: 'System prompt' },
			{ role: 'user', content: 'Current request' }
		] as const,
		tools: [],
		toolChoice: 'none' as const,
		userId: USER_ID,
		sessionId: SESSION_ID,
		turnRunId: TURN_RUN_ID,
		streamRunId: 'stream-run-1',
		clientTurnId: 'client-turn-1',
		contextType: 'project',
		entityId: 'project-1',
		projectId: 'project-1',
		queueJobId: QUEUE_JOB_ID,
		processingToken: PROCESSING_TOKEN,
		executionGeneration: 2,
		providerRound: 'initial' as const,
		logicalProviderRound: 1,
		passRole: 'acting' as const,
		signal
	};
}

function readToolDefinition(name: string) {
	return {
		type: 'function' as const,
		function: {
			name,
			description: `Read with ${name}.`,
			parameters: {
				type: 'object',
				properties: { query: { type: 'string', description: name } }
			}
		}
	};
}

function route(
	overrides: Partial<AgenticChatOpenAiCompatibleRouteV1> = {}
): AgenticChatOpenAiCompatibleRouteV1 {
	return {
		id: 'openrouter',
		kind: 'openrouter',
		baseUrl: 'https://openrouter.example/api/v1',
		apiKey: 'provider-secret',
		model: 'provider/primary',
		fallbackModels: ['provider/fallback'],
		...overrides
	};
}

function sseResponse(
	frames: string[],
	options: {
		newline?: string;
		includeFinalNewline?: boolean;
		headers?: Record<string, string>;
	} = {}
): Response {
	const newline = options.newline ?? '\n';
	const text =
		frames.map((frame) => `data: ${frame}`).join(`${newline}${newline}`) +
		(options.includeFinalNewline === false ? '' : `${newline}${newline}`);
	return new Response(text, {
		status: 200,
		headers: { 'content-type': 'text/event-stream', ...(options.headers ?? {}) }
	});
}

function splitSseResponse(chunks: string[]): Response {
	const encoder = new TextEncoder();
	return new Response(
		new ReadableStream<Uint8Array>({
			start(controller) {
				for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
				controller.close();
			}
		}),
		{ status: 200, headers: { 'content-type': 'text/event-stream' } }
	);
}

function harness(
	fetchImpl: typeof fetch,
	routes = [route()],
	options: {
		maxTokens?: number;
		requestTimeoutMs?: number;
		/** Settles each lifecycle observation; defaults to immediate success. */
		settleObservation?: (observation: AgenticChatExecutionObservationInputV1) => Promise<void>;
		onExecutionObservationError?: (error: unknown) => void;
	} = {}
) {
	const observations: AgenticChatProviderUsageObservationV1[] = [];
	const lifecycleObservations: AgenticChatExecutionObservationInputV1[] = [];
	const usage = {
		observe: vi.fn(async (observation: AgenticChatProviderUsageObservationV1) => {
			observations.push(observation);
		})
	};
	const executionObservations = {
		observe: vi.fn((observation: AgenticChatExecutionObservationInputV1) => {
			lifecycleObservations.push(observation);
			return options.settleObservation?.(observation) ?? Promise.resolve();
		})
	};
	const pendingEffects = new AgenticChatPendingEffectsRegistry();
	const client = new AgenticChatOpenRouterClient(
		{
			usage,
			executionObservations,
			pendingEffects,
			onExecutionObservationError: options.onExecutionObservationError
		},
		{
			routes,
			httpReferer: 'https://build-os.com',
			appName: 'BuildOS Agentic Chat Worker',
			fetchImpl,
			requestTimeoutMs: options.requestTimeoutMs ?? 10_000,
			...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens })
		}
	);
	return {
		client,
		usage,
		observations,
		executionObservations,
		lifecycleObservations,
		pendingEffects
	};
}

async function collect(
	stream: AsyncIterable<AgenticChatTurnProviderClientEventV1>
): Promise<AgenticChatTurnProviderClientEventV1[]> {
	const events: AgenticChatTurnProviderClientEventV1[] = [];
	for await (const event of stream) events.push(event);
	return events;
}

describe('AgenticChatOpenRouterClient', () => {
	it('rejects paid model and route fallbacks for an explicit free Qwen trial', () => {
		const fetchImpl = vi.fn();
		expect(() => harness(fetchImpl, [route({ model: QWEN_38_27B_FREE_MODEL })])).toThrow(
			'free Qwen dev route'
		);
		expect(() =>
			harness(fetchImpl, [
				route({ model: QWEN_38_27B_FREE_MODEL, fallbackModels: [] }),
				route({ id: 'paid-fallback' })
			])
		).toThrow('free Qwen dev route');
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it('requests a short JSON decision for the project follow-up', async () => {
		const fetchImpl = vi.fn<typeof fetch>(async () =>
			sseResponse([
				JSON.stringify({
					choices: [
						{ delta: { content: '{"decision":"finish"}' }, finish_reason: 'stop' }
					]
				}),
				'[DONE]'
			])
		);
		const { client } = harness(fetchImpl);
		const request = {
			...input(),
			responseFormat: 'json_object',
			passRole: 'final_response',
			providerRound: 'synthesis',
			maxOutputTokens: 256,
			reasoningEffort: 'none'
		} as const;
		await collect(client.stream(request));
		const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
		expect(body).toMatchObject({
			response_format: { type: 'json_object' },
			tool_choice: 'none',
			max_tokens: 256
		});
		expect(body.messages).toEqual(request.messages);
		expect(body).not.toHaveProperty('tools');
	});

	it('sends a free Qwen final response without unsupported tool_choice:none', async () => {
		const fetchImpl = vi.fn(async () =>
			sseResponse([
				JSON.stringify({
					model: QWEN_38_27B_FREE_MODEL,
					choices: [{ delta: { content: 'Done.' }, finish_reason: 'stop' }],
					usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, cost: 0 }
				}),
				'[DONE]'
			])
		);
		const test = harness(fetchImpl, [
			route({ model: QWEN_38_27B_FREE_MODEL, fallbackModels: [] })
		]);
		await collect(test.client.stream(input()));
		const body = JSON.parse(
			String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1]?.body)
		);
		expect(body.model).toBe(QWEN_38_27B_FREE_MODEL);
		expect(body).not.toHaveProperty('tool_choice');
		expect(body).not.toHaveProperty('tools');
		expect(body.provider.max_price).toEqual({ prompt: 0, completion: 0, request: 0 });
	});
	it.each(['ordinary', 'no_meter', 'wrong_role', 'altered_schema', 'extra_tool'])(
		'rejects the document surface with %s before any request',
		async (violation) => {
			const fetchImpl = vi.fn();
			const { client } = harness(fetchImpl);
			const gate = {
				providerMaxPrice: { prompt: 0.3, completion: 1.2, request: 0 },
				admit: vi.fn()
			};
			const tool = structuredClone(DOCUMENT_READ_TOOL);
			if (violation === 'altered_schema')
				tool.function.parameters.properties.documentIds.maxItems = 100;
			await expect(
				collect(
					client.stream({
						...input(),
						toolChoice: 'auto',
						tools:
							violation === 'extra_tool'
								? [tool, readToolDefinition('list_onto_projects')]
								: [tool],
						workflowToolPolicy:
							violation === 'ordinary' ? undefined : 'bounded_document_read_v1',
						dispatchGate: violation === 'no_meter' ? undefined : gate,
						passRole: violation === 'wrong_role' ? 'final_response' : 'acting'
					})
				)
			).rejects.toThrow();
			expect(fetchImpl).not.toHaveBeenCalled();
			expect(gate.admit).not.toHaveBeenCalled();
		}
	);
	it.each([900, 99999])(
		'bounds requested output tokens (%s) by the configured client ceiling',
		async (requested) => {
			const fetchImpl = vi.fn(async () =>
				sseResponse([
					JSON.stringify({
						choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }]
					}),
					'[DONE]'
				])
			);
			const { client } = harness(fetchImpl, [route()], { maxTokens: 4000 });
			await collect(
				client.stream({ ...input(), maxOutputTokens: requested, reasoningEffort: 'low' })
			);
			const body = JSON.parse(
				(fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string
			);
			expect(body.max_tokens).toBe(Math.min(requested, 4000));
			expect(body.reasoning).toEqual({ effort: 'low', exclude: true });
		}
	);
	it('turns reasoning off when a pass asks for none', async () => {
		const fetchImpl = vi.fn(async () =>
			sseResponse([
				JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }),
				'[DONE]'
			])
		);
		const { client } = harness(fetchImpl, [route()], { maxTokens: 4000 });
		await collect(client.stream({ ...input(), reasoningEffort: 'none' }));
		const body = JSON.parse(
			(fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string
		);
		expect(body.reasoning).toEqual({ enabled: false });
	});
	it.each([0, -1, 1.5, NaN])(
		'rejects invalid output token ceiling %s before dispatch',
		async (maxOutputTokens) => {
			const fetchImpl = vi.fn();
			const { client } = harness(fetchImpl);
			await expect(collect(client.stream({ ...input(), maxOutputTokens }))).rejects.toThrow();
			expect(fetchImpl).not.toHaveBeenCalled();
		}
	);

	it('pins replay-stable usage identities per logical provider round and route', () => {
		const first = createStableAgenticChatProviderUsageLogIdV1({
			turnRunId: TURN_RUN_ID,
			executionGeneration: 2,
			logicalProviderRound: 1,
			routeId: 'openrouter'
		});
		expect(first).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
		);
		expect(
			createStableAgenticChatProviderUsageLogIdV1({
				turnRunId: TURN_RUN_ID,
				executionGeneration: 2,
				logicalProviderRound: 1,
				routeId: 'openrouter'
			})
		).toBe(first);
		expect(
			createStableAgenticChatProviderUsageLogIdV1({
				turnRunId: TURN_RUN_ID,
				executionGeneration: 2,
				logicalProviderRound: 1,
				providerAttempt: 1,
				routeId: 'openrouter'
			})
		).toBe(first);
		expect(
			createStableAgenticChatProviderUsageLogIdV1({
				turnRunId: TURN_RUN_ID,
				executionGeneration: 2,
				logicalProviderRound: 2,
				routeId: 'openrouter'
			})
		).not.toBe(first);
		expect(
			createStableAgenticChatProviderUsageLogIdV1({
				turnRunId: TURN_RUN_ID,
				executionGeneration: 2,
				logicalProviderRound: 1,
				passRole: 'mutation_review',
				routeId: 'openrouter'
			})
		).not.toBe(first);
		expect(
			createStableAgenticChatProviderUsageLogIdV1({
				turnRunId: TURN_RUN_ID,
				executionGeneration: 2,
				logicalProviderRound: 1,
				providerAttempt: 2,
				routeId: 'openrouter'
			})
		).not.toBe(first);
	});

	it('counts twenty seconds of inline reasoning as progress without a hedge or visible leakage', async () => {
		vi.useFakeTimers();
		let send!: (content: string, done?: boolean) => void;
		const fetchImpl = vi.fn(
			async (_url, init) =>
				new Response(
					new ReadableStream<Uint8Array>({
						start(controller) {
							send = (content, done = false) => {
								if (init?.signal?.aborted) return;
								controller.enqueue(
									new TextEncoder().encode(
										'data: ' +
											JSON.stringify({
												choices: [
													{
														delta: { content },
														...(done ? { finish_reason: 'stop' } : {})
													}
												]
											}) +
											'\n\n'
									)
								);
								if (done) controller.close();
							};
							init?.signal?.addEventListener(
								'abort',
								() => controller.error(init.signal?.reason),
								{ once: true }
							);
						}
					}),
					{ headers: { 'Content-Type': 'text/event-stream' } }
				)
		) as typeof fetch;
		const slowStreamHedge = vi.fn();
		const { client } = harness(fetchImpl, [route({ model: 'deepseek/deepseek-v4.1-flash' })], {
			requestTimeoutMs: 90_000
		});
		const pending = collect(
			client.stream({ ...input(), allowSlowStreamRecovery: true, slowStreamHedge })
		);
		await vi.advanceTimersByTimeAsync(0);
		send('<thi');
		send('nk>' + 'private'.repeat(100));
		for (let second = 0; second < 20; second++) {
			await vi.advanceTimersByTimeAsync(1000);
			send('private'.repeat(100));
		}
		expect(slowStreamHedge).not.toHaveBeenCalled();
		send('</think>Answer.', true);
		const events = await pending;
		expect(events.filter((event) => event.type === 'text')).toEqual([
			{ type: 'text', content: 'Answer.' }
		]);
		expect(events.some((event) => event.type === 'error')).toBe(false);
		expect(fetchImpl).toHaveBeenCalledOnce();
	});

	describe.each([true, false])('inline reasoning with explicit DONE=%s', (explicitDone) => {
		it.each([
			{
				name: 'split leading reasoning',
				chunks: [' \n<thi', 'nk>private</thi', 'nk> \n', ' Hi'],
				expected: 'Hi'
			},
			{
				name: 'mid-answer literal tags',
				chunks: ['Explain ', '<think>literal</think>', ' and <analysis>', ' more.'],
				expected: 'Explain <think>literal</think> and <analysis> more.'
			},
			{ name: 'partial prefix at end', chunks: ['<thi'], expected: '<thi' },
			{ name: 'unclosed leading reasoning', chunks: ['<think>private'], expected: '' }
		])('$name', async ({ chunks, expected }) => {
			const test = harness(
				vi.fn(async () =>
					sseResponse([
						...chunks.map((content) =>
							JSON.stringify({ choices: [{ delta: { content } }] })
						),
						JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
						...(explicitDone ? ['[DONE]'] : [])
					])
				) as unknown as typeof fetch
			);
			const events = await collect(test.client.stream(input()));
			expect(
				events
					.filter((event) => event.type === 'text')
					.map((event) => event.content)
					.join('')
			).toBe(expected);
			expect(events.some((event) => event.type === 'error')).toBe(false);
			expect(events.at(-1)?.type).toBe('done');
		});
	});

	it('drops private reasoning deltas, sends no tools, and accounts exact provider usage', async () => {
		const fetchImpl = vi.fn(async () =>
			sseResponse(
				[
					JSON.stringify({
						id: 'request-1',
						model: 'provider/resolved',
						provider: 'Resolved Provider',
						choices: [
							{
								delta: {
									reasoning: 'private chain',
									reasoning_content: 'private chain',
									reasoning_details: [
										{ type: 'reasoning.text', text: 'private' }
									],
									content: '<think>hidden</think>Visible answer'
								}
							}
						]
					}),
					JSON.stringify({
						usage: {
							prompt_tokens: 8,
							completion_tokens: 2,
							total_tokens: 10,
							prompt_tokens_details: {
								cached_tokens: 3,
								cache_write_tokens: 1
							},
							completion_tokens_details: { reasoning_tokens: 1 },
							is_byok: true,
							cost_details: {
								upstream_inference_cost: 0.0008,
								upstream_inference_prompt_cost: 0.00025,
								upstream_inference_completions_cost: 0.00055
							},
							cost: 0.001
						},
						choices: []
					}),
					JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
					'[DONE]'
				],
				{
					headers: {
						'x-openrouter-request-id': 'header-request',
						'x-openrouter-model': 'provider/header-model'
					}
				}
			)
		) as unknown as typeof fetch;
		const test = harness(fetchImpl);

		await expect(collect(test.client.stream(input()))).resolves.toEqual([
			{ type: 'text', content: 'Visible answer' },
			{
				type: 'done',
				finishedReason: 'stop',
				usage: { promptTokens: 8, completionTokens: 2, totalTokens: 10 }
			}
		]);
		expect(fetchImpl).toHaveBeenCalledOnce();
		const [url, request] = vi.mocked(fetchImpl).mock.calls[0]!;
		expect(url).toBe('https://openrouter.example/api/v1/chat/completions');
		const body = JSON.parse(String(request?.body)) as Record<string, unknown>;
		expect(body).toMatchObject({
			model: 'provider/primary',
			models: ['provider/fallback'],
			max_tokens: AGENTIC_CHAT_ACTING_MAX_TOKENS,
			messages: [
				{ role: 'system', content: 'System prompt' },
				{ role: 'user', content: 'Current request' },
				{ role: 'system', content: outputBudgetInstruction(12_000) }
			],
			tool_choice: 'none',
			stream: true,
			stream_options: { include_usage: true },
			reasoning: { exclude: true },
			provider: { allow_fallbacks: true, data_collection: 'deny', zdr: true },
			session_id: SESSION_ID,
			prompt_cache_key: SESSION_ID,
			usage: { include: true }
		});
		expect(body).not.toHaveProperty('tools');
		expect(test.observations).toEqual([
			expect.objectContaining({
				usageLogId: expect.stringMatching(/^[0-9a-f-]{36}$/),
				status: 'success',
				logicalProviderRound: 1,
				passRole: 'acting',
				attemptedRouteIds: ['openrouter'],
				routeId: 'openrouter',
				modelRequested: 'provider/primary',
				modelUsed: 'provider/resolved',
				provider: 'Resolved Provider',
				requestId: 'request-1',
				promptTokens: 8,
				completionTokens: 2,
				totalTokens: 10,
				reasoningTokens: 1,
				cachedPromptTokens: 3,
				cacheWriteTokens: 1,
				cacheStatus: '37.5% cache hit',
				estimated: false,
				providerCost: 0.001,
				providerInputCost: 0.00025,
				providerOutputCost: 0.00055,
				costSource: 'provider_reported',
				providerByok: true,
				providerUpstreamInferenceCost: 0.0008,
				error: null
			})
		]);
		expect(test.lifecycleObservations).toEqual([
			expect.objectContaining({
				phase: 'provider',
				eventType: 'provider_attempt_started',
				payload: {
					round: 'initial',
					logical_provider_round: 1,
					pass_role: 'acting',
					provider_attempt: 1,
					attempt_kind: 'primary',
					route_id: 'openrouter',
					model_requested: 'provider/primary',
					max_output_tokens: 12000,
					reasoning_effort: 'default',
					output_budget_recovery: false
				}
			}),
			expect.objectContaining({
				phase: 'provider',
				eventType: 'provider_attempt_ended',
				payload: expect.objectContaining({
					round: 'initial',
					logical_provider_round: 1,
					pass_role: 'acting',
					provider_attempt: 1,
					attempt_kind: 'primary',
					route_id: 'openrouter',
					status: 'success',
					finish_reason: 'stop',
					usage: {
						prompt_tokens: 8,
						completion_tokens: 2,
						total_tokens: 10,
						reasoning_tokens: 1,
						cached_prompt_tokens: 3,
						cache_write_tokens: 1
					}
				})
			})
		]);
		expect(JSON.stringify(test.lifecycleObservations)).not.toContain('Visible answer');
		expect(JSON.stringify(test.lifecycleObservations)).not.toContain('private');
	});

	it('falls back only before accepting a stream and accounts an estimated natural close', async () => {
		const fetchImpl = vi
			.fn()
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ error: { message: 'temporarily unavailable' } }), {
					status: 503,
					headers: { 'content-type': 'application/json' }
				})
			)
			.mockResolvedValueOnce(
				sseResponse(
					[
						JSON.stringify({ choices: [{ delta: { content: 'fallback answer' } }] }),
						JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })
					],
					{ includeFinalNewline: false }
				)
			) as unknown as typeof fetch;
		const test = harness(fetchImpl, [
			route({ id: 'primary' }),
			route({
				id: 'direct',
				kind: 'openai_compatible',
				baseUrl: 'https://direct.example/v1',
				model: 'direct/model',
				fallbackModels: []
			})
		]);

		await expect(collect(test.client.stream(input()))).resolves.toEqual([
			{ type: 'text', content: 'fallback answer' },
			{ type: 'done', finishedReason: 'stop', usage: undefined }
		]);
		expect(fetchImpl).toHaveBeenCalledTimes(2);
		expect(vi.mocked(fetchImpl).mock.calls.map(([url]) => url)).toEqual([
			'https://openrouter.example/api/v1/chat/completions',
			'https://direct.example/v1/chat/completions'
		]);
		const directBody = JSON.parse(String(vi.mocked(fetchImpl).mock.calls[1]?.[1]?.body));
		expect(directBody).toMatchObject({
			model: 'direct/model',
			tool_choice: 'none',
			stream: true,
			stream_options: { include_usage: true }
		});
		expect(directBody).not.toHaveProperty('provider');
		expect(directBody).not.toHaveProperty('reasoning');
		expect(test.observations[0]).toMatchObject({
			status: 'success',
			attemptedRouteIds: ['primary', 'direct'],
			routeId: 'direct',
			modelRequested: 'direct/model',
			estimated: true,
			completionTokens: 4,
			error: null
		});
		expect(
			test.lifecycleObservations.map(({ eventType, payload }) => ({
				eventType,
				routeId: payload.route_id,
				attemptKind: payload.attempt_kind,
				status: payload.status ?? null
			}))
		).toEqual([
			{
				eventType: 'provider_attempt_started',
				routeId: 'primary',
				attemptKind: 'primary',
				status: null
			},
			{
				eventType: 'provider_attempt_ended',
				routeId: 'primary',
				attemptKind: 'primary',
				status: 'failure'
			},
			{
				eventType: 'provider_attempt_started',
				routeId: 'direct',
				attemptKind: 'retry',
				status: null
			},
			{
				eventType: 'provider_attempt_ended',
				routeId: 'direct',
				attemptKind: 'retry',
				status: 'success'
			}
		]);
	});

	it('forwards deterministic multimodal current-turn content without rewriting signed URLs', async () => {
		const fetchImpl = vi.fn(async () =>
			sseResponse([
				JSON.stringify({ choices: [{ delta: { content: 'Seen.' } }] }),
				JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
				'[DONE]'
			])
		) as unknown as typeof fetch;
		const test = harness(fetchImpl);
		const signedUrl = 'https://storage.example/signed/image?token=ephemeral';
		await collect(
			test.client.stream({
				...input(),
				messages: [
					{ role: 'system', content: 'System prompt' },
					{
						role: 'user',
						content: [
							{ type: 'text', text: 'Inspect the current image.' },
							{
								type: 'image_url',
								image_url: { url: signedUrl, detail: 'auto' }
							}
						]
					}
				]
			})
		);
		const body = JSON.parse(String(vi.mocked(fetchImpl).mock.calls[0]?.[1]?.body));
		expect(body.messages.slice(0, 2)).toEqual([
			{ role: 'system', content: 'System prompt' },
			{
				role: 'user',
				content: [
					{ type: 'text', text: 'Inspect the current image.' },
					{
						type: 'image_url',
						image_url: { url: signedUrl, detail: 'auto' }
					}
				]
			}
		]);
	});

	it('passes through one streamed read-tool call with the exact artifact-scoped HTTP surface', async () => {
		const fetchImpl = vi.fn(async () =>
			sseResponse([
				JSON.stringify({
					choices: [
						{
							delta: {
								tool_calls: [
									{
										index: 0,
										id: 'provider-read-1',
										type: 'function',
										function: {
											name: 'get_project_overview',
											arguments: '{"query":"9takes"}'
										}
									}
								]
							}
						}
					]
				}),
				JSON.stringify({
					usage: { prompt_tokens: 9, completion_tokens: 2, total_tokens: 11 },
					choices: [{ delta: {}, finish_reason: 'tool_calls' }]
				}),
				'[DONE]'
			])
		) as unknown as typeof fetch;
		const test = harness(fetchImpl);
		const tools = [
			readToolDefinition('get_workspace_overview'),
			readToolDefinition('get_project_overview'),
			readToolDefinition('list_onto_tasks')
		];

		await expect(
			collect(
				test.client.stream({
					...input(),
					tools,
					toolChoice: 'auto'
				})
			)
		).resolves.toEqual([
			{
				type: 'tool_call',
				toolCall: [
					{
						index: 0,
						id: 'provider-read-1',
						type: 'function',
						function: {
							name: 'get_project_overview',
							arguments: '{"query":"9takes"}'
						}
					}
				]
			},
			{
				type: 'done',
				finishedReason: 'tool_calls',
				usage: { promptTokens: 9, completionTokens: 2, totalTokens: 11 }
			}
		]);
		const body = JSON.parse(String(vi.mocked(fetchImpl).mock.calls[0]?.[1]?.body));
		expect(body).toMatchObject({ tool_choice: 'auto', tools });
	});

	it('requires a semantic disposition tool call with the exact restricted surface', async () => {
		const fetchImpl = vi.fn(async () =>
			sseResponse([
				JSON.stringify({
					choices: [
						{
							delta: {
								tool_calls: [
									{
										index: 0,
										id: 'provider-disposition-1',
										type: 'function',
										function: {
											name: 'declare_read_only_turn',
											arguments:
												'{"reason":"The user requested analysis only."}'
										}
									}
								]
							}
						}
					]
				}),
				JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
				'[DONE]'
			])
		) as unknown as typeof fetch;
		const test = harness(fetchImpl);
		const tools = [
			readToolDefinition('declare_turn_contract'),
			readToolDefinition('declare_read_only_turn'),
			readToolDefinition('request_turn_clarification')
		];

		await expect(
			collect(
				test.client.stream({
					...input(),
					tools,
					toolChoice: 'required'
				})
			)
		).resolves.toEqual([
			{
				type: 'tool_call',
				toolCall: [
					{
						index: 0,
						id: 'provider-disposition-1',
						type: 'function',
						function: {
							name: 'declare_read_only_turn',
							arguments: '{"reason":"The user requested analysis only."}'
						}
					}
				]
			},
			{ type: 'done', finishedReason: 'tool_calls', usage: undefined }
		]);
		const body = JSON.parse(String(vi.mocked(fetchImpl).mock.calls[0]?.[1]?.body));
		expect(body).toMatchObject({ tool_choice: 'required', tools });
	});

	it('rejects a malformed artifact tool definition before opening the network', async () => {
		const fetchImpl = vi.fn() as unknown as typeof fetch;
		const test = harness(fetchImpl);
		const malformed = {
			type: 'function' as const,
			function: {
				name: 'get_project_overview',
				description: 'Read one project.',
				parameters: { additionalProperties: true }
			}
		};

		await expect(
			collect(
				test.client.stream({
					...input(),
					tools: [malformed],
					toolChoice: 'auto'
				})
			)
		).rejects.toThrow('read tool definition is invalid');
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it('accepts the full reviewed read and mutation provider surface', async () => {
		const fetchImpl = vi.fn(async () =>
			sseResponse([
				JSON.stringify({ choices: [{ delta: { content: 'Ready.' } }] }),
				JSON.stringify({
					choices: [{ delta: {}, finish_reason: 'stop' }],
					usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 }
				}),
				'[DONE]'
			])
		) as unknown as typeof fetch;
		const test = harness(fetchImpl);
		const tools = [
			...AGENTIC_CHAT_PRODUCTION_READ_TOOL_NAMES_V1,
			...AGENTIC_CHAT_MUTATION_SURFACE_AUDIT_V1.reviewedToolNames
		].map(readToolDefinition);

		await expect(
			collect(
				test.client.stream({
					...input(),
					tools,
					toolChoice: 'auto'
				})
			)
		).resolves.toEqual([
			{ type: 'text', content: 'Ready.' },
			{
				type: 'done',
				finishedReason: 'stop',
				usage: { promptTokens: 7, completionTokens: 2, totalTokens: 9 }
			}
		]);
		const body = JSON.parse(String(vi.mocked(fetchImpl).mock.calls[0]?.[1]?.body));
		expect(body).toMatchObject({ tool_choice: 'auto', tools });
	});

	it('rejects multiple streamed choices instead of silently ignoring one', async () => {
		const fetchImpl = vi.fn(async () =>
			sseResponse([
				JSON.stringify({
					choices: [{ delta: { content: 'first' } }, { delta: { content: 'second' } }]
				})
			])
		) as unknown as typeof fetch;
		const test = harness(fetchImpl);

		await expect(collect(test.client.stream(input()))).resolves.toEqual([
			{
				type: 'error',
				error: 'Agentic Chat provider returned more than one streamed choice',
				retryable: false
			}
		]);
		expect(test.observations[0]).toMatchObject({ status: 'failure', retryable: false });
	});

	it('rejects an HTTP 200 non-SSE body before acceptance and tries the next route', async () => {
		const fetchImpl = vi
			.fn()
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({ choices: [{ message: { content: 'not a stream' } }] }),
					{
						status: 200,
						headers: { 'content-type': 'text/event-stream+json' }
					}
				)
			)
			.mockResolvedValueOnce(
				sseResponse([
					JSON.stringify({ choices: [{ delta: { content: 'streamed fallback' } }] }),
					'[DONE]'
				])
			) as unknown as typeof fetch;
		const test = harness(fetchImpl, [
			route({ id: 'non-sse' }),
			route({ id: 'fallback', model: 'provider/fallback-route' })
		]);

		await expect(collect(test.client.stream(input()))).resolves.toEqual([
			{ type: 'text', content: 'streamed fallback' },
			{ type: 'done', finishedReason: 'stop', usage: undefined }
		]);
		expect(fetchImpl).toHaveBeenCalledTimes(2);
		expect(test.observations[0]).toMatchObject({
			status: 'success',
			attemptedRouteIds: ['non-sse', 'fallback'],
			routeId: 'fallback',
			modelRequested: 'provider/fallback-route'
		});
	});

	it('does not reinterpret a successful direct fallback as an OpenRouter model pin', async () => {
		const requests: Array<Record<string, unknown>> = [];
		const fetchImpl = vi.fn(async (_url: string | URL | Request, request?: RequestInit) => {
			requests.push(JSON.parse(String(request?.body)) as Record<string, unknown>);
			if (requests.length === 1) {
				return new Response(
					JSON.stringify({ error: { message: 'openrouter unavailable' } }),
					{
						status: 503,
						headers: { 'content-type': 'application/json' }
					}
				);
			}
			return sseResponse([
				JSON.stringify({
					model: requests.length === 2 ? 'direct/model' : 'provider/fallback',
					provider_slug:
						requests.length === 2 ? 'direct-provider' : 'openrouter-provider',
					choices: [
						{ delta: { content: requests.length === 2 ? 'Direct' : 'OpenRouter' } }
					]
				}),
				JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
				'[DONE]'
			]);
		}) as unknown as typeof fetch;
		const test = harness(fetchImpl, [
			route({ id: 'openrouter' }),
			route({
				id: 'direct',
				kind: 'openai_compatible',
				baseUrl: 'https://direct.example/v1',
				model: 'direct/model',
				fallbackModels: []
			})
		]);

		await expect(collect(test.client.stream(input()))).resolves.toEqual([
			{ type: 'text', content: 'Direct' },
			expect.objectContaining({ type: 'done' })
		]);
		await expect(
			collect(
				test.client.stream({
					...input(),
					streamRunId: 'stream-run-2',
					logicalProviderRound: 2
				})
			)
		).resolves.toEqual([
			{ type: 'text', content: 'OpenRouter' },
			expect.objectContaining({ type: 'done' })
		]);

		expect(requests[2]).toMatchObject({
			model: 'provider/fallback',
			models: ['provider/primary']
		});
		expect(requests[2]?.model).not.toBe('direct/model');
	});

	it('surfaces a retryable mid-stream error frame without reporting a successful done', async () => {
		const fetchImpl = vi.fn(async () =>
			sseResponse([
				JSON.stringify({ choices: [{ delta: { content: 'partial' } }] }),
				JSON.stringify({ error: { code: 429, message: 'rate limited' } })
			])
		) as unknown as typeof fetch;
		const test = harness(fetchImpl);

		await expect(collect(test.client.stream(input()))).resolves.toEqual([
			{ type: 'text', content: 'partial' },
			{ type: 'error', error: 'rate limited', retryable: true }
		]);
		expect(test.observations[0]).toMatchObject({
			status: 'failure',
			estimated: true,
			completionTokens: 2,
			retryable: true,
			error: 'rate limited'
		});
	});

	it('retries the configured provider pool instead of ignoring every member of it', async () => {
		// 2026-09-22 gate, case 5: a single-provider model timed out once, the retry
		// sent provider.ignore for that sole provider, and OpenRouter answered 404
		// "All providers have been ignored".
		const requests: Array<Record<string, unknown>> = [];
		const fetchImpl = vi.fn(async (_url: string | URL | Request, request?: RequestInit) => {
			requests.push(JSON.parse(String(request?.body)) as Record<string, unknown>);
			if (requests.length === 1) {
				return sseResponse([
					JSON.stringify({
						openrouter_metadata: {
							strategy: 'fallback',
							attempt: 1,
							attempts: [
								{ model: 'unbiased/pareto', provider: 'Unbiased', status: 408 }
							]
						},
						error: { code: 408, message: 'provider timed out' }
					})
				]);
			}
			return sseResponse([
				JSON.stringify({
					model: 'unbiased/pareto',
					provider: 'Unbiased',
					choices: [{ delta: { content: 'Recovered' }, finish_reason: 'stop' }]
				}),
				'[DONE]'
			]);
		}) as unknown as typeof fetch;
		const test = harness(fetchImpl, [
			route({
				model: 'unbiased/pareto',
				fallbackModels: [],
				providerRouting: { order: ['unbiased'], allow_fallbacks: true }
			})
		]);
		await expect(collect(test.client.stream(input()))).resolves.toEqual([
			{ type: 'error', error: 'provider timed out', retryable: true }
		]);
		await expect(
			collect(
				test.client.stream({
					...input(),
					streamRunId: 'stream-run-2',
					logicalProviderRound: 2
				})
			)
		).resolves.toEqual([
			{ type: 'text', content: 'Recovered' },
			{ type: 'done', finishedReason: 'stop', usage: undefined }
		]);
		expect(requests[1]?.provider).not.toMatchObject({ ignore: expect.anything() });
		expect(requests[1]?.provider).toMatchObject({ order: ['unbiased'] });
	});

	it('keeps failed model and provider health for later retries in the same turn', async () => {
		const requests: Array<Record<string, unknown>> = [];
		const fetchImpl = vi.fn(async (_url: string | URL | Request, request?: RequestInit) => {
			requests.push(JSON.parse(String(request?.body)) as Record<string, unknown>);
			if (requests.length === 1) {
				return sseResponse([
					JSON.stringify({
						openrouter_metadata: {
							strategy: 'fallback',
							attempt: 2,
							attempts: [
								{
									model: 'deepseek/deepseek-v4',
									provider: 'DigitalOcean',
									status: 408
								}
							]
						},
						error: { code: 408, message: 'provider timed out' }
					})
				]);
			}
			return sseResponse([
				JSON.stringify({
					model: 'google/gemini-2.5-flash',
					provider: 'google-vertex',
					choices: [{ delta: { content: 'Recovered' }, finish_reason: 'stop' }]
				}),
				'[DONE]'
			]);
		}) as unknown as typeof fetch;
		const test = harness(fetchImpl, [
			route({
				model: 'deepseek/deepseek-v4',
				fallbackModels: ['google/gemini-2.5-flash']
			})
		]);

		await expect(collect(test.client.stream(input()))).resolves.toEqual([
			{ type: 'error', error: 'provider timed out', retryable: true }
		]);
		await expect(
			collect(
				test.client.stream({
					...input(),
					streamRunId: 'stream-run-2',
					logicalProviderRound: 2
				})
			)
		).resolves.toEqual([
			{ type: 'text', content: 'Recovered' },
			{ type: 'done', finishedReason: 'stop', usage: undefined }
		]);
		await collect(
			test.client.stream({
				...input(),
				streamRunId: 'stream-run-3',
				logicalProviderRound: 3
			})
		);
		await collect(
			test.client.stream({
				...input(),
				turnRunId: '30000000-0000-4000-8000-000000000099',
				streamRunId: 'stream-run-other-turn',
				logicalProviderRound: 1
			})
		);

		expect(requests[1]).toMatchObject({
			model: 'google/gemini-2.5-flash',
			models: ['deepseek/deepseek-v4'],
			provider: { ignore: ['digitalocean'] }
		});
		expect(requests[2]).toMatchObject({
			model: 'google/gemini-2.5-flash',
			provider: { ignore: ['digitalocean'] }
		});
		expect(requests[3]).toMatchObject({
			model: 'deepseek/deepseek-v4',
			models: ['google/gemini-2.5-flash']
		});
		expect(requests[3]?.provider).not.toMatchObject({ ignore: expect.anything() });
		const firstHeaders = vi.mocked(fetchImpl).mock.calls[0]?.[1]?.headers as Record<
			string,
			string
		>;
		expect(firstHeaders['X-OpenRouter-Metadata']).toBe('enabled');
	});

	// With the pin a preference (fallbacks stay allowed), a 404 on a pinned
	// pass means no endpoint serves the model: permanent, and the pin goes.
	it.each([
		{ status: 503, retryable: true },
		{ status: 404, retryable: false }
	])(
		'releases a successful provider pin after HTTP $status (retryable: $retryable)',
		async ({ status, retryable }) => {
			const requests: Array<Record<string, unknown>> = [];
			const fetchImpl = vi.fn(async (_url: string | URL | Request, request?: RequestInit) => {
				requests.push(JSON.parse(String(request?.body)) as Record<string, unknown>);
				if (requests.length === 2) {
					return new Response(
						JSON.stringify({ error: { message: 'pinned route unavailable' } }),
						{
							status,
							headers: { 'content-type': 'application/json' }
						}
					);
				}
				return sseResponse([
					JSON.stringify({
						model:
							requests.length === 1
								? 'provider/resolved-fallback'
								: 'provider/primary',
						provider: requests.length === 1 ? 'Warm Provider' : 'Recovery Provider',
						provider_slug:
							requests.length === 1 ? 'warm-provider' : 'recovery-provider',
						choices: [
							{ delta: { content: requests.length === 1 ? 'First' : 'Recovered' } }
						]
					}),
					JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
					'[DONE]'
				]);
			}) as unknown as typeof fetch;
			const test = harness(fetchImpl, [
				route({
					model: 'provider/primary',
					fallbackModels: ['provider/resolved-fallback'],
					providerRouting: {
						order: ['default-provider', 'warm-provider'],
						allow_fallbacks: true
					}
				})
			]);

			await expect(collect(test.client.stream(input()))).resolves.toEqual([
				{ type: 'text', content: 'First' },
				expect.objectContaining({ type: 'done', finishedReason: 'stop' })
			]);
			await expect(
				collect(
					test.client.stream({
						...input(),
						streamRunId: 'stream-run-2',
						logicalProviderRound: 2
					})
				)
			).resolves.toEqual([
				{
					type: 'error',
					error: `Agentic Chat provider start failed (${status}): pinned route unavailable`,
					retryable
				}
			]);
			await expect(
				collect(
					test.client.stream({
						...input(),
						streamRunId: 'stream-run-3',
						logicalProviderRound: 3
					})
				)
			).resolves.toEqual([
				{ type: 'text', content: 'Recovered' },
				expect.objectContaining({ type: 'done', finishedReason: 'stop' })
			]);

			expect(requests[0]).toMatchObject({
				model: 'provider/primary',
				models: ['provider/resolved-fallback'],
				provider: { order: ['default-provider', 'warm-provider'], allow_fallbacks: true }
			});
			expect(requests[1]).toMatchObject({
				model: 'provider/resolved-fallback',
				provider: { order: ['warm-provider', 'default-provider'], allow_fallbacks: true }
			});
			expect(requests[1]).not.toHaveProperty('models');
			expect(requests[2]).toMatchObject({
				model: 'provider/primary',
				models: ['provider/resolved-fallback'],
				provider: { order: ['default-provider', 'warm-provider'], allow_fallbacks: true }
			});
			// The rejection named no endpoint and the request could have reached
			// any, so nothing is ignored on no evidence.
			expect(requests[2]?.provider).not.toHaveProperty('ignore');
		}
	);

	// 2026-09-03 battery: a pinned endpoint ignored tool_choice=none and named
	// neither the pinned model nor a normalizable provider slug, so the pin
	// survived and `order: [slug]` sent the bounded retry straight back to the
	// same endpoint.
	it('releases the route pin when a pinned endpoint ignores tool_choice=none', async () => {
		const requests: Array<Record<string, unknown>> = [];
		const fetchImpl = vi.fn(async (_url: string | URL | Request, request?: RequestInit) => {
			requests.push(JSON.parse(String(request?.body)) as Record<string, unknown>);
			if (requests.length === 2) {
				return sseResponse([
					JSON.stringify({
						model: 'provider/other-resolved',
						provider: 'Warm Provider Display Name',
						choices: [
							{
								delta: {
									tool_calls: [
										{
											index: 0,
											id: 'disabled-tool-1',
											type: 'function',
											function: { name: 'update_onto_task', arguments: '{}' }
										}
									]
								}
							}
						]
					}),
					JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
					'[DONE]'
				]);
			}
			return sseResponse([
				JSON.stringify({
					model: 'provider/resolved-fallback',
					provider: 'Warm Provider Display Name',
					provider_slug: 'warm-provider',
					choices: [{ delta: { content: requests.length === 1 ? 'First' : 'Recovered' } }]
				}),
				JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
				'[DONE]'
			]);
		}) as unknown as typeof fetch;
		const test = harness(fetchImpl, [
			route({
				model: 'provider/primary',
				fallbackModels: ['provider/resolved-fallback'],
				providerRouting: { allow_fallbacks: true }
			})
		]);

		await expect(collect(test.client.stream(input()))).resolves.toEqual([
			{ type: 'text', content: 'First' },
			expect.objectContaining({ type: 'done', finishedReason: 'stop' })
		]);
		expect(requests[0]?.provider).not.toMatchObject({ order: expect.anything() });

		const violation = await collect(
			test.client.stream({ ...input(), streamRunId: 'stream-run-2', logicalProviderRound: 2 })
		);
		expect(violation.at(-1)).toMatchObject({ type: 'done', finishedReason: 'tool_calls' });
		expect(requests[1]).toMatchObject({
			model: 'provider/resolved-fallback',
			provider: { order: ['warm-provider'], allow_fallbacks: true }
		});

		await expect(
			collect(
				test.client.stream({
					...input(),
					streamRunId: 'stream-run-3',
					logicalProviderRound: 3
				})
			)
		).resolves.toEqual([
			{ type: 'text', content: 'Recovered' },
			expect.objectContaining({ type: 'done', finishedReason: 'stop' })
		]);
		// The pin is gone and the endpoint that ignored tool_choice=none is
		// ignored, so the retry can land somewhere else.
		expect(requests[2]?.provider).toMatchObject({
			ignore: ['warm-provider'],
			allow_fallbacks: true
		});
		expect(requests[2]?.provider).not.toMatchObject({ order: expect.anything() });
		expect(requests[2]).toHaveProperty('models');
	});

	it('does not retry an unpinned missing model or endpoint', async () => {
		const fetchImpl = vi.fn(
			async () =>
				new Response(
					JSON.stringify({ error: { message: 'No endpoints found for missing/model.' } }),
					{ status: 404, headers: { 'content-type': 'application/json' } }
				)
		) as unknown as typeof fetch;
		const test = harness(fetchImpl);

		await expect(collect(test.client.stream(input()))).resolves.toEqual([
			{
				type: 'error',
				error: 'Agentic Chat provider start failed (404): No endpoints found for missing/model.',
				retryable: false
			}
		]);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it.each([404, 429])(
		'does not fabricate spend for an HTTP %i before stream acceptance',
		async (status) => {
			const test = harness(
				vi.fn(
					async () =>
						new Response(
							JSON.stringify({ error: { message: 'Endpoint unavailable' } }),
							{ status, headers: { 'content-type': 'application/json' } }
						)
				) as unknown as typeof fetch,
				[route({ model: 'openai/gpt-6-luna', fallbackModels: [] })]
			);
			await collect(test.client.stream(input()));
			expect(test.observations).toHaveLength(1);
			expect(test.observations[0]).toMatchObject({
				status: 'failure',
				promptTokens: 0,
				completionTokens: 0,
				totalTokens: 0,
				providerCost: null,
				providerInputCost: 0,
				providerOutputCost: 0,
				costSource: 'unknown',
				estimated: true
			});
		}
	);

	it('still estimates an accepted stream when its usage receipt is missing', async () => {
		const test = harness(
			vi.fn(async () =>
				sseResponse([
					JSON.stringify({
						choices: [{ delta: { content: 'A partial answer' }, finish_reason: null }]
					})
				])
			) as unknown as typeof fetch,
			[route({ model: 'openai/gpt-6-luna', fallbackModels: [] })]
		);
		await collect(test.client.stream(input()));
		expect(test.observations[0]).toMatchObject({
			estimated: true,
			costSource: 'catalog_estimate'
		});
		expect(test.observations[0]?.promptTokens).toBeGreaterThan(0);
		expect(test.observations[0]?.providerInputCost).toBeGreaterThan(0);
		expect(test.observations[0]?.providerOutputCost).toBeGreaterThan(0);
	});

	it.each([
		{ finishReason: 'tool_calls', streamCall: false },
		{ finishReason: 'function_call', streamCall: false },
		{ finishReason: 'stop', streamCall: true }
	])(
		'releases the provider pin for a disabled-tool response: %j',
		async ({ finishReason, streamCall }) => {
			const requests: Record<string, unknown>[] = [];
			const fetchImpl = vi.fn(async (_url: string | URL | Request, request?: RequestInit) => {
				requests.push(JSON.parse(String(request?.body)) as Record<string, unknown>);
				const violation = requests.length === 2;
				const delta =
					violation && streamCall
						? {
								tool_calls: [
									{
										index: 0,
										id: 'disabled-call',
										type: 'function',
										function: {
											name: 'update_onto_document',
											arguments: '{"content":"do-not-retain"}'
										}
									}
								]
							}
						: { content: 'Answer.' };
				return sseResponse([
					JSON.stringify({
						model: requests.length < 3 ? 'provider/primary' : 'provider/fallback',
						provider: requests.length < 3 ? 'Alibaba' : 'DeepInfra',
						choices: [{ delta }]
					}),
					JSON.stringify({
						choices: [{ delta: {}, finish_reason: violation ? finishReason : 'stop' }],
						usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 }
					}),
					'[DONE]'
				]);
			}) as unknown as typeof fetch;
			const test = harness(fetchImpl);
			await collect(test.client.stream(input()));
			await collect(test.client.stream({ ...input(), logicalProviderRound: 2 }));
			await collect(test.client.stream({ ...input(), logicalProviderRound: 3 }));
			expect(requests).toHaveLength(3);
			expect(requests[1]).toMatchObject({
				model: 'provider/primary',
				provider: { order: ['alibaba'], allow_fallbacks: true }
			});
			expect(requests[2]).toMatchObject({
				model: 'provider/fallback',
				provider: { ignore: ['alibaba'] },
				tool_choice: 'none'
			});
			expect(requests[2]).not.toHaveProperty('tools');
			const ended = test.lifecycleObservations.filter(
				(o) => o.eventType === 'provider_attempt_ended'
			);
			expect(ended[1]?.payload).toMatchObject({
				status: 'failure',
				error_class: 'provider_tool_call_disabled',
				usage: { completion_tokens: 5 }
			});
			expect(test.observations[1]).toMatchObject({ status: 'failure', completionTokens: 5 });
			expect(JSON.stringify(ended)).not.toContain('do-not-retain');
		}
	);

	it('applies semantic rejection to the actual completed route, without penalizing a newer response', async () => {
		const requests: Record<string, unknown>[] = [];
		const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
			requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
			const fallback = requests.length === 2;
			return sseResponse([
				JSON.stringify({
					model: fallback ? 'provider/fallback' : 'provider/primary',
					provider: fallback ? 'DeepInfra' : 'Alibaba',
					choices: [{ delta: { content: 'Completed response.' }, finish_reason: 'stop' }]
				}),
				'[DONE]'
			]);
		}) as unknown as typeof fetch;
		const test = harness(fetchImpl);
		await collect(test.client.stream(input()));
		const repair = { ...input(), logicalProviderRound: 2, passRole: 'repair' as const };
		await collect(test.client.stream({ ...repair, providerAttempt: 2 }));
		test.client.rejectRepeatedInvalidToolResponse(repair);
		test.client.rejectRepeatedInvalidToolResponse(repair);
		await collect(test.client.stream({ ...input(), logicalProviderRound: 3 }));
		test.client.rejectRepeatedInvalidToolResponse(repair);
		await collect(test.client.stream({ ...input(), logicalProviderRound: 4 }));
		expect(requests).toHaveLength(4);
		for (const request of requests.slice(2)) {
			expect(request).toMatchObject({
				model: 'provider/primary',
				provider: {
					order: ['alibaba'],
					allow_fallbacks: true,
					ignore: ['deepinfra']
				}
			});
		}
		// Semantic feedback does not rewrite transport receipts or generate a new request.
		expect(test.observations).toHaveLength(4);
		expect(test.observations.every((observation) => observation.status === 'success')).toBe(
			true
		);
	});

	it.each([
		{ logicalProviderRound: 1 },
		{ executionGeneration: 1 },
		{ streamRunId: 'other-stream' },
		{ processingToken: 'other-claim' },
		{ passRole: 'contract_review' as const },
		{ providerRound: 'synthesis' as const },
		{ turnRunId: 'other-turn' },
		{ signal: AbortSignal.abort() }
	])('ignores semantic rejection outside its completed response scope: %j', async (stale) => {
		const requests: Record<string, unknown>[] = [];
		const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
			requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
			return sseResponse([
				JSON.stringify({
					model: 'provider/primary',
					provider: 'DeepInfra',
					choices: [{ delta: { content: 'Completed response.' }, finish_reason: 'stop' }]
				}),
				'[DONE]'
			]);
		}) as unknown as typeof fetch;
		const test = harness(fetchImpl);
		const current = { ...input(), logicalProviderRound: 2 };
		await collect(test.client.stream(current));
		test.client.rejectRepeatedInvalidToolResponse({ ...current, ...stale });
		await collect(test.client.stream({ ...input(), logicalProviderRound: 3 }));
		expect(requests[1]).toMatchObject({
			model: 'provider/primary',
			provider: {
				order: ['deepinfra'],
				allow_fallbacks: true
			}
		});
		expect(requests[1]?.provider).not.toHaveProperty('ignore');
	});

	it('handles split CRLF frames and completes safely without an explicit DONE marker', async () => {
		const fetchImpl = vi.fn(async () =>
			splitSseResponse([
				'data: {"choices":[{"delta":{"content":"split',
				' answer"}}]}\r\n\r\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}'
			])
		) as unknown as typeof fetch;
		const test = harness(fetchImpl);

		await expect(collect(test.client.stream(input()))).resolves.toEqual([
			{ type: 'text', content: 'split answer' },
			{ type: 'done', finishedReason: 'stop', usage: undefined }
		]);
	});

	it('treats finish_reason=error and malformed usage as failed protocol outcomes', async () => {
		const errorFinish = harness(
			vi.fn(async () =>
				sseResponse([
					JSON.stringify({ choices: [{ delta: {}, finish_reason: 'error' }] }),
					'[DONE]'
				])
			) as unknown as typeof fetch
		);
		await expect(collect(errorFinish.client.stream(input()))).resolves.toEqual([
			{
				type: 'error',
				error: 'Agentic Chat provider stream ended with finish_reason=error',
				retryable: false
			}
		]);
		expect(errorFinish.observations[0]).toMatchObject({ status: 'failure' });

		const malformedUsage = harness(
			vi.fn(async () =>
				sseResponse([
					JSON.stringify({
						usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 99 },
						choices: [{ delta: {}, finish_reason: 'stop' }]
					}),
					'[DONE]'
				])
			) as unknown as typeof fetch
		);
		await expect(collect(malformedUsage.client.stream(input()))).resolves.toEqual([
			{
				type: 'error',
				error: 'Agentic Chat provider usage payload is malformed',
				retryable: false
			}
		]);
		expect(malformedUsage.observations[0]).toMatchObject({
			status: 'failure',
			estimated: true
		});
	});

	it('propagates external abort and records aborted estimated usage', async () => {
		const controller = new AbortController();
		const fetchImpl = vi.fn(
			(_url: string | URL | Request, request?: RequestInit) =>
				new Promise<Response>((_resolve, reject) => {
					request?.signal?.addEventListener(
						'abort',
						() => reject(request.signal?.reason ?? new Error('aborted')),
						{ once: true }
					);
				})
		) as unknown as typeof fetch;
		const test = harness(fetchImpl);
		const aborted = new Error('user cancelled');
		const collecting = collect(test.client.stream(input(controller.signal)));
		await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());

		controller.abort(aborted);
		await expect(collecting).rejects.toBe(aborted);
		expect(test.observations[0]).toMatchObject({
			status: 'aborted',
			attemptedRouteIds: ['openrouter'],
			estimated: true,
			retryable: false,
			error: 'user cancelled'
		});
	});

	it('classifies the bounded request timeout as retryable provider pressure', async () => {
		vi.useFakeTimers();
		const fetchImpl = vi.fn(
			(_url: string | URL | Request, request?: RequestInit) =>
				new Promise<Response>((_resolve, reject) => {
					request?.signal?.addEventListener(
						'abort',
						() => reject(request.signal?.reason ?? new Error('timed out')),
						{ once: true }
					);
				})
		) as unknown as typeof fetch;
		const observations: AgenticChatProviderUsageObservationV1[] = [];
		const client = new AgenticChatOpenRouterClient(
			{
				usage: {
					observe: (observation) => {
						observations.push(observation);
					}
				}
			},
			{
				routes: [route()],
				httpReferer: 'https://build-os.com',
				appName: 'BuildOS',
				fetchImpl,
				requestTimeoutMs: 1_000
			}
		);
		const collecting = collect(client.stream(input()));
		await vi.advanceTimersByTimeAsync(1_000);

		await expect(collecting).resolves.toEqual([
			{
				type: 'error',
				error: 'Agentic Chat provider request timed out after 1000ms',
				retryable: true
			}
		]);
		expect(observations[0]).toMatchObject({
			status: 'failure',
			routeId: 'openrouter',
			modelRequested: 'provider/primary',
			retryable: true,
			estimated: true
		});
	});

	it('bounds a header stall separately and cancels a late response from a fetch that ignores abort', async () => {
		vi.useFakeTimers();
		let resolveResponse!: (response: Response) => void;
		const cancel = vi.fn();
		const fetchImpl = vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					resolveResponse = resolve;
				})
		) as unknown as typeof fetch;
		const observe = vi.fn();
		const client = new AgenticChatOpenRouterClient(
			{ usage: { observe } },
			{
				routes: [route()],
				httpReferer: 'https://build-os.com',
				appName: 'BuildOS',
				fetchImpl,
				requestTimeoutMs: 90_000
			}
		);
		const collecting = collect(client.stream(input()));
		await vi.advanceTimersByTimeAsync(4_999);
		expect(observe).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await expect(collecting).resolves.toEqual([
			{
				type: 'error',
				error: 'Agentic Chat provider request timed out after 5000ms',
				retryable: true
			}
		]);
		expect(observe).toHaveBeenCalledTimes(1);
		resolveResponse(
			new Response(new ReadableStream({ cancel }), {
				headers: { 'content-type': 'text/event-stream' }
			})
		);
		await vi.advanceTimersByTimeAsync(0);
		expect(cancel).toHaveBeenCalledTimes(1);
	});

	it('allows an opened response to generate beyond the header limit without restarting its total deadline', async () => {
		vi.useFakeTimers();
		let output!: ReadableStreamDefaultController<Uint8Array>;
		const fetchImpl = vi.fn(
			async () =>
				new Response(
					new ReadableStream<Uint8Array>({
						start(controller) {
							output = controller;
						}
					}),
					{ headers: { 'content-type': 'text/event-stream' } }
				)
		) as unknown as typeof fetch;
		const client = new AgenticChatOpenRouterClient(
			{ usage: { observe: vi.fn() } },
			{
				routes: [route()],
				httpReferer: 'https://build-os.com',
				appName: 'BuildOS',
				fetchImpl,
				requestTimeoutMs: 30_000,
				responseHeadersTimeoutMs: 1_000
			}
		);
		const collecting = collect(client.stream(input()));
		await vi.advanceTimersByTimeAsync(2_000);
		output.enqueue(
			new TextEncoder().encode(
				'data: {"choices":[{"delta":{"content":"Answer"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
			)
		);
		output.close();
		const events = await collecting;
		expect(events).toContainEqual({ type: 'text', content: 'Answer' });
		expect(events.some((event) => event.type === 'error')).toBe(false);
	});

	it('applies the request timeout after headers while the SSE body is stalled', async () => {
		vi.useFakeTimers();
		const fetchImpl = vi.fn(
			async () =>
				new Response(new ReadableStream<Uint8Array>({ start: () => undefined }), {
					status: 200,
					headers: { 'content-type': 'text/event-stream' }
				})
		) as unknown as typeof fetch;
		const observations: AgenticChatProviderUsageObservationV1[] = [];
		const lifecycleObservations: AgenticChatExecutionObservationInputV1[] = [];
		const client = new AgenticChatOpenRouterClient(
			{
				usage: {
					observe: (observation) => {
						observations.push(observation);
					}
				},
				executionObservations: {
					observe: async (observation) => {
						lifecycleObservations.push(observation);
					}
				}
			},
			{
				routes: [route()],
				httpReferer: 'https://build-os.com',
				appName: 'BuildOS',
				fetchImpl,
				requestTimeoutMs: 1_000
			}
		);
		const collecting = collect(client.stream(input()));
		await vi.advanceTimersByTimeAsync(1_000);

		await expect(collecting).resolves.toEqual([
			{
				type: 'error',
				error: 'Agentic Chat provider request timed out after 1000ms',
				retryable: true
			}
		]);
		expect(observations[0]).toMatchObject({
			status: 'failure',
			retryable: true,
			estimated: true
		});
		const providerTiming = lifecycleObservations[1]?.payload.provider_timing as
			| Record<string, unknown>
			| undefined;
		expect(providerTiming).toMatchObject({
			network_started_at_ms: expect.any(Number),
			deadline_at_ms: expect.any(Number),
			response_opened_at_ms: expect.any(Number),
			timeout_fired_at_ms: expect.any(Number),
			timeout_overshoot_ms: 0,
			post_timeout_cleanup_ms: 0,
			network_boundary_ms: 1_000
		});
		expect(providerTiming?.deadline_at_ms).toBe(
			Number(providerTiming?.network_started_at_ms) + 1_000
		);
		expect(providerTiming?.timeout_fired_at_ms).toBe(providerTiming?.deadline_at_ms);
	});

	it('does not leak a rejected body read when timeout aborts the provider stream', async () => {
		vi.useFakeTimers();
		const fetchImpl = vi.fn(
			async (_url: string | URL | Request, request?: RequestInit) =>
				new Response(
					new ReadableStream<Uint8Array>({
						start(controller) {
							request?.signal?.addEventListener(
								'abort',
								() =>
									controller.error(
										request.signal?.reason ?? new Error('timed out')
									),
								{ once: true }
							);
						}
					}),
					{ status: 200, headers: { 'content-type': 'text/event-stream' } }
				)
		) as unknown as typeof fetch;
		const client = new AgenticChatOpenRouterClient(
			{ usage: { observe: vi.fn() } },
			{
				routes: [route()],
				httpReferer: 'https://build-os.com',
				appName: 'BuildOS',
				fetchImpl,
				requestTimeoutMs: 1_000
			}
		);
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => unhandled.push(reason);
		process.on('unhandledRejection', onUnhandled);

		try {
			const collecting = collect(client.stream(input()));
			await vi.advanceTimersByTimeAsync(1_000);

			await expect(collecting).resolves.toEqual([
				{
					type: 'error',
					error: 'Agentic Chat provider request timed out after 1000ms',
					retryable: true
				}
			]);
			await Promise.resolve();
			expect(unhandled).toEqual([]);
		} finally {
			process.off('unhandledRejection', onUnhandled);
		}
	});

	it('does not start an unhandled body read after timeout while an SSE event is yielded', async () => {
		vi.useFakeTimers();
		const encoder = new TextEncoder();
		const fetchImpl = vi.fn(
			async (_url: string | URL | Request, request?: RequestInit) =>
				new Response(
					new ReadableStream<Uint8Array>({
						start(controller) {
							controller.enqueue(
								encoder.encode(
									'data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n'
								)
							);
							request?.signal?.addEventListener(
								'abort',
								() =>
									controller.error(
										request.signal?.reason ?? new Error('timed out')
									),
								{ once: true }
							);
						}
					}),
					{ status: 200, headers: { 'content-type': 'text/event-stream' } }
				)
		) as unknown as typeof fetch;
		const client = new AgenticChatOpenRouterClient(
			{ usage: { observe: vi.fn() } },
			{
				routes: [route()],
				httpReferer: 'https://build-os.com',
				appName: 'BuildOS',
				fetchImpl,
				requestTimeoutMs: 1_000
			}
		);
		const iterator = client.stream(input())[Symbol.asyncIterator]();
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => unhandled.push(reason);
		process.on('unhandledRejection', onUnhandled);

		try {
			await expect(iterator.next()).resolves.toEqual({
				done: false,
				value: { type: 'text', content: 'Partial' }
			});
			await vi.advanceTimersByTimeAsync(1_000);
			await expect(iterator.next()).resolves.toEqual({
				done: false,
				value: {
					type: 'error',
					error: 'Agentic Chat provider request timed out after 1000ms',
					retryable: true
				}
			});
			await expect(iterator.next()).resolves.toEqual({ done: true, value: undefined });
			await vi.advanceTimersByTimeAsync(0);
			expect(unhandled).toEqual([]);
		} finally {
			process.off('unhandledRejection', onUnhandled);
		}
	});

	it('does not drain buffered SSE events after timeout while an event is yielded', async () => {
		vi.useFakeTimers();
		const encoder = new TextEncoder();
		const fetchImpl = vi.fn(
			async (_url: string | URL | Request, request?: RequestInit) =>
				new Response(
					new ReadableStream<Uint8Array>({
						start(controller) {
							controller.enqueue(
								encoder.encode(
									'data: {"choices":[{"delta":{"content":"First"}}]}\n\n' +
										'data: {"choices":[{"delta":{"content":"Second"}}]}\n\n'
								)
							);
							request?.signal?.addEventListener(
								'abort',
								() =>
									controller.error(
										request.signal?.reason ?? new Error('timed out')
									),
								{ once: true }
							);
						}
					}),
					{ status: 200, headers: { 'content-type': 'text/event-stream' } }
				)
		) as unknown as typeof fetch;
		const client = new AgenticChatOpenRouterClient(
			{ usage: { observe: vi.fn() } },
			{
				routes: [route()],
				httpReferer: 'https://build-os.com',
				appName: 'BuildOS',
				fetchImpl,
				requestTimeoutMs: 1_000
			}
		);
		const iterator = client.stream(input())[Symbol.asyncIterator]();

		await expect(iterator.next()).resolves.toEqual({
			done: false,
			value: { type: 'text', content: 'First' }
		});
		await vi.advanceTimersByTimeAsync(1_000);
		await expect(iterator.next()).resolves.toEqual({
			done: false,
			value: {
				type: 'error',
				error: 'Agentic Chat provider request timed out after 1000ms',
				retryable: true
			}
		});
		await expect(iterator.next()).resolves.toEqual({ done: true, value: undefined });
	});

	it('bounds route configuration and the SSE buffer before any provider use', async () => {
		expect(
			() =>
				new AgenticChatOpenRouterClient(
					{ usage: { observe: vi.fn() } },
					{
						routes: [route({ baseUrl: 'http://insecure.example/v1' })],
						httpReferer: 'https://build-os.com',
						appName: 'BuildOS'
					}
				)
		).toThrow('clean HTTPS base URL');
		expect(
			() =>
				new AgenticChatOpenRouterClient(
					{ usage: { observe: vi.fn() } },
					{
						routes: [route({ providerRouting: { data_collection: 'allow' } })],
						httpReferer: 'https://build-os.com',
						appName: 'BuildOS'
					}
				)
		).toThrow('cannot allow data collection');
		expect(
			() =>
				new AgenticChatOpenRouterClient(
					{ usage: { observe: vi.fn() } },
					{
						routes: [route({ providerRouting: { zdr: false } })],
						httpReferer: 'https://build-os.com',
						appName: 'BuildOS'
					}
				)
		).toThrow('cannot opt out of zero data retention');
		expect(
			() =>
				new AgenticChatOpenRouterClient(
					{ usage: { observe: vi.fn() } },
					{
						routes: [
							route({
								kind: 'openai_compatible',
								fallbackModels: ['ignored/model']
							})
						],
						httpReferer: 'https://build-os.com',
						appName: 'BuildOS'
					}
				)
		).toThrow('cannot declare fallback models');
		expect(
			() =>
				new AgenticChatOpenRouterClient(
					{ usage: { observe: vi.fn() } },
					{
						routes: [route({ headers: { Accept: 'application/json' } })],
						httpReferer: 'https://build-os.com',
						appName: 'BuildOS'
					}
				)
		).toThrow('cannot override protected headers');

		const routedFetch = vi.fn(async () => sseResponse(['[DONE]'])) as unknown as typeof fetch;
		const routed = harness(routedFetch, [route({ providerRouting: { sort: 'latency' } })]);
		await expect(collect(routed.client.stream(input()))).resolves.toEqual([
			{ type: 'done', finishedReason: 'stop', usage: undefined }
		]);
		const routedBody = JSON.parse(String(vi.mocked(routedFetch).mock.calls[0]?.[1]?.body));
		expect(routedBody.provider).toEqual({
			allow_fallbacks: true,
			data_collection: 'deny',
			zdr: true,
			sort: 'latency'
		});

		const fetchImpl = vi.fn(
			async () =>
				new Response(`data: ${'x'.repeat(2_000)}`, {
					status: 200,
					headers: { 'content-type': 'text/event-stream' }
				})
		) as unknown as typeof fetch;
		const test = new AgenticChatOpenRouterClient(
			{ usage: { observe: vi.fn() } },
			{
				routes: [route()],
				httpReferer: 'https://build-os.com',
				appName: 'BuildOS',
				fetchImpl,
				maxSseBufferBytes: 1_024
			}
		);
		await expect(collect(test.stream(input()))).resolves.toEqual([
			{
				type: 'error',
				error: 'Agentic Chat provider SSE buffer exceeded its bound',
				retryable: false
			}
		]);
	});

	it('does not let usage-observer failure change the provider result', async () => {
		const onUsageError = vi.fn();
		const client = new AgenticChatOpenRouterClient(
			{
				usage: {
					observe: vi.fn(async () => {
						throw new Error('usage database offline');
					})
				},
				onUsageError
			},
			{
				routes: [route()],
				httpReferer: 'https://build-os.com',
				appName: 'BuildOS',
				fetchImpl: vi.fn(async () => sseResponse(['[DONE]'])) as unknown as typeof fetch
			}
		);

		await expect(collect(client.stream(input()))).resolves.toEqual([
			{ type: 'done', finishedReason: 'stop', usage: undefined }
		]);
		expect(onUsageError).toHaveBeenCalledOnce();
	});

	it('releases the provider result while usage is pending, then joins usage at the turn fence', async () => {
		let releaseUsage!: () => void;
		const usageSettled = new Promise<void>((resolve) => {
			releaseUsage = resolve;
		});
		const pendingEffects = new AgenticChatPendingEffectsRegistry();
		const observe = vi.fn(() => usageSettled);
		const client = new AgenticChatOpenRouterClient(
			{ usage: { observe }, pendingEffects },
			{
				routes: [route()],
				httpReferer: 'https://build-os.com',
				appName: 'BuildOS',
				fetchImpl: vi.fn(async () => sseResponse(['[DONE]'])) as unknown as typeof fetch
			}
		);
		await expect(collect(client.stream(input()))).resolves.toEqual([
			{ type: 'done', finishedReason: 'stop', usage: undefined }
		]);
		expect(observe).toHaveBeenCalledOnce();
		expect(pendingEffects.size(TURN_RUN_ID)).toBe(1);
		let drained = false;
		const drain = pendingEffects.drain(TURN_RUN_ID, 1_000).then((value) => {
			drained = true;
			return value;
		});
		await Promise.resolve();
		expect(drained).toBe(false);
		releaseUsage();
		await expect(drain).resolves.toBe(true);
	});

	it('keeps usage persistence alive after turn cancellation, with its own bounded deadline', async () => {
		vi.useFakeTimers();
		const pendingEffects = new AgenticChatPendingEffectsRegistry();
		const onUsageError = vi.fn();
		const onPersistenceTrace = vi.fn();
		let writeSignal: AbortSignal | undefined;
		const observe = vi.fn((_observation, signal?: AbortSignal) => {
			writeSignal = signal;
			return new Promise<void>(() => undefined); // also tests a client that ignores abort
		});
		const client = new AgenticChatOpenRouterClient(
			{ usage: { observe }, pendingEffects, onUsageError, onPersistenceTrace },
			{
				routes: [route()],
				httpReferer: 'https://build-os.com',
				appName: 'BuildOS',
				fetchImpl: vi.fn(async () => sseResponse(['[DONE]'])) as unknown as typeof fetch
			}
		);
		const turn = new AbortController();
		await collect(client.stream(input(turn.signal)));
		turn.abort();
		expect(writeSignal?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(4_999);
		expect(pendingEffects.size(TURN_RUN_ID)).toBe(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(writeSignal?.aborted).toBe(true);
		await expect(pendingEffects.drain(TURN_RUN_ID, 1_000)).resolves.toBe(true);
		expect(onUsageError).toHaveBeenCalledOnce();
		expect(onPersistenceTrace.mock.calls.map(([trace]) => trace.outcome)).toEqual([
			'started',
			'timed_out'
		]);
		expect(onPersistenceTrace.mock.calls[1]?.[0]).toMatchObject({
			durationMs: expect.any(Number),
			executionGeneration: 2
		});
	});

	it.each(['mutation_review', 'acting'] as const)(
		'persists routing metadata only on %s usage without sending it to the model',
		async (passRole) => {
			const fetchImpl = vi.fn(async () =>
				sseResponse([
					JSON.stringify({
						choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }]
					}),
					'[DONE]'
				])
			);
			const test = harness(fetchImpl);
			const writeRoute = {
				reason: 'mixed_tool_batch' as const,
				tools: ['create_onto_task'],
				count: 1
			};
			await collect(test.client.stream({ ...input(), passRole, writeRoute }));
			const logger = { logUsageToDatabase: vi.fn(async () => undefined) };
			await new AgenticChatLlmUsageObserver(logger).observe(test.observations[0]!);
			const logged = logger.logUsageToDatabase.mock.calls[0] as unknown as [
				{ metadata: Record<string, unknown> }
			];
			if (passRole === 'mutation_review') {
				expect(logged[0].metadata).toMatchObject({
					writeRouteReason: 'mixed_tool_batch',
					writeRouteTools: ['create_onto_task'],
					writeRouteCount: 1
				});
			} else {
				expect(logged[0].metadata).not.toHaveProperty('writeRouteReason');
			}
			const wire = JSON.parse(
				(fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string
			);
			expect(wire).not.toHaveProperty('writeRoute');
		}
	);

	it.each(['repair', 'acting'] as const)(
		'records why a repair pass ran only on %s usage without sending it to the model',
		async (passRole) => {
			const fetchImpl = vi.fn(async () =>
				sseResponse([
					JSON.stringify({
						choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }]
					}),
					'[DONE]'
				])
			);
			const test = harness(fetchImpl);
			// A later acting pass is built from the repair request and still carries the tag.
			const repairReason = {
				kind: 'tool_not_on_surface' as const,
				tools: ['update_onto_task']
			};
			await collect(test.client.stream({ ...input(), passRole, repairReason }));
			const logger = { logUsageToDatabase: vi.fn(async () => undefined) };
			await new AgenticChatLlmUsageObserver(logger).observe(test.observations[0]!);
			const logged = logger.logUsageToDatabase.mock.calls[0] as unknown as [
				{ metadata: Record<string, unknown> }
			];
			if (passRole === 'repair') {
				expect(logged[0].metadata).toMatchObject({
					repairReason: 'tool_not_on_surface',
					repairTools: ['update_onto_task']
				});
			} else {
				expect(logged[0].metadata).not.toHaveProperty('repairReason');
				expect(logged[0].metadata).not.toHaveProperty('repairTools');
			}
			const wire = JSON.parse(
				(fetchImpl.mock.calls[0] as unknown as [string, { body: string }])[1].body
			);
			expect(wire).not.toHaveProperty('repairReason');
		}
	);

	it('maps observations into the durable shared usage logger contract', async () => {
		const logger = { logUsageToDatabase: vi.fn(async () => undefined) };
		const observer = new AgenticChatLlmUsageObserver(logger);

		await observer.observe({
			usageLogId: '60000000-0000-5000-8000-000000000006',
			status: 'failure',
			requestStartedAtMs: 1_000,
			observedAtMs: 1_250,
			userId: USER_ID,
			sessionId: SESSION_ID,
			turnRunId: TURN_RUN_ID,
			streamRunId: 'stream-run-1',
			clientTurnId: 'client-turn-1',
			contextType: 'project',
			entityId: 'project-1',
			projectId: '40000000-0000-4000-8000-000000000004',
			logicalProviderRound: 3,
			passRole: 'repair',
			providerAttempt: 2,
			attemptedRouteIds: ['openrouter', 'direct'],
			routeId: 'direct',
			modelRequested: 'direct/requested',
			modelUsed: 'direct/resolved',
			provider: 'Direct Provider',
			requestId: 'request-1',
			promptTokens: 10,
			completionTokens: 4,
			totalTokens: 14,
			reasoningTokens: 2,
			cachedPromptTokens: 5,
			cacheWriteTokens: 1,
			cacheStatus: '50% cache hit',
			estimated: true,
			providerCost: 0.002,
			providerInputCost: 0.0007,
			providerOutputCost: 0.0013,
			costSource: 'provider_reported',
			providerByok: true,
			providerUpstreamInferenceCost: 0.0015,
			retryable: true,
			error: 'rate limited'
		});

		expect(logger.logUsageToDatabase).toHaveBeenCalledWith(
			{
				id: '60000000-0000-5000-8000-000000000006',
				userId: USER_ID,
				operationType: 'agentic_chat_worker_stream',
				modelRequested: 'direct/requested',
				modelUsed: 'direct/resolved',
				provider: 'Direct Provider',
				promptTokens: 10,
				completionTokens: 4,
				totalTokens: 14,
				inputCost: 0.0007,
				outputCost: 0.0013,
				totalCost: 0.002,
				responseTimeMs: 250,
				requestStartedAt: new Date(1_000),
				requestCompletedAt: new Date(1_250),
				status: 'failure',
				errorMessage: 'rate limited',
				streaming: true,
				projectId: '40000000-0000-4000-8000-000000000004',
				chatSessionId: SESSION_ID,
				turnRunId: TURN_RUN_ID,
				streamRunId: 'stream-run-1',
				clientTurnId: 'client-turn-1',
				openrouterRequestId: 'request-1',
				openrouterUsageCost: 0.002,
				openrouterCacheStatus: '50% cache hit',
				openrouterByok: true,
				openrouterUpstreamInferenceCost: 0.0015,
				reasoningTokens: 2,
				cachedPromptTokens: 5,
				cacheWriteTokens: 1,
				metadata: {
					contextType: 'project',
					entityId: 'project-1',
					routeId: 'direct',
					logicalProviderRound: 3,
					passRole: 'repair',
					providerAttempt: 2,
					attemptedRouteIds: ['openrouter', 'direct'],
					estimatedUsage: true,
					costSource: 'provider_reported',
					retryable: true,
					providerStatus: 'failure'
				}
			},
			undefined
		);
	});
});

/**
 * Live evidence: Agentic Chat worker Phase 6 / Phase 4 rerun 2026-08-20,
 * `project-organize` reps 1 and 2 (stream runs ce06a335 / b95927e8). The semantic
 * reviewer runs with `maxTokens: 1_200`. Both turns recorded `completion_tokens:
 * 1200` — exactly the cap — and both died with `provider_tool_arguments_invalid`.
 * Of 32 reviewer calls in that battery only these two reached the cap; the next
 * highest was 909. `agentic_chat_execution_observations` shows the provider
 * nevertheless reported `finish_reason: "tool_calls"`, so every downstream
 * truncation guard was bypassed and truncated tool arguments were parsed as if
 * they were complete. The cap we sent is ground truth the provider's claim is not.
 */
describe('max-token truncation detection', () => {
	const cappedFrames = [
		JSON.stringify({
			choices: [
				{
					delta: {
						tool_calls: [
							{
								index: 0,
								id: 'reviewer-call-1',
								type: 'function',
								function: {
									name: 'approve_turn_contract_review',
									arguments:
										'{"contract_sha256":"abc","reason":"the six loose doc'
								}
							}
						]
					}
				}
			]
		}),
		JSON.stringify({
			choices: [{ delta: {}, finish_reason: 'tool_calls' }],
			usage: { prompt_tokens: 8896, completion_tokens: 1200, total_tokens: 10096 }
		}),
		'[DONE]'
	];

	it('reports a capped generation as truncated even when the provider claims tool_calls', async () => {
		const fetchImpl = vi.fn(async () => sseResponse(cappedFrames));
		const { client } = harness(fetchImpl as unknown as typeof fetch, [route()], {
			maxTokens: 1_200
		});
		const events = await collect(
			client.stream({
				...input(),
				passRole: 'contract_review',
				tools: [],
				toolChoice: 'none'
			})
		);
		const done = events.find((event) => event.type === 'done');
		expect(done).toMatchObject({ type: 'done', finishedReason: 'length' });
	});

	it('leaves an uncapped generation’s finish reason untouched', async () => {
		const frames = [
			cappedFrames[0]!,
			JSON.stringify({
				choices: [{ delta: {}, finish_reason: 'tool_calls' }],
				usage: { prompt_tokens: 8896, completion_tokens: 909, total_tokens: 9805 }
			}),
			'[DONE]'
		];
		const fetchImpl = vi.fn(async () => sseResponse(frames));
		const { client } = harness(fetchImpl as unknown as typeof fetch, [route()], {
			maxTokens: 1_200
		});
		const events = await collect(
			client.stream({
				...input(),
				passRole: 'contract_review',
				tools: [],
				toolChoice: 'none'
			})
		);
		expect(events.find((event) => event.type === 'done')).toMatchObject({
			finishedReason: 'tool_calls'
		});
	});

	it('records the corrected finish reason on the provider attempt observation', async () => {
		const fetchImpl = vi.fn(async () => sseResponse(cappedFrames));
		const { client, lifecycleObservations } = harness(
			fetchImpl as unknown as typeof fetch,
			[route()],
			{ maxTokens: 1_200 }
		);
		await collect(
			client.stream({
				...input(),
				passRole: 'contract_review',
				tools: [],
				toolChoice: 'none'
			})
		);
		const ended = lifecycleObservations.find(
			(observation) => observation.eventType === 'provider_attempt_ended'
		);
		expect(ended?.payload).toMatchObject({ finish_reason: 'length' });
	});
});

describe('rejected tool-call receipt', () => {
	function toolCallFrames(
		call: { name: string; arguments?: unknown; id?: string },
		finishReason = 'tool_calls'
	) {
		return [
			JSON.stringify({
				choices: [
					{
						delta: {
							tool_calls: [
								{
									index: 0,
									id: call.id ?? 'provider-call-1',
									type: 'function',
									function: {
										name: call.name,
										arguments: call.arguments ?? '{"query":"9takes"}'
									}
								}
							]
						}
					}
				]
			}),
			JSON.stringify({
				usage: { prompt_tokens: 9, completion_tokens: 2, total_tokens: 11 },
				choices: [{ delta: {}, finish_reason: finishReason }]
			}),
			'[DONE]'
		];
	}

	const tools = [
		readToolDefinition('get_workspace_overview'),
		readToolDefinition('get_project_overview'),
		readToolDefinition('list_onto_tasks')
	];

	async function endedPayload(frames: string[], toolChoice: 'auto' | 'none' = 'auto') {
		const fetchImpl = vi.fn(async () => sseResponse(frames)) as unknown as typeof fetch;
		const test = harness(fetchImpl);
		await collect(
			test.client.stream({
				...input(),
				tools: toolChoice === 'none' ? [] : tools,
				toolChoice
			})
		);
		const ended = test.lifecycleObservations.find(
			(observation) => observation.eventType === 'provider_attempt_ended'
		);
		expect(ended).toBeDefined();
		return ended!.payload;
	}

	it('names a tool call outside the advertised surface and the surface size', async () => {
		const payload = await endedPayload(toolCallFrames({ name: 'skill_load' }));
		expect(payload).toMatchObject({
			status: 'success',
			error_class: null,
			rejected_tool_name: 'skill_load',
			advertised_tool_count: 3
		});
	});

	it('keeps an unrepresentable rejected name out of the receipt but still counts it', async () => {
		const payload = await endedPayload(toolCallFrames({ name: 'drop table; --' }));
		expect(payload).toMatchObject({ rejected_tool_name: null, advertised_tool_count: 3 });
	});

	it('names the tool whose assembled arguments are not a JSON object', async () => {
		const truncated = await endedPayload(
			toolCallFrames({ name: 'get_project_overview', arguments: '{"query":"9ta' })
		);
		expect(truncated).toMatchObject({
			rejected_tool_name: 'get_project_overview',
			advertised_tool_count: 3
		});
		const wrongShape = await endedPayload(
			toolCallFrames({ name: 'list_onto_tasks', arguments: '[1,2]' })
		);
		expect(wrongShape).toMatchObject({ rejected_tool_name: 'list_onto_tasks' });
		const wrongType = await endedPayload(
			toolCallFrames({ name: 'list_onto_tasks', arguments: { query: 'x' } })
		);
		expect(wrongType).toMatchObject({ rejected_tool_name: 'list_onto_tasks' });
	});

	it('stays silent for an accepted call, including a provider-repeated advertised name', async () => {
		const accepted = await endedPayload(toolCallFrames({ name: 'get_project_overview' }));
		expect(accepted).not.toHaveProperty('rejected_tool_name');
		expect(accepted).not.toHaveProperty('advertised_tool_count');
		const repeated = await endedPayload(
			toolCallFrames({ name: 'get_project_overviewget_project_overview' })
		);
		expect(repeated).not.toHaveProperty('rejected_tool_name');
	});

	it('stays silent when no tool surface was offered', async () => {
		const payload = await endedPayload(toolCallFrames({ name: 'skill_load' }), 'none');
		expect(payload).not.toHaveProperty('rejected_tool_name');
		expect(payload).not.toHaveProperty('advertised_tool_count');
	});

	it('stays silent for an unrelated provider failure', async () => {
		const fetchImpl = vi.fn(async () =>
			sseResponse([
				toolCallFrames({ name: 'skill_load' })[0]!,
				JSON.stringify({ choices: [{ delta: {}, finish_reason: 'error' }] }),
				'[DONE]'
			])
		) as unknown as typeof fetch;
		const test = harness(fetchImpl);
		const events = await collect(test.client.stream({ ...input(), tools, toolChoice: 'auto' }));
		expect(events.at(-1)).toMatchObject({ type: 'error' });
		const ended = test.lifecycleObservations.find(
			(observation) => observation.eventType === 'provider_attempt_ended'
		);
		expect(ended?.payload).toMatchObject({ status: 'failure' });
		expect(ended?.payload).not.toHaveProperty('rejected_tool_name');
		expect(ended?.payload).not.toHaveProperty('advertised_tool_count');
	});

	it('never carries argument text, only the bounded name', async () => {
		const payload = await endedPayload(
			toolCallFrames({ name: 'skill_load', arguments: '{"secret":"do-not-retain"}' })
		);
		expect(JSON.stringify(payload)).not.toContain('do-not-retain');
		expect(Object.keys(payload).sort()).toEqual(
			[
				'max_output_tokens',
				'reasoning_effort',
				'output_budget_recovery',
				'advertised_tool_count',
				'attempt_kind',
				'duration_ms',
				'error_class',
				'finish_reason',
				'logical_provider_round',
				'model_requested',
				'model_used',
				'pass_role',
				'provider',
				'provider_attempt',
				'provider_timing',
				'rejected_tool_name',
				'round',
				'route_id',
				'status',
				'usage'
			].sort()
		);
	});
});

describe('truncated tool-call attempts and turn budgets', () => {
	const tools = [readToolDefinition('get_project_overview')];
	function toolCallFrame(argumentsText = '{"query":"9takes"}') {
		return JSON.stringify({
			choices: [
				{
					delta: {
						tool_calls: [
							{
								index: 0,
								id: 'provider-call-1',
								type: 'function',
								function: { name: 'get_project_overview', arguments: argumentsText }
							}
						]
					}
				}
			]
		});
	}

	it('names a stop-finished tool-call attempt as a failed attempt, clears the route pin, and retries on the fallback', async () => {
		const requests: Array<Record<string, unknown>> = [];
		const fetchImpl = vi.fn(async (_url: string | URL | Request, request?: RequestInit) => {
			requests.push(JSON.parse(String(request?.body)) as Record<string, unknown>);
			if (requests.length === 1) {
				// Trace T1: 2,001 completion tokens of tool call, finish_reason=stop.
				return sseResponse(
					[
						toolCallFrame(),
						JSON.stringify({
							choices: [{ delta: {}, finish_reason: 'stop' }],
							usage: {
								prompt_tokens: 900,
								completion_tokens: 2001,
								total_tokens: 2901
							}
						}),
						'[DONE]'
					],
					{ headers: { 'x-openrouter-provider': 'Alibaba' } }
				);
			}
			return sseResponse([
				toolCallFrame(),
				JSON.stringify({
					choices: [{ delta: {}, finish_reason: 'tool_calls' }],
					usage: { prompt_tokens: 900, completion_tokens: 40, total_tokens: 940 }
				}),
				'[DONE]'
			]);
		}) as unknown as typeof fetch;
		const test = harness(fetchImpl);

		const first = await collect(test.client.stream({ ...input(), tools, toolChoice: 'auto' }));
		expect(first.some((event) => event.type === 'done')).toBe(false);
		expect(first.at(-1)).toMatchObject({
			type: 'error',
			retryable: true,
			cause: 'tool_arguments_truncated'
		});
		// The failed attempt is visible in the durable receipt before any
		// consumer-side finish assertion runs.
		const ended = test.lifecycleObservations.filter(
			(observation) => observation.eventType === 'provider_attempt_ended'
		);
		expect(ended[0]?.payload).toMatchObject({
			status: 'failure',
			error_class: 'provider_tool_arguments_truncated',
			tool_call_truncation: 'finish_reason',
			finish_reason: 'stop',
			usage: { completion_tokens: 2001 }
		});
		expect(test.observations[0]).toMatchObject({
			status: 'failure',
			retryable: true,
			completionTokens: 2001
		});

		const second = await collect(
			test.client.stream({ ...input(), tools, toolChoice: 'auto', providerAttempt: 2 })
		);
		expect(second.at(-1)).toMatchObject({ type: 'done', finishedReason: 'tool_calls' });
		expect(requests[1]).toMatchObject({
			model: 'provider/fallback',
			models: ['provider/primary'],
			provider: { ignore: ['alibaba'] }
		});
		const endedAfterRetry = test.lifecycleObservations.filter(
			(observation) => observation.eventType === 'provider_attempt_ended'
		);
		expect(endedAfterRetry).toHaveLength(2);
		expect(endedAfterRetry[1]?.payload).toMatchObject({ status: 'success', error_class: null });
	});

	it('classifies arguments cut off mid-object as truncation even with a clean finish reason', async () => {
		const fetchImpl = vi.fn(async () =>
			sseResponse([
				toolCallFrame('{"query":"9ta'),
				JSON.stringify({
					choices: [{ delta: {}, finish_reason: 'tool_calls' }],
					usage: { prompt_tokens: 9, completion_tokens: 2, total_tokens: 11 }
				}),
				'[DONE]'
			])
		) as unknown as typeof fetch;
		const test = harness(fetchImpl);
		const events = await collect(test.client.stream({ ...input(), tools, toolChoice: 'auto' }));
		expect(events.at(-1)).toMatchObject({ type: 'error', retryable: true });
		const ended = test.lifecycleObservations.find(
			(observation) => observation.eventType === 'provider_attempt_ended'
		);
		expect(ended?.payload).toMatchObject({
			status: 'failure',
			tool_call_truncation: 'arguments',
			rejected_tool_name: 'get_project_overview'
		});
		expect(JSON.stringify(ended?.payload)).not.toContain('9ta');
	});

	it('leaves malformed-but-complete arguments to the consumer as a permanent rejection', async () => {
		const fetchImpl = vi.fn(async () =>
			sseResponse([
				toolCallFrame('{"query": }'),
				JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
				'[DONE]'
			])
		) as unknown as typeof fetch;
		const test = harness(fetchImpl);
		const events = await collect(test.client.stream({ ...input(), tools, toolChoice: 'auto' }));
		expect(events.at(-1)).toMatchObject({ type: 'done', finishedReason: 'tool_calls' });
	});

	it('bounds each attempt timeout by the remaining turn budget, never below five seconds', async () => {
		const fetchImpl = vi.fn(async () =>
			sseResponse([
				JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }),
				'[DONE]'
			])
		) as unknown as typeof fetch;
		const test = harness(fetchImpl); // requestTimeoutMs: 10_000
		const attemptWindow = (index: number): number => {
			const ended = test.lifecycleObservations.filter(
				(observation) => observation.eventType === 'provider_attempt_ended'
			)[index];
			const timing = ended?.payload.provider_timing as Record<string, number>;
			return timing.deadline_at_ms - timing.network_started_at_ms;
		};

		await collect(
			test.client.stream({ ...input(), budget: { deadlineAtMs: Date.now() + 8_000 } })
		);
		// 8s left minus the 5s finalization reserve is 3s: floored to the 5s minimum.
		expect(attemptWindow(0)).toBe(5_000);

		await collect(
			test.client.stream({
				...input(),
				logicalProviderRound: 2,
				budget: { deadlineAtMs: Date.now() + 12_000 }
			})
		);
		expect(attemptWindow(1)).toBeGreaterThanOrEqual(6_900);
		expect(attemptWindow(1)).toBeLessThanOrEqual(7_000);

		await collect(test.client.stream({ ...input(), logicalProviderRound: 3 }));
		expect(attemptWindow(2)).toBe(10_000);
	});

	it('uses a constant prompt cache key for reviewer passes and the session key for acting passes', async () => {
		const requests: Array<Record<string, unknown>> = [];
		const fetchImpl = vi.fn(async (_url: string | URL | Request, request?: RequestInit) => {
			requests.push(JSON.parse(String(request?.body)) as Record<string, unknown>);
			return sseResponse([
				JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }),
				'[DONE]'
			]);
		}) as unknown as typeof fetch;
		const test = harness(fetchImpl);
		await collect(test.client.stream(input()));
		await collect(
			test.client.stream({ ...input(), logicalProviderRound: 2, passRole: 'contract_review' })
		);
		await collect(
			test.client.stream({ ...input(), logicalProviderRound: 3, passRole: 'mutation_review' })
		);
		expect(requests[0]?.prompt_cache_key).toBe(SESSION_ID);
		expect(requests[1]?.prompt_cache_key).toBe('agentic-chat-reviewer-v3');
		expect(requests[2]?.prompt_cache_key).toBe('agentic-chat-reviewer-v3');
	});

	it('asks for low reasoning effort on contract and mutation reviews only', async () => {
		const requests: Array<Record<string, unknown>> = [];
		const fetchImpl = vi.fn(async (_url: string | URL | Request, request?: RequestInit) => {
			requests.push(JSON.parse(String(request?.body)) as Record<string, unknown>);
			return sseResponse([
				JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }),
				'[DONE]'
			]);
		}) as unknown as typeof fetch;
		const test = harness(fetchImpl);
		const passRoles = [
			'acting',
			'contract_review',
			'mutation_review',
			'research_review',
			'final_response'
		] as const;
		for (const [index, passRole] of passRoles.entries()) {
			await collect(
				test.client.stream({ ...input(), logicalProviderRound: index + 1, passRole })
			);
		}
		expect(requests.map((request) => request.reasoning)).toEqual([
			{ exclude: true },
			{ effort: 'low', exclude: true },
			{ effort: 'low', exclude: true },
			{ exclude: true },
			{ exclude: true }
		]);
	});

	// Providers answer a canonical request id with a weight snapshot id.
	// Re-requesting the snapshot resolved to a different endpoint set (Azure,
	// p50 21.5 s), so the pin holds the configured id; receipts keep the
	// reported one.
	it('retains ordered fallbacks when preferring a warm provider on subsequent rounds', async () => {
		const requests: Array<Record<string, unknown>> = [];
		const fetchImpl = vi.fn(async (_url: string | URL | Request, request?: RequestInit) => {
			requests.push(JSON.parse(String(request?.body)));
			return sseResponse([
				JSON.stringify({
					model: 'provider/primary',
					provider: 'GMICloud',
					provider_slug: 'gmicloud',
					choices: [{ delta: { content: 'Answer.' }, finish_reason: 'stop' }]
				}),
				'[DONE]'
			]);
		}) as unknown as typeof fetch;
		const test = harness(fetchImpl, [
			route({
				providerRouting: {
					order: ['novita', 'gmicloud', 'deepinfra'],
					ignore: ['azure'],
					allow_fallbacks: true
				}
			})
		]);
		await collect(test.client.stream(input()));
		await collect(test.client.stream({ ...input(), logicalProviderRound: 2 }));
		expect(requests[1]?.provider).toMatchObject({
			order: ['gmicloud', 'novita', 'deepinfra'],
			ignore: ['azure'],
			allow_fallbacks: true
		});
		expect(requests[1]?.provider).not.toHaveProperty('only');
	});

	it.each([{ order: ['gmicloud', 'novita', 'deepinfra'] }, { sort: 'throughput' as const }])(
		'does not let a fallback provider override the configured preference: %j',
		async (policy) => {
			const requests: Array<Record<string, unknown>> = [];
			const fetchImpl = vi.fn(async (_url: string | URL | Request, request?: RequestInit) => {
				requests.push(JSON.parse(String(request?.body)));
				return sseResponse([
					JSON.stringify({
						model: 'provider/primary',
						provider: 'Wafer',
						provider_slug: 'wafer',
						choices: [{ delta: { content: 'Answer.' }, finish_reason: 'stop' }]
					}),
					'[DONE]'
				]);
			}) as unknown as typeof fetch;
			const test = harness(fetchImpl, [
				route({ providerRouting: { ...policy, allow_fallbacks: true } })
			]);
			await collect(test.client.stream(input()));
			await collect(test.client.stream({ ...input(), logicalProviderRound: 2 }));
			expect(requests[1]?.provider).toMatchObject({ ...policy, allow_fallbacks: true });
			if ('sort' in policy) expect(requests[1]?.provider).not.toHaveProperty('order');
			expect(requests[1]?.provider).not.toHaveProperty('only');
		}
	);

	it.each([
		['20260910', 'deepseek/deepseek-v4.1-flash'],
		['20261214', 'deepseek/deepseek-v4.1-flash-1214']
	])(
		'keeps a Flash %s response on the matching configured ID for the next pass',
		async (date, expected) => {
			const requests: Record<string, unknown>[] = [];
			const reported = `deepseek/deepseek-v4.1-flash-${date}`;
			const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
				requests.push(JSON.parse(String(init?.body)));
				return sseResponse([
					JSON.stringify({
						model: reported,
						provider: 'Relace',
						choices: [{ delta: { content: 'Answer.' }, finish_reason: 'stop' }]
					}),
					'[DONE]'
				]);
			});
			const test = harness(fetchImpl, [
				route({
					model: 'deepseek/deepseek-v4.1-flash-1214',
					fallbackModels: ['deepseek/deepseek-v4.1-flash'],
					providerRouting: { sort: 'throughput' }
				})
			]);
			await collect(test.client.stream(input()));
			await collect(test.client.stream({ ...input(), logicalProviderRound: 2 }));
			expect(requests[1]?.model).toBe(expected);
			expect(requests[1]).not.toHaveProperty('models');
			expect(test.observations[0]?.modelUsed).toBe(reported);
		}
	);

	it('pins the configured model when the provider reports a weight snapshot id', async () => {
		const requests: Array<Record<string, unknown>> = [];
		const fetchImpl = vi.fn(async (_url: string | URL | Request, request?: RequestInit) => {
			requests.push(JSON.parse(String(request?.body)) as Record<string, unknown>);
			return sseResponse([
				JSON.stringify({
					model: 'deepseek/deepseek-v4-flash-20260423',
					provider: 'Alibaba',
					provider_slug: 'alibaba',
					choices: [{ delta: { content: 'Answer.' } }]
				}),
				JSON.stringify({
					choices: [{ delta: {}, finish_reason: 'stop' }],
					usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 }
				}),
				'[DONE]'
			]);
		}) as unknown as typeof fetch;
		const test = harness(fetchImpl, [
			route({ model: 'deepseek/deepseek-v4-flash', fallbackModels: [] })
		]);

		await collect(test.client.stream(input()));
		await collect(test.client.stream({ ...input(), logicalProviderRound: 2 }));
		expect(requests[1]).toMatchObject({
			model: 'deepseek/deepseek-v4-flash',
			provider: { order: ['alibaba'] }
		});
		expect(requests[1]).not.toHaveProperty('models');
		expect(test.observations[0]).toMatchObject({
			modelRequested: 'deepseek/deepseek-v4-flash',
			modelUsed: 'deepseek/deepseek-v4-flash-20260423'
		});
		expect(
			test.lifecycleObservations.find((o) => o.eventType === 'provider_attempt_ended')
				?.payload
		).toMatchObject({
			model_requested: 'deepseek/deepseek-v4-flash',
			model_used: 'deepseek/deepseek-v4-flash-20260423'
		});

		// Semantic rejection of the completed response steers the same identity
		// the pin holds, so the pin is released and the endpoint retired.
		const completed = { ...input(), logicalProviderRound: 2 };
		test.client.rejectRepeatedInvalidToolResponse(completed);
		await collect(test.client.stream({ ...input(), logicalProviderRound: 3 }));
		expect(requests[2]).toMatchObject({
			model: 'deepseek/deepseek-v4-flash',
			provider: { ignore: ['alibaba'] }
		});
		expect(requests[2]?.provider).not.toMatchObject({ order: expect.anything() });
	});

	// Attempt receipts are filed into the turn's pending set instead of being
	// awaited on the path to the request or to `done`; the executor drains the
	// set at finalization, before the terminal fence.
	it('files attempt receipts as pending effects and never waits for them on the pass', async () => {
		const releases: Array<() => void> = [];
		const fetchImpl = vi.fn(async () =>
			sseResponse([
				JSON.stringify({
					model: 'provider/primary',
					provider: 'DeepInfra',
					choices: [{ delta: { content: 'Answer.' }, finish_reason: 'stop' }]
				}),
				'[DONE]'
			])
		) as unknown as typeof fetch;
		const test = harness(fetchImpl, [route()], {
			settleObservation: () =>
				new Promise<void>((resolve) => {
					releases.push(resolve);
				})
		});

		await expect(collect(test.client.stream(input()))).resolves.toEqual([
			{ type: 'text', content: 'Answer.' },
			expect.objectContaining({ type: 'done', finishedReason: 'stop' })
		]);
		// Both receipts were started (before the request, and before `done`)
		// and neither has settled, yet the pass completed.
		expect(test.lifecycleObservations.map((o) => o.eventType)).toEqual([
			'provider_attempt_started',
			'provider_attempt_ended'
		]);
		expect(test.observations).toHaveLength(1);
		expect(test.pendingEffects.size(TURN_RUN_ID)).toBe(2);

		const draining = test.pendingEffects.drain(TURN_RUN_ID, 1_000);
		for (const release of releases) release();
		await expect(draining).resolves.toBe(true);
		expect(test.pendingEffects.size(TURN_RUN_ID)).toBe(0);
	});

	it('reports a failed attempt receipt through the error port without touching the pass', async () => {
		const errors: unknown[] = [];
		const fetchImpl = vi.fn(async () =>
			sseResponse([
				JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }),
				'[DONE]'
			])
		) as unknown as typeof fetch;
		const test = harness(fetchImpl, [route()], {
			settleObservation: () => Promise.reject(new Error('observation store down')),
			onExecutionObservationError: (error) => errors.push(error)
		});

		await expect(collect(test.client.stream(input()))).resolves.toEqual([
			{ type: 'text', content: 'ok' },
			expect.objectContaining({ type: 'done', finishedReason: 'stop' })
		]);
		await expect(test.pendingEffects.drain(TURN_RUN_ID, 1_000)).resolves.toBe(true);
		expect(errors).toHaveLength(2);
		expect(errors.map((error) => (error as Error).message)).toEqual([
			'observation store down',
			'observation store down'
		]);
		expect(test.observations[0]).toMatchObject({ status: 'success' });
	});
});

// Worker twin of the legacy turn-route-health accumulator (the only 5xx-storm
// mitigation the engine had): per-turn provider failures steer the next
// attempt's routing, and the ledger is scoped to one turn.
describe('per-turn route health', () => {
	const providerErrorResponse = (status: number, providerName: string) =>
		new Response(
			JSON.stringify({
				error: {
					message: 'Provider returned error',
					code: status,
					metadata: { provider_name: providerName }
				}
			}),
			{ status, headers: { 'content-type': 'application/json' } }
		);
	const okFrames = (model: string, provider: string, providerSlug: string) => [
		JSON.stringify({
			model,
			provider,
			provider_slug: providerSlug,
			choices: [{ delta: { content: 'Answer.' } }]
		}),
		JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
		'[DONE]'
	];

	it('excludes a provider that returned 5xx from the next attempt in the same turn', async () => {
		const requests: Array<Record<string, unknown>> = [];
		const fetchImpl = vi.fn(async (_url: string | URL | Request, request?: RequestInit) => {
			requests.push(JSON.parse(String(request?.body)) as Record<string, unknown>);
			if (requests.length === 1) return providerErrorResponse(503, 'DeepInfra');
			return sseResponse(okFrames('provider/fallback', 'Together', 'together'));
		}) as unknown as typeof fetch;
		const test = harness(fetchImpl);

		await expect(collect(test.client.stream(input()))).resolves.toEqual([
			{
				type: 'error',
				error: 'Agentic Chat provider start failed (503): Provider returned error',
				retryable: true
			}
		]);
		await expect(
			collect(
				test.client.stream({
					...input(),
					streamRunId: 'stream-run-2',
					logicalProviderRound: 2
				})
			)
		).resolves.toEqual([
			{ type: 'text', content: 'Answer.' },
			expect.objectContaining({ type: 'done', finishedReason: 'stop' })
		]);
		expect(requests[0]?.provider).not.toMatchObject({ ignore: expect.anything() });
		expect(requests[1]?.provider).toMatchObject({ ignore: ['deepinfra'] });
	});

	it('excludes the pinned provider the request timed out on', async () => {
		vi.useFakeTimers();
		const requests: Array<Record<string, unknown>> = [];
		const fetchImpl = vi.fn((_url: string | URL | Request, request?: RequestInit) => {
			requests.push(JSON.parse(String(request?.body)) as Record<string, unknown>);
			if (requests.length === 2) {
				return new Promise<Response>((_resolve, reject) => {
					request?.signal?.addEventListener(
						'abort',
						() => reject(request.signal?.reason ?? new Error('timed out')),
						{ once: true }
					);
				});
			}
			return Promise.resolve(
				sseResponse(okFrames('provider/primary', 'DeepInfra', 'deepinfra'))
			);
		}) as unknown as typeof fetch;
		const test = harness(fetchImpl);

		await collect(test.client.stream(input()));
		// The first success orders DeepInfra first, so the timed-out attempt
		// below went there and the timeout is attributed to it. Fallbacks stay
		// allowed on the pinned request; only a timeout carries this attribution.
		expect(requests[0]?.provider).not.toMatchObject({ order: expect.anything() });
		const timingOut = collect(
			test.client.stream({ ...input(), streamRunId: 'stream-run-2', logicalProviderRound: 2 })
		);
		await vi.advanceTimersByTimeAsync(5_000);
		await expect(timingOut).resolves.toEqual([
			{
				type: 'error',
				error: 'Agentic Chat provider request timed out after 5000ms',
				retryable: true
			}
		]);
		await collect(
			test.client.stream({ ...input(), streamRunId: 'stream-run-3', logicalProviderRound: 3 })
		);
		expect(requests[1]?.provider).toMatchObject({
			order: ['deepinfra'],
			allow_fallbacks: true
		});
		expect(requests[2]?.provider).toMatchObject({ ignore: ['deepinfra'] });
		expect(requests[2]?.provider).not.toMatchObject({ order: expect.anything() });
	});

	it('does not blame the ordered endpoint for an unnamed rejection on a pinned request', async () => {
		const requests: Array<Record<string, unknown>> = [];
		const fetchImpl = vi.fn(async (_url: string | URL | Request, request?: RequestInit) => {
			requests.push(JSON.parse(String(request?.body)) as Record<string, unknown>);
			if (requests.length === 2) {
				return new Response(JSON.stringify({ error: { message: 'upstream error' } }), {
					status: 502,
					headers: { 'content-type': 'application/json' }
				});
			}
			return sseResponse(okFrames('provider/primary', 'DeepInfra', 'deepinfra'));
		}) as unknown as typeof fetch;
		const test = harness(fetchImpl);

		await collect(test.client.stream(input()));
		await expect(
			collect(
				test.client.stream({
					...input(),
					streamRunId: 'stream-run-2',
					logicalProviderRound: 2
				})
			)
		).resolves.toEqual([
			{
				type: 'error',
				error: 'Agentic Chat provider start failed (502): upstream error',
				retryable: true
			}
		]);
		await collect(
			test.client.stream({ ...input(), streamRunId: 'stream-run-3', logicalProviderRound: 3 })
		);
		expect(requests[1]?.provider).toMatchObject({
			order: ['deepinfra'],
			allow_fallbacks: true
		});
		// The pin is released, but with fallbacks allowed the 502 may have come
		// from any endpoint: nothing is ignored on no evidence.
		expect(requests[2]?.provider).not.toMatchObject({ order: expect.anything() });
		expect(requests[2]?.provider).not.toHaveProperty('ignore');
	});

	it('accumulates a second failed provider instead of replacing the first', async () => {
		const requests: Array<Record<string, unknown>> = [];
		const fetchImpl = vi.fn(async (_url: string | URL | Request, request?: RequestInit) => {
			requests.push(JSON.parse(String(request?.body)) as Record<string, unknown>);
			if (requests.length === 1) return providerErrorResponse(503, 'DeepInfra');
			if (requests.length === 2) return providerErrorResponse(500, 'Together');
			return sseResponse(okFrames('provider/fallback', 'Fireworks', 'fireworks'));
		}) as unknown as typeof fetch;
		const test = harness(fetchImpl);

		for (const round of [1, 2, 3]) {
			await collect(
				test.client.stream({
					...input(),
					streamRunId: `stream-run-${round}`,
					logicalProviderRound: round
				})
			);
		}
		expect(requests[1]?.provider).toMatchObject({ ignore: ['deepinfra'] });
		expect(requests[2]?.provider).toMatchObject({ ignore: ['deepinfra', 'together'] });
	});

	it('starts the next turn with a clean provider list', async () => {
		const requests: Array<Record<string, unknown>> = [];
		const fetchImpl = vi.fn(async (_url: string | URL | Request, request?: RequestInit) => {
			requests.push(JSON.parse(String(request?.body)) as Record<string, unknown>);
			if (requests.length === 1) return providerErrorResponse(502, 'DeepInfra');
			return sseResponse(okFrames('provider/fallback', 'Together', 'together'));
		}) as unknown as typeof fetch;
		const test = harness(fetchImpl);

		await collect(test.client.stream(input()));
		await collect(
			test.client.stream({ ...input(), streamRunId: 'stream-run-2', logicalProviderRound: 2 })
		);
		await collect(
			test.client.stream({
				...input(),
				turnRunId: '30000000-0000-4000-8000-0000000000ff',
				streamRunId: 'stream-run-other-turn',
				logicalProviderRound: 1
			})
		);
		expect(requests[1]?.provider).toMatchObject({ ignore: ['deepinfra'] });
		expect(requests[2]?.provider).not.toMatchObject({ ignore: expect.anything() });
		expect(requests[2]).toMatchObject({
			model: 'provider/primary',
			models: ['provider/fallback']
		});
	});

	it('releases the pin and ignores the endpoint that answered tool_choice=none with a tool call', async () => {
		const requests: Array<Record<string, unknown>> = [];
		const fetchImpl = vi.fn(async (_url: string | URL | Request, request?: RequestInit) => {
			requests.push(JSON.parse(String(request?.body)) as Record<string, unknown>);
			if (requests.length === 2) {
				return sseResponse([
					JSON.stringify({
						model: 'provider/primary',
						provider: 'DeepInfra',
						choices: [
							{
								delta: {
									tool_calls: [
										{
											index: 0,
											id: 'disabled-1',
											type: 'function',
											function: { name: 'update_onto_task', arguments: '{}' }
										}
									]
								}
							}
						]
					}),
					JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
					'[DONE]'
				]);
			}
			return sseResponse(
				okFrames(
					requests.length === 1 ? 'provider/primary' : 'provider/fallback',
					requests.length === 1 ? 'DeepInfra' : 'Together',
					requests.length === 1 ? 'deepinfra' : 'together'
				)
			);
		}) as unknown as typeof fetch;
		const test = harness(fetchImpl);

		for (const round of [1, 2, 3]) {
			await collect(
				test.client.stream({
					...input(),
					streamRunId: `stream-run-${round}`,
					logicalProviderRound: round
				})
			);
		}
		expect(requests[1]?.provider).toMatchObject({
			order: ['deepinfra'],
			allow_fallbacks: true
		});
		// The pin is retired and the endpoint that ignored tool_choice=none is
		// excluded, so the bounded retry cannot be routed straight back to it.
		expect(requests[2]?.provider).toMatchObject({ ignore: ['deepinfra'] });
		expect(requests[2]?.provider).not.toMatchObject({ order: expect.anything() });
	});
});

describe('acting output budget recovery', () => {
	function completion(tokens: number, reasoning: number, finish = 'stop', text = '') {
		return sseResponse([
			JSON.stringify({
				provider: 'DeepInfra',
				model: 'provider/primary',
				choices: [
					{
						delta: text ? { content: text } : { reasoning: 'private reasoning' },
						finish_reason: finish
					}
				],
				usage: {
					prompt_tokens: 100,
					completion_tokens: tokens,
					total_tokens: 100 + tokens,
					completion_tokens_details: { reasoning_tokens: reasoning }
				}
			}),
			'[DONE]'
		]);
	}
	it.each([
		[12000, 12000, 'length'],
		[12000, 10733, 'tool_calls']
	])(
		'retries cap %s/%s/%s once without reasoning and does not blacklist a healthy provider',
		async (tokens, reasoning, finish) => {
			const bodies: Record<string, any>[] = [];
			const test = harness(
				vi.fn(async (_url, init) => {
					bodies.push(JSON.parse(String(init?.body)));
					return bodies.length === 1
						? completion(tokens, reasoning, finish, 'Discard this partial claim.')
						: completion(100, 0, 'stop', 'Recovered answer.');
				}) as typeof fetch
			);
			const policy = { pressure: vi.fn(), claimRecovery: vi.fn(() => true) };
			const capacity = { markTemporarilyUnavailable: vi.fn() };
			const events = await collect(
				streamBufferedProviderPass(input(), test.client, capacity, 2000, policy)
			);
			expect(events.filter((event) => event.type === 'text')).toEqual([
				{ type: 'text', content: 'Recovered answer.' }
			]);
			expect(bodies).toHaveLength(2);
			expect(bodies[1]).toMatchObject({
				model: 'provider/primary',
				max_tokens: 12000,
				reasoning: { enabled: false }
			});
			expect(bodies[1]!.provider.ignore).toBeUndefined();
			expect(bodies[1]!.provider.order).toEqual(['deepinfra']);
			expect(policy.claimRecovery).toHaveBeenCalledTimes(1);
			expect(capacity.markTemporarilyUnavailable).not.toHaveBeenCalled();
			const ended = test.lifecycleObservations.filter(
				(entry) => entry.eventType === 'provider_attempt_ended'
			);
			expect(ended).toHaveLength(2);
			expect(ended[0]!.payload).toMatchObject({
				error_class: 'output_budget_exhausted',
				output_budget: {
					kind: 'exhausted',
					completionTokens: tokens,
					reasoningTokens: reasoning
				}
			});
			expect(ended[1]!.payload).toMatchObject({
				status: 'success',
				reasoning_effort: 'none',
				output_budget_recovery: true
			});
			expect(test.observations.map((entry) => entry.completionTokens)).toEqual([tokens, 100]);
		}
	);
	it('discards a valid mutation prefix together with capped partial JSON before review or execution', async () => {
		let attempt = 0;
		const tool = {
			type: 'function' as const,
			function: {
				name: 'update_onto_task',
				description: 'Archive a task',
				parameters: {
					type: 'object',
					properties: { task_id: { type: 'string' }, archived: { type: 'boolean' } }
				}
			}
		};
		const test = harness(
			vi.fn(async () => {
				attempt++;
				const call = (id: string, index: number, args: string) => ({
					index,
					id,
					type: 'function',
					function: { name: tool.function.name, arguments: args }
				});
				return sseResponse([
					JSON.stringify({
						choices: [
							{
								delta: {
									tool_calls:
										attempt === 1
											? [
													call(
														'discard-valid-prefix',
														0,
														'{"task_id":"one","archived":true}'
													),
													call('discard-partial', 1, '{"task_id":"tw')
												]
											: [
													call(
														'recovered-stage',
														0,
														'{"task_id":"one","archived":true}'
													)
												]
								}
							}
						]
					}),
					JSON.stringify({
						choices: [
							{ delta: {}, finish_reason: attempt === 1 ? 'length' : 'tool_calls' }
						],
						usage: {
							prompt_tokens: 100,
							completion_tokens: attempt === 1 ? 12000 : 100,
							total_tokens: attempt === 1 ? 12100 : 200
						}
					}),
					'[DONE]'
				]);
			})
		);
		const events = await collect(
			streamBufferedProviderPass(
				{ ...input(), tools: [tool], toolChoice: 'auto' },
				test.client,
				{ markTemporarilyUnavailable: vi.fn() },
				2000
			)
		);
		expect(JSON.stringify(events)).not.toContain('discard-');
		expect(JSON.stringify(events)).toContain('recovered-stage');
		expect(events.at(-1)).toMatchObject({ type: 'done', finishedReason: 'tool_calls' });
	});

	it('keeps a complete reasoning-heavy pass and signals pressure for subsequent actor passes', async () => {
		const test = harness(vi.fn(async () => completion(8066, 7991, 'stop', 'Complete answer.')));
		const policy = { pressure: vi.fn(), claimRecovery: vi.fn(() => true) };
		const events = await collect(
			streamBufferedProviderPass(
				input(),
				test.client,
				{ markTemporarilyUnavailable: vi.fn() },
				2000,
				policy
			)
		);
		expect(events.at(-1)).toMatchObject({ type: 'done', outputBudget: { kind: 'pressure' } });
		expect(policy.pressure).toHaveBeenCalledOnce();
		expect(policy.claimRecovery).not.toHaveBeenCalled();
		expect(
			outputBudgetSignal(12000, 'stop', { completionTokens: 10000, reasoningTokens: 0 })?.kind
		).toBe('pressure');
		expect(outputBudgetSignal(12000, 'stop', null)).toBeUndefined();
		expect(reportedReasoningTokens({ completion_tokens: 10000 })).toBeUndefined();
		expect(
			reportedReasoningTokens({ completion_tokens_details: { reasoning_tokens: 0 } })
		).toBe(0);
		expect(outputBudgetSignal(12000, 'length', null)).toMatchObject({
			kind: 'exhausted',
			completionTokens: null,
			reasoningTokens: null
		});
	});
	it.each(['length', 'empty'])(
		'stops after a %s recovery without releasing truncated text or chaining an empty-reply retry',
		async (failure) => {
			let attempt = 0;
			const fetchImpl = vi.fn(async () =>
				++attempt === 1 || failure === 'length'
					? completion(12000, 12000, 'length', 'Partial.')
					: completion(12, 0)
			);
			const test = harness(fetchImpl);
			const events = await collect(
				streamBufferedProviderPass(
					input(),
					test.client,
					{ markTemporarilyUnavailable: vi.fn() },
					2000
				)
			);
			expect(fetchImpl).toHaveBeenCalledTimes(2);
			expect(events).toEqual([
				{ type: 'output_budget_recovery', providerAttempt: 2 },
				expect.objectContaining({
					type: 'error',
					cause: 'output_budget_exhausted',
					retryable: false
				})
			]);
		}
	);
	it('does not recover again when the turn already used its allowance', async () => {
		const fetchImpl = vi.fn(async () => completion(12000, 12000, 'length'));
		const test = harness(fetchImpl);
		const events = await collect(
			streamBufferedProviderPass(
				input(),
				test.client,
				{ markTemporarilyUnavailable: vi.fn() },
				2000,
				{ pressure: vi.fn(), claimRecovery: () => false }
			)
		);
		expect(fetchImpl).toHaveBeenCalledOnce();
		expect(events.at(-1)).toMatchObject({
			type: 'error',
			cause: 'output_budget_exhausted',
			retryable: false
		});
	});
	it.each([false, true, 'inline'] as const)(
		'bounds recovery after headers, counting reasoning as progress (%s)',
		async (reasoningProgress) => {
			vi.useFakeTimers();
			const progressDelta =
				reasoningProgress === 'inline'
					? { content: '<think>' + 'private'.repeat(1000) }
					: { reasoning: 'private reasoning' };
			const fetchImpl = vi.fn(
				async (_url, init) =>
					new Response(
						new ReadableStream<Uint8Array>({
							start(controller) {
								if (reasoningProgress)
									controller.enqueue(
										new TextEncoder().encode(
											'data: ' +
												JSON.stringify({
													choices: [
														{
															delta: progressDelta
														}
													]
												}) +
												'\n\n'
										)
									);
								init?.signal?.addEventListener(
									'abort',
									() => controller.error(init.signal?.reason),
									{ once: true }
								);
							}
						}),
						{ headers: { 'Content-Type': 'text/event-stream' } }
					)
			) as typeof fetch;
			const test = harness(fetchImpl, [route()], { requestTimeoutMs: 90000 });
			const pending = collect(
				streamBufferedProviderPass(
					{ ...input(), outputBudgetRecovery: true, reasoningEffort: 'none' },
					test.client,
					{ markTemporarilyUnavailable: vi.fn() },
					2000
				)
			);
			let settled = false;
			void pending.then(() => {
				settled = true;
			});
			const deadline = reasoningProgress ? 45000 : 15000;
			await vi.advanceTimersByTimeAsync(deadline - 1);
			expect(settled).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			expect(await pending).toEqual([
				expect.objectContaining({
					type: 'error',
					cause: 'output_budget_exhausted',
					retryable: false
				})
			]);
			expect(fetchImpl).toHaveBeenCalledOnce();
			expect(
				test.lifecycleObservations.filter(
					(entry) => entry.eventType === 'provider_attempt_ended'
				)
			).toHaveLength(1);
		}
	);
	it.each([true, false])(
		'does not release incomplete calls from a compatible recovery client (terminal=%s)',
		async (terminal) => {
			let attempts = 0;
			const client = {
				async *stream() {
					if (++attempts === 1) {
						yield { type: 'done' as const, finishedReason: 'length' };
						return;
					}
					yield {
						type: 'tool_call' as const,
						toolCall: [
							{
								index: 0,
								id: 'incomplete',
								type: 'function',
								function: { name: 'update_onto_task', arguments: '{"task_id":' }
							}
						]
					};
					if (terminal) yield { type: 'done' as const, finishedReason: 'tool_calls' };
				}
			};
			const events = await collect(
				streamBufferedProviderPass(
					{ ...input(), toolChoice: 'auto' },
					client,
					{ markTemporarilyUnavailable: vi.fn() },
					2000
				)
			);
			expect(events).toEqual([
				{ type: 'output_budget_recovery', providerAttempt: 2 },
				expect.objectContaining({
					type: 'error',
					cause: 'output_budget_exhausted',
					retryable: false
				})
			]);
			expect(attempts).toBe(2);
		}
	);
});
