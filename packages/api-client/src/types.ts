// packages/api-client/src/types.ts
/**
 * Request and response shapes for the endpoints the client wraps.
 *
 * Every type names the route file it mirrors. Shapes are structural and minimal:
 * only fields the handler actually puts in `data`. Where a handler returns table
 * rows, the generated `Database` row types are used so a schema change shows up
 * here as a type error.
 */
import type {
	AgenticChatReconcileRpcResultV1,
	AgenticChatWorkerTurnDescriptorV1,
	CancelTurnResultV1,
	ChatImageAttachmentAsset,
	ChatImageAttachmentCreateResponse,
	ContextSelectionEventV1,
	ChatTurnStatusV1,
	Database,
	Json
} from '@buildos/shared-types';

type Tables = Database['public']['Tables'];

export type OntoProjectRow = Tables['onto_projects']['Row'];
export type OntoTaskRow = Tables['onto_tasks']['Row'];
export type OntoDocumentRow = Tables['onto_documents']['Row'];
export type OntoGoalRow = Tables['onto_goals']['Row'];
export type OntoPlanRow = Tables['onto_plans']['Row'];
export type OntoMilestoneRow = Tables['onto_milestones']['Row'];
export type OntoRiskRow = Tables['onto_risks']['Row'];
export type OntoEventRow = Tables['onto_events']['Row'];
export type OntoEventSyncRow = Tables['onto_event_sync']['Row'];
export type OntoRequirementRow = Tables['onto_requirements']['Row'];
export type OntoSourceRow = Tables['onto_sources']['Row'];
export type OntoMetricRow = Tables['onto_metrics']['Row'];
export type OntoAssetRow = Tables['onto_assets']['Row'];
export type VoiceNoteRow = Tables['voice_notes']['Row'];
export type OntologyDailyBriefRow = Tables['ontology_daily_briefs']['Row'];
export type ChatSessionRow = Tables['chat_sessions']['Row'];
export type PushSubscriptionRow = Tables['push_subscriptions']['Row'];

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

/**
 * GET /api/auth/user — apps/web/src/routes/api/auth/user/+server.ts
 * Fields come straight from the `users` row (`locals.user`); `is_beta_user` is
 * coerced to a boolean by the route.
 */
export type CurrentUser = {
	id: string;
	email: string;
	is_admin: boolean;
	is_beta_user: boolean;
};

/**
 * POST /api/auth/handoff — apps/web/src/routes/api/auth/handoff/+server.ts
 * The phone exchanges its bearer session for a one-time URL that signs the in-app
 * browser into the web session and lands on `next` in app mode. Bearer sessions
 * only: a cookie session gets 403. The code lives 60 seconds and is single use.
 */
export type HandoffRequest = {
	/** Same-origin path to land on after the cookie is set, e.g. `/profile`. */
	next?: string;
};

export type HandoffResponse = {
	url: string;
	expires_at: string;
	ttl_seconds: number;
};

// ---------------------------------------------------------------------------
// Today
// ---------------------------------------------------------------------------

/** Mirrors apps/web/src/lib/types/calendar-items.ts `CalendarItem`. */
export type CalendarItemType = 'event' | 'task';
export type CalendarItemKind = 'event' | 'range' | 'start' | 'due';

export type CalendarItem = {
	calendar_item_id: string;
	item_type: CalendarItemType;
	item_kind: CalendarItemKind;
	source_table: string;
	title: string | null;
	start_at: string;
	end_at: string | null;
	all_day: boolean | null;
	timezone: string | null;
	project_id: string | null;
	owner_entity_type: string | null;
	owner_entity_id: string | null;
	task_id: string | null;
	event_id: string | null;
	state_key: string | null;
	type_key: string | null;
	props: Record<string, unknown> | null;
	calendar_source_id?: string | null;
	calendar_source_ids?: string[];
	calendar_source_label?: string | null;
	calendar_connection_label?: string | null;
	calendar_source_color?: string | null;
	created_at: string;
	updated_at: string;
};

/** Mirrors apps/web/src/lib/types/today.ts (served by apps/web/src/lib/server/today-feed.service.ts). */
/**
 * Why a task is on Today. `due_soon` = due yesterday through the next 7 days (not today);
 * `new` = added in the last 3 days with no date this week.
 */
export type TodayTaskBucket = 'due_today' | 'starts_today' | 'due_soon' | 'new' | 'in_progress';
export type TodayFeedDegradedSection = 'events' | 'tasks' | 'overdue';

export type TodayTask = {
	id: string;
	project_id: string;
	project_name: string;
	title: string;
	description: string | null;
	state_key: string;
	due_at: string | null;
	start_at: string | null;
	priority: number | null;
	updated_at: string;
	bucket: TodayTaskBucket;
	/** When the task was added. */
	created_at?: string | null;
	/** True when the person added it themselves (by hand or through chat), not an agent. */
	created_by_you?: boolean;
	/** Calendar days from today to the due date (−1 = yesterday), when it has one. */
	due_in_days?: number | null;
};

export type TodayProject = {
	id: string;
	name: string;
	/** 'workspace' for the person's loose items (shown as "Workspace", never as a project). */
	kind?: 'project' | 'workspace';
	state_key: string;
	next_step_short: string | null;
	next_step_long: string | null;
	/** False for view-only shares. */
	can_write: boolean;
};

export type TodayFeed = {
	/** YYYY-MM-DD in the user's timezone */
	date: string;
	timezone: string;
	dayStart: string;
	dayEnd: string;
	events: CalendarItem[];
	tasks: TodayTask[];
	overdueCount: number;
	/** Queries that failed while the rest of the feed remained usable. */
	degradedSections: TodayFeedDegradedSection[];
	/** Names for every project the user can see, keyed by project id */
	projectNames: Record<string, string>;
	projects: TodayProject[];
};

/** GET /api/today — apps/web/src/routes/api/today/+server.ts */
export type TodayParams = {
	/** IANA timezone; defaults to the account's saved timezone. */
	timezone?: string;
};

/** One open ask on Today: who is waiting on whom, written by the morning brief job. */
export type TodayWaitingItem = {
	id: string;
	/** on_you: someone is waiting on the person. on_them: the person is waiting on someone. */
	direction: 'on_you' | 'on_them';
	who: string;
	who_kind: 'person' | 'agent' | 'organization';
	what: string;
	project_id: string | null;
	project_name: string | null;
	task_id: string | null;
	/** YYYY-MM-DD the ask started, when known. */
	since: string | null;
};

/** A task the daily brief has put in "Start here" every morning for days. */
export type TodayRepeatedSuggestion = {
	task_id: string;
	project_id: string;
	project_name: string;
	title: string;
	/** Consecutive briefs that suggested it, ending with the latest one. */
	days: number;
	due_at: string | null;
};

/** Loaded beside the feed (apps/web/src/lib/server/today-attention.service.ts). */
export type TodayAttention = {
	waiting: TodayWaitingItem[];
	repeated: TodayRepeatedSuggestion[];
};

export type TodayResponse = {
	feed: TodayFeed;
	/** Absent from servers older than 2026-11-05. */
	attention?: TodayAttention;
};

/** PATCH /api/today/waiting/[id] */
export type TodayWaitingStatus = 'open' | 'resolved' | 'dismissed';
export type TodayWaitingStatusResponse = { item: { id: string; status: TodayWaitingStatus } };

/** POST /api/today/suggestions/keep — Today stops listing it until `kept_until`. */
export type TodayKeepResponse = { task_id: string; kept_until: string };

