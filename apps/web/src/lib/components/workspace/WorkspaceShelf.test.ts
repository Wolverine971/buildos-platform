// apps/web/src/lib/components/workspace/WorkspaceShelf.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WorkspaceShelf from './WorkspaceShelf.svelte';
import type { LooseItem, WorkspaceHome } from './workspace-model';

function item(id: string, kind: LooseItem['kind'], title: string): LooseItem {
	return {
		id,
		entity: kind === 'task' ? 'task' : 'document',
		kind,
		title,
		excerpt: null,
		created_at: '2026-12-01T12:00:00Z',
		updated_at: '2026-12-01T12:00:00Z'
	} as LooseItem;
}

function renderShelf(items: LooseItem[]) {
	const home: WorkspaceHome = {
		workspaceId: 'ws-1',
		items,
		suggestions: [],
		totals: { notes: 0, docs: 0, tasks: 0 }
	};
	const onRefreshSuggestions = vi.fn();
	render(WorkspaceShelf, {
		props: {
			home,
			projectsById: new Map(),
			freshIds: new Set<string>(),
			busyIds: new Set<string>(),
			onOpen: vi.fn(),
			onMove: vi.fn(),
			onFile: vi.fn(),
			onDismiss: vi.fn(),
			onStartProject: vi.fn(),
			onComplete: vi.fn(),
			onRefreshSuggestions
		}
	});
	return { onRefreshSuggestions };
}

describe('WorkspaceShelf', () => {
	afterEach(() => cleanup());

	it('keeps the rare actions behind one ⋯ menu beside the filters', async () => {
		const { onRefreshSuggestions } = renderShelf([
			item('a', 'note', 'Meme idea'),
			item('b', 'task', 'Pay property taxes'),
			item('c', 'task', 'Renew insurance')
		]);

		expect(screen.getByRole('heading', { name: 'Unsorted 3' })).toBeTruthy();
		// No loose buttons on their own row any more.
		expect(screen.queryByRole('button', { name: /Suggest homes/ })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Select' })).toBeNull();

		const more = screen.getByRole('button', { name: 'More actions for unsorted items' });
		await fireEvent.click(more);
		expect(more.getAttribute('aria-expanded')).toBe('true');

		await fireEvent.click(screen.getByRole('menuitem', { name: /Suggest where these go/ }));
		expect(onRefreshSuggestions).toHaveBeenCalledOnce();
		expect(screen.queryByRole('menu')).toBeNull();

		await fireEvent.click(more);
		await fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
		expect(screen.queryByRole('menu')).toBeNull();

		await fireEvent.click(more);
		await fireEvent.click(screen.getByRole('menuitem', { name: /Select items/ }));
		expect(screen.getByRole('button', { name: /Start a project/ })).toBeTruthy();
	});

	it('says plainly what the empty panel is for', () => {
		renderShelf([]);
		expect(screen.getByText(/Nothing unsorted/)).toBeTruthy();
		expect(screen.queryByText(/Jot a thought above/)).toBeNull();
	});
});
