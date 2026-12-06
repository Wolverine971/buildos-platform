<!-- apps/web/src/lib/components/landing/HomeTeamTalk.svelte -->
<!-- Homepage "and so can your friends" block, told as a conversation. A project workspace plays a
     short thread: you ask, BuildOS answers, then a friend, your AI, and your friend's AI each speak
     up in the same project. The 1-2-3 list beside it ticks off as each kind of member joins. It
     loops while on screen; reduced motion shows the whole thread. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { ArrowRight, Check } from '$lib/icons/lucide';
	import AppIcon from '$lib/components/agent-setup/connect/AppIcon.svelte';
	import BrainboltAnimation from '$lib/components/layout/BrainboltAnimation.svelte';
	import type { ConnectAppId } from '$lib/components/agent-setup/connect/connect-guides';
	import {
		SHARED_PROJECT,
		TEAM_HEADLINE,
		TEAM_PROJECTS,
		TEAM_STEPS,
		TEAM_SUBHEAD
	} from './home-team-story';

	type Speaker = 'you' | 'buildos' | 'friend' | 'agent' | 'friend-agent';
	type Message = {
		who: string;
		tag?: string;
		kind: Speaker;
		app?: ConnectAppId;
		text: string;
		/** The step this message proves. */
		step: 0 | 1 | 2 | 3;
	};

	const THREAD: Message[] = [
		{ who: 'You', kind: 'you', text: 'What’s next on Spring Launch?', step: 0 },
		{
			who: 'BuildOS',
			kind: 'buildos',
			text: 'Venue, launch email, pricing page. Nobody has the venue yet.',
			step: 0
		},
		{ who: 'Maya', tag: 'Friend', kind: 'friend', text: 'I’ll take the venue.', step: 1 },
		{
			who: 'Claude Code',
			tag: 'Your AI',
			kind: 'agent',
			app: 'claude-code',
			text: 'Drafted the launch email. It’s ready for you.',
			step: 2
		},
		{
			who: 'Codex',
			tag: 'Jordan’s AI',
			kind: 'friend-agent',
			app: 'codex',
			text: 'Pricing page shipped. Marked it done.',
			step: 3
		},
		{ who: 'You', kind: 'you', text: 'What’s new?', step: 3 },
		{
			who: 'BuildOS',
			kind: 'buildos',
			text: 'Maya has the venue, your email is drafted, and Jordan’s Codex shipped pricing.',
			step: 3
		}
	];
	const BEAT_MS = 1900;
	const HOLD_BEATS = 3;

	let shown = $state(THREAD.length);
	let root = $state<HTMLElement>();
	const reached = $derived(
		THREAD.slice(0, shown).reduce((max, message) => Math.max(max, message.step), 0)
	);

	onMount(() => {
		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		shown = 1;
		let tick = 0;
		let timer: ReturnType<typeof setInterval> | null = null;
		const stop = () => {
			if (timer) clearInterval(timer);
			timer = null;
		};
		const start = () => {
			timer ??= setInterval(() => {
				if (shown < THREAD.length) shown += 1;
				else if (++tick >= HOLD_BEATS) {
					tick = 0;
					shown = 1;
				}
			}, BEAT_MS);
		};
		const observer = new IntersectionObserver(
			(entries) => (entries.some((e) => e.isIntersecting) ? start() : stop()),
			{ threshold: 0.3 }
		);
		if (root) observer.observe(root);
		return () => {
			observer.disconnect();
			stop();
		};
	});
</script>

