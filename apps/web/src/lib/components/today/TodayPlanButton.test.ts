// apps/web/src/lib/components/today/TodayPlanButton.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TodayPlanButton from './TodayPlanButton.svelte';

afterEach(() => {
	cleanup();
});

describe('TodayPlanButton', () => {
	it('is one "Plan my day" button with the other ways in under its arrow', async () => {
		const onPlan = vi.fn();
		const layout = vi.fn();
		const closeOut = vi.fn();
		render(TodayPlanButton, {
			props: {
				onPlan,
				options: [
					{ key: 'layout', label: 'Lay it out', pressed: false, onSelect: layout },
					{ key: 'close-out', label: 'Close out the day', onSelect: closeOut }
				]
			}
		});

		await fireEvent.click(screen.getByRole('button', { name: 'Plan my day' }));
		expect(onPlan).toHaveBeenCalledOnce();
		expect(screen.queryByRole('menu')).toBeNull();

		const arrow = screen.getByRole('button', { name: 'Other ways to plan' });
		await fireEvent.click(arrow);
		expect(arrow).toHaveAttribute('aria-expanded', 'true');
		await fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /Lay it out/ }));
		expect(layout).toHaveBeenCalledOnce();
		expect(screen.queryByRole('menu')).toBeNull();

		await fireEvent.click(arrow);
		await fireEvent.click(screen.getByRole('menuitem', { name: /Close out the day/ }));
		expect(closeOut).toHaveBeenCalledOnce();
	});

	it('moves focus into the menu, walks it with the arrow keys, and closes it like a menu', async () => {
		const options = [
			{ key: 'layout', label: 'Lay it out', pressed: false, onSelect: vi.fn() },
			{ key: 'close-out', label: 'Close out the day', onSelect: vi.fn() }
		];
		const { rerender } = render(TodayPlanButton, { props: { onPlan: vi.fn(), options } });
		const arrow = screen.getByRole('button', { name: 'Other ways to plan' });

		await fireEvent.click(arrow);
		const layout = screen.getByRole('menuitemcheckbox', { name: /Lay it out/ });
		const closeOut = screen.getByRole('menuitem', { name: /Close out the day/ });
		expect(layout).toHaveFocus();
		const menu = screen.getByRole('menu');
		await fireEvent.keyDown(menu, { key: 'ArrowDown' });
		expect(closeOut).toHaveFocus();
		await fireEvent.keyDown(menu, { key: 'ArrowDown' });
		expect(layout).toHaveFocus();
		await fireEvent.keyDown(menu, { key: 'ArrowUp' });
		expect(closeOut).toHaveFocus();

		// Escape closes it and hands focus back to the arrow.
		await fireEvent.keyDown(menu, { key: 'Escape' });
		expect(screen.queryByRole('menu')).toBeNull();
		expect(arrow).toHaveFocus();

		// Tabbing away closes it.
		const outside = document.createElement('button');
		document.body.append(outside);
		await fireEvent.click(arrow);
		await fireEvent.focusOut(screen.getByRole('menuitemcheckbox', { name: /Lay it out/ }), {
			relatedTarget: outside
		});
		expect(screen.queryByRole('menu')).toBeNull();

		// A click elsewhere closes it.
		await fireEvent.click(arrow);
		await fireEvent.pointerDown(outside);
		expect(screen.queryByRole('menu')).toBeNull();
		outside.remove();

		// An emptied list leaves nothing open to come back stale.
		await fireEvent.click(arrow);
		expect(screen.getByRole('menu')).toBeInTheDocument();
		await rerender({ onPlan: vi.fn(), options: [] });
		expect(screen.queryByRole('button', { name: 'Other ways to plan' })).toBeNull();
		await rerender({ onPlan: vi.fn(), options });
		expect(screen.queryByRole('menu')).toBeNull();
		expect(screen.getByRole('button', { name: 'Other ways to plan' })).toHaveAttribute(
			'aria-expanded',
			'false'
		);
	});

	it('has no arrow when there are no other ways in', () => {
		render(TodayPlanButton, { props: { onPlan: vi.fn(), quiet: true } });
		expect(screen.getByRole('button', { name: 'Plan my day' })).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Other ways to plan' })).toBeNull();
	});
});
