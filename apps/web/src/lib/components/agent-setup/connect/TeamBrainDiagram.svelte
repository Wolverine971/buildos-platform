<!-- apps/web/src/lib/components/agent-setup/connect/TeamBrainDiagram.svelte -->
<!-- The Connect page's picture: BuildOS in the middle, a small team around it, each person with
     the AI apps they already use. A short story plays on a loop: someone's agent writes an update,
     another asks "what's new?", BuildOS answers. Lines are drawn between the measured boxes, so the
     same picture works as a row on a laptop and a 2x2 grid on a phone. With reduced motion the
     story is shown at rest. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import AppIcon from './AppIcon.svelte';
	import type { ConnectAppId } from './connect-guides';

	type Person = {
		name: string;
		role: string;
		agents: { app: ConnectAppId; label: string }[];
	};
	type Beat = { who: number; dir: 'up' | 'down'; text: string };

	const people: Person[] = [
		{ name: 'Maya', role: 'Ops lead', agents: [{ app: 'chatgpt', label: 'ChatGPT in the browser' }] },
		{
			name: 'Jordan',
			role: 'Engineer',
			agents: [{ app: 'claude-code', label: 'Claude Code in the terminal' }]
		},
		{
			name: 'Alex',
			role: 'Founder',
			agents: [
				{ app: 'codex', label: 'Codex' },
				{ app: 'chatgpt', label: 'ChatGPT' },
				{ app: 'claude-code', label: 'Claude Code on the web' }
			]
		},
		{
			name: 'Priya',
			role: 'Designer',
			agents: [
				{ app: 'claude', label: 'Claude app and Cowork' },
				{ app: 'other', label: 'OpenClaw' }
			]
		}
	];

	// Up = an agent tells BuildOS something. Down = BuildOS answers.
	const story: Beat[] = [
		{ who: 1, dir: 'up', text: 'Mark "pricing page" done' },
		{ who: 0, dir: 'up', text: 'What’s new on Spring Launch?' },
		{ who: 0, dir: 'down', text: 'Jordan shipped the pricing page. 2 tasks due Friday.' },
		{ who: 2, dir: 'up', text: 'Add a task: call 3 beta users' },
		{ who: 2, dir: 'down', text: 'Added to Spring Launch. Maya sees it in her brief.' },
		{ who: 3, dir: 'up', text: 'What changed since yesterday?' },
		{ who: 3, dir: 'down', text: 'Pricing shipped, and Alex added a task for beta calls.' }
	];
	const BEAT_MS = 2600;
	const ANIM = '/onboarding-assets/animations/brain-bolt-electric-icon';
	const POSTER = '/brain-bolt-electric-poster.webp';

	let root = $state<HTMLDivElement>();
	let hub = $state<HTMLDivElement>();
	let cards = $state<HTMLDivElement[]>([]);
	let paths = $state<string[]>([]);
	let box = $state({ w: 0, h: 0 });
	let beat = $state(0);
	let still = $state(false);
	let videoSrc = $state<string | null>(null);

	/**
	 * See-through video needs a different file per engine: Safari and every iPhone browser play
	 * HEVC with alpha (.mov); the rest play VP9 with alpha (.webm). Chrome on a Mac can decode the
	 * .mov but drops its alpha (a black square), so the file is picked here rather than by
	 * <source> fallback.
	 */
	function animationFile(): string {
		const ua = navigator.userAgent;
		const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
		const safari = /Safari/.test(ua) && !/Chrome|Chromium|Edg|OPR|Firefox/.test(ua);
		return `${ANIM}.${ios || safari ? 'mov' : 'webm'}`;
	}

	/** The latest thing each person's agent said or heard, as of the current beat. */
	const bubbles = $derived(
		people.map((_, who) => {
			for (let i = beat; i >= 0; i--) {
				const b = story[i]!;
				if (b.who === who) return b;
			}
			return story.find((b) => b.who === who) ?? null;
		})
	);
	const active = $derived(story[beat]!);

	function measure() {
		if (!root || !hub) return;
		const r = root.getBoundingClientRect();
		const h = hub.getBoundingClientRect();
		box = { w: r.width, h: r.height };
		const hx = h.left - r.left + h.width / 2;
		// Lines leave from under the "BuildOS" label, so they never cross it.
		const hy = h.bottom - r.top + 4;
		paths = cards.map((card) => {
			const c = card.getBoundingClientRect();
			const x = c.left - r.left + c.width / 2;
			// Phone grid: the lower row's line meets the card's top edge too.
			const y = c.top - r.top;
			const bend = (y - hy) * 0.55;
			return `M ${hx} ${hy} C ${hx} ${hy + bend}, ${x} ${y - bend}, ${x} ${y}`;
		});
	}

	onMount(() => {
		still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		if (still) beat = story.length - 1;
		else videoSrc = animationFile();
		measure();
		const observer = new ResizeObserver(measure);
		if (root) observer.observe(root);
		const timer = still
			? null
			: setInterval(() => {
					beat = (beat + 1) % story.length;
				}, BEAT_MS);
		return () => {
			observer.disconnect();
			if (timer) clearInterval(timer);
		};
	});
</script>

<figure
	class="brain"
	aria-label="BuildOS keeps one shared picture of the work. Each person's AI apps read from it and write to it."
