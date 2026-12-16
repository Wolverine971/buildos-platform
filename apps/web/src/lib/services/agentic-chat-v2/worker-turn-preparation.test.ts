// apps/web/src/lib/services/agentic-chat-v2/worker-turn-preparation.test.ts
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writerCases } from './writer-replay.fixture';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	AGENTIC_CHAT_INPUT_ARTIFACT_VERSION,
	AGENTIC_CHAT_REQUEST_HASH_VERSION,
	hashCanonicalAdmissionRequestV1,
	validateTurnInputArtifactV1,
	type ChatSavedTextRowV1,
	type TurnInputArtifactV1
} from '@buildos/shared-types';
import {
	buildPendingTurnContractSystemMessage as renderPendingContract,
	type FastChatPendingTurnContract
} from '@buildos/agentic-chat-runtime/loop';
import { senseDomains } from '$lib/services/agentic-chat/tools/domains/domain-sensing';
import { KnowledgeStore, type KnowledgeEntityDetail } from '@buildos/shared-agent-ops/knowledge';

const USER_ID = 'd1000000-0000-4000-8000-000000000001';
const SESSION_ID = 'd2000000-0000-4000-8000-000000000001';
const DECISION_ID = 'd3000000-0000-4000-8000-000000000001';
const IDS = [
	'd4000000-0000-4000-8000-000000000001',
	'd5000000-0000-4000-8000-000000000001',
	'd6000000-0000-4000-8000-000000000001',
	'd7000000-0000-4000-8000-000000000001'
];
const NOW = Date.parse('2026-08-03T12:00:00.000Z');
const PROJECT_ID = 'd9000000-0000-4000-8000-000000000001';
const PROJECT_SURFACE_TOOL_NAMES = [
	'declare_turn_contract',
	'get_project_overview',
	'list_onto_tasks',
	'create_onto_task',
	'update_onto_task',
	'create_onto_document',
	'update_onto_document',
	'get_document_tree',
	'move_document_in_tree'
];

function toolDefinitions(names: string[]) {
	return names.map((name) => ({
		type: 'function',
		function: {
			name,
			description: name,
			parameters: { type: 'object', properties: {} }
		}
	}));
}

type PlaybookCandidateSection = {
	id: string;
	title: string;
	content: string;
	slots: { skillId: string; entityKind: string; examples: Record<string, string> };
};

/** The operational playbook candidates admission appended to the artifact. */
function playbookCandidates(result: {
	args: { p_artifact_prepared: unknown };
}): PlaybookCandidateSection[] {
	const prepared = result.args.p_artifact_prepared as { promptSections?: unknown[] };
	return (prepared.promptSections ?? []).filter(
		(section): section is PlaybookCandidateSection =>
			(section as { id?: unknown })?.id === 'operational_playbook_candidate'
	);
}

function buildWhitespaceBoundaryMessage(targetLength: number, suffix: string): string {
	const prefix = 'I want to write the book that is my life.';
	const trailingFillerLength = targetLength - 1_200 - suffix.length;
	if (targetLength <= 1_200 || prefix.length >= 1_199 || trailingFillerLength < 0) {
		throw new Error('Test message length must leave room for the former clipping boundary');
	}
	return `${prefix}${'x'.repeat(1_199 - prefix.length)} ${'y'.repeat(trailingFillerLength)}${suffix}`;
}

const OVER_1_500_TAIL = 'FINAL REQUEST: summarize only.';
const OVER_1_500_MESSAGE = buildWhitespaceBoundaryMessage(1_501, OVER_1_500_TAIL);

function buildUnicodeMultilineMessage(targetLength: number, suffix: string): string {
	const prefix = 'Notes for the novel — preserve the complete context.\n';
	const seed = '章: Mara visits the café — retain every detail.\n';
	const bodyLength = targetLength - prefix.length - suffix.length;
	if (bodyLength <= 0) throw new Error('Test message target is too short');
	return `${prefix}${seed.repeat(Math.ceil(bodyLength / seed.length)).slice(0, bodyLength)}${suffix}`;
}

const OVER_3_000_TAIL = '\nFINAL REQUEST: explain the ending without changing any documents. 終';
const OVER_3_000_UNICODE_MESSAGE = buildUnicodeMultilineMessage(3_001, OVER_3_000_TAIL);

const mocks = vi.hoisted(() => ({
	checkDailyBriefAccess: vi.fn(),
	checkProjectAccess: vi.fn(),
	loadValidatedChatAttachments: vi.fn(),
	inspectPreparedAdmissionLease: vi.fn(),
	inspectPreparedAdmissionLeaseContent: vi.fn(),
	inspectPreparedPromptAdmissionLineage: vi.fn(),
	inspectPreparedPromptForWorkerAdmission: vi.fn(),
	resolveFastChatTurnPreparation: vi.fn(),
	loadFastChatPromptContext: vi.fn(),
	buildLitePromptEnvelope: vi.fn(),
	applyActiveDomainSignalsOverlay: vi.fn(),
	buildPendingTurnContractSystemMessage: vi.fn(),
	runAfterResponse: vi.fn()
}));

vi.mock('$lib/server/stripe-config', () => ({ isStripeEnabled: () => false }));
vi.mock('./access-checks', () => ({
	checkDailyBriefAccess: mocks.checkDailyBriefAccess,
	checkProjectAccess: mocks.checkProjectAccess
}));
vi.mock('./stream-attachments', () => ({
	loadValidatedChatAttachments: mocks.loadValidatedChatAttachments
}));
vi.mock('./prepared-prompt-consumer.server', () => ({
	inspectPreparedPromptAdmissionLineage: mocks.inspectPreparedPromptAdmissionLineage,
	inspectPreparedPromptForWorkerAdmission: mocks.inspectPreparedPromptForWorkerAdmission
}));
vi.mock('./prepared-admission-lease.server', () => ({
	inspectPreparedAdmissionLease: mocks.inspectPreparedAdmissionLease,
	inspectPreparedAdmissionLeaseContent: mocks.inspectPreparedAdmissionLeaseContent
}));
vi.mock('./turn-preparation', () => ({
	resolveFastChatTurnPreparation: mocks.resolveFastChatTurnPreparation
}));
vi.mock('./context-loader', () => ({
	loadFastChatPromptContext: mocks.loadFastChatPromptContext
}));
vi.mock('$lib/server/background', () => ({
	runAfterResponse: mocks.runAfterResponse
}));
vi.mock('./turn-contract', async (importOriginal) => {
	const original = await importOriginal<typeof import('./turn-contract')>();
	return {
		...original,
		buildPendingTurnContractSystemMessage: mocks.buildPendingTurnContractSystemMessage
	};
});
vi.mock('$lib/services/agentic-chat-lite/prompt', async (importOriginal) => {
	const original =
		await importOriginal<typeof import('$lib/services/agentic-chat-lite/prompt')>();
	return {
		...original,
		buildLitePromptEnvelope: mocks.buildLitePromptEnvelope,
		applyActiveDomainSignalsOverlay: mocks.applyActiveDomainSignalsOverlay
	};
});

import { prepareAgenticChatWorkerAdmission } from './worker-turn-preparation.server';

function command(overrides: Record<string, unknown> = {}) {
	return {
		clientTurnId: 'client-turn-1',
		streamRunId: 'stream-run-1',
		sessionId: null,
		context: { type: 'global' as const, entityId: null, projectId: null },
		message: '  Ship the next slice  ',
		attachments: [],
		projectFocus: null,
		voiceNoteGroupId: null,
		preparedPromptKey: null,
		...overrides
	};
}

function dependencies() {
	let index = 0;
	return {
		createId: () => IDS[index++]!,
		nowMs: () => NOW
	};
}

function knowledgeEntry(id: string): KnowledgeEntityDetail {
	return {
		entity: { id, name: 'Available', kind: 'person' },
		facts: [],
		known_by_me: true
	} as unknown as KnowledgeEntityDetail;
}

