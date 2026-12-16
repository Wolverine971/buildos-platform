// apps/worker/tests/agenticChatDirectWriteReceipt.test.ts
//
// Reviewed receipt-only turns may skip synthesis. Free-form direct writes
// continue with their receipts so the actor can finish the whole request.
import type { ProjectFollowUp } from '@buildos/agentic-chat-runtime/context';
import { ONTOLOGY_WRITE_TOOLS } from '@buildos/agentic-chat-runtime/catalog';
import type { FastToolExecution, WriteLedgerEntry } from '@buildos/agentic-chat-runtime/loop';
import {
	buildMutationBatch,
	buildWriteLedger,
	mutationBatchSha256
} from '@buildos/agentic-chat-runtime/loop';
import { recentSubprojectsFromTurn } from '../src/workers/agentic-chat/shared/project-create-destination';
import { canonicalizeAgenticChatJson, RECENT_SUBPROJECTS } from '@buildos/shared-types';
import type {
	AgenticChatTurnClaimResultV1,
	ChatToolDefinition,
	JsonObject,
	TurnInputArtifactV1
} from '@buildos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { createAgenticChatCompositionRoot } from '../src/workers/agentic-chat/host/composition-root';
import type {
	AgenticChatPreparedProviderInvocationV1,
	AgenticChatProviderFailedToolSynthesisInputV1,
	AgenticChatProviderMutationSynthesisInputV1,
	AgenticChatProviderPortV1,
	AgenticChatProviderReadSynthesisInputV1,
	AgenticChatProviderStepV1,
	AgenticChatProviderUsageV1,
	AgenticChatTurnProviderClientEventV1,
	AgenticChatTurnProviderClientPortV1
} from '../src/workers/agentic-chat/provider/contracts';
import { AgenticChatProviderCapacity } from '../src/workers/agentic-chat/provider/provider-capacity';
import { groundAssistantRecordLinks } from '../src/workers/agentic-chat/provider/record-links';
import {
	renderConfirmedChanges,
	renderDirectWriteReceipt,
	savedAssistantWrittenDocumentText
} from '../src/workers/agentic-chat/provider/repair-policy';
import { AgenticChatTurnProviderAdapter } from '../src/workers/agentic-chat/provider/turn-provider';
import type { AgenticChatWorkerExecutionInputV1 } from '../src/workers/agentic-chat/turn/execution-input';
import { enforceAgenticChatTerminalTextIntegrityV1 } from '../src/workers/agentic-chat/turn/terminal-text-integrity';

const USER_ID = '10000000-0000-4000-8000-000000000001';
const TURN_RUN_ID = '30000000-0000-4000-8000-000000000003';
const PROCESSING_TOKEN = '90000000-0000-4000-8000-000000000009';
const PROJECT_ID = 'project-1';
const ROUND_USAGE: AgenticChatProviderUsageV1 = {
	promptTokens: 100,
	completionTokens: 20,
	totalTokens: 120
};
const SYNTHESIS_USAGE = { promptTokens: 50, completionTokens: 10, totalTokens: 60 };

type MutatingStep = Extract<AgenticChatProviderStepV1, { type: 'mutating_tool' }>;
type ReadStep = Extract<AgenticChatProviderStepV1, { type: 'read_tool' }>;
type ClientPort = {
	stream: ReturnType<typeof vi.fn<AgenticChatTurnProviderClientPortV1['stream']>>;
};

function controlDefinition(name: string, required: string[]): ChatToolDefinition {
	return {
		type: 'function',
		function: {
			name,
			description: `Control ${name}.`,
			parameters: {
				type: 'object',
				required,
				properties: Object.fromEntries(required.map((field) => [field, { type: 'string' }]))
			}
		}
	};
}

function readDefinition(name: string): ChatToolDefinition {
	return {
		type: 'function',
		function: {
			name,
			description: `Read with ${name}.`,
			parameters: { type: 'object', properties: { marker: { type: 'string' } } }
		}
	};
}

function writeDefinition(name: string): ChatToolDefinition {
	const definition = ONTOLOGY_WRITE_TOOLS.find((tool) => tool.function.name === name);
	if (!definition) throw new Error(`Missing write tool ${name}`);
	return definition as ChatToolDefinition;
}

const SURFACE: ChatToolDefinition[] = [
	controlDefinition('declare_read_only_turn', ['reason']),
	controlDefinition('request_turn_clarification', ['reason', 'question']),
	readDefinition('get_project_overview'),
	writeDefinition('create_onto_task'),
	writeDefinition('update_onto_task'),
	writeDefinition('create_onto_goal'),
	writeDefinition('link_onto_entities'),
	writeDefinition('create_onto_project')
];