<div class="talk" bind:this={root}>
	<div class="mx-auto max-w-2xl text-center">
		<h2 class="text-2xl font-semibold tracking-tight [text-wrap:balance] sm:text-3xl">
			{TEAM_HEADLINE}
		</h2>
		<p class="mt-2 text-sm text-muted-foreground [text-wrap:pretty] sm:text-base">
			{TEAM_SUBHEAD}
		</p>
	</div>

	<div class="layout">
		<!-- The workspace, with the thread playing in it. -->
		<div class="workspace" aria-hidden="true">
			<div class="ws-head">
				<span class="ws-logo"><BrainboltAnimation size="2.6rem" /></span>
				<span class="min-w-0">
					<b>{SHARED_PROJECT.name}</b>
					<small>{SHARED_PROJECT.note}</small>
				</span>
				<span class="others">
					{#each TEAM_PROJECTS.slice(1) as project (project.name)}
						<span>{project.name}</span>
					{/each}
				</span>
			</div>
			<ol class="thread">
				{#each THREAD.slice(0, shown) as message, i (i)}
					<li class="msg {message.kind}">
						<span class="face">
							{#if message.app}
								<AppIcon app={message.app} size="sm" />
							{:else if message.kind === 'buildos'}
								<img src="/brain-bolt-electric-poster.webp" alt="" width="32" height="32" />
							{:else}
								<span class="initial">{message.who[0]}</span>
							{/if}
						</span>
						<span class="bubble">
							<span class="name"
								>{message.who}{#if message.tag}<em>{message.tag}</em>{/if}</span
							>
							{message.text}
						</span>
					</li>
				{/each}
			</ol>
		</div>

		<!-- The three steps, ticking off as each kind of member joins. -->
		<div>
			<p class="sr-only">
				In one shared project, you ask BuildOS what is next, a friend picks up a task, your
				AI drafts an email, and your friend's AI ships a page. Then BuildOS sums up what
				everyone did.
			</p>
			<ol class="steps">
				{#each TEAM_STEPS as step (step.level)}
					{@const done = reached >= step.level}
					<li class:done>
						<span class="tick" aria-hidden="true">
							{#if done}<Check class="h-4 w-4" />{:else}{step.level}{/if}
						</span>
						<span class="min-w-0">
							<b>{step.title}</b>
							<small>{step.body}</small>
							<a class="cta" href={step.cta.href}>
								{step.cta.label}
								<ArrowRight class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
							</a>
						</span>
					</li>
				{/each}
			</ol>
		</div>
	</div>
</div>

<style>
	.layout {
		display: grid;
		grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
		gap: 2.25rem;
		align-items: center;
		margin-top: 2.5rem;
	}
	@media (max-width: 820px) {
		.layout {
			grid-template-columns: minmax(0, 1fr);
			gap: 1.75rem;
		}
	}
	.workspace {
		border-radius: 1rem;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
		box-shadow: var(--shadow-ink);
		overflow: hidden;
	}
	.ws-head {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		padding: 0.6rem 0.9rem;
		border-bottom: 1px solid hsl(var(--border));
	}
	.ws-head b {
		display: block;
		font-size: 0.98rem;
		line-height: 1.2;
	}
	.ws-head small {
		display: block;
		font-size: 0.75rem;
		color: hsl(var(--muted-foreground));
	}
	.ws-logo {
		flex: none;
		margin: -0.3rem -0.2rem;
	}
	.others {
		display: flex;
		gap: 0.35rem;
		margin-left: auto;
		min-width: 0;
		overflow: hidden;
	}
	.others span {
		padding: 0.15rem 0.5rem;
		border-radius: 999px;
		background: hsl(var(--muted));
		font-size: 0.7rem;
		color: hsl(var(--muted-foreground));
		white-space: nowrap;
	}
	@media (max-width: 480px) {
		.others {
			display: none;
		}
	}
	.thread {
		display: flex;
		flex-direction: column;
		justify-content: flex-end;
		gap: 0.6rem;
		height: 25rem;
		margin: 0;
		padding: 1rem 0.9rem;
		list-style: none;
		overflow: hidden;
		-webkit-mask-image: linear-gradient(to bottom, transparent, #000 3rem);
		mask-image: linear-gradient(to bottom, transparent, #000 3rem);
	}
	.msg {
		display: flex;
		align-items: flex-end;
		gap: 0.5rem;
		max-width: 92%;
		animation: rise 0.35s ease both;
	}
	.msg.you {
		align-self: flex-end;
		flex-direction: row-reverse;
	}
	@keyframes rise {
		from {
			opacity: 0;
			transform: translateY(0.5rem);
		}
	}
	.face {
		flex: none;
		display: grid;
		place-items: center;
		width: 2rem;
		height: 2rem;
	}
	.face img {
		width: 2rem;
		height: 2rem;
		object-fit: contain;
	}
	.initial {
		display: grid;
		place-items: center;
		width: 2rem;
		height: 2rem;
		border-radius: 50%;
		background: hsl(var(--foreground));
		color: hsl(var(--background));
		font-weight: 700;
		font-size: 0.85rem;
	}
	.friend .initial {
		background: hsl(var(--accent));
		color: hsl(var(--accent-foreground));
	}
	.bubble {
		padding: 0.5rem 0.75rem;
		border-radius: 0.9rem;
		background: hsl(var(--muted));
		font-size: 0.86rem;
		line-height: 1.4;
	}
	.you .bubble {
		background: hsl(var(--foreground));
		color: hsl(var(--background));
	}
	.buildos .bubble {
		background: hsl(var(--accent) / 0.12);
	}
	.name {
		display: block;
		font-size: 0.72rem;
		font-weight: 700;
		color: hsl(var(--muted-foreground));
	}
	.you .name {
		display: none;
	}
	.name em {
		margin-left: 0.35rem;
		padding: 0 0.35rem;
		border-radius: 999px;
		border: 1px solid hsl(var(--border));
		font-style: normal;
		font-weight: 600;
	}
	.agent .name em,
	.friend-agent .name em {
		border-color: hsl(var(--accent) / 0.5);
		color: hsl(var(--accent));
	}
	.steps {
		display: grid;
		gap: 1.1rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.steps li {
		display: flex;
		gap: 0.75rem;
	}
	.tick {
		display: grid;
		flex: none;
		place-items: center;
		width: 1.9rem;
		height: 1.9rem;
		border-radius: 50%;
		border: 1.5px solid hsl(var(--border));
		font-weight: 700;
		font-size: 0.85rem;
		transition:
			background-color 0.3s,
			border-color 0.3s,
			color 0.3s;
	}
	.done .tick {
		border-color: hsl(var(--accent));
		background: hsl(var(--accent));
		color: hsl(var(--accent-foreground));
	}
	.steps b {
		display: block;
		font-size: 1.05rem;
		line-height: 1.3;
	}
	.steps small {
		display: block;
		margin-top: 0.2rem;
		font-size: 0.86rem;
		line-height: 1.45;
		color: hsl(var(--muted-foreground));
	}
	.cta {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		min-height: 2.5rem;
		font-size: 0.85rem;
		font-weight: 600;
	}
	.cta:hover {
		color: hsl(var(--accent));
	}
	.cta:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
	}
	@media (prefers-reduced-motion: reduce) {
		.msg {
			animation: none;
		}
		.tick {
			transition: none;
		}
	}
</style>
