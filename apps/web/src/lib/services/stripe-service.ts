// apps/web/src/lib/services/stripe-service.ts
import Stripe from 'stripe';
import { env } from '$env/dynamic/private';
import { PUBLIC_STRIPE_PUBLISHABLE_KEY } from '$env/static/public';
import type { SupabaseClient } from '@supabase/supabase-js';
import { INVOICE_CONFIG } from '$lib/config/stripe-invoice';
import { CONSUMPTION_BILLING_LIMITS } from '$lib/server/consumption-billing';
import { invalidateBillingContextCache } from '$lib/server/billing-context-cache';
import { ErrorLoggerService } from './errorLogger.service';
import { isStripeEnabled } from '$lib/server/stripe-config';

// Support legacy and PRIVATE_ env names without breaking existing deploys.
const stripeSecretKey = env.PRIVATE_STRIPE_SECRET_KEY ?? env.STRIPE_SECRET_KEY ?? '';
const proPriceIdFromEnv = (env.PRIVATE_STRIPE_PRO_PRICE_ID ?? env.STRIPE_PRO_PRICE_ID ?? '').trim();
const powerPriceIdFromEnv = (
	env.PRIVATE_STRIPE_POWER_PRICE_ID ??
	env.STRIPE_POWER_PRICE_ID ??
	''
).trim();

const PRO_MONTHLY_PRICE_CENTS = 2000;
const POWER_MONTHLY_PRICE_CENTS = 5000;

// Initialize Stripe only if enabled
const stripeClient = isStripeEnabled()
	? new Stripe(stripeSecretKey, {
			typescript: true
		})
	: null;

export interface CreateCheckoutSessionOptions {
	userId: string;
	userEmail: string;
	priceId: string;
	successUrl: string;
	cancelUrl: string;
	discountCode?: string;
	metadata?: Record<string, string>;
}

export interface CustomerPortalOptions {
	customerId: string;
	returnUrl: string;
}

type SubscriptionTier = 'pro' | 'power' | 'unknown';

interface PlanSnapshot {
	id: string;
	name: string;
	price_cents: number;
	stripe_price_id: string;
	billing_interval: string | null;
	interval_count: number | null;
	is_active: boolean | null;
}

export interface AutoPowerUpgradeResult {
	attempted: boolean;
	upgraded: boolean;
	reason:
		| 'stripe_disabled'
		| 'no_active_subscription'
		| 'missing_billing_cycle'
		| 'not_pro_tier'
		| 'already_power'
		| 'below_threshold'
		| 'missing_power_price'
		| 'upgraded';
	subscriptionId: string | null;
	fromPriceId: string | null;
	toPriceId: string | null;
	currentCycleCredits: number;
	thresholdCredits: number;
}

function inferSubscriptionTier(args: {
	priceId?: string | null;
	planName?: string | null;
	priceCents?: number | null;
	billingInterval?: string | null;
	intervalCount?: number | null;
}): SubscriptionTier {
	const priceId = args.priceId ?? null;
	if (priceId && powerPriceIdFromEnv && priceId === powerPriceIdFromEnv) return 'power';
	if (priceId && proPriceIdFromEnv && priceId === proPriceIdFromEnv) return 'pro';

	const normalizedName = (args.planName ?? '').trim().toLowerCase();
	if (normalizedName.includes('power')) return 'power';
	if (normalizedName.includes('pro')) return 'pro';

	const priceCents = typeof args.priceCents === 'number' ? args.priceCents : null;
	const isMonthly =
		(args.billingInterval === null ||
			args.billingInterval === undefined ||
			args.billingInterval === 'month') &&
		(args.intervalCount === null ||
			args.intervalCount === undefined ||
			args.intervalCount === 1);
	if (priceCents !== null && isMonthly) {
		if (priceCents >= POWER_MONTHLY_PRICE_CENTS) return 'power';
		if (priceCents >= PRO_MONTHLY_PRICE_CENTS) return 'pro';
	}

	return 'unknown';
}

function getInvoiceSubscriptionId(invoice: Stripe.Invoice): string | null {
	// Basil moved the subscription reference under parent; accept older webhook versions too.
	const subscription =
		invoice.parent?.type === 'subscription_details'
			? invoice.parent.subscription_details?.subscription
			: (
					invoice as Stripe.Invoice & {
						subscription?: string | Stripe.Subscription | null;
					}
				).subscription;

	if (!subscription) return null;
	return typeof subscription === 'string' ? subscription : subscription.id;
}

