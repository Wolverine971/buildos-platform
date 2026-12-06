<!-- apps/web/src/lib/components/dashboard/RecentActivityPanels.svelte -->
<!--
  Recent activity (tasks, docs, goals across projects) beside recent chats.
  Lives under the Projects desktop on phones; on wide screens the Workspace sidebar shows each
  list on its own (`only`), with its "All …" link under the rows instead of beside a title.
  `recent` is null while the page's streamed analytics are still on their way, which shows
  skeleton rows of the same height.
-->
<script lang="ts">
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { ArrowRight, FileText, ListChecks, MessageSquare, Target } from '$lib/icons/lucide';
	import { buildProjectEntityOpenHref } from '$lib/components/project/project-page-interactions';
	import { preloadProjectEntityModal } from '$lib/components/project/project-entity-modal-loader';
	import { formatActivityDay, getDashboardChatPresentation } from './dashboard-presentation';
	import type { UserDashboardAnalytics } from '$lib/types/dashboard-analytics';
	import { isTaskDuePast, taskDateForDisplay } from '$lib/utils/date-only-semantics';

	type ActivityItem =
		| {
				kind: 'task';
				id: string;
				title: string;
				project_name: string;
				state_key: string;
				due_at: string | null;
				updated_at: string;
				action_label: string;
				href: string;
		  }
		| {
				kind: 'document';
				id: string;
				title: string;
				project_name: string;
				state_key: string;
				updated_at: string;
				action_label: string;
				href: string;
		  }
		| {
				kind: 'goal';
				id: string;
				title: string;
				project_name: string;
				state_key: string;
				target_date: string | null;
				updated_at: string;
				action_label: string;
				href: string;
		  };

	let {
		recent,
		only = null
	}: {
		recent: UserDashboardAnalytics['recent'] | null;
		/** One list without its title (the sidebar's section header names it). */
		only?: 'activity' | 'chats' | null;
	} = $props();

	let pendingNavigationHref = $state<string | null>(null);

	const feed: ActivityItem[] = $derived.by(() => {
		if (!recent) return [];
		const items: ActivityItem[] = [];

		for (const t of recent.tasks) {
			items.push({
				kind: 'task',
				id: t.id,
				title: t.title,
				project_name: t.project_name,
				state_key: t.state_key,
				due_at: t.due_at,
				updated_at: t.updated_at,
				action_label: t.action_label,
				href: buildProjectEntityOpenHref(t.project_id, 'task', t.id)
			});
		}

		for (const d of recent.documents) {
			items.push({
				kind: 'document',
				id: d.id,
				title: d.title,
				project_name: d.project_name,
				state_key: d.state_key,
				updated_at: d.updated_at,
				action_label: d.action_label,
				href: buildProjectEntityOpenHref(d.project_id, 'document', d.id)
			});
		}

		for (const g of recent.goals) {
			items.push({
				kind: 'goal',
				id: g.id,
				title: g.name,
				project_name: g.project_name,
				state_key: g.state_key,
				target_date: g.target_date,
				updated_at: g.updated_at,
				action_label: g.action_label,
				href: buildProjectEntityOpenHref(g.project_id, 'goal', g.id)
			});
		}

		items.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
		return items.slice(0, 8);
	});

	const chats = $derived(recent ? recent.chatSessions.slice(0, 4) : []);

	// Shared by both panels so they can't drift apart.
	const listBoxClass = 'wt-paper min-w-0 divide-y divide-border overflow-hidden';
	/** "All activity" / "All chats": 44px tall for fingers without growing the header. */
	const headerLinkClass =
		'-my-3 inline-flex min-h-11 shrink-0 items-center text-xs text-muted-foreground transition-colors hover:text-foreground [@media(pointer:fine)]:my-0 [@media(pointer:fine)]:min-h-0';
	/** Rows sit in a clipped list, so the focus ring is drawn inside them. */
	const rowClass =
		'group min-w-0 px-3 py-2.5 transition-colors hover:bg-muted/50 focus-visible:-outline-offset-2';
	const timeClass = 'stamp whitespace-nowrap text-2xs text-muted-foreground';
	const arrowClass =
		'hidden h-3 w-3 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 sm:block';

	function formatRelativeTime(timestamp: string): string {
		const parsed = Date.parse(timestamp);
		if (Number.isNaN(parsed)) return 'Recently';

		const deltaMinutes = Math.floor((Date.now() - parsed) / (60 * 1000));
		if (deltaMinutes < 1) return 'Just now';
		if (deltaMinutes < 60) return `${deltaMinutes}m ago`;
		const deltaHours = Math.floor(deltaMinutes / 60);
		if (deltaHours < 24) return `${deltaHours}h ago`;
		const deltaDays = Math.floor(deltaHours / 24);
		if (deltaDays < 7) return `${deltaDays}d ago`;

		return new Date(parsed).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	}

	function formatDueDate(value: string | null): string {
		const date = taskDateForDisplay(value);
		if (!date) return 'No due date';
		return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	}

	function isOverdue(item: ActivityItem): boolean {
		if (item.kind !== 'task' || !item.due_at) return false;
		if (item.state_key === 'done' || item.state_key === 'completed') return false;
		return isTaskDuePast(item.due_at);
	}

	/** Only the two states that need a look get color; everything else stays quiet gray. */
	function taskPill(item: ActivityItem): { label: string; tone: string } {
		if (item.state_key === 'blocked')
			return { label: 'Blocked', tone: 'bg-warning/15 text-warning border-warning/30' };
		if (isOverdue(item))
			return {
				label: 'Overdue',
				tone: 'bg-destructive/15 text-destructive border-destructive/30'
			};
		return {
			label: formatStateLabel(item.state_key),
			tone: 'border-border text-muted-foreground'
		};
	}

	function formatStateLabel(state: string): string {
		return state
			.split('_')
			.map((w) => w.charAt(0).toUpperCase() + w.slice(1))
			.join(' ');
	}

	function handleAnchorClick(event: MouseEvent, href: string) {
		if (
			event.button !== 0 ||
			event.metaKey ||
			event.ctrlKey ||
			event.shiftKey ||
			event.altKey ||
			event.defaultPrevented
		) {
			return;
		}
		pendingNavigationHref = href;
	}

	function pendingClass(href: string): string {
		return pendingNavigationHref === href
			? 'ring-1 ring-accent/50 animate-pulse motion-reduce:animate-none'
			: '';
	}

	function preloadDestination(kind: ActivityItem['kind']) {
		void Promise.all([
			import('$lib/components/project/ProjectModalsHost.svelte'),
			preloadProjectEntityModal(kind)
		]).catch((error) => {
			console.warn('[RecentActivity] Failed to preload entity modal:', error);
		});
	}
