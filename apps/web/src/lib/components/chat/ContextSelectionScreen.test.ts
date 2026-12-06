// apps/web/src/lib/components/chat/ContextSelectionScreen.test.ts
// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/svelte';
import ContextSelectionScreen from './ContextSelectionScreen.svelte';
import { clearChatProjectTilesCache, pickedProject } from './project-selector-browser';

function okJson(payload: Record<string, unknown>) {
	return Promise.resolve({
		ok: true,
		status: 200,
		json: async () => payload
	} as Response);
}

function project(overrides: Record<string, unknown>) {
	return {
		kind: 'project',
		state_key: 'active',
		type_key: 'project.product',
		task_count: 0,
		document_count: 1,
		updated_at: '2026-12-01T12:00:00Z',
		emoji: null,
		parent_project_id: null,
		signals: null,
		...overrides
	};
}

const DEFAULT_PROJECTS = [
	project({ id: 'workspace-1', name: 'Workspace', kind: 'workspace' }),
	project({ id: 'project-1', name: 'Apollo', emoji: ['🚀', '🌕'] }),
	project({ id: 'project-2', name: 'Hermes', state_key: 'planning' }),
	project({ id: 'project-3', name: 'Done Project', state_key: 'completed' }),
	project({ id: 'folder-1', name: 'Wayne Strategies' }),
	project({ id: 'child-1', name: 'Client A', parent_project_id: 'folder-1' }),
	project({ id: 'child-2', name: 'Client B', parent_project_id: 'folder-1' })
];

function serve(projects: unknown[]) {
	global.fetch = vi.fn(() => okJson({ success: true, data: { projects } })) as typeof fetch;
}

