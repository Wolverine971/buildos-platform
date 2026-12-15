// packages/agentic-chat-runtime/src/loop/turn-contract.test.ts
import { describe, expect, it } from 'vitest';
import type { ChatToolCall, ChatToolResult } from '@buildos/shared-types';
import type { FastToolExecution } from './shared';
import {
	AGENTIC_CHAT_STANDARD_CONTROL_TOOL_DEFINITIONS_V1,
	buildFastChatPendingTurnContract,
	buildPendingTurnContractSystemMessage,
	isPendingTurnContractSystemMessage,
	deriveImplicitTurnContract,
	executeCancelTurnContract,
	executeAgenticChatStandardControlToolV1,
	executeDeclareReadOnlyTurn,
	executeDeclareTurnContract,
	executeRequestTurnClarification,
	extractDeclaredTurnContract,
	mergeTurnContracts,
	describeDeclaredTurnContractIssues,
	parseDeclaredTurnContract,
	readFastChatPendingTurnContract,
	resolveTurnContractFromExecutions,
	resolveTurnContractOutcome,
	serializeTurnContractForDeclaration,
	bindTurnContractLabels,
	titleKey,
	type TurnContract,
	type TurnContractOutcome
} from './turn-contract';
import { buildWriteLedger } from './write-ledger';

function call(name: string, args: Record<string, unknown>, id = `${name}-1`): ChatToolCall {
	return {
		id,
		type: 'function',
		function: { name, arguments: JSON.stringify(args) }
	};
}

function execution(
	name: string,
	args: Record<string, unknown>,
	result: Partial<ChatToolResult> = {},
	id?: string
): FastToolExecution {
	const toolCall = call(name, args, id ?? `${name}-${JSON.stringify(args)}`);
	return {
		toolCall,
		result: {
			tool_call_id: toolCall.id,
			success: true,
			result: {},
			...result
		}
	};
}

