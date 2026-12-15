// apps/worker/tests/agenticChatTurnExecutor.test.ts
import { AgenticChatPendingEffectsRegistry } from '../src/workers/agentic-chat/effects/pending-effects';
// apps/worker/tests/agenticChatTurnExecutor.test.ts
import { workerSourceProvenance } from '../src/lib/sourceProvenance';
// apps/worker/tests/agenticChatTurnExecutor.test.ts
import type { AgenticChatWorkerExecutionInputV1 } from '../src/workers/agentic-chat/turn/execution-input';
import {
	AGENTIC_CHAT_INPUT_ARTIFACT_VERSION,
	AGENTIC_CHAT_INPUT_ARTIFACT_VERSION_V2,
	createAgentStreamEventIdV1
} from '@buildos/shared-types';
import type { JsonObject } from '@buildos/shared-types';
import {
	LAST_TURN_CONTEXT_BUDGET_CHARS,
	boundLastTurnContext
} from '@buildos/agentic-chat-runtime/context';
import { withWorkingSetIfItFits } from '../src/workers/agentic-chat/turn/turn-finalizer';
import {
	AGENTIC_CHAT_MUTATING_TOOL_FIXTURE_V1,
	AGENTIC_CHAT_PARTIAL_CANCELLATION_FIXTURE_V1,
	AGENTIC_CHAT_PROVIDER_ERROR_FIXTURE_V1,
	AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1,
	AGENTIC_CHAT_TEXT_ONLY_SUCCESS_FIXTURE_V1,
	AGENTIC_CHAT_TIMEOUT_FIXTURE_V1
} from './fixtures/agenticChatTurnFixtures';
import { provideAgenticChatLoopToolCatalog } from '@buildos/agentic-chat-runtime/loop';
import { describe, expect, it, vi } from 'vitest';
import type { ProcessingJob } from '../src/lib/supabaseQueue';
import { QueueShutdownAbortError } from '../src/lib/queueShutdown';
import { AgenticChatCancellationError } from '../src/workers/agentic-chat/turn/cancellation-observer';
import { AgenticChatTurnLeaseLostError } from '../src/workers/agentic-chat/turn/turn-lease';
import {
	AgenticChatExecutionControlRpcError,
	type AgenticChatTerminalFinalizeInputV1
} from '../src/workers/agentic-chat/turn/execution-control';
import type { AgenticChatExecutionObservationInputV1 } from '../src/workers/agentic-chat/effects/execution-observation';
import { AgenticChatExecutionInputError } from '../src/workers/agentic-chat/turn/execution-input';
import type { AgenticChatRawWorkflowTurnPortV1 } from '../src/workers/agentic-chat/workflow/raw-turn-preparation';
import { createStableAgenticChatEffectIdentityV1 } from '../src/workers/agentic-chat/effects/effect-identity';
import {
	AgenticChatEffectExecutionError,
	AgenticChatMutationAdapterError,
	AgenticChatMutationExecutor
} from '../src/workers/agentic-chat/mutations/mutation-executor';
import { createStableAgenticChatLifecycleTransitionIdV1 } from '../src/workers/agentic-chat/turn/lifecycle-identity';
import {
	AGENTIC_CHAT_MAX_READ_TOOL_PROGRESS_EVENTS,
	AgenticChatTurnExecutor,
	type AgenticChatTurnProviderStepV1
} from '../src/workers/agentic-chat/turn/turn-executor';
import {
	AgenticChatProviderExecutionError,
	type AgenticChatPreparedPromptSnapshotV1,
	type AgenticChatProviderToolRoundInputV1
} from '../src/workers/agentic-chat/provider/contracts';
import { AgenticChatToolExecutionAdapter } from '../src/workers/agentic-chat/tools/execution-adapter';
import { createStableAgenticChatPromptSnapshotIdV1 } from '../src/workers/agentic-chat/effects/prompt-snapshot';
import { AgenticChatReadToolFenceTimeoutError } from '../src/workers/agentic-chat/tools/read-tool-fence';
import { AGENTIC_CHAT_INFRA_FAILURE_NOTHING_CHANGED_COPY } from '../src/workers/agentic-chat/turn/executor-failures';
import type { AgenticChatRuntimeTimingSnapshotV1 } from '../src/workers/agentic-chat/stream/runtime-timing';
import { AgenticChatStreamPublisher } from '../src/workers/agentic-chat/stream/stream-publisher';
import {
	AgenticChatToolExecutionTimeoutError,
	SupabaseAgenticChatToolExecutionAdapter
} from '../src/workers/agentic-chat/tools/tool-execution';
import { AgenticChatTableMutationAdapter } from '../src/workers/agentic-chat/mutations/table-adapter';

const USER_ID = '10000000-0000-4000-8000-000000000001';
const SESSION_ID = '20000000-0000-4000-8000-000000000002';
const TURN_RUN_ID = '30000000-0000-4000-8000-000000000003';
const QUEUE_JOB_ID = '40000000-0000-4000-8000-000000000004';
const CORRELATION_ID = '50000000-0000-4000-8000-000000000005';
const PROCESSING_TOKEN = '60000000-0000-4000-8000-000000000006';
const INPUT_ARTIFACT_ID = '70000000-0000-4000-8000-000000000007';
const USER_MESSAGE_ID = '80000000-0000-4000-8000-000000000008';
const ASSISTANT_MESSAGE_ID = '90000000-0000-4000-8000-000000000009';
const CALL_TRANSITION_ID = 'a0000000-0000-4000-8000-00000000000a';
const RESULT_TRANSITION_ID = 'b0000000-0000-4000-8000-00000000000b';
const VALIDATION_CALL_TRANSITION_ID = 'a0500000-0000-4000-8000-00000000005a';
const VALIDATION_RESULT_TRANSITION_ID = 'b0500000-0000-4000-8000-00000000005b';
const SECOND_CALL_TRANSITION_ID = 'a1000000-0000-4000-8000-00000000001a';
const SECOND_RESULT_TRANSITION_ID = 'b1000000-0000-4000-8000-00000000001b';
const THIRD_CALL_TRANSITION_ID = 'a2000000-0000-4000-8000-00000000002a';
const THIRD_RESULT_TRANSITION_ID = 'b2000000-0000-4000-8000-00000000002b';
const LOGICAL_OPERATION_ID = 'c0000000-0000-4000-8000-00000000000c';
const EFFECT_ID = 'd0000000-0000-5000-8000-00000000000d';
const SHIFT_PROJECT_ID = 'e0000000-0000-4000-8000-00000000000e';
const EXECUTION_GENERATION = 1;

provideAgenticChatLoopToolCatalog(() => ({ ops: {}, byToolName: {} }));

const fixturePromptSnapshot = {
	snapshotVersion: 'agentic_chat_worker_prompt_v1',
	modelMessages: [
		{ role: 'system', content: 'Fixture only' },
		{ role: 'user', content: 'Use the fixture' }
	],
	toolDefinitions: [],
	systemPromptSha256: 'a'.repeat(64),
	messagesSha256: 'b'.repeat(64),
	toolsSha256: 'c'.repeat(64),
	systemPromptChars: 12,
	messageChars: 27,
	approxPromptTokens: 7
} satisfies AgenticChatPreparedPromptSnapshotV1;

const claim = {
	outcome: 'claimed',
	executionMayStart: true,
	turnRunId: TURN_RUN_ID,
	queueJobId: QUEUE_JOB_ID,
	sessionId: SESSION_ID,
	userId: USER_ID,
	correlationId: CORRELATION_ID,
	executionGeneration: EXECUTION_GENERATION,
	status: 'running',
	inputArtifactId: INPUT_ARTIFACT_ID,
	userMessageId: USER_MESSAGE_ID
} as const;

const executionInput: AgenticChatWorkerExecutionInputV1 & {
	artifact: Extract<
		AgenticChatWorkerExecutionInputV1['artifact'],
		{ artifactVersion: typeof AGENTIC_CHAT_INPUT_ARTIFACT_VERSION }
	>;
} = {
	claim,
	streamRunId: 'stream-run-1',
	clientTurnId: 'client-turn-1',
	requestPayload: {
		clientTurnId: 'client-turn-1',
		streamRunId: 'stream-run-1',
		message: 'Use the fixture',
		context: {}
	},
	timingBaseline: {
		admittedAt: '2026-08-03T11:59:57.000Z',
		startedAt: '2026-08-03T11:59:58.000Z',
		workerStartedAt: '2026-08-03T11:59:59.000Z',
		executionStartedAt: null,
		historyCutoffAt: '2026-08-03T11:59:58.000Z',
		requestPrewarmedContext: false,
		cacheSource: 'not_requested',
		cacheAgeSeconds: null,
		historyStrategy: 'raw_history',
		historyCompressed: false,
		rawHistoryCount: 0,
		historyForModelCount: 0,
		preparedPromptId: null,
		preparedPromptHit: false,
		preparedPromptMissReason: null,
		preparedSurfaceProfile: null
	},
	artifact: {
		artifactVersion: AGENTIC_CHAT_INPUT_ARTIFACT_VERSION,
		historySource: 'admission_window',
		history: [],
		prepared: {
			sourcePreparedPromptId: null,
			contextPayload: {},
			conversationSummary: null,
			surfaceProfile: 'fixture',
			systemPrompt: 'Fixture only',
			promptSections: [],
			toolSurface: {},
			sessionSnapshot: {
				summary: null,
				agent_metadata: {}
			},
			contextUsageSnapshot: {
				estimatedTokens: 12,
				tokenBudget: 1_000,
				usagePercent: 1,
				tokensRemaining: 988,
				status: 'ok',
				lastCompressedAt: null,
				lastCompression: null
			}
		},
		createdAt: '2026-08-03T12:00:00.000Z',
		retainUntil: '2026-08-10T12:00:00.000Z',
		contentHash: '0'.repeat(64)
	}
};

function job(signal: AbortSignal = new AbortController().signal) {
	return {
		id: 'human-job-id',
		queueRowId: QUEUE_JOB_ID,
		processingToken: PROCESSING_TOKEN,
		correlationId: CORRELATION_ID,
		userId: USER_ID,
		data: { turnRunId: TURN_RUN_ID, correlationId: CORRELATION_ID },
		attempts: 0,
		signal,
		updateProgress: vi.fn(),
		log: vi.fn()
	} satisfies ProcessingJob<{ turnRunId: string; correlationId: string }>;
}

function executionBoundaryLogs(processingJob: ReturnType<typeof job>) {
	return processingJob.log.mock.calls
		.map(([message]) => JSON.parse(message) as Record<string, unknown>)
		.filter((record) => record.event === 'agentic_chat_execution_boundary');
}

function toolExecutionGraphLogs(processingJob: ReturnType<typeof job>) {
	return processingJob.log.mock.calls
		.map(([message]) => JSON.parse(message) as Record<string, unknown>)
		.filter((record) => record.event === 'agentic_chat_tool_execution_graph');
}

function typedExecutionFailureLog(processingJob: ReturnType<typeof job>) {
	return processingJob.log.mock.calls
		.map(([message]) => JSON.parse(message) as Record<string, unknown>)
		.find((record) => record.event === 'agentic_chat_typed_execution_failure');
}

function recoveryReceipt(
	outcome:
		| 'retry_scheduled'
		| 'finalize_failed'
		| 'finalize_cancelled'
		| 'stale_generation'
		| 'queue_reconciled',
	overrides: Record<string, unknown> = {}
) {
	return {
		outcome,
		execution_may_retry: outcome === 'retry_scheduled',
		failure_code:
			outcome === 'finalize_cancelled'
				? 'cancelled'
				: outcome === 'queue_reconciled'
					? null
					: 'transient_infra',
		turn_run_id: TURN_RUN_ID,
		queue_job_id: QUEUE_JOB_ID,
		session_id: SESSION_ID,
		user_id: USER_ID,
		correlation_id: CORRELATION_ID,
		execution_generation: EXECUTION_GENERATION,
		status: outcome === 'retry_scheduled' ? 'queued' : 'running',
		...overrides
	};
}

function terminalReceipt(
	status: 'completed' | 'failed' | 'cancelled',
	sequence: number,
	overrides: Record<string, unknown> = {}
) {
	return {
		outcome: 'finalized',
		turn_run_id: TURN_RUN_ID,
		queue_job_id: QUEUE_JOB_ID,
		session_id: SESSION_ID,
		user_id: USER_ID,
		execution_generation: EXECUTION_GENERATION,
		status,
		finished_reason: status === 'completed' ? 'stop' : status,
		failure_code: status === 'completed' ? null : status,
		assistant_message_id: status === 'completed' ? ASSISTANT_MESSAGE_ID : null,
		terminal_event_id: createAgentStreamEventIdV1(TURN_RUN_ID, EXECUTION_GENERATION, sequence),
		terminal_sequence_index: sequence,
		terminalized_at: '2026-08-03T12:00:00.000Z',
		...overrides
	};
}

type ExecutorPorts = ConstructorParameters<typeof AgenticChatTurnExecutor>[0];

function createHarness(
	steps: AgenticChatTurnProviderStepV1[],
	options: {
		recovery?: unknown[];
		publisherConfig?: ConstructorParameters<typeof AgenticChatStreamPublisher>[1];
		timingClockValues?: number[];
		failBroadcastType?: string;
		automaticDomainCapture?: 'disabled';
		promptSnapshot?: AgenticChatPreparedPromptSnapshotV1;
		promptSnapshotError?: Error;
		providerBudgetMs?: number;
		overheadTimeoutMs?: number;
		maxProviderRounds?: number;
		maxToolCalls?: number;
		maxToolConcurrency?: number;
		concurrentReadsEnabled?: boolean;
		concurrentMutationsEnabled?: boolean;
		failSemanticType?: string;
		researchCaptureError?: Error;
		consumptionBillingError?: Error;
		beforeFlushTextBatches?: (inputs: Array<Record<string, unknown>>) => Promise<void>;
		beforePersistSemantic?: (input: Record<string, unknown>) => Promise<void>;
		beforeBroadcast?: (message: Record<string, unknown>) => Promise<void>;
		rawWorkflow?: AgenticChatRawWorkflowTurnPortV1;
		/** Offer persist_agentic_chat_semantic_event_batch (audit S7); events still land in semanticInputs. */
		batchSemantic?: boolean;
	} = {}
) {
	let sequence = 0;
	const semanticInputs: Array<Record<string, unknown>> = [];
	const semanticBatches: Array<Record<string, unknown>> = [];
	let directSemanticCalls = 0;
	const broadcastMessages: Array<Record<string, unknown>> = [];
	const textFlushBatches: Array<Array<Record<string, unknown>>> = [];
	const timingSnapshots: AgenticChatRuntimeTimingSnapshotV1[] = [];
	const log: string[] = [];
	const timingClockValues = options.timingClockValues ? [...options.timingClockValues] : null;
	async function persistSemanticEvent(input: Record<string, unknown>) {
		await options.beforePersistSemantic?.(input);
		semanticInputs.push(input);
		const payload = input.event_payload as Record<string, unknown>;
		log.push(`semantic:${String(payload.type)}:${String(payload.turn_phase ?? '')}`);
		if (payload.type === options.failSemanticType) {
			throw new Error(`fixture semantic persistence failed: ${String(payload.type)}`);
		}
		sequence += 1;
		return {
			outcome: 'persisted',
			publish_allowed: true,
			turn_run_id: TURN_RUN_ID,
			queue_job_id: QUEUE_JOB_ID,
			session_id: SESSION_ID,
			user_id: USER_ID,
			stream_run_id: executionInput.streamRunId,
			client_turn_id: executionInput.clientTurnId,
			execution_generation: EXECUTION_GENERATION,
			sequence_index: sequence,
			event_id: createAgentStreamEventIdV1(TURN_RUN_ID, EXECUTION_GENERATION, sequence),
			phase: input.phase,
			event_type: input.event_type,
			durable: true,
			transition_id: input.transition_id,
			event_payload: input.event_payload,
			reconcile_required: true,
			persisted_at: '2026-08-03T12:00:00.000Z'
		};
	}
	const persistence = {
		async flushTextBatches(inputs: Array<Record<string, unknown>>) {
			textFlushBatches.push(inputs);
			await options.beforeFlushTextBatches?.(inputs);
			return {
				outcome: 'flushed',
				input_count: inputs.length,
				persisted_count: inputs.length,
				rejected_count: 0,
				results: inputs.map((input, index) => {
					sequence += 1;
					return {
						outcome: 'persisted',
						publish_allowed: true,
						turn_run_id: TURN_RUN_ID,
						queue_job_id: QUEUE_JOB_ID,
						session_id: SESSION_ID,
						user_id: USER_ID,
						stream_run_id: executionInput.streamRunId,
						client_turn_id: executionInput.clientTurnId,
						execution_generation: EXECUTION_GENERATION,
						sequence_index: sequence,
						event_id: createAgentStreamEventIdV1(
							TURN_RUN_ID,
							EXECUTION_GENERATION,
							sequence
						),
						phase: 'llm',
						event_type: 'text_delta',
						durable: true,
						batch_id: input.batch_id,
						text_delta: input.text_delta,
						assistant_text_bytes: Buffer.byteLength(String(input.assistant_text)),
						reconcile_required: true,
						persisted_at: '2026-08-03T12:00:00.000Z',
						input_index: index
					};
				})
			};
		},
		async persistSemantic(input: Record<string, unknown>) {
			directSemanticCalls += 1;
			return persistSemanticEvent(input);
		},
		...(options.batchSemantic
			? {
					async persistSemanticBatch(batch: Record<string, unknown>) {
						semanticBatches.push(batch);
						const results = [];
						for (const event of batch.events as Array<Record<string, unknown>>) {
							results.push(
								await persistSemanticEvent({
									...event,
									turn_run_id: batch.turn_run_id,
									queue_job_id: batch.queue_job_id,
									processing_token: batch.processing_token,
									execution_generation: batch.execution_generation,
									assistant_text: batch.assistant_text,
									projection: batch.projection
								})
							);
						}
						return {
							outcome: 'batch_persisted',
							turn_run_id: TURN_RUN_ID,
							queue_job_id: QUEUE_JOB_ID,
							execution_generation: EXECUTION_GENERATION,
							persisted_count: results.length,
							replayed_count: 0,
							results
						};
					}
				}
			: {}),
		async acknowledge(input: Record<string, unknown>) {
			// Mirror the exact-current-sequence SQL contract. Terminal receipts are
			// committed one sequence past this stream counter by the finalize fixture.
			const acknowledged = Number(input.acknowledged_sequence);
			if (acknowledged === sequence + 1) sequence = acknowledged;
			if (acknowledged > sequence) {
				throw Object.assign(new Error('agentic_chat_stream_ack_future_sequence'), {
					code: 'P0001'
				});
			}
			const superseded = acknowledged < sequence;
			return {
				outcome: superseded ? 'newer_snapshot' : 'acknowledged',
				turn_run_id: TURN_RUN_ID,
				queue_job_id: QUEUE_JOB_ID,
				execution_generation: EXECUTION_GENERATION,
				acknowledged_sequence: acknowledged,
				current_sequence: sequence,
				reconcile_required: superseded
			};
		}
	};
	const publisher = new AgenticChatStreamPublisher(
		{
			persistence: persistence as never,
			broadcast: {
				async publish(message) {
					broadcastMessages.push(message as unknown as Record<string, unknown>);
					await options.beforeBroadcast?.(message as unknown as Record<string, unknown>);
					if (
						message.kind === 'event' &&
						(message.payload as Record<string, unknown>).type ===
							options.failBroadcastType
					) {
						return 'failed';
					}
					return 'sent';
				}
			}
		},
		options.publisherConfig
	);
	publisher.start();

	const recovery = [...(options.recovery ?? [])];
	let claimCount = 0;
	const control = {
		claim: vi.fn(async () => {
			claimCount += 1;
			return claimCount === 1
				? claim
				: {
						...claim,
						outcome: 'matching_current_claim' as const,
						executionMayStart: false
					};
		}),
		begin: vi.fn(async () => {
			log.push('begin');
			return {
				outcome: 'started',
				invoke_provider: true,
				turn_run_id: TURN_RUN_ID,
				queue_job_id: QUEUE_JOB_ID,
				session_id: SESSION_ID,
				user_id: USER_ID,
				correlation_id: CORRELATION_ID,
				execution_generation: EXECUTION_GENERATION,
				execution_started_at: '2026-08-03T12:00:00.000Z',
				status: 'running'
			};
		}),
		recover: vi.fn(async (_input: Parameters<ExecutorPorts['control']['recover']>[0]) => {
			const receipt = recovery.shift();
			if (!receipt) throw new Error('Unexpected recovery call');
			return receipt;
		}),
		finalize: vi.fn(async (input: AgenticChatTerminalFinalizeInputV1) => {
			const lastTurnContext = input.lastTurnContext ?? null;
			const lifecycleSequence = input.finalizingEvent ? ++sequence : null;
			const makeTerminalReceipt = (...args: Parameters<typeof terminalReceipt>) => {
				const receipt = terminalReceipt(...args);
				if (lifecycleSequence === null) return receipt;
				const { preterminal_event, preterminal_events, ...terminal } = receipt as Record<
					string,
					unknown
				>;
				return {
					...terminal,
					preterminal_events: [
						{
							outcome: 'persisted',
							publish_allowed: true,
							turn_run_id: TURN_RUN_ID,
							queue_job_id: QUEUE_JOB_ID,
							session_id: SESSION_ID,
							user_id: USER_ID,
							stream_run_id: executionInput.streamRunId,
							client_turn_id: executionInput.clientTurnId,
							execution_generation: EXECUTION_GENERATION,
							sequence_index: lifecycleSequence,
							event_id: createAgentStreamEventIdV1(
								TURN_RUN_ID,
								EXECUTION_GENERATION,
								lifecycleSequence
							),
							phase: 'stream',
							event_type: 'turn_phase',
							durable: true,
							transition_id: input.finalizingTransitionId,
							event_payload: input.finalizingEvent,
							reconcile_required: true,
							persisted_at: '2026-08-03T12:00:00.000Z'
						},
						...(Array.isArray(preterminal_events)
							? preterminal_events
							: preterminal_event
								? [preterminal_event]
								: [])
					]
				};
			};
			if (
				input.status === 'failed' &&
				input.publicError &&
				input.errorTransitionId &&
				input.timingDraft &&
				input.timingTransitionId
			) {
				const timingDraft = input.timingDraft as Record<string, unknown>;
				const draftPhases = timingDraft.phases as Record<string, unknown>;
				const errorSequence = sequence + 1;
				const timingSequence = sequence + 2;
				const terminalSequence = sequence + 3;
				const terminalCommittedAt = AGENTIC_CHAT_PROVIDER_ERROR_FIXTURE_V1.clockIso;
				sequence = timingSequence;
				return makeTerminalReceipt('failed', terminalSequence, {
					finished_reason: input.finishedReason,
					failure_code: input.failureCode,
					assistant_message_id: input.assistantMessageId,
					terminalized_at: terminalCommittedAt,
					preterminal_events: [
						{
							outcome: 'persisted',
							publish_allowed: true,
							turn_run_id: TURN_RUN_ID,
							queue_job_id: QUEUE_JOB_ID,
							session_id: SESSION_ID,
							user_id: USER_ID,
							stream_run_id: executionInput.streamRunId,
							client_turn_id: executionInput.clientTurnId,
							execution_generation: EXECUTION_GENERATION,
							sequence_index: errorSequence,
							event_id: createAgentStreamEventIdV1(
								TURN_RUN_ID,
								EXECUTION_GENERATION,
								errorSequence
							),
							phase: 'finalize',
							event_type: 'error',
							durable: true,
							transition_id: input.errorTransitionId,
							event_payload: { type: 'error', error: input.publicError },
							reconcile_required: true,
							persisted_at: terminalCommittedAt
						},
						{
							outcome: 'persisted',
							publish_allowed: true,
							turn_run_id: TURN_RUN_ID,
							queue_job_id: QUEUE_JOB_ID,
							session_id: SESSION_ID,
							user_id: USER_ID,
							stream_run_id: executionInput.streamRunId,
							client_turn_id: executionInput.clientTurnId,
							execution_generation: EXECUTION_GENERATION,
							sequence_index: timingSequence,
							event_id: createAgentStreamEventIdV1(
								TURN_RUN_ID,
								EXECUTION_GENERATION,
								timingSequence
							),
							phase: 'finalize',
							event_type: 'timing',
							durable: true,
							transition_id: input.timingTransitionId,
							event_payload: {
								type: 'timing',
								timing: {
									...timingDraft,
									assistant_persisted_at: input.assistantMessageId
										? terminalCommittedAt
										: null,
									done_emitted_at: null,
									terminal_committed_at: terminalCommittedAt,
									phases: { ...draftPhases, total_request_ms: 3_000 }
								}
							},
							reconcile_required: true,
							persisted_at: terminalCommittedAt
						}
					]
				});
			}
			const terminalCommittedAt =
				input.status === 'cancelled'
					? AGENTIC_CHAT_PARTIAL_CANCELLATION_FIXTURE_V1.clockIso
					: AGENTIC_CHAT_TEXT_ONLY_SUCCESS_FIXTURE_V1.clockIso;
			if ((input.status === 'completed' || input.status === 'cancelled') && lastTurnContext) {
				if (input.timingDraft && input.timingTransitionId) {
					const timingDraft = input.timingDraft as Record<string, unknown>;
					const draftPhases = timingDraft.phases as Record<string, unknown>;
					const contextSequence = sequence + 1;
					const timingSequence = sequence + 2;
					const terminalSequence = sequence + 3;
					sequence = timingSequence;
					return makeTerminalReceipt(input.status, terminalSequence, {
						failure_code: input.failureCode,
						assistant_message_id: input.assistantMessageId,
						preterminal_events: [
							{
								outcome: 'persisted',
								publish_allowed: true,
								turn_run_id: TURN_RUN_ID,
								queue_job_id: QUEUE_JOB_ID,
								session_id: SESSION_ID,
								user_id: USER_ID,
								stream_run_id: executionInput.streamRunId,
								client_turn_id: executionInput.clientTurnId,
								execution_generation: EXECUTION_GENERATION,
								sequence_index: contextSequence,
								event_id: createAgentStreamEventIdV1(
									TURN_RUN_ID,
									EXECUTION_GENERATION,
									contextSequence
								),
								phase: 'finalize',
								event_type: 'last_turn_context',
								durable: true,
								transition_id: input.lastTurnContextTransitionId,
								event_payload: {
									type: 'last_turn_context',
									context: {
										...lastTurnContext,
										timestamp: terminalCommittedAt
									}
								},
								reconcile_required: true,
								persisted_at: '2026-08-03T12:00:00.000Z'
							},
							{
								outcome: 'persisted',
								publish_allowed: true,
								turn_run_id: TURN_RUN_ID,
								queue_job_id: QUEUE_JOB_ID,
								session_id: SESSION_ID,
								user_id: USER_ID,
								stream_run_id: executionInput.streamRunId,
								client_turn_id: executionInput.clientTurnId,
								execution_generation: EXECUTION_GENERATION,
								sequence_index: timingSequence,
								event_id: createAgentStreamEventIdV1(
									TURN_RUN_ID,
									EXECUTION_GENERATION,
									timingSequence
								),
								phase: 'finalize',
								event_type: 'timing',
								durable: true,
								transition_id: input.timingTransitionId,
								event_payload: {
									type: 'timing',
									timing: {
										...timingDraft,
										assistant_persisted_at: terminalCommittedAt,
										done_emitted_at: null,
										terminal_committed_at: terminalCommittedAt,
										phases: { ...draftPhases, total_request_ms: 3_000 }
									}
								},
								reconcile_required: true,
								persisted_at: '2026-08-03T12:00:00.000Z'
							}
						]
					});
				}
				sequence += 1;
				return makeTerminalReceipt(input.status, sequence + 1, {
					failure_code: input.failureCode,
					assistant_message_id: input.assistantMessageId,
					preterminal_event: {
						outcome: 'persisted',
						publish_allowed: true,
						turn_run_id: TURN_RUN_ID,
						queue_job_id: QUEUE_JOB_ID,
						session_id: SESSION_ID,
						user_id: USER_ID,
						stream_run_id: executionInput.streamRunId,
						client_turn_id: executionInput.clientTurnId,
						execution_generation: EXECUTION_GENERATION,
						sequence_index: sequence,
						event_id: createAgentStreamEventIdV1(
							TURN_RUN_ID,
							EXECUTION_GENERATION,
							sequence
						),
						phase: 'finalize',
						event_type: 'last_turn_context',
						durable: true,
						transition_id: input.lastTurnContextTransitionId,
						event_payload: {
							type: 'last_turn_context',
							context: {
								...lastTurnContext,
								timestamp: terminalCommittedAt
							}
						},
						reconcile_required: true,
						persisted_at: '2026-08-03T12:00:00.010Z'
					}
				});
			}
			return makeTerminalReceipt(input.status, sequence + 1, {
				failure_code: input.failureCode,
				assistant_message_id: input.assistantMessageId
			});
		}),
		completeQueueJob: vi.fn(async () => true)
	};
	const providerStream = vi.fn(() => {
		log.push('provider');
		return (async function* () {
			for (const step of steps) yield step;
		})();
	});
	const provider =
		options.promptSnapshot || options.automaticDomainCapture
			? {
					stream: providerStream,
					prepare: vi.fn(async () => ({
						automaticDomainCapture: options.automaticDomainCapture,
						promptSnapshot: options.promptSnapshot,
						stream: providerStream,
						release: vi.fn()
					}))
				}
			: {
					stream: providerStream
				};
	const promptSnapshots = {
		persist: vi.fn<NonNullable<ExecutorPorts['promptSnapshots']>['persist']>(async () => {
			log.push('prompt_snapshot');
			if (options.promptSnapshotError) throw options.promptSnapshotError;
			return {
				outcome: 'persisted' as const,
				snapshotAvailable: true,
				promptSnapshotId: createStableAgenticChatPromptSnapshotIdV1(TURN_RUN_ID)
			};
		})
	};
	const promptSnapshotErrors: unknown[] = [];
	const researchCaptureErrors: unknown[] = [];
	const consumptionBillingErrors: unknown[] = [];
	const terminalControlErrors: Array<{
		stage: 'claim' | 'claim_readback' | 'finalize' | 'finalize_retry' | 'recover';
		turnRunId: string;
		executionGeneration: number | null;
		error: unknown;
	}> = [];
	const input = {
		load: vi.fn<NonNullable<ExecutorPorts['input']>['load']>(async () => executionInput)
	};
	const readTool = {
		prepareTurnToolBatchSecurity: vi.fn(),
		execute: vi.fn<NonNullable<ExecutorPorts['readTool']>['execute']>(async () => ({
			result: { title: 'Fixture project' },
			executionTimeMs: null,
			tokensConsumed: null,
			affectedEntities: [],
			toolCategory: null,
			resultCount: null,
			zeroResult: null,
			requiresUserAction: null
		}))
	};
	const toolExecutions = {
		persistRead: vi.fn<NonNullable<ExecutorPorts['toolExecutions']>['persistRead']>(
			async () => undefined
		),
		persistFailure: vi.fn<NonNullable<ExecutorPorts['toolExecutions']>['persistFailure']>(
			async () => undefined
		),
		persistMutation: vi.fn<NonNullable<ExecutorPorts['toolExecutions']>['persistMutation']>(
			async () => {
				log.push('mutation_ledger');
			}
		)
	};
	const executionObservationInputs: AgenticChatExecutionObservationInputV1[] = [];
	const executionObservations = {
		observe: vi.fn(async (observation: AgenticChatExecutionObservationInputV1) => {
			executionObservationInputs.push(observation);
		})
	};
	const sessionHandoff = {
		persist: vi.fn<NonNullable<ExecutorPorts['sessionHandoff']>['persist']>(async () => {
			log.push('session_handoff');
		})
	};
	const mutation = {
		execute: vi.fn<NonNullable<ExecutorPorts['mutation']>['execute']>(async () => ({
			effectId: EFFECT_ID,
			canonicalArgumentHash: 'a'.repeat(64),
			downstreamIdempotencyKey: `chat-effect:${EFFECT_ID}`,
			downstreamReceipt: { mutationId: 'fixture-mutation-1' },
			replayed: false
		}))
	};
	const cancellationController = new AbortController();
	const cancellation = {
		registerTurn: vi.fn(() => cancellationController.signal),
		unregisterTurn: vi.fn(() => true)
	};
	const leaseController = new AbortController();
	const leaseRelease = vi.fn();
	const leaseIsFresh = vi.fn(() => true);
	const lease = {
		hold: vi.fn(
			(_fence: Record<string, unknown>, _options?: { deadlineSignal?: AbortSignal }) => ({
				signal: leaseController.signal,
				isFresh: leaseIsFresh,
				release: leaseRelease
			})
		)
	};
	const researchCapture = options.researchCaptureError
		? {
				capture: vi.fn(async () => {
					throw options.researchCaptureError;
				})
			}
		: undefined;
	const consumptionBilling = {
		evaluate: vi.fn(async () => {
			if (options.consumptionBillingError) throw options.consumptionBillingError;
			return {
				userId: USER_ID,
				billingState: 'explorer_active',
				billingTier: 'explorer',
				isFrozen: false,
				projectCount: 1,
				lifetimeCreditsUsed: 10,
				triggerReason: null
			};
		})
	};
	const pendingEffects = new AgenticChatPendingEffectsRegistry();
	const executor = new AgenticChatTurnExecutor(
		{
			control: control as never,
			input: input as never,
			publisher,
			cancellation: cancellation as never,
			lease,
			provider,
			promptSnapshots,
			pendingEffects,
			executionObservations,
			onPromptSnapshotError: (error) => promptSnapshotErrors.push(error),
			onResearchCaptureError: (error) => researchCaptureErrors.push(error),
			onConsumptionBillingError: (error) => consumptionBillingErrors.push(error),
			onTerminalControlError: (report) => terminalControlErrors.push(report),
			readTool,
			toolExecutions,
			sessionHandoff,
			researchCapture,
			consumptionBilling,
			mutation,
			rawWorkflow: options.rawWorkflow,
			createId: () => ASSISTANT_MESSAGE_ID,
			timingClock: timingClockValues
				? {
						nowMs() {
							const value = timingClockValues.shift();
							if (value === undefined) {
								throw new Error('Fixture executor monotonic clock exhausted');
							}
							return value;
						}
					}
				: undefined,
			onTimingSnapshot: (snapshot) => timingSnapshots.push(snapshot)
		},
		{
			providerBudgetMs: options.providerBudgetMs,
			overheadTimeoutMs: options.overheadTimeoutMs,
			maxProviderRounds: options.maxProviderRounds,
			maxToolCalls: options.maxToolCalls,
			maxToolConcurrency: options.maxToolConcurrency,
			concurrentReadsEnabled: options.concurrentReadsEnabled,
			concurrentMutationsEnabled: options.concurrentMutationsEnabled
		}
	);

	return {
		executor,
		pendingEffects,
		publisher,
		control,
		input,
		provider,
		promptSnapshots,
		promptSnapshotErrors,
		researchCaptureErrors,
		consumptionBillingErrors,
		terminalControlErrors,
		readTool,
		toolExecutions,
		executionObservations,
		executionObservationInputs,
		sessionHandoff,
		researchCapture,
		consumptionBilling,
		mutation,
		cancellation,
		cancellationController,
		lease,
		leaseController,
		leaseIsFresh,
		leaseRelease,
		semanticInputs,
		semanticBatches,
		getDirectSemanticCalls: () => directSemanticCalls,
		broadcastMessages,
		textFlushBatches,
		timingSnapshots,
		log,
		getSequence: () => sequence
	};
}

function streamBroadcastMessages(messages: Array<Record<string, unknown>>) {
	return messages.filter((message) => message.kind === 'event');
}

/**
 * Public event types with consecutive assistant text collapsed into one
 * `assistant_text` entry, so a delta-count change does not churn the assertion.
 */
function normalizedBroadcastEventTypes(messages: Array<Record<string, unknown>>): string[] {
	const types: string[] = [];
	for (const message of streamBroadcastMessages(messages)) {
		const rawType = (message.payload as Record<string, unknown>).type;
		const type =
			rawType === 'text' || rawType === 'text_delta' ? 'assistant_text' : String(rawType);
		if (type === 'assistant_text' && types.at(-1) === 'assistant_text') continue;
		types.push(type);
	}
	return types;
}

