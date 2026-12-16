// apps/web/src/lib/components/agent/agent-chat-tool-presenter.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectFocus } from '$lib/types/agent-chat-enhancement';
import type { ChatContextType } from '@buildos/shared-types';
import {
	GATEWAY_SURFACE_PROFILE_NAMES,
	getGatewayDirectToolNamesForProfile,
	TOOL_METADATA
} from '@buildos/agentic-chat-runtime/catalog';
import {
	CATALOGED_TOOL_NAMES,
	createToolPresenter,
	formatCalendarDateLabel,
	formatDateOnlyLabel,
	formatErrorMessage,
	toolResultAwaitsUser,
	type ToolPresenterContext
} from './agent-chat-tool-presenter';
import { buildAgentTimeline } from './agent-chat-timeline';

interface TestHarness {
	ctx: ToolPresenterContext;
	setContextType: (v: ChatContextType | null) => void;
	setEntityId: (v: string | undefined) => void;
	setContextLabel: (v: string | null) => void;
	setProjectFocus: (v: ProjectFocus | null) => void;
	setResolvedProjectFocus: (v: ProjectFocus | null) => void;
	toastSuccess: ReturnType<typeof vi.fn>;
	toastError: ReturnType<typeof vi.fn>;
}

function makeHarness(): TestHarness {
	let contextType: ChatContextType | null = null;
	let entityId: string | undefined;
	let contextLabel: string | null = null;
	let projectFocus: ProjectFocus | null = null;
	let resolvedProjectFocus: ProjectFocus | null = null;
	const toastSuccess = vi.fn();
	const toastError = vi.fn();

	const ctx: ToolPresenterContext = {
		getContextType: () => contextType,
		getEntityId: () => entityId,
		getContextLabel: () => contextLabel,
		getProjectFocus: () => projectFocus,
		getResolvedProjectFocus: () => resolvedProjectFocus,
		toast: {
			success: toastSuccess,
			error: toastError
		},
		isDev: false
	};

	return {
		ctx,
		setContextType: (v) => (contextType = v),
		setEntityId: (v) => (entityId = v),
		setContextLabel: (v) => (contextLabel = v),
		setProjectFocus: (v) => (projectFocus = v),
		setResolvedProjectFocus: (v) => (resolvedProjectFocus = v),
		toastSuccess,
		toastError
	};
}

