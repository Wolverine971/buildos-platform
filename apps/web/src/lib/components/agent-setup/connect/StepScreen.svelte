<!-- apps/web/src/lib/components/agent-setup/connect/StepScreen.svelte -->
<!-- A step's picture: the real screenshot when we have one (with when it was checked), otherwise
     the drawing. Under it, where this screen lives, so people can still find it if the app
     moved things around since the screenshot. -->
<script lang="ts">
	import { ExternalLink } from '$lib/icons/lucide';
	import DrawnScreen from './DrawnScreen.svelte';
	import screens from './connect-screens.json';
	import { checkedLabel, type ConnectStep, type DrawSpec } from './connect-guides';

	type Shot = {
		src: string;
		capturedAt: string;
		page: string;
		width: number;
		height: number;
		hot?: { x: number; y: number; w: number; h: number };
	};

	let {
		step,
		appName,
		compact = false
	}: { step: ConnectStep; appName: string; compact?: boolean } = $props();

	const shot = $derived(
		step.shot ? ((screens as Record<string, Shot>)[step.shot] ?? null) : null
	);
	const drawing = $derived(step.draw as Exclude<DrawSpec, { kind: 'live' }>);
</script>

<figure class="m-0 min-w-0">
	{#if shot}
		<!-- In the panel preview the picture sits inside a button, so it can't be a link too. -->
		<svelte:element
			this={compact ? 'div' : 'a'}
			class="shot"
			class:zoom={!compact}
			href={compact ? undefined : shot.src}
			target={compact ? undefined : '_blank'}
			rel={compact ? undefined : 'noreferrer'}
			aria-label={compact ? undefined : 'Open the full-size screenshot: ' + step.title}
		>
			<img
				src={shot.src}
				width={shot.width}
				height={shot.height}
				alt={'Screenshot: ' + step.title}
				loading="lazy"
				decoding="async"
			/>
			{#if shot.hot}
				<span
					class="ring"
					style:left={shot.hot.x * 100 + '%'}
					style:top={shot.hot.y * 100 + '%'}
					style:width={shot.hot.w * 100 + '%'}
					style:height={shot.hot.h * 100 + '%'}
				></span>
			{/if}
		</svelte:element>
	{:else}
		<DrawnScreen draw={drawing} {appName} />
	{/if}
	{#if !compact && (shot || step.place)}
		<figcaption
			class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"
		>
			{#if shot}
				<span>Screenshot checked {checkedLabel(shot.capturedAt)}</span>
			{:else}
				<span>Simplified drawing</span>
			{/if}
			{#if step.place}
				<a
					class="inline-flex min-h-8 items-center gap-1 underline underline-offset-4 hover:text-foreground"
					href={step.place.href}
					target="_blank"
					rel="noreferrer"
				>
					Looks different? It lives at {step.place.label}
					<ExternalLink class="h-3 w-3" aria-hidden="true" />
				</a>
			{/if}
		</figcaption>
	{/if}
</figure>

<style>
	.shot {
		position: relative;
		display: block;
		overflow: hidden;
		border: 1px solid hsl(var(--border));
		border-radius: 12px;
		box-shadow: 0 10px 30px rgb(0 0 0 / 0.14);
	}
	.zoom {
		cursor: zoom-in;
	}
	.shot img {
		display: block;
		width: 100%;
		height: auto;
	}
	.ring {
		position: absolute;
		border-radius: 8px;
		box-shadow:
			0 0 0 3px #f08a45,
			0 0 0 9999px rgb(0 0 0 / 0.08);
		animation: ring 1.6s ease-out infinite;
		pointer-events: none;
	}
	@keyframes ring {
		from {
			outline: 3px solid rgb(240 138 69 / 0.5);
			outline-offset: 0;
		}
		to {
			outline: 3px solid rgb(240 138 69 / 0);
			outline-offset: 12px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.ring {
			animation: none;
		}
	}
</style>