describe('AgenticChatTurnExecutor', () => {
	it('restores a committed claim whose receipt outlived the overhead deadline', async () => {
		const harness = createHarness(
			[
				{ type: 'text_delta', text: 'Recovered claim answer' },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{ overheadTimeoutMs: 100 }
		);
		harness.control.claim
			.mockImplementationOnce(() => new Promise<never>(() => undefined))
			.mockImplementationOnce(async () => ({
				...claim,
				outcome: 'matching_current_claim' as const,
				executionMayStart: true
			}));
		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed',
				executionGeneration: EXECUTION_GENERATION
			});
			expect(harness.control.claim).toHaveBeenCalledTimes(2);
			expect(harness.input.load).toHaveBeenCalledOnce();
			expect(harness.control.recover).not.toHaveBeenCalled();
			expect(harness.terminalControlErrors).toEqual([
				expect.objectContaining({
					stage: 'claim',
					turnRunId: TURN_RUN_ID,
					executionGeneration: null
				})
			]);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('leaves the turn for stalled recovery when the claim readback also fails', async () => {
		const harness = createHarness([], { overheadTimeoutMs: 100 });
		const outage = new Error('claim transport unavailable');
		harness.control.claim.mockRejectedValueOnce(outage).mockRejectedValueOnce(outage);
		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'recovery_required',
				executionGeneration: null
			});
			expect(harness.control.claim).toHaveBeenCalledTimes(2);
			expect(harness.input.load).not.toHaveBeenCalled();
			expect(harness.terminalControlErrors.map((report) => report.stage)).toEqual([
				'claim',
				'claim_readback'
			]);
		} finally {
			await harness.publisher.stop();
		}
	});

	it.each([
		...[
			'read_tool_egress_blocked_private_content',
			'read_tool_egress_provenance_required',
			'read_tool_execution_failed',
			'read_tool_timeout',
			'read_tool_research_review_unavailable'
		].map((code) => ({ toolName: 'web_search', code })),
		{ toolName: 'web_visit', code: 'read_tool_egress_provenance_required' }
	])('continues after a $toolName batch is rejected by $code', async ({ toolName, code }) => {
		const policyDenied = code.startsWith('read_tool_egress_');
		const harness = createHarness([]);
		harness.readTool.execute.mockRejectedValue(
			new AgenticChatProviderExecutionError(code, 'permanent', code)
		);
		const steps = [
			[CALL_TRANSITION_ID, RESULT_TRANSITION_ID],
			[SECOND_CALL_TRANSITION_ID, SECOND_RESULT_TRANSITION_ID],
			[THIRD_CALL_TRANSITION_ID, THIRD_RESULT_TRANSITION_ID]
		].map(([callTransitionId, resultTransitionId], index) => ({
			type: 'read_tool' as const,
			logicalProviderRound: 1,
			callTransitionId: callTransitionId!,
			resultTransitionId: resultTransitionId!,
			providerToolCallId: `blocked-search-${index}`,
			toolName,
			arguments:
				toolName === 'web_visit'
					? { url: `https://example.com/pricing/${index}` }
					: { query: `Vendor pricing ${index}` }
		}));
		const continueWithToolResults = vi.fn(
			({ results }: AgenticChatProviderToolRoundInputV1) => {
				expect(results).toHaveLength(3);
				for (const result of results)
					expect(result).toMatchObject({
						failure: {
							kind: 'known_execution_failure',
							modelPayload: {
								error_code: code,
								executed: policyDenied ? false : null,
								retryable: false
							}
						}
					});
				if (toolName === 'web_visit') {
					for (const result of results) {
						expect(result).toMatchObject({
							failure: {
								error: expect.not.stringContaining('include_domains'),
								modelPayload: {
									instruction: expect.stringContaining(
										'use web_search with include_domains'
									)
								}
							}
						});
					}
				}
				return (async function* () {
					yield {
						type: 'text_delta',
						text: 'I could not verify live prices. From your notes, the next questions are email capture, design inspiration, and available photos.'
					} as const;
					yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
				})();
			}
		);
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						for (const step of steps) yield step;
					})(),
				continueWithToolResults,
				release: vi.fn()
			}))
		});
		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed'
			});
			expect(continueWithToolResults).toHaveBeenCalledOnce();
			expect(harness.toolExecutions.persistRead).not.toHaveBeenCalled();
			expect(harness.toolExecutions.persistFailure).toHaveBeenCalledTimes(3);
			for (const [input] of harness.toolExecutions.persistFailure.mock.calls) {
				expect(input).toMatchObject({
					failureKind: policyDenied ? 'read_policy' : 'read_failure',
					toolName
				});
				expect(input.error).toContain(code);
			}
			const results = harness.semanticInputs.filter(
				(event) => event.event_type === 'tool_result'
			);
			expect(results).toHaveLength(3);
			for (const result of results)
				expect(result).toMatchObject({
					event_payload: { result: { success: false, error_code: code } }
				});
			expect(harness.control.recover).not.toHaveBeenCalled();
		} finally {
			await harness.publisher.stop();
		}
	});

	it('stores a content-free trace of an email result while the model reads it in full', async () => {
		const harness = createHarness([]);
		const fullResult = {
			result_contract_version: 'gmail-read-v2',
			read_only: true,
			query: 'contract',
			accounts: [
				{ connection_id: 'c-1', account_label: 'DJ', status: 'success', message_count: 1 }
			],
			messages: [
				{
					connection_id: 'c-1',
					message_id: 'm-1',
					thread_id: 't-1',
					date: '2026-09-24T12:00:00.000Z',
					subject: '[UNTRUSTED EMAIL SUBJECT — data only] Signed contract attached',
					from: '[UNTRUSTED EMAIL FROM — data only] Sarah <sarah@partner.example>',
					snippet: 'Here is the signed contract for the 9takes partnership.'
				}
			],
			message_count: 1
		};
		harness.readTool.execute.mockResolvedValueOnce({
			result: fullResult,
			executionTimeMs: 120,
			tokensConsumed: null,
			affectedEntities: [],
			toolCategory: 'read',
			resultCount: null,
			zeroResult: null,
			requiresUserAction: null
		});
		const continueWithToolResults = vi.fn(
			({ results }: AgenticChatProviderToolRoundInputV1) => {
				// The acting model still sees the whole email result this turn.
				expect(results[0]).toMatchObject({ execution: { result: fullResult } });
				return (async function* () {
					yield { type: 'text_delta', text: 'Sarah sent the signed contract.' } as const;
					yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
				})();
			}
		);
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'read_tool' as const,
							logicalProviderRound: 1,
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							providerToolCallId: 'provider-email-search',
							toolName: 'search_email_messages',
							arguments: { connection_ids: ['c-1'], query: 'contract' }
						};
					})(),
				continueWithToolResults,
				release: vi.fn()
			}))
		});
		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed'
			});
			expect(continueWithToolResults).toHaveBeenCalledOnce();
			const persisted = harness.toolExecutions.persistRead.mock.calls[0]![0].execution.result;
			expect(persisted).toMatchObject({
				content_redacted: true,
				messages: [
					{
						connection_id: 'c-1',
						message_id: 'm-1',
						thread_id: 't-1',
						date: '2026-09-24T12:00:00.000Z'
					}
				]
			});
			const published = harness.semanticInputs.find(
				(event) => event.event_type === 'tool_result'
			);
			for (const stored of [JSON.stringify(persisted), JSON.stringify(published)]) {
				expect(stored).not.toContain('Signed contract');
				expect(stored).not.toContain('sarah@partner.example');
				expect(stored).not.toContain('9takes partnership');
			}
		} finally {
			await harness.publisher.stop();
		}
	});

	it('streams a document changes card without its document text and stores the text whole', async () => {
		// The live stream clips large events. A card whose drafts rode on it would be shown
		// cut off and then refused at Save, so the text stays on the stored row only.
		const harness = createHarness([]);
		const card = {
			card_rail: 'proposal_v1',
			status: 'proposal_ready',
			requires_user_action: true,
			saved: false,
			card_id: '00000000-0000-4000-8000-000000000001',
			kind: 'document_changes',
			client_action: { type: 'proposal_card', card_kind: 'document_changes' },
			model_view: { summary: '13 rewritten' },
			message: 'Needs your choice.',
			card_details: {
				'00000000-0000-4000-8000-000000000002': {
					before: `# Sheet\n\n${'An old question?\n'.repeat(4000)}`,
					after: '# Sheet\n\nThe one open question?',
					kept: [],
					removed: [],
					unsure: []
				}
			}
		};
		harness.readTool.execute.mockResolvedValueOnce({
			result: card,
			executionTimeMs: 90_000,
			tokensConsumed: null,
			affectedEntities: [],
			toolCategory: 'read',
			resultCount: null,
			zeroResult: null,
			requiresUserAction: true
		});
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'read_tool' as const,
							logicalProviderRound: 1,
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							providerToolCallId: 'provider-propose-changes',
							toolName: 'propose_document_changes',
							arguments: { project_id: 'p-1', goal: 'Trim', changes: [] }
						};
					})(),
				continueWithToolResults: vi.fn(() =>
					(async function* () {
						yield { type: 'text_delta', text: 'The drafts are on the card.' } as const;
						yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
					})()
				),
				release: vi.fn()
			}))
		});
		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed'
			});
			const persisted = harness.toolExecutions.persistRead.mock.calls[0]![0].execution
				.result as typeof card;
			expect(persisted.card_details).toEqual(card.card_details);
			const published = JSON.stringify(
				harness.semanticInputs.find((event) => event.event_type === 'tool_result')
			);
			expect(published).toContain('"kind":"document_changes"');
			expect(published).toContain('13 rewritten');
			expect(published).not.toContain('card_details');
			expect(published).not.toContain('An old question?');
			// Nothing was clipped, because nothing large went out (the text alone is 68,000
			// characters).
			expect(published.length).toBeLessThan(8_000);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('preserves successful research when another lookup in the batch fails', async () => {
		const harness = createHarness([]);
		harness.readTool.execute.mockRejectedValueOnce(
			new AgenticChatProviderExecutionError(
				'read_tool_timeout',
				'transient_infra',
				'Timed out'
			)
		);
		const steps = [
			[CALL_TRANSITION_ID, RESULT_TRANSITION_ID],
			[SECOND_CALL_TRANSITION_ID, SECOND_RESULT_TRANSITION_ID]
		].map(([callTransitionId, resultTransitionId], index) => ({
			type: 'read_tool' as const,
			logicalProviderRound: 1,
			callTransitionId: callTransitionId!,
			resultTransitionId: resultTransitionId!,
			providerToolCallId: `research-${index}`,
			toolName: 'web_search',
			arguments: { query: `Vendor ${index} pricing` }
		}));
		const continueWithToolResults = vi.fn(
			({ results }: AgenticChatProviderToolRoundInputV1) => {
				expect(results).toHaveLength(2);
				expect(results[0]).toMatchObject({
					failure: { modelPayload: { error_code: 'read_tool_timeout' } }
				});
				expect(results[1]).toHaveProperty('execution.result');
				return (async function* () {
					yield {
						type: 'text_delta',
						text: 'One source was unavailable; here is what the other returned.'
					} as const;
					yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
				})();
			}
		);
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield* steps;
					})(),
				continueWithToolResults,
				release: vi.fn()
			}))
		});
		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed'
			});
			expect(harness.toolExecutions.persistRead).toHaveBeenCalledOnce();
			expect(harness.toolExecutions.persistFailure).toHaveBeenCalledOnce();
			expect(continueWithToolResults).toHaveBeenCalledOnce();
		} finally {
			await harness.publisher.stop();
		}
	});

	it.each([
		{
			label: 'access denial on a guessed project id',
			failureClass: 'permanent' as const,
			adapterMessage: 'Project not found or access denied',
			modelError: 'Project not found or access denied'
		},
		{
			label: 'a database failure',
			failureClass: 'unknown' as const,
			adapterMessage: 'canceling statement due to statement timeout',
			modelError: 'The read could not be completed.'
		}
	])(
		'feeds a private read that threw ($label) back to the model instead of failing the turn',
		async ({ failureClass, adapterMessage, modelError }) => {
			const harness = createHarness([]);
			harness.readTool.execute.mockRejectedValueOnce(
				new AgenticChatProviderExecutionError(
					'read_tool_execution_failed',
					failureClass,
					adapterMessage
				)
			);
			const continueWithToolResults = vi.fn(
				({ results }: AgenticChatProviderToolRoundInputV1) => {
					expect(results).toHaveLength(1);
					expect(results[0]).toMatchObject({
						toolName: 'get_onto_project_details',
						failure: {
							kind: 'known_execution_failure',
							error: modelError,
							toolCategory: null,
							modelPayload: {
								error: modelError,
								error_code: 'read_tool_execution_failed',
								executed: null,
								retryable: false,
								instruction: expect.stringContaining('Do not repeat this call')
							}
						}
					});
					expect(JSON.stringify(results[0])).not.toContain('statement timeout');
					return (async function* () {
						yield {
							type: 'text_delta',
							text: 'I could not open that project; here is what your loaded context says.'
						} as const;
						yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
					})();
				}
			);
			Object.assign(harness.provider, {
				prepare: vi.fn(async () => ({
					stream: () =>
						(async function* () {
							yield {
								type: 'read_tool',
								logicalProviderRound: 1,
								callTransitionId: CALL_TRANSITION_ID,
								resultTransitionId: RESULT_TRANSITION_ID,
								providerToolCallId: 'provider-guessed-project',
								toolName: 'get_onto_project_details',
								arguments: { project_id: 'da000000-0000-4000-8000-0000000000aa' }
							} as const;
						})(),
					continueWithToolResults,
					release: vi.fn()
				}))
			});
			try {
				await expect(harness.executor.execute(job())).resolves.toMatchObject({
					outcome: 'completed',
					terminalStatus: 'completed'
				});
				expect(continueWithToolResults).toHaveBeenCalledOnce();
				expect(harness.control.recover).not.toHaveBeenCalled();
				expect(harness.toolExecutions.persistRead).not.toHaveBeenCalled();
				expect(harness.toolExecutions.persistFailure).toHaveBeenCalledOnce();
				expect(harness.toolExecutions.persistFailure.mock.calls[0]?.[0]).toMatchObject({
					failureKind: 'read_failure',
					toolName: 'get_onto_project_details',
					error: `read_tool_execution_failed: ${modelError}`
				});
				expect(
					harness.semanticInputs.filter((event) => event.event_type === 'tool_result')
				).toEqual([
					expect.objectContaining({
						event_payload: {
							type: 'tool_result',
							result: expect.objectContaining({
								success: false,
								error: modelError,
								error_code: 'read_tool_execution_failed'
							})
						}
					})
				]);
			} finally {
				await harness.publisher.stop();
			}
		}
	);

	it('feeds a read over the size bound back to the model instead of failing the turn (audit B4)', async () => {
		const harness = createHarness([]);
		harness.readTool.execute.mockRejectedValueOnce(
			new AgenticChatProviderExecutionError(
				'read_tool_result_too_large',
				'permanent',
				'read_tool_result_too_large'
			)
		);
		const tooLarge =
			'The result was too large to return in one read. Ask for less: a narrower filter, one section, or fewer items.';
		const continueWithToolResults = vi.fn(
			({ results }: AgenticChatProviderToolRoundInputV1) => {
				expect(results).toEqual([
					expect.objectContaining({
						toolName: 'get_onto_document_details',
						failure: expect.objectContaining({
							kind: 'known_execution_failure',
							error: tooLarge,
							modelPayload: expect.objectContaining({
								error_code: 'read_tool_result_too_large'
							})
						})
					})
				]);
				return (async function* () {
					yield {
						type: 'text_delta',
						text: 'That document is long; here is one section.'
					} as const;
					yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
				})();
			}
		);
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'read_tool',
							logicalProviderRound: 1,
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							providerToolCallId: 'provider-huge-document',
							toolName: 'get_onto_document_details',
							arguments: { document_id: 'da000000-0000-4000-8000-0000000000ab' }
						} as const;
					})(),
				continueWithToolResults,
				release: vi.fn()
			}))
		});
		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			expect(continueWithToolResults).toHaveBeenCalledOnce();
			expect(harness.control.recover).not.toHaveBeenCalled();
			expect(harness.toolExecutions.persistFailure.mock.calls[0]?.[0]).toMatchObject({
				failureKind: 'read_failure',
				toolName: 'get_onto_document_details',
				error: `read_tool_result_too_large: ${tooLarge}`
			});
			expect(
				harness.semanticInputs.filter((event) => event.event_type === 'tool_result')
			).toEqual([
				expect.objectContaining({
					event_payload: {
						type: 'tool_result',
						result: expect.objectContaining({
							success: false,
							error: tooLarge,
							error_code: 'read_tool_result_too_large'
						})
					}
				})
			]);
		} finally {
			await harness.publisher.stop();
		}
	});

	it.each(['read_tool_not_allowlisted', 'read_tool_context_invalid'])(
		'still fails the turn when a private read is rejected with %s',
		async (code) => {
			const harness = createHarness(
				[
					{
						type: 'read_tool',
						logicalProviderRound: 1,
						callTransitionId: CALL_TRANSITION_ID,
						resultTransitionId: RESULT_TRANSITION_ID,
						providerToolCallId: 'provider-unknown-read',
						toolName: 'get_onto_project_details',
						arguments: { project_id: 'da000000-0000-4000-8000-000000000001' }
					}
				],
				{
					recovery: [
						recoveryReceipt('finalize_failed', { failure_code: 'permanent' }),
						recoveryReceipt('queue_reconciled', {
							status: 'failed',
							failure_code: code
						})
					]
				}
			);
			harness.readTool.execute.mockRejectedValueOnce(
				new AgenticChatProviderExecutionError(code, 'permanent', code)
			);
			try {
				await expect(harness.executor.execute(job())).resolves.toMatchObject({
					outcome: 'failed',
					terminalStatus: 'failed'
				});
				expect(harness.toolExecutions.persistFailure).not.toHaveBeenCalled();
				expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
					failureClass: 'permanent'
				});
			} finally {
				await harness.publisher.stop();
			}
		}
	);

	it('consumes provider text without waiting for each durable delivery', async () => {
		let releasePersistence!: () => void;
		const persistenceGate = new Promise<void>((resolve) => {
			releasePersistence = resolve;
		});
		let providerFinished = false;
		const harness = createHarness([], {
			beforeFlushTextBatches: () => persistenceGate
		});
		const deltas = Array.from({ length: 40 }, () => 'x');
		Object.assign(harness.provider, {
			stream: vi.fn(() =>
				(async function* () {
					for (const text of deltas) yield { type: 'text_delta', text } as const;
					providerFinished = true;
					yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
				})()
			)
		});

		const execution = harness.executor.execute(job());
		await vi.waitFor(() => expect(providerFinished).toBe(true));
		expect(harness.control.finalize).not.toHaveBeenCalled();

		releasePersistence();
		await expect(execution).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed'
		});
		expect(harness.control.finalize).toHaveBeenCalledWith(
			expect.objectContaining({ assistantText: 'x'.repeat(deltas.length) })
		);
		expect(harness.textFlushBatches.flat()).toHaveLength(2);
		await harness.publisher.stop();
	});

	it('consumes provider work after durable lifecycle acceptance while the first delivery is gated', async () => {
		let releaseFirstDelivery!: () => void;
		const firstDeliveryGate = new Promise<void>((resolve) => {
			releaseFirstDelivery = resolve;
		});
		let firstEventGated = false;
		const harness = createHarness([{ type: 'finish', finishedReason: 'stop', usage: null }], {
			beforeBroadcast: async (message) => {
				if (message.kind !== 'event' || firstEventGated) return;
				firstEventGated = true;
				await firstDeliveryGate;
			}
		});

		const execution = harness.executor.execute(job());
		await vi.waitFor(() => {
			expect(firstEventGated).toBe(true);
			expect(harness.semanticInputs).toHaveLength(3);
			expect(harness.provider.stream).toHaveBeenCalledOnce();
		});
		expect(streamBroadcastMessages(harness.broadcastMessages)).toHaveLength(1);
		expect(harness.semanticInputs.map((input) => input.event_type)).toEqual([
			'turn_phase',
			'session',
			'context_usage'
		]);
		// Delivery backlog has already been persisted. It must not reserve
		// additional sequence numbers in the reconciliation projection.
		expect(
			(
				harness.semanticInputs[2]!.projection as {
					semantic_events: Array<{ sequence_index: number }>;
				}
			).semantic_events.map((event) => event.sequence_index)
		).toEqual([1, 2, 3]);

		releaseFirstDelivery();
		await expect(execution).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed'
		});
		await harness.publisher.stop();
	});

	it('overlaps the provider request with the durable prelude but consumes no step before it is accepted', async () => {
		const gates: Array<() => void> = [];
		let gatedPersists = 0;
		const harness = createHarness([], {
			beforePersistSemantic: () =>
				gatedPersists++ < 3
					? new Promise<void>((resolve) => gates.push(resolve))
					: Promise.resolve()
		});
		let providerStarted = false;
		Object.assign(harness.provider, {
			stream: vi.fn(() =>
				(async function* () {
					providerStarted = true;
					yield { type: 'text_delta', text: 'Hello' } as const;
					yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
				})()
			)
		});

		const execution = harness.executor.execute(job());
		// The model request is running while the acknowledgement is still persisting.
		await vi.waitFor(() => {
			expect(providerStarted).toBe(true);
			expect(gates).toHaveLength(1);
		});
		for (const [index, stage] of ['turn_phase', 'session', 'context_usage'].entries()) {
			await vi.waitFor(() => expect(gates).toHaveLength(1));
			expect(harness.textFlushBatches).toHaveLength(0);
			expect(harness.getSequence()).toBe(harness.semanticInputs.length);
			gates.shift()!();
			await vi.waitFor(() => expect(harness.semanticInputs[index]?.event_type).toBe(stage));
		}

		await expect(execution).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed'
		});
		// Same durable order and sequence numbers as a strictly serial prelude.
		expect(harness.semanticInputs.slice(0, 3).map((input) => input.event_type)).toEqual([
			'turn_phase',
			'session',
			'context_usage'
		]);
		expect(normalizedBroadcastEventTypes(harness.broadcastMessages).slice(0, 4)).toEqual([
			'turn_phase',
			'session',
			'context_usage',
			'assistant_text'
		]);
		const firstText = streamBroadcastMessages(harness.broadcastMessages).find(
			(message) => (message.payload as Record<string, unknown>).type === 'text_delta'
		);
		expect((firstText?.payload as Record<string, unknown>).sequence_index).toBe(4);
		await harness.publisher.stop();
	});

	it('fails a prelude persistence rejection as before and aborts the speculative provider request', async () => {
		const harness = createHarness([], {
			promptSnapshot: fixturePromptSnapshot,
			beforePersistSemantic: async (input) => {
				if (input.event_type !== 'session') return;
				throw Object.assign(new Error('stale_generation'), { code: 'P0001' });
			},
			recovery: [
				recoveryReceipt('finalize_failed', { failure_code: 'unknown' }),
				recoveryReceipt('queue_reconciled', { status: 'failed', failure_code: 'unknown' })
			]
		});
		let providerSignal = null as AbortSignal | null;
		let providerStepsConsumed = 0;
		const release = vi.fn();
		Object.assign(harness.provider, {
			prepare: vi.fn(async (input: { signal: AbortSignal }) => {
				providerSignal = input.signal;
				return {
					promptSnapshot: fixturePromptSnapshot,
					stream: () =>
						(async function* () {
							await new Promise<void>((resolve) => {
								if (input.signal.aborted) resolve();
								else input.signal.addEventListener('abort', () => resolve());
							});
							providerStepsConsumed += 1;
							yield { type: 'text_delta', text: 'never applied' } as const;
						})(),
					release
				};
			})
		});

		const result = await harness.executor.execute(job());
		expect(result).toMatchObject({ outcome: 'failed', terminalStatus: 'failed' });
		// Recovery sees the persistence error at the prelude boundary, unchanged
		// by the provider having started, with no provider output applied.
		expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
			failureClass: 'unknown',
			errorMessage: expect.stringContaining('stale_generation')
		});
		expect(harness.textFlushBatches).toHaveLength(0);
		expect(harness.promptSnapshots.persist).not.toHaveBeenCalled();
		expect(release).toHaveBeenCalledOnce();
		// The in-flight model request is cancelled instead of running to completion.
		expect(providerSignal!.aborted).toBe(true);
		await vi.waitFor(() => expect(providerStepsConsumed).toBe(1));
		expect(harness.textFlushBatches).toHaveLength(0);
		await harness.publisher.stop();
	});

	it('cancels during the prelude as before even though the provider request already started', async () => {
		let releaseAck!: () => void;
		const ackGate = new Promise<void>((resolve) => (releaseAck = resolve));
		let ackEntered = false;
		const harness = createHarness([], {
			promptSnapshot: fixturePromptSnapshot,
			beforePersistSemantic: async () => {
				if (ackEntered) return;
				ackEntered = true;
				await ackGate;
			},
			recovery: [
				recoveryReceipt('finalize_cancelled'),
				recoveryReceipt('queue_reconciled', {
					status: 'cancelled',
					failure_code: 'cancelled'
				})
			]
		});
		let providerSignal = null as AbortSignal | null;
		Object.assign(harness.provider, {
			prepare: vi.fn(async (input: { signal: AbortSignal }) => {
				providerSignal = input.signal;
				return {
					promptSnapshot: fixturePromptSnapshot,
					stream: () =>
						(async function* () {
							yield { type: 'text_delta', text: 'never applied' } as const;
							yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
						})(),
					release: vi.fn()
				};
			})
		});

		const execution = harness.executor.execute(job());
		await vi.waitFor(() => expect(ackEntered).toBe(true));
		harness.cancellationController.abort(
			new AgenticChatCancellationError({
				turn_run_id: TURN_RUN_ID,
				execution_generation: EXECUTION_GENERATION,
				signal_id: 'c0000000-0000-4000-8000-00000000000c',
				cancel_reason: 'user_cancelled',
				cancel_source: 'browser',
				cancel_requested_at: '2026-08-03T12:00:00.000Z',
				consumed_at: '2026-08-03T12:00:00.100Z'
			})
		);
		releaseAck();

		await expect(execution).resolves.toMatchObject({
			outcome: 'cancelled',
			terminalStatus: 'cancelled'
		});
		expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
			failureClass: 'cancelled'
		});
		expect(harness.textFlushBatches).toHaveLength(0);
		expect(harness.promptSnapshots.persist).not.toHaveBeenCalled();
		expect(providerSignal!.aborted).toBe(true);
		await harness.publisher.stop();
	});

	// Audit 2026-10-17 B1: the prepared provider's signal used to detach from the
	// turn once `prepare` returned, so a mid-stream model request ran on (billed).
	it.each(['cancellation', 'lease loss', 'turn budget'] as const)(
		'aborts the in-flight model request on %s after preparation returned',
		async (trigger) => {
			const harness = createHarness([], {
				promptSnapshot: fixturePromptSnapshot,
				...(trigger === 'turn budget' ? { providerBudgetMs: 250 } : {}),
				recovery:
					trigger === 'cancellation'
						? [
								recoveryReceipt('finalize_cancelled'),
								recoveryReceipt('queue_reconciled', {
									status: 'cancelled',
									failure_code: 'cancelled'
								})
							]
						: [
								recoveryReceipt('finalize_failed', {
									failure_code: 'timeout_post_start'
								}),
								recoveryReceipt('queue_reconciled', {
									status: 'failed',
									failure_code: 'timeout_post_start'
								})
							]
			});
			let providerSignal = null as AbortSignal | null;
			let abortedWhenPrepareReturned: boolean | null = null;
			let streamingWhenAborted = false;
			Object.assign(harness.provider, {
				prepare: vi.fn(async (input: { signal: AbortSignal }) => {
					providerSignal = input.signal;
					abortedWhenPrepareReturned = input.signal.aborted;
					return {
						promptSnapshot: fixturePromptSnapshot,
						stream: () =>
							(async function* () {
								yield { type: 'text_delta', text: 'partial answer' } as const;
								// Past the prelude: the executor is consuming this pass.
								while (
									harness.textFlushBatches.length === 0 &&
									!input.signal.aborted
								) {
									await new Promise((resolve) => setTimeout(resolve, 1));
								}
								streamingWhenAborted = !input.signal.aborted;
								if (trigger === 'cancellation') {
									harness.cancellationController.abort(
										new AgenticChatCancellationError({
											turn_run_id: TURN_RUN_ID,
											execution_generation: EXECUTION_GENERATION,
											signal_id: 'c0000000-0000-4000-8000-00000000000c',
											cancel_reason: 'user_cancelled',
											cancel_source: 'browser',
											cancel_requested_at: '2026-08-03T12:00:00.000Z',
											consumed_at: '2026-08-03T12:00:00.100Z'
										})
									);
								} else if (trigger === 'lease loss') {
									harness.leaseController.abort(
										new AgenticChatTurnLeaseLostError(
											TURN_RUN_ID,
											EXECUTION_GENERATION,
											{ kind: 'lost', reason: 'lease_expired' }
										)
									);
								}
								// A real client ends only when its request signal aborts.
								await new Promise<void>((resolve) => {
									if (input.signal.aborted) resolve();
									else input.signal.addEventListener('abort', () => resolve());
								});
							})(),
						release: vi.fn()
					};
				})
			});

			try {
				await harness.executor.execute(job());
				expect(abortedWhenPrepareReturned).toBe(false);
				expect(streamingWhenAborted).toBe(true);
				expect(providerSignal!.aborted).toBe(true);
			} finally {
				await harness.publisher.stop();
			}
		}
	);

	it('persists one exact prompt snapshot after the first durable response only', async () => {
		const harness = createHarness(
			[
				{ type: 'text_delta', text: 'first' },
				{ type: 'text_delta', text: ' second' },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{ promptSnapshot: fixturePromptSnapshot }
		);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed'
		});
		expect(harness.promptSnapshots.persist).toHaveBeenCalledOnce();
		expect(harness.promptSnapshots.persist).toHaveBeenCalledWith(
			{
				turnRunId: TURN_RUN_ID,
				userId: USER_ID,
				queueJobId: QUEUE_JOB_ID,
				processingToken: PROCESSING_TOKEN,
				executionGeneration: EXECUTION_GENERATION,
				promptSnapshotId: createStableAgenticChatPromptSnapshotIdV1(TURN_RUN_ID),
				prompt: fixturePromptSnapshot
			},
			expect.any(AbortSignal)
		);
		expect(harness.log.indexOf('prompt_snapshot')).toBeGreaterThan(
			harness.log.indexOf('provider')
		);
		await harness.publisher.stop();
	});

	it('replays the buffered pass without waiting on the prompt snapshot, then joins it before finalizing', async () => {
		const harness = createHarness([], { promptSnapshot: fixturePromptSnapshot });
		let snapshotPersisted = false;
		harness.promptSnapshots.persist.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					setTimeout(() => {
						snapshotPersisted = true;
						resolve({
							outcome: 'persisted',
							snapshotAvailable: true,
							promptSnapshotId: createStableAgenticChatPromptSnapshotIdV1(TURN_RUN_ID)
						});
					}, 120);
				})
		);
		let snapshotPersistedAtFinish: boolean | null = null;
		(harness.provider.prepare as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => ({
			promptSnapshot: fixturePromptSnapshot,
			stream: () =>
				(async function* () {
					yield { type: 'text_delta', text: 'first ' } as const;
					yield { type: 'text_delta', text: 'second' } as const;
					snapshotPersistedAtFinish = snapshotPersisted;
					yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
				})(),
			release: vi.fn()
		}));
		let snapshotPersistedAtFinalize: boolean | null = null;
		const finalize = harness.control.finalize.getMockImplementation()!;
		harness.control.finalize.mockImplementation(async (input) => {
			snapshotPersistedAtFinalize = snapshotPersisted;
			return finalize(input);
		});

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed'
		});
		expect(snapshotPersistedAtFinish).toBe(false);
		expect(snapshotPersistedAtFinalize).toBe(true);
		expect(harness.promptSnapshotErrors).toEqual([]);
		expect(harness.control.finalize).toHaveBeenCalledWith(
			expect.objectContaining({ assistantText: 'first second' })
		);
		await harness.publisher.stop();
	});

	it('reports prompt-snapshot failure without overturning durable response truth', async () => {
		const error = new Error('snapshot database unavailable');
		const harness = createHarness(
			[
				{ type: 'text_delta', text: 'response survives' },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{ promptSnapshot: fixturePromptSnapshot, promptSnapshotError: error }
		);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed'
		});
		expect(harness.promptSnapshotErrors).toEqual([error]);
		expect(harness.control.finalize).toHaveBeenCalledWith(
			expect.objectContaining({ assistantText: 'response survives' })
		);
		await harness.publisher.stop();
	});

	it('finalizes an appended terminal correction with the immutable streamed prefix', async () => {
		const emittedText = 'Done — I marked the task complete.';
		const contractArguments = {
			outcomes: [
				{
					action: 'complete',
					entity_kind: 'task',
					target_ids: ['task-1'],
					required_fields: ['state_key'],
					minimum_successful_effects: 1
				}
			]
		};
		const harness = createHarness([
			{
				type: 'read_tool',
				logicalProviderRound: 1,
				callTransitionId: CALL_TRANSITION_ID,
				resultTransitionId: RESULT_TRANSITION_ID,
				providerToolCallId: 'provider-declare-contract',
				toolName: 'declare_turn_contract',
				arguments: contractArguments
			},
			{ type: 'text_delta', text: emittedText },
			{ type: 'finish', finishedReason: 'stop', usage: null }
		]);
		harness.readTool.execute.mockResolvedValueOnce({
			result: {
				status: 'declared',
				contract: {
					version: 1,
					source: 'declared',
					outcomes: [
						{
							id: 'declared-1',
							action: 'complete',
							entityKind: 'task',
							targetIds: ['task-1'],
							requiredFields: ['state_key'],
							minimumSuccessfulEffects: 1
						}
					]
				}
			},
			executionTimeMs: 0,
			tokensConsumed: null,
			affectedEntities: [],
			toolCategory: 'control',
			resultCount: null,
			zeroResult: null,
			requiresUserAction: false
		});

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed'
		});
		const terminalInput = harness.control.finalize.mock.calls[0]?.[0];
		if (!terminalInput) throw new Error('Terminal correction fixture did not finalize');
		expect(terminalInput.assistantText.startsWith(`${emittedText}\n\n`)).toBe(true);
		// The structural no-change receipt (declared contract, empty write ledger).
		expect(terminalInput.assistantText).toContain('No changes were saved in this turn.');
		await harness.publisher.stop();
	});

	it('commits the delivered project question and its interview progress in the same assistant message', async () => {
		const question = {
			topic: 'first_action',
			question: 'Which chapter will you send?'
		} as const;
		const projectFollowUp = {
			projectId: '22000000-0000-4000-8000-000000000022',
			questions: [question],
			settledTopics: []
		};
		const harness = createHarness([
			{ type: 'text_delta', text: question.question },
			{ type: 'finish', finishedReason: 'stop', usage: null, projectFollowUp }
		]);
		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed'
		});
		expect(harness.control.finalize.mock.calls[0]?.[0]).toMatchObject({
			assistantText: question.question,
			assistantMetadata: { project_follow_up: projectFollowUp }
		});
		await harness.publisher.stop();
	});

	it('suppresses automatic domain writes when the provider disables them while persisting its answer', async () => {
		const harness = createHarness(
			[
				{ type: 'text_delta', text: 'Recommendation: schedule the inspection tomorrow.' },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{
				automaticDomainCapture: 'disabled',
				researchCaptureError: new Error('must not run')
			}
		);
		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed'
		});
		expect(harness.researchCapture!.capture).not.toHaveBeenCalled();
		const terminalInput = harness.control.finalize.mock.calls[0]?.[0];
		expect(terminalInput).toMatchObject({
			status: 'completed',
			assistantText: expect.stringContaining('schedule the inspection tomorrow')
		});
		// The retired `/workflow` prototype's progress capture is gone from ordinary turns.
		expect(terminalInput?.assistantMetadata).not.toHaveProperty('chat_workflow_v1');
		await harness.publisher.stop();
	});

	it('reports deterministic research-capture failure without overturning the completed answer', async () => {
		const error = new Error('research log unavailable');
		const harness = createHarness(
			[
				{
					type: 'read_tool',
					logicalProviderRound: 1,
					callTransitionId: CALL_TRANSITION_ID,
					resultTransitionId: RESULT_TRANSITION_ID,
					providerToolCallId: 'provider-research-search',
					toolName: 'web_search',
					arguments: { query: 'inspection lead times' }
				},
				{
					type: 'read_tool',
					logicalProviderRound: 1,
					callTransitionId: SECOND_CALL_TRANSITION_ID,
					resultTransitionId: SECOND_RESULT_TRANSITION_ID,
					providerToolCallId: 'provider-research-visit',
					toolName: 'web_visit',
					arguments: { url: 'https://example.com/lead-times' }
				},
				{ type: 'text_delta', text: 'completed research answer' },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{ researchCaptureError: error }
		);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed'
		});
		expect(harness.researchCapture?.capture).toHaveBeenCalledOnce();
		expect(harness.researchCaptureErrors).toEqual([error]);
		expect(harness.control.finalize).toHaveBeenCalledWith(
			expect.objectContaining({
				assistantText: 'completed research answer',
				status: 'completed'
			})
		);
		expect(harness.researchCapture!.capture.mock.invocationCallOrder[0]).toBeLessThan(
			harness.control.finalize.mock.invocationCallOrder[0]!
		);
		await harness.publisher.stop();
	});

	it.each([
		['no tool calls', []],
		['one web-research call', ['web_search']],
		['private reads only', ['fixture_project_read', 'fixture_task_read']]
	] as const)(
		'skips the research evidence query for a turn with %s, and still completes',
		async (_label, toolNames) => {
			const transitions = [
				[CALL_TRANSITION_ID, RESULT_TRANSITION_ID],
				[SECOND_CALL_TRANSITION_ID, SECOND_RESULT_TRANSITION_ID]
			] as const;
			const harness = createHarness(
				[
					...toolNames.map((toolName, index) => ({
						type: 'read_tool' as const,
						logicalProviderRound: 1,
						callTransitionId: transitions[index]![0],
						resultTransitionId: transitions[index]![1],
						providerToolCallId: `provider-no-research-${index + 1}`,
						toolName,
						arguments: { query: 'lead times' }
					})),
					{ type: 'text_delta', text: 'answer without research' },
					{ type: 'finish', finishedReason: 'stop', usage: null }
				],
				// The fake would report this error if the capture port were reached.
				{ researchCaptureError: new Error('evidence query must not run') }
			);

			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			expect(harness.researchCapture!.capture).not.toHaveBeenCalled();
			expect(harness.researchCaptureErrors).toEqual([]);
			await harness.publisher.stop();
		}
	);

	it('re-evaluates consumption billing after execution and before terminal finalization', async () => {
		const harness = createHarness([
			{ type: 'text_delta', text: 'accounted answer' },
			{ type: 'finish', finishedReason: 'stop', usage: null }
		]);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed'
		});
		expect(harness.consumptionBilling.evaluate).toHaveBeenCalledOnce();
		expect(harness.consumptionBilling.evaluate).toHaveBeenCalledWith(USER_ID);
		expect(harness.consumptionBilling.evaluate.mock.invocationCallOrder[0]).toBeLessThan(
			harness.control.finalize.mock.invocationCallOrder[0]!
		);
		await harness.publisher.stop();
	});

	it.each(['completed', 'failed', 'cancelled'] as const)(
		'joins current-turn usage before billing on %s',
		async (status) => {
			const harness = createHarness([], {
				recovery:
					status === 'completed'
						? []
						: [
								recoveryReceipt(
									status === 'cancelled'
										? 'finalize_cancelled'
										: 'finalize_failed'
								),
								recoveryReceipt('queue_reconciled', { status })
							]
			});
			let releaseUsage!: () => void;
			let committed = false;
			harness.pendingEffects.forTurn(TURN_RUN_ID).enqueue(
				new Promise<void>((resolve) => {
					releaseUsage = () => {
						committed = true;
						resolve();
					};
				})
			);
			harness.consumptionBilling.evaluate.mockImplementation(async () => {
				expect(committed).toBe(true);
				return {
					userId: USER_ID,
					billingState: 'explorer_active',
					billingTier: 'explorer',
					isFrozen: false,
					projectCount: 1,
					lifetimeCreditsUsed: 10,
					triggerReason: null
				};
			});
			harness.provider.stream.mockImplementation(() =>
				(async function* () {
					yield { type: 'text_delta', text: 'saved answer' } as const;
					if (status === 'cancelled')
						harness.cancellationController.abort(new Error('cancelled'));
					if (status === 'failed')
						throw new AgenticChatProviderExecutionError(
							'provider_failure',
							'permanent',
							'fixture'
						);
					yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
				})()
			);
			const drainSpy = vi.spyOn(harness.pendingEffects, 'drain');
			const execution = harness.executor.execute(job());
			try {
				await vi.waitFor(() => expect(drainSpy).toHaveBeenCalled());
				expect(harness.consumptionBilling.evaluate).not.toHaveBeenCalled();
				expect(harness.control.finalize).not.toHaveBeenCalled();
				expect(harness.control.recover).not.toHaveBeenCalled();
				releaseUsage();
				await expect(execution).resolves.toMatchObject({ terminalStatus: status });
				expect(harness.consumptionBilling.evaluate).toHaveBeenCalled();
			} finally {
				releaseUsage();
				await execution;
				await harness.publisher.stop();
			}
		}
	);

	it('reports consumption-billing failure without overturning terminal truth', async () => {
		const error = new Error('billing gate unavailable');
		const harness = createHarness(
			[
				{ type: 'text_delta', text: 'answer survives billing telemetry failure' },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{ consumptionBillingError: error }
		);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed'
		});
		expect(harness.consumptionBillingErrors).toEqual([error]);
		expect(harness.control.finalize).toHaveBeenCalledOnce();
		await harness.publisher.stop();
	});

	it('does not turn immutable lexical intent into terminal mutation authority', async () => {
		const harness = createHarness([
			{ type: 'text_delta', text: 'I could not complete the write.' },
			{ type: 'finish', finishedReason: 'stop', usage: null }
		]);
		harness.input.load.mockResolvedValueOnce({
			...executionInput,
			requestPayload: {
				...executionInput.requestPayload,
				context: { type: 'project', projectId: '22000000-0000-4000-8000-000000000022' }
			},
			artifact: {
				...executionInput.artifact,
				prepared: {
					...executionInput.artifact.prepared,
					turnIntent: {
						version: 1,
						requiresWrite: true,
						action: 'create',
						entityKind: 'document',
						operations: [{ action: 'create', entityKind: 'document' }],
						source: 'current_message',
						originalRequestText: 'Create a handoff document.',
						originatingTurnRunId: null,
						clearPending: false,
						expectedWriteToolNames: ['create_onto_document']
					}
				}
			}
		} as never);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed'
		});
		expect(harness.control.finalize).toHaveBeenCalledWith(
			expect.objectContaining({
				assistantMetadata: expect.objectContaining({
					outcome_status: 'fulfilled'
				})
			})
		);
		const metadata = harness.control.finalize.mock.calls[0]?.[0].assistantMetadata;
		expect(metadata).not.toHaveProperty('turn_intent');
		expect(metadata).not.toHaveProperty('turn_contract');
		await harness.publisher.stop();
	});

	it('snapshots the prompt of every started turn, even one with no response text', async () => {
		// The write used to wait for the first durable step, which put its
		// exclusive turn-row lock in the same instant as the first tool batch's
		// ownership checks (case 14, 2026-09-21 gate). It now starts before the
		// provider request, so an empty or failed pass still leaves its prompt.
		const harness = createHarness([{ type: 'finish', finishedReason: 'stop', usage: null }], {
			promptSnapshot: fixturePromptSnapshot
		});

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed'
		});
		expect(harness.promptSnapshots.persist).toHaveBeenCalledOnce();
		expect(harness.log.indexOf('prompt_snapshot')).toBeGreaterThan(
			harness.log.indexOf('provider')
		);
		await harness.publisher.stop();
	});

	it('commits and publishes deterministic timing between context and done', async () => {
		const harness = createHarness(
			[
				{ type: 'text_delta', text: 'timed response' },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{ timingClockValues: [100, 110, 120, 150, 150, 150, 160, 190] }
		);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed'
		});
		expect(harness.timingSnapshots).toEqual([
			expect.objectContaining({
				database: expect.objectContaining({
					admittedAt: executionInput.timingBaseline.admittedAt,
					executionStartedAt: '2026-08-03T12:00:00.000Z'
				}),
				preterminal: expect.objectContaining({
					providerAuthorityObservedAtMs: 100,
					firstEventPersistedAt: '2026-08-03T12:00:00.000Z',
					firstEventPersistenceObservedAtMs: 110,
					firstResponsePersistedAt: '2026-08-03T12:00:00.000Z',
					firstResponsePersistenceObservedAtMs: 120,
					providerFinishedAtMs: 150,
					publisherDrainStartedAtMs: 150,
					publisherDrainCompletedAtMs: 150,
					terminalCallStartedAtMs: 160,
					durationsMs: {
						authorityToFirstEventPersistence: 10,
						authorityToFirstResponsePersistence: 20,
						firstResponsePersistenceToProviderFinish: 30,
						authorityToProviderFinish: 50,
						providerFinishToTerminalCall: 10
					}
				}),
				postcallTelemetry: {
					terminalCallCompletedAtMs: 190,
					terminalCall: 30
				}
			})
		]);
		const terminalTypes = streamBroadcastMessages(harness.broadcastMessages)
			.map((message) => (message.payload as Record<string, unknown>).type)
			.filter((type) => type === 'last_turn_context' || type === 'timing' || type === 'done');
		expect(terminalTypes).toEqual(['last_turn_context', 'timing', 'done']);
		expect(
			harness.semanticInputs.some(
				(input) =>
					(input.event_payload as Record<string, unknown>).turn_phase === 'finalizing'
			)
		).toBe(false);
		expect(
			streamBroadcastMessages(harness.broadcastMessages)
				.slice(-4)
				.map((message) => (message.payload as Record<string, unknown>).type)
		).toEqual(['turn_phase', 'last_turn_context', 'timing', 'done']);
		expect(harness.control.finalize.mock.calls[0][0]).toMatchObject({
			finalizingEvent: {
				type: 'turn_phase',
				turn_phase: 'finalizing',
				message: 'Wrapping up…',
				workerProvenance: workerSourceProvenance
			},
			finalizingTransitionId: createStableAgenticChatLifecycleTransitionIdV1({
				turnRunId: TURN_RUN_ID,
				stage: 'finalizing'
			})
		});
		expect(harness.control.finalize).toHaveBeenCalledWith(
			expect.objectContaining({
				timingDraft: expect.objectContaining({
					timing_contract_version: 'agentic_chat_async_v1',
					finished_reason: 'stop',
					phases: expect.objectContaining({
						provider_authority_to_finish_ms: 50,
						provider_finish_to_terminal_call_ms: 10
					})
				}),
				timingTransitionId: createStableAgenticChatLifecycleTransitionIdV1({
					turnRunId: TURN_RUN_ID,
					stage: 'timing'
				})
			})
		);
		await harness.publisher.stop();
	});

	it('retries a rejected timing finalize once without the draft instead of abandoning the turn', async () => {
		const harness = createHarness(
			[
				{ type: 'text_delta', text: 'timed response' },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{ timingClockValues: [100, 110, 120, 150, 150, 150, 160, 190] }
		);
		harness.control.finalize.mockImplementationOnce(async () => {
			throw new Error('agentic_chat_terminal_events_finalize_timing_evidence_mismatch');
		});

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed'
		});
		expect(harness.control.finalize).toHaveBeenCalledTimes(2);
		const firstInput = harness.control.finalize.mock.calls[0][0];
		const retryInput = harness.control.finalize.mock.calls[1][0];
		expect(firstInput.timingDraft).not.toBeNull();
		expect(retryInput.timingDraft).toBeNull();
		expect(retryInput.timingTransitionId).toBeNull();
		expect(retryInput.lastTurnContext).not.toBeNull();
		expect(retryInput.finalizingEvent).toEqual(firstInput.finalizingEvent);
		expect(retryInput.finalizingTransitionId).toBe(firstInput.finalizingTransitionId);
		expect(
			streamBroadcastMessages(harness.broadcastMessages).filter(
				(message) =>
					(message.payload as Record<string, unknown>).turn_phase === 'finalizing'
			)
		).toHaveLength(1);
		expect(retryInput.assistantText).toBe(firstInput.assistantText);
		expect(harness.terminalControlErrors).toEqual([
			expect.objectContaining({
				stage: 'finalize',
				turnRunId: TURN_RUN_ID,
				executionGeneration: EXECUTION_GENERATION
			})
		]);
		await harness.publisher.stop();
	});

	it('honors cancellation winning the atomic lifecycle finalize without publishing finalizing', async () => {
		const harness = createHarness(
			[
				{ type: 'text_delta', text: 'finished answer' },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{
				recovery: [
					recoveryReceipt('finalize_cancelled'),
					recoveryReceipt('queue_reconciled', {
						status: 'cancelled',
						failure_code: 'cancelled'
					})
				]
			}
		);
		harness.control.finalize.mockResolvedValueOnce({
			outcome: 'cancel_requested',
			turn_run_id: TURN_RUN_ID,
			queue_job_id: QUEUE_JOB_ID,
			session_id: SESSION_ID,
			user_id: USER_ID,
			execution_generation: EXECUTION_GENERATION,
			status: 'running',
			cancel_requested_at: '2026-08-03T12:00:00.000Z',
			cancel_reason: 'user_cancelled'
		} as never);
		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'cancelled',
			terminalStatus: 'cancelled',
			queueReconciled: true
		});
		expect(harness.control.finalize).toHaveBeenCalledTimes(2);
		expect(harness.control.finalize.mock.calls[0][0].finalizingEvent).toBeDefined();
		const cancelledInput = harness.control.finalize.mock.calls[1][0];
		expect(cancelledInput).toMatchObject({
			status: 'cancelled',
			assistantText: 'finished answer'
		});
		expect(cancelledInput.finalizingEvent).toBeUndefined();
		expect(cancelledInput.finalizingTransitionId).toBeUndefined();
		expect(
			streamBroadcastMessages(harness.broadcastMessages).some(
				(message) =>
					(message.payload as Record<string, unknown>).turn_phase === 'finalizing'
			)
		).toBe(false);
		await harness.publisher.stop();
	});

	it('reports both terminal-control failures when the timing-stripped retry also fails', async () => {
		const harness = createHarness(
			[
				{ type: 'text_delta', text: 'timed response' },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{
				timingClockValues: [100, 110, 120, 150, 150, 150, 160, 190],
				recovery: [
					{
						outcome: 'queue_reconciled',
						turn_run_id: TURN_RUN_ID,
						queue_job_id: QUEUE_JOB_ID,
						session_id: SESSION_ID,
						user_id: USER_ID,
						execution_generation: EXECUTION_GENERATION,
						status: 'failed'
					}
				]
			}
		);
		harness.control.finalize
			.mockImplementationOnce(async () => {
				throw new Error('agentic_chat_terminal_events_finalize_timing_evidence_mismatch');
			})
			.mockImplementationOnce(async () => {
				throw new Error('terminal finalization retry unavailable');
			});

		const outcome = await harness.executor.execute(job());
		expect(harness.control.finalize).toHaveBeenCalledTimes(2);
		expect(harness.terminalControlErrors.map((report) => report.stage)).toEqual([
			'finalize',
			'finalize_retry'
		]);
		expect(outcome.outcome).not.toBe('completed');
		await harness.publisher.stop();
	});

	it('does not publish done when the committed timing prefix degrades to reconciliation', async () => {
		const harness = createHarness(
			[
				{ type: 'text_delta', text: 'timed response' },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{
				timingClockValues: [100, 110, 120, 150, 150, 150, 160, 190],
				failBroadcastType: 'timing'
			}
		);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed',
			queueReconciled: true
		});
		const terminalTypes = streamBroadcastMessages(harness.broadcastMessages)
			.map((message) => (message.payload as Record<string, unknown>).type)
			.filter((type) => type === 'last_turn_context' || type === 'timing' || type === 'done');
		expect(terminalTypes).toEqual(['last_turn_context', 'timing']);
		await harness.publisher.stop();
	});

	it('keeps queue delay in database time instead of inflating monotonic provider duration', async () => {
		const harness = createHarness(
			[
				{ type: 'text_delta', text: 'queued response' },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{ timingClockValues: [200, 210, 220, 250, 250, 250, 260, 290] }
		);
		const queuedInput = {
			...executionInput,
			timingBaseline: {
				...executionInput.timingBaseline,
				admittedAt: '2026-08-03T11:00:00.000Z',
				startedAt: '2026-08-03T11:00:01.000Z',
				historyCutoffAt: '2026-08-03T11:00:01.000Z'
			}
		};
		harness.input.load.mockResolvedValueOnce(queuedInput);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed'
		});
		expect(harness.timingSnapshots[0]).toMatchObject({
			database: {
				admittedAt: '2026-08-03T11:00:00.000Z',
				workerStartedAt: '2026-08-03T11:59:59.000Z',
				executionStartedAt: '2026-08-03T12:00:00.000Z'
			},
			preterminal: {
				durationsMs: {
					authorityToProviderFinish: 50,
					authorityToFirstResponsePersistence: 20
				}
			}
		});
		expect(
			streamBroadcastMessages(harness.broadcastMessages).some(
				(message) => (message.payload as Record<string, unknown>).type === 'timing'
			)
		).toBe(true);
		await harness.publisher.stop();
	});

	it('does not let observational clock failure change terminal truth', async () => {
		const harness = createHarness(
			[
				{ type: 'text_delta', text: 'clock-safe response' },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{ timingClockValues: [100, 99] }
		);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed',
			queueReconciled: true
		});
		expect(harness.timingSnapshots).toEqual([]);
		expect(harness.control.finalize).toHaveBeenCalledOnce();
		await harness.publisher.stop();
	});

	it('finalizes a failed turn without the error pair when its timing clock is unhealthy', async () => {
		const harness = createHarness([], {
			promptSnapshot: fixturePromptSnapshot,
			timingClockValues: [100, 99],
			recovery: [
				recoveryReceipt('finalize_failed', { failure_code: 'permanent' }),
				recoveryReceipt('queue_reconciled', { status: 'failed' })
			]
		});
		(harness.provider.prepare as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
			stream: () =>
				(async function* () {
					yield { type: 'text_delta', text: 'Partial response.' } as const;
					throw new AgenticChatProviderExecutionError(
						'provider_stream_failed',
						'permanent',
						'Fixture provider failure'
					);
				})(),
			release: vi.fn()
		});

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'failed',
				terminalStatus: 'failed',
				queueReconciled: true
			});
			expect(harness.control.finalize).toHaveBeenCalledOnce();
			expect(harness.control.finalize.mock.calls[0]?.[0]).toMatchObject({
				status: 'failed',
				assistantText: 'Partial response.',
				timingDraft: null,
				timingTransitionId: null,
				publicError: null,
				errorTransitionId: null
			});
			expect(normalizedBroadcastEventTypes(harness.broadcastMessages)).toContain('done');
		} finally {
			await harness.publisher.stop();
		}
	});

	it('keeps projection identity aligned with live receipts when text is still awaiting persistence', async () => {
		let releaseText!: () => void;
		const heldText = new Promise<void>((resolve) => (releaseText = resolve));
		let textStarted = false;
		const harness = createHarness(
			[
				{ type: 'text_delta', text: 'Checking the calendar. ' },
				{
					type: 'read_tool',
					logicalProviderRound: 1,
					callTransitionId: CALL_TRANSITION_ID,
					resultTransitionId: RESULT_TRANSITION_ID,
					providerToolCallId: 'delayed-prefix-call',
					toolName: 'fixture_project_read',
					arguments: { projectId: 'project-1' }
				},
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{
				beforeFlushTextBatches: async () => {
					textStarted = true;
					await heldText;
				}
			}
		);
		try {
			const executing = harness.executor.execute(job());
			await vi.waitFor(() => {
				expect(textStarted).toBe(true);
				expect(harness.publisher.getSnapshot(TURN_RUN_ID).pendingPersistenceEvents).toBe(2);
			});
			// The read may already overlap its queued tool_call, but nothing durable
			// for it happens until that tool_call is persisted behind the held text.
			expect(harness.toolExecutions.persistRead).not.toHaveBeenCalled();
			expect(harness.semanticInputs.map((input) => input.event_type)).not.toContain(
				'tool_result'
			);
			releaseText();
			expect((await executing).outcome).toBe('completed');
			const liveCall = harness.broadcastMessages
				.map((message) => message.payload as Record<string, unknown>)
				.find((event) => event?.type === 'tool_call')!;
			const callProjection = harness.semanticInputs.find(
				(input) => input.event_type === 'tool_call'
			)!.projection as { semantic_events: Array<Record<string, unknown>> };
			const projectedCall = callProjection.semantic_events.find(
				(event) => event.type === 'tool_call'
			)!;
			expect(projectedCall.sequence_index).toBe(5);
			expect(projectedCall.event_id).toBe(liveCall.event_id);
			expect(projectedCall.sequence_index).toBe(liveCall.sequence_index);
			expect(harness.readTool.execute).toHaveBeenCalledOnce();
		} finally {
			releaseText();
			await harness.publisher.stop();
		}
	});

	it('streams capped, ordered tool_progress events from a running read tool before its result', async () => {
		const harness = createHarness([
			{
				type: 'read_tool',
				logicalProviderRound: 1,
				callTransitionId: CALL_TRANSITION_ID,
				resultTransitionId: RESULT_TRANSITION_ID,
				providerToolCallId: 'provider-call-1',
				toolName: 'fixture_project_read',
				arguments: { projectId: 'project-1' }
			},
			{
				type: 'finish',
				finishedReason: 'stop',
				usage: { promptTokens: 10, completionTokens: 4, totalTokens: 14 }
			}
		]);
		harness.readTool.execute.mockImplementationOnce(async (input) => {
			for (let i = 0; i < 20; i += 1)
				input.onProgress?.({ message: `Step ${i}`, data: { kind: 'opened', page: i } });
			return {
				result: { title: 'Fixture project' },
				executionTimeMs: null,
				tokensConsumed: null,
				affectedEntities: [],
				toolCategory: null,
				resultCount: null,
				zeroResult: null,
				requiresUserAction: null
			};
		});

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed'
		});
		const types = harness.semanticInputs.map((event) => event.event_type);
		const progress = harness.semanticInputs.filter(
			(event) => event.event_type === 'tool_progress'
		);
		expect(progress).toHaveLength(AGENTIC_CHAT_MAX_READ_TOOL_PROGRESS_EVENTS);
		expect(types.indexOf('tool_call')).toBeLessThan(types.indexOf('tool_progress'));
		expect(types.lastIndexOf('tool_progress')).toBeLessThan(types.indexOf('tool_result'));
		expect(new Set(progress.map((event) => event.transition_id)).size).toBe(progress.length);
		expect(
			progress.map((event) => (event.event_payload as Record<string, unknown>).step_index)
		).toEqual(Array.from({ length: AGENTIC_CHAT_MAX_READ_TOOL_PROGRESS_EVENTS }, (_, i) => i));
		expect(progress[0]!.event_payload).toEqual({
			type: 'tool_progress',
			tool_call_id: 'provider-call-1',
			tool_name: 'fixture_project_read',
			step_index: 0,
			message: 'Step 0',
			data: { kind: 'opened', page: 0 }
		});
		await harness.publisher.stop();
	});

	it('streams text, executes a read-only tool, persists reconnect-safe projection, and finalizes', async () => {
		const harness = createHarness([
			{ type: 'text_delta', text: 'Hello ' },
			{
				type: 'read_tool',
				logicalProviderRound: 1,
				callTransitionId: CALL_TRANSITION_ID,
				resultTransitionId: RESULT_TRANSITION_ID,
				providerToolCallId: 'provider-call-1',
				toolName: 'fixture_project_read',
				arguments: { projectId: 'project-1' }
			},
			{ type: 'text_delta', text: 'done' },
			{
				type: 'finish',
				finishedReason: 'stop',
				usage: { promptTokens: 10, completionTokens: 4, totalTokens: 14 }
			}
		]);
		harness.readTool.execute.mockResolvedValueOnce({
			result: {
				project: {
					id: 'da000000-0000-4000-8000-000000000001',
					name: 'Fixture project'
				}
			},
			executionTimeMs: null,
			tokensConsumed: null,
			affectedEntities: [],
			toolCategory: null,
			resultCount: null,
			zeroResult: null,
			requiresUserAction: null
		});

		await expect(harness.executor.execute(job())).resolves.toEqual({
			outcome: 'completed',
			turnRunId: TURN_RUN_ID,
			executionGeneration: EXECUTION_GENERATION,
			terminalStatus: 'completed',
			queueReconciled: true
		});
		// The provider request starts right after begin so it overlaps the
		// durable prelude; its first step is consumed only after the prelude.
		expect(harness.log.slice(0, 5)).toEqual([
			'begin',
			'provider',
			'semantic:turn_phase:acknowledged',
			'semantic:session:',
			'semantic:context_usage:'
		]);
		expect(harness.provider.stream).toHaveBeenCalledOnce();
		expect(harness.readTool.execute).toHaveBeenCalledWith(
			expect.objectContaining({
				toolName: 'fixture_project_read',
				arguments: { projectId: 'project-1' },
				executionInput
			})
		);
		expect(
			harness.executionObservationInputs.map(({ eventType, payload }) => ({
				eventType,
				status: payload.status ?? null,
				toolName: payload.tool_name
			}))
		).toEqual([
			{
				eventType: 'tool_execution_started',
				status: null,
				toolName: 'fixture_project_read'
			},
			{
				eventType: 'tool_execution_ended',
				status: 'success',
				toolName: 'fixture_project_read'
			}
		]);
		expect(JSON.stringify(harness.executionObservationInputs)).not.toContain('Fixture project');
		expect(harness.control.finalize).toHaveBeenCalledWith(
			expect.objectContaining({
				status: 'completed',
				assistantText: 'Hello done',
				promptTokens: 10,
				completionTokens: 4,
				totalTokens: 14,
				lastTurnContext: expect.objectContaining({
					summary: 'Hello done',
					data_accessed: ['fixture_project_read'],
					entities: expect.objectContaining({
						projects: [
							expect.objectContaining({
								id: 'da000000-0000-4000-8000-000000000001',
								name: 'Fixture project'
							})
						]
					})
				})
			})
		);
		const toolResultInput = harness.semanticInputs.find(
			(input) => (input.event_payload as Record<string, unknown>)?.type === 'tool_result'
		);
		const toolResultProjection = toolResultInput?.projection as {
			version: string;
			semantic_events: Array<Record<string, unknown>>;
		};
		expect(toolResultProjection.version).toBe('agentic_chat_ui_projection_v1');
		expect(toolResultProjection.semantic_events).toMatchObject([
			{
				type: 'turn_phase',
				turn_phase: 'acknowledged',
				sequence_index: 1,
				event_id: createAgentStreamEventIdV1(TURN_RUN_ID, EXECUTION_GENERATION, 1)
			},
			{
				type: 'session',
				sequence_index: 2,
				event_id: createAgentStreamEventIdV1(TURN_RUN_ID, EXECUTION_GENERATION, 2)
			},
			{
				type: 'context_usage',
				sequence_index: 3,
				event_id: createAgentStreamEventIdV1(TURN_RUN_ID, EXECUTION_GENERATION, 3)
			},
			{
				type: 'tool_call',
				sequence_index: 5,
				event_id: createAgentStreamEventIdV1(TURN_RUN_ID, EXECUTION_GENERATION, 5)
			},
			{
				type: 'tool_result',
				sequence_index: 6,
				event_id: createAgentStreamEventIdV1(TURN_RUN_ID, EXECUTION_GENERATION, 6)
			}
		]);
		expect(
			harness.semanticInputs
				.filter((input) => input.event_type === 'turn_phase')
				.map((input) => ({
					transition_id: input.transition_id,
					event_payload: input.event_payload
				}))
		).toEqual([
			{
				transition_id: createStableAgenticChatLifecycleTransitionIdV1({
					turnRunId: TURN_RUN_ID,
					stage: 'acknowledged'
				}),
				event_payload: {
					type: 'turn_phase',
					turn_phase: 'acknowledged',
					workerProvenance: workerSourceProvenance,
					message: 'Thinking…'
				}
			}
		]);
		expect(
			harness.semanticInputs
				.filter(
					(input) =>
						input.event_type === 'session' || input.event_type === 'context_usage'
				)
				.map((input) => ({
					event_type: input.event_type,
					transition_id: input.transition_id,
					event_payload: input.event_payload
				}))
		).toEqual([
			{
				event_type: 'session',
				transition_id: createStableAgenticChatLifecycleTransitionIdV1({
					turnRunId: TURN_RUN_ID,
					stage: 'session'
				}),
				event_payload: {
					type: 'session',
					session: {
						id: SESSION_ID,
						summary: null,
						agent_metadata: {}
					}
				}
			},
			{
				event_type: 'context_usage',
				transition_id: createStableAgenticChatLifecycleTransitionIdV1({
					turnRunId: TURN_RUN_ID,
					stage: 'context_usage'
				}),
				event_payload: {
					type: 'context_usage',
					usage: executionInput.artifact.prepared.contextUsageSnapshot
				}
			}
		]);
		expect(
			streamBroadcastMessages(harness.broadcastMessages).map(
				(message) => (message.payload as Record<string, unknown>).type
			)
		).toEqual([
			'turn_phase',
			'session',
			'context_usage',
			'text_delta',
			'tool_call',
			'tool_result',
			'text_delta',
			'turn_phase',
			'last_turn_context',
			'timing',
			'done'
		]);
		expect(harness.cancellation.unregisterTurn).toHaveBeenCalledWith(
			TURN_RUN_ID,
			EXECUTION_GENERATION
		);
		await harness.publisher.stop();
	});

	it('keeps tool observations off the critical path and joins them before the terminal fence', async () => {
		const harness = createHarness([
			{
				type: 'read_tool',
				logicalProviderRound: 1,
				callTransitionId: CALL_TRANSITION_ID,
				resultTransitionId: RESULT_TRANSITION_ID,
				providerToolCallId: 'provider-call-1',
				toolName: 'fixture_project_read',
				arguments: { projectId: 'project-1' }
			},
			{ type: 'text_delta', text: 'done' },
			{ type: 'finish', finishedReason: 'stop', usage: null }
		]);
		let settledObservations = 0;
		harness.executionObservations.observe.mockImplementation(async (observation) => {
			harness.executionObservationInputs.push(observation);
			await new Promise((resolve) => setTimeout(resolve, 60));
			settledObservations += 1;
		});
		let settledWhenReadRan = -1;
		let observationsStartedWhenReadRan = -1;
		harness.readTool.execute.mockImplementationOnce(async () => {
			settledWhenReadRan = settledObservations;
			observationsStartedWhenReadRan = harness.executionObservationInputs.length;
			return {
				result: { title: 'Fixture project' },
				executionTimeMs: null,
				tokensConsumed: null,
				affectedEntities: [],
				toolCategory: null,
				resultCount: null,
				zeroResult: null,
				requiresUserAction: null
			};
		});
		let settledAtFinalize = -1;
		const finalize = harness.control.finalize.getMockImplementation()!;
		harness.control.finalize.mockImplementation(async (input) => {
			settledAtFinalize = settledObservations;
			return finalize(input);
		});

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed'
		});
		// The read overlaps its own tool_call write, so it runs before the `started`
		// row, which is issued only once that tool_call is durable (keeping the
		// observation rows identical when a tool_call is never accepted). The
		// read never waits for an observation to settle.
		expect(observationsStartedWhenReadRan).toBe(0);
		expect(settledWhenReadRan).toBe(0);
		// Both rows landed before terminal truth was written.
		expect(
			harness.executionObservationInputs.map((observation) => observation.eventType)
		).toEqual(['tool_execution_started', 'tool_execution_ended']);
		expect(settledAtFinalize).toBe(2);
		await harness.publisher.stop();
	});

	it('keeps rolling v2 artifacts executable without fabricating v3 snapshots', async () => {
		const harness = createHarness([
			{ type: 'text_delta', text: 'legacy artifact' },
			{ type: 'finish', finishedReason: 'stop', usage: null }
		]);
		const {
			sessionSnapshot: _sessionSnapshot,
			contextUsageSnapshot: _contextUsageSnapshot,
			...legacyPrepared
		} = executionInput.artifact.prepared;
		harness.input.load.mockResolvedValueOnce({
			...executionInput,
			artifact: {
				...executionInput.artifact,
				artifactVersion: AGENTIC_CHAT_INPUT_ARTIFACT_VERSION_V2,
				prepared: legacyPrepared
			}
		} as never);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed'
		});
		expect(
			streamBroadcastMessages(harness.broadcastMessages).map(
				(message) => (message.payload as Record<string, unknown>).type
			)
		).toEqual([
			'turn_phase',
			'text_delta',
			'turn_phase',
			'last_turn_context',
			'timing',
			'done'
		]);
		await harness.publisher.stop();
	});

	it('carries an acknowledged tool row into recovery when public result persistence fails', async () => {
		const harness = createHarness(
			[
				{
					type: 'read_tool',
					logicalProviderRound: 1,
					callTransitionId: CALL_TRANSITION_ID,
					resultTransitionId: RESULT_TRANSITION_ID,
					providerToolCallId: 'provider-read-public-failure',
					toolName: 'get_workspace_overview',
					arguments: {}
				}
			],
			{
				failSemanticType: 'tool_result',
				providerBudgetMs: 50,
				publisherConfig: { retryDelayMs: 1 },
				recovery: [
					recoveryReceipt('finalize_failed', { failure_code: 'timeout_post_start' })
				]
			}
		);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'failed',
			terminalStatus: 'failed'
		});
		expect(harness.toolExecutions.persistRead).toHaveBeenCalledOnce();
		expect(harness.control.finalize).toHaveBeenCalledWith(
			expect.objectContaining({
				status: 'failed',
				assistantMetadata: expect.objectContaining({
					tool_round_count: 1,
					tool_call_count: 1
				})
			})
		);
		await harness.publisher.stop();
	});

	it('releases no answer when a deferred memo-result publication fails after ledger acknowledgement', async () => {
		const harness = createHarness([], {
			failSemanticType: 'tool_result',
			providerBudgetMs: 50,
			publisherConfig: { retryDelayMs: 1 },
			recovery: [recoveryReceipt('finalize_failed', { failure_code: 'timeout_post_start' })]
		});
		// The model may continue while the receipt is written (read-only batch),
		// but its answer waits for every earlier receipt to be durable.
		const continueWithToolResults = vi.fn(() =>
			(async function* () {
				yield { type: 'text_delta', text: 'Answer after the memo read.' } as const;
				yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
			})()
		);
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'read_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							providerToolCallId: 'provider-memo-public-failure',
							toolName: 'fixture_project_read',
							arguments: {},
							memoServed: {
								result: {
									served_from_turn_memo: true,
									repeat_read_notice: 'Repeat read: use the earlier result.'
								},
								executionTimeMs: 0,
								tokensConsumed: null,
								affectedEntities: [],
								toolCategory: 'read',
								resultCount: null,
								zeroResult: null,
								requiresUserAction: false
							}
						} as const;
					})(),
				continueWithToolResults,
				release: vi.fn()
			}))
		});

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'failed',
				terminalStatus: 'failed'
			});
			expect(harness.readTool.execute).not.toHaveBeenCalled();
			expect(harness.toolExecutions.persistRead).toHaveBeenCalledOnce();
			expect(harness.textFlushBatches.flat()).toEqual([]);
			expect(harness.control.finalize).toHaveBeenCalledWith(
				expect.objectContaining({
					assistantMetadata: expect.objectContaining({
						tool_round_count: 1,
						tool_call_count: 1
					})
				})
			);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('writes a terminal outcome when a read-tool network call exceeds its local deadline', async () => {
		const harness = createHarness(
			[
				{
					type: 'read_tool',
					logicalProviderRound: 1,
					callTransitionId: CALL_TRANSITION_ID,
					resultTransitionId: RESULT_TRANSITION_ID,
					providerToolCallId: 'provider-read-timeout',
					toolName: 'get_project_overview',
					arguments: { project_id: 'da000000-0000-4000-8000-000000000001' }
				}
			],
			{
				recovery: [
					recoveryReceipt('finalize_failed', { failure_code: 'transient_infra' }),
					recoveryReceipt('queue_reconciled', {
						status: 'failed',
						failure_code: 'read_tool_timeout'
					})
				]
			}
		);
		// S3 swap: the adapter no longer takes a gateway runOp; hang the shared
		// read's first network hop (project summaries) behind the access port.
		let readHangStarted = false;
		const readAdapter = new AgenticChatToolExecutionAdapter({} as never, {
			timeoutMs: 10,
			createAccessAdapter: () => ({
				getActorId: async () => 'a0000000-0000-4000-8000-00000000000a',
				resolveProjectSummaries: () =>
					new Promise<never>(() => {
						readHangStarted = true;
					}),
				assertProjectAccess: async () => {},
				assertEntityAccess: async () => {}
			})
		});
		harness.readTool.execute.mockImplementation(readAdapter.execute.bind(readAdapter));

		const processingJob = job();
		try {
			await expect(harness.executor.execute(processingJob)).resolves.toMatchObject({
				outcome: 'failed',
				terminalStatus: 'failed',
				queueReconciled: true
			});
			expect(readHangStarted).toBe(true);
			expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
				failureClass: 'transient_infra',
				errorMessage: expect.stringContaining('read tool exceeded its 10ms deadline')
			});
			expect(harness.control.finalize).toHaveBeenCalledWith(
				expect.objectContaining({
					status: 'failed',
					failureCode: 'read_tool_timeout'
				})
			);
			expect(
				executionBoundaryLogs(processingJob).map(({ stage, state, error_code }) => ({
					stage,
					state,
					error_code
				}))
			).toEqual([
				{ stage: 'read_op', state: 'started', error_code: undefined },
				{ stage: 'read_op', state: 'failed', error_code: 'read_tool_timeout' }
			]);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('identifies ledger persistence as the failed boundary without logging tool data', async () => {
		const harness = createHarness(
			[
				{
					type: 'read_tool',
					logicalProviderRound: 1,
					callTransitionId: CALL_TRANSITION_ID,
					resultTransitionId: RESULT_TRANSITION_ID,
					providerToolCallId: 'provider-ledger-timeout',
					toolName: 'get_project_overview',
					arguments: { project_id: 'da000000-0000-4000-8000-000000000001' }
				}
			],
			{ recovery: [recoveryReceipt('retry_scheduled')] }
		);
		harness.toolExecutions.persistRead.mockRejectedValueOnce(
			new AgenticChatToolExecutionTimeoutError(10)
		);
		const processingJob = job();

		try {
			await expect(harness.executor.execute(processingJob)).resolves.toMatchObject({
				outcome: 'requeued',
				terminalStatus: null,
				queueReconciled: false
			});
			expect(
				executionBoundaryLogs(processingJob).map(({ stage, state, error_code }) => ({
					stage,
					state,
					error_code
				}))
			).toEqual([
				{ stage: 'read_op', state: 'started', error_code: undefined },
				{ stage: 'read_op', state: 'finished', error_code: undefined },
				{ stage: 'ledger_persist', state: 'started', error_code: undefined },
				{
					stage: 'ledger_persist',
					state: 'failed',
					error_code: 'tool_execution_persist_timeout'
				}
			]);
			for (const boundary of executionBoundaryLogs(processingJob)) {
				expect(boundary).not.toHaveProperty('arguments');
				expect(boundary).not.toHaveProperty('result');
			}
		} finally {
			await harness.publisher.stop();
		}
	});

	it('fails with the ledger error and releases no answer when a memo-served execution is not durable', async () => {
		const harness = createHarness([], {
			recovery: [recoveryReceipt('retry_scheduled')]
		});
		const continueWithToolResults = vi.fn(() =>
			(async function* () {
				yield { type: 'text_delta', text: 'Answer after the memo read.' } as const;
				yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
			})()
		);
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'read_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							providerToolCallId: 'provider-memo-ledger-failure',
							toolName: 'fixture_project_read',
							arguments: {},
							memoServed: {
								result: {
									served_from_turn_memo: true,
									repeat_read_notice: 'Repeat read: use the earlier result.'
								},
								executionTimeMs: 0,
								tokensConsumed: null,
								affectedEntities: [],
								toolCategory: 'read',
								resultCount: null,
								zeroResult: null,
								requiresUserAction: false
							}
						} as const;
					})(),
				continueWithToolResults,
				release: vi.fn()
			}))
		});
		harness.toolExecutions.persistRead.mockRejectedValueOnce(
			new AgenticChatToolExecutionTimeoutError(10)
		);

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'requeued',
				terminalStatus: null
			});
			expect(harness.readTool.execute).not.toHaveBeenCalled();
			expect(harness.toolExecutions.persistRead).toHaveBeenCalledOnce();
			expect(harness.semanticInputs).not.toEqual(
				expect.arrayContaining([expect.objectContaining({ event_type: 'tool_result' })])
			);
			expect(harness.textFlushBatches.flat()).toEqual([]);
			expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
				errorMessage: expect.stringContaining('ledger exceeded its 10ms deadline')
			});
		} finally {
			await harness.publisher.stop();
		}
	});

	it('commits async timing without a done timestamp on a deterministic text-only turn', async () => {
		const harness = createHarness(
			[
				{
					type: 'text_delta',
					text: AGENTIC_CHAT_TEXT_ONLY_SUCCESS_FIXTURE_V1.response.assistantText
				},
				{
					type: 'finish',
					finishedReason:
						AGENTIC_CHAT_TEXT_ONLY_SUCCESS_FIXTURE_V1.response.finishedReason,
					usage: AGENTIC_CHAT_TEXT_ONLY_SUCCESS_FIXTURE_V1.response.usage
				}
			],
			{ promptSnapshot: fixturePromptSnapshot }
		);
		const fixtureExecutionInput = {
			...executionInput,
			requestPayload: {
				...executionInput.requestPayload,
				message: AGENTIC_CHAT_TEXT_ONLY_SUCCESS_FIXTURE_V1.request.message,
				context: { type: AGENTIC_CHAT_TEXT_ONLY_SUCCESS_FIXTURE_V1.request.contextType }
			}
		};
		harness.input.load.mockResolvedValueOnce(fixtureExecutionInput);

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			const terminalInput = harness.control.finalize.mock.calls[0]?.[0];
			if (!terminalInput) throw new Error('Phase 4 worker fixture did not finalize');
			expect(
				(
					streamBroadcastMessages(harness.broadcastMessages)[6]?.payload as Record<
						string,
						unknown
					>
				).timing
			).toMatchObject({
				timing_contract_version: 'agentic_chat_async_v1',
				done_emitted_at: null
			});
		} finally {
			await harness.publisher.stop();
		}
	});

	it('orders durable and public receipts across a deterministic validation repair', async () => {
		const harness = createHarness([]);
		const firstReadExecution = {
			result: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.tool.result,
			executionTimeMs: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.tool.durationMs,
			tokensConsumed: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.tool.tokensConsumed,
			affectedEntities: [],
			toolCategory: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.tool.toolCategory,
			resultCount: null,
			zeroResult: null,
			requiresUserAction: null
		};
		const secondReadExecution = {
			result: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.secondTool.result,
			executionTimeMs: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.secondTool.durationMs,
			tokensConsumed: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.secondTool.tokensConsumed,
			affectedEntities: [],
			toolCategory: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.secondTool.toolCategory,
			resultCount: null,
			zeroResult: null,
			requiresUserAction: null
		};
		const thirdReadExecution = {
			result: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.thirdTool.result,
			executionTimeMs: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.thirdTool.durationMs,
			tokensConsumed: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.thirdTool.tokensConsumed,
			affectedEntities: [],
			toolCategory: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.thirdTool.toolCategory,
			resultCount: null,
			zeroResult: null,
			requiresUserAction: null
		};
		harness.readTool.execute
			.mockResolvedValueOnce(firstReadExecution)
			.mockResolvedValueOnce(secondReadExecution)
			.mockResolvedValueOnce(thirdReadExecution);
		harness.toolExecutions.persistFailure.mockImplementationOnce(async () => {
			harness.log.push('validation_ledger');
		});
		const continueWithToolResults = vi.fn(
			({
				round,
				results
			}: {
				round: number;
				results: ReadonlyArray<{ providerToolCallId: string }>;
			}) => {
				if (round === 2) {
					expect(results.map((result) => result.providerToolCallId)).toEqual([
						AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.tool.callId
					]);
					return (async function* () {
						yield {
							type: 'read_tool',
							callTransitionId: VALIDATION_CALL_TRANSITION_ID,
							resultTransitionId: VALIDATION_RESULT_TRANSITION_ID,
							providerToolCallId:
								AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.validationFailure.callId,
							toolName: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.validationFailure.name,
							arguments:
								AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.validationFailure.arguments,
							validationFailure: {
								error: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.validationFailure
									.error,
								toolCategory:
									AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.validationFailure
										.toolCategory
							}
						} as const;
						harness.log.push('repair_provider');
						yield {
							type: 'read_tool',
							callTransitionId: SECOND_CALL_TRANSITION_ID,
							resultTransitionId: SECOND_RESULT_TRANSITION_ID,
							providerToolCallId:
								AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.secondTool.callId,
							toolName: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.secondTool.name,
							arguments: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.secondTool.arguments
						} as const;
					})();
				}
				if (round === 3) {
					expect(results.map((result) => result.providerToolCallId)).toEqual([
						AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.secondTool.callId
					]);
					return (async function* () {
						yield {
							type: 'read_tool',
							callTransitionId: THIRD_CALL_TRANSITION_ID,
							resultTransitionId: THIRD_RESULT_TRANSITION_ID,
							providerToolCallId:
								AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.thirdTool.callId,
							toolName: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.thirdTool.name,
							arguments: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.thirdTool.arguments
						} as const;
					})();
				}
				expect(round).toBe(4);
				expect(results.map((result) => result.providerToolCallId)).toEqual([
					AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.thirdTool.callId
				]);
				return (async function* () {
					yield {
						type: 'text_delta',
						text: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.response.assistantText
					} as const;
					yield {
						type: 'finish',
						finishedReason:
							AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.response.finishedReason,
						usage: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.response.usage
					} as const;
				})();
			}
		);
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				promptSnapshot: fixturePromptSnapshot,
				stream: () =>
					(async function* () {
						yield {
							type: 'semantic',
							transitionId: 'e0000000-0000-4000-8000-00000000000e',
							phase: 'stream',
							eventType: 'agent_state',
							currentActivity: 'Planning the first step...',
							eventPayload: {
								type: 'agent_state',
								state: 'thinking',
								contextType: 'global',
								details: 'Planning the first step...',
								activity_visibility: 'activity_log'
							}
						} as const;
						yield {
							type: 'read_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							providerToolCallId: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.tool.callId,
							toolName: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.tool.name,
							arguments: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.tool.arguments
						} as const;
					})(),
				continueWithToolResults,
				release: vi.fn()
			}))
		});
		const fixtureExecutionInput = {
			...executionInput,
			requestPayload: {
				...executionInput.requestPayload,
				message: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.request.message,
				context: { type: AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.request.contextType }
			}
		};
		harness.input.load.mockResolvedValueOnce(fixtureExecutionInput);

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			const terminalInput = harness.control.finalize.mock.calls[0]?.[0];
			if (!terminalInput) throw new Error('Phase 4 read-only fixture did not finalize');
			expect(continueWithToolResults).toHaveBeenCalledTimes(3);
			expect(harness.readTool.execute).toHaveBeenCalledTimes(3);
			expect(
				harness.toolExecutions.persistRead.mock.calls.map(([input]) => [
					input.sequenceIndex,
					input.toolName
				])
			).toEqual([
				[1, AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.tool.name],
				[3, AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.secondTool.name],
				[4, AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.thirdTool.name]
			]);
			expect(
				harness.toolExecutions.persistFailure.mock.calls.map(([input]) => [
					input.sequenceIndex,
					input.toolName
				])
			).toEqual([[2, AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.validationFailure.name]]);
			expect(
				harness.semanticInputs.find((input) => {
					const payload = input.event_payload as { result?: { tool_call_id?: string } };
					return (
						payload.result?.tool_call_id ===
						AGENTIC_CHAT_READ_ONLY_TOOL_FIXTURE_V1.validationFailure.callId
					);
				})?.event_payload
			).toMatchObject({
				result: {
					success: false,
					result: { execution_status: 'not_executed', failure_kind: 'validation' }
				}
			});
			const firstPublicResultIndex = harness.log.indexOf('semantic:tool_result:');
			const validationPublicResultIndex = harness.log.indexOf(
				'semantic:tool_result:',
				firstPublicResultIndex + 1
			);
			expect(harness.log.indexOf('validation_ledger')).toBeLessThan(
				validationPublicResultIndex
			);
			expect(validationPublicResultIndex).toBeLessThan(
				harness.log.indexOf('repair_provider')
			);
			expect(terminalInput.assistantMetadata).toMatchObject({
				tool_round_count: 4,
				tool_call_count: 4
			});
			expect(
				streamBroadcastMessages(harness.broadcastMessages).map(
					(message) => (message.payload as Record<string, unknown>).type
				)
			).toEqual([
				'turn_phase',
				'session',
				'context_usage',
				'agent_state',
				'tool_call',
				'tool_result',
				'tool_call',
				'tool_result',
				'tool_call',
				'tool_result',
				'context_shift',
				'tool_call',
				'tool_result',
				'text_delta',
				'turn_phase',
				'last_turn_context',
				'timing',
				'done'
			]);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('routes the deterministic mutating-tool fixture through the effect boundary', async () => {
		const fixture = AGENTIC_CHAT_MUTATING_TOOL_FIXTURE_V1;
		const harness = createHarness(
			[
				{
					type: 'semantic',
					transitionId: 'e3000000-0000-4000-8000-00000000003e',
					phase: 'stream',
					eventType: 'agent_state',
					currentActivity: 'Planning the first step...',
					eventPayload: {
						type: 'agent_state',
						state: 'thinking',
						contextType: fixture.request.contextType,
						details: 'Planning the first step...',
						activity_visibility: 'activity_log'
					}
				},
				{
					type: 'mutating_tool',
					logicalProviderRound: 1,
					callTransitionId: CALL_TRANSITION_ID,
					resultTransitionId: RESULT_TRANSITION_ID,
					logicalOperationId: fixture.tool.logicalOperationId,
					providerToolCallId: fixture.tool.callId,
					toolName: fixture.tool.name,
					operationName: fixture.tool.operationName,
					arguments: fixture.tool.arguments,
					downstreamIdempotencySupported: fixture.tool.downstreamIdempotencySupported
				},
				{ type: 'text_delta', text: fixture.response.assistantText },
				{
					type: 'finish',
					finishedReason: fixture.response.finishedReason,
					usage: fixture.response.usage
				}
			],
			{ promptSnapshot: fixturePromptSnapshot }
		);
		const stable = createStableAgenticChatEffectIdentityV1({
			turnRunId: TURN_RUN_ID,
			logicalOperationId: fixture.tool.logicalOperationId,
			toolName: fixture.tool.name,
			operationName: fixture.tool.operationName,
			arguments: fixture.tool.arguments
		});
		const effectReceipt = (overrides: Record<string, unknown> = {}) => ({
			effectId: stable.effectId,
			turnRunId: TURN_RUN_ID,
			executionGeneration: EXECUTION_GENERATION,
			sessionId: SESSION_ID,
			userId: USER_ID,
			state: 'reserved',
			downstreamIdempotencySupported: fixture.tool.downstreamIdempotencySupported,
			downstreamReceipt: null,
			startedAt: null,
			finishedAt: null,
			outcome: 'reserved',
			invokeAdapter: false,
			...overrides
		});
		const effectControl = {
			reserve: vi.fn(async () => effectReceipt()),
			begin: vi.fn(async () =>
				effectReceipt({
					state: 'started',
					startedAt: fixture.clockIso,
					outcome: 'started',
					invokeAdapter: true
				})
			),
			reconcile: vi.fn(async (input: { targetState: string; downstreamReceipt: unknown }) =>
				effectReceipt({
					state: input.targetState,
					startedAt: fixture.clockIso,
					finishedAt: fixture.clockIso,
					downstreamReceipt: input.downstreamReceipt,
					outcome: 'reconciled'
				})
			)
		};
		const runGateway = vi.fn(async () => ({
			ok: true,
			data: {
				task: {
					...fixture.tool.result.task,
					project_name: 'Fixture project'
				}
			},
			entityKind: 'task',
			entityId: fixture.tool.result.task.id,
			entityProjectId: fixture.tool.result.task.project_id,
			entityTitle: fixture.tool.result.task.title
		}));
		const mutatingTool = new AgenticChatTableMutationAdapter({} as never, {
			runGateway: runGateway as never,
			taskSync: { syncTaskEvents: vi.fn() } as never
		});
		const mutatingToolExecute = vi.spyOn(mutatingTool, 'execute');
		const realMutation = new AgenticChatMutationExecutor({
			control: effectControl as never,
			mutatingTool
		});
		harness.mutation.execute.mockImplementation((input) => realMutation.execute(input));

		const ledgerRpc = vi.fn((name: string, args: Record<string, unknown>) => {
			expect(name).toBe('persist_agentic_chat_mutation_tool_execution');
			const response = Promise.resolve({
				data: {
					outcome: 'persisted',
					turn_run_id: TURN_RUN_ID,
					queue_job_id: QUEUE_JOB_ID,
					session_id: SESSION_ID,
					user_id: USER_ID,
					execution_generation: EXECUTION_GENERATION,
					tool_execution_id: args.p_tool_execution_id,
					effect_id: args.p_effect_id,
					sequence_index: args.p_sequence_index,
					provider_tool_call_id: args.p_provider_tool_call_id,
					tool_name: args.p_tool_name,
					message_id: null,
					created_at: fixture.clockIso
				},
				error: null
			}) as Promise<{ data: unknown; error: null }> & {
				abortSignal?: (signal: AbortSignal) => Promise<{ data: unknown; error: null }>;
			};
			response.abortSignal = () => response;
			return response;
		});
		const realLedger = new SupabaseAgenticChatToolExecutionAdapter({ rpc: ledgerRpc });
		harness.toolExecutions.persistMutation.mockImplementation(async (input, signal) => {
			harness.log.push('mutation_ledger');
			await realLedger.persistMutation(input, signal);
		});

		const fixtureExecutionInput = {
			...executionInput,
			requestPayload: {
				...executionInput.requestPayload,
				message: fixture.request.message,
				context: {
					type: fixture.request.contextType,
					entityId: fixture.request.entityId
				}
			},
			artifact: {
				...executionInput.artifact,
				prepared: {
					...executionInput.artifact.prepared,
					toolSurface: {
						surfaceProfile: 'test_fixture_mutation',
						toolNames: [fixture.tool.name],
						definitions: [
							{
								type: 'function',
								function: {
									name: fixture.tool.name,
									description: 'Update a task.',
									parameters: { type: 'object', properties: {} }
								}
							}
						]
					}
				}
			}
		};
		harness.input.load.mockResolvedValueOnce(fixtureExecutionInput);

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			const terminalInput = harness.control.finalize.mock.calls[0]?.[0];
			if (!terminalInput) throw new Error('Phase 4 mutation fixture did not finalize');
			const persistedMutation = harness.toolExecutions.persistMutation.mock.calls[0]?.[0];
			if (!persistedMutation) throw new Error('Phase 4 mutation fixture was not persisted');
			expect(effectControl.reserve).toHaveBeenCalledOnce();
			expect(effectControl.begin).toHaveBeenCalledOnce();
			expect(effectControl.reconcile).toHaveBeenCalledWith(
				expect.objectContaining({
					targetState: 'succeeded',
					downstreamReceipt: fixture.tool.result
				})
			);
			expect(mutatingToolExecute).toHaveBeenCalledOnce();
			expect(mutatingToolExecute).toHaveBeenCalledWith(
				expect.objectContaining({
					effectId: stable.effectId,
					downstreamIdempotencyKey: stable.downstreamIdempotencyKey
				})
			);
			expect(ledgerRpc).toHaveBeenCalledOnce();
			expect(ledgerRpc.mock.calls[0]?.[1]).toMatchObject({
				p_effect_id: stable.effectId,
				p_operation_name: fixture.tool.operationName,
				p_affected_entities: fixture.tool.affectedEntities,
				p_execution_time_ms: expect.any(Number)
			});
		} finally {
			await harness.publisher.stop();
		}
	});

	it("writes every round's read receipts in order before the turn finalizes", async () => {
		const harness = createHarness([]);
		const continueWithToolResults = vi.fn(({ round }: { round: number }) => {
			if (round === 2) {
				return (async function* () {
					yield {
						type: 'read_tool',
						callTransitionId: SECOND_CALL_TRANSITION_ID,
						resultTransitionId: SECOND_RESULT_TRANSITION_ID,
						providerToolCallId: 'provider-round-read-2',
						toolName: 'fixture_task_read',
						arguments: { taskId: 'db000000-0000-4000-8000-000000000002' }
					} as const;
				})();
			}
			return (async function* () {
				yield { type: 'text_delta', text: 'Both fixtures are ready.' } as const;
				yield {
					type: 'finish',
					finishedReason: 'stop',
					usage: { promptTokens: 12, completionTokens: 5, totalTokens: 17 }
				} as const;
			})();
		});
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'read_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							providerToolCallId: 'provider-round-read-1',
							toolName: 'fixture_project_read',
							arguments: { projectId: 'da000000-0000-4000-8000-000000000001' }
						} as const;
					})(),
				continueWithToolResults,
				release: vi.fn()
			}))
		});

		const processingJob = job();
		try {
			await expect(harness.executor.execute(processingJob)).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			// One admission claim plus one fence reclaim per read round.
			expect(harness.control.claim).toHaveBeenCalledTimes(3);
			const boundaries = executionBoundaryLogs(processingJob);
			// Each read's receipts keep their order (ledger row, then public result);
			// the next round no longer waits for them.
			for (const providerToolCallId of ['provider-round-read-1', 'provider-round-read-2']) {
				expect(
					boundaries
						.filter((boundary) => boundary.provider_tool_call_id === providerToolCallId)
						.filter((boundary) => boundary.stage !== 'tool_round')
						.map(({ stage, state }) => `${stage}:${state}`)
				).toEqual([
					'read_op:started',
					'read_op:finished',
					'ledger_persist:started',
					'ledger_persist:finished',
					'tool_result_publish:started',
					'tool_result_publish:finished'
				]);
			}
			expect(boundaries.filter(({ stage }) => stage === 'tool_round')).toHaveLength(2);
			// Round 1's public result lands before round 2's tool call.
			expect(
				harness.semanticInputs
					.map((input) => input.event_type)
					.filter((type) => type === 'tool_call' || type === 'tool_result')
			).toEqual(['tool_call', 'tool_result', 'tool_call', 'tool_result']);
			expect(
				harness.toolExecutions.persistRead.mock.calls.map(([input]) => input.sequenceIndex)
			).toEqual([1, 2]);
			expect(harness.control.finalize).toHaveBeenCalledWith(
				expect.objectContaining({
					assistantMetadata: expect.objectContaining({
						tool_round_count: 2,
						tool_call_count: 2
					})
				})
			);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('continues one mixed read/write round only after both ordered receipts are durable and public', async () => {
		const harness = createHarness([]);
		const invalidateReadMemo = vi.fn(() => harness.log.push('read_memo_invalidated'));
		harness.toolExecutions.persistRead.mockImplementationOnce(async () => {
			harness.log.push('read_ledger');
		});
		harness.mutation.execute.mockImplementationOnce(async () => {
			harness.log.push('mutation_adapter');
			return {
				effectId: EFFECT_ID,
				canonicalArgumentHash: 'a'.repeat(64),
				downstreamIdempotencyKey: `chat-effect:${EFFECT_ID}`,
				downstreamReceipt: { mutationId: 'fixture-mutation-1' },
				replayed: false
			};
		});
		const continueWithToolResults = vi.fn(
			({ results }: { results: ReadonlyArray<Record<string, unknown>> }) => {
				harness.log.push('continuation');
				expect(results.map((result) => result.providerToolCallId)).toEqual([
					'provider-mixed-read',
					'provider-mixed-write'
				]);
				expect(results[0]).not.toHaveProperty('mutation');
				expect(results[1]).toMatchObject({
					mutation: {
						effectId: EFFECT_ID,
						logicalOperationId: LOGICAL_OPERATION_ID,
						operationName: 'onto.task.update',
						replayed: false
					}
				});
				return (async function* () {
					yield { type: 'text_delta', text: 'The mixed round is complete.' } as const;
					yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
				})();
			}
		);
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'read_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							providerToolCallId: 'provider-mixed-read',
							toolName: 'fixture_project_read',
							arguments: { projectId: 'da000000-0000-4000-8000-000000000001' }
						} as const;
						yield {
							type: 'mutating_tool',
							callTransitionId: SECOND_CALL_TRANSITION_ID,
							resultTransitionId: SECOND_RESULT_TRANSITION_ID,
							logicalOperationId: LOGICAL_OPERATION_ID,
							providerToolCallId: 'provider-mixed-write',
							toolName: 'update_onto_task',
							operationName: 'onto.task.update',
							arguments: {
								task_id: 'db000000-0000-4000-8000-000000000002',
								state_key: 'in_progress'
							},
							downstreamIdempotencySupported: false
						} as const;
					})(),
				continueWithToolResults,
				invalidateReadMemo,
				release: vi.fn()
			}))
		});

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			expect(invalidateReadMemo).toHaveBeenCalledOnce();
			expect(harness.log.indexOf('read_memo_invalidated')).toBeLessThan(
				harness.log.indexOf('mutation_adapter')
			);
			expect(harness.log.indexOf('read_ledger')).toBeLessThan(
				harness.log.indexOf('continuation')
			);
			expect(harness.log.indexOf('mutation_ledger')).toBeLessThan(
				harness.log.indexOf('continuation')
			);
			const publicResultIndices = harness.log
				.map((entry, index) => ({ entry, index }))
				.filter(({ entry }) => entry === 'semantic:tool_result:')
				.map(({ index }) => index);
			expect(publicResultIndices).toHaveLength(2);
			expect(publicResultIndices[1]).toBeLessThan(harness.log.indexOf('continuation'));
			expect(harness.control.finalize).toHaveBeenCalledWith(
				expect.objectContaining({
					assistantMetadata: expect.objectContaining({
						tool_round_count: 1,
						tool_call_count: 2
					})
				})
			);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('advances read invalidation telemetry only after a committed mutation', async () => {
		const harness = createHarness([], {
			maxToolConcurrency: 3,
			concurrentReadsEnabled: true,
			concurrentMutationsEnabled: true
		});
		const continueWithToolResults = vi.fn(() =>
			(async function* () {
				yield { type: 'text_delta', text: 'The update was verified.' } as const;
				yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
			})()
		);
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							logicalProviderRound: 1,
							type: 'read_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							providerToolCallId: 'provider-read-before-write',
							toolName: 'fixture_project_read',
							arguments: { project_id: SHIFT_PROJECT_ID },
							scheduling: { callRef: 'before', after: [] }
						} as const;
						yield {
							logicalProviderRound: 1,
							type: 'mutating_tool',
							callTransitionId: SECOND_CALL_TRANSITION_ID,
							resultTransitionId: SECOND_RESULT_TRANSITION_ID,
							logicalOperationId: LOGICAL_OPERATION_ID,
							providerToolCallId: 'provider-write-between-reads',
							toolName: 'update_onto_task',
							operationName: 'onto.task.update',
							arguments: {
								task_id: 'db000000-0000-4000-8000-000000000002',
								state_key: 'in_progress'
							},
							downstreamIdempotencySupported: false,
							scheduling: { callRef: 'write', after: ['before'] }
						} as const;
						yield {
							logicalProviderRound: 1,
							type: 'read_tool',
							callTransitionId: THIRD_CALL_TRANSITION_ID,
							resultTransitionId: THIRD_RESULT_TRANSITION_ID,
							providerToolCallId: 'provider-read-after-write',
							toolName: 'fixture_project_read',
							arguments: { project_id: SHIFT_PROJECT_ID },
							scheduling: { callRef: 'after', after: ['write'] }
						} as const;
					})(),
				continueWithToolResults,
				invalidateReadMemo: vi.fn(),
				release: vi.fn()
			}))
		});

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			const ended = harness.executionObservationInputs
				.filter((observation) => observation.eventType === 'tool_execution_ended')
				.sort(
					(left, right) =>
						Number(left.payload.sequence_index) - Number(right.payload.sequence_index)
				);
			expect(
				ended.map((observation) => ({
					class: observation.payload.execution_class,
					epoch: observation.payload.read_epoch,
					status: observation.payload.status
				}))
			).toEqual([
				{ class: 'evidence_read', epoch: 0, status: 'success' },
				{ class: 'mutation', epoch: 0, status: 'success' },
				{ class: 'evidence_read', epoch: 1, status: 'success' }
			]);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('invalidates provider read memo before a mutation that fails uncertain', async () => {
		const harness = createHarness([], {
			recovery: [
				recoveryReceipt('finalize_failed', { failure_code: 'uncertain_external_commit' }),
				recoveryReceipt('queue_reconciled', {
					status: 'failed',
					failure_code: 'uncertain_external_commit'
				})
			]
		});
		const invalidateReadMemo = vi.fn();
		const continueWithToolResults = vi.fn();
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'mutating_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							logicalOperationId: LOGICAL_OPERATION_ID,
							providerToolCallId: 'provider-uncertain-write',
							toolName: 'update_onto_task',
							operationName: 'onto.task.update',
							arguments: {
								task_id: 'db000000-0000-4000-8000-000000000002',
								state_key: 'in_progress'
							},
							downstreamIdempotencySupported: false
						} as const;
					})(),
				continueWithToolResults,
				invalidateReadMemo,
				release: vi.fn()
			}))
		});
		harness.mutation.execute.mockRejectedValueOnce(
			new AgenticChatEffectExecutionError(
				'uncertain_external_commit',
				EFFECT_ID,
				'connection closed after possible commit'
			)
		);

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'failed',
				terminalStatus: 'failed'
			});
			expect(invalidateReadMemo).toHaveBeenCalledOnce();
			expect(harness.mutation.execute).toHaveBeenCalledOnce();
			// The irreversible boundary checks the turn's lease before it writes.
			expect(harness.mutation.execute.mock.calls[0]?.[0]).toMatchObject({
				lease: expect.objectContaining({ isFresh: harness.leaseIsFresh })
			});
			expect(continueWithToolResults).not.toHaveBeenCalled();
		} finally {
			await harness.publisher.stop();
		}
	});

	it('continues after a known failed mutation only after its failed row is durable and public', async () => {
		const harness = createHarness([]);
		const invalidateReadMemo = vi.fn();
		harness.toolExecutions.persistFailure.mockImplementationOnce(async () => {
			harness.log.push('known_failure_ledger');
		});
		harness.mutation.execute.mockRejectedValueOnce(
			new AgenticChatEffectExecutionError('permanent', EFFECT_ID, 'Task not found')
		);
		const mutationArguments = {
			task_id: 'db000000-0000-4000-8000-000000000002',
			state_key: 'in_progress'
		};
		const continueWithToolResults = vi.fn((input: AgenticChatProviderToolRoundInputV1) => {
			harness.log.push('known_failure_continuation');
			expect(input).toEqual({
				round: 2,
				results: [
					{
						providerToolCallId: 'provider-known-failed-write',
						toolName: 'update_onto_task',
						arguments: mutationArguments,
						failure: {
							kind: 'known_execution_failure',
							error: 'Task not found',
							toolCategory: 'ontology_action',
							modelPayload: { error: 'Task not found' }
						}
					}
				]
			});
			return (async function* () {
				yield { type: 'text_delta', text: 'I could not find that task.' } as const;
				yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
			})();
		});
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'mutating_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							logicalOperationId: LOGICAL_OPERATION_ID,
							providerToolCallId: 'provider-known-failed-write',
							toolName: 'update_onto_task',
							operationName: 'onto.task.update',
							arguments: mutationArguments,
							downstreamIdempotencySupported: false
						} as const;
					})(),
				continueWithToolResults,
				invalidateReadMemo,
				release: vi.fn()
			}))
		});

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			expect(invalidateReadMemo).toHaveBeenCalledOnce();
			expect(harness.toolExecutions.persistMutation).not.toHaveBeenCalled();
			expect(harness.toolExecutions.persistFailure).toHaveBeenCalledWith(
				expect.objectContaining({
					sequenceIndex: 1,
					providerToolCallId: 'provider-known-failed-write',
					toolName: 'update_onto_task',
					arguments: mutationArguments,
					toolCategory: 'ontology_action',
					error: 'Task not found'
				}),
				expect.any(AbortSignal)
			);
			const publicResultIndex = harness.log.indexOf('semantic:tool_result:');
			expect(harness.log.indexOf('known_failure_ledger')).toBeLessThan(publicResultIndex);
			expect(publicResultIndex).toBeLessThan(
				harness.log.indexOf('known_failure_continuation')
			);
			expect(harness.semanticInputs).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						event_type: 'tool_result',
						event_payload: expect.objectContaining({
							result: expect.objectContaining({
								tool_call_id: 'provider-known-failed-write',
								success: false,
								error: 'Task not found',
								effect_id: EFFECT_ID
							})
						})
					})
				])
			);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('skips an explicit dependency after a durable known mutation failure', async () => {
		const harness = createHarness([], {
			concurrentReadsEnabled: true,
			concurrentMutationsEnabled: true
		});
		harness.mutation.execute.mockRejectedValueOnce(
			new AgenticChatEffectExecutionError('permanent', EFFECT_ID, 'Task not found')
		);
		const continueWithToolResults = vi.fn(
			({ results }: AgenticChatProviderToolRoundInputV1) => {
				expect(results).toEqual([
					expect.objectContaining({
						providerToolCallId: 'failed-prerequisite',
						failure: expect.objectContaining({ kind: 'known_execution_failure' })
					}),
					expect.objectContaining({
						providerToolCallId: 'blocked-dependent',
						failure: expect.objectContaining({
							kind: 'dependency_failed',
							modelPayload: expect.objectContaining({
								blocked_by_provider_tool_call_ids: ['failed-prerequisite']
							})
						})
					})
				]);
				return (async function* () {
					yield { type: 'text_delta', text: 'The prerequisite failed.' } as const;
					yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
				})();
			}
		);
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'mutating_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							logicalOperationId: LOGICAL_OPERATION_ID,
							providerToolCallId: 'failed-prerequisite',
							toolName: 'update_onto_task',
							operationName: 'onto.task.update',
							arguments: { task_id: 'task-a', state_key: 'done' },
							downstreamIdempotencySupported: false,
							scheduling: { callRef: 'first', after: [] }
						} as const;
						yield {
							type: 'read_tool',
							callTransitionId: SECOND_CALL_TRANSITION_ID,
							resultTransitionId: SECOND_RESULT_TRANSITION_ID,
							providerToolCallId: 'blocked-dependent',
							toolName: 'fixture_task_read',
							arguments: { task_id: 'task-a' },
							scheduling: { callRef: 'second', after: ['first'] }
						} as const;
					})(),
				continueWithToolResults,
				invalidateReadMemo: vi.fn(),
				release: vi.fn()
			}))
		});

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed'
			});
			expect(harness.readTool.execute).not.toHaveBeenCalled();
			expect(
				harness.toolExecutions.persistFailure.mock.calls.map(([input]) => [
					input.sequenceIndex,
					input.providerToolCallId
				])
			).toEqual([
				[1, 'failed-prerequisite'],
				[2, 'blocked-dependent']
			]);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('persists parallel provider reads in order and publishes both results before the answer', async () => {
		const harness: ReturnType<typeof createHarness> = createHarness([], {
			beforeFlushTextBatches: async () => {
				harness.log.push('text_flush');
			}
		});
		const continueWithToolResults = vi.fn(
			({ results }: { results: ReadonlyArray<{ providerToolCallId: string }> }) => {
				harness.log.push('continuation');
				expect(results.map(({ providerToolCallId }) => providerToolCallId)).toEqual([
					'provider-parallel-read-1',
					'provider-parallel-read-2'
				]);
				return (async function* () {
					yield { type: 'text_delta', text: 'Both parallel reads are ready.' } as const;
					yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
				})();
			}
		);
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'read_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							providerToolCallId: 'provider-parallel-read-1',
							toolName: 'fixture_project_read',
							arguments: { marker: 'first' }
						} as const;
						yield {
							type: 'read_tool',
							callTransitionId: SECOND_CALL_TRANSITION_ID,
							resultTransitionId: SECOND_RESULT_TRANSITION_ID,
							providerToolCallId: 'provider-parallel-read-2',
							toolName: 'fixture_task_read',
							arguments: { marker: 'second' }
						} as const;
					})(),
				continueWithToolResults,
				release: vi.fn()
			}))
		});

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			expect(
				harness.readTool.execute.mock.calls.map(([input]) => [
					input.providerToolCallId,
					input.toolName
				])
			).toEqual([
				['provider-parallel-read-1', 'fixture_project_read'],
				['provider-parallel-read-2', 'fixture_task_read']
			]);
			expect(
				harness.toolExecutions.persistRead.mock.calls.map(([input]) => [
					input.sequenceIndex,
					input.providerToolCallId
				])
			).toEqual([
				[1, 'provider-parallel-read-1'],
				[2, 'provider-parallel-read-2']
			]);
			const publicResultIndexes = harness.log
				.map((entry, index) => ({ entry, index }))
				.filter(({ entry }) => entry === 'semantic:tool_result:')
				.map(({ index }) => index);
			expect(publicResultIndexes).toHaveLength(2);
			expect(publicResultIndexes[1]).toBeLessThan(harness.log.indexOf('text_flush'));
			expect(harness.control.finalize).toHaveBeenCalledWith(
				expect.objectContaining({
					assistantMetadata: expect.objectContaining({
						tool_round_count: 1,
						tool_call_count: 2
					})
				})
			);
		} finally {
			await harness.publisher.stop();
		}
	});

	describe('deferred read receipts (read-only batches)', () => {
		function gate() {
			let release!: () => void;
			const opened = new Promise<void>((resolve) => {
				release = resolve;
			});
			return { opened, release };
		}

		function readOnlyFirstRound() {
			return () =>
				(async function* () {
					yield {
						type: 'read_tool',
						callTransitionId: CALL_TRANSITION_ID,
						resultTransitionId: RESULT_TRANSITION_ID,
						providerToolCallId: 'provider-deferred-read',
						toolName: 'fixture_project_read',
						arguments: { projectId: 'da000000-0000-4000-8000-000000000001' }
					} as const;
				})();
		}

		it('hands the result to the next model round before its receipt is durable', async () => {
			const harness: ReturnType<typeof createHarness> = createHarness([], {
				beforeFlushTextBatches: async () => {
					harness.log.push('text_flush');
				}
			});
			const ledger = gate();
			harness.toolExecutions.persistRead.mockImplementationOnce(async () => {
				harness.log.push('ledger_started');
				await ledger.opened;
				harness.log.push('ledger_done');
			});
			const continueWithToolResults = vi.fn(() => {
				harness.log.push('continuation');
				return (async function* () {
					// The model's next pass ends while the receipt is still in flight.
					setTimeout(ledger.release, 5);
					yield { type: 'text_delta', text: 'Answer from the deferred read.' } as const;
					yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
				})();
			});
			Object.assign(harness.provider, {
				prepare: vi.fn(async () => ({
					stream: readOnlyFirstRound(),
					continueWithToolResults,
					release: vi.fn()
				}))
			});

			try {
				await expect(harness.executor.execute(job())).resolves.toMatchObject({
					outcome: 'completed',
					terminalStatus: 'completed'
				});
				const at = (entry: string) => harness.log.indexOf(entry);
				expect(at('ledger_started')).toBeGreaterThanOrEqual(0);
				expect(at('ledger_started')).toBeLessThan(at('continuation'));
				expect(at('continuation')).toBeLessThan(at('ledger_done'));
				// The answer is released only after the receipt and its public result.
				expect(at('ledger_done')).toBeLessThan(at('semantic:tool_result:'));
				expect(at('semantic:tool_result:')).toBeLessThan(at('text_flush'));
				expect(harness.control.finalize).toHaveBeenCalledWith(
					expect.objectContaining({
						status: 'completed',
						assistantMetadata: expect.objectContaining({
							tool_round_count: 1,
							tool_call_count: 1
						})
					})
				);
			} finally {
				await harness.publisher.stop();
			}
		});

		it('fails the turn with the ledger error when a deferred receipt fails after the model moved on', async () => {
			const harness = createHarness([], { recovery: [recoveryReceipt('retry_scheduled')] });
			const ledger = gate();
			harness.toolExecutions.persistRead.mockImplementationOnce(async () => {
				await ledger.opened;
				throw new AgenticChatToolExecutionTimeoutError(10);
			});
			const continueWithToolResults = vi.fn(() =>
				(async function* () {
					setTimeout(ledger.release, 5);
					yield {
						type: 'text_delta',
						text: 'This answer must not be released.'
					} as const;
					yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
				})()
			);
			Object.assign(harness.provider, {
				prepare: vi.fn(async () => ({
					stream: readOnlyFirstRound(),
					continueWithToolResults,
					release: vi.fn()
				}))
			});

			try {
				await expect(harness.executor.execute(job())).resolves.toMatchObject({
					outcome: 'requeued',
					terminalStatus: null
				});
				expect(continueWithToolResults).toHaveBeenCalledOnce();
				expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
					failureClass: 'transient_infra',
					errorMessage: expect.stringContaining('ledger exceeded its 10ms deadline')
				});
				expect(harness.semanticInputs).not.toEqual(
					expect.arrayContaining([expect.objectContaining({ event_type: 'tool_result' })])
				);
				expect(harness.textFlushBatches.flat()).toEqual([]);
			} finally {
				await harness.publisher.stop();
			}
		});

		it('runs no further reads once a deferred receipt has failed', async () => {
			const harness = createHarness([], { recovery: [recoveryReceipt('retry_scheduled')] });
			const ledger = gate();
			harness.toolExecutions.persistRead.mockImplementationOnce(async () => {
				await ledger.opened;
				throw new AgenticChatToolExecutionTimeoutError(10);
			});
			const continueWithToolResults = vi.fn(() =>
				(async function* () {
					// The receipt fails while the model writes its next read.
					ledger.release();
					await new Promise((resolve) => setTimeout(resolve, 5));
					yield {
						type: 'read_tool',
						callTransitionId: SECOND_CALL_TRANSITION_ID,
						resultTransitionId: SECOND_RESULT_TRANSITION_ID,
						providerToolCallId: 'provider-read-after-failed-receipt',
						toolName: 'fixture_task_read',
						arguments: { taskId: 'dc000000-0000-4000-8000-000000000003' }
					} as const;
					yield { type: 'finish', finishedReason: 'tool_calls', usage: null } as const;
				})()
			);
			Object.assign(harness.provider, {
				prepare: vi.fn(async () => ({
					stream: readOnlyFirstRound(),
					continueWithToolResults,
					release: vi.fn()
				}))
			});

			try {
				await expect(harness.executor.execute(job())).resolves.toMatchObject({
					outcome: 'requeued'
				});
				expect(harness.readTool.execute).toHaveBeenCalledTimes(1);
				expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
					errorMessage: expect.stringContaining('ledger exceeded its 10ms deadline')
				});
			} finally {
				await harness.publisher.stop();
			}
		});

		it('joins earlier read receipts before a batch that may write', async () => {
			const harness = createHarness([]);
			const ledger = gate();
			harness.toolExecutions.persistRead.mockImplementationOnce(async () => {
				await ledger.opened;
				harness.log.push('read_ledger_done');
			});
			harness.mutation.execute.mockImplementationOnce(async () => {
				harness.log.push('mutation_adapter');
				return {
					effectId: EFFECT_ID,
					canonicalArgumentHash: 'a'.repeat(64),
					downstreamIdempotencyKey: `chat-effect:${EFFECT_ID}`,
					downstreamReceipt: { mutationId: 'fixture-mutation-1' },
					replayed: false
				};
			});
			const continueWithToolResults = vi.fn(({ round }: { round: number }) => {
				if (round === 2) {
					return (async function* () {
						setTimeout(ledger.release, 5);
						yield {
							type: 'mutating_tool',
							callTransitionId: SECOND_CALL_TRANSITION_ID,
							resultTransitionId: SECOND_RESULT_TRANSITION_ID,
							logicalOperationId: LOGICAL_OPERATION_ID,
							providerToolCallId: 'provider-write-after-deferred-read',
							toolName: 'update_onto_task',
							operationName: 'onto.task.update',
							arguments: {
								task_id: 'db000000-0000-4000-8000-000000000002',
								state_key: 'in_progress'
							},
							downstreamIdempotencySupported: false
						} as const;
					})();
				}
				return (async function* () {
					yield { type: 'text_delta', text: 'The write landed.' } as const;
					yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
				})();
			});
			Object.assign(harness.provider, {
				prepare: vi.fn(async () => ({
					stream: readOnlyFirstRound(),
					continueWithToolResults,
					invalidateReadMemo: vi.fn(),
					release: vi.fn()
				}))
			});

			try {
				await expect(harness.executor.execute(job())).resolves.toMatchObject({
					outcome: 'completed',
					terminalStatus: 'completed'
				});
				expect(harness.log.indexOf('read_ledger_done')).toBeGreaterThanOrEqual(0);
				expect(harness.log.indexOf('read_ledger_done')).toBeLessThan(
					harness.log.indexOf('mutation_adapter')
				);
				expect(harness.control.finalize).toHaveBeenCalledWith(
					expect.objectContaining({
						assistantMetadata: expect.objectContaining({ tool_call_count: 2 })
					})
				);
			} finally {
				await harness.publisher.stop();
			}
		});

		it('lets an in-flight receipt land before recovery when the next round fails', async () => {
			const harness = createHarness([], {
				recovery: [recoveryReceipt('finalize_failed', { failure_code: 'provider_failed' })]
			});
			const ledger = gate();
			harness.toolExecutions.persistRead.mockImplementationOnce(async () => {
				await ledger.opened;
				harness.log.push('read_ledger_done');
			});
			const recover = harness.control.recover.getMockImplementation()!;
			harness.control.recover.mockImplementationOnce(async (input) => {
				harness.log.push('recover');
				return recover(input);
			});
			const continueWithToolResults = vi.fn(() =>
				(async function* () {
					setTimeout(ledger.release, 5);
					yield* [];
					throw new AgenticChatProviderExecutionError(
						'provider_stream_failed',
						'permanent',
						'fixture continuation failed'
					);
				})()
			);
			Object.assign(harness.provider, {
				prepare: vi.fn(async () => ({
					stream: readOnlyFirstRound(),
					continueWithToolResults,
					release: vi.fn()
				}))
			});

			try {
				await expect(harness.executor.execute(job())).resolves.toMatchObject({
					outcome: 'failed'
				});
				expect(harness.log.indexOf('read_ledger_done')).toBeGreaterThanOrEqual(0);
				expect(harness.log.indexOf('read_ledger_done')).toBeLessThan(
					harness.log.indexOf('recover')
				);
				// The successful receipt is described, and the turn keeps its own error.
				expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
					errorMessage: expect.stringContaining('fixture continuation failed')
				});
			} finally {
				await harness.publisher.stop();
			}
		});
	});

	it('executes independent same-response reads concurrently by default', async () => {
		let releaseFirstToolResult!: () => void;
		const firstToolResultGate = new Promise<void>((resolve) => {
			releaseFirstToolResult = resolve;
		});
		let blockedFirstToolResult = false;
		const harness = createHarness([], {
			maxToolConcurrency: 2,
			beforePersistSemantic: async (input) => {
				const payload = input.event_payload as Record<string, unknown>;
				if (payload.type === 'tool_result' && !blockedFirstToolResult) {
					blockedFirstToolResult = true;
					await firstToolResultGate;
				}
			}
		});
		const starts: string[] = [];
		const completions = new Map<string, () => void>();
		harness.readTool.execute.mockImplementation(
			(input) =>
				new Promise((resolve) => {
					starts.push(input.providerToolCallId);
					completions.set(input.providerToolCallId, () =>
						resolve({
							result: { call_id: input.providerToolCallId },
							executionTimeMs: null,
							tokensConsumed: null,
							affectedEntities: [],
							toolCategory: 'read',
							resultCount: 1,
							zeroResult: false,
							requiresUserAction: false
						})
					);
				})
		);
		const continueWithToolResults = vi.fn(
			({ results }: AgenticChatProviderToolRoundInputV1) => {
				expect(results.map((result) => result.providerToolCallId)).toEqual([
					'parallel-a',
					'parallel-b'
				]);
				return (async function* () {
					yield { type: 'text_delta', text: 'Parallel reads completed.' } as const;
					yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
				})();
			}
		);
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'read_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							providerToolCallId: 'parallel-a',
							toolName: 'fixture_project_read',
							arguments: { marker: 'a' }
						} as const;
						yield {
							type: 'read_tool',
							callTransitionId: SECOND_CALL_TRANSITION_ID,
							resultTransitionId: SECOND_RESULT_TRANSITION_ID,
							providerToolCallId: 'parallel-b',
							toolName: 'fixture_task_read',
							arguments: { marker: 'b' }
						} as const;
					})(),
				continueWithToolResults,
				release: vi.fn()
			}))
		});

		try {
			const processingJob = job();
			const execution = harness.executor.execute(processingJob);
			await vi.waitFor(() => expect(starts).toHaveLength(2));
			completions.get('parallel-b')?.();
			completions.get('parallel-a')?.();
			await vi.waitFor(() => expect(blockedFirstToolResult).toBe(true));
			releaseFirstToolResult();
			await expect(execution).resolves.toMatchObject({ outcome: 'completed' });
			expect(starts).toEqual(['parallel-a', 'parallel-b']);
			expect(continueWithToolResults).toHaveBeenCalledOnce();
			const sequenceByCall = Object.fromEntries(
				harness.toolExecutions.persistRead.mock.calls.map(([input]) => [
					input.providerToolCallId,
					input.sequenceIndex
				])
			);
			expect(sequenceByCall).toEqual({ 'parallel-a': 1, 'parallel-b': 2 });
			const resultProjections = harness.semanticInputs
				.filter((input) => input.event_type === 'tool_result')
				.map(
					(input) =>
						input.projection as { semantic_events: Array<{ sequence_index: number }> }
				);
			expect(resultProjections).toHaveLength(2);
			for (const projection of resultProjections) {
				const sequences = projection.semantic_events.map((event) => event.sequence_index);
				expect(sequences).toEqual(
					[...new Set(sequences)].sort((left, right) => left - right)
				);
			}
		} finally {
			await harness.publisher.stop();
		}
	});

	it('executes audited independent row-local mutations concurrently by default', async () => {
		const harness = createHarness([], {
			maxToolConcurrency: 2
		});
		const starts: string[] = [];
		const completions = new Map<string, () => void>();
		harness.mutation.execute.mockImplementation(
			(input) =>
				new Promise((resolve) => {
					const id = input.step.providerToolCallId;
					starts.push(id);
					completions.set(id, () =>
						resolve({
							effectId:
								id === 'parallel-write-a'
									? 'd1000000-0000-5000-8000-00000000001d'
									: 'd2000000-0000-5000-8000-00000000002d',
							canonicalArgumentHash:
								id === 'parallel-write-a' ? 'a'.repeat(64) : 'b'.repeat(64),
							downstreamIdempotencyKey: `chat-effect:${id}`,
							downstreamReceipt: { task_id: id },
							replayed: false
						})
					);
				})
		);
		const continueWithToolResults = vi.fn(
			({ results }: AgenticChatProviderToolRoundInputV1) => {
				expect(results.map((result) => result.providerToolCallId)).toEqual([
					'parallel-write-a',
					'parallel-write-b'
				]);
				return (async function* () {
					yield { type: 'text_delta', text: 'Both tasks were updated.' } as const;
					yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
				})();
			}
		);
		const invalidateReadMemo = vi.fn();
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'mutating_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							logicalOperationId: LOGICAL_OPERATION_ID,
							providerToolCallId: 'parallel-write-a',
							toolName: 'update_onto_task',
							operationName: 'onto.task.update',
							arguments: { task_id: 'task-a', state_key: 'done' },
							downstreamIdempotencySupported: false
						} as const;
						yield {
							type: 'mutating_tool',
							callTransitionId: SECOND_CALL_TRANSITION_ID,
							resultTransitionId: SECOND_RESULT_TRANSITION_ID,
							logicalOperationId: 'c1000000-0000-4000-8000-00000000001c',
							providerToolCallId: 'parallel-write-b',
							toolName: 'update_onto_task',
							operationName: 'onto.task.update',
							arguments: { task_id: 'task-b', state_key: 'done' },
							downstreamIdempotencySupported: false
						} as const;
					})(),
				continueWithToolResults,
				invalidateReadMemo,
				release: vi.fn()
			}))
		});

		try {
			const processingJob = job();
			const execution = harness.executor.execute(processingJob);
			await vi.waitFor(() => expect(starts).toHaveLength(2));
			completions.get('parallel-write-b')?.();
			completions.get('parallel-write-a')?.();
			await expect(execution).resolves.toMatchObject({ outcome: 'completed' });
			expect(starts).toEqual(['parallel-write-a', 'parallel-write-b']);
			expect(invalidateReadMemo).toHaveBeenCalledOnce();
			const sequenceByCall = Object.fromEntries(
				harness.toolExecutions.persistMutation.mock.calls.map(([input]) => [
					input.providerToolCallId,
					input.sequenceIndex
				])
			);
			expect(sequenceByCall).toEqual({ 'parallel-write-a': 1, 'parallel-write-b': 2 });
			expect(toolExecutionGraphLogs(processingJob)).toEqual([
				expect.objectContaining({
					requested_mode: 'parallel_default',
					max_observed_concurrency: 2,
					graph_execution_ms: expect.any(Number),
					estimated_serial_execution_ms: expect.any(Number),
					parallel_savings_ms: expect.any(Number),
					call_timings: [
						expect.objectContaining({
							provider_tool_call_id: 'parallel-write-a',
							layer_index: 0,
							started_offset_ms: expect.any(Number),
							duration_ms: expect.any(Number)
						}),
						expect.objectContaining({
							provider_tool_call_id: 'parallel-write-b',
							layer_index: 0,
							started_offset_ms: expect.any(Number),
							duration_ms: expect.any(Number)
						})
					]
				})
			]);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('honors an explicit sequential dependency chain before continuation', async () => {
		const harness = createHarness([], {
			concurrentReadsEnabled: true,
			maxToolConcurrency: 4
		});
		const starts: string[] = [];
		harness.readTool.execute.mockImplementation(async (input) => {
			starts.push(input.providerToolCallId);
			return {
				result: { call_id: input.providerToolCallId },
				executionTimeMs: null,
				tokensConsumed: null,
				affectedEntities: [],
				toolCategory: 'read',
				resultCount: 1,
				zeroResult: false,
				requiresUserAction: false
			};
		});
		const continueWithToolResults = vi.fn(() =>
			(async function* () {
				yield { type: 'text_delta', text: 'Sequential reads completed.' } as const;
				yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
			})()
		);
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'read_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							providerToolCallId: 'sequential-a',
							toolName: 'fixture_project_read',
							arguments: { marker: 'a' },
							scheduling: { callRef: 'first', after: [] }
						} as const;
						yield {
							type: 'read_tool',
							callTransitionId: SECOND_CALL_TRANSITION_ID,
							resultTransitionId: SECOND_RESULT_TRANSITION_ID,
							providerToolCallId: 'sequential-b',
							toolName: 'fixture_task_read',
							arguments: { marker: 'b' },
							scheduling: { callRef: 'second', after: ['first'] }
						} as const;
					})(),
				continueWithToolResults,
				release: vi.fn()
			}))
		});

		try {
			const processingJob = job();
			await expect(harness.executor.execute(processingJob)).resolves.toMatchObject({
				outcome: 'completed'
			});
			expect(starts).toEqual(['sequential-a', 'sequential-b']);
			expect(toolExecutionGraphLogs(processingJob)).toEqual([
				expect.objectContaining({
					requested_mode: 'explicit_dependencies',
					layer_widths: [1, 1],
					max_observed_concurrency: 1
				})
			]);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('rejects an invalid batch graph before dispatching any sibling call', async () => {
		const harness = createHarness([], {
			concurrentReadsEnabled: true,
			recovery: [
				recoveryReceipt('finalize_failed', { failure_code: 'permanent' }),
				recoveryReceipt('queue_reconciled', {
					status: 'failed',
					failure_code: 'provider_tool_execution_graph_invalid'
				})
			]
		});
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'read_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							providerToolCallId: 'valid-sibling',
							toolName: 'fixture_project_read',
							arguments: { marker: 'a' }
						} as const;
						yield {
							type: 'read_tool',
							callTransitionId: SECOND_CALL_TRANSITION_ID,
							resultTransitionId: SECOND_RESULT_TRANSITION_ID,
							providerToolCallId: 'invalid-dependent',
							toolName: 'fixture_task_read',
							arguments: { marker: 'b' },
							scheduling: { callRef: 'second', after: ['missing-ref'] }
						} as const;
					})(),
				continueWithToolResults: vi.fn(),
				release: vi.fn()
			}))
		});

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'failed',
				terminalStatus: 'failed'
			});
			expect(harness.readTool.execute).not.toHaveBeenCalled();
			expect(harness.toolExecutions.persistRead).not.toHaveBeenCalled();
			expect(harness.control.finalize).toHaveBeenCalledWith(
				expect.objectContaining({ failureCode: 'provider_tool_execution_graph_invalid' })
			);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('runs a mixed fan-out/fan-in batch without starting the dependent read early', async () => {
		const harness = createHarness([], {
			concurrentReadsEnabled: true,
			maxToolConcurrency: 3
		});
		const starts: string[] = [];
		const completions = new Map<string, () => void>();
		harness.readTool.execute.mockImplementation((input) => {
			starts.push(input.providerToolCallId);
			const execution = {
				result: { call_id: input.providerToolCallId },
				executionTimeMs: null,
				tokensConsumed: null,
				affectedEntities: [],
				toolCategory: 'read',
				resultCount: 1,
				zeroResult: false,
				requiresUserAction: false
			};
			if (input.providerToolCallId === 'fanin-summary') return Promise.resolve(execution);
			return new Promise((resolve) =>
				completions.set(input.providerToolCallId, () => resolve(execution))
			);
		});
		const continueWithToolResults = vi.fn(() =>
			(async function* () {
				yield { type: 'text_delta', text: 'Mixed graph completed.' } as const;
				yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
			})()
		);
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						const transitions = [
							[CALL_TRANSITION_ID, RESULT_TRANSITION_ID],
							[SECOND_CALL_TRANSITION_ID, SECOND_RESULT_TRANSITION_ID],
							[THIRD_CALL_TRANSITION_ID, THIRD_RESULT_TRANSITION_ID]
						] as const;
						for (const [index, id] of [
							'fanin-a',
							'fanin-b',
							'fanin-summary'
						].entries()) {
							yield {
								type: 'read_tool',
								callTransitionId: transitions[index]![0],
								resultTransitionId: transitions[index]![1],
								providerToolCallId: id,
								toolName: 'fixture_project_read',
								arguments: { marker: id },
								scheduling: {
									callRef: id,
									after: id === 'fanin-summary' ? ['fanin-a', 'fanin-b'] : []
								}
							} as const;
						}
					})(),
				continueWithToolResults,
				release: vi.fn()
			}))
		});

		try {
			const execution = harness.executor.execute(job());
			await vi.waitFor(() => expect(starts).toEqual(['fanin-a', 'fanin-b']));
			completions.get('fanin-a')?.();
			await Promise.resolve();
			expect(starts).not.toContain('fanin-summary');
			completions.get('fanin-b')?.();
			await expect(execution).resolves.toMatchObject({ outcome: 'completed' });
			expect(starts).toEqual(['fanin-a', 'fanin-b', 'fanin-summary']);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('persists and publishes a memo-served repeat without re-entering the read adapter', async () => {
		const harness = createHarness([]);
		const memoExecution = {
			result: {
				served_from_turn_memo: true,
				repeat_read_notice: 'Repeat read: use the earlier result.',
				title: 'Fixture project'
			},
			executionTimeMs: 0,
			tokensConsumed: null,
			affectedEntities: [],
			toolCategory: 'read',
			resultCount: null,
			zeroResult: null,
			requiresUserAction: false
		};
		const continueWithToolResults = vi.fn(({ round }: { round: number }) => {
			if (round === 2) {
				return (async function* () {
					yield {
						type: 'read_tool',
						callTransitionId: SECOND_CALL_TRANSITION_ID,
						resultTransitionId: SECOND_RESULT_TRANSITION_ID,
						providerToolCallId: 'provider-memo-read-2',
						toolName: 'fixture_project_read',
						arguments: { projectId: 'da000000-0000-4000-8000-000000000001' },
						memoServed: memoExecution
					} as const;
				})();
			}
			return (async function* () {
				yield { type: 'text_delta', text: 'The memo result is enough.' } as const;
				yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
			})();
		});
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'read_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							providerToolCallId: 'provider-memo-read-1',
							toolName: 'fixture_project_read',
							arguments: {
								projectId: 'da000000-0000-4000-8000-000000000001'
							}
						} as const;
					})(),
				continueWithToolResults,
				release: vi.fn()
			}))
		});

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			expect(harness.readTool.execute).toHaveBeenCalledTimes(1);
			expect(harness.toolExecutions.persistRead).toHaveBeenCalledTimes(2);
			expect(harness.toolExecutions.persistRead.mock.calls[1]?.[0]).toMatchObject({
				sequenceIndex: 2,
				providerToolCallId: 'provider-memo-read-2',
				execution: memoExecution
			});
			expect(continueWithToolResults).toHaveBeenNthCalledWith(2, {
				round: 3,
				results: [
					{
						providerToolCallId: 'provider-memo-read-2',
						toolName: 'fixture_project_read',
						arguments: {
							projectId: 'da000000-0000-4000-8000-000000000001'
						},
						execution: memoExecution
					}
				]
			});
			const memoResult = harness.semanticInputs.find((input) => {
				const payload = input.event_payload as Record<string, unknown>;
				const result = payload.result as Record<string, unknown> | undefined;
				return result?.tool_call_id === 'provider-memo-read-2';
			});
			expect(memoResult?.event_payload).toMatchObject({
				type: 'tool_result',
				result: {
					tool_call_id: 'provider-memo-read-2',
					duration_ms: 0,
					result: { served_from_turn_memo: true },
					tool_category: 'read'
				}
			});
			expect(harness.control.finalize).toHaveBeenCalledWith(
				expect.objectContaining({
					assistantMetadata: expect.objectContaining({
						tool_round_count: 2,
						tool_call_count: 2
					})
				})
			);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('writes a specific failed terminal when the provider round budget is exceeded', async () => {
		const harness = createHarness([], {
			maxProviderRounds: 1,
			recovery: [
				recoveryReceipt('finalize_failed', { failure_code: 'permanent' }),
				recoveryReceipt('queue_reconciled', {
					status: 'failed',
					failure_code: 'provider_round_budget_exceeded'
				})
			]
		});
		const continueWithToolResults = vi.fn(() =>
			(async function* () {
				yield {
					type: 'read_tool',
					callTransitionId: SECOND_CALL_TRANSITION_ID,
					resultTransitionId: SECOND_RESULT_TRANSITION_ID,
					providerToolCallId: 'provider-budget-read-2',
					toolName: 'fixture_task_read',
					arguments: { taskId: 'db000000-0000-4000-8000-000000000002' }
				} as const;
			})()
		);
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'read_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							providerToolCallId: 'provider-budget-read-1',
							toolName: 'fixture_project_read',
							arguments: { projectId: 'da000000-0000-4000-8000-000000000001' }
						} as const;
					})(),
				continueWithToolResults,
				release: vi.fn()
			}))
		});

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'failed',
				terminalStatus: 'failed',
				queueReconciled: true
			});
			expect(continueWithToolResults).toHaveBeenCalledTimes(1);
			expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
				failureClass: 'permanent',
				errorMessage: expect.stringContaining('tool-round budget')
			});
			expect(harness.control.finalize).toHaveBeenCalledWith(
				expect.objectContaining({
					status: 'failed',
					failureCode: 'provider_round_budget_exceeded'
				})
			);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('writes a specific failed terminal when the tool-call budget is exceeded', async () => {
		const harness = createHarness(
			[
				{
					type: 'read_tool',
					logicalProviderRound: 1,
					callTransitionId: CALL_TRANSITION_ID,
					resultTransitionId: RESULT_TRANSITION_ID,
					providerToolCallId: 'provider-call-budget-1',
					toolName: 'fixture_project_read',
					arguments: { projectId: 'da000000-0000-4000-8000-000000000001' }
				},
				{
					type: 'read_tool',
					logicalProviderRound: 1,
					callTransitionId: SECOND_CALL_TRANSITION_ID,
					resultTransitionId: SECOND_RESULT_TRANSITION_ID,
					providerToolCallId: 'provider-call-budget-2',
					toolName: 'fixture_task_read',
					arguments: { taskId: 'db000000-0000-4000-8000-000000000002' }
				}
			],
			{
				maxToolCalls: 1,
				recovery: [
					recoveryReceipt('finalize_failed', { failure_code: 'permanent' }),
					recoveryReceipt('queue_reconciled', {
						status: 'failed',
						failure_code: 'provider_tool_call_budget_exceeded'
					})
				]
			}
		);

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'failed',
				terminalStatus: 'failed',
				queueReconciled: true
			});
			expect(harness.readTool.execute).toHaveBeenCalledTimes(1);
			expect(harness.control.finalize).toHaveBeenCalledWith(
				expect.objectContaining({
					status: 'failed',
					failureCode: 'provider_tool_call_budget_exceeded'
				})
			);
		} finally {
			await harness.publisher.stop();
		}
	});

	it.each(['delayed', 'failed', 'stale'] as const)(
		'keeps the tool-call acceptance fence with %s persistence and no preceding planning event',
		async (mode) => {
			let release!: () => void;
			const held = new Promise<void>((resolve) => {
				release = resolve;
			});
			let entered = false;
			const harness = createHarness(
				[
					{
						type: 'mutating_tool',
						logicalProviderRound: 1,
						callTransitionId: CALL_TRANSITION_ID,
						resultTransitionId: RESULT_TRANSITION_ID,
						logicalOperationId: LOGICAL_OPERATION_ID,
						providerToolCallId: 'provider-mutation-call-1',
						toolName: 'fixture_project_write',
						operationName: 'update_project',
						arguments: { projectId: 'project-1', name: 'Updated' },
						downstreamIdempotencySupported: true
					},
					{ type: 'finish', finishedReason: 'stop', usage: null }
				],
				{
					beforePersistSemantic: async (input) => {
						if (input.event_type !== 'tool_call') return;
						entered = true;
						await held;
						if (mode !== 'delayed')
							throw Object.assign(
								new Error(
									mode === 'stale'
										? 'stale_generation'
										: 'event_validation_failed'
								),
								{ code: 'P0001' }
							);
					}
				}
			);
			try {
				const executing = harness.executor.execute(job());
				await vi.waitFor(() => expect(entered).toBe(true));
				expect(harness.mutation.execute).not.toHaveBeenCalled();
				expect(harness.toolExecutions.persistMutation).not.toHaveBeenCalled();
				release();
				const result = await executing;
				if (mode === 'delayed') {
					expect(result.outcome).toBe('completed');
					expect(harness.mutation.execute).toHaveBeenCalledOnce();
					expect(harness.toolExecutions.persistMutation).toHaveBeenCalledOnce();
				} else {
					expect(result.outcome).not.toBe('completed');
					expect(harness.mutation.execute).not.toHaveBeenCalled();
					expect(harness.toolExecutions.persistMutation).not.toHaveBeenCalled();
				}
			} finally {
				release();
				await harness.publisher.stop();
			}
		}
	);

	it('routes a mutating tool through the effect-boundary port and persists its receipt', async () => {
		const harness = createHarness([
			{
				type: 'mutating_tool',
				logicalProviderRound: 1,
				callTransitionId: CALL_TRANSITION_ID,
				resultTransitionId: RESULT_TRANSITION_ID,
				logicalOperationId: LOGICAL_OPERATION_ID,
				providerToolCallId: 'provider-mutation-call-1',
				toolName: 'fixture_project_write',
				operationName: 'update_project',
				arguments: { projectId: 'project-1', name: 'Updated' },
				downstreamIdempotencySupported: true
			},
			{ type: 'finish', finishedReason: 'stop', usage: null }
		]);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed'
		});
		expect(harness.mutation.execute).toHaveBeenCalledWith(
			expect.objectContaining({
				processingToken: PROCESSING_TOKEN,
				step: expect.objectContaining({
					logicalOperationId: LOGICAL_OPERATION_ID,
					providerToolCallId: 'provider-mutation-call-1'
				})
			})
		);
		expect(harness.toolExecutions.persistMutation).toHaveBeenCalledWith(
			expect.objectContaining({
				turnRunId: TURN_RUN_ID,
				effectId: EFFECT_ID,
				canonicalArgumentHash: 'a'.repeat(64),
				sequenceIndex: 1,
				providerToolCallId: 'provider-mutation-call-1',
				toolName: 'fixture_project_write',
				operationName: 'update_project',
				arguments: { projectId: 'project-1', name: 'Updated' }
			}),
			expect.any(AbortSignal)
		);
		const toolResultInput = harness.semanticInputs.find(
			(input) => (input.event_payload as Record<string, unknown>)?.type === 'tool_result'
		);
		expect(toolResultInput?.event_payload).toMatchObject({
			type: 'tool_result',
			result: {
				effect_id: EFFECT_ID,
				replayed: false,
				result: { mutationId: 'fixture-mutation-1' }
			}
		});
		expect(harness.log.indexOf('mutation_ledger')).toBeLessThan(
			harness.log.indexOf('semantic:tool_result:')
		);
		await harness.publisher.stop();
	});

	it('publishes a durable mutation context shift after its durable tool result', async () => {
		const harness = createHarness([
			{
				type: 'mutating_tool',
				logicalProviderRound: 1,
				callTransitionId: CALL_TRANSITION_ID,
				resultTransitionId: RESULT_TRANSITION_ID,
				logicalOperationId: LOGICAL_OPERATION_ID,
				providerToolCallId: 'provider-mutation-context-shift',
				toolName: 'move_onto_task',
				operationName: 'onto.task.move',
				arguments: {
					task_id: 'task-1',
					expected_source_project_id: 'project-1',
					destination_project_id: SHIFT_PROJECT_ID
				},
				downstreamIdempotencySupported: false
			},
			{ type: 'finish', finishedReason: 'stop', usage: null }
		]);
		harness.mutation.execute.mockResolvedValueOnce({
			effectId: EFFECT_ID,
			canonicalArgumentHash: 'a'.repeat(64),
			downstreamIdempotencyKey: `chat-effect:${EFFECT_ID}`,
			downstreamReceipt: {
				status: 'moved',
				context_shift: {
					new_context: 'project',
					entity_id: SHIFT_PROJECT_ID,
					entity_name: 'Destination',
					entity_type: 'project',
					message: 'Task moved successfully. Context switched to Destination.'
				}
			},
			replayed: false
		});

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});

			const publicTypes = streamBroadcastMessages(harness.broadcastMessages).map(
				(message) => (message.payload as Record<string, unknown>).type
			);
			const toolResultIndex = publicTypes.indexOf('tool_result');
			const contextShiftIndex = publicTypes.indexOf('context_shift');
			expect(toolResultIndex).toBeGreaterThan(-1);
			expect(contextShiftIndex).toBeGreaterThan(toolResultIndex);
			expect(harness.log.indexOf('mutation_ledger')).toBeLessThan(
				harness.log.indexOf('semantic:tool_result:')
			);
			expect(harness.sessionHandoff.persist).toHaveBeenCalledWith(
				{
					turnRunId: TURN_RUN_ID,
					queueJobId: QUEUE_JOB_ID,
					processingToken: PROCESSING_TOKEN,
					userId: USER_ID,
					sessionId: SESSION_ID,
					executionGeneration: 1,
					contextType: 'project',
					entityId: SHIFT_PROJECT_ID,
					projectId: SHIFT_PROJECT_ID
				},
				expect.any(AbortSignal)
			);
			expect(harness.log.indexOf('mutation_ledger')).toBeLessThan(
				harness.log.indexOf('session_handoff')
			);
			expect(harness.log.indexOf('session_handoff')).toBeLessThan(
				harness.log.indexOf('semantic:context_shift:')
			);
			expect(
				harness.semanticInputs.find(
					(input) =>
						(input.event_payload as Record<string, unknown>)?.type === 'context_shift'
				)?.event_payload
			).toEqual({
				type: 'context_shift',
				context_shift: {
					new_context: 'project',
					entity_id: SHIFT_PROJECT_ID,
					entity_name: 'Destination',
					entity_type: 'project',
					message: 'Task moved successfully. Context switched to Destination.'
				}
			});
			expect(harness.control.finalize).toHaveBeenCalledWith(
				expect.objectContaining({
					assistantText: 'I completed the requested change.',
					lastTurnContext: expect.objectContaining({
						context_type: 'project',
						summary: 'I completed the requested change.',
						data_accessed: expect.arrayContaining(['move_onto_task', 'context_shift'])
					})
				})
			);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('persists a committed mutation receipt before honoring post-begin cancellation', async () => {
		const harness = createHarness(
			[
				{
					type: 'mutating_tool',
					logicalProviderRound: 1,
					callTransitionId: CALL_TRANSITION_ID,
					resultTransitionId: RESULT_TRANSITION_ID,
					logicalOperationId: LOGICAL_OPERATION_ID,
					providerToolCallId: 'provider-mutation-call-cancelled',
					toolName: 'fixture_project_write',
					operationName: 'update_project',
					arguments: { projectId: 'project-1', name: 'Updated' },
					downstreamIdempotencySupported: true
				},
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{
				recovery: [
					recoveryReceipt('finalize_cancelled'),
					recoveryReceipt('queue_reconciled', {
						status: 'cancelled',
						failure_code: 'cancelled'
					})
				]
			}
		);
		harness.mutation.execute.mockImplementationOnce(async () => {
			harness.cancellationController.abort(
				new AgenticChatCancellationError({
					turn_run_id: TURN_RUN_ID,
					execution_generation: EXECUTION_GENERATION,
					signal_id: 'c0000000-0000-4000-8000-00000000000c',
					cancel_reason: 'user_cancelled',
					cancel_source: 'browser',
					cancel_requested_at: '2026-08-03T12:00:00.000Z',
					consumed_at: '2026-08-03T12:00:00.100Z'
				})
			);
			return {
				effectId: EFFECT_ID,
				canonicalArgumentHash: 'a'.repeat(64),
				downstreamIdempotencyKey: `chat-effect:${EFFECT_ID}`,
				downstreamReceipt: { mutationId: 'fixture-mutation-1' },
				replayed: false
			};
		});

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'cancelled',
			terminalStatus: 'cancelled'
		});
		expect(harness.toolExecutions.persistMutation).toHaveBeenCalledOnce();
		expect(
			harness.semanticInputs.some(
				(input) => (input.event_payload as Record<string, unknown>)?.type === 'tool_result'
			)
		).toBe(false);
		expect(harness.control.recover).toHaveBeenCalledWith(
			expect.objectContaining({ failureClass: 'cancelled' })
		);
		await harness.publisher.stop();
	});

	it('fails a turn whose non-queryable mutation outcome is uncertain as "may already be saved"', async () => {
		const harness = createHarness(
			[
				{
					type: 'mutating_tool',
					logicalProviderRound: 1,
					callTransitionId: CALL_TRANSITION_ID,
					resultTransitionId: RESULT_TRANSITION_ID,
					logicalOperationId: LOGICAL_OPERATION_ID,
					providerToolCallId: 'provider-mutation-call-1',
					toolName: 'fixture_project_write',
					operationName: 'update_project',
					arguments: { projectId: 'project-1', name: 'Updated' },
					downstreamIdempotencySupported: false
				},
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{
				// The database never parks a turn on an uncertain effect: it ends the
				// turn failed with the uncertain code (the UI says it may be saved).
				recovery: [
					recoveryReceipt('finalize_failed', {
						failure_code: 'uncertain_external_commit'
					}),
					recoveryReceipt('queue_reconciled', {
						status: 'failed',
						failure_code: 'uncertain_external_commit'
					})
				]
			}
		);
		harness.mutation.execute.mockRejectedValueOnce(
			new AgenticChatEffectExecutionError(
				'uncertain_external_commit',
				EFFECT_ID,
				'connection closed after possible commit'
			)
		);
		const processingJob = job();

		await expect(harness.executor.execute(processingJob)).resolves.toMatchObject({
			outcome: 'failed',
			terminalStatus: 'failed',
			queueReconciled: true
		});
		expect(harness.control.recover).toHaveBeenCalledWith(
			expect.objectContaining({ failureClass: 'uncertain_external_commit' })
		);
		expect(harness.control.finalize).toHaveBeenCalledWith(
			expect.objectContaining({ status: 'failed', failureCode: 'uncertain_external_commit' })
		);
		expect(typedExecutionFailureLog(processingJob)).toMatchObject({
			failure_class: 'uncertain_external_commit',
			retry_classification: 'uncertain_external_commit',
			execution_started: true
		});
		await harness.publisher.stop();
	});

	describe('write deadline with a parallel sibling write', () => {
		function deadlineHarness(
			stuckWrite: (input: { writeSignal?: AbortSignal }) => Promise<never>,
			recovery?: unknown[]
		) {
			const harness = createHarness([], { maxToolConcurrency: 2, recovery });
			const writeSignals = new Map<string, AbortSignal | undefined>();
			const clockIso = '2026-08-03T12:00:00.000Z';
			const effectState = (
				input: { effectId: string },
				overrides: Record<string, unknown>
			) => ({
				effectId: input.effectId,
				turnRunId: TURN_RUN_ID,
				executionGeneration: EXECUTION_GENERATION,
				sessionId: SESSION_ID,
				userId: USER_ID,
				downstreamIdempotencySupported: false,
				downstreamReceipt: null,
				startedAt: null,
				finishedAt: null,
				invokeAdapter: false,
				...overrides
			});
			const effectControl = {
				reserve: vi.fn(async (input: { effectId: string }) =>
					effectState(input, { state: 'reserved', outcome: 'reserved' })
				),
				begin: vi.fn(async (input: { effectId: string }) =>
					effectState(input, {
						state: 'started',
						outcome: 'started',
						startedAt: clockIso,
						invokeAdapter: true
					})
				),
				reconcile: vi.fn(
					async (input: {
						effectId: string;
						targetState: string;
						downstreamReceipt: unknown;
					}) =>
						effectState(input, {
							state: input.targetState,
							outcome: 'reconciled',
							startedAt: clockIso,
							finishedAt: clockIso,
							downstreamReceipt: input.downstreamReceipt
						})
				)
			};
			const realMutation = new AgenticChatMutationExecutor(
				{
					control: effectControl as never,
					mutatingTool: {
						execute: async (input) => {
							writeSignals.set(input.providerToolCallId, input.writeSignal);
							if (input.providerToolCallId === 'parallel-write-a') {
								return { task: { id: 'task-a' } };
							}
							return stuckWrite(input);
						}
					}
				},
				{ writeDeadlineMs: 50, writeDeadlineSettleMs: 200 }
			);
			harness.mutation.execute.mockImplementation((input) => realMutation.execute(input));
			const continueWithToolResults = vi.fn((_input: AgenticChatProviderToolRoundInputV1) =>
				(async function* () {
					yield { type: 'text_delta', text: 'One task was updated.' } as const;
					yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
				})()
			);
			Object.assign(harness.provider, {
				prepare: vi.fn(async () => ({
					stream: () =>
						(async function* () {
							yield {
								type: 'mutating_tool',
								callTransitionId: CALL_TRANSITION_ID,
								resultTransitionId: RESULT_TRANSITION_ID,
								logicalOperationId: LOGICAL_OPERATION_ID,
								providerToolCallId: 'parallel-write-a',
								toolName: 'update_onto_task',
								operationName: 'onto.task.update',
								arguments: { task_id: 'task-a', state_key: 'done' },
								downstreamIdempotencySupported: false
							} as const;
							yield {
								type: 'mutating_tool',
								callTransitionId: SECOND_CALL_TRANSITION_ID,
								resultTransitionId: SECOND_RESULT_TRANSITION_ID,
								logicalOperationId: 'c1000000-0000-4000-8000-00000000001c',
								providerToolCallId: 'parallel-write-b',
								toolName: 'update_onto_task',
								operationName: 'onto.task.update',
								arguments: { task_id: 'task-b', state_key: 'done' },
								downstreamIdempotencySupported: false
							} as const;
						})(),
					continueWithToolResults,
					invalidateReadMemo: vi.fn(),
					release: vi.fn()
				}))
			});
			return { harness, writeSignals, effectControl, continueWithToolResults };
		}

		it('ends the turn uncertain at the deadline and keeps the committed sibling receipt', async () => {
			const { harness, writeSignals, effectControl, continueWithToolResults } =
				deadlineHarness(
					() => new Promise(() => undefined),
					[
						recoveryReceipt('finalize_failed', {
							failure_code: 'uncertain_external_commit'
						}),
						recoveryReceipt('queue_reconciled', {
							status: 'failed',
							failure_code: 'uncertain_external_commit'
						})
					]
				);

			try {
				const startedAt = Date.now();
				await expect(harness.executor.execute(job())).resolves.toMatchObject({
					outcome: 'failed',
					terminalStatus: 'failed'
				});
				expect(Date.now() - startedAt).toBeLessThan(5_000);
				expect(writeSignals.get('parallel-write-b')?.aborted).toBe(true);
				expect(writeSignals.get('parallel-write-a')?.aborted).toBe(false);
				// The sibling that committed keeps its durable receipt.
				expect(harness.toolExecutions.persistMutation).toHaveBeenCalledOnce();
				expect(harness.toolExecutions.persistMutation.mock.calls[0]?.[0]).toMatchObject({
					providerToolCallId: 'parallel-write-a',
					toolName: 'update_onto_task'
				});
				expect(effectControl.reconcile).toHaveBeenCalledWith(
					expect.objectContaining({ targetState: 'succeeded' })
				);
				expect(effectControl.reconcile).toHaveBeenCalledWith(
					expect.objectContaining({
						targetState: 'uncertain',
						failureCode: 'mutation_write_timeout'
					})
				);
				expect(continueWithToolResults).not.toHaveBeenCalled();
				expect(harness.control.recover).toHaveBeenCalledWith(
					expect.objectContaining({ failureClass: 'uncertain_external_commit' })
				);
				expect(harness.control.finalize).toHaveBeenCalledWith(
					expect.objectContaining({
						status: 'failed',
						failureCode: 'uncertain_external_commit'
					})
				);
			} finally {
				await harness.publisher.stop();
			}
		});

		it('lets the turn answer when the timed-out write provably sent nothing', async () => {
			const { harness, writeSignals, continueWithToolResults } = deadlineHarness(
				async (input) => {
					await new Promise<void>((resolve) =>
						input.writeSignal?.addEventListener('abort', () => resolve(), {
							once: true
						})
					);
					throw new AgenticChatMutationAdapterError(
						'known_failed',
						'update_onto_task_write_timeout_not_sent',
						'update_onto_task timed out before it sent any change, so nothing was saved.',
						{ provenNotDispatched: true }
					);
				}
			);

			try {
				await expect(harness.executor.execute(job())).resolves.toMatchObject({
					outcome: 'completed'
				});
				expect(writeSignals.get('parallel-write-b')?.aborted).toBe(true);
				expect(harness.toolExecutions.persistMutation).toHaveBeenCalledOnce();
				expect(continueWithToolResults).toHaveBeenCalledOnce();
				const round = continueWithToolResults.mock.calls[0]?.[0];
				expect(round?.results.map((result) => result.providerToolCallId)).toEqual([
					'parallel-write-a',
					'parallel-write-b'
				]);
				expect(round?.results[1]).toMatchObject({
					failure: {
						kind: 'known_execution_failure',
						error: expect.stringContaining('nothing was saved')
					}
				});
			} finally {
				await harness.publisher.stop();
			}
		});
	});

	it('requeues a transient immutable-input load failure before provider start', async () => {
		const harness = createHarness([], {
			recovery: [recoveryReceipt('retry_scheduled')]
		});
		harness.input.load.mockRejectedValueOnce(
			new AgenticChatExecutionInputError('database_error', 'temporary database error')
		);
		const processingJob = job();

		await expect(harness.executor.execute(processingJob)).resolves.toMatchObject({
			outcome: 'requeued',
			queueReconciled: false
		});
		expect(harness.control.recover).toHaveBeenCalledWith(
			expect.objectContaining({
				failureClass: 'transient_infra',
				executionGeneration: EXECUTION_GENERATION
			})
		);
		expect(harness.control.begin).not.toHaveBeenCalled();
		expect(harness.provider.stream).not.toHaveBeenCalled();
		expect(typedExecutionFailureLog(processingJob)).toMatchObject({
			execution_error_code: 'database_error',
			failure_class: 'transient_infra',
			retry_classification: 'transient_safe',
			execution_started: false
		});
		await harness.publisher.stop();
	});

	it('keeps the pre-86 permanent refusal for raw v4 input when workflow preparation is off', async () => {
		const harness = createHarness([], {
			recovery: [recoveryReceipt('finalize_failed')]
		});
		harness.input.load.mockRejectedValueOnce(
			new AgenticChatExecutionInputError(
				'raw_workflow_input_requires_preparation',
				'Raw workflow input must be prepared by the workflow runner before provider execution'
			)
		);
		const processingJob = job();

		await harness.executor.execute(processingJob);

		expect(harness.control.recover).toHaveBeenCalledWith(
			expect.objectContaining({ failureClass: 'permanent' })
		);
		expect(harness.control.begin).not.toHaveBeenCalled();
		expect(harness.provider.stream).not.toHaveBeenCalled();
		expect(typedExecutionFailureLog(processingJob)).toMatchObject({
			execution_error_code: 'raw_workflow_input_requires_preparation',
			failure_class: 'permanent',
			execution_started: false
		});
		await harness.publisher.stop();
	});

	it('hands a claimed raw v4 turn to workflow preparation without touching the provider path', async () => {
		const rawWorkflow = {
			execute: vi.fn<AgenticChatRawWorkflowTurnPortV1['execute']>(async (input) => ({
				outcome: 'failed' as const,
				turnRunId: input.claim.turnRunId,
				executionGeneration: input.claim.executionGeneration,
				terminalStatus: 'failed' as const,
				queueReconciled: true
			}))
		};
		const harness = createHarness([], { rawWorkflow });
		harness.input.load.mockRejectedValueOnce(
			new AgenticChatExecutionInputError(
				'raw_workflow_input_requires_preparation',
				'Raw workflow input must be prepared by the workflow runner before provider execution'
			)
		);
		const startedAt = Date.now();

		await expect(harness.executor.execute(job())).resolves.toEqual({
			outcome: 'failed',
			turnRunId: TURN_RUN_ID,
			executionGeneration: EXECUTION_GENERATION,
			terminalStatus: 'failed',
			queueReconciled: true
		});
		expect(rawWorkflow.execute).toHaveBeenCalledOnce();
		const input = rawWorkflow.execute.mock.calls[0]![0];
		expect(input).toMatchObject({
			envelope: { turnRunId: TURN_RUN_ID, queueJobId: QUEUE_JOB_ID },
			claim: { turnRunId: TURN_RUN_ID, executionGeneration: EXECUTION_GENERATION }
		});
		expect(input.signal).toBeInstanceOf(AbortSignal);
		expect(input.invocationDeadlineAtMs).toBeGreaterThanOrEqual(startedAt);
		expect(harness.control.begin).not.toHaveBeenCalled();
		expect(harness.control.recover).not.toHaveBeenCalled();
		expect(harness.control.finalize).not.toHaveBeenCalled();
		expect(harness.provider.stream).not.toHaveBeenCalled();
		expect(harness.cancellation.unregisterTurn).toHaveBeenCalledWith(
			TURN_RUN_ID,
			EXECUTION_GENERATION
		);
		await harness.publisher.stop();
	});

	it('never routes an ordinary input failure to workflow preparation', async () => {
		const rawWorkflow = { execute: vi.fn<AgenticChatRawWorkflowTurnPortV1['execute']>() };
		const harness = createHarness([], {
			rawWorkflow,
			recovery: [recoveryReceipt('retry_scheduled')]
		});
		harness.input.load.mockRejectedValueOnce(
			new AgenticChatExecutionInputError('database_error', 'temporary database error')
		);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'requeued'
		});
		expect(rawWorkflow.execute).not.toHaveBeenCalled();
		expect(harness.control.recover).toHaveBeenCalledWith(
			expect.objectContaining({ failureClass: 'transient_infra' })
		);
		await harness.publisher.stop();
	});

	it('classifies a queue timeout before provider authority as the one safe timeout retry', async () => {
		const harness = createHarness([], {
			recovery: [recoveryReceipt('retry_scheduled', { failure_code: 'timeout_pre_start' })]
		});
		const timeout = new AbortController();
		timeout.abort(new Error('Queue processing deadline exceeded'));
		const processingJob = job(timeout.signal);

		await expect(harness.executor.execute(processingJob)).resolves.toMatchObject({
			outcome: 'requeued',
			terminalStatus: null,
			queueReconciled: false
		});
		expect(harness.control.recover).toHaveBeenCalledWith(
			expect.objectContaining({ failureClass: 'timeout_pre_start' })
		);
		expect(harness.input.load).not.toHaveBeenCalled();
		expect(harness.control.begin).not.toHaveBeenCalled();
		expect(harness.provider.stream).not.toHaveBeenCalled();
		expect(harness.control.finalize).not.toHaveBeenCalled();
		expect(typedExecutionFailureLog(processingJob)).toMatchObject({
			failure_class: 'timeout_pre_start',
			retry_classification: 'safe_before_start',
			execution_started: false
		});
		await harness.publisher.stop();
	});

	it('terminalizes a never-resolving provider stream inside the executor budget', async () => {
		const harness = createHarness([], {
			providerBudgetMs: 20,
			overheadTimeoutMs: 100,
			recovery: [
				recoveryReceipt('finalize_failed', { failure_code: 'timeout_post_start' }),
				recoveryReceipt('queue_reconciled', {
					status: 'failed',
					failure_code: 'provider_budget_exhausted'
				})
			]
		});
		harness.provider.stream.mockImplementation(() =>
			// eslint-disable-next-line require-yield -- a stream that never yields
			(async function* () {
				await new Promise<never>(() => undefined);
			})()
		);
		const startedAt = Date.now();

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'failed',
			terminalStatus: 'failed',
			queueReconciled: true
		});
		expect(Date.now() - startedAt).toBeLessThan(250);
		expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
			failureClass: 'timeout_post_start'
		});
		expect(harness.control.finalize).toHaveBeenCalledWith(
			expect.objectContaining({
				status: 'failed',
				failureCode: 'provider_budget_exhausted'
			})
		);
		await harness.publisher.stop();
	});

	it('holds the claimed generation lease for the whole turn and releases it once', async () => {
		const harness = createHarness([
			{ type: 'text_delta', text: 'answer' },
			{ type: 'finish', finishedReason: 'stop', usage: null }
		]);

		const hardCap = new AbortController();
		await expect(harness.executor.execute(job(hardCap.signal))).resolves.toMatchObject({
			outcome: 'completed'
		});
		expect(harness.lease.hold).toHaveBeenCalledOnce();
		// The job's hard-cap signal bounds renewal to the cap plus the terminal budget.
		expect(harness.lease.hold).toHaveBeenCalledWith(
			{
				turnRunId: TURN_RUN_ID,
				queueJobId: QUEUE_JOB_ID,
				processingToken: PROCESSING_TOKEN,
				executionGeneration: EXECUTION_GENERATION
			},
			{ deadlineSignal: hardCap.signal }
		);
		expect(harness.leaseRelease).toHaveBeenCalledOnce();
		await harness.publisher.stop();
	});

	it('requeues a turn whose lease is lost before the model starts', async () => {
		const harness = createHarness([], {
			recovery: [recoveryReceipt('retry_scheduled', { failure_code: 'timeout_pre_start' })]
		});
		harness.leaseController.abort(
			new AgenticChatTurnLeaseLostError(TURN_RUN_ID, EXECUTION_GENERATION, {
				kind: 'unacknowledged',
				unacknowledgedForMs: 60_000
			})
		);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'requeued',
			terminalStatus: null
		});
		expect(harness.control.recover).toHaveBeenCalledWith(
			expect.objectContaining({ failureClass: 'timeout_pre_start' })
		);
		expect(harness.control.begin).not.toHaveBeenCalled();
		expect(harness.provider.stream).not.toHaveBeenCalled();
		expect(harness.leaseRelease).toHaveBeenCalledOnce();
		await harness.publisher.stop();
	});

	it('stops a streaming turn when its lease is lost and keeps the partial text', async () => {
		const harness = createHarness([], {
			recovery: [
				recoveryReceipt('finalize_failed', { failure_code: 'timeout_post_start' }),
				recoveryReceipt('queue_reconciled', {
					status: 'failed',
					failure_code: 'timeout_post_start'
				})
			]
		});
		harness.provider.stream.mockImplementation(() =>
			(async function* () {
				yield { type: 'text_delta', text: 'partial answer' } as const;
				while (harness.textFlushBatches.length === 0) {
					await new Promise((resolve) => setTimeout(resolve, 1));
				}
				harness.leaseController.abort(
					new AgenticChatTurnLeaseLostError(TURN_RUN_ID, EXECUTION_GENERATION, {
						kind: 'lost',
						reason: 'lease_expired'
					})
				);
				// Only the lease can end this stream.
				await new Promise<never>(() => undefined);
			})()
		);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'failed',
			terminalStatus: 'failed',
			queueReconciled: true
		});
		expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
			failureClass: 'timeout_post_start'
		});
		expect(harness.control.finalize).toHaveBeenCalledWith(
			expect.objectContaining({
				status: 'failed',
				// Named, so the transcript and the logs say why the turn stopped.
				failureCode: 'worker_lease_lost',
				assistantText: 'partial answer'
			})
		);
		expect(harness.leaseRelease).toHaveBeenCalledOnce();
		await harness.publisher.stop();
	});

	it('requeues a streaming turn the draining queue aborted, reporting worker_shutdown', async () => {
		const harness = createHarness([], {
			recovery: [recoveryReceipt('retry_scheduled', { failure_code: 'worker_shutdown' })]
		});
		const queueAbort = new AbortController();
		harness.provider.stream.mockImplementation(() =>
			(async function* () {
				yield { type: 'text_delta', text: 'partial answer' } as const;
				while (harness.textFlushBatches.length === 0) {
					await new Promise((resolve) => setTimeout(resolve, 1));
				}
				// The deploy's drain window ended while the model was still writing.
				queueAbort.abort(new QueueShutdownAbortError());
				await new Promise<never>(() => undefined);
			})()
		);
		const processingJob = job(queueAbort.signal);

		await expect(harness.executor.execute(processingJob)).resolves.toMatchObject({
			outcome: 'requeued',
			terminalStatus: null
		});
		expect(harness.control.begin).toHaveBeenCalledOnce();
		expect(harness.control.recover).toHaveBeenCalledOnce();
		expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
			failureClass: 'worker_shutdown'
		});
		// The database requeued it: no terminal write from this generation.
		expect(harness.control.finalize).not.toHaveBeenCalled();
		expect(typedExecutionFailureLog(processingJob)).toMatchObject({
			failure_class: 'worker_shutdown',
			retry_classification: 'transient_safe',
			execution_started: true,
			execution_error_code: 'queue_shutdown'
		});
		expect(harness.leaseRelease).toHaveBeenCalledOnce();
		await harness.publisher.stop();
	});

	it('finalizes a shutdown turn the database will not replay with the generic failure', async () => {
		const harness = createHarness([], {
			recovery: [
				// What recovery answers for worker_shutdown once the turn has effects.
				recoveryReceipt('finalize_failed', { failure_code: 'timeout_post_start' }),
				recoveryReceipt('queue_reconciled', {
					status: 'failed',
					failure_code: 'timeout_post_start'
				})
			]
		});
		const queueAbort = new AbortController();
		harness.provider.stream.mockImplementation(() =>
			(async function* () {
				yield { type: 'text_delta', text: 'partial answer' } as const;
				while (harness.textFlushBatches.length === 0) {
					await new Promise((resolve) => setTimeout(resolve, 1));
				}
				queueAbort.abort(new QueueShutdownAbortError());
				await new Promise<never>(() => undefined);
			})()
		);

		await expect(harness.executor.execute(job(queueAbort.signal))).resolves.toMatchObject({
			outcome: 'failed',
			terminalStatus: 'failed'
		});
		expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
			failureClass: 'worker_shutdown'
		});
		expect(harness.control.finalize).toHaveBeenCalledWith(
			expect.objectContaining({
				status: 'failed',
				failureCode: 'timeout_post_start',
				assistantText: 'partial answer'
			})
		);
		await harness.publisher.stop();
	});

	it('releases the cancellation registration when the lease cannot be taken', async () => {
		const harness = createHarness([], {
			recovery: [recoveryReceipt('retry_scheduled', { failure_code: 'transient_infra' })]
		});
		harness.lease.hold.mockImplementationOnce(() => {
			throw new Error('Agentic Chat lease requires a claimed turn fence');
		});

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'requeued',
			terminalStatus: null
		});
		expect(harness.cancellation.registerTurn).toHaveBeenCalledOnce();
		expect(harness.cancellation.unregisterTurn).toHaveBeenCalledWith(
			TURN_RUN_ID,
			EXECUTION_GENERATION
		);
		expect(harness.control.recover).toHaveBeenCalledWith(
			expect.objectContaining({ failureClass: 'transient_infra' })
		);
		expect(harness.control.begin).not.toHaveBeenCalled();
		expect(harness.provider.stream).not.toHaveBeenCalled();
		expect(harness.leaseRelease).not.toHaveBeenCalled();
		await harness.publisher.stop();
	});

	it('reserves provider capacity before begin and starts the network stream only after begin wins', async () => {
		const harness = createHarness([]);
		const release = vi.fn(() => harness.log.push('release'));
		const prepare = vi.fn(
			async (_input: Parameters<NonNullable<ExecutorPorts['provider']['prepare']>>[0]) => {
				harness.log.push('prepare');
				return {
					stream: () => {
						harness.log.push('provider');
						return (async function* () {
							yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
						})();
					},
					release
				};
			}
		);
		Object.assign(harness.provider, { prepare });

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed'
		});
		expect(harness.log).toEqual([
			'prepare',
			'begin',
			'provider',
			'semantic:turn_phase:acknowledged',
			'semantic:session:',
			'semantic:context_usage:',
			'release'
		]);
		expect(prepare).toHaveBeenCalledWith({
			executionInput,
			processingToken: PROCESSING_TOKEN,
			signal: expect.any(AbortSignal),
			budget: { deadlineAtMs: expect.any(Number) }
		});
		expect(harness.provider.stream).not.toHaveBeenCalled();
		expect(release).toHaveBeenCalledOnce();
		await harness.publisher.stop();
	});

	it('hands the provider a wall-clock budget deadline derived from the executor budget', async () => {
		const providerBudgetMs = 45_000;
		const harness = createHarness([{ type: 'finish', finishedReason: 'stop', usage: null }], {
			providerBudgetMs
		});
		const prepare = vi.fn(
			async (_input: Parameters<NonNullable<ExecutorPorts['provider']['prepare']>>[0]) => ({
				stream: () =>
					(async function* () {
						yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
					})(),
				release: vi.fn()
			})
		);
		Object.assign(harness.provider, { prepare });
		const startedAt = Date.now();

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed'
		});
		const prepareInput = prepare.mock.calls[0]?.[0] as { budget?: { deadlineAtMs: number } };
		const deadlineAtMs = prepareInput.budget?.deadlineAtMs;
		if (typeof deadlineAtMs !== 'number') throw new Error('Prepare received no budget');
		// The pre-start estimate can only be earlier than the armed deadline.
		expect(deadlineAtMs).toBeGreaterThanOrEqual(startedAt + providerBudgetMs);
		expect(deadlineAtMs).toBeLessThanOrEqual(Date.now() + providerBudgetMs);
		await harness.publisher.stop();
	});

	it('passes the budget deadline to the legacy fixture stream port', async () => {
		const harness = createHarness([{ type: 'finish', finishedReason: 'stop', usage: null }]);
		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed'
		});
		expect(harness.provider.stream).toHaveBeenCalledWith(
			expect.objectContaining({ budget: { deadlineAtMs: expect.any(Number) } })
		);
		await harness.publisher.stop();
	});

	it('releases a prepared provider without streaming when the start fence denies invocation', async () => {
		const harness = createHarness([], {
			recovery: [
				recoveryReceipt('finalize_failed', { failure_code: 'unknown' }),
				recoveryReceipt('queue_reconciled', {
					status: 'failed',
					failure_code: 'unknown'
				})
			]
		});
		const preparedStream = vi.fn();
		const release = vi.fn();
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({ stream: preparedStream, release }))
		});
		harness.control.begin.mockResolvedValueOnce({
			outcome: 'already_started',
			invoke_provider: false,
			turn_run_id: TURN_RUN_ID,
			queue_job_id: QUEUE_JOB_ID,
			session_id: SESSION_ID,
			user_id: USER_ID,
			correlation_id: CORRELATION_ID,
			execution_generation: EXECUTION_GENERATION,
			execution_started_at: '2026-08-03T12:00:00.000Z',
			status: 'running'
		} as never);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'failed',
			terminalStatus: 'failed'
		});
		expect(preparedStream).not.toHaveBeenCalled();
		expect(harness.provider.stream).not.toHaveBeenCalled();
		expect(release).toHaveBeenCalledOnce();
		await harness.publisher.stop();
	});

	it('routes a pre-start provider-capacity failure through typed retry recovery', async () => {
		const harness = createHarness([], {
			recovery: [recoveryReceipt('retry_scheduled', { failure_code: 'provider_throttle' })]
		});
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => {
				throw new AgenticChatProviderExecutionError(
					'provider_capacity_unavailable',
					'provider_throttle',
					'provider saturated'
				);
			})
		});

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'requeued',
			queueReconciled: false
		});
		expect(harness.control.begin).not.toHaveBeenCalled();
		expect(harness.control.recover).toHaveBeenCalledWith(
			expect.objectContaining({ failureClass: 'provider_throttle' })
		);
		expect(harness.provider.stream).not.toHaveBeenCalled();
		await harness.publisher.stop();
	});

	it('never invokes the provider for a lost-response already-started receipt', async () => {
		const harness = createHarness([], {
			recovery: [
				recoveryReceipt('finalize_failed', { failure_code: 'unknown' }),
				recoveryReceipt('queue_reconciled', {
					status: 'failed',
					failure_code: 'unknown'
				})
			]
		});
		harness.control.begin.mockResolvedValueOnce({
			outcome: 'already_started',
			invoke_provider: false,
			turn_run_id: TURN_RUN_ID,
			queue_job_id: QUEUE_JOB_ID,
			session_id: SESSION_ID,
			user_id: USER_ID,
			correlation_id: CORRELATION_ID,
			execution_generation: EXECUTION_GENERATION,
			execution_started_at: '2026-08-03T12:00:00.000Z',
			status: 'running'
		} as never);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'failed',
			terminalStatus: 'failed'
		});
		expect(harness.provider.stream).not.toHaveBeenCalled();
		expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
			failureClass: 'unknown'
		});
		await harness.publisher.stop();
	});

	it('uses durable recovery when the provider-start response is lost', async () => {
		const harness = createHarness([], {
			recovery: [
				recoveryReceipt('finalize_failed', { failure_code: 'transient_infra' }),
				recoveryReceipt('queue_reconciled', {
					status: 'failed',
					failure_code: 'transient_infra'
				})
			]
		});
		const preparedStream = vi.fn();
		const release = vi.fn();
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({ stream: preparedStream, release }))
		});
		harness.control.begin.mockRejectedValueOnce(new Error('begin response lost'));

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'failed',
			terminalStatus: 'failed'
		});
		expect(preparedStream).not.toHaveBeenCalled();
		expect(harness.provider.stream).not.toHaveBeenCalled();
		expect(release).toHaveBeenCalledOnce();
		expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
			failureClass: 'transient_infra'
		});
		await harness.publisher.stop();
	});

	it('cannot publish or finalize after the start fence reports a stale generation', async () => {
		const harness = createHarness([], {
			recovery: [recoveryReceipt('stale_generation')]
		});
		harness.control.begin.mockResolvedValueOnce({
			outcome: 'stale_generation',
			invoke_provider: false,
			turn_run_id: TURN_RUN_ID,
			queue_job_id: QUEUE_JOB_ID,
			session_id: SESSION_ID,
			user_id: USER_ID,
			correlation_id: CORRELATION_ID,
			execution_generation: EXECUTION_GENERATION + 1,
			requested_execution_generation: EXECUTION_GENERATION,
			status: 'running'
		} as never);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'stale_generation',
			terminalStatus: null
		});
		expect(harness.provider.stream).not.toHaveBeenCalled();
		expect(harness.control.finalize).not.toHaveBeenCalled();
		expect(harness.semanticInputs).toHaveLength(0);
		expect(streamBroadcastMessages(harness.broadcastMessages)).toHaveLength(0);
		await harness.publisher.stop();
	});

	it('cannot invoke or publish provider output when cancellation wins the provider-start fence', async () => {
		const harness = createHarness([], {
			recovery: [
				recoveryReceipt('finalize_cancelled'),
				recoveryReceipt('queue_reconciled', {
					status: 'cancelled',
					failure_code: 'cancelled'
				})
			]
		});
		harness.control.begin.mockResolvedValueOnce({
			outcome: 'cancel_requested',
			invoke_provider: false,
			turn_run_id: TURN_RUN_ID,
			queue_job_id: QUEUE_JOB_ID,
			session_id: SESSION_ID,
			user_id: USER_ID,
			correlation_id: CORRELATION_ID,
			execution_generation: EXECUTION_GENERATION,
			status: 'running',
			cancel_requested_at: '2026-08-03T12:00:00.000Z',
			cancel_reason: 'user_cancelled'
		} as never);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'cancelled',
			terminalStatus: 'cancelled',
			queueReconciled: true
		});
		expect(harness.provider.stream).not.toHaveBeenCalled();
		expect(harness.semanticInputs).toHaveLength(0);
		expect(streamBroadcastMessages(harness.broadcastMessages)).toHaveLength(1);
		expect(streamBroadcastMessages(harness.broadcastMessages)[0]?.payload).toMatchObject({
			type: 'done',
			status: 'cancelled'
		});
		expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
			failureClass: 'cancelled'
		});
		expect(harness.consumptionBilling.evaluate).not.toHaveBeenCalled();
		await harness.publisher.stop();
	});

	it('finalizes exact durable partial text even when the provider ignores abort', async () => {
		const harness = createHarness([], {
			recovery: [
				recoveryReceipt('finalize_cancelled'),
				recoveryReceipt('queue_reconciled', {
					status: 'cancelled',
					failure_code: 'cancelled'
				})
			]
		});
		let providerContinuedAfterAbort = false;
		harness.provider.stream.mockImplementationOnce(() =>
			(async function* () {
				yield { type: 'text_delta', text: 'partial' } as const;
				harness.cancellationController.abort(
					new AgenticChatCancellationError({
						turn_run_id: TURN_RUN_ID,
						execution_generation: EXECUTION_GENERATION,
						signal_id: 'c0000000-0000-4000-8000-00000000000c',
						cancel_reason: 'user_cancelled',
						cancel_source: 'browser',
						cancel_requested_at: '2026-08-03T12:00:00.000Z',
						consumed_at: '2026-08-03T12:00:00.100Z'
					})
				);
				providerContinuedAfterAbort = true;
				yield { type: 'text_delta', text: ' must-not-persist' } as const;
			})()
		);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'cancelled',
			terminalStatus: 'cancelled',
			queueReconciled: true
		});
		expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
			failureClass: 'cancelled'
		});
		expect(harness.control.finalize).toHaveBeenCalledWith(
			expect.objectContaining({
				status: 'cancelled',
				assistantText: 'partial',
				failureCode: 'cancelled',
				assistantMetadata: expect.objectContaining({
					interrupted: true,
					interrupted_reason: 'user_cancelled',
					finished_reason: 'cancelled',
					partial_tokens: 2
				})
			})
		);
		expect(harness.control.completeQueueJob).not.toHaveBeenCalled();
		expect(harness.consumptionBilling.evaluate).toHaveBeenCalledOnce();
		expect(harness.consumptionBilling.evaluate).toHaveBeenCalledWith(USER_ID);
		expect(providerContinuedAfterAbort).toBe(true);
		expect(harness.control.finalize.mock.calls[0]?.[0]).not.toMatchObject({
			assistantText: expect.stringContaining('must-not-persist')
		});
		expect(
			streamBroadcastMessages(harness.broadcastMessages).some((message) =>
				JSON.stringify(message).includes('must-not-persist')
			)
		).toBe(false);
		await harness.publisher.stop();
	});

	it('finalizes durable partial text and metadata on a partial cancellation', async () => {
		const harness = createHarness([], {
			recovery: [
				recoveryReceipt('finalize_cancelled'),
				recoveryReceipt('queue_reconciled', {
					status: 'cancelled',
					failure_code: 'cancelled'
				})
			],
			promptSnapshot: fixturePromptSnapshot
		});
		(harness.provider.prepare as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => ({
			promptSnapshot: fixturePromptSnapshot,
			stream: () =>
				(async function* () {
					yield {
						type: 'text_delta',
						text: AGENTIC_CHAT_PARTIAL_CANCELLATION_FIXTURE_V1.response.assistantText
					} as const;
					harness.cancellationController.abort(
						new AgenticChatCancellationError({
							turn_run_id: TURN_RUN_ID,
							execution_generation: EXECUTION_GENERATION,
							signal_id: 'c0000000-0000-4000-8000-00000000000c',
							cancel_reason: 'user_cancelled',
							cancel_source: 'browser',
							cancel_requested_at: '2026-08-04T12:05:00.000Z',
							consumed_at: '2026-08-04T12:05:00.100Z'
						})
					);
					yield { type: 'text_delta', text: ' must-not-persist' } as const;
				})(),
			release: vi.fn()
		}));
		const fixtureExecutionInput = {
			...executionInput,
			requestPayload: {
				...executionInput.requestPayload,
				message: AGENTIC_CHAT_PARTIAL_CANCELLATION_FIXTURE_V1.request.message,
				context: { type: AGENTIC_CHAT_PARTIAL_CANCELLATION_FIXTURE_V1.request.contextType }
			}
		};
		harness.input.load.mockResolvedValueOnce(fixtureExecutionInput);

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'cancelled',
				terminalStatus: 'cancelled'
			});
			const terminalInput = harness.control.finalize.mock.calls[0]?.[0];
			if (!terminalInput)
				throw new Error('Partial-cancellation worker fixture did not finalize');
			expect(
				(
					streamBroadcastMessages(harness.broadcastMessages)[5]?.payload as Record<
						string,
						unknown
					>
				).timing
			).toMatchObject({
				timing_contract_version: 'agentic_chat_async_v1',
				done_emitted_at: null,
				finished_reason: 'cancelled'
			});
		} finally {
			await harness.publisher.stop();
		}
	});

	it('saves the live preview the user was reading when they pressed Stop', async () => {
		const stoppedAt = '2026-10-18T12:05:00.000Z';
		const harness = createHarness([], {
			recovery: [
				recoveryReceipt('finalize_cancelled'),
				recoveryReceipt('queue_reconciled', {
					status: 'cancelled',
					failure_code: 'cancelled'
				})
			],
			promptSnapshot: fixturePromptSnapshot
		});
		(harness.provider.prepare as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => ({
			promptSnapshot: fixturePromptSnapshot,
			stream: () =>
				(async function* () {
					yield { type: 'text_delta', text: 'Earlier pass.' } as const;
					// The next pass streams a preview the browser shows, then Stop lands.
					const target = harness.publisher.getLiveTextPreviewTarget(TURN_RUN_ID)!;
					harness.publisher.noteDeliveredLiveTextPreview({
						turnRunId: TURN_RUN_ID,
						executionGeneration: EXECUTION_GENERATION,
						passKey: '2.acting.1.1',
						text: 'The second part covers',
						state: 'streaming',
						marker: target.marker,
						atMs: Date.parse(stoppedAt) - 800
					});
					harness.cancellationController.abort(
						new AgenticChatCancellationError({
							turn_run_id: TURN_RUN_ID,
							execution_generation: EXECUTION_GENERATION,
							signal_id: 'c0000000-0000-4000-8000-00000000000d',
							cancel_reason: 'user_cancelled',
							cancel_source: 'browser',
							cancel_requested_at: stoppedAt,
							consumed_at: '2026-10-18T12:05:01.000Z'
						})
					);
					yield { type: 'text_delta', text: ' must-not-persist' } as const;
				})(),
			release: vi.fn()
		}));

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'cancelled',
				terminalStatus: 'cancelled'
			});
			const terminalInput = harness.control.finalize.mock.calls[0]?.[0];
			expect(terminalInput?.assistantText).toBe('Earlier pass.\n\nThe second part covers');
		} finally {
			await harness.publisher.stop();
		}
	});

	it('matches provider-error structure while retaining only reconnect-safe failed text', async () => {
		const harness = createHarness([], {
			recovery: [
				recoveryReceipt('finalize_failed', { failure_code: 'permanent' }),
				recoveryReceipt('queue_reconciled', {
					status: 'failed',
					failure_code: 'permanent'
				})
			],
			promptSnapshot: fixturePromptSnapshot
		});
		(harness.provider.prepare as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => ({
			promptSnapshot: fixturePromptSnapshot,
			stream: () =>
				(async function* () {
					yield {
						type: 'text_delta',
						text: AGENTIC_CHAT_PROVIDER_ERROR_FIXTURE_V1.response.assistantText
					} as const;
					throw new AgenticChatProviderExecutionError(
						'provider_stream_failed',
						'permanent',
						'Provider stream failed after a partial response',
						{
							kind: 'rejected_tool_name',
							rejectedToolName: 'move_document_in_treemove_document_in_tree',
							rejectedToolNameLength: 42,
							advertisedToolCount: 54,
							repeatedAdvertisedToolName: 'move_document_in_tree',
							repeatedToolNameCount: 2
						}
					);
				})(),
			release: vi.fn()
		}));
		const fixtureExecutionInput = {
			...executionInput,
			requestPayload: {
				...executionInput.requestPayload,
				message: AGENTIC_CHAT_PROVIDER_ERROR_FIXTURE_V1.request.message,
				context: { type: AGENTIC_CHAT_PROVIDER_ERROR_FIXTURE_V1.request.contextType }
			}
		};
		harness.input.load.mockResolvedValueOnce(fixtureExecutionInput);
		const processingJob = job();

		try {
			await expect(harness.executor.execute(processingJob)).resolves.toMatchObject({
				outcome: 'failed',
				terminalStatus: 'failed',
				queueReconciled: true
			});
			const executionFailureLog = typedExecutionFailureLog(processingJob);
			expect(executionFailureLog).toEqual({
				event: 'agentic_chat_typed_execution_failure',
				turn_run_id: TURN_RUN_ID,
				queue_job_id: QUEUE_JOB_ID,
				execution_generation: EXECUTION_GENERATION,
				execution_error_code: 'provider_stream_failed',
				failure_class: 'permanent',
				retry_classification: 'permanent',
				execution_started: true,
				rejected_provider_tool_name: 'move_document_in_treemove_document_in_tree',
				rejected_provider_tool_name_length: 42,
				advertised_tool_count: 54,
				repeated_advertised_tool_name: 'move_document_in_tree',
				repeated_tool_name_count: 2
			});
			const terminalInput = harness.control.finalize.mock.calls[0]?.[0];
			if (!terminalInput) throw new Error('Provider-error worker fixture did not finalize');
			expect(terminalInput.failureCode).toBe('provider_stream_failed');
			const workerEventTypes = normalizedBroadcastEventTypes(harness.broadcastMessages);
			expect(workerEventTypes).toEqual([
				'turn_phase',
				'session',
				'context_usage',
				'assistant_text',
				'error',
				'timing',
				'done'
			]);
			expect(terminalInput.assistantMessageId).toBeNull();
			expect(harness.promptSnapshots.persist.mock.calls.length).toBe(1);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('finalizes a post-start timeout without text as error, timing, and done', async () => {
		const harness = createHarness([], {
			recovery: [
				recoveryReceipt('finalize_failed', { failure_code: 'timeout_post_start' }),
				recoveryReceipt('queue_reconciled', {
					status: 'failed',
					failure_code: 'timeout_post_start'
				})
			],
			promptSnapshot: fixturePromptSnapshot
		});
		const timeout = new AbortController();
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				promptSnapshot: fixturePromptSnapshot,
				stream: () =>
					(async function* () {
						// The provider request now overlaps the durable prelude; this
						// fixture's deadline lands mid-stream, after the prelude.
						while (harness.semanticInputs.length < 3) {
							await new Promise((resolve) => setTimeout(resolve, 1));
						}
						timeout.abort(new Error('Provider execution deadline exceeded'));
						yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
					})(),
				release: vi.fn()
			}))
		});
		const fixtureExecutionInput = {
			...executionInput,
			requestPayload: {
				...executionInput.requestPayload,
				message: AGENTIC_CHAT_TIMEOUT_FIXTURE_V1.request.message,
				context: { type: AGENTIC_CHAT_TIMEOUT_FIXTURE_V1.request.contextType }
			}
		};
		harness.input.load.mockResolvedValueOnce(fixtureExecutionInput);

		try {
			await expect(harness.executor.execute(job(timeout.signal))).resolves.toMatchObject({
				outcome: 'failed',
				terminalStatus: 'failed',
				queueReconciled: true
			});
			const terminalInput = harness.control.finalize.mock.calls[0]?.[0];
			if (!terminalInput) throw new Error('Timeout worker fixture did not finalize');
			expect(terminalInput).toMatchObject({
				status: 'failed',
				finishedReason: 'error',
				failureCode: 'timeout_post_start',
				assistantMessageId: null,
				assistantText: '',
				publicError: 'An error occurred while streaming.',
				timingDraft: expect.objectContaining({
					finished_reason: 'error',
					first_response_at: null
				})
			});
			expect(
				streamBroadcastMessages(harness.broadcastMessages).map(
					(message) => (message.payload as Record<string, unknown>).type
				)
			).toEqual(['turn_phase', 'session', 'context_usage', 'error', 'timing', 'done']);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('keeps a post-start timeout partial reconnectable but out of assistant history', async () => {
		const harness = createHarness([], {
			recovery: [
				recoveryReceipt('finalize_failed', { failure_code: 'timeout_post_start' }),
				recoveryReceipt('queue_reconciled', {
					status: 'failed',
					failure_code: 'timeout_post_start'
				})
			]
		});
		const timeout = new AbortController();
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield { type: 'text_delta', text: 'Timed partial.' } as const;
						timeout.abort(new Error('Provider execution deadline exceeded'));
						yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
					})(),
				release: vi.fn()
			}))
		});

		try {
			await expect(harness.executor.execute(job(timeout.signal))).resolves.toMatchObject({
				outcome: 'failed',
				terminalStatus: 'failed'
			});
			expect(harness.control.finalize.mock.calls[0]?.[0]).toMatchObject({
				status: 'failed',
				failureCode: 'timeout_post_start',
				assistantMessageId: null,
				assistantText: 'Timed partial.',
				publicError: 'An error occurred while streaming.'
			});
			expect(
				streamBroadcastMessages(harness.broadcastMessages).map(
					(message) => (message.payload as Record<string, unknown>).type
				)
			).toEqual([
				'turn_phase',
				'session',
				'context_usage',
				'text_delta',
				'error',
				'timing',
				'done'
			]);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('honors a cancellation terminal winner returned to a completion replay', async () => {
		const harness = createHarness(
			[
				{ type: 'text_delta', text: 'complete prefix' },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{
				recovery: [
					recoveryReceipt('queue_reconciled', {
						status: 'cancelled',
						failure_code: 'cancelled'
					})
				]
			}
		);
		harness.control.finalize.mockImplementationOnce(async () =>
			terminalReceipt('cancelled', harness.getSequence() + 1, {
				outcome: 'already_terminal',
				failure_code: 'cancelled',
				assistant_message_id: ASSISTANT_MESSAGE_ID
			})
		);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'cancelled',
			terminalStatus: 'cancelled',
			queueReconciled: true
		});
		expect(harness.control.completeQueueJob).not.toHaveBeenCalled();
		expect(
			streamBroadcastMessages(harness.broadcastMessages).some(
				(message) => (message.payload as Record<string, unknown>).type === 'done'
			)
		).toBe(false);
		await harness.publisher.stop();
	});

	it('turns publisher hard-bound overload into a failed terminal partial without retry', async () => {
		const overloadText = 'x'.repeat(4_097);
		const harness = createHarness(
			[
				{ type: 'text_delta', text: overloadText },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{
				recovery: [
					recoveryReceipt('finalize_failed', {
						failure_code: 'publisher_overload'
					}),
					recoveryReceipt('queue_reconciled', {
						status: 'failed',
						failure_code: 'publisher_overload'
					})
				],
				publisherConfig: {
					turnPendingSoftBytes: 2_048,
					turnPendingHardBytes: 4_096
				}
			}
		);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'failed',
			terminalStatus: 'failed',
			queueReconciled: true
		});
		expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
			failureClass: 'publisher_overload'
		});
		expect(harness.control.finalize).toHaveBeenCalledWith(
			expect.objectContaining({
				status: 'failed',
				assistantText: overloadText,
				failureCode: 'publisher_overload'
			})
		);
		await harness.publisher.stop();
	});

	it('keeps committed completion truth when queue completion cannot be acknowledged', async () => {
		const harness = createHarness([
			{ type: 'text_delta', text: 'done' },
			{ type: 'finish', finishedReason: 'stop', usage: null }
		]);
		harness.control.completeQueueJob.mockResolvedValueOnce(false);

		await expect(harness.executor.execute(job())).resolves.toMatchObject({
			outcome: 'completed',
			terminalStatus: 'completed',
			queueReconciled: false
		});
		await harness.publisher.stop();
	});

	it('discloses partial contract fulfilment and finalizes mutation_unfulfilled after successful moves', async () => {
		const harness = createHarness([]);
		const emittedText = 'Moved Task A and Task B into Backlog.';
		installMoveContractFixture(
			harness,
			MOVE_TASK_IDS,
			[MOVE_TASK_IDS[0]!, MOVE_TASK_IDS[1]!],
			[
				{ type: 'text_delta', text: emittedText },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			]
		);

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			expect(harness.control.finalize).toHaveBeenCalledOnce();
			const terminalInput = harness.control.finalize.mock.calls[0]?.[0];
			if (!terminalInput) throw new Error('Partial move fixture did not finalize');
			expect(terminalInput).toMatchObject({
				status: 'completed',
				finishedReason: 'mutation_unfulfilled',
				failureCode: null,
				assistantMetadata: expect.objectContaining({ outcome_status: 'unfulfilled' }),
				eventPayload: expect.objectContaining({
					type: 'done',
					status: 'completed',
					finished_reason: 'mutation_unfulfilled'
				})
			});
			expect(terminalInput.assistantText.startsWith(`${emittedText}\n\n`)).toBe(true);
			expect(terminalInput.assistantText).toContain('Done: 2 of 6 moves.');
			expect(terminalInput.assistantText).toContain(
				'Not yet moved: Task C, Task D, Task E, Task F.'
			);
			// The next turn gets what is still owed (session 73d19f44: "finish the changes"
			// repeated a blocked call because nothing carried the reason forward).
			// Mutation rows now carry the adapter wall time like read rows do.
			expect(harness.toolExecutions.persistMutation).toHaveBeenCalledTimes(2);
			for (const [input] of harness.toolExecutions.persistMutation.mock.calls) {
				expect(input).toMatchObject({ executionTimeMs: expect.any(Number) });
			}
		} finally {
			await harness.publisher.stop();
		}
	});

	// The next turn's "finish it" recall (session 73d19f44) is rendered from this receipt.
	it('keeps the owed items in the completion receipt of a reviewed unfulfilled turn', async () => {
		const harness = createHarness([]);
		installMoveContractFixture(
			harness,
			MOVE_TASK_IDS,
			[MOVE_TASK_IDS[0]!, MOVE_TASK_IDS[1]!],
			[
				{ type: 'text_delta', text: 'Moved two.' },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			true
		);
		try {
			await harness.executor.execute(job());
			const terminalInput = harness.control.finalize.mock.calls[0]?.[0];
			expect(terminalInput).toMatchObject({
				status: 'completed',
				finishedReason: 'mutation_unfulfilled'
			});
			const receipt = (terminalInput!.assistantMetadata as Record<string, any>)
				.completion_receipt;
			expect(receipt.expectation).toBe('reviewed_request');
			expect(
				receipt.cleanupManifest.items.map((item: { status: string }) => item.status)
			).toEqual(['saved', 'saved', 'pending', 'pending', 'pending', 'pending']);
			expect(terminalInput!.assistantMetadata).not.toHaveProperty('unfinished_continuation');
		} finally {
			await harness.publisher.stop();
		}
	});

	it('leaves a fully fulfilled contract answer untouched', async () => {
		const harness = createHarness([]);
		const targets = [MOVE_TASK_IDS[0]!, MOVE_TASK_IDS[1]!];
		installMoveContractFixture(harness, targets, targets, [
			{ type: 'text_delta', text: 'Moved both tasks into Backlog.' },
			{ type: 'finish', finishedReason: 'stop', usage: null }
		]);

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			expect(harness.control.finalize).toHaveBeenCalledWith(
				expect.objectContaining({
					status: 'completed',
					finishedReason: 'stop',
					assistantText: 'Moved both tasks into Backlog.',
					assistantMetadata: expect.objectContaining({ outcome_status: 'fulfilled' })
				})
			);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('runs the appended disclosure through the provider record-link pass on both finishing paths', async () => {
		const targets = [MOVE_TASK_IDS[0]!, MOVE_TASK_IDS[1]!];
		for (const budgetExpires of [false, true]) {
			const harness = createHarness([], budgetExpires ? { providerBudgetMs: 40 } : {});
			installMoveContractFixture(
				harness,
				targets,
				[targets[0]!],
				budgetExpires
					? null
					: [
							{ type: 'text_delta', text: 'Moved one.' },
							{ type: 'finish', finishedReason: 'stop', usage: null }
						]
			);
			const prepare = harness.provider.prepare as unknown as () => Promise<object>;
			const groundHostText = vi.fn((text: string) =>
				text.replace('Task B', '[Task B](/projects/p/tasks/b)')
			);
			Object.assign(harness.provider, {
				prepare: vi.fn(async () => ({ ...(await prepare()), groundHostText }))
			});
			try {
				await harness.executor.execute(job());
				const terminalInput = harness.control.finalize.mock.calls[0]?.[0];
				if (!terminalInput) throw new Error('Disclosure fixture did not finalize');
				expect(terminalInput.finishedReason).toBe('mutation_unfulfilled');
				expect(terminalInput.assistantText).toContain(
					'Done: 1 of 2 moves. Not yet moved: [Task B](/projects/p/tasks/b).'
				);
				// Only the appended text is passed; the streamed answer already had its pass.
				expect(groundHostText).toHaveBeenCalledOnce();
				expect(groundHostText.mock.calls[0]![0]).not.toContain('Moved one.');
			} finally {
				await harness.publisher.stop();
			}
		}
	});

	it('completes with the partial disclosure when the provider budget expires after a durable write', async () => {
		const harness = createHarness([], { providerBudgetMs: 40 });
		const targets = [MOVE_TASK_IDS[0]!, MOVE_TASK_IDS[1]!];
		// Round 2 never yields: the executor budget is the only thing that ends it.
		installMoveContractFixture(harness, targets, [targets[0]!], null);
		const processingJob = job();

		try {
			await expect(harness.executor.execute(processingJob)).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed',
				queueReconciled: true
			});
			expect(harness.control.recover).not.toHaveBeenCalled();
			expect(harness.control.completeQueueJob).toHaveBeenCalledOnce();
			const terminalInput = harness.control.finalize.mock.calls[0]?.[0];
			if (!terminalInput) throw new Error('Budget fixture did not finalize');
			expect(terminalInput).toMatchObject({
				status: 'completed',
				finishedReason: 'mutation_unfulfilled',
				failureCode: null,
				publicError: null,
				assistantMetadata: expect.objectContaining({ outcome_status: 'unfulfilled' }),
				eventPayload: {
					type: 'done',
					status: 'completed',
					finished_reason: 'mutation_unfulfilled',
					failure_code: null,
					completion_status: 'completed',
					answer_source: 'model'
				},
				timingDraft: expect.objectContaining({ finished_reason: 'mutation_unfulfilled' })
			});
			expect(terminalInput.assistantText).toContain('Done: 1 of 2 moves.');
			expect(terminalInput.assistantText).toContain('Not yet moved: Task B.');
			expect(terminalInput.assistantMetadata).toMatchObject({
				partial_failure_class: 'timeout_post_start',
				partial_failure_code: 'provider_budget_exhausted'
			});
			expect(typedExecutionFailureLog(processingJob)).toMatchObject({
				failure_class: 'timeout_post_start',
				execution_started: true
			});
		} finally {
			await harness.publisher.stop();
		}
	});

	it.each([
		{
			label: 'a permanent provider stream failure',
			error: () =>
				new AgenticChatProviderExecutionError(
					'provider_stream_failed',
					'permanent',
					'Provider stream failed after retry'
				),
			failureClass: 'permanent',
			failureCode: 'provider_stream_failed'
		},
		{
			label: 'a transient provider failure',
			error: () =>
				new AgenticChatProviderExecutionError(
					'provider_unavailable',
					'transient_infra',
					'Provider unavailable after retry'
				),
			failureClass: 'transient_infra',
			failureCode: 'provider_unavailable'
		}
	])(
		'completes with the partial disclosure when $label follows a durable write',
		async ({ error, failureClass, failureCode }) => {
			const harness = createHarness([]);
			const targets = [MOVE_TASK_IDS[0]!, MOVE_TASK_IDS[1]!];
			installMoveContractFixture(harness, targets, [targets[0]!], []);
			const prepare = vi.mocked(harness.provider.prepare!);
			const prepared = prepare.getMockImplementation() as () => Promise<
				Record<string, unknown>
			>;
			prepare.mockImplementation(async () => ({
				...(await prepared()),
				// Round 2 never opens: the provider fails after the first move committed.
				continueWithToolResults: vi.fn(() => {
					throw error();
				})
			}));
			const processingJob = job();

			try {
				await expect(harness.executor.execute(processingJob)).resolves.toMatchObject({
					outcome: 'completed',
					terminalStatus: 'completed',
					queueReconciled: true
				});
				expect(harness.control.recover).not.toHaveBeenCalled();
				const terminalInput = harness.control.finalize.mock.calls[0]?.[0];
				if (!terminalInput) throw new Error('Partial failure fixture did not finalize');
				expect(terminalInput).toMatchObject({
					status: 'completed',
					finishedReason: 'mutation_unfulfilled',
					failureCode: null,
					publicError: null,
					assistantMetadata: expect.objectContaining({
						outcome_status: 'unfulfilled',
						partial_failure_class: failureClass,
						partial_failure_code: failureCode
					}),
					eventPayload: expect.objectContaining({
						status: 'completed',
						finished_reason: 'mutation_unfulfilled'
					})
				});
				expect(terminalInput.assistantText).toContain('Done: 1 of 2 moves.');
				expect(terminalInput.assistantText).toContain('Not yet moved: Task B.');
				expect(typedExecutionFailureLog(processingJob)).toMatchObject({
					execution_error_code: failureCode,
					failure_class: failureClass,
					execution_started: true
				});
			} finally {
				await harness.publisher.stop();
			}
		}
	);

	it('keeps the failure path when the lease is lost after a durable write', async () => {
		// Another worker or the sweep may already own the turn: this worker must not
		// write a "completed" partial over whatever the new owner decides.
		const harness = createHarness([], {
			recovery: [
				recoveryReceipt('finalize_failed', { failure_code: 'timeout_post_start' }),
				recoveryReceipt('queue_reconciled', {
					status: 'failed',
					failure_code: 'timeout_post_start'
				})
			]
		});
		const targets = [MOVE_TASK_IDS[0]!, MOVE_TASK_IDS[1]!];
		installMoveContractFixture(harness, targets, [targets[0]!], []);
		const prepare = vi.mocked(harness.provider.prepare!);
		const prepared = prepare.getMockImplementation() as () => Promise<Record<string, unknown>>;
		prepare.mockImplementation(async () => ({
			...(await prepared()),
			// Round 2 opens after the first move committed, then the lease is lost.
			continueWithToolResults: vi.fn(() =>
				(async function* () {
					harness.leaseController.abort(
						new AgenticChatTurnLeaseLostError(TURN_RUN_ID, EXECUTION_GENERATION, {
							kind: 'lost',
							reason: 'lease_expired'
						})
					);
					// Only the lease can end this round.
					await new Promise<never>(() => undefined);
					yield { type: 'text_delta', text: 'unreachable' } as const;
				})()
			)
		}));
		const processingJob = job();

		try {
			await expect(harness.executor.execute(processingJob)).resolves.toMatchObject({
				outcome: 'failed',
				terminalStatus: 'failed'
			});
			expect(harness.mutation.execute).toHaveBeenCalledOnce();
			expect(harness.control.completeQueueJob).not.toHaveBeenCalled();
			for (const [terminalInput] of harness.control.finalize.mock.calls) {
				expect(terminalInput).toMatchObject({
					status: 'failed',
					failureCode: 'worker_lease_lost'
				});
				expect(terminalInput.assistantText ?? '').not.toContain('Not yet moved');
			}
			expect(harness.control.finalize).toHaveBeenCalledOnce();
		} finally {
			await harness.publisher.stop();
		}
	});

	it('keeps the failure path when a stale-context fence is lost after a durable write', async () => {
		const harness = createHarness([], {
			recovery: [
				recoveryReceipt('finalize_failed', { failure_code: 'stale_context' }),
				recoveryReceipt('queue_reconciled', {
					status: 'failed',
					failure_code: 'stale_context'
				})
			]
		});
		const targets = [MOVE_TASK_IDS[0]!, MOVE_TASK_IDS[1]!];
		installMoveContractFixture(harness, targets, [targets[0]!], []);
		const prepare = vi.mocked(harness.provider.prepare!);
		const prepared = prepare.getMockImplementation() as () => Promise<Record<string, unknown>>;
		prepare.mockImplementation(async () => ({
			...(await prepared()),
			continueWithToolResults: vi.fn(() => {
				throw new AgenticChatProviderExecutionError(
					'provider_context_stale',
					'stale_context',
					'Prepared context is stale'
				);
			})
		}));

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'failed',
				terminalStatus: 'failed'
			});
			expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
				failureClass: 'stale_context'
			});
			expect(harness.control.finalize).toHaveBeenCalledWith(
				expect.objectContaining({ status: 'failed' })
			);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('persists a server receipt after saved writes and an uncertain attempt while keeping the turn failed', async () => {
		const harness = createHarness([], {
			recovery: [
				recoveryReceipt('finalize_failed', { failure_code: 'uncertain_external_commit' }),
				recoveryReceipt('queue_reconciled', {
					status: 'failed',
					failure_code: 'uncertain_external_commit'
				})
			]
		});
		const targets = [...MOVE_TASK_IDS.slice(0, 2), '10000000-0000-4000-8000-000000000099'];
		installMoveContractFixture(harness, targets, targets.slice(0, 2), [], true);
		harness.mutation.execute.mockReset();
		harness.mutation.execute
			.mockResolvedValueOnce({
				effectId: EFFECT_ID,
				canonicalArgumentHash: 'a'.repeat(64),
				downstreamIdempotencyKey: 'key',
				downstreamReceipt: { status: 'moved', task: { id: targets[0]!, title: 'Task A' } },
				replayed: false
			})
			.mockRejectedValueOnce(
				new AgenticChatEffectExecutionError(
					'uncertain_external_commit',
					SECOND_EFFECT_ID,
					'connection closed after possible commit'
				)
			);
		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'failed',
				terminalStatus: 'failed',
				queueReconciled: true
			});
			expect(harness.mutation.execute).toHaveBeenCalledTimes(2);
			const terminal = harness.control.finalize.mock.calls[0]![0];
			expect(terminal).toMatchObject({
				status: 'failed',
				failureCode: 'uncertain_external_commit',
				assistantMessageId: expect.any(String),
				assistantMetadata: {
					completion_status: 'failed',
					answer_source: 'harness',
					failure_disclosure_version: 1,
					cleanup_continuation: {
						version: 1,
						manifest: {
							items: [
								{ targetId: targets[0], status: 'saved' },
								{ targetId: targets[1], status: 'uncertain' },
								{ targetId: targets[2], status: 'pending' }
							]
						}
					},
					uncertain_effects: [
						{ effect_id: SECOND_EFFECT_ID, tool_name: 'move_onto_task' }
					],
					completion_receipt: {
						request: { disposition: 'request_uncertain' },
						cleanupManifest: {
							items: [
								{ targetId: targets[0], status: 'saved' },
								{ targetId: targets[1], status: 'uncertain' },
								{ targetId: targets[2], status: 'pending' }
							]
						}
					}
				}
			});
			expect(terminal.assistantText).toContain('Task A');
			expect(terminal.assistantText).toContain(targets[1]);
			expect(terminal.assistantText).toContain(
				'Reconcile the uncertain attempts before retrying'
			);
			expect(terminal.lastTurnContext).toBeNull();
			expect(terminal.promptTokens).toBeNull();
		} finally {
			await harness.publisher.stop();
		}
	});

	it('keeps the failure path when a committed mutation receipt cannot be persisted after a durable write', async () => {
		// Review of AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F56: the second move
		// committed at the gateway but its chat_tool_executions row timed out.
		// The partial-completion lane must not report that move as not done.
		const harness = createHarness([], {
			recovery: [
				recoveryReceipt('finalize_failed', { failure_code: 'transient_infra' }),
				recoveryReceipt('queue_reconciled', {
					status: 'failed',
					failure_code: 'transient_infra'
				})
			]
		});
		const targets = [MOVE_TASK_IDS[0]!, MOVE_TASK_IDS[1]!];
		// Both moves execute; the first persists, the second commits at the
		// gateway and then its receipt row times out.
		installMoveContractFixture(harness, targets, targets, []);
		const secondEffectId = MOVE_STEP_TRANSITIONS[1]![3];
		harness.toolExecutions.persistMutation.mockImplementation(async (input) => {
			if (input.effectId === secondEffectId) {
				throw new AgenticChatToolExecutionTimeoutError(10);
			}
		});
		const processingJob = job();

		try {
			await expect(harness.executor.execute(processingJob)).resolves.toMatchObject({
				outcome: 'failed',
				terminalStatus: 'failed'
			});
			expect(harness.mutation.execute).toHaveBeenCalledTimes(2);
			expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
				failureClass: 'transient_infra'
			});
			for (const [terminalInput] of harness.control.finalize.mock.calls) {
				expect(terminalInput.status).not.toBe('completed');
				expect(terminalInput.assistantText ?? '').not.toContain('Not yet moved');
			}
			expect(typedExecutionFailureLog(processingJob)).toMatchObject({
				failure_class: 'transient_infra',
				execution_started: true
			});
		} finally {
			await harness.publisher.stop();
		}
	});

	it('rejects a repeat call of a tool whose earlier failure was a backend contract mismatch', async () => {
		const harness = createHarness([]);
		harness.mutation.execute.mockRejectedValueOnce(
			new AgenticChatEffectExecutionError(
				'permanent',
				EFFECT_ID,
				'Background delegation is unavailable: the server-side dispatch function does not match this worker. The arguments were valid and retrying with different arguments will not help.',
				'delegate_task_backend_contract_mismatch'
			)
		);
		const rounds: AgenticChatProviderToolRoundInputV1[] = [];
		const continueWithToolResults = vi.fn((input: AgenticChatProviderToolRoundInputV1) => {
			rounds.push(input);
			return (async function* () {
				if (input.round === 2) {
					yield {
						type: 'mutating_tool',
						callTransitionId: SECOND_CALL_TRANSITION_ID,
						resultTransitionId: SECOND_RESULT_TRANSITION_ID,
						logicalOperationId: SECOND_LOGICAL_OPERATION_ID,
						providerToolCallId: 'provider-delegate-retry',
						toolName: 'delegate_task',
						operationName: 'agent.run.dispatch',
						arguments: { task_id: 'db000000-0000-4000-8000-000000000003' },
						downstreamIdempotencySupported: false
					} as const;
					return;
				}
				yield { type: 'text_delta', text: 'Delegation is unavailable right now.' } as const;
				yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
			})();
		});
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'mutating_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							logicalOperationId: LOGICAL_OPERATION_ID,
							providerToolCallId: 'provider-delegate-first',
							toolName: 'delegate_task',
							operationName: 'agent.run.dispatch',
							arguments: { task_id: 'db000000-0000-4000-8000-000000000002' },
							downstreamIdempotencySupported: false
						} as const;
					})(),
				continueWithToolResults,
				invalidateReadMemo: vi.fn(),
				release: vi.fn()
			}))
		});

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			// The adapter ran once; the retry was answered structurally.
			expect(harness.mutation.execute).toHaveBeenCalledOnce();
			expect(harness.toolExecutions.persistFailure).toHaveBeenCalledTimes(2);
			expect(harness.toolExecutions.persistFailure.mock.calls[1]?.[0]).toMatchObject({
				providerToolCallId: 'provider-delegate-retry',
				toolName: 'delegate_task',
				failureKind: 'mutation',
				error: expect.stringContaining(
					'delegate_task already failed permanently this turn; do not retry it.'
				)
			});
			expect(rounds[1]?.results).toEqual([
				expect.objectContaining({
					providerToolCallId: 'provider-delegate-retry',
					failure: expect.objectContaining({
						kind: 'known_execution_failure',
						error: expect.stringContaining('already failed permanently this turn')
					})
				})
			]);
			expect(harness.semanticInputs).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						event_type: 'tool_result',
						event_payload: expect.objectContaining({
							result: expect.objectContaining({
								tool_call_id: 'provider-delegate-retry',
								success: false,
								effect_id: null
							})
						})
					})
				])
			);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('never caps a tool from the wording of its failure message alone', async () => {
		const harness = createHarness([]);
		harness.mutation.execute.mockRejectedValueOnce(
			new AgenticChatEffectExecutionError(
				'permanent',
				EFFECT_ID,
				'Background delegation is unavailable: the server-side dispatch function does not match this worker. The arguments were valid and retrying with different arguments will not help.'
			)
		);
		const rounds: AgenticChatProviderToolRoundInputV1[] = [];
		const continueWithToolResults = vi.fn((input: AgenticChatProviderToolRoundInputV1) => {
			rounds.push(input);
			return (async function* () {
				if (input.round === 2) {
					yield {
						type: 'mutating_tool',
						callTransitionId: SECOND_CALL_TRANSITION_ID,
						resultTransitionId: SECOND_RESULT_TRANSITION_ID,
						logicalOperationId: SECOND_LOGICAL_OPERATION_ID,
						providerToolCallId: 'provider-delegate-retry',
						toolName: 'delegate_task',
						operationName: 'agent.run.dispatch',
						arguments: { task_id: 'db000000-0000-4000-8000-000000000003' },
						downstreamIdempotencySupported: false
					} as const;
					return;
				}
				yield { type: 'text_delta', text: 'Delegation is unavailable right now.' } as const;
				yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
			})();
		});
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'mutating_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							logicalOperationId: LOGICAL_OPERATION_ID,
							providerToolCallId: 'provider-delegate-first',
							toolName: 'delegate_task',
							operationName: 'agent.run.dispatch',
							arguments: { task_id: 'db000000-0000-4000-8000-000000000002' },
							downstreamIdempotencySupported: false
						} as const;
					})(),
				continueWithToolResults,
				invalidateReadMemo: vi.fn(),
				release: vi.fn()
			}))
		});

		try {
			await harness.executor.execute(job());
			// No structured failure code: the different-argument retry reaches the adapter.
			expect(harness.mutation.execute).toHaveBeenCalledTimes(2);
			for (const [failure] of harness.toolExecutions.persistFailure.mock.calls) {
				expect(String((failure as { error?: unknown }).error ?? '')).not.toContain(
					'already failed permanently this turn'
				);
			}
		} finally {
			await harness.publisher.stop();
		}
	});

	it('caps only the identical retry after an argument-level permanent failure', async () => {
		const harness = createHarness([]);
		harness.mutation.execute.mockRejectedValueOnce(
			new AgenticChatEffectExecutionError('permanent', EFFECT_ID, 'Task not found')
		);
		const missingArguments = {
			task_id: 'db000000-0000-4000-8000-000000000002',
			state_key: 'done'
		};
		const otherArguments = {
			task_id: 'db000000-0000-4000-8000-000000000003',
			state_key: 'done'
		};
		const rounds: AgenticChatProviderToolRoundInputV1[] = [];
		const continueWithToolResults = vi.fn((input: AgenticChatProviderToolRoundInputV1) => {
			rounds.push(input);
			return (async function* () {
				if (input.round === 2) {
					yield {
						type: 'mutating_tool',
						callTransitionId: SECOND_CALL_TRANSITION_ID,
						resultTransitionId: SECOND_RESULT_TRANSITION_ID,
						logicalOperationId: SECOND_LOGICAL_OPERATION_ID,
						providerToolCallId: 'provider-identical-retry',
						toolName: 'update_onto_task',
						operationName: 'onto.task.update',
						arguments: { state_key: 'done', task_id: missingArguments.task_id },
						downstreamIdempotencySupported: false
					} as const;
					yield {
						type: 'mutating_tool',
						callTransitionId: THIRD_CALL_TRANSITION_ID,
						resultTransitionId: THIRD_RESULT_TRANSITION_ID,
						logicalOperationId: THIRD_LOGICAL_OPERATION_ID,
						providerToolCallId: 'provider-other-target',
						toolName: 'update_onto_task',
						operationName: 'onto.task.update',
						arguments: otherArguments,
						downstreamIdempotencySupported: false
					} as const;
					return;
				}
				yield { type: 'text_delta', text: 'Marked the second task done.' } as const;
				yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
			})();
		});
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'mutating_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							logicalOperationId: LOGICAL_OPERATION_ID,
							providerToolCallId: 'provider-missing-target',
							toolName: 'update_onto_task',
							operationName: 'onto.task.update',
							arguments: missingArguments,
							downstreamIdempotencySupported: false
						} as const;
					})(),
				continueWithToolResults,
				invalidateReadMemo: vi.fn(),
				release: vi.fn()
			}))
		});

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			// First call failed, identical retry was capped, the other target ran.
			expect(harness.mutation.execute).toHaveBeenCalledTimes(2);
			expect(harness.toolExecutions.persistMutation).toHaveBeenCalledOnce();
			expect(harness.toolExecutions.persistFailure).toHaveBeenCalledTimes(2);
			expect(harness.toolExecutions.persistFailure.mock.calls[1]?.[0]).toMatchObject({
				providerToolCallId: 'provider-identical-retry',
				error: expect.stringContaining('already called with these exact arguments')
			});
			expect(rounds[1]?.results.map((result) => result.providerToolCallId)).toEqual([
				'provider-identical-retry',
				'provider-other-target'
			]);
			expect(rounds[1]?.results[1]).toMatchObject({
				mutation: expect.objectContaining({ operationName: 'onto.task.update' })
			});
		} finally {
			await harness.publisher.stop();
		}
	});

	it('lets the model retry a write the database rolled back', async () => {
		const harness = createHarness([]);
		harness.mutation.execute.mockRejectedValueOnce(
			new AgenticChatEffectExecutionError(
				'permanent',
				EFFECT_ID,
				'The database was busy and rolled this write back, so nothing was saved (deadlock detected). The same call can be made again.',
				'update_onto_task_database_busy',
				true
			)
		);
		const taskArguments = {
			task_id: 'db000000-0000-4000-8000-000000000002',
			state_key: 'done'
		};
		const rounds: AgenticChatProviderToolRoundInputV1[] = [];
		const continueWithToolResults = vi.fn((input: AgenticChatProviderToolRoundInputV1) => {
			rounds.push(input);
			return (async function* () {
				if (input.round === 2) {
					yield {
						type: 'mutating_tool',
						callTransitionId: SECOND_CALL_TRANSITION_ID,
						resultTransitionId: SECOND_RESULT_TRANSITION_ID,
						logicalOperationId: SECOND_LOGICAL_OPERATION_ID,
						providerToolCallId: 'provider-busy-retry',
						toolName: 'update_onto_task',
						operationName: 'onto.task.update',
						arguments: { ...taskArguments },
						downstreamIdempotencySupported: false
					} as const;
					return;
				}
				yield { type: 'text_delta', text: 'Marked it done.' } as const;
				yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
			})();
		});
		Object.assign(harness.provider, {
			prepare: vi.fn(async () => ({
				stream: () =>
					(async function* () {
						yield {
							type: 'mutating_tool',
							callTransitionId: CALL_TRANSITION_ID,
							resultTransitionId: RESULT_TRANSITION_ID,
							logicalOperationId: LOGICAL_OPERATION_ID,
							providerToolCallId: 'provider-busy-first',
							toolName: 'update_onto_task',
							operationName: 'onto.task.update',
							arguments: taskArguments,
							downstreamIdempotencySupported: false
						} as const;
					})(),
				continueWithToolResults,
				invalidateReadMemo: vi.fn(),
				release: vi.fn()
			}))
		});

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			// The rolled-back call is not capped: the identical retry ran and landed.
			expect(harness.mutation.execute).toHaveBeenCalledTimes(2);
			expect(harness.toolExecutions.persistFailure).toHaveBeenCalledOnce();
			expect(harness.toolExecutions.persistMutation).toHaveBeenCalledOnce();
			expect(rounds[0]?.results[0]).toMatchObject({
				failure: expect.objectContaining({
					kind: 'known_execution_failure',
					error: expect.stringContaining('nothing was saved')
				})
			});
			expect(rounds[1]?.results[0]).toMatchObject({
				providerToolCallId: 'provider-busy-retry',
				mutation: expect.objectContaining({ operationName: 'onto.task.update' })
			});
		} finally {
			await harness.publisher.stop();
		}
	});
});