function executionInput(message = 'Add the tasks.'): AgenticChatWorkerExecutionInputV1 {
	const claim = {
		outcome: 'claimed',
		executionMayStart: true,
		turnRunId: TURN_RUN_ID,
		queueJobId: '40000000-0000-4000-8000-000000000004',
		sessionId: '20000000-0000-4000-8000-000000000002',
		userId: USER_ID,
		correlationId: '50000000-0000-4000-8000-000000000005',
		executionGeneration: 1,
		status: 'running',
		inputArtifactId: '60000000-0000-4000-8000-000000000006',
		userMessageId: '70000000-0000-4000-8000-000000000007'
	} satisfies Extract<
		AgenticChatTurnClaimResultV1,
		{ outcome: 'claimed' | 'matching_current_claim' }
	>;
	const artifact = {
		artifactVersion: 'agentic_chat_input_v2',
		historySource: 'admission_window',
		history: [],
		prepared: {
			sourcePreparedPromptId: null,
			contextPayload: {},
			conversationSummary: null,
			surfaceProfile: 'project_default',
			systemPrompt: 'System prompt\n',
			promptSections: [],
			toolSurface: {
				surfaceProfile: 'project_default',
				toolNames: SURFACE.map((definition) => definition.function.name),
				definitions: SURFACE
			}
		},
		createdAt: '2026-09-23T12:00:00.000Z',
		retainUntil: '2026-09-30T12:00:00.000Z',
		contentHash: '0'.repeat(64)
	} satisfies TurnInputArtifactV1;
	return {
		claim,
		streamRunId: 'stream-run-1',
		clientTurnId: 'client-turn-1',
		requestPayload: {
			clientTurnId: 'client-turn-1',
			streamRunId: 'stream-run-1',
			message,
			attachments: [],
			context: { type: 'project', entityId: PROJECT_ID, projectId: PROJECT_ID }
		},
		timingBaseline: {
			admittedAt: '2026-09-23T11:59:57.000Z',
			startedAt: '2026-09-23T11:59:58.000Z',
			workerStartedAt: '2026-09-23T11:59:59.000Z',
			executionStartedAt: null,
			historyCutoffAt: '2026-09-23T11:59:58.000Z',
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
		artifact
	};
}

function clientWithRounds(rounds: AgenticChatTurnProviderClientEventV1[][]): ClientPort {
	return {
		stream: vi.fn<AgenticChatTurnProviderClientPortV1['stream']>(() => {
			const events = rounds.shift() ?? [];
			return (async function* () {
				for (const event of events) yield event;
			})();
		})
	};
}

function toolRound(
	calls: Array<{ id: string; name: string; args: JsonObject }>,
	usage: AgenticChatProviderUsageV1 = ROUND_USAGE
): AgenticChatTurnProviderClientEventV1[] {
	return [
		{
			type: 'tool_call',
			toolCall: calls.map((call, index) => ({
				index,
				id: call.id,
				type: 'function',
				function: { name: call.name, arguments: JSON.stringify(call.args) }
			}))
		},
		{ type: 'done', finishedReason: 'tool_calls', usage }
	];
}

function synthesisRound(text: string): AgenticChatTurnProviderClientEventV1[] {
	return [
		{ type: 'text', content: text },
		{ type: 'done', finishedReason: 'stop', usage: SYNTHESIS_USAGE }
	];
}

function createTask(id: string, title: string) {
	return { id, name: 'create_onto_task', args: { project_id: PROJECT_ID, title } };
}

function succeeded(step: MutatingStep, result: JsonObject, requiresUserAction = false) {
	return {
		providerToolCallId: step.providerToolCallId,
		toolName: step.toolName,
		arguments: step.arguments,
		execution: {
			result,
			executionTimeMs: null,
			tokensConsumed: null,
			affectedEntities: [],
			toolCategory: 'ontology_action',
			resultCount: null,
			zeroResult: null,
			requiresUserAction
		},
		mutation: {
			effectId: 'a3000000-0000-4000-8000-00000000003a',
			logicalOperationId: step.logicalOperationId,
			operationName: step.operationName,
			replayed: false
		}
	} satisfies AgenticChatProviderMutationSynthesisInputV1;
}

function failed(step: MutatingStep, error: string): AgenticChatProviderFailedToolSynthesisInputV1 {
	return {
		providerToolCallId: step.providerToolCallId,
		toolName: step.toolName,
		arguments: step.arguments,
		failure: {
			kind: 'known_execution_failure',
			error,
			toolCategory: 'ontology_action',
			modelPayload: { tool_call_id: step.providerToolCallId, success: false, error }
		}
	};
}

function readResult(step: ReadStep, result: JsonObject): AgenticChatProviderReadSynthesisInputV1 {
	return {
		providerToolCallId: step.providerToolCallId,
		toolName: step.toolName,
		arguments: step.arguments,
		execution: {
			result,
			executionTimeMs: 1,
			tokensConsumed: null,
			affectedEntities: [],
			toolCategory: 'utility',
			resultCount: 1,
			zeroResult: false,
			requiresUserAction: false
		}
	};
}

/** Task results named by the step's own title, as the gateway receipt returns them. */
function taskResults(steps: AgenticChatProviderStepV1[]) {
	return mutatingSteps(steps).map((step, index) =>
		succeeded(step, {
			task: {
				id: `a0000000-0000-4000-8000-00000000000${index + 1}`,
				title: step.arguments.title!
			}
		})
	);
}

function mutatingSteps(steps: AgenticChatProviderStepV1[]): MutatingStep[] {
	return steps.filter((step): step is MutatingStep => step.type === 'mutating_tool');
}

async function collect(stream: AsyncIterable<AgenticChatProviderStepV1>) {
	const result: AgenticChatProviderStepV1[] = [];
	for await (const step of stream) result.push(step);
	return result;
}

function prepare(
	port: AgenticChatProviderPortV1,
	input = executionInput()
): Promise<AgenticChatPreparedProviderInvocationV1> {
	return port.prepare!({
		executionInput: input,
		processingToken: PROCESSING_TOKEN,
		signal: new AbortController().signal
	});
}

function executionInputWithImage(): AgenticChatWorkerExecutionInputV1 {
	const input = executionInput();
	const attachment = {
		attachment_kind: 'onto_asset' as const,
		media_type: 'image' as const,
		asset_id: 'a1000000-0000-4000-8000-000000000001',
		temporary_attachment_id: null,
		project_id: 'a2000000-0000-4000-8000-000000000002',
		role: 'analysis_target' as const,
		display_order: 0,
		file_name: 'diagram.png',
		content_type: 'image/png',
		file_size_bytes: 2048,
		width: 1200,
		height: 800,
		checksum_sha256: 'a'.repeat(64),
		ocr_status: 'complete' as const,
		extraction_summary: null,
		extracted_text_preview: null
	};
	input.requestPayload.attachments = [attachment];
	input.artifact.prepared.currentTurn = {
		message: String(input.requestPayload.message),
		attachmentContextMaxChars: 7000,
		attachments: [
			{
				...attachment,
				storage_bucket: 'onto-assets',
				storage_path: 'projects/test/diagram.png',
				expires_at: null
			}
		],
		liveVision: {
			requested: true,
			maxImages: 2,
			maxImageBytes: 8 * 1024 * 1024,
			renderWidth: 1600,
			signedUrlTtlSeconds: 900
		}
	};
	return input;
}

/** Production shape: reviewer present, SHA-bound batch lane on. */
function batchLaneProvider(
	client: ClientPort,
	options: {
		reviewer?: ClientPort;
		capacity?: AgenticChatProviderCapacity;
		liveVision?: ConstructorParameters<typeof AgenticChatTurnProviderAdapter>[0]['liveVision'];
		contextFinder?: ConstructorParameters<
			typeof AgenticChatTurnProviderAdapter
		>[0]['contextFinder'];
	} = {}
) {
	return new AgenticChatTurnProviderAdapter(
		{
			client,
			semanticReviewer: options.reviewer ?? clientWithRounds([]),
			...(options.liveVision ? { liveVision: options.liveVision } : {}),
			capacity:
				options.capacity ??
				new AgenticChatProviderCapacity({ configured: true, concurrency: 1 }),
			...(options.contextFinder ? { contextFinder: options.contextFinder } : {})
		},
		2_000,
		16,
		{
			createOntoTask: true,
			updateOntoTask: true,
			createOntoGoal: true,
			linkOntoEntities: true,
			createOntoProject: true
		}
	);
}

/** Run one direct write round through its closing answer. */
async function runDirectWrite(
	calls: Array<{ id: string; name: string; args: JsonObject }>,
	results: (
		steps: AgenticChatProviderStepV1[]
	) => Parameters<
		NonNullable<AgenticChatPreparedProviderInvocationV1['continueWithToolResults']>
	>[0]['results'],
	synthesisText = 'Added it to the project.',
	message = 'Add the tasks.',
	interview?: { progress: ProjectFollowUp; nextDecision: string }
) {
	const input = executionInput(message);
	if (interview)
		input.artifact.prepared.promptSections.push({
			id: 'project_follow_up',
			state: interview.progress
		});
	const client = clientWithRounds([
		toolRound(calls),
		synthesisRound(synthesisText),
		...(interview ? [synthesisRound(interview.nextDecision)] : [])
	]);
	const reviewer = clientWithRounds([]);
	const capacity = new AgenticChatProviderCapacity({ configured: true, concurrency: 1 });
	const invocation = await prepare(batchLaneProvider(client, { reviewer, capacity }), input);
	const opening = await collect(invocation.stream());
	const closing = await collect(
		invocation.continueWithToolResults!({ round: 2, results: results(opening) })
	);
	return { client, reviewer, capacity, opening, closing };
}

async function runReviewedWrite(
	options: {
		remaining?: boolean;
		partial?: boolean;
		readFirst?: boolean;
		mixedRead?: boolean;
		userAction?: boolean;
		image?: boolean;
		missingReceipt?: boolean;
		receiptOnly?: boolean | null;
	} = {}
) {
	const calls = ['Permit', 'Cabinets', 'Rough-in', 'Inspection'].map((title, i) =>
		createTask(`create-${i}`, title)
	);
	const batch = buildMutationBatch(
		calls.map((call) => ({
			...call,
			canonicalProviderArguments: canonicalizeAgenticChatJson(call.args)
		}))
	);
	const request_expectation = {
		outcomes: [
			{
				action: 'create',
				entity_kind: 'task',
				minimum_successful_effects: options.remaining ? 5 : 4,
				required_fields: ['title']
			}
		]
	};
	const args = {
		reason: 'Requested tasks',
		batch_sha256: mutationBatchSha256(batch),
		reference_candidates: [],
		...(options.receiptOnly === null ? {} : { receipt_only: options.receiptOnly ?? true }),
		request_expectation
	};
	const reviewer = clientWithRounds([
		toolRound([{ id: 'approval', name: 'approve_mutation_batch_review', args }])
	]);
	const client = clientWithRounds([
		...(options.readFirst
			? [
					toolRound([
						{
							id: 'read',
							name: 'get_project_overview',
							args: { project_id: PROJECT_ID }
						}
					])
				]
			: []),
		toolRound([
			...calls,
			...(options.mixedRead
				? [
						{
							id: 'dropped-read',
							name: 'get_project_overview',
							args: { project_id: PROJECT_ID }
						}
					]
				: [])
		]),
		synthesisRound('Model closing answer.'),
		synthesisRound('One task remains.')
	]);
	const liveVision = options.image
		? {
				resolve: vi.fn(async () => ({
					images: [
						{
							attachmentKey: 'asset:a1000000-0000-4000-8000-000000000001',
							signedUrl: 'https://signed.example/image',
							detail: 'auto' as const
						}
					],
					failed: [],
					skippedByLimit: 0
				}))
			}
		: undefined;
	const invocation = await prepare(
		batchLaneProvider(client, { reviewer, liveVision }),
		options.image ? executionInputWithImage() : executionInput()
	);
	let round = 2;
	let reviewed = await collect(invocation.stream());
	if (options.readFirst) {
		const read = reviewed.find((step): step is ReadStep => step.type === 'read_tool')!;
		reviewed = await collect(
			invocation.continueWithToolResults!({
				round: round++,
				results: [readResult(read, { risks: 2 })]
			})
		);
	}
	const approval = reviewed.find(
		(step): step is ReadStep =>
			step.type === 'read_tool' && step.toolName === 'approve_mutation_batch_review'
	);
	expect(approval).toBeDefined();
	const writes = await collect(
		invocation.continueWithToolResults!({
			round: round++,
			results: [
				readResult(approval!, {
					status: 'mutation_batch_review_approved',
					batch_sha256: args.batch_sha256,
					...(args.receipt_only !== undefined ? { receipt_only: args.receipt_only } : {}),
					request_expectation
				})
			]
		})
	);
	expect(mutatingSteps(writes)).toHaveLength(4);
	const results = taskResults(writes);
	if (options.userAction) results[0]!.execution.requiresUserAction = true;
	if (options.missingReceipt) results[0]!.execution.result = {};
	const closing = await collect(
		invocation.continueWithToolResults!({
			round,
			results: options.partial
				? [failed(mutatingSteps(writes)[0]!, 'not saved'), ...results.slice(1)]
				: results
		})
	);
	return { client, reviewer, closing, liveVision };
}

describe('parent project chat destinations', () => {
	const parent = 'a1000000-0000-4000-8000-000000000001';
	const child = 'b1000000-0000-4000-8000-000000000002';
	const task = 'c1000000-0000-4000-8000-000000000003';
	const title = 'Contact Rod Chamberlin about the video';

	function followUp(writable: boolean | 'detached', scope = 'project') {
		const input = executionInput('Create a task to contact Rod tomorrow.');
		const focus = {
			type: scope,
			projectId: parent,
			entityId: scope === 'ontology' ? task : parent
		};
		input.requestPayload.context = focus;
		const previous = {
			data: {
				project_family: {
					project_id: parent,
					children: [{ id: child, name: 'Beyond Exit Planning', can_write: true }]
				}
			}
		};
		const recall = recentSubprojectsFromTurn(
			focus,
			{ contextPayload: previous, promptSections: [] },
			[
				{
					toolCall: {
						id: 'read-child',
						type: 'function',
						function: {
							name: 'get_project_overview',
							arguments: JSON.stringify({ query: 'Beyond Exit Planning' })
						}
					},
					result: {
						tool_call_id: 'read-child',
						result: {
							match: { status: 'resolved', project_id: child },
							project: { id: child }
						},
						success: true
					}
				}
			]
		);
		expect(recall).toEqual({ parent_id: parent, ids: [child] });
		input.artifact.prepared.promptSections = [{ id: RECENT_SUBPROJECTS, ...recall! }];
		input.artifact.prepared.contextPayload = {
			data: {
				project_family: {
					project_id: parent,
					children:
						writable === 'detached'
							? []
							: [{ id: child, name: 'Beyond Exit Planning', can_write: writable }]
				}
			}
		};
		input.artifact.history.push({
			sourceMessageId: null,
			role: 'user',
			content: 'What is happening in Beyond Exit Planning?',
			attachments: [],
			toolCalls: [],
			toolCallId: null
		});
		return input;
	}

	it('preserves the child through a clarification and gives a confirmed placement priority over supporting reads', () => {
		const input = followUp('detached');
		const recall = (executions: FastToolExecution[]) =>
			recentSubprojectsFromTurn(
				input.requestPayload.context,
				input.artifact.prepared,
				executions
			);
		const call = (name: string, project_id: string, success = true): FastToolExecution => ({
			toolCall: {
				id: name,
				type: 'function',
				function: { name, arguments: JSON.stringify({ project_id }) }
			},
			result: {
				tool_call_id: name,
				success,
				result:
					name === 'get_project_overview'
						? { match: { status: 'resolved', project_id }, project: { id: project_id } }
						: {}
			}
		});
		const previous = { parent_id: parent, ids: [child] };
		expect(recall([])).toEqual(previous);
		expect(recall([call('get_project_overview', parent)])).toEqual(previous);
		expect(
			recall([call('create_onto_task', child, false), call('get_project_overview', parent)])
		).toEqual(previous);
		expect(
			recall([call('get_project_overview', child), call('create_onto_task', parent)])
		).toBeNull();
		expect(
			recall([call('create_onto_task', parent), call('get_project_overview', child)])
		).toBeNull();
	});

	it.each(['saved', 'access revoked'] as const)(
		'continues the previous child read through approval and handles the %s outcome',
		async (outcome) => {
			const call = {
				id: 'create-rod',
				name: 'create_onto_task',
				args: { project_id: child, title, due_at: '2026-12-02' }
			};
			const digest = mutationBatchSha256(
				buildMutationBatch([
					{ ...call, canonicalProviderArguments: canonicalizeAgenticChatJson(call.args) }
				])
			);
			const request_expectation = {
				outcomes: [
					{
						action: 'create',
						entity_kind: 'task',
						minimum_successful_effects: 1,
						required_fields: ['title']
					}
				]
			};
			const review = {
				reason: 'The task belongs with the video',
				batch_sha256: digest,
				receipt_only: true,
				reference_candidates: [],
				request_expectation
			};
			const reviewer = clientWithRounds([
				toolRound([{ id: 'approve', name: 'approve_mutation_batch_review', args: review }])
			]);
			const client = clientWithRounds([
				toolRound([call]),
				synthesisRound('The subproject is unavailable.')
			]);
			const invocation = await prepare(
				batchLaneProvider(client, { reviewer }),
				followUp(true)
			);
			const held = await collect(invocation.stream());
			expect(client.stream.mock.calls[0]![0].messages.at(-1)?.role).toBe('user');
			expect(JSON.stringify(reviewer.stream.mock.calls[0]![0].messages)).toContain(
				'recently_addressed'
			);
			expect(mutatingSteps(held)).toHaveLength(0);
			const approval = held.find(
				(step): step is ReadStep =>
					step.type === 'read_tool' && step.toolName === 'approve_mutation_batch_review'
			);
			expect(approval).toBeDefined();
			const dispatched = await collect(
				invocation.continueWithToolResults!({
					round: 2,
					results: [
						readResult(approval!, {
							status: 'mutation_batch_review_approved',
							...review
						})
					]
				})
			);
			const writes = mutatingSteps(dispatched);
			expect(writes).toHaveLength(1);
			expect(writes[0]!.arguments.project_id).toBe(child);
			if (outcome === 'access revoked') {
				const closed = await collect(
					invocation.continueWithToolResults!({
						round: 3,
						results: [
							failed(
								writes[0]!,
								'The subproject or its write access changed. Nothing was saved.'
							)
						]
					})
				);
				expect(mutatingSteps(closed)).toHaveLength(0);
				expect(client.stream).toHaveBeenCalledTimes(1);
				expect(closed.at(-1)).toMatchObject({
					type: 'finish',
					finishedReason: 'mutation_unfulfilled'
				});
				expect(
					closed
						.filter((s) => s.type === 'text_delta')
						.map((s) => s.text)
						.join('')
				).toContain(
					'The create in Beyond Exit Planning failed. The subproject or its write access changed.'
				);
				return;
			}
			const closed = await collect(
				invocation.continueWithToolResults!({
					round: 3,
					results: [
						succeeded(writes[0]!, {
							task: {
								id: task,
								project_id: child,
								project_name: 'Beyond Exit Planning',
								title,
								due_at: '2026-12-03T04:59:59Z',
								due_date_display: 'December 2, 2026'
							}
						})
					]
				})
			);
			const receipt = closed
				.filter((s) => s.type === 'text_delta')
				.map((s) => s.text)
				.join('');
			expect(receipt).toContain('Beyond Exit Planning');
			expect(receipt).toContain('December 2, 2026');
			expect(receipt).toContain(`/projects/${child}/tasks/${task}`);
		}
	);

	it.each([false, 'detached'] as const)(
		'ends the proposal without writing elsewhere when the child is %s',
		async (writable) => {
			const client = clientWithRounds([
				toolRound([
					{ id: 'create', name: 'create_onto_task', args: { project_id: child, title } }
				]),
				synthesisRound('The selected subproject is unavailable.')
			]);
			const reviewer = clientWithRounds([]);
			const invocation = await prepare(
				batchLaneProvider(client, { reviewer }),
				followUp(writable)
			);
			const result = await collect(invocation.stream());
			expect(mutatingSteps(result)).toHaveLength(0);
			expect(client.stream.mock.calls.at(-1)![0].tools).toHaveLength(0);
			expect(reviewer.stream).not.toHaveBeenCalled();
		}
	);

	it.each(['project', 'ontology'])(
		'reviews a proposed parent fallback after the last child detaches in %s context',
		async (scope) => {
			const client = clientWithRounds([
				toolRound([
					{
						id: 'try-parent',
						name: 'create_onto_task',
						args: { project_id: parent, title }
					}
				])
			]);
			const reviewer = clientWithRounds([
				toolRound([
					{
						id: 'choose',
						name: 'request_turn_clarification',
						args: {
							reason: 'Previous destination unavailable',
							question: 'Which project should receive the task?'
						}
					}
				])
			]);
			const invocation = await prepare(
				batchLaneProvider(client, { reviewer }),
				followUp('detached', scope)
			);
			const held = await collect(invocation.stream());
			const messages = reviewer.stream.mock.calls[0]![0].messages;
			expect(
				messages.some(
					(m) =>
						typeof m.content === 'string' &&
						m.content.includes('"previous_subproject_unavailable":true')
				)
			).toBe(true);
			expect(mutatingSteps(held)).toHaveLength(0);
		}
	);
});

describe('reviewed write receipt text', () => {
	it('reviews the three directed dependencies against the five saved Cedar task receipts', async () => {
		// The returned identities and three directed pairs are from the Dec 1 battery, repeat 2.
		const saved = [
			{
				id: '56d74584-ed5d-4c5b-9710-b9ae758946e7',
				title: 'QA — Confirm permit requirements'
			},
			{ id: '7cbf4351-537f-48c6-afb8-8f01a845260e', title: 'QA — Order kitchen cabinets' },
			{ id: 'a071f1bc-7c05-4b5c-a542-cc3a502523be', title: 'QA — Electrical rough-in' },
			{ id: 'be4dde1a-219f-48fc-b72e-c9b5ca0dd40c', title: 'QA — Kitchen inspection' },
			{ id: 'b2ff221c-8ce4-4797-8ce6-2333752034dd', title: 'QA — Bathroom inspection' }
		];
		const pairs = [
			[1, 0],
			[2, 0],
			[3, 2]
		] as const;
		const creates = saved.map((task, i) => createTask(`create-${i}`, task.title));
		const links = pairs.map(([dependent, prerequisite], i) => ({
			id: `link-${i}`,
			name: 'link_onto_entities',
			args: {
				src_kind: 'task',
				src_id: saved[dependent]!.id,
				rel: 'depends_on',
				dst_kind: 'task',
				dst_id: saved[prerequisite]!.id
			}
		}));
		const checklist: JsonObject = {
			outcomes: [
				...saved.map((task, i) => ({
					action: 'create',
					entity_kind: 'task',
					label: `task_${i}`,
					changes: [{ field: 'title', value: task.title }],
					minimum_successful_effects: 1
				})),
				...pairs.map(([dependent, prerequisite]) => ({
					action: 'link',
					entity_kind: 'relationship',
					src_label: `task_${dependent}`,
					dst_label: `task_${prerequisite}`,
					changes: [{ field: 'rel', value: 'depends_on' }],
					minimum_successful_effects: 1
				}))
			]
		};
		const digest = (calls: Array<{ id: string; name: string; args: JsonObject }>) =>
			mutationBatchSha256(
				buildMutationBatch(
					calls.map((call) => ({
						...call,
						canonicalProviderArguments: canonicalizeAgenticChatJson(call.args)
					}))
				)
			);
		const archivedLinkSha = '3dc6f19e0e35d64930235bf69395cf7021cff6f973e180b911d06bf460fd9894';
		expect(digest(links)).toBe(archivedLinkSha);
		const approval = (id: string, sha: string, extra: JsonObject = {}) =>
			toolRound([
				{
					id,
					name: 'approve_mutation_batch_review',
					args: {
						reason: 'The requested stage matches the evidence.',
						reference_candidates: [],
						batch_sha256: sha,
						...extra
					}
				}
			]);
		const reviewer = clientWithRounds([
			approval('review-creates', digest(creates), {
				request_expectation: checklist,
				receipt_only: false
			}),
			approval('review-links', archivedLinkSha)
		]);
		const client = clientWithRounds([
			toolRound(creates),
			toolRound(links),
			synthesisRound('Saved all five tasks and three dependencies.')
		]);
		const invocation = await prepare(
			batchLaneProvider(client, { reviewer }),
			executionInput(
				'Create these five tasks: ' +
					saved.map((task) => JSON.stringify(task.title)).join(', ') +
					'. Cabinets and electrical each depend on permits. Kitchen inspection depends on electrical. Bathroom inspection is independent.'
			)
		);
		const authorize = async (
			steps: AgenticChatProviderStepV1[],
			round: number,
			sha: string
		) => {
			expect(mutatingSteps(steps)).toHaveLength(0);
			const control = steps.find(
				(step): step is ReadStep =>
					step.type === 'read_tool' && step.toolName === 'approve_mutation_batch_review'
			)!;
			expect(control.arguments.batch_sha256).toBe(sha);
			return mutatingSteps(
				await collect(
					invocation.continueWithToolResults!({
						round,
						results: [
							readResult(control, {
								...control.arguments,
								status: 'mutation_batch_review_approved',
								decided_by: control.decidedBy!
							})
						]
					})
				)
			);
		};
		const taskWrites = await authorize(await collect(invocation.stream()), 2, digest(creates));
		expect(taskWrites.map((step) => step.toolName)).toEqual(creates.map((call) => call.name));
		const held = await collect(
			invocation.continueWithToolResults!({
				round: 3,
				results: taskWrites.map((step, i) => succeeded(step, { task: saved[i]! }))
			})
		);
		const content = String(reviewer.stream.mock.calls[1]![0].messages.at(-1)?.content);
		const expectedRows = pairs.map(([dependent, prerequisite], i) => ({
			call: i + 1,
			dependent: saved[dependent]!.title,
			prerequisite: saved[prerequisite]!.title
		}));
		expect(content).toContain(JSON.stringify(expectedRows));
		const linkWrites = await authorize(held, 4, archivedLinkSha);
		expect(linkWrites.map((step) => step.arguments)).toEqual(links.map((call) => call.args));
		const closing = await collect(
			invocation.continueWithToolResults!({
				round: 5,
				results: linkWrites.map((step, i) => succeeded(step, { edge_id: `edge-${i}` }))
			})
		);
		expect(closing.at(-1)).toMatchObject({ type: 'finish', finishedReason: 'stop' });
		expect(reviewer.stream).toHaveBeenCalledTimes(2);
	});
	it('closes a fulfilled reviewed batch with its receipt and one fewer acting pass', async () => {
		const { client, reviewer, closing } = await runReviewedWrite();
		expect(client.stream).toHaveBeenCalledTimes(1);
		expect(reviewer.stream).toHaveBeenCalledTimes(1);
		const text = closing
			.filter((step) => step.type === 'text_delta')
			.map((step) => step.text)
			.join('');
		expect(text).toContain('Permit');
		expect(text).toContain('Inspection');
		expect(text).not.toContain('Model closing answer');
		expect(closing.at(-1)).toMatchObject({ type: 'finish', finishedReason: 'stop' });
	});
	it.each([
		{ remaining: true },
		{ readFirst: true },
		{ mixedRead: true },
		{ userAction: true },
		{ image: true },
		{ missingReceipt: true },
		{ receiptOnly: false },
		{ receiptOnly: null }
	])('keeps the closing pass for %j', async (options) => {
		const { client, liveVision } = await runReviewedWrite(options);
		expect(client.stream.mock.calls.length).toBeGreaterThan(options.readFirst ? 2 : 1);
		if (options.image) {
			expect(liveVision?.resolve).toHaveBeenCalledOnce();
			expect(client.stream.mock.calls[0]![0].messages.at(-1)?.content).toEqual(
				expect.arrayContaining([expect.objectContaining({ type: 'image_url' })])
			);
		}
	});
	it('preserves the existing unfinished-work fallback for a partial reviewed batch', async () => {
		const { closing } = await runReviewedWrite({ partial: true });
		expect(closing.at(-1)).toMatchObject({
			type: 'finish',
			finishedReason: 'mutation_unfulfilled'
		});
		const text = closing
			.filter((step) => step.type === 'text_delta')
			.map((step) => step.text)
			.join('');
		expect(text).toContain('unfinished');
		expect(text).not.toContain('Done:');
	});
});

/**
 * A reviewed create_onto_project through its closing step. `buildRequest`: the
 * model marked the project as something the user asked BuildOS to build itself.
 * `tasks`: the reviewer's checklist also holds a goal and tasks, created in a
 * second reviewed stage after the project returns its id.
 */
async function runReviewedProjectCreate(buildRequest: boolean, options: { tasks?: number } = {}) {
	const taskCount = options.tasks ?? 0;
	const projectId = 'b0000000-0000-4000-8000-000000000001';
	const call = {
		id: 'create-project',
		name: 'create_onto_project',
		args: {
			project: {
				name: 'DehdashtOS',
				type_key: 'project.technical.software',
				description: 'Lightweight software for the first three pilot sites.',
				...(buildRequest ? { props: { build_request: true } } : {})
			},
			entities: [],
			relationships: []
		}
	};
	const planCalls = Array.from({ length: taskCount }, (_, index) => ({
		id: `create-task-${index}`,
		name: 'create_onto_task',
		args: { project_id: projectId, title: `Stage ${index + 1}` }
	}));
	const sha = (calls: Array<{ id: string; name: string; args: JsonObject }>) =>
		mutationBatchSha256(
			buildMutationBatch(
				calls.map((entry) => ({
					...entry,
					canonicalProviderArguments: canonicalizeAgenticChatJson(entry.args)
				}))
			)
		);
	const request_expectation = {
		outcomes: [
			{ action: 'create', entity_kind: 'project', minimum_successful_effects: 1 },
			...(taskCount > 0
				? [{ action: 'create', entity_kind: 'task', minimum_successful_effects: 1 }]
				: [])
		]
	};
	const approvalArgs = (batchSha: string, first: boolean) => ({
		reason: 'Requested plan',
		batch_sha256: batchSha,
		reference_candidates: [],
		...(first ? { request_expectation, receipt_only: true } : {})
	});
	const reviewer = clientWithRounds([
		toolRound([
			{
				id: 'approval-1',
				name: 'approve_mutation_batch_review',
				args: approvalArgs(sha([call]), true)
			}
		]),
		...(taskCount > 0
			? [
					toolRound([
						{
							id: 'approval-2',
							name: 'approve_mutation_batch_review',
							args: approvalArgs(sha(planCalls), false)
						}
					])
				]
			: [])
	]);
	const client = clientWithRounds([
		toolRound([call]),
		...(taskCount > 0 ? [toolRound(planCalls)] : []),
		...(buildRequest
			? [synthesisRound('I cannot build DehdashtOS itself. I saved your brief as a project.')]
			: []),
		synthesisRound(
			JSON.stringify({
				decision: 'ask',
				answerKind: 'fact',
				topic: 'audience',
				keep: buildRequest ? [0, 1] : [],
				decisionKey: 'release_scope',
				inputKey: 'first_users',
				settledInputs: [],
				question: 'Who will use the first release?'
			})
		)
	]);
	const invocation = await prepare(batchLaneProvider(client, { reviewer }));
	let round = 2;
	const approve = (steps: AgenticChatProviderStepV1[], batchSha: string) => {
		const approval = steps.find(
			(step): step is ReadStep =>
				step.type === 'read_tool' && step.toolName === 'approve_mutation_batch_review'
		);
		expect(approval).toBeDefined();
		return collect(
			invocation.continueWithToolResults!({
				round: round++,
				results: [
					readResult(approval!, {
						status: 'mutation_batch_review_approved',
						batch_sha256: batchSha,
						...(approval!.arguments.receipt_only === true
							? { receipt_only: true }
							: {}),
						request_expectation
					})
				]
			})
		);
	};
	const projectWrites = await approve(await collect(invocation.stream()), sha([call]));
	expect(mutatingSteps(projectWrites)).toHaveLength(1);
	let closing = await collect(
		invocation.continueWithToolResults!({
			round: round++,
			results: [
				succeeded(mutatingSteps(projectWrites)[0]!, {
					project_id: projectId,
					context_shift: {
						new_context: 'project',
						entity_id: projectId,
						entity_name: 'DehdashtOS',
						entity_type: 'project'
					}
				})
			]
		})
	);
	if (taskCount > 0) {
		const taskWrites = await approve(closing, sha(planCalls));
		expect(mutatingSteps(taskWrites)).toHaveLength(taskCount);
		closing = await collect(
			invocation.continueWithToolResults!({
				round: round++,
				results: taskResults(taskWrites)
			})
		);
	}
	const text = closing
		.filter((step) => step.type === 'text_delta')
		.map((step) => step.text)
		.join('');
	const lastRequest = client.stream.mock.calls.at(buildRequest ? -2 : -1)![0];
	const lastInstruction = String(lastRequest.messages.at(-1)?.content ?? '');
	return { client, text, closing, lastRequest, lastInstruction };
}

describe('a project the user asked BuildOS to build', () => {
	it('delivers the verified receipt and one optional question after an ordinary create', async () => {
		const { client, text, closing } = await runReviewedProjectCreate(false);
		expect(client.stream).toHaveBeenCalledTimes(2);
		expect(client.stream.mock.calls[1]![0].messages.at(-1)?.content).toContain(
			'first three pilot sites'
		);
		expect(text).toBe('Done. Created project “DehdashtOS”.\n\nWho will use the first release?');
		expect(closing.at(-1)).toMatchObject({
			projectFollowUp: {
				projectId: 'b0000000-0000-4000-8000-000000000001',
				questions: [{ topic: 'audience' }]
			}
		});
	});

	it('has the model write the closing reply, with no tools, when nothing else was owed', async () => {
		const { client, text, closing, lastRequest, lastInstruction } =
			await runReviewedProjectCreate(true);
		expect(client.stream).toHaveBeenCalledTimes(3);
		expect(text).toContain('I cannot build DehdashtOS itself');
		expect(text).not.toContain('Created project');
		// Tool-free: the reply cannot re-propose the project or add unreviewed writes.
		expect(lastRequest.toolChoice).toBe('none');
		expect(lastRequest.tools).toEqual([]);
		// No tasks were saved, so the reply is told to name none.
		expect(lastInstruction).toContain('BuildOS cannot build it itself');
		expect(lastInstruction).toContain('No tasks were created: name no task');
		expect(closing.at(-1)).toMatchObject({ type: 'finish', finishedReason: 'stop' });
	});

	it('keeps working until the plan is saved, then closes the same way', async () => {
		const { client, text, closing, lastRequest, lastInstruction } =
			await runReviewedProjectCreate(true, { tasks: 3 });
		// Project stage, task stage, closing reply, and the bounded follow-up decision.
		expect(client.stream).toHaveBeenCalledTimes(4);
		expect(text).toContain('I cannot build DehdashtOS itself');
		expect(text).not.toContain('Done');
		expect(lastRequest.toolChoice).toBe('none');
		expect(lastInstruction).toContain('3 tasks were created: name the one to start with');
		expect(closing.at(-1)).toMatchObject({ type: 'finish', finishedReason: 'stop' });
	});

	it('waits for requested tasks before asking the first question', async () => {
		const { client, text } = await runReviewedProjectCreate(false, { tasks: 3 });
		expect(client.stream).toHaveBeenCalledTimes(3);
		expect(text).toContain('Created project “DehdashtOS”');
		expect(text).toContain('Stage 3');
		expect(text).not.toContain('I cannot build');
	});
});

describe('the project interview', () => {
	const first = { topic: 'audience', question: 'Who is the first edition for?' } as const;
	const second = {
		topic: 'blocker',
		inputKey: 'sample_blocker',
		question: 'What is blocking the sample?'
	} as const;
	const third = {
		topic: 'first_action',
		question: 'Which chapter will you revise first?'
	} as const;

	async function answer(
		prior: ProjectFollowUp,
		message: string,
		decision: string | string[],
		projectId = PROJECT_ID,
		draft = 'The next move is clear.'
	) {
		const input = executionInput(message);
		input.artifact.prepared.promptSections = [
			{ id: 'project_follow_up', state: { ...prior, projectId } }
		];
		const decisions = Array.isArray(decision) ? decision : [decision];
		const client = clientWithRounds([synthesisRound(draft), ...decisions.map(synthesisRound)]);
		const invocation = await prepare(batchLaneProvider(client), input);
		const steps = await collect(invocation.stream());
		return {
			steps,
			client,
			text: steps
				.filter((step) => step.type === 'text_delta')
				.map((step) => step.text)
				.join('')
		};
	}

	it('carries the real answer, prior question and settled topics into the next decision', async () => {
		const input = {
			projectId: PROJECT_ID,
			questions: [first],
			settledTopics: ['timing']
		} satisfies ProjectFollowUp;
		const { client, text, steps } = await answer(
			input,
			'Bakers. My editor specifically needs chapter five.',
			JSON.stringify({
				decision: 'ask',
				answerKind: 'fact',
				keep: [0],
				decisionKey: 'sample_plan',
				...second,
				settledInputs: ['reader_group']
			})
		);
		const questionRequest = client.stream.mock.calls[1]![0];
		expect(questionRequest).toMatchObject({
			tools: [],
			toolChoice: 'none',
			responseFormat: 'json_object'
		});
		expect(questionRequest.messages.at(-1)?.content).toContain(
			'My editor specifically needs chapter five.'
		);
		expect(questionRequest.messages.at(-1)?.content).toContain(first.question);
		expect(text).toBe('The next move is clear.\n\n' + second.question);
		expect(steps.at(-1)).toMatchObject({
			projectFollowUp: {
				questions: [first, second],
				settledTopics: ['timing'],
				settledInputs: ['reader_group']
			}
		});
	});

	it('delivers the station-count question from the live booth conversation with annotated settled keys', async () => {
		const question = 'How many recording stations (mic setups) will you have — one, or two?';
		const result = await answer(
			{
				projectId: PROJECT_ID,
				questions: [
					{
						topic: 'timing',
						question: 'How many hours is the booth open, and on how many days?'
					}
				],
				settledTopics: ['outcome']
			},
			'It’s one Saturday. The booth is open from noon to 4 p.m.',
			JSON.stringify({
				decision: 'ask',
				keep: [0],
				decisionKey: 'advertised_slot_count',
				inputKey: 'station_count',
				answerKind: 'fact',
				topic: 'resources',
				question,
				settledInputs: [
					'booth_days: one Saturday',
					'booth_hours: noon to 4 p.m. (240 minutes)'
				]
			}),
			PROJECT_ID,
			'That gives us four hours. Tell me the station count and interview length.'
		);
		expect(result.text).toBe('That gives us four hours.\n\n' + question);
		expect(result.client.stream).toHaveBeenCalledTimes(2);
		expect(result.steps.at(-1)).toMatchObject({
			projectFollowUp: {
				settledInputs: ['booth_days', 'booth_hours'],
				questions: [{ topic: 'timing' }, { inputKey: 'station_count', question }]
			}
		});
	});

	it('corrects a proposal for an already answered fact without counting it as a question', async () => {
		const proposal = {
			decision: 'ask',
			keep: [],
			decisionKey: 'advertised_slot_count',
			answerKind: 'fact',
			topic: 'resources',
			settledInputs: ['booth_hours: 12:00 to 16:00']
		};
		const result = await answer(
			{ projectId: PROJECT_ID, questions: [first], settledTopics: [] },
			'We have four hours.',
			[
				JSON.stringify({
					...proposal,
					inputKey: 'booth_hours',
					question: 'How long is the booth open?'
				}),
				JSON.stringify({
					...proposal,
					inputKey: 'station_count',
					question: 'How many stations can run at once?'
				})
			]
		);
		expect(result.text).toBe('How many stations can run at once?');
		expect(result.steps.at(-1)).toMatchObject({
			projectFollowUp: {
				questions: [first, { inputKey: 'station_count' }],
				settledInputs: ['booth_hours']
			}
		});
		expect(result.client.stream).toHaveBeenCalledTimes(3);
	});

	it('uses the session length to help set an invite count, then stops at the third delivered question', async () => {
		const initial: ProjectFollowUp = {
			projectId: PROJECT_ID,
			questions: [
				{
					topic: 'scope',
					inputKey: 'repair_categories',
					question: 'Which repairs can you offer?'
				}
			],
			settledTopics: [],
			settledInputs: ['event_date']
		};
		const ask = (inputKey: string, question: string, keep: number[]) =>
			JSON.stringify({
				decision: 'ask',
				answerKind: 'fact',
				keep,
				topic: 'resources',
				decisionKey: 'invite_count',
				inputKey,
				question,
				settledInputs: []
			});
		const two = await answer(
			initial,
			'Two volunteers can sew. How many people can we invite?',
			ask('session_duration', 'How long is the repair session?', [0, 1]),
			PROJECT_ID,
			'Two volunteers can handle hand repairs. Want me to make a task? Tell me a number to put on the flyer.'
		);
		expect(two.text).toBe(
			'Two volunteers can handle hand repairs.\n\nHow long is the repair session?'
		);
		expect(two.steps.filter((step) => step.type === 'text_delta')).toHaveLength(1);
		expect(two.client.stream.mock.calls[0]![0]).toMatchObject({ withholdProjectDraft: true });
		const secondFinish = two.steps.at(-1);
		if (secondFinish?.type !== 'finish' || !secondFinish.projectFollowUp)
			throw Error('missing second question');
		const three = await answer(
			secondFinish.projectFollowUp,
			'Two hours.',
			ask('repair_duration', 'How long does one repair usually take?', [0]),
			PROJECT_ID,
			'That gives us four volunteer-hours.'
		);
		expect(three.text).toBe(
			'That gives us four volunteer-hours.\n\nHow long does one repair usually take?'
		);
		const thirdFinish = three.steps.at(-1);
		if (thirdFinish?.type !== 'finish' || !thirdFinish.projectFollowUp)
			throw Error('missing third question');
		expect(thirdFinish.projectFollowUp.questions.map((q) => q.inputKey)).toEqual([
			'repair_categories',
			'session_duration',
			'repair_duration'
		]);
		const wrapped = await answer(
			thirdFinish.projectFollowUp,
			'About 20 minutes. Leave room for walk-ins.',
			ask('venue_capacity', 'How big is the room?', [0, 1, 2]),
			PROJECT_ID,
			'Two volunteers can handle 12 repairs. Invite eight people and leave four slots for walk-ins. Shall I draft the flyer?'
		);
		expect(wrapped.text).toBe(
			'Two volunteers can handle 12 repairs. Invite eight people and leave four slots for walk-ins.'
		);
		expect(wrapped.steps.at(-1)).not.toHaveProperty('projectFollowUp');
	});

	it('saves a task requested in the answer before asking the next question', async () => {
		const { opening, closing, client } = await runDirectWrite(
			[createTask('draft-sample', 'Draft chapter five')],
			taskResults,
			'Saved “Draft chapter five”.',
			'The first edition is for bakers. Add a task to draft chapter five. The photos may hold us up.',
			{
				progress: { projectId: PROJECT_ID, questions: [first], settledTopics: [] },
				nextDecision: JSON.stringify({
					decision: 'ask',
					answerKind: 'fact',
					keep: [0],
					decisionKey: 'sample_plan',
					...second,
					settledInputs: ['reader_group']
				})
			}
		);
		expect(mutatingSteps([...opening, ...closing]).map((step) => step.arguments.title)).toEqual(
			['Draft chapter five']
		);
		expect(client.stream.mock.calls.at(-1)?.[0]).toMatchObject({
			tools: [],
			toolChoice: 'none'
		});
		expect(
			closing
				.filter((step) => step.type === 'text_delta')
				.map((step) => step.text)
				.join('')
		).toBe('Saved “Draft chapter five”.\n\n' + second.question);
		expect(closing.at(-1)).toMatchObject({
			projectFollowUp: { questions: [first, second], settledInputs: ['reader_group'] }
		});
	});

	it.each([
		['a rephrased topic', { topic: 'audience', question: 'Who are the readers?' }],
		['an identical question under a different topic', { ...second, question: first.question }],
		[
			'a previously settled fact',
			{ topic: 'timing', inputKey: 'sample_deadline', question: 'When is the sample due?' }
		],
		['a fact the latest reply just settled', { ...second, settledInputs: ['sample_blocker'] }],
		['the decision the user wants help making', { ...second, inputKey: 'sample_plan' }],
		[
			'the requested recommendation under another key',
			{
				...second,
				inputKey: 'desired_invite_count',
				decisionKey: 'safe_attendance',
				answerKind: 'recommendation'
			}
		],
		[
			'two inputs combined into one question',
			{
				...second,
				question: 'What are the session length and repair time?',
				answerKind: 'multiple_inputs'
			}
		],
		['two questions', { ...second, question: 'What is due? When?' }],
		['a stop decision', { decision: 'finish' }]
	])('preserves the reply and ends on %s', async (_, change) => {
		const result = await answer(
			{
				projectId: PROJECT_ID,
				questions: [first],
				settledTopics: ['timing'],
				settledInputs: ['sample_deadline']
			},
			'It is due Friday.',
			JSON.stringify({
				decision: 'ask',
				answerKind: 'fact',
				keep: [0],
				decisionKey: 'sample_plan',
				inputKey: 'sample_blocker',
				settledInputs: [],
				...change
			})
		);
		expect(result.text).toBe('The next move is clear.');
		expect(result.steps.at(-1)).not.toHaveProperty('projectFollowUp');
	});

	it('rejects a reworded input even when the editor relabels its topic', async () => {
		const output = await answer(
			{
				projectId: PROJECT_ID,
				questions: [
					{
						topic: 'timing',
						inputKey: 'session_duration',
						question: 'How long is the session?'
					}
				],
				settledTopics: []
			},
			'We have two hours.',
			JSON.stringify({
				decision: 'ask',
				keep: [0],
				decisionKey: 'invite_count',
				answerKind: 'fact',
				inputKey: 'session_duration',
				topic: 'resources',
				question: 'How much time is available?',
				settledInputs: []
			})
		);
		expect(output.text).toBe('The next move is clear.');
		expect(output.steps.at(-1)).not.toHaveProperty('projectFollowUp');
	});

	it('keeps the confirmed write and withholds every unreviewed solicitation if the editor fails', async () => {
		const { closing } = await runDirectWrite(
			[createTask('draft-sample', 'Draft chapter five')],
			taskResults,
			'Saved the task. Tell me which chapter is next.',
			'Save a task to draft chapter five.',
			{
				progress: { projectId: PROJECT_ID, questions: [first], settledTopics: [] },
				nextDecision: 'broken JSON'
			}
		);
		const reply = closing
			.filter((step) => step.type === 'text_delta')
			.map((step) => step.text)
			.join('');
		expect(reply).toContain('Draft chapter five');
		expect(reply).not.toContain('Tell me');
		expect(closing.at(-1)).toMatchObject({ type: 'finish', finishedReason: 'stop' });
		expect(closing.at(-1)).not.toHaveProperty('projectFollowUp');
	});

	it('keeps literal question marks in links and code while removing a draft solicitation', async () => {
		const draft =
			'Use [the estimate](https://example.com/repairs?duration=2) or run `estimate --help?`. Want a task?';
		const output = await answer(
			{ projectId: PROJECT_ID, questions: [first], settledTopics: [] },
			'Show me the estimate.',
			JSON.stringify({ decision: 'finish', keep: [0] }),
			PROJECT_ID,
			draft
		);
		expect(output.text).toBe(
			'Use [the estimate](https://example.com/repairs?duration=2) or run `estimate --help?`.'
		);
	});

	it('preserves questions explicitly drafted for attendees and closes the interview', async () => {
		const reply = await answer(
			{ projectId: PROJECT_ID, questions: [first], settledTopics: [] },
			'Write a question for my sign-up form.',
			JSON.stringify({ decision: 'finish', keep: [0, 1], quotedContent: [1] }),
			PROJECT_ID,
			'For your sign-up form:\n\n> What needs repairing?\n\nWant a task?'
		);
		expect(reply.text).toBe('For your sign-up form:\n\n> What needs repairing?');
		expect(reply.steps.at(-1)).not.toHaveProperty('projectFollowUp');
	});

	it('never publishes an unreviewed draft after the last question, even when the edit is malformed', async () => {
		const output = await answer(
			{ projectId: PROJECT_ID, questions: [first, second, third], settledTopics: [] },
			'Chapter two.',
			'broken JSON',
			PROJECT_ID,
			'Tell me the title of chapter two.'
		);
		expect(output.text).not.toContain('Tell me');
		expect(output.steps.at(-1)).not.toHaveProperty('projectFollowUp');
	});

	it('publishes a declarative wrap-up after the third answer and leaves other project chats alone', async () => {
		const state = {
			projectId: PROJECT_ID,
			questions: [first, second, third],
			settledTopics: []
		};
		const capped = await answer(
			state,
			'Chapter two.',
			JSON.stringify({
				decision: 'ask',
				answerKind: 'fact',
				keep: [0],
				topic: 'resources',
				decisionKey: 'sample_plan',
				inputKey: 'editing_hours',
				question: 'How much time can you spend?',
				settledInputs: []
			}),
			PROJECT_ID,
			'Start with chapter two. Would you like a task?'
		);
		const switched = await answer(
			{ ...state, questions: [first] },
			'New topic.',
			'',
			'a different project'
		);
		expect(capped.text).toBe('Start with chapter two.');
		expect(
			JSON.parse(String(capped.client.stream.mock.calls[1]![0].messages.at(-1)?.content))
				.remainingQuestions
		).toBe(0);
		expect(switched.client.stream).toHaveBeenCalledTimes(1);
		for (const result of [capped, switched]) {
			expect(result.steps.at(-1)).not.toHaveProperty('projectFollowUp');
		}
	});
});

describe('direct write receipt text', () => {
	it('creates the one requested task once and confirms it without a reviewer', async () => {
		const { client, reviewer, capacity, opening, closing } = await runDirectWrite(
			[createTask('create-1', 'Draft Q3 plan')],
			taskResults,
			'Created the task “Draft Q3 plan”.',
			'Create a task called Draft Q3 plan.'
		);

		expect(client.stream).toHaveBeenCalledTimes(2);
		expect(reviewer.stream).not.toHaveBeenCalled();
		expect(mutatingSteps(opening)).toHaveLength(1);
		expect(closing).toEqual([
			{ type: 'text_delta', text: 'Created the task “Draft Q3 plan”.' },
			{
				type: 'finish',
				finishedReason: 'stop',
				usage: { promptTokens: 150, completionTokens: 30, totalTokens: 180 }
			}
		]);
		expect(capacity.getSnapshot(TURN_RUN_ID)).toMatchObject({
			available: true,
			activeRequests: 0
		});
	});

	it('delivers the requested explanation after the direct create has a saved ID', async () => {
		const message =
			'Create a task called Draft Q3 plan, then explain why drafting before review helps.';
		const answer =
			'Created Draft Q3 plan. Drafting first gives reviewers a concrete proposal to challenge.';
		const { client, reviewer, opening, closing } = await runDirectWrite(
			[createTask('create-1', 'Draft Q3 plan')],
			taskResults,
			answer,
			message
		);
		expect(mutatingSteps(opening)).toHaveLength(1);
		expect(mutatingSteps(closing)).toHaveLength(0);
		expect(reviewer.stream).not.toHaveBeenCalled();
		const continuation = client.stream.mock.calls[1]![0];
		expect(continuation.messages).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ role: 'user', content: expect.stringContaining(message) })
			])
		);
		expect(
			JSON.stringify(continuation.messages.filter((item) => item.role === 'tool'))
		).toContain('a0000000-0000-4000-8000-000000000001');
		expect(closing[0]).toEqual({ type: 'text_delta', text: answer });
	});

	it('leaves the receipt untouched by the executor terminal text floors', () => {
		const args = { project_id: PROJECT_ID, title: 'Draft Q3 plan' };
		const toolExecutions: FastToolExecution[] = [
			{
				toolCall: {
					id: 'create-1',
					type: 'function',
					function: { name: 'create_onto_task', arguments: JSON.stringify(args) }
				},
				result: {
					tool_call_id: 'create-1',
					success: true,
					result: { task: { id: 'a0000000-0000-4000-8000-000000000001', ...args } }
				}
			}
		];
		const text = 'Done. Created task “Draft Q3 plan”.';

		expect(
			enforceAgenticChatTerminalTextIntegrityV1({
				assistantText: text,
				finishedReason: 'stop',
				contextType: 'project',
				toolExecutions
			})
		).toEqual({
			assistantText: text,
			finishedReason: 'stop',
			correctionDelta: null,
			finalizationGuard: null
		});
	});

	it('builds the whole receipt for a narrow update from what the save returned', () => {
		// The saved call and result of production battery 2026-12-14, case 4, with
		// the ids replaced. The user asked for a new due date and estimate only.
		const taskId = 'a0000000-0000-4000-8000-000000000001';
		const projectId = 'b0000000-0000-4000-8000-000000000001';
		const title = 'QA — Order kitchen cabinets';
		const description = 'Allow 120 minutes. Depends on QA — Confirm permit requirements.';
		const toolExecutions: FastToolExecution[] = [
			{
				toolCall: {
					id: 'update-1',
					type: 'function',
					function: {
						name: 'update_onto_task',
						arguments: JSON.stringify({
							due_at: '2026-09-22',
							props: { duration_minutes: 120 },
							task_id: taskId
						})
					}
				},
				result: {
					tool_call_id: 'update-1',
					success: true,
					result: {
						calendar_sync: 'skipped',
						field_changes: [
							{
								field: 'due_at',
								before: '2026-09-19T03:59:59+00:00',
								after: '2026-09-23T03:59:59+00:00'
							},
							{
								field: 'description',
								before: description.replace('120', '90'),
								after: description
							}
						],
						message: 'Task updated successfully.',
						requires_user_action: false,
						task: {
							id: taskId,
							project_id: projectId,
							title,
							description,
							due_at: '2026-09-23T03:59:59+00:00',
							due_date: '2026-09-22',
							priority: 2,
							props: { description, duration_minutes: 120 },
							state_key: 'todo',
							type_key: 'task.default'
						}
					}
				}
			}
		];
		const text = renderDirectWriteReceipt(buildWriteLedger(toolExecutions))!;
		expect(text).toBe(
			`Done. Updated task “${title}”: due date set to September 22, 2026; ` +
				'estimate set to 2 hr; description updated. Nothing else was changed. ' +
				`[Open task](/projects/${projectId}/tasks/${taskId})`
		);
		// The link is one the save itself proves, and the closing checks leave the text alone.
		expect(groundAssistantRecordLinks(text, { executions: toolExecutions })).toBe(text);
		expect(
			enforceAgenticChatTerminalTextIntegrityV1({
				assistantText: text,
				finishedReason: 'stop',
				contextType: 'project',
				toolExecutions
			})
		).toMatchObject({ assistantText: text, correctionDelta: null, finalizationGuard: null });
	});

	it('uses the created ID in a second write only after review of that exact change', async () => {
		const savedId = 'a0000000-0000-4000-8000-000000000001';
		const update = {
			id: 'finish-task',
			name: 'update_onto_task',
			args: { task_id: savedId, state_key: 'done' }
		};
		const sha = mutationBatchSha256(
			buildMutationBatch([
				{
					...update,
					canonicalProviderArguments: canonicalizeAgenticChatJson(update.args)
				}
			])
		);
		const request_expectation: JsonObject = {
			outcomes: [
				{ action: 'create', entity_kind: 'task', minimum_successful_effects: 1 },
				{
					action: 'complete',
					entity_kind: 'task',
					target_ids: [savedId],
					changes: [{ field: 'state_key', value: 'done' }],
					minimum_successful_effects: 1
				}
			]
		};
		const approvalArgs = {
			reason: 'The user requested both stages.',
			batch_sha256: sha,
			request_expectation,
			reference_candidates: [],
			receipt_only: false
		};
		const reviewer = clientWithRounds([
			toolRound([
				{ id: 'verify-update', name: 'approve_mutation_batch_review', args: approvalArgs }
			])
		]);
		const answer = 'Created Draft Q3 plan and marked it done.';
		const client = clientWithRounds([
			toolRound([createTask('create-task', 'Draft Q3 plan')]),
			toolRound([update]),
			synthesisRound(answer)
		]);
		const invocation = await prepare(
			batchLaneProvider(client, { reviewer }),
			executionInput('Create a task called Draft Q3 plan, then mark that new task done.')
		);
		const opening = await collect(invocation.stream());
		expect(mutatingSteps(opening).map((step) => step.toolName)).toEqual(['create_onto_task']);
		expect(reviewer.stream).not.toHaveBeenCalled();
		const held = await collect(
			invocation.continueWithToolResults!({ round: 2, results: taskResults(opening) })
		);
		expect(client.stream.mock.calls[1]![0].messages).toContainEqual(
			expect.objectContaining({
				role: 'tool',
				tool_call_id: 'create-task',
				content: expect.stringContaining(savedId)
			})
		);
		expect(mutatingSteps(held)).toHaveLength(0);
		expect(reviewer.stream).toHaveBeenCalledTimes(1);
		const approval = held.find(
			(step): step is ReadStep =>
				step.type === 'read_tool' && step.toolName === 'approve_mutation_batch_review'
		)!;
		expect(approval.arguments.batch_sha256).toBe(sha);
		const authorized = await collect(
			invocation.continueWithToolResults!({
				round: 3,
				results: [
					readResult(approval, {
						status: 'mutation_batch_review_approved',
						decided_by: approval.decidedBy!,
						...approvalArgs
					})
				]
			})
		);
		const writes = mutatingSteps(authorized);
		expect(writes).toHaveLength(1);
		expect(writes[0]).toMatchObject({ toolName: update.name, arguments: update.args });
		const closing = await collect(
			invocation.continueWithToolResults!({
				round: 4,
				results: [
					succeeded(writes[0]!, {
						task: { id: savedId, title: 'Draft Q3 plan', state_key: 'done' }
					})
				]
			})
		);
		expect(closing[0]).toEqual({ type: 'text_delta', text: answer });
	});

	it('rejects an extra create proposed during an explanation before it can execute', async () => {
		const reviewer = clientWithRounds([
			toolRound([
				{
					id: 'stop-extra',
					name: 'declare_read_only_turn',
					args: { reason: 'Only an explanation remains.' }
				}
			])
		]);
		const answer =
			'Created Draft Q3 plan. A draft gives reviewers something concrete to discuss.';
		const client = clientWithRounds([
			toolRound([createTask('requested', 'Draft Q3 plan')]),
			toolRound([createTask('extra', 'Schedule a review')]),
			synthesisRound(answer)
		]);
		const invocation = await prepare(
			batchLaneProvider(client, { reviewer }),
			executionInput('Create a task called Draft Q3 plan and explain why drafting helps.')
		);
		const opening = await collect(invocation.stream());
		const held = await collect(
			invocation.continueWithToolResults!({ round: 2, results: taskResults(opening) })
		);
		expect(mutatingSteps(held)).toHaveLength(0);
		const disposition = held.find(
			(step): step is ReadStep =>
				step.type === 'read_tool' && step.toolName === 'declare_read_only_turn'
		)!;
		expect(disposition.decidedBy).toBe('contract_reviewer');
		const closing = await collect(
			invocation.continueWithToolResults!({
				round: 3,
				results: [readResult(disposition, { status: 'read_only_declared' })]
			})
		);
		expect(
			client.stream.mock.calls.at(-1)![0].tools.map((tool) => tool.function.name)
		).not.toContain('create_onto_task');
		expect(closing[0]).toEqual({ type: 'text_delta', text: answer });
	});

	it('can answer a follow-up lookup on a reviewer-less host while keeping further writes fenced', async () => {
		const client = clientWithRounds([
			toolRound([createTask('requested', 'Draft Q3 plan')]),
			toolRound([
				{ id: 'overview', name: 'get_project_overview', args: { project_id: PROJECT_ID } }
			]),
			synthesisRound('Created Draft Q3 plan. Two risks are open.')
		]);
		const provider = new AgenticChatTurnProviderAdapter(
			{
				client,
				capacity: new AgenticChatProviderCapacity({ configured: true, concurrency: 1 })
			},
			2_000,
			16,
			{ createOntoTask: true }
		);
		const invocation = await prepare(
			provider,
			executionInput(
				'Create a task called Draft Q3 plan, then tell me how many risks are open.'
			)
		);
		const opening = await collect(invocation.stream());
		expect(mutatingSteps(opening)).toHaveLength(1);
		const lookup = await collect(
			invocation.continueWithToolResults!({ round: 2, results: taskResults(opening) })
		);
		const read = lookup.find((step): step is ReadStep => step.type === 'read_tool')!;
		expect(read.toolName).toBe('get_project_overview');
		expect(
			client.stream.mock.calls[1]![0].tools.map((tool) => tool.function.name)
		).not.toContain('create_onto_task');
		const closing = await collect(
			invocation.continueWithToolResults!({
				round: 3,
				results: [readResult(read, { open_risks: 2 })]
			})
		);
		expect(closing[0]).toEqual({
			type: 'text_delta',
			text: 'Created Draft Q3 plan. Two risks are open.'
		});
	});

	it('withholds a repeated direct create and still delivers the remaining explanation', async () => {
		const reviewer = clientWithRounds([]);
		const answer =
			'Created just one task. Reviewing a draft gives the team concrete decisions to make.';
		const client = clientWithRounds([
			toolRound([createTask('first', 'Draft Q3 plan')]),
			toolRound([createTask('again', 'Draft Q3 plan')]),
			synthesisRound(answer)
		]);
		const invocation = await prepare(
			batchLaneProvider(client, { reviewer }),
			executionInput('Create a task called Draft Q3 plan and explain why drafting helps.')
		);
		const opening = await collect(invocation.stream());
		const closing = await collect(
			invocation.continueWithToolResults!({ round: 2, results: taskResults(opening) })
		);
		expect(mutatingSteps(opening)).toHaveLength(1);
		expect(mutatingSteps(closing)).toHaveLength(0);
		expect(reviewer.stream).not.toHaveBeenCalled();
		expect(client.stream.mock.calls[2]![0].repairReason).toEqual({
			kind: 'repeated_saved_proposal'
		});
		expect(closing[0]).toEqual({ type: 'text_delta', text: answer });
	});

	it('returns all three independent write receipts to the actor in a single pass', async () => {
		const answer = 'Created tasks Permit and Inspection and the goal Pass final inspection.';
		const { client, closing } = await runDirectWrite(
			[
				createTask('create-1', 'Permit'),
				createTask('create-2', 'Inspection'),
				{
					id: 'create-3',
					name: 'create_onto_goal',
					args: { project_id: PROJECT_ID, name: 'Pass final inspection' }
				}
			],
			(steps) =>
				mutatingSteps(steps).map((step, index) =>
					succeeded(
						step,
						step.toolName === 'create_onto_goal'
							? {
									goal: {
										id: 'b0000000-0000-4000-8000-000000000001',
										name: step.arguments.name!
									}
								}
							: {
									task: {
										id: `a0000000-0000-4000-8000-00000000000${index + 1}`,
										title: step.arguments.title!
									}
								}
					)
				),
			answer
		);

		expect(client.stream).toHaveBeenCalledTimes(2);
		expect(
			client.stream.mock.calls[1]![0].messages.filter((message) => message.role === 'tool')
		).toHaveLength(3);
		expect(closing[0]).toEqual({ type: 'text_delta', text: answer });
	});

	it('keeps the receipt-grounded synthesis pass for a partial batch', async () => {
		const { client, closing } = await runDirectWrite(
			[createTask('create-1', 'Permit'), createTask('create-2', 'Inspection')],
			(steps) => {
				const [first, second] = mutatingSteps(steps);
				return [
					succeeded(first!, {
						task: { id: 'a0000000-0000-4000-8000-000000000001', title: 'Permit' }
					}),
					failed(second!, 'Task create failed.')
				];
			},
			'Created Permit; Inspection was not created.'
		);

		expect(client.stream).toHaveBeenCalledTimes(2);
		const closingRequest = client.stream.mock.calls[1]![0];
		expect(closingRequest).toMatchObject({ tools: [], toolChoice: 'none' });
		expect(JSON.stringify(closingRequest.messages)).toContain(
			'A durable call in this batch failed'
		);
		expect(closing[0]).toEqual({
			type: 'text_delta',
			text: 'Created Permit; Inspection was not created.'
		});
	});

	it('keeps the pass when a write result asks the user for something', async () => {
		const { client } = await runDirectWrite(
			[createTask('create-1', 'Draft Q3 plan')],
			(steps) =>
				mutatingSteps(steps).map((step) =>
					succeeded(
						step,
						{
							task: {
								id: 'a0000000-0000-4000-8000-000000000001',
								title: 'Draft Q3 plan'
							}
						},
						true
					)
				)
		);

		expect(client.stream).toHaveBeenCalledTimes(2);
	});

	it('keeps the pass when the turn read before it wrote', async () => {
		const client = clientWithRounds([
			toolRound([
				{ id: 'read-1', name: 'get_project_overview', args: { project_id: PROJECT_ID } }
			]),
			toolRound([createTask('create-1', 'Draft Q3 plan')]),
			synthesisRound('Added it. The project has two open risks.')
		]);
		const invocation = await prepare(batchLaneProvider(client));
		const readRound = await collect(invocation.stream());
		const read = readRound.find((step): step is ReadStep => step.type === 'read_tool')!;
		const writeRound = await collect(
			invocation.continueWithToolResults!({
				round: 2,
				results: [readResult(read, { risks: 2 })]
			})
		);
		const closing = await collect(
			invocation.continueWithToolResults!({ round: 3, results: taskResults(writeRound) })
		);

		// The read result is evidence the model may still owe the user; only
		// prose could say whether it does, so the pass stays.
		expect(client.stream).toHaveBeenCalledTimes(3);
		expect(client.stream.mock.calls[2]![0].toolChoice).toBe('auto');
		expect(closing[0]).toEqual({
			type: 'text_delta',
			text: 'Added it. The project has two open risks.'
		});
	});

	it('leaves a clarification turn unchanged', async () => {
		const clarification = {
			reason: 'Two plans match.',
			question: 'Which plan should the task go under: Launch or Hiring?'
		};
		const client = clientWithRounds([
			toolRound([
				{ id: 'clarify-1', name: 'request_turn_clarification', args: clarification }
			]),
			synthesisRound(clarification.question)
		]);
		const invocation = await prepare(batchLaneProvider(client));
		const opening = await collect(invocation.stream());
		const step = opening.find(
			(candidate): candidate is ReadStep => candidate.type === 'read_tool'
		)!;
		const feedback = readResult(step, {
			status: 'clarification_required',
			requires_user_action: true
		});
		feedback.execution.requiresUserAction = true;
		const closing = await collect(
			invocation.continueWithToolResults!({ round: 2, results: [feedback] })
		);

		// The question reaches the user through the model, never a receipt.
		expect(client.stream).toHaveBeenCalledTimes(2);
		expect(closing[0]).toEqual({ type: 'text_delta', text: clarification.question });
	});

	it('delivers the actor’s closing answer through the composition root', async () => {
		const client = clientWithRounds([
			toolRound([createTask('create-1', 'Draft Q3 plan')]),
			synthesisRound('Added it.')
		]);
		const assembly = createAgenticChatCompositionRoot({
			client: {
				rpc: vi.fn(),
				from: vi.fn(),
				channel: vi.fn(),
				removeChannel: vi.fn()
			} as never,
			providerClient: client,
			semanticReviewerClient: clientWithRounds([]),
			providerConfigured: true,
			mutationCapabilities: { createOntoTask: true }
		});
		const invocation = await prepare(assembly.provider);
		const opening = await collect(invocation.stream());
		const closing = await collect(
			invocation.continueWithToolResults!({ round: 2, results: taskResults(opening) })
		);
		expect(client.stream).toHaveBeenCalledTimes(2);
		expect(closing[0]).toEqual({
			type: 'text_delta',
			text: 'Added it.'
		});
	});
});