describe('agent-chat-tool-presenter — formatToolMessage', () => {
	it('formats a pending create_onto_task with inline target', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		expect(
			presenter.formatToolMessage('create_onto_task', { title: 'Write tests' }, 'pending')
		).toBe('Creating task: "Write tests"');
	});

	it('formats completed update_onto_task by resolving cached entity name', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		presenter.cacheEntityName('task', 'task-1', 'Refactor modal');
		expect(
			presenter.formatToolMessage('update_onto_task', { task_id: 'task-1' }, 'completed')
		).toBe('Updated task: "Refactor modal"');
	});

	it('labels a held change as waiting for the user, not as done', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		presenter.cacheEntityName('document', 'doc-1', 'Rate card');
		expect(
			presenter.formatToolMessage(
				'update_onto_document',
				{ document_id: 'doc-1' },
				'awaiting_user'
			)
		).toBe('Needs your choice to update document: "Rate card"');
	});

	it('labels proposal cards as needing a choice, and a card-less check as only a check', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		presenter.cacheEntityName('project', 'p-child', 'Content Ops');
		presenter.cacheEntityName('project', 'p-parent', 'Wayne Strategies');
		presenter.cacheEntityName('project', 'p-dest', 'DJ Internal');
		const nest = { project_id: 'p-child', parent_project_id: 'p-parent' };
		const detach = { project_id: 'p-child', parent_project_id: null };
		const combine = { source_project_id: 'p-child', destination_project_id: 'p-dest' };

		expect(presenter.formatToolMessage('propose_project_parent', nest, 'pending')).toBe(
			'Nesting project: "Content Ops → Wayne Strategies"'
		);
		expect(presenter.formatToolMessage('propose_project_parent', nest, 'awaiting_user')).toBe(
			'Needs your choice to nest project: "Content Ops → Wayne Strategies"'
		);
		expect(presenter.formatToolMessage('propose_project_parent', detach, 'awaiting_user')).toBe(
			'Needs your choice to detach project: "Content Ops"'
		);
		expect(
			presenter.formatToolMessage('propose_project_combine', combine, 'awaiting_user')
		).toBe('Needs your choice to combine projects: "Content Ops → DJ Internal"');
		// Blocked or already in place: no card, nothing changed; never "Nested"/"Combined".
		expect(presenter.formatToolMessage('propose_project_parent', nest, 'completed')).toBe(
			'Checked nesting project: "Content Ops → Wayne Strategies"'
		);
		expect(presenter.formatToolMessage('propose_project_combine', combine, 'completed')).toBe(
			'Checked combining projects: "Content Ops → DJ Internal"'
		);
		// A proposal never counts as a saved change.
		presenter.recordDataMutation('propose_project_combine', combine, true, {
			result: { requires_user_action: true }
		});
		expect(presenter.buildMutationSummary({ hasMessagesSent: true }).hasChanges).toBe(false);
	});

	it('reads requires_user_action at any result wrapping', () => {
		expect(toolResultAwaitsUser({ requires_user_action: true })).toBe(true);
		expect(toolResultAwaitsUser({ result: { requires_user_action: true } })).toBe(true);
		expect(toolResultAwaitsUser({ result: { result: { requires_user_action: true } } })).toBe(
			true
		);
		expect(toolResultAwaitsUser({ data: { requires_user_action: true } })).toBe(true);
		expect(toolResultAwaitsUser({ result: { requires_user_action: false } })).toBe(false);
		expect(toolResultAwaitsUser({ result: { document: { id: 'doc-1' } } })).toBe(false);
		expect(toolResultAwaitsUser(undefined)).toBe(false);
	});

	it('falls back to simplified format when no target is available', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		expect(presenter.formatToolMessage('search_ontology', {}, 'pending')).toBe(
			'Searching workspace...'
		);
		expect(presenter.formatToolMessage('search_ontology', {}, 'completed')).toBe(
			'Searched workspace'
		);
	});

	it('labels the reach reads in plain words', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		presenter.cacheEntityName('goal', 'goal-1', 'Launch the course');

		// A known id reads as its title; an unknown one never shows the raw id.
		expect(presenter.formatToolMessage('open_item', { id: 'goal-1' }, 'pending')).toBe(
			'Opening: "Launch the course"'
		);
		expect(presenter.formatToolMessage('open_item', { id: 'goal-1' }, 'completed')).toBe(
			'Opened: "Launch the course"'
		);
		expect(presenter.formatToolMessage('open_item', { id: 'unknown-id' }, 'pending')).toBe(
			'Opening item...'
		);
		expect(presenter.formatToolMessage('open_item', { id: 'unknown-id' }, 'failed')).toBe(
			'Failed to open item'
		);

		expect(
			presenter.formatToolMessage(
				'list_items',
				{ under: 'everything', kind: 'task' },
				'pending'
			)
		).toBe('Listing tasks...');
		expect(
			presenter.formatToolMessage(
				'list_items',
				{ under: 'goal-1', kind: 'task', state: 'overdue', assigned_to_me: true },
				'pending'
			)
		).toBe('Listing my overdue tasks: "Launch the course"');
		expect(
			presenter.formatToolMessage(
				'list_items',
				{ under: 'goal-1', kind: 'document', state: 'open' },
				'completed'
			)
		).toBe('Listed documents: "Launch the course"');
	});

	it('appends the error suffix on failure', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		const msg = presenter.formatToolMessage(
			'update_onto_task',
			{ title: 'x' },
			'failed',
			'Not found'
		);
		expect(msg).toBe('Failed to update task: "x" - Not found');
	});

	it('uses the unknown-tool fallback when no formatter is registered', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		expect(presenter.formatToolMessage('totally_new_tool', {}, 'pending')).toBe(
			'Using tool: totally_new_tool'
		);
		expect(presenter.formatToolMessage('totally_new_tool', {}, 'completed')).toBe(
			'Tool totally_new_tool completed'
		);
		expect(presenter.formatToolMessage('totally_new_tool', {}, 'failed', 'oops')).toBe(
			'Tool totally_new_tool failed - oops'
		);
	});

	it('formats skill_load pending / completed / failed using skill path', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		const skillArgs = { skill: 'calendar.schedule_event' };
		const pending = presenter.formatToolMessage('skill_load', skillArgs, 'pending');
		const completed = presenter.formatToolMessage('skill_load', skillArgs, 'completed');
		const failed = presenter.formatToolMessage('skill_load', skillArgs, 'failed', 'timeout');
		expect(pending.length).toBeGreaterThan(0);
		expect(completed.length).toBeGreaterThan(0);
		expect(failed).toContain('timeout');
	});

	it('parses JSON string arguments and uses resolved entity names', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		presenter.cacheEntityName('project', 'p-1', 'Summer Campaign');
		expect(
			presenter.formatToolMessage(
				'get_onto_project_details',
				JSON.stringify({ project_id: 'p-1' }),
				'pending'
			)
		).toBe('Loading project: "Summer Campaign"');
	});

	it('formats project overview calls with the project query or resolved project name', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);

		expect(
			presenter.formatToolMessage('get_project_overview', { query: '9takes' }, 'completed')
		).toBe('Loaded project overview: "9takes"');

		presenter.indexEntitiesFromToolResult({
			data: { project: { id: 'p-9', name: '9takes' } }
		});
		expect(
			presenter.formatToolMessage('get_project_overview', { project_id: 'p-9' }, 'completed')
		).toBe('Loaded project overview: "9takes"');
	});

	it('includes project names in project-scoped searches when available', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		presenter.cacheEntityName('project', 'p-1', '9takes');

		expect(
			presenter.formatToolMessage(
				'search_project',
				{ project_id: 'p-1', query: 'pricing page' },
				'completed'
			)
		).toBe('Searched 9takes: "pricing page"');
	});

	it('formats document outline and section reads with document names when available', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		presenter.cacheEntityName('document', 'doc-1', 'Basil Grow Log');

		expect(
			presenter.formatToolMessage('get_document_outline', { document_id: 'doc-1' }, 'pending')
		).toBe('Reading document outline: "Basil Grow Log"');
		expect(
			presenter.formatToolMessage(
				'read_document_section',
				{ document_id: 'doc-1', anchor: 'daily-readings' },
				'completed'
			)
		).toBe('Read document section: "Basil Grow Log · section: daily-readings"');
	});

	it('formats document section reads with section context when the document name is unknown', () => {
		const presenter = createToolPresenter(makeHarness().ctx);

		expect(
			presenter.formatToolMessage(
				'read_document_section',
				{ document_id: 'doc-1', anchor: 'daily-readings' },
				'pending'
			)
		).toBe('Reading document section: "section: daily-readings"');
	});

	// Pipeline audit 2026-10-17 S8: one call reads several anchors.
	it('names several sections read in one call', () => {
		const presenter = createToolPresenter(makeHarness().ctx);
		presenter.cacheEntityName('document', 'doc-1', 'Basil Grow Log');

		expect(
			presenter.formatToolMessage(
				'read_document_section',
				{ document_id: 'doc-1', anchors: ['setup', 'daily-readings', 'harvest', 'notes'] },
				'pending'
			)
		).toBe(
			'Reading document section: "Basil Grow Log · sections: setup, daily-readings, harvest +1"'
		);
		expect(
			presenter.formatToolMessage(
				'read_document_section',
				{ document_id: 'doc-1', anchors: ['harvest'] },
				'completed'
			)
		).toBe('Read document section: "Basil Grow Log · section: harvest"');
	});

	it('formats discovery, connector, and orchestration tools with readable targets', () => {
		const presenter = createToolPresenter(makeHarness().ctx);

		expect(
			presenter.formatToolMessage(
				'domain_search',
				{ query: 'linkedin company page growth' },
				'pending'
			)
		).toBe('Searching domains: "linkedin company page growth"');
		expect(
			presenter.formatToolMessage(
				'outcome_card_load',
				{ outcomeCard: 'ui_ux_screen_review' },
				'completed'
			)
		).toBe('Loaded outcome card: "ui_ux_screen_review"');
		expect(
			presenter.formatToolMessage(
				'skill_reference_load',
				{ skill: 'document_workspace', reference: 'append_rules' },
				'completed'
			)
		).toBe('Loaded skill reference: "document_workspace · append_rules"');
		expect(presenter.formatToolMessage('list_corsair_mcp_tools', {}, 'completed')).toBe(
			'Listed Corsair tools'
		);
		expect(
			presenter.formatToolMessage(
				'call_corsair_mcp_tool',
				{ name: 'search_contacts' },
				'pending'
			)
		).toBe('Calling Corsair tool: "search_contacts"');
		expect(
			presenter.formatToolMessage(
				'delegate_task',
				{ label: 'Audit stale tasks', scope_mode: 'read_only' },
				'completed'
			)
		).toBe('Delegated background agent: "Audit stale tasks · read_only"');
		expect(
			presenter.formatToolMessage(
				'commit_change_set',
				{ run_id: '12345678-1234-4abc-8def-123456789abc' },
				'completed'
			)
		).toBe('Committed agent change set: "run 12345678"');
	});

	it('formats tool discovery and schema calls with their requested target', () => {
		const presenter = createToolPresenter(makeHarness().ctx);
		expect(
			presenter.formatToolMessage('tool_search', { query: 'project overview' }, 'completed')
		).toBe('Searched tools: "project overview"');
		expect(
			presenter.formatToolMessage('tool_schema', { op: 'util.project.overview' }, 'completed')
		).toBe('Loaded tool schema: "util.project.overview"');
	});

	it('includes Libri domain and web visit mode details in tool labels', () => {
		const presenter = createToolPresenter(makeHarness().ctx);

		expect(
			presenter.formatToolMessage(
				'libri_search_capabilities',
				{ query: 'Tim Ferriss', domain: 'people' },
				'completed'
			)
		).toBe('Searched Libri capabilities: "people: Tim Ferriss"');

		expect(
			presenter.formatToolMessage(
				'web_visit',
				{
					url: 'https://9takes.com/personality-analysis/tim-ferriss',
					mode: 'reader',
					output_format: 'markdown'
				},
				'completed'
			)
		).toBe(
			'Visited web page: "https://9takes.com/personality-analysis/tim-ferriss · reader · markdown"'
		);
	});

	it('shows the search query and navigation goal from the stored tool_call arguments', () => {
		const presenter = createToolPresenter(makeHarness().ctx);
		// The worker's tool_call event carries JSON.stringify(step.arguments).
		expect(
			presenter.formatToolMessage(
				'web_search',
				JSON.stringify({ query: 'custody lawyer near Glen Burnie', max_results: 4 }),
				'pending'
			)
		).toBe('Searching web: "custody lawyer near Glen Burnie"');
		expect(
			presenter.formatToolMessage(
				'web_navigate',
				JSON.stringify({ url: 'https://www.shop.example/', goal: 'refund policy' }),
				'pending'
			)
		).toBe('Navigating web: "shop.example · refund policy"');
		expect(
			presenter.formatToolMessage(
				'scan_email_inbox',
				JSON.stringify({ window: 'today', looking_for: 'replies from the landlord' }),
				'pending'
			)
		).toBe('Scanning inbox for relevant email: "replies from the landlord"');
	});

	it('returns "Using tool: X" on invalid JSON argument strings', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		expect(presenter.formatToolMessage('create_onto_task', '{not json', 'pending')).toBe(
			'Using tool: create_onto_task'
		);
	});
});