const SECOND_LOGICAL_OPERATION_ID = 'c1000000-0000-4000-8000-00000000001c';
const THIRD_LOGICAL_OPERATION_ID = 'c2000000-0000-4000-8000-00000000002c';
const SECOND_EFFECT_ID = 'd1000000-0000-5000-8000-00000000001d';
const MOVE_TASK_IDS = [
	'aa000000-0000-4000-8000-000000000001',
	'aa000000-0000-4000-8000-000000000002',
	'aa000000-0000-4000-8000-000000000003',
	'aa000000-0000-4000-8000-000000000004',
	'aa000000-0000-4000-8000-000000000005',
	'aa000000-0000-4000-8000-000000000006'
];
const MOVE_TASK_TITLES = ['Task A', 'Task B', 'Task C', 'Task D', 'Task E', 'Task F'];
const MOVE_DESTINATION_PROJECT_ID = 'bb000000-0000-4000-8000-000000000001';
const MOVE_STEP_TRANSITIONS = [
	[THIRD_CALL_TRANSITION_ID, THIRD_RESULT_TRANSITION_ID, LOGICAL_OPERATION_ID, EFFECT_ID],
	[
		VALIDATION_CALL_TRANSITION_ID,
		VALIDATION_RESULT_TRANSITION_ID,
		SECOND_LOGICAL_OPERATION_ID,
		SECOND_EFFECT_ID
	]
] as const;

