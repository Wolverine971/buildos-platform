// apps/worker/tests/agenticChatJevToolSelector.test.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ALL_AGENTIC_CHAT_MUTATION_CAPABILITIES_V1 } from '../src/workers/agentic-chat/mutations/tool-catalog';
import {
	buildBaseProviderRequest,
	buildContinuationRequest
} from '../src/workers/agentic-chat/provider/request-builders';
import { appendTurnRules } from '../src/workers/agentic-chat/provider/turn-rules';
import type {
	AgenticChatTurnClaimResultV1,
	ChatToolDefinition,
	JsonObject,
	TurnInputArtifactV1
} from '@buildos/shared-types';
import type { UsageLogger } from '@buildos/smart-llm';
import { describe, expect, it, vi } from 'vitest';
import { ONTOLOGY_WRITE_TOOLS, TOOL_OPERATIONS } from '@buildos/agentic-chat-runtime/catalog';
import { getAgenticChatLoopToolCatalog } from '@buildos/agentic-chat-runtime/loop';
import type { AgenticChatExecutionObservationPortV1 } from '../src/workers/agentic-chat/effects/execution-observation';
import { loadAgenticChatConfig } from '../src/workers/agentic-chat/host/config';
import type { AgenticChatWorkerExecutionInputV1 } from '../src/workers/agentic-chat/turn/execution-input';
import type {
	AgenticChatProviderStepV1,
	AgenticChatTurnProviderClientEventV1,
	AgenticChatTurnProviderClientPortV1,
	AgenticChatTurnProviderRequestV1,
	AgenticChatTurnProviderToolV1
} from '../src/workers/agentic-chat/provider/contracts';
import {
	HELD_WRITES_INSTRUCTION,
	JEV_TOOL_SELECTION_ENDPOINT,
	JEV_WRITE_COMMISSION_THRESHOLD,
	JevToolSelector,
	type JevToolSelectionReceipt,
	alwaysKeptChatReadToolNames,
	alwaysKeptReachToolNames,
	buildJevToolSelectionBody,
	commissionedWriteToolNamesFrom,
	mountToolPins,
	selectJevToolDefinitions
} from '../src/workers/agentic-chat/provider/jev-tool-selector';
import { AgenticChatProviderCapacity } from '../src/workers/agentic-chat/provider/provider-capacity';
import { AgenticChatTurnProviderAdapter } from '../src/workers/agentic-chat/provider/turn-provider';
import { AgenticChatToolExecutionAdapter } from '../src/workers/agentic-chat/tools/execution-adapter';

const USER_ID = '10000000-0000-4000-8000-000000000001';
const SESSION_ID = '20000000-0000-4000-8000-000000000002';
const TURN_RUN_ID = '30000000-0000-4000-8000-000000000003';
const PROCESSING_TOKEN = '90000000-0000-4000-8000-000000000009';
const SURFACE = ['get_project_overview', 'list_onto_tasks', 'web_search', 'list_calendar_events'];

function tool(name: string): AgenticChatTurnProviderToolV1 {
	return {
		type: 'function',
		function: {
			name,
			description: `Read with ${name}.`,
			parameters: { type: 'object', properties: { marker: { type: 'string' } } }
		}
	};
}

function request(
	overrides: Partial<AgenticChatTurnProviderRequestV1> = {}
): AgenticChatTurnProviderRequestV1 {
	return {
		messages: [
			{ role: 'system', content: 'Private system prompt' },
			{ role: 'assistant', content: 'Earlier reply' },
			{ role: 'user', content: 'Where are we on this project?' }
		],
		tools: SURFACE.map(tool),
		toolChoice: 'auto',
		userId: USER_ID,
		sessionId: SESSION_ID,
		turnRunId: TURN_RUN_ID,
		streamRunId: 'stream-run-1',
		clientTurnId: 'client-turn-1',
		contextType: 'project',
		entityId: 'project-1',
		projectId: 'project-1',
		queueJobId: 'queue-job-1',
		processingToken: PROCESSING_TOKEN,
		executionGeneration: 1,
		providerRound: 'initial',
		logicalProviderRound: 1,
		signal: new AbortController().signal,
		...overrides
	};
}

function jevResponse(probabilities: Record<string, number>, status = 200) {
	return new Response(
		JSON.stringify({
			id: 'gen-dec-1',
			model: 'typesafe/jev-1.13-20260917',
			answers: Object.fromEntries(
				Object.entries({ current_turn_write_commission: 0, ...probabilities }).map(
					([name, noul]) => [name, { type: 'noul', noul }]
				)
			),
			usage: { input_tokens: 1_200, output_tokens: 40, cost: 0.0003 }
		}),
		{ status, headers: { 'Content-Type': 'application/json' } }
	);
}

const OVERVIEW_ONLY = {
	get_project_overview: 0.93,
	list_onto_tasks: 0.12,
	web_search: 0.04,
	list_calendar_events: 0.02
};

/**
 * A skipped or failed selection keeps the request exactly as it was, plus the
 * structured outcome the turn's write-commission log reads.
 */
function expectUnchangedSurface(
	selected: AgenticChatTurnProviderRequestV1,
	original: AgenticChatTurnProviderRequestV1,
	status: 'skipped' | 'fallback'
) {
	expect(selected).toEqual({
		...original,
		toolSelectionOutcome: { status, writeCommission: null, holdEnabled: false }
	});
	expect(selected.tools).toBe(original.tools);
	expect(selected.messages).toBe(original.messages);
}

function selector(
	fetchImpl: typeof fetch,
	options: Partial<ConstructorParameters<typeof JevToolSelector>[0]> = {}
) {
	const receipts: JevToolSelectionReceipt[] = [];
	const instance = new JevToolSelector({
		apiKey: 'provider-secret',
		mode: 'on',
		fetchImpl,
		onReceipt: (receipt) => receipts.push(structuredClone(receipt)),
		...options
	});
	return { instance, receipts };
}

