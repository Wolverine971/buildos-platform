// packages/agentic-chat-runtime/src/catalog/surfaces.test.ts
import { describe, expect, it } from 'vitest';
import type { ChatContextType, ChatToolDefinition } from '@buildos/shared-types';
import {
	AGENTIC_CHAT_WORKER_OMITTED_TOOL_NAMES_V1,
	isAgenticChatWorkerExecutableToolNameV1
} from '../worker-tool-policy';
import { AGENTIC_CHAT_TOTAL_TOOL_VOCABULARY } from './definitions';
import {
	GATEWAY_EMAIL_CONNECTED_SURFACE_TOOL_NAMES,
	GATEWAY_EMAIL_SURFACE_TOOL_NAMES,
	GATEWAY_EMAIL_UNCONNECTED_SURFACE_TOOL_NAMES,
	GATEWAY_SURFACE_PROFILE_NAMES,
	getGatewayDirectToolNamesForProfile,
	getGatewayEmailSurfaceToolNames,
	getGatewaySurfaceForContextType,
	getGatewaySurfaceForProfile,
	materializeGatewayTools,
	resolveGatewaySurfaceProfileForContextType
} from './surfaces';

/** Every `description` string in a definition, including nested property schemas. */
function collectDescriptionText(value: unknown, key?: string): string[] {
	if (Array.isArray(value)) return value.flatMap((item) => collectDescriptionText(item));
	if (value && typeof value === 'object') {
		return Object.entries(value as Record<string, unknown>).flatMap(([childKey, child]) =>
			collectDescriptionText(child, childKey)
		);
	}
	return typeof value === 'string' && key === 'description' ? [value] : [];
}

function surfaceNames(tools: ChatToolDefinition[]): string[] {
	return tools.map((tool) => tool.function.name);
}

// declare_read_only_turn left every static list on 2026-09-10 (F28): the
// acting worker never mounted it and the reviewer lane builds its own copy.
const CONTROL_TOOL_NAMES = ['request_turn_clarification'];

