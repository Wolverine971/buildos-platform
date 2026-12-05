<!-- apps/web/src/lib/components/agent-setup/connect/ConnectHub.svelte -->
<!-- "Connect your AI to BuildOS": pick an app, pick sign-in or key, then either the short
     version (for people who have done this before) or the click-by-click walkthrough.
     The address hash can preselect: #app=codex&method=key. Other hash values (project, intent)
     ride along to the detailed guides. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { replaceState } from '$app/navigation';
	import { ArrowRight, ExternalLink } from '$lib/icons/lucide';
	import AppIcon from './AppIcon.svelte';
	import ConnectWalkthrough from './ConnectWalkthrough.svelte';
	import CopyField from './CopyField.svelte';
	import StepScreen from './StepScreen.svelte';
	import {
		CONNECT_APPS,
		PEOPLE_AND_AGENTS_URL,
		checkedLabel,
		connectApp,
		type ConnectApp,
		type ConnectAppId,
		type ConnectMethod
	} from './connect-guides';
	import screens from './connect-screens.json';

	const shotChecked = (key: string) =>
		(screens as Record<string, { capturedAt: string }>)[key]?.capturedAt ?? null;
	const FALLBACK_APP = CONNECT_APPS[0] as ConnectApp;

	// Bindable so a host (the setup start screen) can follow the chosen app and method.
	let {
		appId = $bindable('chatgpt'),
		method = $bindable('signin')
	}: { appId?: ConnectAppId; method?: ConnectMethod } = $props();
	let walkthroughOpen = $state(false);
	let walkthroughStart = $state(0);
	let context = $state('');

	const app = $derived(connectApp(appId) ?? FALLBACK_APP);
	const flow = $derived(method === 'key' ? app.key : app.signin);
	const helpHref = $derived(app.guide ? app.guide.href + context : undefined);
	/** The oldest screenshot in this walkthrough, so "checked" never overstates freshness. */
	const checkedOn = $derived.by(() => {
		const dates = (flow?.steps ?? [])
			.map((step) => (step.shot ? shotChecked(step.shot) : null))
			.filter((date): date is string => Boolean(date))
			.sort();
		return dates[0] ? checkedLabel(dates[0]) : null;
	});

	onMount(() => {
		const params = new URLSearchParams(window.location.hash.slice(1));
		const fromHash = connectApp(params.get('app'));
		if (fromHash) appId = fromHash.id;
		if (params.get('method') === 'key') method = 'key';
		params.delete('app');
		params.delete('method');
		const rest = params.toString();
		context = rest ? '#' + rest : '';
	});

	function remember() {
		const params = new URLSearchParams(context.slice(1));
		params.set('app', appId);
		if (method === 'key') params.set('method', 'key');
		const url = new URL(window.location.href);
		url.hash = params.toString();
		try {
			replaceState(url, {});
		} catch {
			// Router not ready yet (very first click on a slow load): the choice still shows.
		}
	}

	function pick(id: ConnectAppId, nextMethod: ConnectMethod = method) {
		appId = id;
		method = nextMethod;
		remember();
	}

	function walk(start = 0) {
		walkthroughStart = start;
		walkthroughOpen = true;
	}
</script>

