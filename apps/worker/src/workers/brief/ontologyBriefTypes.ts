// apps/worker/src/workers/brief/ontologyBriefTypes.ts
/**
 * Type definitions for ontology-based daily brief generation.
 * Aligned with the spec: /docs/specs/DAILY_BRIEF_ONTOLOGY_MIGRATION_SPEC.md
 */

import type { Database } from '@buildos/shared-types';

// Base ontology entity types from database schema
export type OntoProject = Database['public']['Tables']['onto_projects']['Row'];
export type OntoTask = Database['public']['Tables']['onto_tasks']['Row'];
export type OntoGoal = Database['public']['Tables']['onto_goals']['Row'];
export type OntoPlan = Database['public']['Tables']['onto_plans']['Row'];
export type OntoMilestone = Database['public']['Tables']['onto_milestones']['Row'];
export type OntoRisk = Database['public']['Tables']['onto_risks']['Row'];
export type OntoDocument = Database['public']['Tables']['onto_documents']['Row'];
export type OntoRequirement = Database['public']['Tables']['onto_requirements']['Row'];
export type OntoEdge = Database['public']['Tables']['onto_edges']['Row'];
export type OntoActor = Database['public']['Tables']['onto_actors']['Row'];

// ============================================================================
// PROJECT ACTIVITY
// ============================================================================

export interface ProjectActivityEntry {
	projectId: string;
	projectName: string;
	isShared: boolean;
	actorId: string | null;
	actorName: string;
	action: string;
	entityType: string;
	entityId: string;
	entityLabel: string | null;
	createdAt: string;
}

export interface ProjectPauseNotice {
	projectId: string;
	projectName: string;
	pausedAt: string;
	actorName: string | null;
	previousState: string | null;
}

// ============================================================================
// GOAL PROGRESS
// ============================================================================

export interface GoalProgress {
	goal: OntoGoal;
	totalTasks: number;
	completedTasks: number;
	targetDate: string | null;
	targetDaysAway: number | null;
	status: 'on_track' | 'at_risk' | 'behind';
	contributingTasks: OntoTask[];
}

// ============================================================================
// MILESTONE STATUS
// ============================================================================

export interface MilestoneStatus {
	milestone: OntoMilestone;
	daysAway: number;
	isAtRisk: boolean;
	projectName: string;
}

// ============================================================================
// UNBLOCKING TASK
// ============================================================================

export interface UnblockingTask {
	task: OntoTask;
	blockedTasks: OntoTask[];
}

// ============================================================================
// RECENT UPDATES
// ============================================================================

export interface RecentUpdates {
	tasks: OntoTask[];
	goals: OntoGoal[];
	documents: OntoDocument[];
	plans?: OntoPlan[];
	events?: CalendarBriefItem[];
}

// ============================================================================
// CALENDAR BRIEF
// ============================================================================

export type CalendarBriefItemType = 'event' | 'task';
export type CalendarBriefItemKind = 'event' | 'range' | 'start' | 'due';
export type CalendarBriefSource =
	| 'google'
	| 'google_legacy'
	| 'google_unconfirmed'
	| 'internal'
	| 'sync_issue';
export type CalendarBriefSourceLabel =
	| 'Google Calendar'
	| 'Google Calendar (legacy sync)'
	| 'Google Calendar (unconfirmed)'
	| 'Internal only'
	| 'Google sync issue';
export type CalendarBriefSyncFreshness = 'fresh' | 'stale' | 'unknown' | 'not_synced' | 'failed';

export type CalendarBriefItem = {
	id: string;
	title: string;
	startAt: string;
	endAt: string | null;
	allDay: boolean;
	timezone: string | null;
	projectId: string | null;
	projectName: string | null;
	taskId: string | null;
	eventId: string | null;
	itemType: CalendarBriefItemType;
	itemKind: CalendarBriefItemKind;
	stateKey: string | null;
	source: CalendarBriefSource;
	sourceLabel: CalendarBriefSourceLabel;
	lastSyncedAt: string | null;
	syncAgeMinutes: number | null;
	syncFreshness: CalendarBriefSyncFreshness;
	googleEventId: string | null;
	googleCalendarId: string | null;
	externalLink: string | null;
	displayTime: string;
	displayDate: string;
};

