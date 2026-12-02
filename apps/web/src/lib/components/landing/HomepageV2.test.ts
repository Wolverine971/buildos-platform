// apps/web/src/lib/components/landing/HomepageV2.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { captureEvent } from '$lib/services/posthog';
import HomepageV2 from './HomepageV2.svelte';
// Compile the real workspace during collection so the retry test times only loading and rendering.
import './public-project-preview/PublicProjectView.svelte';

vi.mock('$lib/services/posthog', () => ({ captureEvent: vi.fn() }));

const observers = new Map<Element, (ratios: number[]) => void>();

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal(
		'IntersectionObserver',
		class {
			private targets = new Set<Element>();
			constructor(private notify: (entries: Partial<IntersectionObserverEntry>[]) => void) {}
			observe(target: Element) {
				this.targets.add(target);
				observers.set(target, (ratios) =>
					this.notify(
						ratios.map((ratio) => ({
							target,
							intersectionRatio: ratio,
							isIntersecting: ratio > 0
						}))
					)
				);
			}
			disconnect() {
				for (const target of this.targets) observers.delete(target);
				this.targets.clear();
			}
		}
	);
});

afterEach(() => {
	cleanup();
	observers.clear();
	vi.restoreAllMocks();
	vi.clearAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

function intersect(target: Element, ...ratios: number[]) {
	const notify = observers.get(target);
	if (notify) flushSync(() => notify(ratios));
}

it('pauses offscreen and in a hidden tab, then resumes the visible scene on return', async () => {
	const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
	render(HomepageV2);
	const demo = screen.getByRole('region', { name: 'How BuildOS works, in four steps' });
	const first = screen.getByRole('button', { name: /You type/ });
	const second = screen.getByRole('button', { name: /It builds/ });
	const advanceScene = () => vi.advanceTimersByTimeAsync(6200);

	intersect(demo);
	intersect(demo, 0.1);
	await advanceScene();
	expect(first).toHaveAttribute('aria-current', 'step');
	intersect(demo, 0.5);
	visibility.mockReturnValue('hidden');
	await fireEvent(document, new Event('visibilitychange'));
	await advanceScene();
	expect(first).toHaveAttribute('aria-current', 'step');
	visibility.mockReturnValue('visible');
	await fireEvent(document, new Event('visibilitychange'));
	await advanceScene();
	expect(second).toHaveAttribute('aria-current', 'step');
});

it('shows the full note when the first scene is selected manually and stays paused', async () => {
	render(HomepageV2);
	intersect(screen.getByRole('region', { name: 'How BuildOS works, in four steps' }), 1);
	await fireEvent.click(screen.getByRole('button', { name: /It builds/ }));
	await fireEvent.click(screen.getByRole('button', { name: /You type/ }));
	expect(screen.getByText(/I want beta readers lined up by August/)).toBeVisible();
	await vi.advanceTimersByTimeAsync(6200);
	expect(screen.getByRole('button', { name: /You type/ })).toHaveAttribute(
		'aria-current',
		'step'
	);
});

it('records a homepage section once when at least forty percent enters view', () => {
	render(HomepageV2);
	const section = screen
		.getByRole('heading', { name: 'What happens with your Google data' })
		.closest('section')!;
	intersect(section);
	intersect(section, 0.1);
	expect(captureEvent).not.toHaveBeenCalled();
	intersect(section, 0.2, 0.4);
	intersect(section, 0.7);
	expect(captureEvent).toHaveBeenCalledExactlyOnceWith('homepage_section_viewed', {
		section: 'google',
		section_order: 4,
		sections_total: 5
	});
});

it('retries the example workspace when reopened after a failed component download', async () => {
	vi.useRealTimers();
	vi.stubGlobal('scrollTo', vi.fn());
	vi.doMock('./public-project-preview/PublicProjectView.svelte', () => {
		throw new Error('Component download failed');
	});
	render(HomepageV2);
	const open = screen.getByRole('button', { name: 'Explore the example workspace' });
	try {
		await fireEvent.click(open);
		await vi.dynamicImportSettled();
		expect(
			screen.getByText("Couldn't load the example workspace. Close this and try again.")
		).toBeVisible();
	} finally {
		vi.doUnmock('./public-project-preview/PublicProjectView.svelte');
	}
	vi.stubGlobal(
		'fetch',
		vi.fn().mockResolvedValue(
			Response.json({
				success: true,
				data: { projects: [{ id: 'book', name: 'Fading Crown', featured: true }] }
			})
		)
	);
	await fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
	await fireEvent.click(open);
	await vi.dynamicImportSettled();
	expect(await screen.findByRole('button', { name: 'Fading Crown' })).toBeVisible();
});
