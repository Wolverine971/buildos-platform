// apps/web/src/routes/billing/activate/page.test.ts
// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/svelte';
import { afterEach, expect, it, vi } from 'vitest';
import { goto } from '$app/navigation';
import type { PageData } from './$types';
import Activate from './+page.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

function showActivation(
	checkoutAction: PageData['checkoutAction'],
	paymentState: string | null = null
) {
	return render(Activate, {
		props: {
			data: {
				checkoutAction,
				paymentState,
				billingContext: { isReadOnly: true }
			} as PageData
		}
	});
}

function context(active: boolean, frozen: boolean | null) {
	return Response.json({
		success: true,
		data: {
			subscription: { hasActiveSubscription: active },
			consumptionGate: frozen === null ? null : { is_frozen: frozen }
		}
	});
}

it('offers billing settings instead of another checkout for an existing subscription', () => {
	showActivation('manage');
	expect(screen.queryByRole('button', { name: 'Activate Pro' })).toBeNull();
	expect(screen.getByRole('link', { name: 'Billing settings' })).toHaveAttribute(
		'href',
		'/profile?tab=billing'
	);
});

it('redirects after a payment only once the subscription is active and the workspace is unfrozen', async () => {
	vi.useFakeTimers();
	const request = vi
		.fn()
		.mockResolvedValueOnce(context(false, false))
		.mockResolvedValueOnce(context(true, null))
		.mockResolvedValueOnce(context(true, true))
		.mockResolvedValueOnce(context(true, false));
	vi.stubGlobal('fetch', request);
	showActivation('subscribe', 'success');
	expect(screen.queryByRole('button', { name: 'Activate Pro' })).toBeNull();
	await vi.advanceTimersByTimeAsync(5000);
	expect(goto).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(4000);
	expect(goto).toHaveBeenCalledExactlyOnceWith('/?billing=activated', { replaceState: true });
	expect(request).toHaveBeenCalledTimes(4);
});

it('avoids overlapping polls and ignores a late result after the user leaves', async () => {
	vi.useFakeTimers();
	let finish!: (response: Response) => void;
	const request = vi.fn(
		(_url: string, _options: RequestInit) =>
			new Promise<Response>((resolve) => (finish = resolve))
	);
	vi.stubGlobal('fetch', request);
	const view = showActivation('subscribe', 'success');
	await vi.advanceTimersByTimeAsync(5000);
	expect(request).toHaveBeenCalledOnce();
	await view.unmount();
	expect(request.mock.calls[0]![1].signal?.aborted).toBe(true);
	finish(context(true, false));
	await vi.advanceTimersByTimeAsync(3000);
	expect(goto).not.toHaveBeenCalled();
	expect(request).toHaveBeenCalledOnce();
});

it('ends the pending state even if the billing request never resolves', async () => {
	vi.useFakeTimers();
	const request = vi.fn((_url: string, _options: RequestInit) => new Promise<Response>(() => {}));
	vi.stubGlobal('fetch', request);
	showActivation('subscribe', 'success');
	await vi.advanceTimersByTimeAsync(30000);
	expect(request.mock.calls[0]![1].signal?.aborted).toBe(true);
	expect(screen.getByRole('status')).toHaveTextContent('Activation is still pending');
	expect(screen.queryByRole('button', { name: 'Activate Pro' })).toBeNull();
});
