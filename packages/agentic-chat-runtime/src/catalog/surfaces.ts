// packages/agentic-chat-runtime/src/catalog/surfaces.ts
import type { ChatContextType, ChatToolDefinition } from '@buildos/shared-types';
import {
	DECLARE_READ_ONLY_TURN_TOOL_DEFINITION,
	GATEWAY_TOOL_DEFINITIONS,
	REQUEST_TURN_CLARIFICATION_TOOL_DEFINITION
} from './definitions';
import { inferMaterializedToolsFromEntityResults } from './entity-result-materialization';
import { extractToolNamesFromDefinitions, extractTools } from './indexes';

const GATEWAY_DISCOVERY_TOOL_NAMES = [
	'domain_search',
	'skill_search',
	'skill_load',
	'skill_reference_load',
	'tool_search',
	'tool_schema'
] as const;

// Lean launch discovery set (2026-06-14, Tier 2 item 4). Only these two discovery
// entry points mount at turn start by default. The remaining
// discovery tools (skill_load, skill_reference_load, tool_search, tool_schema) — and
// any direct tool the model reaches for that was not preloaded — are materialized on
// demand by the orchestrator (on-miss + discover-then-load paths). This keeps the
// opening tool menu small without losing any capability.
const GATEWAY_LAUNCH_DISCOVERY_TOOL_NAMES = ['skill_search', 'domain_search'] as const;

function isLeanDiscoveryEnabled(): boolean {
	return true;
}

// Three stable surfaces (2026-09-04, one-engine stage S6). A turn's tool
// surface is now a function of its chat context alone. The nine profiles this
// replaces were selected partly by regex over the user's message, which is the
// mechanism that leaked turns onto the legacy engine: a lexical hit
// materialized a tool the worker could not execute, admission renegotiated,
// and the turn ran on a different write gate than the one it was budgeted for.
export const GATEWAY_SURFACE_PROFILE_NAMES = ['global', 'project', 'project_create'] as const;

export type GatewaySurfaceProfileName = (typeof GATEWAY_SURFACE_PROFILE_NAMES)[number];
export type ProjectCreateExecutionWorkflow = 'web_compound' | 'reviewed_shell';

export type GatewayToolMaterializationSource =
	| 'default'
	| 'skill_bundle'
	| 'search'
	| 'schema'
	| 'contract'
	| 'entity_result'
	| 'discovery'
	| 'direct_request'
	| 'recovery';

export type GatewayToolMaterialization = {
	source: GatewayToolMaterializationSource;
	toolNames: string[];
};

/**
 * The global surface: everything a turn can do when no project is in focus.
 *
 * Membership rule (2026-09-04): a tool is mounted when a turn in this context
 * can plausibly need it and the worker can execute it. Nothing here is chosen
 * from the message text. The worker surface is immutable for the turn, so a
 * capability that is not mounted at launch cannot be recovered mid-turn; the
 * cost of carrying a schema is paid in tokens, the cost of omitting one is a
 * dead turn.
 *
 * Deliberately absent: deletes (`delete_onto_*`) and the contacts tools, which
 * have no worker execution adapter yet, and the relationship readers without a
 * worker read adapter (`get_entity_relationships`, `get_linked_entities`).
 * Those stay discovery-only.
 *
 * 2026-09-18: the planning layer (goals, plans, milestones, risks, cross-entity
 * search, tags, project edits) joined both surfaces. Every member already had a
 * reviewed worker adapter; it stayed off because each schema was paid on every
 * pass. The worker now asks Jev which schemas a message needs before the
 * opening pass (the worker's Jev tool selector), so a mounted but irrelevant
 * schema costs ~nothing, and an omitted one is restored by the one-shot
 * surface repair. `search_ontology` stays off: it is a compatibility alias. The Gmail group is appended per turn by worker
 * admission from the user's mailbox state (A8): the read tools only when a
 * mailbox is connected, the OAuth handoff only when none is
 * (`getGatewayEmailSurfaceToolNames`).
 *
 * `declare_read_only_turn` is not mounted anywhere: the acting worker never
 * exposed it, and its one live use, the reviewer lane, builds its own copy
 * from the definition (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F28).
 */
