<!-- apps/web/src/routes/pricing/+page.svelte -->
<script lang="ts">
	import { AlertCircle, Brain, Check } from '$lib/icons/lucide';
	import { APP_HOME_PATH } from '$lib/config/app-home';
	import { BRAND_TAGLINE } from '$lib/constants/brand';
	import type { PageData } from './$types';
	import Button from '$lib/components/ui/Button.svelte';
	import SEOHead from '$lib/components/SEOHead.svelte';
	import {
		DEFAULT_APP_ICON_URL,
		DEFAULT_ORGANIZATION_ID,
		DEFAULT_SOCIAL_IMAGE_OBJECT,
		SITE_NAME,
		SITE_URL
	} from '$lib/constants/seo';
	import { requireApiData } from '$lib/utils/api-client-helpers';

	let { data }: { data: PageData } = $props();

	let isLoading = $state(false);
	let error = $state('');
	let billingIsLive = $derived(Boolean(data.stripeEnabled));
	let pricingDescription = $derived(
		billingIsLive
			? 'Try BuildOS Pro free for 14 days, then subscribe for $20 a month. Keep your project notes, tasks, and plans together.'
			: 'BuildOS is free to use while billing is inactive. The planned Pro price is $20 a month.'
	);

	const coreFeatures = [
		'Persistent project context',
		'Unlimited projects',
		'Structured tasks and plans',
		'Daily project-aware briefs',
		'Goal-task alignment tracking'
	] as const;

	const includedFeatures = [
		'Calendar integrations',
		'Data export',
		'Priority email support'
	] as const;

	async function handleSubscribe() {
		if (isLoading || !data.user || !billingIsLive || data.checkoutAction !== 'subscribe')
			return;

		isLoading = true;
		error = '';

		try {
			const response = await fetch('/api/stripe/checkout', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({})
			});

			const result = await requireApiData<{ url?: string }>(
				response,
				'Failed to create checkout session'
			);

			if (!result.url) throw new Error('Could not open checkout. Please try again.');
			window.location.assign(result.url);
		} catch (err) {
			// Subscription error
			error = err instanceof Error ? err.message : 'Failed to start subscription';
			isLoading = false;
		}
	}
</script>

<SEOHead
	title="BuildOS Pro pricing"
	description={pricingDescription}
	canonical="https://build-os.com/pricing"
	keywords="BuildOS pricing, project workspace, project memory, structured work, project organization"
	jsonLd={{
		'@context': 'https://schema.org',
		'@type': 'Product',
		name: 'BuildOS Pro',
		description: pricingDescription,
		url: `${SITE_URL}/pricing`,
		image: DEFAULT_SOCIAL_IMAGE_OBJECT,
		brand: {
			'@type': 'Organization',
			'@id': DEFAULT_ORGANIZATION_ID,
			name: SITE_NAME,
			url: SITE_URL
		},
		...(billingIsLive
			? {
					offers: {
						'@type': 'Offer',
						price: '20.00',
						priceCurrency: 'USD',
						url: `${SITE_URL}/pricing`,
						availability: 'https://schema.org/InStock'
					}
				}
			: {})
	}}
/>