describe('selectJevToolDefinitions', () => {
	it('can resolve both ends of an attachment without adding document writes', () => {
		const tools = [
			'search_onto_tasks',
			'search_onto_documents',
			'list_task_documents',
			'create_task_document',
			'create_onto_document',
			'update_onto_document'
		].map(tool);
		expect(
			selectJevToolDefinitions(tools, { create_task_document: 0.3 }).map(
				(t) => t.function.name
			)
		).toEqual([
			'search_onto_tasks',
			'search_onto_documents',
			'list_task_documents',
			'create_task_document'
		]);
		expect(selectJevToolDefinitions(tools, { create_task_document: 0.29 })).toEqual([]);
	});
	it('keeps controls, adds deterministic supporting reads, and preserves canonical order', () => {
		const tools = [
			'request_turn_clarification',
			'list_onto_tasks',
			'get_onto_task_details',
			'update_onto_task',
			'web_search',
			'web_visit',
			'create_calendar_event'
		].map(tool);
		const selected = selectJevToolDefinitions(tools, {
			list_onto_tasks: 0.1,
			get_onto_task_details: 0.1,
			update_onto_task: 0.8,
			web_search: 0.29,
			web_visit: 0.3,
			create_calendar_event: 0.01
		});
		expect(selected.map((t) => t.function.name)).toEqual([
			'request_turn_clarification',
			'list_onto_tasks',
			'get_onto_task_details',
			'update_onto_task',
			'web_visit'
		]);
	});

	// Session 73d19f44 (2026-12-03): "move this folder into project X" scored as a move, and
	// with only the in-project move mounted the model aimed it at the other project.
	it('offers the cross-project move card whenever the in-project move is selected', () => {
		const tools = [
			'get_document_tree',
			'get_project_overview',
			'move_document_in_tree',
			'propose_move_to_project'
		].map(tool);
		const selected = selectJevToolDefinitions(tools, {
			get_document_tree: 0.1,
			get_project_overview: 0.1,
			move_document_in_tree: 0.9,
			propose_move_to_project: 0.05
		});
		expect(selected.map((t) => t.function.name)).toContain('propose_move_to_project');
		const fromCard = selectJevToolDefinitions(tools, {
			get_document_tree: 0.1,
			get_project_overview: 0.1,
			move_document_in_tree: 0.1,
			propose_move_to_project: 0.9
		});
		expect(fromCard.map((t) => t.function.name)).toEqual([
			'get_document_tree',
			'get_project_overview',
			'propose_move_to_project'
		]);
	});

	// The cancel control is admitted only on a turn carrying a pending
	// commission; once admitted, Jev never scores it away.
	it('keeps an admitted cancel control whatever Jev scored the writes', () => {
		const tools = ['cancel_turn_contract', 'update_onto_document', 'web_search'].map(tool);
		const selected = selectJevToolDefinitions(tools, {
			update_onto_document: 0.01,
			web_search: 0.01
		});
		expect(selected.map((t) => t.function.name)).toEqual(['cancel_turn_contract']);
		const body = buildJevToolSelectionBody({
			messages: [{ role: 'user', content: 'Never mind those edits' }],
			tools
		} as never);
		expect(body?.state.catalog.map((entry) => entry.name)).toEqual([
			'update_onto_document',
			'web_search'
		]);
	});

	// A project image attached to this message may need naming or filing. The
	// pin is a structured turn fact (attachment kind), never message text.
	it('keeps a pinned image tool and its document reads whatever Jev scored them', () => {
		const tools = [
			'request_turn_clarification',
			'list_onto_documents',
			'search_onto_documents',
			'search_onto_assets',
			'update_onto_asset',
			'web_search'
		].map(tool);
		const probabilities = {
			list_onto_documents: 0.01,
			search_onto_documents: 0.01,
			search_onto_assets: 0.01,
			update_onto_asset: 0.02,
			web_search: 0.01
		};
		expect(selectJevToolDefinitions(tools, probabilities).map((t) => t.function.name)).toEqual([
			'request_turn_clarification'
		]);
		expect(
			selectJevToolDefinitions(tools, probabilities, 0.3, [
				'update_onto_asset',
				'not_mounted_tool'
			]).map((t) => t.function.name)
		).toEqual([
			'request_turn_clarification',
			'list_onto_documents',
			'search_onto_documents',
			'search_onto_assets',
			'update_onto_asset'
		]);
	});
});

describe('mountToolPins', () => {
	const surface = [
		'get_project_overview',
		'get_document_outline',
		'read_document_section',
		'update_onto_document'
	].map(tool);
	const pins = ['get_document_outline', 'read_document_section'];

	it('puts back the readers a document card needs, in surface order, and says so', () => {
		const selected = request({ tools: [tool('get_project_overview')] });
		const next = mountToolPins(selected, surface, pins);
		expect(next.tools.map((t) => t.function.name)).toEqual([
			'get_project_overview',
			'get_document_outline',
			'read_document_section'
		]);
		expect(next.messages.at(-1)?.content).toContain(
			'Also callable this pass: get_document_outline, read_document_section.'
		);
	});

	it('leaves the request alone when nothing is missing, no pins, or a tool is held', () => {
		const full = request({ tools: surface });
		expect(mountToolPins(full, surface, pins)).toBe(full);
		const selected = request({ tools: [tool('get_project_overview')] });
		expect(mountToolPins(selected, surface, undefined)).toBe(selected);
		const held = request({ tools: [], heldWriteToolNames: ['update_onto_document'] });
		expect(
			mountToolPins(held, surface, ['update_onto_document']).tools.map((t) => t.function.name)
		).toEqual([]);
	});
});

// 2026-12-05: open_item and list_items (and the cross-project search beside them) are how a
// turn follows any id it is shown. When the web sends them they are kept like the controls,
// and Jev is not asked about them. A request without them is selected exactly as before.
describe('reach reads are never trimmed away', () => {
	const REACH_SURFACE = [
		'request_turn_clarification',
		'open_item',
		'list_items',
		'get_project_overview',
		'search_all_projects',
		'read_document_section',
		'list_onto_tasks',
		'web_search'
	];

	it('keeps them when Jev scores them 0, and when Jev gives no score at all', () => {
		const tools = REACH_SURFACE.map(tool);
		expect(
			selectJevToolDefinitions(tools, {
				open_item: 0,
				list_items: 0,
				search_all_projects: 0,
				get_project_overview: 0.9,
				read_document_section: 0,
				list_onto_tasks: 0,
				web_search: 0
			}).map((t) => t.function.name)
		).toEqual([
			'request_turn_clarification',
			'open_item',
			'list_items',
			'get_project_overview',
			'search_all_projects',
			// A long document opened by id is continued with this read.
			'read_document_section'
		]);
		expect(
			selectJevToolDefinitions(tools, { get_project_overview: 0.9 }).map(
				(t) => t.function.name
			)
		).toEqual([
			'request_turn_clarification',
			'open_item',
			'list_items',
			'get_project_overview',
			'search_all_projects',
			'read_document_section'
		]);
	});

	it('names only tools the request carries, and nothing on a request without a reach read', () => {
		expect([...alwaysKeptReachToolNames(REACH_SURFACE.map(tool))].sort()).toEqual([
			'list_items',
			'open_item',
			'search_all_projects'
		]);
		expect([...alwaysKeptReachToolNames(['open_item', 'web_search'].map(tool))]).toEqual([
			'open_item'
		]);
		// Today's surfaces: the cross-project search stays Jev's call, as before.
		const today = [
			'get_project_overview',
			'search_all_projects',
			'list_onto_tasks',
			'web_search'
		];
		expect(alwaysKeptReachToolNames(today.map(tool)).size).toBe(0);
		expect(
			selectJevToolDefinitions(today.map(tool), {
				get_project_overview: 0.9,
				search_all_projects: 0.1,
				list_onto_tasks: 0.1,
				web_search: 0.1
			}).map((t) => t.function.name)
		).toEqual(['get_project_overview']);
		expect(
			Object.keys(buildJevToolSelectionBody(request({ tools: today.map(tool) }))!.questions)
		).toEqual(['current_turn_write_commission', ...today]);
	});

	it('does not ask Jev about them, and keeps each question pointed at its catalog entry', () => {
		const body = buildJevToolSelectionBody(request({ tools: REACH_SURFACE.map(tool) }))!;
		const asked = [
			'get_project_overview',
			'read_document_section',
			'list_onto_tasks',
			'web_search'
		];
		expect(Object.keys(body.questions)).toEqual(['current_turn_write_commission', ...asked]);
		expect(body.state.catalog.map((entry) => entry.name)).toEqual(asked);
		asked.forEach((name, index) => {
			expect(
				(body.questions[name] as { instructions: { question: string } }).instructions
					.question
			).toContain(`\`catalog[${index}]\` (${name})`);
		});
		const serialized = JSON.stringify(body);
		for (const name of ['open_item', 'list_items', 'search_all_projects']) {
			expect(serialized, name).not.toContain(name);
		}
	});

	it('keeps them through a real selection pass and names them as callable', async () => {
		// Jev answers only what it was asked: the reach reads have no answer at all.
		const fetchImpl = vi.fn(async () =>
			jevResponse({
				get_project_overview: 0.02,
				read_document_section: 0.01,
				list_onto_tasks: 0.9,
				web_search: 0.03
			})
		);
		const { instance, receipts } = selector(fetchImpl as unknown as typeof fetch);
		const selected = await instance.select(request({ tools: REACH_SURFACE.map(tool) }));
		const kept = [
			'request_turn_clarification',
			'open_item',
			'list_items',
			'search_all_projects',
			'read_document_section',
			'list_onto_tasks'
		];
		expect(selected.tools.map((t) => t.function.name)).toEqual(kept);
		expect(receipts[0]).toMatchObject({ status: 'selected', selectedToolNames: kept });
		expect(selected.messages.at(-1)?.content).toContain('open_item, list_items');
	});

	it('still holds writes on a turn that carries the reach reads', async () => {
		const tools = [...REACH_SURFACE.map(tool), ...ONTOLOGY_WRITE_TOOLS.slice(0, 1)].map(
			(definition) => definition as AgenticChatTurnProviderToolV1
		);
		const writeName = tools.at(-1)!.function.name;
		const fetchImpl = vi.fn(async () =>
			jevResponse({
				get_project_overview: 0.9,
				read_document_section: 0,
				list_onto_tasks: 0,
				web_search: 0,
				[writeName]: 0.9
			})
		);
		const { instance } = selector(fetchImpl as unknown as typeof fetch, {
			holdUncommissionedWrites: true
		});
		const selected = await instance.select(request({ tools }));
		const names = selected.tools.map((t) => t.function.name);
		expect(names).toEqual(expect.arrayContaining(['open_item', 'list_items']));
		expect(names).not.toContain(writeName);
		expect(selected.heldWriteToolNames).toEqual([writeName]);
	});

	it('binds both reach reads to their catalog ops in the worker loop catalog', () => {
		const catalog = getAgenticChatLoopToolCatalog();
		for (const name of ['open_item', 'list_items']) {
			expect(catalog.byToolName[name], name).toMatchObject({
				op: TOOL_OPERATIONS[name]!.op,
				kind: 'read'
			});
		}
		expect(catalog.byToolName.open_item!.op).toBe('onto.item.get');
		expect(catalog.byToolName.list_items!.op).toBe('onto.item.list');
	});
});

