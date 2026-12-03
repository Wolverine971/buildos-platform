<!-- apps/web/src/lib/components/project/ProjectCalendarPanel.svelte -->
<!--
	A project's calendar: its tasks and events, zoomable from a day out to a year, with the
	person's own Google calendars drawn faint behind them so clashes are easy to spot.
-->
<script lang="ts">
	import { addDays } from 'date-fns';
	import { AlertCircle } from 'lucide-svelte';
	import CalendarView from '$lib/components/scheduling/CalendarView.svelte';
	import {
		fetchCalendarItems,
		fetchConnectedGoogleCalendarEvents
	} from '$lib/services/calendar-items.service';
	import {
		fetchGoogleCalendarConnections,
		hasActiveGoogleConnection,
		startGoogleCalendarConnect,
		type GoogleCalendarConnectionsResult
	} from '$lib/services/google-calendar-connect';
	import { toastService } from '$lib/stores/toast.store';
	import type { CalendarItem } from '$lib/types/calendar-items';
	import {
		getCalendarViewRange,
		isMultiMonthMode,
		type CalendarViewMode
	} from '$lib/utils/calendar-zoom';
	import {
		formatProjectRangeSummary,
		getOverlaySourceName,
		getOverlaySources,
		summarizeProjectRange,
		toOverlayItems
	} from './project-calendar-overlay';
	import {
		loadProjectCalendarViewPrefs,
		saveProjectCalendarViewPrefs,
		type ProjectCalendarLayer
	} from './project-calendar-view-prefs';

	let {
		projectId,
		projectCalendarSourceId = null,
		refreshKey = 0,
		onItemSelect
	}: {
		projectId: string | null;
		/** This project's own Google calendar, left out of "your calendars" so nothing doubles. */
		projectCalendarSourceId?: string | null;
		refreshKey?: number;
		onItemSelect?: (item: CalendarItem) => void;
	} = $props();

	const BUFFER_DAYS = 7;
	const ALL_DAY_HOURS = {
		work_start_time: '00:00',
		work_end_time: '24:00',
		working_days: [0, 1, 2, 3, 4, 5, 6]
	};
	const HEX_COLOR = /^#[0-9a-f]{6}$/i;
	const LAYERS: { key: ProjectCalendarLayer; label: string }[] = [
		{ key: 'due', label: 'Due dates' },
		{ key: 'range', label: 'Work blocks' },
		{ key: 'events', label: 'Events' },
		{ key: 'start', label: 'Start dates' }
	];

	let prefs = $state(loadProjectCalendarViewPrefs());
	let viewMode = $state<CalendarViewMode>('month');
	let currentDate = $state(new Date());
	let projectItems = $state.raw<CalendarItem[]>([]);
	let googleEvents = $state.raw<Parameters<typeof toOverlayItems>[0]>([]);
	let connections = $state.raw<GoogleCalendarConnectionsResult | null>(null);
	let connectionsLoaded = $state(false);
	let loading = $state(false);
	let refreshing = $state(false);
	let error = $state<string | null>(null);
	let overlayWarning = $state<string | null>(null);
	let connecting = $state(false);
	let requestId = 0;
	let overlayRequestId = 0;

	let overlaySources = $derived(
		connections?.kind === 'multi'
			? getOverlaySources(connections.payload, projectCalendarSourceId)
			: []
	);
	let hasGoogle = $derived(hasActiveGoogleConnection(connections));
	let canOverlay = $derived(
		connections?.kind === 'legacy' || (hasGoogle && overlaySources.length > 0)
	);
	/** A year of someone's meetings is noise at that scale and a heavy read; stop at 3 months. */
	let overlayTooWide = $derived(viewMode === 'half' || viewMode === 'year');
	let overlayOn = $derived(prefs.showOwnCalendars && canOverlay && !overlayTooWide);

	let ownItems = $derived(
		overlayOn
			? toOverlayItems(googleEvents, {
					sources: overlaySources,
					projectCalendarSourceId,
					hiddenSourceIds: prefs.hiddenSourceIds
				})
			: []
	);

	let visibleProjectItems = $derived(
		projectItems.filter((item) => {
			if (item.item_type === 'event') return prefs.layers.events;
			if (item.item_kind === 'range') return prefs.layers.range;
			if (item.item_kind === 'start') return prefs.layers.start;
			return prefs.layers.due;
		})
	);

	let viewRange = $derived(getCalendarViewRange(currentDate, viewMode));
	let summary = $derived(summarizeProjectRange(visibleProjectItems, ownItems, viewRange));
	let summaryText = $derived.by(() => {
		let text = formatProjectRangeSummary(summary);
		if (overlayOn && summary.clashes > 0) {
			text += ` · ${summary.clashes} ${summary.clashes === 1 ? 'date clashes' : 'dates clash'} with your calendar`;
		}
		return text;
	});

	function getItemColorClass(item: CalendarItem): string {
		if (item.item_type === 'task') {
			if (item.item_kind === 'range') return 'bg-success/10 border border-success/30';
			if (item.item_kind === 'start') return 'bg-info/10 border border-info/30';
			return 'bg-warning/15 border border-warning/35';
		}
		return 'bg-accent/10 border border-accent/25';
	}

	function getOwnColor(item: CalendarItem): string | undefined {
		const color = item.calendar_source_color;
		return color && HEX_COLOR.test(color) ? color : undefined;
	}

	let calendarEvents = $derived([
		...visibleProjectItems.map((item) => ({
			summary: item.title || '(Untitled)',
			start: { dateTime: item.start_at },
			end: { dateTime: item.end_at || item.start_at },
			allDay: item.all_day ?? false,
			itemType: item.item_type,
			itemKind: item.item_kind,
			htmlLink: (item.props?.external_link as string | undefined) ?? undefined,
			externalLink: (item.props?.external_link as string | undefined) ?? undefined,
			colorClass: getItemColorClass(item),
			calendarItem: item
		})),
		...ownItems.map((item) => ({
			summary: item.title || '(Untitled)',
			start: { dateTime: item.start_at },
			end: { dateTime: item.end_at || item.start_at },
			allDay: item.all_day ?? false,
			itemType: 'event',
			itemKind: 'event',
			htmlLink: (item.props?.external_link as string | undefined) ?? undefined,
			externalLink: (item.props?.external_link as string | undefined) ?? undefined,
			colorClass:
				'calendar-muted-stripes bg-muted/40 border border-dashed border-border opacity-80',
			accentColor: getOwnColor(item),
			sourceLabel: item.calendar_source_label ?? 'Your calendar',
			muted: true,
			calendarItem: item
		}))
	]);

	function setPrefs(next: typeof prefs) {
		prefs = next;
		saveProjectCalendarViewPrefs(next);
	}

	function toggleLayer(layer: ProjectCalendarLayer) {
		setPrefs({ ...prefs, layers: { ...prefs.layers, [layer]: !prefs.layers[layer] } });
	}

	function toggleOwnCalendars() {
		setPrefs({ ...prefs, showOwnCalendars: !prefs.showOwnCalendars });
	}

	function toggleSource(sourceId: string) {
		const hidden = prefs.hiddenSourceIds.includes(sourceId)
			? prefs.hiddenSourceIds.filter((id) => id !== sourceId)
			: [...prefs.hiddenSourceIds, sourceId];
		setPrefs({ ...prefs, hiddenSourceIds: hidden });
	}

	async function connectGoogle() {
		if (!projectId || connecting) return;
		connecting = true;
		try {
			await startGoogleCalendarConnect(`/projects/${projectId}?calendar=open`);
		} catch (connectError) {
			toastService.error(
				connectError instanceof Error
					? connectError.message
					: 'Could not start Google sign-in'
			);
			connecting = false;
		}
	}

	function fetchWindow(date: Date, mode: CalendarViewMode) {
		const range = getCalendarViewRange(date, mode);
		if (isMultiMonthMode(mode)) return range;
		return { start: addDays(range.start, -BUFFER_DAYS), end: addDays(range.end, BUFFER_DAYS) };
	}

	async function loadProjectItems(
		selectedProjectId: string,
		date: Date,
		mode: CalendarViewMode,
		options: { isRefresh?: boolean } = {}
	) {
		const activeRequestId = ++requestId;
		if (options.isRefresh) refreshing = true;
		else loading = true;
		error = null;

		try {
			const window = fetchWindow(date, mode);
			// Every layer is fetched; the Show toggles filter in the browser so they're instant.
			const items = await fetchCalendarItems({
				start: window.start.toISOString(),
				end: window.end.toISOString(),
				includeEvents: true,
				includeTaskRange: true,
				includeTaskStart: true,
				includeTaskDue: true,
				projectIds: [selectedProjectId]
			});
			if (activeRequestId !== requestId || selectedProjectId !== projectId) return;
			projectItems = items;
		} catch (loadError) {
			if (activeRequestId !== requestId || selectedProjectId !== projectId) return;
			console.error(
				'[ProjectCalendarPanel] Failed to load project calendar items:',
				loadError
			);
			error =
				loadError instanceof Error
					? loadError.message
					: 'Failed to load project calendar items';
			projectItems = [];
		} finally {
			if (activeRequestId === requestId) {
				loading = false;
				refreshing = false;
			}
		}
	}

	async function loadOwnEvents(date: Date, mode: CalendarViewMode) {
		const activeRequestId = ++overlayRequestId;
		try {
			const window = fetchWindow(date, mode);
			const payload = await fetchConnectedGoogleCalendarEvents({
				start: window.start.toISOString(),
				end: window.end.toISOString(),
				maxResults: 500,
				timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone
			});
			if (activeRequestId !== overlayRequestId) return;
			googleEvents = (payload.events ?? []) as typeof googleEvents;
			overlayWarning = payload.partial
				? 'Some of your calendars took too long to answer. The rest are shown.'
				: null;
		} catch (overlayError) {
			if (activeRequestId !== overlayRequestId) return;
			console.warn(
				'[ProjectCalendarPanel] Could not read your Google calendars:',
				overlayError
			);
			googleEvents = [];
			overlayWarning = 'Your own Google calendars could not be read just now.';
		}
	}

	$effect(() => {
		void fetchGoogleCalendarConnections()
			.then((result) => (connections = result))
			.catch(() => (connections = null))
			.finally(() => (connectionsLoaded = true));
	});

	$effect(() => {
		const selectedProjectId = projectId;
		const date = currentDate;
		const mode = viewMode;
		void refreshKey;
		if (!selectedProjectId) {
			projectItems = [];
			return;
		}
		void loadProjectItems(selectedProjectId, date, mode);
	});

	$effect(() => {
		const date = currentDate;
		const mode = viewMode;
		void refreshKey;
		if (!overlayOn) return;
		void loadOwnEvents(date, mode);
	});

	function handleRefresh() {
		if (!projectId) return;
		void loadProjectItems(projectId, currentDate, viewMode, { isRefresh: true });
		if (overlayOn) void loadOwnEvents(currentDate, viewMode);
	}

	function resolveCalendarItem(event: any): CalendarItem | null {
		return event?.calendarItem || event?.originalEvent?.calendarItem || null;
	}

	function handleEventClick(event: any) {
		const item = resolveCalendarItem(event);
		if (!item) return;
		if (item.source_table === 'google_calendar') {
			const link = item.props?.external_link;
			if (typeof link === 'string' && link.startsWith('https://')) {
				window.open(link, '_blank', 'noopener,noreferrer');
			}
			return;
		}
		onItemSelect?.(item);
	}

	const chipBase =
		'inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none';

	function chipClass(on: boolean): string {
		return on
			? `${chipBase} border-border-strong bg-card text-foreground`
			: `${chipBase} border-dashed border-border bg-transparent text-muted-foreground hover:text-foreground`;
	}
