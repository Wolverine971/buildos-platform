// apps/web/src/routes/billing/activate/+page.server.ts
import type { PageServerLoad } from './$types';
import { redirect } from '@sveltejs/kit';
import { PRO_AUTO_UPGRADE_NOTICE } from '$lib/server/consumption-billing';
import { isStripeEnabled } from '$lib/server/stripe-config';
import { fetchBillingContext } from '$lib/server/billing-context';
import { getCheckoutAction } from '$lib/utils/subscription';

export const load: PageServerLoad = async ({ locals: { safeGetSession, supabase }, url }) => {
	const { user } = await safeGetSession();

	if (!user) {
		const returnTo = encodeURIComponent('/billing/activate');
		throw redirect(303, `/auth/login?redirect=${returnTo}`);
	}

	const stripeEnabled = isStripeEnabled();
	if (!stripeEnabled) {
		throw redirect(303, '/pricing');
	}

	// The fresh context includes both subscription checks. A second read can disagree
	// with the first one while a checkout webhook is being processed.
	const billingContext = await fetchBillingContext(supabase, user.id, stripeEnabled, {
		consumptionGateMode: 'evaluate'
	});

	return {
		paymentState: url.searchParams.get('payment'),
		autoUpgradeNotice: PRO_AUTO_UPGRADE_NOTICE,
		checkoutAction: getCheckoutAction(billingContext.subscription, billingContext.trialStatus),
		billingContext
	};
};
