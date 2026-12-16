// packages/agentic-chat-runtime/src/tools/shared-read-dispatch.ts
import type { JsonObject } from '@buildos/shared-types';
import {
	getOntoGoalDetails,
	getOntoMilestoneDetails,
	getOntoPlanDetails,
	getOntoRiskDetails
} from './ontology-detail-reads';
import {
	getDocumentOutline,
	getOntoDocumentDetails,
	getOntoProjectDetails,
	listOntoDocuments,
	listOntoGoals,
	listOntoMilestones,
	listOntoPlans,
	listOntoProjects,
	listOntoRisks,
	listOntoTasks,
	readDocumentSection,
	searchOntoDocuments,
	searchOntoGoals,
	searchOntoMilestones,
	searchOntoPlans,
	searchOntoProjects,
	searchOntoRisks,
	searchOntoTasks,
	type AgenticChatSharedReadContextV1
} from './ontology-reads';
import { getCalendarEventDetails, getProjectCalendar, listCalendarEvents } from './calendar-reads';
import { getOntoAsset, readOntoAssetPages, searchOntoAssets } from './ontology-asset-reads';
import {
	getEmailMessage,
	getExternalAccountStatus,
	listEmailAccounts,
	requestEmailAccountConnection,
	scanEmailInbox,
	searchEmailMessages
} from './email-reads';
import { exploreProjectAndParent } from './ontology-explore';
import { searchAllProjects, searchOntology, searchProject } from './ontology-search';
import { getDocumentPath, getDocumentTree, getOntoProjectGraph } from './ontology-structure-reads';
import { getOntoTaskDetails } from './ontology-task-detail';
import { listTaskDocuments } from './ontology-task-documents';
import { getFieldInfo, getProjectOverview, getWorkspaceOverview } from './overview-reads';
import { getProjectCleanup } from './project-cleanup-reads';
import { proposeProjectCombine, proposeProjectParent } from './proposal-reads';
import { proposeDocumentTree } from './document-tree-proposal';
import { proposeDocumentChanges } from './document-changes-proposal';
import { proposeMoveToProject } from './project-move-proposal';
import { draftArtifact } from './artifact-draft';
import { getOntoTableDetails, readTableRows } from './table-reads';
import { listItems, openItem } from './reach-reads';
import { readSavedText } from './saved-text-reads';
import {
	getKnowledgeEntity,
	getProjectKnowledgeLens,
	queryKnowledge,
	searchKnowledge
} from './knowledge-reads';
import {
	listWorkspaceSuggestions,
	proposeWorkspaceFiling,
	proposeWorkspaceProject
} from './workspace-reads';
import { projectReadResultInstantsToTimezone } from './read-result-timezone';

type SharedReadToolRunnerV1 = (
	context: AgenticChatSharedReadContextV1,
	args: never
) => Promise<Record<string, unknown>> | Record<string, unknown>;

/**
 * The single package-owned mapping between public read-tool names and their
 * implementations. `satisfies` checks each function's actual argument and
 * result contract while preserving those per-tool types for consumers.
 */
