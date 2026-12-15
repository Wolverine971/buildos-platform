// apps/web/src/lib/components/profile/BillingTab.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, expect, it, vi } from 'vitest';
import BillingTab from './BillingTab.svelte';
import { toastService } from '$lib/stores/toast.store';
import type { PageServerData } from '../../../routes/profile/$types';

vi.mock('$lib/stores/toast.store', () => ({ toastService: { error: vi.fn() } }));
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

it('distinguishes a failed lookup from having no subscription', () => {
	render(BillingTab, { props: { subscriptionDetails: null, unavailable: true } });
	expect(screen.getByRole('alert')).toHaveTextContent('Could not load');
	expect(screen.queryByText('Upgrade to Pro')).toBeNull();
});

it('opens the URL from the portal API, and recovers from a failed request', async () => {
	const subscriptionDetails = {
		subscription: {
			status: 'active',
			subscription_plans: { name: 'Pro', price_cents: 2000, billing_interval: 'month' }
		},
		invoices: []
	} as unknown as PageServerData['subscriptionDetails'];
	const request = vi
		.fn()
		.mockResolvedValueOnce(Response.json({ success: false }, { status: 503 }))
		.mockResolvedValueOnce(Response.json({ success: true, data: { url: '#portal-session' } }));
	vi.stubGlobal('fetch', request);
	render(BillingTab, { props: { subscriptionDetails } });
	expect(screen.getByText('$20.00')).toBeInTheDocument();
	const manage = screen.getByRole('button', { name: 'Manage subscription' });
	await fireEvent.click(manage);
	expect(request).toHaveBeenCalledWith('/api/stripe/portal', { method: 'POST' });
	await waitFor(() => expect(toastService.error).toHaveBeenCalledOnce());
	expect(manage).toBeEnabled();
	await fireEvent.click(manage);
	await waitFor(() => expect(window.location.hash).toBe('#portal-session'));
	window.history.replaceState(null, '', window.location.pathname);
});

it('keeps the portal accessible if payment history cannot be retrieved', () => {
	render(BillingTab, {
		props: {
			subscriptionDetails: {
				subscription: {
					id: 'sub',
					created_at: null,
					current_period_end: null,
					status: 'past_due',
					subscription_plans: null
				},
				invoices: null
			}
		}
	});
	expect(screen.getByRole('alert')).toHaveTextContent('Payment history is unavailable');
	expect(screen.getByText('Past due')).toBeInTheDocument();
	expect(screen.getByRole('button', { name: 'Manage subscription' })).toBeEnabled();
});
