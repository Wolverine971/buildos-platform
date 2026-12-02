<!-- apps/web/src/lib/components/landing/HomeDemoPlayer.svelte -->
<!--
  One frame that plays the whole homepage promise: type → structure → change → agents.
  Built from app-styled markup (Inkprint tokens), not a video, so it stays legible at any
  width and is easy to keep in step with the product. Example content is the Fading Crown
  demo project used elsewhere on the homepage.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import type { Attachment } from 'svelte/attachments';
	import {
		Check,
		FileText,
		FolderKanban,
		ListChecks,
		Pause,
		Play,
		Target
	} from '$lib/icons/lucide';

	type Props = {
		onStepChange?: (step: number, reason: 'auto' | 'click') => void;
	};

	let { onStepChange }: Props = $props();

	const PLAYBACK_THRESHOLD = 0.35;
	const STEPS = [
		{ label: 'You type', ms: 6200 },
		{ label: 'It builds', ms: 4600 },
		{ label: 'You update', ms: 4600 },
		{ label: 'Agents help', ms: 4600 }
	] as const;

	const NOTE =
		'Writing a fantasy novel called Fading Crown. Act one is locked, chapter 12 needs a new opening, and I want beta readers lined up by August.';

	const BUILT = [
		{ icon: FolderKanban, kind: 'Project', name: 'Fading Crown' },
		{ icon: Target, kind: 'Goal', name: 'Finish the first draft' },
		{ icon: ListChecks, kind: 'Task', name: 'Rewrite chapter 12’s opening' },
		{ icon: ListChecks, kind: 'Task', name: 'Line up beta readers' },
		{ icon: FileText, kind: 'Doc', name: 'Magic system rules' }
	];

	const ACTIVITY = [
		{ who: 'Claude', what: 'Drafted the beta-reader invite', when: '2m ago', agent: true },
		{ who: 'You', what: 'Moved the chapter 13 writing block', when: '1h ago', agent: false },
		{ who: 'ChatGPT', what: 'Logged notes from reader one', when: 'Yesterday', agent: true }
	];

	let step = $state(0);
	// Full note on the server and before JS runs; the client clears it and types it out.
	let typed = $state(NOTE.length);
	let playing = $state(true);
	let visible = $state(false);
	let reducedMotion = $state(false);

	const autoplay = $derived(playing && visible && !reducedMotion);
	const shownNote = $derived(reducedMotion ? NOTE : NOTE.slice(0, typed));

	function goTo(next: number, reason: 'auto' | 'click') {
		step = next;
		typed = next === 0 && reason === 'auto' && !reducedMotion ? 0 : NOTE.length;
		onStepChange?.(next, reason);
	}

	// Advance scenes while playing and on screen.
	$effect(() => {
		const current = STEPS[step];
		if (!autoplay || !current) return;
		const timer = setTimeout(() => goTo((step + 1) % STEPS.length, 'auto'), current.ms);
		return () => clearTimeout(timer);
	});

	// Type the note in scene one.
	$effect(() => {
		if (!autoplay || step !== 0 || typed >= NOTE.length) return;
		const timer = setTimeout(() => (typed = Math.min(NOTE.length, typed + 2)), 38);
		return () => clearTimeout(timer);
	});

	const watchVisibility: Attachment<HTMLElement> = (node) => {
		const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
		const syncMotion = () => {
			reducedMotion = motion.matches;
			if (reducedMotion) typed = NOTE.length;
		};
		syncMotion();
		// untrack: reading `step` here would re-run this whole attachment on every scene change.
		untrack(() => {
			if (!reducedMotion && step === 0) typed = 0;
		});
		motion.addEventListener('change', syncMotion);

		let inViewport = false;
		const syncVisibility = () => {
			visible = inViewport && document.visibilityState === 'visible';
		};
		const observer = new IntersectionObserver(
			(entries) => {
				const latest = entries.at(-1);
				if (!latest) return;
				inViewport = latest.intersectionRatio >= PLAYBACK_THRESHOLD;
				syncVisibility();
			},
			{ threshold: PLAYBACK_THRESHOLD }
		);
		observer.observe(node);
		document.addEventListener('visibilitychange', syncVisibility);

		return () => {
			motion.removeEventListener('change', syncMotion);
			observer.disconnect();
			document.removeEventListener('visibilitychange', syncVisibility);
		};
	};