const AGENTIC_CHAT_SHARED_READ_TOOL_REGISTRY_V1 = Object.freeze({
	list_onto_projects: listOntoProjects,
	list_onto_tasks: listOntoTasks,
	list_onto_goals: listOntoGoals,
	list_onto_plans: listOntoPlans,
	list_onto_documents: listOntoDocuments,
	list_onto_milestones: listOntoMilestones,
	list_onto_risks: listOntoRisks,
	search_onto_projects: searchOntoProjects,
	search_onto_tasks: searchOntoTasks,
	search_onto_goals: searchOntoGoals,
	search_onto_plans: searchOntoPlans,
	search_onto_documents: searchOntoDocuments,
	search_onto_milestones: searchOntoMilestones,
	search_onto_risks: searchOntoRisks,
	search_all_projects: searchAllProjects,
	// Legacy public name retained as an explicit alias, not a second implementation.
	search_buildos: searchAllProjects,
	search_project: searchProject,
	search_ontology: searchOntology,
	explore_project: exploreProjectAndParent,
	get_onto_project_details: getOntoProjectDetails,
	get_onto_project_graph: getOntoProjectGraph,
	get_onto_document_details: getOntoDocumentDetails,
	get_onto_goal_details: getOntoGoalDetails,
	get_onto_plan_details: getOntoPlanDetails,
	get_onto_milestone_details: getOntoMilestoneDetails,
	get_onto_risk_details: getOntoRiskDetails,
	get_onto_task_details: getOntoTaskDetails,
	list_task_documents: listTaskDocuments,
	get_document_outline: getDocumentOutline,
	read_document_section: readDocumentSection,
	get_document_tree: getDocumentTree,
	get_document_path: getDocumentPath,
	// Project images (2026-09-22): find an image and where the tree files it.
	search_onto_assets: searchOntoAssets,
	get_onto_asset: getOntoAsset,
	// PDFs kept as project files (2026-11-29): a few pages at a time, pictures included.
	read_onto_asset_pages: readOntoAssetPages,
	get_workspace_overview: getWorkspaceOverview,
	get_project_overview: getProjectOverview,
	// Tasker 112 (2026-09-29): the nightly Project cleanup change set, the same view the
	// AI Inbox card shows, so cleanup questions start from it instead of re-deriving it.
	get_project_cleanup: getProjectCleanup,
	// BuildOS Tables (2026-10-04): a table document's schema + first rows, and the
	// structured row query. Both call the shared core in @buildos/shared-agent-ops/tables.
	get_onto_table_details: getOntoTableDetails,
	read_table_rows: readTableRows,
	// Proposal cards (tasker 122): check the change and return a card; the user's
	// click writes. They need the host's card identity (`context.proposal`) and
	// throw without it.
	propose_project_parent: proposeProjectParent,
	propose_project_combine: proposeProjectCombine,
	// Rearrange a project's documents: new folders and moves, approved on a card.
	propose_document_tree: proposeDocumentTree,
	// Rewrite, create or archive several documents: each is drafted on its own and the
	// drafts go on a card. Needs `context.documentDrafter` as well as `context.proposal`.
	propose_document_changes: proposeDocumentChanges,
	// Workspace (tasker 146): the open suggestions for the user's loose items, and the
	// filing / start-a-project cards. The cards need `context.proposal` like the two
	// above; only the user's click on the web moves or creates anything.
	list_workspace_suggestions: listWorkspaceSuggestions,
	propose_workspace_filing: proposeWorkspaceFiling,
	propose_workspace_project: proposeWorkspaceProject,
	// Move docs (and the docs inside them) and tasks into another project: a card, since a
	// turn can only write inside its own project. The user's click runs the Organize mover.
	propose_move_to_project: proposeMoveToProject,
	// Artifacts (2026-12-16): a separate writer call drafts an interactive page and the draft
	// goes on a card. Needs `context.artifactWriter` as well as `context.proposal`.
	draft_artifact: draftArtifact,
	// Reach reads (2026-12-05): open any id whatever its kind, and list one kind of thing
	// under any place. open_item hands the read to the per-kind detail executors above.
	open_item: openItem,
	list_items: listItems,
	// Saved texts (2026-12-15, tasker 178): a long paste of this chat, read back by its ref
	// (S1, S2). Scoped to context.chatSessionId and context.userId; never project access.
	read_saved_text: readSavedText,
	// Personal knowledge graph (tasker 160): the same runners as the MCP knowledge.* ops.
	// The user's own graph, read with context.userId only.
	search_knowledge: searchKnowledge,
	get_knowledge_entity: getKnowledgeEntity,
	query_knowledge: queryKnowledge,
	// Knowledge in shared projects (tasker 168): other members' entries, same runner as MCP.
	get_project_knowledge_lens: getProjectKnowledgeLens,
	// Calendar READS only. The calendar writes execute on the worker through
	// the reviewed mutation catalog, not through this dispatch table.
	list_calendar_events: listCalendarEvents,
	get_calendar_event_details: getCalendarEventDetails,
	get_project_calendar: getProjectCalendar,
	// Email (Gmail) READS plus the browser OAuth handoff. The handoff is signed
	// `write` in TOOL_METADATA because it asks the user to grant access, but it
	// performs no mutation of BuildOS or Gmail state: it returns a client_action
	// envelope the browser renders, so it executes on the read lane.
	get_external_account_status: getExternalAccountStatus,
	request_email_account_connection: requestEmailAccountConnection,
	list_email_accounts: listEmailAccounts,
	search_email_messages: searchEmailMessages,
	scan_email_inbox: scanEmailInbox,
	get_email_message: getEmailMessage,
	get_field_info: async (_context, args: Parameters<typeof getFieldInfo>[0]) => getFieldInfo(args)
} satisfies Readonly<Record<string, SharedReadToolRunnerV1>>);