const GLOBAL_DIRECT_TOOL_NAMES = [
	'request_turn_clarification',
	// Overview + cross-project search: the entry points for "what is going on".
	'get_workspace_overview',
	'get_project_overview',
	'search_onto_projects',
	'search_all_projects',
	'explore_project',
	// Document scan→read pair. A global "read those docs" turn has no
	// zoom-into-project move any more (change_chat_context was retired), so the
	// pair must already be mounted when a search result names a document.
	'get_document_outline',
	'read_document_section',
	'get_onto_document_details',
	// Project files (2026-11-29). A PDF dropped into a chat with no project is kept in the
	// user's Workspace, so a global turn must be able to find it, open it, and read its
	// pages. These are reads over every project the user can read; filing an image
	// (`update_onto_asset`) stays on the project surface.
	'search_onto_assets',
	'get_onto_asset',
	'read_onto_asset_pages',
	// Document create (2026-10-23, Workspace): a save that fits no project lands
	// in the user's Workspace, so global chat must be able to create a document.
	// The project_id argument is the target; write routing treats the Workspace
	// like a focused project.
	'create_onto_document',
	// Task reads and writes. list_onto_tasks takes an OPTIONAL project_id, so it
	// scans every visible project on a global turn; get_onto_task_details and
	// move_onto_task complete the scan→read→act chain across projects.
	'list_onto_tasks',
	'get_onto_task_details',
	'create_onto_task',
	'update_onto_task',
	'move_onto_task',
	// New-project creation. "Create a project for X" is a workspace-level ask;
	// before 2026-09-04 only the Project Setup surface mounted the tool and a
	// General Chat turn asking for one was a dead turn. The tool is
	// reviewed by the held mutation batch lane; the adapter shifts the session into the new
	// project afterwards.
	'create_onto_project',
	// Live web research. The background handoff (`delegate_task`) is a
	// project-surface member only: its adapter requires project_id to equal the
	// admitted context project, which a global turn never has
	// (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F25).
	'web_search',
	'web_visit',
	'web_navigate',
	// Calendar reads and writes execute on the worker as of 2026-09-04.
	'list_calendar_events',
	'get_calendar_event_details',
	'create_calendar_event',
	'update_calendar_event',
	'delete_calendar_event',
	// Planning layer and cross-entity reach (2026-09-18, see above).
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
	// BuildOS Tables (2026-10-04). A table is a document, so its two reads join
	// the document scan→read pair on both surfaces: a search on a global turn can
	// name a table. Jev drops them on turns that are not about a table.
	'get_onto_table_details',
	'read_table_rows',
	// Proposal cards (2026-10-17, tasker 122): nest one project under another,
	// or combine one into another. Each returns a card and the user's click makes
	// the change. Global only: project chats cannot look up the other project
	// (no cross-project list or search there).
	'propose_project_parent',
	'propose_project_combine',
	// Workspace (2026-10-23, tasker 146): the open suggestions for the user's loose
	// items, and the two cards that act on them (file into a project, start a
	// project). The cards are reads; only the user's click moves or creates.
	// Global only, like the other cards: the target is another project.
	'list_workspace_suggestions',
	'propose_workspace_filing',
	'propose_workspace_project',
	// Move docs and tasks into another project (2026-12-03): a card the user clicks. On
	// both surfaces: a project chat is where the user is looking at the docs to move, and
	// the card (not a reviewed write) is what lets the change leave the chat's project.
	'propose_move_to_project',
	// Personal knowledge graph (2026-11-16, tasker 160): people, companies, websites,
	// channels and videos the user knows about. The user's own graph, not a project,
	// so both surfaces carry it. Jev drops these on turns that are not about them.
	'search_knowledge',
	'get_knowledge_entity',
	'query_knowledge',
	'record_knowledge',
	'enrich_knowledge',
	// Guided search (2026-11-22): inside the graph, then outward one hop at a time.
	'find_in_knowledge',
	'explore_knowledge',
	// Knowledge in shared projects (2026-11-18, tasker 168): other members' entries on a
	// project's names, and the ask. Both surfaces; Jev mounts them only on such turns.
	'get_project_knowledge_lens',
	'request_knowledge_access'
] as const;

