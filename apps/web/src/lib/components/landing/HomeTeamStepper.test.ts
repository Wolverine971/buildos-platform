// apps/web/src/lib/components/landing/HomeTeamStepper.test.ts
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import HomeTeamStepper from './HomeTeamStepper.svelte';

let notify: ((entries: Partial<IntersectionObserverEntry>[]) => void) | null = null;

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal(
		'IntersectionObserver',
		class {
			constructor(cb: (entries: Partial<IntersectionObserverEntry>[]) => void) {
				notify = cb;
			}
			observe() {}
			disconnect() {}
		}
	);
	vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
	vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

const step = (name: RegExp) => screen.getByRole('button', { name });

it('plays the three steps while on screen', async () => {
	render(HomeTeamStepper);
	await act(() => notify?.([{ isIntersecting: true }]));
	expect(step(/^Invite your friends Share/)).toHaveAttribute('aria-pressed', 'false');
	await act(() => vi.advanceTimersByTime(3200));
	expect(step(/^Invite your friends Share/)).toHaveAttribute('aria-pressed', 'true');
	await act(() => vi.advanceTimersByTime(3200));
	expect(step(/Invite your agents/)).toHaveAttribute('aria-pressed', 'true');
});

it('holds the step someone picks and offers that step’s next move', async () => {
	render(HomeTeamStepper);
	await act(() => notify?.([{ isIntersecting: true }]));
	await fireEvent.click(step(/Invite your friends’ agents/));
	await act(() => vi.advanceTimersByTime(20000));
	expect(step(/Invite your friends’ agents/)).toHaveAttribute('aria-pressed', 'true');
	expect(screen.getByRole('link', { name: /See how agents connect/ })).toHaveAttribute('href', '/integrations');
	await fireEvent.click(step(/^Invite your friends Share/));
	expect(screen.getByRole('link', { name: /Start a project and invite them/ })).toHaveAttribute('href', '/auth/register');
});