<div class="min-h-screen bg-background">
	<!-- Hero Section -->
	<section
		class="border-b border-border bg-muted py-12 sm:py-16"
		aria-labelledby="pricing-heading"
	>
		<div class="mx-auto max-w-7xl px-2 sm:px-4 lg:px-6">
			<div class="mx-auto mb-10 max-w-3xl text-center sm:mb-12">
				<div class="mb-5 flex justify-center">
					<div
						class="flex h-14 w-14 items-center justify-center rounded-lg border border-border bg-card shadow-ink"
					>
						<img
							src={DEFAULT_APP_ICON_URL}
							alt=""
							class="h-10 w-10"
							width="40"
							height="40"
							decoding="async"
						/>
					</div>
				</div>
				<h1
					id="pricing-heading"
					class="mb-4 text-3xl font-bold tracking-tight text-foreground sm:text-4xl"
				>
					Simple, transparent pricing
				</h1>
				<p
					class="mx-auto max-w-2xl text-base leading-relaxed text-muted-foreground sm:text-lg"
				>
					{#if !billingIsLive}
						BuildOS is free to use while billing is inactive.
					{:else if data.checkoutAction === 'manage'}
						Manage your plan and billing details in Settings.
					{:else if data.user}
						Review the plan and monthly price before you subscribe.
					{:else}
						Start with a 14-day free trial. No credit card required.
					{/if}
				</p>

				{#if error}
					<div class="max-w-md mx-auto mb-8" role="alert" aria-live="polite">
						<div class="bg-destructive/10 border border-destructive/30 rounded-lg p-4">
							<div class="flex min-w-0 items-center gap-2">
								<AlertCircle
									class="h-5 w-5 shrink-0 text-destructive"
									aria-hidden="true"
								/>
								<p class="min-w-0 break-words text-destructive">{error}</p>
							</div>
						</div>
					</div>
				{/if}
			</div>

			<!-- Pricing Card -->
			<div class="mx-auto max-w-md" role="region" aria-label="Pricing plan">
				<!-- BuildOS Pro -->
				<article
					class="rounded-xl border border-border bg-card shadow-ink p-6 sm:p-8 relative tx tx-frame tx-weak wt-card"
					aria-labelledby="pro-plan-heading"
				>
					{#if !billingIsLive}
						<div class="absolute -top-3 left-1/2 -translate-x-1/2">
							<span
								class="whitespace-nowrap rounded-full border border-info/30 bg-card px-3 py-1 text-sm font-semibold text-info shadow-ink"
							>
								Billing not live yet
							</span>
						</div>
					{:else if data.checkoutAction === 'subscribe' && data.trialStatus?.is_in_trial}
						<!-- Trial Badge -->
						<div class="absolute -top-3 left-1/2 -translate-x-1/2 whitespace-nowrap">
							<span
								class="bg-accent text-accent-foreground px-3 py-1 rounded-full text-sm font-semibold shadow-ink"
							>
								{#if data.trialStatus.days_until_trial_end < 1}
									Less than a day left in trial
								{:else}
									{data.trialStatus.days_until_trial_end}
									{data.trialStatus.days_until_trial_end === 1 ? 'day' : 'days'} left
									in trial
								{/if}
							</span>
						</div>
					{/if}

					<div class="mb-7 text-center">
						<h2 id="pro-plan-heading" class="text-2xl font-bold text-foreground mb-2">
							BuildOS Pro
						</h2>
						<p class="mb-5 text-muted-foreground">
							{BRAND_TAGLINE}
						</p>
						<div class="text-4xl font-bold text-foreground mb-2">
							$20
							<span class="text-lg font-normal text-muted-foreground">/month</span>
						</div>
						<p class="text-sm text-muted-foreground">
							{#if !billingIsLive}
								Planned price • no billing or automatic charges today
							{:else if data.user}
								Billed monthly
							{:else}
								Billed monthly • 14-day free trial
							{/if}
						</p>
					</div>

					<ul class="mb-6 space-y-3" role="list" aria-label="Core plan features">
						{#each coreFeatures as feature (feature)}
							<li class="flex min-w-0 items-center gap-3">
								<Check class="h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
								<span class="min-w-0 text-foreground">{feature}</span>
							</li>
						{/each}
					</ul>

					<div class="mb-7 border-t border-border pt-5">
						<p class="micro-label mb-3">Also included</p>
						<p class="text-sm leading-relaxed text-muted-foreground">
							{includedFeatures.join(' · ')}
						</p>
					</div>

					{#if data.autoUpgradeNotice}
						<p class="mb-4 text-sm text-foreground">{data.autoUpgradeNotice}</p>
					{/if}
					{#if !data.user || !billingIsLive || data.checkoutAction === 'manage'}
						<a
							href={!data.user
								? '/auth/register'
								: billingIsLive
									? '/profile?tab=billing'
									: APP_HOME_PATH}
							class="pressable flex min-h-12 w-full items-center justify-center rounded-lg bg-accent px-4 py-3 text-center font-medium text-accent-foreground shadow-ink transition-colors hover:bg-accent/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
						>
							{#if !data.user}
								{billingIsLive ? 'Start 14-day free trial' : 'Create free account'}
							{:else}
								{billingIsLive ? 'Manage subscription' : 'Open workspace'}
							{/if}
						</a>
					{:else if data.checkoutAction !== 'subscribe'}
						<p role="alert" class="text-sm text-destructive">
							Could not verify your subscription. Please reload to try again.
						</p>
					{:else}
						<Button
							onclick={handleSubscribe}
							disabled={isLoading}
							loading={isLoading}
							variant="primary"
							size="lg"
							fullWidth
						>
							{isLoading ? 'Opening checkout…' : 'Subscribe to Pro'}
						</Button>
					{/if}
				</article>
			</div>
		</div>
	</section>

	<!-- FAQ -->
	<section class="border-b border-border bg-card py-12 sm:py-16">
		<div class="mx-auto max-w-7xl px-2 sm:px-4 lg:px-6">
			<div class="mb-8 text-center sm:mb-10">
				<h2 class="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
					Frequently asked questions
				</h2>
			</div>

			<div
				class="mx-auto grid max-w-5xl gap-4 md:grid-cols-2"
				role="region"
				aria-label="Frequently asked questions"
			>
				{#if billingIsLive}
					<article
						class="rounded-lg border border-border bg-muted p-5 tx tx-frame tx-weak sm:p-6"
					>
						<h3 class="mb-2 text-lg font-semibold text-foreground">
							What happens after my 14-day trial?
						</h3>
						<p class="text-muted-foreground">
							After your trial ends, you'll have a 7-day grace period to subscribe.
							During this time, your account will be in read-only mode. You can view
							all your data but cannot create or edit content. Subscribe anytime to
							regain full access.
						</p>
					</article>

					<article
						class="rounded-lg border border-border bg-muted p-5 tx tx-frame tx-weak sm:p-6"
					>
						<h3 class="mb-2 text-lg font-semibold text-foreground">
							Do I need a credit card to start?
						</h3>
						<p class="text-muted-foreground">
							No. You can start your 14-day trial without entering payment
							information. You'll only need to add a payment method when you're ready
							to subscribe.
						</p>
					</article>

					<article
						class="rounded-lg border border-border bg-muted p-5 tx tx-frame tx-weak sm:p-6"
					>
						<h3 class="mb-2 text-lg font-semibold text-foreground">
							What happens to my data if I cancel?
						</h3>
						<p class="text-muted-foreground">
							Canceling a subscription stops renewal but does not delete your account;
							the account switches to read-only after paid access ends. If you
							separately choose Delete Account, access ends immediately and
							active-system account data is permanently deleted within 30 days.
						</p>
					</article>

					<article
						class="rounded-lg border border-border bg-muted p-5 tx tx-frame tx-weak sm:p-6"
					>
						<h3 class="mb-2 text-lg font-semibold text-foreground">
							Can I cancel anytime?
						</h3>
						<p class="text-muted-foreground">
							Yes. You can cancel from your profile settings and keep access through
							the end of the billing period. Your account then switches to read-only
							mode.
						</p>
					</article>
				{:else}
					<article
						class="rounded-lg border border-border bg-muted p-5 tx tx-frame tx-weak sm:p-6"
					>
						<h3 class="mb-2 text-lg font-semibold text-foreground">
							Are you charging for BuildOS today?
						</h3>
						<p class="text-muted-foreground">
							No. Paid billing is not active, and creating an account will not charge
							you.
						</p>
					</article>

					<article
						class="rounded-lg border border-border bg-muted p-5 tx tx-frame tx-weak sm:p-6"
					>
						<h3 class="mb-2 text-lg font-semibold text-foreground">
							What will BuildOS Pro cost?
						</h3>
						<p class="text-muted-foreground">
							The planned price is $20 per month when paid billing launches. This page
							is the current reference for that future plan.
						</p>
					</article>

					<article
						class="rounded-lg border border-border bg-muted p-5 tx tx-frame tx-weak sm:p-6"
					>
						<h3 class="mb-2 text-lg font-semibold text-foreground">
							Will BuildOS start charging me automatically later?
						</h3>
						<p class="text-muted-foreground">
							No. Paid access will require clear notice and an explicit checkout step.
							An account alone does not create a paid subscription.
						</p>
					</article>

					<article
						class="rounded-lg border border-border bg-muted p-5 tx tx-frame tx-weak sm:p-6"
					>
						<h3 class="mb-2 text-lg font-semibold text-foreground">
							Can I start using BuildOS now?
						</h3>
						<p class="text-muted-foreground">
							Yes. Create an account and start building projects now. We'll
							communicate before paid billing becomes part of the product.
						</p>
					</article>
				{/if}
			</div>
		</div>
	</section>

	{#if !data.user}
		<!-- Final CTA -->
		<section class="bg-muted py-12 sm:py-16">
			<div class="mx-auto max-w-7xl px-2 sm:px-4 lg:px-6">
				<div class="mx-auto max-w-4xl text-center">
					<h2 class="mb-3 text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
						{billingIsLive
							? 'Ready to start your first project?'
							: 'Start with one project.'}
					</h2>
					<p
						class="mx-auto mb-7 max-w-2xl text-base leading-relaxed text-muted-foreground sm:text-lg"
					>
						{billingIsLive
							? 'Start your 14-day free trial today. No credit card required.'
							: 'Create a free account. You choose whether to subscribe when billing launches.'}
					</p>

					<div class="flex justify-center">
						<a
							href="/auth/register"
							class="pressable inline-flex min-h-12 items-center rounded-lg border border-accent bg-accent px-6 py-3 text-base font-semibold text-accent-foreground shadow-ink transition-colors hover:bg-accent/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 motion-reduce:transition-none"
						>
							<Brain class="w-5 h-5 mr-3" aria-hidden="true" />
							{billingIsLive ? 'Start Free Trial' : 'Create free account'}
						</a>
					</div>
				</div>
			</div>
		</section>
	{/if}
</div>