export type WhatChangedActorKind = 'you' | 'member' | 'external_agent' | 'agent' | 'system';

/** One collapsed receipt: the latest change to an entity within the window. */
export type WhatChangedEntry = {
	id: string;
	project_id: string;
	project_name: string;
	entity_type: string;
	entity_id: string;
	entity_name: string;
	action: 'created' | 'updated' | 'deleted';
	change_source: string | null;
	actor_kind: WhatChangedActorKind;
	/** "You", "Agent chat", an external caller's name, a member's name. */
	actor_label: string;
	occurrences: number;
	latest_at: string;
};

/** GET /api/today/changes?since= — apps/web/src/lib/server/what-changed.service.ts */
export type WhatChangedResponse = {
	feed: {
		since: string;
		entries: WhatChangedEntry[];
		totalLogCount: number;
		truncated: boolean;
	};
};

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

export type ProjectKind = 'project' | 'workspace';
export type ProjectAccessLevel = 'read' | 'write' | 'admin';

/**
 * GET /api/onto/projects — apps/web/src/routes/api/onto/projects/+server.ts
 * Mirrors `OntologyProjectSelectorSummary` in
 * packages/shared-agent-ops/src/ontology/ontology-projects.service.ts.
 * The `include=hierarchy` fields are present only when requested.
 */
export type ProjectSummary = {
	id: string;
	name: string;
	description: string | null;
	type_key: string;
	state_key: OntoProjectRow['state_key'];
	facet_context: string | null;
	facet_scale: string | null;
	facet_stage: string | null;
	created_at: string;
	updated_at: string;
	task_count: number;
	kind: ProjectKind;
	parent_project_id?: string | null;
	parent_project_name?: string | null;
	has_children?: boolean;
	access_level?: ProjectAccessLevel | null;
};

export type ProjectListParams = {
	search?: string;
	/** 1–100, server default 24. */
	limit?: number;
	/** Adds parent/children/access facts; the Workspace is excluded. */
	include?: 'hierarchy';
};

export type ProjectListResponse = {
	projects: ProjectSummary[];
};

/** Mirrors apps/web/src/lib/server/task-assignment.service.ts `TaskAssignee`. */
export type TaskAssignee = {
	actor_id: string;
	user_id: string | null;
	name: string | null;
	email: string | null;
	assigned_at: string;
};

/** A task row as the project and task routes return it, with assignees attached. */
export type TaskWithAssignees = OntoTaskRow & {
	assignees: TaskAssignee[];
};

/** Project-scoped task lists also carry who last changed each task. */
export type ProjectTask = TaskWithAssignees & {
	last_changed_by_actor_id: string | null;
};

/** Mirrors apps/web/src/lib/types/project-full-data.ts. */
export type ProjectTaskBucket =
	| 'backlog'
	| 'in_progress'
	| 'scheduled'
	| 'overdue'
	| 'blocked'
	| 'done';

export type ProjectTaskBucketCoverage = {
	returned: number;
	total: number;
	complete: boolean;
};

export type ProjectTasksCoverage = {
	scope: 'all' | 'initial-board';
	as_of: string;
	complete: boolean;
	returned: number;
	total: number;
	limit_per_bucket?: number;
	buckets: Record<ProjectTaskBucket, ProjectTaskBucketCoverage>;
};

export type ProjectEventsCoverage = {
	scope: 'all' | 'initial-window';
	complete: boolean;
	returned: number;
	recent_since?: string;
	recent_limit?: number;
	upcoming_limit?: number;
	recent_has_more?: boolean;
	upcoming_has_more?: boolean;
};

/** Mirrors apps/web/src/lib/server/milestone-decorators.ts `DecoratedMilestone` (RPC drops `created_at`). */
export type ProjectMilestone = Omit<OntoMilestoneRow, 'created_at'> & {
	goal_id: string | null;
	effective_state_key: OntoMilestoneRow['state_key'];
	is_missed: boolean;
};

export type ProjectFullProfile = 'classic' | 'v2-initial';

export type ProjectFullParams = {
	/**
	 * `v2-initial` returns the lean first-render payload (no requirements, images,
	 * sources, metrics or public-page counts; task descriptions are truncated to a
	 * preview). Default is the classic full contract.
	 */
	profile?: ProjectFullProfile;
};

/**
 * Calendar sync rows joined onto a project event. Mirrors the column list in
 * packages/shared-agent-ops/src/calendar/onto-event-read.service.ts
 * (`ONTO_EVENT_WITH_SYNC_SELECT`), scoped to the signed-in user.
 */
export type ProjectEventSync = Pick<
	OntoEventSyncRow,
	| 'id'
	| 'project_calendar_id'
	| 'calendar_source_id'
	| 'user_id'
	| 'provider'
	| 'external_event_id'
	| 'external_calendar_id'
	| 'sync_status'
	| 'sync_error'
	| 'last_synced_at'
>;

export type ProjectEvent = OntoEventRow & {
	onto_event_sync?: ProjectEventSync[];
};

/**
 * GET /api/onto/projects/[id]/full — apps/web/src/routes/api/onto/projects/[id]/full/+server.ts
 * Collections come from the `get_project_full` RPC as whole rows
 * (supabase/migrations/20260904000000_start_here_document_selection_marker.sql);
 * goals, plans, milestones and risks drop `created_at` there.
 */
export type ProjectFullResponse = {
	/** Project row with internal `props` keys removed (sanitizeProjectForClient). */
	project: OntoProjectRow;
	current_actor_id: string | null;
	goals: Array<Omit<OntoGoalRow, 'created_at'>>;
	plans: Array<Omit<OntoPlanRow, 'created_at'>>;
	tasks: ProjectTask[];
	tasks_coverage: ProjectTasksCoverage;
	pulse_tasks: ProjectTask[];
	documents: OntoDocumentRow[];
	milestones: ProjectMilestone[];
	risks: Array<Omit<OntoRiskRow, 'created_at'>>;
	context_document: OntoDocumentRow | null;
	events: ProjectEvent[];
	events_coverage: ProjectEventsCoverage;
	/**
	 * Classic profile only. Typed from the tables the RPC read them from
	 * (`images` are `onto_assets`); the current RPC no longer emits these keys, so
	 * the handler sends `[]` until it does again.
	 */
	requirements?: OntoRequirementRow[];
	images?: OntoAssetRow[];
	sources?: OntoSourceRow[];
	metrics?: OntoMetricRow[];
	public_page_counts?: { total: number; live: number } | null;
};

/** GET /api/onto/projects/[id]/tasks — apps/web/src/routes/api/onto/projects/[id]/tasks/+server.ts */
export type ProjectTasksParams = {
	bucket: ProjectTaskBucket;
	/** 1–100, server default 20. */
	limit?: number;
	offset?: number;
	/** ISO timestamp the bucket filters are evaluated against; keeps pages stable. */
	asOf?: string;
};

export type ProjectTasksResponse = {
	bucket: ProjectTaskBucket;
	tasks: ProjectTask[];
	total: number;
	hasMore: boolean;
	offset: number;
	nextOffset: number | null;
};

/**
 * A tile's color: what actually happened lately, not the status field.
 * moving = finished a task in 14 days; shaping = worked on in 14 days, nothing finished;
 * quiet = no change for 14+ days; parked = paused/done, or no change for 60+ days.
 * Mirrors apps/web/src/lib/components/projects/desktop/desktop-signals.ts `Pulse`.
 */
export type ProjectPulse = 'moving' | 'shaping' | 'quiet' | 'parked';

