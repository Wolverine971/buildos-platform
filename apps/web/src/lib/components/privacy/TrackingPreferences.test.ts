// apps/web/src/lib/components/privacy/TrackingPreferences.test.ts
// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ page: { url: new URL('https://build-os.com/today') } }));
vi.mock('$app/state', () => nav);
// jsdom has no ResizeObserver; the bar measures itself with bind:clientHeight.
globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;

import TrackingPreferences from './TrackingPreferences.svelte';
import { TRACKING_PREFERENCES_OPEN_EVENT } from '$lib/services/tracking-consent';

function at(path: string) {
	nav.page.url = new URL(`https://build-os.com${path}`);
}

describe('TrackingPreferences first-visit bar', () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
	});
	afterEach(() => cleanup());

	it('shows on Today when no choice has been made', () => {
		at('/today');
		render(TrackingPreferences);
		expect(screen.getByRole('button', { name: 'Necessary only' })).toBeInTheDocument();
	});

	it.each(['/auth/register', '/auth/login', '/onboarding', '/invites/abc', '/join/abc'])(
		'waits on %s so it cannot cover the sign-up buttons',
		(path) => {
			at(path);
			render(TrackingPreferences);
			expect(screen.queryByRole('button', { name: 'Necessary only' })).toBeNull();
			expect(document.documentElement.style.getPropertyValue('--consent-bar-space')).toBe('');
		}
	);

	it('stays away for the rest of a visit that came through an invite', () => {
		at('/invites/abc');
		const first = render(TrackingPreferences);
		first.unmount();
		at('/?open=project:p1&joined=1');
		render(TrackingPreferences);
		expect(screen.queryByRole('button', { name: 'Necessary only' })).toBeNull();
	});

	it('still opens the full panel there when someone asks for it', async () => {
		at('/auth/register');
		render(TrackingPreferences);
		window.dispatchEvent(new Event(TRACKING_PREFERENCES_OPEN_EVENT));
		flushSync();
		expect(await screen.findByRole('checkbox', { name: /analytics/i })).toBeInTheDocument();
	});
});
