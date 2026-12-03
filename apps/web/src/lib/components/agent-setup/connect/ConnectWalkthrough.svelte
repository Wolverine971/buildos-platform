<!-- apps/web/src/lib/components/agent-setup/connect/ConnectWalkthrough.svelte -->
<!-- "Show me where to click": one step per slide, swipe or Next/Back, picture beside the words. -->
<script lang="ts">
	import Modal from '$lib/components/ui/Modal.svelte';
	import { ExternalLink, X } from '$lib/icons/lucide';
	import AppIcon from './AppIcon.svelte';
	import ConnectLiveCheck from './ConnectLiveCheck.svelte';
	import CopyField from './CopyField.svelte';
	import StepScreen from './StepScreen.svelte';
	import type { ConnectApp, ConnectMethod, ConnectStep } from './connect-guides';

	let {
		isOpen = $bindable(false),
		app,
		method,
		steps,
		start = 0,
		helpHref
	}: {
		isOpen: boolean;
		app: ConnectApp;
		method: ConnectMethod;
		steps: ConnectStep[];
		start?: number;
		helpHref?: string;
	} = $props();

	let track = $state<HTMLElement | null>(null);
	let index = $state(0);
	let openedAt = $state(0);
	const last = $derived(steps.length - 1);

	function slide(i: number, smooth = true) {
		const el = track?.children[i] as HTMLElement | undefined;
		if (!track || !el) return;
		const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		track.scrollTo({ left: el.offsetLeft, behavior: smooth && !reduce ? 'smooth' : 'auto' });
	}

	function onScroll() {
		if (!track) return;
		index = Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
	}

	function onKeydown(event: KeyboardEvent) {
		if (event.key === 'ArrowRight') {
			event.preventDefault();
			slide(Math.min(last, index + 1));
		} else if (event.key === 'ArrowLeft') {
			event.preventDefault();
			slide(Math.max(0, index - 1));
		}
	}

	function onWindowKeydown(event: KeyboardEvent) {
		if (!isOpen || event.defaultPrevented) return;
		const target = event.target as HTMLElement | null;
		if (target?.closest('input, textarea, select, [contenteditable]')) return;
		onKeydown(event);
	}

	/** Runs each time the dialog opens (the slides mount fresh): start the clock, jump to the step. */
	function startAt(node: HTMLElement) {
		track = node;
		openedAt = Date.now();
		index = start;
		// Wait one frame so the slides have their width before jumping to the starting step.
		const frame = requestAnimationFrame(() => slide(start, false));
		return () => {
			cancelAnimationFrame(frame);
			track = null;
		};
	}
</script>

<svelte:window onkeydown={onWindowKeydown} />

<Modal
	bind:isOpen
	onClose={() => (isOpen = false)}
	size="xl"
	ariaLabel={'Connect ' + app.name + ' to BuildOS'}
	contentScrollable={false}
>
	{#snippet header()}
		<div class="flex items-center gap-3 border-b border-border py-2.5 pl-4 pr-2 sm:pl-5">
			<AppIcon app={app.id} size="sm" />
			<h2 class="min-w-0 flex-1 text-base font-semibold">
				Connect {app.name} to BuildOS{method === 'key' ? ' with a key' : ''}
			</h2>
			<button
				type="button"
				class="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
				aria-label="Close walkthrough"
				onclick={() => (isOpen = false)}><X class="h-5 w-5" /></button
			>
		</div>
	{/snippet}

	<div {@attach startAt} class="track" role="region" aria-label="Steps" onscroll={onScroll}>
		{#each steps as step, i (step.id)}
			<section
				class="slide"
				aria-label={'Step ' + (i + 1) + ' of ' + steps.length}
				inert={i !== index}
			>
				<div class="min-w-0">
					{#if step.draw.kind === 'live'}
						<ConnectLiveCheck
							appName={app.name}
							{method}
							since={openedAt}
							active={isOpen && i === index}
							{helpHref}
						/>
					{:else}
						<StepScreen {step} appName={app.name} />
					{/if}
				</div>
				<div class="cap min-w-0">
					<p class="text-sm font-bold text-accent">Step {i + 1} of {steps.length}</p>
					<h3 class="mt-1 text-2xl font-semibold leading-tight tracking-tight">
						{step.title}
					</h3>
					<p class="mt-2 text-[15px] leading-relaxed text-muted-foreground">
						{step.body}
					</p>
					{#if step.copy}<CopyField
							label={step.copy.label}
							value={step.copy.value}
						/>{/if}
					{#if step.action}
						<a
							class="mt-3 inline-flex min-h-11 items-center gap-2 rounded-lg border-2 border-foreground px-4 font-semibold hover:bg-foreground hover:text-background"
							href={step.action.href}
							target="_blank"
							rel="noreferrer"
							>{step.action.label}
							<ExternalLink class="h-4 w-4" aria-hidden="true" /></a
						>
					{/if}
				</div>
			</section>
		{/each}
	</div>

	{#snippet footer()}
		<div
			class="flex items-center justify-between gap-3 border-t border-border px-4 py-3 sm:px-5"
		>
			<button
				type="button"
				class="min-h-11 min-w-24 rounded-lg border border-border bg-card px-4 font-semibold disabled:opacity-40"
				disabled={index === 0}
				onclick={() => slide(index - 1)}>Back</button
			>
			<div class="flex flex-wrap justify-center gap-1.5" aria-hidden="true">
				{#each steps as step, i (step.id)}
					<span
						class="h-2 rounded-full transition-all motion-reduce:transition-none {i ===
						index
							? 'w-5 bg-accent'
							: 'w-2 bg-border'}"
					></span>
				{/each}
			</div>
			<button
				type="button"
				class="min-h-11 min-w-24 rounded-lg bg-foreground px-4 font-semibold text-background"
				onclick={() => (index >= last ? (isOpen = false) : slide(index + 1))}
				>{index >= last ? 'Done' : 'Next'}</button
			>
		</div>
	{/snippet}
</Modal>

<style>
	.track {
		display: flex;
		flex: 1;
		min-height: 0;
		overflow-x: auto;
		scroll-snap-type: x mandatory;
		scrollbar-width: none;
		outline: none;
	}
	.track::-webkit-scrollbar {
		display: none;
	}
	.slide {
		display: grid;
		flex: 0 0 100%;
		grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr);
		align-items: center;
		gap: 1.75rem;
		min-width: 0;
		padding: 1.5rem;
		overflow-y: auto;
		scroll-snap-align: start;
	}
	@media (max-width: 640px) {
		.slide {
			grid-template-columns: minmax(0, 1fr);
			align-content: start;
			gap: 1rem;
			padding: 1.1rem;
		}
		.cap {
			order: -1;
		}
	}
</style>