/** Open tasks by bucket, for the T bar's segments. */
export type TaskMix = { overdue: number; in_progress: number; scheduled: number; backlog: number };

/** One project as a desktop tile. Mirrors apps/web/src/lib/server/projects/desktop-response.ts. */
export type DesktopProject = {
	id: string;
	name: string;
	/** `workspace` is the viewer's loose-items holder; never draw it as a tile. */
	kind: ProjectKind;
	state_key: string;
	updated_at: string;
	/** Last recorded change (app, chat or agents) within 60 days; null when none. */
	last_touch_at: string | null;
	next_step_short: string | null;
	/** Up to two emojis; null shows the monogram. */
	emoji: string[] | null;
	/** Set only when the parent is also in this viewer's list. */
	parent_project_id: string | null;
	/** null when there is no history to judge. */
	pulse: ProjectPulse | null;
	/** Why the pulse is what it is, e.g. "Finished 2 tasks in the last 14 days"; '' with no pulse. */
	pulse_reason: string;
	/** Bar lengths 0–1, ranked against the viewer's other projects (0 = nothing). */
	bars: { docs: number; tasks: number };
	mix: TaskMix;
	open_tasks: number;
	document_count: number;
	task_count: number;
};

/** A loose note, doc or task in the Workspace. `note` and `doc` open as documents. */
export type LooseItemSummary = {
	id: string;
	kind: 'note' | 'doc' | 'task';
	title: string;
	excerpt: string | null;
	updated_at: string;
};

/**
 * GET /api/projects/desktop — apps/web/src/routes/api/projects/desktop/+server.ts
 * Every project as a tile (most recently active first; the Workspace row included with
 * kind `workspace`) and the Workspace's loose items (newest first). `workspace` is null
 * when it could not be loaded.
 */
export type DesktopResponse = {
	projects: DesktopProject[];
	workspace: {
		id: string;
		items: LooseItemSummary[];
		totals: { notes: number; docs: number; tasks: number };
	} | null;
};

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

/** Mirrors packages/shared-agent-ops/src/ontology/edge-direction.ts `EntityKind`. */
export type EntityKind =
	| 'project'
	| 'plan'
	| 'task'
	| 'goal'
	| 'milestone'
	| 'document'
	| 'risk'
	| 'requirement'
	| 'metric'
	| 'source'
	| 'event';

/**
 * Mirrors `RelationshipToken` in packages/shared-agent-ops/src/ontology/edge-direction.ts:
 * current relationship names plus the deprecated spellings the server still accepts.
 */
export type RelationshipToken =
	| 'contains'
	| 'has_plan'
	| 'has_task'
	| 'has_goal'
	| 'has_document'
	| 'has_risk'
	| 'has_milestone'
	| 'has_metric'
	| 'has_requirement'
	| 'has_source'
	| 'has_context_document'
	| 'has_part'
	| 'has_event'
	| 'supports_goal'
	| 'achieved_by'
	| 'targets_milestone'
	| 'depends_on'
	| 'requires'
	| 'blocks'
	| 'references'
	| 'referenced_by'
	| 'relates_to'
	| 'belongs_to_plan'
	| 'part_of'
	| 'blocked_by'
	| 'mitigated_by'
	| 'supports'
	| 'builds_on';

/** Mirrors packages/shared-agent-ops/src/ontology/containment-organizer.ts `ParentRef`. */
export type ParentRef = {
	kind: EntityKind;
	id: string;
	is_primary?: boolean;
};

/** Mirrors packages/shared-agent-ops/src/ontology/relationship-resolver.ts `ConnectionRef`. */
export type ConnectionRef = {
	kind: EntityKind;
	id: string;
	intent?: 'containment' | 'semantic';
	rel?: RelationshipToken;
};

/** Mirrors apps/web/src/routes/api/onto/shared/input-normalization.ts. */
export type CalendarSyncMode = 'auto' | 'none';

export type TaskCalendarEventReceipt = {
	id: string;
	title: string;
	start_at: string;
	end_at: string;
};

export type TaskCalendarSyncReceipt = {
	calendar_sync: 'synced' | 'skipped' | 'unchanged' | 'failed';
	calendar_events?: TaskCalendarEventReceipt[];
	removed_calendar_event_count?: number;
};

/** Mirrors packages/agentic-chat-runtime/src/tools/ontology-task-detail.ts. */
export type TaskLinkedEntity = {
	id: string;
	name?: string;
	title?: string;
	type_key?: string;
	state_key?: string;
	due_at?: string;
	edge_rel: string;
	edge_direction: 'outgoing' | 'incoming';
};

export type TaskLinkedEntities = {
	plans: TaskLinkedEntity[];
	goals: TaskLinkedEntity[];
	milestones: TaskLinkedEntity[];
	documents: TaskLinkedEntity[];
	dependentTasks: TaskLinkedEntity[];
};

/** Mirrors packages/shared-agent-ops/src/task-entities/task-entities.ts. */
export type TaskEntityKind =
	| 'person'
	| 'org'
	| 'place'
	| 'time'
	| 'phone'
	| 'email'
	| 'link'
	| 'meeting_link'
	| 'reference';

export type TaskEntityRole =
	| 'primary'
	| 'secondary'
	| 'avoid'
	| 'hours'
	| 'log'
	| 'follow_up'
	| 'meeting'
	| 'deadline'
	| 'owner_self';

export type TaskEntityStatus = 'suggested' | 'confirmed' | 'dismissed';

/**
 * People, places, times, numbers and links read from a task's text. Mirrors
 * `summarizeTaskEntitiesForAgent` in
 * packages/shared-agent-ops/src/task-entities/task-entities.ts (dismissed and
 * log-role entities are already filtered out).
 */
export type TaskEntitySummary = {
	kind: TaskEntityKind;
	value: string;
	display: string;
	role: TaskEntityRole;
	about: string | null;
	status: TaskEntityStatus;
	in_text: boolean;
	key?: true;
};

/** GET /api/onto/tasks/[id] — apps/web/src/routes/api/onto/tasks/[id]/+server.ts */
export type TaskDetailResponse = {
	task: TaskWithAssignees;
	linkedEntities: TaskLinkedEntities;
	entities: TaskEntitySummary[];
};

/** Fields shared by task create and update bodies. */
export type TaskWriteFields = {
	title?: string;
	description?: string | null;
	/** 1 (highest) to 5; create defaults to 3. */
	priority?: number | null;
	state_key?: string | null;
	type_key?: string | null;
	props?: Record<string, unknown> | null;
	plan_id?: string | null;
	goal_id?: string | null;
	supporting_milestone_id?: string | null;
	/** ISO datetime, or `YYYY-MM-DD` for a civil day in the user's timezone. */
	start_at?: string | null;
	due_at?: string | null;
	parent?: ParentRef | null;
	parents?: ParentRef[] | null;
	connections?: ConnectionRef[];
	assignee_actor_ids?: string[];
	/** `none` creates no calendar events or time blocks. Default `auto`. */
	calendar_sync?: CalendarSyncMode;
};

/** POST /api/onto/tasks/create — apps/web/src/routes/api/onto/tasks/create/+server.ts */
export type TaskCreateInput = TaskWriteFields & {
	project_id: string;
	title: string;
};

/** PATCH /api/onto/tasks/[id] — apps/web/src/routes/api/onto/tasks/[id]/+server.ts */
export type TaskUpdateInput = TaskWriteFields;

/** Create and update both return the task plus what the calendar side did. */
export type TaskWriteResponse = { task: TaskWithAssignees } & TaskCalendarSyncReceipt;