/** Global-only members the project surface drops (see the comment above each). */
const GLOBAL_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set([
	'search_onto_projects',
	'search_all_projects',
	'list_onto_projects',
	// A focused project turn stays inside its project; creating another
	// project is a workspace-level move that belongs to the global surface.
	'create_onto_project',
	'propose_project_parent',
	'propose_project_combine',
	'list_workspace_suggestions',
	'propose_workspace_filing',
	'propose_workspace_project'
]);

/**
 * The project surface: the global surface narrowed to one project and widened
 * with the document workspace, the background handoff, and this project's
 * calendar binding. The two cross-project searches drop out because
 * `search_project` is the in-scope equivalent and a focused turn that wanted
 * another project would change context, not widen its search.
 */
const PROJECT_DIRECT_TOOL_NAMES = [
	...GLOBAL_DIRECT_TOOL_NAMES.filter((name) => !GLOBAL_ONLY_TOOL_NAMES.has(name)),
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
	// Document-tree and relationship companions of the project-only document
	// and link tools (2026-09-18 planning layer).
	'list_task_documents',
	'get_document_path',
	'create_task_document',
	'unlink_onto_edge',
	// Project images (2026-09-22). Images attached in a project chat are stored
	// as project assets; this write names them and files them in the document
	// tree. The reads that find a file on a later turn come from the global list.
	'update_onto_asset',
	// Tasker 112 (2026-09-29): the nightly Project cleanup change set. A cleanup or
	// "what's out of date?" turn starts from it instead of re-deriving it with ~18 reads.
	'get_project_cleanup',
	// Rearranging documents (2026-12-03): one proposal creates folders and moves many
	// documents; the person approves on a card. Project-only, like the tree read it follows.
	'propose_document_tree',
	// Changing the text of several documents (2026-12-03): the model names the documents and
	// their sources, each is drafted on its own, and the person approves the drafts on a card.
	'propose_document_changes',
	// BuildOS Tables (2026-10-04): table writes are project-only, like the
	// document writes. Row batches are one call; column changes are reviewed.
	'create_onto_table',
	'update_onto_table',
	'update_onto_table_rows'
] as const;

/**
 * Project creation stays a bounded shell-first hot path. The project adapter
 * creates a shell only (goals: 0, tasks: 0), so the independently reviewed
 * goal and task creates are what complete a fully specified creation request
 * after the shell returns its project id. Relationship, document and unrelated
 * tools remain outside this immutable surface.
 */
const PROJECT_CREATE_DIRECT_TOOL_NAMES = [
	'request_turn_clarification',
	'create_onto_project',
	'create_onto_goal',
	'create_onto_task'
] as const;

/**
 * Gmail read group. Not a static surface member: worker admission appends it
 * for users with an active `user_email_connections` row (A8, 2026-09-04).
 */
export const GATEWAY_EMAIL_CONNECTED_SURFACE_TOOL_NAMES = [
	'get_external_account_status',
	'list_email_accounts',
	'scan_email_inbox',
	'search_email_messages',
	'get_email_message'
] as const;

/**
 * The OAuth handoff. Mounted only while the user has NO connected mailbox: a
 * user who asks to connect Gmail or check an inbox they never connected needs
 * the handoff, and a connected user has nothing to hand off
 * (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F33). Gated on a durable account
 * fact, never on the message text.
 */
export const GATEWAY_EMAIL_UNCONNECTED_SURFACE_TOOL_NAMES = [
	'request_email_account_connection'
] as const;

/** The whole per-user email group, for policy and vocabulary checks. */
export const GATEWAY_EMAIL_SURFACE_TOOL_NAMES = [
	...GATEWAY_EMAIL_CONNECTED_SURFACE_TOOL_NAMES,
	...GATEWAY_EMAIL_UNCONNECTED_SURFACE_TOOL_NAMES
] as const;

/**
 * The email tools a turn mounts for one mailbox state. Prepare and prewarm
 * must both select through this so the harness sha stays in lockstep.
 */