describe('three stable surfaces (one-engine stage S6, 2026-09-04)', () => {
	it('exposes exactly three profiles', () => {
		expect([...GATEWAY_SURFACE_PROFILE_NAMES]).toEqual(['global', 'project', 'project_create']);
	});

	it('routes every context type by context alone', () => {
		const routes: Array<[ChatContextType, string]> = [
			['global', 'global'],
			['general', 'global'],
			['calendar', 'global'],
			['daily_brief', 'global'],
			['daily_brief_update', 'global'],
			['project', 'project'],
			['ontology', 'project'],
			['project_create', 'project_create']
		];
		for (const [contextType, profile] of routes) {
			expect(resolveGatewaySurfaceProfileForContextType(contextType), contextType).toBe(
				profile
			);
		}
	});

	it.each(GATEWAY_SURFACE_PROFILE_NAMES)(
		'mounts clarification but never the retired contract controls on %s',
		(profile) => {
			const names = surfaceNames(getGatewaySurfaceForProfile(profile));
			for (const name of ['declare_turn_contract', 'cancel_turn_contract']) {
				expect(names).not.toContain(name);
			}
			expect(names).toContain('request_turn_clarification');
		}
	);

	it('pins the global members', () => {
		expect(getGatewayDirectToolNamesForProfile('global')).toEqual([
			...CONTROL_TOOL_NAMES,
			'get_workspace_overview',
			'get_project_overview',
			'search_onto_projects',
			'search_all_projects',
			'explore_project',
			'get_document_outline',
			'read_document_section',
			'get_onto_document_details',
			// 2026-11-29: project files (images and PDFs) are readable from any chat.
			'search_onto_assets',
			'get_onto_asset',
			'read_onto_asset_pages',
			// 2026-10-23 Workspace: a save that fits no project lands in the Workspace.
			'create_onto_document',
			'list_onto_tasks',
			'get_onto_task_details',
			'create_onto_task',
			'update_onto_task',
			'move_onto_task',
			'create_onto_project',
			'web_search',
			'web_visit',
			'web_navigate',
			'list_calendar_events',
			'get_calendar_event_details',
			'create_calendar_event',
			'update_calendar_event',
			'delete_calendar_event',
			// Planning layer (2026-09-18): mounted because Jev narrows each opening pass.
			'list_onto_projects',
			'search_onto_tasks',
			'search_onto_documents',
			'get_field_info',
			'get_onto_project_graph',
			'update_onto_project',
			'tag_onto_entity',
			'list_onto_goals',
			'search_onto_goals',
			'get_onto_goal_details',
			'create_onto_goal',
			'update_onto_goal',
			'list_onto_plans',
			'search_onto_plans',
			'get_onto_plan_details',
			'create_onto_plan',
			'update_onto_plan',
			'list_onto_milestones',
			'search_onto_milestones',
			'get_onto_milestone_details',
			'create_onto_milestone',
			'update_onto_milestone',
			'list_onto_risks',
			'search_onto_risks',
			'get_onto_risk_details',
			'create_onto_risk',
			'update_onto_risk',
			// 2026-10-04 (Tables tool suite): table reads on both surfaces.
			'get_onto_table_details',
			'read_table_rows',
			// 2026-10-17 tasker 122: proposal cards, global only.
			'propose_project_parent',
			'propose_project_combine',
			// 2026-10-23 tasker 146: Workspace suggestions and cards, global only.
			'list_workspace_suggestions',
			'propose_workspace_filing',
			'propose_workspace_project',
			// 2026-12-03: move docs and tasks into another project, a card on both surfaces.
			'propose_move_to_project',
			// 2026-11-16 tasker 160: personal knowledge graph, both surfaces.
			'search_knowledge',
			'get_knowledge_entity',
			'query_knowledge',
			'record_knowledge',
			'enrich_knowledge',
			// 2026-11-22 guided search: inside the graph, then outward a hop at a time.
			'find_in_knowledge',
			'explore_knowledge',
			// 2026-11-18 tasker 168: knowledge in shared projects, both surfaces.
			'get_project_knowledge_lens',
			'request_knowledge_access'
		]);
	});

	it('mounts the proposal-card tools on the global surface only, as worker-executable reads', () => {
		const proposalTools = [
			'propose_project_parent',
			'propose_project_combine',
			'list_workspace_suggestions',
			'propose_workspace_filing',
			'propose_workspace_project'
		];
		for (const name of proposalTools) {
			expect(getGatewayDirectToolNamesForProfile('global'), name).toContain(name);
			expect(getGatewayDirectToolNamesForProfile('project'), name).not.toContain(name);
			expect(getGatewayDirectToolNamesForProfile('project_create'), name).not.toContain(name);
			expect(isAgenticChatWorkerExecutableToolNameV1(name), name).toBe(true);
		}
		expect(surfaceNames(getGatewaySurfaceForContextType('general'))).toEqual(
			expect.arrayContaining(proposalTools)
		);
		for (const name of proposalTools) {
			expect(surfaceNames(getGatewaySurfaceForContextType('project'))).not.toContain(name);
			expect(surfaceNames(getGatewaySurfaceForContextType('ontology'))).not.toContain(name);
		}
	});

	// Session 73d19f44 (2026-12-03): a project chat asked to move a folder into another
	// project and only had the in-project move. The card is the cross-project path there.
	it('mounts the move card on both surfaces, as a worker-executable read', () => {
		expect(getGatewayDirectToolNamesForProfile('global')).toContain('propose_move_to_project');
		expect(getGatewayDirectToolNamesForProfile('project')).toContain('propose_move_to_project');
		expect(surfaceNames(getGatewaySurfaceForContextType('project'))).toContain(
			'propose_move_to_project'
		);
		expect(isAgenticChatWorkerExecutableToolNameV1('propose_move_to_project')).toBe(true);
	});

	it('narrows the project surface to one project and widens it with documents', () => {
		const global = new Set(getGatewayDirectToolNamesForProfile('global'));
		const project = getGatewayDirectToolNamesForProfile('project');
		const projectSet = new Set(project);

		expect(project).toEqual([
			...getGatewayDirectToolNamesForProfile('global').filter(
				(name) =>
					name !== 'search_onto_projects' &&
					name !== 'search_all_projects' &&
					name !== 'list_onto_projects' &&
					name !== 'create_onto_project' &&
					name !== 'propose_project_parent' &&
					name !== 'propose_project_combine' &&
					name !== 'list_workspace_suggestions' &&
					name !== 'propose_workspace_filing' &&
					name !== 'propose_workspace_project'
			),
			'get_onto_project_details',
			'search_project',
			'list_onto_documents',
			'get_document_tree',
			'update_onto_document',
			'move_document_in_tree',
			'link_onto_entities',
			'delegate_task',
			'get_project_calendar',
			'set_project_calendar',
			'list_task_documents',
			'get_document_path',
			'create_task_document',
			'unlink_onto_edge',
			'update_onto_asset',
			'get_project_cleanup',
			// 2026-12-03: rearrange documents on an approve-first card.
			'propose_document_tree',
			'propose_document_changes',
			// 2026-10-04 (Tables tool suite): table writes are project-scoped.
			'create_onto_table',
			'update_onto_table',
			'update_onto_table_rows'
		]);
		expect([...global].filter((name) => !projectSet.has(name))).toEqual([
			'search_onto_projects',
			'search_all_projects',
			'create_onto_project',
			'list_onto_projects',
			'propose_project_parent',
			'propose_project_combine',
			'list_workspace_suggestions',
			'propose_workspace_filing',
			'propose_workspace_project'
		]);
	});

	// The delegate adapter requires project_id to equal the admitted context
	// project, which a global turn does not have, so every global call failed
	// after the model had already paid a round (harness audit 2026-09-08, F25).
	// Images attached in a project chat are stored as project assets. Naming or
	// filing one is a project-surface capability and must be worker-executable,
	// or admission refuses the whole turn as capability_unavailable.
	it('mounts the file reads everywhere and the image write on the project surface only', () => {
		// A PDF dropped into a chat with no project is kept in the Workspace, so a global
		// turn has to be able to find and read it (2026-11-29).
		const fileReads = ['search_onto_assets', 'get_onto_asset', 'read_onto_asset_pages'];
		const project = getGatewayDirectToolNamesForProfile('project');
		const global = getGatewayDirectToolNamesForProfile('global');
		for (const name of fileReads) {
			expect(project, name).toContain(name);
			expect(global, name).toContain(name);
			expect(isAgenticChatWorkerExecutableToolNameV1(name), name).toBe(true);
		}
		expect(project).toContain('update_onto_asset');
		expect(isAgenticChatWorkerExecutableToolNameV1('update_onto_asset')).toBe(true);
		expect(global).not.toContain('update_onto_asset');
		for (const contextType of ['project', 'ontology'] as const) {
			expect(surfaceNames(getGatewaySurfaceForContextType(contextType))).toEqual(
				expect.arrayContaining([...fileReads, 'update_onto_asset'])
			);
		}
	});

	it('mounts delegate_task only where its adapter can succeed', () => {
		expect(getGatewayDirectToolNamesForProfile('project')).toContain('delegate_task');
		expect(getGatewayDirectToolNamesForProfile('global')).not.toContain('delegate_task');
		expect(getGatewayDirectToolNamesForProfile('project_create')).not.toContain(
			'delegate_task'
		);
	});

	it('mounts the retired read-only control on no static surface', () => {
		for (const profile of GATEWAY_SURFACE_PROFILE_NAMES) {
			expect(getGatewayDirectToolNamesForProfile(profile), profile).not.toContain(
				'declare_read_only_turn'
			);
		}
		// The definition stays resolvable for the reviewer lane and for
		// already-prepared artifacts that still list the name.
		expect(materializeGatewayTools([], ['declare_read_only_turn']).addedToolNames).toEqual([
			'declare_read_only_turn'
		]);
	});

	// The project adapter creates a bounded shell (goals: 0, tasks: 0), so the
	// reviewed goal and task creates are what complete a fully specified
	// creation request after the shell returns its id.
	it('keeps project creation to the shell, its child creates, and the controls', () => {
		const expected = [
			...CONTROL_TOOL_NAMES,
			'create_onto_project',
			'create_onto_goal',
			'create_onto_task'
		];
		expect(getGatewayDirectToolNamesForProfile('project_create')).toEqual(expected);
		// No discovery tools ride the creation surface.
		expect(surfaceNames(getGatewaySurfaceForContextType('project_create'))).toEqual(expected);
	});

	it('mounts no name the worker cannot execute', () => {
		const omitted = new Set<string>(AGENTIC_CHAT_WORKER_OMITTED_TOOL_NAMES_V1);
		for (const profile of GATEWAY_SURFACE_PROFILE_NAMES) {
			for (const name of getGatewayDirectToolNamesForProfile(profile)) {
				if (omitted.has(name)) continue;
				expect(
					isAgenticChatWorkerExecutableToolNameV1(name),
					`${profile} mounts worker-unexecutable ${name}`
				).toBe(true);
			}
		}
		for (const name of GATEWAY_EMAIL_SURFACE_TOOL_NAMES) {
			expect(isAgenticChatWorkerExecutableToolNameV1(name), name).toBe(true);
		}
	});

	it('keeps unsupported deletes, contacts and graph tools off every static surface', () => {
		const forbidden = [
			'delete_onto_task',
			'delete_onto_project',
			'delete_onto_document',
			'search_user_contacts',
			'upsert_user_contact',
			'get_entity_relationships',
			'get_linked_entities',
			'commit_change_set',
			'change_chat_context'
		];
		for (const profile of GATEWAY_SURFACE_PROFILE_NAMES) {
			const names = getGatewayDirectToolNamesForProfile(profile);
			for (const name of forbidden) {
				expect(names, `${profile}: ${name}`).not.toContain(name);
			}
		}
		expect(materializeGatewayTools([], ['change_chat_context']).tools).toEqual([]);
	});

	// The email group is per-user state, not a static surface member: worker
	// admission appends it from the user's mailbox state (A8).
	it('keeps the email group off every static surface but resolvable on demand', () => {
		for (const profile of GATEWAY_SURFACE_PROFILE_NAMES) {
			const names = getGatewayDirectToolNamesForProfile(profile);
			for (const name of GATEWAY_EMAIL_SURFACE_TOOL_NAMES) {
				expect(names, `${profile}: ${name}`).not.toContain(name);
			}
		}
		const appended = materializeGatewayTools(getGatewaySurfaceForProfile('global'), [
			...GATEWAY_EMAIL_SURFACE_TOOL_NAMES
		]);
		expect(appended.addedToolNames).toEqual([...GATEWAY_EMAIL_SURFACE_TOOL_NAMES]);
	});

	// A user with no mailbox who asks "connect my Gmail" used to get a turn with
	// no email tool at all, while connected users carried a 743 B handoff they
	// could not use (harness audit 2026-09-08, F33). The two states now mount
	// disjoint groups; the read/search tools stay gated on a connected mailbox.
	it('selects the email group by mailbox state', () => {
		expect(getGatewayEmailSurfaceToolNames(true)).toEqual([
			'get_external_account_status',
			'list_email_accounts',
			'scan_email_inbox',
			'search_email_messages',
			'get_email_message'
		]);
		expect(getGatewayEmailSurfaceToolNames(false)).toEqual([
			'request_email_account_connection'
		]);
		expect(
			GATEWAY_EMAIL_CONNECTED_SURFACE_TOOL_NAMES.filter((name) =>
				(GATEWAY_EMAIL_UNCONNECTED_SURFACE_TOOL_NAMES as readonly string[]).includes(name)
			)
		).toEqual([]);
		expect([...GATEWAY_EMAIL_SURFACE_TOOL_NAMES].sort()).toEqual(
			[
				...getGatewayEmailSurfaceToolNames(true),
				...getGatewayEmailSurfaceToolNames(false)
			].sort()
		);
	});

	// list_onto_tasks is only usable on a global turn because project_id is
	// optional; get_onto_task_details needs an id the scan supplies.
	it('keeps list_onto_tasks callable without a project_id', () => {
		const listTasks = getGatewaySurfaceForProfile('global').find(
			(tool) => tool.function.name === 'list_onto_tasks'
		);
		expect(listTasks?.function.parameters.required ?? []).toEqual([]);
		expect(listTasks?.function.parameters.properties).toHaveProperty('project_id');
	});
});