/** DELETE /api/onto/tasks/[id] — body is optional. */
export type TaskDeleteInput = {
	/** Archive instead of soft-deleting. */
	archive?: boolean;
	/** Default true. */
	sync_to_calendar?: boolean;
	/** Default true. */
	delete_linked_events?: boolean;
};

export type TaskDeleteResponse = {
	message: string;
};

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

/** GET /api/onto/documents/[id] — apps/web/src/routes/api/onto/documents/[id]/+server.ts */
export type DocumentDetailResponse = {
	document: OntoDocumentRow;
	/** Opaque revision to send back as `expected_editor_revision` on save. */
	editor_revision: string;
};

/** Mirrors packages/shared-agent-ops/src/ontology/onto-api.ts `DocTreeNode` (top-level fields). */
export type DocTreeNode = {
	id: string;
	type?: 'folder' | 'doc';
	title?: string | null;
	description?: string | null;
	is_public?: boolean;
	public_slug?: string | null;
	public_url_path?: string | null;
	public_status?: 'not_public' | 'pending_confirmation' | 'live' | 'unpublished' | 'archived';
	/** Order among siblings (0-indexed). */
	order: number;
	children?: DocTreeNode[];
};

export type DocStructure = {
	version: number;
	root: DocTreeNode[];
};

/** Mirrors apps/web/src/lib/server/public-page.service.ts `PublicPageState`. */
export type PublicPageState = {
	id: string;
	project_id: string;
	document_id: string;
	slug: string;
	slug_prefix: string | null;
	slug_base: string;
	url_path: string;
	title: string;
	summary: string | null;
	status: 'draft' | 'published' | 'unpublished' | 'archived';
	public_status: 'not_public' | 'pending_confirmation' | 'live' | 'unpublished' | 'archived';
	visibility: 'public' | 'unlisted';
	noindex: boolean;
	live_sync_enabled: boolean;
	published_at: string | null;
	last_live_sync_at: string | null;
	last_live_sync_error: string | null;
	is_live_public: boolean;
	is_listed_public: boolean;
	view_count_all: number;
	view_count_30d: number;
};

/** Mirrors apps/web/src/lib/server/public-page-content-review.service.ts. */
export type PublicPageReviewFinding = {
	code: string;
	category:
		| 'credentials'
		| 'personal_data'
		| 'self_harm_or_violence'
		| 'sexual_content'
		| 'hate_or_harassment'
		| 'illegal_activity'
		| 'other';
	severity: 'low' | 'medium' | 'high';
	source: 'text' | 'image';
	message: string;
	recommendation: string;
	excerpt: string | null;
	asset_id: string | null;
	asset_label: string | null;
};

export type PublicPageReviewAttempt = {
	id: string;
	project_id: string;
	document_id: string;
	public_page_id: string | null;
	source: 'publish_confirm' | 'live_sync' | 'manual_retry';
	status: 'passed' | 'flagged' | 'error';
	policy_version: string;
	summary: string | null;
	reasons: string[];
	text_findings: PublicPageReviewFinding[];
	image_findings: PublicPageReviewFinding[];
	created_by: string;
	created_at: string;
	review_metadata: Record<string, unknown>;
	admin_decision: 'approved' | 'rejected' | null;
	admin_decision_reason: string | null;
	admin_decision_by: string | null;
	admin_decision_at: string | null;
};

/** Mirrors apps/web/src/lib/server/public-page.service.ts `PublicPageLiveSyncResult`. */
export type PublicPageLiveSyncResult = {
	isLivePublic: boolean;
	synced: boolean;
	blocked: boolean;
	page: PublicPageState | null;
	error: string | null;
	review: PublicPageReviewAttempt | null;
};

/** PATCH /api/onto/documents/[id] — apps/web/src/routes/api/onto/documents/[id]/+server.ts */
export type DocumentUpdateInput = {
	title?: string;
	state_key?: string;
	type_key?: string;
	/** Markdown body; `content` is the legacy alias. Table documents reject body writes. */
	body_markdown?: string | null;
	content?: string | null;
	description?: string | null;
	props?: Record<string, unknown> | null;
	parent?: ParentRef | null;
	parents?: ParentRef[] | null;
	connections?: ConnectionRef[];
	/** Optimistic concurrency: the `updated_at` the client last saw. */
	expected_updated_at?: string;
	/** Optimistic concurrency: the `editor_revision` the client last saw. Mismatch → 409. */
	expected_editor_revision?: string;
	force_version?: boolean;
	sync_public_page?: boolean;
	/** `archive`/`restore` short-circuit the ordinary save. */
	action?: 'archive' | 'restore';
};

export type DocumentArchiveMode = 'archive_children' | 'promote_children';

export type DocumentUpdateResponse =
	| {
			document: OntoDocumentRow;
			editor_revision: string;
			publicPageSync: PublicPageLiveSyncResult | null;
			versionWarning: string | null;
	  }
	| {
			document: OntoDocumentRow;
			structure: DocStructure | null;
			archived_document_ids: string[];
			archive_mode: DocumentArchiveMode;
	  }
	| {
			document: OntoDocumentRow;
			structure: DocStructure;
			restored: true;
	  };

// ---------------------------------------------------------------------------
// Daily briefs
// ---------------------------------------------------------------------------

/**
 * GET /api/daily-briefs — apps/web/src/routes/api/daily-briefs/+server.ts
 * Shape is the output of `mapOntologyDailyBriefRow`
 * (apps/web/src/lib/services/dailyBrief/ontology-mappers.ts).
 */
export type DailyBrief = Pick<
	OntologyDailyBriefRow,
	| 'id'
	| 'user_id'
	| 'brief_date'
	| 'llm_analysis'
	| 'metadata'
	| 'created_at'
	| 'updated_at'
	| 'audio_status'
	| 'audio_storage_path'
	| 'audio_voice'
	| 'audio_model'
	| 'audio_duration_ms'
	| 'audio_generation_ms'
	| 'audio_requested_at'
	| 'audio_generation_started_at'
	| 'audio_generated_at'
	| 'audio_error'
> & {
	chat_brief_id: string;
	summary_content: string;
	executive_summary: string;
	insights?: string;
	priority_actions: string[];
	generation_status: 'pending' | 'processing' | 'completed' | 'failed';
	generation_error?: string;
	generation_started_at?: string;
	generation_completed_at?: string;
};

export type DailyBriefParams = {
	/** YYYY-MM-DD; defaults to today (UTC) on the server. */
	date?: string;
};

export type DailyBriefResponse = {
	brief: DailyBrief | null;
};

/** GET /api/daily-briefs/history query. `limit` is clamped to 1–100 (default 50). */
export type DailyBriefHistoryParams = {
	page?: number;
	limit?: number;
	/** YYYY-MM-DD, inclusive. */
	start_date?: string;
	/** YYYY-MM-DD, inclusive. */
	end_date?: string;
	search?: string;
};

/**
 * One row of GET /api/daily-briefs/history. The route selects a narrow column set: no
 * `llm_analysis` (so there is no `insights` and `summary_content` is the executive summary)
 * and no audio columns. Read the brief by date for those.
 */
export type DailyBriefListItem = Pick<
	DailyBrief,
	| 'id'
	| 'chat_brief_id'
	| 'user_id'
	| 'brief_date'
	| 'summary_content'
	| 'executive_summary'
	| 'priority_actions'
	| 'generation_status'
	| 'generation_error'
	| 'generation_started_at'
	| 'generation_completed_at'
	| 'metadata'
	| 'created_at'
	| 'updated_at'
>;

