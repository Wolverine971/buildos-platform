// apps/web/src/lib/utils/subscription.ts
import type { SupabaseClient } from '@supabase/supabase-js';
import { isStripeEnabled } from '$lib/server/stripe-config';

export interface SubscriptionStatus {
	hasActiveSubscription: boolean;
	subscriptionStatus: string;
	currentPeriodEnd: Date | null;
	isBetaUser: boolean;
	isTrialing: boolean;
}

// A past-due account still has a subscription. It needs the portal, even though
// the subscription RPC reports that it no longer has active access.
export function getCheckoutAction(
	subscription: SubscriptionStatus | null,
	trial: { has_active_subscription: boolean } | null
): 'manage' | 'subscribe' | 'unavailable' {
	if (
		subscription?.hasActiveSubscription ||
		subscription?.subscriptionStatus === 'past_due' ||
		trial?.has_active_subscription
	)
		return 'manage';
	return subscription?.subscriptionStatus === 'free' ? 'subscribe' : 'unavailable';
}

interface UserSubscriptionRpcResponse {
	has_subscription: boolean;
	subscription_status: string;
	current_period_end: string | null;
	is_beta_user: boolean;
}

/**
 * Check if a user has an active subscription
 */
export async function checkUserSubscription(
	supabase: SupabaseClient,
	userId: string
): Promise<SubscriptionStatus> {
	// If Stripe is not enabled, everyone has access
	if (!isStripeEnabled()) {
		return {
			hasActiveSubscription: true,
			subscriptionStatus: 'free_access',
			currentPeriodEnd: null,
			isBetaUser: false,
			isTrialing: false
		};
	}

	try {
		// Check subscription status using the database function
		const { data, error } = await supabase
			.rpc('get_user_subscription_status', { user_uuid: userId })
			.single();

		if (error || !data) {
			console.error('Error checking subscription:', error);
			return {
				hasActiveSubscription: false,
				subscriptionStatus: 'error',
				currentPeriodEnd: null,
				isBetaUser: false,
				isTrialing: false
			};
		}

		// Type cast the RPC response
		const rpcData = data as UserSubscriptionRpcResponse;

		return {
			hasActiveSubscription: rpcData.has_subscription,
			subscriptionStatus: rpcData.subscription_status,
			currentPeriodEnd: rpcData.current_period_end
				? new Date(rpcData.current_period_end)
				: null,
			isBetaUser: rpcData.is_beta_user,
			isTrialing: rpcData.subscription_status === 'trialing'
		};
	} catch (error) {
		console.error('Error checking subscription:', error);
		return {
			hasActiveSubscription: false,
			subscriptionStatus: 'error',
			currentPeriodEnd: null,
			isBetaUser: false,
			isTrialing: false
		};
	}
}