<div class="apps" role="group" aria-label="Choose your AI app">
	{#each CONNECT_APPS as option (option.id)}
		<button
			type="button"
			class="app"
			aria-pressed={option.id === appId}
			onclick={() => pick(option.id)}
		>
			<AppIcon app={option.id} />
			<span class="min-w-0">
				<b class="block text-[15px] leading-tight">{option.name}</b>
				<small class="where mt-0.5 block text-[13px] leading-snug text-muted-foreground"
					>{option.where}</small
				>
			</span>
		</button>
	{/each}
</div>

<section class="panel" aria-label={'Connect ' + app.name}>
	<header
		class="flex flex-wrap items-center justify-between gap-4 border-b border-border px-5 py-4"
	>
		<div class="flex min-w-0 items-center gap-3">
			<AppIcon app={app.id} />
			<div class="min-w-0">
				<h2 class="text-xl font-semibold leading-tight">Connect {app.name}</h2>
				<p class="text-sm text-muted-foreground">
					{method === 'signin'
						? 'Sign in with your BuildOS account. Easiest.'
						: 'Paste a BuildOS key into the app. For servers and setups without a browser.'}
				</p>
			</div>
		</div>
		<div class="seg" role="group" aria-label="How to connect">
			<button
				type="button"
				aria-pressed={method === 'signin'}
				onclick={() => pick(appId, 'signin')}>Sign in (easiest)</button
			>
			<button type="button" aria-pressed={method === 'key'} onclick={() => pick(appId, 'key')}
				>Use a key</button
			>
		</div>
	</header>

	{#if !flow}
		<div class="grid max-w-2xl gap-3 px-5 py-6">
			<h3 class="text-base font-semibold">{app.name} doesn't take keys</h3>
			<p class="text-sm text-muted-foreground">
				{app.noKey} Use "Sign in" above. Keys are for apps that run on your computer or a server:
			</p>
			<div class="flex flex-wrap gap-2">
				{#each CONNECT_APPS.filter((option) => option.key) as option (option.id)}
					<button
						type="button"
						class="min-h-10 rounded-full border border-border bg-background px-4 text-sm font-semibold hover:border-accent"
						onclick={() => pick(option.id, 'key')}>{option.name}</button
					>
				{/each}
			</div>
		</div>
	{:else}
		<div class="body">
			<div class="min-w-0 p-5">
				<h3 class="text-base font-semibold">New to this? We'll show you.</h3>
				<p class="mb-3 text-sm text-muted-foreground">
					{flow.steps.length - 1} short steps with a picture of exactly where to click. About
					2 minutes.{#if checkedOn}{' '}Screenshots checked {checkedOn}.{/if}
				</p>
				<button
					type="button"
					class="preview"
					aria-label="Start the walkthrough"
					onclick={() => walk(0)}
				>
					<span class="preview-inner"
						>{#if flow.steps[0]}<StepScreen
								step={flow.steps[0]}
								appName={app.name}
								compact
							/>{/if}</span
					>
				</button>
				<button
					type="button"
					class="mt-3 flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-accent px-5 text-[17px] font-bold text-accent-foreground hover:brightness-110"
					onclick={() => walk(0)}
				>
					Show me where to click <ArrowRight class="h-5 w-5" aria-hidden="true" />
				</button>
				<ol class="mt-4">
					{#each flow.steps.slice(0, -1) as step, i (step.id)}
						<li class="border-t border-border">
							<button
								type="button"
								class="flex min-h-11 w-full items-center gap-3 py-1.5 text-left text-[15px] hover:text-accent"
								onclick={() => walk(i)}
							>
								<span class="num">{i + 1}</span>{step.title}
							</button>
						</li>
					{/each}
				</ol>
			</div>

			<div class="pro min-w-0 p-5">
				<h3 class="text-base font-semibold">Done this before?</h3>
				<p class="mb-2 text-sm text-muted-foreground">The short version.</p>
				<ol>
					{#each flow.quick as line, i (i)}
						<li class="flex items-start gap-2.5 py-1.5 text-[15px] leading-snug">
							<span class="num bg-background">{i + 1}</span><span>{line}</span>
						</li>
					{/each}
				</ol>
				{#each flow.copy as item (item.label)}
					<CopyField label={item.label} value={item.value} />
				{/each}
				<div class="flex flex-wrap gap-2">
					{#if flow.link}
						<a class="ext" href={flow.link.href} target="_blank" rel="noreferrer"
							>{flow.link.label}
							<ExternalLink class="h-4 w-4" aria-hidden="true" /></a
						>
					{/if}
					{#if method === 'key'}
						<a class="ext" href={PEOPLE_AND_AGENTS_URL}
							>Generate a key <ArrowRight class="h-4 w-4" aria-hidden="true" /></a
						>
					{/if}
				</div>
				{#if flow.note}
					<p class="mt-4 rounded-lg bg-accent/10 px-3 py-2.5 text-sm leading-snug">
						{flow.note}
					</p>
				{/if}
				{#if helpHref && app.guide}
					<p class="mt-4 text-sm text-muted-foreground">
						Checking one shared project, or stuck?
						<a
							class="font-medium text-accent underline underline-offset-4"
							href={helpHref}>Detailed {app.guide.label} guide and fixes</a
						>
					</p>
				{/if}
			</div>
		</div>
	{/if}
</section>

{#if flow}
	{#key app.id + method}
		<ConnectWalkthrough
			bind:isOpen={walkthroughOpen}
			{app}
			{method}
			steps={flow.steps}
			start={walkthroughStart}
			{helpHref}
		/>
	{/key}
{/if}

<style>
	.apps {
		display: grid;
		grid-template-columns: repeat(6, minmax(0, 1fr));
		gap: 0.625rem;
		margin: 1.75rem 0 1rem;
	}
	.app {
		display: flex;
		min-width: 0;
		flex-direction: column;
		align-items: flex-start;
		gap: 0.625rem;
		padding: 0.875rem;
		border: 1.5px solid hsl(var(--border));
		border-radius: 0.875rem;
		background: hsl(var(--card));
		text-align: left;
		transition:
			border-color 0.15s,
			transform 0.15s;
	}
	.app:hover {
		border-color: hsl(var(--muted-foreground));
		transform: translateY(-1px);
	}
	.app[aria-pressed='true'] {
		border-color: hsl(var(--accent));
		box-shadow: 0 0 0 3px hsl(var(--accent) / 0.18);
	}
	.app:focus-visible,
	.seg button:focus-visible,
	.preview:focus-visible {
		outline: 2px solid hsl(var(--accent));
		outline-offset: 2px;
	}
	.panel {
		overflow: hidden;
		border: 1.5px solid hsl(var(--border));
		border-radius: 1.125rem;
		background: hsl(var(--card));
	}
	.seg {
		display: inline-flex;
		gap: 0.25rem;
		padding: 0.25rem;
		border-radius: 0.75rem;
		background: hsl(var(--muted));
	}
	.seg button {
		min-height: 2.5rem;
		padding: 0 0.875rem;
		border-radius: 0.55rem;
		color: hsl(var(--muted-foreground));
		font-size: 0.875rem;
		font-weight: 600;
	}
	.seg button[aria-pressed='true'] {
		background: hsl(var(--background));
		color: hsl(var(--foreground));
		box-shadow: 0 1px 3px rgb(0 0 0 / 0.14);
	}
	.body {
		display: grid;
		grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
	}
	.pro {
		border-left: 1.5px solid hsl(var(--border));
		background: hsl(var(--muted) / 0.6);
	}
	.preview {
		position: relative;
		display: block;
		width: 100%;
		height: 15rem;
		overflow: hidden;
		padding: 1rem 1rem 0;
		border-radius: 0.875rem;
		background: linear-gradient(160deg, hsl(var(--accent) / 0.22), hsl(var(--muted)));
		text-align: left;
	}
	.preview-inner {
		display: block;
		transform: scale(0.82);
		transform-origin: top center;
		pointer-events: none;
	}
	.preview::after {
		position: absolute;
		inset: auto 0 0;
		height: 3.5rem;
		background: linear-gradient(transparent, hsl(var(--muted) / 0.92));
		content: '';
	}
	.num {
		display: grid;
		flex: none;
		place-items: center;
		width: 1.5rem;
		height: 1.5rem;
		border-radius: 50%;
		background: hsl(var(--muted));
		font-size: 0.75rem;
		font-weight: 700;
	}
	.ext {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		min-height: 2.75rem;
		margin-top: 0.75rem;
		padding: 0 1rem;
		border: 1.5px solid hsl(var(--foreground));
		border-radius: 0.625rem;
		font-weight: 600;
	}
	.ext:hover {
		background: hsl(var(--foreground));
		color: hsl(var(--background));
	}
	@media (prefers-reduced-motion: reduce) {
		.app {
			transition: none;
		}
	}
	@media (max-width: 900px) {
		.apps {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
	@media (max-width: 760px) {
		.body {
			grid-template-columns: minmax(0, 1fr);
		}
		.pro {
			border-top: 1.5px solid hsl(var(--border));
			border-left: 0;
		}
	}
	@media (max-width: 640px) {
		.seg {
			width: 100%;
		}
		.seg button {
			flex: 1;
		}
	}
	@media (max-width: 460px) {
		.apps {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.app {
			flex-direction: row;
			align-items: center;
		}
		.where {
			display: none;
		}
		.preview {
			height: 12.5rem;
		}
		.preview-inner {
			transform: scale(0.72);
		}
	}
</style>