describe('ContextSelectionScreen', () => {
	beforeEach(() => {
		// The folder slides open through WAAPI; jsdom has none. Finish on the next macrotask.
		Object.defineProperty(Element.prototype, 'animate', {
			configurable: true,
			writable: true,
			value: vi.fn(() => {
				const animation = {
					cancel: vi.fn(),
					finished: Promise.resolve(),
					play: vi.fn(),
					pause: vi.fn(),
					currentTime: 0,
					onfinish: null as null | (() => void)
				};
				setTimeout(() => animation.onfinish?.(), 0);
				return animation;
			})
		});
		clearChatProjectTilesCache();
		serve(DEFAULT_PROJECTS);
		vi.clearAllMocks();
	});

	it('shows Everything, a person, New project and the project tiles on one screen', async () => {
		const onSelect = vi.fn();
		render(ContextSelectionScreen, { props: { onSelect } });

		expect(screen.getByRole('status', { name: /loading your projects/i })).toBeInTheDocument();
		await screen.findByText('What do you want to talk about?');

		expect(String((global.fetch as any).mock.calls[0][0])).toContain('/api/projects/summaries');
		expect(screen.getByRole('button', { name: /^everything/i })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: /a person or company/i })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: /^new project/i })).toBeInTheDocument();

		// Current projects are tiles; finished ones and the Workspace are not.
		expect(screen.getByRole('button', { name: 'Chat about Apollo' })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Chat about Hermes' })).toBeInTheDocument();
		expect(screen.queryByText('Done Project')).toBeNull();
		expect(screen.queryByRole('button', { name: /chat about workspace/i })).toBeNull();

		// One tap on a tile picks the project: no in-between project list.
		await fireEvent.click(screen.getByRole('button', { name: 'Chat about Apollo' }));
		expect(onSelect).toHaveBeenCalledWith(
			expect.objectContaining({
				contextType: 'project',
				entityId: 'project-1',
				label: 'Apollo'
			})
		);
		// The tapped tile rides along, so the next screen can grow out of it.
		expect(onSelect.mock.calls[0]?.[0].origin).toBeInstanceOf(HTMLElement);
		expect(pickedProject('project-1')?.emoji).toEqual(['🚀', '🌕']);
	});

	it('starts Workspace chat and project setup from their cards', async () => {
		const onSelect = vi.fn();
		render(ContextSelectionScreen, { props: { onSelect } });

		await fireEvent.click(await screen.findByRole('button', { name: /^everything/i }));
		expect(onSelect).toHaveBeenCalledWith(
			expect.objectContaining({ contextType: 'global', label: 'Workspace chat' })
		);

		await fireEvent.click(screen.getByRole('button', { name: /^new project/i }));
		expect(onSelect).toHaveBeenCalledWith(
			expect.objectContaining({ contextType: 'project_create', label: 'Create a project' })
		);
	});

	it('opens a folder in place, under its row, to its main project and the projects inside', async () => {
		const onSelect = vi.fn();
		const onNavigationChange = vi.fn();
		render(ContextSelectionScreen, { props: { onSelect, onNavigationChange } });

		// Projects inside a folder aren't loose tiles on the main grid.
		const folder = await screen.findByRole('button', {
			name: /wayne strategies: folder with 2 projects inside/i
		});
		expect(folder).toHaveAttribute('aria-expanded', 'false');
		expect(screen.queryByRole('button', { name: 'Chat about Client A' })).toBeNull();

		await fireEvent.click(folder);
		// Same screen: no step to another view, the other tiles stay where they are.
		expect(onNavigationChange).toHaveBeenLastCalledWith('primary');
		expect(folder).toHaveAttribute('aria-expanded', 'true');
		expect(screen.getByText('What do you want to talk about?')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Chat about Apollo' })).toBeInTheDocument();
		const inside = screen.getByRole('group', { name: 'Inside Wayne Strategies' });
		expect(inside).toBeInTheDocument();
		expect(
			screen.getByRole('button', { name: 'Chat about Wayne Strategies' })
		).toBeInTheDocument();

		await fireEvent.click(screen.getByRole('button', { name: 'Chat about Client B' }));
		expect(onSelect).toHaveBeenCalledWith(
			expect.objectContaining({
				contextType: 'project',
				entityId: 'child-2',
				label: 'Client B'
			})
		);

		// The folder closes the way it opened.
		await fireEvent.click(folder);
		expect(folder).toHaveAttribute('aria-expanded', 'false');
	});

	it('draws a list the Workspace page handed over at once, without a skeleton', async () => {
		const { seedChatProjectTiles } = await import('./project-selector-browser');
		seedChatProjectTiles(DEFAULT_PROJECTS as never);
		render(ContextSelectionScreen);
		expect(screen.queryByRole('status', { name: /loading your projects/i })).toBeNull();
		expect(screen.getByRole('button', { name: 'Chat about Apollo' })).toBeInTheDocument();
		expect(global.fetch).not.toHaveBeenCalled();
	});

	it('searches every current project by name, folders included', async () => {
		render(ContextSelectionScreen);

		const search = await screen.findByPlaceholderText('Find a project');
		await fireEvent.input(search, { target: { value: 'client' } });

		expect(screen.getByRole('button', { name: 'Chat about Client A' })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Chat about Client B' })).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Chat about Apollo' })).toBeNull();
		expect(global.fetch).toHaveBeenCalledTimes(1);
	});

	it('does not fetch while inactive and loads once it becomes active', async () => {
		const view = render(ContextSelectionScreen, { props: { active: false } });

		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(global.fetch).not.toHaveBeenCalled();

		await view.rerender({ active: true });
		await screen.findByRole('button', { name: 'Chat about Apollo' });
		expect(global.fetch).toHaveBeenCalledTimes(1);

		// Hiding and re-showing within the freshness window reuses the list.
		await view.rerender({ active: false });
		await view.rerender({ active: true });
		expect(global.fetch).toHaveBeenCalledTimes(1);
	});

	it('goes straight from the skeleton to the first-project view for new users', async () => {
		serve([]);
		render(ContextSelectionScreen);

		expect(screen.getByRole('status', { name: /loading your projects/i })).toBeInTheDocument();
		await screen.findByText(/start with your first project/i);
		expect(screen.queryByText(/what do you want to talk about/i)).toBeNull();
	});

	it('treats a user whose only row is the Workspace as new', async () => {
		serve([project({ id: 'workspace-1', name: 'Workspace', kind: 'workspace' })]);
		render(ContextSelectionScreen);

		await screen.findByText(/start with your first project/i);
		expect(screen.queryByRole('button', { name: /chat about/i })).toBeNull();
	});

	it('reuses the cached project list across remounts', async () => {
		const first = render(ContextSelectionScreen);
		await screen.findByRole('button', { name: 'Chat about Apollo' });
		first.unmount();

		render(ContextSelectionScreen);
		await screen.findByRole('button', { name: 'Chat about Apollo' });
		expect(global.fetch).toHaveBeenCalledTimes(1);
	});
});
