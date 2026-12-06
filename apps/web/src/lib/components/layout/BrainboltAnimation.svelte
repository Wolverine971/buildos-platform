<!-- apps/web/src/lib/components/layout/BrainboltAnimation.svelte -->
<!-- The electric Brainbolt, playing. See-through video needs a different file per engine: Safari
     and every iPhone browser play HEVC with alpha (.mov); the rest play VP9 with alpha (.webm).
     Chrome on a Mac can decode the .mov but drops its alpha (a black square), so the file is
     picked here rather than by <source> fallback. The still shows until the browser is known,
     and stays for people who turn motion off. Decorative: always hidden from screen readers. -->
<script lang="ts">
	import { onMount } from 'svelte';

	let { size = '7rem' }: { /** Any CSS length. */ size?: string } = $props();

	const ANIM = '/onboarding-assets/animations/brain-bolt-electric-icon';
	const POSTER = '/brain-bolt-electric-poster.webp';

	let src = $state<string | null>(null);

	onMount(() => {
		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		const ua = navigator.userAgent;
		const ios =
			/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
		const safari = /Safari/.test(ua) && !/Chrome|Chromium|Edg|OPR|Firefox/.test(ua);
		src = `${ANIM}.${ios || safari ? 'mov' : 'webm'}`;
	});
</script>

{#if src}
	<video
		class="bolt"
		style:width={size}
		style:height={size}
		{src}
		autoplay
		muted
		loop
		playsinline
		poster={POSTER}
		aria-hidden="true"
	></video>
{:else}
	<img
		class="bolt"
		style:width={size}
		style:height={size}
		src={POSTER}
		alt=""
		width="160"
		height="160"
	/>
{/if}

<style>
	.bolt {
		display: block;
		object-fit: contain;
	}
</style>
