<!-- apps/web/src/lib/components/agent-setup/connect/ConnectProblemForm.svelte -->
<!-- "File a problem" at the bottom of every connection guide. It rides the existing feedback
     endpoint (stored, rate limited, emailed to the founder) as a bug report that names the app,
     the step, and the page, so a broken or outdated guide gets fixed. -->
<script lang="ts">
	import { untrack } from 'svelte';
	import { AlertCircle, CircleCheck, LifeBuoy } from '$lib/icons/lucide';
	import Button from '$lib/components/ui/Button.svelte';
	import { connectProblemReport, PROBLEM_STEPS } from './connect-problem';

	let {
		apps,
		app = '',
		open: startOpen = false
	}: {
		/** Choices for "Which app?" */
		apps: { value: string; label: string }[];
		/** Preselected app (a guide page passes its own). */
		app?: string;
		open?: boolean;
	} = $props();

	// Starting values only: the guide page doesn't change them after it loads.
	let open = $state(untrack(() => startOpen));
	let chosenApp = $state(untrack(() => app));
	let step = $state('');
	let details = $state('');
	let email = $state('');
	let honeypot = $state('');
	let sending = $state(false);
	let error = $state<string | null>(null);
	let sent = $state(false);

	const tooShort = $derived(details.trim().length < 10);

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (sending) return;
		if (tooShort) {
			error = 'Tell us a little more: at least a sentence about what happened.';
			return;
		}
		sending = true;
		error = null;
		try {
			const response = await fetch('/api/feedback', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					category: 'bug',
					feedback_text: connectProblemReport({
						app: apps.find((option) => option.value === chosenApp)?.label ?? 'Not sure',
						step: PROBLEM_STEPS.find((option) => option.value === step)?.label ?? 'Not sure',
						details,
						page: window.location.pathname,
						browser: navigator.userAgent
					}),
					user_email: email.trim() || undefined,
					honeypot
				})
			});
			const result = await response.json().catch(() => null);
			if (!response.ok) {
				error =
					typeof result?.error === 'string'
						? result.error
						: 'That didn’t send. Try again in a minute.';
				return;
			}
			sent = true;
		} catch {
			error = 'That didn’t send. Check your connection and try again.';
		} finally {
			sending = false;
		}
	}
</script>

<section class="problem" aria-labelledby="problem-title">
	{#if sent}
		<div class="flex items-start gap-3" role="status">
			<CircleCheck class="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
			<div>
				<h2 id="problem-title" class="text-lg font-semibold">Got it, thank you</h2>
				<p class="mt-1 text-sm text-muted-foreground">
					Every report is read and used to fix the guides.
					{email.trim() ? 'You’ll hear back at ' + email.trim() + '.' : ''}
				</p>
			</div>
		</div>
	{:else}
		<div class="flex flex-wrap items-start justify-between gap-4">
			<div class="flex min-w-0 items-start gap-3">
				<LifeBuoy class="mt-1 h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
				<div class="min-w-0">
					<h2 id="problem-title" class="text-lg font-semibold">
						Problem connecting your agent?
					</h2>
					<p class="mt-1 text-sm text-muted-foreground">
						Tell us what happened. If a step looked different or didn’t work, the guide
						gets fixed.
					</p>
				</div>
			</div>
			{#if !open}
				<Button variant="outline" onclick={() => (open = true)}>File a problem</Button>
			{/if}
		</div>

		{#if open}
			<form class="mt-5 grid gap-4" onsubmit={submit} novalidate>
				<div class="grid gap-4 sm:grid-cols-2">
					<label class="field">
						<span>Which app?</span>
						<select id="problem-app" bind:value={chosenApp}>
							<option value="">Not sure</option>
							{#each apps as option (option.value)}
								<option value={option.value}>{option.label}</option>
							{/each}
						</select>
					</label>
					<label class="field">
						<span>Where did it go wrong?</span>
						<select id="problem-step" bind:value={step}>
							<option value="">Not sure</option>
							{#each PROBLEM_STEPS as option (option.value)}
								<option value={option.value}>{option.label}</option>
							{/each}
						</select>
					</label>
				</div>
				<label class="field">
					<span>What happened?</span>
					<textarea
						id="problem-details"
						rows="4"
						maxlength="3500"
						bind:value={details}
						placeholder="What you clicked, what you expected, and what you saw instead. Paste any error message."
					></textarea>
				</label>
				<label class="field">
					<span>Your email <small>(optional, so we can reply)</small></span>
					<input
						id="problem-email"
						type="email"
						autocomplete="email"
						bind:value={email}
						placeholder="you@example.com"
					/>
				</label>
				<!-- Bots fill every field; people never see this one. -->
				<input
					class="hp"
					tabindex="-1"
					autocomplete="off"
					aria-hidden="true"
					bind:value={honeypot}
				/>
				{#if error}
					<p class="flex items-start gap-2 text-sm text-destructive" role="alert">
						<AlertCircle class="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
						{error}
					</p>
				{/if}
				<div class="flex flex-wrap items-center gap-3">
					<Button type="submit" variant="primary" loading={sending}>Send report</Button>
					<button type="button" class="cancel" onclick={() => (open = false)}>Cancel</button>
				</div>
			</form>
		{/if}
	{/if}
</section>

<style>
	.problem {
		padding: 1.25rem;
		border-radius: 0.75rem;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
	}
	.field {
		display: grid;
		gap: 0.35rem;
		font-size: 0.875rem;
		font-weight: 500;
	}
	.field small {
		font-weight: 400;
		color: hsl(var(--muted-foreground));
	}
	.field select,
	.field input,
	.field textarea {
		width: 100%;
		min-height: 2.75rem;
		padding: 0.55rem 0.75rem;
		border-radius: 0.5rem;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--background));
		color: hsl(var(--foreground));
		font: inherit;
		font-size: 1rem;
		font-weight: 400;
	}
	.field :focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 1px;
	}
	.hp {
		position: absolute;
		left: -9999px;
		width: 1px;
		height: 1px;
	}
	.cancel {
		min-height: 2.75rem;
		padding: 0 0.75rem;
		border-radius: 0.5rem;
		color: hsl(var(--muted-foreground));
	}
	.cancel:hover {
		color: hsl(var(--foreground));
	}
</style>