describe('renderDirectWriteReceipt', () => {
	const entry = (patch: Partial<WriteLedgerEntry>): WriteLedgerEntry => ({
		toolName: 'create_onto_task',
		status: 'success',
		action: 'create',
		entityKind: 'task',
		...patch
	});

	it('says where each new record went when the turn knows its homes', () => {
		const homes = new Map([
			['p-bakery', 'Harbor Bakery Launch'],
			['p-ws', 'your Workspace']
		]);
		expect(
			renderDirectWriteReceipt(
				[
					entry({ title: 'Book the health inspection', projectId: 'p-bakery' }),
					entry({ title: 'Call Delta for a refund', projectId: 'p-ws' }),
					// An update stays where it was; an unknown project is not named.
					entry({ action: 'update', title: 'Deck oven order', projectId: 'p-bakery' }),
					entry({ title: 'Loose end', projectId: 'p-unknown' })
				],
				homes
			)
		).toBe(
			[
				'Done:',
				'- Created task “Book the health inspection” in Harbor Bakery Launch.',
				'- Created task “Call Delta for a refund” in your Workspace.',
				'- Updated task “Deck oven order”.',
				'- Created task “Loose end”.'
			].join('\n')
		);
		// A project chat passes no homes: nothing changes.
		expect(
			renderDirectWriteReceipt([entry({ title: 'Draft Q3 plan', projectId: 'p-bakery' })])
		).toBe('Done. Created task “Draft Q3 plan”.');
	});

	it('renders one receipt as a sentence', () => {
		expect(renderDirectWriteReceipt([entry({ title: 'Draft Q3 plan' })])).toBe(
			'Done. Created task “Draft Q3 plan”.'
		);
	});

	const PROJECT = 'b0000000-0000-4000-8000-000000000001';
	const CABINETS = 'a0000000-0000-4000-8000-000000000001';
	const PERMIT = 'a0000000-0000-4000-8000-000000000002';

	it('lists what an update set, in the app’s own words, and links the record', () => {
		// Production 2026-12-14: "Change only the cabinets task: due September 22,
		// estimate 120 minutes" was answered "Done — updated task “…”" and nothing more.
		expect(
			renderDirectWriteReceipt([
				entry({
					toolName: 'update_onto_task',
					action: 'update',
					title: 'QA — Order kitchen cabinets',
					entityId: CABINETS,
					projectId: PROJECT,
					changedFields: ['due_at', 'props', 'props.duration_minutes'],
					changedValues: { due_at: '2026-09-22', 'props.duration_minutes': '120' },
					// The server keeps the written estimate in the description in step.
					savedFieldChanges: ['due_at', 'description'],
					// The saved instant is the next UTC day; the user's day is the 22nd.
					dueDate: '2026-09-22'
				})
			])
		).toBe(
			'Done. Updated task “QA — Order kitchen cabinets”: due date set to September 22, 2026; ' +
				'estimate set to 2 hr; description updated. Nothing else was changed. ' +
				`[Open task](/projects/${PROJECT}/tasks/${CABINETS})`
		);
	});

	it('never shows a field name, and never hides a change it cannot name', () => {
		const text = renderDirectWriteReceipt([
			entry({
				toolName: 'update_onto_task',
				action: 'update',
				title: 'Permit',
				changedFields: [
					'calendar_sync',
					'priority',
					'state_key',
					'supporting_milestone_id'
				],
				changedValues: { calendar_sync: 'none', priority: '2', state_key: 'in_progress' }
			})
		])!;
		expect(text).toBe(
			'Done. Updated task “Permit”: priority set to High; status set to In progress; ' +
				'other details updated. Nothing else was changed.'
		);
		expect(text).not.toMatch(/calendar_sync|state_key|props\.|priority 2/);
	});

	it('does not claim nothing else changed when it cannot list the changes', () => {
		expect(
			renderDirectWriteReceipt([
				entry({ toolName: 'update_onto_task', action: 'update', title: 'Permit' })
			])
		).toBe('Done. Updated task “Permit”.');
		// A create beside the update is itself something else.
		expect(
			renderDirectWriteReceipt([
				entry({
					toolName: 'update_onto_task',
					action: 'update',
					title: 'Permit',
					changedFields: ['priority'],
					changedValues: { priority: '1' }
				}),
				entry({ title: 'Inspection' })
			])
		).toBe(
			[
				'Done:',
				'- Updated task “Permit”: priority set to Critical.',
				'- Created task “Inspection”.'
			].join('\n')
		);
	});

	it('names the values of each new task and both ends of a dependency', () => {
		expect(
			renderDirectWriteReceipt([
				entry({
					title: 'QA — Confirm permit requirements',
					entityId: PERMIT,
					projectId: PROJECT,
					changedFields: [
						'due_at',
						'priority',
						'props',
						'props.duration_minutes',
						'title'
					],
					changedValues: {
						due_at: '2026-09-15',
						priority: '2',
						'props.duration_minutes': '60'
					},
					dueDate: '2026-09-15'
				}),
				entry({
					title: 'QA — Order kitchen cabinets',
					entityId: CABINETS,
					projectId: PROJECT,
					changedFields: ['due_at', 'props.duration_minutes', 'title'],
					changedValues: {
						// An instant with no saved day: the receipt cannot place it on a calendar.
						due_at: '2026-09-19T03:59:59+00:00',
						'props.duration_minutes': '90'
					}
				}),
				entry({
					toolName: 'link_onto_entities',
					action: 'link',
					entityKind: 'relationship',
					entityId: 'e0000000-0000-4000-8000-000000000001',
					changedValues: { src_id: CABINETS, dst_id: PERMIT, rel: 'depends_on' }
				})
			])
		).toBe(
			[
				'Done:',
				'- Created task “QA — Confirm permit requirements” (due September 15, 2026, High priority, 1 hr estimate). ' +
					`[Open task](/projects/${PROJECT}/tasks/${PERMIT})`,
				'- Created task “QA — Order kitchen cabinets” (1 hr 30 min estimate). ' +
					`[Open task](/projects/${PROJECT}/tasks/${CABINETS})`,
				'- “QA — Order kitchen cabinets” now depends on “QA — Confirm permit requirements”.'
			].join('\n')
		);
	});

	it('knows a save of text the assistant wrote from one the user supplied word for word', () => {
		const save = (name: string, args: Record<string, unknown>, success = true) => ({
			toolCall: { function: { name, arguments: JSON.stringify(args) } },
			result: { success }
		});
		const edit = { section_edits: [{ action: 'replace', section: 'the-count', content: 'x' }] };
		// A rewrite: the reply has to show the new text.
		expect(
			savedAssistantWrittenDocumentText([
				save('update_onto_document', { document_id: 'd', ...edit })
			])
		).toBe(true);
		expect(
			savedAssistantWrittenDocumentText([
				save('create_onto_document', { title: 'Brief', content: 'x' })
			])
		).toBe(true);
		// The user's own words, a rename, a failed save and other records keep the receipt.
		expect(
			savedAssistantWrittenDocumentText([
				save('update_onto_document', {
					document_id: 'd',
					content_source: 'user_verbatim',
					...edit
				}),
				save('update_onto_document', { document_id: 'd', title: 'New title' }),
				save('update_onto_document', { document_id: 'd', ...edit }, false),
				save('update_onto_task', { task_id: 't', description: 'x' })
			])
		).toBe(false);
	});

	it('says "Nothing else was changed" only when that is provable', () => {
		const update = (extra: Record<string, unknown>) =>
			renderDirectWriteReceipt([
				entry({
					toolName: 'update_onto_task',
					action: 'update',
					title: 'Permit',
					changedFields: ['priority'],
					changedValues: { priority: '1' },
					...extra
				})
			])!;
		expect(update({})).toContain('Nothing else was changed.');
		expect(update({ calendarSync: 'skipped' })).toContain('Nothing else was changed.');
		// The save moved a calendar event: something else did change.
		expect(update({ calendarSync: 'updated' })).not.toContain('Nothing else');
		// A document update can be a full rewrite; the receipt cannot vouch for the rest.
		expect(
			renderDirectWriteReceipt([
				entry({
					toolName: 'update_onto_document',
					action: 'update',
					entityKind: 'document',
					title: 'Brief',
					changedFields: ['content']
				})
			])
		).not.toContain('Nothing else');
	});

	it('lists what was saved so far, naming both ends of a link', () => {
		const saved = [
			entry({ title: 'Permit', entityId: PERMIT, projectId: PROJECT }),
			entry({ title: 'Cabinets', entityId: CABINETS, projectId: PROJECT }),
			entry({
				toolName: 'link_onto_entities',
				action: 'link',
				entityKind: 'relationship',
				entityId: 'e0000000-0000-4000-8000-000000000001',
				changedValues: { src_id: CABINETS, dst_id: PERMIT, rel: 'depends_on' }
			})
		];
		expect(renderConfirmedChanges(saved)).toBe(
			[
				'Saved:',
				`- Created task “Permit”. [Open task](/projects/${PROJECT}/tasks/${PERMIT})`,
				`- Created task “Cabinets”. [Open task](/projects/${PROJECT}/tasks/${CABINETS})`,
				'- “Cabinets” now depends on “Permit”.'
			].join('\n')
		);
		expect(renderConfirmedChanges(saved.slice(0, 1))).toBe(
			`Created task “Permit”. [Open task](/projects/${PROJECT}/tasks/${PERMIT})`
		);
	});

	it('links only a record whose address the save returned', () => {
		// A move returns no record envelope, so its link could not be checked and
		// would be cut down to a bare label.
		expect(
			renderDirectWriteReceipt([
				entry({
					toolName: 'move_document_in_tree',
					action: 'move',
					entityKind: 'document',
					title: 'Notes',
					entityId: CABINETS,
					projectId: PROJECT,
					parentTitle: 'Archive'
				})
			])
		).toBe('Done. Moved document “Notes” into “Archive”.');
		expect(
			renderDirectWriteReceipt([
				entry({
					toolName: 'create_onto_document',
					entityKind: 'document',
					title: 'QA — Contractor Note',
					entityId: CABINETS,
					projectId: PROJECT,
					changedFields: ['content', 'title']
				})
			])
		).toBe(
			`Done. Created document “QA — Contractor Note”. [Open document](/projects/${PROJECT}/documents/${CABINETS})`
		);
	});

	it('falls back to the entity kind when the ledger has no title', () => {
		expect(renderDirectWriteReceipt([entry({ action: 'update' })])).toBe(
			'Done. Updated the task.'
		);
		expect(renderDirectWriteReceipt([entry({ entityKind: 'goal' })])).toBe(
			'Done. Created a new goal.'
		);
		expect(
			renderDirectWriteReceipt([
				entry({
					toolName: 'link_onto_entities',
					action: 'link',
					entityKind: 'relationship'
				})
			])
		).toBe('Done. Linked the items.');
		expect(
			renderDirectWriteReceipt([
				entry({ toolName: 'create_calendar_event', entityKind: 'event', title: 'Standup' })
			])
		).toBe('Done. Created calendar event “Standup”.');
	});

	it('names the destination of a move', () => {
		expect(
			renderDirectWriteReceipt([
				entry({
					toolName: 'move_document_in_tree',
					action: 'move',
					entityKind: 'document',
					title: 'Notes',
					parentTitle: 'Archive'
				})
			])
		).toBe('Done. Moved document “Notes” into “Archive”.');
	});

	it('sanitizes titles the same way as the last-resort receipt', () => {
		expect(renderDirectWriteReceipt([entry({ title: 'Fix `bug`\n*now* <b>' })])).toBe(
			'Done. Created task “Fix bug now b”.'
		);
		expect(renderDirectWriteReceipt([entry({ title: '**' })])).toBe(
			'Done. Created a new task.'
		);
	});

	it('keeps the square brackets in a name unless they would form markup', () => {
		// Production 2026-12-14: "[QA BATTERY] Cedar House Renovation" came back
		// as "QA BATTERY Cedar House Renovation".
		expect(
			renderDirectWriteReceipt([
				entry({
					toolName: 'create_onto_project',
					entityKind: 'project',
					title: '[QA BATTERY] Cedar House Renovation'
				})
			])
		).toBe('Done. Created project “[QA BATTERY] Cedar House Renovation”.');
		expect(renderDirectWriteReceipt([entry({ title: '[click](https://example.com)' })])).toBe(
			'Done. Created task “click(https://example.com)”.'
		);
		expect(renderDirectWriteReceipt([entry({ title: '[x] already done' })])).toBe(
			'Done. Created task “x already done”.'
		);
	});

	it('renders nothing unless every entry succeeded', () => {
		expect(renderDirectWriteReceipt([])).toBeNull();
		expect(
			renderDirectWriteReceipt([
				entry({ title: 'Permit' }),
				entry({ title: 'Inspection', status: 'failure' })
			])
		).toBeNull();
	});
});