describe('static surface descriptions', () => {
	// The worker never grows its surface mid-turn and rejects any call outside
	// the pass's tool list as a permanent error. A description that points at a
	// tool absent from the same profile is therefore a trap, not guidance
	// (turn-executor audit 2026-09-02, Finding 2; lane C §2.1 items 3-6).
	it('never name a tool that is not mounted on the same worker-visible profile', () => {
		const vocabulary = new Set(surfaceNames(AGENTIC_CHAT_TOTAL_TOOL_VOCABULARY));
		const omitted = new Set<string>(AGENTIC_CHAT_WORKER_OMITTED_TOOL_NAMES_V1);
		const violations: string[] = [];
		for (const profile of GATEWAY_SURFACE_PROFILE_NAMES) {
			// The email group rides the same immutable surface when it is
			// appended, so check every mailbox state of every profile.
			for (const [label, surface] of [
				[profile, getGatewaySurfaceForProfile(profile)],
				[
					`${profile}+email_connected`,
					materializeGatewayTools(
						getGatewaySurfaceForProfile(profile),
						getGatewayEmailSurfaceToolNames(true)
					).tools
				],
				[
					`${profile}+email_unconnected`,
					materializeGatewayTools(
						getGatewaySurfaceForProfile(profile),
						getGatewayEmailSurfaceToolNames(false)
					).tools
				]
			] as const) {
				const visible = surface.filter((tool) => !omitted.has(tool.function.name));
				const mounted = new Set(surfaceNames(visible));
				for (const tool of visible) {
					const text = collectDescriptionText(tool).join('\n');
					for (const token of text.match(/[a-z][a-z0-9]*(?:_[a-z0-9]+)+/g) ?? []) {
						if (vocabulary.has(token) && !mounted.has(token)) {
							violations.push(`${label}: ${tool.function.name} mentions ${token}`);
						}
					}
				}
			}
		}
		expect(violations).toEqual([]);
	});

	it('never mention discovery tools the worker cannot call', () => {
		const discoveryNames = [
			'skill_search',
			'skill_load',
			'skill_reference_load',
			'domain_search',
			'domain_load',
			'tool_search',
			'tool_schema'
		];
		const omitted = new Set<string>(AGENTIC_CHAT_WORKER_OMITTED_TOOL_NAMES_V1);
		for (const profile of GATEWAY_SURFACE_PROFILE_NAMES) {
			for (const tool of getGatewaySurfaceForProfile(profile)) {
				if (omitted.has(tool.function.name)) continue;
				const text = collectDescriptionText(tool).join('\n');
				for (const name of discoveryNames) {
					expect(text, `${profile}: ${tool.function.name}`).not.toContain(name);
				}
			}
		}
	});
});

