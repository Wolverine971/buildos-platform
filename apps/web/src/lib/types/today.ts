// apps/web/src/lib/types/today.ts
// Shared shapes for the /today agenda feed (server service + client view).
import type { CalendarItem } from '$lib/types/calendar-items';
import type { GoogleCalendarSourceSummary } from '$lib/types/google-calendar-integration';

/**
 * Why a task is on Today. `due_soon` = due yesterday through the next 7 days (not today);
 * `new` = added in the last 3 days with no date this week.
 */
export type TodayTaskBucket = 'due_today' | 'starts_today' | 'due_soon' | 'new' | 'in_progress';
export type TodayFeedDegradedSection = 'events' | 'tasks' | 'overdue';

export interface TodayTask {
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
	/** When the task was added (optional for older callers). */
	created_at?: string | null;
	/** True when the person added it themselves (by hand or through chat), not an agent. */
	created_by_you?: boolean;
	/** True when a teammate added it (in a shared project), not this person or their agents. */
	added_by_someone_else?: boolean;
	/** Calendar days from today to the due date (−1 = yesterday), when it has one. */
	due_in_days?: number | null;
}

export interface TodayProject {
	id: string;
	name: string;
	/** 'workspace' for the person's loose items (shown as "Workspace", never as a project). */
	kind?: 'project' | 'workspace';
	state_key: string;
	/** AI/user "next move" for the project — powers the "what's waiting" empty-agenda state */
	next_step_short: string | null;
	next_step_long: string | null;
	/** False for view-only shares: the reader hides its edit controls. */
	can_write: boolean;
}

export interface TodayFeed {
	/** YYYY-MM-DD in the user's timezone */
	date: string;
	timezone: string;
	dayStart: string;
	dayEnd: string;
	events: CalendarItem[];
	/**
	 * BuildOS events for the calendar strip: this week (from Sunday) and the next. `start` is
	 * that Sunday (YYYY-MM-DD); `startAt`/`endAt` bound the fourteen days as instants.
	 */
	twoWeeks: { start: string; startAt: string; endAt: string; items: CalendarItem[] };
	tasks: TodayTask[];
	overdueCount: number;
	/** Queries that failed while the rest of the feed remained usable. */
	degradedSections: TodayFeedDegradedSection[];
	/** Names for every project the user can see, keyed by project id */
	projectNames: Record<string, string>;
	/** Projects the user can see — drives the readiness-aware empty states */
	projects: TodayProject[];
}

/** One open ask on the Today page: who is waiting on whom, written by the morning brief job. */
export interface TodayWaitingItem {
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
}

/** A task the daily brief has put in "Start here" every morning for days. */
export interface TodayRepeatedSuggestion {
	task_id: string;
	project_id: string;
	project_name: string;
	title: string;
	/** Consecutive briefs that suggested it, ending with the latest one. */
	days: number;
	due_at: string | null;
}

/** Just enough of today's brief for the brief chip to draw itself on first paint. */
export interface TodayBriefChip {
	id: string;
	brief_date: string;
	priority_count: number;
	audio_ready: boolean;
}

export interface TodayAttention {
	waiting: TodayWaitingItem[];
	repeated: TodayRepeatedSuggestion[];
}

export type WhatChangedActorKind = 'you' | 'member' | 'external_agent' | 'agent' | 'system';

/** One collapsed receipt: the latest change to an entity within the window. */
export interface WhatChangedEntry {
	/** id of the newest underlying onto_project_logs row */
	id: string;
	project_id: string;
	project_name: string;
	entity_type: string;
	entity_id: string;
	entity_name: string;
	/** Collapsed verdict for the window: created > deleted > updated */
	action: 'created' | 'updated' | 'deleted' | 'archived' | 'restored';
	change_source: string | null;
	actor_kind: WhatChangedActorKind;
	/** Display label: "You", "BuildOS chat", "Background run", external caller name, member name */
	actor_label: string;
	/** Number of raw log rows collapsed into this entry */
	occurrences: number;
	latest_at: string;
}

export interface WhatChangedFeed {
	/** The clamped window start actually used by the query (ISO) */
	since: string;
	entries: WhatChangedEntry[];
	/** Raw (pre-collapse) log rows seen in the window */
	totalLogCount: number;
	/** True when the raw fetch hit its limit — the window may be incomplete */
	truncated: boolean;
}

/** A connected Google calendar the day reads events from. */
export type TodayCalendarSource = GoogleCalendarSourceSummary & {
	connectionLabel: string;
	emailAddress: string;
};

/** The whole day, as the home screen streams it to the Today section of its sidebar. */
export interface WorkspaceTodayData {
	feed: TodayFeed;
	attention: TodayAttention;
	/** Today's finished brief, slimmed for the brief line; null when there is none yet. */
	briefChip: TodayBriefChip | null;
	/** What happened since `changesSince`; null when that read failed. */
	changes: WhatChangedFeed | null;
	changesSince: string;
	calendarSources: TodayCalendarSource[];
	/** False only when we know no Google Calendar is hooked up. */
	calendarConnected: boolean;
}
