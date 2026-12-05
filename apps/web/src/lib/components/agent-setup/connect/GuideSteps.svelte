<!-- apps/web/src/lib/components/agent-setup/connect/GuideSteps.svelte -->
<!-- A guide page's main path: every step with its picture, in order, plus a sticky "short version"
     for people who have done this before. Sign in or key, when the app offers both. The live
     "did it work?" step is left to the page's own check section. -->
<script lang="ts">
	import { ExternalLink } from '$lib/icons/lucide';
	import CopyField from './CopyField.svelte';
	import StepScreen from './StepScreen.svelte';
	import type { ConnectApp, ConnectMethod } from './connect-guides';

	let {
		app,
		method = $bindable('signin')
	}: { app: ConnectApp; method?: ConnectMethod } = $props();

	const flow = $derived(method === 'key' && app.key ? app.key : app.signin);
	const steps = $derived(flow.steps.filter((step) => step.draw.kind !== 'live'));
</script>

<div class="guide-steps">
	<div class="min-w-0">
		{#if app.key}
			<div class="seg" role="group" aria-label="How to connect">
				<button
					type="button"
					aria-pressed={method === 'signin'}
					onclick={() => (method = 'signin')}>Sign in (easiest)</button
				>
				<button type="button" aria-pressed={method === 'key'} onclick={() => (method = 'key')}
					>Use a key</button
				>
			</div>
			<p class="mt-2 text-sm text-muted-foreground">
				{method === 'signin'
					? 'You sign in to BuildOS once and approve what it can see.'
					: 'For servers and setups without a browser. You paste a BuildOS key instead of signing in.'}
			</p>
		{/if}

		<ol class="steps">
			{#each steps as step, i (step.id)}
				<li>
					<div class="text">
						<span class="num" aria-hidden="true">{i + 1}</span>
						<div class="min-w-0">
							<h3>{step.title}</h3>
							<p>{step.body}</p>
							{#if step.copy}
								<CopyField label={step.copy.label} value={step.copy.value} />
							{/if}
							{#if step.action}
								<a
									class="action"
									href={step.action.href}
									target="_blank"
									rel="noreferrer"
									>{step.action.label}
									<ExternalLink class="h-3.5 w-3.5" aria-hidden="true" /></a
								>
							{/if}
							{#if step.place}
								<p class="place">
									Lives at <a href={step.place.href} target="_blank" rel="noreferrer"
										>{step.place.label}</a
									>
								</p>
							{/if}
						</div>
					</div>
					<StepScreen {step} appName={app.name} />
				</li>
			{/each}
		</ol>
	</div>

	<aside class="short" aria-labelledby="short-title">
		<h3 id="short-title">Done this before?</h3>
		<p class="text-sm text-muted-foreground">The short version.</p>
		<ol>
			{#each flow.quick as line, i (i)}
				<li>{line}</li>
			{/each}
		</ol>
		{#each flow.copy as field (field.label)}
			<CopyField label={field.label} value={field.value} />
		{/each}
		{#if flow.note}
			<p class="note">{flow.note}</p>
		{/if}
		{#if flow.link}
			<a class="mt-3 inline-block text-sm font-medium text-accent underline underline-offset-4" href={flow.link.href}
				>{flow.link.label}</a
			>
		{/if}
	</aside>
</div>

<style>
	.guide-steps {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 20rem;
		gap: 2rem;
		align-items: start;
	}
	.seg {
		display: inline-flex;
		padding: 0.25rem;
		border-radius: 0.6rem;
		background: hsl(var(--muted));
	}
	.seg button {
		min-height: 2.5rem;
		padding: 0 1rem;
		border-radius: 0.45rem;
		font-size: 0.9rem;
		font-weight: 600;
		color: hsl(var(--muted-foreground));
	}
	.seg button[aria-pressed='true'] {
		background: hsl(var(--card));
		color: hsl(var(--foreground));
		box-shadow: var(--shadow-ink);
	}
	.seg button:focus-visible {
		outline: 2px solid hsl(var(--ring));
	}
	.steps {
		display: grid;
		gap: 1rem;
		margin: 1.25rem 0 0;
		padding: 0;
		list-style: none;
	}
	.steps > li {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
		gap: 1.25rem;
		align-items: start;
		padding: 1.1rem;
		border-radius: 0.75rem;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
	}
	.text {
		display: flex;
		gap: 0.75rem;
	}
	.num {
		display: grid;
		flex: none;
		place-items: center;
		width: 1.75rem;
		height: 1.75rem;
		border-radius: 50%;
		background: hsl(var(--accent));
		color: hsl(var(--accent-foreground));
		font-weight: 700;
		font-size: 0.85rem;
	}
	h3 {
		font-size: 1.05rem;
		font-weight: 600;
		line-height: 1.3;
	}
	.text p {
		margin-top: 0.35rem;
		font-size: 0.94rem;
		line-height: 1.55;
	}
	.action {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		min-height: 2.5rem;
		margin-top: 0.6rem;
		padding: 0 0.9rem;
		border-radius: 0.5rem;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--background));
		font-size: 0.875rem;
		font-weight: 600;
	}
	.action:hover {
		border-color: hsl(var(--accent));
	}
	.text p.place {
		font-size: 0.8rem;
		color: hsl(var(--muted-foreground));
	}
	.place a {
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.short {
		position: sticky;
		top: 1rem;
		padding: 1.1rem;
		border-radius: 0.75rem;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
	}
	.short h3 {
		font-size: 1rem;
	}
	.short ol {
		list-style: decimal;
		display: grid;
		gap: 0.5rem;
		margin: 0.75rem 0 0;
		padding-left: 1.2rem;
		font-size: 0.9rem;
		line-height: 1.45;
	}
	.note {
		margin-top: 0.75rem;
		padding: 0.6rem 0.75rem;
		border-radius: 0.5rem;
		background: hsl(var(--accent) / 0.1);
		font-size: 0.85rem;
		line-height: 1.45;
	}
	@media (max-width: 1000px) {
		.guide-steps {
			grid-template-columns: minmax(0, 1fr);
		}
		.short {
			position: static;
			order: -1;
		}
	}
	@media (max-width: 680px) {
		.steps > li {
			grid-template-columns: minmax(0, 1fr);
		}
	}
</style>
