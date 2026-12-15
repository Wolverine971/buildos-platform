// apps/web/src/routes/profile/profile-page.server.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const isFeatureEnabled = vi.fn();

vi.mock('$lib/utils/feature-flags', () => ({
	FEATURE_KEYS: { cyclesProfileSettings: 'cycles.profile_settings' },
	isFeatureEnabled
}));

vi.mock('$lib/server/stripe-config', () => ({ isStripeEnabled: vi.fn(() => false) }));

function singleRowQuery(data: unknown) {
	const query = {
		select: vi.fn(),
		eq: vi.fn(),
		single: vi.fn(async () => ({ data, error: null }))
	};
	query.select.mockReturnValue(query);
	query.eq.mockReturnValue(query);
	return query;
}

function eventFor(tab: string | null) {
	const userContextQuery = singleRowQuery(null);
	const userQuery = singleRowQuery({
		onboarding_completed_at: '2026-01-01T00:00:00.000Z',
		is_admin: false,
		voice_narration_enabled: false
	});
	const supabase = {
		from: vi.fn((table: string) => {
			if (table === 'user_context') return userContextQuery;
			if (table === 'users') return userQuery;
			throw new Error(`Unexpected table: ${table}`);
		})
	};
	const address = new URL('https://build-os.com/profile');
	if (tab) address.searchParams.set('tab', tab);

	// SvelteKit re-runs a load whenever a query parameter it read outside `untrack` changes.
	// `trackedReads` counts those reads.
	let untracking = false;
	let trackedReads = 0;
	const url = new Proxy(address, {
		get(target, key) {
			if (key === 'searchParams' && !untracking) trackedReads += 1;
			const value = Reflect.get(target, key);
			return typeof value === 'function' ? value.bind(target) : value;
		}
	});

	return {
		trackedReads: () => trackedReads,
		untrack: <T>(read: () => T): T => {
			untracking = true;
			try {
				return read();
			} finally {
				untracking = false;
			}
		},
		locals: {
			safeGetSession: vi.fn(async () => ({
				user: {
					id: 'user-1',
					email: 'user@example.com',
					onboarding_completed_at: '2026-01-01T00:00:00.000Z'
				}
			})),
			supabase
		},
		url
	};
}

describe('profile Settings server load', () => {
	beforeEach(() => {
		isFeatureEnabled.mockReset();
	});

	it('falls back to Account when an unflagged user requests Cycles', async () => {
		isFeatureEnabled.mockResolvedValue(false);
		const { load } = await import('./+page.server');
		const result = await load(eventFor('cycles') as never);

		expect(result.activeTab).toBe('account');
		expect(result.cyclesProfileEnabled).toBe(false);
		expect(result.cyclesExecutionAuthority).toBe('preview');
	});

	it('allows a flagged user to deep-link to the read-only Cycles preview', async () => {
		isFeatureEnabled.mockResolvedValue(true);
		const { load } = await import('./+page.server');
		const result = await load(eventFor('cycles') as never);

		expect(result.activeTab).toBe('cycles');
		expect(result.cyclesProfileEnabled).toBe(true);
		expect(result.cyclesExecutionAuthority).toBe('preview');
	});

	it('keeps Brief Settings valid and rejects unknown destinations', async () => {
		isFeatureEnabled.mockResolvedValue(false);
		const { load } = await import('./+page.server');
		const briefs = await load(eventFor('briefs') as never);
		const unknown = await load(eventFor('coordinator') as never);

		expect(briefs.activeTab).toBe('briefs');
		expect(unknown.activeTab).toBe('account');
	});

	it('does not depend on the tab in the address, so a tab click reloads nothing', async () => {
		isFeatureEnabled.mockResolvedValue(false);
		const { load } = await import('./+page.server');
		const event = eventFor('briefs');

		const result = await load(event as never);

		expect(result.activeTab).toBe('briefs');
		expect(event.trackedReads()).toBe(0);
	});
});

it('retains the subscription when invoice history is unavailable', async () => {
	const { isStripeEnabled } = await import('$lib/server/stripe-config');
	vi.mocked(isStripeEnabled).mockReturnValueOnce(true);
	const { load } = await import('./+page.server');
	const event = eventFor('billing');
	const subscription = { id: 'sub-1', status: 'past_due', subscription_plans: null };
	const query = {
		select: vi.fn().mockReturnThis(),
		eq: vi.fn().mockReturnThis(),
		order: vi.fn().mockReturnThis(),
		limit: vi.fn().mockReturnThis(),
		maybeSingle: vi.fn().mockResolvedValue({ data: subscription, error: null })
	};
	const invoices = {
		...query,
		limit: vi.fn().mockResolvedValue({ data: null, error: { message: 'offline' } })
	};
	const from = event.locals.supabase.from;
	const result = await load({
		...event,
		locals: {
			...event.locals,
			supabase: {
				from: (table: string) => {
					if (table === 'customer_subscriptions') return query;
					if (table === 'invoices') return invoices;
					return from(table);
				}
			}
		}
	} as never);
	expect(result.activeTab).toBe('billing');
	expect(result.billingUnavailable).toBe(false);
	expect(result.subscriptionDetails).toEqual({ subscription, invoices: null });
	expect(invoices.eq).toHaveBeenCalledWith('subscription_id', 'sub-1');
	expect(invoices.eq).toHaveBeenCalledWith('user_id', 'user-1');
});
