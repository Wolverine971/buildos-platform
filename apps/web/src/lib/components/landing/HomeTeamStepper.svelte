<!-- apps/web/src/lib/components/landing/HomeTeamStepper.svelte -->
<!-- Homepage "and so can your friends" block, as a 1-2-3 stepper: the shared-project picture with
     three step buttons under it. Each step adds a layer (friends, your AI, their AI). It plays
     itself while on screen and stops for good once someone picks a step. Reduced motion shows
     the whole picture with step 3 open. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { ArrowRight } from '$lib/icons/lucide';
	import HomeTeamStage from './HomeTeamStage.svelte';
	import {
		TEAM_HEADLINE,
		TEAM_STEPS,
		TEAM_SUBHEAD,
		type TeamLevel
	} from './home-team-story';

	const BEAT_MS = 3200;

	let level = $state<TeamLevel>(0);
	let playing = $state(false);
	let picked = $state(false);
	let section = $state<HTMLElement>();
	let timer: ReturnType<typeof setInterval> | null = null;

	function stop() {
		if (timer) clearInterval(timer);
		timer = null;
		playing = false;
	}
	const active = $derived(TEAM_STEPS.find((step) => step.level === level) ?? null);

	function pick(next: TeamLevel) {
		picked = true;
		stop();
		level = next;
	}

	onMount(() => {
		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
			level = 3;
			picked = true;
			return;
		}
		const start = () => {
			if (picked || timer) return;
			playing = true;
			timer = setInterval(() => {
				// Hold the full picture a beat longer, then start over from just you.
				level = ((level + 1) % 4) as TeamLevel;
			}, BEAT_MS);
		};
		const observer = new IntersectionObserver(
			(entries) => (entries.some((e) => e.isIntersecting) ? start() : stop()),
			{ threshold: 0.35 }
		);
		if (section) observer.observe(section);
		return () => {
			observer.disconnect();
			stop();
		};
	});
</script>

<div class="stepper" bind:this={section}>
	<div class="mx-auto max-w-2xl text-center">
		<h2 class="text-2xl font-semibold tracking-tight [text-wrap:balance] sm:text-3xl">
			{TEAM_HEADLINE}
		</h2>
		<p class="mt-2 text-sm text-muted-foreground [text-wrap:pretty] sm:text-base">
			{TEAM_SUBHEAD}
		</p>
	</div>

	<div class="mt-8 sm:mt-10">
		<HomeTeamStage {level} />
	</div>

	<ol class="steps" aria-label="Three steps">
		{#each TEAM_STEPS as step (step.level)}
			{@const done = level >= step.level}
			{@const current = level === step.level}
			<li>
				<button
					type="button"
					class="step"
					class:done
					class:current
					aria-pressed={current}
					onclick={() => pick(step.level)}
				>
					<span class="num" aria-hidden="true">{step.level}</span>
					<span class="min-w-0">
						<b>{step.title}</b>
						<small>{step.body}</small>
					</span>
					{#if current && playing}
						<span class="bar" style:--beat={`${BEAT_MS}ms`} aria-hidden="true"></span>
					{/if}
				</button>
			</li>
		{/each}
	</ol>

	<div class="result" aria-live="polite">
		{#if active}
			<p class="quote">
				<span class="who">{active.quote.who}</span>
				“{active.quote.text}”
			</p>
			<a class="cta" href={active.cta.href}>
				{active.cta.label}
				<ArrowRight class="h-4 w-4 shrink-0" aria-hidden="true" />
			</a>
		{:else}
			<p class="quote">
				<span class="who">You</span>
				“What’s next on [your project]?” Then invite the people you work with.
			</p>
			<button type="button" class="cta" onclick={() => pick(1)}>
				Start with step 1
				<ArrowRight class="h-4 w-4 shrink-0" aria-hidden="true" />
			</button>
		{/if}
	</div>
</div>

<style>
	.steps {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 0.75rem;
		margin: 2rem 0 0;
		padding: 0;
		list-style: none;
	}
	.step {
		position: relative;
		display: flex;
		align-items: flex-start;
		gap: 0.7rem;
		width: 100%;
		height: 100%;
		padding: 0.9rem;
		overflow: hidden;
		border-radius: 0.75rem;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--background));
		text-align: left;
		transition:
			border-color 0.2s,
			background-color 0.2s;
	}
	.step:hover {
		border-color: hsl(var(--accent) / 0.6);
	}
	.step:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
	}
	.step.current {
		border-color: hsl(var(--accent));
		background: hsl(var(--card));
		box-shadow: var(--shadow-ink);
	}
	.step b {
		display: block;
		font-size: 0.98rem;
		line-height: 1.25;
	}
	.step small {
		display: block;
		margin-top: 0.25rem;
		font-size: 0.82rem;
		line-height: 1.4;
		color: hsl(var(--muted-foreground));
	}
	.num {
		display: grid;
		flex: none;
		place-items: center;
		width: 1.75rem;
		height: 1.75rem;
		border-radius: 50%;
		border: 1.5px solid hsl(var(--border));
		font-weight: 700;
		font-size: 0.85rem;
		transition:
			background-color 0.2s,
			color 0.2s;
	}
	.done .num {
		border-color: hsl(var(--accent));
		background: hsl(var(--accent));
		color: hsl(var(--accent-foreground));
	}
	.bar {
		position: absolute;
		left: 0;
		bottom: 0;
		height: 3px;
		width: 100%;
		background: hsl(var(--accent));
		transform-origin: left;
		animation: fill var(--beat) linear both;
	}
	@keyframes fill {
		from {
			transform: scaleX(0);
		}
	}
	.result {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: 0.5rem 1.25rem;
		min-height: 3.5rem;
		margin-top: 1.25rem;
		text-align: center;
	}
	.quote {
		font-size: 0.92rem;
		color: hsl(var(--foreground));
	}
	.who {
		margin-right: 0.35rem;
		font-weight: 700;
		color: hsl(var(--accent));
	}
	.cta {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		min-height: 2.75rem;
		padding: 0 0.5rem;
		border-radius: 0.5rem;
		font-size: 0.9rem;
		font-weight: 600;
		color: hsl(var(--foreground));
		transition: color 0.15s;
	}
	.cta:hover {
		color: hsl(var(--accent));
	}
	.cta:focus-visible {
		outline: 2px solid hsl(var(--ring));
	}
	@media (max-width: 720px) {
		.steps {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.step,
		.num,
		.cta {
			transition: none;
		}
	}
</style>
