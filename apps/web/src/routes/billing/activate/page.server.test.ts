// apps/web/src/routes/billing/activate/page.server.test.ts
import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/stripe-config', () => ({ isStripeEnabled: () => true }));
vi.mock('$lib/server/billing-context', () => ({ fetchBillingContext: vi.fn() }));
import { fetchBillingContext } from '$lib/server/billing-context';

import { load } from './+page.server';

describe('/billing/activate load', () => {
	it('sends signed-out users to login with the redirect param login actually reads', async () => {
		const result = load({
			locals: {
				safeGetSession: vi.fn().mockResolvedValue({ user: null }),
				supabase: {}
			},
			url: new URL('http://localhost/billing/activate')
		} as any);

		await expect(result).rejects.toMatchObject({
			status: 303,
			location: '/auth/login?redirect=%2Fbilling%2Factivate'
		});
	});
});

it('uses the subscription from the fresh billing context when a payment is overdue', async () => {
	vi.mocked(fetchBillingContext).mockResolvedValueOnce({
		subscription: { subscriptionStatus: 'past_due', hasActiveSubscription: false },
		trialStatus: null,
		paymentWarnings: [],
		isReadOnly: true,
		consumptionGate: null
	});
	const result = await load({
		locals: {
			safeGetSession: async () => ({ user: { id: 'owner' } }),
			supabase: {}
		},
		url: new URL('http://localhost/billing/activate')
	} as never);
	expect(result).toMatchObject({ checkoutAction: 'manage' });
	expect(fetchBillingContext).toHaveBeenCalledOnce();
});