export interface CalendarBriefCounts {
	total: number;
	google: number;
	internal: number;
	syncIssue: number;
	unconfirmedGoogle: number;
	staleGoogle: number;
}

export interface CalendarBriefSection {
	allItems: CalendarBriefItem[];
	today: CalendarBriefItem[];
	upcoming: CalendarBriefItem[];
	todayTotal: number;
	upcomingTotal: number;
	hiddenTodayCount: number;
	hiddenUpcomingCount: number;
	counts: {
		today: CalendarBriefCounts;
		upcoming: CalendarBriefCounts;
		all: CalendarBriefCounts;
	};
}

// ============================================================================
// PROJECT RECENT CHANGES
// ============================================================================

export type ProjectRecentChangeKind =
	| 'project'
	| 'task'
	| 'goal'
	| 'plan'
	| 'document'
	| 'milestone'
	| 'risk'
	| 'requirement'
	| 'event';

export type ProjectRecentChange = {
	kind: ProjectRecentChangeKind;
	id: string;
	title: string;
	action: string;
	changedAt: string;
	actorName: string | null;
	source: 'activity_log' | 'updated_at' | 'created_at' | 'calendar';
};

// ============================================================================
// CATEGORIZED TASKS
// ============================================================================

export interface CategorizedTasks {
	// Time-based
	todaysTasks: OntoTask[];
	overdueTasks: OntoTask[];
	upcomingTasks: OntoTask[]; // Next 7 days
	recentlyCompleted: OntoTask[]; // Last 24 hours

	// Status-based
	blockedTasks: OntoTask[];
	inProgressTasks: OntoTask[];
	staleInProgressTasks: OntoTask[];

	// Work mode categories (from type_key)
	executeTasks: OntoTask[];
	createTasks: OntoTask[];
	refineTasks: OntoTask[];
	researchTasks: OntoTask[];
	reviewTasks: OntoTask[];
	coordinateTasks: OntoTask[];
	adminTasks: OntoTask[];
	planTasks: OntoTask[];

	// Relationship-based
	unblockingTasks: OntoTask[];
	recentlyUpdated: OntoTask[];
}

// ============================================================================
// PROJECT WITH RELATIONS (Main data structure)
// ============================================================================

export interface OntoProjectWithRelations {
	project: OntoProject;
	isShared: boolean;
	activityLogs: ProjectActivityEntry[];
	startHere: ProjectStartHereContext | null;
	/** Every task in the project: context for what changed and how the project stands. */
	tasks: OntoTask[];
	/**
	 * Set only for a project someone else owns, once the assignee read worked: the
	 * tasks that are the reader's to do (assigned to them, or theirs and unassigned).
	 * Absent means every task in `tasks` is the reader's. See readerTaskScope.ts.
	 */
	readerTasks?: OntoTask[];
	goals: OntoGoal[];
	plans: OntoPlan[];
	milestones: OntoMilestone[];
	risks: OntoRisk[];
	documents: OntoDocument[];
	requirements: OntoRequirement[];
	edges: OntoEdge[];

	// Computed relationships
	taskDependencies: Map<string, string[]>; // taskId -> depends on taskIds
	goalProgress: Map<string, GoalProgress>;
	recentUpdates: RecentUpdates;
}

/**
 * What the brief reads from a project's START HERE doc: labelled parts, never a
 * raw prefix of the body. At least one of `orientation` / `currentState` is set;
 * a project whose START HERE is still an unfilled template gets no context.
 */
export interface ProjectStartHereContext {
	documentId: string;
	title: string;
	/** "What this is" paragraph (or the older "Vision & Summary" dialect). */
	orientation: string | null;
	/** Authored "Current state" section, only when real text was written. */
	currentState: string | null;
	/** One-line rendering of the machine-owned `managed:status` region. */
	status: string | null;
	updatedAt: string | null;
	/** True when a part lost whole paragraphs or sentences to the size budget. */
	truncated: boolean;
}

