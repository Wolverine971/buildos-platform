// apps/web/src/lib/components/today/today-timeline.ts
//
// The day as one line, for the Today section of the Workspace sidebar: what already happened
// (Earlier), where the clock is (Now), what is left today, and the next seven days (Coming up).
// Pure rules, no requests.
import { formatInTimeZone } from 'date-fns-tz';
import { getDateOnlyCalendarDate, type DateOnlyBoundary } from '$lib/utils/date-only-semantics';
import type { CalendarItem } from '$lib/types/calendar-items';
import type { TodayFeed, TodayTask, WhatChangedEntry, WhatChangedFeed } from '$lib/types/today';
import {
	buildTwoWeeks,
	compactTime,
	itemDaySpan,
	shiftDate,
	type TwoWeekEvent
} from './today-two-weeks';

const HOUR_MS = 60 * 60 * 1000;
/** Changes closer together than this, by the same actor in the same project, read as one burst. */
const BURST_GAP_MS = 15 * 60 * 1000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/** Days after today that Coming up covers (the feed's "due soon" reaches this far too). */
export const COMING_UP_DAYS = 7;

/** One timed line of today: a calendar event, or a task with a clock time. */
export interface TimelineRow {
	key: string;
	kind: 'event' | 'task';
	title: string;
	/** "2:30p". */
	time: string;
	startMs: number;
	/** Events only: when it ends (an hour after the start when the calendar doesn't say). */
	endMs: number | null;
	/** "30m", "1h 30m" for an event with an end. */
	length: string | null;
	/** The task itself, or the task this event is time for. */
	task: TodayTask | null;
	event: CalendarItem | null;
	projectId: string | null;
	projectName: string | null;
	/** Tasks: "due" or "starts", what the clock time means. */
	note: string | null;
	/** Opens the event where it lives (Google Calendar). */
	href: string | null;
}

/** An all-day event (or one carried over from an earlier day). */
export interface AllDayRow {
	key: string;
	title: string;
	projectId: string | null;
	projectName: string | null;
	task: TodayTask | null;
	href: string | null;
}

/**
 * Something that already happened: a finished event, or a change someone made. A burst of
 * changes (the same person or agent doing the same thing in one project, minutes apart) is one
 * line: `entry` is the newest and `burst` holds them all, oldest first.
 */
export type EarlierItem =
	| { kind: 'event'; key: string; atMs: number; row: TimelineRow }
	| {
			kind: 'change';
			key: string;
			atMs: number;
			entry: WhatChangedEntry;
			burst: WhatChangedEntry[];
			when: string;
	  };

export interface TaskLine {
	task: TodayTask;
	/** "due today", "was due yesterday", "starts today", "in progress". */
	note: string;
}

export interface ComingDay {
	/** YYYY-MM-DD */
	date: string;
	/** "Tomorrow", then "Tue", "Wed"... */
	label: string;
	/** "Dec 8" */
	dateLabel: string;
	events: TwoWeekEvent[];
	tasks: TodayTask[];
}

export interface TodayTimeline {
	allDay: AllDayRow[];
	/** Oldest first, so the newest sits right above Now. */
	earlier: EarlierItem[];
	/** Happening now and later today, in clock order. A timed task stays here until it's done. */
	ahead: TimelineRow[];
	/** Today's tasks with no clock time, then the ones in progress. */
	tasks: TaskLine[];
	coming: ComingDay[];
	/** The next thing with a start time still ahead (the folded strip shows its time). */
	next: TimelineRow | null;
}

export const EMPTY_TIMELINE: TodayTimeline = {
	allDay: [],
	earlier: [],
	ahead: [],
	tasks: [],
	coming: [],
	next: null
};