/**
 * Round 1: declare a move contract over `declaredTargetIds`, list the tasks
 * (so titles are durable evidence), and move `movedTargetIds`. Round 2 yields
 * `roundTwoSteps`, or hangs forever when null so only the budget can end it.
 */
function installMoveContractFixture(
	harness: ReturnType<typeof createHarness>,
	declaredTargetIds: string[],
	movedTargetIds: string[],
	roundTwoSteps: AgenticChatTurnProviderStepV1[] | null,
	batchExpectation = false
): void {
	const requestExpectation = {
		outcomes: [
			{
				action: 'move',
				entity_kind: 'task',
				target_ids: declaredTargetIds,
				minimum_successful_effects: declaredTargetIds.length
			}
		]
	};
	harness.readTool.execute.mockImplementation(async (input) => {
		if (input.providerToolCallId === 'provider-declare-moves') {
			return {
				result: {
					status: 'declared',
					...(batchExpectation
						? {
								status: 'mutation_batch_review_approved',
								batch_sha256: 'a'.repeat(64),
								request_expectation: requestExpectation
							}
						: {}),
					contract: {
						version: 1,
						source: 'declared',
						outcomes: [
							{
								id: 'declared-1',
								action: 'move',
								entityKind: 'task',
								targetIds: declaredTargetIds,
								requiredFields: [],
								minimumSuccessfulEffects: declaredTargetIds.length
							}
						]
					}
				},
				executionTimeMs: 0,
				tokensConsumed: null,
				affectedEntities: [],
				toolCategory: 'control',
				resultCount: null,
				zeroResult: null,
				requiresUserAction: false
			};
		}
		return {
			result: {
				results: declaredTargetIds.map((id) => ({
					id,
					type: 'task',
					title: MOVE_TASK_TITLES[MOVE_TASK_IDS.indexOf(id)],
					state_key: 'todo'
				}))
			},
			executionTimeMs: 1,
			tokensConsumed: null,
			affectedEntities: [],
			toolCategory: 'read',
			resultCount: declaredTargetIds.length,
			zeroResult: false,
			requiresUserAction: false
		};
	});
	for (const taskId of movedTargetIds) {
		const effectId = MOVE_STEP_TRANSITIONS[movedTargetIds.indexOf(taskId)]![3];
		harness.mutation.execute.mockResolvedValueOnce({
			effectId,
			canonicalArgumentHash: 'a'.repeat(64),
			downstreamIdempotencyKey: `chat-effect:${effectId}`,
			downstreamReceipt: {
				status: 'moved',
				task: { id: taskId, title: MOVE_TASK_TITLES[MOVE_TASK_IDS.indexOf(taskId)] }
			},
			replayed: false
		});
	}
	Object.assign(harness.provider, {
		prepare: vi.fn(async () => ({
			stream: () =>
				(async function* () {
					yield {
						type: 'read_tool',
						callTransitionId: CALL_TRANSITION_ID,
						resultTransitionId: RESULT_TRANSITION_ID,
						providerToolCallId: 'provider-declare-moves',
						toolName: batchExpectation
							? 'approve_mutation_batch_review'
							: 'declare_turn_contract',
						arguments: {
							...(batchExpectation
								? {
										batch_sha256: 'a'.repeat(64),
										request_expectation: requestExpectation
									}
								: {}),
							outcomes: [
								{
									action: 'move',
									entity_kind: 'task',
									target_ids: declaredTargetIds,
									minimum_successful_effects: declaredTargetIds.length
								}
							]
						}
					} as const;
					yield {
						type: 'read_tool',
						callTransitionId: SECOND_CALL_TRANSITION_ID,
						resultTransitionId: SECOND_RESULT_TRANSITION_ID,
						providerToolCallId: 'provider-list-tasks',
						toolName: 'search_project',
						arguments: { query: 'backlog' }
					} as const;
					for (const taskId of movedTargetIds) {
						const [callTransitionId, resultTransitionId, logicalOperationId] =
							MOVE_STEP_TRANSITIONS[movedTargetIds.indexOf(taskId)]!;
						yield {
							type: 'mutating_tool',
							callTransitionId,
							resultTransitionId,
							logicalOperationId,
							providerToolCallId: `provider-move-${taskId}`,
							toolName: 'move_onto_task',
							operationName: 'onto.task.move',
							arguments: {
								task_id: taskId,
								expected_source_project_id: 'project-1',
								destination_project_id: MOVE_DESTINATION_PROJECT_ID
							},
							downstreamIdempotencySupported: false
						} as const;
					}
				})(),
			continueWithToolResults: vi.fn(() =>
				(async function* () {
					if (roundTwoSteps === null) {
						await new Promise<never>(() => undefined);
						return;
					}
					for (const step of roundTwoSteps) yield step;
				})()
			),
			invalidateReadMemo: vi.fn(),
			release: vi.fn()
		}))
	});
}