export function getGatewayEmailSurfaceToolNames(hasConnection: boolean): string[] {
	return hasConnection
		? [...GATEWAY_EMAIL_CONNECTED_SURFACE_TOOL_NAMES]
		: [...GATEWAY_EMAIL_UNCONNECTED_SURFACE_TOOL_NAMES];
}

const GATEWAY_SURFACE_DIRECT_TOOLS_BY_PROFILE: Record<
	GatewaySurfaceProfileName,
	readonly string[]
> = {
	global: GLOBAL_DIRECT_TOOL_NAMES,
	project: PROJECT_DIRECT_TOOL_NAMES,
	project_create: PROJECT_CREATE_DIRECT_TOOL_NAMES
};

/**
 * Reach reads (2026-12-05, docs/research/chat-hierarchy-bench-2026-12-05): `open_item` opens
 * any id whatever its kind, `list_items` lists one kind of thing under any place.
 *
 * Off unless the caller passes `reachTools: true`. The catalog reads no environment: the web
 * reads AGENTIC_CHAT_REACH_TOOLS_ENABLED where it picks a turn's surface (prepare and prewarm,
 * through the same scaffold config, so prepared prompts agree). The flag exists because the
 * worker refuses a turn that names a tool it does not know: the worker deploys first and
 * learns the names, then the web starts sending them. With the option off every list and
 * surface below is exactly what it was before these tools existed.
 *
 * With it on:
 * - both tools join the global and project surfaces, right after the clarification control;
 * - `search_all_projects` stays on the project surface too, so a project chat can search
 *   sideways (it is global-only otherwise);
 * - project creation is unchanged.
 */
export type GatewayReachOptions = {
	reachTools?: boolean;
	/**
	 * Artifacts (2026-12-16): mount `draft_artifact` on the project surface. Off unless the
	 * caller passes true; the web reads AGENTIC_CHAT_ARTIFACT_TOOLS_ENABLED in the same
	 * scaffold config as the reach flag, for the same reason (the worker deploys first).
	 * It joins at the END of the list, so every tool before it keeps its place.
	 */
	artifactTools?: boolean;
};

export const GATEWAY_ARTIFACT_SURFACE_TOOL_NAMES = ['draft_artifact'] as const;

export const GATEWAY_REACH_SURFACE_TOOL_NAMES = ['open_item', 'list_items'] as const;

/** Global-only members a project chat keeps when the reach tools are on. */
const REACH_PROJECT_SIDEWAYS_TOOL_NAMES: ReadonlySet<string> = new Set(['search_all_projects']);

function withReachTools(names: readonly string[]): string[] {
	const anchor = names.indexOf('request_turn_clarification') + 1;
	return [...names.slice(0, anchor), ...GATEWAY_REACH_SURFACE_TOOL_NAMES, ...names.slice(anchor)];
}

const GLOBAL_DIRECT_TOOL_NAME_SET: ReadonlySet<string> = new Set(GLOBAL_DIRECT_TOOL_NAMES);

const GLOBAL_REACH_DIRECT_TOOL_NAMES: readonly string[] = withReachTools(GLOBAL_DIRECT_TOOL_NAMES);

/** The project surface with the sideways search kept in its global position. */
const PROJECT_REACH_DIRECT_TOOL_NAMES: readonly string[] = withReachTools([
	...GLOBAL_DIRECT_TOOL_NAMES.filter(
		(name) => !GLOBAL_ONLY_TOOL_NAMES.has(name) || REACH_PROJECT_SIDEWAYS_TOOL_NAMES.has(name)
	),
	...PROJECT_DIRECT_TOOL_NAMES.filter((name) => !GLOBAL_DIRECT_TOOL_NAME_SET.has(name))
]);

function baseDirectToolNamesFor(
	profileName: GatewaySurfaceProfileName,
	options: GatewayReachOptions
): readonly string[] {
	if (options.reachTools === true) {
		if (profileName === 'global') return GLOBAL_REACH_DIRECT_TOOL_NAMES;
		if (profileName === 'project') return PROJECT_REACH_DIRECT_TOOL_NAMES;
	}
	return GATEWAY_SURFACE_DIRECT_TOOLS_BY_PROFILE[profileName];
}

