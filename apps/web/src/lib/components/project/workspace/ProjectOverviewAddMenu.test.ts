// apps/web/src/lib/components/project/workspace/ProjectOverviewAddMenu.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ProjectOverviewAddMenu from './ProjectOverviewAddMenu.svelte';

afterEach(() => cleanup());

describe('ProjectOverviewAddMenu', () => {
	it.each([false, true])(
		'lists the five kinds and adds the picked one (quiet: %s)',
		async (quiet) => {
			const onAdd = vi.fn();
			render(ProjectOverviewAddMenu, { props: { onAdd, quiet } });

			await fireEvent.click(screen.getByRole('button', { name: 'Add to this project' }));
			await tick();
			const menu = screen.getByRole('menu', { name: 'Add to this project' });
			expect(
				within(menu)
					.getAllByRole('menuitem')
					.map((item) => item.textContent?.trim())
			).toEqual(['Task', 'Goal', 'Plan', 'Milestone', 'Risk']);
			expect(document.activeElement?.textContent?.trim()).toBe('Task');

			await fireEvent.click(within(menu).getByRole('menuitem', { name: 'Goal' }));
			await tick();
			expect(onAdd).toHaveBeenCalledWith('goal');
			expect(screen.queryByRole('menu')).toBeNull();
		}
	);

	it('closes on Esc and gives focus back to the button', async () => {
		render(ProjectOverviewAddMenu, { props: { onAdd: vi.fn() } });
		const trigger = screen.getByRole('button', { name: 'Add to this project' });
		await fireEvent.click(trigger);
		await tick();
		await fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
		await tick();
		expect(screen.queryByRole('menu')).toBeNull();
		expect(document.activeElement).toBe(trigger);
	});
});