export type AgenticChatSharedReadToolNameV1 =
	keyof typeof AGENTIC_CHAT_SHARED_READ_TOOL_REGISTRY_V1;

export type AgenticChatSharedReadToolMapV1 = {
	[TName in AgenticChatSharedReadToolNameV1]: {
		arguments: Parameters<(typeof AGENTIC_CHAT_SHARED_READ_TOOL_REGISTRY_V1)[TName]>[1];
		result: Awaited<ReturnType<(typeof AGENTIC_CHAT_SHARED_READ_TOOL_REGISTRY_V1)[TName]>>;
	};
};

export const AGENTIC_CHAT_SHARED_READ_TOOL_NAMES_V1 = Object.freeze(
	Object.keys(AGENTIC_CHAT_SHARED_READ_TOOL_REGISTRY_V1) as AgenticChatSharedReadToolNameV1[]
);

const AGENTIC_CHAT_SHARED_READ_TOOL_NAME_SET_V1 = new Set<string>(
	AGENTIC_CHAT_SHARED_READ_TOOL_NAMES_V1
);

export function isAgenticChatSharedReadToolNameV1(
	value: unknown
): value is AgenticChatSharedReadToolNameV1 {
	return typeof value === 'string' && AGENTIC_CHAT_SHARED_READ_TOOL_NAME_SET_V1.has(value);
}

export function executeAgenticChatSharedReadToolV1<
	TName extends AgenticChatSharedReadToolNameV1
>(input: {
	toolName: TName;
	context: AgenticChatSharedReadContextV1;
	arguments: AgenticChatSharedReadToolMapV1[TName]['arguments'];
}): Promise<AgenticChatSharedReadToolMapV1[TName]['result']>;
export function executeAgenticChatSharedReadToolV1(input: {
	toolName: AgenticChatSharedReadToolNameV1;
	context: AgenticChatSharedReadContextV1;
	arguments: JsonObject;
}): Promise<Record<string, unknown>>;
export async function executeAgenticChatSharedReadToolV1(input: {
	toolName: AgenticChatSharedReadToolNameV1;
	context: AgenticChatSharedReadContextV1;
	arguments: JsonObject;
}): Promise<Record<string, unknown>> {
	const runner: SharedReadToolRunnerV1 =
		AGENTIC_CHAT_SHARED_READ_TOOL_REGISTRY_V1[input.toolName];
	// The provider validates tool arguments against the admitted JSON schema;
	// individual implementations retain their domain checks for direct callers.
	const result = await runner(input.context, input.arguments as never);
	// Every read renders its scheduling instants in the user's civil timezone, so
	// a stored `2026-09-23T03:59:59+00:00` reaches the model as the September 22
	// the user actually typed. No timezone on the context = unchanged payload.
	return projectReadResultInstantsToTimezone(result, input.context.timezone);
}