function directToolNamesFor(
	profileName: GatewaySurfaceProfileName,
	options: GatewayReachOptions
): readonly string[] {
	const names = baseDirectToolNamesFor(profileName, options);
	if (options.artifactTools === true && profileName === 'project') {
		return [...names, ...GATEWAY_ARTIFACT_SURFACE_TOOL_NAMES];
	}
	return names;
}

const GATEWAY_TOOL_DEFINITION_MAP = new Map(
	[
		DECLARE_READ_ONLY_TURN_TOOL_DEFINITION,
		REQUEST_TURN_CLARIFICATION_TOOL_DEFINITION,
		...GATEWAY_TOOL_DEFINITIONS
	]
		.map((tool) => [tool.function?.name, tool])
		.filter((entry): entry is [string, ChatToolDefinition] => Boolean(entry[0] && entry[1]))
);

function uniqueToolNames(names: string[]): string[] {
	return Array.from(new Set(names));
}

/**
 * The single guard on the tool name space (2026-09-04, one-engine stage S9).
 * There is exactly one name per capability now: the `work_capability_*` aliases
 * and the alias-folding normalizer that sat in front of every call site are
 * gone, so a name either resolves to a definition here or it is unknown, and
 * `materializeGatewayTools` reports it by name instead of dropping it silently.
 */
function resolveGatewayToolDefinition(name: string): ChatToolDefinition | undefined {
	if (!isGatewayToolEnabled(name)) return undefined;
	return GATEWAY_TOOL_DEFINITION_MAP.get(name) ?? extractTools([name])[0];
}

function isGatewayToolEnabled(_name: string): boolean {
	return true;
}

/**
 * The whole routing decision. Every context that is not focused on one project
 * — global, general, calendar, daily_brief, daily_brief_update — is a
 * cross-project turn and gets the global surface, which already carries the
 * calendar and task capabilities those contexts used to get from their own
 * profile. The model's tool call is the semantic decision; nothing here reads
 * the user's message.
 */
export function resolveGatewaySurfaceProfileForContextType(
	contextType: ChatContextType
): GatewaySurfaceProfileName {
	switch (contextType) {
		case 'project':
		case 'ontology':
			return 'project';
		case 'project_create':
			return 'project_create';
		default:
			return 'global';
	}
}

export function getGatewayDirectToolNamesForProfile(
	profileName: GatewaySurfaceProfileName,
	options: GatewayReachOptions = {}
): string[] {
	return [...directToolNamesFor(profileName, options)];
}

type GatewaySurfaceOptions = GatewayReachOptions & {
	leanDiscovery?: boolean;
};

export type GatewayToolMaterializationOptions = {
	/**
	 * Optional execution-boundary policy. Catalog discovery may suggest a tool,
	 * but the caller still decides whether that capability belongs in the
	 * current turn's authorized surface.
	 */
	allowToolName?: (toolName: string) => boolean;
};

function getGatewayDiscoveryTools(options: GatewaySurfaceOptions = {}): ChatToolDefinition[] {
	const leanDiscovery = options.leanDiscovery ?? isLeanDiscoveryEnabled();
	const names = leanDiscovery
		? GATEWAY_LAUNCH_DISCOVERY_TOOL_NAMES
		: GATEWAY_DISCOVERY_TOOL_NAMES;
	return names
		.map((name) => GATEWAY_TOOL_DEFINITION_MAP.get(name))
		.filter((tool): tool is ChatToolDefinition => Boolean(tool));
}

export function getGatewaySurfaceForContextType(
	contextType: ChatContextType,
	options: GatewaySurfaceOptions = {}
): ChatToolDefinition[] {
	return getGatewaySurfaceForProfile(
		resolveGatewaySurfaceProfileForContextType(contextType),
		options
	);
}

export function getGatewaySurfaceForProfile(
	profileName: GatewaySurfaceProfileName,
	options: GatewaySurfaceOptions = {}
): ChatToolDefinition[] {
	if (profileName === 'project_create') {
		return materializeGatewayTools(
			[],
			[...GATEWAY_SURFACE_DIRECT_TOOLS_BY_PROFILE[profileName]]
		).tools;
	}

	const names = [
		...extractToolNamesFromDefinitions(getGatewayDiscoveryTools(options)),
		...directToolNamesFor(profileName, options)
	].filter(isGatewayToolEnabled);
	return materializeGatewayTools([], names).tools;
}

