<!-- apps/web/src/lib/components/landing/HomeTeamScroll.svelte -->
<!-- Homepage "and so can your friends" block, told by scrolling: on a laptop the picture stays
     pinned on the right while the three steps scroll past on the left, and each step adds its
     layer as it reaches the middle of the screen. On a phone there is no room to pin, so each
     step carries its own snapshot of the picture, one layer more each time. -->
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

	let level = $state<TeamLevel>(0);
	let wide = $state(true);
	const blocks: HTMLElement[] = $state([]);

	onMount(() => {
		const query = window.matchMedia('(min-width: 900px)');
		const sync = () => (wide = query.matches);
		sync();
		query.addEventListener('change', sync);
		// The step crossing the middle of the screen sets the picture.
		const observer = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					if (!entry.isIntersecting) continue;
					level = Number((entry.target as HTMLElement).dataset.level) as TeamLevel;
				}
			},
			{ rootMargin: '-45% 0px -45% 0px' }
		);
		for (const block of blocks) if (block) observer.observe(block);
		return () => {
			observer.disconnect();
			query.removeEventListener('change', sync);
		};
	});
</script>

<div class="scroll-story">
	<div class="mx-auto max-w-2xl text-center">
		<h2 class="text-2xl font-semibold tracking-tight [text-wrap:balance] sm:text-3xl">
			{TEAM_HEADLINE}
		</h2>
		<p class="mt-2 text-sm text-muted-foreground [text-wrap:pretty] sm:text-base">
			{TEAM_SUBHEAD}
		</p>
	</div>

	<div class="grid-wrap">
		<div class="blocks">
			<section class="block" data-level="0" bind:this={blocks[0]} class:on={level === 0}>
				<p class="micro-label text-accent">Today</p>
				<h3>Your projects, and you talking to them</h3>
				<p>Ask “What’s next on Spring Launch?” and get the answer. Then bring people in.</p>
				{#if !wide}<div class="snap"><HomeTeamStage level={0} /></div>{/if}
			</section>
			{#each TEAM_STEPS as step, i (step.level)}
				<section
					class="block"
					data-level={step.level}
					bind:this={blocks[i + 1]}
					class:on={level === step.level}
				>
					<p class="micro-label text-accent">Step {step.level}</p>
					<h3>{step.title}</h3>
					<p>{step.body}</p>
					<p class="quote">
						<span class="who">{step.quote.who}</span> “{step.quote.text}”
					</p>
					<a class="cta" href={step.cta.href}>
						{step.cta.label}
						<ArrowRight class="h-4 w-4 shrink-0" aria-hidden="true" />
					</a>
					{#if !wide}<div class="snap"><HomeTeamStage level={step.level} /></div>{/if}
				</section>
			{/each}
		</div>
		{#if wide}
			<div class="pin">
				<HomeTeamStage {level} />
			</div>
		{/if}
	</div>
</div>

<style>
	.grid-wrap {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 2rem;
		margin-top: 2.5rem;
	}
	@media (min-width: 900px) {
		.grid-wrap {
			grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr);
			gap: 3rem;
		}
	}
	.blocks {
		display: grid;
		gap: 1.25rem;
	}
	@media (min-width: 900px) {
		.blocks {
			gap: 0;
			padding: 8vh 0 18vh;
		}
		.block {
			min-height: 52vh;
			display: flex;
			flex-direction: column;
			justify-content: center;
			opacity: 0.4;
			transition: opacity 0.3s;
		}
		.block.on {
			opacity: 1;
		}
	}
	.block h3 {
		margin-top: 0.3rem;
		font-size: 1.35rem;
		font-weight: 600;
		letter-spacing: -0.01em;
	}
	.block p {
		margin-top: 0.4rem;
		font-size: 0.95rem;
		line-height: 1.55;
		color: hsl(var(--muted-foreground));
	}
	.block p.micro-label {
		margin-top: 0;
		color: hsl(var(--accent));
	}
	.block p.quote {
		color: hsl(var(--foreground));
		font-size: 0.9rem;
	}
	.who {
		margin-right: 0.3rem;
		font-weight: 700;
		color: hsl(var(--accent));
	}
	.cta {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		align-self: flex-start;
		min-height: 2.75rem;
		margin-top: 0.4rem;
		font-size: 0.9rem;
		font-weight: 600;
	}
	.cta:hover {
		color: hsl(var(--accent));
	}
	.cta:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
	}
	.pin {
		position: sticky;
		top: 18vh;
		align-self: start;
		margin-top: 8vh;
	}
	.snap {
		margin-top: 1.25rem;
		padding: 1rem 0.75rem;
		border-radius: 0.9rem;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card) / 0.4);
	}
	@media (max-width: 899px) {
		.block {
			padding-bottom: 1.5rem;
			border-bottom: 1px solid hsl(var(--border));
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.block {
			transition: none;
		}
	}
</style>
