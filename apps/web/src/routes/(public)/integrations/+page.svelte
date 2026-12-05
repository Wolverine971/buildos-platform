<!-- apps/web/src/routes/(public)/integrations/+page.svelte -->
<!-- "Connect your agents to BuildOS": the pitch (work in your own AI, BuildOS keeps everyone on
     the same page), a picture of a team doing that, then one card per connection guide. -->
<script lang="ts">
	import SEOHead from '$lib/components/SEOHead.svelte';
	import AppIcon from '$lib/components/agent-setup/connect/AppIcon.svelte';
	import TeamBrainDiagram from '$lib/components/agent-setup/connect/TeamBrainDiagram.svelte';
	import ConnectProblemForm from '$lib/components/agent-setup/connect/ConnectProblemForm.svelte';
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { ArrowRight } from '$lib/icons/lucide';
	import { clientForApp, clients } from './clients';

	/** Project and read/write context from an invite's setup link, carried into each guide. */
	let context = $state('');
	onMount(() => {
		const params = new URLSearchParams(window.location.hash.slice(1));
		const legacy = clientForApp(params.get('app'));
		params.delete('app');
		params.delete('method');
		context = params.size ? '#' + params.toString() : '';
		// Older links picked an app on this page: open that app's guide instead.
		if (legacy) void goto('/integrations/' + legacy.slug + context, { replaceState: true });
	});

	const problemApps = clients.map((client) => ({ value: client.slug, label: client.name }));
	const asks = [
		'What’s new on our launch?',
		'What should I work on today?',
		'Add a task: send the deck to Sam',
		'Summarize what changed this week'
	];
</script>

<SEOHead
	title="Connect your agents to BuildOS"
	description="Keep using ChatGPT, Claude, Claude Code, Codex, Gemini or OpenClaw. Connect them to BuildOS so every agent on your team reads from and updates the same projects."
	canonical="https://build-os.com/integrations"
/>

<div class="px-4 pb-16 pt-10 text-foreground sm:pt-14">
	<div class="mx-auto max-w-6xl">
		<header class="mx-auto max-w-3xl text-center">
			<h1 class="text-4xl font-semibold tracking-tight [text-wrap:balance] sm:text-5xl">
				Connect your agents to BuildOS
			</h1>
			<p class="mt-4 text-lg text-muted-foreground [text-wrap:pretty]">
				Keep working in the AI you already use. BuildOS holds the shared picture: projects,
				tasks, docs and what changed. Every agent on your team reads from it and writes back
				to it, so nobody has to ask "where are we?"
			</p>
		</header>

		<div class="mt-10 sm:mt-12">
			<TeamBrainDiagram />
		</div>

		<section class="mx-auto mt-10 max-w-3xl" aria-label="Things people ask">
			<p class="text-center text-sm text-muted-foreground">Once connected, ask your AI:</p>
			<ul class="mt-3 flex flex-wrap justify-center gap-2">
				{#each asks as ask (ask)}
					<li class="rounded-full border border-border bg-card px-3.5 py-1.5 text-sm">
						"{ask}"
					</li>
				{/each}
			</ul>
		</section>

		<section class="mt-14 sm:mt-16" aria-labelledby="guides-title">
			<div class="flex flex-wrap items-end justify-between gap-3">
				<div>
					<h2 id="guides-title" class="text-2xl font-semibold tracking-tight sm:text-3xl">
						Connection guides
					</h2>
					<p class="mt-1 text-muted-foreground">
						Pick your app. Each guide shows every click, with pictures, and what to do if
						something looks different.
					</p>
				</div>
				<a
					class="text-sm font-medium text-accent underline underline-offset-4"
					href="/profile?tab=people#agents">Manage connections and agent keys</a
				>
			</div>

			<ul class="guides mt-6">
				{#each clients as client (client.slug)}
					<li>
						<a class="guide" href={'/integrations/' + client.slug + context}>
							<span class="flex items-center gap-3">
								<AppIcon app={client.icon} />
								<span class="min-w-0">
									<b class="block text-base leading-tight">{client.name}</b>
									<small class="block text-[13px] text-muted-foreground"
										>{client.where}</small
									>
								</span>
							</span>
							<span class="mt-3 block text-sm text-muted-foreground">{client.detail}</span>
							<span class="mt-auto flex items-center justify-between gap-2 pt-4 text-sm">
								<span class="how">{client.how}</span>
								<span class="inline-flex items-center gap-1 font-semibold text-accent">
									Open guide <ArrowRight class="h-4 w-4" aria-hidden="true" />
								</span>
							</span>
						</a>
					</li>
				{/each}
			</ul>
		</section>

		<div class="mx-auto mt-14 max-w-3xl">
			<ConnectProblemForm apps={problemApps} />
		</div>
	</div>
</div>

<style>
	.guides {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 17rem), 1fr));
		gap: 1rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.guide {
		display: flex;
		flex-direction: column;
		height: 100%;
		padding: 1.1rem;
		border-radius: 0.75rem;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
		box-shadow: var(--shadow-ink);
		text-decoration: none;
		transition:
			border-color 0.15s,
			transform 0.15s;
	}
	.guide:hover {
		border-color: hsl(var(--accent));
		transform: translateY(-2px);
	}
	.guide:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
	}
	.how {
		padding: 0.15rem 0.55rem;
		border-radius: 999px;
		background: hsl(var(--muted));
		font-size: 0.78rem;
		color: hsl(var(--muted-foreground));
	}
	@media (prefers-reduced-motion: reduce) {
		.guide {
			transition: none;
		}
		.guide:hover {
			transform: none;
		}
	}
</style>