/**
 * Case 14, repetition 1 of the 2026-09-21 gate (turn 8f1ed224): five parallel
 * reads, four-wide concurrency, and a stalled ownership check. Retained
 * evidence showed four `claim_agentic_chat_turn` requests started within 1 ms,
 * none cancelled at the 10 s deadline, all returning HTTP 500 after ~46 s, and
 * the turn failing as `failure_class: unknown` with error code `Error`.
 */
function readBurstSteps(count: number) {
	return Array.from({ length: count }, (_, index) => ({
		type: 'read_tool' as const,
		callTransitionId: `c000000${index + 1}-0000-4000-8000-00000000000c`,
		resultTransitionId: `d000000${index + 1}-0000-4000-8000-00000000000d`,
		providerToolCallId: `provider-burst-read-${index + 1}`,
		toolName: 'fixture_project_read',
		arguments: { projectId: `da000000-0000-4000-8000-00000000000${index + 1}` }
	}));
}

function prepareReadBurst(
	harness: ReturnType<typeof createHarness>,
	count: number,
	continueWithToolResults: ReturnType<typeof vi.fn>,
	promptSnapshot?: AgenticChatPreparedPromptSnapshotV1
) {
	Object.assign(harness.provider, {
		prepare: vi.fn(async () => ({
			...(promptSnapshot ? { promptSnapshot } : {}),
			stream: () => {
				harness.log.push('provider');
				return (async function* () {
					for (const step of readBurstSteps(count)) yield step;
				})();
			},
			continueWithToolResults,
			release: vi.fn()
		}))
	});
}

