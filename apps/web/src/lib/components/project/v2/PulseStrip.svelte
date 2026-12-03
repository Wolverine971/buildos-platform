<!-- apps/web/src/lib/components/project/v2/PulseStrip.svelte -->
<!--
	PulseStrip — v2 component

	Two layouts in one component, CSS-toggled by viewport:

	Desktop (sm+): two-column activity workspace
		- Left: Change history from project activity logs
		- Right: Schedule of overdue and upcoming dated work

	Mobile (< sm): single surface with a segmented History / Schedule tab strip.
		Only one list is visible at a time. Tap targets and meta rows are
		tuned for thumb use.

	Rows stay dense and clickable so the page reads like a familiar activity feed.
-->
<script lang="ts">
	import { staggerIn } from '$lib/attachments/stagger-in';
	import {
		Calendar,
		Clock,
		FileText,
		Flag,
		History,
		ListChecks,
		Sparkles,
		Target
	} from '$lib/icons/lucide';
	import type { ProjectLogEntityType, ProjectLogEntryWithMeta } from '@buildos/shared-types';
	import type { Goal, Milestone, OntoEvent, Task } from '$lib/types/onto';
	import { fetchProjectLogs } from '$lib/components/project/project-page-data-controller';
	import { getEventStartMs, isEventPast } from '$lib/components/project/project-event-filters';
	import { handleRovingTabKeydown } from '$lib/components/project/v2/board-a11y';
	import { isTaskDuePast, plainDayOf, taskDateForDisplay } from '$lib/utils/date-only-semantics';

	type UpcomingKind = 'task' | 'milestone' | 'goal' | 'event';

	type UpcomingItem = {
		id: string;
		kind: UpcomingKind;
		title: string;
		date: Date;
		state?: string | null;
		isOverdue: boolean;
		/** A plain date with no time: labeled in days, never hours. */
		allDay?: boolean;
	};

	let {
		projectId,
		tasks,
		milestones,
		goals,
		events,
		loadActivity = true,
		mode = 'pulse',
		onOpenEntity,
		onOpenCalendar
	}: {
		projectId: string;
		tasks: Task[];
		milestones: Milestone[];
		goals: Goal[];
		events: OntoEvent[];
		loadActivity?: boolean;
		mode?: 'pulse' | 'workspace';
		onOpenEntity: (kind: ProjectLogEntityType, id: string) => void;
		/** Set when the project has a linked calendar: adds "Open calendar" to Schedule. */
		onOpenCalendar?: () => void;
	} = $props();

	let logs = $state.raw<ProjectLogEntryWithMeta[]>([]);
	let logsLoading = $state(true);
	let logsLoadingMore = $state(false);
	let logsError = $state<string | null>(null);
	let logsTotal = $state(0);
	let logsHasMore = $state(false);
	let loadedLogsSignature = $state<string | null>(null);
	let showAllUpcoming = $state(false);

	let mobileTab = $state<'next' | 'recent'>('recent');

	// Roving-tabindex order must match the rendered tab order (recent, next).
	const MOBILE_TAB_ORDER = ['recent', 'next'] as const;
	let mobileTabButtons = $state<HTMLButtonElement[]>([]);

	function onMobileTabKeydown(event: KeyboardEvent, index: number) {
		handleRovingTabKeydown(
			event,
			index,
			MOBILE_TAB_ORDER.length,
			(target) => (mobileTab = MOBILE_TAB_ORDER[target]!),
			(target) => mobileTabButtons[target]?.focus()
		);
	}

	const currentLogsSignature = $derived(`${projectId}:${mode}`);
	const surfaceLabel = $derived(mode === 'workspace' ? 'Project activity' : 'Project pulse');
	const viewsLabel = $derived(
		mode === 'workspace' ? 'Project activity views' : 'Project pulse views'
	);

	async function loadLogs(
		requestProjectId = projectId,
		append = false,
		requestMode: 'pulse' | 'workspace' = mode
	) {
		const requestSignature = `${requestProjectId}:${requestMode}`;
		if (append) {
			if (logsLoadingMore || !logsHasMore) return;
			logsLoadingMore = true;
		} else {
			logsLoading = true;
		}
		logsError = null;
		try {
			const page = await fetchProjectLogs({
				projectId: requestProjectId,
				limit: requestMode === 'workspace' ? 20 : 12,
				offset: append ? logs.length : 0
			});
			if (currentLogsSignature !== requestSignature) return;
			logs = append ? [...logs, ...page.logs] : page.logs;
			logsTotal = page.total;
			logsHasMore = page.hasMore;
			loadedLogsSignature = requestSignature;
		} catch (err) {
			if (currentLogsSignature !== requestSignature) return;
			logsError = err instanceof Error ? err.message : 'Failed to load activity';
		} finally {
			if (currentLogsSignature === requestSignature) {
				if (append) {
					logsLoadingMore = false;
				} else {
					logsLoading = false;
				}
			}
		}
	}

	// Effect runs once after first mount AND every time projectId changes, but
	// only after the page lets secondary requests start.
	$effect(() => {
		const currentProjectId = projectId;
		const signature = currentLogsSignature;
		if (loadedLogsSignature !== signature) {
			logs = [];
			logsError = null;
			logsLoading = true;
			logsLoadingMore = false;
			logsTotal = 0;
			logsHasMore = false;
			showAllUpcoming = false;
		}
		if (!loadActivity || loadedLogsSignature === signature) return;
		void loadLogs(currentProjectId, false, mode);
	});

	// ----------------------------------------------------------------
	// Recently Done — collapse logs into one tile per entity
	// ----------------------------------------------------------------

	type RecentTile = {
		key: string;
		entityType: ProjectLogEntityType;
		entityId: string;
		name: string;
		action: string;
		when: Date;
		actor?: string | null;
		source?: string | null;
	};

	const recentTiles = $derived.by<RecentTile[]>(() => {
		const seen = new Set<string>();
		const out: RecentTile[] = [];
		for (const log of logs) {
			// Relationships are structural graph plumbing, not meaningful user activity.
			if (log.entity_type === 'edge') continue;
			const key = mode === 'workspace' ? log.id : `${log.entity_type}:${log.entity_id}`;
			if (mode === 'pulse') {
				if (seen.has(key)) continue;
				seen.add(key);
			}
			out.push({
				key,
				entityType: log.entity_type,
				entityId: log.entity_id,
				name: log.entity_name || `${log.entity_type}`,
				action: log.action,
				when: new Date(log.created_at),
				actor: log.actor_display_name ?? log.changed_by_name ?? null,
				source: log.source_label ?? fallbackSourceLabel(log.change_source ?? null)
			});
			if (mode === 'pulse' && out.length >= 6) break;
		}
		return out;
	});

	// ----------------------------------------------------------------
	// Up Next — upcoming dated work
	// ----------------------------------------------------------------

	const allUpcomingItems = $derived.by<UpcomingItem[]>(() => {
		const items: UpcomingItem[] = [];
		const nowMs = Date.now();

		for (const t of tasks) {
			if (t.state_key === 'done') continue;
			const ref = t.due_at || t.start_at;
			const boundary = t.due_at ? 'end' : 'start';
			const plain = t.due_at ? t.due_date : t.start_date;
			const date = taskDateForDisplay(ref, boundary, null, plain);
			if (!date) continue;
			items.push({
				id: t.id,
				kind: 'task',
				title: t.title,
				date,
				state: t.state_key,
				isOverdue: t.due_at
					? isTaskDuePast(t.due_at, nowMs, null, t.due_date)
					: date.getTime() < nowMs,
				allDay: plainDayOf(ref, boundary, null, plain) !== null
			});
		}

		for (const m of milestones) {
			const state = m.effective_state_key ?? m.state_key;
			if (state === 'completed') continue;
			if (!m.due_at) continue;
			const date = taskDateForDisplay(m.due_at, 'end', null, m.due_date);
			if (!date) continue;
			items.push({
				id: m.id,
				kind: 'milestone',
				title: m.title,
				date,
				state,
				isOverdue: isTaskDuePast(m.due_at, nowMs, null, m.due_date),
				allDay: plainDayOf(m.due_at, 'end', null, m.due_date) !== null
			});
		}

		for (const g of goals) {
			if (g.state_key === 'achieved' || g.state_key === 'abandoned') continue;
			if (!g.target_date) continue;
			const date = new Date(g.target_date);
			const dateMs = date.getTime();
			if (!Number.isFinite(dateMs)) continue;
			items.push({
				id: g.id,
				kind: 'goal',
				title: g.name,
				date,
				state: g.state_key,
				isOverdue: dateMs < nowMs
			});
		}

		for (const event of events) {
			if (event.deleted_at) continue;
			if (event.state_key === 'cancelled' || event.state_key === 'canceled') continue;
			const startMs = getEventStartMs(event);
			if (startMs === null || isEventPast(event, nowMs)) continue;
			const date = new Date(startMs < nowMs ? nowMs : startMs);
			items.push({
				id: event.id,
				kind: 'event',
				title: event.title,
				date,
				state: event.state_key,
				isOverdue: false
			});
		}

		// Sort: overdue first (oldest first), then upcoming (soonest first)
		items.sort((a, b) => {
			if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
			return a.date.getTime() - b.date.getTime();
		});

		return items;
	});
	const upcomingItems = $derived(
		mode === 'workspace'
			? showAllUpcoming
				? allUpcomingItems
				: allUpcomingItems.slice(0, 12)
			: allUpcomingItems.slice(0, 6)
	);

	// ----------------------------------------------------------------
	// Display helpers
	// ----------------------------------------------------------------

	function historyDay(date: Date): string {
		return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
	}

	function historyDateLabel(date: Date): string {
		const today = new Date();
		if (historyDay(date) === historyDay(today)) return 'Today';
		const yesterday = new Date(today);
		yesterday.setDate(today.getDate() - 1);
		if (historyDay(date) === historyDay(yesterday)) return 'Yesterday';
		return date.toLocaleDateString(undefined, {
			month: 'short',
			day: 'numeric',
			year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric'
		});
	}

	function relativeTime(date: Date): string {
		const diffMs = Date.now() - date.getTime();
		const diffSec = Math.round(diffMs / 1000);
		if (diffSec < 60) return 'just now';
		const diffMin = Math.round(diffSec / 60);
		if (diffMin < 60) return `${diffMin}m ago`;
		const diffHr = Math.round(diffMin / 60);
		if (diffHr < 24) return `${diffHr}h ago`;
		const diffDay = Math.round(diffHr / 24);
		if (diffDay < 7) return `${diffDay}d ago`;
		const diffWk = Math.round(diffDay / 7);
		if (diffWk < 4) return `${diffWk}w ago`;
		return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	}

	function relativeFuture(item: UpcomingItem): { label: string; isOverdue: boolean } {
		const date = item.date;
		if (item.allDay) {
			const today = new Date();
			const todayNoon = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12);
			const diffDay = Math.round((date.getTime() - todayNoon.getTime()) / 86_400_000);
			if (item.isOverdue) return { label: `${Math.max(1, -diffDay)}d late`, isOverdue: true };
			if (diffDay <= 0) return { label: 'today', isOverdue: false };
			if (diffDay === 1) return { label: 'tomorrow', isOverdue: false };
			if (diffDay < 14) return { label: `in ${diffDay}d`, isOverdue: false };
			return {
				label: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
				isOverdue: false
			};
		}
		const diffMs = date.getTime() - Date.now();
		const diffMin = Math.round(diffMs / 60000);
		if (diffMin === 0) return { label: 'now', isOverdue: false };
		if (diffMin < 0) {
			const past = Math.abs(diffMin);
			if (past < 60) return { label: `${past}m late`, isOverdue: true };
			const hrs = Math.round(past / 60);
			if (hrs < 24) return { label: `${hrs}h late`, isOverdue: true };
			const days = Math.round(hrs / 24);
			return { label: `${days}d late`, isOverdue: true };
		}
		if (diffMin < 60) return { label: `in ${diffMin}m`, isOverdue: false };
		const diffHr = Math.round(diffMin / 60);
		if (diffHr < 24) return { label: `in ${diffHr}h`, isOverdue: false };
		const diffDay = Math.round(diffHr / 24);
		if (diffDay < 14) return { label: `in ${diffDay}d`, isOverdue: false };
		return {
			label: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
			isOverdue: false
		};
	}

	function entityIcon(kind: ProjectLogEntityType | UpcomingKind) {
		switch (kind) {
			case 'task':
				return ListChecks;
			case 'milestone':
				return Flag;
			case 'goal':
				return Target;
			case 'plan':
			case 'event':
				return Calendar;
			case 'document':
			case 'note':
			case 'requirement':
				return FileText;
			default:
				return Sparkles;
		}
	}

	function actionVerb(action: string): string {
		switch (action) {
			case 'created':
				return 'added';
			case 'updated':
				return 'updated';
			case 'deleted':
				return 'removed';
			default:
				return action;
		}
	}

	// The server names the source ("BuildOS chat"); an outside agent is named in the
	// actor itself ("Your Codex added"), so it gets no "via" note.
	function fallbackSourceLabel(source: string | null): string | null {
		switch (source) {
			case 'chat':
				return 'BuildOS chat';
			case 'brain_dump':
				return 'brain dump';
			default:
				return null;
		}
	}

	function activityActorPhrase(tile: RecentTile): string {
		if (tile.actor) {
			return `${tile.actor} ${actionVerb(tile.action)}`;
		}
		return actionVerb(tile.action);
	}