describe('agent-chat-tool-presenter — formatToolLine', () => {
	it('splits the line into verb and target, and its text matches formatToolMessage', () => {
		const presenter = createToolPresenter(makeHarness().ctx);
		presenter.cacheEntityName('project', 'p-1', 'Cadre Internal');
		const args = { project_id: 'p-1' };
		for (const status of ['pending', 'completed', 'awaiting_user', 'failed'] as const) {
			const line = presenter.formatToolLine('list_onto_goals', args, status, 'Timed out');
			expect(line.text).toBe(
				presenter.formatToolMessage('list_onto_goals', args, status, 'Timed out')
			);
			expect(line.target).toBe('Cadre Internal');
		}
		expect(presenter.formatToolLine('list_onto_goals', args, 'pending')).toMatchObject({
			verb: 'Listing goals',
			tone: 'pending'
		});
		expect(presenter.formatToolLine('list_onto_goals', args, 'completed')).toMatchObject({
			verb: 'Listed goals',
			tone: 'done'
		});
		expect(
			presenter.formatToolLine('list_onto_goals', args, 'failed', 'Timed out')
		).toMatchObject({ verb: 'Failed to list goals', tone: 'failed', error: 'Timed out' });
	});

	it('quotes what was searched for, never an entity name', () => {
		const presenter = createToolPresenter(makeHarness().ctx);
		expect(
			presenter.formatToolLine('search_onto_projects', { query: 'Cadre' }, 'completed')
		).toMatchObject({ verb: 'Searched projects', target: 'Cadre', quoted: true });
		expect(
			presenter.formatToolLine('create_onto_task', { title: 'Call Phil' }, 'completed')
		).not.toHaveProperty('quoted');
	});

	it('names the new parent once a nest proposal result reports it', () => {
		const presenter = createToolPresenter(makeHarness().ctx);
		presenter.cacheEntityName('project', 'p-child', 'Cadre Internal');
		presenter.indexEntitiesFromToolResult({
			result: {
				kind: 'project_parent',
				model_view: {
					project: { id: 'p-child', name: 'Cadre Internal' },
					to_parent: { id: 'p-parent', name: 'Wayne Strategies' }
				}
			}
		});
		expect(
			presenter.formatToolLine(
				'propose_project_parent',
				{ project_id: 'p-child', parent_project_id: 'p-parent' },
				'awaiting_user'
			)
		).toMatchObject({
			verb: 'Needs your choice to nest project',
			target: 'Cadre Internal → Wayne Strategies',
			tone: 'awaiting'
		});
	});
});

