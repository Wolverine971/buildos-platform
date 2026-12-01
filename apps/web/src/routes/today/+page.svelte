<!-- apps/web/src/routes/today/+page.svelte -->
<script lang="ts">
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import { onMount, tick, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { MediaQuery } from 'svelte/reactivity';
	import { getSupabaseContext } from '$lib/supabase/context';
	import ActivationReceipt from '$lib/components/onboarding-v3/ActivationReceipt.svelte';
	import ProjectCreationRecovery from '$lib/components/agent/ProjectCreationRecovery.svelte';
	import type { ProjectCreationConversation } from '$lib/components/agent/project-creation-recovery';
	import {
		readOnboardingDraft,
		writeOnboardingDraft,
		type ActivationPacket
	} from '$lib/utils/onboarding-state';
	import type { DataMutationSummary } from '$lib/components/agent/agent-chat.types';
	import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
	import type { ChatContextType, ProjectFocus } from '@buildos/shared-types';
	import type { PageData } from './$types';

	import Button from '$lib/components/ui/Button.svelte';
	import TextareaWithVoice from '$lib/components/ui/TextareaWithVoice.svelte';
	import TodayAgendaRow from '$lib/components/today/TodayAgendaRow.svelte';
	import TodayTaskGroups from '$lib/components/today/TodayTaskGroups.svelte';
	import WhatChangedSection from '$lib/components/today/WhatChangedSection.svelte';
	import TodayPickCard from '$lib/components/today/TodayPickCard.svelte';
	import TodayTwoWeeks from '$lib/components/today/TodayTwoWeeks.svelte';
	import { buildTwoWeeks } from '$lib/components/today/today-two-weeks';
	import {
		decorateDashboardCalendarItems,
		mapConnectedGoogleEvent,
		mergeDashboardCalendarItems
	} from '$lib/services/dashboard-calendar-items';
	import { fetchConnectedGoogleCalendarEvents } from '$lib/services/calendar-items.service';
	import type { ConnectedGoogleCalendarEvent } from '$lib/types/google-calendar-integration';
	import TodayWaitingSection from '$lib/components/today/TodayWaitingSection.svelte';
	import TodayCloseOut from '$lib/components/today/TodayCloseOut.svelte';
	import TodayRepeatedSuggestions from '$lib/components/today/TodayRepeatedSuggestions.svelte';
	import {
		dueWords,
		pickTodayFocus,
		timeOfDay,
		type CloseOutAnswer,
		type RepeatedChoice,
		type TodayPick
	} from '$lib/components/today/today-picks';
	import DashboardBriefWidget from '$lib/components/dashboard/DashboardBriefWidget.svelte';
	import { ensureTodaysBrief } from '$lib/services/ensure-today-brief';
	import { briefChatSessionStore } from '$lib/stores/briefChatSession.store';
	import type { DailyBrief } from '$lib/types/daily-brief';
	import {
		loadAgentChatModal,
		warmAgentChatModal
	} from '$lib/components/agent/load-agent-chat-modal';
	import { prepareEntityModalData } from '$lib/components/project/entity-modal-data';
	import ReaderPanes from '$lib/components/projects/desktop/ReaderPanes.svelte';
	import type {
		ChatScope,
		ReaderItem,
		ReaderKind
	} from '$lib/components/projects/desktop/reader-model';
	import { todayTaskOrder } from '$lib/components/today/today-task-order';
	import { withoutRemoved } from '$lib/components/projects/desktop/reader-removals.svelte';
	import {
		AlertCircle,
		ArrowUpRight,
		Calendar,
		Inbox,
		LayoutGrid,
		MessageCircle,
		RefreshCcw,
		Send,
		Sparkles,
		StickyNote
	} from '$lib/icons/lucide';
	import { requireApiData } from '$lib/utils/api-client-helpers';
	import { aiInboxPerformance } from '$lib/utils/ai-inbox-performance';
	import { getDateOnlyCalendarDate, type DateOnlyBoundary } from '$lib/utils/date-only-semantics';
	import { isActiveFacing } from '$lib/config/project-states';
	import { trackLoopEvent } from '$lib/services/loop-telemetry';
	import { toastService } from '$lib/stores/toast.store';
	import type { CalendarItem } from '$lib/types/calendar-items';
	import type {
		TodayAttention,
		TodayFeed,
		TodayRepeatedSuggestion,
		TodayTask,
		TodayWaitingItem,
		WhatChangedEntry,
		WhatChangedFeed
	} from '$lib/types/today';

	let { data }: { data: PageData } = $props();

	// Intentional: server load seeds the state once; client-side refresh() owns updates
	// afterwards.
	// svelte-ignore state_referenced_locally
	let feed = $state<TodayFeed | null>(data.feed);
	// svelte-ignore state_referenced_locally
	let attention = $state<TodayAttention | null>(data.attention ?? null);
	let refreshing = $state(false);
	let inboxCount = $state(0);
	let changesFeed = $state<WhatChangedFeed | null>(null);
	let changesSince = $state<string | null>(null);

	// Session-local done tracking: tasks stay visible with a strike-through so the
	// day keeps its shape (and the action can be undone) until the next refresh.
	let doneIds = $state<Set<string>>(new Set());
	let pendingDoneIds = $state<Set<string>>(new Set());
	const prevStateById = new Map<string, string>();

	let nowMs = $state(Date.now());
	$effect(() => {
		const timer = setInterval(() => {
			nowMs = Date.now();
		}, 60_000);
		return () => clearInterval(timer);
	});

	// Lazy-mounted modals
	let AgentChatModalComponent = $state<any>(null);
	let chatOpen = $state(false);
	let chatConfig = $state<{
		contextType?: ChatContextType;
		entityId?: string;
		sessionId?: string;
		focus?: ProjectFocus | null;
		draft?: string | null;
		autoSend?: boolean;
	}>({});

	// Quick capture: "what changed?" text handed to the agent chat, which
	// structures it into project updates (the receipts section shows the result).
	const savedCapture = untrack(() =>
		readOnboardingDraft<{
			text: string;
			projectId?: string;
			source?: string;
			creationSessionId?: string;
			conversation?: ProjectCreationConversation;
			submittedSource?: string;
		}>(data.user.id, 'today-capture')
	);
	let captureText = $state(savedCapture?.text ?? '');
	let creationSessionId = $state<string | null>(savedCapture?.creationSessionId ?? null);
	let submittedSource = $state(savedCapture?.submittedSource ?? '');
	let captureVoiceRecording = $state(false);
	let captureVoiceFinishing = $state(false);
	// Recording or still firming up the transcript: the text isn't final yet.
	const captureVoiceBusy = $derived(captureVoiceRecording || captureVoiceFinishing);
	let captureLoading = $state(false);
	let captureError = $state<string | null>(null);
	let submittedCapture: { text: string; first: boolean } | null = null;
	let activationId = $state<string | null>(savedCapture?.projectId ?? null);
	let conversation = $state<ProjectCreationConversation | undefined>(savedCapture?.conversation);
	const receiptConversation = $derived(
		conversation && conversation.projectId === (activationId ?? data.activatedProjectId)
			? conversation
			: undefined
	);
	let activationSource = $state(savedCapture?.source ?? '');
	let activationPacket = $state<ActivationPacket | null>(null);
	let activationLoading = $state(false);
	let activationError = $state<string | null>(null);
	const activationProject = $derived(
		feed?.projects.find(
			(project) => project.id === (activationId ?? data.activatedProjectId)
		) ?? (activationPacket?.project.id === activationId ? activationPacket.project : null)
	);
	$effect(() => {
		writeOnboardingDraft(data.user.id, 'today-capture', {
			text: captureText,
			projectId: activationId,
			source: activationSource,
			creationSessionId,
			conversation,
			submittedSource
		});
	});
	onMount(() => {
		if (activationId) void loadActivationReceipt();
	});

	async function loadActivationReceipt() {
		if (!activationId) return;
		activationLoading = true;
		activationError = null;
		try {
			const response = await fetch(`/api/onto/projects/${activationId}/activation-packet`, {
				cache: 'no-store'
			});
			const result = await response.json();
			if (!response.ok || !result?.success)
				throw new Error('Please retry to see what BuildOS created.');
			activationPacket = result.data;
		} catch (error) {
			activationError = error instanceof Error ? error.message : 'Please retry the summary.';
		} finally {
			activationLoading = false;
		}
	}

	async function prepareCapture(text: string, first: boolean): Promise<boolean> {
		if (creationSessionId) {
			await resumeCreation();
			return false;
		}
		if (!text || captureVoiceBusy || captureLoading || chatOpen) return false;
		captureLoading = true;
		captureError = null;
		try {
			await ensureChatModal();
			submittedCapture = { text, first };
			if (first) submittedSource = text;
			return true;
		} catch {
			captureError = 'Chat couldn’t be opened. Your words are saved here; try again.';
			return false;
		} finally {
			captureLoading = false;
		}
	}

	// Today's brief: the same chip and modals as the Projects Today row. The page also starts
	// today's brief on open (shared helper: one request per tab and day, even if the chip and
	// Projects ask too).
	const supabase = getSupabaseContext();
	const briefUser = $derived({
		id: data.user.id,
		email: data.user.email,
		is_admin: data.user.is_admin,
		timezone: data.user.timezone
	});
	let DailyBriefModalComponent = $state<any>(null);
	let BriefChatModalComponent = $state<any>(null);
	let briefModalBrief = $state<DailyBrief | null>(null);
	let briefChatBrief = $state<DailyBrief | null>(null);
	let briefChatSessionId = $state<string | null>(null);

	function preloadBriefModals() {
		void Promise.allSettled([
			import('$lib/components/briefs/DailyBriefModal.svelte').then((module) => {
				DailyBriefModalComponent ??= module.default;
			}),
			import('$lib/components/briefs/BriefChatModal.svelte').then((module) => {
				BriefChatModalComponent ??= module.default;
			})
		]);
	}

	async function openBrief(brief: DailyBrief) {
		try {
			DailyBriefModalComponent ??= (
				await import('$lib/components/briefs/DailyBriefModal.svelte')
			).default;
		} catch {
			toastService.error('Could not open the brief');
			return;
		}
		briefModalBrief = brief;
		trackLoopEvent('loop_surface_opened', 'today', {
			source_type: 'daily_brief',
			source_ref_id: brief.id
		});
	}

	async function openBriefChat(brief: DailyBrief) {
		briefModalBrief = null;
		try {
			BriefChatModalComponent ??= (
				await import('$lib/components/briefs/BriefChatModal.svelte')
			).default;
		} catch {
			toastService.error('Could not open the brief chat');
			return;
		}
		briefChatSessionId = briefChatSessionStore.get(brief.id);
		briefChatBrief = brief;
	}

	function handleBriefChatClose(summary?: DataMutationSummary) {
		if (briefChatBrief && summary?.sessionId) {
			briefChatSessionStore.set(briefChatBrief.id, summary.sessionId);
		}
		briefChatBrief = null;
		briefChatSessionId = null;
		if (summary?.hasChanges) {
			refresh();
			loadChanges();
		}
	}

	let InboxModalComponent = $state<any>(null);
	let inboxOpen = $state(false);
	let OverdueModalComponent = $state<any>(null);
	let overdueOpen = $state(false);

	// Tasks open in the reader the project page uses: a sheet over the day on phones,
	// beside the day's list on wider screens. Prev/Next walk the day in page order.
	type PanesApi = {
		open: (item: ReaderItem) => void;
		openChat: (scope: ChatScope) => void;
		handleKey: (event: KeyboardEvent) => boolean;
	};
	let panes = $state<PanesApi | null>(null);
	let readerItem = $state<ReaderItem | null>(null);
	// Today mixes projects; the reader works in the open task's.
	let readerProjectId = $state<string | null>(null);
	let readerChatOpen = $state(false);
	let readerChatScope = $state<ChatScope>('item');
	const phoneQuery = new MediaQuery('max-width: 767px', false);
	/** Wide screens read beside the day's list; the page then holds still and its panes scroll. */
	const readingWide = $derived(Boolean(readerItem) && !phoneQuery.current);

	const timezone = $derived(feed?.timezone ?? 'UTC');
	const dateLabel = $derived(
		feed ? formatInTimeZone(new Date(feed.dayStart), feed.timezone, 'EEEE, MMMM d') : ''
	);

	function fmtTime(iso: string): string {
		return formatInTimeZone(new Date(iso), timezone, 'h:mm a');
	}

	function hasClockTime(iso: string, boundary: DateOnlyBoundary): boolean {
		// UTC boundary sentinels carry a calendar date and must not be shifted into
		// a fake local clock time.
		return getDateOnlyCalendarDate(iso, boundary, timezone) === null;
	}

	function projectNameFor(projectId: string | null): string | null {
		if (!projectId || !feed) return null;
		return feed.projectNames[projectId] ?? null;
	}

	interface ScheduleEntry {
		key: string;
		sortMs: number;
		endMs: number | null;
		kind: 'event' | 'task';
		title: string;
		timeLabel: string;
		metaLabel: string | null;
		event?: CalendarItem;
		task?: TodayTask;
		linkedTask?: TodayTask | null;
	}

	const agenda = $derived.by(() => {
		if (!feed) {
			return {
				allDay: [] as CalendarItem[],
				schedule: [] as ScheduleEntry[],
				anytime: [] as TodayTask[]
			};
		}

		// Archived or deleted tasks leave the agenda at once.
		const feedTasks = withoutRemoved(feed.tasks);
		const taskById = new Map(feedTasks.map((task) => [task.id, task]));
		const scheduledTaskIds = new Set<string>();
		for (const event of feed.events) {
			if (event.task_id && taskById.has(event.task_id)) {
				scheduledTaskIds.add(event.task_id);
			}
		}

		const allDay = feed.events.filter((event) => event.all_day);
		const schedule: ScheduleEntry[] = [];

		for (const event of feed.events) {
			if (event.all_day) continue;
			const startMs = new Date(event.start_at).getTime();
			const endMs = event.end_at ? new Date(event.end_at).getTime() : null;
			const range = `${fmtTime(event.start_at)}${event.end_at ? ` – ${fmtTime(event.end_at)}` : ''}`;
			schedule.push({
				key: `event-${event.calendar_item_id}`,
				sortMs: startMs,
				endMs,
				kind: 'event',
				title: event.title ?? 'Untitled event',
				timeLabel: fmtTime(event.start_at),
				metaLabel: range,
				event,
				linkedTask: event.task_id ? (taskById.get(event.task_id) ?? null) : null
			});
		}

		const anytime: TodayTask[] = [];
		for (const task of feedTasks) {
			if (scheduledTaskIds.has(task.id)) continue;
			if (task.bucket === 'due_today' && task.due_at && hasClockTime(task.due_at, 'end')) {
				schedule.push({
					key: `task-${task.id}`,
					sortMs: new Date(task.due_at).getTime(),
					endMs: null,
					kind: 'task',
					title: task.title,
					timeLabel: fmtTime(task.due_at),
					metaLabel: `Due ${fmtTime(task.due_at)}`,
					task
				});
			} else if (
				task.bucket === 'starts_today' &&
				task.start_at &&
				hasClockTime(task.start_at, 'start')
			) {
				schedule.push({
					key: `task-${task.id}`,
					sortMs: new Date(task.start_at).getTime(),
					endMs: null,
					kind: 'task',
					title: task.title,
					timeLabel: fmtTime(task.start_at),
					metaLabel: `Starts ${fmtTime(task.start_at)}`,
					task
				});
			} else {
				anytime.push(task);
			}
		}

		schedule.sort((a, b) => a.sortMs - b.sortMs);

		const bucketOrder = {
			due_today: 0,
			starts_today: 1,
			due_soon: 2,
			new: 3,
			in_progress: 4
		} as const;
		anytime.sort((a, b) => {
			const byBucket = bucketOrder[a.bucket] - bucketOrder[b.bucket];
			if (byBucket !== 0) return byBucket;
			const byDue = (a.due_in_days ?? 99) - (b.due_in_days ?? 99);
			if (byDue !== 0) return byDue;
			return a.title.localeCompare(b.title);
		});

		return { allDay, schedule, anytime };
	});

	const nowMarkerIndex = $derived.by(() => {
		if (agenda.schedule.length === 0) return -1;
		const index = agenda.schedule.findIndex((entry) => entry.sortMs > nowMs);
		return index === -1 ? agenda.schedule.length : index;
	});

	function entryIsCurrent(entry: ScheduleEntry): boolean {
		if (entry.kind !== 'event') return false;
		const endMs = entry.endMs ?? entry.sortMs + 60 * 60 * 1000;
		return entry.sortMs <= nowMs && endMs > nowMs;
	}

	function entryIsPast(entry: ScheduleEntry): boolean {
		if (entry.kind !== 'event') return false;
		const endMs = entry.endMs ?? entry.sortMs + 60 * 60 * 1000;
		return endMs <= nowMs;
	}

	const openTaskCount = $derived(
		feed ? withoutRemoved(feed.tasks).filter((task) => !doneIds.has(task.id)).length : 0
	);

	// ── The two-week calendar: BuildOS events arrive with the feed; connected Google
	// calendars are read once the page is up, so a slow provider never holds the day back. ──
	const calendarSources = $derived(data.calendarSources ?? []);
	const calendarSourceLookup = $derived(
		new Map(calendarSources.map((source) => [source.id, source] as const))
	);
	let googleEvents = $state.raw<ConnectedGoogleCalendarEvent[]>([]);
	/** Bumped by the Refresh button so the Google read runs again for the same two weeks. */
	let calendarReadTick = $state(0);
	const twoWeeksStartAt = $derived(feed?.twoWeeks?.startAt ?? null);
	const twoWeeksEndAt = $derived(feed?.twoWeeks?.endAt ?? null);
	$effect(() => {
		void calendarReadTick;
		const start = twoWeeksStartAt;
		const end = twoWeeksEndAt;
		if (!start || !end || calendarSources.length === 0) return;
		let stale = false;
		fetchConnectedGoogleCalendarEvents({ start, end, maxResults: 500 })
			.then((payload) => {
				if (!stale) googleEvents = payload.events ?? [];
			})
			.catch((error) => {
				// BuildOS events still show; the strip just lacks the Google ones.
				console.warn('[Today] Could not read connected calendars:', error);
			});
		return () => {
			stale = true;
		};
	});
	const twoWeekDays = $derived.by(() => {
		if (!feed?.twoWeeks) return [];
		const fromGoogle = googleEvents
			.map((event) => mapConnectedGoogleEvent(event, calendarSourceLookup))
			.filter((item): item is CalendarItem => item !== null);
		return buildTwoWeeks({
			start: feed.twoWeeks.start,
			today: feed.date,
			timezone: feed.timezone,
			items: decorateDashboardCalendarItems(
				mergeDashboardCalendarItems(feed.twoWeeks.items, fromGoogle),
				calendarSourceLookup
			)
		});
	});
	const twoWeeksHaveEvents = $derived(twoWeekDays.some((day) => day.events.length > 0));
	// Counts what the calendar shows for today, Google included, so the header and the
	// strip never disagree.
	const eventCount = $derived(
		twoWeekDays.find((day) => day.isToday)?.events.length ?? feed?.events.length ?? 0
	);

	const nextEntry = $derived(
		agenda.schedule.find(
			(entry) => entry.sortMs > nowMs && !(entry.task && doneIds.has(entry.task.id))
		)
	);

	const degradedSections = $derived(feed?.degradedSections ?? []);
	const hasIncompleteFeed = $derived(degradedSections.length > 0);
	const degradedDetail = $derived.by(() => {
		const labels = degradedSections.map((section) => {
			if (section === 'events') return 'calendar events';
			if (section === 'tasks') return 'tasks';
			return 'overdue count';
		});
		return labels.length > 0 ? `${labels.join(', ')} may be incomplete.` : '';
	});
	const isClearDay = $derived(
		!hasIncompleteFeed &&
			agenda.allDay.length === 0 &&
			agenda.schedule.length === 0 &&
			agenda.anytime.length === 0
	);

	// Readiness: /today adapts to how much the user has. A brand-new (or explore/skip)
	// user with no projects gets a first-run hero instead of a bare "Clear day ahead";
	// a user with projects but no dated work today gets a "what's waiting" next-steps
	// list. The project list is already on the feed, so this costs no extra query.
	// isActiveFacing() is the canonical planning/active vs completed/cancelled/paused
	// classifier (case-normalized), so "what's waiting" never surfaces a finished project.
	// The Workspace (loose items) rides in the project list for task names; it isn't a project.
	const hasProjects = $derived(
		(feed?.projects ?? []).some((project) => project.kind !== 'workspace')
	);
	const waitingProjects = $derived(
		(feed?.projects ?? [])
			.filter(
				(project) =>
					project.kind !== 'workspace' &&
					isActiveFacing(project.state_key) &&
					!!project.next_step_short
			)
			.slice(0, 6)
	);

	// ── Time-aware top of the page: one pick, the evening close-out, and the asks lists. ──
	const dayPart = $derived(timeOfDay(Number(formatInTimeZone(new Date(nowMs), timezone, 'H'))));

	/** Short weekday of a due date in the person's timezone ("Fri"). */
	function dueWeekday(dueAt: string): string | null {
		const dateOnly = getDateOnlyCalendarDate(dueAt, 'end', timezone);
		const instant = dateOnly ? new Date(`${dateOnly}T12:00:00Z`) : new Date(dueAt);
		if (Number.isNaN(instant.getTime())) return null;
		return formatInTimeZone(instant, dateOnly ? 'UTC' : timezone, 'EEE');
	}

	function taskMeta(task: TodayTask): string | null {
		if (task.bucket === 'due_soon' && task.due_in_days != null && task.due_at)
			return dueWords(task.due_in_days, dueWeekday(task.due_at));
		if (task.bucket === 'new')
			return task.created_by_you ? 'You added this' : 'Added by one of your agents';
		return null;
	}

	// Asks marked done or removed this visit leave the picks at once.
	let settledWaiting = $state<Set<string>>(new Set());
	const waitingItems = $derived(
		(attention?.waiting ?? []).filter((item) => !settledWaiting.has(item.id))
	);
	// Picks passed on with "Not this" today, oldest first (saved per day below).
	let skippedPicks = $state<string[]>([]);
	const picks = $derived(
		feed
			? pickTodayFocus({
					tasks: withoutRemoved(feed.tasks),
					waiting: waitingItems,
					doneIds,
					skipped: skippedPicks,
					weekdayOf: dueWeekday
				})
			: []
	);
	let lastPickDone = $state<string | null>(null);

	// A hidden close-out and the picks passed on with "Not this" last for the day (this
	// browser only), so reopening Today doesn't bring back what you already said no to.
	const dayKey = (name: string) => `buildos:today:${name}:${feed?.date ?? ''}`;
	function readDayFlag(name: string): boolean {
		try {
			return localStorage.getItem(dayKey(name)) === '1';
		} catch {
			return false;
		}
	}
	function writeDayFlag(name: string, on: boolean) {
		try {
			if (on) localStorage.setItem(dayKey(name), '1');
			else localStorage.removeItem(dayKey(name));
		} catch {
			// Storage unavailable: the choice lasts until reload.
		}
	}
	let closeHidden = $state(false);
	let closeOpen = $state(false);
	let closePicks = $state<TodayPick[]>([]);
	let seenYou = $state<number | null>(null);
	let seenAgents = $state<string[]>([]);
	let layoutOpen = $state(false);
	onMount(() => {
		closeHidden = readDayFlag('closeout-hidden');
	});

	function readSkippedPicks(): string[] {
		try {
			const saved: unknown = JSON.parse(localStorage.getItem(dayKey('skipped')) ?? '[]');
			return Array.isArray(saved)
				? saved.filter((key): key is string => typeof key === 'string')
				: [];
		} catch {
			return [];
		}
	}
	function writeSkippedPicks(keys: string[]) {
		skippedPicks = keys;
		try {
			if (keys.length > 0) localStorage.setItem(dayKey('skipped'), JSON.stringify(keys));
			else localStorage.removeItem(dayKey('skipped'));
		} catch {
			// Storage unavailable: the skips last until reload.
		}
	}
	// Keyed to the feed's date, so a tab left open past midnight starts the new day clean.
	$effect(() => {
		if (!feed?.date) return;
		skippedPicks = readSkippedPicks();
	});

	function skipPick(pick: TodayPick) {
		writeSkippedPicks([...skippedPicks.filter((key) => key !== pick.key), pick.key]);
		trackLoopEvent('loop_decision_made', 'today', {
			source_type: 'pick',
			action: 'not_this'
		});
	}

	function openPick(pick: TodayPick) {
		if (pick.task) openTask(pick.task);
		else if (pick.waiting) openWaiting(pick.waiting);
	}

	async function completePick(pick: TodayPick) {
		lastPickDone = pick.title;
		if (pick.task && !doneIds.has(pick.task.id)) await toggleDone(pick.task);
		if (pick.waiting) await setWaitingStatus(pick.waiting, 'resolved');
	}

	// The pick's status menu. Done runs the same path as the row circle; any other status is
	// saved in place (a blocked task leaves the picks, so the next one moves up).
	async function setPickTaskState(pick: TodayPick, state: string) {
		if (state === 'done') {
			await completePick(pick);
			return;
		}
		const task = pick.task;
		if (!task || task.state_key === state) return;
		const previous = task.state_key;
		const show = (state_key: string) => {
			if (!feed) return;
			feed = {
				...feed,
				tasks: feed.tasks.map((entry) =>
					entry.id === task.id ? { ...entry, state_key } : entry
				)
			};
		};
		show(state);
		try {
			const response = await fetch(`/api/onto/tasks/${task.id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ state_key: state })
			});
			if (!response.ok) throw new Error(`Task update failed (${response.status})`);
			trackLoopEvent('loop_decision_made', 'today', {
				source_type: 'pick',
				action: `state_${state}`,
				source_ref_id: task.id,
				project_id: task.project_id,
				bucket: task.bucket
			});
			void loadChanges();
		} catch {
			show(previous);
			toastService.error('Could not update the task');
		}
	}

	// An ask with no task behind it: handled or not needed, either way it leaves the picks.
	async function setPickAskStatus(pick: TodayPick, status: 'resolved' | 'dismissed') {
		if (!pick.waiting) return;
		if (status === 'resolved') lastPickDone = pick.title;
		await setWaitingStatus(pick.waiting, status);
	}

	async function setWaitingStatus(
		item: TodayWaitingItem,
		status: 'open' | 'resolved' | 'dismissed'
	): Promise<boolean> {
		const next = new Set(settledWaiting);
		if (status === 'open') next.delete(item.id);
		else next.add(item.id);
		settledWaiting = next;
		try {
			const response = await fetch(`/api/today/waiting/${item.id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ status })
			});
			if (!response.ok) throw new Error(`Waiting update failed (${response.status})`);
			trackLoopEvent('loop_decision_made', 'today', {
				source_type: 'waiting_item',
				action: status,
				source_ref_id: item.id,
				direction: item.direction
			});
			return true;
		} catch {
			const undo = new Set(settledWaiting);
			if (status === 'open') undo.add(item.id);
			else undo.delete(item.id);
			settledWaiting = undo;
			toastService.error('Could not update that');
			return false;
		}
	}

	function openWaiting(item: TodayWaitingItem) {
		const task = item.task_id
			? (seenTasks.get(item.task_id) ?? feed?.tasks.find((t) => t.id === item.task_id))
			: undefined;
		if (task) {
			openTask(task);
		} else if (item.task_id && item.project_id) {
			readerProjectId = item.project_id;
			prepareEntityModalData('task', item.task_id, { withTaskDocuments: true });
			panes?.open({ kind: 'task', id: item.task_id });
		} else if (item.project_id) {
			void goto(`/projects/${item.project_id}`);
		}
	}

	async function nudgeWaiting(item: TodayWaitingItem) {
		await ensureChatModal();
		const draft = `Help me follow up with ${item.who}. I'm waiting on: ${item.what}`;
		chatConfig = item.project_id
			? { contextType: 'project', entityId: item.project_id, draft }
			: { contextType: 'general', draft };
		chatOpen = true;
		trackLoopEvent('loop_chat_opened', 'today', {
			chat_source: 'waiting_nudge',
			source_ref_id: item.id,
			project_id: item.project_id
		});
	}

	async function openCloseOut() {
		closePicks = picks.length > 0 ? picks : closePicks;
		closeOpen = true;
		seenYou = null;
		seenAgents = [];
		trackLoopEvent('loop_surface_opened', 'today', { source_type: 'close_out' });
		if (!feed) return;
		try {
			const response = await fetch(
				`/api/today/changes?since=${encodeURIComponent(feed.dayStart)}`
			);
			const result = await requireApiData<{ feed: WhatChangedFeed }>(response);
			const entries = result.feed.entries;
			// BuildOS chat is the person talking; connected agents (Claude Code, Codex) are not.
			seenYou = entries.filter(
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
			seenAgents = [...byAgent].map(
				([label, row]) =>
					`${label}: ${row.count} change${row.count === 1 ? '' : 's'} in ${[...row.projects].slice(0, 3).join(', ')}`
			);
		} catch {
			seenYou = 0;
		}
	}

	function hideCloseOut() {
		closeOpen = false;
		closeHidden = true;
		writeDayFlag('closeout-hidden', true);
	}

	async function patchTask(taskId: string, body: Record<string, unknown>): Promise<boolean> {
		try {
			const response = await fetch(`/api/onto/tasks/${taskId}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body)
			});
			return response.ok;
		} catch {
			return false;
		}
	}

	async function archiveTask(taskId: string): Promise<boolean> {
		try {
			const response = await fetch(`/api/onto/tasks/${taskId}`, {
				method: 'DELETE',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ archive: true })
			});
			return response.ok;
		} catch {
			return false;
		}
	}

	async function restoreTask(taskId: string): Promise<boolean> {
		try {
			const response = await fetch(`/api/onto/tasks/${taskId}/restore`, { method: 'POST' });
			return response.ok;
		} catch {
			return false;
		}
	}

	async function applyCloseOut(
		answers: { pick: TodayPick; answer: CloseOutAnswer }[]
	): Promise<number> {
		let saved = 0;
		for (const { pick, answer } of answers) {
			let ok = false;
			if (answer === 'not_today') continue;
			if (answer === 'done') {
				if (pick.task) {
					ok =
						doneIds.has(pick.task.id) ||
						(await patchTask(pick.task.id, { state_key: 'done' }));
					if (ok) doneIds = new Set(doneIds).add(pick.task.id);
				}
				if (pick.waiting) ok = (await setWaitingStatus(pick.waiting, 'resolved')) || ok;
			} else if (answer === 'progress') {
				if (pick.task) ok = await patchTask(pick.task.id, { state_key: 'in_progress' });
			} else if (answer === 'let_go') {
				if (pick.task) ok = await archiveTask(pick.task.id);
				else if (pick.waiting) ok = await setWaitingStatus(pick.waiting, 'dismissed');
			}
			if (ok) saved += 1;
		}
		trackLoopEvent('loop_decision_made', 'today', {
			source_type: 'close_out',
			action: 'apply',
			answered_count: answers.length,
			saved_count: saved
		});
		if (saved < answers.filter((entry) => entry.answer !== 'not_today').length)
			toastService.error('Some changes didn’t save. Try those again.');
		void refresh();
		void loadChanges();
		return saved;
	}

	async function talkCloseOut(text: string) {
		await ensureChatModal();
		chatConfig = {
			contextType: 'general',
			draft: `Closing out my day. Here's what happened:\n${text}`,
			autoSend: true
		};
		chatOpen = true;
		trackLoopEvent('loop_chat_opened', 'today', { chat_source: 'close_out' });
	}

	// Suggestions the brief repeats every morning.
	const repeated = $derived(attention?.repeated ?? []);

	function snoozeDueAt(): string | null {
		if (!feed) return null;
		const date = new Date(Date.parse(`${feed.date}T00:00:00Z`) + 30 * 24 * 60 * 60 * 1000)
			.toISOString()
			.slice(0, 10);
		return fromZonedTime(`${date}T23:59:59`, timezone).toISOString();
	}

	async function chooseRepeated(
		item: TodayRepeatedSuggestion,
		choice: RepeatedChoice
	): Promise<boolean> {
		let ok = false;
		if (choice === 'keep') {
			try {
				const response = await fetch('/api/today/suggestions/keep', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ task_id: item.task_id })
				});
				ok = response.ok;
			} catch {
				ok = false;
			}
		} else if (choice === 'snooze') {
			const dueAt = snoozeDueAt();
			ok = dueAt ? await patchTask(item.task_id, { due_at: dueAt }) : false;
		} else {
			ok = await archiveTask(item.task_id);
		}
		if (!ok) toastService.error('Could not save that');
		trackLoopEvent('loop_decision_made', 'today', {
			source_type: 'repeated_suggestion',
			action: choice,
			source_ref_id: item.task_id,
			project_id: item.project_id,
			streak_days: item.days
		});
		return ok;
	}

	async function undoRepeated(
		item: TodayRepeatedSuggestion,
		choice: RepeatedChoice
	): Promise<boolean> {
		let ok = false;
		if (choice === 'keep') {
			try {
				const response = await fetch('/api/today/suggestions/keep', {
					method: 'DELETE',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ task_id: item.task_id })
				});
				ok = response.ok;
			} catch {
				ok = false;
			}
		} else if (choice === 'snooze') {
			ok = await patchTask(item.task_id, { due_at: item.due_at });
		} else {
			ok = await restoreTask(item.task_id);
		}
		if (!ok) toastService.error('Could not undo that');
		return ok;
	}

	async function refresh() {
		if (refreshing) return;
		refreshing = true;
		try {
			const response = await fetch('/api/today');
			const result = await requireApiData<{ feed: TodayFeed; attention?: TodayAttention }>(
				response,
				'Failed to refresh your day'
			);
			feed = result.feed;
			if (result.attention) attention = result.attention;
		} catch {
			toastService.error('Could not refresh your day');
		} finally {
			refreshing = false;
		}
	}

	async function loadInboxCount() {
		try {
			const response = await fetch('/api/inbox/count?status=pending');
			if (!response.ok) return;
			const result = await requireApiData<{ total: number }>(response);
			inboxCount = result.total ?? 0;
		} catch {
			// Chip is best-effort; leave the last known count in place.
		}
	}

	// "Since you were here": anchored to the previous visit (localStorage), held
	// steady across reloads within a browser session (sessionStorage) so the list
	// doesn't vanish on refresh. Clamped server-side to a 7-day window.
	const LAST_VISIT_KEY = 'buildos:today:last-visit-at';
	const SESSION_SINCE_KEY = 'buildos:today:changes-since';

	function resolveChangesSince(): string {
		const fallback = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
		try {
			const sessionSince = sessionStorage.getItem(SESSION_SINCE_KEY);
			if (sessionSince) return sessionSince;
			const since = localStorage.getItem(LAST_VISIT_KEY) ?? fallback;
			sessionStorage.setItem(SESSION_SINCE_KEY, since);
			return since;
		} catch {
			return fallback;
		}
	}

	// Receipt-viewed fires once per page view, on the first non-empty render —
	// loadChanges() also reruns after chat/inbox/task modals close.
	let receiptViewTracked = false;

	async function loadChanges() {
		if (!changesSince) return;
		try {
			const response = await fetch(
				`/api/today/changes?since=${encodeURIComponent(changesSince)}`
			);
			if (!response.ok) return;
			const result = await requireApiData<{ feed: WhatChangedFeed }>(response);
			changesFeed = result.feed;
			if (!receiptViewTracked && result.feed.entries.length > 0) {
				receiptViewTracked = true;
				trackLoopEvent('loop_receipt_viewed', 'today', {
					source_type: 'what_changed',
					entry_count: result.feed.entries.length,
					project_count: new Set(result.feed.entries.map((entry) => entry.project_id))
						.size,
					total_log_count: result.feed.totalLogCount,
					truncated: result.feed.truncated,
					since_hours: Math.round(
						(Date.now() - new Date(result.feed.since).getTime()) / (60 * 60 * 1000)
					)
				});
			}
		} catch {
			// Best-effort module; keep whatever we last showed.
		}
	}

	onMount(() => {
		void ensureTodaysBrief({ user: briefUser, supabaseClient: supabase });
		loadInboxCount();
		changesSince = resolveChangesSince();
		try {
			localStorage.setItem(LAST_VISIT_KEY, new Date().toISOString());
		} catch {
			// Storage unavailable (private mode etc.) — the 24h fallback covers it.
		}
		loadChanges();
		trackLoopEvent('loop_surface_shown', 'today', {
			loaded: !!feed,
			event_count: eventCount,
			task_count: feed?.tasks.length ?? 0,
			overdue_count: feed?.overdueCount ?? 0,
			all_day_count: agenda.allDay.length,
			schedule_count: agenda.schedule.length,
			anytime_count: agenda.anytime.length,
			is_clear_day: isClearDay,
			project_count: feed?.projects.length ?? 0,
			// Readiness state: first_run (zero projects) | waiting (projects, no dated work) | agenda
			readiness_state: !feed
				? 'error'
				: !hasProjects
					? 'first_run'
					: isClearDay
						? 'waiting'
						: 'agenda'
		});
	});

	async function toggleDone(task: TodayTask) {
		if (pendingDoneIds.has(task.id)) return;
		const markingDone = !doneIds.has(task.id);
		pendingDoneIds = new Set(pendingDoneIds).add(task.id);
		if (markingDone) {
			prevStateById.set(task.id, task.state_key);
			doneIds = new Set(doneIds).add(task.id);
		} else {
			const next = new Set(doneIds);
			next.delete(task.id);
			doneIds = next;
		}
		try {
			const response = await fetch(`/api/onto/tasks/${task.id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					state_key: markingDone ? 'done' : (prevStateById.get(task.id) ?? 'todo')
				})
			});
			if (!response.ok) {
				throw new Error(`Task update failed (${response.status})`);
			}
			trackLoopEvent('loop_decision_made', 'today', {
				source_type: 'task',
				action: markingDone ? 'done' : 'undo_done',
				source_ref_id: task.id,
				project_id: task.project_id,
				bucket: task.bucket
			});
		} catch {
			if (markingDone) {
				const next = new Set(doneIds);
				next.delete(task.id);
				doneIds = next;
			} else {
				doneIds = new Set(doneIds).add(task.id);
			}
			toastService.error('Could not update the task');
		} finally {
			const next = new Set(pendingDoneIds);
			next.delete(task.id);
			pendingDoneIds = next;
		}
	}

	async function ensureChatModal() {
		if (!AgentChatModalComponent) {
			AgentChatModalComponent = (await loadAgentChatModal()).default;
		}
	}

	// A task's chat opens with the task: the reader shows it and chat sits beside
	// (a sheet under the chat on phones), so the work and the talk stay together.
	function openTaskChat(task: TodayTask, chatSource: 'task' | 'event_task' = 'task') {
		openTask(task);
		if (!(readerChatOpen && readerChatScope === 'item')) panes?.openChat('item');
		trackLoopEvent('loop_chat_opened', 'today', {
			chat_source: chatSource,
			source_ref_id: task.id,
			project_id: task.project_id
		});
	}

	// "Chat about this change" on a task receipt: same task-focus contract as
	// agenda rows, built from the receipt's entity fields.
	async function openReceiptChat(entry: WhatChangedEntry) {
		await ensureChatModal();
		chatConfig = {
			focus: {
				focusType: 'task',
				focusEntityId: entry.entity_id,
				focusEntityName: entry.entity_name,
				projectId: entry.project_id,
				projectName: entry.project_name
			}
		};
		chatOpen = true;
		trackLoopEvent('loop_chat_opened', 'today', {
			chat_source: 'receipt_task',
			source_ref_id: entry.entity_id,
			project_id: entry.project_id
		});
	}

	// Tasks seen this visit, so a task finished (and refreshed off the feed) still knows its project.
	const seenTasks = new Map<string, TodayTask>();
	$effect(() => {
		for (const task of feed?.tasks ?? []) seenTasks.set(task.id, task);
	});

	const readerProject = $derived(
		feed?.projects.find((project) => project.id === readerProjectId) ?? null
	);
	const readerTaskOrder = $derived(
		todayTaskOrder(
			agenda.schedule.map((entry) => entry.task ?? entry.linkedTask),
			agenda.anytime
		)
	);

	function readerOrder(kind: ReaderKind): string[] {
		return kind === 'task' ? readerTaskOrder : [];
	}

	function readerTitle(item: ReaderItem): string {
		return item.kind === 'task' ? (seenTasks.get(item.id)?.title ?? '') : '';
	}

	function openReaderItem(item: ReaderItem) {
		if (item.kind === 'task') {
			const task = seenTasks.get(item.id);
			if (task) readerProjectId = task.project_id;
		}
		readerItem = item;
	}

	function openTask(task: TodayTask) {
		readerProjectId = task.project_id;
		// Start the read now; the reader picks it up when it mounts.
		prepareEntityModalData('task', task.id, { withTaskDocuments: true });
		panes?.open({ kind: 'task', id: task.id });
		trackLoopEvent('loop_surface_opened', 'today', {
			source_type: 'task_reader',
			source_ref_id: task.id,
			project_id: task.project_id
		});
	}

	// A task named by the calendar: one already on the day opens as usual; any other opens
	// in the reader by id, in its own project.
	function openTaskById(taskId: string, projectId: string | null) {
		const task = seenTasks.get(taskId);
		if (task) {
			openTask(task);
			return;
		}
		if (!projectId) return;
		readerProjectId = projectId;
		prepareEntityModalData('task', taskId, { withTaskDocuments: true });
		panes?.open({ kind: 'task', id: taskId });
	}

	// openTaskById needs the task on the day or its project; otherwise "Open task" stays hidden.
	function canOpenTaskById(taskId: string, projectId: string | null): boolean {
		return (
			projectId !== null ||
			seenTasks.has(taskId) ||
			Boolean(feed?.tasks.some((task) => task.id === taskId))
		);
	}

	// The reader already shows its own changes; the day's list and receipts catch up.
	function handleReaderChanged() {
		void refresh();
		void loadChanges();
	}

	// State changes from the reader behave like the row circle: a finished task stays
	// on the day, struck through, instead of vanishing on the next feed read.
	function handleReaderTaskState(id: string, state: string, previous: string) {
		if (state === 'done') {
			prevStateById.set(id, previous);
			doneIds = new Set(doneIds).add(id);
		} else if (doneIds.has(id)) {
			const next = new Set(doneIds);
			next.delete(id);
			doneIds = next;
		}
		if (feed && state !== 'done' && !feed.tasks.some((task) => task.id === id)) {
			void refresh();
		} else if (feed && state !== 'done') {
			feed = {
				...feed,
				tasks: feed.tasks.map((task) =>
					task.id === id ? { ...task, state_key: state } : task
				)
			};
		}
		const task = seenTasks.get(id);
		trackLoopEvent('loop_decision_made', 'today', {
			source_type: 'task_reader',
			action: state === 'done' ? 'done' : `state_${state}`,
			source_ref_id: id,
			project_id: task?.project_id ?? null,
			bucket: task?.bucket ?? null
		});
		void loadChanges();
	}

	function readerKeydown(event: KeyboardEvent) {
		if (event.defaultPrevented || (!readerItem && !readerChatOpen)) return;
		// A modal over the reader keeps its own keys.
		if (document.querySelector('[role="dialog"]')) return;
		if (panes?.handleKey(event)) event.preventDefault();
	}

	// Reading on a wide screen: the panes fill the window below the header and scroll on
	// their own. Where the page was is restored after.
	let readerHost = $state<HTMLElement | null>(null);
	let readerHostTop = $state(0);
	let scrollBeforeReading = 0;
	let wasReadingWide = false;
	$effect(() => {
		const wide = readingWide;
		untrack(() => {
			if (wide === wasReadingWide) return;
			wasReadingWide = wide;
			if (wide) {
				scrollBeforeReading = window.scrollY;
				window.scrollTo({ top: 0 });
				void tick().then(() => {
					readerHostTop = Math.max(0, readerHost?.getBoundingClientRect().top ?? 0);
				});
			} else {
				const restore = scrollBeforeReading;
				void tick().then(() => window.scrollTo({ top: restore }));
			}
		});
	});

	async function openEventChat(entry: ScheduleEntry) {
		const event = entry.event;
		if (!event) return;
		if (entry.linkedTask) {
			openTaskChat(entry.linkedTask, 'event_task');
			return;
		}
		await ensureChatModal();
		const title = event.title ?? 'this event';
		const projectName = projectNameFor(event.project_id);
		if (event.project_id) {
			chatConfig = {
				contextType: 'project',
				entityId: event.project_id,
				draft: `Let's talk about "${title}" at ${entry.timeLabel}${projectName ? ` (${projectName})` : ''}.`
			};
		} else {
			chatConfig = {
				contextType: 'calendar',
				entityId: event.event_id ?? event.calendar_item_id,
				draft: `Let's talk about my ${entry.timeLabel} event "${title}".`
			};
		}
		chatOpen = true;
		trackLoopEvent('loop_chat_opened', 'today', {
			chat_source: 'event',
			source_ref_id: event.calendar_item_id,
			project_id: event.project_id ?? null
		});
	}

	function buildDayDraft(): string {
		if (!feed) return 'Help me plan my day.';
		const lines: string[] = [`Here's my day (${dateLabel}):`];
		if (agenda.allDay.length > 0) {
			lines.push('', 'All day:');
			for (const event of agenda.allDay.slice(0, 6)) {
				lines.push(`- ${event.title ?? 'Untitled event'}`);
			}
		}
		if (agenda.schedule.length > 0) {
			lines.push('', 'Schedule:');
			for (const entry of agenda.schedule.slice(0, 14)) {
				const project =
					entry.task?.project_name ?? projectNameFor(entry.event?.project_id ?? null);
				lines.push(
					`- ${entry.timeLabel}: ${entry.title}${project ? ` (${project})` : ''}${entry.kind === 'task' ? ' [task]' : ''}`
				);
			}
		}
		if (agenda.anytime.length > 0) {
			lines.push('', 'Tasks for today (anytime):');
			for (const task of agenda.anytime.slice(0, 14)) {
				const status = task.bucket === 'in_progress' ? ' — in progress' : '';
				lines.push(`- ${task.title} (${task.project_name})${status}`);
			}
		}
		if (feed.overdueCount > 0) {
			lines.push(
				'',
				`I also have ${feed.overdueCount} overdue task${feed.overdueCount === 1 ? '' : 's'}.`
			);
		}
		lines.push('', 'Help me review my day and figure out what to focus on.');
		return lines.join('\n').slice(0, 2300);
	}

	async function openDayChat() {
		await ensureChatModal();
		// Straight into Workspace chat ('general' skips the selector), so the draft
		// is ready to send there.
		chatConfig = { contextType: 'general', draft: buildDayDraft() };
		chatOpen = true;
		trackLoopEvent('loop_chat_opened', 'today', {
			chat_source: 'day',
			event_count: eventCount,
			task_count: openTaskCount
		});
	}

	// Park the text in the Workspace as a note: no model call, no project to pick.
	let workspaceSaving = $state(false);
	async function saveCaptureToWorkspace() {
		const text = captureText.trim();
		if (!text || workspaceSaving || captureVoiceBusy) return;
		workspaceSaving = true;
		try {
			const response = await fetch('/api/workspace/capture', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', 'X-Change-Source': 'workspace' },
				body: JSON.stringify({
					kind: 'note',
					text,
					source: 'today',
					idempotency_key: crypto.randomUUID()
				})
			});
			const payload = await response.json().catch(() => null);
			if (!response.ok || !payload?.data?.item) {
				throw new Error(payload?.error?.message ?? payload?.error ?? 'Could not save that');
			}
			captureText = '';
			toastService.add({
				type: 'success',
				message: 'Saved to your Workspace',
				action: { label: 'Open', onClick: () => void goto('/projects') }
			});
			trackLoopEvent('loop_capture_submitted', 'today', {
				source_type: 'first_run_workspace',
				capture_length: text.length
			});
		} catch (cause) {
			toastService.error(
				cause instanceof Error && cause.message ? cause.message : 'Could not save that'
			);
		} finally {
			workspaceSaving = false;
		}
	}

	// Zero-project first-run: same capture pipeline as submitCapture, but framed as
	// "structure my first project" so the agent creates a project rather than routing an
	// update to existing ones.
	async function submitFirstProject() {
		const text = captureText.trim();
		if (!(await prepareCapture(text, true))) return;
		chatConfig = {
			contextType: 'project_create',
			draft: text,
			autoSend: true
		};
		chatOpen = true;
		trackLoopEvent('loop_capture_submitted', 'today', {
			source_type: 'first_project',
			capture_length: text.length
		});
		trackLoopEvent('loop_chat_opened', 'today', {
			chat_source: 'first_project'
		});
	}

	function handleFirstProjectKeydown(event: KeyboardEvent) {
		if (
			!event.isComposing &&
			event.target instanceof HTMLTextAreaElement &&
			event.key === 'Enter' &&
			!event.shiftKey
		) {
			event.preventDefault();
			void submitFirstProject();
		}
	}

	function handleChatClose(summary?: DataMutationSummary) {
		if (chatConfig.contextType === 'project_create') {
			creationSessionId = creationSessionId ?? summary?.sessionId ?? null;
		} else if (
			chatConfig.sessionId &&
			chatConfig.sessionId === receiptConversation?.sessionId &&
			summary?.hasChanges
		) {
			void loadActivationReceipt();
		} else if (submittedCapture && summary?.hasChanges) {
			if (captureText.trim() === submittedCapture.text) captureText = '';
			if (submittedCapture.first && summary.affectedProjectIds[0]) {
				activationId = summary.affectedProjectIds[0];
				activationSource = submittedCapture.text;
				void loadActivationReceipt();
			}
		}
		submittedCapture = null;
		chatOpen = false;
		chatConfig = {};
		refresh();
		loadInboxCount();
		loadChanges();
	}

	async function openCreationConversation(sessionId: string, projectId?: string) {
		if (captureLoading || chatOpen) return;
		captureLoading = true;
		try {
			await ensureChatModal();
			chatConfig = {
				contextType: projectId ? 'project' : 'project_create',
				entityId: projectId,
				sessionId
			};
			chatOpen = true;
		} catch {
			toastService.error('Could not reopen the conversation. Please try again.');
		} finally {
			captureLoading = false;
		}
	}

	function resumeCreation() {
		if (creationSessionId) return openCreationConversation(creationSessionId);
	}

	function handleCreationRecovered(
		projectIds: string[],
		savedConversation?: ProjectCreationConversation
	) {
		const projectId = projectIds[0];
		if (!projectId) return;
		activationId = projectId;
		conversation = savedConversation;
		activationSource = submittedSource;
		if (captureText.trim() === submittedSource.trim()) captureText = '';
		creationSessionId = null;
		submittedSource = '';
		void loadActivationReceipt();
		void refresh();
		void loadChanges();
	}

	async function openInbox() {
		aiInboxPerformance.begin('today');
		try {
			if (!InboxModalComponent) {
				InboxModalComponent = (
					await import('$lib/components/dashboard/DashboardInboxModal.svelte')
				).default;
			}
			inboxOpen = true;
			trackLoopEvent('loop_surface_opened', 'today', {
				source_type: 'ai_inbox',
				pending_count: inboxCount
			});
		} catch (error) {
			aiInboxPerformance.cancel();
			throw error;
		}
	}

	function handleInboxClose() {
		inboxOpen = false;
		loadInboxCount();
		refresh();
		loadChanges();
	}

	async function openOverdue() {
		if (!OverdueModalComponent) {
			OverdueModalComponent = (
				await import('$lib/components/dashboard/OverdueTaskTriageModal.svelte')
			).default;
		}
		overdueOpen = true;
		trackLoopEvent('loop_surface_opened', 'today', {
			source_type: 'overdue_triage',
			overdue_count: feed?.overdueCount ?? 0
		});
	}

	function handleOverdueClose() {
		overdueOpen = false;
		refresh();
		loadChanges();
	}
