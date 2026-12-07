<!-- apps/web/src/lib/components/workspace/WorkspaceSidebarRail.svelte -->
<!--
	The folded /projects sidebar: one icon per section (Today with the time of the next thing,
	Unsorted with its count, Shared with me when there is any, Recent chats). Hovering the strip
	slides the sidebar out; clicking
	an icon opens that section in it.
-->
<script lang="ts">
	import { Inbox, MessageSquare, Sun, Users } from '$lib/icons/lucide';
	import type { SidebarSection, SidebarSections } from './workspace-sidebar.svelte';

	let {
		sections,
		todayNext,
		todayAlert,
		unsortedCount,
		sharedCount = 0,
		onPick
	}: {
		sections: SidebarSections;
		/** When the next thing today starts ("2:30p"); null when nothing is ahead. */
		todayNext: string | null;
		/** Something today needs a look (overdue tasks): a dot on the sun. */
		todayAlert: boolean;
		unsortedCount: number | null;
		/** Documents other people shared with this person; no icon when zero. */
		sharedCount?: number;
		onPick: (section: SidebarSection) => void;
	} = $props();

	const items = $derived([
		{
			section: 'today' as const,
			label: todayNext ? `Today, next at ${todayNext}` : 'Today',
			title: 'Today',
			Icon: Sun,
			badge: null,
			under: todayNext,
			dot: todayAlert
		},
		{
			section: 'unsorted' as const,
			label: unsortedCount
				? `Unsorted, ${unsortedCount} ${unsortedCount === 1 ? 'item' : 'items'}`
				: 'Unsorted',
			title: 'Unsorted',
			Icon: Inbox,
			badge: unsortedCount ? (unsortedCount > 99 ? '99+' : String(unsortedCount)) : null,
			under: null,
			dot: false
		},
		...(sharedCount > 0
			? [
					{
						section: 'shared' as const,
						label: `Shared with me, ${sharedCount} ${sharedCount === 1 ? 'document' : 'documents'}`,
						title: 'Shared with me',
						Icon: Users,
						badge: null,
						under: null,
						dot: false
					}
				]
			: []),
		{
			section: 'chats' as const,
			label: 'Recent chats',
			title: 'Recent chats',
			Icon: MessageSquare,
			badge: null,
			under: null,
			dot: false
		}
	]);
</script>

{#each items as { section, label, title, Icon, badge, under, dot } (section)}
	<button
		type="button"
		class={['pick', { on: sections.isOpen(section), tall: Boolean(under) }]}
		aria-label={label}
		{title}
		onclick={() => onPick(section)}
	>
		<Icon class="h-[18px] w-[18px]" aria-hidden="true" />
		{#if under}
			<span class="under" aria-hidden="true">{under}</span>
		{/if}
		{#if badge}
			<span class="badge stamp" aria-hidden="true">{badge}</span>
		{:else if dot}
			<span class="dot" aria-hidden="true"></span>
		{/if}
	</button>
{/each}

<style>
	.pick {
		position: relative;
		display: grid;
		place-items: center;
		width: 36px;
		height: 36px;
		border-radius: 10px;
		color: hsl(var(--muted-foreground));
		transition:
			color var(--motion-hover) var(--ease-out),
			background-color var(--motion-hover) var(--ease-out);
	}
	/* Today: the time of the next thing sits under the sun. */
	.pick.tall {
		width: 44px;
		height: 46px;
		gap: 1px;
		align-content: center;
	}
	.under {
		font-family: var(--font-mono);
		font-size: 10px;
		line-height: 12px;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		color: hsl(var(--foreground));
	}
	.dot {
		position: absolute;
		top: 3px;
		right: 5px;
		width: 7px;
		height: 7px;
		border-radius: 999px;
		background: hsl(var(--destructive));
		box-shadow: 0 0 0 2px hsl(var(--card));
	}
	.pick:hover {
		color: hsl(var(--foreground));
		background: hsl(var(--muted) / 0.6);
	}
	.pick.on {
		color: hsl(var(--foreground));
	}
	.pick:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 1px;
	}
	.badge {
		position: absolute;
		top: -4px;
		right: -8px;
		min-width: 18px;
		height: 18px;
		padding: 0 5px;
		border-radius: 9px;
		background: hsl(var(--accent));
		color: hsl(var(--accent-foreground));
		font-size: 10px;
		font-weight: 600;
		line-height: 18px;
		text-align: center;
		font-variant-numeric: tabular-nums;
	}
</style>