describe('agent-chat-tool-presenter — resolveEntityName precedence', () => {
	it('prefers a directly provided candidate name', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		expect(presenter.resolveEntityName('project', 'p-1', 'Direct Name')).toBe('Direct Name');
	});

	it('falls back to resolved project focus when candidate is missing', () => {
		const h = makeHarness();
		h.setContextType('project');
		h.setResolvedProjectFocus({
			projectId: 'p-1',
			projectName: 'From Focus',
			focusType: 'project-wide',
			focusEntityId: null,
			focusEntityName: null
		} as unknown as ProjectFocus);
		const presenter = createToolPresenter(h.ctx);
		expect(presenter.resolveEntityName('project', 'p-1')).toBe('From Focus');
	});

	it('falls back to cached name by kind, then by entity', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		presenter.cacheEntityName('task', 't-1', 'Typed cache');
		expect(presenter.resolveEntityName('task', 't-1')).toBe('Typed cache');

		presenter.cacheEntityName('entity', 't-2', 'Generic cache');
		expect(presenter.resolveEntityName(undefined, 't-2')).toBe('Generic cache');
	});

	it('returns undefined when nothing resolves', () => {
		const presenter = createToolPresenter(makeHarness().ctx);
		expect(presenter.resolveEntityName('task', 'nope')).toBeUndefined();
	});
});

describe('agent-chat-tool-presenter — indexEntitiesFromPayload', () => {
	it('caches project + singular + plural entries', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		presenter.indexEntitiesFromPayload({
			project_id: 'p-1',
			project_name: 'Summer Campaign',
			task: { id: 't-1', title: 'Draft brief' },
			goals: [
				{ id: 'g-1', name: 'Ship Q3' },
				{ id: 'g-2', name: 'Hire PM' }
			]
		});
		expect(presenter.resolveEntityName('project', 'p-1')).toBe('Summer Campaign');
		expect(presenter.resolveEntityName('task', 't-1')).toBe('Draft brief');
		expect(presenter.resolveEntityName('goal', 'g-1')).toBe('Ship Q3');
		expect(presenter.resolveEntityName('goal', 'g-2')).toBe('Hire PM');
	});

	it('caches context_shift entities by entity_type', () => {
		const presenter = createToolPresenter(makeHarness().ctx);
		presenter.indexEntitiesFromPayload({
			context_shift: {
				entity_type: 'task',
				entity_id: 't-9',
				entity_name: 'Shifted'
			}
		});
		expect(presenter.resolveEntityName('task', 't-9')).toBe('Shifted');
	});

	it('descends into nested result payloads', () => {
		const presenter = createToolPresenter(makeHarness().ctx);
		presenter.indexEntitiesFromPayload({
			result: {
				task: { id: 't-nested', title: 'Nested task' }
			}
		});
		expect(presenter.resolveEntityName('task', 't-nested')).toBe('Nested task');
	});

	it('caches top-level document titles from outline and section payloads', () => {
		const presenter = createToolPresenter(makeHarness().ctx);
		presenter.indexEntitiesFromToolResult({
			result: {
				document_id: 'doc-outline',
				title: 'Basil Grow Log'
			}
		});

		expect(
			presenter.formatToolMessage(
				'get_document_outline',
				{ document_id: 'doc-outline' },
				'completed'
			)
		).toBe('Read document outline: "Basil Grow Log"');
	});

	it('indexes results arrays using entity_type / entity_id / entity_name', () => {
		const presenter = createToolPresenter(makeHarness().ctx);
		presenter.indexEntitiesFromPayload({
			results: [
				{ entity_type: 'document', entity_id: 'd-1', entity_name: 'Brief.md' },
				{ entity_type: 'risk', entity_id: 'r-1', entity_name: 'Scope creep' }
			]
		});
		expect(presenter.resolveEntityName('document', 'd-1')).toBe('Brief.md');
		expect(presenter.resolveEntityName('risk', 'r-1')).toBe('Scope creep');
	});
});