// Tasker 178: the web mounts read_saved_text only in a chat that has a saved text. Then it is
// kept on every message whatever Jev scores, and Jev is never asked about it. A request
// without it is selected, and asks Jev, exactly as before.
describe('the saved text read is never trimmed away', () => {
	const WITH_SAVED_TEXT = [
		'request_turn_clarification',
		'get_project_overview',
		'list_onto_tasks',
		'web_search',
		'read_saved_text'
	];
	const WITHOUT = WITH_SAVED_TEXT.filter((name) => name !== 'read_saved_text');
	const SCORES = { get_project_overview: 0.9, list_onto_tasks: 0.1, web_search: 0.1 };

	it('keeps it when Jev scores it 0 or gives no score at all', () => {
		const tools = WITH_SAVED_TEXT.map(tool);
		const kept = ['request_turn_clarification', 'get_project_overview', 'read_saved_text'];
		expect(
			selectJevToolDefinitions(tools, { ...SCORES, read_saved_text: 0 }).map(
				(t) => t.function.name
			)
		).toEqual(kept);
		expect(selectJevToolDefinitions(tools, SCORES).map((t) => t.function.name)).toEqual(kept);
		expect([...alwaysKeptChatReadToolNames(tools)]).toEqual(['read_saved_text']);
	});

	it('does not ask Jev about it: the picker request is the one sent without it', () => {
		const withIt = buildJevToolSelectionBody(request({ tools: WITH_SAVED_TEXT.map(tool) }))!;
		const without = buildJevToolSelectionBody(request({ tools: WITHOUT.map(tool) }))!;
		expect(JSON.stringify(withIt)).toBe(JSON.stringify(without));
		expect(JSON.stringify(withIt)).not.toContain('read_saved_text');
	});

	it('changes nothing when it is not mounted', () => {
		const tools = WITHOUT.map(tool);
		expect(alwaysKeptChatReadToolNames(tools).size).toBe(0);
		expect(selectJevToolDefinitions(tools, SCORES).map((t) => t.function.name)).toEqual([
			'request_turn_clarification',
			'get_project_overview'
		]);
		const body = buildJevToolSelectionBody(request({ tools }))!;
		expect(Object.keys(body.questions)).toEqual([
			'current_turn_write_commission',
			'get_project_overview',
			'list_onto_tasks',
			'web_search'
		]);
		expect(body.state.catalog.map((entry) => entry.name)).toEqual([
			'get_project_overview',
			'list_onto_tasks',
			'web_search'
		]);
		// The same as a surface that never carried a control or a saved text.
		const bare = buildJevToolSelectionBody(request({ tools: SURFACE.map(tool) }))!;
		expect(Object.keys(bare.questions)).toEqual(['current_turn_write_commission', ...SURFACE]);
	});

	it('rides beside the reach reads without changing what they keep', () => {
		const tools = ['open_item', 'list_items', 'search_all_projects', ...WITH_SAVED_TEXT].map(
			tool
		);
		expect([...alwaysKeptReachToolNames(tools)].sort()).toEqual([
			'list_items',
			'open_item',
			'search_all_projects'
		]);
		expect(selectJevToolDefinitions(tools, {}).map((t) => t.function.name)).toEqual([
			'open_item',
			'list_items',
			'search_all_projects',
			'request_turn_clarification',
			'read_saved_text'
		]);
	});

	it('keeps it through a real selection pass', async () => {
		// Jev answers only what it was asked: read_saved_text has no answer at all.
		const fetchImpl = vi.fn(async () => jevResponse(SCORES));
		const { instance, receipts } = selector(fetchImpl as unknown as typeof fetch);
		const selected = await instance.select(request({ tools: WITH_SAVED_TEXT.map(tool) }));
		const kept = ['request_turn_clarification', 'get_project_overview', 'read_saved_text'];
		expect(selected.tools.map((t) => t.function.name)).toEqual(kept);
		expect(receipts[0]).toMatchObject({ status: 'selected', selectedToolNames: kept });
		const sent = JSON.parse(
			String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body)
		) as { questions: Record<string, unknown> };
		expect(Object.keys(sent.questions)).not.toContain('read_saved_text');
	});
});

describe('buildJevToolSelectionBody', () => {
	it('sends the user turn and recent conversation, never the system prompt', () => {
		const body = buildJevToolSelectionBody(request())!;
		expect(body.state.current_request).toBe('Where are we on this project?');
		expect(body.state.recent_conversation).toEqual([
			{ role: 'assistant', content: 'Earlier reply' }
		]);
		expect(JSON.stringify(body)).not.toContain('Private system prompt');
		expect(Object.keys(body.questions)).toEqual(['current_turn_write_commission', ...SURFACE]);
		expect(body.provider).toEqual({
			allow_fallbacks: false,
			data_collection: 'deny',
			zdr: true
		});
	});
});

