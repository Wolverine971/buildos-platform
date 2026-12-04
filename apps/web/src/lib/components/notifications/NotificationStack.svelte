<!-- apps/web/src/lib/components/notifications/NotificationStack.svelte -->
<script lang="ts">
	/**
	 * Notification Stack
	 *
	 * Background work (a brief being written, an agent updating a doc) collects behind one
	 * small pill in the bottom-right corner: "3 updates". It never opens on its own, so no
	 * card floats over the page; the person opens the column by clicking the pill.
	 * - The pill's icon says how things stand: spinning while something runs, a warning
	 *   when something failed or needs a look, a check when everything finished. A failure
	 *   also shows in the label ("1 failed"), so errors stay findable while collapsed.
	 * - Open, every tile shows in a scrollable column (scrollbar hidden; edge fades show
	 *   when more tiles are out of view). Clicking a tile opens its full view as before.
	 * - The stack spans the screen width on phones but only its tiles and pill take taps,
	 *   so the empty strip beside the pill never blocks the page under it.
	 * - The pill stays below the column so it sits under the pointer/thumb as the column
	 *   opens upward; DOM order matches visual order for keyboard users.
	 */

	import { fly } from 'svelte/transition';
	import { prefersReducedMotion } from 'svelte/motion';
	import type { Notification } from '$lib/types/notification.types';
	import {
		AlertCircle,
		Bell,
		ChevronDown,
		ChevronUp,
		CircleCheck,
		LoaderCircle
	} from '$lib/icons/lucide';
	import MinimizedNotification from './MinimizedNotification.svelte';

	let {
		stack,
		notifications,
		expandedId
	}: {
		stack: string[];
		notifications: Map<string, Notification>;
		expandedId: string | null;
	} = $props();

	const LIST_ID = 'notification-stack-list';

	let open = $state(false);
	let scroller = $state<HTMLDivElement | null>(null);
	let fadeTop = $state(false);
	let fadeBottom = $state(false);

	// Oldest → newest; the tile open in the modal isn't also shown in the stack.
	let tiles = $derived(
		stack
			.filter((id) => id !== expandedId)
			.map((id) => notifications.get(id))
			.filter((notification): notification is Notification => Boolean(notification))
	);
	let count = $derived(tiles.length);
	let countLabel = $derived(`${count} ${count === 1 ? 'update' : 'updates'}`);
	let failedCount = $derived(tiles.filter((tile) => tile.status === 'error').length);
	let needsLook = $derived(failedCount > 0 || tiles.some((tile) => tile.status === 'warning'));
	let running = $derived(
		tiles.some((tile) => tile.status === 'processing' || tile.status === 'idle')
	);
	let allDone = $derived(count > 0 && tiles.every((tile) => tile.status === 'success'));
	// The icon is decorative, so the pill's name carries the same news: "3 updates · 1 running".
	let pillName = $derived.by(() => {
		const runningCount = tiles.filter(
			(tile) => tile.status === 'processing' || tile.status === 'idle'
		).length;
		const warningCount = tiles.filter((tile) => tile.status === 'warning').length;
		const parts = [countLabel];
		if (failedCount > 0) parts.push(`${failedCount} failed`);
		if (warningCount > 0)
			parts.push(`${warningCount} ${warningCount === 1 ? 'needs' : 'need'} a look`);
		if (runningCount > 0) parts.push(`${runningCount} running`);
		if (allDone) parts.push('all done');
		return parts.join(' · ');
	});

	// An emptied stack resets, so the next pile-up starts collapsed again.
	$effect(() => {
		if (count === 0) open = false;
	});

	// Opening (or a new tile arriving while open) lands on the newest tiles, right above the pill.
	$effect(() => {
		void count;
		if (!open || !scroller) return;
		scroller.scrollTop = scroller.scrollHeight;
		updateFades();
	});

	function updateFades() {
		if (!scroller) return;
		const { scrollTop, scrollHeight, clientHeight } = scroller;
		fadeTop = scrollTop > 4;
		fadeBottom = scrollTop + clientHeight < scrollHeight - 4;
	}

	let fadeMask = $derived.by(() => {
		if (!fadeTop && !fadeBottom) return '';
		const top = fadeTop ? 'transparent 0, #000 28px' : '#000 0';
		const bottom = fadeBottom ? '#000 calc(100% - 28px), transparent 100%' : '#000 100%';
		const gradient = `linear-gradient(to bottom, ${top}, ${bottom})`;
		return `mask-image: ${gradient}; -webkit-mask-image: ${gradient};`;
	});

	function stackMotion(): { y: number; duration: number } {
		return prefersReducedMotion.current ? { y: 0, duration: 0 } : { y: 20, duration: 180 };
	}
</script>

{#if count > 0}
	<div
		class="pointer-events-none fixed inset-x-3 bottom-[calc(0.75rem+var(--app-bottom-dock,var(--projects-dock-height,0px)))] z-50 flex flex-col gap-2 sm:left-auto sm:right-4 sm:bottom-[calc(1rem+var(--app-bottom-dock,0px))] sm:w-[380px]"
		role="region"
		aria-label="Notification stack"
	>
		<!-- The column, only once the person opens it. -->
		<div
			bind:this={scroller}
			id={LIST_ID}
			onscroll={updateFades}
			style={fadeMask}
			class="pointer-events-auto -m-1.5 max-h-[min(70dvh,calc(100dvh-6rem-var(--app-bottom-dock,0px)))] flex-col gap-2 overflow-y-auto overscroll-contain p-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden {open
				? 'flex'
				: 'hidden'}"
		>
			{#if open}
				{#each tiles as notification (notification.id)}
					<div class="shrink-0" transition:fly={stackMotion()}>
						<MinimizedNotification {notification} />
					</div>
				{/each}
			{/if}
		</div>

		<button
			type="button"
			class="pointer-events-auto inline-flex items-center gap-1.5 self-end rounded-full border bg-card px-3 py-1.5 text-xs font-semibold text-foreground shadow-ink-strong pressable transition-colors hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background {needsLook &&
			!open
				? 'border-destructive/40'
				: 'border-border'}"
			aria-expanded={open}
			aria-controls={LIST_ID}
			aria-label={open ? undefined : pillName}
			onclick={() => (open = !open)}
		>
			{#if open}
				<ChevronDown class="h-3.5 w-3.5" aria-hidden="true" />
				Show less
			{:else}
				{#if needsLook}
					<AlertCircle class="h-3.5 w-3.5 text-destructive" aria-hidden="true" />
				{:else if running}
					<LoaderCircle
						class="h-3.5 w-3.5 animate-spin text-accent motion-reduce:animate-none"
						aria-hidden="true"
					/>
				{:else if allDone}
					<CircleCheck class="h-3.5 w-3.5 text-success" aria-hidden="true" />
				{:else}
					<Bell class="h-3.5 w-3.5 text-accent" aria-hidden="true" />
				{/if}
				{countLabel}{#if failedCount > 0}<span class="font-normal text-destructive"
						>&nbsp;· {failedCount} failed</span
					>{/if}
				<ChevronUp class="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
			{/if}
		</button>
	</div>
{/if}
