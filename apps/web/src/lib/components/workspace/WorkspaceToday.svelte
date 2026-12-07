<!-- apps/web/src/lib/components/workspace/WorkspaceToday.svelte -->
<!--
	Today, as one line through the day: what already happened (Earlier), where the clock is
	(Now), what is left today, who is waiting, and the next seven days (Coming up). It is the
	top section of the Workspace sidebar, and its own side on phones. This replaced the Today
	page; the page owns the windows it opens (brief, overdue, chat, the task reader).
-->
<script lang="ts">
	import { APP_HOME_PATH } from '$lib/config/app-home';
	import { resolve } from '$app/paths';
	import { formatInTimeZone } from 'date-fns-tz';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import {
		AlertCircle,
		Archive,
		ArrowUpRight,
		Calendar,
		Check,
		ChevronRight,
		Clock,
		Moon,
		Pencil,
		Plus,
		RefreshCcw,
		RotateCcw,
		Trash2
	} from '$lib/icons/lucide';
	import DashboardBriefWidget from '$lib/components/dashboard/DashboardBriefWidget.svelte';
	import TodayChip from '$lib/components/dashboard/TodayChip.svelte';
	import TodayWaitingSection from '$lib/components/today/TodayWaitingSection.svelte';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import {
		buildProjectEntityOpenHref,
		resolveEntityOpenAction
	} from '$lib/components/project/project-page-interactions';
	import { rowIsCurrent, type TimelineRow } from '$lib/components/today/today-timeline';
	import { trackLoopEvent } from '$lib/services/loop-telemetry';
	import type { DailyBrief } from '$lib/types/daily-brief';
	import type { TodayTask, TodayWaitingItem, WhatChangedEntry } from '$lib/types/today';
	import type { WorkspaceToday } from './workspace-today.svelte';

	let {
		today,
		user,
		hasProjects,
		onOpenTask,
		onOpenProject,
		onOpenCalendar,
		onViewBrief,
		onPreloadBrief,
		onOpenOverdue,
		onNudge,
		onOpenCloseOut
	}: {
		today: WorkspaceToday;
		user: { id: string; email?: string; is_admin?: boolean; timezone?: string | null };
		/** False on an empty account: no brief to offer yet. */
		hasProjects: boolean;
		/** Open a task in its project's card. */
		onOpenTask: (task: { id: string; project_id: string }) => void;
		onOpenProject: (projectId: string) => void;
		onOpenCalendar: () => void;
		onViewBrief: (brief: DailyBrief) => void;
		onPreloadBrief?: () => void;
		onOpenOverdue: () => void;
		/** Draft a follow-up to someone the person is waiting on. */
		onNudge: (item: TodayWaitingItem) => void;
		/** Open the evening close-out window. */
		onOpenCloseOut: () => void;
	} = $props();

	const startHere = $derived(today.startHere);
	/** "Due today · Spring launch": why it is the pick, then where it lives. */
	const startHereLine = $derived(
		startHere
			? [startHere.why.replace(/\.$/, ''), startHere.projectName].filter(Boolean).join(' · ')
			: ''
	);
	const closeOutCount = $derived(today.closeOutPicks.length);

	function openStartHere() {
		const pick = startHere;
		if (!pick) return;
		trackLoopEvent('loop_decision_made', 'today', {
			source_type: 'start_here',
			action: 'open',
			kind: pick.kind,
			project_id: pick.projectId
		});
		if (pick.task) openTask(pick.task);
		else if (pick.projectId) onOpenProject(pick.projectId);
	}

	const timeline = $derived(today.timeline);
	const timezone = $derived(today.feed?.timezone ?? 'UTC');
	const nowLabel = $derived(formatInTimeZone(new Date(today.nowMs), timezone, 'h:mm a'));

	// Earlier shows the newest few, right above Now; the rest wait behind one line.
	const EARLIER_SHOWN = 5;
	let earlierOpen = $state(false);
	const earlierShown = $derived(
		earlierOpen ? timeline.earlier : timeline.earlier.slice(-EARLIER_SHOWN)
	);
	const earlierHidden = $derived(timeline.earlier.length - earlierShown.length);

	let waitingOpen = $state(false);
	const waitingOnYou = $derived(
		today.waiting.filter((item) => item.direction === 'on_you').length
	);
	let openDays = $state<Record<string, boolean>>({});

	const nothingLeft = $derived(
		timeline.allDay.length === 0 && timeline.ahead.length === 0 && timeline.tasks.length === 0
	);

	function changeHref(entry: WhatChangedEntry): string | null {
		// Deleted and archived things have nowhere to land.
		if (entry.action === 'deleted' || entry.action === 'archived') return null;
		if (entry.entity_type === 'project') return `/projects/${entry.project_id}`;
		const resolution = resolveEntityOpenAction(entry.entity_type, entry.entity_id);
		if (resolution.result !== 'opened') return null;
		return buildProjectEntityOpenHref(
			entry.project_id,
			resolution.action.kind,
			resolution.action.entityId
		);
	}

	function changeWords(entry: WhatChangedEntry, count = 1): string {
		const verb =
			entry.action === 'created'
				? 'added'
				: entry.action === 'updated'
					? 'changed'
					: entry.action;
		return count > 1
			? `${entry.actor_label} ${verb} ${count} things`
			: `${entry.actor_label} ${verb}`;
	}
	/** Bursts of changes opened to show each one. */
	let openBursts = $state<Record<string, boolean>>({});

	function trackChangeOpen(entry: WhatChangedEntry) {
		trackLoopEvent('loop_surface_opened', 'today', {
			source_type: 'receipt_entity',
			entity_type: entry.entity_type,
			source_ref_id: entry.entity_id,
			project_id: entry.project_id
		});
	}

	function openTask(task: { id: string; project_id: string }) {
		trackLoopEvent('loop_surface_opened', 'today', {
			source_type: 'task_reader',
			source_ref_id: task.id,
			project_id: task.project_id
		});
		onOpenTask(task);
	}

	/** An event opens the task it is time for, else where it lives, else its project. */
	function openRow(row: TimelineRow) {
		if (row.task) openTask(row.task);
		else if (row.href) window.open(row.href, '_blank', 'noopener');
		else if (row.projectId) onOpenProject(row.projectId);
		else onOpenCalendar();
	}

	function openWaiting(item: TodayWaitingItem) {
		if (item.task_id && item.project_id)
			openTask({ id: item.task_id, project_id: item.project_id });
		else if (item.project_id) onOpenProject(item.project_id);
	}

	function daySummary(day: (typeof timeline.coming)[number]): string {
		const first = day.events[0];
		if (first) {
			const more = day.events.length - 1;
			return `${first.time ? `${first.time} ` : ''}${first.title}${more > 0 ? ` +${more}` : ''}`;
		}
		return day.tasks[0]?.title ?? '';
	}
