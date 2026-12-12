// apps/web/src/routes/pricing/page.server.test.ts
import { beforeEach, expect, it, vi } from 'vitest';
import { load } from './+page.server';

const mocks = vi.hoisted(() => ({ enabled: vi.fn(), subscription: vi.fn() }));
vi.mock('$lib/services/stripe-service', () => ({ StripeService: { isEnabled: mocks.enabled } }));
vi.mock('$lib/utils/subscription', () => ({ checkUserSubscription: mocks.subscription }));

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
	expect(await result).toMatchObject({ stripeEnabled: enabled, hasActiveSubscription: false });
	expect(rpc).not.toHaveBeenCalled();
	expect(mocks.subscription).not.toHaveBeenCalled();
});

it('distinguishes an unavailable subscription check from an account eligible for checkout', async () => {
	mocks.enabled.mockReturnValue(true);
	mocks.subscription.mockResolvedValueOnce({
		hasActiveSubscription: false,
		subscriptionStatus: 'error'
	});
	const { result } = pricingRequest(true);
	expect(await result).toMatchObject({ billingUnavailable: true });
});
