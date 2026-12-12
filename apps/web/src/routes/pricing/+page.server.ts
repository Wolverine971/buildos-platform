// apps/web/src/routes/pricing/+page.server.ts
import type { PageServerLoad } from './$types';
import { StripeService } from '$lib/services/stripe-service';
import { checkUserSubscription } from '$lib/utils/subscription';

export const load: PageServerLoad = async ({ locals: { supabase, safeGetSession } }) => {
	const { user } = await safeGetSession();
	const stripeEnabled = StripeService.isEnabled();
	if (!user || !stripeEnabled) {
		return {
			user,
			stripeEnabled,
			hasActiveSubscription: false,
			trialStatus: null,
			billingUnavailable: false
		};
	}

	// Recheck before offering checkout. The layout's cached status can predate a purchase.
	const [subscription, trial] = await Promise.all([
		checkUserSubscription(supabase, user.id),
		supabase.rpc('get_user_trial_status', { p_user_id: user.id }).single()
	]);
	return {
		user,
		stripeEnabled,
		hasActiveSubscription: subscription.hasActiveSubscription,
		trialStatus: trial.data,
		billingUnavailable: subscription.subscriptionStatus === 'error'
	};
};
