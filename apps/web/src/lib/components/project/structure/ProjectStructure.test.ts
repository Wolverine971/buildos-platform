// apps/web/src/lib/components/project/structure/ProjectStructure.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ProjectStructure from './ProjectStructure.svelte';
import type { StructurePayload } from './structure-model';

const PROJECT = '11111111-1111-4111-8111-111111111111';

function payload(): StructurePayload {
	return {
		items: [
			{ kind: 'goal', id: 'g1', title: 'Get shooters active', state: 'active', due: null },
			{
				kind: 'milestone',
				id: 'm1',
				title: 'Soft launch',
				state: 'pending',
				due: '2099-12-16'
			},
			{ kind: 'plan', id: 'p1', title: 'Cadre app launch', state: 'active', due: null },
			{ kind: 'task', id: 't1', title: 'Build QR codes', state: 'todo', due: null },
			{ kind: 'task', id: 't2', title: 'Loose idea', state: 'todo', due: null },
			{ kind: 'task', id: 't3', title: 'Another loose one', state: 'todo', due: null }
		],
		homes: {
			m1: { kind: 'goal', id: 'g1' },
			p1: { kind: 'goal', id: 'g1' },
			t1: { kind: 'plan', id: 'p1' }
		},
		aims: { t1: [{ kind: 'milestone', id: 'm1' }] },
		filings: {
			t2: { outcome: 'suggested', target: null, suggestions: [{ kind: 'plan', id: 'p1' }] }
		},
		sorter: { available: true, running: false },
		truncated: false
	};
}

const ok = (data: unknown) =>
	new Response(JSON.stringify({ success: true, data }), {
		status: 200,
		headers: { 'Content-Type': 'application/json' }
	});

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
	localStorage.clear();
	fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (url === `/api/onto/projects/${PROJECT}/structure` && !init?.method)
			return ok(payload());
		if (url === `/api/onto/projects/${PROJECT}/structure`)
			return ok({ queued: true, running: true });
		if (url.startsWith('/api/onto/tasks/')) return ok({ task: {} });
		if (url === '/api/onto/link-filings') return ok({});
		throw new Error(`Unexpected fetch ${url}`);
	});
	vi.stubGlobal('fetch', fetchMock);
	Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

function setup(extra: Record<string, unknown> = {}) {
	const onOpen = vi.fn();
	const onChanged = vi.fn();
	render(ProjectStructure, {
		props: {
			projectId: PROJECT,
			projectName: 'The Cadre',
			canEdit: true,
			view: 'outline',
			onOpen,
			onChanged,
			...extra
		}
	});
	return { onOpen, onChanged };
}