function getInvoiceCustomerId(invoice: Stripe.Invoice): string | null {
	const customer = invoice.customer;
	if (!customer) return null;
	return typeof customer === 'string' ? customer : customer.id;
}

/**
 * Webhook writes must fail loudly: a swallowed error still lets the event be
 * marked processed, so Stripe never retries and local billing state drifts.
 */
function throwOnWriteError(error: { message?: string } | null | undefined, context: string) {
	if (error) {
		throw new Error(`${context}: ${error.message ?? 'unknown database error'}`);
	}
}

function getSubscriptionCustomerId(subscription: Stripe.Subscription): string | null {
	const customer = subscription.customer;
	if (!customer) return null;
	return typeof customer === 'string' ? customer : customer.id;
}

export class StripeService {
	private supabase: SupabaseClient;
	private errorLogger: ErrorLoggerService;

	constructor(supabase: SupabaseClient) {
		this.supabase = supabase;
		this.errorLogger = ErrorLoggerService.getInstance(supabase);
	}

	/**
	 * Check if Stripe is enabled
	 */
	static isEnabled(): boolean {
		return isStripeEnabled() && !!stripeClient;
	}

	/**
	 * Get publishable key for client
	 */
	static getPublishableKey(): string | null {
		return StripeService.isEnabled() ? PUBLIC_STRIPE_PUBLISHABLE_KEY : null;
	}

	/**
	 * Get configured Stripe instance
	 */
	static getClient(): Stripe {
		if (!stripeClient) {
			throw new Error('Stripe is not enabled');
		}

		return stripeClient;
	}

	/**
	 * Create or get Stripe customer
	 */
	async getOrCreateCustomer(userId: string, email: string): Promise<string> {
		const stripe = StripeService.getClient();

		// Check if user already has a Stripe customer ID
		const { data: user, error: userLookupError } = await this.supabase
			.from('users')
			.select('stripe_customer_id')
			.eq('id', userId)
			.single();

		throwOnWriteError(userLookupError, 'Failed to look up Stripe customer');

		if (user?.stripe_customer_id) {
			return user.stripe_customer_id;
		}

		// Create new Stripe customer
		const customer = await stripe.customers.create(
			{
				email,
				metadata: { user_id: userId }
			},
			{ idempotencyKey: `buildos-customer:${userId}` }
		);

		// Save customer ID to database
		const { error: linkError } = await this.supabase
			.from('users')
			.update({
				stripe_customer_id: customer.id,
				updated_at: new Date().toISOString()
			})
			.eq('id', userId);

		throwOnWriteError(linkError, 'Failed to link Stripe customer');
		return customer.id;
	}

	/**
	 * Create checkout session for subscription
	 */
	async createCheckoutSession(options: CreateCheckoutSessionOptions): Promise<string> {
		const stripe = StripeService.getClient();

		// Past-due subscriptions are recovered through the portal, not a second purchase.
		const { data: existingSub, error: existingSubError } = await this.supabase
			.from('customer_subscriptions')
			.select('id, status')
			.eq('user_id', options.userId)
			.in('status', ['active', 'trialing', 'past_due'])
			.limit(1)
			.maybeSingle();
		throwOnWriteError(existingSubError, 'Failed to check existing subscription');

		if (existingSub) {
			if (existingSub.status === 'past_due') {
				throw new Error('Update your payment method in Billing settings.');
			}
			throw new Error('You already have an active subscription');
		}

		const customerId = await this.getOrCreateCustomer(options.userId, options.userEmail);

		// Check for discount code
		let discounts: Stripe.Checkout.SessionCreateParams.Discount[] | undefined;
		if (options.discountCode) {
			const { data: discountData } = await this.supabase
				.from('discount_codes')
				.select('stripe_coupon_id')
				.eq('code', options.discountCode)
				.eq('is_active', true)
				.single();

			if (discountData?.stripe_coupon_id) {
				discounts = [{ coupon: discountData.stripe_coupon_id }];
			}
		}

		const session = await stripe.checkout.sessions.create({
			customer: customerId,
			payment_method_types: ['card'],
			line_items: [
				{
					price: options.priceId,
					quantity: 1
				}
			],
			mode: 'subscription',
			success_url: options.successUrl,
			cancel_url: options.cancelUrl,
			discounts,
			subscription_data: {
				metadata: {
					...options.metadata,
					user_id: options.userId
				},
				description: INVOICE_CONFIG.memoTemplates.subscription
			},
			customer_update: {
				address: 'auto',
				name: 'auto'
			},
			metadata: {
				...options.metadata,
				user_id: options.userId
			}
		});

		return session.url || '';
	}

