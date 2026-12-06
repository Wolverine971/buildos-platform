<!-- apps/web/src/lib/components/workspace/WorkspaceSidebarRail.svelte -->
<!--
	The folded /projects sidebar: one icon per section (Unsorted with its count, Recent
	activity, Recent chats). Hovering the strip slides the sidebar out; clicking an icon opens
	that section in it.
-->
<script lang="ts">
	import { History, Inbox, MessageSquare } from '$lib/icons/lucide';
	import type { SidebarSection, SidebarSections } from './workspace-sidebar.svelte';

	let {
		sections,
		unsortedCount,
		onPick
	}: {
		sections: SidebarSections;
		unsortedCount: number | null;
		onPick: (section: SidebarSection) => void;
	} = $props();

	const items = $derived([
		{
			section: 'unsorted' as const,
			label: 'Unsorted',
			Icon: Inbox,
			badge: unsortedCount ? (unsortedCount > 99 ? '99+' : String(unsortedCount)) : null
		},
		{ section: 'activity' as const, label: 'Recent activity', Icon: History, badge: null },
		{ section: 'chats' as const, label: 'Recent chats', Icon: MessageSquare, badge: null }
	]);
</script>

{#each items as { section, label, Icon, badge } (section)}
	<button
		type="button"
		class={['pick', { on: sections.isOpen(section) }]}
		aria-label={badge
			? `${label}, ${unsortedCount} ${unsortedCount === 1 ? 'item' : 'items'}`
			: label}
		title={label}
		onclick={() => onPick(section)}
	>
		<Icon class="h-[18px] w-[18px]" aria-hidden="true" />
		{#if badge}
			<span class="badge stamp" aria-hidden="true">{badge}</span>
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