describe('ProjectStructure', () => {
	it('shows goals open with their milestones and plans; the loose pile is closed', async () => {
		setup();
		expect(await screen.findByText('Get shooters active')).toBeInTheDocument();
		expect(screen.getByText('Cadre app launch')).toBeInTheDocument();
		expect(
			screen.getByRole('group', { name: 'Milestones of Get shooters active' })
		).toHaveTextContent('Soft launch');
		// The plan starts closed, so its task is not shown yet.
		expect(screen.queryByText('Build QR codes')).not.toBeInTheDocument();
		expect(screen.getByText('Not filed yet')).toBeInTheDocument();
		expect(screen.getByText('2 open tasks with no goal or plan')).toBeInTheDocument();
		expect(screen.queryByText('Loose idea')).not.toBeInTheDocument();
	});

	it('a filter isolates one kind, and clicking an item shows where it sits', async () => {
		const { onOpen } = setup();
		await screen.findByText('Get shooters active');
		await fireEvent.click(screen.getByRole('button', { name: /^Tasks/ }));
		// Isolated: tasks only, each with its path.
		expect(document.querySelector('[data-row-key="p1"]')).toBeNull();
		const row = screen.getByText('Build QR codes').closest('button')!;
		expect(row).toHaveTextContent('Get shooters active › Cadre app launch');

		await fireEvent.click(row);
		// Back in the tree with its plan open and the path spelled out on top.
		expect(screen.getByRole('button', { name: /^Everything/ })).toHaveAttribute(
			'aria-pressed',
			'true'
		);
		expect(document.querySelector('[data-row-key="p1"]')).not.toBeNull();
		const trail = screen.getByRole('navigation', { name: 'Where it sits' });
		expect(trail).toHaveTextContent('The Cadre');
		expect(trail).toHaveTextContent('Get shooters active');
		expect(trail).toHaveTextContent('Cadre app launch');
		expect(trail).toHaveTextContent('Build QR codes');
		expect(onOpen).toHaveBeenCalledWith('task', 't1');
		// The task's milestone aim shows as a chip, not a second row.
		expect(screen.getAllByText('Build QR codes')).toHaveLength(2); // the row + the trail
	});

	it('clicking a plan unfolds it in place and opens it beside the outline', async () => {
		const { onOpen } = setup();
		await screen.findByText('Cadre app launch');
		await fireEvent.click(screen.getByText('Cadre app launch'));
		expect(screen.getByText('Build QR codes')).toBeInTheDocument();
		expect(onOpen).toHaveBeenCalledWith('plan', 'p1');
	});

	it('clicking a goal or a milestone opens it beside the outline too', async () => {
		const { onOpen } = setup();
		await screen.findByText('Get shooters active');
		await fireEvent.click(screen.getByText('Get shooters active'));
		expect(onOpen).toHaveBeenCalledWith('goal', 'g1');
		// The goal shows its milestones as dated chips; one opens like any other item.
		await fireEvent.click(screen.getByRole('button', { name: /Soft launch/ }));
		expect(onOpen).toHaveBeenLastCalledWith('milestone', 'm1');
	});

	it('moves a task under a plan from the Move menu, with Undo', async () => {
		const { onChanged } = setup();
		await screen.findByText('Not filed yet');
		await fireEvent.click(screen.getByText('Not filed yet'));
		await fireEvent.click(screen.getByRole('button', { name: 'Move Another loose one' }));
		const menu = screen.getByRole('menu', { name: 'Move Another loose one under' });
		await fireEvent.click(within(menu).getByRole('menuitem', { name: /Cadre app launch/ }));
		await waitFor(() =>
			expect(fetchMock).toHaveBeenCalledWith(
				'/api/onto/tasks/t3',
				expect.objectContaining({
					method: 'PATCH',
					body: JSON.stringify({ parent: { kind: 'plan', id: 'p1' } })
				})
			)
		);
		expect(onChanged).toHaveBeenCalledWith('task', 't3');
	});

	it('accepts a BuildOS suggestion in one click', async () => {
		setup();
		await screen.findByText('Not filed yet');
		await fireEvent.click(screen.getByText('Not filed yet'));
		await fireEvent.click(screen.getByRole('button', { name: /Put it there/ }));
		await waitFor(() =>
			expect(fetchMock).toHaveBeenCalledWith(
				'/api/onto/link-filings',
				expect.objectContaining({ method: 'POST' })
			)
		);
		const call = fetchMock.mock.calls.find(([url]) => url === '/api/onto/link-filings')!;
		expect(JSON.parse(String(call[1]!.body))).toMatchObject({
			kind: 'task',
			id: 't2',
			action: 'accept',
			target: { kind: 'plan', id: 'p1' }
		});
	});

	it('"Sort these for me" starts a sort', async () => {
		setup();
		await fireEvent.click(await screen.findByRole('button', { name: /Sort these for me/ }));
		await waitFor(() =>
			expect(fetchMock).toHaveBeenCalledWith(
				`/api/onto/projects/${PROJECT}/structure`,
				expect.objectContaining({
					method: 'POST',
					body: JSON.stringify({ action: 'sort' })
				})
			)
		);
		expect(await screen.findByRole('button', { name: /Sorting/ })).toBeDisabled();
	});

	it('read-only viewers get no Move, no suggestions, no sorting', async () => {
		setup({ canEdit: false });
		await screen.findByText('Not filed yet');
		await fireEvent.click(screen.getByText('Not filed yet'));
		expect(screen.queryByRole('button', { name: /^Move / })).not.toBeInTheDocument();
		expect(screen.queryByRole('button', { name: /Put it there/ })).not.toBeInTheDocument();
		expect(screen.queryByRole('button', { name: /Sort these for me/ })).not.toBeInTheDocument();
	});

	it('an item opened before the outline loaded still shows in the tree', async () => {
		setup({ selectedId: 't1' });
		// The row (its plan opened) and the "Where it sits" bar.
		expect(await screen.findAllByText('Build QR codes')).toHaveLength(2);
		expect(screen.getByRole('navigation', { name: 'Where it sits' })).toHaveTextContent(
			'Cadre app launch'
		);
	});

	it('says where a loose task used to sit when that home is archived', async () => {
		fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === `/api/onto/projects/${PROJECT}/structure` && !init?.method)
				return ok({
					...payload(),
					oldHomes: { t3: { kind: 'plan', title: 'Winter plan' } }
				});
			throw new Error(`Unexpected fetch ${url}`);
		});
		setup();
		await fireEvent.click(await screen.findByText('Not filed yet'));
		expect(
			screen.getByText('Was in “Winter plan” (that plan is archived)')
		).toBeInTheDocument();
	});

	it('search keeps matches with everything above them', async () => {
		setup();
		await screen.findByText('Get shooters active');
		await fireEvent.input(screen.getByPlaceholderText('Find…'), { target: { value: 'qr' } });
		expect(screen.getByText('Build QR codes')).toBeInTheDocument();
		expect(screen.getByText('Cadre app launch')).toBeInTheDocument();
		expect(screen.queryByText('Not filed yet')).not.toBeInTheDocument();
	});
});