	/**
	 * Create customer portal session
	 */
	async createPortalSession(options: CustomerPortalOptions): Promise<string> {
		const stripe = StripeService.getClient();

		const session = await stripe.billingPortal.sessions.create({
			customer: options.customerId,
			return_url: options.returnUrl
		});

		return session.url;
	}

	/**
	 * Cancel subscription
	 */
	async cancelSubscription(subscriptionId: string, immediately = false): Promise<void> {
		const stripe = StripeService.getClient();

		if (immediately) {
			await stripe.subscriptions.cancel(subscriptionId);
		} else {
			await stripe.subscriptions.update(subscriptionId, {
				cancel_at_period_end: true
			});
		}
	}

	/**
	 * Upgrade Pro -> Power immediately (with proration) when cycle usage exceeds the Pro inclusion.
	 */
	async maybeAutoUpgradeToPowerTier(
		userId: string,
		options?: { proIncludedCredits?: number }
	): Promise<AutoPowerUpgradeResult> {
		const thresholdCredits =
			options?.proIncludedCredits ?? CONSUMPTION_BILLING_LIMITS.PRO_INCLUDED_CREDITS;
		const buildResult = (
			reason: AutoPowerUpgradeResult['reason'],
			overrides: Partial<AutoPowerUpgradeResult> = {}
		): AutoPowerUpgradeResult => ({
			attempted: reason !== 'stripe_disabled',
			upgraded: reason === 'upgraded',
			reason,
			subscriptionId: null,
			fromPriceId: null,
			toPriceId: null,
			currentCycleCredits: 0,
			thresholdCredits,
			...overrides
		});

		if (!StripeService.isEnabled()) {
			return buildResult('stripe_disabled');
		}

		const { data: currentSub, error: subscriptionError } = await this.supabase
			.from('customer_subscriptions')
			.select(
				'stripe_subscription_id, stripe_price_id, current_period_start, current_period_end, status'
			)
			.eq('user_id', userId)
			.in('status', ['active', 'trialing'])
			.order('current_period_end', { ascending: false })
			.limit(1)
			.maybeSingle();

		if (subscriptionError) {
			throw new Error(
				`Failed to load current subscription for auto-upgrade: ${subscriptionError.message}`
			);
		}

		if (!currentSub?.stripe_subscription_id) {
			return buildResult('no_active_subscription');
		}

		const subscriptionId = currentSub.stripe_subscription_id;
		const fromPriceId = currentSub.stripe_price_id ?? null;

		if (!currentSub.current_period_start || !currentSub.current_period_end) {
			return buildResult('missing_billing_cycle', { subscriptionId, fromPriceId });
		}

		const currentPlan = await this.resolvePlanByPriceId(fromPriceId);
		const currentTier = inferSubscriptionTier({
			priceId: fromPriceId,
			planName: currentPlan?.name ?? null,
			priceCents: currentPlan?.price_cents ?? null,
			billingInterval: currentPlan?.billing_interval ?? null,
			intervalCount: currentPlan?.interval_count ?? null
		});

		if (currentTier === 'power') {
			return buildResult('already_power', { subscriptionId, fromPriceId });
		}

		if (currentTier !== 'pro') {
			return buildResult('not_pro_tier', { subscriptionId, fromPriceId });
		}

		const usageResult: any = await this.supabase.rpc('get_user_llm_usage', {
			p_user_id: userId,
			p_start_date: currentSub.current_period_start,
			p_end_date: currentSub.current_period_end
		});

		if (usageResult?.error) {
			throw new Error(
				`Failed to evaluate cycle usage for auto-upgrade: ${usageResult.error.message}`
			);
		}

		const usageRow = Array.isArray(usageResult?.data) ? usageResult.data[0] : usageResult?.data;
		const totalTokens = Number(
			(usageRow as { total_tokens?: number } | null | undefined)?.total_tokens ?? 0
		);
		const currentCycleCredits = Math.ceil(totalTokens / 1000);

		if (currentCycleCredits <= thresholdCredits) {
			return buildResult('below_threshold', {
				subscriptionId,
				fromPriceId,
				currentCycleCredits
			});
		}

		const toPowerPriceId = await this.resolvePowerPriceId(currentPlan);
		if (!toPowerPriceId) {
			return buildResult('missing_power_price', {
				subscriptionId,
				fromPriceId,
				currentCycleCredits
			});
		}

		if (fromPriceId && toPowerPriceId === fromPriceId) {
			return buildResult('already_power', {
				subscriptionId,
				fromPriceId,
				toPriceId: toPowerPriceId,
				currentCycleCredits
			});
		}

		const stripe = StripeService.getClient();
		const stripeSubscription = await stripe.subscriptions.retrieve(subscriptionId, {
			expand: ['items.data.price']
		});
		const primaryItem = stripeSubscription.items.data[0];
		if (!primaryItem?.id) {
			throw new Error(
				`Stripe subscription ${subscriptionId} has no updatable subscription item`
			);
		}

		// A previous request may have charged successfully before local persistence failed.
		if (primaryItem.price.id === toPowerPriceId) {
			await this.handleSubscriptionUpdate(stripeSubscription);
			return buildResult('already_power', {
				subscriptionId,
				fromPriceId,
				toPriceId: toPowerPriceId,
				currentCycleCredits
			});
		}

		const upgradedSubscription = await stripe.subscriptions.update(
			subscriptionId,
			{
				cancel_at_period_end: false,
				proration_behavior: 'create_prorations',
				items: [
					{
						id: primaryItem.id,
						price: toPowerPriceId,
						quantity: primaryItem.quantity ?? 1
					}
				],
				metadata: {
					// Stable payload for retries of the same cycle's idempotency key. Stripe
					// merges these metadata keys without removing other existing metadata.
					user_id: userId,
					auto_tier_upgrade: 'pro_to_power',
					auto_tier_upgrade_cycle: currentSub.current_period_start,
					auto_tier_upgrade_threshold: String(thresholdCredits)
				}
			},
			{ idempotencyKey: `buildos-power:${subscriptionId}:${currentSub.current_period_start}` }
		);

		await this.handleSubscriptionUpdate(upgradedSubscription);

		const upgradedItem = upgradedSubscription.items.data[0] as
			| (Stripe.SubscriptionItem & {
					current_period_start?: number | null;
					current_period_end?: number | null;
			  })
			| undefined;

		const cycleStartAt = upgradedItem?.current_period_start
			? new Date(upgradedItem.current_period_start * 1000).toISOString()
			: currentSub.current_period_start;
		const cycleEndAt = upgradedItem?.current_period_end
			? new Date(upgradedItem.current_period_end * 1000).toISOString()
			: currentSub.current_period_end;

		const { error: billingAccountError } = await this.supabase.from('billing_accounts').upsert(
			{
				user_id: userId,
				billing_state: 'power_active',
				billing_tier: 'power',
				frozen_at: null,
				frozen_reason: null,
				cycle_start_at: cycleStartAt,
				cycle_end_at: cycleEndAt,
				updated_at: new Date().toISOString()
			},
			{ onConflict: 'user_id' }
		);

		throwOnWriteError(
			billingAccountError,
			`Failed to sync billing_accounts for ${userId} after auto-upgrade`
		);

		invalidateBillingContextCache(userId);

		return buildResult('upgraded', {
			subscriptionId,
			fromPriceId,
			toPriceId: toPowerPriceId,
			currentCycleCredits
		});
	}

