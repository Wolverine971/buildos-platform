// packages/agentic-chat-runtime/src/loop/reach-tools.ts
//
// Names and fixed texts for the two reach reads (open_item, list_items), kept free of imports
// so the executors (tools/reach-reads.ts), the argument checks (tool-validation.ts) and the
// result trimming (tool-payload-compaction.ts) all read one copy.

export const OPEN_ITEM_TOOL_NAME = 'open_item';
export const LIST_ITEMS_TOOL_NAME = 'list_items';

/** The literal `under` value that means every project the person can read. */
export const REACH_EVERYTHING = 'everything';

export const OPEN_ITEM_ID_ERROR =
	'open_item needs the id of one item: a UUID copied from the context or from a tool result. Names and made-up ids do not work.';
export const LIST_ITEMS_UNDER_ERROR =
	'list_items "under" must be the id (a UUID from the context or from a tool result) of a project, sub-project, goal, plan, milestone or folder, or the word "everything".';

/**
 * Which existing read answers for each kind open_item can find. The executor hands the read to
 * that tool's implementation, and the trimming applies that tool's rules to the result, so an
 * item opened by id is cut and capped exactly like the per-kind read. A kind missing here
 * (requirement, daily brief) has no detail read: only its title and where it sits come back.
 */
export const OPEN_ITEM_DETAIL_TOOL_BY_KIND: Readonly<Record<string, string>> = Object.freeze({
	task: 'get_onto_task_details',
	goal: 'get_onto_goal_details',
	plan: 'get_onto_plan_details',
	milestone: 'get_onto_milestone_details',
	risk: 'get_onto_risk_details',
	document: 'get_onto_document_details',
	// The project read that answers "what is inside": parent, sub-projects, a count of every
	// kind and the first rows of each. The overview read is a status briefing instead.
	project: 'get_onto_project_details',
	event: 'get_calendar_event_details',
	knowledge_entry: 'get_knowledge_entity'
});