>
	<div class="stage" bind:this={root}>
		<svg class="wires" width={box.w} height={box.h} aria-hidden="true">
			{#each paths as d, i (i)}
				<path {d} class="wire" />
				<path
					{d}
					class="flow"
					class:on={!still && active.who === i}
					class:up={active.dir === 'up'}
				/>
			{/each}
		</svg>

		<div class="hub" bind:this={hub}>
			<!-- The electric Brainbolt. The still shows until the browser is known (and stays with
			     reduced motion). -->
			{#if videoSrc}
				<video
					class="bolt"
					src={videoSrc}
					autoplay
					muted
					loop
					playsinline
					poster={POSTER}
					aria-hidden="true"
				></video>
			{:else}
				<img class="bolt" src={POSTER} alt="" width="160" height="160" />
			{/if}
			<span class="hub-label">BuildOS</span>
		</div>

		<div class="team">
			{#each people as person, i (person.name)}
				{@const bubble = bubbles[i]}
				<div class="person" class:speaking={!still && active.who === i} bind:this={cards[i]}>
					<div class="who">
						<span class="avatar" aria-hidden="true">{person.name[0]}</span>
						<span class="min-w-0">
							<b>{person.name}</b>
							<small>{person.role}</small>
						</span>
					</div>
					<ul class="agents">
						{#each person.agents as agent (agent.label)}
							<li><AppIcon app={agent.app} size="sm" /><span>{agent.label}</span></li>
						{/each}
					</ul>
					{#if bubble}
						<p class="bubble" class:down={bubble.dir === 'down'}>
							<span class="dir">{bubble.dir === 'up' ? 'To BuildOS' : 'From BuildOS'}</span>
							{bubble.text}
						</p>
					{/if}
				</div>
			{/each}
		</div>
	</div>
	<figcaption>Sample team. Everyone keeps their own AI; BuildOS keeps them on the same page.</figcaption>
</figure>

<style>
	.brain {
		margin: 0;
	}
	.stage {
		position: relative;
		display: grid;
		gap: clamp(2.5rem, 6vw, 4.5rem);
		justify-items: center;
		padding: 0.5rem 0 0;
	}
	.wires {
		position: absolute;
		inset: 0;
		pointer-events: none;
		overflow: visible;
	}
	.wire {
		fill: none;
		stroke: hsl(var(--border));
		stroke-width: 2;
	}
	.flow {
		fill: none;
		stroke: hsl(var(--accent));
		stroke-width: 3;
		stroke-linecap: round;
		stroke-dasharray: 2 14;
		opacity: 0;
		transition: opacity 0.3s;
	}
	.flow.on {
		opacity: 1;
		animation: down 1.1s linear infinite;
	}
	.flow.on.up {
		stroke: hsl(var(--foreground));
		animation-name: up;
	}
	@keyframes down {
		to {
			stroke-dashoffset: -32;
		}
	}
	@keyframes up {
		to {
			stroke-dashoffset: 32;
		}
	}
	.hub {
		position: relative;
		z-index: 1;
		display: grid;
		justify-items: center;
		gap: 0.35rem;
		width: 7.5rem;
	}
	.bolt {
		display: block;
		width: 7rem;
		height: 7rem;
		/* The animation has soft glow room around the brain; pull the label up into it. */
		margin-bottom: -0.9rem;
		object-fit: contain;
	}
	.hub-label {
		font-weight: 700;
		letter-spacing: -0.01em;
	}
	.team {
		position: relative;
		z-index: 1;
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 1rem;
		width: 100%;
	}
	.person {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		padding: 0.9rem;
		border-radius: 0.75rem;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
		box-shadow: var(--shadow-ink);
		transition: border-color 0.3s;
	}
	.person.speaking {
		border-color: hsl(var(--accent));
	}
	.who {
		display: flex;
		align-items: center;
		gap: 0.6rem;
	}
	.who b {
		display: block;
		font-size: 0.95rem;
		line-height: 1.2;
	}
	.who small {
		display: block;
		font-size: 0.8rem;
		color: hsl(var(--muted-foreground));
	}
	.avatar {
		display: grid;
		flex: none;
		place-items: center;
		width: 2.1rem;
		height: 2.1rem;
		border-radius: 50%;
		background: hsl(var(--foreground));
		color: hsl(var(--background));
		font-weight: 700;
	}
	.agents {
		display: grid;
		gap: 0.35rem;
		margin: 0;
		padding: 0;
		list-style: none;
		font-size: 0.82rem;
	}
	.agents li {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		min-width: 0;
	}
	.agents span {
		min-width: 0;
	}
	.bubble {
		margin: auto 0 0;
		padding: 0.5rem 0.65rem;
		border-radius: 0.6rem;
		background: hsl(var(--muted));
		font-size: 0.82rem;
		line-height: 1.35;
		min-height: 3.6rem;
	}
	.bubble.down {
		background: hsl(var(--accent) / 0.12);
	}
	.dir {
		display: block;
		font-size: 0.72rem;
		font-weight: 600;
		color: hsl(var(--muted-foreground));
	}
	.bubble.down .dir {
		color: hsl(var(--accent));
	}
	figcaption {
		margin-top: 0.9rem;
		text-align: center;
		font-size: 0.82rem;
		color: hsl(var(--muted-foreground));
	}
	@media (max-width: 760px) {
		.team {
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: 0.75rem;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.flow.on {
			animation: none;
		}
	}
</style>
