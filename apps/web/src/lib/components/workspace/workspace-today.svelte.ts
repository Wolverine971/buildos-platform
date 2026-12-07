// apps/web/src/lib/components/workspace/workspace-today.svelte.ts
//
// The day, held for the home screen: the Today section of the sidebar (and the Today side on
// phones) and the sun on the folded strip all read the same one. The page streams the first
// payload in; after that, refresh() re-reads it without reloading the page, so an open project
// card stays put.
import { SvelteSet } from 'svelte/reactivity';
import { formatInTimeZone } from 'date-fns-tz';
import { requireApiData } from '$lib/utils/api-client-helpers';
import { fetchConnectedGoogleCalendarEvents } from '$lib/services/calendar-items.service';
import {
	decorateDashboardCalendarItems,
	mapConnectedGoogleEvent,
	mergeDashboardCalendarItems
} from '$lib/services/dashboard-calendar-items';
import { trackLoopEvent } from '$lib/services/loop-telemetry';
import { toastService } from '$lib/stores/toast.store';
import { withoutRemoved } from '$lib/components/projects/desktop/reader-removals.svelte';
import {
	EMPTY_TIMELINE,
	buildTodayTimeline,
	type TodayTimeline
} from '$lib/components/today/today-timeline';
import {
	CLOSE_OUT_PICKS,
	pickTodayFocus,
	timeOfDay,
	type CloseOutAnswer,
	type TodayPick
} from '$lib/components/today/today-picks';
import type { CalendarItem } from '$lib/types/calendar-items';
import type { ConnectedGoogleCalendarEvent } from '$lib/types/google-calendar-integration';
import type {
	TodayAttention,
	TodayFeed,
	TodayTask,
	TodayWaitingItem,
	WhatChangedFeed,
	WorkspaceTodayData
} from '$lib/types/today';

export type WaitingStatus = 'open' | 'resolved' | 'dismissed';

/** What the home screen calls the place loose items live (the sidebar's section name). */
const LOOSE_PLACE_NAME = 'Unsorted';

/**
 * Loose items belong to a hidden "Workspace" project. On the day they say where they are in
 * the screen's own words: "Unsorted", the sidebar section right below Today.
 */
function nameLoosePlace(
	payload: WorkspaceTodayData,
	looseProjectId: string | null | undefined
): WorkspaceTodayData {
	if (!looseProjectId) return payload;
	const rename = <T extends { project_id: string | null; project_name: string | null }>(
		rows: T[]
	): T[] =>
		rows.map((row) =>
			row.project_id === looseProjectId ? { ...row, project_name: LOOSE_PLACE_NAME } : row
		);
	return {
		...payload,
		feed: {
			...payload.feed,
			tasks: rename(payload.feed.tasks),
			projectNames: { ...payload.feed.projectNames, [looseProjectId]: LOOSE_PLACE_NAME }
		},
		attention: { ...payload.attention, waiting: rename(payload.attention.waiting) },
		changes: payload.changes
			? { ...payload.changes, entries: rename(payload.changes.entries) }
			: payload.changes
	};
}

/**
 * Call while a component is being set up (it starts the minute clock and the calendar read).
 * `looseProjectId` reads the id of the project that holds loose items, once the page knows it.
 */
