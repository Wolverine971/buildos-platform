<!-- apps/web/src/lib/components/workspace/WorkspaceSidebar.svelte -->
<!--
	The /projects sidebar on wide screens: Unsorted, Recent activity and Recent chats, each a
	section that opens and folds with a click. A folded section still shows its newest line, so
	the sidebar reads at a glance without opening anything.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { ChevronRight, History, Inbox, MessageSquare } from '$lib/icons/lucide';
	import RecentActivityPanels from '$lib/components/dashboard/RecentActivityPanels.svelte';
	import { getDashboardChatPresentation } from '$lib/components/dashboard/dashboard-presentation';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import type { UserDashboardAnalytics } from '$lib/types/dashboard-analytics';
	import type { SidebarSection, SidebarSections } from './workspace-sidebar.svelte';

	let {
		sections,
		unsortedCount,
		unsortedNewest,
		recent,
		unsorted
	}: {
		sections: SidebarSections;
		/** null while the Workspace is loading. */
		unsortedCount: number | null;
		/** Title of the newest unsorted item, shown when the section is folded. */
		unsortedNewest: string | null;
		/** null while the page's streamed analytics are on their way. */
		recent: UserDashboardAnalytics['recent'] | null;
		/** The Unsorted list itself. */
		unsorted: Snippet;
	} = $props();

	const latestActivity = $derived.by(() => {
		if (!recent) return null;
		const all = [
			...recent.tasks.map((t) => ({ title: t.title, at: t.updated_at })),
			...recent.documents.map((d) => ({ title: d.title, at: d.updated_at })),
			...recent.goals.map((g) => ({ title: g.name, at: g.updated_at }))
		];
		return all.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0] ?? null;
	});
	const latestChat = $derived.by(() => {
		const session = recent?.chatSessions[0];
		return session
			? { title: getDashboardChatPresentation(session).title, at: session.last_activity_at }
			: null;
	});

	function ago(timestamp: string): string {
		const parsed = Date.parse(timestamp);
		if (Number.isNaN(parsed)) return '';
		const minutes = Math.floor((Date.now() - parsed) / 60000);
		if (minutes < 1) return 'now';
		if (minutes < 60) return `${minutes}m`;
		const hours = Math.floor(minutes / 60);
		if (hours < 24) return `${hours}h`;
		const days = Math.floor(hours / 24);
		if (days < 7) return `${days}d`;
		return new Date(parsed).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	}
</script>

{#snippet header(
	section: SidebarSection,
	label: string,
	Icon: typeof Inbox,
	count: string | null,
	preview: string | null,
	when: string | null
)}
	{@const open = sections.isOpen(section)}
	<button
		type="button"
		class="head"
		aria-expanded={open}
		aria-controls="side-body-{section}"
		onclick={() => sections.toggle(section)}
	>
		<ChevronRight class="chev h-3.5 w-3.5 {open ? 'rotate-90' : ''}" aria-hidden="true" />
		<Icon class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
		<span class="label">{label}</span>
		{#if count !== null}<span class="count">{count}</span>{/if}
		{#if when}<span class="when">{when}</span>{/if}
		{#if !open && preview}
			<span class="preview">{preview}</span>
		{/if}
	</button>
{/snippet}

<nav class="sidebar" aria-label="Workspace sidebar">
	<section class="section" data-side-section="unsorted">
		{@render header(
			'unsorted',
			'Unsorted',
			Inbox,
			unsortedCount === null ? '…' : String(unsortedCount),
			unsortedCount ? unsortedNewest : 'Nothing waiting',
			null
		)}
		{#if sections.isOpen('unsorted')}
			<div id="side-body-unsorted" class="body">
				{@render unsorted()}
			</div>
		{/if}
	</section>

	<section class="section" data-side-section="activity">
		{@render header(
			'activity',
			'Recent activity',
			History,
			null,
			recent ? (latestActivity?.title ?? 'Nothing yet') : null,
			latestActivity ? ago(latestActivity.at) : null
		)}
		{#if sections.isOpen('activity')}
			<div id="side-body-activity" class="body">
				<ErrorBoundary area="sidebar-recent-activity">
					<RecentActivityPanels {recent} only="activity" />
				</ErrorBoundary>
			</div>
		{/if}
	</section>

	<section class="section" data-side-section="chats">
		{@render header(
			'chats',
			'Recent chats',
			MessageSquare,
			null,
			recent ? (latestChat?.title ?? 'No chats yet') : null,
			latestChat ? ago(latestChat.at) : null
		)}
		{#if sections.isOpen('chats')}
			<div id="side-body-chats" class="body">
				<ErrorBoundary area="sidebar-recent-chats">
					<RecentActivityPanels {recent} only="chats" />
				</ErrorBoundary>
			</div>
		{/if}
	</section>
</nav>

<style>
	.sidebar {
		display: grid;
		gap: 4px;
		min-width: 0;
	}
	.section {
		min-width: 0;
		scroll-margin-top: 8px;
	}
	.section + .section {
		padding-top: 4px;
		border-top: 1px solid hsl(var(--border));
	}
	/* Chevron, icon, name, count/time on one line; a folded section adds its newest line. */
	.head {
		display: grid;
		grid-template-columns: 14px 16px minmax(0, auto) auto minmax(0, 1fr) auto;
		align-items: center;
		column-gap: 8px;
		width: 100%;
		min-height: 44px;
		padding: 6px 6px;
		border-radius: 8px;
		text-align: left;
		color: hsl(var(--foreground));
		transition: background-color var(--motion-hover) var(--ease-out);
	}
	@media (pointer: fine) {
		.head {
			min-height: 36px;
		}
	}
	.head:hover {
		background: hsl(var(--muted) / 0.5);
	}
	.head:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}
	.head :global(.chev) {
		color: hsl(var(--muted-foreground));
		transition: transform var(--motion-hover) var(--ease-out);
	}
	.label {
		grid-column: 3;
		font-size: 14px;
		font-weight: 500;
		line-height: 20px;
		white-space: nowrap;
	}
	.count {
		grid-column: 4;
		font-family: var(--font-mono);
		font-size: 12px;
		font-variant-numeric: tabular-nums;
		color: hsl(var(--muted-foreground));
	}
	.when {
		grid-column: 6;
		font-family: var(--font-mono);
		font-size: 11px;
		color: hsl(var(--muted-foreground));
	}
	.preview {
		grid-column: 3 / -1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 12px;
		line-height: 16px;
		color: hsl(var(--muted-foreground));
	}
	.body {
		min-width: 0;
		padding: 4px 0 12px;
	}
	@media (prefers-reduced-motion: reduce) {
		.head :global(.chev) {
			transition: none;
		}
	}
</style>