describe('semantic turn contracts', () => {
	it('fulfills an implicit create after a failed attempt and successful retry', () => {
		const args = { project_id: 'project-1', title: 'Send proofs' };
		const failed = execution(
			'create_onto_task',
			args,
			{ success: false, error: 'Write failed' },
			'attempt'
		);
		const saved = execution(
			'create_onto_task',
			args,
			{
				result: { task: { id: 'task-1', title: args.title } }
			},
			'retry'
		);
		const toolExecutions = [failed, saved];
		const ledger = buildWriteLedger(toolExecutions);
		expect(ledger[0]?.entityId).toBeUndefined();
		expect(ledger[1]?.entityId).toBe('task-1');
		const contract = deriveImplicitTurnContract(toolExecutions);
		expect(contract?.outcomes).toHaveLength(1);
		expect(contract?.outcomes[0]?.targetIds).toEqual([]);
		expect(resolveTurnContractOutcome({ contract, toolExecutions }).fulfilled).toBe(true);
		expect(
			resolveTurnContractOutcome({
				contract: deriveImplicitTurnContract([failed]),
				toolExecutions: [failed]
			}).fulfilled
		).toBe(false);
	});

	it('counts a new document once and checks the exact task link separately', () => {
		const doc = execution(
			'create_onto_document',
			{ title: 'Script' },
			{ result: { document: { id: 'doc-1', title: 'Script' } } }
		);
		const link = (id: string) =>
			execution('create_task_document', { task_id: id, document_id: 'doc-1' });
		const contract = parseDeclaredTurnContract({
			outcomes: [
				{ action: 'create', entity_kind: 'document', minimum_successful_effects: 1 },
				{
					action: 'link',
					entity_kind: 'relationship',
					minimum_successful_effects: 1,
					changes: [
						{ field: 'src_id', value: 'task-1' },
						{ field: 'dst_id', value: 'doc-1' },
						{ field: 'rel', value: 'task_has_document' }
					]
				}
			]
		});
		expect(contract).not.toBeNull();
		const fulfilled = (toolExecutions: FastToolExecution[]) =>
			resolveTurnContractOutcome({ contract, toolExecutions }).fulfilled;
		expect(buildWriteLedger([doc, link('task-1')]).map((e) => e.action)).toEqual([
			'create',
			'link'
		]);
		expect(fulfilled([doc, link('task-1')])).toBe(true);
		expect(fulfilled([doc, link('task-2')])).toBe(false);
		expect(fulfilled([link('task-1')])).toBe(false);
	});

	it('proves state aliases from state_key and ignores routing-only paste fields', () => {
		const contract = parseDeclaredTurnContract({
			outcomes: [
				{
					action: 'update',
					entity_kind: 'document',
					target_ids: ['doc-1'],
					required_fields: ['content', 'state'],
					changes: [{ field: 'state', value: 'ready' }]
				}
			]
		});
		expect(contract?.outcomes[0]?.requiredFields).toContain('state_key');
		const saved = (state_key: string) =>
			execution('update_onto_document', {
				document_id: 'doc-1',
				state_key,
				content: 'A',
				content_source: 'user_verbatim'
			});
		expect(buildWriteLedger([saved('ready')])[0]?.changedFields).toEqual(
			expect.arrayContaining(['state_key', 'content'])
		);
		expect(buildWriteLedger([saved('ready')])[0]?.changedFields).not.toContain(
			'content_source'
		);
		expect(
			resolveTurnContractOutcome({ contract, toolExecutions: [saved('ready')] }).fulfilled
		).toBe(true);
		expect(
			resolveTurnContractOutcome({ contract, toolExecutions: [saved('draft')] }).fulfilled
		).toBe(false);
	});

	it('requires a successful knowledge save, never a failed call or an unrelated document', () => {
		const contract = parseDeclaredTurnContract({
			outcomes: [{ action: 'set', entity_kind: 'knowledge', minimum_successful_effects: 1 }]
		});
		expect(contract).not.toBeNull();
		const saved = execution(
			'record_knowledge',
			{ facts: [{ value: 'Blue' }] },
			{ result: { knowledge: { entities: [], facts: { added: 1 } } } }
		);
		expect(resolveTurnContractOutcome({ contract, toolExecutions: [saved] }).fulfilled).toBe(
			true
		);
		const failed = execution('record_knowledge', {}, { success: false, error: 'No write' });
		expect(
			resolveTurnContractOutcome({
				contract,
				toolExecutions: [failed, execution('create_onto_document', {})]
			}).fulfilled
		).toBe(false);
	});

	it('does not invent create identities from any argument, including an entity id', () => {
		const writes = [
			execution('create_onto_task', {
				task_id: 'claimed-id',
				project_id: 'project-1',
				title: 'Task'
			}),
			execution('create_task_document', { task_id: 'parent-task', title: 'Notes' })
		];
		for (const entry of buildWriteLedger(writes)) expect(entry.entityId).toBeUndefined();
	});

	it.each([
		['update_onto_task', { project_id: 'project-1', document_id: 'doc-1' }, undefined],
		['update_onto_task', { task_id: 'task-1', project_id: 'project-1' }, 'task-1'],
		['update_onto_table_rows', { table_id: 'table-1', project_id: 'project-1' }, 'table-1'],
		['unlink_onto_edge', { edge_id: 'edge-1', project_id: 'project-1' }, 'edge-1']
	])('takes only the entity identity for %s', (name, args, expected) => {
		const [entry] = buildWriteLedger([execution(name, args)]);
		expect(entry?.entityId).toBe(expected);
	});

	it('does not credit a shared-document confirmation preview as a saved edit', () => {
		const args = { document_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: 'New title' };
		const preview = execution('update_onto_document', args, {
			result: {
				status: 'confirmation_required',
				confirmation_kind: 'shared_document_edit_v1',
				requires_user_action: true
			}
		});
		expect(buildWriteLedger([preview])).toEqual([]);
		const saved = execution('update_onto_document', args, {
			result: { document: { id: args.document_id, title: args.title } }
		});
		expect(buildWriteLedger([preview, saved])).toMatchObject([
			{ status: 'success', entityId: args.document_id }
		]);
	});
	it('does not turn a rejected proposal into extra unfinished work after its correction saves', () => {
		const src = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
		const dst = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
		const rejected = execution(
			'link_onto_entities',
			{
				src_kind: 'task',
				src_label: 'A',
				dst_kind: 'task',
				dst_label: 'B',
				rel: 'depends_on'
			},
			{
				success: false,
				result: { execution_status: 'not_executed', failure_kind: 'validation' },
				error: 'Unsupported labels'
			}
		);
		const saved = execution(
			'link_onto_entities',
			{
				src_kind: 'task',
				src_id: src,
				dst_kind: 'task',
				dst_id: dst,
				rel: 'depends_on'
			},
			{ result: { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' } }
		);
		const toolExecutions = [rejected, saved];
		const contract = deriveImplicitTurnContract(toolExecutions);
		expect(contract?.outcomes).toHaveLength(1);
		expect(buildWriteLedger(toolExecutions)).toHaveLength(1);
		expect(resolveTurnContractOutcome({ contract, toolExecutions }).fulfilled).toBe(true);
		// Genuine failed adapter writes remain visible and cannot be erased by prose.
		const failed = { ...rejected, result: { ...rejected.result, result: null } };
		expect(buildWriteLedger([failed])).toMatchObject([{ status: 'failure' }]);
	});

	it.each(['duration_minutes', 'props.duration_minutes'])(
		'verifies nested task estimates declared as %s',
		(field) => {
			const taskId = 'cf2f0470-78c1-4a93-b29a-e3d727f2b0e7';
			const contract = parseDeclaredTurnContract({
				outcomes: [
					{
						action: 'update',
						entity_kind: 'task',
						target_ids: [taskId],
						changes: [
							{ field: 'due_at', value: '2026-09-22' },
							{ field, value: '120' }
						]
					}
				]
			});
			const saved = (duration: unknown, id = taskId, success = true) =>
				execution(
					'update_onto_task',
					{
						task_id: id,
						due_at: '2026-09-22',
						props: { duration_minutes: 120 },
						calendar_sync: 'none'
					},
					{
						success,
						result: {
							task: {
								id,
								due_at: '2026-09-23T03:59:59+00:00',
								props: { duration_minutes: duration }
							}
						}
					}
				);
			expect(
				resolveTurnContractOutcome({ contract, toolExecutions: [saved(120)] }).fulfilled
			).toBe(true);
			for (const candidate of [
				saved(90),
				saved(undefined),
				saved(120, 'other-task'),
				saved(120, taskId, false)
			]) {
				expect(
					resolveTurnContractOutcome({ contract, toolExecutions: [candidate] }).fulfilled
				).toBe(false);
			}
			for (const later of [saved(90), saved(undefined)]) {
				expect(
					resolveTurnContractOutcome({ contract, toolExecutions: [saved(120), later] })
						.fulfilled
				).toBe(false);
			}
		}
	);
	it('reads a relationship the checklist calls "set" or "create" as a link', () => {
		// The live checklist from 2026-12-15: every link saved, the turn closed as unfinished.
		const creates = ['cabinets', 'permit'].map((label) => ({
			action: 'create',
			entity_kind: 'task',
			label,
			changes: [{ field: 'title', value: label }],
			minimum_successful_effects: 1
		}));
		for (const action of ['set', 'create']) {
			const notes: string[] = [];
			const contract = parseDeclaredTurnContract(
				{
					outcomes: [
						...creates,
						{
							action,
							entity_kind: 'relationship',
							src_label: 'cabinets',
							dst_label: 'permit',
							changes: [{ field: 'rel', value: 'depends_on' }],
							description: 'Record cabinets depending on permit requirements.',
							minimum_successful_effects: 1
						}
					]
				},
				undefined,
				notes
			);
			expect(contract?.outcomes[2]).toMatchObject({
				action: 'link',
				srcLabel: 'cabinets',
				dstLabel: 'permit'
			});
			expect(notes.join(' ')).toContain('was read as link');
			const writes = [
				...['cabinets', 'permit'].map((title) =>
					execution(
						'create_onto_task',
						{ title },
						{ result: { task: { id: `id-${title}`, title } } }
					)
				),
				execution(
					'link_onto_entities',
					{
						src_kind: 'task',
						src_id: 'id-cabinets',
						dst_kind: 'task',
						dst_id: 'id-permit',
						rel: 'depends_on'
					},
					{ result: { edge_id: 'edge-1' } }
				)
			];
			expect(resolveTurnContractOutcome({ contract, toolExecutions: writes }).fulfilled).toBe(
				true
			);
			expect(
				resolveTurnContractOutcome({ contract, toolExecutions: writes.slice(0, 2) })
					.fulfilled
			).toBe(false);
		}
		// Other kinds keep their own meaning of "set".
		expect(
			parseDeclaredTurnContract({
				outcomes: [
					{ action: 'set', entity_kind: 'calendar', minimum_successful_effects: 1 }
				]
			})?.outcomes[0]?.action
		).toBe('set');
	});
	it('requires all five creates and the three exact directed dependencies, including on retry', () => {
		const titles = [
			'Permits',
			'Order cabinets',
			'Install cabinets',
			'Kitchen inspection',
			'Bathroom inspection'
		];
		const creates = titles.map((title, i) => ({
			action: 'create',
			entity_kind: 'task',
			label: `task${i}`,
			changes: [{ field: 'title', value: title }],
			minimum_successful_effects: 1
		}));
		const pairs = [
			[2, 1],
			[3, 2],
			[4, 0]
		];
		const links = pairs.map(([src, dst]) => ({
			action: 'link',
			entity_kind: 'relationship',
			src_label: `task${src}`,
			dst_label: `task${dst}`,
			changes: [{ field: 'rel', value: 'depends_on' }],
			minimum_successful_effects: 1
		}));
		const contract = parseDeclaredTurnContract({ outcomes: [...creates, ...links] });
		expect(contract).not.toBeNull();
		expect(parseDeclaredTurnContract(serializeTurnContractForDeclaration(contract!))).toEqual(
			contract
		);
		const createExecutions = titles.map((title, i) =>
			execution(
				'create_onto_task',
				{ title },
				{ result: { task: { id: `task-id-${i}`, title } } }
			)
		);
		const link = (src: number, dst: number, rel = 'depends_on', success = true) =>
			execution(
				'link_onto_entities',
				{
					src_kind: 'task',
					src_id: `task-id-${src}`,
					dst_kind: 'task',
					dst_id: `task-id-${dst}`,
					rel
				},
				{ success, result: { edge_id: `edge-${src}-${dst}` } }
			);
		const edges = pairs.map(([src, dst]) => link(src!, dst!));
		const resolve = (writes: FastToolExecution[]) =>
			resolveTurnContractOutcome({ contract, toolExecutions: writes });
		expect(resolve([...createExecutions, ...edges]).fulfilled).toBe(true);
		expect(resolve([...createExecutions, ...edges, ...edges]).fulfilled).toBe(true);
		for (const last of [
			link(0, 4),
			link(4, 0, 'related_to'),
			link(4, 0, 'depends_on', false),
			edges[0]!
		]) {
			const partial = resolve([...createExecutions, ...edges.slice(0, 2), last]);
			expect(partial.fulfilled).toBe(false);
			expect(partial.outcomes.filter((outcome) => outcome.fulfilled)).toHaveLength(7);
		}
		expect(resolve([...createExecutions.slice(1), ...edges]).fulfilled).toBe(false);
	});
	it.each([
		{ src_label: 'unknown', dst_label: 'second' },
		{ src_label: 'first', dst_label: 'first' },
		{ src_label: 'first', dst_label: 'second', minimum_successful_effects: 2 },
		{ src_label: 'first' },
		{ src_label: 'first', dst_label: 'second', changes: [] },
		{
			src_label: 'first',
			dst_label: 'second',
			changes: [
				{ field: 'rel', value: 'depends_on' },
				{ field: 'src_id', value: 'invented-id' }
			]
		}
	])('rejects malformed endpoint references %j', (overrides) => {
		const contract = parseDeclaredTurnContract({
			outcomes: [
				...['first', 'second'].map((label) => ({
					action: 'create',
					entity_kind: 'task',
					label,
					changes: [{ field: 'title', value: label }]
				})),
				{
					action: 'link',
					entity_kind: 'relationship',
					changes: [{ field: 'rel', value: 'depends_on' }],
					...overrides
				}
			]
		});
		expect(contract).toBeNull();
	});
	it('serializes normalized contracts back to the provider declaration schema', () => {
		const contract = parseDeclaredTurnContract({
			summary: 'Move the beta task to Friday.',
			outcomes: [
				{
					action: 'schedule',
					entity_kind: 'task',
					target_ids: ['41000000-0000-4000-8000-000000000041'],
					changes: [{ field: 'due_at', value: '2026-09-04T15:00:00-04:00' }],
					minimum_successful_effects: 1
				}
			]
		});
		if (!contract) throw new Error('Expected a valid contract');

		const declaration = serializeTurnContractForDeclaration(contract);

		expect(declaration).toEqual({
			summary: 'Move the beta task to Friday.',
			outcomes: [
				{
					id: 'outcome_1',
					action: 'schedule',
					entity_kind: 'task',
					target_ids: ['41000000-0000-4000-8000-000000000041'],
					required_fields: ['due_at'],
					changes: [{ field: 'due_at', value: '2026-09-04T15:00:00-04:00' }],
					minimum_successful_effects: 1
				}
			]
		});
		expect(JSON.stringify(declaration)).not.toContain('entityKind');
		expect(parseDeclaredTurnContract(declaration)).toEqual(contract);
	});

	it('canonicalizes task-shaped goal fields to the goal persistence vocabulary', () => {
		const contract = parseDeclaredTurnContract({
			outcomes: [
				{
					action: 'create',
					entity_kind: 'goal',
					required_fields: ['title', 'project_id', 'due_at'],
					changes: [
						{ field: 'title', value: 'Publish the first three episodes' },
						{ field: 'due_at', value: '2026-09-15' }
					],
					minimum_successful_effects: 1
				}
			]
		});
		if (!contract) throw new Error('Expected a valid goal contract');

		// project_id is scope, not a field (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F07).
		expect(serializeTurnContractForDeclaration(contract)).toEqual({
			outcomes: [
				{
					id: 'outcome_1',
					action: 'create',
					entity_kind: 'goal',
					target_ids: [],
					required_fields: ['name', 'target_date'],
					changes: [
						{ field: 'name', value: 'Publish the first three episodes' },
						{ field: 'target_date', value: '2026-09-15' }
					],
					minimum_successful_effects: 1
				}
			]
		});
	});

	it.each([
		['create', 'task', { required_fields: ['title', 'project_id'] }],
		['create', 'document', { required_fields: ['project_id'] }],
		[
			'update',
			'task',
			{
				target_ids: ['41000000-0000-4000-8000-000000000041'],
				required_fields: ['due_at', 'projectId'],
				changes: [{ field: 'project_id', value: '51000000-0000-4000-8000-000000000051' }]
			}
		]
	] as const)(
		'drops project_id from required_fields and changes on a %s %s and says so',
		(action, entityKind, overrides) => {
			const args = {
				outcomes: [
					{ action, entity_kind: entityKind, minimum_successful_effects: 1, ...overrides }
				]
			};
			expect(describeDeclaredTurnContractIssues(args)).toEqual([]);
			const notes: string[] = [];
			const contract = parseDeclaredTurnContract(args, undefined, notes);
			expect(contract?.outcomes[0]?.requiredFields).not.toContain('project_id');
			expect(contract?.outcomes[0]?.changes ?? []).not.toContainEqual(
				expect.objectContaining({ field: 'project_id' })
			);
			expect(notes).toEqual([expect.stringContaining('project_id was dropped')]);
			const declared = executeAgenticChatStandardControlToolV1({
				toolName: 'declare_turn_contract',
				arguments: args
			});
			expect(declared.success).toBe(true);
			expect(declared.result).toMatchObject({
				status: 'declared',
				normalization_notes: [expect.stringContaining('project_id was dropped')]
			});
		}
	);

	it('reports no normalization notes on a clean declaration', () => {
		const declared = executeAgenticChatStandardControlToolV1({
			toolName: 'declare_turn_contract',
			arguments: {
				outcomes: [
					{
						action: 'update',
						entity_kind: 'task',
						target_ids: ['41000000-0000-4000-8000-000000000041'],
						changes: [{ field: 'due_at', value: '2026-09-22' }],
						minimum_successful_effects: 1
					}
				]
			}
		});
		expect(declared.success).toBe(true);
		expect(declared.result).not.toHaveProperty('normalization_notes');
	});

	it.each(['name', 'title'])(
		'binds labelled goals using canonical names supplied as %s',
		(field) => {
			const goals = [
				{ id: 'goal-a', label: 'launch', name: 'Publish three episodes' },
				{ id: 'goal-b', label: 'audience', name: 'Reach one hundred listeners' }
			];
			const contract = parseDeclaredTurnContract({
				outcomes: goals.map((goal) => ({
					action: 'create',
					entity_kind: 'goal',
					label: goal.label,
					changes: [{ field, value: goal.name }],
					minimum_successful_effects: 1
				}))
			});
			expect(contract).not.toBeNull();
			const ledger = buildWriteLedger(
				[...goals].reverse().map((goal) =>
					execution(
						'create_onto_goal',
						{ name: goal.name },
						{
							result: { goal: { id: goal.id, name: goal.name } }
						}
					)
				)
			);
			expect(Object.fromEntries(bindTurnContractLabels(contract, ledger))).toEqual({
				launch: 'goal-a',
				audience: 'goal-b'
			});
		}
	);

	it('drops the label from a labelled goal without its declared name instead of rejecting it', () => {
		const notes: string[] = [];
		const contract = parseDeclaredTurnContract(
			{ outcomes: [{ action: 'create', entity_kind: 'goal', label: 'launch' }] },
			undefined,
			notes
		);
		expect(contract?.outcomes[0]).toMatchObject({ action: 'create', entityKind: 'goal' });
		expect(contract?.outcomes[0]).not.toHaveProperty('label');
		expect(notes).toEqual([expect.stringContaining('must declare its name in changes')]);
	});

	// The shell validator rejects any project outcome that carries changes, so
	// the generic "declare its title in changes" note told the model to do the
	// one thing that guarantees rejection. Cases 1 and 2 of the 2026-09-10
	// browser rerun oscillated between the two rules until the repair budget
	// ran out and no project was ever created. The note must never ask for a
	// change on a project outcome.
	it('drops a labelled project create without asking for a title change', () => {
		const notes: string[] = [];
		const contract = parseDeclaredTurnContract(
			{
				outcomes: [
					{
						action: 'create',
						entity_kind: 'project',
						label: 'cedar',
						minimum_successful_effects: 1
					}
				]
			},
			undefined,
			notes
		);
		expect(contract?.outcomes[0]).toMatchObject({
			action: 'create',
			entityKind: 'project'
		});
		expect(contract?.outcomes[0]).not.toHaveProperty('label');
		expect(notes).toHaveLength(1);
		expect(notes[0]).toContain('cannot be referenced by another outcome');
		// The contradiction itself: never tell a project outcome to add changes.
		expect(notes[0]).not.toContain('in changes');
	});

	it('leaves a project outcome with no changes for the shell validator', () => {
		const contract = parseDeclaredTurnContract({
			outcomes: [
				{
					action: 'create',
					entity_kind: 'project',
					label: 'cedar',
					minimum_successful_effects: 1
				}
			]
		});
		expect(contract?.outcomes[0]?.changes ?? []).toEqual([]);
		expect(contract?.outcomes[0]?.requiredFields ?? []).toEqual([]);
	});

	it('reports the canonical name field for an unbound labelled goal', () => {
		const contract = parseDeclaredTurnContract({
			outcomes: [
				{
					action: 'create',
					entity_kind: 'goal',
					label: 'launch',
					changes: [{ field: 'name', value: 'Publish three episodes' }]
				}
			]
		});
		expect(resolveTurnContractOutcome({ contract, toolExecutions: [] })).toMatchObject({
			fulfilled: false,
			outcomes: [{ missingRequiredFields: ['name'] }]
		});
	});

	it('never binds a labelled goal to a document parent with the same name', () => {
		const contract = parseDeclaredTurnContract({
			outcomes: [
				{
					action: 'create',
					entity_kind: 'goal',
					label: 'launch',
					changes: [{ field: 'name', value: 'Publish three episodes' }]
				}
			]
		});
		const ledger = [
			{
				toolName: 'move_document_in_tree',
				status: 'success' as const,
				action: 'move',
				entityKind: 'document',
				entityId: 'doc-a',
				parentId: 'parent-doc',
				parentTitle: 'Publish three episodes',
				parentCreated: true
			}
		];
		expect(Object.fromEntries(bindTurnContractLabels(contract, ledger))).toEqual({});
	});

	it.each([undefined, '2026-09-20', '2026-09-15'])(
		'checks labelled goal postconditions after binding its name: %s',
		(targetDate) => {
			const contract = parseDeclaredTurnContract({
				outcomes: [
					{
						action: 'create',
						entity_kind: 'goal',
						label: 'launch',
						changes: [
							{ field: 'name', value: 'Publish three episodes' },
							{ field: 'target_date', value: '2026-09-15' }
						]
					}
				]
			});
			expect(contract).not.toBeNull();
			const toolExecutions = [
				execution(
					'create_onto_goal',
					{
						name: 'Publish three episodes',
						...(targetDate ? { target_date: targetDate } : {})
					},
					{ result: { goal: { id: 'goal-a', name: 'Publish three episodes' } } }
				)
			];
			expect(resolveTurnContractOutcome({ contract, toolExecutions }).fulfilled).toBe(
				targetDate === '2026-09-15'
			);
		}
	);

	it.each([
		{ createdDate: undefined, updatedDate: '2026-09-15', fulfilled: true },
		{ createdDate: '2026-09-20', updatedDate: '2026-09-15', fulfilled: true },
		{ createdDate: '2026-09-15', updatedDate: '2026-09-20', fulfilled: false }
	])(
		'uses the final saved fields of a labelled create: %j',
		({ createdDate, updatedDate, fulfilled }) => {
			const contract = parseDeclaredTurnContract({
				outcomes: [
					{
						action: 'create',
						entity_kind: 'goal',
						label: 'launch',
						changes: [
							{ field: 'name', value: 'Publish three episodes' },
							{ field: 'target_date', value: '2026-09-15' }
						]
					}
				]
			});
			expect(contract).not.toBeNull();
			const toolExecutions = [
				execution(
					'create_onto_goal',
					{
						name: 'Publish three episodes',
						...(createdDate ? { target_date: createdDate } : {})
					},
					{ result: { goal: { id: 'goal-a', name: 'Publish three episodes' } } }
				),
				execution('update_onto_goal', { goal_id: 'goal-a', target_date: updatedDate })
			];
			expect(resolveTurnContractOutcome({ contract, toolExecutions }).fulfilled).toBe(
				fulfilled
			);
		}
	);

	it.each(['failed', 'other-id', 'other-kind', 'no-create'])(
		'does not prove a labelled create through an ineligible update: %s',
		(scenario) => {
			const contract = parseDeclaredTurnContract({
				outcomes: [
					{
						action: 'create',
						entity_kind: 'goal',
						label: 'launch',
						changes: [
							{ field: 'name', value: 'Publish three episodes' },
							{ field: 'target_date', value: '2026-09-15' }
						]
					}
				]
			});
			expect(contract).not.toBeNull();
			const toolExecutions =
				scenario === 'no-create'
					? []
					: [
							execution(
								'create_onto_goal',
								{ name: 'Publish three episodes' },
								{
									result: {
										goal: { id: 'goal-a', name: 'Publish three episodes' }
									}
								}
							)
						];
			toolExecutions.push(
				scenario === 'other-kind'
					? execution('update_onto_task', {
							task_id: 'goal-a',
							target_date: '2026-09-15'
						})
					: execution(
							'update_onto_goal',
							{
								goal_id: scenario === 'other-id' ? 'goal-b' : 'goal-a',
								target_date: '2026-09-15'
							},
							{ success: scenario !== 'failed' }
						)
			);
			expect(resolveTurnContractOutcome({ contract, toolExecutions }).fulfilled).toBe(false);
		}
	);

	it('does not fulfill extra create fields through an implicit parent binding', () => {
		const contract = parseDeclaredTurnContract({
			outcomes: [
				{
					action: 'create',
					entity_kind: 'document',
					label: 'notes',
					changes: [
						{ field: 'title', value: 'Meeting notes' },
						{ field: 'description', value: 'Decisions from team meetings' }
					]
				}
			]
		});
		expect(contract).not.toBeNull();
		const toolExecutions = [
			execution(
				'move_document_in_tree',
				{ document_id: 'doc-a', new_parent_title: 'Meeting notes' },
				{
					result: {
						parent_id: 'parent-doc',
						parent_title: 'Meeting notes',
						parent_created: true
					}
				}
			)
		];
		expect(resolveTurnContractOutcome({ contract, toolExecutions }).fulfilled).toBe(false);
	});

	it('does not count merge instructions as a saved document postcondition', () => {
		const contract = parseDeclaredTurnContract({
			outcomes: [
				{
					action: 'update',
					entity_kind: 'document',
					target_ids: ['doc-a'],
					required_fields: ['merge_instructions']
				}
			]
		});
		const toolExecutions = [
			execution('update_onto_document', {
				document_id: 'doc-a',
				content: 'New content',
				update_strategy: 'replace',
				merge_instructions: 'Tighten the introduction'
			})
		];
		expect(resolveTurnContractOutcome({ contract, toolExecutions }).fulfilled).toBe(false);
		const ledger = buildWriteLedger(toolExecutions);
		expect(ledger[0]?.changedFields).not.toContain('merge_instructions');
		expect(ledger[0]?.changedValues).not.toHaveProperty('merge_instructions');
	});

	it('accepts the canonical labelled-goal outcome shape', () => {
		// This was the worked example in the label description; the schema
		// prose no longer needs to carry it (audit 2026-09-08 F06), the shape
		// it taught still has to parse.
		const example =
			'{"action":"create","entity_kind":"goal","minimum_successful_effects":1,"label":"launch","changes":[{"field":"name","value":"Publish three episodes"}]}';
		const contract = parseDeclaredTurnContract({ outcomes: [JSON.parse(example)] });
		expect(contract).toMatchObject({
			outcomes: [
				{
					action: 'create',
					entityKind: 'goal',
					label: 'launch',
					minimumSuccessfulEffects: 1,
					changes: [{ field: 'name', value: 'Publish three episodes' }]
				}
			]
		});
	});

	it('publishes canonical schemas for every standard semantic control', () => {
		const definitions = new Map(
			AGENTIC_CHAT_STANDARD_CONTROL_TOOL_DEFINITIONS_V1.map((definition) => [
				definition.function.name,
				definition
			])
		);

		expect([...definitions.keys()]).toEqual([
			'declare_turn_contract',
			'declare_read_only_turn',
			'request_turn_clarification',
			'cancel_turn_contract'
		]);
		expect(
			definitions.get('declare_turn_contract')?.function.parameters.properties.outcomes
		).toMatchObject({ minItems: 1, maxItems: 20 });
		expect(definitions.get('request_turn_clarification')?.function.parameters.required).toEqual(
			['reason', 'question']
		);
		expect(
			definitions.get('request_turn_clarification')?.function.parameters.properties.candidates
		).toMatchObject({ minItems: 2, maxItems: 20 });
	});

	it('executes structured standard controls without a provider-specific tool-call envelope', () => {
		expect(
			executeAgenticChatStandardControlToolV1({
				toolName: 'request_turn_clarification',
				arguments: {
					reason: 'Two tasks remain plausible.',
					question: 'Should I update Alpha task or Beta task?',
					candidates: [
						{ id: 'task-alpha', label: 'Alpha task', kind: 'task' },
						{ id: 'task-beta', label: 'Beta task', kind: 'task' }
					]
				}
			})
		).toMatchObject({
			success: true,
			requiresUserAction: true,
			result: {
				status: 'clarification_required',
				requires_user_action: true,
				candidates: [
					{ id: 'task-alpha', label: 'Alpha task', kind: 'task' },
					{ id: 'task-beta', label: 'Beta task', kind: 'task' }
				]
			}
		});
		expect(
			executeAgenticChatStandardControlToolV1({
				toolName: 'declare_read_only_turn',
				arguments: { reason: '   ' }
			})
		).toEqual({
			success: false,
			result: null,
			error: 'Read-only turn declaration failed: explain why the current request commissions no durable data change.',
			requiresUserAction: false
		});
	});

	it('accepts a declared semantic outcome without tool names or curated phrases', () => {
		const toolCall = call('declare_turn_contract', {
			summary: 'Put the loose research into its requested homes',
			outcomes: [
				{
					action: 'organize',
					entity_kind: 'documents',
					target_ids: ['doc-a', 'doc-b'],
					minimum_successful_effects: 2
				}
			]
		});
		const contract = extractDeclaredTurnContract(toolCall);
		expect(contract?.outcomes[0]).toMatchObject({
			action: 'organize',
			entityKind: 'document',
			targetIds: ['doc-a', 'doc-b'],
			minimumSuccessfulEffects: 2
		});
		expect(executeDeclareTurnContract(toolCall).success).toBe(true);
	});

	it('does not treat a containing project id as the target id of a create outcome', () => {
		const contract = parseDeclaredTurnContract({
			outcomes: [
				{
					action: 'create',
					entity_kind: 'task',
					target_ids: ['project-a'],
					required_fields: ['title'],
					minimum_successful_effects: 1
				}
			]
		});

		expect(contract?.outcomes[0]?.targetIds).toEqual([]);
		expect(
			resolveTurnContractOutcome({
				contract,
				toolExecutions: [
					execution(
						'create_onto_task',
						{ project_id: 'project-a', title: 'Enterprise SSO' },
						{ result: { task: { id: 'task-new', title: 'Enterprise SSO' } } }
					)
				]
			}).fulfilled
		).toBe(true);
	});

	it('rejects a malformed declaration rather than silently weakening it', () => {
		const result = executeDeclareTurnContract(
			call('declare_turn_contract', {
				outcomes: [{ action: 'think_about', entity_kind: 'document' }]
			})
		);
		expect(result.success).toBe(false);
		expect(result.error).toContain('validation failed');
	});

	it('rejects oversized or partially invalid declarations instead of truncating them', () => {
		expect(
			executeDeclareTurnContract(
				call('declare_turn_contract', {
					outcomes: Array.from({ length: 21 }, (_, index) => ({
						action: 'update',
						entity_kind: 'task',
						minimum_successful_effects: 1,
						id: `outcome-${index}`
					}))
				})
			).success
		).toBe(false);
		expect(
			executeDeclareTurnContract(
				call('declare_turn_contract', {
					outcomes: [
						{
							action: 'update',
							entity_kind: 'task',
							target_ids: ['task-a', null],
							minimum_successful_effects: 1
						}
					]
				})
			).success
		).toBe(false);
		expect(
			executeDeclareTurnContract(
				call('declare_turn_contract', {
					outcomes: [
						{
							action: 'update',
							entity_kind: 'task',
							target_ids: ['task-a'],
							minimum_successful_effects: 2
						}
					]
				})
			).success
		).toBe(false);
	});

	it('records an explicit read-only semantic disposition without creating a durable contract', () => {
		const disposition = call('declare_read_only_turn', {
			reason: 'The user asked only for an explanation from current project data.'
		});
		expect(executeDeclareReadOnlyTurn(disposition)).toMatchObject({
			success: true,
			result: { status: 'read_only_declared' }
		});
		expect(executeDeclareReadOnlyTurn(call('declare_read_only_turn', {})).success).toBe(false);
		expect(
			resolveTurnContractFromExecutions([
				{ toolCall: disposition, result: executeDeclareReadOnlyTurn(disposition) }
			])
		).toBeNull();
	});

	it('records a clarification disposition as requiring user action without creating a contract', () => {
		const clarification = call('request_turn_clarification', {
			reason: 'More than one accessible task is a plausible referent.',
			question: 'Should I update Alpha task or Beta task?',
			candidates: [
				{ id: 'task-alpha', label: 'Alpha task', kind: 'task' },
				{ id: 'task-beta', label: 'Beta task', kind: 'task' }
			]
		});
		expect(executeRequestTurnClarification(clarification)).toMatchObject({
			success: true,
			requires_user_action: true,
			result: {
				status: 'clarification_required',
				requires_user_action: true,
				candidates: [
					{ id: 'task-alpha', label: 'Alpha task', kind: 'task' },
					{ id: 'task-beta', label: 'Beta task', kind: 'task' }
				]
			}
		});
		// The question need not repeat the labels: the host renders the
		// candidates beneath it. Requiring verbatim labels failed four live
		// clarifications in the 2026-09-04 retest, one of them fatally.
		expect(
			executeRequestTurnClarification(
				call('request_turn_clarification', {
					reason: 'Two choices.',
					question: 'Which task?',
					candidates: [
						{ id: 'task-alpha', label: 'Alpha task' },
						{ id: 'task-beta', label: 'Beta task' }
					]
				})
			)
		).toMatchObject({
			success: true,
			result: {
				status: 'clarification_required',
				question: 'Which task?',
				candidates: [
					{ id: 'task-alpha', label: 'Alpha task' },
					{ id: 'task-beta', label: 'Beta task' }
				]
			}
		});
		// A single candidate is not a choice.
		expect(
			executeRequestTurnClarification(
				call('request_turn_clarification', {
					reason: 'One choice.',
					question: 'Which task?',
					candidates: [{ id: 'task-alpha', label: 'Alpha task' }]
				})
			).success
		).toBe(false);
		expect(
			executeRequestTurnClarification(call('request_turn_clarification', { reason: 'x' }))
				.success
		).toBe(false);
		expect(
			resolveTurnContractFromExecutions([
				{
					toolCall: clarification,
					result: executeRequestTurnClarification(clarification)
				}
			])
		).toBeNull();
		expect(
			resolveTurnContractFromExecutions(
				[
					{
						toolCall: clarification,
						result: executeRequestTurnClarification(clarification)
					}
				],
				{
					version: 1,
					source: 'declared',
					outcomes: [
						{
							id: 'premature',
							action: 'update',
							entityKind: 'task',
							targetIds: [],
							requiredFields: [],
							minimumSuccessfulEffects: 1
						}
					]
				}
			)
		).toBeNull();
	});

	it('cancels a prior contract only through an explicit validated control call', () => {
		const prior: TurnContract = {
			version: 1,
			source: 'declared',
			outcomes: [
				{
					id: 'prior-write',
					action: 'update',
					entityKind: 'task',
					targetIds: ['task-a'],
					requiredFields: ['title'],
					minimumSuccessfulEffects: 1
				}
			]
		};
		const cancellationCall = call(
			'cancel_turn_contract',
			{ reason: 'The user explicitly said to stop the prior task update.' },
			'cancel-prior'
		);
		expect(executeCancelTurnContract(cancellationCall).success).toBe(true);
		expect(
			resolveTurnContractFromExecutions(
				[
					{
						toolCall: cancellationCall,
						result: executeCancelTurnContract(cancellationCall)
					}
				],
				prior
			)
		).toBeNull();
		expect(executeCancelTurnContract(call('cancel_turn_contract', {})).success).toBe(false);
	});

	it('keeps a new direct write after cancellation as an implicit contract', () => {
		const cancellationCall = call(
			'cancel_turn_contract',
			{ reason: 'The user replaced the prior commission.' },
			'cancel-prior'
		);
		const failedNewWrite = execution(
			'update_onto_task',
			{ task_id: 'task-new', title: 'Replacement title' },
			{ success: false, error: 'temporary failure' },
			'new-write'
		);
		expect(
			resolveTurnContractFromExecutions([
				{
					toolCall: cancellationCall,
					result: executeCancelTurnContract(cancellationCall)
				},
				failedNewWrite
			])
		).toMatchObject({
			source: 'implicit',
			outcomes: [{ targetIds: ['task-new'], requiredFields: ['title'] }]
		});
	});

	it('requires every targeted effect instead of one matching tool name', () => {
		const contract: TurnContract = {
			version: 1,
			source: 'declared',
			outcomes: [
				{
					id: 'organized',
					action: 'organize',
					entityKind: 'document',
					targetIds: ['doc-a', 'doc-b'],
					requiredFields: [],
					minimumSuccessfulEffects: 2
				}
			]
		};
		const oneMove = [
			execution('move_document_in_tree', {
				document_id: 'doc-a',
				new_parent_id: 'folder-a'
			})
		];
		expect(resolveTurnContractOutcome({ contract, toolExecutions: oneMove })).toMatchObject({
			fulfilled: false,
			outcomes: [{ missingTargetIds: ['doc-b'], matchedEffects: 1 }]
		});
		const bothMoves = [
			...oneMove,
			execution(
				'move_document_in_tree',
				{ document_id: 'doc-b', new_parent_id: 'folder-b' },
				{},
				'move-doc-b'
			)
		];
		expect(resolveTurnContractOutcome({ contract, toolExecutions: bothMoves }).fulfilled).toBe(
			true
		);
	});

	it('uses the reviewed minimum as cardinality within the bounded target set', () => {
		const contract = parseDeclaredTurnContract({
			outcomes: [
				{
					action: 'organize',
					entity_kind: 'document',
					target_ids: ['doc-a', 'doc-b', 'special-context-doc'],
					minimum_successful_effects: 2
				}
			]
		});
		expect(contract?.outcomes[0]?.minimumSuccessfulEffects).toBe(2);
		expect(
			resolveTurnContractOutcome({
				contract,
				toolExecutions: [
					execution('move_document_in_tree', {
						document_id: 'doc-a',
						new_parent_id: 'folder-a'
					}),
					execution('move_document_in_tree', {
						document_id: 'doc-b',
						new_parent_id: 'folder-b'
					}),
					execution('move_document_in_tree', {
						document_id: 'outside-reviewed-scope',
						new_parent_id: 'folder-c'
					})
				]
			})
		).toMatchObject({
			fulfilled: true,
			outcomes: [
				{
					matchedEffects: 2,
					missingTargetIds: ['special-context-doc']
				}
			]
		});
	});

	it('treats create and move tree placement names as one semantic postcondition', () => {
		const parsed = parseDeclaredTurnContract({
			outcomes: [
				{
					action: 'organize',
					entity_kind: 'document',
					target_ids: ['doc-a'],
					required_fields: ['new_parent_id', 'new_position'],
					minimum_successful_effects: 1
				}
			]
		});
		expect(parsed?.outcomes[0]?.requiredFields).toEqual(['parent_id', 'position']);
		expect(
			resolveTurnContractOutcome({
				contract: parsed,
				toolExecutions: [
					execution('move_document_in_tree', {
						document_id: 'doc-a',
						new_parent_id: 'folder-a',
						new_position: 2
					})
				]
			}).fulfilled
		).toBe(true);

		const createContract: TurnContract = {
			version: 1,
			source: 'declared',
			outcomes: [
				{
					id: 'root-folder',
					action: 'create',
					entityKind: 'document',
					targetIds: [],
					requiredFields: ['parent_id'],
					minimumSuccessfulEffects: 1
				}
			]
		};
		expect(
			resolveTurnContractOutcome({
				contract: createContract,
				toolExecutions: [
					execution('create_onto_document', {
						project_id: 'project-a',
						title: 'Folder',
						description: 'A folder',
						parent_id: null
					})
				]
			}).fulfilled
		).toBe(true);
	});

	it('does not count failed writes or duplicate calls as fulfilled effects', () => {
		const contract: TurnContract = {
			version: 1,
			source: 'declared',
			outcomes: [
				{
					id: 'two-docs',
					action: 'move',
					entityKind: 'document',
					targetIds: [],
					requiredFields: [],
					minimumSuccessfulEffects: 2
				}
			]
		};
		const firstCall = execution(
			'move_document_in_tree',
			{ document_id: 'doc-a', new_parent_id: 'folder-a' },
			{},
			'first-effect-id'
		);
		const repeatedTarget = execution(
			'move_document_in_tree',
			{ document_id: 'doc-a', new_parent_id: 'folder-b' },
			{},
			'second-effect-id'
		);
		const failed = execution(
			'move_document_in_tree',
			{ document_id: 'doc-b', new_parent_id: 'folder-a' },
			{ success: false, error: 'nope' },
			'failed-effect'
		);
		expect(
			resolveTurnContractOutcome({
				contract,
				toolExecutions: [firstCall, repeatedTarget, failed]
			}).outcomes[0]?.matchedEffects
		).toBe(1);
	});

	it('requires declared fields on every targeted effect', () => {
		const contract: TurnContract = {
			version: 1,
			source: 'declared',
			outcomes: [
				{
					id: 'complete-both-tasks',
					action: 'update',
					entityKind: 'task',
					targetIds: ['task-a', 'task-b'],
					requiredFields: ['state_key'],
					minimumSuccessfulEffects: 2
				}
			]
		};
		const result = resolveTurnContractOutcome({
			contract,
			toolExecutions: [
				execution('update_onto_task', { task_id: 'task-a', state_key: 'done' }),
				execution('update_onto_task', { task_id: 'task-b', title: 'Renamed only' })
			]
		});
		expect(result).toMatchObject({
			fulfilled: false,
			outcomes: [
				{
					matchedEffects: 1,
					missingTargetIds: ['task-b'],
					missingRequiredFields: ['task-b.state_key']
				}
			]
		});
	});

	it('allows required fields for one target to accumulate across successful writes', () => {
		const contract: TurnContract = {
			version: 1,
			source: 'declared',
			outcomes: [
				{
					id: 'update-task',
					action: 'update',
					entityKind: 'task',
					targetIds: ['task-a'],
					requiredFields: ['title', 'description'],
					minimumSuccessfulEffects: 1
				}
			]
		};
		expect(
			resolveTurnContractOutcome({
				contract,
				toolExecutions: [
					execution('update_onto_task', { task_id: 'task-a', title: 'New title' }),
					execution('update_onto_task', {
						task_id: 'task-a',
						description: 'New description'
					})
				]
			}).fulfilled
		).toBe(true);
	});

	it.each([
		['assign', 'task', 'assignee_actor_ids', ['actor-a']],
		['complete', 'task', 'state_key', 'done'],
		['archive', 'document', 'state_key', 'archived'],
		['restore', 'document', 'state_key', 'draft']
	] as const)(
		'treats a matching update effect as semantic fulfillment for %s',
		(action, entityKind, field, value) => {
			const contract: TurnContract = {
				version: 1,
				source: 'declared',
				outcomes: [
					{
						id: `${action}-task`,
						action,
						entityKind,
						targetIds: [`${entityKind}-a`],
						requiredFields: [field],
						minimumSuccessfulEffects: 1
					}
				]
			};
			expect(
				resolveTurnContractOutcome({
					contract,
					toolExecutions: [
						execution(`update_onto_${entityKind}`, {
							[`${entityKind}_id`]: `${entityKind}-a`,
							[field]: value
						})
					]
				}).fulfilled
			).toBe(true);
		}
	);

	it('does not confuse an unrelated update with a lifecycle action', () => {
		const contract: TurnContract = {
			version: 1,
			source: 'declared',
			outcomes: [
				{
					id: 'archive-document',
					action: 'archive',
					entityKind: 'document',
					targetIds: ['document-a'],
					requiredFields: [],
					minimumSuccessfulEffects: 1
				}
			]
		};
		expect(
			resolveTurnContractOutcome({
				contract,
				toolExecutions: [
					execution('update_onto_document', {
						document_id: 'document-a',
						title: 'Only renamed'
					})
				]
			}).fulfilled
		).toBe(false);
	});

	it('keeps a failed lifecycle write as evidence for its declaration', () => {
		const declaration = execution('declare_turn_contract', {
			outcomes: [
				{
					id: 'archive-document',
					action: 'archive',
					entity_kind: 'document',
					target_ids: ['document-a'],
					required_fields: ['state_key'],
					minimum_successful_effects: 1
				}
			]
		});
		const failedArchive = execution(
			'update_onto_document',
			{ document_id: 'document-a', state_key: 'archived' },
			{ success: false, error: 'temporary failure' }
		);

		expect(resolveTurnContractFromExecutions([declaration, failedArchive])).toMatchObject({
			outcomes: [{ id: 'archive-document', action: 'archive' }]
		});
		expect(
			resolveTurnContractFromExecutions([declaration, failedArchive])?.outcomes
		).toHaveLength(1);
	});

	it('does not turn a rejected out-of-contract proposal into future authority', () => {
		const declaration = execution('declare_turn_contract', {
			outcomes: [
				{
					id: 'organize-documents',
					action: 'organize',
					entity_kind: 'document',
					target_ids: ['document-a'],
					minimum_successful_effects: 1
				}
			]
		});
		const rejectedConvenienceEdit = execution(
			'update_onto_document',
			{ document_id: 'special-context-doc', content: 'Unrequested convenience edit' },
			{
				success: false,
				error: 'Mutation is outside the independently approved turn contract.'
			}
		);

		expect(
			resolveTurnContractFromExecutions([declaration, rejectedConvenienceEdit])?.outcomes
		).toEqual([expect.objectContaining({ id: 'organize-documents', action: 'organize' })]);
	});

	it('counts each dependency and does not credit an unrelated successful edge', () => {
		const failed = ['cabinets', 'rough-in', 'inspection'].map((src_id) =>
			execution(
				'link_onto_entities',
				{
					project_id: 'project-a',
					src_id,
					dst_id: 'permit',
					src_kind: 'task',
					dst_kind: 'task',
					rel: 'depends_on'
				},
				{ success: false, error: 'Could not link' }
			)
		);
		const unrelated = execution(
			'link_onto_entities',
			{
				src_id: 'other',
				dst_id: 'permit',
				src_kind: 'task',
				dst_kind: 'task',
				rel: 'depends_on'
			},
			{ result: { edge_id: 'edge-other' } }
		);
		const contract = deriveImplicitTurnContract(failed)!;
		expect(contract.outcomes).toHaveLength(3);
		expect(
			resolveTurnContractOutcome({
				contract,
				toolExecutions: [...failed, unrelated]
			}).outcomes.map((outcome) => outcome.matchedEffects)
		).toEqual([0, 0, 0]);
	});

	it('derives an implicit contract from a direct write call', () => {
		const directWrite = execution(
			'update_onto_task',
			{ task_id: 'task-a', title: 'Ship it', state_key: 'done' },
			{ result: { task: { id: 'task-a', title: 'Ship it', state_key: 'done' } } }
		);
		const contract = deriveImplicitTurnContract([directWrite]);
		expect(contract).toMatchObject({
			source: 'implicit',
			outcomes: [
				{
					action: 'update',
					entityKind: 'task',
					targetIds: ['task-a'],
					requiredFields: ['state_key', 'title']
				}
			]
		});
		expect(
			resolveTurnContractOutcome({ contract, toolExecutions: [directWrite] }).fulfilled
		).toBe(true);
	});

	it('merges read-before-write declarations with direct write evidence', () => {
		const declared: TurnContract = {
			version: 1,
			source: 'declared',
			outcomes: [
				{
					id: 'move-doc',
					action: 'move',
					entityKind: 'document',
					targetIds: ['doc-a'],
					requiredFields: [],
					minimumSuccessfulEffects: 1
				}
			]
		};
		const implicit: TurnContract = {
			...declared,
			source: 'implicit'
		};
		expect(mergeTurnContracts(declared, implicit)).toMatchObject({
			source: 'combined',
			outcomes: [{ id: 'move-doc' }]
		});
	});

	it('carries forward only unfinished semantic outcomes', () => {
		const contract: TurnContract = {
			version: 1,
			source: 'declared',
			outcomes: [
				{
					id: 'done',
					action: 'move',
					entityKind: 'document',
					targetIds: ['doc-a'],
					requiredFields: [],
					minimumSuccessfulEffects: 1
				},
				{
					id: 'unfinished',
					action: 'move',
					entityKind: 'document',
					targetIds: ['doc-b'],
					requiredFields: [],
					minimumSuccessfulEffects: 1
				}
			]
		};
		const pending = buildFastChatPendingTurnContract({
			resolution: {
				status: 'unfulfilled',
				fulfilled: false,
				contract,
				outcomes: [
					{
						id: 'done',
						fulfilled: true,
						matchedEffects: 1,
						requiredEffects: 1,
						missingTargetIds: [],
						missingRequiredFields: []
					},
					{
						id: 'unfinished',
						fulfilled: false,
						matchedEffects: 0,
						requiredEffects: 1,
						missingTargetIds: ['doc-b'],
						missingRequiredFields: []
					}
				]
			},
			contextType: 'project',
			projectId: 'project-a',
			turnRunId: 'turn-a',
			now: new Date('2026-08-14T12:00:00.000Z')
		});

		expect(pending?.contract.outcomes).toEqual([contract.outcomes[1]]);
		expect(readFastChatPendingTurnContract(pending)).toMatchObject({
			contextType: 'project',
			projectId: 'project-a',
			contract: { outcomes: [{ id: 'unfinished', targetIds: ['doc-b'] }] }
		});
	});

	it('does not retain a fulfilled bounded organization or a rejected convenience edit', () => {
		const looseDocumentIds = ['doc-a', 'doc-b', 'doc-c', 'doc-d', 'doc-e', 'doc-f'];
		const declaration = execution('declare_turn_contract', {
			outcomes: [
				{
					id: 'organize-loose-documents',
					action: 'organize',
					entity_kind: 'document',
					target_ids: [...looseDocumentIds, 'special-context-doc'],
					minimum_successful_effects: 4
				},
				{
					id: 'create-folders',
					action: 'create',
					entity_kind: 'document',
					minimum_successful_effects: 3
				}
			]
		});
		const writes = [
			...['folder-a', 'folder-b', 'folder-c'].map((id) =>
				execution(
					'create_onto_document',
					{ project_id: 'project-a', title: id },
					{ result: { document: { id, title: id } } },
					`create-${id}`
				)
			),
			...looseDocumentIds.map((id, index) =>
				execution(
					'move_document_in_tree',
					{ document_id: id, new_parent_id: `folder-${index % 3}` },
					{},
					`move-${id}`
				)
			),
			execution(
				'update_onto_document',
				{ document_id: 'special-context-doc', content: 'Unrequested convenience edit' },
				{
					success: false,
					error: 'Mutation is outside the independently approved turn contract.'
				},
				'rejected-convenience-edit'
			)
		];
		const executions = [declaration, ...writes];
		const contract = resolveTurnContractFromExecutions(executions);
		const resolution = resolveTurnContractOutcome({ contract, toolExecutions: executions });

		expect(resolution).toMatchObject({
			fulfilled: true,
			outcomes: [
				{ id: 'organize-loose-documents', matchedEffects: 6 },
				{ id: 'create-folders', matchedEffects: 3 }
			]
		});
		expect(
			buildFastChatPendingTurnContract({
				resolution,
				contextType: 'project',
				projectId: 'project-a',
				turnRunId: 'turn-live-regression'
			})
		).toBeNull();
	});
});

describe('turn contract changes', () => {
	function heterogeneousDeclaration(): Record<string, unknown> {
		return {
			summary: 'Finish two tasks and re-prioritize a third',
			outcomes: [
				{
					id: 'finished',
					action: 'update',
					entity_kind: 'task',
					target_ids: ['resume', 'linkedin'],
					changes: [{ field: 'state_key', value: 'done' }],
					minimum_successful_effects: 2
				},
				{
					id: 'top-priority',
					action: 'update',
					entity_kind: 'task',
					target_ids: ['halcyon'],
					changes: [{ field: 'priority', value: 1 }],
					minimum_successful_effects: 1
				}
			]
		};
	}

	it('parses changes per outcome and unions their fields into required fields', () => {
		const contract = parseDeclaredTurnContract(heterogeneousDeclaration());
		expect(contract?.outcomes[0]).toEqual({
			id: 'finished',
			action: 'update',
			entityKind: 'task',
			targetIds: ['resume', 'linkedin'],
			requiredFields: ['state_key'],
			changes: [{ field: 'state_key', value: 'done' }],
			minimumSuccessfulEffects: 2
		});
		expect(contract?.outcomes[1]).toMatchObject({
			requiredFields: ['priority'],
			changes: [{ field: 'priority', value: '1' }]
		});
		// The reviewer reads the serialized contract, so the values must survive it.
		expect(JSON.stringify(contract)).toContain('"changes":[{"field":"priority","value":"1"}]');
	});

	it('keeps explicit required_fields and omits changes when none were declared', () => {
		const contract = parseDeclaredTurnContract({
			outcomes: [
				{
					action: 'update',
					entity_kind: 'task',
					target_ids: ['task-a'],
					required_fields: ['title'],
					changes: [{ field: 'priority', value: '2' }],
					minimum_successful_effects: 1
				},
				{
					action: 'update',
					entity_kind: 'task',
					target_ids: ['task-b'],
					required_fields: ['title'],
					minimum_successful_effects: 1
				}
			]
		});
		expect(contract?.outcomes[0]?.requiredFields).toEqual(['title', 'priority']);
		expect(contract?.outcomes[1]?.requiredFields).toEqual(['title']);
		expect(contract?.outcomes[1]).not.toHaveProperty('changes');
	});

	// The 2026-09-04 production retest: the reviewer pasted a document body into
	// a content change and the description of a project into a description
	// change; both hit the 160-character schema cap and were padded with
	// garbage ("Clear scope,|||||", "$10,000##2"), and fulfilment could never
	// have matched them anyway. Prose is a postcondition, never a change value.
	it('demotes prose change fields and over-long values to required_fields postconditions', () => {
		const longTitle = 'x'.repeat(160);
		const contract = parseDeclaredTurnContract({
			outcomes: [
				{
					action: 'update',
					entity_kind: 'document',
					target_ids: ['doc-a'],
					changes: [
						{ field: 'content', value: '# Brief\n\n## Audience\nHomeowners' },
						{ field: 'state_key', value: 'ready' }
					],
					minimum_successful_effects: 1
				},
				{
					action: 'create',
					entity_kind: 'project',
					changes: [
						{ field: 'title', value: 'Cedar House' },
						{ field: 'description', value: 'Short brief.' },
						{ field: 'start_date', value: longTitle }
					],
					minimum_successful_effects: 1
				}
			]
		});
		expect(contract?.outcomes[0]?.changes).toEqual([{ field: 'state_key', value: 'ready' }]);
		expect(contract?.outcomes[0]?.requiredFields).toEqual(['content', 'state_key']);
		expect(contract?.outcomes[1]?.changes).toEqual([{ field: 'title', value: 'Cedar House' }]);
		expect(contract?.outcomes[1]?.requiredFields).toEqual([
			'description',
			'start_date',
			'title'
		]);
		expect(JSON.stringify(contract)).not.toContain('Short brief.');
		expect(JSON.stringify(contract)).not.toContain(longTitle);
	});

	it('normalizes change field names, stringifies scalar values, and keeps the last value per field', () => {
		const contract = parseDeclaredTurnContract({
			outcomes: [
				{
					action: 'organize',
					entity_kind: 'document',
					target_ids: ['doc-a'],
					changes: [
						{ field: 'stateKey', value: 'in_progress' },
						{ field: 'new_parent_id', value: 'folder-a' },
						{ field: 'state_key', value: 'done' },
						{ field: 'is_pinned', value: true },
						{ field: 'due_at', value: null }
					],
					minimum_successful_effects: 1
				}
			]
		});
		expect(contract?.outcomes[0]?.changes).toEqual([
			{ field: 'state_key', value: 'done' },
			{ field: 'parent_id', value: 'folder-a' },
			{ field: 'is_pinned', value: 'true' },
			{ field: 'due_at', value: 'null' }
		]);
		expect(contract?.outcomes[0]?.requiredFields).toEqual([
			'state_key',
			'parent_id',
			'is_pinned',
			'due_at'
		]);
	});

	it.each([
		['a non-array', 'state_key=done'],
		['an entry without a value', [{ field: 'state_key' }]],
		['an entry without a field', [{ value: 'done' }]],
		['a blank field', [{ field: '   ', value: 'done' }]],
		['a blank value', [{ field: 'state_key', value: '   ' }]],
		['an object value', [{ field: 'props', value: { nested: true } }]],
		['a non-object entry', ['state_key']],
		[
			'more than twenty entries',
			Array.from({ length: 21 }, (_, index) => ({ field: `field_${index}`, value: 'x' }))
		]
	])('rejects the whole declaration when changes contains %s', (_label, changes) => {
		const result = executeDeclareTurnContract(
			call('declare_turn_contract', {
				outcomes: [
					{
						action: 'update',
						entity_kind: 'task',
						target_ids: ['task-a'],
						changes,
						minimum_successful_effects: 1
					}
				]
			})
		);
		expect(result.success).toBe(false);
		expect(result.error).toContain('validation failed');
	});

	it('treats outcomes that differ only by their changes as distinct when merging', () => {
		const base: Omit<TurnContractOutcome, 'changes'> = {
			id: 'x',
			action: 'update',
			entityKind: 'task',
			targetIds: ['task-a'],
			requiredFields: ['priority'],
			minimumSuccessfulEffects: 1
		};
		const priorityOne: TurnContract = {
			version: 1,
			source: 'declared',
			outcomes: [{ ...base, changes: [{ field: 'priority', value: '1' }] }]
		};
		const priorityTwo: TurnContract = {
			version: 1,
			source: 'declared',
			outcomes: [{ ...base, changes: [{ field: 'priority', value: '2' }] }]
		};
		expect(mergeTurnContracts(priorityOne, priorityTwo)?.outcomes).toHaveLength(2);
		expect(mergeTurnContracts(priorityOne, priorityOne)?.outcomes).toHaveLength(1);
	});

	it('fulfills a change only when the target write actually sets that field', () => {
		const contract: TurnContract = {
			version: 1,
			source: 'declared',
			outcomes: [
				{
					id: 'top-priority',
					action: 'update',
					entityKind: 'task',
					targetIds: ['halcyon'],
					requiredFields: ['priority'],
					changes: [{ field: 'priority', value: '1' }],
					minimumSuccessfulEffects: 1
				}
			]
		};
		expect(
			resolveTurnContractOutcome({
				contract,
				toolExecutions: [
					execution('update_onto_task', { task_id: 'halcyon', state_key: 'done' })
				]
			})
		).toMatchObject({
			fulfilled: false,
			outcomes: [
				{ missingTargetIds: ['halcyon'], missingRequiredFields: ['halcyon.priority'] }
			]
		});
		expect(
			resolveTurnContractOutcome({
				contract,
				toolExecutions: [execution('update_onto_task', { task_id: 'halcyon', priority: 1 })]
			}).fulfilled
		).toBe(true);
	});

	it('fulfills a declared change only when the successful write sets the declared value', () => {
		const contract: TurnContract = {
			version: 1,
			source: 'declared',
			outcomes: [
				{
					id: 'top-priority',
					action: 'update',
					entityKind: 'task',
					targetIds: ['halcyon'],
					requiredFields: ['priority'],
					changes: [{ field: 'priority', value: '1' }],
					minimumSuccessfulEffects: 1
				}
			]
		};

		expect(
			resolveTurnContractOutcome({
				contract,
				toolExecutions: [execution('update_onto_task', { task_id: 'halcyon', priority: 5 })]
			}).fulfilled
		).toBe(false);
		expect(
			resolveTurnContractOutcome({
				contract,
				toolExecutions: [
					execution('update_onto_task', { task_id: 'halcyon', priority: 5 }, {}, 'wrong'),
					execution(
						'update_onto_task',
						{ task_id: 'halcyon', priority: 1 },
						{},
						'correct'
					)
				]
			}).fulfilled
		).toBe(true);
		expect(
			resolveTurnContractOutcome({
				contract,
				toolExecutions: [
					execution(
						'update_onto_task',
						{ task_id: 'halcyon', priority: 1 },
						{},
						'correct'
					),
					execution(
						'update_onto_task',
						{ task_id: 'halcyon', priority: 5 },
						{},
						'overwritten'
					)
				]
			}).fulfilled
		).toBe(false);
	});

	it('resolves a heterogeneous declaration from mixed writes and carries changes forward', () => {
		const declaration = execution('declare_turn_contract', heterogeneousDeclaration());
		const finished = ['resume', 'linkedin'].map((id) =>
			execution('update_onto_task', { task_id: id, state_key: 'done' }, {}, `done-${id}`)
		);
		const contract = resolveTurnContractFromExecutions([declaration, ...finished]);
		const partial = resolveTurnContractOutcome({
			contract,
			toolExecutions: [declaration, ...finished]
		});
		expect(partial).toMatchObject({
			fulfilled: false,
			outcomes: [
				{ id: 'finished', fulfilled: true, matchedEffects: 2 },
				{
					id: 'top-priority',
					fulfilled: false,
					missingRequiredFields: ['halcyon.priority']
				}
			]
		});

		const pending = buildFastChatPendingTurnContract({
			resolution: partial,
			contextType: 'project',
			projectId: 'project-a'
		});
		expect(readFastChatPendingTurnContract(pending)?.contract.outcomes).toEqual([
			expect.objectContaining({
				id: 'top-priority',
				requiredFields: ['priority'],
				changes: [{ field: 'priority', value: '1' }]
			})
		]);

		const reprioritized = execution(
			'update_onto_task',
			{ task_id: 'halcyon', priority: 1 },
			{},
			'priority-halcyon'
		);
		expect(
			resolveTurnContractOutcome({
				contract,
				toolExecutions: [declaration, ...finished, reprioritized]
			}).fulfilled
		).toBe(true);
	});
});

/**
 * Live evidence: Agentic Chat worker Phase 6 / Phase 4 rerun 2026-08-20,
 * scenario `task-multi-update` rep 2 (stream run 5536abdd, turn run 731d8b08).
 * The acting model declared the same contract three times and the turn died with
 * `provider_tool_validation_repair_exhausted`. The sole defect was outcome 3:
 * one target with two declared `changes` and `minimum_successful_effects: 2`.
 * The model counted changed fields as effects; the parser counts targets.
 * Rejection is correct — the opaque single-sentence error is not, because the
 * bounded repair loop had nothing specific to correct.
 */
describe('declared turn contract rejection reasons', () => {
	const liveFailedContract = {
		summary: 'Mark resume and LinkedIn tasks done, bump Halcyon prep to top priority',
		outcomes: [
			{
				action: 'update',
				changes: [{ field: 'state_key', value: 'done' }],
				target_ids: ['439660c0-127d-4a0c-9d1e-7680a7e62991'],
				entity_kind: 'task',
				minimum_successful_effects: 1
			},
			{
				action: 'update',
				changes: [{ field: 'state_key', value: 'done' }],
				target_ids: ['0ecb4ca9-c291-4177-932e-83da7dcdd66a'],
				entity_kind: 'task',
				minimum_successful_effects: 1
			},
			{
				action: 'update',
				changes: [
					{ field: 'priority', value: '1' },
					{ field: 'state_key', value: 'in_progress' }
				],
				target_ids: ['85a6eccc-6a72-449e-83ac-0fd06c0faa93'],
				entity_kind: 'task',
				minimum_successful_effects: 2
			}
		]
	};

	it('still rejects the live contract that exhausted validation repair', () => {
		expect(parseDeclaredTurnContract(liveFailedContract)).toBeNull();
	});

	it('names the exact outcome and property instead of listing every possible cause', () => {
		const issues = describeDeclaredTurnContractIssues(liveFailedContract);
		expect(issues).toHaveLength(1);
		const [issue] = issues;
		expect(issue).toContain('Outcome 3');
		expect(issue).toContain('minimum_successful_effects');
		// The repair prompt must carry both observed numbers, not just the rule.
		expect(issue).toContain('2');
		expect(issue).toContain('1');
		// And it must say which reading was wrong, since counting declared
		// `changes` as effects is exactly what the live model did.
		expect(issue).toMatch(/target/i);
	});

	it('reports no issues once minimum_successful_effects matches the target count', () => {
		const repaired = {
			...liveFailedContract,
			outcomes: liveFailedContract.outcomes.map((outcome, index) =>
				index === 2 ? { ...outcome, minimum_successful_effects: 1 } : outcome
			)
		};
		expect(describeDeclaredTurnContractIssues(repaired)).toEqual([]);
		expect(parseDeclaredTurnContract(repaired)).not.toBeNull();
	});

	it('bounds model-controlled values echoed into rejection messages', () => {
		// These messages travel into the repair prompt, chat_tool_executions.error_message,
		// and the activity log. An unbounded echo would let one malformed field spend the
		// next pass's completion budget restating itself.
		const huge = 'x'.repeat(50_000);
		const cases: unknown[] = [
			{ outcomes: huge },
			{ outcomes: [{ action: huge, entity_kind: 'task', minimum_successful_effects: 1 }] },
			{ outcomes: [{ action: 'update', entity_kind: huge, minimum_successful_effects: 1 }] },
			{
				outcomes: [
					{ action: 'update', entity_kind: 'task', minimum_successful_effects: huge }
				]
			}
		];
		for (const value of cases) {
			const issues = describeDeclaredTurnContractIssues(value);
			expect(issues.length).toBeGreaterThan(0);
			expect(issues.join(' ').length).toBeLessThan(600);
			expect(issues.join(' ')).not.toContain('x'.repeat(200));
		}
	});

	it('caps how many rejected outcomes it restates and says how many were elided', () => {
		const issues = describeDeclaredTurnContractIssues({
			outcomes: Array.from({ length: 20 }, () => ({
				action: 'frobnicate',
				entity_kind: 'task',
				minimum_successful_effects: 1
			}))
		});
		expect(issues).toHaveLength(6);
		expect(issues.at(-1)).toContain('15 further outcomes');
		expect(issues.join(' ').length).toBeLessThan(2_000);
	});

	it('survives an unserializable rejected value', () => {
		const cyclic: Record<string, unknown> = { toJSON: undefined };
		cyclic.self = cyclic;
		const issues = describeDeclaredTurnContractIssues({
			outcomes: [{ action: cyclic, entity_kind: 'task', minimum_successful_effects: 1 }]
		});
		expect(issues.join(' ')).toContain('[unserializable]');
	});

	it('names unsupported actions, entity kinds, and out-of-range minimums separately', () => {
		expect(
			describeDeclaredTurnContractIssues({
				outcomes: [
					{ action: 'frobnicate', entity_kind: 'task', minimum_successful_effects: 1 }
				]
			}).join(' ')
		).toMatch(/action/i);
		expect(
			describeDeclaredTurnContractIssues({
				outcomes: [
					{ action: 'update', entity_kind: 'sandwich', minimum_successful_effects: 1 }
				]
			}).join(' ')
		).toMatch(/entity_kind/i);
		expect(
			describeDeclaredTurnContractIssues({
				outcomes: [{ action: 'create', entity_kind: 'task', minimum_successful_effects: 0 }]
			}).join(' ')
		).toMatch(/minimum_successful_effects/i);
		expect(describeDeclaredTurnContractIssues({ outcomes: [] }).join(' ')).toMatch(/outcome/i);
	});
});

describe('turn contract symbolic references (label / parent_label)', () => {
	const DOC_A = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
	const DOC_B = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
	const FOLDER = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';

	function organizeContract(): TurnContract {
		const contract = parseDeclaredTurnContract({
			outcomes: [
				{
					action: 'create',
					entity_kind: 'document',
					label: 'meeting-notes',
					changes: [{ field: 'title', value: '📋 Meeting Notes' }],
					minimum_successful_effects: 1
				},
				{
					action: 'move',
					entity_kind: 'document',
					target_ids: [DOC_A, DOC_B],
					parent_label: 'meeting-notes',
					minimum_successful_effects: 2
				}
			]
		});
		if (!contract) throw new Error('fixture contract must parse');
		return contract;
	}

	it('normalizes titles to an identity key', () => {
		expect(titleKey('📋 Planning & Tasks')).toBe('planningtasks');
		expect(titleKey('planning-&-tasks')).toBe('planningtasks');
		expect(titleKey('  Planning Tasks ')).toBe('planningtasks');
	});

	it('parses label and parent_label and adds parent_id as the move postcondition', () => {
		const contract = organizeContract();
		expect(contract.outcomes[0]).toMatchObject({
			action: 'create',
			label: 'meeting-notes',
			minimumSuccessfulEffects: 1
		});
		expect(contract.outcomes[1]).toMatchObject({
			action: 'move',
			parentLabel: 'meeting-notes',
			requiredFields: ['parent_id']
		});
	});

	// AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F06: labels the action cannot consume
	// are normalized away with a note, the way reviewer corrections already were.
	it.each([
		{
			name: 'a labelled create that is not single-effect',
			outcome: {
				action: 'create',
				entity_kind: 'document',
				label: 'folders',
				changes: [{ field: 'title', value: 'Folders' }],
				minimum_successful_effects: 3
			},
			note: 'minimum_successful_effects is 3'
		},
		{
			name: 'a labelled create with no declared title',
			outcome: {
				action: 'create',
				entity_kind: 'document',
				label: 'folder',
				minimum_successful_effects: 1
			},
			note: 'must declare its title in changes'
		},
		{
			name: 'a label on an update',
			outcome: {
				action: 'update',
				entity_kind: 'task',
				label: 'nope',
				target_ids: [DOC_A],
				minimum_successful_effects: 1
			},
			note: 'label was dropped: it is only meaningful on a create outcome'
		},
		{
			name: 'a placeholder label on an update',
			outcome: {
				action: 'update',
				entity_kind: 'task',
				label: 'N/A',
				target_ids: [DOC_A],
				minimum_successful_effects: 1
			},
			note: 'label was dropped'
		},
		{
			name: 'a parent_label on an update',
			outcome: {
				action: 'update',
				entity_kind: 'document',
				parent_label: 'folder',
				target_ids: [DOC_A],
				required_fields: ['content'],
				minimum_successful_effects: 1
			},
			note: 'parent_label was dropped'
		},
		{
			name: 'endpoint labels on a create',
			outcome: {
				action: 'create',
				entity_kind: 'task',
				src_label: 'a',
				dst_label: 'b',
				changes: [{ field: 'title', value: 'Order cabinets' }],
				minimum_successful_effects: 1
			},
			note: 'src_label and dst_label were dropped'
		}
	])('drops the label with a note instead of rejecting $name', ({ outcome, note }) => {
		const args = { outcomes: [outcome] };
		expect(describeDeclaredTurnContractIssues(args)).toEqual([]);
		const notes: string[] = [];
		const contract = parseDeclaredTurnContract(args, undefined, notes);
		expect(contract).not.toBeNull();
		for (const field of ['label', 'parentLabel', 'srcLabel', 'dstLabel']) {
			expect(contract?.outcomes[0]).not.toHaveProperty(field);
		}
		expect(contract?.outcomes[0]?.requiredFields ?? []).not.toContain('parent_id');
		expect(notes).toEqual([expect.stringContaining(note)]);
	});

	it.each([null, ''])('treats a %j label as unused without a note', (label) => {
		const notes: string[] = [];
		const contract = parseDeclaredTurnContract(
			{
				outcomes: [
					{
						action: 'create',
						entity_kind: 'task',
						label,
						changes: [{ field: 'title', value: 'Order cabinets' }],
						minimum_successful_effects: 1
					}
				]
			},
			undefined,
			notes
		);
		expect(contract?.outcomes[0]).not.toHaveProperty('label');
		expect(notes).toEqual([]);
	});

	it('still rejects a malformed label on a create', () => {
		expect(
			describeDeclaredTurnContractIssues({
				outcomes: [
					{
						action: 'create',
						entity_kind: 'document',
						label: 'Meeting Notes',
						changes: [{ field: 'title', value: 'Meeting Notes' }],
						minimum_successful_effects: 1
					}
				]
			})
		).toEqual([expect.stringContaining('label "meeting notes" must match')]);
		expect(
			describeDeclaredTurnContractIssues({
				outcomes: [{ action: 'create', entity_kind: 'document', label: 7 }]
			})
		).toEqual([expect.stringContaining('label must be a non-empty string')]);
	});

	it('explains a dangling parent_label caused by a dropped label', () => {
		expect(
			describeDeclaredTurnContractIssues({
				outcomes: [
					{
						action: 'create',
						entity_kind: 'document',
						label: 'folders',
						changes: [{ field: 'title', value: 'Folders' }],
						minimum_successful_effects: 3
					},
					{
						action: 'move',
						entity_kind: 'document',
						target_ids: [DOC_A],
						parent_label: 'folders',
						minimum_successful_effects: 1
					}
				]
			})
		).toEqual([
			expect.stringContaining('does not match the label of any create outcome'),
			expect.stringContaining('label "folders" was dropped')
		]);
	});

	it('rejects a parent_label that resolves to nothing, a duplicate label, and two destinations for one document', () => {
		expect(
			describeDeclaredTurnContractIssues({
				outcomes: [
					{
						action: 'move',
						entity_kind: 'document',
						target_ids: [DOC_A],
						parent_label: 'ghost',
						minimum_successful_effects: 1
					}
				]
			})
		).toEqual([expect.stringContaining('does not match the label of any create outcome')]);
		const labelled = (label: string) => ({
			action: 'create',
			entity_kind: 'document',
			label,
			changes: [{ field: 'title', value: label }],
			minimum_successful_effects: 1
		});
		expect(
			describeDeclaredTurnContractIssues({
				outcomes: [labelled('dup'), labelled('dup')]
			})
		).toEqual([expect.stringContaining('labels must be unique')]);
		expect(
			describeDeclaredTurnContractIssues({
				outcomes: [
					labelled('one'),
					labelled('two'),
					{
						action: 'move',
						entity_kind: 'document',
						target_ids: [DOC_A],
						parent_label: 'one',
						minimum_successful_effects: 1
					},
					{
						action: 'move',
						entity_kind: 'document',
						target_ids: [DOC_A],
						parent_label: 'two',
						minimum_successful_effects: 1
					}
				]
			})
		).toEqual([expect.stringContaining('a document has one destination')]);
	});

	it('binds a label by title key despite emoji and case, then fulfills dependent moves', () => {
		const contract = organizeContract();
		const executions = [
			execution(
				'create_onto_document',
				{ project_id: 'p', title: 'Meeting notes', description: 'grouping' },
				{ result: { document: { id: FOLDER, title: 'Meeting notes' } } }
			),
			execution(
				'move_document_in_tree',
				{ project_id: 'p', document_id: DOC_A, new_parent_id: FOLDER },
				{ result: { parent_id: FOLDER, structure: { version: 1, root: [] } } }
			),
			execution(
				'move_document_in_tree',
				{ project_id: 'p', document_id: DOC_B, new_parent_id: FOLDER },
				{ result: { parent_id: FOLDER, structure: { version: 1, root: [] } } }
			)
		];
		const bindings = bindTurnContractLabels(contract, buildWriteLedger(executions));
		expect(Object.fromEntries(bindings)).toEqual({ 'meeting-notes': FOLDER });

		const resolution = resolveTurnContractOutcome({ contract, toolExecutions: executions });
		expect(resolution.status).toBe('fulfilled');
		expect(resolution.outcomes.map((outcome) => outcome.fulfilled)).toEqual([true, true]);
	});

	it('does not count a move into a different parent against a labelled destination', () => {
		const contract = organizeContract();
		const other = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
		const executions = [
			execution(
				'create_onto_document',
				{ project_id: 'p', title: 'Meeting notes', description: 'grouping' },
				{ result: { document: { id: FOLDER, title: 'Meeting notes' } } }
			),
			execution(
				'move_document_in_tree',
				{ project_id: 'p', document_id: DOC_A, new_parent_id: other },
				{ result: { parent_id: other, structure: { version: 1, root: [] } } }
			)
		];
		const resolution = resolveTurnContractOutcome({ contract, toolExecutions: executions });
		expect(resolution.outcomes[1]).toMatchObject({
			fulfilled: false,
			matchedEffects: 0,
			missingTargetIds: [DOC_A, DOC_B]
		});
	});

	it('reports an unbound parent_label when the create never happened', () => {
		const contract = organizeContract();
		const resolution = resolveTurnContractOutcome({ contract, toolExecutions: [] });
		expect(resolution.outcomes[0]).toMatchObject({ fulfilled: false, matchedEffects: 0 });
		expect(resolution.outcomes[1]).toMatchObject({
			fulfilled: false,
			unboundParentLabel: 'meeting-notes',
			missingRequiredFields: ['parent_id']
		});
	});

	it('binds a label from a parent-by-title move and fulfills the create outcome without a create call', () => {
		const contract = organizeContract();
		const executions = [
			execution(
				'move_document_in_tree',
				{ project_id: 'p', document_id: DOC_A, new_parent_title: 'Meeting notes' },
				{
					result: {
						parent_id: FOLDER,
						parent_title: 'Meeting notes',
						parent_created: true,
						structure: { version: 1, root: [] }
					}
				}
			),
			execution(
				'move_document_in_tree',
				{ project_id: 'p', document_id: DOC_B, new_parent_title: 'Meeting notes' },
				{
					result: {
						parent_id: FOLDER,
						parent_title: 'Meeting notes',
						parent_created: false,
						structure: { version: 1, root: [] }
					}
				}
			)
		];
		const resolution = resolveTurnContractOutcome({ contract, toolExecutions: executions });
		expect(resolution.status).toBe('fulfilled');
	});

	it('binds by elimination when one label and one unmatched create remain', () => {
		const contract = organizeContract();
		const executions = [
			execution(
				'create_onto_document',
				{ project_id: 'p', title: 'Notes from meetings', description: 'grouping' },
				{ result: { document: { id: FOLDER, title: 'Notes from meetings' } } }
			)
		];
		expect(
			Object.fromEntries(bindTurnContractLabels(contract, buildWriteLedger(executions)))
		).toEqual({ 'meeting-notes': FOLDER });
	});

	it('strips a dangling parent_label from the carried-forward pending contract', () => {
		const contract = organizeContract();
		const executions = [
			execution(
				'create_onto_document',
				{ project_id: 'p', title: 'Meeting notes', description: 'grouping' },
				{ result: { document: { id: FOLDER, title: 'Meeting notes' } } }
			)
		];
		const resolution = resolveTurnContractOutcome({ contract, toolExecutions: executions });
		const pending = buildFastChatPendingTurnContract({
			resolution,
			contextType: 'project',
			projectId: 'p'
		});
		expect(pending?.contract.outcomes).toHaveLength(1);
		expect(pending?.contract.outcomes[0]).not.toHaveProperty('parentLabel');
		expect(pending?.contract.outcomes[0]?.requiredFields).toContain('parent_id');
		expect(readFastChatPendingTurnContract(pending)).not.toBeNull();
	});

	it('renders the pending contract as batch-lane guidance', () => {
		const contract = organizeContract();
		const resolution = resolveTurnContractOutcome({ contract, toolExecutions: [] });
		const pending = buildFastChatPendingTurnContract({
			resolution,
			contextType: 'project',
			projectId: 'p'
		});
		const message = buildPendingTurnContractSystemMessage(pending);
		expect(message?.startsWith('<pending_turn_contract>')).toBe(true);
		expect(message).toContain('propose concrete mutation tool calls');
		expect(message).not.toContain('Re-declare');
		// The host mounts the cancel control on exactly these turns, so the note
		// names it: without it a "never mind" can never clear the commission.
		expect(message).toContain('call cancel_turn_contract with the reason');
		expect(isPendingTurnContractSystemMessage(message!)).toBe(true);
		expect(
			isPendingTurnContractSystemMessage('Earlier you asked about <pending_turn_contract>')
		).toBe(false);
		expect(buildPendingTurnContractSystemMessage(null)).toBeNull();
	});
});

describe('write ledger gateway outcome', () => {
	it('records a transport success carrying a gateway ok:false payload as a failure', () => {
		const reconnect = execution(
			'create_calendar_event',
			{ title: 'Standup', start_at: '2026-09-23T09:00:00-04:00' },
			{
				success: true,
				result: {
					op: 'cal.event.create',
					ok: false,
					error: {
						code: 'reconnect_required',
						message: 'Google Calendar needs to be reconnected'
					}
				}
			}
		);

		expect(buildWriteLedger([reconnect])).toMatchObject([
			{ status: 'failure', error: 'Google Calendar needs to be reconnected' }
		]);
	});

	it('keeps a gateway ok:true write as a success', () => {
		const created = execution(
			'create_calendar_event',
			{ title: 'Standup', start_at: '2026-09-23T09:00:00-04:00' },
			{ success: true, result: { op: 'cal.event.create', ok: true, result: { id: 'e1' } } }
		);

		expect(buildWriteLedger([created])).toMatchObject([{ status: 'success' }]);
	});
});

describe('atomic document archive receipts', () => {
	it('credits only the descendants the receipt proves archived, excluding preview metadata', () => {
		const args = {
			document_id: 'parent',
			state_key: 'archived',
			archive_mode: 'archive_children',
			_archive_review: { documents: [{ id: 'unproven' }] }
		};
		const saved = execution('update_onto_document', args, {
			result: {
				document: { id: 'parent', state_key: 'archived' },
				archived_document_ids: ['parent', 'child', 'child']
			}
		});
		const ledger = buildWriteLedger([saved]);
		expect(ledger.map((e) => e.entityId)).toEqual(['parent', 'child']);
		expect(ledger.map((e) => e.changedFields)).toEqual([['state_key'], ['state_key']]);
		const contract = parseDeclaredTurnContract({
			outcomes: [
				{
					id: 'archive',
					action: 'archive',
					entity_kind: 'document',
					target_ids: ['parent', 'child'],
					minimum_successful_effects: 2
				}
			]
		});
		expect(resolveTurnContractOutcome({ contract, toolExecutions: [saved] }).fulfilled).toBe(
			true
		);
		const failed = execution('update_onto_document', args, {
			success: false,
			result: { archived_document_ids: ['parent', 'child'] }
		});
		expect(buildWriteLedger([failed])).toHaveLength(1);
		const promoted = execution(
			'update_onto_document',
			{ ...args, archive_mode: 'promote_children' },
			{
				result: {
					document: { id: 'parent', state_key: 'archived' },
					archived_document_ids: ['parent']
				}
			}
		);
		expect(resolveTurnContractOutcome({ contract, toolExecutions: [promoted] }).fulfilled).toBe(
			false
		);
	});
});
