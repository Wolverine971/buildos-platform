// packages/agentic-chat-runtime/src/context/context-models.ts
import type { Database, ProjectFamilyV1 } from '@buildos/shared-types';
import type { DocStructure, DocTreeNode } from '@buildos/shared-agent-ops/ontology/onto-api';
import type { ProjectStewardPacket } from './steward-packet';

export type DocMetaSummary = {
	title?: string | null;
	description?: string | null;
};

export type DocStructureNodeSummary = {
	id: string;
	type?: DocTreeNode['type'];
	order: number;
	title?: string | null;
	description?: string | null;
	children?: DocStructureNodeSummary[];
};

export type DocStructureSummary = {
	version: number;
	root: DocStructureNodeSummary[];
};

export type LightProject = {
	id: string;
	name: string;
	state_key: Database['public']['Tables']['onto_projects']['Row']['state_key'];
	description: string | null;
	start_at: string | null;
	end_at: string | null;
	next_step_short: string | null;
	updated_at: string;
	doc_structure?: DocStructureSummary | null;
};

export type LightGoal = {
	id: string;
	name: string;
	description: string | null;
	state_key: string | null;
	target_date: string | null;
	completed_at: string | null;
	updated_at: string | null;
};

export type LightMilestone = {
	id: string;
	title: string;
	description: string | null;
	state_key: string | null;
	due_at: string | null;
	completed_at: string | null;
	updated_at: string | null;
};

export type LightPlan = {
	id: string;
	name: string;
	description: string | null;
	state_key: string | null;
	task_count: number | null;
	completed_task_count: number | null;
	updated_at: string | null;
};

export type LightTask = {
	id: string;
	title: string;
	description: string | null;
	state_key: string | null;
	priority: number | null;
	start_at: string | null;
	due_at: string | null;
	completed_at: string | null;
	updated_at: string | null;
};

export type LightDocument = {
	id: string;
	title: string;
	state_key: string | null;
	created_at: string | null;
	updated_at: string | null;
	in_doc_structure: boolean;
	is_unlinked: boolean;
};

export type ProjectStartHereDocument = {
	id: string;
	title: string;
	content: string;
	content_truncated: boolean;
	updated_at: string | null;
};

export type LightEvent = {
	id: string;
	title: string;
	description: string | null;
	state_key: string;
	start_at: string;
	end_at: string | null;
	all_day: boolean;
	location: string | null;
	updated_at: string;
};

export type FastChatEventWindow = {
	timezone: 'UTC';
	now_at: string;
	start_at: string;
	end_at: string;
	past_days: number;
	future_days: number;
};

export type FastChatWorkSignal = {
	kind: 'task' | 'milestone' | 'goal' | 'event' | 'project';
	id: string;
	project_id: string;
	project_name: string | null;
	title: string;
	state_key: string | null;
	date_kind: 'due_at' | 'target_date' | 'start_at' | 'end_at';
	date: string;
	bucket: 'overdue' | 'due_soon' | 'upcoming';
	days_delta: number;
	priority?: number | null;
	updated_at?: string | null;
};

export type FastChatRecentChange = {
	kind: string;
	id: string;
	project_id: string;
	project_name: string | null;
	title: string | null;
	action: 'created' | 'updated' | string;
	changed_at: string;
};

export type FastChatProjectSignalSummary = {
	project_id: string;
	project_name: string;
	state_key: string | null;
	next_step_short: string | null;
	updated_at: string | null;
	counts: {
		overdue: number;
		due_soon: number;
		upcoming: number;
		recent_changes: number;
	};
};

export type FastChatProjectIntelligence = {
	generated_at: string;
	scope: 'global' | 'project';
	project_id: string | null;
	project_name: string | null;
	timezone: 'UTC';
	windows: {
		due_soon_days: number;
		upcoming_days: number;
		recent_changes_days: number;
		recent_changes_max_lookback_days: number;
	};
	counts: {
		accessible_projects?: number;
		projects_returned?: number;
		overdue_total: number;
		due_soon_total: number;
		upcoming_total: number;
		recent_change_total: number;
	};
	overdue_or_due_soon: FastChatWorkSignal[];
	upcoming_work: FastChatWorkSignal[];
	recent_changes: FastChatRecentChange[];
	project_summaries: FastChatProjectSignalSummary[];
	limits: {
		overdue_or_due_soon: number;
		upcoming_work: number;
		recent_changes: number;
		project_summaries: number;
	};
	maybe_more: {
		overdue_or_due_soon: boolean;
		upcoming_work: boolean;
		recent_changes: boolean;
		project_summaries: boolean;
	};
	source: 'load_fastchat_context' | 'fallback';
};