	private async resolvePlanByPriceId(priceId: string | null): Promise<PlanSnapshot | null> {
		if (!priceId) return null;

		const { data, error } = await this.supabase
			.from('subscription_plans')
			.select(
				'id, name, price_cents, stripe_price_id, billing_interval, interval_count, is_active'
			)
			.eq('stripe_price_id', priceId)
			.maybeSingle();

		if (error) {
			console.error(`Failed to load subscription plan for price ${priceId}:`, error);
			return null;
		}

		return data ? (data as PlanSnapshot) : null;
	}

	private async resolvePowerPriceId(currentPlan: PlanSnapshot | null): Promise<string | null> {
		if (powerPriceIdFromEnv) {
			return powerPriceIdFromEnv;
		}

		const { data: plans, error } = await this.supabase
			.from('subscription_plans')
			.select(
				'id, name, price_cents, stripe_price_id, billing_interval, interval_count, is_active'
			)
			.eq('is_active', true)
			.order('price_cents', { ascending: true });

		if (error) {
			console.error('Failed to load subscription plans while resolving power tier:', error);
			return null;
		}

		if (!plans || plans.length === 0) {
			return null;
		}

		const typedPlans = plans as PlanSnapshot[];
		const monthlyPlans = typedPlans.filter(
			(plan) =>
				(plan.billing_interval === null || plan.billing_interval === 'month') &&
				(plan.interval_count === null || plan.interval_count === 1)
		);
		const candidatePlans = monthlyPlans.length > 0 ? monthlyPlans : typedPlans;

		const explicitPowerPlan = candidatePlans.find(
			(plan) =>
				inferSubscriptionTier({
					priceId: plan.stripe_price_id,
					planName: plan.name,
					priceCents: plan.price_cents,
					billingInterval: plan.billing_interval,
					intervalCount: plan.interval_count
				}) === 'power'
		);
		if (explicitPowerPlan) {
			return explicitPowerPlan.stripe_price_id;
		}

		const currentPriceCents = currentPlan?.price_cents ?? PRO_MONTHLY_PRICE_CENTS;
		const firstPlanAboveCurrent = candidatePlans.find(
			(plan) => plan.price_cents > currentPriceCents
		);

		return firstPlanAboveCurrent?.stripe_price_id ?? null;
	}