</script>

<div
	{@attach watchVisibility}
	class="overflow-hidden rounded-lg border border-border bg-card text-left shadow-ink"
	role="region"
	aria-label="How BuildOS works, in four steps"
>
	<!-- window bar -->
	<div class="flex items-center gap-2 border-b border-border bg-muted/30 px-3 py-2">
		<span class="flex gap-1.5" aria-hidden="true">
			<span class="h-2.5 w-2.5 rounded-full bg-border-strong"></span>
			<span class="h-2.5 w-2.5 rounded-full bg-border-strong"></span>
			<span class="h-2.5 w-2.5 rounded-full bg-border-strong"></span>
		</span>
		<span class="micro-label ml-1 truncate text-muted-foreground">Fading Crown · BuildOS</span>
		<button
			type="button"
			class="-my-2 ml-auto inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
			onclick={() => (playing = !playing)}
			disabled={reducedMotion}
			aria-label={playing && !reducedMotion ? 'Pause the demo' : 'Play the demo'}
		>
			{#if playing && !reducedMotion}
				<Pause class="h-4 w-4" />
			{:else}
				<Play class="h-4 w-4" />
			{/if}
		</button>
	</div>

	<!-- stage: fixed height so the page never jumps between scenes -->
	<div class="relative h-[300px] overflow-hidden px-4 py-5 sm:px-8 sm:py-6">
		{#key step}
			<div class="demo-scene absolute inset-x-4 inset-y-5 sm:inset-x-8 sm:inset-y-6">
				{#if step === 0}
					<p class="micro-label text-muted-foreground">
						Tell BuildOS what you're working on
					</p>
					<div
						class="mt-3 rounded-lg border border-accent/50 bg-background p-4 text-base leading-relaxed text-foreground sm:text-lg"
					>
						{shownNote}<span class="demo-caret" aria-hidden="true"></span>
					</div>
					<p class="mt-3 text-sm text-muted-foreground">
						Messy is fine. Type it or say it out loud.
					</p>
				{:else if step === 1}
					<p class="micro-label text-muted-foreground">BuildOS sorts it into a project</p>
					<ul class="mt-3 space-y-1.5">
						{#each BUILT as item, index (item.name)}
							{@const Icon = item.icon}
							<li
								class="demo-pop flex items-center gap-2.5 rounded-md border border-border bg-background px-3 py-1.5 sm:gap-3"
								style="animation-delay: {reducedMotion ? 0 : index * 420}ms"
							>
								<span
									class="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-success/15 text-success"
								>
									<Check class="h-3.5 w-3.5" />
								</span>
								<Icon class="h-4 w-4 shrink-0 text-muted-foreground" />
								<span
									class="micro-label w-12 shrink-0 text-muted-foreground sm:w-14"
									>{item.kind}</span
								>
								<span class="truncate text-sm font-medium">{item.name}</span>
							</li>
						{/each}
					</ul>
				{:else if step === 2}
					<p class="micro-label text-muted-foreground">Tell it what changed</p>
					<div
						class="mt-3 ml-auto max-w-md rounded-lg rounded-br-sm bg-accent px-4 py-2.5 text-sm text-accent-foreground"
					>
						Push the beta-reader pass out a week and make it priority 1.
					</div>
					<div
						class="demo-pop mt-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-md border border-border bg-background px-4 py-3"
						style="animation-delay: {reducedMotion ? 0 : 700}ms"
					>
						<span class="flex items-center gap-2 text-sm font-semibold">
							<ListChecks class="h-4 w-4 text-muted-foreground" />
							Beta-reader pass: chapters 1–14
						</span>
						<span class="flex items-center gap-3 text-sm tabular-nums">
							<span>
								Due <span class="text-muted-foreground line-through">Aug 17</span>
								<span class="demo-glow rounded px-1 font-semibold">Aug 24</span>
							</span>
							<span>
								<span class="text-muted-foreground line-through">P2</span>
								<span class="demo-glow rounded px-1 font-semibold">P1</span>
							</span>
						</span>
					</div>
					<p class="mt-3 text-sm text-muted-foreground">
						It finds the right task, changes it, and shows you what moved.
					</p>
				{:else}
					<p class="micro-label text-muted-foreground">
						Your AI tools read and update the same project
					</p>
					<ul
						class="mt-3 divide-y divide-border rounded-md border border-border bg-background"
					>
						{#each ACTIVITY as row, index (row.what)}
							<li
								class="demo-pop flex items-center gap-3 px-3 py-2.5 text-sm"
								style="animation-delay: {reducedMotion ? 0 : index * 380}ms"
							>
								<span
									class="inline-flex h-6 min-w-6 items-center justify-center rounded-full px-2 text-2xs font-semibold {row.agent
										? 'bg-accent/15 text-accent'
										: 'bg-muted text-foreground'}">{row.who}</span
								>
								<span class="min-w-0 flex-1 truncate">{row.what}</span>
								<span class="shrink-0 text-xs text-muted-foreground"
									>{row.when}</span
								>
							</li>
						{/each}
					</ul>
					<p class="mt-3 text-sm text-muted-foreground">
						Claude, ChatGPT, and others pick up where you left off. No re-explaining.
					</p>
				{/if}
			</div>
		{/key}
	</div>

	<!-- step controls double as a progress bar -->
	<div class="grid grid-cols-4 border-t border-border">
		{#each STEPS as s, index (s.label)}
			<button
				type="button"
				class="relative min-h-11 px-1 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:text-sm {index ===
				step
					? 'text-foreground'
					: 'text-muted-foreground hover:text-foreground'} {index > 0
					? 'border-l border-border'
					: ''}"
				aria-current={index === step ? 'step' : undefined}
				onclick={() => {
					playing = false;
					goTo(index, 'click');
				}}
			>
				<span class="tabular-nums text-muted-foreground">{index + 1}</span>
				{s.label}
				{#if index === step}
					<span
						class="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-accent {autoplay
							? 'demo-progress'
							: ''}"
						style="--demo-ms: {s.ms}ms"
					></span>
				{/if}
			</button>
		{/each}
	</div>
</div>

<style>
	.demo-scene {
		animation: demo-fade 320ms ease-out both;
	}

	.demo-pop {
		animation: demo-pop 360ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
	}

	.demo-glow {
		animation: demo-glow 1600ms ease-out 900ms both;
	}

	.demo-caret {
		display: inline-block;
		width: 2px;
		height: 1.1em;
		margin-left: 2px;
		vertical-align: text-bottom;
		background: hsl(var(--accent));
		animation: demo-blink 1s steps(1) infinite;
	}

	.demo-progress {
		animation: demo-progress var(--demo-ms) linear both;
	}

	@keyframes demo-fade {
		from {
			opacity: 0;
		}
	}

	@keyframes demo-pop {
		from {
			opacity: 0;
			transform: translateY(6px);
		}
	}

	@keyframes demo-glow {
		0% {
			background: transparent;
			color: inherit;
		}
		25%,
		100% {
			background: hsl(var(--accent) / 0.15);
			color: hsl(var(--accent));
		}
	}

	@keyframes demo-blink {
		50% {
			opacity: 0;
		}
	}

	@keyframes demo-progress {
		from {
			transform: scaleX(0);
		}
		to {
			transform: scaleX(1);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.demo-scene,
		.demo-pop,
		.demo-progress,
		.demo-caret {
			animation: none;
		}

		.demo-glow {
			animation: none;
			background: hsl(var(--accent) / 0.15);
			color: hsl(var(--accent));
		}
	}
</style>
