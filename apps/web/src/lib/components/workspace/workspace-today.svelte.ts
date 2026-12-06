// apps/web/src/lib/components/workspace/workspace-today.svelte.ts
//
// The day, held for the Workspace page: the Today section of the sidebar (and the Today side on
// phones) and the sun on the folded strip all read the same one. The page streams the first
// payload in; after that, refresh() re-reads it without reloading the page, so an open project
// card stays put.
import { SvelteSet } from 'svelte/reactivity';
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

/** Call while a component is being set up (it starts the minute clock and the calendar read). */
export function createWorkspaceToday() {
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

	function patch(next: Partial<WorkspaceTodayData>) {
		if (data) data = { ...data, ...next };
	}

	/** The page's streamed payload (first load, and each full reload after). */
	function land(payload: WorkspaceTodayData | null) {
		if (!payload) {
			// Keep the day we already have over a failed re-read.
			if (!data) status = 'failed';
			return;
		}
		data = payload;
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
		get timeline() {
			return timeline;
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
		setWaitingStatus
	};
}

export type WorkspaceToday = ReturnType<typeof createWorkspaceToday>;