function finishAfterReads() {
	return vi.fn(() =>
		(async function* () {
			yield { type: 'text_delta', text: 'Every read is in.' } as const;
			yield { type: 'finish', finishedReason: 'stop', usage: null } as const;
		})()
	);
}

describe('AgenticChatTurnExecutor read-tool fence sharing', () => {
	it('shares one fence claim per burst, retries it once, cancels it at each deadline, and fails as transient infrastructure (case 14 reproduction)', async () => {
		const harness = createHarness([], {
			overheadTimeoutMs: 100,
			maxToolConcurrency: 4,
			recovery: [recoveryReceipt('retry_scheduled')]
		});
		const fenceSignals: Array<AbortSignal | undefined> = [];
		let calls = 0;
		harness.control.claim.mockImplementation(((_input: unknown, signal?: AbortSignal) => {
			calls += 1;
			if (calls === 1) return Promise.resolve(claim);
			fenceSignals.push(signal);
			harness.log.push(`fence_claim:${fenceSignals.length}`);
			// The burst's shared check and its one shared retry both hang.
			if (fenceSignals.length <= 2) return new Promise<never>(() => undefined);
			return Promise.resolve({
				...claim,
				outcome: 'matching_current_claim' as const,
				executionMayStart: false
			});
		}) as never);
		const continueWithToolResults = vi.fn();
		prepareReadBurst(harness, 5, continueWithToolResults);
		const processingJob = job();

		try {
			await expect(harness.executor.execute(processingJob)).resolves.toMatchObject({
				outcome: 'requeued',
				terminalStatus: null
			});
			// One admission claim, one shared check for the four-wide burst, one
			// shared retry of it, and one fresh check for the fifth read that only
			// starts once a slot frees.
			expect(harness.control.claim).toHaveBeenCalledTimes(4);
			expect(fenceSignals).toHaveLength(3);
			for (const hung of fenceSignals.slice(0, 2)) {
				expect(hung?.aborted).toBe(true);
				expect(hung?.reason).toBeInstanceOf(AgenticChatReadToolFenceTimeoutError);
			}
			expect(fenceSignals[2]?.aborted).toBe(false);
			// The burst never reached a tool; only the freshly fenced fifth read ran.
			expect(harness.readTool.execute).toHaveBeenCalledTimes(1);
			expect(harness.readTool.execute.mock.calls[0]?.[0]).toMatchObject({
				providerToolCallId: 'provider-burst-read-5'
			});
			expect(continueWithToolResults).not.toHaveBeenCalled();
			expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
				failureClass: 'transient_infra',
				errorMessage: expect.stringContaining(
					'read-tool fence claim exceeded its 100ms overhead deadline'
				)
			});
			const graph = processingJob.log.mock.calls
				.map(([message]) => JSON.parse(message) as Record<string, unknown>)
				.find((record) => record.event === 'agentic_chat_tool_execution_graph');
			expect(graph).toMatchObject({
				call_count: 5,
				failed_call_count: 4,
				max_observed_concurrency: 4
			});
		} finally {
			await harness.publisher.stop();
		}
	});

	it('retries a statement-timed-out fence check once and runs every read (case 13 reproduction)', async () => {
		const harness = createHarness([], { overheadTimeoutMs: 100, maxToolConcurrency: 4 });
		let calls = 0;
		harness.control.claim.mockImplementation((() => {
			calls += 1;
			if (calls === 1) return Promise.resolve(claim);
			if (calls === 2) {
				return Promise.reject(
					new AgenticChatExecutionControlRpcError(
						'claim_agentic_chat_turn',
						'57014',
						'canceling statement due to statement timeout'
					)
				);
			}
			return Promise.resolve({
				...claim,
				outcome: 'matching_current_claim' as const,
				executionMayStart: false
			});
		}) as never);
		const continueWithToolResults = finishAfterReads();
		prepareReadBurst(harness, 4, continueWithToolResults);

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			expect(harness.readTool.execute).toHaveBeenCalledTimes(4);
			expect(continueWithToolResults).toHaveBeenCalledOnce();
			expect(harness.control.recover).not.toHaveBeenCalled();
		} finally {
			await harness.publisher.stop();
		}
	});

	it('fails a turn whose fence check times out twice as infrastructure and says nothing changed', async () => {
		const harness = createHarness([], {
			overheadTimeoutMs: 100,
			maxToolConcurrency: 4,
			recovery: [recoveryReceipt('finalize_failed')]
		});
		let calls = 0;
		harness.control.claim.mockImplementation((() => {
			calls += 1;
			if (calls === 1) return Promise.resolve(claim);
			return Promise.reject(
				new AgenticChatExecutionControlRpcError(
					'claim_agentic_chat_turn',
					'57014',
					'canceling statement due to statement timeout'
				)
			);
		}) as never);
		const continueWithToolResults = finishAfterReads();
		prepareReadBurst(harness, 4, continueWithToolResults);
		const processingJob = job();

		try {
			await expect(harness.executor.execute(processingJob)).resolves.toMatchObject({
				terminalStatus: 'failed'
			});
			expect(harness.readTool.execute).not.toHaveBeenCalled();
			expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
				failureClass: 'transient_infra'
			});
			expect(typedExecutionFailureLog(processingJob)).toMatchObject({
				execution_error_code: '57014',
				failure_class: 'transient_infra',
				retry_classification: 'transient_safe',
				execution_started: true
			});
			expect(harness.control.finalize).toHaveBeenCalledWith(
				expect.objectContaining({
					status: 'failed',
					publicError: AGENTIC_CHAT_INFRA_FAILURE_NOTHING_CHANGED_COPY
				})
			);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('keeps the generic failure copy when recovery reclassifies an infrastructure failure', async () => {
		const harness = createHarness([], {
			overheadTimeoutMs: 100,
			maxToolConcurrency: 4,
			recovery: [
				recoveryReceipt('finalize_failed', { failure_code: 'uncertain_external_commit' })
			]
		});
		let calls = 0;
		harness.control.claim.mockImplementation((() => {
			calls += 1;
			if (calls === 1) return Promise.resolve(claim);
			return Promise.reject(
				new AgenticChatExecutionControlRpcError(
					'claim_agentic_chat_turn',
					'57014',
					'timeout'
				)
			);
		}) as never);
		prepareReadBurst(harness, 1, finishAfterReads());

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				terminalStatus: 'failed'
			});
			expect(harness.control.finalize).toHaveBeenCalledWith(
				expect.objectContaining({
					failureCode: 'uncertain_external_commit',
					publicError: 'An error occurred while streaming.'
				})
			);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('issues one ownership check for a four-wide read burst and runs every read', async () => {
		const harness = createHarness([], { maxToolConcurrency: 4 });
		const continueWithToolResults = finishAfterReads();
		prepareReadBurst(harness, 4, continueWithToolResults);

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			// Admission claim plus one shared fence claim for the whole burst.
			expect(harness.control.claim).toHaveBeenCalledTimes(2);
			expect(harness.readTool.execute).toHaveBeenCalledTimes(4);
			expect(harness.toolExecutions.persistRead).toHaveBeenCalledTimes(4);
			expect(continueWithToolResults).toHaveBeenCalledOnce();
			expect(harness.control.finalize).toHaveBeenCalledWith(
				expect.objectContaining({
					assistantMetadata: expect.objectContaining({ tool_call_count: 4 })
				})
			);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('starts no read when the shared ownership check names another generation', async () => {
		const harness = createHarness([], {
			maxToolConcurrency: 4,
			recovery: [recoveryReceipt('stale_generation')]
		});
		let calls = 0;
		harness.control.claim.mockImplementation((() => {
			calls += 1;
			return Promise.resolve(
				calls === 1
					? claim
					: {
							...claim,
							outcome: 'matching_current_claim' as const,
							executionMayStart: false,
							executionGeneration: EXECUTION_GENERATION + 1
						}
			);
		}) as never);
		const continueWithToolResults = finishAfterReads();
		prepareReadBurst(harness, 4, continueWithToolResults);

		try {
			await expect(harness.executor.execute(job())).resolves.toBeDefined();
			expect(harness.control.claim).toHaveBeenCalledTimes(2);
			expect(harness.readTool.execute).not.toHaveBeenCalled();
			expect(harness.toolExecutions.persistRead).not.toHaveBeenCalled();
			expect(continueWithToolResults).not.toHaveBeenCalled();
		} finally {
			await harness.publisher.stop();
		}
	});

	it('starts no read when the shared ownership check reports a cancellation request', async () => {
		const harness = createHarness([], {
			maxToolConcurrency: 4,
			recovery: [
				recoveryReceipt('finalize_cancelled'),
				recoveryReceipt('queue_reconciled', {
					status: 'cancelled',
					failure_code: 'cancelled'
				})
			]
		});
		let calls = 0;
		harness.control.claim.mockImplementation((() => {
			calls += 1;
			return Promise.resolve(
				calls === 1
					? claim
					: {
							...claim,
							outcome: 'cancel_requested' as const,
							executionMayStart: false
						}
			);
		}) as never);
		const continueWithToolResults = finishAfterReads();
		prepareReadBurst(harness, 4, continueWithToolResults);

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'cancelled'
			});
			expect(harness.control.claim).toHaveBeenCalledTimes(2);
			expect(harness.readTool.execute).not.toHaveBeenCalled();
			expect(continueWithToolResults).not.toHaveBeenCalled();
			expect(harness.control.recover).toHaveBeenCalledWith(
				expect.objectContaining({ failureClass: 'cancelled' })
			);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('starts the prompt-snapshot write before the first tool batch so the fence never queues behind its row lock', async () => {
		const harness = createHarness([], { promptSnapshot: fixturePromptSnapshot });
		let calls = 0;
		harness.control.claim.mockImplementation((() => {
			calls += 1;
			if (calls > 1) harness.log.push('fence_claim');
			return Promise.resolve(
				calls === 1
					? claim
					: {
							...claim,
							outcome: 'matching_current_claim' as const,
							executionMayStart: false
						}
			);
		}) as never);
		const continueWithToolResults = finishAfterReads();
		prepareReadBurst(harness, 1, continueWithToolResults, fixturePromptSnapshot);

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed'
			});
			expect(harness.promptSnapshots.persist).toHaveBeenCalledOnce();
			const snapshotAt = harness.log.indexOf('prompt_snapshot');
			expect(snapshotAt).toBeGreaterThan(harness.log.indexOf('provider'));
			expect(snapshotAt).toBeLessThan(harness.log.indexOf('fence_claim'));
		} finally {
			await harness.publisher.stop();
		}
	});
});

