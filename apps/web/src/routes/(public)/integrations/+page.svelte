<!-- apps/web/src/routes/(public)/integrations/+page.svelte -->
<script lang="ts">
	import { page } from '$app/state';
	import SEOHead from '$lib/components/SEOHead.svelte';
	import { ArrowRight, Globe, MessageSquare, Terminal, Monitor } from '$lib/icons/lucide';
	import { clients } from './clients';

	const icons = {
		chatgpt: MessageSquare,
		'claude-code': Terminal,
		'claude-web': Globe,
		'claude-code-web': Monitor,
		codex: Monitor
	};
</script>

<SEOHead
	title="Connect an agent to BuildOS"
	description="Set up ChatGPT, Codex, Claude Code, or Claude in your browser. Choose what your agent can do and verify access to your project."
	canonical="https://build-os.com/integrations"
/>

<div class="bg-muted/30 px-4 py-12 text-foreground sm:py-20">
	<section class="mx-auto max-w-4xl">
		<h1 class="text-4xl font-semibold tracking-tight sm:text-5xl">
			Connect an agent to BuildOS
		</h1>
		<p class="mt-3 max-w-2xl text-base text-muted-foreground">
			Choose where you use your agent. Each guide takes you through setup, project
			permissions, and a check you can run in the chat.
		</p>
		<div id="how-it-works" class="my-8 grid gap-3 sm:grid-cols-2">
			{#each clients as client (client.slug)}
				{@const Icon = icons[client.slug]}
				<a
					href={'/integrations/' + client.slug + page.url.hash}
					class="group flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-card p-5 shadow-ink transition-colors hover:border-accent focus-visible:outline-accent"
				>
					<Icon class="h-6 w-6 text-accent" aria-hidden="true" />
					<div>
						<h2 class="text-lg font-semibold">{client.name}</h2>
						<p class="mt-1 text-sm text-muted-foreground">{client.detail}</p>
					</div>
					<span
						class="mt-auto inline-flex items-center gap-2 text-sm font-medium text-accent"
						>Open guide <ArrowRight class="h-4 w-4" aria-hidden="true" /></span
					>
				</a>
			{/each}
		</div>
		<div class="flex flex-wrap gap-x-6 gap-y-3 border-t border-border pt-5 text-sm">
			<a class="underline underline-offset-4" href="/docs/connect-agents"
				>OpenClaw, Cursor, and other clients</a
			>
			<a class="underline underline-offset-4" href="/profile?tab=people#agents"
				>Manage connections and agent keys</a
			>
		</div>
	</section>
</div>
