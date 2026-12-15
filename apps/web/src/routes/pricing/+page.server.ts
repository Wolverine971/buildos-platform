// apps/web/src/routes/pricing/+page.server.ts
import type { PageServerLoad } from './$types';
import { PRO_AUTO_UPGRADE_NOTICE } from '$lib/server/consumption-billing';
import { isStripeEnabled } from '$lib/server/stripe-config';
import { checkUserSubscription, getCheckoutAction } from '$lib/utils/subscription';

export const load: PageServerLoad = async ({ locals: { supabase, safeGetSession } }) => {
	const { user } = await safeGetSession();
	const stripeEnabled = isStripeEnabled();
	if (!user || !stripeEnabled) {
		return {
			user,
			stripeEnabled,
			autoUpgradeNotice: stripeEnabled ? PRO_AUTO_UPGRADE_NOTICE : null,
			checkoutAction: null,
			trialStatus: null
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
		autoUpgradeNotice: PRO_AUTO_UPGRADE_NOTICE,
		checkoutAction: getCheckoutAction(subscription, trial.data),
		trialStatus: trial.data
	};
};