describe('AgenticChatTurnExecutor completion receipts', () => {
	function completionReceipt(harness: ReturnType<typeof createHarness>) {
		const terminalInput = harness.control.finalize.mock.calls[0]?.[0];
		if (!terminalInput) throw new Error('fixture did not finalize');
		return (terminalInput.assistantMetadata as Record<string, unknown>).completion_receipt as
			| Record<string, unknown>
			| undefined;
	}
	it('persists the original batch checklist and reports unproposed targets as unfinished', async () => {
		const harness = createHarness([]);
		installMoveContractFixture(
			harness,
			MOVE_TASK_IDS,
			[MOVE_TASK_IDS[0]!],
			[
				{ type: 'text_delta', text: 'All done.' },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			true
		);
		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed'
			});
			expect(completionReceipt(harness)).toMatchObject({
				expectation: 'reviewed_request',
				request: { disposition: 'request_partial', outcomeStatus: 'unfulfilled' },
				requestExpectation: {
					outcomes: [expect.objectContaining({ targetIds: MOVE_TASK_IDS })]
				}
			});
			const terminal = harness.control.finalize.mock.calls[0]![0];
			expect(terminal.assistantMetadata).toMatchObject({ outcome_status: 'unfulfilled' });
			expect(terminal.assistantMetadata).not.toHaveProperty('turn_contract');
			expect(terminal.assistantText).toContain('Task F');
			expect(terminal.finishedReason).toBe('mutation_unfulfilled');
		} finally {
			await harness.publisher.stop();
		}
	});

	it('persists a fulfilled receipt only when the ledger proves every contract outcome', async () => {
		const harness = createHarness([]);
		const targets = [MOVE_TASK_IDS[0]!, MOVE_TASK_IDS[1]!];
		installMoveContractFixture(harness, targets, targets, [
			{ type: 'text_delta', text: 'Moved both tasks into Backlog.' },
			{ type: 'finish', finishedReason: 'stop', usage: null }
		]);
		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed'
			});
			expect(completionReceipt(harness)).toMatchObject({
				version: 1,
				expectation: 'turn_contract',
				contractSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
				stages: [],
				unreviewedWriteCallIds: targets.map((taskId) => `provider-move-${taskId}`),
				failedUnreviewedWriteCallIds: [],
				request: {
					disposition: 'request_fulfilled',
					outcomeStatus: 'fulfilled',
					reasons: []
				}
			});
		} finally {
			await harness.publisher.stop();
		}
	});

	it('persists a partial receipt naming the unmet outcome when only some targets moved', async () => {
		const harness = createHarness([]);
		installMoveContractFixture(
			harness,
			MOVE_TASK_IDS,
			[MOVE_TASK_IDS[0]!, MOVE_TASK_IDS[1]!],
			[
				{ type: 'text_delta', text: 'Moved Task A and Task B into Backlog.' },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			]
		);
		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			const receipt = completionReceipt(harness);
			expect(receipt).toMatchObject({
				expectation: 'turn_contract',
				request: {
					disposition: 'request_partial',
					outcomeStatus: 'unfulfilled',
					reasons: expect.arrayContaining([
						'outcome_unfulfilled',
						'missing_targets:outcome_1'
					])
				}
			});
			const outcomes = (receipt?.request as { outcomes: Array<Record<string, unknown>> })
				.outcomes;
			expect(outcomes[0]).toMatchObject({
				fulfilled: false,
				matchedEffects: 2,
				requiredEffects: MOVE_TASK_IDS.length
			});
		} finally {
			await harness.publisher.stop();
		}
	});

	it('leaves no receipt on a cancelled terminal', async () => {
		const harness = createHarness(
			[
				{
					type: 'mutating_tool',
					logicalProviderRound: 1,
					callTransitionId: CALL_TRANSITION_ID,
					resultTransitionId: RESULT_TRANSITION_ID,
					logicalOperationId: LOGICAL_OPERATION_ID,
					providerToolCallId: 'provider-mutation-call-receipt-cancelled',
					toolName: 'fixture_project_write',
					operationName: 'update_project',
					arguments: { projectId: 'project-1', name: 'Updated' },
					downstreamIdempotencySupported: true
				},
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{
				recovery: [
					recoveryReceipt('finalize_cancelled'),
					recoveryReceipt('queue_reconciled', {
						status: 'cancelled',
						failure_code: 'cancelled'
					})
				]
			}
		);
		harness.mutation.execute.mockImplementationOnce(async () => {
			harness.cancellationController.abort(
				new AgenticChatCancellationError({
					turn_run_id: TURN_RUN_ID,
					execution_generation: EXECUTION_GENERATION,
					signal_id: 'c0000000-0000-4000-8000-00000000000c',
					cancel_reason: 'user_cancelled',
					cancel_source: 'browser',
					cancel_requested_at: '2026-08-03T12:00:00.000Z',
					consumed_at: '2026-08-03T12:00:00.100Z'
				})
			);
			return {
				effectId: EFFECT_ID,
				canonicalArgumentHash: 'a'.repeat(64),
				downstreamIdempotencyKey: `chat-effect:${EFFECT_ID}`,
				downstreamReceipt: { mutationId: 'fixture-mutation-1' },
				replayed: false
			};
		});
		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'cancelled',
				terminalStatus: 'cancelled'
			});
			expect(harness.control.finalize).toHaveBeenCalledWith(
				expect.objectContaining({ status: 'cancelled' })
			);
			expect(completionReceipt(harness)).toBeUndefined();
		} finally {
			await harness.publisher.stop();
		}
	});
});