	/**
	 * Handle webhook events
	 */
	async handleWebhookEvent(event: Stripe.Event): Promise<void> {
		// Check if we've already processed this event
		const { data: existingEvent, error: eventReadError } = await this.supabase
			.from('webhook_events')
			.select('id, status, attempts')
			.eq('event_id', event.id)
			.maybeSingle();
		throwOnWriteError(eventReadError, 'Failed to read webhook receipt');

		if (existingEvent?.status === 'processed') {
			console.log(`Event ${event.id} already processed, skipping`);
			return;
		}

		// Log webhook event
		const { error: receiptError } = await this.supabase.from('webhook_events').upsert(
			{
				event_id: event.id,
				event_type: event.type,
				status: 'processing',
				payload: event,
				attempts: existingEvent ? (existingEvent.attempts || 1) + 1 : 1
			},
			{
				onConflict: 'event_id'
			}
		);

		throwOnWriteError(receiptError, 'Failed to save webhook receipt');
		try {
			switch (event.type) {
				case 'checkout.session.completed':
					await this.handleCheckoutComplete(event.data.object as Stripe.Checkout.Session);
					break;

				case 'customer.subscription.created':
				case 'customer.subscription.updated':
				case 'customer.subscription.deleted':
					// Stripe does not promise event order. Reconcile current provider state.
					await this.refreshSubscription((event.data.object as Stripe.Subscription).id);
					break;

				case 'invoice.payment_succeeded':
				case 'invoice.payment_failed': {
					const invoiceId = (event.data.object as Stripe.Invoice).id;
					if (!invoiceId) throw new Error('Invoice webhook is missing its invoice ID');
					const current = await StripeService.getClient().invoices.retrieve(invoiceId);
					if (current.status === 'paid')
						await this.handleInvoicePaymentSucceeded(current);
					else if (current.status === 'open' && event.type === 'invoice.payment_failed') {
						await this.handleInvoicePaymentFailed(current);
					}
					break;
				}

				default:
					console.log(`Unhandled webhook event type: ${event.type}`);
			}

			// Mark as processed only after every write succeeds.
			const { error: processedError } = await this.supabase
				.from('webhook_events')
				.update({
					status: 'processed',
					processed_at: new Date().toISOString()
				})
				.eq('event_id', event.id);
			throwOnWriteError(processedError, 'Failed to finish webhook receipt');
		} catch (error) {
			console.error(`Error processing webhook event ${event.id}:`, error);

			// Log to error tracking system
			const subscription = event.data.object as any;
			const userId = subscription?.metadata?.user_id;
			const stripeCustomerId =
				typeof subscription?.customer === 'string'
					? subscription.customer
					: subscription?.customer?.id;

			await this.errorLogger.logAPIError(error, '/api/webhooks/stripe', 'POST', userId, {
				operation: 'handleWebhookEvent',
				errorType: 'stripe_webhook_processing_error',
				eventId: event.id,
				eventType: event.type,
				stripeCustomerId,
				stripeSubscriptionId: subscription?.id,
				webhookAttempts: existingEvent ? (existingEvent.attempts || 1) + 1 : 1
			});

			// Mark as failed
			await this.supabase
				.from('webhook_events')
				.update({
					status: 'failed',
					error_message: error instanceof Error ? error.message : 'Unknown error'
				})
				.eq('event_id', event.id);

			throw error;
		}
	}

