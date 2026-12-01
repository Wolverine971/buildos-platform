// apps/web/src/lib/components/landing/public-project-preview/PublicProjectWorkspace.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { afterEach, expect, it, vi } from 'vitest';
import PublicProjectWorkspace from './PublicProjectWorkspace.svelte';
import type { PublicProjectSource } from './lib/public-project-types';

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

it('opens the read-only task board from Overview and keeps overdue tasks in their workflow column', async () => {
	const fetch = vi.fn();
	vi.stubGlobal('fetch', fetch);
	const project = {
		id: 'example',
		name: 'Book launch',
		description: null,
		props: null,
		start_at: null,
		end_at: null,
		state_key: 'active'
	};
	const source: PublicProjectSource = {
		projects: [],
		documents: [],
		plans: [],
		goals: [],
		milestones: [],
		edges: [],
		tasks: [
			{
				id: 'task',
				project_id: project.id,
				type_key: 'task.project',
				title: 'Review the draft',
				state_key: 'blocked',
				due_at: '2020-01-01T00:00:00Z',
				priority: 1,
				created_at: '2019-01-01T00:00:00Z',
				updated_at: '2019-01-01T00:00:00Z',
				created_by: '',
				props: {}
			}
		]
	};
	render(PublicProjectWorkspace, { props: { project, source, viewport: 'desktop' } });

	expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
	await fireEvent.click(screen.getByRole('button', { name: /Open tasks/ }));
	const tasksTab = screen.getByRole('tab', { name: 'Tasks' });
	expect(tasksTab).toHaveFocus();
	const board = screen.getByRole('region', { name: 'Task kanban board' });
	expect(within(board).queryByRole('button', { name: 'Show archived tasks' })).toBeNull();
	const blocked = within(board).getByLabelText('Blocked column');
	expect(within(blocked).getByRole('button', { name: /Review the draft/ })).toHaveAttribute(
		'draggable',
		'false'
	);

	await fireEvent.keyDown(tasksTab, { key: 'ArrowRight' });
	expect(screen.getByRole('tab', { name: 'Docs' })).toHaveFocus();
	expect(screen.getByRole('region', { name: 'Documents' })).toBeInTheDocument();
	expect(fetch).not.toHaveBeenCalled();
});