export type DailyBriefHistoryResponse = {
	briefs: DailyBriefListItem[];
	pagination: {
		page: number;
		limit: number;
		total: number;
		totalPages: number;
		hasNext: boolean;
		hasPrev: boolean;
	};
};

/** GET /api/daily-briefs/:id/audio-url — a signed URL for the narration mp3, and when it lapses. */
export type DailyBriefAudioUrl = {
	url: string;
	expiresAt: string;
};

// ---------------------------------------------------------------------------
// Activity
// ---------------------------------------------------------------------------

/** Mirrors apps/web/src/lib/types/activity-timeline.ts. */
export type ActivityLane = 'ping' | 'agent' | 'you' | 'system';
export type ActivityActor = 'you' | 'agent' | 'chat' | 'external_agent' | 'teammate' | 'system';
export type ActivityStatus = 'ok' | 'warn' | 'error' | 'pending';
export type ActivityKind =
	| 'notification'
	| 'project_audit'
	| 'loop_run'
	| 'agent_run'
	| 'entity_changes'
	| 'chat_session'
	| 'braindump'
	| 'voice_note'
	| 'brief'
	| 'calendar_analysis';

export type ActivityStat = {
	label: string;
	value: string | number;
};

export type ActivityChild = {
	id: string;
	label: string;
	detail?: string | null;
	at: string;
	entity_type?: string | null;
	entity_id?: string | null;
	project_id?: string | null;
	occurrences?: number;
};

export type ActivityEntry = {
	id: string;
	lane: ActivityLane;
	kind: ActivityKind;
	occurred_at: string;
	title: string;
	body: string | null;
	project_id: string | null;
	project_name: string | null;
	actor: ActivityActor;
	actor_label: string;
	status: ActivityStatus;
	stats: ActivityStat[];
	href: string | null;
	children: ActivityChild[];
	count: number;
};

/** GET /api/activity — apps/web/src/routes/api/activity/+server.ts */
export type ActivityListParams = {
	/** ISO timestamp cursor from the previous page's `nextCursor`. */
	before?: string;
	/** 1–50, server default 30. */
	limit?: number;
	lanes?: ActivityLane[];
};

export type ActivityTimelinePage = {
	entries: ActivityEntry[];
	nextCursor: string | null;
	hasMore: boolean;
	degraded: string[];
};

// ---------------------------------------------------------------------------
// Voice notes and transcription
// ---------------------------------------------------------------------------

/** GET /api/voice-notes — apps/web/src/routes/api/voice-notes/+server.ts (explicit column list). */
export type VoiceNoteListItem = Pick<
	VoiceNoteRow,
	| 'id'
	| 'user_id'
	| 'storage_path'
	| 'storage_bucket'
	| 'file_size_bytes'
	| 'duration_seconds'
	| 'mime_type'
	| 'transcript'
	| 'transcription_model'
	| 'transcription_status'
	| 'transcription_error'
	| 'linked_entity_type'
	| 'linked_entity_id'
	| 'group_id'
	| 'segment_index'
	| 'recorded_at'
	| 'created_at'
	| 'updated_at'
	| 'deleted_at'
>;

export type VoiceNoteListParams = {
	linkedEntityType?: string;
	linkedEntityId?: string;
	groupId?: string;
	groupIds?: string[];
	/** Server default 50. */
	limit?: number;
	offset?: number;
};

export type VoiceNoteListResponse = {
	voiceNotes: VoiceNoteListItem[];
};

/**
 * POST /api/voice-notes — multipart form fields (apps/web/src/routes/api/voice-notes/+server.ts).
 * `audio` is the file (≤ 50 MB); the rest are strings. Build a `FormData` with these
 * keys and pass it to `voiceNotes.create`.
 */
export type VoiceNoteCreateFields = {
	audio: Blob;
	durationSeconds?: string;
	linkedEntityType?: string;
	linkedEntityId?: string;
	/** `'true'` to transcribe on the server after upload. */
	transcribe?: 'true' | 'false';
	groupId?: string;
	segmentIndex?: string;
	/** ISO datetime. */
	recordedAt?: string;
	transcript?: string;
	transcriptionStatus?: string;
	transcriptionSource?: string;
	transcriptionModel?: string;
	/** JSON-encoded object. */
	metadata?: string;
};

/**
 * POST /api/transcribe — multipart form fields (apps/web/src/routes/api/transcribe/+server.ts).
 */
export type TranscribeFields = {
	audio: Blob;
	vocabularyTerms?: string;
	context?: string;
	allowEmpty?: 'true' | 'false';
};

/** Mirrors the transcription result in apps/web/src/lib/services/smart-llm/types.ts. */
export type TranscribeResponse = {
	transcript: string;
	duration_ms: number;
	audio_duration: number | null;
	transcription_model: string;
	transcription_service: 'openrouter' | 'openai';
};

// ---------------------------------------------------------------------------
// Push devices
// ---------------------------------------------------------------------------

/** POST /api/push/devices — apps/web/src/routes/api/push/devices/+server.ts */
export type PushDeviceRegistration = {
	/** Expo push token for this install (`ExponentPushToken[…]`). */
	token: string;
	platform: 'ios' | 'android';
	/** ≤ 120 chars. */
	device_name?: string;
	/** ≤ 40 chars. */
	app_version?: string;
};

/**
 * GET /api/push/devices — one row per active phone or browser subscription. Tokens
 * never leave the server; `endpoint_hint` is the token's last characters.
 */
export type PushDevice = Pick<
	PushSubscriptionRow,
	'id' | 'provider' | 'platform' | 'device_name' | 'app_version' | 'created_at' | 'last_used_at'
> & {
	endpoint_hint: string;
};

export type PushDeviceListResponse = {
	devices: PushDevice[];
};

export type PushDeviceRegistrationResponse = {
	subscription_id: string;
};

/** DELETE /api/push/devices */
export type PushDeviceRemoval = {
	token: string;
};

export type PushDeviceRemovalResponse = {
	removed: boolean;
};

// ---------------------------------------------------------------------------
// Agent chat
// ---------------------------------------------------------------------------

/**
 * POST /api/agent/v2/turns — request body, mirrored from
 * apps/web/src/routes/api/agent/v2/turns/worker-admission-schema.ts (strict schema:
 * unknown keys are rejected). Attachments and published specialists are not modelled.
 */
export type AgentContextType =
	| 'global'
	| 'project'
	| 'calendar'
	| 'daily_brief'
	| 'general'
	| 'project_create'
	| 'daily_brief_update'
	| 'ontology';

export type AgentTurnContext = {
	type: AgentContextType;
	/** For `project` context: must equal `projectId`. */
	entityId: string | null;
	projectId: string | null;
};

export type AgentProjectFocus = {
	focusType:
		| 'project-wide'
		| 'task'
		| 'goal'
		| 'plan'
		| 'document'
		| 'milestone'
		| 'risk'
		| 'requirement';
	focusEntityId: string | null;
	focusEntityName: string | null;
	/** Must match `context.projectId`. */
	projectId: string;
	projectName: string;
};

export type AgentTurnRequest = {
	/** Client-generated idempotency key for this send (≤ 256 chars, trimmed). */
	clientTurnId: string;
	/** Client-generated id for the live stream of this turn (≤ 256 chars, trimmed). */
	streamRunId: string;
	/** Omit or null to start a new session; the admission returns it. */
	sessionId?: string | null;
	context: AgentTurnContext;
	/** ≤ 100,000 chars. */
	message: string;
	projectFocus?: AgentProjectFocus | null;
	voiceNoteGroupId?: string | null;
	preparedPromptKey?: string | null;
	reviewIntent?: 'project_review' | 'document_organization' | null;
	requestedSkillId?: string | null;
	/** Images for this turn (≤ 16; the composers allow 4). `message` may then be empty. */
	attachments?: AgentTurnAttachment[];
	/**
	 * Files whose text the composer put into `message` (≤ 10). From what the composer did,
	 * never read back out of the text. Omit when there are none.
	 */
	attachedFiles?: AgentTurnAttachedFile[];
};