describe('agent-chat-tool-presenter — mutation tracking', () => {
	let h: TestHarness;

	beforeEach(() => {
		h = makeHarness();
	});

	it('records a successful data mutation and bumps the counter', () => {
		const presenter = createToolPresenter(h.ctx);
		presenter.recordDataMutation('create_onto_task', { title: 'x', project_id: 'p-1' }, true);
		const summary = presenter.buildMutationSummary({
			hasMessagesSent: true,
			sessionId: 'sess-1'
		});
		expect(summary.hasChanges).toBe(true);
		expect(summary.totalMutations).toBe(1);
		expect(summary.affectedProjectIds).toEqual(['p-1']);
		expect(summary.sessionId).toBe('sess-1');
		expect(summary.hasMessagesSent).toBe(true);
	});

	it('retains entity IDs and operations for targeted create/update/delete refreshes', () => {
		const presenter = createToolPresenter(h.ctx);
		presenter.recordDataMutation('create_onto_task', { project_id: 'p-1' }, true, {
			result: { task: { id: 't-new', project_id: 'p-1' } }
		});
		presenter.recordDataMutation(
			'update_onto_task',
			{ task_id: 't-old', project_id: 'p-1' },
			true
		);
		presenter.recordDataMutation(
			'delete_onto_document',
			{ document_id: 'd-old', project_id: 'p-1' },
			true
		);
		const summary = presenter.buildMutationSummary({ hasMessagesSent: true });
		expect(summary.mutations).toEqual([
			{ entityKind: 'task', entityId: 't-new', operation: 'create', projectIds: ['p-1'] },
			{ entityKind: 'task', entityId: 't-old', operation: 'update', projectIds: ['p-1'] },
			{ entityKind: 'document', entityId: 'd-old', operation: 'delete', projectIds: ['p-1'] }
		]);
		presenter.resetMutationTracking();
		expect(summary.mutations).toHaveLength(3);
		expect(presenter.buildMutationSummary({ hasMessagesSent: false }).mutations).toEqual([]);
	});

	it('has an explicit catalog decision for every write tool on the live chat surfaces', () => {
		// Write tools are identified by the runtime's own metadata category, so a
		// new write tool on any surface fails here until the presenter decides
		// whether it refreshes the project page.
		const liveWriteTools = [
			...new Set(
				GATEWAY_SURFACE_PROFILE_NAMES.flatMap((profile) =>
					getGatewayDirectToolNamesForProfile(profile)
				)
			)
		].filter((toolName) => TOOL_METADATA[toolName]?.category === 'write');

		expect(liveWriteTools).toEqual(
			expect.arrayContaining(['move_document_in_tree', 'tag_onto_entity'])
		);
		expect(liveWriteTools.filter((toolName) => !CATALOGED_TOOL_NAMES.has(toolName))).toEqual(
			[]
		);
	});

	it.each(['move_document_in_tree', 'tag_onto_entity'])(
		'tracks %s so the project page refreshes after it',
		(toolName) => {
			const presenter = createToolPresenter(h.ctx);
			presenter.recordDataMutation(
				toolName,
				{ document_id: 'document-1', entity_id: 'task-1', project_id: 'p-1' },
				true
			);
			expect(presenter.buildMutationSummary({ hasMessagesSent: true })).toMatchObject({
				hasChanges: true,
				affectedProjectIds: ['p-1']
			});
		}
	);

	it('records a tree move as a document move for targeted refreshes', () => {
		const onDocumentMutation = vi.fn();
		const presenter = createToolPresenter({ ...h.ctx, onDocumentMutation });
		presenter.recordDataMutation(
			'move_document_in_tree',
			{ document_id: 'document-1', project_id: 'p-1' },
			true
		);
		expect(presenter.buildMutationSummary({ hasMessagesSent: true }).mutations).toEqual([
			{
				entityKind: 'document',
				entityId: 'document-1',
				operation: 'move',
				projectIds: ['p-1']
			}
		]);
		expect(onDocumentMutation).toHaveBeenCalledWith(
			expect.objectContaining({ entityId: 'document-1', toolName: 'move_document_in_tree' })
		);
	});

	it.each([
		'create_onto_milestone',
		'delete_onto_milestone',
		'create_onto_risk',
		'delete_onto_risk'
	])('tracks %s so overview changes cannot be missed', (toolName) => {
		const presenter = createToolPresenter(h.ctx);
		presenter.recordDataMutation(toolName, { project_id: 'p-1' }, true, {
			result: { entity_id: 'entity-1' }
		});
		expect(presenter.buildMutationSummary({ hasMessagesSent: false }).mutations).toEqual([
			expect.objectContaining({ entityId: 'entity-1', entityKind: toolName.split('_')[2] })
		]);
	});

	it('emits a document-scoped event with the turn id when a document mutation lands', () => {
		const onDocumentMutation = vi.fn();
		const presenter = createToolPresenter({ ...h.ctx, onDocumentMutation });
		presenter.recordDataMutation(
			'update_onto_document',
			{ document_id: 'document-1', project_id: 'project-1' },
			true,
			{ result: { document: { id: 'document-1', project_id: 'project-1' } } },
			{ turnId: 'turn-1' }
		);

		expect(onDocumentMutation).toHaveBeenCalledWith({
			entityKind: 'document',
			entityId: 'document-1',
			projectId: 'project-1',
			toolName: 'update_onto_document',
			turnId: 'turn-1'
		});
	});

	it('does not emit a document event for a failed write', () => {
		const onDocumentMutation = vi.fn();
		const presenter = createToolPresenter({ ...h.ctx, onDocumentMutation });
		presenter.recordDataMutation(
			'update_onto_document',
			{ document_id: 'document-1' },
			false,
			undefined,
			{ turnId: 'turn-1' }
		);

		expect(onDocumentMutation).not.toHaveBeenCalled();
	});

	it('ignores unsuccessful calls', () => {
		const presenter = createToolPresenter(h.ctx);
		presenter.recordDataMutation('create_onto_task', { title: 'x' }, false);
		expect(presenter.buildMutationSummary({ hasMessagesSent: false }).totalMutations).toBe(0);
	});

	it('ignores untracked tools', () => {
		const presenter = createToolPresenter(h.ctx);
		presenter.recordDataMutation('search_ontology', { query: 'x' }, true);
		expect(presenter.buildMutationSummary({ hasMessagesSent: false }).totalMutations).toBe(0);
	});

	it('suppresses create_onto_project when result has clarifications', () => {
		const presenter = createToolPresenter(h.ctx);
		presenter.recordDataMutation('create_onto_project', { name: 'x' }, true, {
			data: { clarifications: [{ question: 'y' }] }
		});
		expect(presenter.buildMutationSummary({ hasMessagesSent: false }).totalMutations).toBe(0);
	});

	it('falls back to tool-result project_id when args lack one', () => {
		const presenter = createToolPresenter(h.ctx);
		presenter.recordDataMutation('create_onto_task', { title: 'x' }, true, {
			data: { task: { project_id: 'p-result' } }
		});
		const summary = presenter.buildMutationSummary({ hasMessagesSent: false });
		expect(summary.affectedProjectIds).toEqual(['p-result']);
	});

	it('falls back to the active project context when both args and result lack one', () => {
		h.setContextType('project');
		h.setEntityId('p-context');
		const presenter = createToolPresenter(h.ctx);
		presenter.recordDataMutation('update_onto_task', { task_id: 't-1' }, true);
		const summary = presenter.buildMutationSummary({ hasMessagesSent: false });
		expect(summary.affectedProjectIds).toEqual(['p-context']);
	});

	it('tracks both projects only after a task move is applied', () => {
		const presenter = createToolPresenter(h.ctx);
		const args = {
			task_id: 'task-1',
			expected_source_project_id: 'p-source',
			destination_project_id: 'p-destination'
		};

		presenter.recordDataMutation('move_onto_task', args, true, {
			result: { status: 'confirmation_required', requires_user_action: true }
		});
		expect(presenter.buildMutationSummary({ hasMessagesSent: false }).totalMutations).toBe(0);

		presenter.recordDataMutation('move_onto_task', args, true, {
			result: {
				status: 'moved',
				task: { id: 'task-1', project_id: 'p-destination' }
			}
		});
		const summary = presenter.buildMutationSummary({ hasMessagesSent: false });
		expect(summary.totalMutations).toBe(1);
		expect(summary.affectedProjectIds).toEqual(['p-destination', 'p-source']);
	});

	it('resets the counter via resetMutationTracking', () => {
		const presenter = createToolPresenter(h.ctx);
		presenter.recordDataMutation('create_onto_task', { title: 'x', project_id: 'p-1' }, true);
		presenter.resetMutationTracking();
		const summary = presenter.buildMutationSummary({ hasMessagesSent: false });
		expect(summary.totalMutations).toBe(0);
		expect(summary.affectedProjectIds).toEqual([]);
	});
});