// ============================================================================
// BRIEF CONTENT SECTIONS
// ============================================================================

export interface StrategicAlignmentSection {
	activeGoals: GoalProgress[];
	upcomingMilestones: MilestoneStatus[];
}

export interface AttentionRequiredSection {
	blockedTasks: OntoTask[];
	activeRisks: OntoRisk[];
	overdueItems: OntoTask[];
	requirements: OntoRequirement[];
}

export interface RecentlyUpdatedSummary {
	updatedTasks: number;
	updatedGoals: number;
	updatedDocuments: number;
	items: Array<{
		kind: string;
		id: string;
		title: string;
		updatedAt: string;
	}>;
}

export interface TodaysFocusSection {
	highPriority: OntoTask[];
	unblockingTasks: UnblockingTask[];
	scheduledByWorkMode: {
		execute: OntoTask[];
		create: OntoTask[];
		refine: OntoTask[];
		research: OntoTask[];
		review: OntoTask[];
		coordinate: OntoTask[];
		admin: OntoTask[];
		plan: OntoTask[];
	};
	recentlyUpdated: RecentlyUpdatedSummary;
}

export interface ProjectStatusSection {
	project: OntoProject;
	healthStage: string;
	scale: string;
	context: string | null;
	nextSteps: string[];
	activePlan: OntoPlan | null;
	goals: GoalProgress[];
	requirements: OntoRequirement[];
	todaysTasks: OntoTask[];
	thisWeekSummary: string;
}

export interface ContextReferencesSection {
	recentDocuments: OntoDocument[];
	contextDocument: OntoDocument | null;
}

// ============================================================================
// BRIEF METADATA
// ============================================================================

export interface OntologyBriefMetadata {
	// Counts
	totalProjects: number;
	totalTasks: number;
	totalGoals: number;
	totalMilestones: number;
	activeRisksCount: number;
	recentUpdatesCount: number;
	recentlyPausedProjectCount?: number;

	// Analysis
	blockedCount: number;
	overdueCount: number;
	goalsAtRisk: number;
	milestonesThisWeek: number;

	// Graph stats
	totalEdges: number;
	dependencyChains: number;

	// Calendar
	calendarTodayCount?: number;
	calendarUpcomingCount?: number;
	calendarGoogleCount?: number;
	calendarInternalCount?: number;
	calendarSyncIssueCount?: number;
	calendarUnconfirmedGoogleCount?: number;
	calendarStaleGoogleCount?: number;

	// Generation info
	generatedVia: string;
	timezone: string;
	isReengagement?: boolean;
	daysSinceLastLogin?: number;
	engagementStage?: 'standard' | 'reengagement' | 'dormant';
}

// ============================================================================
// DAILY BRIEF STRUCTURE
// ============================================================================

export interface OntologyDailyBrief {
	id: string;
	userId: string;
	actorId: string;
	briefDate: string;

	// Content sections
	executiveSummary: string;
	strategicAlignment: StrategicAlignmentSection;
	attentionRequired: AttentionRequiredSection;
	todaysFocus: TodaysFocusSection;
	projectStatus: ProjectStatusSection[];
	contextReferences: ContextReferencesSection;
	recentUpdates: RecentUpdates;

	// AI analysis
	llmAnalysis: string;
	priorityActions: string[];

	// Metadata
	metadata: OntologyBriefMetadata;
	generationStatus: string;
	generationCompletedAt: string;
}

// ============================================================================
// BRIEF DATA (for LLM prompts)
// ============================================================================