export type EntityScopeMeta = {
	returned: number;
	total_matching: number;
	limit: number | null;
	is_complete: boolean;
	selection_strategy: string;
	filters?: Record<string, unknown>;
};

export type DocumentScopeMeta = EntityScopeMeta & {
	unlinked_total: number;
	linked_total: number;
};

export type ProjectContextMeta = {
	generated_at: string;
	source: 'rpc' | 'fallback';
	cache_age_seconds?: number;
	entity_scopes: {
		goals: EntityScopeMeta;
		milestones: EntityScopeMeta;
		plans: EntityScopeMeta;
		tasks: EntityScopeMeta;
		events: EntityScopeMeta;
		documents: DocumentScopeMeta;
	};
};

export type LightProjectMember = {
	id: string;
	actor_id: string;
	actor_name: string | null;
	actor_email: string | null;
	role_key: string;
	access: string;
	role_name: string | null;
	role_description: string | null;
	created_at: string | null;
};

/**
 * Per-project open-task counts for the global preload (turn-executor audit
 * 2026-09-02, Finding 13 / F-02; widened to every accessible project by
 * AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F115). One TypeScript query over open
 * tasks only; the RPC is untouched.
 */
export type ProjectTaskRollup = {
	open: number;
	overdue: number;
	in_progress: number;
	blocked: number;
	/** True when the rollup query hit its row cap, so counts are a floor. */
	truncated: boolean;
};

export type GlobalContextProjectBundle = {
	project: LightProject;
	goals: LightGoal[];
	milestones: LightMilestone[];
	plans: LightPlan[];
	task_rollup?: ProjectTaskRollup | null;
};

/**
 * One line's worth of every accessible project (F115): "which projects do I
 * have?" and "what is overdue where?" answer from the seed instead of a
 * truncated get_workspace_overview round.
 */
export type GlobalProjectIndexEntry = {
	id: string;
	name: string;
	state_key: LightProject['state_key'];
	next_step_short: string | null;
	updated_at: string;
	task_rollup?: ProjectTaskRollup | null;
	/**
	 * The project this one sits under (tasker 122). Set only when the parent is
	 * itself in the index, i.e. the viewer can open it; hubs are derived from
	 * the children that point at them.
	 */
	parent_project_id?: string | null;
	/**
	 * 'workspace' marks the user's Workspace (onto_projects.kind): their loose
	 * notes, docs and tasks, not a project. Absent means an ordinary project.
	 */
	kind?: 'workspace';
};

export type LinkedEdge = {
	src_kind: string;
	src_id: string;
	dst_kind: string;
	dst_id: string;
	rel: string;
};

/** One recent chat, as a topic line for Workspace chat's opening view (tasker/146). */
export type GlobalRecentConversation = {
	session_id: string;
	context_type: string;
	/** The project id for a project chat; rendered as its name from the index. */
	entity_id: string | null;
	last_at: string;
	/** A real title (placeholders like "New Chat" are dropped). */
	title: string | null;
	/** The summary's first sentence, else the user's own opening message. */
	topic: string | null;
	topic_source: 'summary' | 'first_message' | null;
};

/** The Workspace's newest loose items and open suggestions (tasker/146). */
export type GlobalWorkspaceShelf = {
	/** Loose docs plus open loose tasks. */
	loose_total: number;
	items: Array<{
		entity: 'document' | 'task';
		kind: 'note' | 'doc' | 'task';
		id: string;
		title: string;
		created_at: string;
		due_at?: string | null;
	}>;
	open_suggestions: Array<{
		id: string;
		kind: 'file' | 'graduate' | 'fold';
		proposed_name: string | null;
		target_project_id: string | null;
		item_count: number;
		reason: string | null;
	}>;
};

/** Workspace chat's opening view beyond projects and pressing work (tasker/146). */
export type GlobalLayOfTheLand = {
	recent_conversations: GlobalRecentConversation[];
	workspace_shelf: GlobalWorkspaceShelf | null;
};

/** One step of a path, or one named record: its kind, id and title. */
export type FramePlace = { kind: string; id: string; title: string };

/** A record next to the opened item. `date` is its due date (a goal's target date). */
export type FrameItem = FramePlace & { state_key?: string | null; date?: string | null };

/** A capped list: `total` counts every match, `items` holds the ones kept. */
export type FrameList = { items: FrameItem[]; total: number };