describe('JevToolSelector', () => {
	it('keeps a request-pinned schema through classification', async () => {
		const fetchImpl = vi.fn(async () => jevResponse(OVERVIEW_ONLY));
		const { instance } = selector(fetchImpl as unknown as typeof fetch);

		const selected = await instance.select(
			request({ toolSelectionPins: ['list_calendar_events'] })
		);

		expect(selected.tools.map((t) => t.function.name)).toEqual([
			'get_project_overview',
			'list_calendar_events'
		]);
	});

	it('narrows the schemas and names the callable set for the model', async () => {
		const fetchImpl = vi.fn(async () => jevResponse(OVERVIEW_ONLY));
		const { instance, receipts } = selector(fetchImpl as unknown as typeof fetch);

		const selected = await instance.select(request());

		expect(fetchImpl).toHaveBeenCalledWith(
			JEV_TOOL_SELECTION_ENDPOINT,
			expect.objectContaining({ method: 'POST', redirect: 'error' })
		);
		expect(selected.tools.map((t) => t.function.name)).toEqual(['get_project_overview']);
		expect(selected.toolChoice).toBe('auto');
		expect(selected.messages.at(-1)).toEqual({
			role: 'system',
			content: expect.stringContaining(
				'callable schemas for this pass are get_project_overview.'
			)
		});
		expect(receipts).toEqual([
			expect.objectContaining({
				mode: 'on',
				status: 'selected',
				reason: 'classified',
				threshold: 0.3,
				selectedToolNames: ['get_project_overview'],
				probabilities: { current_turn_write_commission: 0, ...OVERVIEW_ONLY },
				costUsd: 0.0003
			})
		]);
	});

	it('requires both a current write commission and a relevant mutation tool', async () => {
		const surface = [...SURFACE, 'update_onto_task'].map(tool);
		const scores = {
			current_turn_write_commission: JEV_WRITE_COMMISSION_THRESHOLD,
			get_project_overview: 0.2,
			list_onto_tasks: 0.9,
			web_search: 0.97,
			list_calendar_events: 0.02,
			update_onto_task: JEV_WRITE_COMMISSION_THRESHOLD
		};
		const { instance, receipts } = selector(
			vi.fn(async () => jevResponse(scores)) as unknown as typeof fetch
		);

		const selected = await instance.select(request({ tools: surface }));

		// A read scoring 0.97 is relevance, not a commission; only admitted
		// mutation tools count, and the message text is never consulted.
		expect(selected.commissionedWriteToolNames).toEqual(['update_onto_task']);
		expect(receipts[0]?.commissionedWriteToolNames).toEqual(['update_onto_task']);
		const readiness = selector(
			vi.fn(async () =>
				jevResponse({
					...scores,
					current_turn_write_commission: 0.1,
					update_onto_task: 0.99
				})
			) as unknown as typeof fetch
		);
		const readOnly = await readiness.instance.select(request({ tools: surface }));
		expect(readOnly.commissionedWriteToolNames).toBeUndefined();
		expect(readOnly.tools.some((tool) => tool.function.name === 'update_onto_task')).toBe(true);

		const below = selector(
			vi.fn(async () =>
				jevResponse({ ...scores, update_onto_task: JEV_WRITE_COMMISSION_THRESHOLD - 0.01 })
			) as unknown as typeof fetch
		);
		const unselected = await below.instance.select(request({ tools: surface }));
		expect(unselected.commissionedWriteToolNames).toBeUndefined();
		expect(
			commissionedWriteToolNamesFrom(surface, {
				current_turn_write_commission: 0.8,
				update_onto_task: 0.8,
				web_search: 0.99
			})
		).toEqual(['update_onto_task']);
	});

	it('skips Project Setup, whose four tools are all needed, without calling Jev', async () => {
		const fetchImpl = vi.fn();
		const { instance, receipts } = selector(fetchImpl as unknown as typeof fetch);
		const original = request({ contextType: 'project_create' });

		expectUnchangedSurface(await instance.select(original), original, 'skipped');
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(receipts[0]).toMatchObject({ status: 'skipped', reason: 'ineligible_surface' });
	});

	it('keeps goal and task creation with a new project', () => {
		const surface = [
			'create_onto_project',
			'create_onto_goal',
			'create_onto_task',
			'web_search'
		].map(tool);

		expect(
			selectJevToolDefinitions(surface, {
				create_onto_project: 0.9,
				create_onto_goal: 0.1,
				create_onto_task: 0.1,
				web_search: 0.01
			}).map((selected) => selected.function.name)
		).toEqual(['create_onto_project', 'create_onto_goal', 'create_onto_task']);
	});

	it('keeps goal lookup and creation available when a milestone schedule needs a parent', () => {
		const surface = [
			'create_onto_milestone',
			'list_onto_goals',
			'create_onto_goal',
			'web_search'
		].map(tool);
		const selected = selectJevToolDefinitions(surface, {
			create_onto_milestone: 0.9,
			list_onto_goals: 0.1,
			create_onto_goal: 0.1,
			web_search: 0.01
		});
		expect(selected.map((entry) => entry.function.name)).toEqual([
			'create_onto_milestone',
			'list_onto_goals',
			'create_onto_goal'
		]);
	});

	it('skips gate passes without calling Jev', async () => {
		const fetchImpl = vi.fn();
		const { instance, receipts } = selector(fetchImpl as unknown as typeof fetch);
		const original = request({ toolChoice: 'required' });

		expectUnchangedSurface(await instance.select(original), original, 'skipped');
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(receipts[0]).toMatchObject({ status: 'skipped', reason: 'ineligible_surface' });
	});

	it.each([
		['an HTTP error', async () => jevResponse(OVERVIEW_ONLY, 503), 'jev_http_503'],
		[
			'a partial answer set',
			async () => jevResponse({ get_project_overview: 0.9 }),
			'jev_answer_set'
		],
		[
			'an out-of-range answer',
			async () => jevResponse({ ...OVERVIEW_ONLY, web_search: 1.2 }),
			'jev_invalid_answer'
		]
	])('keeps the full surface on %s', async (_label, respond, reason) => {
		const { instance, receipts } = selector(vi.fn(respond) as unknown as typeof fetch);
		const original = request();

		expectUnchangedSurface(await instance.select(original), original, 'fallback');
		expect(receipts[0]).toMatchObject({ status: 'fallback', reason });
	});

	it('keeps the full surface when Jev is slower than its deadline', async () => {
		const fetchImpl = vi.fn(
			(_url: string, init: NonNullable<Parameters<typeof fetch>[1]>) =>
				new Promise<Response>((_, reject) =>
					init.signal!.addEventListener('abort', () => reject(init.signal!.reason))
				)
		);
		const { instance, receipts } = selector(fetchImpl as unknown as typeof fetch, {
			timeoutMs: 120
		});
		const original = request();

		expectUnchangedSurface(await instance.select(original), original, 'fallback');
		expect(receipts[0]).toMatchObject({ status: 'fallback', reason: 'jev_selection_timeout' });
	});

	it.each([
		[
			'an HTTP error',
			async () => jevResponse(OVERVIEW_ONLY, 503),
			'jev_http_503',
			'failure',
			0
		],
		[
			'a rate limit',
			async () => jevResponse(OVERVIEW_ONLY, 429),
			'jev_http_429',
			'rate_limited',
			0
		],
		[
			// Jev answered, so the call was paid for even though it was unusable.
			'a partial answer set',
			async () => jevResponse({ get_project_overview: 0.9 }),
			'jev_answer_set',
			'invalid_response',
			0.0003
		]
	])('records a usage row on %s', async (_label, respond, reason, status, totalCost) => {
		const logUsageToDatabase = vi.fn(async () => undefined);
		const { instance } = selector(vi.fn(respond) as unknown as typeof fetch, {
			usage: { logUsageToDatabase } satisfies UsageLogger
		});

		await instance.select(request());

		expect(logUsageToDatabase).toHaveBeenCalledOnce();
		expect(logUsageToDatabase).toHaveBeenCalledWith(
			expect.objectContaining({
				operationType: 'agentic_chat_tool_selection',
				status,
				totalCost,
				turnRunId: TURN_RUN_ID,
				metadata: expect.objectContaining({ status: 'fallback', reason })
			}),
			expect.any(AbortSignal)
		);
	});

	it('records a usage row when Jev times out', async () => {
		const logUsageToDatabase = vi.fn(async () => undefined);
		const fetchImpl = vi.fn(
			(_url: string, init: NonNullable<Parameters<typeof fetch>[1]>) =>
				new Promise<Response>((_, reject) =>
					init.signal!.addEventListener('abort', () => reject(init.signal!.reason))
				)
		);
		const { instance } = selector(fetchImpl as unknown as typeof fetch, {
			timeoutMs: 120,
			usage: { logUsageToDatabase } satisfies UsageLogger
		});

		await instance.select(request());

		expect(logUsageToDatabase).toHaveBeenCalledWith(
			expect.objectContaining({
				status: 'timeout',
				metadata: expect.objectContaining({ reason: 'jev_selection_timeout' })
			}),
			expect.any(AbortSignal)
		);
	});

	it('never waits on the usage-log write', async () => {
		const logUsageToDatabase = vi.fn(() => new Promise<void>(() => undefined));
		const { instance } = selector(
			vi.fn(async () => jevResponse(OVERVIEW_ONLY)) as unknown as typeof fetch,
			{ usage: { logUsageToDatabase } satisfies UsageLogger }
		);

		const selected = await instance.select(request());

		expect(selected.tools).toHaveLength(1);
		expect(logUsageToDatabase).toHaveBeenCalledWith(
			expect.objectContaining({
				operationType: 'agentic_chat_tool_selection',
				modelUsed: 'typesafe/jev-1.13-20260917',
				totalCost: 0.0003,
				turnRunId: TURN_RUN_ID,
				metadata: expect.objectContaining({
					passRole: 'tool_selection',
					probabilities: { current_turn_write_commission: 0, ...OVERVIEW_ONLY }
				})
			}),
			expect.any(AbortSignal)
		);
	});

	it('shadow mode returns the untouched request and classifies in the background', async () => {
		let respond!: (response: Response) => void;
		const fetchImpl = vi.fn(() => new Promise<Response>((resolve) => (respond = resolve)));
		const { instance, receipts } = selector(fetchImpl as unknown as typeof fetch, {
			mode: 'shadow'
		});
		const original = request();

		await expect(instance.select(original)).resolves.toBe(original);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(receipts).toEqual([]);

		respond(jevResponse(OVERVIEW_ONLY));
		await vi.waitFor(() => expect(receipts).toHaveLength(1));
		expect(receipts[0]).toMatchObject({
			mode: 'shadow',
			status: 'selected',
			selectedToolNames: ['get_project_overview']
		});
	});
});