export interface OntologyBriefData {
	briefDate: string;
	timezone: string;
	goals: GoalProgress[];
	risks: OntoRisk[];
	requirements: OntoRequirement[];
	todaysTasks: OntoTask[];
	blockedTasks: OntoTask[];
	overdueTasks: OntoTask[];
	inProgressTasks: OntoTask[];
	staleInProgressTasks: OntoTask[];
	highPriorityCount: number;
	recentUpdates: RecentUpdates;
	/**
	 * Tasks finished in the last 24 hours, newest first (by `completed_at`). "Recent Wins"
	 * reads this; `recentUpdates.tasks` is filtered by `updated_at`, so it also holds
	 * long-finished tasks that were merely edited.
	 */
	recentlyCompletedTasks?: OntoTask[];
	recentlyPausedProjects: ProjectPauseNotice[];
	tasksByWorkMode: Record<string, OntoTask[]>;
	/** Real projects only. The Workspace (loose items) lives in `workspace`. */
	projects: ProjectBriefData[];
	/** The person's Workspace: loose tasks and notes that sit outside any project. */
	workspace?: WorkspaceBriefSection | null;
	/** Builder profiles: lines from people the user follows, and the user's own drafts. */
	builderFollows?: BuilderFollowsBriefSection | null;
	/** "While you were away": what other people, their agents, and your agents changed. */
	othersActivity?: OthersActivityBriefSection | null;
	calendar: CalendarBriefSection;
	// Strategic task splits per PROJECT_CONTEXT_ENRICHMENT_SPEC.md
	recentlyUpdatedTasks: OntoTask[]; // Updated in last 7 days, ordered by updated_at desc, cap 10
	upcomingTasks: OntoTask[]; // Due/start in next 7 days (deduplicated from recent), cap 5
}

export interface WorkspaceBriefSection {
	projectId: string;
	/** Open loose tasks, soonest due first, capped. */
	openTasks: OntoTask[];
	openTaskCount: number;
	/** Loose notes and docs saved in the last 7 days, newest first, capped. */
	recentNotes: Array<{ id: string; title: string; created_at: string }>;
	recentNoteCount: number;
}

/** One published line from someone the user follows (their Now line or a live project). */
export interface BuilderFollowsBriefLine {
	updateId: string;
	authorUserId: string;
	/** Their name, else @username. */
	authorLabel: string;
	/** Their handle; the page lives at /@username. */
	username: string;
	/** The project's name on their page; null for the Now line. */
	projectLabel: string | null;
	body: string;
	publishedAt: string;
}

export interface BuilderFollowsBriefSection {
	/** Lines published since the last brief, newest first, capped. */
	lines: BuilderFollowsBriefLine[];
	/** Every line that passed the visibility checks, before the cap. */
	lineCount: number;
	/** The user's own drafted lines waiting for Publish, Edit or Skip. */
	draftedCount: number;
}

/** What happened to an item, most telling first. One verb per item per brief. */
export type OthersActivityVerb = 'finished' | 'added' | 'updated' | 'moved' | 'removed';
export type OthersActivityEntityKind = 'task' | 'document' | 'goal' | 'plan' | 'milestone' | 'risk';

export interface OthersActivityItem {
	kind: OthersActivityEntityKind;
	id: string;
	title: string;
	verb: OthersActivityVerb;
	changedAt: string;
}

/** One person or agent on one project. */
export interface OthersActivityActor {
	/** `person:<userId>` or `agent:<ownerUserId>:<label>` (same-named connections merge). */
	key: string;
	kind: 'person' | 'agent';
	/** "Sam", "Sam's Codex", "Your Codex". */
	label: string;
	isYourAgent: boolean;
	/** The person owns this (shared) project. Always false for agents. */
	isProjectOwner: boolean;
	/** Distinct items per verb and kind, e.g. { finished: { task: 1 }, added: { task: 3 } }. */
	counts: Partial<Record<OthersActivityVerb, Partial<Record<OthersActivityEntityKind, number>>>>;
	itemCount: number;
	/** Most telling first (finished, added, updated, moved, removed), newest first within; capped. */
	items: OthersActivityItem[];
	lastChangedAt: string;
}

export interface OthersActivityProject {
	projectId: string;
	projectName: string;
	isShared: boolean;
	isWorkspace: boolean;
	/** People first, then their agents, then your agents; busiest first within each. */
	actors: OthersActivityActor[];
	itemCount: number;
}