</script>

<svelte:head>
	<title>Today | BuildOS</title>
</svelte:head>

<svelte:window onkeydown={readerKeydown} />

<div class="min-h-screen bg-background">
	<main class="mx-auto px-3 sm:px-5 {readingWide ? 'max-w-7xl py-3' : 'max-w-3xl py-4 sm:py-6'}">
		<header>
			<div class="flex items-center justify-between gap-3">
				<div class="min-w-0">
					<div class="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
						<h1 class="text-2xl font-medium text-foreground">Today</h1>
						<p class="text-xs text-muted-foreground">
							{dateLabel || 'Your day, at a glance'}
						</p>
					</div>
					{#if feed}
						<p class="mt-0.5 text-xs text-muted-foreground">
							<span class="font-medium tabular-nums text-foreground"
								>{eventCount}</span
							>
							{eventCount === 1 ? 'event' : 'events'}
							<span class="mx-1 text-muted-foreground/50" aria-hidden="true">·</span>
							<span class="font-medium tabular-nums text-foreground"
								>{openTaskCount}</span
							>
							{openTaskCount === 1 ? 'task' : 'tasks'}
						</p>
					{/if}
				</div>
				<Button
					onclick={openDayChat}
					variant={activationProject || !hasProjects ? 'ghost' : 'outline'}
					size="sm"
					icon={MessageCircle}
					class="shrink-0 text-xs [@media(pointer:fine)]:min-h-8 [@media(pointer:fine)]:py-1.5"
				>
					Plan my day
				</Button>
			</div>
			{#if nextEntry}
				<p class="mt-1 flex min-w-0 items-baseline gap-2 text-xs text-muted-foreground">
					<span class="shrink-0 font-medium text-foreground">Up next</span>
					<span class="truncate" title={nextEntry.title}>{nextEntry.title}</span>
					<span class="shrink-0 text-xs stamp">{nextEntry.timeLabel}</span>
				</p>
			{/if}

			<div class="mt-2 flex flex-wrap items-center border-b border-border/70 pb-1">
				{#if hasProjects}
					<div class="mr-2 flex">
						<ErrorBoundary area="today-brief-widget">
							<DashboardBriefWidget
								user={briefUser}
								onviewbrief={openBrief}
								onpreloadbrief={preloadBriefModals}
							/>
						</ErrorBoundary>
					</div>
				{/if}
				{#if inboxCount > 0}
					<Button
						onclick={openInbox}
						variant="ghost"
						size="sm"
						class="gap-2 px-1 text-xs font-medium sm:px-2 [@media(pointer:fine)]:min-h-8 [@media(pointer:fine)]:py-1"
					>
						<Inbox class="h-4 w-4 shrink-0 text-muted-foreground" />
						{inboxCount} to review
					</Button>
				{/if}
				{#if feed && feed.overdueCount > 0}
					<Button
						onclick={openOverdue}
						variant="ghost"
						size="sm"
						class="gap-2 px-1 text-xs font-medium sm:px-2 [@media(pointer:fine)]:min-h-8 [@media(pointer:fine)]:py-1"
					>
						<AlertCircle class="h-4 w-4 shrink-0 text-destructive" />
						{feed.overdueCount} overdue
					</Button>
				{/if}
				<a
					href="/projects"
					class="ml-auto inline-flex min-h-11 min-w-11 [@media(pointer:fine)]:min-h-8 [@media(pointer:fine)]:min-w-8 items-center justify-center gap-1 rounded-lg px-2 text-xs font-medium text-muted-foreground hover:bg-muted/50 hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					title="Open your Workspace"
					aria-label="Open your Workspace"
				>
					<span class="hidden sm:inline">Workspace</span>
					<ArrowUpRight class="h-4 w-4 shrink-0" />
				</a>
				<Button
					onclick={() => {
						// Only the button re-reads Google; the many background refreshes don't.
						calendarReadTick += 1;
						void refresh();
					}}
					disabled={refreshing}
					variant="ghost"
					size="sm"
					class="px-2 [@media(pointer:fine)]:min-h-8 [@media(pointer:fine)]:min-w-8 [@media(pointer:fine)]:py-1"
					title="Refresh"
					aria-label="Refresh today's agenda"
				>
					<RefreshCcw
						class="h-4 w-4 {refreshing
							? 'animate-spin motion-reduce:animate-none'
							: ''}"
					/>
				</Button>
			</div>
		</header>

		{#if !readingWide}
			{#if creationSessionId}
				<div class="mt-4">
					<ProjectCreationRecovery
						sessionId={creationSessionId}
						paused={chatOpen}
						busy={captureLoading}
						onResume={resumeCreation}
						onCreated={handleCreationRecovered}
					/>
				</div>
			{/if}
			{#if activationId}
				<section class="mt-4" aria-label="Your first project">
					<ActivationReceipt
						packet={activationPacket}
						sourceText={activationSource}
						loading={activationLoading}
						error={activationError}
						onRetry={loadActivationReceipt}
						showNextMove={false}
					/>
					{#if activationError}
						<Button
							variant="ghost"
							class="mt-2"
							onclick={() => {
								activationId = null;
								conversation = undefined;
								activationPacket = null;
								activationSource = '';
								activationError = null;
							}}>Dismiss this summary</Button
						>
					{/if}
				</section>
			{/if}
			{#if receiptConversation}
				<Button
					variant="outline"
					class="mt-3"
					disabled={captureLoading}
					onclick={() =>
						receiptConversation &&
						openCreationConversation(
							receiptConversation.sessionId,
							receiptConversation.projectId
						)}
				>
					Continue conversation
				</Button>
			{/if}
			{#if activationProject}
				<section
					class="mt-4 rounded-xl border border-border bg-card p-4 sm:p-5"
					aria-label="Your next move"
				>
					<p class="text-xs font-medium text-muted-foreground">
						Your next move · {activationProject.name}
					</p>
					<h2
						class="mt-2 text-lg font-medium leading-relaxed text-foreground [overflow-wrap:anywhere]"
					>
						{activationProject.next_step_short ??
							'Open your project and choose your first task.'}
					</h2>
					<a
						href={`/projects/${activationProject.id}`}
						onclick={() => {
							activationId = null;
							conversation = undefined;
							activationSource = '';
						}}
						class="mt-4 inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
						>Continue with this project <ArrowUpRight class="h-4 w-4" /></a
					>
				</section>
			{/if}
			{#if captureError}<p
					class="mt-3 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-foreground"
					role="alert"
				>
					{captureError}
				</p>{/if}
			{#if feed && !hasProjects && !activationId}
				<!-- First-run: no projects yet. Lead with the relief promise and a prominent
			     first-project brain-dump instead of the generic "what changed?" bar. -->
				<section class="mt-4" aria-label="Start your first project">
					<div
						class="rounded-xl border border-border bg-card tx tx-grain tx-weak flex flex-col items-center gap-4 p-5 text-center sm:p-8"
					>
						<Sparkles class="h-5 w-5 text-muted-foreground" />
						<div class="max-w-md">
							<h2 class="text-lg font-medium text-foreground sm:text-xl">
								Get it out of your head
							</h2>
							<p class="mt-2 text-sm text-muted-foreground">
								Brain-dump whatever you're working on — messy is fine. BuildOS turns
								it into a structured project with tasks and a clear next move.
							</p>
						</div>
						<div class="w-full max-w-md">
							<div
								class="rounded-lg border border-border bg-background p-2 text-left focus-within:border-foreground/30 sm:p-3"
								onkeydown={handleFirstProjectKeydown}
								role="presentation"
							>
								<TextareaWithVoice
									bind:value={captureText}
									bind:isRecording={captureVoiceRecording}
									bind:isTranscribing={captureVoiceFinishing}
									placeholder="What are you working on?"
									onfocus={warmAgentChatModal}
									rows={3}
									maxRows={10}
									autoResize={true}
									showStatusRow={false}
									aria-label="Describe your first project"
									textareaClass="border-0 bg-transparent px-1 py-1 text-base sm:text-sm shadow-none focus:ring-0"
								/>
							</div>
							<div class="mt-3 flex flex-wrap items-center justify-center gap-2">
								<Button
									onclick={submitFirstProject}
									variant="primary"
									size="sm"
									icon={Send}
									loading={captureLoading}
									disabled={!captureText.trim() ||
										captureVoiceBusy ||
										captureLoading ||
										workspaceSaving}
								>
									Structure my first project
								</Button>
								<Button
									onclick={saveCaptureToWorkspace}
									variant="ghost"
									size="sm"
									icon={StickyNote}
									loading={workspaceSaving}
									disabled={!captureText.trim() ||
										captureVoiceBusy ||
										captureLoading ||
										workspaceSaving}
									title="Keep it as a note in your Workspace. Turn it into a project later."
								>
									Just save it for now
								</Button>
							</div>
						</div>
					</div>
				</section>
			{:else if hasProjects && !activationProject}
				{#if dayPart === 'evening' && !closeOpen && !closeHidden}
					<div
						class="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-3"
					>
						<p class="text-sm text-foreground">
							<span class="font-medium">Close out the day?</span> Say what happened. About
							30 seconds.
						</p>
						<div class="flex gap-2">
							<Button variant="outline" size="sm" onclick={openCloseOut}
								>Close out</Button
							>
							<Button variant="ghost" size="sm" onclick={hideCloseOut}>Not now</Button
							>
						</div>
					</div>
				{/if}
				{#if closeOpen}
					<ErrorBoundary area="today-close-out">
						<TodayCloseOut
							picks={closePicks}
							{seenYou}
							{seenAgents}
							onApply={applyCloseOut}
							onTalk={(text) => void talkCloseOut(text)}
							onHide={hideCloseOut}
						/>
					</ErrorBoundary>
				{/if}
				<ErrorBoundary area="today-pick">
					<TodayPickCard
						{picks}
						time={dayPart}
						skippedCount={skippedPicks.length}
						lastDone={lastPickDone}
						onOpen={openPick}
						onTaskState={(pick, state) => void setPickTaskState(pick, state)}
						onAskStatus={(pick, status) => void setPickAskStatus(pick, status)}
						onSkip={skipPick}
						onShowSkipped={() => writeSkippedPicks([])}
					/>
				</ErrorBoundary>
			{/if}
		{/if}

		{#if !feed}
			<div class="mt-6 flex items-center gap-3 wt-paper p-3 sm:p-4 tx tx-static tx-weak">
				<AlertCircle class="h-4 w-4 shrink-0 text-destructive" />
				<p class="flex-1 text-xs sm:text-sm text-destructive">Couldn't load your day</p>
				<Button onclick={refresh} variant="outline" size="sm" loading={refreshing}>
					Retry
				</Button>
			</div>
		{:else}
			{#if hasIncompleteFeed}
				<div
					class="mt-6 flex items-center gap-3 wt-paper p-3 sm:p-4 tx tx-static tx-weak"
					role="alert"
				>
					<AlertCircle class="h-4 w-4 shrink-0 text-warning" />
					<div class="min-w-0 flex-1">
						<p class="text-xs font-medium text-foreground sm:text-sm">
							Some of your day couldn't be loaded
						</p>
						<p class="mt-0.5 text-2xs text-muted-foreground sm:text-xs">
							{degradedDetail}
						</p>
					</div>
					<Button onclick={refresh} variant="outline" size="sm" loading={refreshing}>
						Retry
					</Button>
				</div>
			{/if}

			<div
				class="reader-host"
				class:reading={readingWide}
				bind:this={readerHost}
				style:--host-top="{readerHostTop}px"
			>
				<ReaderPanes
					bind:this={panes}
					bind:chatOpen={readerChatOpen}
					bind:chatScope={readerChatScope}
					projectId={readerProjectId ?? ''}
					projectName={readerProject?.name ??
						projectNameFor(readerProjectId) ??
						'Project'}
					canWrite={readerProject?.can_write ?? true}
					workspace={readerProject?.kind === 'workspace'}
					reader={readerItem}
					order={readerOrder}
					titleOf={readerTitle}
					showProject={true}
					onOpenItem={openReaderItem}
					onCloseItem={() => (readerItem = null)}
					onChanged={handleReaderChanged}
					onTaskState={handleReaderTaskState}
				>
					{#snippet list()}
						<div class="today-list">
							{#if twoWeekDays.length > 0 && (hasProjects || twoWeeksHaveEvents)}
								<ErrorBoundary area="today-two-weeks">
									<TodayTwoWeeks
										days={twoWeekDays}
										compact={phoneQuery.current}
										projectNameOf={projectNameFor}
										onOpenTask={openTaskById}
										canOpenTask={canOpenTaskById}
									/>
								</ErrorBoundary>
							{/if}
							{#if agenda.allDay.length > 0}
								<section class="mt-4" aria-label="All-day events">
									<h2 class="mb-3 text-sm font-medium text-foreground">
										All day
									</h2>
									<div class="flex flex-wrap items-center gap-2">
										{#each agenda.allDay as event (event.calendar_item_id)}
											{@const eventTitle = event.title ?? 'Untitled event'}
											{@const eventProjectName = projectNameFor(
												event.project_id
											)}
											<span
												class="inline-flex max-w-full min-w-0 items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs text-foreground"
												title={eventProjectName
													? `${eventTitle} · ${eventProjectName}`
													: eventTitle}
											>
												<Calendar
													class="h-3 w-3 shrink-0 text-muted-foreground"
												/>
												<span class="min-w-0 truncate">{eventTitle}</span>
												{#if eventProjectName}
													<span
														class="shrink-0 text-muted-foreground"
														aria-hidden="true">·</span
													>
													<span
														class="min-w-0 truncate text-muted-foreground"
													>
														{eventProjectName}
													</span>
												{/if}
											</span>
										{/each}
									</div>
								</section>
							{/if}

							{#if agenda.schedule.length > 0}
								<section class="mt-4" aria-label="Today's schedule">
									<div class="mb-2 flex items-center gap-2">
										<h2 class="text-sm font-medium text-foreground">
											Schedule
										</h2>
										<span class="text-xs stamp text-muted-foreground"
											>{agenda.schedule.length}</span
										>
									</div>
									<div class="border-y border-border/70">
										{#each agenda.schedule as entry, index (entry.key)}
											{#if index === nowMarkerIndex}
												<div
													class="flex items-center gap-2"
													aria-hidden="true"
												>
													<div
														class="w-12 shrink-0 text-right text-2xs sm:w-16 font-medium stamp text-accent"
													>
														{fmtTime(new Date(nowMs).toISOString())}
													</div>
													<div class="h-px flex-1 bg-accent/40"></div>
												</div>
											{/if}
											<ErrorBoundary
												area="today-agenda-row"
												context={{ kind: entry.kind }}
											>
												<TodayAgendaRow
													kind={entry.kind}
													title={entry.title}
													rowId={entry.task?.id ??
														entry.linkedTask?.id ??
														null}
													selected={readerItem?.kind === 'task' &&
														readerItem.id ===
															(entry.task?.id ??
																entry.linkedTask?.id)}
													timeLabel={entry.timeLabel}
													metaLabel={entry.metaLabel}
													stateKey={entry.task?.state_key ??
														entry.linkedTask?.state_key ??
														null}
													done={entry.task
														? doneIds.has(entry.task.id)
														: entry.linkedTask
															? doneIds.has(entry.linkedTask.id)
															: false}
													past={entryIsPast(entry)}
													current={entryIsCurrent(entry)}
													projectName={entry.task?.project_name ??
														entry.linkedTask?.project_name ??
														projectNameFor(
															entry.event?.project_id ?? null
														)}
													projectHref={entry.task
														? `/projects/${entry.task.project_id}`
														: entry.linkedTask
															? `/projects/${entry.linkedTask.project_id}`
															: entry.event?.project_id
																? `/projects/${entry.event.project_id}`
																: null}
													onChat={() =>
														entry.kind === 'task' && entry.task
															? openTaskChat(entry.task)
															: openEventChat(entry)}
													onOpenTask={entry.task
														? () => openTask(entry.task!)
														: entry.linkedTask
															? () => openTask(entry.linkedTask!)
															: null}
													onToggleDone={entry.task
														? () => toggleDone(entry.task!)
														: entry.linkedTask
															? () => toggleDone(entry.linkedTask!)
															: null}
												/>
											</ErrorBoundary>
										{/each}
										{#if nowMarkerIndex === agenda.schedule.length}
											<div class="flex items-center gap-2" aria-hidden="true">
												<div
													class="w-12 shrink-0 text-right text-2xs sm:w-16 font-medium stamp text-accent"
												>
													{fmtTime(new Date(nowMs).toISOString())}
												</div>
												<div class="h-px flex-1 bg-accent/40"></div>
											</div>
										{/if}
									</div>
								</section>
							{/if}

							{#if agenda.anytime.length > 0}
								<section class="mt-4" aria-label="Due this week and new">
									<div class="mb-2 flex items-center gap-2">
										<h2 class="text-sm font-medium text-foreground">
											Due this week and new
										</h2>
										<span class="text-xs stamp text-muted-foreground"
											>{agenda.anytime.length}</span
										>
									</div>
									<ErrorBoundary area="today-tasks">
										<TodayTaskGroups
											tasks={agenda.anytime}
											{doneIds}
											selectedId={readerItem?.kind === 'task'
												? readerItem.id
												: null}
											onChat={openTaskChat}
											onOpenTask={openTask}
											onToggleDone={toggleDone}
											metaOf={taskMeta}
										/>
									</ErrorBoundary>
								</section>
							{/if}

							<ErrorBoundary area="today-waiting">
								<TodayWaitingSection
									items={waitingItems}
									onOpen={openWaiting}
									onNudge={(item) => void nudgeWaiting(item)}
									onSetStatus={setWaitingStatus}
								/>
							</ErrorBoundary>

							{#if isClearDay && hasProjects && !activationProject}
								{#if waitingProjects.length > 0}
									<!-- Nothing dated today, but there's undated work. Surface each project's
					     next move so the day is never a dead end. -->
									<section class="mt-4" aria-label="What's waiting">
										<div
											class="rounded-xl border border-border bg-card p-4 sm:p-6"
										>
											<div class="mb-3 flex items-center gap-2">
												<Sparkles
													class="h-4 w-4 shrink-0 text-muted-foreground"
												/>
												<h2 class="text-sm font-medium text-foreground">
													Your projects' next moves
												</h2>
											</div>
											<ul class="flex flex-col gap-1">
												{#each waitingProjects as project (project.id)}
													<li>
														<a
															href={`/projects/${project.id}`}
															class="group flex min-h-11 items-start gap-3 rounded-lg px-2 py-3 motion-reduce:transition-none hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
															title={project.next_step_long ??
																project.next_step_short ??
																project.name}
														>
															<span
																class="mt-0.5 shrink-0 text-xs font-medium text-muted-foreground"
															>
																Next
															</span>
															<span class="min-w-0 flex-1">
																<span
																	class="block text-sm leading-relaxed text-foreground [overflow-wrap:anywhere]"
																>
																	{project.next_step_short}
																</span>
																<span
																	class="mt-1 block truncate text-xs text-muted-foreground"
																>
																	{project.name}
																</span>
															</span>
														</a>
													</li>
												{/each}
											</ul>
											<div class="mt-3">
												<Button
													onclick={openDayChat}
													variant="outline"
													size="sm"
													icon={MessageCircle}
												>
													Plan my day
												</Button>
											</div>
										</div>
									</section>
								{:else}
									<div
										class="mt-8 flex flex-col items-center gap-4 rounded-xl border border-border bg-card p-6 sm:p-10 text-center"
									>
										<Sparkles
											class="h-4 w-4 sm:h-5 sm:w-5 text-muted-foreground"
										/>
										<div>
											<h2 class="text-sm font-medium text-foreground">
												{#if (feed?.overdueCount ?? 0) > 0}
													Nothing due today
												{:else}
													Clear day ahead
												{/if}
											</h2>
											<p
												class="mt-1 text-sm leading-relaxed text-muted-foreground"
											>
												{#if (feed?.overdueCount ?? 0) > 0}
													Nothing scheduled today. You have {feed?.overdueCount}
													overdue — triage them or plan the day with a chat.
												{:else}
													Nothing scheduled and no tasks due. Capture
													what's on your mind or plan the day with a chat.
												{/if}
											</p>
										</div>
										<Button
											onclick={openDayChat}
											variant="outline"
											size="sm"
											icon={MessageCircle}
										>
											Plan my day
										</Button>
									</div>
								{/if}
							{/if}
						</div>
					{/snippet}
				</ReaderPanes>
			</div>
		{/if}
		{#if changesFeed && !readingWide}
			<ErrorBoundary area="today-what-changed">
				<WhatChangedSection feed={changesFeed} onChatAboutEntry={openReceiptChat} />
			</ErrorBoundary>
		{/if}
		{#if feed && hasProjects && !readingWide && !activationProject}
			<nav
				class="mt-6 flex flex-wrap items-center gap-2 border-t border-border/70 pt-4"
				aria-label="More ways in"
			>
				<Button
					variant="outline"
					size="sm"
					icon={LayoutGrid}
					aria-pressed={layoutOpen}
					onclick={() => (layoutOpen = !layoutOpen)}>Lay it out</Button
				>
				<Button variant="outline" size="sm" icon={MessageCircle} onclick={openDayChat}
					>Talk it through</Button
				>
				{#if dayPart !== 'morning' && !closeOpen}
					<Button variant="outline" size="sm" onclick={openCloseOut}
						>Close out the day</Button
					>
				{/if}
			</nav>
			{#if layoutOpen}
				<section class="mt-3" aria-label="Every project's next move">
					<h2 class="text-xs font-medium text-muted-foreground">
						Every project's next move
					</h2>
					<ul class="mt-2 rounded-xl border border-border bg-card">
						{#each (feed?.projects ?? []).filter((project) => project.kind !== 'workspace' && isActiveFacing(project.state_key) && project.next_step_short) as project (project.id)}
							<li class="border-t border-border/70 first:border-t-0">
								<a
									href={`/projects/${project.id}`}
									class="block min-h-11 px-3 py-3 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
								>
									<span class="block text-sm font-medium text-foreground"
										>{project.name}</span
									>
									<span
										class="block text-xs text-muted-foreground [overflow-wrap:anywhere]"
										>{project.next_step_short}</span
									>
								</a>
							</li>
						{/each}
					</ul>
				</section>
			{/if}
			<ErrorBoundary area="today-repeated">
				<TodayRepeatedSuggestions
					items={repeated}
					onChoose={chooseRepeated}
					onUndo={undoRepeated}
				/>
			</ErrorBoundary>
		{/if}
	</main>
</div>

{#if AgentChatModalComponent && chatOpen}
	<AgentChatModalComponent
		isOpen={true}
		contextType={chatConfig.contextType ?? 'global'}
		entityId={chatConfig.entityId}
		initialChatSessionId={chatConfig.sessionId ?? null}
		onSessionChange={(sessionId: string | null) => {
			if (sessionId && chatConfig.contextType === 'project_create')
				creationSessionId = sessionId;
		}}
		initialProjectFocus={chatConfig.focus ?? null}
		initialDraft={chatConfig.draft ?? null}
		autoSendInitialDraft={chatConfig.autoSend ?? false}
		onClose={handleChatClose}
	/>
{/if}

{#if DailyBriefModalComponent && briefModalBrief}
	<DailyBriefModalComponent
		isOpen={true}
		brief={briefModalBrief}
		briefDate={briefModalBrief.brief_date}
		onClose={() => (briefModalBrief = null)}
		onchat={openBriefChat}
	/>
{/if}

{#if BriefChatModalComponent && briefChatBrief}
	<BriefChatModalComponent
		isOpen={true}
		brief={briefChatBrief}
		initialChatSessionId={briefChatSessionId}
		onClose={handleBriefChatClose}
	/>
{/if}

{#if InboxModalComponent}
	<InboxModalComponent isOpen={inboxOpen} onClose={handleInboxClose} />
{/if}

{#if OverdueModalComponent}
	<OverdueModalComponent isOpen={overdueOpen} onClose={handleOverdueClose} />
{/if}

<style>
	.reader-host {
		display: flex;
		min-width: 0;
		flex-direction: column;
	}

	/* Reading on a wide screen: the day's list and the open task fill the window below the
	   header, like the project page. */
	@media (min-width: 768px) {
		.reader-host.reading {
			--list-w: 380px;
			height: calc(100dvh - var(--host-top, 160px) - 12px);
			min-height: 420px;
			margin-top: 12px;
			overflow: hidden;
			border: 1px solid hsl(var(--border));
			border-radius: 14px;
			background: hsl(var(--card));
			box-shadow: var(--shadow-ink);
		}

		.reader-host.reading .today-list {
			padding: 0 10px 12px;
		}
	}
</style>