</script>

{#snippet emptyState(text: string)}
	<div class="wt-paper p-4 text-center tx tx-frame tx-weak">
		<p class="text-sm text-muted-foreground">{text}</p>
	</div>
{/snippet}

{#snippet skeletonRows(count: number, groupedByDay = false)}
	<div class={listBoxClass} aria-hidden="true">
		{#if groupedByDay}
			<div class="flex h-8 items-center bg-muted/30 px-3">
				<span class="h-2.5 w-12 rounded bg-muted motion-safe:animate-pulse"></span>
			</div>
		{/if}
		{#each Array.from({ length: count }, (_, index) => index) as index (index)}
			<div class="flex items-start px-3 py-2.5 {groupedByDay ? 'gap-3' : 'gap-2'}">
				<span class="mt-0.5 size-3.5 shrink-0 rounded bg-muted"></span>
				<div class="min-w-0 flex-1 motion-safe:animate-pulse">
					<div class="flex h-5 items-center">
						<span class="h-3 w-2/3 rounded bg-muted"></span>
					</div>
					<div class="mt-0.5 flex h-4 items-center">
						<span class="h-2.5 w-1/3 rounded bg-muted"></span>
					</div>
				</div>
				<span class="mt-1 h-2 w-6 shrink-0 rounded bg-muted"></span>
			</div>
		{/each}
	</div>
{/snippet}

{#snippet activityList()}
	{#if !recent}
		{@render skeletonRows(4, true)}
	{:else if feed.length === 0}
		{@render emptyState('No recent activity yet.')}
	{:else}
		<div class={listBoxClass}>
			{#each feed as item, index (item.kind + '-' + item.id)}
				{@const dayLabel = formatActivityDay(item.updated_at)}
				{#if index === 0 || dayLabel !== formatActivityDay(feed[index - 1]!.updated_at)}
					<h3
						{@attach staggerIn()}
						class="bg-muted/30 px-3 py-2 text-xs font-medium text-muted-foreground"
					>
						{dayLabel}
					</h3>
				{/if}
				<a
					{@attach staggerIn()}
					href={item.href}
					onpointerenter={() => preloadDestination(item.kind)}
					onfocus={() => preloadDestination(item.kind)}
					onclick={(event) => handleAnchorClick(event, item.href)}
					aria-busy={pendingNavigationHref === item.href}
					class="{rowClass} flex items-start gap-3 {pendingClass(item.href)}"
				>
					<div class="mt-0.5 shrink-0">
						{#if item.kind === 'task'}
							<ListChecks class="h-3.5 w-3.5 text-muted-foreground" />
						{:else if item.kind === 'document'}
							<FileText class="h-3.5 w-3.5 text-muted-foreground" />
						{:else}
							<Target class="h-3.5 w-3.5 text-muted-foreground" />
						{/if}
					</div>

					<div class="min-w-0 flex-1">
						<div class="flex min-w-0 items-center gap-2">
							<p class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
								{item.title}
							</p>
							{#if item.kind === 'task' && item.action_label !== 'Completed'}
								{@const pill = taskPill(item)}
								<span
									class="inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-2xs font-medium {pill.tone}"
								>
									{pill.label}
								</span>
							{/if}
						</div>
						<div class="mt-0.5 flex min-w-0 items-center gap-1.5 overflow-hidden">
							<span class="text-2xs font-medium text-muted-foreground"
								>{item.action_label} {item.kind}</span
							>
							<span class="text-2xs text-muted-foreground">·</span>
							<span class="min-w-0 flex-1 truncate text-2xs text-muted-foreground"
								>{item.project_name}</span
							>
							{#if item.kind === 'task' && item.due_at}
								<span
									class="hidden shrink-0 text-2xs text-muted-foreground sm:inline"
									>· due {formatDueDate(item.due_at)}</span
								>
							{/if}
							{#if item.kind === 'goal' && item.target_date}
								<span
									class="hidden shrink-0 text-2xs text-muted-foreground sm:inline"
									>· target {formatDueDate(item.target_date)}</span
								>
							{/if}
						</div>
						{#if item.kind === 'task' && item.due_at}
							<p class="mt-0.5 text-2xs text-muted-foreground sm:hidden">
								Due {formatDueDate(item.due_at)}
							</p>
						{/if}
						{#if item.kind === 'goal' && item.target_date}
							<p class="mt-0.5 text-2xs text-muted-foreground sm:hidden">
								Target {formatDueDate(item.target_date)}
							</p>
						{/if}
					</div>

					<div class="flex shrink-0 items-center gap-1">
						<span class={timeClass}>
							{formatRelativeTime(item.updated_at)}
						</span>
						<ArrowRight class={arrowClass} />
					</div>
				</a>
			{/each}
		</div>
	{/if}
{/snippet}

{#snippet chatList()}
	{#if !recent}
		{@render skeletonRows(3)}
	{:else if chats.length === 0}
		{@render emptyState('No recent chats.')}
	{:else}
		<div class={listBoxClass}>
			{#each chats as session (session.id)}
				{@const chat = getDashboardChatPresentation(session)}
				{@const chatHref = `/history?type=chats&id=${session.id}&itemType=chat_session`}
				<a
					{@attach staggerIn()}
					href={chatHref}
					onclick={(event) => handleAnchorClick(event, chatHref)}
					aria-busy={pendingNavigationHref === chatHref}
					class="{rowClass} block {pendingClass(chatHref)}"
				>
					<div class="flex min-w-0 items-start justify-between gap-2">
						<div class="flex min-w-0 flex-1 items-start gap-2">
							<MessageSquare
								class="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground"
							/>
							<div class="min-w-0 flex-1">
								<p class="truncate text-sm font-medium text-foreground">
									{chat.title}
								</p>
								<p class="mt-0.5 truncate text-2xs text-muted-foreground">
									{chat.subtitle}
								</p>
							</div>
						</div>
						<div class="flex shrink-0 items-center gap-1">
							<span class={timeClass}>
								{formatRelativeTime(session.last_activity_at)}
							</span>
							<ArrowRight class={arrowClass} />
						</div>
					</div>
				</a>
			{/each}
		</div>
	{/if}
{/snippet}

{#snippet allLink(href: string, label: string)}
	<a
		{href}
		onclick={(event) => handleAnchorClick(event, href)}
		aria-busy={pendingNavigationHref === href}
		class="mt-2 inline-flex min-h-11 items-center px-1 text-xs text-muted-foreground transition-colors hover:text-foreground [@media(pointer:fine)]:min-h-8 {pendingClass(
			href
		)}">{label} &rarr;</a
	>
{/snippet}

{#if only === 'activity'}
	<div class="min-w-0" aria-busy={recent ? undefined : 'true'}>
		{@render activityList()}
		{@render allLink('/notifications', 'All activity')}
	</div>
{:else if only === 'chats'}
	<div class="min-w-0" aria-busy={recent ? undefined : 'true'}>
		{@render chatList()}
		{@render allLink('/history?type=chats', 'All chats')}
	</div>
{:else}
	<div
		class="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-3"
		aria-busy={recent ? undefined : 'true'}
	>
		<!-- Activity feed (2/3 width on desktop) -->
		<section class="min-w-0 lg:col-span-2">
			<div class="mb-2 flex items-center justify-between gap-2">
				<h2 class="text-sm font-medium text-foreground">Recent activity</h2>
				<a
					href="/notifications"
					onclick={(event) => handleAnchorClick(event, '/notifications')}
					aria-busy={pendingNavigationHref === '/notifications'}
					class="{headerLinkClass} {pendingClass('/notifications')}"
					>All activity &rarr;</a
				>
			</div>

			{@render activityList()}
		</section>

		<!-- Recent chats (1/3 width on desktop) -->
		<section class="min-w-0">
			<div class="mb-2 flex min-w-0 items-center justify-between gap-2">
				<h2 class="min-w-0 truncate text-sm font-medium text-foreground">Recent chats</h2>
				<a
					href="/history?type=chats"
					onclick={(event) => handleAnchorClick(event, '/history?type=chats')}
					aria-busy={pendingNavigationHref === '/history?type=chats'}
					class="{headerLinkClass} {pendingClass('/history?type=chats')}"
				>
					All chats &rarr;
				</a>
			</div>

			{@render chatList()}
		</section>
	</div>
{/if}