	private async refreshSubscription(id: string): Promise<Stripe.Subscription> {
		const current = await StripeService.getClient().subscriptions.retrieve(id);
		if (current.status === 'canceled') await this.handleSubscriptionDeleted(current);
		else await this.handleSubscriptionUpdate(current);
		return current;
	}

	/**
	 * Handle successful checkout
	 */
	private async handleCheckoutComplete(session: Stripe.Checkout.Session): Promise<void> {
		const userId = session.metadata?.user_id;
		if (!userId) return;

		// Session will have subscription ID if it was a subscription checkout
		if (session.subscription) {
			await this.refreshSubscription(
				typeof session.subscription === 'string'
					? session.subscription
					: session.subscription.id
			);
		}
	}

	/**
	 * Handle subscription updates
	 */
	private async handleSubscriptionUpdate(subscription: Stripe.Subscription): Promise<void> {
		const userId = subscription.metadata?.user_id;
		if (!userId) {
			console.warn(`Subscription ${subscription.id} has no user_id in metadata`);
			return;
		}

		const priceId = subscription.items.data[0]?.price?.id;
		if (!priceId) {
			console.error(`Subscription ${subscription.id} has no price ID`);
			return;
		}

		const primaryItem = subscription.items.data[0] as
			| (Stripe.SubscriptionItem & {
					current_period_start?: number | null;
					current_period_end?: number | null;
			  })
			| undefined;

		const currentPeriodStart = primaryItem?.current_period_start
			? new Date(primaryItem.current_period_start * 1000).toISOString()
			: null;
		const currentPeriodEnd = primaryItem?.current_period_end
			? new Date(primaryItem.current_period_end * 1000).toISOString()
			: null;

		// Get plan details
		const { data: plan, error: planError } = await this.supabase
			.from('subscription_plans')
			.select(
				'id, name, price_cents, stripe_price_id, billing_interval, interval_count, is_active'
			)
			.eq('stripe_price_id', priceId)
			.maybeSingle();

		throwOnWriteError(planError, 'Failed to read subscription plan');

		// Upsert subscription record
		const customerId = getSubscriptionCustomerId(subscription);
		if (!customerId) {
			console.warn(`Subscription ${subscription.id} is missing customer reference`);
			return;
		}

		const { error: subscriptionUpsertError } = await this.supabase
			.from('customer_subscriptions')
			.upsert(
				{
					user_id: userId,
					stripe_customer_id: customerId,
					stripe_subscription_id: subscription.id,
					stripe_price_id: priceId,
					plan_id: plan?.id,
					status: subscription.status,
					current_period_start: currentPeriodStart,
					current_period_end: currentPeriodEnd,
					cancel_at: subscription.cancel_at
						? new Date(subscription.cancel_at * 1000).toISOString()
						: null,
					canceled_at: subscription.canceled_at
						? new Date(subscription.canceled_at * 1000).toISOString()
						: null,
					trial_start: subscription.trial_start
						? new Date(subscription.trial_start * 1000).toISOString()
						: null,
					trial_end: subscription.trial_end
						? new Date(subscription.trial_end * 1000).toISOString()
						: null
				},
				{
					onConflict: 'stripe_subscription_id'
				}
			);
		throwOnWriteError(subscriptionUpsertError, 'Failed to upsert customer_subscriptions');

		// Update user subscription status
		const { error: userUpdateError } = await this.supabase
			.from('users')
			.update({
				subscription_status: subscription.status,
				subscription_plan_id: plan?.id
			})
			.eq('id', userId);
		throwOnWriteError(userUpdateError, 'Failed to update user subscription status');

		// Keep billing_accounts synchronized for fast snapshot reads (layout load path).
		const isPaidLikeStatus = ['active', 'trialing', 'past_due'].includes(subscription.status);
		if (isPaidLikeStatus) {
			const planSnapshot = plan ? (plan as PlanSnapshot) : null;
			const stripePriceCents = primaryItem?.price?.unit_amount ?? null;
			const stripeBillingInterval = primaryItem?.price?.recurring?.interval ?? null;
			const stripeIntervalCount = primaryItem?.price?.recurring?.interval_count ?? null;
			const resolvedTier = inferSubscriptionTier({
				priceId,
				planName: planSnapshot?.name ?? null,
				priceCents: planSnapshot?.price_cents ?? stripePriceCents,
				billingInterval: planSnapshot?.billing_interval ?? stripeBillingInterval,
				intervalCount: planSnapshot?.interval_count ?? stripeIntervalCount
			});
			const billingTier = resolvedTier === 'power' ? 'power' : 'pro';
			const billingState = billingTier === 'power' ? 'power_active' : 'pro_active';

			const { error: billingAccountError } = await this.supabase
				.from('billing_accounts')
				.upsert(
					{
						user_id: userId,
						billing_state: billingState,
						billing_tier: billingTier,
						frozen_at: null,
						frozen_reason: null,
						cycle_start_at: currentPeriodStart,
						cycle_end_at: currentPeriodEnd,
						updated_at: new Date().toISOString()
					},
					{ onConflict: 'user_id' }
				);

			throwOnWriteError(
				billingAccountError,
				`Failed to sync billing_accounts for ${userId} after subscription update`
			);
		}

		invalidateBillingContextCache(userId);
	}