</script>

<!-- Shown in Schedule when the project has a linked calendar; opens its month view. -->
{#snippet openCalendarLink()}
	<button
		type="button"
		onclick={() => onOpenCalendar?.()}
		class="inline-flex min-h-8 items-center gap-1 rounded-md px-1.5 text-xs font-medium text-accent hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11"
	>
		Open calendar
	</button>
{/snippet}

<!-- Mobile layout (< sm): segmented tabs, one list visible at a time -->
<section
	class="overflow-hidden sm:hidden {mode === 'workspace'
		? 'activity-workspace-mobile border-y border-border'
		: 'rounded-xl border border-border bg-card shadow-ink tx tx-frame tx-weak'}"
	aria-label={surfaceLabel}
>
	<div role="tablist" aria-label={viewsLabel} class="flex border-b border-border/60">
		<button
			bind:this={mobileTabButtons[0]}
			role="tab"
			type="button"
			id="pulse-tab-recent"
			aria-selected={mobileTab === 'recent'}
			aria-controls="pulse-panel-recent"
			tabindex={mobileTab === 'recent' ? 0 : -1}
			onclick={() => (mobileTab = 'recent')}
			onkeydown={(e) => onMobileTabKeydown(e, 0)}
			class="flex min-h-11 flex-1 items-center justify-center gap-2 px-3 py-2 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none pressable {mobileTab ===
			'recent'
				? 'text-foreground bg-muted/40 border-b-2 border-accent -mb-px'
				: 'text-muted-foreground hover:text-foreground hover:bg-muted/40 border-b-2 border-transparent'}"
		>
			<History
				class="w-3.5 h-3.5 {mobileTab === 'recent'
					? 'text-foreground'
					: 'text-muted-foreground'}"
			/>
			<span>{mode === 'workspace' ? 'History' : 'Recent'}</span>
			{#if mode !== 'workspace' && !logsLoading && recentTiles.length > 0}
				<span class="font-mono text-xs tabular-nums text-muted-foreground">
					{recentTiles.length}
				</span>
			{/if}
		</button>
		<button
			bind:this={mobileTabButtons[1]}
			role="tab"
			type="button"
			id="pulse-tab-next"
			aria-selected={mobileTab === 'next'}
			aria-controls="pulse-panel-next"
			tabindex={mobileTab === 'next' ? 0 : -1}
			onclick={() => (mobileTab = 'next')}
			onkeydown={(e) => onMobileTabKeydown(e, 1)}
			class="flex min-h-11 flex-1 items-center justify-center gap-2 px-3 py-2 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none pressable {mobileTab ===
			'next'
				? 'text-foreground bg-muted/40 border-b-2 border-accent -mb-px'
				: 'text-muted-foreground hover:text-foreground hover:bg-muted/40 border-b-2 border-transparent'}"
		>
			<Calendar
				class="w-3.5 h-3.5 {mobileTab === 'next'
					? 'text-foreground'
					: 'text-muted-foreground'}"
			/>
			<span>Schedule</span>
			{#if mode !== 'workspace' && upcomingItems.length > 0}
				<span class="font-mono text-xs tabular-nums text-muted-foreground">
					{upcomingItems.length}
				</span>
			{/if}
		</button>
	</div>

	{#if mobileTab === 'next'}
		<div
			id="pulse-panel-next"
			role="tabpanel"
			aria-labelledby="pulse-tab-next"
			class={mode === 'workspace' ? 'activity-workspace-list' : 'space-y-2 p-2'}
		>
			{#if onOpenCalendar}
				<div class="flex justify-end px-1 pb-1">{@render openCalendarLink()}</div>
			{/if}
			{#if upcomingItems.length === 0}
				<p class="text-xs text-muted-foreground px-2 py-4 text-center">
					No scheduled work yet
				</p>
			{:else}
				{#each upcomingItems as item, index (`${item.kind}:${item.id}`)}
					{#if mode === 'workspace' && (index === 0 || item.isOverdue !== upcomingItems[index - 1]!.isOverdue)}
						<h3 {@attach staggerIn()} class="activity-group-label">
							{item.isOverdue ? 'Overdue' : 'Upcoming'}
						</h3>
					{/if}
					{@const Icon = entityIcon(item.kind)}
					{@const future = relativeFuture(item)}
					<button
						{@attach staggerIn()}
						type="button"
						onclick={() => onOpenEntity(item.kind, item.id)}
						class={mode === 'workspace'
							? 'activity-upcoming-row group'
							: 'min-h-11 w-full rounded-lg border border-border/60 bg-background px-3 py-2 text-left transition-colors hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:bg-muted motion-reduce:transition-none pressable'}
					>
						<div class="flex items-start gap-2 min-w-0">
							<Icon class="w-4 h-4 mt-0.5 shrink-0 text-muted-foreground" />
							<div class="min-w-0 flex-1">
								<div class="flex min-w-0 items-baseline justify-between gap-2">
									<p class="line-clamp-1 text-sm font-medium text-foreground">
										{item.title}
									</p>
									{#if mode === 'workspace'}
										<span
											class="stamp shrink-0 text-2xs {future.isOverdue
												? 'font-medium text-destructive'
												: 'text-muted-foreground'}"
										>
											{future.label}
										</span>
									{/if}
								</div>
								<p class="mt-1 flex flex-wrap items-center gap-1 text-2xs">
									<span class="capitalize text-muted-foreground">{item.kind}</span
									>
									{#if mode !== 'workspace'}
										<span class="text-muted-foreground/50">·</span>
										<span
											class="stamp inline-flex items-center gap-1 {future.isOverdue
												? 'text-destructive font-medium'
												: 'text-muted-foreground'}"
										>
											<Clock class="w-3 h-3 shrink-0" />
											{future.label}
										</span>
									{/if}
									{#if item.kind === 'task' && item.state === 'in_progress'}
										<span class="text-muted-foreground/50">·</span>
										<span class="text-muted-foreground">in progress</span>
									{:else if item.kind === 'task' && item.state === 'blocked'}
										<span class="text-muted-foreground/50">·</span>
										<span class="text-destructive font-medium">blocked</span>
									{/if}
								</p>
							</div>
						</div>
					</button>
				{/each}
				{#if mode === 'workspace' && allUpcomingItems.length > 12}
					<button
						type="button"
						class="workspace-list-action"
						aria-expanded={showAllUpcoming}
						onclick={() => (showAllUpcoming = !showAllUpcoming)}
					>
						{showAllUpcoming
							? 'Show fewer dated items'
							: `Show all ${allUpcomingItems.length} dated items`}
					</button>
				{/if}
			{/if}
		</div>
	{:else}
		<div
			id="pulse-panel-recent"
			role="tabpanel"
			aria-labelledby="pulse-tab-recent"
			class={mode === 'workspace'
				? 'activity-timeline-list activity-workspace-list'
				: 'space-y-2 p-2'}
		>
			{#if logsLoading}
				{#each Array(3) as _, i (i)}
					<div
						class="h-14 animate-status-pulse rounded-lg border border-border/60 bg-muted/40 motion-reduce:animate-none"
					></div>
				{/each}
			{:else if logsError}
				<p class="text-xs text-destructive px-2 py-3">{logsError}</p>
			{:else if recentTiles.length === 0}
				<p class="text-xs text-muted-foreground px-2 py-4 text-center">
					Nothing logged yet
				</p>
			{:else}
				{#each recentTiles as tile, index (tile.key)}
					{#if mode === 'workspace' && (index === 0 || historyDay(tile.when) !== historyDay(recentTiles[index - 1]!.when))}
						<h3 {@attach staggerIn()} class="activity-group-label">
							{historyDateLabel(tile.when)}
						</h3>
					{/if}
					{@const Icon = entityIcon(tile.entityType)}
					<button
						{@attach staggerIn()}
						type="button"
						onclick={() => onOpenEntity(tile.entityType, tile.entityId)}
						class={mode === 'workspace'
							? 'activity-timeline-row group'
							: 'min-h-11 w-full rounded-lg border border-border/60 bg-background px-3 py-2 text-left transition-colors hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset active:bg-muted motion-reduce:transition-none pressable'}
					>
						<div class="flex items-start gap-2 min-w-0">
							<Icon class="w-4 h-4 mt-0.5 shrink-0 text-muted-foreground" />
							<div class="min-w-0 flex-1">
								<div class="flex min-w-0 items-baseline justify-between gap-2">
									<p class="line-clamp-1 text-sm font-medium text-foreground">
										{tile.name}
									</p>
									{#if mode === 'workspace'}
										<time
											datetime={tile.when.toISOString()}
											class="stamp shrink-0 text-2xs text-muted-foreground"
										>
											{relativeTime(tile.when)}
										</time>
									{/if}
								</div>
								<p class="mt-1 line-clamp-1 text-2xs text-muted-foreground">
									<span>{activityActorPhrase(tile)}</span>
									<span
										class={mode === 'workspace'
											? 'sr-only'
											: 'mx-1 text-muted-foreground/50'}>·</span
									>
									<span class={mode === 'workspace' ? 'sr-only' : 'capitalize'}
										>{tile.entityType}</span
									>
									{#if mode !== 'workspace'}
										<span class="mx-1 text-muted-foreground/50">·</span>
										<span class="stamp">{relativeTime(tile.when)}</span>
									{/if}
									{#if mode === 'workspace' && tile.source}
										<span class="mx-1 text-muted-foreground/50">·</span><span
											>via {tile.source}</span
										>
									{/if}
								</p>
							</div>
						</div>
					</button>
				{/each}
				{#if mode === 'workspace' && logsHasMore}
					<button
						type="button"
						class="workspace-list-action"
						disabled={logsLoadingMore}
						onclick={() => void loadLogs(projectId, true, mode)}
					>
						{logsLoadingMore
							? 'Loading more activity…'
							: `Load more activity (${logs.length}/${logsTotal})`}
					</button>
				{/if}
			{/if}
		</div>
	{/if}
</section>

<!-- Desktop layout (sm+): side-by-side at md+, stacked at sm -->
<section
	class="hidden grid-cols-1 sm:grid {mode === 'workspace'
		? 'gap-6 md:grid-cols-[minmax(0,1.4fr)_minmax(18rem,0.8fr)]'
		: 'gap-3 sm:gap-4 md:grid-cols-2'}"
	aria-label={surfaceLabel}
>
	<!-- Recently Done -->
	<div
		class={mode === 'workspace'
			? 'activity-workspace-section min-w-0'
			: 'overflow-hidden rounded-xl border border-border bg-card shadow-ink tx tx-frame tx-weak'}
	>
		<header
			class="flex items-center justify-between gap-2 border-b border-border/60 {mode ===
			'workspace'
				? 'pb-3'
				: 'px-3 py-2 sm:px-4 sm:py-3'}"
		>
			<div class="flex items-center gap-2">
				<History class="w-4 h-4 shrink-0 text-muted-foreground" />
				<p class="text-xs sm:text-sm font-medium text-foreground">
					{mode === 'workspace' ? 'Change history' : 'Recent activity'}
				</p>
			</div>
			{#if mode !== 'workspace' && !logsLoading}
				<span class="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
					{recentTiles.length}
				</span>
			{/if}
		</header>

		<div
			class={mode === 'workspace'
				? 'activity-timeline-list activity-workspace-list'
				: 'space-y-2 p-2 sm:p-3'}
		>
			{#if logsLoading}
				{#each Array(3) as _, i (i)}
					<div
						class="h-12 animate-status-pulse rounded-lg border border-border/60 bg-muted/40 motion-reduce:animate-none"
					></div>
				{/each}
			{:else if logsError}
				<p class="text-xs text-destructive px-1 py-2">{logsError}</p>
			{:else if recentTiles.length === 0}
				<p class="text-xs text-muted-foreground px-1 py-3">Nothing logged yet</p>
			{:else}
				{#each recentTiles as tile, index (tile.key)}
					{#if mode === 'workspace' && (index === 0 || historyDay(tile.when) !== historyDay(recentTiles[index - 1]!.when))}
						<h3 {@attach staggerIn()} class="activity-group-label">
							{historyDateLabel(tile.when)}
						</h3>
					{/if}
					{@const Icon = entityIcon(tile.entityType)}
					<button
						{@attach staggerIn()}
						type="button"
						onclick={() => onOpenEntity(tile.entityType, tile.entityId)}
						class={mode === 'workspace'
							? 'activity-timeline-row group'
							: 'group min-h-11 w-full rounded-lg border border-border/60 bg-background px-3 py-2 text-left transition-colors hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none pressable'}
					>
						<div class="flex items-start gap-2 min-w-0">
							<Icon class="w-3.5 h-3.5 mt-0.5 shrink-0 text-muted-foreground" />
							<div class="min-w-0 flex-1">
								<div class="flex min-w-0 items-baseline justify-between gap-2">
									<p
										class="line-clamp-1 text-xs font-medium text-foreground sm:text-sm"
									>
										{tile.name}
									</p>
									{#if mode === 'workspace'}
										<time
											datetime={tile.when.toISOString()}
											class="stamp shrink-0 text-2xs text-muted-foreground"
										>
											{relativeTime(tile.when)}
										</time>
									{/if}
								</div>
								<p
									class="mt-1 line-clamp-1 text-2xs text-muted-foreground sm:text-xs"
								>
									<span>{activityActorPhrase(tile)}</span>
									<span
										class={mode === 'workspace'
											? 'sr-only'
											: 'mx-1 text-muted-foreground/50'}>·</span
									>
									<span class={mode === 'workspace' ? 'sr-only' : 'capitalize'}
										>{tile.entityType}</span
									>
									{#if mode !== 'workspace'}
										<span class="mx-1 text-muted-foreground/50">·</span>
										<span class="stamp">{relativeTime(tile.when)}</span>
									{/if}
									{#if tile.source}
										<span class="mx-1 text-muted-foreground/50">·</span>
										<span>via {tile.source}</span>
									{/if}
								</p>
							</div>
						</div>
					</button>
				{/each}
				{#if mode === 'workspace' && logsHasMore}
					<button
						type="button"
						class="workspace-list-action"
						disabled={logsLoadingMore}
						onclick={() => void loadLogs(projectId, true, mode)}
					>
						{logsLoadingMore
							? 'Loading more activity…'
							: `Load more activity (${logs.length}/${logsTotal})`}
					</button>
				{/if}
			{/if}
		</div>
	</div>

	<!-- Schedule -->
	<div
		class={mode === 'workspace'
			? 'activity-workspace-section min-w-0'
			: 'overflow-hidden rounded-xl border border-border bg-card shadow-ink tx tx-frame tx-weak'}
	>
		<header
			class="flex items-center justify-between gap-2 border-b border-border/60 {mode ===
			'workspace'
				? 'pb-3'
				: 'px-3 py-2 sm:px-4 sm:py-3'}"
		>
			<div class="flex items-center gap-2">
				<Calendar class="w-4 h-4 shrink-0 text-muted-foreground" />
				<p class="text-xs sm:text-sm font-medium text-foreground">Schedule</p>
			</div>
			<div class="flex shrink-0 items-center gap-3">
				{#if mode !== 'workspace' && upcomingItems.length > 0}
					<span class="font-mono text-xs tabular-nums text-muted-foreground">
						{upcomingItems.length}
					</span>
				{/if}
				{#if onOpenCalendar}
					{@render openCalendarLink()}
				{/if}
			</div>
		</header>

		<div class={mode === 'workspace' ? 'activity-workspace-list' : 'space-y-2 p-2 sm:p-3'}>
			{#if upcomingItems.length === 0}
				<p class="text-xs text-muted-foreground px-1 py-3">No scheduled work yet</p>
			{:else}
				{#each upcomingItems as item, index (`${item.kind}:${item.id}`)}
					{#if mode === 'workspace' && (index === 0 || item.isOverdue !== upcomingItems[index - 1]!.isOverdue)}
						<h3 {@attach staggerIn()} class="activity-group-label">
							{item.isOverdue ? 'Overdue' : 'Upcoming'}
						</h3>
					{/if}
					{@const Icon = entityIcon(item.kind)}
					{@const future = relativeFuture(item)}
					<button
						{@attach staggerIn()}
						type="button"
						onclick={() => onOpenEntity(item.kind, item.id)}
						class={mode === 'workspace'
							? 'activity-upcoming-row group'
							: 'group min-h-11 w-full rounded-lg border border-border/60 bg-background px-3 py-2 text-left transition-colors hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none pressable'}
					>
						<div class="flex items-start gap-2 min-w-0">
							<Icon class="w-3.5 h-3.5 mt-0.5 shrink-0 text-muted-foreground" />
							<div class="min-w-0 flex-1">
								<div class="flex min-w-0 items-baseline justify-between gap-2">
									<p
										class="line-clamp-1 text-xs font-medium text-foreground sm:text-sm"
									>
										{item.title}
									</p>
									{#if mode === 'workspace'}
										<span
											class="stamp shrink-0 text-2xs {future.isOverdue
												? 'font-medium text-destructive'
												: 'text-muted-foreground'}"
										>
											{future.label}
										</span>
									{/if}
								</div>
								<p class="mt-1 flex items-center gap-1 text-2xs sm:text-xs">
									<span class="capitalize text-muted-foreground">{item.kind}</span
									>
									{#if mode !== 'workspace'}
										<span class="text-muted-foreground/50">·</span>
										<Clock
											class="w-3 h-3 shrink-0 {future.isOverdue
												? 'text-destructive'
												: 'text-muted-foreground'}"
										/>
										<span
											class="stamp {future.isOverdue
												? 'text-destructive font-medium'
												: 'text-muted-foreground'}"
										>
											{future.label}
										</span>
									{/if}
									{#if item.kind === 'task' && item.state === 'in_progress'}
										<span class="text-muted-foreground/50">·</span>
										<span class="text-muted-foreground">in progress</span>
									{:else if item.kind === 'task' && item.state === 'blocked'}
										<span class="text-muted-foreground/50">·</span>
										<span class="text-destructive font-medium">blocked</span>
									{/if}
								</p>
							</div>
						</div>
					</button>
				{/each}
				{#if mode === 'workspace' && allUpcomingItems.length > 12}
					<button
						type="button"
						class="workspace-list-action"
						aria-expanded={showAllUpcoming}
						onclick={() => (showAllUpcoming = !showAllUpcoming)}
					>
						{showAllUpcoming
							? 'Show fewer dated items'
							: `Show all ${allUpcomingItems.length} dated items`}
					</button>
				{/if}
			{/if}
		</div>
	</div>
</section>

<style>
	.activity-workspace-mobile {
		background: transparent;
	}

	.activity-workspace-list {
		min-width: 0;
		padding: 0.25rem 0;
	}

	.activity-timeline-list {
		position: relative;
	}

	.activity-group-label {
		margin: 0;
		padding: 0.75rem 0.75rem 0.25rem;
		font-size: 0.75rem;
		font-weight: 400;
		color: hsl(var(--muted-foreground));
	}

	.activity-timeline-row,
	.activity-upcoming-row {
		position: relative;
		display: block;
		min-height: 52px;
		width: 100%;
		min-width: 0;
		border-radius: 0.5rem;
		padding: 0.75rem;
		text-align: left;
		transition:
			background-color 120ms cubic-bezier(0.22, 1, 0.36, 1),
			color 120ms cubic-bezier(0.22, 1, 0.36, 1);
	}

	.activity-timeline-row:hover,
	.activity-upcoming-row:hover {
		background: hsl(var(--muted) / 0.5);
	}

	.activity-timeline-row:focus-visible,
	.activity-upcoming-row:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}

	.activity-upcoming-row {
		border-bottom: 1px solid hsl(var(--border) / 0.7);
		border-radius: 0;
	}

	.activity-upcoming-row:last-of-type {
		border-bottom-color: transparent;
	}

	.workspace-list-action {
		display: inline-flex;
		min-height: 44px;
		width: 100%;
		align-items: center;
		justify-content: center;
		border-radius: 0.5rem;
		padding: 0.5rem 0.75rem;
		color: hsl(var(--muted-foreground));
		font-size: 0.75rem;
		font-weight: 500;
		transition:
			background-color 120ms cubic-bezier(0.22, 1, 0.36, 1),
			color 120ms cubic-bezier(0.22, 1, 0.36, 1);
	}

	.workspace-list-action:hover:not(:disabled) {
		background: hsl(var(--muted) / 0.5);
		color: hsl(var(--foreground));
	}

	.workspace-list-action:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}

	.workspace-list-action:disabled {
		cursor: wait;
		opacity: 0.6;
	}

	@media (prefers-reduced-motion: reduce) {
		.workspace-list-action,
		.activity-timeline-row,
		.activity-upcoming-row {
			transition: none;
		}
	}
</style>