export interface OthersActivityBriefSection {
	windowStart: string;
	/** "since your last brief", "in the last 24 hours", or "in the last week". */
	windowLabel: string;
	/** Your projects first (busiest first), then projects shared with you. */
	projects: OthersActivityProject[];
}

export interface ProjectBriefData {
	project: OntoProject;
	isShared: boolean;
	activityLogs: ProjectActivityEntry[];
	startHere: ProjectStartHereContext | null;
	recentChanges: ProjectRecentChange[];
	goals: GoalProgress[];
	plans: OntoPlan[];
	requirements: OntoRequirement[];
	documents: OntoDocument[];
	nextSteps: string[];
	nextMilestone: string | null;
	/**
	 * `nextMilestone` with its day count ("12d", "3d overdue") reduced to
	 * upcoming / today / overdue, so the text only changes when that state does.
	 * Read by the write-up fingerprint, never shown.
	 */
	nextMilestoneStable?: string | null;
	/**
	 * Newest created / updated / completed stamp across every task, goal, plan,
	 * milestone, risk, document and requirement loaded for the project. It moves only
	 * when something in the project really changes. The write-up fingerprint reads it
	 * in place of the rolling "recent" lists, which also shrink as items age out.
	 */
	lastChangedAt?: string | null;
	activePlan: OntoPlan | null;
	calendarToday: CalendarBriefItem[];
	calendarUpcoming: CalendarBriefItem[];
	todaysTasks: OntoTask[];
	overdueTasks: OntoTask[];
	thisWeekTasks: OntoTask[];
	/** Every task in the project that is not done, cancelled or archived, dated or not. */
	openTaskCount: number;
	blockedTasks: OntoTask[];
	unblockingTasks: OntoTask[];
	/**
	 * True when someone else owns the project and the today / overdue / this week /
	 * upcoming / blocked / unblocking lists hold only the reader's tasks. The recent
	 * lists and `openTaskCount` still cover the whole project.
	 */
	tasksScopedToReader?: boolean;
	// Strategic task splits per PROJECT_CONTEXT_ENRICHMENT_SPEC.md
	recentlyUpdatedTasks: OntoTask[]; // Updated in last 7 days, ordered by updated_at desc
	upcomingTasks: OntoTask[]; // Due/start in next 7 days (deduplicated from recent)
}

// ============================================================================
// TASK ANALYSIS TYPES (for LLM)
// ============================================================================

export interface OntologyTaskAnalysis {
	id: string;
	title: string;
	stateKey: string;
	typeKey: string | null;
	priority: number | null;
	dueAt: string | null;
	dueAtFormatted: string | null;
	projectId: string;
	projectName: string;
	link: string;
	workMode: string | null;
	isBlocked: boolean;
	blockedBy: string[];
	supportsGoals: string[];
}

export interface OntologyGoalAnalysis {
	id: string;
	name: string;
	stateKey: string;
	targetDate: string | null;
	targetDaysAway: number | null;
	status: 'on_track' | 'at_risk' | 'behind';
	totalTasks: number;
	completedTasks: number;
	projectId: string;
	projectName: string;
	link: string;
}

// ============================================================================
// DATABASE TABLE TYPES (for new ontology brief tables)
// ============================================================================

export interface OntologyDailyBriefRow {
	id: string;
	user_id: string;
	actor_id: string;
	brief_date: string;
	executive_summary: string;
	llm_analysis: string | null;
	priority_actions: string[];
	metadata: OntologyBriefMetadata;
	generation_status: string;
	generation_error: string | null;
	generation_started_at: string | null;
	generation_completed_at: string | null;
	created_at: string;
	updated_at: string;
}

export interface OntologyProjectBriefRow {
	id: string;
	daily_brief_id: string;
	project_id: string;
	brief_content: string;
	metadata: Record<string, unknown>;
	created_at: string;
	updated_at: string;
}

export interface OntologyBriefEntityRow {
	id: string;
	daily_brief_id: string;
	project_id: string | null;
	entity_kind: string;
	entity_id: string;
	role: string | null;
	created_at: string;
}