</script>

{#snippet check(task: TodayTask)}
	{@const done = today.isDone(task.id)}
	<button
		type="button"
		class={['tick', { done }]}
		aria-pressed={done}
		aria-label={done ? `Mark not done: ${task.title}` : `Mark done: ${task.title}`}
		title={done ? 'Undo' : 'Mark done'}
		disabled={today.isSaving(task.id)}
		onclick={() => void today.toggleDone(task)}
	>
		{#if done}<Check class="h-3 w-3" aria-hidden="true" />{/if}
	</button>
{/snippet}

<div class="today" aria-busy={today.status === 'loading'}>
	{#if today.status === 'loading'}
		<div class="skeleton" aria-hidden="true">
			{#each [62, 48, 70, 40, 56] as width (width)}
				<span class="motion-safe:animate-pulse" style:width="{width}%"></span>
			{/each}
		</div>
		<p class="sr-only" role="status">Loading your day</p>
	{:else if today.status === 'failed' || !today.feed}
		<div class="failed" role="alert">
			<AlertCircle class="h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
			<span>Your day didn't load.</span>
			<a href={APP_HOME_PATH} data-sveltekit-reload>Try again</a>
		</div>
	{:else}
		<!-- ---------- Earlier ---------- -->
		<section aria-label="Earlier">
			<h3 class="cap">Earlier</h3>
			{#if earlierHidden > 0}
				<button type="button" class="more" onclick={() => (earlierOpen = true)}>
					Show {earlierHidden} more from earlier
				</button>
			{/if}
			{#if timeline.earlier.length === 0}
				<p class="quiet">Nothing has happened yet today.</p>
			{:else}
				<ul class="rows past">
					{#each earlierShown as item (item.key)}
						<li {@attach staggerIn()}>
							{#if item.kind === 'event'}
								<button type="button" class="row" onclick={() => openRow(item.row)}>
									<span class="time">{item.row.time}</span>
									<span class="main">
										<span class="title">{item.row.title}</span>
										{#if item.row.projectName}
											<span class="sub">{item.row.projectName}</span>
										{/if}
									</span>
									<Calendar class="glyph" aria-hidden="true" />
								</button>
							{:else}
								{@const entry = item.entry}
								{@const href = changeHref(entry)}
								{@const many = item.burst.length > 1}
								{@const open = Boolean(openBursts[item.key])}
								{#snippet glyph(action: WhatChangedEntry['action'])}
									{#if action === 'created'}
										<Plus class="glyph" aria-label="Added" />
									{:else if action === 'deleted'}
										<Trash2 class="glyph" aria-label="Deleted" />
									{:else if action === 'archived'}
										<Archive class="glyph" aria-label="Archived" />
									{:else if action === 'restored'}
										<RotateCcw class="glyph" aria-label="Restored" />
									{:else}
										<Pencil class="glyph" aria-label="Changed" />
									{/if}
								{/snippet}
								{#snippet body()}
									<span class="time">{item.when}</span>
									<span class="main">
										<span class="title">{entry.entity_name}</span>
										<span class="sub"
											>{changeWords(entry, item.burst.length)} · {entry.project_name}</span
										>
									</span>
									{#if many}
										<ChevronRight
											class="glyph transition-transform {open
												? 'rotate-90'
												: ''}"
											aria-hidden="true"
										/>
									{:else}
										{@render glyph(entry.action)}
									{/if}
								{/snippet}
								{#if many}
									<!-- A burst: one line that opens to each change. -->
									<button
										type="button"
										class="row"
										aria-expanded={open}
										onclick={() =>
											(openBursts = { ...openBursts, [item.key]: !open })}
									>
										{@render body()}
									</button>
									{#if open}
										<ul class="rows inner">
											{#each item.burst as one (one.id)}
												{@const oneHref = changeHref(one)}
												<li>
													{#if oneHref}
														<a
															href={oneHref}
															class="row"
															onclick={() => trackChangeOpen(one)}
														>
															<span class="time"></span>
															<span class="main"
																><span class="title"
																	>{one.entity_name}</span
																></span
															>
															{@render glyph(one.action)}
														</a>
													{:else}
														<div class="row gone">
															<span class="time"></span>
															<span class="main"
																><span class="title"
																	>{one.entity_name}</span
																></span
															>
															{@render glyph(one.action)}
														</div>
													{/if}
												</li>
											{/each}
										</ul>
									{/if}
								{:else if href}
									<a {href} class="row" onclick={() => trackChangeOpen(entry)}>
										{@render body()}
									</a>
								{:else}
									<div class="row gone">{@render body()}</div>
								{/if}
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</section>

		<!-- ---------- Now ---------- -->
		<div class="now">
			<span class="now-dot" aria-hidden="true"></span>
			<span class="now-label">Now</span>
			<time class="now-time">{nowLabel}</time>
			<span class="now-rule" aria-hidden="true"></span>
			<button
				type="button"
				class="refresh"
				title="Refresh"
				aria-label="Refresh your day"
				disabled={today.refreshing}
				onclick={() => void today.refresh({ calendars: true })}
			>
				<RefreshCcw
					class="h-3.5 w-3.5 {today.refreshing
						? 'animate-spin motion-reduce:animate-none'
						: ''}"
					aria-hidden="true"
				/>
			</button>
		</div>

		<!-- ---------- The rest of today ---------- -->
		<section aria-label="The rest of today">
			{#if startHere}
				<!-- The one best next thing, moved up out of the list below (plain rules, no AI). -->
				<div class="start" {@attach staggerIn()}>
					<span class="start-tag">Start here</span>
					<div class="row split">
						{#if startHere.task}{@render check(startHere.task)}{/if}
						<button type="button" class="main open" onclick={openStartHere}>
							<span class="title">{startHere.title}</span>
							<span class="sub">{startHereLine}</span>
						</button>
						{#if today.canSkipStartHere}
							<button
								type="button"
								class="skip"
								title="Show the next pick"
								onclick={today.skipStartHere}
							>
								Skip<ChevronRight class="h-3 w-3" aria-hidden="true" />
							</button>
						{/if}
					</div>
				</div>
			{/if}
			{#if nothingLeft && startHere}
				<!-- Start here is the whole rest of the day: no "nothing else" line needed. -->
			{:else if nothingLeft}
				<p class="quiet">
					{today.calendarsLoading
						? 'Checking your calendars…'
						: 'Nothing else on for today.'}
				</p>
			{:else}
				<ul class="rows">
					{#each timeline.allDay as row (row.key)}
						<li {@attach staggerIn()}>
							<button
								type="button"
								class="row"
								onclick={() =>
									row.task
										? openTask(row.task)
										: row.href
											? window.open(row.href, '_blank', 'noopener')
											: row.projectId
												? onOpenProject(row.projectId)
												: onOpenCalendar()}
							>
								<span class="time">All day</span>
								<span class="main">
									<span class="title">{row.title}</span>
									{#if row.projectName}<span class="sub">{row.projectName}</span
										>{/if}
								</span>
							</button>
						</li>
					{/each}
					{#each timeline.ahead as row (row.key)}
						{@const current = rowIsCurrent(row, today.nowMs)}
						{@const done = row.task ? today.isDone(row.task.id) : false}
						{@const late = row.kind === 'task' && row.startMs < today.nowMs && !done}
						<li {@attach staggerIn()} class={{ current }}>
							<div class="row split">
								<span class={['time', { late }]}>{row.time}</span>
								{#if row.task}{@render check(row.task)}{/if}
								<button
									type="button"
									class="main open"
									onclick={() => openRow(row)}
								>
									<span class={['title', { struck: done }]}>{row.title}</span>
									{#if row.projectName}
										<span class="sub">{row.projectName}</span>
									{/if}
								</button>
								<span class="tail">
									{#if current}now{:else if late}was {row.note}{:else}{row.length ??
											row.note ??
											''}{/if}
								</span>
							</div>
						</li>
					{/each}
					{#each timeline.tasks as line (line.task.id)}
						{@const done = today.isDone(line.task.id)}
						<li {@attach staggerIn()}>
							<div class="row split">
								<span class="time"></span>
								{@render check(line.task)}
								<button
									type="button"
									class="main open"
									onclick={() => openTask(line.task)}
								>
									<span class={['title', { struck: done }]}
										>{line.task.title}</span
									>
									<span class="sub">{line.task.project_name}</span>
								</button>
								<span class={['tail', { late: line.note === 'was due yesterday' }]}
									>{line.note}</span
								>
							</div>
						</li>
					{/each}
				</ul>
			{/if}

			{#if today.closeOutDue}
				<!-- From 5pm: the day ends with one line, until it has been done. -->
				<button type="button" class="closeout" onclick={onOpenCloseOut}>
					<Moon class="h-4 w-4 shrink-0" aria-hidden="true" />
					<span class="main">
						<span class="title">Close out the day</span>
						<span class="sub"
							>{closeOutCount} thing{closeOutCount === 1 ? '' : 's'} to check off</span
						>
					</span>
					<ChevronRight class="h-4 w-4 shrink-0" aria-hidden="true" />
				</button>
			{/if}

			<div class="chips">
				{#if hasProjects}
					<ErrorBoundary area="today-brief-widget">
						<DashboardBriefWidget
							{user}
							initialBrief={today.briefChip}
							onviewbrief={onViewBrief}
							onpreloadbrief={onPreloadBrief}
						/>
					</ErrorBoundary>
				{/if}
				{#if today.overdueCount > 0}
					<!-- A plain count, not an alarm. -->
					<TodayChip
						icon={Clock}
						label="{today.overdueCount} overdue"
						title="Sort out what's overdue"
						onclick={onOpenOverdue}
					/>
				{/if}
			</div>
		</section>

		<!-- ---------- Waiting on ---------- -->
		{#if today.waitingAll.length > 0}
			<section class="waiting" aria-label="Waiting on">
				<button
					type="button"
					class="fold"
					aria-expanded={waitingOpen}
					onclick={() => (waitingOpen = !waitingOpen)}
				>
					<ChevronRight
						class="h-3.5 w-3.5 shrink-0 transition-transform {waitingOpen
							? 'rotate-90'
							: ''}"
						aria-hidden="true"
					/>
					<span class="cap">Waiting on</span>
					<span class="fold-note">
						{#if today.waiting.length === 0}
							all handled
						{:else if waitingOnYou > 0}
							{waitingOnYou} on you{today.waiting.length - waitingOnYou > 0
								? `, ${today.waiting.length - waitingOnYou} on others`
								: ''}
						{:else}
							{today.waiting.length} on others
						{/if}
					</span>
				</button>
				{#if waitingOpen}
					<ErrorBoundary area="today-waiting">
						<TodayWaitingSection
							compact
							items={today.waitingAll}
							onOpen={openWaiting}
							{onNudge}
							onSetStatus={today.setWaitingStatus}
						/>
					</ErrorBoundary>
				{/if}
			</section>
		{/if}

		<!-- ---------- Coming up ---------- -->
		<section aria-label="Coming up">
			<h3 class="cap">Coming up</h3>
			{#if timeline.coming.length === 0}
				<p class="quiet">
					Nothing booked or due in the next week.
					{#if !today.calendarConnected}
						<a href={resolve('/profile?tab=calendar')}>
							Connect Google Calendar
							<ArrowUpRight class="inline h-3 w-3" aria-hidden="true" />
						</a>
					{/if}
				</p>
			{:else}
				<ul class="rows">
					{#each timeline.coming as day (day.date)}
						{@const open = Boolean(openDays[day.date])}
						<li {@attach staggerIn()}>
							<button
								type="button"
								class="row day"
								aria-expanded={open}
								onclick={() => (openDays = { ...openDays, [day.date]: !open })}
							>
								<span class="time">{day.label}</span>
								<span class="main">
									<span class="title"
										>{open ? day.dateLabel : daySummary(day)}</span
									>
								</span>
								<span class="tail">
									{#if !open && day.tasks.length > 0}{day.tasks.length} due{/if}
								</span>
								<ChevronRight
									class="glyph transition-transform {open ? 'rotate-90' : ''}"
									aria-hidden="true"
								/>
							</button>
							{#if open}
								<ul class="rows inner">
									{#each day.events as event (event.id)}
										<li>
											{#if event.taskId && event.projectId}
												<button
													type="button"
													class="row"
													onclick={() =>
														openTask({
															id: event.taskId!,
															project_id: event.projectId!
														})}
												>
													<span class="time"
														>{event.time ?? 'All day'}</span
													>
													<span class="main"
														><span class="title">{event.title}</span
														></span
													>
												</button>
											{:else if event.href}
												<a
													class="row"
													href={event.href}
													target="_blank"
													rel="noopener"
												>
													<span class="time"
														>{event.time ?? 'All day'}</span
													>
													<span class="main"
														><span class="title">{event.title}</span
														></span
													>
													<ArrowUpRight
														class="glyph"
														aria-hidden="true"
													/>
												</a>
											{:else}
												<div class="row">
													<span class="time"
														>{event.time ?? 'All day'}</span
													>
													<span class="main"
														><span class="title">{event.title}</span
														></span
													>
												</div>
											{/if}
										</li>
									{/each}
									{#each day.tasks as task (task.id)}
										<li>
											<div class="row split">
												<span class="time">due</span>
												{@render check(task)}
												<button
													type="button"
													class="main open"
													onclick={() => openTask(task)}
												>
													<span
														class={[
															'title',
															{ struck: today.isDone(task.id) }
														]}>{task.title}</span
													>
													<span class="sub">{task.project_name}</span>
												</button>
											</div>
										</li>
									{/each}
								</ul>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
			<button type="button" class="more" onclick={onOpenCalendar}>Open the calendar</button>
		</section>
	{/if}
</div>

<style>
	.today {
		display: grid;
		gap: 10px;
		min-width: 0;
		padding: 0 2px;
	}
	.today section {
		min-width: 0;
	}
	/* Small section names: Earlier, Coming up, Waiting on. */
	.cap {
		font-size: 11px;
		font-weight: 600;
		line-height: 16px;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: hsl(var(--muted-foreground));
	}
	h3.cap {
		padding: 0 6px 2px;
	}
	.quiet {
		padding: 4px 6px;
		font-size: 13px;
		line-height: 18px;
		color: hsl(var(--muted-foreground));
	}
	.quiet a,
	.failed a {
		color: hsl(var(--foreground));
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	.more {
		display: block;
		min-height: 32px;
		padding: 4px 6px;
		border-radius: 8px;
		font-size: 12px;
		line-height: 16px;
		color: hsl(var(--muted-foreground));
		text-align: left;
	}
	.more:hover {
		color: hsl(var(--foreground));
	}
	.rows {
		display: grid;
		min-width: 0;
	}
	.rows.inner {
		margin: 0 0 4px 12px;
		padding-left: 6px;
		border-left: 1px solid hsl(var(--border));
	}
	.rows li {
		min-width: 0;
	}
	/* One line of the day: a time column, the thing, and a short note at the right. */
	.row {
		display: grid;
		grid-template-columns: 52px minmax(0, 1fr) auto;
		align-items: start;
		column-gap: 8px;
		width: 100%;
		min-width: 0;
		min-height: 44px;
		padding: 6px;
		border-radius: 8px;
		text-align: left;
		color: hsl(var(--foreground));
		transition: background-color var(--motion-hover) var(--ease-out);
	}
	.row.split {
		grid-template-columns: 52px auto minmax(0, 1fr) auto;
	}
	.row.split:not(:has(.tick)) {
		grid-template-columns: 52px minmax(0, 1fr) auto;
	}
	.row.day {
		grid-template-columns: 72px minmax(0, 1fr) auto auto;
		align-items: center;
	}
	@media (pointer: fine) {
		.row {
			min-height: 34px;
			padding: 5px 6px;
		}
	}
	/* Hover only where a pointer can hover: a tapped row would otherwise stay lit on phones. */
	@media (hover: hover) {
		a.row:hover,
		button.row:hover,
		.row.split:hover,
		.fold:hover {
			background: hsl(var(--muted) / 0.5);
		}
	}
	.row:focus-visible,
	.open:focus-visible,
	.more:focus-visible,
	.fold:focus-visible,
	.refresh:focus-visible,
	.tick:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}
	.time {
		padding-top: 2px;
		font-family: var(--font-mono);
		font-size: 11px;
		line-height: 16px;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		color: hsl(var(--muted-foreground));
	}
	.time.late,
	.tail.late {
		color: hsl(var(--destructive));
	}
	.main {
		display: grid;
		min-width: 0;
		text-align: left;
	}
	.open {
		border-radius: 6px;
	}
	.title {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 13px;
		line-height: 20px;
	}
	.title.struck {
		color: hsl(var(--muted-foreground));
		text-decoration: line-through;
	}
	.sub {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 11px;
		line-height: 15px;
		color: hsl(var(--muted-foreground));
	}
	.tail {
		padding-top: 2px;
		font-size: 11px;
		line-height: 16px;
		white-space: nowrap;
		color: hsl(var(--muted-foreground));
	}
	.row :global(.glyph) {
		width: 14px;
		height: 14px;
		margin-top: 3px;
		flex-shrink: 0;
		color: hsl(var(--muted-foreground));
	}
	.row.day :global(.glyph) {
		margin-top: 0;
	}
	/* What already happened reads a step quieter than what is still ahead. */
	.past .title {
		color: hsl(var(--muted-foreground));
	}
	.past a.row:hover .title,
	.past button.row:hover .title {
		color: hsl(var(--foreground));
	}
	.row.gone .title {
		text-decoration: line-through;
	}
	li.current {
		border-radius: 8px;
		background: hsl(var(--accent) / 0.1);
	}
	li.current .tail {
		font-weight: 600;
		color: hsl(var(--accent));
	}
	.tick {
		display: grid;
		place-items: center;
		width: 18px;
		height: 18px;
		margin-top: 1px;
		border: 1.5px solid hsl(var(--border-strong, var(--border)));
		border-radius: 999px;
		color: hsl(var(--accent-foreground));
		transition:
			background-color var(--motion-hover) var(--ease-out),
			border-color var(--motion-hover) var(--ease-out);
	}
	.tick:hover {
		border-color: hsl(var(--accent));
	}
	.tick.done {
		border-color: hsl(var(--accent));
		background: hsl(var(--accent));
	}
	/* The Now line: the one loud thing in the section. */
	.now {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
		padding: 2px 6px;
	}
	.now-dot {
		width: 8px;
		height: 8px;
		border-radius: 999px;
		background: hsl(var(--accent));
		box-shadow: 0 0 0 3px hsl(var(--accent) / 0.2);
	}
	.now-label {
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: hsl(var(--accent));
	}
	.now-time {
		font-family: var(--font-mono);
		font-size: 12px;
		font-variant-numeric: tabular-nums;
		color: hsl(var(--foreground));
	}
	.now-rule {
		flex: 1;
		height: 1px;
		background: hsl(var(--accent) / 0.45);
	}
	.refresh {
		display: grid;
		place-items: center;
		width: 28px;
		height: 28px;
		border-radius: 8px;
		color: hsl(var(--muted-foreground));
	}
	.refresh:hover {
		color: hsl(var(--foreground));
		background: hsl(var(--muted) / 0.6);
	}
	/* Start here: the one best next thing, lifted out of the list right under Now. */
	.start {
		margin: 2px 0 4px;
		padding: 6px 2px 2px;
		border: 1px solid hsl(var(--accent) / 0.35);
		border-radius: 10px;
		background: hsl(var(--accent) / 0.06);
	}
	.start-tag {
		display: block;
		padding: 0 8px;
		font-size: 10px;
		font-weight: 700;
		line-height: 14px;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: hsl(var(--accent));
	}
	.start .row.split {
		grid-template-columns: auto minmax(0, 1fr) auto;
		align-items: center;
	}
	.start .row.split:not(:has(.tick)) {
		grid-template-columns: minmax(0, 1fr) auto;
	}
	.start .title {
		font-weight: 500;
	}
	.skip {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		min-height: 28px;
		padding: 2px 4px 2px 8px;
		border-radius: 6px;
		font-size: 12px;
		line-height: 16px;
		color: hsl(var(--muted-foreground));
	}
	/* Close out the day: the last line of today, evenings only. */
	.closeout {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		min-height: 44px;
		margin-top: 6px;
		padding: 8px 10px;
		border: 1px solid hsl(var(--border));
		border-radius: 10px;
		background: hsl(var(--card));
		text-align: left;
		color: hsl(var(--muted-foreground));
		transition: border-color var(--motion-hover) var(--ease-out);
	}
	.closeout .main {
		flex: 1;
	}
	@media (hover: hover) {
		.skip:hover {
			color: hsl(var(--foreground));
			background: hsl(var(--muted) / 0.6);
		}
		.closeout:hover {
			border-color: hsl(var(--foreground) / 0.25);
		}
	}
	.skip:focus-visible,
	.closeout:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		padding: 6px 6px 0;
	}
	.chips:empty {
		display: none;
	}
	.fold {
		display: flex;
		align-items: center;
		gap: 6px;
		width: 100%;
		min-height: 32px;
		padding: 4px 6px;
		border-radius: 8px;
		text-align: left;
		color: hsl(var(--muted-foreground));
	}
	.fold-note {
		font-size: 12px;
		color: hsl(var(--foreground));
	}
	.skeleton {
		display: grid;
		gap: 12px;
		padding: 8px 6px;
	}
	.skeleton span {
		height: 12px;
		border-radius: 6px;
		background: hsl(var(--muted));
	}
	.failed {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		padding: 8px 6px;
		font-size: 13px;
	}
</style>