	/**
	 * Handle subscription deletion
	 */
	private async handleSubscriptionDeleted(subscription: Stripe.Subscription): Promise<void> {
		let userId = subscription.metadata?.user_id;

		if (!userId) {
			const { data: existingSubscription, error: lookupError } = await this.supabase
				.from('customer_subscriptions')
				.select('user_id')
				.eq('stripe_subscription_id', subscription.id)
				.maybeSingle();
			throwOnWriteError(lookupError, 'Failed to resolve canceled subscription owner');

			userId = existingSubscription?.user_id ?? undefined;
		}

		if (!userId) return;

		// Update subscription record
		const { error: subscriptionCancelError } = await this.supabase
			.from('customer_subscriptions')
			.update({
				status: 'canceled',
				canceled_at: new Date().toISOString()
			})
			.eq('stripe_subscription_id', subscription.id);
		throwOnWriteError(subscriptionCancelError, 'Failed to mark subscription canceled');

		// Canceling an old subscription must not revoke a replacement subscription.
		const { data: replacement, error: replacementError } = await this.supabase
			.from('customer_subscriptions')
			.select('id')
			.eq('user_id', userId)
			.neq('stripe_subscription_id', subscription.id)
			.in('status', ['active', 'trialing', 'past_due'])
			.limit(1)
			.maybeSingle();
		throwOnWriteError(replacementError, 'Failed to check replacement subscription');
		if (replacement) {
			invalidateBillingContextCache(userId);
			return;
		}

		// Update user to free tier
		const { error: userDowngradeError } = await this.supabase
			.from('users')
			.update({
				subscription_status: 'free',
				subscription_plan_id: null
			})
			.eq('id', userId);
		throwOnWriteError(userDowngradeError, 'Failed to downgrade user to free tier');

		const nowIso = new Date().toISOString();
		const { error: billingAccountResetError } = await this.supabase
			.from('billing_accounts')
			.upsert(
				{
					user_id: userId,
					billing_state: 'explorer_active',
					billing_tier: 'explorer',
					frozen_at: null,
					frozen_reason: null,
					cycle_start_at: null,
					cycle_end_at: null,
					updated_at: nowIso
				},
				{ onConflict: 'user_id' }
			);

		if (billingAccountResetError) {
			invalidateBillingContextCache(userId);
			throwOnWriteError(
				billingAccountResetError,
				`Failed to reset billing_accounts for ${userId} after subscription deletion`
			);
		}

		const gateResult: any = await this.supabase.rpc('evaluate_user_consumption_gate', {
			p_user_id: userId,
			p_project_limit: CONSUMPTION_BILLING_LIMITS.FREE_PROJECT_LIMIT,
			p_credit_limit: CONSUMPTION_BILLING_LIMITS.FREE_CREDIT_LIMIT
		});
		if (gateResult?.error) {
			console.error(
				`Failed to re-evaluate consumption gate for ${userId} after subscription deletion:`,
				gateResult.error
			);
		}

		invalidateBillingContextCache(userId);
	}

