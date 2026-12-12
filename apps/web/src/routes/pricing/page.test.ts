// apps/web/src/routes/pricing/page.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, expect, it, vi } from 'vitest';
import Pricing from './+page.svelte';
import type { PageData } from './$types';

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

function showPricing(options: Partial<PageData>) {
	render(Pricing, {
		props: {
			data: {
				user: { id: 'test' },
				stripeEnabled: false,
				trialStatus: null,
				hasActiveSubscription: false,
				billingUnavailable: false,
				...options
			} as PageData
		}
	});
}

it('sends an existing account back to the workspace when billing is off', () => {
	showPricing({});
	expect(screen.getByRole('link', { name: 'Open workspace' })).toHaveAttribute('href', '/');
	expect(screen.queryByText('Create free account')).toBeNull();
});

it('offers registration to signed-out readers', () => {
	showPricing({ user: null });
	for (const link of screen.getAllByRole('link', { name: 'Create free account' })) {
		expect(link).toHaveAttribute('href', '/auth/register');
	}
});

it('links subscribers to their settings and never offers registration', () => {
	showPricing({ stripeEnabled: true, hasActiveSubscription: true });
	expect(screen.getByRole('link', { name: 'Manage subscription' })).toHaveAttribute(
		'href',
		'/profile?tab=billing'
	);
	expect(screen.queryByRole('link', { name: /trial/i })).toBeNull();
});

it('does not offer checkout if subscription status is unknown', () => {
	showPricing({ stripeEnabled: true, billingUnavailable: true });
	expect(screen.getByRole('alert')).toHaveTextContent('Could not verify');
	expect(screen.queryByRole('button', { name: /subscribe/i })).toBeNull();
});

it('labels the paid action and lets someone retry if checkout has no URL', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ success: true, data: {} }))
	);
	showPricing({ stripeEnabled: true });
	const subscribe = screen.getByRole('button', { name: 'Subscribe to Pro' });
	await fireEvent.click(subscribe);
	expect(await screen.findByRole('alert')).toHaveTextContent('Could not open checkout');
	expect(subscribe).toBeEnabled();
});