/**
 * A file attached into a turn's message text
 * (apps/web/src/lib/services/agentic-chat-v2/saved-texts/attached-files.ts).
 */
export type AgentTurnAttachedFile = {
	/** 1 to 255 characters. */
	name: string;
	kind: 'document' | 'pdf';
	/** The saved PDF's file id (a uuid). */
	assetId?: string;
};

/**
 * An image on a turn (apps/web/src/routes/api/agent/v2/turns/worker-admission-schema.ts):
 * a project asset, or a temporary file (Workspace chat; 24 h) by its storage location.
 */
export type AgentTurnAttachment =
	| {
			attachmentKind: 'onto_asset';
			mediaType: 'image';
			assetId: string;
			projectId?: string | null;
			displayOrder?: number;
	  }
	| {
			attachmentKind: 'temporary_file';
			mediaType: 'image';
			temporaryAttachmentId: string;
			storageBucket: string;
			storagePath: string;
			fileName?: string | null;
			contentType: string;
			fileSizeBytes: number;
			width?: number | null;
			height?: number | null;
			/** Lowercase hex. */
			checksumSha256?: string | null;
			expiresAt?: string | null;
			displayOrder?: number;
	  };

/** POST /api/agent/chat-attachments — register an image before uploading its bytes. */
export type ChatImageAttachmentInput = {
	/** The chat's project (an asset that stays with it); null in Workspace chat (temporary). */
	project_id: string | null;
	file_name: string;
	content_type: string;
	file_size_bytes: number;
	/** SHA-256 of the bytes, lowercase hex (the server dedupes on it). */
	checksum_sha256: string;
	width?: number | null;
	height?: number | null;
	metadata?: Record<string, unknown>;
};

export type { ChatImageAttachmentAsset, ChatImageAttachmentCreateResponse };

/**
 * POST /api/agent/v2/turns — success `data` (202 when newly admitted, 200 for a
 * matching duplicate). The turn itself runs on the worker; its events arrive over
 * the session's realtime channel, not in this response.
 */
export type AgentTurnAdmission = {
	outcome: 'newly_admitted' | 'matching_duplicate' | 'active_turn_conflict';
	handle: {
		contractVersion: 'agentic_chat_worker_v1';
		executionMode: 'worker_realtime';
		turnRunId: string;
		sessionId: string;
		streamRunId: string;
		clientTurnId: string | null;
	};
	status: ChatTurnStatusV1;
	/** Present when the admission created the session (no `sessionId` was sent). */
	session?: ChatSessionRow;
};

/**
 * GET /api/agent/v2/turns?session_id= — the session's turns that are still running
 * or awaiting the worker, newest first, so a reopened screen can resubscribe.
 */
export type AgentActiveTurn = AgenticChatWorkerTurnDescriptorV1;

export type AgentActiveTurnsResponse = {
	turns: AgentActiveTurn[];
};

/**
 * GET /api/agent/v2/turns/[id] — apps/web/src/routes/api/agent/v2/turns/[id]/+server.ts.
 * A snapshot of one turn the caller owns (status, generation, last event); 404 otherwise.
 */
export type AgentTurnSnapshot = AgenticChatWorkerTurnDescriptorV1;

/** POST /api/agent/v2/turns/[id]/cancel body (strict: no other keys). */
export type AgentCancelTurnRequest = {
	/** `user_cancelled` = the person pressed Stop; `superseded` = a newer send replaces it. */
	reason: 'user_cancelled' | 'superseded';
};

/** `cancel_requested` while the worker winds down, else the terminal state it already reached. */
export type AgentCancelTurnResponse = CancelTurnResultV1;

/**
 * GET /api/agent/v2/turns/[id]/reconcile?generation=&after= — the durable events a
 * screen missed while its realtime channel was down. Both cursors are non-negative
 * integers; `after` defaults to 0 (everything).
 */
export type AgentReconcileTurnQuery = {
	generation?: number;
	after?: number;
};

export type AgentReconcileTurnResponse = AgenticChatReconcileRpcResultV1;

// ---------------------------------------------------------------------------
// Chat sessions (history, probes, per-project lists)
// ---------------------------------------------------------------------------

export type ChatMessageRow = Tables['chat_messages']['Row'];
export type ChatToolExecutionRow = Tables['chat_tool_executions']['Row'];
export type ChatTurnRunRow = Tables['chat_turn_runs']['Row'];
export type VoiceNoteGroupRow = Tables['voice_note_groups']['Row'];

/**
 * The allowlisted columns the restore RPC returns (apps/web/src/lib/types/
 * chat-session-restore.ts). Private request/context snapshots are deliberately absent.
 */
export type ChatHistoryMessage = Pick<
	ChatMessageRow,
	| 'id'
	| 'session_id'
	| 'user_id'
	| 'role'
	| 'content'
	| 'tool_calls'
	| 'tool_call_id'
	| 'created_at'
	| 'metadata'
> & {
	/**
	 * Image/file refs from `buildAttachmentRef` (apps/web/src/lib/server/
	 * chat-session-enrichment.ts); only on messages that have any. Untyped on the
	 * server too, so read defensively.
	 */
	attachments?: Record<string, unknown>[];
};

export type ChatHistoryToolExecution = Pick<
	ChatToolExecutionRow,
	| 'id'
	| 'session_id'
	| 'message_id'
	| 'turn_run_id'
	| 'stream_run_id'
	| 'client_turn_id'
	| 'provider_tool_call_id'
	| 'tool_name'
	| 'tool_category'
	| 'gateway_op'
	| 'help_path'
	| 'sequence_index'
	| 'arguments'
	| 'result'
	| 'result_count'
	| 'zero_result'
	| 'execution_time_ms'
	| 'tokens_consumed'
	| 'success'
	| 'error_message'
	| 'requires_user_action'
	| 'affected_entities'
	| 'created_at'
> & {
	/** True when `arguments`/`result` were cut to fit the restore payload. */
	restore_payload_truncated: boolean;
};

export type ChatHistoryTurnRun = Pick<
	ChatTurnRunRow,
	| 'id'
	| 'session_id'
	| 'user_id'
	| 'stream_run_id'
	| 'client_turn_id'
	| 'status'
	| 'finished_reason'
	| 'request_message'
	| 'assistant_message_id'
	| 'started_at'
	| 'finished_at'
	| 'created_at'
	| 'updated_at'
>;

/** How much of the session the restore returned; `truncated` summarizes it. */
export type ChatHistoryWindow = {
	messageLimit: number;
	toolLimit: number;
	eventLimit: number;
	toolsTruncated: boolean;
	eventsTruncated: boolean;
	/** Oldest message included, for a "load earlier" cursor. */
	oldestMessageId: string | null;
};

// The agent timeline, mirrored from apps/web/src/lib/components/agent/agent-chat.types.ts.
// `buildAgentTimeline` turns runs, events, tool executions and messages into these items;
// the web's collapsed "Worked for 54s · 12 steps" line is derived from them.

export type ChatTimelineItemSource =
	| 'turn_run'
	| 'turn_event'
	| 'tool_execution'
	| 'message'
	| 'entity_change';