/**
 * "You Are Here": where the item a chat was opened on sits, what is next to it, and, in a
 * shared project, which open tasks belong to the signed-in person. Facts about that one item
 * and that one person only: no project tree. Every part is optional and the whole frame is
 * absent when there is nothing to say (a plain chat on a solo project).
 */
export type YouAreHereFrame = {
	/** Parents of the opened item, outermost first, not including the item itself. */
	path?: FramePlace[];
	/** A focused task. */
	task?: {
		/** Names of the people it is assigned to. Empty means nobody; absent means not loaded. */
		assignees?: string[];
		/** Tasks that come before it (it waits on them). */
		waits_on?: FrameList;
		/** Tasks that come after it (they wait on it). */
		comes_before?: FrameList;
		/** Other tasks under its nearest plan, milestone or goal, open ones first. */
		beside?: FrameList & { container: FramePlace };
	};
	/** A focused goal, plan or milestone: what sits directly under it. */
	inside?: FrameList;
	/** A focused document: the tasks linked to it, each with its own path. */
	linked_tasks?: { items: Array<FrameItem & { path: FramePlace[] }>; total: number };
	/** A calendar chat opened from an event: the task that event belongs to. */
	owner_task?: FrameItem & { assignees?: string[] };
	/** Shared project only: the signed-in person's open tasks in this project. */
	assigned_to_viewer?: FrameList;
};

export type GlobalContextData = {
	projects: GlobalContextProjectBundle[];
	project_index: GlobalProjectIndexEntry[];
	/**
	 * The user's Workspace project id (kind 'workspace'), created on first load
	 * when missing, so a save that fits no project always has a home. Null only
	 * when the ensure call failed. Never a bundle and never in the counts below.
	 */
	workspace_project_id?: string | null;
	/** Recent conversations and the Workspace shelf; absent on older snapshots. */
	lay_of_the_land?: GlobalLayOfTheLand;
	/** Projects in the index that someone else owns, with this person's role. */
	shared_projects?: ViewerProjectRef[];
	/** Calendar chats only: the next two weeks of BuildOS events. */
	calendar_view?: CalendarViewContext | null;
	/** Calendar chats opened from an event that belongs to a task: where that event sits. */
	frame?: YouAreHereFrame;
	project_intelligence?: FastChatProjectIntelligence;
	context_meta?: {
		generated_at: string;
		source: 'rpc' | 'fallback';
		cache_age_seconds?: number;
		/** Accessible projects, not counting the Workspace. */
		project_count: number;
		/**
		 * Accessible projects whose state is not `paused` — the same predicate
		 * get_workspace_overview applies, so the prompt can label both numbers.
		 * Not counting the Workspace.
		 */
		active_project_count: number;
		projects_returned: number;
		project_limit: number | null;
		includes_doc_structure: boolean;
		entity_limits_per_project: {
			goals: number | null;
			milestones: number | null;
			plans: number | null;
		};
	};
};

/**
 * One table document of the project (BuildOS Tables, 2026-10-04), from
 * `props.table`. Rendered as a Knowledge Map line
 * `- Title · table · N rows · Col, Col… [id: …]`.
 */
export type ProjectTableContext = {
	id: string;
	title: string;
	description: string | null;
	type_key: string;
	updated_at: string | null;
	row_count: number;
	column_count: number;
	/** Visible column names, first 12. */
	columns: string[];
};

/**
 * Who the chat is working for in this project: their member row, so the prompt can
 * say "you are an editor here" and mark them on the Members line. Absent when the
 * lookup failed (the prompt then says nothing about the role).
 */
export type ProjectViewerScope = {
	actor_id: string;
	role_key: string | null;
	access: string | null;
	is_owner: boolean;
};

/** One of the person's other projects: name and id only, nothing else is loaded. */
export type ViewerProjectRef = {
	id: string;
	name: string;
	state_key: string | null;
	/** True when someone else owns it. */
	shared_with_me: boolean;
	my_role: string | null;
	my_access: string | null;
};

/** The person's other projects beside the one a project chat is in. */
export type OtherProjectsScope = {
	total: number;
	items: ViewerProjectRef[];
};

/** One BuildOS calendar event in a calendar chat's opening view. */
export type CalendarViewEvent = {
	id: string;
	title: string;
	start_at: string;
	end_at: string | null;
	all_day: boolean;
	project_id: string | null;
	state_key: string | null;
	location?: string | null;
};

/**
 * A calendar chat's opening view: BuildOS's own events for the next two weeks
 * across every project the person can open, and the event the chat was opened
 * from when there is one. Google-only events are not here; the calendar tools
 * read those.
 */