describe('AGENTIC_CHAT_JEV_TOOL_SELECTION', () => {
	const env = {
		PRIVATE_OPENROUTER_API_KEY: 'provider-secret',
		AGENTIC_CHAT_OPENROUTER_MODEL: 'deepseek/deepseek-v4-flash'
	};

	it('defaults on and accepts shadow and the off kill switch', () => {
		expect(loadAgenticChatConfig(env).jevToolSelection).toBe('on');
		for (const mode of ['off', 'shadow', 'on'] as const) {
			expect(
				loadAgenticChatConfig({ ...env, AGENTIC_CHAT_JEV_TOOL_SELECTION: mode })
					.jevToolSelection
			).toBe(mode);
		}
	});

	it('rejects anything else at startup', () => {
		expect(() =>
			loadAgenticChatConfig({ ...env, AGENTIC_CHAT_JEV_TOOL_SELECTION: 'true' })
		).toThrow('AGENTIC_CHAT_JEV_TOOL_SELECTION must be exactly off, shadow, or on');
	});
});

describe('AGENTIC_CHAT_HOLD_UNCOMMISSIONED_WRITES', () => {
	const env = {
		PRIVATE_OPENROUTER_API_KEY: 'provider-secret',
		AGENTIC_CHAT_OPENROUTER_MODEL: 'deepseek/deepseek-v4-flash'
	};

	it('defaults off and accepts exactly true or false', () => {
		expect(loadAgenticChatConfig(env).holdUncommissionedWrites).toBe(false);
		expect(
			loadAgenticChatConfig({ ...env, AGENTIC_CHAT_HOLD_UNCOMMISSIONED_WRITES: 'true' })
				.holdUncommissionedWrites
		).toBe(true);
		expect(
			loadAgenticChatConfig({ ...env, AGENTIC_CHAT_HOLD_UNCOMMISSIONED_WRITES: 'false' })
				.holdUncommissionedWrites
		).toBe(false);
		expect(() =>
			loadAgenticChatConfig({ ...env, AGENTIC_CHAT_HOLD_UNCOMMISSIONED_WRITES: 'on' })
		).toThrow('AGENTIC_CHAT_HOLD_UNCOMMISSIONED_WRITES must be exactly true or false');
	});
});