export type ChatTimelineItemKind = 'step' | 'tool' | 'change' | 'message' | 'status';

export type ChatTimelineItemStatus =
	| 'pending'
	| 'running'
	| 'completed'
	| 'failed'
	| 'partial'
	| 'needs_input'
	| 'cancelled';

export type ChatTimelineEntityRef = {
	kind: string;
	id: string;
	title?: string | null;
	projectId?: string | null;
	url?: string | null;
	operation?: 'created' | 'updated' | 'deleted' | 'linked' | 'read' | string;
};

export type ChatTimelineToolSummary = {
	name: string;
	category?: string | null;
	gatewayOp?: string | null;
	helpPath?: string | null;
	durationMs?: number | null;
	tokensConsumed?: number | null;
	argsPreview?: string | null;
	/** Absent from the session GET: it builds the timeline with `includeToolDetails: false`. */
	argsFullJson?: string | null;
	resultPreview?: string | null;
	resultFullJson?: string | null;
	errorMessage?: string | null;
	zeroResult?: boolean | null;
	resultCount?: number | null;
};

export type ChatTimelineItem = {
	id: string;
	sessionId: string;
	turnRunId?: string | null;
	streamRunId?: string | null;
	clientTurnId?: string | null;
	messageId?: string | null;
	source: ChatTimelineItemSource;
	kind: ChatTimelineItemKind;
	status: ChatTimelineItemStatus;
	timestamp: string;
	sequenceIndex?: number | null;
	title: string;
	summary?: string | null;
	detailPreview?: string | null;
	tool?: ChatTimelineToolSummary | null;
	projectRef?: ChatTimelineEntityRef | null;
	entityRefs: ChatTimelineEntityRef[];
	redaction?: {
		argsRedacted?: boolean;
		resultRedacted?: boolean;
		reason?: string | null;
	};
};

/**
 * A change the agent proposed and is waiting on (apps/web/src/lib/services/
 * agentic-chat-v2/pending-change.ts). `key` identifies this exact proposal so a
 * dismiss never clears a newer one.
 */
export type ChatPendingChange = {
	key: string;
	createdAt: string;
	/** One line per action and kind, in the proposal's order. */
	items: string[];
};

/** DELETE /api/chat/sessions/[id]/pending-change?key= — the strip's Dismiss. */
export type ChatPendingChangeDismissResponse = {
	/** False when the strip was already gone (a newer change replaced it, or it finished). */
	dismissed: boolean;
	pendingChange: null;
};

// ---------------------------------------------------------------------------
// Proposal cards (apps/web/src/routes/api/chat/proposal-cards/[id]/**)
//
// Structural mirrors of packages/shared-agent-ops/src/chat-cards/proposal-card.ts (this
// package depends only on shared-types). A card arrives inside a `tool_result` event's
// `result` as a `ProposalCardEnvelopeV1`; the person answers it through these routes.
// ---------------------------------------------------------------------------

export type ProposalCardKind =
	| 'project_parent'
	| 'project_combine'
	| 'workspace_file'
	| 'workspace_project'
	| 'document_tree'
	| 'document_changes'
	| 'project_move';

export type ProposalCardOutcome = 'applied' | 'cancelled' | 'stale' | 'unknown';

export type ProposalCardResolution = {
	version: 1;
	card_id: string;
	kind: ProposalCardKind;
	choice: string;
	outcome: ProposalCardOutcome;
	resolved_at: string;
	reason_code: string | null;
	receipt: Record<string, unknown> | null;
};

export type ProposalCardUndo = {
	version: 1;
	card_id: string;
	kind: ProposalCardKind;
	outcome: 'undone' | 'stale' | 'unknown';
	undone_at: string;
	reason_code: string | null;
	receipt: Record<string, unknown> | null;
};

/** One human line about what happened, with an in-app link when there is somewhere to go. */
export type ProposalCardDescription = { text: string; href: string | null };

/** POST /api/chat/proposal-cards/[id] body. */
export type ProposalChooseRequest = {
	/** One of the kind's choices: `apply` | `cancel` for nest/file/start; combine has its own. */
	choice: string;
	session_id: string;
	/** The digest from the preview the person saw; required by kinds with a preview (combine). */
	seen_digest?: string;
};

export type ProposalChooseResponse = {
	resolution: ProposalCardResolution;
	/** Someone (another device, the web) already answered; `resolution` is theirs. */
	already_resolved: boolean;
	description: ProposalCardDescription;
};

/** POST /api/chat/proposal-cards/[id]/undo body. */
export type ProposalUndoRequest = {
	session_id: string;
	seen_digest?: string;
};

export type ProposalUndoResponse = {
	undo: ProposalCardUndo;
	already_undone: boolean;
	description: ProposalCardDescription;
};

/** GET …/preview and …/undo-preview — the kind-specific view plus the digest to echo back. */
export type ProposalPreviewResponse = {
	view: unknown;
	digest: string;
};

/** Error codes that mean the card can no longer be answered (show it as closed). */
export const PROPOSAL_CARD_CLOSED_CODES = ['CARD_EXPIRED', 'CARD_NOT_FOUND'] as const;

export type ChatSessionHistoryQuery = {
	/** Also return the voice-note groups and notes the messages reference. */
	includeVoiceNotes?: boolean;
};

/**
 * GET /api/chat/sessions/[id] — apps/web/src/routes/api/chat/sessions/[id]/+server.ts.
 * The whole session in one read: the newest window of messages, the tool calls and
 * turn runs behind them, and the timeline the web renders. 404 when the session is
 * not the caller's.
 */
export type ChatSessionHistoryResponse = {
	/** `agent_metadata` is rewritten to `{ focus }` (project chats) or null. */
	session: ChatSessionRow;
	messages: ChatHistoryMessage[];
	toolExecutions: ChatHistoryToolExecution[];
	turnRuns: ChatHistoryTurnRun[];
	timelineItems: ChatTimelineItem[];
	/** Empty unless `includeVoiceNotes` was sent. */
	voiceNoteGroups: VoiceNoteGroupRow[];
	voiceNotes: VoiceNoteRow[];
	truncated: boolean;
	historyWindow: ChatHistoryWindow;
	pendingChange: ChatPendingChange | null;
	/**
	 * What the context finder put in front of the model, per turn (visible and injected only);
	 * match to a turn by `turn_run_id`. Turn events last 7 days. Absent from older servers.
	 */
	contextSelections?: ContextSelectionEventV1[];
};

/** POST /api/chat/sessions/[id]/move-to-project — a Workspace chat continues in one project. */
export type ChatMoveToProjectResponse = { session_id: string; project_id: string };

/** `?probe=active-turn` — the five newest turn runs from one cheap query, for a running-turn poll. */
export type ChatActiveTurnProbeRun = Pick<
	ChatTurnRunRow,
	| 'id'
	| 'session_id'
	| 'status'
	| 'stream_run_id'
	| 'client_turn_id'
	| 'finished_reason'
	| 'updated_at'
>;

export type ChatActiveTurnProbeResponse = {
	turnRuns: ChatActiveTurnProbeRun[];
};

/** `?probe=pending-change` — just the pending proposal, after a turn finishes. */
export type ChatPendingChangeProbeResponse = {
	pendingChange: ChatPendingChange | null;
};

/** PATCH /api/chat/sessions/[id] body (strict). */
export type ChatSessionRenameRequest = {
	title: string;
};

export type ChatSessionRenameResponse = {
	session: ChatSessionRow;
};