export type CalendarViewContext = {
	window_start: string;
	window_end: string;
	events: CalendarViewEvent[];
	/** True when more events exist in the window than were loaded. */
	truncated: boolean;
	opened_event?: (CalendarViewEvent & { description?: string | null }) | null;
};

export type ProjectContextData = {
	project: LightProject;
	doc_structure: DocStructureSummary | null;
	start_here: ProjectStartHereDocument | null;
	goals: LightGoal[];
	milestones: LightMilestone[];
	plans: LightPlan[];
	tasks: LightTask[];
	documents: LightDocument[];
	events: LightEvent[];
	events_window: FastChatEventWindow;
	members: LightProjectMember[];
	project_intelligence?: FastChatProjectIntelligence;
	context_meta: ProjectContextMeta;
	/** Present only when the user has an active, approved steward for this project. */
	steward?: ProjectStewardPacket | null;
	/**
	 * Project hierarchy (phase 1): the parent, its shared-docs shelf, and the sub-projects, all
	 * filtered to what the user can open. Present only when the project has a parent or children.
	 */
	project_family?: ProjectFamilyV1 | null;
	/** Table documents in the project; present only when it has at least one. */
	project_tables?: ProjectTableContext[];
	/**
	 * The user's Workspace project id (kind 'workspace'), when the loader was
	 * asked for it and the chat is not on the Workspace itself.
	 */
	workspace_project_id?: string | null;
	/** Who the chat is working for here (role and access). */
	viewer?: ProjectViewerScope | null;
	/** The person's other projects, names and ids only. */
	other_projects?: OtherProjectsScope | null;
	/** Where the opened item sits and whose tasks are whose. Absent when there is nothing to say. */
	frame?: YouAreHereFrame;
};

export type EntityContextData = ProjectContextData & {
	focus_entity_type: string;
	focus_entity_id: string;
	focus_entity_full: Record<string, unknown>;
	linked_entities: Record<string, Array<Record<string, unknown>>>;
	linked_edges?: LinkedEdge[];
};

export type DailyBriefMentionedEntity = {
	id?: string;
	entity_kind: string;
	entity_id: string;
	project_id?: string | null;
	project_name?: string | null;
	role?: string | null;
	source: 'ontology_brief_entities' | 'markdown_link_fallback';
};

export type DailyBriefProjectBrief = {
	id: string;
	project_id: string;
	project_name: string | null;
	brief_content: string;
	metadata?: Record<string, unknown> | null;
	created_at?: string;
};

export type DailyBriefContextData = {
	brief_id: string;
	brief_date: string;
	executive_summary: string;
	priority_actions: string[];
	generation_status: string;
	llm_analysis?: string | null;
	metadata?: Record<string, unknown> | null;
	project_briefs: DailyBriefProjectBrief[];
	recent_changes?: Array<Record<string, unknown>>;
	calendar_events?: {
		today: Array<Record<string, unknown>>;
		upcoming: Array<Record<string, unknown>>;
	};
	mentioned_entities: DailyBriefMentionedEntity[];
	mentioned_entity_counts: Record<string, number>;
};

export function collectDocStructureIds(
	structure: DocStructure | null | undefined,
	maxDepth?: number
): string[] {
	if (!structure) return [];
	const root = structure.root ?? [];
	const ids: string[] = [];

	const walk = (nodes: DocTreeNode[], depth: number): void => {
		if (typeof maxDepth === 'number' && depth >= maxDepth) return;
		for (const node of nodes) {
			ids.push(node.id);
			if (node.children) walk(node.children, depth + 1);
		}
	};

	walk(root, 0);
	return ids;
}

export function buildDocStructureSummary(
	structure: DocStructure | null | undefined,
	docMetaById: Record<string, DocMetaSummary> = {},
	maxDepth?: number
): DocStructureSummary | null {
	if (!structure) return null;
	const root = structure.root ?? [];

	const walk = (nodes: DocTreeNode[], depth: number): DocStructureNodeSummary[] => {
		if (typeof maxDepth === 'number' && depth >= maxDepth) return [];
		return nodes.map((node) => {
			const meta = docMetaById[node.id];
			return {
				id: node.id,
				type: node.type,
				order: node.order,
				title: node.title ?? meta?.title ?? null,
				description: node.description ?? meta?.description ?? null,
				children: node.children ? walk(node.children, depth + 1) : undefined
			};
		});
	};

	return {
		version: structure.version ?? 1,
		root: walk(root, 0)
	};
}