</script>

{#snippet subbar()}
	<div class="flex flex-wrap items-center gap-x-2 gap-y-2 border-b border-border px-3 py-2">
		{#if canOverlay}
			<button
				type="button"
				class={chipClass(prefs.showOwnCalendars)}
				aria-pressed={prefs.showOwnCalendars}
				onclick={toggleOwnCalendars}
			>
				<span
					class="calendar-muted-stripes h-2.5 w-2.5 rounded-sm bg-muted"
					aria-hidden="true"
				></span>
				Your calendars
			</button>
			{#if prefs.showOwnCalendars && !overlayTooWide && overlaySources.length > 1}
				{#each overlaySources as source (source.id)}
					{@const on = !prefs.hiddenSourceIds.includes(source.id)}
					<button
						type="button"
						class={chipClass(on)}
						aria-pressed={on}
						onclick={() => toggleSource(source.id)}
						title={on ? 'Hide this calendar' : 'Show this calendar'}
					>
						<span
							class="h-2 w-2 rounded-full bg-muted-foreground"
							style:background-color={source.backgroundColor &&
							HEX_COLOR.test(source.backgroundColor)
								? source.backgroundColor
								: undefined}
							aria-hidden="true"
						></span>
						<span class="max-w-[10rem] truncate">{getOverlaySourceName(source)}</span>
					</button>
				{/each}
			{/if}
		{:else if connectionsLoaded && !hasGoogle}
			<button
				type="button"
				class={chipClass(false)}
				onclick={connectGoogle}
				disabled={connecting}
			>
				{connecting ? 'Opening Google…' : 'Show your Google Calendar here'}
			</button>
		{/if}

		<span class="mx-1 hidden h-4 w-px bg-border sm:inline-block" aria-hidden="true"></span>
		<div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="Show on calendar">
			{#each LAYERS as layer (layer.key)}
				<button
					type="button"
					class={chipClass(prefs.layers[layer.key])}
					aria-pressed={prefs.layers[layer.key]}
					onclick={() => toggleLayer(layer.key)}
				>
					{layer.label}
				</button>
			{/each}
		</div>

		<p class="w-full text-xs text-muted-foreground sm:ml-auto sm:w-auto" aria-live="polite">
			{summaryText}
			{#if prefs.showOwnCalendars && canOverlay && overlayTooWide}
				<span class="block sm:inline">
					· Zoom to 3 months or closer to see your own events</span
				>
			{/if}
		</p>
		{#if overlayWarning && overlayOn}
			<p class="w-full text-xs text-warning">{overlayWarning}</p>
		{/if}
	</div>
{/snippet}

<div class="space-y-2">
	{#if error}
		<div
			class="rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 tx tx-static tx-weak"
			role="alert"
		>
			<div class="flex items-start gap-2">
				<AlertCircle class="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
				<div class="min-w-0 flex-1">
					<h3 class="text-xs font-semibold text-destructive">Error loading calendar</h3>
					<p class="mt-0.5 text-xs text-destructive/80">{error}</p>
				</div>
			</div>
		</div>
	{/if}

	<div
		class="min-h-[28rem] overflow-hidden rounded-lg border border-border bg-card shadow-ink sm:min-h-[32rem]"
	>
		<CalendarView
			zoomLevels
			{viewMode}
			{currentDate}
			events={calendarEvents}
			workingHours={ALL_DAY_HOURS}
			{loading}
			{refreshing}
			{subbar}
			ondateChange={(date) => (currentDate = date)}
			onviewModeChange={(mode) => (viewMode = mode)}
			onrefresh={handleRefresh}
			oneventClick={handleEventClick}
		/>
	</div>
</div>