function serviceClientWithTables(tables: Record<string, Array<Record<string, any>>>) {
	class Builder {
		private filters: Array<(row: Record<string, any>) => boolean> = [];
		private limitCount: number | null = null;
		private orders: Array<{ column: string; ascending: boolean }> = [];

		constructor(private readonly table: string) {}

		select() {
			return this;
		}

		is(column: string, value: unknown) {
			return this.eq(column, value);
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		in(column: string, values: unknown[]) {
			this.filters.push((row) => values.includes(row[column]));
			return this;
		}

		or(filter: string) {
			expect(filter).toBe(
				'tool_name.in.(skill_load,request_turn_clarification),and(tool_name.eq.update_onto_document,result->>confirmation_kind.eq.shared_document_edit_v1,result->>status.eq.confirmation_required),and(result->>card_rail.eq.proposal_v1,result->>status.eq.proposal_ready)'
			);
			this.filters.push(
				(row) =>
					['skill_load', 'request_turn_clarification'].includes(row.tool_name) ||
					(row.tool_name === 'update_onto_document' &&
						row.result?.confirmation_kind === 'shared_document_edit_v1' &&
						row.result?.status === 'confirmation_required') ||
					(row.result?.card_rail === 'proposal_v1' &&
						row.result?.status === 'proposal_ready')
			);
			return this;
		}

		order(column: string, options?: { ascending?: boolean }) {
			this.orders.push({ column, ascending: options?.ascending !== false });
			return this;
		}

		limit(count: number) {
			this.limitCount = count;
			return this;
		}

		async maybeSingle() {
			const rows = this.rows();
			return { data: rows[0] ?? null, error: rows.length > 1 ? { code: 'multiple' } : null };
		}

		upsert(row: Record<string, any>, options?: unknown) {
			return upsert(this.table, row, options);
		}

		then<TResult1 = { data: Record<string, any>[]; error: null }>(
			onfulfilled?: (value: {
				data: Record<string, any>[];
				error: null;
			}) => TResult1 | PromiseLike<TResult1>
		) {
			return Promise.resolve({ data: this.rows(), error: null as null }).then(onfulfilled);
		}

		private rows() {
			let rows = (tables[this.table] ?? []).filter((row) =>
				this.filters.every((filter) => filter(row))
			);
			if (this.orders.length > 0) {
				rows = rows.slice().sort((left, right) => {
					for (const order of this.orders) {
						const comparison = String(left[order.column] ?? '').localeCompare(
							String(right[order.column] ?? '')
						);
						if (comparison !== 0) return order.ascending ? comparison : -comparison;
					}
					return 0;
				});
			}
			if (this.limitCount !== null) rows = rows.slice(0, this.limitCount);
			return rows;
		}
	}

	const upsert = vi.fn(async (_table: string, _row: Record<string, any>, _options?: unknown) => ({
		error: null
	}));
	return { from: vi.fn((table: string) => new Builder(table)), rpc: vi.fn(), upsert };
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((settle) => {
		resolve = settle;
	});
	return { promise, resolve };
}

/** Holds every read of `table` until the returned release is called. */
function gateTable(client: ReturnType<typeof serviceClientWithTables>, table: string) {
	const gate = deferred<void>();
	const build = client.from.getMockImplementation()!;
	client.from.mockImplementation((name: string) => {
		const builder = build(name) as any;
		if (name !== table) return builder;
		const then = builder.then.bind(builder);
		builder.then = (onfulfilled?: any, onrejected?: any) =>
			gate.promise.then(() => then(onfulfilled, onrejected));
		return builder;
	});
	return () => gate.resolve();
}

const flushMacrotask = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('Agentic Chat worker turn preparation', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.checkDailyBriefAccess.mockResolvedValue({ allowed: true });
		mocks.checkProjectAccess.mockResolvedValue({ allowed: true });
		mocks.loadValidatedChatAttachments.mockResolvedValue({ attachments: [], assets: [] });
		mocks.inspectPreparedAdmissionLease.mockResolvedValue({
			hit: false,
			reason: 'ineligible'
		});
		mocks.inspectPreparedAdmissionLeaseContent.mockReturnValue({
			hit: false,
			reason: 'not_found'
		});
		mocks.inspectPreparedPromptAdmissionLineage.mockResolvedValue(null);
		mocks.inspectPreparedPromptForWorkerAdmission.mockResolvedValue({
			hit: false,
			reason: 'missing_key'
		});
		mocks.resolveFastChatTurnPreparation.mockReturnValue({
			sessionMetadata: { trusted: true },
			pendingTurnContract: null,
			priorDomainIds: [],
			priorOutcomeCardIds: [],
			turnDomainSensing: null,
			cacheKey: 'v2|global|none|none|none',
			cachedContext: undefined,
			bypassContextCacheForShiftHint: false,
			selectedSurfaceProfile: 'global',
			tools: []
		});
		mocks.loadFastChatPromptContext.mockResolvedValue({
			contextType: 'global',
			entityId: null,
			projectId: null,
			data: { source: 'server' }
		});
		const envelope = {
			promptVariant: 'lite',
			systemPrompt: 'Trusted system prompt',
			sections: [{ id: 'identity', content: 'Trusted section' }],
			contextInventory: { focus: { contextType: 'global' } },
			toolsSummary: null
		};
		mocks.buildLitePromptEnvelope.mockReturnValue(envelope);
		// The overlay now runs on both history paths (audit P0-2); identity keeps
		// the prepared-hit tests byte-exact and the miss tests on the envelope.
		mocks.applyActiveDomainSignalsOverlay.mockImplementation((input) => input);
		mocks.buildPendingTurnContractSystemMessage.mockReturnValue(null);
	});

	it('carries a confirm card’s state into the next turn through the owned-history admission path', async () => {
		const warningId = 'f2000000-0000-4000-8000-000000000001';
		const id = (n: number) => `f${n}000000-0000-4000-8000-000000000001`;
		const edit = {
			document_id: id(3),
			edits: [{ old_text: 'A & B\n', new_text: 'C < D\n' }]
		};
		const receipt = {
			status: 'confirmation_required',
			requires_user_action: true,
			confirmation_kind: 'shared_document_edit_v1',
			card_version: 2,
			card_id: id(4),
			source_user_message_id: id(5),
			pending_edit: {
				document_id: id(3),
				child_project_id: id(6),
				parent_project_id: id(7),
				shared_folder_id: id(8),
				shared_with_count: 3,
				document_version: '2026-08-03T10:00:00+00:00',
				arguments: edit
			},
			client_action: {
				kind: 'confirm_shared_document_edit',
				action_id: id(4),
				card_id: id(4),
				session_id: SESSION_ID,
				document_id: id(3),
				document_title: 'Rate card',
				parent_project_id: id(7),
				parent_name: 'Wayne Strategies',
				child_project_id: id(6),
				shared_with_count: 3,
				change: null,
				field_changes: [],
				expires_at: '2026-08-04T10:01:00.000Z'
			},
			message: 'Nothing has changed yet.',
			card_resolution: {
				version: 1,
				card_id: id(4),
				choice: 'apply',
				outcome: 'applied',
				resolved_at: '2026-08-03T10:02:00.000Z',
				document_id: id(3),
				document_title: 'Rate card',
				parent_project_id: id(7),
				parent_name: 'Wayne Strategies',
				shared_with_count: 3,
				copy: null
			}
		};
		const serviceClient = serviceClientWithTables({
			chat_sessions: [
				{
					id: SESSION_ID,
					user_id: USER_ID,
					context_type: 'global',
					entity_id: null,
					summary: null,
					agent_metadata: {}
				}
			],
			chat_messages: [
				{
					id: warningId,
					session_id: SESSION_ID,
					user_id: USER_ID,
					role: 'assistant',
					content:
						'I’d update the shared copy for all 3 projects. Choose in the card below.',
					metadata: null,
					created_at: '2026-08-03T10:01:00.000Z'
				}
			],
			chat_message_attachments: [],
			chat_tool_executions: [
				{
					message_id: warningId,
					provider_tool_call_id: 'call_0',
					tool_name: 'update_onto_document',
					gateway_op: 'onto.document.update',
					sequence_index: 1,
					success: true,
					error_message: null,
					arguments: edit,
					result: receipt
				}
			]
		});
		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: serviceClient as never,
			userId: USER_ID,
			command: command({
				sessionId: SESSION_ID,
				message: 'Great, what is next?'
			}) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});
		const history = result.args.p_artifact_history as Array<{
			role: string;
			content: string;
			toolCalls: unknown[];
		}>;
		expect(history.map((message) => message.role)).toEqual(['assistant', 'system']);
		expect(history.every((message) => message.toolCalls.length === 0)).toBe(true);
		const note = history.at(-1)!.content;
		expect(JSON.parse(note.slice(note.indexOf('{')))).toMatchObject({
			card_id: id(4),
			state: 'applied',
			owner_project: 'Wayne Strategies'
		});
		expect(note).not.toContain('C < D');
	});

	describe('history image attachments', () => {
		const messageId = 'f1000000-0000-4000-8000-000000000011';
		const ownProject = 'f1000000-0000-4000-8000-000000000021';
		const foreignProject = 'f1000000-0000-4000-8000-000000000022';
		const asset = (id: string, projectId: string, text: string) => ({
			id,
			project_id: projectId,
			storage_bucket: 'onto-assets',
			storage_path: `${projectId}/${id}.png`,
			original_filename: `${text}.png`,
			content_type: 'image/png',
			file_size_bytes: 10,
			width: 1,
			height: 1,
			checksum_sha256: null,
			ocr_status: 'complete',
			extraction_summary: null,
			extracted_text: text
		});
		const attachment = (assetRow: ReturnType<typeof asset>, order: number) => ({
			message_id: messageId,
			session_id: SESSION_ID,
			asset_id: assetRow.id,
			project_id: assetRow.project_id,
			attachment_kind: 'onto_asset',
			media_type: 'image',
			role: 'attachment',
			display_order: order,
			metadata: {},
			asset: assetRow
		});

		it("drops an attached asset from a project the chat's user cannot read", async () => {
			const serviceClient = serviceClientWithTables({
				chat_sessions: [
					{
						id: SESSION_ID,
						user_id: USER_ID,
						context_type: 'global',
						entity_id: null,
						summary: null,
						agent_metadata: {}
					}
				],
				chat_messages: [
					{
						id: messageId,
						session_id: SESSION_ID,
						user_id: USER_ID,
						role: 'user',
						content: 'Look at these',
						metadata: null,
						created_at: '2026-08-03T10:01:00.000Z'
					}
				],
				chat_message_attachments: [
					attachment(
						asset('f1000000-0000-4000-8000-000000000031', ownProject, 'OWN-TEXT'),
						0
					),
					attachment(
						asset(
							'f1000000-0000-4000-8000-000000000032',
							foreignProject,
							'FOREIGN-TEXT'
						),
						1
					)
				],
				chat_tool_executions: [],
				onto_actors: [{ id: 'actor-1', user_id: USER_ID }]
			});
			serviceClient.rpc.mockImplementation(async (name: string, args: any) => {
				if (name !== 'actor_has_project_member_access') return { data: null, error: null };
				return { data: args.p_project_id === ownProject, error: null };
			});

			const result = await prepareAgenticChatWorkerAdmission({
				userClient: {} as never,
				serviceClient: serviceClient as never,
				userId: USER_ID,
				command: command({ sessionId: SESSION_ID, message: 'And now?' }) as never,
				lease: {
					decisionId: DECISION_ID,
					mode: 'worker_realtime',
					contractVersion: 'agentic_chat_worker_v1'
				},
				dependencies: dependencies()
			});

			const history = JSON.stringify(result.args.p_artifact_history);
			expect(history).toContain('OWN-TEXT');
			expect(history).not.toContain('FOREIGN-TEXT');
			expect(serviceClient.rpc).toHaveBeenCalledWith('actor_has_project_member_access', {
				p_actor_id: 'actor-1',
				p_project_id: foreignProject,
				p_required_access: 'read'
			});
		});
	});

	it.each([
		'inaccessible focus',
		'partly unreadable selection',
		'wholly unreadable selection'
	] as const)('blocks admission before the prompt is prepared for %s', async (scenario) => {
		const read = vi.spyOn(KnowledgeStore.prototype, 'getEntity');
		if (scenario === 'partly unreadable selection') {
			read.mockResolvedValueOnce(knowledgeEntry(IDS[0]!)).mockRejectedValueOnce(
				new Error('lookup unavailable')
			);
		} else read.mockResolvedValue(null);
		try {
			const scope =
				scenario === 'inaccessible focus'
					? { knowledgeFocus: { entityId: IDS[0] } }
					: { knowledgeSelection: { entityIds: [IDS[0], IDS[1]] } };
			await expect(
				prepareAgenticChatWorkerAdmission({
					userClient: {} as never,
					serviceClient: {} as never,
					userId: USER_ID,
					command: command(scope) as never,
					lease: {
						decisionId: DECISION_ID,
						mode: 'worker_realtime',
						contractVersion: 'agentic_chat_worker_v1'
					},
					dependencies: dependencies()
				})
			).rejects.toMatchObject({ code: 'knowledge_scope_unavailable' });
			expect(mocks.resolveFastChatTurnPreparation).not.toHaveBeenCalled();
		} finally {
			read.mockRestore();
		}
	});

	it('keeps a selected entry that the user can still read at its merged id', async () => {
		const read = vi
			.spyOn(KnowledgeStore.prototype, 'getEntity')
			.mockResolvedValueOnce(knowledgeEntry(IDS[1]!));
		try {
			const result = await prepareAgenticChatWorkerAdmission({
				userClient: {} as never,
				serviceClient: {} as never,
				userId: USER_ID,
				command: command({ knowledgeSelection: { entityIds: [IDS[0]] } }) as never,
				lease: {
					decisionId: DECISION_ID,
					mode: 'worker_realtime',
					contractVersion: 'agentic_chat_worker_v1'
				},
				dependencies: dependencies()
			});
			expect(read).toHaveBeenCalledWith(IDS[0]);
			expect(result.args.p_user_message_metadata).toMatchObject({
				knowledge_selection: [{ entity_id: IDS[1], kind: 'person', name: 'Available' }]
			});
		} finally {
			read.mockRestore();
		}
	});

	it('builds an inline-session RPC value with empty history, null lineage, exact hashes, and server ids', async () => {
		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: {} as never,
			userId: USER_ID,
			command: command() as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		expect(result.args).toMatchObject({
			p_user_id: USER_ID,
			p_session_id: null,
			p_turn_run_id: IDS[0],
			p_user_message_id: IDS[1],
			p_input_artifact_id: IDS[2],
			p_correlation_id: IDS[3],
			p_request_hash_version: AGENTIC_CHAT_REQUEST_HASH_VERSION,
			p_transport_contract_version: 'agentic_chat_worker_v1',
			p_transport_decision_id: DECISION_ID,
			p_request_message: 'Ship the next slice',
			p_user_message_content: 'Ship the next slice',
			p_history_source: 'admission_window',
			p_artifact_history: [],
			p_prepared_prompt_id: null,
			p_prepared_context_payload_sha256: null,
			p_prepared_surface_profile: null,
			p_capacity_available: true
		});
		expect(result.preparedPromptUsed).toBe(false);
		expect(result.args.p_artifact_prepared).toMatchObject({
			domainMetadata: {
				version: 1,
				sensingApplied: false,
				state: {
					version: 1,
					updated_at: new Date(NOW).toISOString(),
					active_domains: [],
					used_domains: [],
					recent_observations: []
				},
				skillDomainIds: expect.objectContaining({
					content_strategy_beyond_blogging: expect.arrayContaining([
						'marketing.youtube_growth'
					])
				}),
				outcomeCardDomainIds: expect.objectContaining({
					youtube_growth_strategy_plan: expect.arrayContaining([
						'marketing.youtube_growth'
					])
				})
			}
		});
		expect(result.args.p_artifact_prepared).not.toHaveProperty('turnIntent');
		expect(mocks.inspectPreparedPromptAdmissionLineage).not.toHaveBeenCalled();
		expect(mocks.inspectPreparedPromptForWorkerAdmission).not.toHaveBeenCalled();
		expect(mocks.buildLitePromptEnvelope).toHaveBeenCalledWith(
			expect.objectContaining({
				currentUserMessage: 'Ship the next slice',
				projectCreateWorkflow: 'reviewed_shell',
				scaffold: expect.objectContaining({ dynamicSkillTools: false })
			})
		);
		expect(mocks.applyActiveDomainSignalsOverlay).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				domainSensingResult: null,
				projectCreateWorkflow: 'reviewed_shell',
				skillGatePreload: null,
				scaffold: expect.objectContaining({ dynamicSkillTools: false })
			})
		);

		const expectedHash = await hashCanonicalAdmissionRequestV1({
			version: AGENTIC_CHAT_REQUEST_HASH_VERSION,
			clientTurnId: 'client-turn-1',
			streamRunId: 'stream-run-1',
			context: { type: 'global', entityId: null, projectId: null },
			message: 'Ship the next slice',
			attachments: [],
			voiceNoteGroupId: null,
			preparedPromptLineage: { id: null, acceptedSurfaceProfile: null }
		});
		expect(result.args.p_request_hash).toBe(expectedHash);
		expect(result.args.p_artifact_prepared).toMatchObject({
			historyState: {
				strategy: 'raw_history',
				compressed: false,
				rawHistoryCount: 0,
				historyForModelCount: 0
			},
			sessionSnapshot: {
				agent_metadata: {}
			},
			contextUsageSnapshot: {
				estimatedTokens: 11,
				tokenBudget: 15_000,
				usagePercent: 0,
				tokensRemaining: 14_989,
				status: 'ok'
			}
		});

		const artifact = {
			artifactVersion: AGENTIC_CHAT_INPUT_ARTIFACT_VERSION,
			historySource: result.args.p_history_source,
			history: result.args.p_artifact_history,
			prepared: result.args.p_artifact_prepared,
			createdAt: new Date(NOW).toISOString(),
			retainUntil: new Date(NOW + 7 * 24 * 60 * 60 * 1000).toISOString(),
			contentHash: result.args.p_artifact_content_hash
		} as TurnInputArtifactV1;
		await expect(validateTurnInputArtifactV1(artifact)).resolves.toMatchObject({
			ok: true,
			contentBytes: result.args.p_artifact_content_bytes,
			historyBytes: result.args.p_artifact_history_bytes
		});
	});

	it.each([SESSION_ID, null])(
		'freezes only session presentation fields without losing execution state (session: %s)',
		async (sessionId) => {
			const focus = {
				focusType: 'project-wide',
				focusEntityId: PROJECT_ID,
				focusEntityName: 'Launch',
				projectId: PROJECT_ID,
				projectName: 'Launch'
			};
			const domainState = {
				version: 1,
				updated_at: new Date(NOW).toISOString(),
				active_domains: [],
				active_outcome_cards: [],
				coverage_gaps: [],
				research_backlog: [],
				used_domains: [],
				unknown_domain_interests: [],
				workflow_gap_candidates: [],
				recent_observations: []
			};
			const metadata = {
				focus,
				fastchat_context_cache: { data: 'x'.repeat(40_000) },
				fastchat_domain_state: domainState,
				future_internal_metadata: 'Must not be copied to the public event'
			};
			const session = {
				id: SESSION_ID,
				user_id: USER_ID,
				title: 'Chat session',
				auto_title: 'Launch planning',
				context_type: 'project',
				entity_id: PROJECT_ID,
				summary: 'Trusted conversation summary',
				extracted_entities: { internal: true },
				agent_metadata: metadata
			};
			const originalSession = structuredClone(session);
			mocks.resolveFastChatTurnPreparation.mockReturnValue({
				...mocks.resolveFastChatTurnPreparation(),
				sessionMetadata: metadata,
				previousDomainState: domainState,
				selectedSurfaceProfile: 'project'
			});
			const result = await prepareAgenticChatWorkerAdmission({
				userClient: {} as never,
				serviceClient: serviceClientWithTables({ chat_sessions: [session] }) as never,
				userId: USER_ID,
				command: command({
					sessionId,
					context: { type: 'project', entityId: PROJECT_ID, projectId: PROJECT_ID },
					projectFocus: focus
				}) as never,
				lease: {
					decisionId: DECISION_ID,
					mode: 'worker_realtime',
					contractVersion: 'agentic_chat_worker_v1'
				},
				dependencies: dependencies()
			});

			const prepared = result.args.p_artifact_prepared as Record<string, any>;
			expect(prepared.sessionSnapshot).toEqual({
				...(sessionId
					? {
							title: session.title,
							auto_title: session.auto_title,
							context_type: session.context_type,
							entity_id: session.entity_id
						}
					: {}),
				agent_metadata: { focus }
			});
			expect(JSON.stringify(prepared.sessionSnapshot).length).toBeLessThan(500);
			expect(prepared.conversationSummary).toBe(sessionId ? session.summary : null);
			expect(prepared.domainMetadata.state).toEqual(domainState);
			expect(session).toEqual(originalSession);
			expect(result.args.p_session_agent_metadata).toEqual(
				sessionId ? {} : originalSession.agent_metadata
			);
		}
	);

	it('rejects an unavailable resolved tool surface before durable admission', async () => {
		mocks.resolveFastChatTurnPreparation.mockReturnValueOnce({
			...mocks.resolveFastChatTurnPreparation(),
			tools: [
				{
					type: 'function',
					function: {
						// Ontology deletes are still worker-unavailable (2026-09-04).
						name: 'delete_onto_task',
						description: 'Ontology delete',
						parameters: { type: 'object', properties: {} }
					}
				}
			]
		});

		await expect(
			prepareAgenticChatWorkerAdmission({
				userClient: {} as never,
				serviceClient: {} as never,
				userId: USER_ID,
				command: command({ message: 'Delete that task' }) as never,
				lease: {
					decisionId: DECISION_ID,
					mode: 'worker_realtime',
					contractVersion: 'agentic_chat_worker_v1'
				},
				dependencies: dependencies()
			})
		).rejects.toMatchObject({
			code: 'capability_unavailable'
		});
	});

	// Before 2026-09-03 the lexical calendar selector mounted list_calendar_events
	// on any calendar-ish turn, which the worker could not execute; the turn was
	// then pushed off the worker and lost every worker capability.
	it('admits a launch surface carrying the calendar reads the worker now executes', async () => {
		mocks.resolveFastChatTurnPreparation.mockReturnValueOnce({
			...mocks.resolveFastChatTurnPreparation(),
			tools: [
				'list_calendar_events',
				'get_calendar_event_details',
				'get_project_calendar'
			].map((name) => ({
				type: 'function',
				function: {
					name,
					description: name,
					parameters: { type: 'object', properties: {} }
				}
			}))
		});

		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: {} as never,
			userId: USER_ID,
			command: command({ message: "What's on my calendar tomorrow?" }) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		expect(result.args.p_artifact_prepared).toMatchObject({
			toolSurface: {
				toolNames: [
					'list_calendar_events',
					'get_calendar_event_details',
					'get_project_calendar'
				]
			}
		});
	});

	// The four calendar WRITES moved to the worker on 2026-09-04. "Put a meeting
	// on my calendar" used to renegotiate onto the legacy web engine for the
	// whole turn; now the worker executes it and calls Google directly.
	it('admits a launch surface carrying the calendar writes the worker now executes', async () => {
		mocks.resolveFastChatTurnPreparation.mockReturnValueOnce({
			...mocks.resolveFastChatTurnPreparation(),
			tools: [
				'list_calendar_events',
				'create_calendar_event',
				'update_calendar_event',
				'delete_calendar_event',
				'set_project_calendar'
			].map((name) => ({
				type: 'function',
				function: {
					name,
					description: name,
					parameters: { type: 'object', properties: {} }
				}
			}))
		});

		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: {} as never,
			userId: USER_ID,
			command: command({ message: 'Put a meeting on my calendar tomorrow' }) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		expect(result.args.p_artifact_prepared).toMatchObject({
			toolSurface: {
				toolNames: [
					'list_calendar_events',
					'create_calendar_event',
					'update_calendar_event',
					'delete_calendar_event',
					'set_project_calendar'
				]
			}
		});
	});

	// The five email tools moved to the worker on 2026-09-04. Before that a
	// launch surface naming search_email_messages renegotiated onto the legacy
	// web engine and lost every worker capability for the whole turn.
	it('admits a launch surface carrying the email tools the worker now executes', async () => {
		mocks.resolveFastChatTurnPreparation.mockReturnValueOnce({
			...mocks.resolveFastChatTurnPreparation(),
			tools: [
				'get_external_account_status',
				'list_email_accounts',
				'search_email_messages',
				'get_email_message',
				'request_email_account_connection'
			].map((name) => ({
				type: 'function',
				function: {
					name,
					description: name,
					parameters: { type: 'object', properties: {} }
				}
			}))
		});

		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: {} as never,
			userId: USER_ID,
			command: command({ message: 'Search my email for the contract' }) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		expect(result.args.p_artifact_prepared).toMatchObject({
			toolSurface: {
				toolNames: [
					'get_external_account_status',
					'list_email_accounts',
					'search_email_messages',
					'get_email_message',
					'request_email_account_connection'
				]
			}
		});
	});

	it('admits a normal launch surface after omitting preloaded discovery tools', async () => {
		mocks.resolveFastChatTurnPreparation.mockReturnValueOnce({
			...mocks.resolveFastChatTurnPreparation(),
			tools: [
				'skill_search',
				'domain_search',
				'get_workspace_overview',
				'get_project_overview'
			].map((name) => ({
				type: 'function',
				function: {
					name,
					description: name,
					parameters: { type: 'object', properties: {} }
				}
			}))
		});

		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: {} as never,
			userId: USER_ID,
			command: command() as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		expect(result.args.p_artifact_prepared).toMatchObject({
			toolSurface: {
				version: 1,
				toolNames: ['get_workspace_overview', 'get_project_overview'],
				registryVersion: expect.stringMatching(/^tool-registry\/[0-9a-f]+$/),
				discoveryPolicyVersion: expect.stringMatching(/^tool-discovery-policy\/[0-9a-f]+$/),
				definitions: [
					expect.objectContaining({
						function: expect.objectContaining({ name: 'get_workspace_overview' })
					}),
					expect.objectContaining({
						function: expect.objectContaining({ name: 'get_project_overview' })
					})
				]
			}
		});
	});

	// 2026-09-04: the situation now follows the mount, not the message shape.
	// AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F01 (WP-A1): the delegation block
	// is gone from the situational rules; the rule lives on the delegate_task
	// description. Admission passes no mount-derived delegation flag any more.
	it('derives no review-delegation situation from a mounted delegate_task', async () => {
		mocks.resolveFastChatTurnPreparation.mockReturnValueOnce({
			...mocks.resolveFastChatTurnPreparation(),
			selectedSurfaceProfile: 'project',
			tools: ['get_document_tree', 'delegate_task'].map((name) => ({
				type: 'function',
				function: {
					name,
					description: name,
					parameters: { type: 'object', properties: {} }
				}
			}))
		});
		mocks.loadFastChatPromptContext.mockResolvedValueOnce({
			contextType: 'project',
			entityId: 'd9000000-0000-4000-8000-000000000001',
			projectId: 'd9000000-0000-4000-8000-000000000001',
			data: { source: 'server' }
		});

		await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: {} as never,
			userId: USER_ID,
			command: command({
				context: {
					type: 'project',
					entityId: 'd9000000-0000-4000-8000-000000000001',
					projectId: 'd9000000-0000-4000-8000-000000000001'
				},
				message:
					'Reorient our whole marketing direction and update every relevant document, goal, and task.'
			}) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		const overlayInput = mocks.applyActiveDomainSignalsOverlay.mock.calls[0]?.[1];
		// The message's wording never selects a block (AGENTS.md "Never classify
		// language with regex"); with no pending contract there is no write
		// situation, and a mounted delegate_task never makes one.
		expect(overlayInput?.turnSituation).toMatchObject({
			writeIntent: false,
			workerBound: true
		});
		expect(overlayInput?.turnSituation).not.toHaveProperty('reviewDelegation');
	});

	it('omits retired and impossible write controls from a read-only worker artifact', async () => {
		mocks.resolveFastChatTurnPreparation.mockReturnValueOnce({
			...mocks.resolveFastChatTurnPreparation(),
			selectedSurfaceProfile: 'global',
			tools: [
				'declare_turn_contract',
				'declare_read_only_turn',
				'request_turn_clarification',
				'get_workspace_overview'
			].map((name) => ({
				type: 'function',
				function: {
					name,
					description: name,
					parameters: { type: 'object', properties: {} }
				}
			}))
		});

		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: {} as never,
			userId: USER_ID,
			command: command() as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		expect(result.args.p_artifact_prepared).toMatchObject({
			toolSurface: {
				toolNames: ['request_turn_clarification', 'get_workspace_overview']
			}
		});
		expect(mocks.buildLitePromptEnvelope).toHaveBeenCalledWith(
			expect.objectContaining({
				tools: expect.not.arrayContaining([
					expect.objectContaining({
						function: expect.objectContaining({ name: 'declare_turn_contract' })
					}),
					expect.objectContaining({
						function: expect.objectContaining({ name: 'declare_read_only_turn' })
					})
				])
			})
		);
	});

	it('omits the retired contract controls from a mutation-capable worker artifact', async () => {
		mocks.resolveFastChatTurnPreparation.mockReturnValueOnce({
			...mocks.resolveFastChatTurnPreparation(),
			selectedSurfaceProfile: 'project',
			tools: [
				'declare_turn_contract',
				'declare_read_only_turn',
				'request_turn_clarification',
				'create_onto_task'
			].map((name) => ({
				type: 'function',
				function: {
					name,
					description: name,
					parameters: { type: 'object', properties: {} }
				}
			}))
		});

		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: {} as never,
			userId: USER_ID,
			command: command() as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		expect(result.args.p_artifact_prepared).toMatchObject({
			toolSurface: {
				toolNames: ['request_turn_clarification', 'create_onto_task']
			}
		});
	});

	it.each([
		{
			label: 'an ASCII message over 1,500 characters with whitespace at the former clip edge',
			message: OVER_1_500_MESSAGE,
			minimumCharacters: 1_500,
			tailMarker: OVER_1_500_TAIL,
			multibyte: false
		},
		{
			label: 'a multiline Unicode message over 3,000 characters',
			message: OVER_3_000_UNICODE_MESSAGE,
			minimumCharacters: 3_000,
			tailMarker: OVER_3_000_TAIL,
			multibyte: true
		}
	])('admits $label intact without lexical turn-intent metadata', async (testCase) => {
		const { message, minimumCharacters, tailMarker, multibyte } = testCase;
		expect(message.length).toBeGreaterThan(minimumCharacters);
		expect(message.endsWith(tailMarker)).toBe(true);
		if (minimumCharacters === 1_500) {
			expect(message).toHaveLength(1_501);
			expect(message.slice(0, 1_200)).toMatch(/\s$/);
		}
		if (multibyte) {
			expect(message).toHaveLength(3_001);
			expect(new TextEncoder().encode(message).byteLength).toBeGreaterThan(message.length);
			expect(message).toContain('\n');
		}

		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: {} as never,
			userId: USER_ID,
			command: command({ message }) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		expect(result.args.p_request_message).toBe(message);
		expect(result.args.p_user_message_content).toBe(message);
		expect(result.args.p_artifact_prepared).not.toHaveProperty('turnIntent');
		expect(mocks.buildLitePromptEnvelope).toHaveBeenCalledWith(
			expect.objectContaining({ currentUserMessage: message })
		);
		const expectedHash = await hashCanonicalAdmissionRequestV1({
			version: AGENTIC_CHAT_REQUEST_HASH_VERSION,
			clientTurnId: 'client-turn-1',
			streamRunId: 'stream-run-1',
			context: { type: 'global', entityId: null, projectId: null },
			message,
			attachments: [],
			voiceNoteGroupId: null,
			preparedPromptLineage: { id: null, acceptedSurfaceProfile: null }
		});
		expect(result.args.p_request_hash).toBe(expectedHash);

		const artifact = {
			artifactVersion: AGENTIC_CHAT_INPUT_ARTIFACT_VERSION,
			historySource: result.args.p_history_source,
			history: result.args.p_artifact_history,
			prepared: result.args.p_artifact_prepared,
			createdAt: new Date(NOW).toISOString(),
			retainUntil: new Date(NOW + 7 * 24 * 60 * 60 * 1000).toISOString(),
			contentHash: result.args.p_artifact_content_hash
		} as TurnInputArtifactV1;
		await expect(validateTurnInputArtifactV1(artifact)).resolves.toMatchObject({ ok: true });
	});

	it('keeps a sensed craft candidate out of the worker prompt without a structured launch', async () => {
		const sensing = senseDomains({
			currentUserMessage: 'Write a cold email to a newsletter creator about BuildOS.',
			limit: 3
		});
		expect(sensing?.skill_load_required).toBe(true);
		mocks.resolveFastChatTurnPreparation.mockReturnValue({
			sessionMetadata: { trusted: true },
			pendingTurnContract: null,
			priorDomainIds: [],
			priorOutcomeCardIds: [],
			turnDomainSensing: sensing,
			cacheKey: 'v2|global|none|none|none',
			cachedContext: undefined,
			bypassContextCacheForShiftHint: false,
			selectedSurfaceProfile: 'global',
			tools: []
		});

		await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: {} as never,
			userId: USER_ID,
			command: command({
				message: 'Write a cold email to a newsletter creator about BuildOS.'
			}) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		expect(mocks.applyActiveDomainSignalsOverlay).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				domainSensingResult: null,
				skillGatePreload: null,
				scaffold: expect.objectContaining({ dynamicSkillTools: false })
			})
		);
	});

	// Audit 2026-10-17 Q1: admission no longer picks an operational playbook
	// from the message (the regex lexicon is gone). It ships every playbook the
	// mounted tools can honor as an appended artifact section, and the worker
	// picks one from Jev's structured write commission after the user message
	// (apps/worker/src/workers/agentic-chat/provider/turn-rules.ts).
	it('ships operational playbook candidates off the mounted tools and picks none from the message', async () => {
		mocks.resolveFastChatTurnPreparation.mockReturnValueOnce({
			...mocks.resolveFastChatTurnPreparation(),
			selectedSurfaceProfile: 'project',
			tools: toolDefinitions(PROJECT_SURFACE_TOOL_NAMES)
		});
		mocks.loadFastChatPromptContext.mockResolvedValueOnce({
			contextType: 'project',
			entityId: PROJECT_ID,
			projectId: PROJECT_ID,
			data: { source: 'server' }
		});

		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: {} as never,
			userId: USER_ID,
			command: command({
				context: { type: 'project', entityId: PROJECT_ID, projectId: PROJECT_ID },
				message: 'mark the intro call done'
			}) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		expect(mocks.applyActiveDomainSignalsOverlay).toHaveBeenCalledTimes(1);
		expect(mocks.applyActiveDomainSignalsOverlay).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				skillGatePreload: null,
				// The situation never reads the message, so a fresh write turn has
				// no write situation.
				turnSituation: expect.objectContaining({ writeIntent: false, workerBound: true }),
				turnRulesPlacement: 'after_user_message',
				scaffold: expect.objectContaining({ dynamicSkillTools: false })
			})
		);
		const candidates = playbookCandidates(result);
		expect(candidates.map((section) => section.slots.skillId)).toEqual([
			'task_management',
			'document_workspace'
		]);
		expect(candidates[0]).toMatchObject({
			title: 'Rules for This Turn',
			content: expect.stringMatching(/^Playbook for task writes this turn:\n/),
			slots: {
				entityKind: 'task',
				examples: expect.objectContaining({
					update: expect.stringContaining('- Update an existing task by its exact id'),
					create: expect.stringContaining('- Create a task for a real follow-up')
				})
			}
		});
		expect(candidates[0]!.content).toContain('update_onto_task');
		expect(candidates[0]!.content).not.toContain('skill_load');
		expect(result.args.p_user_message_metadata).not.toHaveProperty('skill_preloaded_id');
		expect(result.args.p_request_payload).toMatchObject({ skillPreload: null });
	});

	it('ships the same candidates whatever the message says', async () => {
		const admit = async (message: string) => {
			mocks.resolveFastChatTurnPreparation.mockReturnValueOnce({
				...mocks.resolveFastChatTurnPreparation(),
				selectedSurfaceProfile: 'project',
				tools: toolDefinitions(PROJECT_SURFACE_TOOL_NAMES)
			});
			mocks.loadFastChatPromptContext.mockResolvedValueOnce({
				contextType: 'project',
				entityId: PROJECT_ID,
				projectId: PROJECT_ID,
				data: { source: 'server' }
			});
			return prepareAgenticChatWorkerAdmission({
				userClient: {} as never,
				serviceClient: {} as never,
				userId: USER_ID,
				command: command({
					context: { type: 'project', entityId: PROJECT_ID, projectId: PROJECT_ID },
					message
				}) as never,
				lease: {
					decisionId: DECISION_ID,
					mode: 'worker_realtime',
					contractVersion: 'agentic_chat_worker_v1'
				},
				dependencies: dependencies()
			});
		};
		const write = playbookCandidates(await admit('mark the intro call done'));
		const read = playbookCandidates(await admit('what tasks are due this week?'));
		expect(read).toEqual(write);
	});

	// "Try in BuildOS": the launch's chosen skill arrives as a structured field
	// on its first turn and is trusted only once it resolves in the registry.
	describe('user-launched skill', () => {
		async function admitProjectTurn(message: string, requestedSkillId: string | null) {
			mocks.resolveFastChatTurnPreparation.mockReturnValueOnce({
				...mocks.resolveFastChatTurnPreparation(),
				selectedSurfaceProfile: 'project',
				tools: toolDefinitions(PROJECT_SURFACE_TOOL_NAMES)
			});
			mocks.loadFastChatPromptContext.mockResolvedValueOnce({
				contextType: 'project',
				entityId: PROJECT_ID,
				projectId: PROJECT_ID,
				data: { source: 'server' }
			});
			return prepareAgenticChatWorkerAdmission({
				userClient: {} as never,
				serviceClient: {} as never,
				userId: USER_ID,
				command: command({
					context: { type: 'project', entityId: PROJECT_ID, projectId: PROJECT_ID },
					message,
					requestedSkillId
				}) as never,
				lease: {
					decisionId: DECISION_ID,
					mode: 'worker_realtime',
					contractVersion: 'agentic_chat_worker_v1'
				},
				dependencies: dependencies()
			});
		}

		it('preloads a registered skill on a read turn and records it as user_launch', async () => {
			const result = await admitProjectTurn(
				'Help me shape outreach to newsletter creators.',
				'cold_email_engagement_first_outreach'
			);

			expect(mocks.applyActiveDomainSignalsOverlay).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({
					skillGatePreload: expect.objectContaining({
						skillId: 'cold_email_engagement_first_outreach',
						source: 'user_launch',
						reason: 'user_launch'
					})
				})
			);
			expect(result.args.p_user_message_metadata).toMatchObject({
				skill_preloaded_id: 'cold_email_engagement_first_outreach',
				skill_preload_source: 'user_launch'
			});
			expect(result.args.p_request_payload).toMatchObject({
				requestedSkillId: 'cold_email_engagement_first_outreach',
				skillPreload: {
					skillId: 'cold_email_engagement_first_outreach',
					source: 'user_launch'
				}
			});
		});

		it('leads with the launched skill and leaves the write playbook to the worker', async () => {
			const result = await admitProjectTurn(
				'add a task to draft the cold email sequence for the newsletter creators',
				'cold_email_engagement_first_outreach'
			);

			const overlay = mocks.applyActiveDomainSignalsOverlay.mock.calls[0]?.[1];
			expect(overlay?.skillGatePreload?.promptContent).toMatch(
				/^Playbook the user chose for this chat \(/
			);
			expect(overlay?.skillGatePreload?.promptContent).not.toContain(
				'Playbook for task writes this turn:'
			);
			expect(playbookCandidates(result).map((section) => section.slots.skillId)).toEqual([
				'task_management',
				'document_workspace'
			]);
			expect(result.args.p_request_payload).toMatchObject({
				skillPreload: {
					skillId: 'cold_email_engagement_first_outreach',
					source: 'user_launch'
				}
			});
		});

		it('never ships the launched skill as a candidate too', async () => {
			const result = await admitProjectTurn('mark the intro call done', 'task_management');
			expect(result.args.p_user_message_metadata).toMatchObject({
				skill_preloaded_id: 'task_management',
				skill_preload_source: 'user_launch'
			});
			expect(playbookCandidates(result).map((section) => section.slots.skillId)).toEqual([
				'document_workspace'
			]);
		});

		it('ignores an unregistered id and routes the turn as usual', async () => {
			const result = await admitProjectTurn('mark the intro call done', 'not_a_real_skill');

			expect(result.args.p_user_message_metadata).not.toHaveProperty('skill_preloaded_id');
			expect(result.args.p_request_payload).toMatchObject({
				requestedSkillId: 'not_a_real_skill',
				skillPreload: null
			});
			expect(playbookCandidates(result).map((section) => section.slots.skillId)).toEqual([
				'task_management',
				'document_workspace'
			]);
		});

		it('stores the launched skill on the session it creates', async () => {
			const result = await admitProjectTurn(
				'Help me shape outreach to newsletter creators.',
				'cold_email_engagement_first_outreach'
			);
			expect(result.args.p_session_agent_metadata).toMatchObject({
				launch_skill_id: 'cold_email_engagement_first_outreach'
			});
		});

		async function admitFollowUp(
			sessionMetadata: Record<string, unknown>,
			priorMetadata: unknown
		) {
			const serviceClient = serviceClientWithTables({
				chat_sessions: [
					{
						id: SESSION_ID,
						user_id: USER_ID,
						context_type: 'project',
						entity_id: PROJECT_ID,
						summary: null,
						agent_metadata: sessionMetadata
					}
				],
				chat_messages: [
					{
						id: 'e2000000-0000-4000-8000-000000000001',
						session_id: SESSION_ID,
						user_id: USER_ID,
						role: 'user',
						content: 'Help me shape outreach to newsletter creators.',
						metadata: priorMetadata,
						created_at: '2026-08-03T10:00:00.000Z'
					}
				],
				chat_message_attachments: [],
				chat_tool_executions: []
			});
			mocks.resolveFastChatTurnPreparation.mockReturnValueOnce({
				...mocks.resolveFastChatTurnPreparation(),
				selectedSurfaceProfile: 'project',
				tools: toolDefinitions(PROJECT_SURFACE_TOOL_NAMES)
			});
			mocks.loadFastChatPromptContext.mockResolvedValueOnce({
				contextType: 'project',
				entityId: PROJECT_ID,
				projectId: PROJECT_ID,
				data: { source: 'server' }
			});
			return prepareAgenticChatWorkerAdmission({
				userClient: {} as never,
				serviceClient: serviceClient as never,
				userId: USER_ID,
				command: command({
					sessionId: SESSION_ID,
					context: { type: 'project', entityId: PROJECT_ID, projectId: PROJECT_ID },
					message: 'They are mostly B2B SaaS writers with 5-20k subscribers.',
					requestedSkillId: null
				}) as never,
				lease: {
					decisionId: DECISION_ID,
					mode: 'worker_realtime',
					contractVersion: 'agentic_chat_worker_v1'
				},
				dependencies: dependencies()
			});
		}

		it('keeps the launched skill on later turns of that chat (session metadata)', async () => {
			const result = await admitFollowUp(
				{ launch_skill_id: 'cold_email_engagement_first_outreach' },
				null
			);
			expect(result.args.p_user_message_metadata).toMatchObject({
				skill_preloaded_id: 'cold_email_engagement_first_outreach',
				skill_preload_source: 'user_launch'
			});
			// An existing session is never re-written by admission.
			expect(result.args.p_session_agent_metadata).toEqual({});
		});

		it('keeps the launched skill on later turns of that chat (history window)', async () => {
			const result = await admitFollowUp(
				{},
				{
					skill_preloaded_id: 'cold_email_engagement_first_outreach',
					skill_preload_source: 'user_launch'
				}
			);
			expect(result.args.p_user_message_metadata).toMatchObject({
				skill_preloaded_id: 'cold_email_engagement_first_outreach',
				skill_preload_source: 'user_launch'
			});
		});

		it('does not treat a one-shot craft preload in history as a launch', async () => {
			const result = await admitFollowUp(
				{},
				{
					skill_preloaded_id: 'cold_email_engagement_first_outreach',
					skill_preload_source: 'domain_sensing'
				}
			);
			expect(result.args.p_user_message_metadata).not.toMatchObject({
				skill_preload_source: 'user_launch'
			});
		});

		it('keeps the launch on the next project turn without another request id', async () => {
			const result = await admitFollowUp(
				{ launch_skill_id: 'story_driven_content_craft' },
				null
			);
			expect(result.args.p_request_payload).toMatchObject({
				skillPreload: { skillId: 'story_driven_content_craft', source: 'user_launch' }
			});
		});

		it('preloads nothing extra when no skill was requested', async () => {
			const result = await admitProjectTurn(
				'Help me shape outreach to newsletter creators.',
				null
			);
			expect(result.args.p_user_message_metadata).not.toMatchObject({
				skill_preload_source: 'user_launch'
			});
			expect(result.args.p_request_payload).toMatchObject({ requestedSkillId: null });
		});
	});

	it('keeps a status question free of a preload and of the write rules', async () => {
		mocks.resolveFastChatTurnPreparation.mockReturnValueOnce({
			...mocks.resolveFastChatTurnPreparation(),
			selectedSurfaceProfile: 'project',
			tools: toolDefinitions(PROJECT_SURFACE_TOOL_NAMES)
		});
		mocks.loadFastChatPromptContext.mockResolvedValueOnce({
			contextType: 'project',
			entityId: PROJECT_ID,
			projectId: PROJECT_ID,
			data: { source: 'server' }
		});

		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: {} as never,
			userId: USER_ID,
			command: command({
				context: { type: 'project', entityId: PROJECT_ID, projectId: PROJECT_ID },
				message: 'what tasks are due this week?'
			}) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		expect(mocks.applyActiveDomainSignalsOverlay).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				skillGatePreload: null,
				domainSensingResult: null,
				turnSituation: expect.objectContaining({ writeIntent: false })
			})
		);
		expect(result.args.p_user_message_metadata).not.toHaveProperty('skill_preloaded_id');
		expect(result.args.p_request_payload).toMatchObject({ skillPreload: null });
	});

	it('applies the skill preload and situational overlay on a prepared-prompt hit', async () => {
		// The launched skill keeps a preload on this prepared hit; operational
		// playbooks ride after it as candidates (audit 2026-10-17 Q1).
		const preparedId = 'd8000000-0000-4000-8000-000000000001';
		const serviceClient = serviceClientWithTables({
			chat_sessions: [
				{
					id: SESSION_ID,
					user_id: USER_ID,
					context_type: 'project',
					entity_id: PROJECT_ID,
					summary: null,
					agent_metadata: {}
				}
			],
			chat_messages: [],
			chat_message_attachments: [],
			chat_tool_executions: []
		});
		mocks.resolveFastChatTurnPreparation.mockReturnValueOnce({
			...mocks.resolveFastChatTurnPreparation(),
			cacheKey: `v2|project|${PROJECT_ID}|none|none`,
			selectedSurfaceProfile: 'project',
			tools: toolDefinitions(PROJECT_SURFACE_TOOL_NAMES)
		});
		mocks.inspectPreparedPromptAdmissionLineage.mockResolvedValue({
			id: preparedId,
			acceptedSurfaceProfile: 'worker_realtime:project'
		});
		mocks.inspectPreparedPromptForWorkerAdmission.mockResolvedValue({
			hit: true,
			ageSeconds: 3,
			history: {
				ok: true,
				history: [{ role: 'assistant', content: 'Earlier answer' }],
				state: {
					strategy: 'raw_history',
					compressed: false,
					rawHistoryCount: 1,
					historyForModelCount: 1
				}
			},
			row: {
				id: preparedId,
				context_payload: { contextType: 'project', data: { source: 'prepared' } },
				context_payload_sha256: 'a'.repeat(64),
				conversation_summary: null,
				history_for_model: [{ role: 'assistant', content: 'Earlier answer' }],
				history_compressed: false,
				history_strategy: 'raw_history',
				raw_history_count: 1,
				history_for_model_count: 1
			},
			surface: {
				system_prompt: 'Prepared system prompt',
				system_prompt_sha256: 'c'.repeat(64),
				sections: [{ id: 'prepared', content_sha256: 'b'.repeat(64) }]
			},
			surfaceKey: 'worker_realtime:project'
		});
		mocks.applyActiveDomainSignalsOverlay.mockImplementationOnce((envelope, input) => ({
			...envelope,
			systemPrompt: 'rendered-only-from-overlay-sections',
			sections: [
				...envelope.sections,
				{
					id: 'active_domain_signals',
					title: 'Active Domain Signals',
					kind: 'dynamic',
					source: 'lite.domain_sensing',
					content: `Preloaded skill: ${input.skillGatePreload?.skillId ?? 'none'}`,
					chars: 1,
					estimatedTokens: 1
				}
			]
		}));

		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: serviceClient as never,
			userId: USER_ID,
			command: command({
				sessionId: SESSION_ID,
				preparedPromptKey: 'pp_v1.server-trusted-key',
				context: { type: 'project', entityId: PROJECT_ID, projectId: PROJECT_ID },
				message: 'mark the intro call done',
				requestedSkillId: 'task_management'
			}) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		expect(result.preparedPromptUsed).toBe(true);
		expect(mocks.buildLitePromptEnvelope).not.toHaveBeenCalled();
		expect(mocks.loadFastChatPromptContext).not.toHaveBeenCalled();
		// The overlay sees the byte-bound prompt with no sections to re-render...
		expect(mocks.applyActiveDomainSignalsOverlay).toHaveBeenCalledWith(
			expect.objectContaining({ systemPrompt: 'Prepared system prompt', sections: [] }),
			expect.objectContaining({
				skillGatePreload: expect.objectContaining({
					skillId: 'task_management',
					source: 'user_launch'
				}),
				turnSituation: expect.objectContaining({ writeIntent: false, workerBound: true })
			})
		);
		// ...and its sections, then the playbook candidates, are appended after
		// the prewarmed bytes.
		expect(result.args.p_artifact_prepared).toMatchObject({
			sourcePreparedPromptId: preparedId,
			sourcePreparedSurface: {
				systemPromptSha256: 'c'.repeat(64),
				promptSections: [{ id: 'prepared', content_sha256: 'b'.repeat(64) }]
			},
			systemPrompt:
				'Prepared system prompt\n\n## Active Domain Signals\n\nPreloaded skill: task_management',
			promptSections: [
				{ id: 'prepared', content_sha256: 'b'.repeat(64) },
				expect.objectContaining({ id: 'active_domain_signals' }),
				expect.objectContaining({
					id: 'operational_playbook_candidate',
					slots: expect.objectContaining({ skillId: 'document_workspace' })
				})
			]
		});
		expect(result.args.p_user_message_metadata).toMatchObject({
			skill_preloaded_id: 'task_management'
		});
	});

	// Audit 2026-10-17 Q1: on the worker lane the turn rules are a marked
	// section the worker appends after the user message, so a prepared hit keeps
	// the prewarmed prompt byte-for-byte (the copy fence accepts an identical
	// prompt plus appended sections) and every turn of a session shares it.
	it('reuses the prepared prompt byte-for-byte when the turn rules ride after the user message', async () => {
		const preparedId = 'd8000000-0000-4000-8000-000000000001';
		const serviceClient = serviceClientWithTables({
			chat_sessions: [
				{
					id: SESSION_ID,
					user_id: USER_ID,
					context_type: 'project',
					entity_id: PROJECT_ID,
					summary: null,
					agent_metadata: {}
				}
			],
			chat_messages: [
				{
					id: 'e2000000-0000-4000-8000-000000000001',
					session_id: SESSION_ID,
					user_id: USER_ID,
					role: 'assistant',
					created_at: '2026-08-03T10:01:00.000Z',
					metadata: {
						recent_subprojects: {
							parent_id: PROJECT_ID,
							ids: ['c9000000-0000-4000-8000-000000000001']
						},
						project_follow_up: {
							projectId: PROJECT_ID,
							questions: [{ topic: 'audience', question: 'Who are the readers?' }],
							settledTopics: []
						}
					}
				}
			],
			chat_message_attachments: [],
			chat_tool_executions: []
		});
		mocks.resolveFastChatTurnPreparation.mockReturnValueOnce({
			...mocks.resolveFastChatTurnPreparation(),
			cacheKey: `v2|project|${PROJECT_ID}|none|none`,
			selectedSurfaceProfile: 'project',
			tools: toolDefinitions(PROJECT_SURFACE_TOOL_NAMES)
		});
		mocks.inspectPreparedPromptAdmissionLineage.mockResolvedValue({
			id: preparedId,
			acceptedSurfaceProfile: 'worker_realtime:project'
		});
		mocks.inspectPreparedPromptForWorkerAdmission.mockResolvedValue({
			hit: true,
			ageSeconds: 3,
			history: {
				ok: true,
				history: [{ role: 'assistant', content: 'Earlier answer' }],
				state: {
					strategy: 'raw_history',
					compressed: false,
					rawHistoryCount: 1,
					historyForModelCount: 1
				}
			},
			row: {
				id: preparedId,
				context_payload: { contextType: 'project', data: { source: 'prepared' } },
				context_payload_sha256: 'a'.repeat(64),
				conversation_summary: null,
				history_for_model: [{ role: 'assistant', content: 'Earlier answer' }],
				history_compressed: false,
				history_strategy: 'raw_history',
				raw_history_count: 1,
				history_for_model_count: 1
			},
			surface: {
				system_prompt: 'Prepared system prompt',
				system_prompt_sha256: 'c'.repeat(64),
				sections: [{ id: 'prepared', content_sha256: 'b'.repeat(64) }]
			},
			surfaceKey: 'worker_realtime:project'
		});
		mocks.applyActiveDomainSignalsOverlay.mockImplementationOnce((envelope, input) => ({
			...envelope,
			systemPrompt: 'rendered-only-from-overlay-sections',
			sections: [
				...envelope.sections,
				{
					id: 'situational_rules',
					title: 'Rules for This Turn',
					kind: 'dynamic',
					source: 'lite.situational_rules',
					content: `Preloaded skill: ${input.skillGatePreload?.skillId ?? 'none'}`,
					slots: { placement: input.turnRulesPlacement },
					chars: 1,
					estimatedTokens: 1
				}
			]
		}));

		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: serviceClient as never,
			userId: USER_ID,
			command: command({
				sessionId: SESSION_ID,
				preparedPromptKey: 'pp_v1.server-trusted-key',
				context: { type: 'project', entityId: PROJECT_ID, projectId: PROJECT_ID },
				message: 'mark the intro call done',
				requestedSkillId: 'task_management'
			}) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		expect(result.preparedPromptUsed).toBe(true);
		expect(mocks.buildLitePromptEnvelope).not.toHaveBeenCalled();
		expect(mocks.loadFastChatPromptContext).not.toHaveBeenCalled();
		// The overlay sees the byte-bound prompt with no sections to re-render...
		expect(mocks.applyActiveDomainSignalsOverlay).toHaveBeenCalledWith(
			expect.objectContaining({ systemPrompt: 'Prepared system prompt', sections: [] }),
			expect.objectContaining({
				skillGatePreload: expect.objectContaining({
					skillId: 'task_management',
					source: 'user_launch'
				}),
				turnSituation: expect.objectContaining({ writeIntent: false, workerBound: true })
			})
		);
		expect(mocks.applyActiveDomainSignalsOverlay.mock.calls[0]?.[1]).toMatchObject({
			turnRulesPlacement: 'after_user_message'
		});
		// The prompt is the prewarmed bytes; the rules and candidates are appended
		// sections only.
		expect(result.args.p_artifact_prepared).toMatchObject({
			sourcePreparedPromptId: preparedId,
			sourcePreparedSurface: {
				systemPromptSha256: 'c'.repeat(64),
				promptSections: [{ id: 'prepared', content_sha256: 'b'.repeat(64) }]
			},
			systemPrompt: 'Prepared system prompt',
			promptSections: [
				{ id: 'prepared', content_sha256: 'b'.repeat(64) },
				expect.objectContaining({
					id: 'situational_rules',
					content: 'Preloaded skill: task_management',
					slots: { placement: 'after_user_message' }
				}),
				expect.objectContaining({
					id: 'operational_playbook_candidate',
					slots: expect.objectContaining({ skillId: 'document_workspace' })
				}),
				expect.objectContaining({
					id: 'recent_subprojects',
					parent_id: PROJECT_ID,
					ids: ['c9000000-0000-4000-8000-000000000001']
				}),
				expect.objectContaining({
					id: 'project_follow_up',
					state: expect.objectContaining({ projectId: PROJECT_ID })
				})
			]
		});
		expect(result.args.p_user_message_metadata).toMatchObject({
			skill_preloaded_id: 'task_management'
		});
	});

	// AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F69: earlier prompts are not in the
	// history, so turn 2 of a task-editing session gets the task playbook
	// candidate again — and no ledger message naming skill_load, a tool the
	// worker cannot call. A historical operational_intent preload in the
	// window (before 2026-10-17) changes nothing.
	it('ships the operational playbook candidates again on the next turn and carries no loaded-skills ledger', async () => {
		const userMessageId = 'e1000000-0000-4000-8000-000000000001';
		const assistantMessageId = 'e2000000-0000-4000-8000-000000000001';
		const serviceClient = serviceClientWithTables({
			chat_sessions: [
				{
					id: SESSION_ID,
					user_id: USER_ID,
					context_type: 'project',
					entity_id: PROJECT_ID,
					summary: null,
					agent_metadata: {}
				}
			],
			chat_messages: [
				{
					id: userMessageId,
					session_id: SESSION_ID,
					user_id: USER_ID,
					role: 'user',
					content: 'mark the intro call done',
					metadata: {
						skill_preloaded_id: 'task_management',
						skill_preload_source: 'operational_intent'
					},
					created_at: '2026-08-03T10:00:00.000Z'
				},
				{
					id: assistantMessageId,
					session_id: SESSION_ID,
					user_id: USER_ID,
					role: 'assistant',
					content: 'Done — marked it complete.',
					metadata: null,
					created_at: '2026-08-03T10:01:00.000Z'
				}
			],
			chat_message_attachments: [],
			chat_tool_executions: []
		});
		mocks.resolveFastChatTurnPreparation.mockReturnValueOnce({
			...mocks.resolveFastChatTurnPreparation(),
			selectedSurfaceProfile: 'project',
			tools: toolDefinitions(PROJECT_SURFACE_TOOL_NAMES)
		});
		mocks.loadFastChatPromptContext.mockResolvedValueOnce({
			contextType: 'project',
			entityId: PROJECT_ID,
			projectId: PROJECT_ID,
			data: { source: 'server' }
		});

		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: serviceClient as never,
			userId: USER_ID,
			command: command({
				sessionId: SESSION_ID,
				context: { type: 'project', entityId: PROJECT_ID, projectId: PROJECT_ID },
				message: 'now mark the design review done too'
			}) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		const history = result.args.p_artifact_history as TurnInputArtifactV1['history'];
		expect(
			history.some(
				(message: { role: string; content: string }) =>
					message.role === 'system' &&
					message.content.startsWith('Previously loaded skills in this session:')
			)
		).toBe(false);
		expect(
			history.some((message: { content: string }) => message.content.includes('skill_load'))
		).toBe(false);
		expect(mocks.applyActiveDomainSignalsOverlay).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ skillGatePreload: null })
		);
		const [taskCandidate] = playbookCandidates(result);
		expect(taskCandidate).toMatchObject({
			content: expect.stringMatching(/^Playbook for task writes this turn:\n/),
			slots: expect.objectContaining({ skillId: 'task_management' })
		});
		expect(result.args.p_user_message_metadata).not.toHaveProperty('skill_preloaded_id');
		expect(result.args.p_request_payload).toMatchObject({ skillPreload: null });
	});

	it('still dedupes a one-shot craft preload against the skills the window already showed', async () => {
		const sensing = senseDomains({
			currentUserMessage: 'audit this project for blockers and stale work',
			limit: 3
		});
		expect(sensing?.skill_load_required).toBe(true);
		const priorPreload = (skillId: string | null) =>
			serviceClientWithTables({
				chat_sessions: [
					{
						id: SESSION_ID,
						user_id: USER_ID,
						context_type: 'project',
						entity_id: PROJECT_ID,
						summary: null,
						agent_metadata: {}
					}
				],
				chat_messages: [
					{
						id: 'e1000000-0000-4000-8000-000000000001',
						session_id: SESSION_ID,
						user_id: USER_ID,
						role: 'user',
						content: 'audit this project for blockers and stale work',
						metadata: skillId
							? {
									skill_preloaded_id: skillId,
									skill_preload_source: 'domain_sensing'
								}
							: null,
						created_at: '2026-08-03T10:00:00.000Z'
					}
				],
				chat_message_attachments: [],
				chat_tool_executions: []
			});
		const admit = async (serviceClient: ReturnType<typeof serviceClientWithTables>) => {
			mocks.resolveFastChatTurnPreparation.mockReturnValueOnce({
				...mocks.resolveFastChatTurnPreparation(),
				turnDomainSensing: sensing,
				selectedSurfaceProfile: 'project',
				tools: toolDefinitions(PROJECT_SURFACE_TOOL_NAMES)
			});
			mocks.loadFastChatPromptContext.mockResolvedValueOnce({
				contextType: 'project',
				entityId: PROJECT_ID,
				projectId: PROJECT_ID,
				data: { source: 'server' }
			});
			return prepareAgenticChatWorkerAdmission({
				userClient: {} as never,
				serviceClient: serviceClient as never,
				userId: USER_ID,
				command: command({
					sessionId: SESSION_ID,
					context: { type: 'project', entityId: PROJECT_ID, projectId: PROJECT_ID },
					message: 'audit this project for blockers and stale work'
				}) as never,
				lease: {
					decisionId: DECISION_ID,
					mode: 'worker_realtime',
					contractVersion: 'agentic_chat_worker_v1'
				},
				dependencies: dependencies()
			});
		};

		const fresh = await admit(priorPreload(null));
		expect(fresh.args.p_user_message_metadata).toMatchObject({
			skill_preloaded_id: 'project_audit'
		});

		const repeated = await admit(priorPreload('project_audit'));
		expect(repeated.args.p_user_message_metadata).not.toHaveProperty('skill_preloaded_id');
		expect(repeated.args.p_request_payload).toMatchObject({ skillPreload: null });
	});

	// Finding 13: the AI-inbox proposal brief rendered only on the legacy path.
	it('appends the proposal brief after the pending contract on the worker branch', async () => {
		const serviceClient = serviceClientWithTables({
			chat_sessions: [
				{
					id: SESSION_ID,
					user_id: USER_ID,
					context_type: 'global',
					entity_id: null,
					summary: null,
					agent_metadata: {
						source: 'ai_inbox',
						inbox_item_id: 'inbox-1',
						project_id: PROJECT_ID,
						project_name: 'Launch',
						proposal_context: {
							llm_text: 'Move the launch checklist under the Q4 plan.'
						}
					}
				}
			],
			chat_messages: [],
			chat_message_attachments: [],
			chat_tool_executions: []
		});
		mocks.buildPendingTurnContractSystemMessage.mockReturnValue(
			'Pending contract system message'
		);

		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: serviceClient as never,
			userId: USER_ID,
			command: command({
				sessionId: SESSION_ID,
				message: 'what are we trying to do here?'
			}) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		const history = result.args.p_artifact_history as Array<{ role: string; content: string }>;
		expect(history.slice(-2)).toEqual([
			expect.objectContaining({ role: 'system', content: 'Pending contract system message' }),
			expect.objectContaining({
				role: 'system',
				content: expect.stringContaining('## Proposal Focus')
			})
		]);
		expect(history.at(-1)?.content).toContain('Move the launch checklist under the Q4 plan.');
		expect(history.at(-1)?.content).toContain('Inbox item id: inbox-1');
	});

	it('uses a byte-bound worker prepared-prompt surface without rebuilding context or system prompt', async () => {
		const preparedId = 'd8000000-0000-4000-8000-000000000001';
		const serviceClient = serviceClientWithTables({
			chat_sessions: [
				{
					id: SESSION_ID,
					user_id: USER_ID,
					context_type: 'global',
					entity_id: null,
					summary: 'Trusted conversation summary',
					agent_metadata: {
						trusted: true,
						fastchat_context_cache: { data: 'legacy context' }
					}
				}
			],
			chat_messages: [],
			chat_message_attachments: [],
			chat_tool_executions: []
		});
		mocks.inspectPreparedPromptAdmissionLineage.mockResolvedValue({
			id: preparedId,
			acceptedSurfaceProfile: 'worker_realtime:global'
		});
		mocks.inspectPreparedPromptForWorkerAdmission.mockResolvedValue({
			hit: true,
			ageSeconds: 3,
			history: {
				ok: true,
				history: [{ role: 'assistant', content: 'Earlier answer' }],
				state: {
					strategy: 'raw_history',
					compressed: false,
					rawHistoryCount: 1,
					historyForModelCount: 1
				}
			},
			row: {
				id: preparedId,
				context_payload: { contextType: 'global', data: { source: 'prepared' } },
				context_payload_sha256: 'a'.repeat(64),
				conversation_summary: 'Trusted conversation summary',
				history_for_model: [{ role: 'assistant', content: 'Earlier answer' }],
				history_compressed: false,
				history_strategy: 'raw_history',
				raw_history_count: 1,
				history_for_model_count: 1
			},
			surface: {
				system_prompt: 'Prepared system prompt',
				system_prompt_sha256: 'c'.repeat(64),
				sections: [{ id: 'prepared', content_sha256: 'b'.repeat(64) }]
			},
			surfaceKey: 'worker_realtime:global'
		});
		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: serviceClient as never,
			userId: USER_ID,
			command: command({
				sessionId: SESSION_ID,
				preparedPromptKey: 'pp_v1.server-trusted-key'
			}) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		expect(result.preparedPromptUsed).toBe(true);
		expect(result.args).toMatchObject({
			p_session_id: SESSION_ID,
			p_history_source: 'prepared_prompt',
			p_prepared_prompt_id: preparedId,
			p_prepared_context_payload_sha256: 'a'.repeat(64),
			p_prepared_surface_profile: 'worker_realtime:global'
		});
		expect(result.args.p_artifact_history).toEqual([
			expect.objectContaining({ role: 'assistant', content: 'Earlier answer' })
		]);
		expect(result.args.p_artifact_prepared).toMatchObject({
			sourcePreparedPromptId: preparedId,
			systemPrompt: 'Prepared system prompt',
			surfaceProfile: 'worker_realtime:global',
			historyState: {
				strategy: 'raw_history',
				compressed: false,
				rawHistoryCount: 1,
				historyForModelCount: 1
			},
			sessionSnapshot: {
				context_type: 'global',
				entity_id: null,
				agent_metadata: {}
			},
			contextUsageSnapshot: {
				estimatedTokens: expect.any(Number),
				tokensRemaining: expect.any(Number),
				status: 'ok'
			}
		});
		expect(mocks.buildLitePromptEnvelope).not.toHaveBeenCalled();
		expect(mocks.loadFastChatPromptContext).not.toHaveBeenCalled();
		expect(JSON.stringify(result.args.p_artifact_prepared)).not.toContain(
			'fastchat_context_cache'
		);
		expect(mocks.inspectPreparedPromptAdmissionLineage).toHaveBeenCalledWith(
			expect.objectContaining({ surfaceProfile: 'worker_realtime:global' })
		);
		expect(mocks.inspectPreparedPromptForWorkerAdmission).toHaveBeenCalledWith(
			expect.objectContaining({
				surfaceProfile: 'worker_realtime:global',
				scaffold: expect.objectContaining({ dynamicSkillTools: false })
			})
		);
		const expectedHash = await hashCanonicalAdmissionRequestV1({
			version: AGENTIC_CHAT_REQUEST_HASH_VERSION,
			clientTurnId: 'client-turn-1',
			streamRunId: 'stream-run-1',
			context: { type: 'global', entityId: null, projectId: null },
			message: 'Ship the next slice',
			attachments: [],
			voiceNoteGroupId: null,
			preparedPromptLineage: {
				id: preparedId,
				acceptedSurfaceProfile: 'worker_realtime:global'
			}
		});
		expect(result.args.p_request_hash).toBe(expectedHash);
	});

	it.each([
		['contract', 'raw_history'],
		['proposal', 'raw_history'],
		['contract', 'continuity_only'],
		['proposal', 'continuity_only']
	])(
		'downgrades prepared history after appending %s session state to %s',
		async (kind, strategy) => {
			if (kind === 'contract') {
				const pendingTurnContract: FastChatPendingTurnContract = {
					version: 1,
					contextType: 'global',
					projectId: null,
					originatingTurnRunId: IDS[0]!,
					createdAt: new Date(NOW).toISOString(),
					finishedReason: 'mutation_unfulfilled',
					contract: {
						version: 1,
						source: 'declared',
						outcomes: [
							{
								id: 'update-task',
								action: 'update',
								entityKind: 'task',
								targetIds: [IDS[1]!],
								requiredFields: ['due_at'],
								minimumSuccessfulEffects: 1
							}
						]
					}
				};
				mocks.resolveFastChatTurnPreparation.mockReturnValue({
					...mocks.resolveFastChatTurnPreparation.getMockImplementation()!(),
					pendingTurnContract
				});
				mocks.buildPendingTurnContractSystemMessage.mockImplementation(
					renderPendingContract
				);
			}
			const preparedId = 'd8000000-0000-4000-8000-000000000001';
			const serviceClient = serviceClientWithTables({
				chat_sessions: [
					{
						id: SESSION_ID,
						user_id: USER_ID,
						context_type: 'global',
						entity_id: null,
						summary: 'Trusted conversation summary',
						agent_metadata:
							kind === 'proposal'
								? {
										source: 'ai_inbox',
										inbox_item_id: 'inbox-1',
										proposal_context: { llm_text: 'Review this proposal' }
									}
								: { trusted: true }
					}
				],
				chat_messages: [],
				chat_message_attachments: [],
				chat_tool_executions: []
			});
			mocks.inspectPreparedPromptAdmissionLineage.mockResolvedValue({
				id: preparedId,
				acceptedSurfaceProfile: 'worker_realtime:global'
			});
			mocks.inspectPreparedPromptForWorkerAdmission.mockResolvedValue({
				hit: true,
				ageSeconds: 3,
				history: {
					ok: true,
					history: [{ role: 'assistant', content: 'Earlier answer' }],
					state: {
						strategy,
						compressed: false,
						rawHistoryCount: strategy === 'continuity_only' ? 0 : 1,
						historyForModelCount: 1
					}
				},
				row: {
					id: preparedId,
					context_payload: { contextType: 'global', data: { source: 'prepared' } },
					context_payload_sha256: 'a'.repeat(64),
					conversation_summary: 'Trusted conversation summary',
					history_for_model: [{ role: 'assistant', content: 'Earlier answer' }],
					history_compressed: false,
					history_strategy: strategy,
					raw_history_count: strategy === 'continuity_only' ? 0 : 1,
					history_for_model_count: 1
				},
				surface: {
					system_prompt: 'Prepared system prompt',
					system_prompt_sha256: 'c'.repeat(64),
					sections: [{ id: 'prepared', content_sha256: 'b'.repeat(64) }]
				},
				surfaceKey: 'worker_realtime:global'
			});
			const result = await prepareAgenticChatWorkerAdmission({
				userClient: {} as never,
				serviceClient: serviceClient as never,
				userId: USER_ID,
				command: command({
					sessionId: SESSION_ID,
					preparedPromptKey: 'pp_v1.server-trusted-key'
				}) as never,
				lease: {
					decisionId: DECISION_ID,
					mode: 'worker_realtime',
					contractVersion: 'agentic_chat_worker_v1'
				},
				dependencies: dependencies()
			});

			expect(result.preparedPromptUsed).toBe(false);
			expect(result.args).toMatchObject({
				p_history_source: 'admission_window',
				p_prepared_prompt_id: null,
				p_prepared_context_payload_sha256: null,
				p_prepared_surface_profile: null
			});
			expect(result.args.p_artifact_history).toHaveLength(2);
			if (kind === 'contract') {
				expect(mocks.buildPendingTurnContractSystemMessage).toHaveBeenCalledWith(
					expect.objectContaining({ finishedReason: 'mutation_unfulfilled' })
				);
				expect(JSON.stringify(result.args.p_artifact_history)).toContain(
					'propose concrete mutation tool calls'
				);
				expect(JSON.stringify(result.args.p_artifact_history)).not.toContain('Re-declare');
			}
			expect(result.args.p_artifact_prepared).toMatchObject({
				sourcePreparedPromptId: null,
				systemPrompt: 'Prepared system prompt',
				historyState: {
					strategy: 'raw_history',
					rawHistoryCount: strategy === 'continuity_only' ? 0 : 1,
					historyForModelCount: 2
				}
			});
			expect(result.args.p_artifact_prepared).not.toHaveProperty('sourcePreparedSurface');
			expect(mocks.loadFastChatPromptContext).not.toHaveBeenCalled();
		}
	);

	it('uses one prepared-admission receipt without repeating access, session, checkpoint, or prepared reads', async () => {
		const preparedId = 'd8000000-0000-4000-8000-000000000001';
		const projectId = 'd9000000-0000-4000-8000-000000000001';
		const session = {
			id: SESSION_ID,
			user_id: USER_ID,
			context_type: 'project',
			entity_id: projectId,
			summary: 'Prepared project summary',
			agent_metadata: { trusted: true }
		};
		const preparedRow = {
			id: preparedId,
			user_id: USER_ID,
			session_id: SESSION_ID,
			context_type: 'project',
			entity_id: projectId,
			project_id: projectId,
			cache_key: `v2|project|${projectId}|project-wide|${projectId}`,
			context_payload: { contextType: 'project', data: { source: 'prepared-lease' } },
			context_payload_sha256: 'a'.repeat(64),
			conversation_summary: 'Prepared project summary',
			history_for_model: [{ role: 'assistant', content: 'Earlier project answer' }],
			history_compressed: false,
			history_strategy: 'raw_history',
			raw_history_count: 1,
			history_for_model_count: 1,
			prepared_surfaces: {
				'worker_realtime:project': {
					surface_profile: 'worker_realtime:project',
					system_prompt: 'Prepared project system prompt'
				}
			}
		};
		mocks.resolveFastChatTurnPreparation.mockReturnValue({
			sessionMetadata: { trusted: true },
			pendingTurnContract: null,
			priorDomainIds: [],
			priorOutcomeCardIds: [],
			turnDomainSensing: null,
			cacheKey: preparedRow.cache_key,
			cachedContext: undefined,
			bypassContextCacheForShiftHint: false,
			selectedSurfaceProfile: 'project',
			tools: []
		});
		mocks.inspectPreparedAdmissionLease.mockResolvedValue({
			hit: true,
			row: preparedRow,
			session,
			validatedAt: new Date(NOW).toISOString()
		});
		mocks.inspectPreparedAdmissionLeaseContent.mockReturnValue({
			hit: true,
			ageSeconds: 2,
			history: {
				ok: true,
				history: [{ role: 'assistant', content: 'Earlier project answer' }],
				state: {
					strategy: 'raw_history',
					compressed: false,
					rawHistoryCount: 1,
					historyForModelCount: 1
				}
			},
			row: preparedRow,
			surface: {
				system_prompt: 'Prepared project system prompt',
				system_prompt_sha256: 'c'.repeat(64),
				sections: [{ id: 'prepared', content_sha256: 'b'.repeat(64) }]
			},
			surfaceKey: 'worker_realtime:project'
		});
		const deps = dependencies();
		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: serviceClientWithTables({ chat_messages: [] }) as never,
			userId: USER_ID,
			command: command({
				sessionId: SESSION_ID,
				context: { type: 'project', entityId: projectId, projectId },
				projectFocus: {
					focusType: 'project-wide',
					focusEntityId: projectId,
					projectId
				},
				preparedPromptKey: `pp_v1.${preparedId}.opaque-nonce`
			}) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: deps
		});

		expect(result.preparedPromptUsed).toBe(true);
		expect(result.args).toMatchObject({
			p_session_id: SESSION_ID,
			p_history_source: 'prepared_prompt',
			p_prepared_prompt_id: preparedId,
			p_prepared_surface_profile: 'worker_realtime:project'
		});
		expect(mocks.inspectPreparedAdmissionLease).toHaveBeenCalledTimes(1);
		expect(mocks.checkProjectAccess).not.toHaveBeenCalled();
		expect(mocks.inspectPreparedPromptAdmissionLineage).not.toHaveBeenCalled();
		expect(mocks.inspectPreparedPromptForWorkerAdmission).not.toHaveBeenCalled();
		expect(mocks.loadFastChatPromptContext).not.toHaveBeenCalled();
		expect(result.args.p_request_payload).toMatchObject({
			preparedAdmissionLease: {
				requested: true,
				hit: true,
				missReason: null,
				inspectionMs: expect.any(Number)
			}
		});
	});

	it('hashes a lease hit with a divergent cache key exactly like the legacy lineage path', async () => {
		const preparedId = 'd8000000-0000-4000-8000-000000000002';
		const projectId = 'd9000000-0000-4000-8000-000000000002';
		const session = {
			id: SESSION_ID,
			user_id: USER_ID,
			context_type: 'project',
			entity_id: projectId,
			summary: null,
			agent_metadata: {}
		};
		mocks.resolveFastChatTurnPreparation.mockReturnValue({
			sessionMetadata: {},
			pendingTurnContract: null,
			priorDomainIds: [],
			priorOutcomeCardIds: [],
			turnDomainSensing: null,
			cacheKey: `v2|project|${projectId}|task-focus|${projectId}`,
			cachedContext: undefined,
			bypassContextCacheForShiftHint: false,
			selectedSurfaceProfile: 'project',
			tools: []
		});
		mocks.inspectPreparedAdmissionLease.mockResolvedValue({
			hit: true,
			row: {
				id: preparedId,
				user_id: USER_ID,
				session_id: SESSION_ID,
				context_type: 'project',
				entity_id: projectId,
				project_id: projectId,
				// The prewarm ran under a different focus, so the row's cache key no
				// longer matches this turn. Legacy lineage would return null here;
				// the lease path must hash identically for retry idempotency.
				cache_key: `v2|project|${projectId}|project-wide|${projectId}`,
				context_payload: { contextType: 'project', data: {} },
				context_payload_sha256: 'a'.repeat(64),
				conversation_summary: null,
				history_for_model: [],
				prepared_surfaces: {
					'worker_realtime:project': {
						surface_profile: 'worker_realtime:project',
						system_prompt: 'Prepared project system prompt'
					}
				}
			},
			session,
			validatedAt: new Date(NOW).toISOString()
		});
		mocks.inspectPreparedAdmissionLeaseContent.mockReturnValue({
			hit: false,
			reason: 'scope_mismatch'
		});
		const serviceClient = serviceClientWithTables({
			chat_messages: [],
			chat_message_attachments: [],
			chat_tool_executions: []
		});

		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: serviceClient as never,
			userId: USER_ID,
			command: command({
				sessionId: SESSION_ID,
				context: { type: 'project', entityId: projectId, projectId },
				preparedPromptKey: `pp_v1.${preparedId}.opaque-nonce`
			}) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		expect(result.preparedPromptUsed).toBe(false);
		expect(result.args.p_prepared_prompt_id).toBeNull();
		expect(result.args.p_history_source).toBe('admission_window');
		const expectedHash = await hashCanonicalAdmissionRequestV1({
			version: AGENTIC_CHAT_REQUEST_HASH_VERSION,
			clientTurnId: 'client-turn-1',
			streamRunId: 'stream-run-1',
			context: { type: 'project', entityId: projectId, projectId },
			message: 'Ship the next slice',
			attachments: [],
			voiceNoteGroupId: null,
			preparedPromptLineage: { id: null, acceptedSurfaceProfile: null }
		});
		expect(result.args.p_request_hash).toBe(expectedHash);
	});

	// AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F44: nothing has written
	// chat_turn_checkpoints since the supervisor was deleted, so admission no
	// longer spends an RPC plus a select per non-prepared turn looking for one.
	// The artifact's optional resumeCheckpoint field stays in the contract; it
	// is simply never populated here.
	it('issues no checkpoint query and freezes no resume snapshot on a session turn', async () => {
		const serviceClient = serviceClientWithTables({
			chat_sessions: [
				{
					id: SESSION_ID,
					user_id: USER_ID,
					context_type: 'global',
					entity_id: null,
					summary: null,
					agent_metadata: {}
				}
			],
			chat_messages: [],
			chat_message_attachments: [],
			chat_tool_executions: []
		});

		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: serviceClient as never,
			userId: USER_ID,
			command: command({ sessionId: SESSION_ID }) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		expect(serviceClient.rpc).not.toHaveBeenCalled();
		expect(serviceClient.from).not.toHaveBeenCalledWith('chat_turn_checkpoints');
		expect(result.args.p_artifact_prepared).not.toHaveProperty('resumeCheckpoint');
		expect(result.args.p_user_message_metadata).not.toHaveProperty(
			'supervisor_resume_checkpoint_id'
		);
		expect(result.args.p_user_message_metadata).not.toHaveProperty(
			'supervisor_resume_original_turn_run_id'
		);
		const artifact = {
			artifactVersion: AGENTIC_CHAT_INPUT_ARTIFACT_VERSION,
			historySource: result.args.p_history_source,
			history: result.args.p_artifact_history,
			prepared: result.args.p_artifact_prepared,
			createdAt: new Date(NOW).toISOString(),
			retainUntil: new Date(NOW + 7 * 24 * 60 * 60 * 1000).toISOString(),
			contentHash: result.args.p_artifact_content_hash
		} as TurnInputArtifactV1;
		await expect(validateTurnInputArtifactV1(artifact)).resolves.toMatchObject({ ok: true });
	});

	it('freezes the exact server-owned model history with source-message lineage on a prepared miss', async () => {
		const userMessageId = 'e1000000-0000-4000-8000-000000000001';
		const assistantMessageId = 'e2000000-0000-4000-8000-000000000001';
		const serviceClient = serviceClientWithTables({
			chat_sessions: [
				{
					id: SESSION_ID,
					user_id: USER_ID,
					context_type: 'global',
					entity_id: null,
					summary: null,
					agent_metadata: {}
				}
			],
			chat_messages: [
				{
					id: userMessageId,
					session_id: SESSION_ID,
					user_id: USER_ID,
					role: 'user',
					content: 'Earlier request',
					metadata: null,
					created_at: '2026-08-03T10:00:00.000Z'
				},
				{
					id: assistantMessageId,
					session_id: SESSION_ID,
					user_id: USER_ID,
					role: 'assistant',
					content: 'Earlier answer',
					metadata: null,
					created_at: '2026-08-03T10:01:00.000Z'
				}
			],
			chat_message_attachments: [],
			chat_tool_executions: []
		});

		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: serviceClient as never,
			userId: USER_ID,
			command: command({ sessionId: SESSION_ID }) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		expect(result.args.p_history_source).toBe('admission_window');
		expect(result.args.p_artifact_history).toEqual([
			expect.objectContaining({
				sourceMessageId: userMessageId,
				role: 'user',
				content: 'Earlier request'
			}),
			expect.objectContaining({
				sourceMessageId: assistantMessageId,
				role: 'assistant',
				content: 'Earlier answer'
			})
		]);
		expect(result.args.p_artifact_prepared).toMatchObject({
			historyState: {
				strategy: 'raw_history',
				compressed: false,
				rawHistoryCount: 2,
				historyForModelCount: 2
			}
		});
	});

	it('reloads pending clarification IDs into the immediate next-turn artifact without rediscovery', async () => {
		const priorUserMessageId = 'e3000000-0000-4000-8000-000000000001';
		const clarificationMessageId = 'e4000000-0000-4000-8000-000000000001';
		const betaTaskId = 'e5000000-0000-4000-8000-000000000001';
		const renewalTaskId = 'e6000000-0000-4000-8000-000000000001';
		const serviceClient = serviceClientWithTables({
			chat_sessions: [
				{
					id: SESSION_ID,
					user_id: USER_ID,
					context_type: 'global',
					entity_id: null,
					summary: null,
					agent_metadata: {}
				}
			],
			chat_messages: [
				{
					id: priorUserMessageId,
					session_id: SESSION_ID,
					user_id: USER_ID,
					role: 'user',
					content: 'Mark the email one done.',
					metadata: null,
					created_at: '2026-08-03T10:00:00.000Z'
				},
				{
					id: clarificationMessageId,
					session_id: SESSION_ID,
					user_id: USER_ID,
					role: 'assistant',
					content: 'Did you mean Beta list email or Renewal email?',
					metadata: null,
					created_at: '2026-08-03T10:01:00.000Z'
				}
			],
			chat_message_attachments: [],
			chat_tool_executions: [
				{
					message_id: clarificationMessageId,
					provider_tool_call_id: 'clarification-call-1',
					tool_name: 'request_turn_clarification',
					gateway_op: null,
					sequence_index: 1,
					success: true,
					error_message: null,
					arguments: {},
					result: {
						status: 'clarification_required',
						reason: 'Two email tasks match.',
						question: 'Did you mean Beta list email or Renewal email?',
						candidates: [
							{ id: betaTaskId, label: 'Beta list email', kind: 'task' },
							{ id: renewalTaskId, label: 'Renewal email', kind: 'task' }
						]
					}
				}
			]
		});

		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: serviceClient as never,
			userId: USER_ID,
			command: command({
				sessionId: SESSION_ID,
				message: 'The Beta list email one.'
			}) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: dependencies()
		});

		const history = result.args.p_artifact_history as Array<{
			role: string;
			content: string;
			sourceMessageId: string | null;
		}>;
		const clarificationLedger = history.find(
			(message) =>
				message.role === 'system' &&
				message.content.startsWith(
					'Pending clarification from the immediately prior assistant turn:'
				)
		);
		expect(result.args.p_request_message).toBe('The Beta list email one.');
		expect(clarificationLedger).toMatchObject({ sourceMessageId: null });
		expect(clarificationLedger?.content).toContain(betaTaskId);
		expect(clarificationLedger?.content).toContain('Beta list email');
		expect(clarificationLedger?.content).toContain(renewalTaskId);
		expect(clarificationLedger?.content).toContain('Renewal email');
		expect(clarificationLedger?.content).toContain(
			'without searching solely to rediscover these choices'
		);
		expect(result.args.p_artifact_prepared).toMatchObject({
			historyState: {
				strategy: 'raw_history',
				compressed: false,
				rawHistoryCount: 3,
				historyForModelCount: 3
			}
		});
	});

	it('keeps prepared-prompt request lineage stable when a lost-response retry finds it consumed', async () => {
		const preparedId = 'f1000000-0000-4000-8000-000000000001';
		const contextSha = 'c'.repeat(64);
		const serviceClient = serviceClientWithTables({
			chat_sessions: [
				{
					id: SESSION_ID,
					user_id: USER_ID,
					context_type: 'global',
					entity_id: null,
					summary: null,
					agent_metadata: {}
				}
			],
			chat_messages: [],
			chat_message_attachments: [],
			chat_tool_executions: []
		});
		mocks.inspectPreparedPromptAdmissionLineage.mockResolvedValue({
			id: preparedId,
			acceptedSurfaceProfile: 'worker_realtime:global'
		});
		mocks.inspectPreparedPromptForWorkerAdmission
			.mockResolvedValueOnce({
				hit: true,
				ageSeconds: 1,
				history: {
					ok: true,
					history: [],
					state: {
						strategy: 'raw_history',
						compressed: false,
						rawHistoryCount: 0,
						historyForModelCount: 0
					}
				},
				row: {
					id: preparedId,
					context_payload: { contextType: 'global', data: {} },
					context_payload_sha256: contextSha,
					conversation_summary: null,
					history_for_model: [],
					history_compressed: false,
					history_strategy: 'raw_history',
					raw_history_count: 0,
					history_for_model_count: 0
				},
				surface: {
					system_prompt: 'Prepared prompt',
					system_prompt_sha256: 'c'.repeat(64),
					sections: []
				},
				surfaceKey: 'worker_realtime:global'
			})
			.mockResolvedValueOnce({ hit: false, reason: 'consumed' });

		const prepare = () =>
			prepareAgenticChatWorkerAdmission({
				userClient: {} as never,
				serviceClient: serviceClient as never,
				userId: USER_ID,
				command: command({
					sessionId: SESSION_ID,
					preparedPromptKey: 'pp_v1.server-trusted-key'
				}) as never,
				lease: {
					decisionId: DECISION_ID,
					mode: 'worker_realtime' as const,
					contractVersion: 'agentic_chat_worker_v1' as const
				},
				dependencies: dependencies()
			});
		const first = await prepare();
		const retry = await prepare();

		expect(first.preparedPromptUsed).toBe(true);
		expect(retry.preparedPromptUsed).toBe(false);
		expect(first.args.p_request_hash).toBe(retry.args.p_request_hash);
		expect(mocks.inspectPreparedPromptAdmissionLineage).toHaveBeenCalledTimes(2);
		expect(mocks.inspectPreparedPromptForWorkerAdmission).toHaveBeenCalledTimes(2);
	});

	it('hashes a lineage-only race retry exactly like a later identical resend, without adopting the prepared content', async () => {
		const preparedId = 'f1000000-0000-4000-8000-000000000002';
		const key = 'pp_v1.server-trusted-key';
		const serviceClient = serviceClientWithTables({
			chat_sessions: [
				{
					id: SESSION_ID,
					user_id: USER_ID,
					context_type: 'global',
					entity_id: null,
					summary: null,
					agent_metadata: {}
				}
			],
			chat_messages: [],
			chat_message_attachments: [],
			chat_tool_executions: []
		});
		mocks.inspectPreparedPromptAdmissionLineage.mockImplementation(
			async ({ key: requested }: { key: string | null }) =>
				requested
					? { id: preparedId, acceptedSurfaceProfile: 'worker_realtime:global' }
					: null
		);
		// The key is still adoptable (e.g. the race was a stale prepared history).
		mocks.inspectPreparedPromptForWorkerAdmission.mockImplementation(
			async ({ key: requested }: { key: string | null }) =>
				requested
					? {
							hit: true,
							ageSeconds: 1,
							history: {
								ok: true,
								history: [],
								state: {
									strategy: 'raw_history',
									compressed: false,
									rawHistoryCount: 0,
									historyForModelCount: 0
								}
							},
							row: {
								id: preparedId,
								context_payload: { contextType: 'global', data: {} },
								context_payload_sha256: 'c'.repeat(64),
								conversation_summary: null,
								history_for_model: [],
								history_compressed: false,
								history_strategy: 'raw_history',
								raw_history_count: 0,
								history_for_model_count: 0
							},
							surface: {
								system_prompt: 'Prepared prompt',
								system_prompt_sha256: 'c'.repeat(64),
								sections: []
							},
							surfaceKey: 'worker_realtime:global'
						}
					: { hit: false, reason: 'missing_key' }
		);
		const prepare = (
			options: { preparedPromptKey?: string | null; preparedPromptLineageOnly?: boolean } = {}
		) =>
			prepareAgenticChatWorkerAdmission({
				userClient: {} as never,
				serviceClient: serviceClient as never,
				userId: USER_ID,
				command: command({
					sessionId: SESSION_ID,
					preparedPromptKey:
						options.preparedPromptKey === undefined ? key : options.preparedPromptKey
				}) as never,
				lease: {
					decisionId: DECISION_ID,
					mode: 'worker_realtime' as const,
					contractVersion: 'agentic_chat_worker_v1' as const
				},
				preparedPromptLineageOnly: options.preparedPromptLineageOnly,
				dependencies: dependencies()
			});

		const retry = await prepare({ preparedPromptLineageOnly: true });
		expect(mocks.inspectPreparedAdmissionLease).toHaveBeenLastCalledWith(
			expect.objectContaining({ key: null })
		);
		expect(mocks.inspectPreparedPromptForWorkerAdmission).toHaveBeenLastCalledWith(
			expect.objectContaining({ key: null })
		);
		expect(mocks.inspectPreparedPromptAdmissionLineage).toHaveBeenLastCalledWith(
			expect.objectContaining({ key })
		);
		expect(retry.preparedPromptUsed).toBe(false);
		expect(retry.args.p_prepared_prompt_id).toBeNull();
		expect(retry.args.p_history_source).toBe('admission_window');

		// The browser's identical resend (same key) adopts the prepared prompt yet
		// hashes identically, so the RPC answers matching_duplicate.
		const resend = await prepare();
		expect(resend.args.p_prepared_prompt_id).toBe(preparedId);
		expect(resend.args.p_request_hash).toBe(retry.args.p_request_hash);

		// Nulling the key (the old retry) hashed a different request.
		const nulled = await prepare({ preparedPromptKey: null });
		expect(nulled.args.p_request_hash).not.toBe(retry.args.p_request_hash);
	});

	it('records the turn source the route resolved, defaulting to live_ui', async () => {
		const admit = (source?: 'live_ui' | 'harness') =>
			prepareAgenticChatWorkerAdmission({
				userClient: {} as never,
				serviceClient: {} as never,
				userId: USER_ID,
				command: command() as never,
				lease: {
					decisionId: DECISION_ID,
					mode: 'worker_realtime',
					contractVersion: 'agentic_chat_worker_v1'
				},
				source,
				dependencies: dependencies()
			});
		expect((await admit()).args.p_source).toBe('live_ui');
		expect((await admit('harness')).args.p_source).toBe('harness');
	});

	it('freezes server-resolved current-turn attachment evidence and the authored message', async () => {
		const projectId = 'a1000000-0000-4000-8000-000000000001';
		const assetId = 'a2000000-0000-4000-8000-000000000002';
		mocks.loadValidatedChatAttachments.mockResolvedValue({
			assets: [],
			attachments: [
				{
					attachment_kind: 'onto_asset',
					media_type: 'image',
					asset_id: assetId,
					project_id: projectId,
					storage_bucket: 'onto-assets',
					storage_path: `projects/${projectId}/${assetId}.png`,
					file_name: 'diagram.png',
					content_type: 'image/png',
					file_size_bytes: 1024,
					width: 640,
					height: 480,
					checksum_sha256: 'a'.repeat(64),
					ocr_status: 'complete',
					extraction_summary: null,
					extracted_text_preview: 'Visible OCR text',
					role: 'analysis_target',
					display_order: 0
				}
			]
		});

		const turnDependencies = { ...dependencies(), liveVisionEnabled: true };
		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: {} as never,
			userId: USER_ID,
			command: command({
				context: { type: 'project', entityId: projectId, projectId },
				message: '  Review this diagram.  ',
				attachments: [
					{ attachment_kind: 'onto_asset', media_type: 'image', asset_id: assetId }
				]
			}) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: turnDependencies
		});

		expect(result.args.p_artifact_prepared).toMatchObject({
			currentTurn: {
				message: 'Review this diagram.',
				attachmentContextMaxChars: 7000,
				liveVision: {
					requested: true,
					maxImages: 2,
					maxImageBytes: 8 * 1024 * 1024,
					renderWidth: 1600,
					signedUrlTtlSeconds: 900
				},
				attachments: [
					expect.objectContaining({
						asset_id: assetId,
						project_id: projectId,
						display_order: 0,
						checksum_sha256: 'a'.repeat(64),
						storage_bucket: 'onto-assets',
						storage_path: `projects/${projectId}/${assetId}.png`,
						expires_at: null
					})
				]
			}
		});
		expect(result.args.p_request_payload).toMatchObject({
			message: 'Review this diagram.',
			attachments: [expect.objectContaining({ asset_id: assetId, display_order: 0 })]
		});
		expect(result.args.p_user_message_metadata).toMatchObject({
			live_vision_requested: true,
			live_vision_attachment_count: 1
		});
	});

	// 2026-09-22: this used to refuse, which silently blocked every image turn in
	// prod while live vision was off. The worker runs these on OCR/metadata.
	it('admits attachment turns on OCR context when worker live vision is disabled', async () => {
		const projectId = 'a1000000-0000-4000-8000-000000000001';
		const assetId = 'a2000000-0000-4000-8000-000000000002';
		mocks.loadValidatedChatAttachments.mockResolvedValue({
			assets: [],
			attachments: [
				{
					attachment_kind: 'onto_asset',
					media_type: 'image',
					asset_id: assetId,
					project_id: projectId,
					storage_bucket: 'onto-assets',
					storage_path: `projects/${projectId}/assets/${assetId}/original.png`,
					file_name: 'logo.png',
					content_type: 'image/png',
					file_size_bytes: 1024,
					width: 640,
					height: 480,
					checksum_sha256: 'a'.repeat(64),
					ocr_status: 'complete',
					extraction_summary: 'Company logo with a tagline',
					extracted_text_preview: 'Setting New Standards',
					role: 'analysis_target',
					display_order: 0
				}
			]
		});

		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: {} as never,
			userId: USER_ID,
			command: command({
				context: { type: 'project', entityId: projectId, projectId },
				message: 'This is our logo. Please save it.',
				attachments: [
					{ attachment_kind: 'onto_asset', media_type: 'image', asset_id: assetId }
				]
			}) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: { ...dependencies(), liveVisionEnabled: false }
		});

		expect(result.args.p_artifact_prepared).toMatchObject({
			currentTurn: {
				message: 'This is our logo. Please save it.',
				liveVision: { requested: false },
				attachments: [expect.objectContaining({ asset_id: assetId })]
			}
		});
		expect(result.args.p_user_message_metadata).toMatchObject({
			live_vision_requested: false,
			live_vision_attachment_count: 0
		});
	});
	// Stage S6 (2026-09-04): the three stable surfaces, exercised through the
	// real resolver rather than the surface stub the other cases use.
	describe('stable launch surfaces', () => {
		async function realTurnPreparationOnce() {
			const actual =
				await vi.importActual<typeof import('./turn-preparation')>('./turn-preparation');
			mocks.resolveFastChatTurnPreparation.mockImplementationOnce((params: never) =>
				actual.resolveFastChatTurnPreparation(params)
			);
		}

		function admittedToolNames(result: {
			args: { p_artifact_prepared: { toolSurface: { toolNames: string[] } } };
		}): string[] {
			return result.args.p_artifact_prepared.toolSurface.toolNames;
		}

		async function admit(
			commandOverrides: Record<string, unknown>,
			dependencyOverrides: Record<string, unknown> = {}
		) {
			await realTurnPreparationOnce();
			return prepareAgenticChatWorkerAdmission({
				userClient: {} as never,
				serviceClient: {} as never,
				userId: USER_ID,
				command: command(commandOverrides) as never,
				lease: {
					decisionId: DECISION_ID,
					mode: 'worker_realtime',
					contractVersion: 'agentic_chat_worker_v1'
				},
				dependencies: { ...dependencies(), ...dependencyOverrides }
			});
		}

		// A calendar turn used to route to project_calendar, whose calendar
		// writes the worker could not execute — admission renegotiated onto the
		// legacy engine. It now admits on the worker with the global surface.
		it('admits a calendar-context turn on the worker with the global surface', async () => {
			const result = await admit({
				context: { type: 'calendar', entityId: null, projectId: null },
				message: 'Move my 2pm to Thursday and delete the duplicate hold.'
			});

			expect(result.args.p_artifact_prepared).toMatchObject({ surfaceProfile: 'global' });
			const names = admittedToolNames(result as never);
			expect(names).toEqual(
				expect.arrayContaining([
					'list_calendar_events',
					'get_calendar_event_details',
					'create_calendar_event',
					'update_calendar_event',
					'delete_calendar_event',
					'web_search',
					'move_onto_task'
				])
			);
			// The omitted discovery tools never reach the signed artifact.
			expect(names).not.toContain('skill_search');
			expect(names).not.toContain('domain_search');
			expect(names).not.toContain('declare_read_only_turn');
		});

		const cedarDir = process.env.BUILDOS_CEDAR_REPLAY_DIR;
		if (cedarDir)
			it('captures the isolated Cedar House catalog', async ({ onTestFinished }) => {
				vi.useFakeTimers({ toFake: ['Date'], now: NOW });
				onTestFinished(() => {
					vi.useRealTimers();
				});
				const { cedarReplay } = await import('./cedar-replay.fixture');
				const prompt = await vi.importActual<
					typeof import('$lib/services/agentic-chat-lite/prompt')
				>('$lib/services/agentic-chat-lite/prompt');
				await cedarReplay(
					cedarDir,
					serviceClientWithTables,
					async (type, message, projectId, data) => {
						mocks.buildLitePromptEnvelope.mockImplementationOnce(
							prompt.buildLitePromptEnvelope
						);
						mocks.applyActiveDomainSignalsOverlay.mockImplementationOnce(
							prompt.applyActiveDomainSignalsOverlay
						);
						mocks.loadFastChatPromptContext.mockResolvedValueOnce({
							contextType: type,
							projectId,
							entityId: projectId,
							now: new Date(NOW).toISOString(),
							timezone: 'America/New_York',
							data
						});
						const { args } = await admit(
							{
								sessionId: null,
								context: { type, entityId: projectId, projectId },
								message,
								requestedSkillId: null
							},
							{ hasActiveEmailConnection: async () => false }
						);
						const artifact = {
							artifactVersion: AGENTIC_CHAT_INPUT_ARTIFACT_VERSION,
							historySource: args.p_history_source,
							history: args.p_artifact_history,
							prepared: args.p_artifact_prepared,
							createdAt: new Date(NOW).toISOString(),
							retainUntil: new Date(NOW + 7 * 86400000).toISOString(),
							contentHash: args.p_artifact_content_hash
						} as TurnInputArtifactV1;
						await expect(validateTurnInputArtifactV1(artifact)).resolves.toMatchObject({
							ok: true
						});
						return { requestPayload: args.p_request_payload, artifact };
					}
				);
			});

		// Keep all I/O in memory, but exercise the real resolver, prompt, overlay,
		// history window and artifact validation together. The offline runner
		// optionally passes these synthetic artifacts to the worker test.
		it('assembles the seven synthetic writer replays', async ({ onTestFinished }) => {
			// The time overlay reads the clock separately from the context loader.
			vi.useFakeTimers({ toFake: ['Date'], now: NOW });
			onTestFinished(() => {
				vi.useRealTimers();
			});
			const prompt = await vi.importActual<
				typeof import('$lib/services/agentic-chat-lite/prompt')
			>('$lib/services/agentic-chat-lite/prompt');
			const artifacts = [];
			for (const fixture of writerCases) {
				const type = fixture.context;
				const projectId = type === 'project' ? PROJECT_ID : null;
				const messages = 'history' in fixture ? fixture.history : [];
				const client = serviceClientWithTables({
					chat_sessions: [
						{
							id: SESSION_ID,
							user_id: USER_ID,
							context_type: type,
							entity_id: projectId,
							summary: null,
							agent_metadata: {}
						}
					],
					chat_messages: messages.map((m, index) => ({
						...m,
						id: `e1000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
						user_id: USER_ID,
						session_id: SESSION_ID,
						metadata: null,
						created_at: new Date(NOW - (messages.length - index) * 1000).toISOString()
					}))
				});
				mocks.buildLitePromptEnvelope.mockImplementationOnce(
					prompt.buildLitePromptEnvelope
				);
				mocks.applyActiveDomainSignalsOverlay.mockImplementationOnce(
					prompt.applyActiveDomainSignalsOverlay
				);
				mocks.loadFastChatPromptContext.mockResolvedValueOnce({
					contextType: type,
					projectId,
					entityId: projectId,
					now: new Date(NOW).toISOString(),
					timezone: 'UTC',
					data: projectId
						? { project: { id: PROJECT_ID, name: 'Night Ferry', state_key: 'active' } }
						: null
				});
				await realTurnPreparationOnce();
				const { args } = await prepareAgenticChatWorkerAdmission({
					userClient: {} as never,
					serviceClient: client as never,
					userId: USER_ID,
					command: command({
						sessionId: messages.length ? SESSION_ID : null,
						context: { type, entityId: projectId, projectId },
						message: fixture.message,
						requestedSkillId: 'skill' in fixture ? fixture.skill : null
					}) as never,
					lease: {
						decisionId: DECISION_ID,
						mode: 'worker_realtime',
						contractVersion: 'agentic_chat_worker_v1'
					},
					dependencies: { ...dependencies(), hasActiveEmailConnection: async () => false }
				});
				expect(args.p_artifact_prepared).toMatchObject({ surfaceProfile: type });
				const prepared = args.p_artifact_prepared as {
					systemPrompt: string;
					promptSections: Array<{ id: string; content: string; slots?: unknown }>;
				};
				const rules = prepared.promptSections.find(
					(section) => section.id === 'situational_rules'
				);
				expect(prepared.systemPrompt).toContain(
					"language of the user's latest instructions"
				);
				expect(prepared.systemPrompt).toContain('Preserve qualifications');
				expect(prepared.systemPrompt).toContain(
					'copy action verbs and statements of uncertainty verbatim'
				);
				expect(rules?.content).toContain('DJ Wayne');
				expect(rules?.content).toContain('free right now');
				expect(rules?.content).toContain('Email unavailable here.');
				expect(rules?.content).toContain('Do not assume calendar access');
				if (fixture.id === 'launch') {
					expect(args.p_session_agent_metadata).toMatchObject({
						launch_skill_id: fixture.skill
					});
					expect(args.p_request_payload).toMatchObject({
						skillPreload: { skillId: fixture.skill, source: 'user_launch' }
					});
					expect(rules?.slots).toMatchObject({
						placement: 'after_user_message',
						preloadedSkillId: fixture.skill
					});
					expect(rules?.content).toContain('Introduce the host only after both');
					expect(rules?.content).toContain('Never merge people');
					expect(rules?.content).not.toContain('skill_load');
					expect(playbookCandidates({ args })).toHaveLength(0);
				}
				if (fixture.id === 'memory') {
					expect(args.p_artifact_history).toContainEqual(
						expect.objectContaining({
							role: 'user',
							content: fixture.evidence,
							sourceMessageId: 'e1000000-0000-4000-8000-000000000000'
						})
					);
				}
				const artifact = {
					artifactVersion: AGENTIC_CHAT_INPUT_ARTIFACT_VERSION,
					historySource: args.p_history_source,
					history: args.p_artifact_history,
					prepared: args.p_artifact_prepared,
					createdAt: new Date(NOW).toISOString(),
					retainUntil: new Date(NOW + 7 * 24 * 60 * 60 * 1000).toISOString(),
					contentHash: args.p_artifact_content_hash
				} as TurnInputArtifactV1;
				await expect(validateTurnInputArtifactV1(artifact)).resolves.toMatchObject({
					ok: true
				});
				artifacts.push({ fixture, requestPayload: args.p_request_payload, artifact });
			}
			const directory = process.env.BUILDOS_WRITER_REPLAY_DIR;
			if (directory)
				writeFileSync(join(directory, 'admitted.json'), JSON.stringify(artifacts), {
					flag: 'wx'
				});
		});

		it.each([null, 'task_management', 'not_a_skill'])(
			'keeps operational and unknown launches off the creation surface (%s)',
			async (requestedSkillId) => {
				const result = await admit({
					requestedSkillId,
					context: { type: 'project_create', entityId: null, projectId: null },
					message:
						'Start a project for the Cedar House renovation and add a task to get three quotes.'
				});

				expect(result.args.p_artifact_prepared).toMatchObject({
					surfaceProfile: 'project_create'
				});
				expect(result.args.p_user_message_metadata).not.toHaveProperty(
					'skill_preloaded_id'
				);
				expect(result.args.p_request_payload).toMatchObject({ skillPreload: null });
			}
		);

		it('gives a project-create turn the shell, its child creates, and the controls', async () => {
			const result = await admit({
				context: { type: 'project_create', entityId: null, projectId: null },
				message: 'Start a project for the Cedar House renovation.'
			});

			expect(result.args.p_artifact_prepared).toMatchObject({
				surfaceProfile: 'project_create'
			});
			expect(admittedToolNames(result as never)).toEqual([
				'request_turn_clarification',
				'create_onto_project',
				'create_onto_goal',
				'create_onto_task'
			]);
		});

		it('mounts the Gmail group only for a user with a live connection', async () => {
			const withoutConnection = await admit(
				{ message: 'What did the contractor say?' },
				{ hasActiveEmailConnection: async () => false }
			);
			const withConnection = await admit(
				{ message: 'What did the contractor say?' },
				{ hasActiveEmailConnection: async () => true }
			);

			const emailGroup = [
				'get_external_account_status',
				'list_email_accounts',
				'search_email_messages',
				'get_email_message',
				'request_email_account_connection'
			];
			for (const name of emailGroup) {
				expect(admittedToolNames(withoutConnection as never), name).not.toContain(name);
			}
			expect(admittedToolNames(withConnection as never)).toEqual(
				expect.arrayContaining(emailGroup)
			);
		});
	});

	// Tasker 101: admission made ~15 serial Supabase round trips. The reads now
	// start together, but the serial order stays the error order and nothing
	// durable happens before the access check passes.
	describe('concurrent admission reads', () => {
		const LEASE = {
			decisionId: DECISION_ID,
			mode: 'worker_realtime' as const,
			contractVersion: 'agentic_chat_worker_v1' as const
		};
		const PROJECT_CONTEXT = { type: 'project', entityId: PROJECT_ID, projectId: PROJECT_ID };
		const SESSION_ROW = {
			id: SESSION_ID,
			user_id: USER_ID,
			context_type: 'project',
			entity_id: PROJECT_ID,
			summary: null,
			agent_metadata: {}
		};

		it.each(['active', 'answered', 'different project', 'specific inputs'])(
			'uses the latest assistant message for a %s project interview',
			async (scenario) => {
				const state = {
					projectId: scenario === 'different project' ? 'other' : PROJECT_ID,
					questions:
						scenario === 'specific inputs'
							? [
									{
										topic: 'timing',
										inputKey: 'event_date',
										question: 'When is the event?'
									},
									{
										topic: 'timing',
										inputKey: 'session_duration',
										question: 'How long is the session?'
									}
								]
							: [{ topic: 'audience', question: 'Who are the readers?' }],
					...(scenario === 'specific inputs' ? { settledInputs: ['venue'] } : {}),
					settledTopics: ['timing']
				};
				const message = {
					id: 'e2000000-0000-4000-8000-000000000001',
					session_id: SESSION_ID,
					user_id: USER_ID,
					role: 'assistant',
					content: 'Who are the readers?',
					metadata: {
						project_follow_up: state,
						recent_subprojects: {
							parent_id: state.projectId,
							ids: ['c9000000-0000-4000-8000-000000000001']
						}
					},
					created_at: '2026-08-03T10:00:00.000Z'
				};
				const serviceClient = serviceClientWithTables({
					chat_sessions: [SESSION_ROW],
					chat_messages: [
						message,
						...(scenario === 'answered'
							? [
									{
										...message,
										id: 'e2000000-0000-4000-8000-000000000002',
										content: 'The sample is ready.',
										metadata: {},
										created_at: '2026-08-03T10:02:00.000Z'
									}
								]
							: [])
					],
					chat_message_attachments: [],
					chat_tool_executions: [],
					chat_turn_events: []
				});
				const result = await prepareAgenticChatWorkerAdmission({
					userClient: {} as never,
					serviceClient: serviceClient as never,
					userId: USER_ID,
					command: command({ sessionId: SESSION_ID, context: PROJECT_CONTEXT }) as never,
					lease: LEASE,
					dependencies: dependencies()
				});
				const prepared = result.args.p_artifact_prepared as {
					promptSections: Array<{ id: string }>;
				};
				const recall = prepared.promptSections.find(
					(section) => section.id === 'recent_subprojects'
				);
				if (scenario === 'active' || scenario === 'specific inputs')
					expect(recall).toMatchObject({
						parent_id: PROJECT_ID,
						ids: ['c9000000-0000-4000-8000-000000000001']
					});
				else expect(recall).toBeUndefined();
				const followUp = prepared.promptSections.find(
					(section) => section.id === 'project_follow_up'
				);
				if (scenario === 'active' || scenario === 'specific inputs')
					expect(followUp).toMatchObject({ state });
				else expect(followUp).toBeUndefined();
			}
		);

		/** A user client whose context-token reads answer in order. */
		function tokenUserClient(...answers: Array<Promise<string> | string>) {
			return {
				rpc: vi.fn(async () => ({ data: await (answers.shift() ?? null), error: null }))
			};
		}

		it('starts the access check, email lookup, and context load together and waits for all', async () => {
			const access = deferred<{ allowed: boolean }>();
			mocks.checkProjectAccess.mockReturnValueOnce(access.promise);
			const email = deferred<boolean>();
			const hasActiveEmailConnection = vi.fn(() => email.promise);
			const context = deferred<Record<string, unknown>>();
			mocks.loadFastChatPromptContext.mockReturnValueOnce(context.promise);

			let settled = false;
			const preparation = prepareAgenticChatWorkerAdmission({
				userClient: {} as never,
				serviceClient: {} as never,
				userId: USER_ID,
				command: command({ context: PROJECT_CONTEXT }) as never,
				lease: LEASE,
				dependencies: { ...dependencies(), hasActiveEmailConnection }
			}).finally(() => {
				settled = true;
			});

			await vi.waitFor(() => expect(mocks.loadFastChatPromptContext).toHaveBeenCalledOnce());
			// All three are in flight at once; none has answered yet.
			expect(mocks.checkProjectAccess).toHaveBeenCalledOnce();
			expect(hasActiveEmailConnection).toHaveBeenCalledOnce();

			access.resolve({ allowed: true });
			email.resolve(false);
			await flushMacrotask();
			expect(settled).toBe(false);

			context.resolve({
				contextType: 'project',
				entityId: PROJECT_ID,
				projectId: PROJECT_ID,
				data: { source: 'server' }
			});
			await expect(preparation).resolves.toMatchObject({
				args: { p_project_id: PROJECT_ID, p_history_source: 'admission_window' }
			});
		});

		it('loads the history window beside the prompt context on a session turn', async () => {
			const assistantMessageId = 'e2000000-0000-4000-8000-000000000002';
			const serviceClient = serviceClientWithTables({
				chat_sessions: [SESSION_ROW],
				chat_messages: [
					{
						id: assistantMessageId,
						session_id: SESSION_ID,
						user_id: USER_ID,
						role: 'assistant',
						content: 'Earlier answer',
						// Interrupted, so both tool-execution lookups have ids to read.
						metadata: { interrupted: true },
						created_at: '2026-08-03T10:01:00.000Z'
					}
				],
				chat_message_attachments: [],
				chat_tool_executions: []
			});
			const releaseMessages = gateTable(serviceClient, 'chat_messages');

			const preparation = prepareAgenticChatWorkerAdmission({
				userClient: {} as never,
				serviceClient: serviceClient as never,
				userId: USER_ID,
				command: command({ sessionId: SESSION_ID, context: PROJECT_CONTEXT }) as never,
				lease: LEASE,
				dependencies: dependencies()
			});

			// The context load runs while the history read is still held.
			await vi.waitFor(() => expect(mocks.loadFastChatPromptContext).toHaveBeenCalledOnce());
			expect(serviceClient.from).toHaveBeenCalledWith('chat_messages');
			expect(serviceClient.from).not.toHaveBeenCalledWith('chat_tool_executions');

			// Behind the message read, the attachment and both tool-execution reads
			// start together.
			const releaseAttachments = gateTable(serviceClient, 'chat_message_attachments');
			releaseMessages();
			await vi.waitFor(() =>
				expect(
					serviceClient.from.mock.calls.filter(
						([table]) => table === 'chat_tool_executions'
					)
				).toHaveLength(2)
			);
			releaseAttachments();

			const result = await preparation;
			expect(result.args.p_artifact_history).toEqual([
				expect.objectContaining({ sourceMessageId: assistantMessageId, role: 'assistant' })
			]);
		});

		it('reads continuity from the session’s committed turn events, beside the history read', async () => {
			const contextEvent = (createdAt: string, summary: string) => ({
				session_id: SESSION_ID,
				user_id: USER_ID,
				event_type: 'last_turn_context',
				created_at: createdAt,
				payload: {
					type: 'last_turn_context',
					context: {
						summary,
						entities: {},
						context_type: 'global',
						data_accessed: [],
						timestamp: createdAt
					}
				}
			});
			const serviceClient = serviceClientWithTables({
				chat_sessions: [SESSION_ROW],
				chat_messages: [],
				chat_message_attachments: [],
				chat_tool_executions: [],
				chat_turn_events: [
					contextEvent('2026-08-03T10:00:00.000Z', 'Older turn summary'),
					contextEvent('2026-08-03T11:00:00.000Z', 'Newest turn summary'),
					{
						...contextEvent('2026-08-03T11:10:00.000Z', 'Another session'),
						session_id: 'd2000000-0000-4000-8000-000000000099'
					},
					{
						...contextEvent('2026-08-03T11:20:00.000Z', 'Another user'),
						user_id: 'd1000000-0000-4000-8000-000000000099'
					},
					{
						...contextEvent('2026-08-03T11:30:00.000Z', 'Not a continuity event'),
						event_type: 'timing'
					}
				]
			});
			const releaseMessages = gateTable(serviceClient, 'chat_messages');

			const preparation = prepareAgenticChatWorkerAdmission({
				userClient: {} as never,
				serviceClient: serviceClient as never,
				userId: USER_ID,
				command: command({
					sessionId: SESSION_ID,
					context: PROJECT_CONTEXT,
					// An open tab from before the change still sends its copy.
					lastTurnContext: { summary: 'Client-carried copy', entities: {} }
				}) as never,
				lease: LEASE,
				dependencies: dependencies()
			});

			// The continuity read starts while the history read is still held.
			await vi.waitFor(() =>
				expect(serviceClient.from).toHaveBeenCalledWith('chat_turn_events')
			);
			releaseMessages();

			const result = await preparation;
			const history = JSON.stringify(result.args.p_artifact_history);
			expect(history).toContain('Last turn summary: Newest turn summary');
			for (const absent of [
				'Older turn summary',
				'Another session',
				'Another user',
				'Not a continuity event'
			]) {
				expect(history).not.toContain(absent);
			}
			expect(JSON.stringify(result.args)).not.toContain('Client-carried copy');
		});

		it('admits a session turn with no committed continuity and adds no hint', async () => {
			const serviceClient = serviceClientWithTables({
				chat_sessions: [SESSION_ROW],
				chat_messages: [],
				chat_message_attachments: [],
				chat_tool_executions: []
			});
			const result = await prepareAgenticChatWorkerAdmission({
				userClient: {} as never,
				serviceClient: serviceClient as never,
				userId: USER_ID,
				command: command({ sessionId: SESSION_ID, context: PROJECT_CONTEXT }) as never,
				lease: LEASE,
				dependencies: dependencies()
			});
			expect(result.args.p_history_source).toBe('admission_window');
			expect(JSON.stringify(result.args.p_artifact_history)).not.toContain(
				'Last turn summary'
			);
		});

		it('publishes the context snapshot after access passes without waiting for the write', async () => {
			mocks.loadFastChatPromptContext.mockResolvedValueOnce({
				contextType: 'project',
				contextLoadSource: 'rpc',
				entityId: PROJECT_ID,
				projectId: PROJECT_ID,
				data: { source: 'server' }
			});
			const recheck = deferred<string>();
			const userClient = tokenUserClient('project:v1:1', recheck.promise);
			const serviceClient = serviceClientWithTables({});

			const result = await prepareAgenticChatWorkerAdmission({
				userClient: userClient as never,
				serviceClient: serviceClient as never,
				userId: USER_ID,
				command: command({ context: PROJECT_CONTEXT }) as never,
				lease: LEASE,
				dependencies: dependencies()
			});

			// Admission returned while the recheck that guards the write is pending.
			expect(result.args.p_project_id).toBe(PROJECT_ID);
			expect(mocks.runAfterResponse).toHaveBeenCalledExactlyOnceWith(
				expect.any(Promise),
				'agentic chat context snapshot publish'
			);
			expect(serviceClient.upsert).not.toHaveBeenCalled();

			recheck.resolve('project:v1:1');
			await mocks.runAfterResponse.mock.calls[0]?.[0];
			expect(serviceClient.upsert).toHaveBeenCalledExactlyOnceWith(
				'agentic_chat_context_snapshots',
				expect.objectContaining({ user_id: USER_ID, invalidation_token: 'project:v1:1' }),
				{ onConflict: 'user_id,cache_key' }
			);
		});

		it.each([
			{
				name: 'a project access denial',
				setup: () => mocks.checkProjectAccess.mockResolvedValueOnce({ allowed: false }),
				sessionId: null,
				error: { code: 'access_denied', message: 'Project access denied' }
			},
			{
				name: 'a denial that settles after a racing attachment failure',
				setup: () => {
					const access = deferred<{ allowed: boolean }>();
					mocks.checkProjectAccess.mockReturnValueOnce(access.promise);
					mocks.loadValidatedChatAttachments.mockResolvedValueOnce({
						error: { status: 400 }
					});
					setTimeout(() => access.resolve({ allowed: false }), 5);
				},
				sessionId: null,
				error: { code: 'access_denied', message: 'Project access denied' }
			},
			{
				name: 'a denial that settles after a racing session read failure',
				setup: () => {
					const access = deferred<{ allowed: boolean }>();
					mocks.checkProjectAccess.mockReturnValueOnce(access.promise);
					setTimeout(() => access.resolve({ allowed: false }), 5);
				},
				// Two rows make the session lookup fail as a database error.
				sessionRows: [SESSION_ROW, { ...SESSION_ROW }],
				sessionId: SESSION_ID,
				error: { code: 'access_denied', message: 'Project access denied' }
			},
			{
				name: 'an unavailable attachment once access passes',
				setup: () =>
					mocks.loadValidatedChatAttachments.mockResolvedValueOnce({
						error: { status: 403 }
					}),
				sessionId: null,
				error: {
					code: 'access_denied',
					message: 'One or more attachments are unavailable'
				}
			},
			{
				name: 'a session read failure once access passes',
				setup: () => undefined,
				sessionRows: [SESSION_ROW, { ...SESSION_ROW }],
				sessionId: SESSION_ID,
				error: { code: 'database_error', message: 'Worker session lookup failed' }
			},
			{
				name: 'a missing session once access passes',
				setup: () => undefined,
				sessionRows: [],
				sessionId: SESSION_ID,
				error: { code: 'session_conflict', message: 'Worker session is unavailable' }
			}
		])('rejects $name before any turn or snapshot exists', async (scenario) => {
			scenario.setup();
			const userClient = tokenUserClient('project:v1:2', 'project:v1:2');
			const serviceClient = serviceClientWithTables({
				chat_sessions: scenario.sessionRows ?? [],
				chat_messages: [],
				chat_message_attachments: [],
				chat_tool_executions: []
			});

			await expect(
				prepareAgenticChatWorkerAdmission({
					userClient: userClient as never,
					serviceClient: serviceClient as never,
					userId: USER_ID,
					command: command({
						context: PROJECT_CONTEXT,
						sessionId: scenario.sessionId
					}) as never,
					lease: LEASE,
					dependencies: dependencies()
				})
			).rejects.toMatchObject(scenario.error);

			// Let any read that raced the failure finish: it must publish nothing.
			await flushMacrotask();
			expect(mocks.runAfterResponse).not.toHaveBeenCalled();
			expect(serviceClient.upsert).not.toHaveBeenCalled();
			expect(userClient.rpc.mock.calls.length).toBeLessThanOrEqual(1);
		});
	});
});

// Tasker 178: a long paste stays readable for the whole chat. Fictional fixtures only.
describe('saved texts in worker admission', () => {
	const PASTE_ID = 'e9000000-0000-4000-8000-000000000001';
	const pasteBody = `Fictional field notes on the Quillmere breakwater. ${'Night crew, tide table, block counts. '.repeat(45)}`;

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.checkDailyBriefAccess.mockResolvedValue({ allowed: true });
		mocks.checkProjectAccess.mockResolvedValue({ allowed: true });
		mocks.loadValidatedChatAttachments.mockResolvedValue({ attachments: [], assets: [] });
		mocks.inspectPreparedAdmissionLease.mockResolvedValue({ hit: false, reason: 'ineligible' });
		mocks.inspectPreparedPromptAdmissionLineage.mockResolvedValue(null);
		mocks.inspectPreparedPromptForWorkerAdmission.mockResolvedValue({
			hit: false,
			reason: 'missing_key'
		});
		mocks.resolveFastChatTurnPreparation.mockReturnValue({
			sessionMetadata: { trusted: true },
			pendingTurnContract: null,
			priorDomainIds: [],
			priorOutcomeCardIds: [],
			turnDomainSensing: null,
			cacheKey: 'v2|global|none|none|none',
			cachedContext: undefined,
			bypassContextCacheForShiftHint: false,
			selectedSurfaceProfile: 'global',
			tools: toolDefinitions(['get_project_overview'])
		});
		mocks.loadFastChatPromptContext.mockResolvedValue({
			contextType: 'global',
			entityId: null,
			projectId: null,
			data: { source: 'server' }
		});
		mocks.buildLitePromptEnvelope.mockReturnValue({
			promptVariant: 'lite',
			systemPrompt: 'Trusted system prompt',
			sections: [{ id: 'identity', content: 'Trusted section' }],
			contextInventory: { focus: { contextType: 'global' } },
			toolsSummary: null
		});
		mocks.applyActiveDomainSignalsOverlay.mockImplementation((input) => input);
		mocks.buildPendingTurnContractSystemMessage.mockReturnValue(null);
	});

	function savedRow(): ChatSavedTextRowV1 {
		return {
			id: 'ea000000-0000-4000-8000-000000000001',
			created_at: '2026-08-03T09:00:00.000Z',
			session_id: SESSION_ID,
			user_id: USER_ID,
			message_id: PASTE_ID,
			ordinal: 1,
			source_kind: 'pasted_text',
			file_names: [],
			asset_id: null,
			char_count: pasteBody.length,
			content_sha256: 'f'.repeat(64),
			parts: [{ n: 1, start: 0, end: pasteBody.length, title: 'Fictional field notes' }],
			label: 'Field notes for episode 3',
			contains: 'Crew names and block counts.',
			label_kind: 'notes',
			label_status: 'labelled',
			labelled_at: '2026-08-03T09:00:05.000Z'
		};
	}

	/** The paste, then nine short messages: compressed history with the paste out of the tail. */
	function chatClient(pasteMetadata: unknown = null) {
		const messages = Array.from({ length: 10 }, (_, i) => ({
			id: i === 0 ? PASTE_ID : `e8000000-0000-4000-8000-00000000000${i}`,
			session_id: SESSION_ID,
			user_id: USER_ID,
			role: i % 2 === 0 ? 'user' : 'assistant',
			content: i === 0 ? pasteBody : `message ${i + 1}`,
			metadata: i === 0 ? pasteMetadata : null,
			created_at: `2026-08-03T10:${String(i).padStart(2, '0')}:00.000Z`
		}));
		return serviceClientWithTables({
			chat_sessions: [
				{
					id: SESSION_ID,
					user_id: USER_ID,
					context_type: 'global',
					entity_id: null,
					summary: null,
					agent_metadata: {}
				}
			],
			chat_messages: messages,
			chat_message_attachments: [],
			chat_tool_executions: []
		});
	}

	async function admit(params: {
		rows: ChatSavedTextRowV1[];
		message?: string;
		attachedFiles?: unknown;
		pasteMetadata?: unknown;
	}) {
		const loadChatSavedTexts = vi.fn(async () => params.rows);
		const saveChatSavedText = vi.fn(async () => null);
		const enqueueSavedTextLabel = vi.fn(async () => undefined);
		const result = await prepareAgenticChatWorkerAdmission({
			userClient: {} as never,
			serviceClient: chatClient(params.pasteMetadata) as never,
			userId: USER_ID,
			command: command({
				sessionId: SESSION_ID,
				message: params.message ?? 'What did the night crew count?',
				...(params.attachedFiles === undefined
					? {}
					: { attachedFiles: params.attachedFiles })
			}) as never,
			lease: {
				decisionId: DECISION_ID,
				mode: 'worker_realtime',
				contractVersion: 'agentic_chat_worker_v1'
			},
			dependencies: {
				...dependencies(),
				hasActiveEmailConnection: async () => false,
				loadChatSavedTexts,
				saveChatSavedText,
				enqueueSavedTextLabel
			}
		});
		const toolNames = (
			result.args.p_artifact_prepared as { toolSurface: { toolNames: string[] } }
		).toolSurface.toolNames;
		const history = result.args.p_artifact_history as Array<{
			role: string;
			content: string;
			sourceMessageId: string | null;
		}>;
		const situation =
			mocks.applyActiveDomainSignalsOverlay.mock.calls.at(-1)?.[1]?.turnSituation;
		return {
			result,
			toolNames,
			history,
			situation,
			loadChatSavedTexts,
			saveChatSavedText,
			enqueueSavedTextLabel
		};
	}

	it("gives a chat with no saved text today's tool list, history, and rules", async () => {
		const none = await admit({ rows: [] });
		expect(none.loadChatSavedTexts).toHaveBeenCalledOnce();
		expect(none.toolNames).toEqual(['get_project_overview']);
		expect(JSON.stringify(none.history)).not.toContain('Saved in this chat.');
		// With no row the paste is still today's newest long message, kept whole.
		expect(none.history.some((m) => m.content === pasteBody)).toBe(true);
		expect(none.situation).not.toHaveProperty('longMessageSaved');
	});

	it('mounts the read tool and shows a small saved text whole once it leaves view', async () => {
		const on = await admit({ rows: [savedRow()] });
		expect(on.loadChatSavedTexts).toHaveBeenCalledOnce();
		expect(on.loadChatSavedTexts).toHaveBeenCalledWith(
			expect.objectContaining({ sessionId: SESSION_ID, userId: USER_ID })
		);
		expect(on.toolNames).toEqual(['get_project_overview', 'read_saved_text']);
		const note = on.history[0]!;
		expect(note.role).toBe('system');
		expect(note.sourceMessageId).toBeNull();
		// The no-wait step: the paste rides the memory note whole, taken from the loaded window.
		expect(note.content).toContain('Saved in this chat, shown in full below.');
		expect(note.content).toContain(`<saved_text ref="S1">\n${pasteBody}\n</saved_text>`);
		expect(note.content).toContain('S1 | pasted text');
		expect(note.content).not.toContain('Read: read_saved_text');
		// The message itself is not repeated as a history message.
		expect(on.history.some((m) => m.content === pasteBody)).toBe(false);
		// The row exists, so nothing is healed.
		expect(on.saveChatSavedText).not.toHaveBeenCalled();
		// A short question gets no paste-turn line.
		expect(on.situation).not.toHaveProperty('longMessageSaved');
	});

	it('keeps the card for a saved text too long to ride whole', async () => {
		const on = await admit({ rows: [{ ...savedRow(), char_count: 9_000 }] });
		const note = on.history[0]!.content;
		expect(note).toContain('S1 | pasted text | 9,000 characters');
		expect(note).toContain('Label: "Field notes for episode 3"');
		expect(note).not.toContain('<saved_text ref="S1">');
		expect(on.history.some((m) => m.content === pasteBody)).toBe(false);
	});

	it('queues a label again for a row still pending three minutes after its save', async () => {
		const stale = {
			...savedRow(),
			label: null,
			contains: null,
			label_kind: null,
			label_status: 'pending' as const,
			labelled_at: null,
			created_at: new Date(NOW - 10 * 60_000).toISOString()
		};
		const on = await admit({ rows: [stale] });
		expect(on.enqueueSavedTextLabel).toHaveBeenCalledOnce();
		expect(mocks.runAfterResponse).toHaveBeenCalledWith(
			expect.any(Promise),
			'agentic chat saved text label retry'
		);
		const fresh = await admit({
			rows: [{ ...stale, created_at: new Date(NOW - 60_000).toISOString() }]
		});
		expect(fresh.enqueueSavedTextLabel).not.toHaveBeenCalled();
	});

	it('leaves the tool list alone in a chat with no saved text yet', async () => {
		const on = await admit({ rows: [] });
		expect(on.toolNames).toEqual(['get_project_overview']);
	});

	it('heals a long message that has no row, after the response', async () => {
		const on = await admit({ rows: [] });
		expect(on.saveChatSavedText).toHaveBeenCalledOnce();
		expect(on.saveChatSavedText).toHaveBeenCalledWith(
			expect.objectContaining({ messageId: PASTE_ID, userId: USER_ID, content: pasteBody })
		);
		expect(mocks.runAfterResponse).toHaveBeenCalledWith(
			expect.any(Promise),
			'agentic chat saved text self-heal'
		);
	});

	const SURVEY_ID = 'ea100000-0000-4000-8000-000000000001';
	const attachedFiles = [
		{ name: 'crew-roster.csv', kind: 'document' },
		{ name: 'breakwater-survey.pdf', kind: 'pdf', assetId: SURVEY_ID }
	];

	it('stores the attached files in the message metadata, outside the request hash', async () => {
		const withFiles = await admit({
			rows: [],
			message: pasteBody,
			attachedFiles
		});
		const without = await admit({ rows: [], message: pasteBody });
		expect(withFiles.result.args.p_user_message_metadata).toMatchObject({
			attached_files: [
				{ name: 'crew-roster.csv', kind: 'document' },
				{ name: 'breakwater-survey.pdf', kind: 'pdf', asset_id: SURVEY_ID }
			]
		});
		expect(without.result.args.p_user_message_metadata).not.toHaveProperty('attached_files');
		// A resend of the same turn matches whether or not the list rode along.
		expect(withFiles.result.args.p_request_hash).toBe(without.result.args.p_request_hash);
	});

	it('heals an attached-file message with its names and PDF file id from the stored metadata', async () => {
		const on = await admit({
			rows: [],
			pasteMetadata: {
				attached_files: [
					{ name: 'breakwater-survey.pdf', kind: 'pdf', asset_id: SURVEY_ID }
				]
			}
		});
		expect(on.saveChatSavedText).toHaveBeenCalledWith(
			expect.objectContaining({
				messageId: PASTE_ID,
				sourceKind: 'attached_file',
				fileNames: ['breakwater-survey.pdf'],
				assetId: SURVEY_ID
			})
		);
	});

	it('heals a message with malformed attached-file metadata as pasted text', async () => {
		const on = await admit({
			rows: [],
			pasteMetadata: { attached_files: [{ name: 'breakwater-survey.pdf', kind: 'scan' }] }
		});
		expect(on.saveChatSavedText).toHaveBeenCalledWith(
			expect.objectContaining({
				messageId: PASTE_ID,
				sourceKind: 'pasted_text',
				fileNames: [],
				assetId: null
			})
		);
	});

	it('adds the paste-turn line when this message is long', async () => {
		const on = await admit({ rows: [], message: pasteBody });
		expect(on.situation).toMatchObject({ longMessageSaved: true });
		const short = await admit({
			rows: [],
			message: 'a'.repeat(1_499)
		});
		expect(short.situation).not.toHaveProperty('longMessageSaved');
	});
});
