<!-- apps/web/src/routes/billing/activate/+page.svelte -->
<script lang="ts">
	import { APP_HOME_PATH, appHomeHref } from '$lib/config/app-home';
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';
	import { AlertCircle, LoaderCircle, Lock } from '$lib/icons/lucide';
	import type { PageData } from './$types';
	import { requireApiData } from '$lib/utils/api-client-helpers';
	import Button from '$lib/components/ui/Button.svelte';
	import SEOHead from '$lib/components/SEOHead.svelte';

	let { data }: { data: PageData } = $props();

	let isCheckoutLoading = $state(false);
	let isPolling = $state(false);
	let error = $state('');
	const returning = $derived(data.paymentState === 'success');
	const canSubscribe = $derived(!returning && data.checkoutAction === 'subscribe');

	const POLL_INTERVAL_MS = 2000;
	const POLL_TIMEOUT_MS = 30000;

	async function handleActivatePro() {
		if (isCheckoutLoading || !canSubscribe) return;
		isCheckoutLoading = true;
		error = '';

		try {
			const response = await fetch('/api/stripe/checkout', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					successPath: '/billing/activate?payment=success',
					cancelPath: '/billing/activate?payment=cancelled',
					source: 'consumption_activation'
				})
			});

			const result = await requireApiData<{ url?: string }>(
				response,
				'Failed to create checkout session'
			);

			if (result.url) {
				window.location.href = result.url;
				return;
			}

			error = 'Unable to start checkout. Please try again.';
			isCheckoutLoading = false;
		} catch (checkoutError) {
			error =
				checkoutError instanceof Error ? checkoutError.message : 'Failed to start checkout';
			isCheckoutLoading = false;
		}
	}

	onMount(() => {
		if (!returning) return;

		isPolling = true;
		const controller = new AbortController();
		const { signal } = controller;
		let timer: ReturnType<typeof setTimeout>;
		// Bound the wait even when a single request hangs.
		const deadline = setTimeout(() => {
			controller.abort();
			clearTimeout(timer);
			isPolling = false;
		}, POLL_TIMEOUT_MS);

		const attemptPoll = async () => {
			try {
				const response = await fetch('/api/billing/context', { signal });
				const context = await requireApiData<PageData['billingContext']>(
					response,
					'Failed to load billing context'
				);
				if (signal.aborted) return;
				if (
					context.subscription?.hasActiveSubscription &&
					context.consumptionGate?.is_frozen === false
				) {
					await goto(appHomeHref('billing=activated'), { replaceState: true });
					clearTimeout(deadline);
					return;
				}
			} catch (pollError) {
				if (signal.aborted) return;
				console.error('Billing activation poll failed:', pollError);
			}
			timer = setTimeout(attemptPoll, POLL_INTERVAL_MS);
		};

		void attemptPoll();
		return () => {
			controller.abort();
			clearTimeout(deadline);
			clearTimeout(timer);
		};
	});
</script>

<SEOHead
	title="Activate Billing - BuildOS"
	description="Activate billing to restore editing and AI generation."
	canonical="https://build-os.com/billing/activate"
	noindex
/>

<div class="min-h-[70vh] flex items-center justify-center px-4 py-10">
	<section
		class="w-full max-w-2xl rounded-lg border border-border bg-card p-6 sm:p-8 shadow-ink tx tx-frame tx-weak"
		aria-labelledby="billing-activation-heading"
	>
		<div class="flex items-center gap-3 mb-4">
			<div class="rounded-full bg-warning/15 p-2 border border-warning/30">
				<Lock class="h-5 w-5 text-warning-foreground" />
			</div>
			<h1 id="billing-activation-heading" class="text-2xl font-semibold text-foreground">
				{canSubscribe ? 'Activate BuildOS Pro' : 'BuildOS billing'}
			</h1>
		</div>

		{#if canSubscribe}
			<div class="rounded-md border border-border bg-muted/40 px-4 py-3 mb-6">
				<p class="text-sm text-muted-foreground">
					<span class="font-semibold text-foreground">$20/month</span> for project editing
					and AI generation.
				</p>
				{#if data.autoUpgradeNotice}
					<p class="mt-2 text-sm text-foreground">{data.autoUpgradeNotice}</p>
				{/if}
			</div>
		{/if}

		{#if returning}
			<p role="status" class="mb-4 flex items-center gap-2 text-sm text-foreground">
				{#if isPolling}
					<LoaderCircle class="h-4 w-4 animate-spin text-accent" aria-hidden="true" />
					Checking your subscription…
				{:else}
					Activation is still pending. Check Billing settings again in a moment.
				{/if}
			</p>
		{:else if data.checkoutAction === 'unavailable'}
			<p role="alert" class="mb-4 text-sm text-destructive">
				Could not verify your subscription. Please reload to try again.
			</p>
		{:else if data.checkoutAction === 'manage'}
			<p class="mb-4 text-sm text-muted-foreground">
				Review your existing subscription and payment method in Billing settings.
			</p>
		{:else if data.paymentState === 'cancelled'}
			<p role="status" class="mb-4 text-sm text-foreground">Checkout was cancelled.</p>
		{/if}

		{#if error}
			<div
				role="alert"
				class="mb-4 rounded-md border border-destructive/30 bg-destructive/10 px-4 py-3"
			>
				<div class="flex items-start gap-2">
					<AlertCircle class="h-4 w-4 mt-0.5 text-destructive" />
					<p class="text-sm text-destructive">{error}</p>
				</div>
			</div>
		{/if}

		<div class="flex flex-col gap-3 sm:flex-row">
			{#if canSubscribe}
				<Button
					onclick={handleActivatePro}
					disabled={isCheckoutLoading || isPolling}
					loading={isCheckoutLoading}
					variant="primary"
					size="lg"
				>
					Activate Pro
				</Button>
			{:else if data.checkoutAction === 'manage' || returning}
				<a
					href="/profile?tab=billing"
					class="inline-flex items-center justify-center rounded-md border border-accent bg-accent px-4 py-2.5 font-semibold text-accent-foreground shadow-ink hover:opacity-95"
				>
					Billing settings
				</a>
			{/if}

			<a
				href={APP_HOME_PATH}
				class="inline-flex items-center justify-center rounded-md border border-border bg-card px-4 py-2.5 font-semibold text-foreground shadow-ink hover:bg-muted"
			>
				{data.billingContext.isReadOnly ? 'View workspace (read-only)' : 'Open workspace'}
			</a>
		</div>
	</section>
</div>