describe('agent-chat-tool-presenter — catalog consolidation', () => {
	it('exposes MUTATION_TRACKED_TOOLS as a superset of DATA_MUTATION_TOOLS', () => {
		const presenter = createToolPresenter(makeHarness().ctx);
		for (const toolName of presenter.DATA_MUTATION_TOOLS) {
			expect(presenter.MUTATION_TRACKED_TOOLS.has(toolName)).toBe(true);
		}
	});

	it('includes tracked-but-not-toasted tools only in MUTATION_TRACKED_TOOLS', () => {
		const presenter = createToolPresenter(makeHarness().ctx);
		expect(presenter.MUTATION_TRACKED_TOOLS.has('create_task_document')).toBe(true);
		expect(presenter.DATA_MUTATION_TOOLS.has('create_task_document')).toBe(false);
		expect(presenter.MUTATION_TRACKED_TOOLS.has('link_onto_entities')).toBe(true);
		expect(presenter.DATA_MUTATION_TOOLS.has('link_onto_entities')).toBe(false);
		expect(presenter.MUTATION_TRACKED_TOOLS.has('move_onto_task')).toBe(true);
		expect(presenter.DATA_MUTATION_TOOLS.has('move_onto_task')).toBe(false);
	});
});

describe('agent-chat-tool-presenter — showToolResultToast', () => {
	it('calls toast.success for a mutation tool on success with target', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		presenter.showToolResultToast('create_onto_task', { title: 'Hello' }, true);
		expect(h.toastSuccess).toHaveBeenCalledWith('Created task: "Hello"');
		expect(h.toastError).not.toHaveBeenCalled();
	});

	it('calls toast.error for a mutation tool on failure', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		presenter.showToolResultToast('delete_onto_task', { task_id: 't-1' }, false);
		expect(h.toastError).toHaveBeenCalledTimes(1);
		expect(h.toastError.mock.calls[0]?.[0]).toMatch(/Failed to delete task/);
	});

	it('is a no-op for non-mutation tools', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		presenter.showToolResultToast('search_ontology', { query: 'x' }, true);
		expect(h.toastSuccess).not.toHaveBeenCalled();
		expect(h.toastError).not.toHaveBeenCalled();
	});

	it('is a no-op for tracked-but-not-toasted tools', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		presenter.showToolResultToast('create_task_document', { task_id: 't-1' }, true);
		expect(h.toastSuccess).not.toHaveBeenCalled();
	});

	it('says knowledge saves and research starts in plain words', () => {
		const h = makeHarness();
		const presenter = createToolPresenter(h.ctx);
		const entities = [
			{ ref: 'sam', kind: 'person', name: 'Sam Lee' },
			{ ref: 'acme', kind: 'org', name: 'Acme' },
			{ ref: 'pod', kind: 'channel', name: 'Acme Pod' }
		];
		presenter.showToolResultToast('record_knowledge', { entities, facts: [] }, true);
		expect(h.toastSuccess).toHaveBeenLastCalledWith(
			'Saved to your knowledge: "Sam Lee, Acme +1"'
		);
		presenter.showToolResultToast('enrich_knowledge', { entity_ids: ['a', 'b', 'c'] }, true);
		expect(h.toastSuccess).toHaveBeenLastCalledWith('Started research on 3 entries');
		presenter.showToolResultToast('enrich_knowledge', { entity_ids: ['a'] }, false);
		expect(h.toastError).toHaveBeenLastCalledWith('Failed to start research on 1 entry');
		expect(
			presenter.formatToolMessage('search_knowledge', { query: 'Palantir' }, 'pending')
		).toBe('Searching your knowledge: "Palantir"');
		// Never names the tool-selection model or internal ids.
		expect(
			presenter.formatToolMessage('get_knowledge_entity', { entity_id: 'x' }, 'completed')
		).toBe('Read a knowledge entry');
	});
});