// 2026-12-05: open_item and list_items are mounted only when the web passes
// `reachTools: true` (its AGENTIC_CHAT_REACH_TOOLS_ENABLED flag). Every pin above this block
// is the flag-off shape and must not change when the flag is added or flipped.
describe('reach tools (AGENTIC_CHAT_REACH_TOOLS_ENABLED)', () => {
	const REACH = ['open_item', 'list_items'];

	it('leaves every surface exactly as it was when the option is off or absent', () => {
		for (const profile of GATEWAY_SURFACE_PROFILE_NAMES) {
			const baseline = getGatewayDirectToolNamesForProfile(profile);
			expect(getGatewayDirectToolNamesForProfile(profile, {})).toEqual(baseline);
			expect(getGatewayDirectToolNamesForProfile(profile, { reachTools: false })).toEqual(
				baseline
			);
			for (const name of REACH) expect(baseline, `${profile}: ${name}`).not.toContain(name);
			// Same definitions, same order, same bytes.
			expect(
				JSON.stringify(getGatewaySurfaceForProfile(profile, { reachTools: false }))
			).toBe(JSON.stringify(getGatewaySurfaceForProfile(profile)));
		}
		for (const contextType of ['global', 'project', 'project_create'] as const) {
			expect(
				JSON.stringify(getGatewaySurfaceForContextType(contextType, { reachTools: false }))
			).toBe(JSON.stringify(getGatewaySurfaceForContextType(contextType)));
		}
		expect(getGatewayDirectToolNamesForProfile('project')).not.toContain('search_all_projects');
	});

	it('adds both tools to the global surface, right after the clarification control', () => {
		const off = getGatewayDirectToolNamesForProfile('global');
		const on = getGatewayDirectToolNamesForProfile('global', { reachTools: true });
		expect(on).toEqual([off[0], ...REACH, ...off.slice(1)]);
		expect(on.slice(0, 3)).toEqual(['request_turn_clarification', ...REACH]);
	});

	it('adds both tools and the cross-project search to the project surface', () => {
		const off = getGatewayDirectToolNamesForProfile('project');
		const on = getGatewayDirectToolNamesForProfile('project', { reachTools: true });
		// Nothing leaves, and the three additions are the only difference.
		expect(on.filter((name) => !off.includes(name))).toEqual([...REACH, 'search_all_projects']);
		expect(on.filter((name) => ![...REACH, 'search_all_projects'].includes(name))).toEqual(off);
		// The sideways search sits where it sits on the global surface.
		expect(on.indexOf('search_all_projects')).toBe(on.indexOf('get_project_overview') + 1);
		// The other global-only members stay global-only.
		for (const name of ['search_onto_projects', 'list_onto_projects', 'create_onto_project']) {
			expect(on, name).not.toContain(name);
		}
		for (const contextType of ['project', 'ontology'] as const) {
			expect(
				surfaceNames(getGatewaySurfaceForContextType(contextType, { reachTools: true }))
			).toEqual(expect.arrayContaining([...REACH, 'search_all_projects']));
		}
	});

	it('leaves project creation alone', () => {
		expect(getGatewayDirectToolNamesForProfile('project_create', { reachTools: true })).toEqual(
			getGatewayDirectToolNamesForProfile('project_create')
		);
		expect(
			surfaceNames(getGatewaySurfaceForProfile('project_create', { reachTools: true }))
		).toEqual(surfaceNames(getGatewaySurfaceForProfile('project_create')));
	});

	it('mounts only names the worker can execute, with short schemas that name no absent tool', () => {
		const vocabulary = new Set(surfaceNames(AGENTIC_CHAT_TOTAL_TOOL_VOCABULARY));
		const omitted = new Set<string>(AGENTIC_CHAT_WORKER_OMITTED_TOOL_NAMES_V1);
		for (const profile of ['global', 'project'] as const) {
			const surface = getGatewaySurfaceForProfile(profile, { reachTools: true }).filter(
				(tool) => !omitted.has(tool.function.name)
			);
			const mounted = new Set(surfaceNames(surface));
			for (const name of REACH) {
				expect(mounted.has(name), `${profile}: ${name}`).toBe(true);
				expect(isAgenticChatWorkerExecutableToolNameV1(name), name).toBe(true);
			}
			for (const tool of surface) {
				const text = collectDescriptionText(tool).join('\n');
				for (const token of text.match(/[a-z][a-z0-9]*(?:_[a-z0-9]+)+/g) ?? []) {
					if (vocabulary.has(token)) {
						expect(
							mounted.has(token),
							`${profile}: ${tool.function.name} mentions ${token}`
						).toBe(true);
					}
				}
			}
			// One mount each, no duplicates.
			expect(mounted.size).toBe(surface.length);
		}
		const reachDefinitions = getGatewaySurfaceForProfile('global', { reachTools: true }).filter(
			(tool) => REACH.includes(tool.function.name)
		);
		expect(reachDefinitions).toHaveLength(2);
		for (const tool of reachDefinitions) {
			expect(JSON.stringify(tool).length, tool.function.name).toBeLessThanOrEqual(700);
		}
	});
});