	/**
	 * Handle successful invoice payment
	 */
	private async handleInvoicePaymentSucceeded(invoice: Stripe.Invoice): Promise<void> {
		const subscriptionId = getInvoiceSubscriptionId(invoice);
		const customerId = getInvoiceCustomerId(invoice);
		if (!subscriptionId || !customerId) return;

		const { data: existingSubscription, error: subscriptionReadError } = await this.supabase
			.from('customer_subscriptions')
			.select('id, user_id, status')
			.eq('stripe_subscription_id', subscriptionId)
			.maybeSingle();
		throwOnWriteError(subscriptionReadError, 'Failed to resolve invoice subscription');

		let userId = existingSubscription?.user_id ?? undefined;
		const customerSubscriptionId = existingSubscription?.id ?? undefined;

		if (!userId) {
			const { data: userByCustomer, error: ownerReadError } = await this.supabase
				.from('users')
				.select('id')
				.eq('stripe_customer_id', customerId)
				.maybeSingle();
			throwOnWriteError(ownerReadError, 'Failed to resolve invoice owner');

			userId = userByCustomer?.id ?? undefined;
		}

		if (!userId) {
			console.warn(
				`Unable to resolve user for invoice ${invoice.id} (customer ${customerId})`
			);
			return;
		}

		// Record invoice (idempotent)
		const { error: invoiceUpsertError } = await this.supabase.from('invoices').upsert(
			{
				user_id: userId,
				stripe_invoice_id: invoice.id,
				stripe_customer_id: customerId,
				subscription_id: customerSubscriptionId,
				amount_paid: invoice.amount_paid,
				amount_due: invoice.amount_due,
				currency: invoice.currency,
				status: invoice.status || 'paid',
				invoice_pdf: invoice.invoice_pdf,
				hosted_invoice_url: invoice.hosted_invoice_url
			},
			{ onConflict: 'stripe_invoice_id' }
		);
		throwOnWriteError(invoiceUpsertError, 'Failed to record invoice');

		// A paid invoice can arrive after cancellation. Never infer active from the event.
		const latestSubscription = await this.refreshSubscription(subscriptionId);
		if (invoice.id) {
			const { DunningService } = await import('./dunning-service');
			await new DunningService(this.supabase).resolveFailedPayment(invoice.id, 'paid');
		}
		if (['active', 'trialing'].includes(latestSubscription.status)) {
			const { error: restoreError } = await this.supabase
				.from('users')
				.update({
					access_restricted: false,
					access_restricted_at: null
				})
				.eq('id', userId);
			throwOnWriteError(restoreError, 'Failed to restore user access');
		}

		invalidateBillingContextCache(userId);
	}

	/**
	 * Handle failed invoice payment
	 */
	private async handleInvoicePaymentFailed(invoice: Stripe.Invoice): Promise<void> {
		const subscriptionId = getInvoiceSubscriptionId(invoice);
		const customerId = getInvoiceCustomerId(invoice);
		if (!subscriptionId || !customerId) return;

		// Invoice delivery can precede subscription.created; establish current state first.
		await this.refreshSubscription(subscriptionId);
		const { data: subscription, error: subscriptionReadError } = await this.supabase
			.from('customer_subscriptions')
			.select('id, user_id')
			.eq('stripe_subscription_id', subscriptionId)
			.maybeSingle();
		throwOnWriteError(subscriptionReadError, 'Failed to resolve failed invoice subscription');

		if (!subscription) return;
		if (!invoice.id) return; // Invoice must have an ID to record

		// Record the failed payment
		const { DunningService } = await import('./dunning-service');
		const dunningService = new DunningService(this.supabase);

		await dunningService.recordFailedPayment({
			userId: subscription.user_id,
			subscriptionId: subscription.id,
			invoiceId: invoice.id,
			amountDue: invoice.amount_due
		});

		invalidateBillingContextCache(subscription.user_id);

		console.error('Invoice payment failed:', invoice.id);
	}

	/**
	 * Verify webhook signature
	 */
	static verifyWebhookSignature(
		payload: string | Buffer,
		signature: string,
		secret: string
	): Stripe.Event {
		const stripe = StripeService.getClient();
		return stripe.webhooks.constructEvent(payload, signature, secret);
	}

	/**
	 * Apply discount code to user
	 */
	async applyDiscountCode(userId: string, code: string): Promise<boolean> {
		const { data: discount } = await this.supabase
			.from('discount_codes')
			.select('*')
			.eq('code', code)
			.eq('is_active', true)
			.single();

		if (!discount) return false;

		// Check if already applied
		const { data: existing } = await this.supabase
			.from('user_discounts')
			.select('id')
			.eq('user_id', userId)
			.eq('discount_code_id', discount.id)
			.single();

		if (existing) return false;

		// Apply discount
		await this.supabase.from('user_discounts').insert({
			user_id: userId,
			discount_code_id: discount.id
		});

		// Increment usage
		await this.supabase
			.from('discount_codes')
			.update({
				times_redeemed: discount.times_redeemed + 1,
				updated_at: new Date().toISOString()
			})
			.eq('id', discount.id);

		return true;
	}
}