describe('agent-chat-tool-presenter — calendar formatters', () => {
	it('formats a date-only value', () => {
		expect(formatDateOnlyLabel('2026-04-18')).toBe('Apr 18, 2026');
	});

	it('formats an ISO string with a Z suffix', () => {
		expect(formatCalendarDateLabel('2026-04-18T14:30:00Z')).toContain('Apr 18, 2026');
	});

	it('formats an ISO string with an explicit +05:30 offset without a caller-supplied tz', () => {
		const label = formatCalendarDateLabel('2026-04-18T09:30+05:30');
		expect(label).toContain('Apr 18, 2026');
		expect(label).toContain('UTC+05:30');
	});

	it('returns the raw string on invalid input', () => {
		expect(formatCalendarDateLabel('not-a-date')).toBe('not-a-date');
	});
});

describe('agent-chat-tool-presenter — email account formatters', () => {
	it('shows the exact account while checking connection status', () => {
		const presenter = createToolPresenter(makeHarness().ctx);
		expect(
			presenter.describeToolDisplay('get_external_account_status', {
				email_address: 'dj@9takes.com'
			})
		).toEqual({ action: 'Checking connected account', target: 'dj@9takes.com' });
	});

	it('labels the OAuth handoff without implying it already connected', () => {
		const presenter = createToolPresenter(makeHarness().ctx);
		expect(
			presenter.describeToolDisplay('request_email_account_connection', {
				email_address: 'dj@9takes.com',
				user_confirmed: true
			})
		).toEqual({ action: 'Preparing Gmail connection', target: 'dj@9takes.com' });
	});
});

describe('agent-chat-tool-presenter — formatErrorMessage', () => {
	it('returns the raw string for small strings', () => {
		expect(formatErrorMessage('oops')).toBe('oops');
	});

	it('truncates long messages with an ellipsis', () => {
		const long = 'x'.repeat(500);
		const result = formatErrorMessage(long, 100);
		expect(result).toHaveLength(100);
		expect(result?.endsWith('...')).toBe(true);
	});

	it('extracts Error.message', () => {
		expect(formatErrorMessage(new Error('boom'))).toBe('boom');
	});

	it('JSON-stringifies unknown objects', () => {
		expect(formatErrorMessage({ code: 42 })).toContain('42');
	});

	it('returns undefined for null / empty', () => {
		expect(formatErrorMessage(null)).toBeUndefined();
		expect(formatErrorMessage('')).toBeUndefined();
		expect(formatErrorMessage('   ')).toBeUndefined();
	});
});

