<!-- apps/web/src/lib/components/landing/HomeAskAnywhere.svelte -->
<!-- Homepage "ask what's going on" block, told with two screenshots of the same question:
     Claude Code in a terminal asking BuildOS what is going on in a shared project, and the
     BuildOS chat answering who changed what.
     The images are captured from the harness pages under /design-system/home-shots:
     the BuildOS one is the real chat UI with sample messages, the terminal one is an HTML
     recreation of Claude Code. -->
<script lang="ts">
	import { ArrowRight } from '$lib/icons/lucide';

	type Shot = {
		/** Captured from a 620px-wide frame at 2x. */
		wide: { src: string; width: number; height: number };
		/** Captured at phone width (400px) at 2x, so the text stays readable on phones. */
		phone: { src: string; width: number; height: number };
	};

	const TERMINAL: Shot = {
		wide: { src: '/home/claude-code-terminal.webp', width: 1240, height: 1496 },
		phone: { src: '/home/claude-code-terminal-phone.webp', width: 800, height: 1974 }
	};
	const CHAT_LIGHT: Shot = {
		wide: { src: '/home/buildos-chat-light.webp', width: 1240, height: 1400 },
		phone: { src: '/home/buildos-chat-phone-light.webp', width: 800, height: 1480 }
	};
	const CHAT_DARK: Shot = {
		wide: { src: '/home/buildos-chat-dark.webp', width: 1240, height: 1400 },
		phone: { src: '/home/buildos-chat-phone-dark.webp', width: 800, height: 1480 }
	};

	const TERMINAL_ALT =
		"Claude Code in a terminal. You type: what's going on in [your project]? It checks BuildOS and answers that Maya took the venue, your Claude Code drafted the launch email, and Jordan's Codex shipped the pricing page. Then you ask it to add a task to book the launch photographer, due next Friday, and it creates the task in [your project] for Maya and Jordan to see.";
	const CHAT_ALT =
		"The BuildOS chat inside a project. You ask: what's new on [your project]? BuildOS checks the project and lists who changed what: Maya took the venue, your Claude Code drafted the launch email, and Jordan's Codex shipped the pricing page and marked it done.";
</script>

{#snippet screenshot(shot: Shot, alt: string, className = '')}
	<picture class={className}>
		<source
			media="(max-width: 640px)"
			srcset={shot.phone.src}
			width={shot.phone.width}
			height={shot.phone.height}
		/>
		<img
			class="shot"
			src={shot.wide.src}
			width={shot.wide.width}
			height={shot.wide.height}
			loading="lazy"
			decoding="async"
			{alt}
		/>
	</picture>
{/snippet}

<div>
	<div class="mx-auto max-w-2xl text-center">
		<h2 class="text-2xl font-semibold tracking-tight [text-wrap:balance] sm:text-3xl">
			Ask what's going on, from wherever you work.
		</h2>
		<p class="mt-2 text-sm text-muted-foreground [text-wrap:pretty] sm:text-base">
			Your AI checks BuildOS for you and can update it too. Or ask inside BuildOS and see
			who changed what.
		</p>
	</div>

	<div class="shots">
		<figure>
			{@render screenshot(TERMINAL, TERMINAL_ALT)}
			<figcaption>Ask from Claude Code. It checks BuildOS for you.</figcaption>
		</figure>
		<figure>
			<!-- The chat follows the site theme: one picture shows in light mode, the other in dark. -->
			{@render screenshot(CHAT_LIGHT, CHAT_ALT, 'dark:hidden')}
			{@render screenshot(CHAT_DARK, CHAT_ALT, 'hidden dark:block')}
			<figcaption>Or ask inside BuildOS. See who changed what.</figcaption>
		</figure>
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
	.shots {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 1.75rem;
		max-width: 26rem;
		margin: 2.5rem auto 0;
	}
	@media (min-width: 768px) {
		.shots {
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: 2rem;
			max-width: none;
		}
	}
	figure {
		margin: 0;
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
</style>
