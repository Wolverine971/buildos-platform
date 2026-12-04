// apps/web/src/lib/components/projects/desktop/DesktopReader.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/paths', () => ({
	resolve: (route: string, params?: Record<string, string>) =>
		route.replace('[id]', params?.id ?? '').replace('[task_id]', params?.task_id ?? '')
}));
vi.mock('$lib/stores/toast.store', () => ({
	toastService: { success: vi.fn(() => 'toast-1'), error: vi.fn(), remove: vi.fn() }
}));
vi.mock('$lib/components/ui/RichMarkdownEditor.svelte', async () => ({
	default: (await import('./__fixtures__/EditorStub.svelte')).default
}));

import DesktopReader from './DesktopReader.svelte';
// Compile the real lazy panel before the interaction timeout starts. Cold Svelte
// transforms can otherwise consume that timeout during the full verification run.
import './ReaderDetailsPanel.svelte';
import { removedIds, undo } from './reader-removals.svelte';

function ok(data: unknown) {
	return new Response(JSON.stringify({ success: true, data }), {
		status: 200,
		headers: { 'Content-Type': 'application/json' }
	});
}

const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
	if (init?.method === 'PATCH') return ok({ task: { id: 't1', state_key: 'done' } });
	if (url.startsWith('/api/onto/tasks/t1/full'))
		return ok({
			task: {
				id: 't1',
				title: 'Ship the phone Today',
				description: '## Plan\n\n- **Fold** the details',
				state_key: 'in_progress',
				priority: 2,
				due_at: null,
				start_at: null,
				updated_at: '2026-10-06T12:00:00.000Z'
			}
		});
	if (url.startsWith('/api/onto/tasks/t2/full'))
		return ok({
			task: {
				id: 't2',
				title: 'Write the release note',
				description: 'Short and plain.',
				state_key: 'todo',
				priority: null,
				due_at: null,
				start_at: null,
				updated_at: '2026-10-06T12:00:00.000Z'
			}
		});
	// The Details panel's own reads (members, links, collaboration) answer empty.
	if (url.startsWith('/api/')) return ok({});
	throw new Error(`Unexpected fetch ${url}`);
});

function patches() {
	return fetchMock.mock.calls
		.filter(([, init]) => init?.method === 'PATCH')
		.map(([url, init]) => ({ url, body: JSON.parse(String(init?.body)) }));
}

function renderReader(extra: Record<string, unknown> = {}) {
	const onChanged = vi.fn();
	const onStep = vi.fn();
	render(DesktopReader, {
		props: {
			item: { kind: 'task', id: 't1' },
			projectId: 'p1',
			canWrite: true,
			order: ['t1', 't2'],
			fallbackTitle: 'Ship the phone Today',
			layout: 'peek',
			listShown: true,
			chatOn: false,
			phone: false,
			onClose: vi.fn(),
			onStep,
			onToggleFocus: vi.fn(),
			onToggleList: vi.fn(),
			onChat: vi.fn(),
			onChanged,
			...extra
		}
	});
	return { onChanged, onStep };
}