export type ChatSessionDeleteResponse = {
	deleted: true;
};

/**
 * One row of a project's chat list — `toSummary` in apps/web/src/lib/server/
 * project-recent-chats.ts. `title` is always display-ready (own title, auto title,
 * or the opening line).
 */
export type ChatSummary = Pick<
	ChatSessionRow,
	'id' | 'context_type' | 'entity_id' | 'status' | 'created_at' | 'updated_at' | 'last_message_at'
> & {
	title: string;
	summary: string | null;
	chat_topics: string[];
	message_count: number;
	/** e.g. the focused task's name; null for project-wide chats. */
	focus_label: string | null;
	focus_type: string | null;
	/** Latest of `last_message_at` / `updated_at` / `created_at`, for sorting. */
	last_activity_at: string | null;
};

export type ProjectRecentChatsQuery = {
	/** Default 10, max 25. */
	limit?: number;
	offset?: number;
	/** Also list the caller's Workspace (global) chats; meant for the Workspace project. */
	include?: 'workspace_chats';
};

/**
 * GET /api/onto/projects/[id]/recent-chats — apps/web/src/routes/api/onto/projects/
 * [id]/recent-chats/+server.ts. Newest activity first. There is no user-wide session
 * list route yet; the web's /history page reads the table in its page load.
 */
export type ProjectRecentChatsResponse = {
	chats: ChatSummary[];
	/** Sessions seen in this fetch window (≤ 75), not a true count. */
	total: number;
	hasMore: boolean;
};

// ---------------------------------------------------------------------------
// Workspace capture
// ---------------------------------------------------------------------------

/**
 * POST /api/workspace/capture — apps/web/src/routes/api/workspace/capture/+server.ts
 * Saves a note or task into the person's Workspace right away: no model call, no
 * project picker. This is the web's quick-capture path (WorkspaceCapture.svelte) and
 * the phone's text capture.
 */
export type WorkspaceCaptureInput = {
	kind: 'note' | 'task';
	/** The captured text; the server enforces its maximum length. */
	text: string;
	/** Where the capture came from, ≤ 40 chars, e.g. `ios`. Defaults to `workspace`. */
	source?: string;
	/**
	 * 8–120 chars, generated once per capture on the device. A retry after a dropped
	 * connection returns the item already saved instead of creating a second one.
	 */
	idempotency_key?: string;
};

/** Mirrors apps/web/src/lib/components/workspace/workspace-model.ts `LooseItem`. */
export type LooseItem = {
	id: string;
	entity: 'document' | 'task';
	/** Notes are documents with type_key `document.note`. */
	kind: 'note' | 'doc' | 'task';
	title: string;
	excerpt: string | null;
	created_at: string;
	updated_at: string;
	state_key?: string;
	due_at?: string | null;
	start_at?: string | null;
	/** Docs: how many docs sit inside it. */
	children?: number;
};

export type WorkspaceCaptureResponse = {
	workspaceId: string;
	item: LooseItem;
};

/**
 * POST /api/workspace/capture/sort — apps/web/src/routes/api/workspace/capture/sort/+server.ts
 * Smart capture's second step, the same one the web capture box runs after every save: one
 * fast model call decides whether the note becomes tasks or notes, moves into a project it
 * clearly belongs to, or updates a task that exists. Only a note saved in the last 30 minutes
 * is sorted, once; a repeat call answers `skipped`, so a retry is safe.
 */
export type CaptureSortInput = {
	/** `item.id` from `workspace.capture` (a note). */
	document_id: string;
	/** ≤ 40 chars, e.g. `ios`. */
	source?: string;
};

/** Undo token for a sort. Opaque: send it back to `workspace.undoSort` unchanged. */
export type CaptureSortReceipt = Record<string, unknown>;

/** Mirrors `CaptureSortResult` in apps/web/src/lib/server/workspace/capture-sort.service.ts. */
export type CaptureSortResult = {
	outcome: 'kept' | 'moved' | 'sorted' | 'partial' | 'skipped';
	/** Plain lines saying what happened and where, ready to show. */
	lines: string[];
	/** New loose items now in the Workspace. */
	added: LooseItem[];
	/** Loose items that left the Workspace (the original note). */
	removed_ids: string[];
	receipt: CaptureSortReceipt | null;
};

/** POST /api/workspace/capture/sort/undo */
export type CaptureUndoResult = {
	restored: LooseItem | null;
	removed_ids: string[];
	/** Changes that could not be put back. */
	failed: number;
};

// ---------------------------------------------------------------------------
// Change receipts: what an agent write leaves in its tool result, and the one-click
// Undo routes that take it back. Read structurally from `tool_result.result` (live) or a
// stored tool execution's `result`; mirrors packages/shared-agent-ops/src/ontology/
// document-edits.ts (DocumentChangeSummaryV1) and tables/table-types.ts (TableChangeReceipt).
// ---------------------------------------------------------------------------

export type DocumentChangeLine = { kind: 'add' | 'remove' | 'context'; text: string };

export type DocumentChangeHunk = {
	old_start: number;
	new_start: number;
	lines: DocumentChangeLine[];
};

/** Opaque inverse patch; send it back to `documents.revertChange` unchanged. */
export type DocumentRevertPatch = Record<string, unknown>;

/** `document_change` on a successful `update_onto_document` result. */
export type DocumentChangeReceipt = {
	version: 1;
	document_id: string;
	project_id: string;
	title: string | null;
	lines_added: number;
	lines_removed: number;
	before_hash: string;
	after_hash: string;
	hunks: DocumentChangeHunk[];
	hunks_truncated: boolean;
	/** Null when the change was too large to carry one; Undo then needs version history. */
	revert_patch: DocumentRevertPatch | null;
};

/** POST /api/onto/documents/[id]/revert-change; patches newest edit first. */
export type DocumentRevertChangeRequest = {
	revert_patches: DocumentRevertPatch[];
	before_hash: string;
	expected_after_hash: string;
};

export type DocumentRevertChangeResponse = {
	document: OntoDocumentRow | null;
	document_change: DocumentChangeReceipt | null;
	strategy: string | null;
	version_warning: string | null;
	already_undone: boolean;
};

/** 409 codes from the document Undo route: the text moved on since the edit. */
export const DOCUMENT_UNDO_CONFLICT_CODES = [
	'BASE_TEXT_CHANGED',
	'WRITE_RACE',
	'MANAGED_REGION_BOUNDARY'
] as const;

export type TableChangeSample = { row: string; column: string; before: string; after: string };

/** `table_change` on a successful table write. `inverse_ops`/`inverse_schema` are opaque. */
export type TableChangeReceipt = {
	kind: 'table_change';
	document_id: string;
	project_id: string;
	title: string;
	revision: number;
	rows_added: number;
	rows_updated: number;
	rows_deleted: number;
	cells_changed: number;
	columns_changed: string[];
	sample: TableChangeSample[];
	inverse_ops: unknown[];
	inverse_schema?: unknown;
	applied_revision: number;
};

/** POST /api/onto/tables/[id]/revert-change: one receipt, or several folded newest first. */
export type TableRevertChangeRequest =
	| { receipt: TableChangeReceipt }
	| { receipts: TableChangeReceipt[] };

export type TableRevertChangeResponse = {
	apply: {
		revision: number;
		reverted_revision: number | null;
		reverted_receipts?: number;
		reverted_ops: number;
	};
	table: unknown;
};

/** 409 codes from the table Undo route. */
export const TABLE_UNDO_CONFLICT_CODES = ['TABLE_CONFLICT', 'ROW_NOT_FOUND'] as const;