describe('read_saved_text wording (a long paste kept for this chat)', () => {
	const savedTexts: Record<
		number,
		{ label: string | null; source_kind: string; file_names: string[] }
	> = {
		1: { label: 'Field notes for the dune survey', source_kind: 'pasted_text', file_names: [] },
		2: { label: null, source_kind: 'pasted_text', file_names: [] },
		3: { label: 'Seed order', source_kind: 'attached_file', file_names: ['seeds.xlsx'] }
	};

	function presenterWithSavedTexts() {
		const { ctx } = makeHarness();
		return createToolPresenter({
			...ctx,
			getSavedText: (ordinal) => (ordinal === null ? null : (savedTexts[ordinal] ?? null))
		});
	}

	function expectNoInternals(text: string) {
		expect(text).not.toMatch(/\bS\d\b/);
		expect(text).not.toContain('read_saved_text');
		expect(text).not.toContain('saved text');
	}

	it('names the label while reading, and after', () => {
		const presenter = presenterWithSavedTexts();
		const pending = presenter.formatToolMessage('read_saved_text', { ref: 'S1' }, 'pending');
		const done = presenter.formatToolMessage('read_saved_text', '{"ref":"S1"}', 'completed');
		expect(pending).toBe('Reading your pasted text: Field notes for the dune survey');
		expect(done).toBe('Read your pasted text: Field notes for the dune survey');
		expectNoInternals(pending);
		expectNoInternals(done);
	});

	it('says just "your pasted text" when there is no label, or the chat does not know it', () => {
		const presenter = presenterWithSavedTexts();
		expect(presenter.formatToolMessage('read_saved_text', { ref: 'S2' }, 'pending')).toBe(
			'Reading your pasted text...'
		);
		expect(
			createToolPresenter(makeHarness().ctx).formatToolMessage(
				'read_saved_text',
				{ ref: 'S7' },
				'pending'
			)
		).toBe('Reading your pasted text...');
	});

	it('names the file for an attached file', () => {
		const presenter = presenterWithSavedTexts();
		const line = presenter.formatToolLine(
			'read_saved_text',
			{ ref: 'S3', part: 2 },
			'completed'
		);
		expect(line.text).toBe('Read seeds.xlsx');
		expectNoInternals(line.text);
	});

	it('says Searching for a look-up inside the text, never the words searched as a name', () => {
		const presenter = presenterWithSavedTexts();
		expect(
			presenter.formatToolMessage('read_saved_text', { ref: 'S1', find: 'tide' }, 'pending')
		).toBe('Searching your pasted text: Field notes for the dune survey');
		expect(
			presenter.formatToolMessage('read_saved_text', { ref: 'S1', find: 'tide' }, 'failed')
		).toBe('Failed to search your pasted text: Field notes for the dune survey');
	});

	it('keeps the label and the file name as written on a failed read', () => {
		const presenter = createToolPresenter({
			...makeHarness().ctx,
			getSavedText: (ordinal) =>
				ordinal === 1
					? { label: 'Q3 Field Notes', source_kind: 'pasted_text', file_names: [] }
					: ordinal === 2
						? {
								label: null,
								source_kind: 'attached_file',
								file_names: ['Q3 Plan.xlsx']
							}
						: null
		});
		expect(presenter.formatToolMessage('read_saved_text', { ref: 'S1' }, 'failed')).toBe(
			'Failed to read your pasted text: Q3 Field Notes'
		);
		expect(presenter.formatToolMessage('read_saved_text', { ref: 'S2' }, 'failed')).toBe(
			'Failed to read Q3 Plan.xlsx'
		);
	});

	it('rebuilds a restored line from the stored trace, which keeps the label but no text', () => {
		const presenter = createToolPresenter(makeHarness().ctx);
		const trace = {
			found: true,
			ref: 'S1',
			label: 'Field notes for the dune survey',
			source_kind: 'pasted_text',
			file_names: [],
			content_redacted: true
		};
		expect(
			presenter.describeToolDisplay(
				'read_saved_text',
				{ ref: 'S1' },
				{ resultRecord: trace, genericPrefix: true }
			)
		).toEqual({
			action: 'Reading your pasted text',
			target: 'Field notes for the dune survey'
		});
		expect(
			presenter.describeToolDisplay(
				'read_saved_text',
				{ ref: 'S2' },
				{
					resultRecord: {
						ref: 'S2',
						source_kind: 'attached_file',
						file_names: ['seeds.xlsx']
					},
					genericPrefix: true
				}
			)
		).toEqual({ action: 'Reading seeds.xlsx', target: undefined });
	});

	it('titles a restored timeline row in plain words', () => {
		const [item] = buildAgentTimeline({
			sessionId: 's',
			toolExecutions: [
				{
					id: 'te-1',
					tool_name: 'read_saved_text',
					gateway_op: 'chat.saved_text.read',
					arguments: { ref: 'S1' },
					result: {
						ref: 'S1',
						label: 'Field notes for the dune survey',
						source_kind: 'pasted_text',
						file_names: [],
						content_redacted: true
					},
					success: true,
					created_at: '2026-12-15T12:00:00Z'
				}
			]
		});
		expect(item!.title).toBe('Read your pasted text: Field notes for the dune survey');
		expectNoInternals(`${item!.title} ${item!.summary}`);
		expect(item!.title).not.toMatch(/saved text/i);
	});
});