describe('DesktopReader on Today', () => {
	beforeEach(() => {
		vi.stubGlobal('fetch', fetchMock);
	});

	afterEach(() => {
		cleanup();
		localStorage.clear();
		vi.unstubAllGlobals();
		vi.clearAllMocks();
	});

	it('names the task’s project where the list mixes projects', async () => {
		renderReader({ projectName: 'BuildOS Mobile' });

		await screen.findByRole('heading', { name: 'Plan' });
		expect(screen.getByRole('link', { name: 'BuildOS Mobile' })).toHaveAttribute(
			'href',
			'/projects/p1'
		);
	});

	it('reports a state change to a host that tracks it, instead of a full refresh', async () => {
		const onTaskState = vi.fn();
		const { onChanged } = renderReader({ onTaskState });

		await screen.findByRole('heading', { name: 'Plan' });
		await fireEvent.click(screen.getByRole('button', { name: 'Done' }));

		await waitFor(() => expect(onTaskState).toHaveBeenCalledWith('t1', 'done', 'in_progress'));
		expect(onChanged).not.toHaveBeenCalled();
		const patch = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH');
		expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ state_key: 'done' });
	});

	it('still announces changes through onChanged on the project page', async () => {
		const { onChanged } = renderReader();

		await screen.findByRole('heading', { name: 'Plan' });
		expect(screen.queryByRole('link', { name: 'BuildOS Mobile' })).not.toBeInTheDocument();
		await fireEvent.click(screen.getByRole('button', { name: 'Done' }));

		await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
	});

	it('changes priority from its chip, with no editor in between', async () => {
		const { onChanged } = renderReader();

		await screen.findByRole('heading', { name: 'Plan' });
		await fireEvent.click(screen.getByRole('button', { name: 'Priority: P2 · High' }));
		await fireEvent.click(screen.getByRole('button', { name: /^P4/ }));

		await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
		expect(patches()).toEqual([{ url: '/api/onto/tasks/t1', body: { priority: 4 } }]);
		expect(screen.getByRole('button', { name: 'Priority: P4 · Low' })).toBeInTheDocument();
	});

	it('renames from the title pencil and edits the text from its Edit tab, apart', async () => {
		const { onChanged } = renderReader();

		await screen.findByRole('heading', { name: 'Plan' });
		// No Edit button: the title has its pencil, the text its Edit | Preview.
		expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
		expect(screen.getByRole('tab', { name: 'Preview' })).toHaveAttribute(
			'aria-selected',
			'true'
		);

		await fireEvent.click(screen.getByRole('button', { name: 'Rename this task' }));
		const titleInput = await screen.findByRole('textbox', { name: 'Task title' });
		expect(screen.queryByRole('textbox', { name: 'Body' })).not.toBeInTheDocument();
		await fireEvent.input(titleInput, { target: { value: 'Ship the phone Today, for real' } });
		await fireEvent.keyDown(titleInput, { key: 'Enter' });
		await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
		expect(patches()).toEqual([
			{ url: '/api/onto/tasks/t1', body: { title: 'Ship the phone Today, for real' } }
		]);
		await waitFor(() =>
			expect(screen.queryByRole('textbox', { name: 'Task title' })).not.toBeInTheDocument()
		);

		await fireEvent.click(screen.getByRole('tab', { name: 'Edit' }));
		const body = await screen.findByRole('textbox', { name: 'Body' });
		await fireEvent.input(body, { target: { value: 'Just ship it.' } });
		await fireEvent.click(screen.getByRole('tab', { name: 'Preview' }));
		await waitFor(() => expect(patches()).toHaveLength(2));
		expect(patches()[1]).toEqual({
			url: '/api/onto/tasks/t1',
			body: { description: 'Just ship it.' }
		});
		await waitFor(() =>
			expect(screen.queryByRole('textbox', { name: 'Body' })).not.toBeInTheDocument()
		);
	});

	it('cancels a rename with Esc and sends nothing', async () => {
		renderReader();

		await screen.findByRole('heading', { name: 'Plan' });
		await fireEvent.click(screen.getByRole('button', { name: 'Rename this task' }));
		const titleInput = await screen.findByRole('textbox', { name: 'Task title' });
		await fireEvent.input(titleInput, { target: { value: 'Oops' } });
		await fireEvent.keyDown(titleInput, { key: 'Escape' });

		await waitFor(() =>
			expect(screen.queryByRole('textbox', { name: 'Task title' })).not.toBeInTheDocument()
		);
		await new Promise((done) => setTimeout(done, 1700));
		expect(patches()).toEqual([]);
		expect(screen.getByRole('heading', { name: /Ship the phone Today/ })).toBeInTheDocument();
	});

	it('archives from the end of the task, after a confirm that lists what it is connected to', async () => {
		const { onStep } = renderReader();

		await screen.findByRole('heading', { name: 'Plan' });
		await fireEvent.click(screen.getByRole('button', { name: 'Archive this task' }));
		// Nothing happens until the confirm says so.
		expect(removedIds.has('t1')).toBe(false);
		const confirm = await screen.findByRole('alertdialog', { name: /Archive this task\?/ });
		expect(confirm).toHaveTextContent('Ship the phone Today');
		await waitFor(() => expect(confirm).toHaveTextContent('Not connected to anything.'));
		await fireEvent.click(screen.getByRole('button', { name: 'Archive task' }));

		expect(removedIds.has('t1')).toBe(true);
		await waitFor(() => expect(onStep).toHaveBeenCalledWith('t2'));
		// Nothing is sent inside the Undo window.
		expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
		expect(undo('t1')).toBe(true);
	});

	it('opens Details beside the task: people, repeat, links, comments, activity, images', async () => {
		renderReader();

		await screen.findByRole('heading', { name: 'Plan' });
		expect(screen.queryByRole('complementary', { name: 'Details' })).not.toBeInTheDocument();
		const detailsTab = screen.getByRole('button', { name: 'Expand details' });
		expect(detailsTab).toHaveAttribute('aria-expanded', 'false');
		await fireEvent.click(detailsTab);
		// The panel is loaded on first open.
		await vi.dynamicImportSettled();
		const panel = await screen.findByRole(
			'complementary',
			{ name: 'Details' },
			{ timeout: 5000 }
		);
		expect(panel).toHaveTextContent('Assignees');
		expect(detailsTab).toHaveAttribute('aria-expanded', 'true');
		expect(document.getElementById(detailsTab.getAttribute('aria-controls')!)).toContainElement(
			panel
		);
		expect(panel).toHaveTextContent("Doesn't repeat");
		// Links moved out of Details to the end of the item ("Connected").
		expect(screen.queryByRole('button', { name: /Linked items/ })).not.toBeInTheDocument();
		expect(screen.getByRole('region', { name: 'Connected' })).toBeInTheDocument();
		for (const section of ['Comments', 'Activity', 'Images']) {
			expect(screen.getByRole('button', { name: new RegExp(section) })).toBeInTheDocument();
		}
		expect(screen.getByRole('button', { name: 'Open the full editor' })).toBeInTheDocument();

		await fireEvent.click(screen.getByRole('button', { name: 'Collapse details' }));
		await waitFor(() =>
			expect(screen.queryByRole('complementary', { name: 'Details' })).not.toBeInTheDocument()
		);
		expect(detailsTab).toHaveAttribute('aria-expanded', 'false');
		expect(screen.getByRole('button', { name: 'Expand details' })).toBe(detailsTab);
	}, 15000);

	it('on a phone: read-only facts up top, edits in Details, links at the end, no bottom bar', async () => {
		const { onStep } = renderReader({ phone: true, listShown: false, pageLink: false });
		await screen.findByRole('heading', { name: 'Plan' });
		expect(screen.queryByRole('navigation', { name: 'task actions' })).not.toBeInTheDocument();
		// Chat and Close live only in the header now.
		expect(screen.getAllByRole('button', { name: /Chat about this task/ })).toHaveLength(1);
		expect(screen.getAllByRole('button', { name: 'Close' })).toHaveLength(1);
		// Archive sits at the end of the task, away from Details, and asks first.
		expect(screen.getByRole('button', { name: 'Archive this task' })).toBeInTheDocument();
		// No up/down arrow in the header: the handle sizes the sheet.
		expect(screen.getAllByRole('button', { name: 'Expand' })).toHaveLength(1);
		// The facts read as one quiet line under the title; nothing up top is a control.
		expect(screen.queryByRole('group', { name: 'Task state' })).not.toBeInTheDocument();
		expect(screen.getByLabelText('task facts')).toHaveTextContent(/^In progress.*High/);
		expect(screen.queryByRole('button', { name: /^Status: / })).not.toBeInTheDocument();
		expect(screen.queryByRole('button', { name: /^Rename this task/ })).not.toBeInTheDocument();
		// Links sit at the end of the task, not as "Affected work" or "Docs for this task".
		expect(screen.getByRole('region', { name: 'Connected' })).toBeInTheDocument();
		expect(screen.queryByText('Affected work')).not.toBeInTheDocument();
		expect(screen.queryByText('Docs for this task')).not.toBeInTheDocument();
		// Details is where they change: name, status, priority, dates.
		await fireEvent.click(screen.getByRole('button', { name: 'Details' }));
		const editors = screen.getByRole('group', { name: 'task facts' });
		expect(editors).toHaveTextContent('Name');
		await fireEvent.click(screen.getByRole('button', { name: /^Status: / }));
		expect(screen.getByRole('dialog', { name: 'Status' })).toHaveTextContent('In progress');
		await fireEvent.click(screen.getByRole('button', { name: 'Back to task' }));
		const walk = screen.getByRole('navigation', { name: 'Walk the list' });
		expect(walk).toHaveTextContent('1 / 2');
		await fireEvent.click(screen.getByRole('button', { name: 'Next task' }));
		expect(onStep).toHaveBeenCalledWith('t2');
	});

	it('on a phone, opens Details from the fact row over the reader, never as a side rail', async () => {
		const props = {
			item: { kind: 'task', id: 't1' },
			projectId: 'p1',
			canWrite: true,
			order: ['t1', 't2'],
			fallbackTitle: 'Ship the phone Today',
			layout: 'peek',
			listShown: false,
			chatOn: false,
			phone: true,
			onClose: vi.fn(),
			onStep: vi.fn(),
			onToggleFocus: vi.fn(),
			onToggleList: vi.fn(),
			onChat: vi.fn(),
			onChanged: vi.fn()
		} as const;
		// A desktop visit that left Details open must not open it on the phone.
		localStorage.setItem('buildos:reader-details-open', '1');
		const { rerender } = render(DesktopReader, { props });

		await screen.findByRole('heading', { name: 'Plan' });
		// The rail (which took the right edge of a phone) is gone.
		expect(screen.queryByRole('button', { name: 'Expand details' })).not.toBeInTheDocument();
		expect(screen.queryByRole('complementary', { name: 'Details' })).not.toBeInTheDocument();

		const chip = screen.getByRole('button', { name: 'Details' });
		expect(chip).toHaveAttribute('aria-expanded', 'false');
		await fireEvent.click(chip);
		await vi.dynamicImportSettled();
		const panel = await screen.findByRole(
			'complementary',
			{ name: 'Details' },
			{ timeout: 5000 }
		);
		expect(panel).toHaveTextContent('Assignees');

		await fireEvent.click(screen.getByRole('button', { name: 'Back to task' }));
		await waitFor(() =>
			expect(screen.queryByRole('complementary', { name: 'Details' })).not.toBeInTheDocument()
		);

		// Open again, then walk to the next task: it opens on the task, not on Details.
		await fireEvent.click(screen.getByRole('button', { name: 'Details' }));
		await screen.findByRole('complementary', { name: 'Details' }, { timeout: 5000 });
		await rerender({ ...props, item: { kind: 'task', id: 't2' } });
		await screen.findByText('Short and plain.');
		expect(screen.queryByRole('complementary', { name: 'Details' })).not.toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Details' })).toHaveAttribute(
			'aria-expanded',
			'false'
		);
	}, 15000);
});
