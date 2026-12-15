// apps/web/src/routes/pricing/page.server.test.ts
import { beforeEach, expect, it, vi } from 'vitest';
import { load } from './+page.server';

const mocks = vi.hoisted(() => ({ enabled: vi.fn(), subscription: vi.fn() }));
vi.mock('$lib/server/stripe-config', () => ({ isStripeEnabled: mocks.enabled }));
vi.mock('$lib/utils/subscription', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/utils/subscription')>()),
	checkUserSubscription: mocks.subscription
}));

beforeEach(() => {
	vi.clearAllMocks();
});

function pricingRequest(signedIn: boolean) {
	const rpc = vi.fn(() => ({ single: async () => ({ data: null }) }));
	const event = {
		locals: {
			supabase: { rpc },
			safeGetSession: async () => ({ user: signedIn ? { id: 'test' } : null })
		}
	};
	return { rpc, result: load(event as never) };
}

it.each([
	[false, true],
	[true, false]
])('skips billing reads with Stripe %s and signed-in %s', async (enabled, signedIn) => {
	mocks.enabled.mockReturnValue(enabled);
	const { rpc, result } = pricingRequest(signedIn);
	expect(await result).toMatchObject({ stripeEnabled: enabled, checkoutAction: null });
	expect(rpc).not.toHaveBeenCalled();
	expect(mocks.subscription).not.toHaveBeenCalled();
});

it.each([
	['error', 'unavailable'],
	['past_due', 'manage'],
	['trialing', 'manage'],
	['active', 'manage'],
	['free', 'subscribe']
])('chooses the correct billing action for %s', async (subscriptionStatus, checkoutAction) => {
	mocks.enabled.mockReturnValue(true);
	mocks.subscription.mockResolvedValueOnce({
		hasActiveSubscription: ['active', 'trialing'].includes(subscriptionStatus),
		subscriptionStatus
	});
	const { result } = pricingRequest(true);
	expect(await result).toMatchObject({ checkoutAction });
});