export function extractGatewayMaterializedToolNames(payload: unknown): string[] {
	return uniqueToolNames(
		extractGatewayToolMaterializations(payload).flatMap((entry) => entry.toolNames)
	);
}

export function extractGatewayToolMaterializations(payload: unknown): GatewayToolMaterialization[] {
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		return [];
	}

	const record = payload as Record<string, unknown>;
	const type = typeof record.type === 'string' ? record.type : '';
	const materializedTools = Array.isArray(record.materialized_tools)
		? record.materialized_tools
				.map((name) => (typeof name === 'string' ? name.trim() : ''))
				.filter((name): name is string => name.length > 0)
		: [];
	const inferredEntityTools = inferMaterializedToolsFromEntityResults(record);
	const materializations: GatewayToolMaterialization[] = [];
	if (materializedTools.length > 0) {
		const source: GatewayToolMaterializationSource =
			type === 'skill'
				? 'skill_bundle'
				: type === 'tool_schema' || type === 'op'
					? 'schema'
					: type.endsWith('_search_results')
						? 'search'
						: 'discovery';
		materializations.push({ source, toolNames: uniqueToolNames(materializedTools) });
	}
	if (inferredEntityTools.length > 0) {
		materializations.push({
			source: 'entity_result',
			toolNames: uniqueToolNames(inferredEntityTools)
		});
	}
	if (materializations.length > 0) {
		return materializations;
	}

	if (type === 'tool_search_results') {
		const matches = Array.isArray(record.matches) ? record.matches : [];
		const toolNames = uniqueToolNames(
			matches
				.map((match) =>
					match && typeof match === 'object'
						? (match as Record<string, unknown>).tool_name
						: undefined
				)
				.filter(
					(name): name is string => typeof name === 'string' && name.trim().length > 0
				)
				.map((name) => name.trim())
		);
		return toolNames.length > 0 ? [{ source: 'search', toolNames }] : [];
	}

	if (type === 'tool_schema' || type === 'op') {
		const toolName = record.tool_name;
		return typeof toolName === 'string' && toolName.trim().length > 0
			? [{ source: 'schema', toolNames: [toolName.trim()] }]
			: [];
	}

	return [];
}

export function materializeGatewayTools(
	currentTools: ChatToolDefinition[],
	toolNames: string[],
	options: GatewayToolMaterializationOptions = {}
): {
	tools: ChatToolDefinition[];
	addedToolNames: string[];
	blockedToolNames: string[];
	/** Requested names that exist in no catalog. Named, not silently discarded. */
	unknownToolNames: string[];
} {
	const currentNames = new Set(extractToolNamesFromDefinitions(currentTools));
	const requestedNames = toolNames
		.map((name) => name.trim())
		.filter((name) => name.length > 0)
		.filter(isGatewayToolEnabled)
		.filter((name) => !currentNames.has(name))
		.filter((name, index, names) => names.indexOf(name) === index);
	const blockedToolNames = options.allowToolName
		? requestedNames.filter((name) => !options.allowToolName!(name))
		: [];
	const blockedToolNameSet = new Set(blockedToolNames);
	const nextNames = requestedNames.filter((name) => !blockedToolNameSet.has(name));
	if (nextNames.length === 0) {
		return { tools: currentTools, addedToolNames: [], blockedToolNames, unknownToolNames: [] };
	}

	const addedTools = nextNames
		.map((name) => resolveGatewayToolDefinition(name))
		.filter((tool): tool is ChatToolDefinition => Boolean(tool));
	const addedToolNames = extractToolNamesFromDefinitions(addedTools);
	const addedToolNameSet = new Set(addedToolNames);
	const unknownToolNames = nextNames.filter((name) => !addedToolNameSet.has(name));
	if (addedToolNames.length === 0) {
		return { tools: currentTools, addedToolNames: [], blockedToolNames, unknownToolNames };
	}

	return {
		tools: [...currentTools, ...addedTools],
		addedToolNames,
		blockedToolNames,
		unknownToolNames
	};
}