describe('provider pass started before its status step', () => {
	it('sends the opening request before the context-finder status is consumed', async () => {
		const client = clientWithRounds([synthesisRound('About $5 million.')]);
		const step = {
			type: 'semantic' as const,
			transitionId: 'c0000000-0000-4000-8000-000000000001',
			phase: 'stream' as const,
			eventType: 'context_selection',
			currentActivity: 'Finding relevant project context...',
			eventPayload: { type: 'context_selection', items: [] }
		};
		const invocation = await prepare(
			batchLaneProvider(client, {
				contextFinder: {
					find: vi.fn(() => Promise.resolve({ step, injection: 'WORKING CONTEXT' }))
				}
			})
		);
		const iterator = invocation.stream()[Symbol.asyncIterator]();

		const first = await iterator.next();
		// The step also carries the private record of what was injected (never in eventPayload).
		expect(first.value).toMatchObject(step);
		expect(first.value).toMatchObject({
			contextInjection: { injected: true, text: 'WORKING CONTEXT' }
		});
		// The request is already out while the executor persists the status.
		expect(client.stream).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(client.stream.mock.calls[0]![0].messages.at(-1))).toContain(
			'WORKING CONTEXT'
		);
		const rest: AgenticChatProviderStepV1[] = [];
		for (let next = await iterator.next(); !next.done; next = await iterator.next()) {
			rest.push(next.value);
		}
		expect(rest).toEqual([
			{ type: 'text_delta', text: 'About $5 million.' },
			{ type: 'finish', finishedReason: 'stop', usage: SYNTHESIS_USAGE }
		]);
	});

	it('sends the batch review request before the review status is consumed', async () => {
		// Four creates exceed the direct-write floor, so the batch is held for review.
		const client = clientWithRounds([
			toolRound(
				['Permit', 'Cabinets', 'Rough-in', 'Inspection'].map((title, index) =>
					createTask(`create-${index + 1}`, title)
				)
			)
		]);
		const reviewer = clientWithRounds([[{ type: 'done', finishedReason: 'stop' }]]);
		const invocation = await prepare(batchLaneProvider(client, { reviewer }));
		const iterator = invocation.stream()[Symbol.asyncIterator]();

		let status: AgenticChatProviderStepV1 | undefined;
		for (let next = await iterator.next(); !next.done; next = await iterator.next()) {
			if (
				next.value.type === 'semantic' &&
				next.value.currentActivity.startsWith('Checking')
			) {
				status = next.value;
				break;
			}
		}
		expect(status).toBeDefined();
		expect(reviewer.stream).toHaveBeenCalledTimes(1);
		expect(reviewer.stream.mock.calls[0]?.[0]).toMatchObject({
			writeRoute: {
				reason: 'mutation_count_exceeded',
				tools: ['create_onto_task'],
				count: 4
			}
		});
		const rest: AgenticChatProviderStepV1[] = [];
		for (let next = await iterator.next(); !next.done; next = await iterator.next()) {
			rest.push(next.value);
		}
		// The review outcome still follows its status.
		expect(rest.length).toBeGreaterThan(0);
		expect(rest.some((step) => step.type === 'mutating_tool')).toBe(false);
	});
});