describe('Jev selection inside a turn', () => {
	function readDefinition(name: string): ChatToolDefinition {
		return tool(name) as unknown as ChatToolDefinition;
	}

	function executionInput(
		definitions: ChatToolDefinition[] = SURFACE.map(readDefinition),
		promptSections: JsonObject[] = []
	): AgenticChatWorkerExecutionInputV1 {
		const claim = {
			outcome: 'claimed',
			executionMayStart: true,
			turnRunId: TURN_RUN_ID,
			queueJobId: '40000000-0000-4000-8000-000000000004',
			sessionId: SESSION_ID,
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
				promptSections,
				toolSurface: {
					surfaceProfile: 'project_default',
					toolNames: definitions.map((definition) => definition.function.name),
					definitions
				}
			},
			createdAt: '2026-08-03T12:00:00.000Z',
			retainUntil: '2026-08-10T12:00:00.000Z',
			contentHash: '0'.repeat(64)
		} satisfies TurnInputArtifactV1;
		return {
			claim,
			streamRunId: 'stream-run-1',
			clientTurnId: 'client-turn-1',
			requestPayload: {
				clientTurnId: 'client-turn-1',
				streamRunId: 'stream-run-1',
				message: 'Where are we on this project?',
				attachments: [],
				context: { type: 'project', entityId: 'project-1', projectId: 'project-1' }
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
			artifact
		};
	}

	// Optional second stage of scripts/writer-replay.mjs. No transport, real users,
	// credentials, queue or tool execution. Exercise the selector with fixed scores.
	const directory = process.env.BUILDOS_WRITER_REPLAY_DIR;
	if (directory)
		it('renders seven synthetic writer requests', async () => {
			const admitted: Array<{
				fixture: { id: string; message: string };
				requestPayload: AgenticChatWorkerExecutionInputV1['requestPayload'];
				artifact: TurnInputArtifactV1;
			}> = JSON.parse(readFileSync(join(directory, 'admitted.json'), 'utf8'));
			expect(admitted).toHaveLength(7);
			const requests = [];
			for (const { fixture, requestPayload, artifact } of admitted) {
				const turn = { ...executionInput(), requestPayload, artifact };
				const { request } = buildBaseProviderRequest(
					turn,
					PROCESSING_TOKEN,
					new AbortController().signal,
					ALL_AGENTIC_CHAT_MUTATION_CAPABILITIES_V1,
					false,
					true
				);
				const save = fixture.id === 'save';
				const { instance, receipts } = selector(async (_, init) => {
					const { questions } = JSON.parse(String(init?.body));
					return jevResponse(
						Object.fromEntries(
							Object.keys(questions).map((name) => [
								name,
								save &&
								['current_turn_write_commission', 'update_onto_document'].includes(
									name
								)
									? 0.95
									: 0.01
							])
						)
					);
				});
				const selected = await instance.select(request);
				expect(receipts[0]?.status).toBe(
					request.contextType === 'project_create' ? 'skipped' : 'selected'
				);
				let { request: actor } = appendTurnRules(selected, turn);
				if (save) {
					expect(actor.tools.map((t) => t.function.name)).toEqual(
						expect.arrayContaining([
							'get_onto_document_details',
							'read_document_section',
							'update_onto_document'
						])
					);
					const args = {
						document_id: '33333333-3333-4333-8333-333333333333',
						content_source: 'user_verbatim',
						content: fixture.message.split('\n\n').at(-1)!
					};
					const call = {
						id: 'save-1',
						name: 'update_onto_document',
						arguments: args,
						canonicalArguments: JSON.stringify(args),
						canonicalProviderArguments: JSON.stringify(args),
						kind: 'mutation' as const,
						logicalOperationId: 'edit',
						operationName: 'onto.document.update',
						downstreamIdempotencySupported: true
					};
					actor = buildContinuationRequest(
						actor,
						[call],
						[
							{
								providerToolCallId: call.id,
								toolName: call.name,
								arguments: args,
								execution: {
									result: {
										message: 'Script updated.',
										document_id: args.document_id,
										title: 'Script'
									},
									executionTimeMs: null,
									tokensConsumed: null,
									affectedEntities: [],
									toolCategory: 'ontology_action',
									resultCount: null,
									zeroResult: null,
									requiresUserAction: false
								},
								mutation: {
									effectId: '44444444-4444-4444-8444-444444444444',
									logicalOperationId: 'edit',
									operationName: call.operationName,
									replayed: false
								}
							}
						]
					);
				}
				requests.push({
					fixture,
					messages: actor.messages,
					tools: actor.tools,
					available: request.tools.length,
					selection: receipts[0]?.status
				});
			}
			writeFileSync(join(directory, 'requests.json'), JSON.stringify(requests), {
				flag: 'wx'
			});
		});

	function clientWithRounds(rounds: AgenticChatTurnProviderClientEventV1[][]) {
		return {
			stream: vi.fn<AgenticChatTurnProviderClientPortV1['stream']>(() => {
				const events = rounds.shift() ?? [];
				return (async function* () {
					for (const event of events) yield event;
				})();
			})
		};
	}

	function readRound(id: string, name: string, args: JsonObject = {}) {
		return [
			{
				type: 'tool_call',
				toolCall: [
					{
						index: 0,
						id,
						type: 'function',
						function: { name, arguments: JSON.stringify(args) }
					}
				]
			},
			{ type: 'done', finishedReason: 'tool_calls' }
		] satisfies AgenticChatTurnProviderClientEventV1[];
	}

	async function collect(stream: AsyncIterable<AgenticChatProviderStepV1>) {
		const steps: AgenticChatProviderStepV1[] = [];
		for await (const step of stream) steps.push(step);
		return steps;
	}

	function adapter(
		client: AgenticChatTurnProviderClientPortV1,
		fetchImpl: typeof fetch
	): AgenticChatTurnProviderAdapter {
		return new AgenticChatTurnProviderAdapter({
			client,
			capacity: new AgenticChatProviderCapacity({ configured: true, concurrency: 1 }),
			toolSelector: new JevToolSelector({ apiKey: 'provider-secret', mode: 'on', fetchImpl })
		});
	}

	const names = (call: [{ tools: readonly AgenticChatTurnProviderToolV1[] }] | undefined) =>
		call?.[0].tools.map((t) => t.function.name);

	it('sends the narrowed surface on the opening pass and keeps it for the continuation', async () => {
		const client = clientWithRounds([
			readRound('read-1', 'get_project_overview', { project_id: 'project-1' }),
			[
				{ type: 'text', content: 'Two tasks are blocked.' },
				{ type: 'done', finishedReason: 'stop' }
			]
		]);
		const invocation = await adapter(
			client,
			vi.fn(async () => jevResponse(OVERVIEW_ONLY)) as unknown as typeof fetch
		).prepare({
			executionInput: executionInput(),
			processingToken: PROCESSING_TOKEN,
			signal: new AbortController().signal
		});

		await collect(invocation.stream());
		await collect(
			invocation.continueWithToolResults!({
				round: 2,
				results: [
					{
						providerToolCallId: 'read-1',
						toolName: 'get_project_overview',
						arguments: { project_id: 'project-1' },
						execution: {
							result: { ok: true },
							executionTimeMs: 1,
							tokensConsumed: null,
							affectedEntities: [],
							toolCategory: 'utility',
							resultCount: 1,
							zeroResult: false,
							requiresUserAction: false
						}
					}
				]
			})
		);

		expect(client.stream).toHaveBeenCalledTimes(2);
		expect(names(client.stream.mock.calls[0])).toEqual(['get_project_overview']);
		expect(names(client.stream.mock.calls[1])).toEqual(['get_project_overview']);
	});

	it('mounts the tools the found context needs, after selection narrowed the surface', async () => {
		const client = clientWithRounds([
			[
				{ type: 'text', content: 'From the card.' },
				{ type: 'done', finishedReason: 'stop' }
			]
		]);
		const contextFinder = {
			find: vi.fn(async () => ({
				step: {
					type: 'semantic' as const,
					transitionId: 'context-1',
					phase: 'stream' as const,
					eventType: 'context_selection',
					currentActivity: 'Finding relevant project context...',
					eventPayload: { type: 'context_selection' }
				},
				injection: 'WORKING CONTEXT: a document card',
				toolPins: ['list_onto_tasks']
			}))
		};
		const invocation = await new AgenticChatTurnProviderAdapter({
			client,
			capacity: new AgenticChatProviderCapacity({ configured: true, concurrency: 1 }),
			toolSelector: new JevToolSelector({
				apiKey: 'provider-secret',
				mode: 'on',
				fetchImpl: vi.fn(async () => jevResponse(OVERVIEW_ONLY)) as unknown as typeof fetch
			}),
			contextFinder
		} as unknown as ConstructorParameters<typeof AgenticChatTurnProviderAdapter>[0]).prepare({
			executionInput: executionInput(),
			processingToken: PROCESSING_TOKEN,
			signal: new AbortController().signal
		});

		await collect(invocation.stream());

		expect(names(client.stream.mock.calls[0])).toEqual([
			'get_project_overview',
			'list_onto_tasks'
		]);
	});

	it('executes a restored tool once and delivers its result to the actor', async () => {
		const projectId = '40000000-0000-4000-8000-000000000004';
		const task = {
			id: '41000000-0000-4000-8000-000000000041',
			project_id: projectId,
			title: 'Order the permit'
		};
		const args = { project_id: projectId };
		const client = clientWithRounds([
			readRound('omitted', 'list_onto_tasks', args),
			readRound('restored', 'list_onto_tasks', args),
			[
				{ type: 'text', content: 'The task is Order the permit.' },
				{ type: 'done', finishedReason: 'stop' }
			]
		]);
		const input = executionInput();
		input.requestPayload.context = { type: 'project', projectId, entityId: projectId };
		const signal = new AbortController().signal;
		const invocation = await adapter(
			client,
			vi.fn(async () => jevResponse(OVERVIEW_ONLY)) as unknown as typeof fetch
		).prepare({
			executionInput: input,
			processingToken: PROCESSING_TOKEN,
			signal
		});

		const steps = await collect(invocation.stream());
		expect(names(client.stream.mock.calls[0])).toEqual(['get_project_overview']);
		expect(names(client.stream.mock.calls[1])).toEqual(SURFACE);
		const instruction = String(client.stream.mock.calls[1]![0].messages.at(-1)?.content);
		expect(instruction).toContain('Call the needed tool now');
		expect(instruction).not.toContain('Do not call list_onto_tasks');
		const reads = steps.filter((step) => step.type === 'read_tool');
		expect(reads).toHaveLength(1);
		const read = reads[0]!;
		expect(read).toMatchObject({
			toolName: 'list_onto_tasks',
			providerToolCallId: 'restored',
			arguments: args
		});
		expect(read.validationFailure).toBeUndefined();

		const tasks = {
			select: vi.fn().mockReturnThis(),
			order: vi.fn().mockReturnThis(),
			is: vi.fn().mockReturnThis(),
			eq: vi.fn().mockReturnThis(),
			limit: vi.fn().mockResolvedValue({ data: [task], count: 1, error: null })
		};
		const users = {
			select: vi.fn().mockReturnThis(),
			eq: vi.fn().mockReturnThis(),
			maybeSingle: vi.fn().mockResolvedValue({ data: { timezone: 'UTC' }, error: null })
		};
		const assertProjectAccess = vi.fn(async () => undefined);
		const executor = new AgenticChatToolExecutionAdapter(
			{
				from: (table: string) => (table === 'users' ? users : tasks)
			} as never,
			{
				createAccessAdapter: () => ({
					getActorId: vi.fn(),
					resolveProjectSummaries: vi.fn(),
					assertProjectAccess,
					assertEntityAccess: vi.fn()
				})
			}
		);
		const execution = await executor.execute({
			...read,
			executionInput: input,
			processingToken: PROCESSING_TOKEN,
			signal
		});
		expect(assertProjectAccess).toHaveBeenCalledExactlyOnceWith(projectId, 'read');
		expect(tasks.eq).toHaveBeenCalledWith('project_id', projectId);
		expect(execution.result).toMatchObject({ tasks: [expect.objectContaining(task)] });
		const closing = await collect(
			invocation.continueWithToolResults!({
				round: 2,
				results: [{ ...read, execution }]
			})
		);
		expect(client.stream.mock.calls[2]![0].messages).toContainEqual(
			expect.objectContaining({
				role: 'tool',
				tool_call_id: 'restored',
				content: expect.stringContaining(task.title)
			})
		);
		expect(closing[0]).toEqual({ type: 'text_delta', text: 'The task is Order the permit.' });
	});

	it('keeps the full surface when Jev is unavailable', async () => {
		const client = clientWithRounds([
			[
				{ type: 'text', content: 'Answer.' },
				{ type: 'done', finishedReason: 'stop' }
			]
		]);
		const invocation = await adapter(
			client,
			vi.fn(async () => {
				throw new TypeError('fetch failed');
			}) as unknown as typeof fetch
		).prepare({
			executionInput: executionInput(),
			processingToken: PROCESSING_TOKEN,
			signal: new AbortController().signal
		});

		await collect(invocation.stream());

		expect(names(client.stream.mock.calls[0])).toEqual(SURFACE);
	});
	// Pipeline audit 2026-10-17 (S5 cause a + Q1): the write hold, the
	// commission shadow log, and the Rules for This Turn playbook pick all read
	// Jev's structured answers. No message text is classified anywhere here.
	describe('write commission on the worker lane', () => {
		const TASK_ID = '41000000-0000-4000-8000-000000000041';
		const WRITE_NAMES = ['update_onto_task', 'create_onto_task'];

		function writeDefinition(name: string): ChatToolDefinition {
			return ONTOLOGY_WRITE_TOOLS.find(
				(definition) => definition.function.name === name
			)! as unknown as ChatToolDefinition;
		}

		function writeInput(promptSections: JsonObject[] = []) {
			return executionInput(
				[...SURFACE.map(readDefinition), ...WRITE_NAMES.map(writeDefinition)],
				promptSections
			);
		}

		const READ_TURN = {
			current_turn_write_commission: 0.1,
			...OVERVIEW_ONLY,
			// Relevance is not a commission: the task tools look relevant to a
			// status question, but nothing was asked to change.
			update_onto_task: 0.9,
			create_onto_task: 0.05
		};
		const CREATE_TURN = {
			...READ_TURN,
			current_turn_write_commission: 0.86,
			update_onto_task: 0.1,
			create_onto_task: 0.92
		};

		function observations() {
			return {
				observe: vi.fn<AgenticChatExecutionObservationPortV1['observe']>(
					async () => undefined
				)
			};
		}

		function commissionReceipt(port: ReturnType<typeof observations>) {
			const receipts = port.observe.mock.calls
				.map(([input]) => input)
				.filter((input) => input.eventType === 'provider_commission_observed');
			expect(receipts).toHaveLength(1);
			expect(receipts[0]!.phase).toBe('provider');
			return receipts[0]!.payload;
		}

		function writeAdapter(
			client: AgenticChatTurnProviderClientPortV1,
			scores: Record<string, number> | 'unavailable',
			options: {
				hold?: boolean;
				port?: ReturnType<typeof observations>;
			} = {}
		) {
			return new AgenticChatTurnProviderAdapter(
				{
					client,
					capacity: new AgenticChatProviderCapacity({ configured: true, concurrency: 1 }),
					toolSelector: new JevToolSelector({
						apiKey: 'provider-secret',
						mode: 'on',
						holdUncommissionedWrites: options.hold,
						fetchImpl: vi.fn(async () => {
							if (scores === 'unavailable') throw new TypeError('fetch failed');
							return jevResponse(scores);
						}) as unknown as typeof fetch
					}),
					executionObservations: options.port
				},
				2_000,
				16,
				{ updateOntoTask: true, createOntoTask: true }
			);
		}

		function answer(text: string): AgenticChatTurnProviderClientEventV1[] {
			return [
				{ type: 'text', content: text },
				{ type: 'done', finishedReason: 'stop' }
			];
		}

		async function run(
			scores: Record<string, number> | 'unavailable',
			rounds: AgenticChatTurnProviderClientEventV1[][],
			options: { hold?: boolean; promptSections?: JsonObject[] } = {}
		) {
			const client = clientWithRounds(rounds);
			const port = observations();
			const invocation = await writeAdapter(client, scores, {
				hold: options.hold,
				port
			}).prepare({
				executionInput: writeInput(options.promptSections),
				processingToken: PROCESSING_TOKEN,
				signal: new AbortController().signal
			});
			const steps = await collect(invocation.stream());
			return { client, port, steps };
		}

		it('with the hold on, offers no write schema on a turn Jev scores as uncommissioned, on any pass', async () => {
			const { client, port, steps } = await run(
				READ_TURN,
				[
					// The model reaches for the held write anyway.
					readRound('write-1', 'update_onto_task', {
						task_id: TASK_ID,
						state_key: 'done'
					}),
					answer('Nothing has changed yet. Want me to mark it done?')
				],
				{ hold: true }
			);

			expect(names(client.stream.mock.calls[0])).toEqual(['get_project_overview']);
			const opening = client.stream.mock.calls[0]![0];
			expect(opening.messages.at(-1)?.content).toContain(HELD_WRITES_INSTRUCTION);
			// The one surface repair restores the admitted surface minus the held writes.
			expect(names(client.stream.mock.calls[1])).toEqual(SURFACE);
			expect(steps.some((step) => step.type === 'mutating_tool')).toBe(false);
			expect(commissionReceipt(port)).toMatchObject({
				jev_status: 'selected',
				jev_write_commission: 0.1,
				jev_commissioned_write_tools: [],
				// The model reached for a held write: exactly the miss the log measures.
				proposed_write_tools: ['update_onto_task'],
				proposed_write_call_count: 1,
				writes_held: true,
				hold_enabled: true,
				awaiting_user_card: false,
				review_outcomes: [],
				turn_rules_playbook: null,
				finished_reason: 'stop'
			});
		});

		it('keeps the writes Jev commissions when the hold is on', async () => {
			const { client, port } = await run(
				CREATE_TURN,
				[answer('Which title?'), answer('Which title?'), answer('Which title?')],
				{ hold: true }
			);
			expect(names(client.stream.mock.calls[0])).toContain('create_onto_task');
			expect(
				client.stream.mock.calls[0]![0].messages.map((message) => message.content).join(
					'\n'
				)
			).not.toContain(HELD_WRITES_INSTRUCTION);
			expect(commissionReceipt(port)).toMatchObject({
				jev_write_commission: 0.86,
				jev_commissioned_write_tools: ['create_onto_task'],
				writes_held: false,
				hold_enabled: true
			});
		});

		it('is off by default and still writes the shadow receipt', async () => {
			const { client, port } = await run(READ_TURN, [answer('Two tasks are open.')]);
			// Today's behavior: a relevant write schema rides along unheld.
			expect(names(client.stream.mock.calls[0])).toEqual([
				'get_project_overview',
				'list_onto_tasks',
				'update_onto_task'
			]);
			expect(commissionReceipt(port)).toMatchObject({
				jev_status: 'selected',
				jev_write_commission: 0.1,
				proposed_write_tools: [],
				proposed_write_call_count: 0,
				writes_held: false,
				hold_enabled: false
			});
		});

		it('fails open when Jev is unavailable: the full surface, nothing held', async () => {
			const { client, port } = await run('unavailable', [answer('Answer.')], { hold: true });
			expect(names(client.stream.mock.calls[0])).toEqual([...SURFACE, ...WRITE_NAMES]);
			expect(commissionReceipt(port)).toMatchObject({
				jev_status: 'fallback',
				jev_write_commission: null,
				writes_held: false,
				hold_enabled: true
			});
		});

		it('writes the receipt once, when the turn finishes, never mid-turn', async () => {
			const { port } = await run(READ_TURN, [
				readRound('write-1', 'update_onto_task', { task_id: TASK_ID, state_key: 'done' })
			]);
			// The stream stops at the proposed write, which the executor runs (or
			// review holds) before the next pass; no receipt exists yet.
			expect(
				port.observe.mock.calls.filter(
					([input]) => input.eventType === 'provider_commission_observed'
				)
			).toHaveLength(0);
		});

		const RULES_SECTION: JsonObject = {
			id: 'situational_rules',
			title: 'Rules for This Turn',
			content: 'Playbook the user chose for this chat (Cold email):\n- Keep it short.',
			slots: { placement: 'after_user_message', preloadedSkillId: 'cold_email' }
		};
		const TASK_CANDIDATE: JsonObject = {
			id: 'operational_playbook_candidate',
			title: 'Rules for This Turn',
			content: 'Playbook for task writes this turn:\n\nWorkflow:\n- Read before you write.',
			slots: {
				skillId: 'task_management',
				entityKind: 'task',
				examples: {
					update: '- Update an existing task by its exact id',
					create: '- Create a task for a real follow-up'
				}
			}
		};

		it("appends the admission rules and the playbook Jev's commission picks after the user message", async () => {
			const { client, port } = await run(
				CREATE_TURN,
				[answer('Which title?'), answer('Which title?'), answer('Which title?')],
				{ promptSections: [RULES_SECTION, TASK_CANDIDATE] }
			);
			const { messages } = client.stream.mock.calls[0]![0];
			expect(messages[0]).toEqual({ role: 'system', content: 'System prompt\n' });
			const userIndex = messages.findIndex((message) => message.role === 'user');
			const rulesIndex = messages.findIndex(
				(message) =>
					typeof message.content === 'string' &&
					message.content.startsWith('## Rules for This Turn')
			);
			expect(rulesIndex).toBeGreaterThan(userIndex);
			const rules = String(messages[rulesIndex]!.content);
			expect(rules.indexOf('Playbook the user chose for this chat')).toBeLessThan(
				rules.indexOf('Playbook for task writes this turn:')
			);
			expect(rules).toContain('Worked example:\n- Create a task for a real follow-up');
			expect(rules).not.toContain('- Update an existing task by its exact id');
			expect(commissionReceipt(port)).toMatchObject({
				turn_rules_playbook: 'task_management'
			});
		});

		it('appends no write playbook when Jev scores no commission', async () => {
			const { client, port } = await run(READ_TURN, [answer('Two tasks are open.')], {
				promptSections: [RULES_SECTION, TASK_CANDIDATE]
			});
			const rules = client.stream.mock.calls[0]![0].messages.map((message) =>
				String(message.content)
			).find((content) => content.startsWith('## Rules for This Turn'));
			expect(rules).toContain('Playbook the user chose for this chat');
			expect(rules).not.toContain('Playbook for task writes this turn:');
			expect(commissionReceipt(port)).toMatchObject({ turn_rules_playbook: null });
		});
	});
});
