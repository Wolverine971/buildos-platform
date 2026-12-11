// apps/web/src/lib/components/project/ProjectForYou.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ProjectForYou from './ProjectForYou.svelte';

const respond = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});

describe('ProjectForYou', () => {
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it('says plainly when nothing is assigned yet, and points to Start Here', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				respond({ success: true, data: { owner_name: 'DJ Wayne', tasks: [] } })
			)
		);
		const onOpenStartHere = vi.fn();
		render(ProjectForYou, { projectId: 'p1', onOpenTask: vi.fn(), onOpenStartHere });
		expect(
			await screen.findByText(/Nothing is assigned to you yet\. When DJ gives you a task/)
		).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: 'Read Start Here' }));
		expect(onOpenStartHere).toHaveBeenCalled();
	});

	it('lists the tasks assigned to you and opens one', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				respond({
					success: true,
					data: {
						owner_name: 'DJ Wayne',
						tasks: [
							{
								id: 't1',
								title: 'Cut the Speed Hunt trailer',
								state_key: 'in_progress',
								due_at: null
							},
							{
								id: 't2',
								title: 'Post the class recap',
								state_key: 'todo',
								due_at: null
							}
						]
					}
				})
			)
		);
		const onOpenTask = vi.fn();
		render(ProjectForYou, { projectId: 'p1', onOpenTask });
		expect(await screen.findByText('DJ assigned you 2 tasks.')).toBeTruthy();
		expect(screen.getByText('In progress')).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: /Post the class recap/ }));
		expect(onOpenTask).toHaveBeenCalledWith('t2');
	});

	it('stays out of the way when the lookup fails', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => respond({ success: false }, 500))
		);
		render(ProjectForYou, { projectId: 'p1', onOpenTask: vi.fn() });
		await vi.waitFor(() => expect(screen.queryByText('For you')).toBeNull());
	});
});