describe('gateway materialization policy', () => {
	it('keeps denied discoveries out of the callable surface and reports them', () => {
		const result = materializeGatewayTools([], ['get_onto_task_details', 'delete_onto_task'], {
			allowToolName: (toolName) => toolName !== 'delete_onto_task'
		});

		expect(result.tools.map((tool) => tool.function.name)).toEqual(['get_onto_task_details']);
		expect(result.addedToolNames).toEqual(['get_onto_task_details']);
		expect(result.blockedToolNames).toEqual(['delete_onto_task']);
	});
});

// 2026-12-16: draft_artifact (interactive pages) is mounted only when the web passes
// `artifactTools: true` (its AGENTIC_CHAT_ARTIFACT_TOOLS_ENABLED flag), and only in project
// chats: a page is saved into the project the chat is on.
describe('artifact tool (AGENTIC_CHAT_ARTIFACT_TOOLS_ENABLED)', () => {
	it('is on no surface when the option is off or absent', () => {
		for (const profile of GATEWAY_SURFACE_PROFILE_NAMES) {
			const baseline = getGatewayDirectToolNamesForProfile(profile);
			expect(baseline, profile).not.toContain('draft_artifact');
			expect(getGatewayDirectToolNamesForProfile(profile, { artifactTools: false })).toEqual(
				baseline
			);
		}
	});

	it('joins the end of the project surface and nothing else moves', () => {
		const off = getGatewayDirectToolNamesForProfile('project');
		const on = getGatewayDirectToolNamesForProfile('project', { artifactTools: true });
		expect(on).toEqual([...off, 'draft_artifact']);
		expect(
			surfaceNames(getGatewaySurfaceForContextType('project', { artifactTools: true }))
		).toContain('draft_artifact');
		// With the reach tools on too: both sets, the page tool still last.
		const both = getGatewayDirectToolNamesForProfile('project', {
			artifactTools: true,
			reachTools: true
		});
		expect(both.at(-1)).toBe('draft_artifact');
		expect(both).toEqual([
			...getGatewayDirectToolNamesForProfile('project', { reachTools: true }),
			'draft_artifact'
		]);
	});

	it('stays off the global and project-creation surfaces', () => {
		for (const profile of ['global', 'project_create'] as const) {
			expect(getGatewayDirectToolNamesForProfile(profile, { artifactTools: true })).toEqual(
				getGatewayDirectToolNamesForProfile(profile)
			);
		}
	});
});
