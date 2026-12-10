<!-- apps/web/src/lib/components/landing/HomeAskAnywhere.svelte -->
<!-- Homepage "ask what's going on" block: the same question asked from five places (BuildOS,
     Claude Code, Claude, ChatGPT, Codex), one screenshot each, picked with a row of app tabs.
     It steps through the five while on screen until someone picks one.
     The images are captured from the harness pages under /design-system/home-shots: the BuildOS
     one is the real chat UI with sample messages; the others are HTML recreations of each app,
     using the real BuildOS connector tool names. -->
<script lang="ts">
	import type { Attachment } from 'svelte/attachments';
	import { SvelteSet } from 'svelte/reactivity';
	import { ArrowRight } from '$lib/icons/lucide';
	import AppIcon from '$lib/components/agent-setup/connect/AppIcon.svelte';
	import type { ConnectAppId } from '$lib/components/agent-setup/connect/connect-guides';

	type Image = { src: string; width: number; height: number };
	/** Captured from a 620px-wide frame at 2x, and at phone width (400px) at 2x. */
	type Shot = { wide: Image; phone: Image };
	type Place = {
		id: string;
		label: string;
		app: ConnectAppId | 'buildos';
		caption: string;
		alt: string;
		/** Apps with their own look show one picture in both site themes. */
		light: Shot;
		dark?: Shot;
	};

	const shot = (name: string, wide: [number, number], phone: [number, number]): Shot => ({
		wide: { src: `/home/${name}.webp`, width: wide[0], height: wide[1] },
		phone: {
			src: `/home/${name.replace(/(-light|-dark)?$/, '-phone$1')}.webp`,
			width: phone[0],
			height: phone[1]
		}
	});

	const PLACES: Place[] = [
		{
			id: 'buildos',
			label: 'BuildOS',
			app: 'buildos',
			caption: 'Ask inside BuildOS. See who changed what.',
			alt: "The BuildOS chat inside a project. You ask: what's new on [your project]? BuildOS lists who changed what: Maya took the venue, your Claude Code drafted the launch email, and Jordan's Codex shipped the pricing page.",
			light: shot('buildos-chat-light', [1240, 1400], [800, 1480]),
			dark: shot('buildos-chat-dark', [1240, 1400], [800, 1480])
		},
		{
			id: 'claude-code',
			label: 'Claude Code',
			app: 'claude-code',
			caption: 'Ask from Claude Code. It checks BuildOS for you.',
			alt: "Claude Code in a terminal. You ask what's going on in [your project]. It checks BuildOS and lists who changed what, then adds a task to book the launch photographer when you ask.",
			light: {
				wide: { src: '/home/claude-code-terminal.webp', width: 1240, height: 1496 },
				phone: { src: '/home/claude-code-terminal-phone.webp', width: 800, height: 1974 }
			}
		},
		{
			id: 'claude',
			label: 'Claude',
			app: 'claude',
			caption: 'Ask Claude on the web. It reads the project and can update it.',
			alt: "Claude on the web. You ask what's going on in [your project]. Claude checks BuildOS, lists who changed what, and makes the change you ask for.",
			light: shot('claude-web', [1240, 1742], [800, 1804])
		},
		{
			id: 'chatgpt',
			label: 'ChatGPT',
			app: 'chatgpt',
			caption: 'Ask ChatGPT. Same project, same answer.',
			alt: "ChatGPT on the web. You ask what's going on in [your project]. ChatGPT calls BuildOS, lists who changed what, and makes the change you ask for.",
			light: shot('chatgpt-web', [1240, 1552], [800, 1686])
		},
		{
			id: 'codex',
			label: 'Codex',
			app: 'codex',
			caption: 'Ask Codex while you code. Mark work done without leaving the terminal.',
			alt: 'The Codex command line. You ask what changed in [your project] since yesterday. Codex checks BuildOS, lists who changed what, and marks the pricing page task done when you ask.',
			light: shot('codex', [1240, 1236], [800, 1502])
		}
	];

	const STEP_MS = 5200;

	let current = $state(0);
	let picked = $state(false);
	let onScreen = $state(false);
	const place = $derived(PLACES[current]!);

	/**
	 * Tabs whose pictures are fetched: the one showing and the next, plus any already shown. The
	 * five sit in one grid cell, so "lazy" alone fetched all of them (about 300 KB) as soon as
	 * the block neared the screen. The rest hold their place with an empty box the same shape.
	 */
	const fetched = new SvelteSet<number>([0, 1]);
	function show(index: number) {
		current = index;
		fetched.add(index);
		fetched.add((index + 1) % PLACES.length);
	}

	function pick(index: number) {
		picked = true;
		show(index);
	}

	// Step through the places while on screen, until someone picks one.
	$effect(() => {
		if (picked || !onScreen) return;
		const timer = setInterval(() => show((current + 1) % PLACES.length), STEP_MS);
		return () => clearInterval(timer);
	});

	const watch: Attachment<HTMLElement> = (node) => {
		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		const observer = new IntersectionObserver(
			([entry]) => (onScreen = (entry?.intersectionRatio ?? 0) >= 0.5),
			{ threshold: [0, 0.5] }
		);
		observer.observe(node);
		return () => observer.disconnect();
	};

	function onTabKey(event: KeyboardEvent, index: number) {
		const step =
			event.key === 'ArrowRight' || event.key === 'ArrowDown'
				? 1
				: event.key === 'ArrowLeft' || event.key === 'ArrowUp'
					? -1
					: 0;
		if (!step) return;
		event.preventDefault();
		const next = (index + step + PLACES.length) % PLACES.length;
		pick(next);
		(event.currentTarget as HTMLElement).parentElement
			?.querySelectorAll<HTMLElement>('[role="tab"]')
			[next]?.focus();
	}
