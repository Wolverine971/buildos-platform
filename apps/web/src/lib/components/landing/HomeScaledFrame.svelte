<!-- apps/web/src/lib/components/landing/HomeScaledFrame.svelte -->
<!-- A fixed-size picture of the app, live: the content renders at the width it was designed for
     and scales to fit its column, the way an <img> would. Not interactive. -->
<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		width,
		height,
		label,
		children
	}: { width: number; height: number; label: string; children: Snippet } = $props();

	let frameWidth = $state(0);
	const scale = $derived(frameWidth > 0 ? Math.min(1, frameWidth / width) : 0);
</script>

<div
	class="frame"
	style="aspect-ratio: {width} / {height}"
	bind:clientWidth={frameWidth}
	role="img"
	aria-label={label}
>
	<div
		class="inner"
		style="width: {width}px; height: {height}px; transform: scale({scale})"
		inert
	>
		{@render children()}
	</div>
</div>

<style>
	.frame {
		position: relative;
		width: 100%;
		overflow: hidden;
		border-radius: 0.5rem;
		box-shadow: var(--shadow-ink);
		pointer-events: none;
		user-select: none;
	}

	.inner {
		position: absolute;
		top: 0;
		left: 0;
		transform-origin: top left;
	}
</style>