function lengthLabel(startMs: number, endMs: number | null): string | null {
	if (endMs === null || endMs <= startMs) return null;
	const minutes = Math.round((endMs - startMs) / 60_000);
	if (minutes >= 24 * 60) return null;
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	if (hours === 0) return `${rest}m`;
	return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

function externalLink(item: CalendarItem): string | null {
	const link = item.props?.external_link;
	return typeof link === 'string' && /^https:\/\//i.test(link) ? link : null;
}

/** When a past moment happened, short: "9:10a" today, "Fri" this week, "Dec 2" before that. */
export function earlierWhen(iso: string, today: string, timezone: string): string {
	const at = new Date(iso);
	if (Number.isNaN(at.getTime())) return '';
	const day = formatInTimeZone(at, timezone, 'yyyy-MM-dd');
	if (day === today) return compactTime(at, timezone);
	if (day === shiftDate(today, -1)) return 'Yest';
	if (day > shiftDate(today, -7)) return formatInTimeZone(at, timezone, 'EEE');
	return formatInTimeZone(at, timezone, 'MMM d');
}

/** True while an event row is going on. */
export function rowIsCurrent(row: TimelineRow, nowMs: number): boolean {
	return row.kind === 'event' && row.startMs <= nowMs && (row.endMs ?? row.startMs) > nowMs;
}

export function buildTodayTimeline({
	feed,
	tasks,
	items,
	changes,
	nowMs
}: {
	feed: TodayFeed;
	/** The feed's tasks, minus anything archived or deleted this visit. */
	tasks: readonly TodayTask[];
	/** Two weeks of calendar items, connected calendars merged in (defaults to the feed's own). */
	items?: readonly CalendarItem[];
	changes: WhatChangedFeed | null;
	nowMs: number;
}): TodayTimeline {
	const { timezone, date: today } = feed;
	const calendarItems = items ?? feed.twoWeeks?.items ?? feed.events;
	const taskById = new Map(tasks.map((task) => [task.id, task]));
	const projectName = (id: string | null) => (id ? (feed.projectNames[id] ?? null) : null);
	const hasClockTime = (iso: string, boundary: DateOnlyBoundary) =>
		getDateOnlyCalendarDate(iso, boundary, timezone) === null;

	// ---- Today's events ----
	const allDay: AllDayRow[] = [];
	const timed: TimelineRow[] = [];
	const scheduledTaskIds = new Set<string>();
	const seen = new Set<string>();
	for (const item of calendarItems) {
		if (item.item_type !== 'event' || item.state_key === 'cancelled') continue;
		if (seen.has(item.calendar_item_id)) continue;
		const span = itemDaySpan(item, timezone);
		if (!span || span.first > today || span.last < today) continue;
		seen.add(item.calendar_item_id);
		const task = item.task_id ? (taskById.get(item.task_id) ?? null) : null;
		if (task) scheduledTaskIds.add(task.id);
		const title = item.title?.trim() || 'Untitled event';
		const base = {
			title,
			task,
			projectId: item.project_id ?? task?.project_id ?? null,
			projectName: projectName(item.project_id) ?? task?.project_name ?? null,
			href: externalLink(item)
		};
		const startMs = Date.parse(item.start_at);
		const isAllDay =
			Boolean(item.all_day) ||
			DATE_ONLY.test(item.start_at) ||
			span.first < today ||
			!Number.isFinite(startMs);
		if (isAllDay) {
			allDay.push({ key: `allday-${item.calendar_item_id}`, ...base });
			continue;
		}
		const rawEnd = item.end_at ? Date.parse(item.end_at) : Number.NaN;
		const knownEnd = Number.isFinite(rawEnd) && rawEnd > startMs ? rawEnd : null;
		timed.push({
			key: `event-${item.calendar_item_id}`,
			kind: 'event',
			time: compactTime(new Date(startMs), timezone),
			startMs,
			endMs: knownEnd ?? startMs + HOUR_MS,
			length: lengthLabel(startMs, knownEnd),
			event: item,
			note: null,
			...base
		});
	}

	// ---- Today's tasks ----
	const lines: TaskLine[] = [];
	const inProgress: TaskLine[] = [];
	const comingTasks = new Map<string, TodayTask[]>();
	for (const task of tasks) {
		if (scheduledTaskIds.has(task.id)) continue;
		const timedAt =
			task.bucket === 'due_today' && task.due_at && hasClockTime(task.due_at, 'end')
				? { at: task.due_at, note: 'due' }
				: task.bucket === 'starts_today' &&
					  task.start_at &&
					  hasClockTime(task.start_at, 'start')
					? { at: task.start_at, note: 'starts' }
					: null;
		if (timedAt) {
			const startMs = Date.parse(timedAt.at);
			timed.push({
				key: `task-${task.id}`,
				kind: 'task',
				title: task.title,
				time: compactTime(new Date(startMs), timezone),
				startMs,
				endMs: null,
				length: null,
				task,
				event: null,
				projectId: task.project_id,
				projectName: task.project_name,
				note: timedAt.note,
				href: null
			});
		} else if (task.bucket === 'due_today') {
			lines.push({ task, note: 'due today' });
		} else if (task.bucket === 'starts_today') {
			lines.push({ task, note: 'starts today' });
		} else if (task.bucket === 'due_soon') {
			const days = task.due_in_days ?? null;
			if (days !== null && days < 0) {
				lines.push({ task, note: 'was due yesterday' });
			} else if (days !== null && days >= 1 && days <= COMING_UP_DAYS) {
				const date = shiftDate(today, days);
				const list = comingTasks.get(date);
				if (list) list.push(task);
				else comingTasks.set(date, [task]);
			}
		} else if (task.bucket === 'in_progress' || task.state_key === 'in_progress') {
			// The feed files a task added in the last few days under 'new' even when it is
			// already being worked on; on the day it is still work in progress.
			inProgress.push({ task, note: 'in progress' });
		}
		// Any other 'new' task (added lately, no date) isn't a line of the day: Earlier already
		// shows it arriving.
	}
	timed.sort((a, b) => a.startMs - b.startMs || a.title.localeCompare(b.title));
	const byTitle = (a: TaskLine, b: TaskLine) => a.task.title.localeCompare(b.task.title);
	const noteOrder = ['was due yesterday', 'due today', 'starts today'];
	lines.sort((a, b) => noteOrder.indexOf(a.note) - noteOrder.indexOf(b.note) || byTitle(a, b));
	inProgress.sort(byTitle);

	// ---- Earlier: finished events and what changed, oldest first ----
	const earlier: EarlierItem[] = [];
	const ahead: TimelineRow[] = [];
	for (const row of timed) {
		if (row.kind === 'event' && (row.endMs ?? row.startMs) <= nowMs) {
			earlier.push({ kind: 'event', key: row.key, atMs: row.startMs, row });
		} else {
			ahead.push(row);
		}
	}
	for (const entry of changes?.entries ?? []) {
		const atMs = Date.parse(entry.latest_at);
		if (!Number.isFinite(atMs)) continue;
		earlier.push({
			kind: 'change',
			key: `change-${entry.id}`,
			atMs,
			entry,
			burst: [entry],
			when: earlierWhen(entry.latest_at, today, timezone)
		});
	}
	earlier.sort((a, b) => a.atMs - b.atMs);
	// Fold each burst into its newest change, so twelve edits by one agent are one line.
	const folded: EarlierItem[] = [];
	for (const item of earlier) {
		const last = folded[folded.length - 1];
		if (
			item.kind === 'change' &&
			last?.kind === 'change' &&
			last.entry.actor_label === item.entry.actor_label &&
			last.entry.project_id === item.entry.project_id &&
			last.entry.action === item.entry.action &&
			item.atMs - last.atMs <= BURST_GAP_MS
		) {
			folded[folded.length - 1] = { ...item, burst: [...last.burst, item.entry] };
		} else {
			folded.push(item);
		}
	}

	// ---- Coming up: the next seven days that hold something ----
	const coming: ComingDay[] = [];
	const days = feed.twoWeeks
		? buildTwoWeeks({ start: feed.twoWeeks.start, today, timezone, items: calendarItems })
		: [];
	const eventsByDate = new Map(days.map((day) => [day.date, day.events] as const));
	for (let offset = 1; offset <= COMING_UP_DAYS; offset += 1) {
		const date = shiftDate(today, offset);
		const events = eventsByDate.get(date) ?? [];
		const dueTasks = (comingTasks.get(date) ?? []).sort((a, b) =>
			a.title.localeCompare(b.title)
		);
		if (events.length === 0 && dueTasks.length === 0) continue;
		const noon = new Date(`${date}T12:00:00Z`);
		coming.push({
			date,
			label: offset === 1 ? 'Tomorrow' : formatInTimeZone(noon, 'UTC', 'EEE'),
			dateLabel: formatInTimeZone(noon, 'UTC', 'MMM d'),
			events,
			tasks: dueTasks
		});
	}

	return {
		allDay,
		earlier: folded,
		ahead,
		tasks: [...lines, ...inProgress],
		coming,
		next: ahead.find((row) => row.startMs > nowMs) ?? null
	};
}