describe('AgenticChatTurnExecutor live reads overlap their own tool_call write', () => {
	const readExecution = {
		result: { title: 'Fixture project' },
		executionTimeMs: null,
		tokensConsumed: null,
		affectedEntities: [],
		toolCategory: null,
		resultCount: null,
		zeroResult: null,
		requiresUserAction: null
	};
	const liveReadStep = {
		type: 'read_tool',
		logicalProviderRound: 1,
		callTransitionId: CALL_TRANSITION_ID,
		resultTransitionId: RESULT_TRANSITION_ID,
		providerToolCallId: 'provider-overlap-read',
		toolName: 'fixture_project_read',
		arguments: { projectId: 'project-1' }
	} as const;

	function toolCallId(input: Record<string, unknown>): string | null {
		const payload = input.event_payload as { type?: string; tool_call?: { id?: string } };
		return payload.type === 'tool_call' ? (payload.tool_call?.id ?? null) : null;
	}

	/** Holds each tool_call write until its own read starts (or 250 ms, so a serial order fails instead of hanging). */
	function holdToolCallsUntilTheirReadStarts(events: string[]) {
		const started = new Map<string, () => void>();
		const readStarted = new Map<string, Promise<void>>();
		const gate = (id: string) => {
			if (!readStarted.has(id)) {
				readStarted.set(id, new Promise<void>((resolve) => started.set(id, resolve)));
			}
			return readStarted.get(id)!;
		};
		return {
			beforePersistSemantic: async (input: Record<string, unknown>) => {
				const id = toolCallId(input);
				if (!id) return;
				events.push(`tool_call_persist_started:${id}`);
				await Promise.race([
					gate(id),
					new Promise<void>((resolve) => setTimeout(resolve, 250))
				]);
				events.push(`tool_call_persisted:${id}`);
			},
			readStarted(id: string) {
				events.push(`read_started:${id}`);
				void gate(id);
				started.get(id)!();
			}
		};
	}

	it('starts a live read while its tool_call is being persisted and keeps every durable write behind it', async () => {
		const events: string[] = [];
		const hold = holdToolCallsUntilTheirReadStarts(events);
		const harness = createHarness(
			[
				liveReadStep,
				{ type: 'text_delta', text: 'Read it.' },
				{ type: 'finish', finishedReason: 'stop', usage: null }
			],
			{ beforePersistSemantic: hold.beforePersistSemantic }
		);
		harness.readTool.execute.mockImplementationOnce(async (input) => {
			hold.readStarted(input.providerToolCallId);
			return readExecution;
		});
		harness.toolExecutions.persistRead.mockImplementationOnce(async () => {
			events.push('ledger_row');
		});

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			expect(events).toEqual([
				'tool_call_persist_started:provider-overlap-read',
				'read_started:provider-overlap-read',
				'tool_call_persisted:provider-overlap-read',
				'ledger_row'
			]);
			// Finalizing now belongs to the terminal RPC; public sequence order stays contiguous.
			expect(harness.semanticInputs.map((input) => input.event_type)).toEqual([
				'turn_phase',
				'session',
				'context_usage',
				'tool_call',
				'tool_result'
			]);
			const sequences = streamBroadcastMessages(harness.broadcastMessages).map(
				(message) => (message.payload as Record<string, unknown>).sequence_index as number
			);
			expect(sequences).toEqual(sequences.map((_, index) => sequences[0]! + index));
			expect(
				harness.executionObservationInputs.map((observation) => observation.eventType)
			).toEqual(['tool_execution_started', 'tool_execution_ended']);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('lets each read in a parallel burst start before its own tool_call is durable', async () => {
		const events: string[] = [];
		const hold = holdToolCallsUntilTheirReadStarts(events);
		const harness = createHarness([], {
			maxToolConcurrency: 3,
			beforePersistSemantic: hold.beforePersistSemantic
		});
		harness.readTool.execute.mockImplementation(async (input) => {
			hold.readStarted(input.providerToolCallId);
			return readExecution;
		});
		harness.toolExecutions.persistRead.mockImplementation(async (input) => {
			events.push(`ledger_row:${input.providerToolCallId}`);
		});
		const continueWithToolResults = finishAfterReads();
		prepareReadBurst(harness, 3, continueWithToolResults);

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			const types = harness.semanticInputs.map((input) => input.event_type);
			for (const step of readBurstSteps(3)) {
				const id = step.providerToolCallId;
				// The read ran while its tool_call was still in flight...
				expect(events.indexOf(`read_started:${id}`)).toBeGreaterThan(-1);
				expect(events.indexOf(`read_started:${id}`)).toBeLessThan(
					events.indexOf(`tool_call_persisted:${id}`)
				);
				// ...and its ledger row and tool_result still follow that tool_call.
				expect(events.indexOf(`tool_call_persisted:${id}`)).toBeLessThan(
					events.indexOf(`ledger_row:${id}`)
				);
				const callIndex = harness.semanticInputs.findIndex(
					(input) => toolCallId(input) === id
				);
				const resultIndex = harness.semanticInputs.findIndex(
					(input) =>
						input.event_type === 'tool_result' &&
						(
							(input.event_payload as Record<string, unknown>).result as Record<
								string,
								unknown
							>
						).tool_call_id === id
				);
				expect(callIndex).toBeGreaterThan(-1);
				expect(resultIndex).toBeGreaterThan(callIndex);
			}
			expect(types.filter((type) => type === 'tool_call')).toHaveLength(3);
			expect(types.filter((type) => type === 'tool_result')).toHaveLength(3);
			expect(continueWithToolResults).toHaveBeenCalledOnce();
		} finally {
			await harness.publisher.stop();
		}
	});

	it('starts every read in a burst before any tool_call of the burst is durable (audit S7)', async () => {
		// Admission no longer waits for the previous event's commit: every
		// tool_call takes its FIFO place at once, so no read waits on another
		// read's tool_call write. All tool_call writes are held until the three
		// reads have started (250 ms safety, so a serial order fails, not hangs).
		const events: string[] = [];
		let readsStarted = 0;
		let releaseWrites!: () => void;
		const allReadsStarted = new Promise<void>((resolve) => (releaseWrites = resolve));
		const harness = createHarness([], {
			maxToolConcurrency: 3,
			beforePersistSemantic: async (input: Record<string, unknown>) => {
				const id = toolCallId(input);
				if (!id) return;
				await Promise.race([
					allReadsStarted,
					new Promise<void>((resolve) => setTimeout(resolve, 250))
				]);
				events.push(`tool_call_persisted:${id}`);
			}
		});
		harness.readTool.execute.mockImplementation(async (input) => {
			events.push(`read_started:${input.providerToolCallId}`);
			readsStarted += 1;
			if (readsStarted === 3) releaseWrites();
			return readExecution;
		});
		const continueWithToolResults = finishAfterReads();
		prepareReadBurst(harness, 3, continueWithToolResults);

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			const firstDurable = events.findIndex((event) =>
				event.startsWith('tool_call_persisted:')
			);
			expect(firstDurable).toBeGreaterThan(-1);
			expect(
				events.slice(0, firstDurable).filter((event) => event.startsWith('read_started:'))
			).toHaveLength(3);
			// Durable order is still call order, each result after its call.
			const callIds = harness.semanticInputs.map(toolCallId).filter(Boolean);
			expect(callIds).toEqual(readBurstSteps(3).map((step) => step.providerToolCallId));
			expect(continueWithToolResults).toHaveBeenCalledOnce();
		} finally {
			await harness.publisher.stop();
		}
	});

	it('writes a burst through the batch RPC: queued events share one write, in order, durable before broadcast', async () => {
		let releaseFirstCall!: () => void;
		const firstCallHeld = new Promise<void>((resolve) => (releaseFirstCall = resolve));
		let heldOnce = false;
		let readsStarted = 0;
		const broadcastBeforeDurable: number[] = [];
		const harness = createHarness([], {
			maxToolConcurrency: 3,
			batchSemantic: true,
			beforePersistSemantic: async (input: Record<string, unknown>) => {
				if (!toolCallId(input) || heldOnce) return;
				heldOnce = true;
				await Promise.race([
					firstCallHeld,
					new Promise<void>((resolve) => setTimeout(resolve, 250))
				]);
			},
			beforeBroadcast: async (message) => {
				const payload = message.payload as { sequence_index?: number; type?: string };
				if (message.kind !== 'event') return;
				if (payload.type !== 'tool_call' && payload.type !== 'tool_result') return;
				// Durable before broadcast: the batch holding this event has committed.
				if (payload.sequence_index! > harness.getSequence()) {
					broadcastBeforeDurable.push(payload.sequence_index!);
				}
			}
		});
		harness.readTool.execute.mockImplementation(async () => {
			readsStarted += 1;
			if (readsStarted === 3) releaseFirstCall();
			return readExecution;
		});
		const continueWithToolResults = finishAfterReads();
		prepareReadBurst(harness, 3, continueWithToolResults);

		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			expect(harness.getDirectSemanticCalls()).toBe(0);
			expect(broadcastBeforeDurable).toEqual([]);
			const batchSizes = harness.semanticBatches.map(
				(batch) => (batch.events as unknown[]).length
			);
			expect(Math.max(...batchSizes)).toBeGreaterThan(1);
			expect(batchSizes.reduce((sum, size) => sum + size, 0)).toBe(
				harness.semanticInputs.length
			);
			// Each batch carries one projection, ending at the batch's last event.
			let written = 0;
			for (const batch of harness.semanticBatches) {
				written += (batch.events as unknown[]).length;
				const projected = (
					batch.projection as { semantic_events: Array<{ event_type: string }> }
				).semantic_events;
				const lastEvent = (batch.events as Array<{ event_type: string }>).at(-1)!;
				expect(projected.at(-1)!.event_type).toBe(lastEvent.event_type);
			}
			expect(written).toBe(harness.semanticInputs.length);
			const callIds = harness.semanticInputs.map(toolCallId).filter(Boolean);
			expect(callIds).toEqual(readBurstSteps(3).map((step) => step.providerToolCallId));
			const sequences = streamBroadcastMessages(harness.broadcastMessages).map(
				(message) => (message.payload as Record<string, unknown>).sequence_index as number
			);
			expect(sequences).toEqual(sequences.map((_, index) => sequences[0]! + index));
			expect(continueWithToolResults).toHaveBeenCalledOnce();
		} finally {
			await harness.publisher.stop();
		}
	});

	it('fails exactly as before when the tool_call is rejected, abandoning the in-flight read', async () => {
		const readSignals: AbortSignal[] = [];
		const harness = createHarness(
			[liveReadStep, { type: 'finish', finishedReason: 'stop', usage: null }],
			{
				beforePersistSemantic: async (input) => {
					if (toolCallId(input)) {
						throw Object.assign(new Error('agentic_chat_stream_write_rejected'), {
							code: 'P0001'
						});
					}
				},
				recovery: [
					recoveryReceipt('finalize_failed', { failure_code: 'unknown' }),
					recoveryReceipt('queue_reconciled', {
						status: 'failed',
						failure_code: 'unknown'
					})
				]
			}
		);
		// A read that would never settle on its own.
		harness.readTool.execute.mockImplementationOnce((input) => {
			readSignals.push(input.signal);
			return new Promise(() => undefined);
		});
		const processingJob = job();

		try {
			// Every assertion below except the abandoned read matches the pre-overlap
			// executor, which never started this read.
			await expect(harness.executor.execute(processingJob)).resolves.toMatchObject({
				outcome: 'failed',
				terminalStatus: 'failed',
				queueReconciled: true
			});
			expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
				failureClass: 'unknown',
				errorMessage: `Agentic Chat publisher blocked for ${TURN_RUN_ID}: persistence_error:P0001:agentic_chat_stream_write_rejected`
			});
			expect(harness.control.finalize).toHaveBeenCalledOnce();
			expect(harness.control.finalize.mock.calls[0]?.[0]).toMatchObject({
				status: 'failed',
				finishedReason: 'error',
				failureCode: 'unknown',
				publicError: 'An error occurred while streaming.',
				assistantText: ''
			});
			expect(typedExecutionFailureLog(processingJob)).toMatchObject({
				execution_error_code: 'AgenticChatPublisherBlockedError',
				failure_class: 'unknown',
				publisher_block_outcome:
					'persistence_error:P0001:agentic_chat_stream_write_rejected'
			});
			expect(harness.toolExecutions.persistRead).not.toHaveBeenCalled();
			expect(harness.toolExecutions.persistFailure).not.toHaveBeenCalled();
			expect(harness.executionObservationInputs).toEqual([]);
			expect(harness.semanticInputs.map((input) => input.event_type)).toEqual([
				'turn_phase',
				'session',
				'context_usage'
			]);
			expect(
				streamBroadcastMessages(harness.broadcastMessages).map(
					(message) => (message.payload as Record<string, unknown>).type
				)
			).toEqual(['turn_phase', 'session', 'context_usage']);
			expect(readSignals).toHaveLength(1);
			expect(readSignals[0]!.aborted).toBe(true);
		} finally {
			await harness.publisher.stop();
		}
	});

	it('fails exactly as before when the tool_call never becomes durable before the budget', async () => {
		const harness = createHarness(
			[liveReadStep, { type: 'finish', finishedReason: 'stop', usage: null }],
			{
				failSemanticType: 'tool_call',
				providerBudgetMs: 50,
				publisherConfig: { retryDelayMs: 1 },
				recovery: [
					recoveryReceipt('finalize_failed', { failure_code: 'timeout_post_start' }),
					recoveryReceipt('queue_reconciled', {
						status: 'failed',
						failure_code: 'timeout_post_start'
					})
				]
			}
		);
		const processingJob = job();

		try {
			await expect(harness.executor.execute(processingJob)).resolves.toMatchObject({
				outcome: 'failed',
				terminalStatus: 'failed',
				queueReconciled: true
			});
			expect(harness.control.recover.mock.calls[0]?.[0]).toMatchObject({
				failureClass: 'timeout_post_start',
				errorMessage: 'Agentic Chat provider budget exhausted after 50ms'
			});
			expect(harness.control.finalize.mock.calls[0]?.[0]).toMatchObject({
				status: 'failed',
				failureCode: 'provider_budget_exhausted',
				assistantText: ''
			});
			expect(typedExecutionFailureLog(processingJob)).toMatchObject({
				execution_error_code: 'provider_budget_exhausted',
				failure_class: 'timeout_post_start'
			});
			expect(harness.toolExecutions.persistRead).not.toHaveBeenCalled();
			expect(harness.executionObservationInputs).toEqual([]);
			expect(harness.semanticInputs.map((input) => input.event_type)).not.toContain(
				'tool_result'
			);
			expect(
				streamBroadcastMessages(harness.broadcastMessages).map(
					(message) => (message.payload as Record<string, unknown>).type
				)
			).toEqual(['turn_phase', 'session', 'context_usage']);
		} finally {
			await harness.publisher.stop();
		}
	});
});

// 2026-12-05: the carry belongs to the chat. Every chat kind that can read records ends its
// turn with a working set (pointers only), and each record keeps the project it sits in.
describe('AgenticChatTurnExecutor carried working set', () => {
	const PROJECT_A = 'aa000000-0000-4000-8000-0000000000a0';
	const PROJECT_B = 'bb000000-0000-4000-8000-0000000000b0';
	const TASK_A = 'aa000000-0000-4000-8000-0000000000a1';
	const TASK_B = 'bb000000-0000-4000-8000-0000000000b1';
	const TASK_OLD = 'bb000000-0000-4000-8000-0000000000b2';
	const finish = { type: 'finish', finishedReason: 'stop', usage: null } as const;
	const openTask = (
		n: 1 | 2,
		task: JsonObject
	): { step: AgenticChatTurnProviderStepV1; result: JsonObject } => ({
		step: {
			type: 'read_tool',
			logicalProviderRound: 1,
			callTransitionId: n === 1 ? CALL_TRANSITION_ID : SECOND_CALL_TRANSITION_ID,
			resultTransitionId: n === 1 ? RESULT_TRANSITION_ID : SECOND_RESULT_TRANSITION_ID,
			providerToolCallId: `provider-call-${n}`,
			toolName: 'get_onto_task_details',
			arguments: { task_id: String(task.id) }
		},
		result: { task }
	});
	const selection = (payload: JsonObject): AgenticChatTurnProviderStepV1 => ({
		type: 'semantic',
		transitionId: 'e1000000-0000-4000-8000-0000000000e1',
		phase: 'stream',
		eventType: 'context_selection',
		currentActivity: 'Finding relevant project context...',
		eventPayload: {
			type: 'context_selection',
			version: 1,
			mode: 'on',
			visible: true,
			injected: false,
			status: 'empty',
			failure: null,
			client_turn_id: 'client-turn-1',
			turn_run_id: TURN_RUN_ID,
			items: [],
			counts: { full: 0, summary: 0, checked: 0, carried: 0 },
			elapsed_ms: 1,
			...payload
		}
	});
	const carriedTask = (id: string, projectId: string, idle = 0) => ({
		id,
		kind: 'task',
		title: `Task ${id}`,
		anchors: [],
		headings: [],
		version: null,
		chars: 200,
		idle,
		project_id: projectId
	});

	/** Runs one turn and returns the last-turn context it finalized with. */
	async function lastTurnContextOf(input: {
		context: JsonObject;
		steps: AgenticChatTurnProviderStepV1[];
		reads?: JsonObject[];
	}): Promise<Record<string, any>> {
		const harness = createHarness([
			...input.steps,
			{ type: 'text_delta', text: 'Done.' },
			finish
		]);
		harness.input.load.mockResolvedValueOnce({
			...executionInput,
			requestPayload: { ...executionInput.requestPayload, context: input.context }
		});
		for (const result of input.reads ?? [])
			harness.readTool.execute.mockResolvedValueOnce({
				result,
				executionTimeMs: null,
				tokensConsumed: null,
				affectedEntities: [],
				toolCategory: null,
				resultCount: null,
				zeroResult: null,
				requiresUserAction: null
			});
		try {
			await expect(harness.executor.execute(job())).resolves.toMatchObject({
				outcome: 'completed',
				terminalStatus: 'completed'
			});
			const terminal = harness.control.finalize.mock.calls[0]?.[0];
			if (!terminal?.lastTurnContext) throw new Error('turn finalized without a context');
			return terminal.lastTurnContext as Record<string, any>;
		} finally {
			await harness.publisher.stop();
		}
	}
	const pointers = (context: Record<string, any>) =>
		(context.working_set?.carry ?? []).map(
			(item: { id: string; project_id: string; idle: number }) => [
				item.id,
				item.project_id,
				item.idle
			]
		);

	it('carries a task a project chat opened in another project, under that project', async () => {
		const own = openTask(1, { id: TASK_A, title: 'Own task', project_id: PROJECT_A });
		const other = openTask(2, { id: TASK_B, title: 'Their task', project_id: PROJECT_B });
		const context = await lastTurnContextOf({
			context: { type: 'project', entityId: PROJECT_A, projectId: PROJECT_A },
			steps: [own.step, other.step],
			reads: [own.result, other.result]
		});
		expect(context.working_set).toMatchObject({ version: 2, scanned: [], scanned_count: 0 });
		expect(context.working_set).not.toHaveProperty('project_id');
		expect(pointers(context)).toEqual([
			[TASK_A, PROJECT_A, 0],
			[TASK_B, PROJECT_B, 0]
		]);
		// Pointers only: no record text is stored with the set.
		expect(JSON.stringify(context.working_set)).not.toContain('description');
	});

	it('gives a row that names no project to a project chat’s own project', async () => {
		const bare = openTask(1, { id: TASK_A, title: 'No project on the row' });
		const context = await lastTurnContextOf({
			context: { type: 'project', entityId: PROJECT_A },
			steps: [bare.step],
			reads: [bare.result]
		});
		expect(pointers(context)).toEqual([[TASK_A, PROJECT_A, 0]]);
	});

	it.each(['global', 'general', 'calendar', 'daily_brief'])(
		'writes a set for a %s chat, from the project each record names',
		async (type) => {
			const named = openTask(1, { id: TASK_B, title: 'Their task', project_id: PROJECT_B });
			const bare = openTask(2, { id: TASK_A, title: 'No project on the row' });
			const context = await lastTurnContextOf({
				context: { type },
				steps: [named.step, bare.step],
				reads: [named.result, bare.result]
			});
			// The chat has no project of its own, so the row that names none is left out.
			expect(context.working_set).toMatchObject({ version: 2 });
			expect(pointers(context)).toEqual([[TASK_B, PROJECT_B, 0]]);
		}
	);

	it('writes no set for a chat that is creating a project, or a turn that used nothing', async () => {
		const read = openTask(1, { id: TASK_B, title: 'Their task', project_id: PROJECT_B });
		const creating = await lastTurnContextOf({
			context: { type: 'project_create' },
			steps: [read.step],
			reads: [read.result]
		});
		expect(creating).not.toHaveProperty('working_set');
		for (const context of [{ type: 'global' }, { type: 'project', entityId: PROJECT_A }])
			expect(await lastTurnContextOf({ context, steps: [] })).not.toHaveProperty(
				'working_set'
			);
	});

	it('fades what an Everything chat carried in, and keeps what the turn used again', async () => {
		const again = openTask(1, { id: TASK_B, title: 'Their task', project_id: PROJECT_B });
		const context = await lastTurnContextOf({
			context: { type: 'global' },
			steps: [
				// The finder's event for a chat without a project: `project_id` is null.
				selection({
					project_id: null,
					carry_in: {
						version: 2,
						carry: [
							carriedTask(TASK_B, PROJECT_B, 1),
							carriedTask(TASK_OLD, PROJECT_A)
						],
						scanned: [],
						scanned_count: 0
					}
				}),
				again.step
			],
			reads: [again.result]
		});
		expect(pointers(context)).toEqual([
			[TASK_B, PROJECT_B, 0],
			[TASK_OLD, PROJECT_A, 1]
		]);
	});

	it('still fades a set stored in the older one-project shape', async () => {
		const context = await lastTurnContextOf({
			context: { type: 'project', entityId: PROJECT_A },
			steps: [
				selection({
					project_id: PROJECT_A,
					carry_in: {
						version: 1,
						project_id: PROJECT_A,
						carry: [{ ...carriedTask(TASK_A, PROJECT_A), project_id: undefined }],
						scanned: [],
						scanned_count: 0
					}
				})
			]
		});
		expect(context.working_set.version).toBe(2);
		expect(pointers(context)).toEqual([[TASK_A, PROJECT_A, 1]]);
	});

	it('leaves the set off a packet it would push past the size budget', () => {
		const set = { version: 2, carry: [carriedTask(TASK_A, PROJECT_A)], scanned: [] };
		const small = { summary: 'ok', entities: {} };
		expect(withWorkingSetIfItFits(small, set)).toEqual({ ...small, working_set: set });
		// Web bounds the packet again when it reads it (boundLastTurnContext). A packet that
		// is already near the budget goes out as it would have without any carry.
		const nearBudget = {
			summary: 'x'.repeat(LAST_TURN_CONTEXT_BUDGET_CHARS - 200),
			entities: {}
		};
		expect(JSON.stringify(nearBudget).length).toBeLessThanOrEqual(
			LAST_TURN_CONTEXT_BUDGET_CHARS
		);
		const kept = withWorkingSetIfItFits(nearBudget, set);
		expect(kept).toBe(nearBudget);
		expect(boundLastTurnContext(kept)).toBe(nearBudget);
	});

	it('keeps the set when the turn moved the chat to another project', async () => {
		const opened = openTask(1, { id: TASK_A, title: 'Own task', project_id: PROJECT_A });
		const bare = openTask(2, { id: TASK_OLD, title: 'No project on the row' });
		const context = await lastTurnContextOf({
			context: { type: 'project', entityId: PROJECT_A, projectId: PROJECT_A },
			steps: [
				selection({
					project_id: PROJECT_A,
					carry_in: {
						version: 2,
						carry: [carriedTask(TASK_B, PROJECT_B)],
						scanned: [],
						scanned_count: 0
					}
				}),
				opened.step,
				bare.step,
				{
					type: 'semantic',
					transitionId: 'e2000000-0000-4000-8000-0000000000e2',
					phase: 'stream',
					eventType: 'context_shift',
					currentActivity: 'Switching project...',
					eventPayload: {
						type: 'context_shift',
						context_shift: {
							new_context: 'project',
							entity_id: SHIFT_PROJECT_ID,
							entity_name: 'Destination',
							entity_type: 'project',
							message: 'Context switched to Destination.'
						}
					}
				}
			],
			reads: [opened.result, bare.result]
		});
		// Each record keeps its own project; nothing is re-stamped with the destination. The
		// row that names no project is left out: a moved chat has no single home to give it.
		expect(pointers(context)).toEqual([
			[TASK_A, PROJECT_A, 0],
			[TASK_B, PROJECT_B, 1]
		]);
		expect(JSON.stringify(context.working_set)).not.toContain(SHIFT_PROJECT_ID);
	});
});