export function createWorkspaceToday({
	looseProjectId
}: { looseProjectId?: () => string | null | undefined } = {}) {
	let data = $state.raw<WorkspaceTodayData | null>(null);
	/** 'loading' until the first payload lands; 'failed' when the day couldn't be read. */
	let status = $state<'loading' | 'ready' | 'failed'>('loading');
	let refreshing = $state(false);
	let nowMs = $state(Date.now());
	// Tasks finished here stay on the day, struck through, until the next full load: the day
	// keeps its shape and the tick can be undone.
	const doneIds = new SvelteSet<string>();
	const pendingDoneIds = new SvelteSet<string>();
	const previousState = new Map<string, string>();
	const settledWaiting = new SvelteSet<string>();
	let googleEvents = $state.raw<ConnectedGoogleCalendarEvent[]>([]);
	let calendarRead = $state<'idle' | 'pending' | 'done' | 'failed'>('idle');
	let calendarReadTick = $state(0);
	let shownTracked = false;

	$effect(() => {
		const timer = setInterval(() => (nowMs = Date.now()), 60_000);
		return () => clearInterval(timer);
	});

	const feed = $derived(data?.feed ?? null);
	const sources = $derived(data?.calendarSources ?? []);
	const sourceLookup = $derived(new Map(sources.map((source) => [source.id, source] as const)));

	// Connected Google calendars are read once the day is up, so a slow provider never holds
	// it back. Re-read only for a new two-week window or when asked (the refresh button).
	const windowStart = $derived(feed?.twoWeeks?.startAt ?? null);
	const windowEnd = $derived(feed?.twoWeeks?.endAt ?? null);
	const hasSources = $derived(sources.length > 0);
	$effect(() => {
		void calendarReadTick;
		const start = windowStart;
		const end = windowEnd;
		if (!start || !end || !hasSources) return;
		let stale = false;
		calendarRead = 'pending';
		fetchConnectedGoogleCalendarEvents({ start, end, maxResults: 500 })
			.then((payload) => {
				if (stale) return;
				googleEvents = payload.events ?? [];
				calendarRead = 'done';
			})
			.catch((error) => {
				// BuildOS events still show; the day just lacks the Google ones.
				console.warn('[Workspace] Could not read connected calendars:', error);
				if (!stale) calendarRead = 'failed';
			});
		return () => {
			stale = true;
		};
	});

	const calendarItems = $derived.by<CalendarItem[]>(() => {
		if (!feed?.twoWeeks) return feed?.events ?? [];
		const fromGoogle = googleEvents
			.map((event) => mapConnectedGoogleEvent(event, sourceLookup))
			.filter((item): item is CalendarItem => item !== null);
		return decorateDashboardCalendarItems(
			mergeDashboardCalendarItems(feed.twoWeeks.items, fromGoogle),
			sourceLookup
		);
	});

	const timeline = $derived.by<TodayTimeline>(() =>
		feed
			? buildTodayTimeline({
					feed,
					tasks: withoutRemoved(feed.tasks),
					items: calendarItems,
					changes: data?.changes ?? null,
					nowMs
				})
			: EMPTY_TIMELINE
	);
	const waiting = $derived(
		(data?.attention.waiting ?? []).filter((item) => !settledWaiting.has(item.id))
	);

	// ---------- Start here: the one best next thing ----------
	// Plain rules, no model (today-picks.ts): due soonest, what starts today, someone waiting
	// on you, what you just added. "Skip" moves to the next pick for this visit.
	const skippedPicks = new SvelteSet<string>();
	const picks = $derived.by<TodayPick[]>(() => {
		if (!feed) return [];
		const zone = feed.timezone;
		return pickTodayFocus({
			tasks: withoutRemoved(feed.tasks),
			waiting,
			doneIds,
			weekdayOf: (dueAt) => {
				const date = new Date(dueAt);
				return Number.isNaN(date.getTime()) ? null : formatInTimeZone(date, zone, 'EEE');
			}
		});
	});
	const startHere = $derived(picks.find((pick) => !skippedPicks.has(pick.key)) ?? null);

	function skipStartHere() {
		if (!startHere) return;
		trackLoopEvent('loop_decision_made', 'today', {
			source_type: 'start_here',
			action: 'skip',
			kind: startHere.kind,
			project_id: startHere.projectId
		});
		skippedPicks.add(startHere.key);
		// Past the last pick: start over from the first.
		if (picks.every((pick) => skippedPicks.has(pick.key))) skippedPicks.clear();
	}

	// Start here is that task's line, moved up: it doesn't also sit in the list below.
	const shownTimeline = $derived.by<TodayTimeline>(() => {
		const taskId = startHere?.task?.id;
		if (!taskId) return timeline;
		return {
			...timeline,
			ahead: timeline.ahead.filter(
				(row) => !(row.kind === 'task' && row.task?.id === taskId)
			),
			tasks: timeline.tasks.filter((line) => line.task.id !== taskId)
		};
	});

	// ---------- Evening close-out ----------
	// From 5pm (the person's clock) the day ends with one line, "Close out the day", until
	// it has been done. Done-for-today is remembered in this browser only.
	const dayPart = $derived(
		feed ? timeOfDay(Number(formatInTimeZone(new Date(nowMs), feed.timezone, 'H'))) : 'morning'
	);
	let closedOutDate = $state<string | null>(null);
	const closeOutKey = (date: string) => `buildos:today:closeout-done:${date}`;
	$effect(() => {
		const date = feed?.date;
		if (!date) return;
		try {
			if (localStorage.getItem(closeOutKey(date)) === '1') closedOutDate = date;
		} catch {
			// Storage unavailable: the line just shows again after a reload.
		}
	});
	const closeOutPicks = $derived(picks.slice(0, CLOSE_OUT_PICKS));
	const closeOutDue = $derived(
		dayPart === 'evening' && closeOutPicks.length > 0 && closedOutDate !== feed?.date
	);

	function markClosedOut() {
		const date = feed?.date;
		if (!date) return;
		closedOutDate = date;
		try {
			localStorage.setItem(closeOutKey(date), '1');
		} catch {
			// Storage unavailable: remembered until reload.
		}
	}

	/** What BuildOS saw today, for the top of the close-out: your changes, then each agent's. */
	async function loadSeenToday(): Promise<{ you: number; agents: string[] }> {
		if (!feed) return { you: 0, agents: [] };
		try {
			const response = await fetch(
				`/api/today/changes?since=${encodeURIComponent(feed.dayStart)}`
			);
			const result = await requireApiData<{ feed: WhatChangedFeed }>(response);
			const entries = result.feed.entries;
			// BuildOS chat is the person talking; connected agents (Claude Code, Codex) are not.
			const you = entries.filter(
				(entry) => entry.actor_kind === 'you' || entry.actor_kind === 'agent'
			).length;
			const byAgent = new Map<string, { count: number; projects: Set<string> }>();
			for (const entry of entries) {
				if (entry.actor_kind !== 'external_agent' && entry.actor_kind !== 'member')
					continue;
				const row = byAgent.get(entry.actor_label) ?? { count: 0, projects: new Set() };
				row.count += 1;
				row.projects.add(entry.project_name);
				byAgent.set(entry.actor_label, row);
			}
			const agents = [...byAgent].map(
				([label, row]) =>
					`${label}: ${row.count} change${row.count === 1 ? '' : 's'} in ${[...row.projects].slice(0, 3).join(', ')}`
			);
			return { you, agents };
		} catch {
			return { you: 0, agents: [] };
		}
	}

	async function taskRequest(taskId: string, method: 'PATCH' | 'DELETE', body: object) {
		try {
			const response = await fetch(`/api/onto/tasks/${taskId}`, {
				method,
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body)
			});
			return response.ok;
		} catch {
			return false;
		}
	}

	/** Save the close-out's answers. Returns how many changes were saved. */
	async function applyCloseOut(
		answers: { pick: TodayPick; answer: CloseOutAnswer }[]
	): Promise<number> {
		let saved = 0;
		for (const { pick, answer } of answers) {
			if (answer === 'not_today') continue;
			let ok = false;
			if (answer === 'done') {
				if (pick.task) {
					ok =
						doneIds.has(pick.task.id) ||
						(await taskRequest(pick.task.id, 'PATCH', { state_key: 'done' }));
					if (ok) doneIds.add(pick.task.id);
				}
				if (pick.waiting) ok = (await setWaitingStatus(pick.waiting, 'resolved')) || ok;
			} else if (answer === 'progress') {
				if (pick.task)
					ok = await taskRequest(pick.task.id, 'PATCH', { state_key: 'in_progress' });
			} else if (answer === 'let_go') {
				if (pick.task) ok = await taskRequest(pick.task.id, 'DELETE', { archive: true });
				else if (pick.waiting) ok = await setWaitingStatus(pick.waiting, 'dismissed');
			}
			if (ok) saved += 1;
		}
		const wanted = answers.filter((entry) => entry.answer !== 'not_today').length;
		trackLoopEvent('loop_decision_made', 'today', {
			source_type: 'close_out',
			action: 'apply',
			answered_count: answers.length,
			saved_count: saved
		});
		if (saved < wanted) toastService.error('Some changes didn’t save. Try those again.');
		else markClosedOut();
		void refresh();
		return saved;
	}

	function patch(next: Partial<WorkspaceTodayData>) {
		if (data) data = nameLoosePlace({ ...data, ...next }, looseProjectId?.());
	}

	/** The page's streamed payload (first load, and each full reload after). */
	function land(payload: WorkspaceTodayData | null) {
		if (!payload) {
			// Keep the day we already have over a failed re-read.
			if (!data) status = 'failed';
			return;
		}
		data = nameLoosePlace(payload, looseProjectId?.());
		status = 'ready';
		doneIds.clear();
		settledWaiting.clear();
		if (!shownTracked) {
			shownTracked = true;
			trackLoopEvent('loop_surface_shown', 'today', {
				loaded: true,
				host: 'workspace',
				event_count: payload.feed.events.length,
				task_count: payload.feed.tasks.length,
				overdue_count: payload.feed.overdueCount,
				project_count: payload.feed.projects.length,
				change_count: payload.changes?.entries.length ?? 0
			});
		}
	}

	let refreshSeq = 0;
	/** Re-read the day in place. `calendars` also asks Google again (the refresh button). */
	async function refresh({ calendars = false }: { calendars?: boolean } = {}) {
		if (!data) return;
		const seq = ++refreshSeq;
		refreshing = true;
		if (calendars) calendarReadTick += 1;
		const since = data.changesSince;
		try {
			const [day, changed] = await Promise.all([
				fetch('/api/today').then((response) =>
					requireApiData<{ feed: TodayFeed; attention?: TodayAttention }>(
						response,
						'Failed to refresh your day'
					)
				),
				fetch(`/api/today/changes?since=${encodeURIComponent(since)}`)
					.then((response) => requireApiData<{ feed: WhatChangedFeed }>(response))
					.catch(() => null)
			]);
			if (seq !== refreshSeq) return;
			patch({
				feed: day.feed,
				...(day.attention ? { attention: day.attention } : {}),
				...(changed ? { changes: changed.feed } : {})
			});
		} catch {
			if (calendars) toastService.error('Could not refresh your day');
		} finally {
			if (seq === refreshSeq) refreshing = false;
		}
	}

	async function toggleDone(task: TodayTask) {
		if (pendingDoneIds.has(task.id)) return;
		const markingDone = !doneIds.has(task.id);
		pendingDoneIds.add(task.id);
		if (markingDone) {
			previousState.set(task.id, task.state_key);
			doneIds.add(task.id);
		} else {
			doneIds.delete(task.id);
		}
		try {
			const response = await fetch(`/api/onto/tasks/${task.id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					state_key: markingDone ? 'done' : (previousState.get(task.id) ?? 'todo')
				})
			});
			if (!response.ok) throw new Error(`Task update failed (${response.status})`);
			trackLoopEvent('loop_decision_made', 'today', {
				source_type: 'task',
				action: markingDone ? 'done' : 'undo_done',
				source_ref_id: task.id,
				project_id: task.project_id,
				bucket: task.bucket
			});
			return true;
		} catch {
			if (markingDone) doneIds.delete(task.id);
			else doneIds.add(task.id);
			toastService.error('Could not update the task');
			return false;
		} finally {
			pendingDoneIds.delete(task.id);
		}
	}

	async function setWaitingStatus(item: TodayWaitingItem, next: WaitingStatus): Promise<boolean> {
		if (next === 'open') settledWaiting.delete(item.id);
		else settledWaiting.add(item.id);
		try {
			const response = await fetch(`/api/today/waiting/${item.id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ status: next })
			});
			if (!response.ok) throw new Error(`Waiting update failed (${response.status})`);
			trackLoopEvent('loop_decision_made', 'today', {
				source_type: 'waiting_item',
				action: next,
				source_ref_id: item.id,
				direction: item.direction
			});
			return true;
		} catch {
			if (next === 'open') settledWaiting.add(item.id);
			else settledWaiting.delete(item.id);
			toastService.error('Could not update that');
			return false;
		}
	}

	return {
		get status() {
			return status;
		},
		get refreshing() {
			return refreshing;
		},
		get feed() {
			return feed;
		},
		get briefChip() {
			return data?.briefChip;
		},
		/** The day's lines, without the task that Start here has moved up. */
		get timeline() {
			return shownTimeline;
		},
		/** The one best next thing, or null when nothing qualifies. */
		get startHere() {
			return startHere;
		},
		/** Whether Skip has anywhere to go. */
		get canSkipStartHere() {
			return picks.length > 1;
		},
		/** True from 5pm until today's close-out is done, when there is something to check off. */
		get closeOutDue() {
			return closeOutDue;
		},
		/** The few picks the close-out asks about (it stays a 30-second check). */
		get closeOutPicks() {
			return closeOutPicks;
		},
		/** Every open ask, including ones acted on this visit (their rows keep an Undo). */
		get waitingAll() {
			return data?.attention.waiting ?? [];
		},
		/** Open asks not yet acted on this visit. */
		get waiting() {
			return waiting;
		},
		get nowMs() {
			return nowMs;
		},
		get overdueCount() {
			return feed?.overdueCount ?? 0;
		},
		/** False only when we know no Google Calendar is hooked up. */
		get calendarConnected() {
			return data?.calendarConnected ?? true;
		},
		/** Still hearing back from connected calendars: the day may gain events. */
		get calendarsLoading() {
			return hasSources && calendarRead === 'pending';
		},
		get calendarsFailed() {
			return hasSources && calendarRead === 'failed';
		},
		isDone: (taskId: string) => doneIds.has(taskId),
		isSaving: (taskId: string) => pendingDoneIds.has(taskId),
		land,
		refresh,
		toggleDone,
		setWaitingStatus,
		skipStartHere,
		loadSeenToday,
		applyCloseOut,
		markClosedOut
	};
}

export type WorkspaceToday = ReturnType<typeof createWorkspaceToday>;