</script>

{#snippet picture(item: Shot, alt: string, className = '')}
	<picture class={className}>
		<source
			media="(max-width: 640px)"
			srcset={item.phone.src}
			width={item.phone.width}
			height={item.phone.height}
		/>
		<img
			class="shot"
			src={item.wide.src}
			width={item.wide.width}
			height={item.wide.height}
			loading="lazy"
			decoding="async"
			{alt}
		/>
	</picture>
{/snippet}

<div {@attach watch}>
	<div class="mx-auto max-w-2xl text-center">
		<h2 class="text-2xl font-semibold tracking-tight [text-wrap:balance] sm:text-3xl">
			Ask what's going on, from wherever you work.
		</h2>
		<p class="mt-2 text-sm text-muted-foreground [text-wrap:pretty] sm:text-base">
			Ask inside BuildOS, or from the AI you already use. It checks your project, tells you
			who changed what, and can update it too.
		</p>
	</div>

	<div class="layout">
		<div class="tabs" role="tablist" aria-label="Where you ask from">
			{#each PLACES as item, index (item.id)}
				<button
					type="button"
					role="tab"
					id="ask-tab-{item.id}"
					aria-selected={index === current}
					aria-controls="ask-panel"
					tabindex={index === current ? 0 : -1}
					class="tab"
					class:on={index === current}
					onclick={() => pick(index)}
					onkeydown={(event) => onTabKey(event, index)}
				>
					{#if item.app === 'buildos'}
						<img src="/brain-bolt.webp" alt="" width="28" height="28" class="bolt" />
					{:else}
						<AppIcon app={item.app} size="sm" />
					{/if}
					<span class="tab-text">
						<span class="tab-label">{item.label}</span>
						<span class="tab-caption">{item.caption}</span>
					</span>
					{#if index === current && !picked && onScreen}
						<span class="tab-progress" style="--step-ms: {STEP_MS}ms" aria-hidden="true"
						></span>
					{/if}
				</button>
			{/each}
		</div>

		<div id="ask-panel" role="tabpanel" aria-labelledby="ask-tab-{place.id}" class="panel">
			<!-- Every picture sits in the same grid cell, so the panel is as tall as the tallest
			     and the page below never jumps when the tab changes. -->
			{#each PLACES as item, index (item.id)}
				<figure class:off={index !== current}>
					{#if !fetched.has(index)}
						<div
							class="placeholder"
							style:aspect-ratio="{item.light.wide.width} / {item.light.wide.height}"
						></div>
					{:else if item.dark}
						{@render picture(item.light, item.alt, 'dark:hidden')}
						{@render picture(item.dark, item.alt, 'hidden dark:block')}
					{:else}
						{@render picture(item.light, item.alt)}
					{/if}
					<figcaption>{item.caption}</figcaption>
				</figure>
			{/each}
		</div>
	</div>

	<div class="mt-8 text-center">
		<a
			href="/integrations"
			class="inline-flex min-h-11 items-center gap-2 rounded-md px-2 text-sm font-semibold text-foreground transition-colors hover:text-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
		>
			Connect your AI
			<ArrowRight class="h-4 w-4 shrink-0" />
		</a>
	</div>
</div>

<style>
	.layout {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 1.25rem;
		max-width: 28rem;
		margin: 2.5rem auto 0;
	}
	@media (min-width: 768px) {
		.layout {
			grid-template-columns: 16rem minmax(0, 1fr);
			gap: 2rem;
			max-width: 56rem;
			align-items: start;
		}
	}

	/* Phones: a row of app chips. Wider: a list with a line on what each one does. */
	.tabs {
		display: flex;
		gap: 0.4rem;
		overflow-x: auto;
		scrollbar-width: none;
		margin: 0 -0.75rem;
		padding: 0 0.75rem 0.25rem;
	}
	@media (min-width: 768px) {
		.tabs {
			flex-direction: column;
			gap: 0.35rem;
			overflow: visible;
			margin: 0;
			padding: 0;
		}
	}

	.tab {
		position: relative;
		display: flex;
		flex: none;
		align-items: center;
		gap: 0.6rem;
		min-height: 2.75rem;
		padding: 0.45rem 0.8rem 0.45rem 0.5rem;
		overflow: hidden;
		border: 1px solid hsl(var(--border));
		border-radius: 0.6rem;
		background: hsl(var(--card));
		color: hsl(var(--muted-foreground));
		text-align: left;
		transition:
			border-color 150ms ease,
			color 150ms ease,
			background-color 150ms ease;
	}
	.tab:hover {
		color: hsl(var(--foreground));
	}
	.tab:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
	}
	.tab.on {
		border-color: hsl(var(--accent) / 0.6);
		background: hsl(var(--accent) / 0.07);
		color: hsl(var(--foreground));
	}
	@media (min-width: 768px) {
		.tab {
			align-items: flex-start;
			padding: 0.65rem 0.8rem 0.7rem 0.65rem;
		}
	}

	.bolt {
		width: 1.75rem;
		height: 1.75rem;
		flex: none;
		border-radius: 0.4rem;
		object-fit: cover;
	}

	.tab-text {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.tab-label {
		font-size: 0.9rem;
		font-weight: 600;
		white-space: nowrap;
	}
	.tab-caption {
		display: none;
	}
	@media (min-width: 768px) {
		.tab-caption {
			display: block;
			margin-top: 0.1rem;
			font-size: 0.8rem;
			line-height: 1.35;
			color: hsl(var(--muted-foreground));
		}
	}

	.tab-progress {
		position: absolute;
		left: 0;
		bottom: 0;
		height: 2px;
		width: 100%;
		background: hsl(var(--accent));
		transform-origin: left;
		animation: ask-progress var(--step-ms) linear both;
	}
	@keyframes ask-progress {
		from {
			transform: scaleX(0);
		}
	}

	.panel {
		display: grid;
		max-width: 38.75rem;
		width: 100%;
		margin: 0 auto;
	}
	figure {
		grid-area: 1 / 1;
		margin: 0;
	}
	.off {
		visibility: hidden;
	}
	.placeholder {
		width: 100%;
	}
	/* Phone shots differ a lot in height; there the panel fits the picture showing. */
	@media (max-width: 767px) {
		.off {
			display: none;
		}
	}
	.shot {
		width: 100%;
		height: auto;
		vertical-align: top;
		/* The captures carry their own 12px-radius frame: round a little past it so the page
		   behind the corners never shows. */
		border-radius: 0.8rem;
		box-shadow: var(--shadow-ink);
	}
	figcaption {
		margin-top: 0.75rem;
		font-size: 0.95rem;
		font-weight: 600;
		line-height: 1.4;
		text-align: center;
		text-wrap: balance;
	}
	@media (min-width: 768px) {
		/* The tab list already says it. */
		figcaption {
			display: none;
		}
	}
</style>
