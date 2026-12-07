<!-- apps/web/src/lib/components/projects/desktop/DesktopLiveCard.svelte -->
<!--
	What the orange dot on a tile means, one level deeper: every agent and person
	working in that project right now, each line opening what it did. Resting the
	mouse on the dot opens it at once and it closes when the mouse leaves both; a click
	or tap on the dot keeps it open until a click elsewhere, Escape or a scroll. Unlike
	the tile's hover card it can be used, so it sits right against the dot with no gap
	for the mouse to fall through.
-->
<script lang="ts">
	import type { LiveWorkProject } from '$lib/types/live-work';
	import LiveWorkRows from '$lib/components/live-work/LiveWorkRows.svelte';

	let {
		projectName,
		live,
		anchor,
		now,
		pinned,
		onEnter,
		onLeave,
		onClose
	}: {
		projectName: string;
		live: LiveWorkProject;
		/** The dot's box. */
		anchor: DOMRect;
		now: number;
		/** Opened by a click or tap: stays until dismissed. */
		pinned: boolean;
		onEnter: () => void;
		onLeave: () => void;
		onClose: () => void;
	} = $props();

	let card = $state<HTMLElement | null>(null);
	let width = $state(0);
	let height = $state(0);
	let viewportWidth = $state(1024);
	let viewportHeight = $state(768);

	// Right of the dot, its top edge level with the dot; flipped left or below when
	// there is no room. Overlaps the dot by a few pixels so the mouse never crosses a gap.
	const position = $derived.by(() => {
		let left = anchor.right - 4;
		let top = anchor.top - 6;
		if (left + width > viewportWidth - 12) left = anchor.left - width + 4;
		if (left < 12) {
			left = Math.min(Math.max(12, anchor.left - 12), viewportWidth - width - 12);
			top = anchor.bottom - 4;
		}
		top = Math.min(Math.max(12, top), viewportHeight - height - 12);
		return { left, top };
	});

	const working = $derived(live.working + live.needsYou);

	function outside(event: PointerEvent) {
		if (!pinned) return;
		const target = event.target as Element | null;
		if (!target || card?.contains(target) || target.closest('[data-live-mark]')) return;
		onClose();
	}
</script>

<svelte:window
	bind:innerWidth={viewportWidth}
	bind:innerHeight={viewportHeight}
	onpointerdowncapture={outside}
	onscroll={onClose}
/>
<!-- Escape is ProjectDesktop's: one handler, so it closes this card and nothing else. -->

<div
	bind:this={card}
	bind:offsetWidth={width}
	bind:offsetHeight={height}
	class="live-card fixed z-[var(--z-hovercard)] grid w-[21rem] max-w-[calc(100vw-2rem)] gap-1 rounded-xl border border-border bg-card px-4 pb-3 pt-3 shadow-ink-strong tx tx-frame tx-weak"
	style:left="{position.left}px"
	style:top="{position.top}px"
	style:visibility={width ? 'visible' : 'hidden'}
	role="dialog"
	aria-label="Working in {projectName} now"
	tabindex="-1"
	onpointerenter={onEnter}
	onpointerleave={onLeave}
>
	<p class="micro-label text-muted-foreground">
		{working > 0 ? 'Working here now' : live.people.length > 0 ? 'Here now' : 'Lately'}
	</p>
	<p class="truncate text-sm font-medium text-foreground">{projectName}</p>
	<LiveWorkRows cards={live.cards} {now} limit={5} onOpened={onClose} />
	{#if !pinned}
		<p class="border-t border-border pt-2 text-xs text-muted-foreground">
			Click the dot to keep this open
		</p>
	{/if}
</div>
