// apps/web/src/lib/components/projects/desktop/ProjectDesktop.test.ts
// @vitest-environment jsdom
// The reader is lazy in the app. Compile its real component before timing interactions.
import './DesktopReader.svelte';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectListSummary } from '../project-list';
import WorkspaceWithNavigation from '$lib/components/layout/__fixtures__/WorkspaceWithNavigation.svelte';
import { openContextChat } from '$lib/components/agent/open-context-chat';

const mocks = vi.hoisted(() => ({
	beforeNavigate: [] as ((navigation: unknown) => void)[],
	linkTarget: vi.fn((_url: URL): unknown => null),
	setProjectParent: vi.fn(),
	toastAdd: vi.fn(
		(_toast: { message: string; action?: { label: string; onClick: () => void } }) => 'toast-1'
	),
	toastRemove: vi.fn(),
	toastSuccess: vi.fn(),
	toastError: vi.fn(),
	logClientError: vi.fn(async (_error: unknown, _context: Record<string, unknown>) => {}),
	// Set once the fixtures exist; the project view's loader names projects with it.
	nameOf: (id: string): string => id
}));

// A project card holds the whole project view; its own tests cover it. Here it is a stub
// that shows the card's parts (crumb, Collapse, Nested projects) and the reader it is handed.
vi.mock('$lib/components/project/workspace/ProjectWorkspace.svelte', async () => ({
	default: (await import('./__fixtures__/ProjectViewStub.svelte')).default
}));
vi.mock('$lib/components/project/workspace/workspace-data', () => {
	const load = async (id: string) => ({
		projectId: id,
		skeleton: true,
		project: { id, name: mocks.nameOf(id) },
		family: null,
		projectEmoji: null,
		access: {},
		deferredFullData: new Promise(() => undefined)
	});
	const reads = (id: string) => ({
		promise: load(id),
		value: null,
		full: Promise.resolve(),
		fullReady: false,
		at: Date.now()
	});
	return {
		loadProjectWorkspaceData: load,
		takeProjectWorkspaceData: reads,
		warmProjectWorkspaceData: reads
	};
});

vi.mock('$app/state', async () => await import('./__fixtures__/page-state.svelte'));
vi.mock('./project-link', async (importOriginal) => ({
	...(await importOriginal<typeof import('./project-link')>()),
	projectLinkTarget: (url: URL) => mocks.linkTarget(url)
}));
vi.mock('$app/navigation', async () => {
	const { page } = await import('./__fixtures__/page-state.svelte');
	return {
		afterNavigate: vi.fn(),
		beforeNavigate: vi.fn((callback: (navigation: unknown) => void) =>
			mocks.beforeNavigate.push(callback)
		),
		goto: vi.fn(),
		pushState: vi.fn((_url: string, state: App.PageState) => (page.state = state)),
		replaceState: vi.fn((_url: string, state: App.PageState) => (page.state = state))
	};
});
vi.mock('$app/paths', () => ({
	resolve: (route: string, params?: Record<string, string>) =>
		route.replace('[id]', params?.id ?? '')
}));
vi.mock('$lib/components/project/project-family', () => ({
	setProjectParent: mocks.setProjectParent
}));
vi.mock('$lib/components/agent/AgentChatModal.svelte', async () => ({
	default: (await import('./__fixtures__/ModalStub.svelte')).default
}));
vi.mock('$lib/components/agent/load-agent-chat-modal', async () => {
	const modal = await import('$lib/components/layout/__fixtures__/TaskChatStub.svelte');
	return {
		loadAgentChatModal: () => Promise.resolve(modal),
		preloadAgentChatModal: () => () => {},
		warmAgentChatModal: vi.fn()
	};
});
vi.mock('$lib/utils/ontology-client-logger', () => ({
	logOntologyClientError: mocks.logClientError
}));
vi.mock('$lib/stores/toast.store', () => ({
	TOAST_DURATION: { STANDARD: 5000, LONG: 7000 },
	toastService: {
		add: mocks.toastAdd,
		remove: mocks.toastRemove,
		success: mocks.toastSuccess,
		error: mocks.toastError
	}
}));

import { pushState, replaceState } from '$app/navigation';
import { page } from './__fixtures__/page-state.svelte';
import ProjectDesktop from './ProjectDesktop.svelte';

const NOW = '2026-10-01T12:00:00.000Z';

function project(
	id: string,
	name: string,
	extra: Partial<ProjectListSummary> = {}
): ProjectListSummary {
	return {
		id,
		name,
		kind: 'project',
		description: null,
		icon_svg: null,
		icon_concept: null,
		icon_generated_at: null,
		icon_generation_source: null,
		icon_generation_prompt: null,
		type_key: 'project.business.consulting',
		state_key: 'active',
		props: {},
		facet_context: null,
		facet_scale: null,
		facet_stage: null,
		created_at: NOW,
		updated_at: NOW,
		task_count: 2,
		goal_count: 0,
		plan_count: 0,
		document_count: 3,
		owner_actor_id: 'actor-1',
		access_role: 'owner',
		access_level: 'admin',
		is_shared: false,
		next_step_short: null,
		next_step_long: null,
		next_step_source: null,
		next_step_updated_at: null,
		has_collaborators: false,
		parent_project_id: null,
		...extra
	};
}

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const PROJECTS = [
	// Finished tasks this week: moving.
	project('ws', 'Wayne Strategies', {
		signals: {
			last_touch_at: ago(0),
			done_recent: 3,
			overdue: 0,
			in_progress: 0,
			scheduled: 0,
			backlog: 10
		}
	}),
	project('redline', 'Redline', { parent_project_id: 'ws' }),
	// Worked on, nothing finished: being shaped, with overdue tasks.
	project('nine', '9takes', {
		document_count: 0,
		signals: {
			last_touch_at: ago(3),
			done_recent: 0,
			overdue: 11,
			in_progress: 2,
			scheduled: 0,
			backlog: 21
		}
	}),
	project('shared', 'Shared Thing', { access_level: 'read', access_role: 'viewer' })
];
mocks.nameOf = (id) => PROJECTS.find((candidate) => candidate.id === id)?.name ?? id;
/**
 * The same desktop with "Wayne Strategies" as the viewer's Workspace: its card is still the
 * desktop's own (docs, tasks and chats tabs, moves), which project cards replaced with the
 * project view.
 */
const WS_AS_WORKSPACE = PROJECTS.map<ProjectListSummary>((candidate) =>
	candidate.id === 'ws' ? { ...candidate, kind: 'workspace' } : candidate
);

function snapshot(id: string) {
	const name = PROJECTS.find((candidate) => candidate.id === id)?.name ?? id;
	if (id !== 'ws')
		return {
			id,
			name,
			updated_at: NOW,
			can_write: true,
			shared_folder_document_id: null,
			shared_with_count: null,
			structure: { version: 7, root: [] },
			documents: [],
			tasks: []
		};
	return {
		id,
		name,
		updated_at: NOW,
		can_write: true,
		shared_folder_document_id: null,
		shared_with_count: null,
		structure: {
			version: 3,
			root: [
				{
					id: 'd1',
					title: 'Pricing notes',
					order: 0,
					children: [{ id: 'd2', title: 'Old prices', order: 0 }]
				},
				{ id: 'start', title: 'START HERE', order: 1 }
			]
		},
		documents: [
			{ id: 'd1', title: 'Pricing notes', type_key: 'document.default', updated_at: NOW },
			{ id: 'd2', title: 'Old prices', type_key: 'document.default', updated_at: NOW },
			{
				id: 'start',
				title: 'START HERE',
				type_key: 'document.context.project',
				updated_at: NOW
			}
		],
		tasks: [
			{
				id: 't1',
				title: 'Call Ana',
				state_key: 'todo',
				updated_at: NOW,
				start_at: null,
				due_at: null
			},
			{
				id: 't2',
				title: 'Launch day',
				state_key: 'todo',
				updated_at: NOW,
				start_at: null,
				// Relative, so the task stays upcoming instead of turning overdue
				// (a fixed date here expired and broke the lock-tooltip assertion).
				due_at: ago(-8)
			}
		]
	};
}

const IMPACT = {
	source_project_id: 'ws',
	destination_project_id: 'nine',
	blockers: [],
	items: 2,
	relationships_to_detach: 0,
	assignees_to_remove: 0,
	finished_proposals_to_remove: 0,
	task_links_to_clear: 0,
	events_to_rebuild: 0,
	tasks_to_reconcile: 0,
	assets_to_move: 0,
	comments_to_move: 0,
	public_pages_to_move: 0,
	relationships_to_move: 0
};

function ok(data: unknown) {
	return new Response(JSON.stringify({ success: true, data }), {
		status: 200,
		headers: { 'Content-Type': 'application/json' }
	});
}

const CHAT = {
	id: 'chat-1',
	title: 'Pricing page rewrite',
	summary: 'Worked through the three tiers and what each one promises.',
	chat_topics: ['pricing'],
	context_type: 'project',
	entity_id: 'ws',
	message_count: 8,
	status: 'completed',
	focus_label: 'Pricing notes',
	focus_type: 'document',
	created_at: NOW,
	updated_at: NOW,
	last_message_at: NOW,
	last_activity_at: NOW
};

const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
	if (url.endsWith('/card')) return ok({ project: snapshot(url.split('/')[4]!), goals: [] });
	if (url.includes('/recent-chats?')) return ok({ chats: [CHAT], total: 1, hasMore: false });
	const full = url.match(/^\/api\/onto\/(documents|tasks)\/([^/]+)\/full/);
	if (full?.[1] === 'documents')
		return ok({
			document: {
				id: full[2],
				title: full[2],
				content: `Body of ${full[2]}`,
				state_key: 'draft',
				updated_at: NOW
			},
			editor_revision: 'r1'
		});
	if (full?.[1] === 'tasks')
		return ok({
			task: {
				id: full[2],
				title: 'Call Ana',
				description: 'Ask about the pilot.',
				state_key: 'todo',
				priority: 2,
				due_at: null,
				start_at: null,
				updated_at: NOW
			}
		});
	if (url.startsWith('/api/onto/tasks/') && init?.method === 'PATCH')
		return ok({ task: { id: url.split('/')[4], state_key: 'done' } });
	const body = init?.body ? JSON.parse(String(init.body)) : {};
	if (url === '/api/onto/organize/preview')
		return ok({
			confirmation_token: 'a'.repeat(32),
			impact: [IMPACT],
			manifest: [],
			skipped: []
		});
	if (url === '/api/onto/organize/apply')
		return ok({
			status: 'applied',
			batch_id: body.batch_id,
			inverse_of: null,
			operations: 2,
			impact: [IMPACT],
			skipped: [],
			restoration: {},
			calendar_sync: 'not_needed',
			replayed: false
		});
	throw new Error(`Unexpected fetch ${url}`);
});

function renderDesktop({
	projects = PROJECTS,
	visible = projects,
	completed = [],
	searching = false
}: {
	projects?: ProjectListSummary[];
	visible?: ProjectListSummary[];
	completed?: ProjectListSummary[];
	searching?: boolean;
} = {}) {
	const onPatch = vi.fn();
	const onOpenFull = vi.fn();
	const onDataChanged = vi.fn();
	render(ProjectDesktop, {
		props: {
			projects,
			visible,
			completed,
			searching,
			onPatch,
			onOpenFull,
			onDataChanged
		}
	});
	return { onPatch, onOpenFull, onDataChanged };
}

/** A project that holds others is a folder: a tap opens it, Open goes on to its card. */
async function openFolderCard(name = 'Wayne Strategies') {
	await fireEvent.click(screen.getByRole('link', { name: new RegExp(`^${name}`) }));
	const folder = await screen.findByRole('region', { name });
	await fireEvent.click(within(folder).getByRole('link', { name: new RegExp(`^Open ${name}`) }));
}

/** Order and view sit behind one Arrange button. */
async function arrange(choice: 'Icons' | 'List' | 'Recent' | 'By activity') {
	const [button] = screen.getAllByRole('button', { name: /^Arrange projects/ });
	await fireEvent.click(button!);
	await fireEvent.click(screen.getByRole('menuitemradio', { name: choice }));
}

describe('ProjectDesktop', () => {
	beforeEach(() => {
		page.state = {};
		localStorage.clear();
		vi.stubGlobal('fetch', fetchMock);
		Element.prototype.scrollIntoView = vi.fn();
		// Zooming between the grid and a card puts the page's scroll where each one belongs.
		window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
		// jsdom has no Web Animations; the folder's unfold uses them.
		Element.prototype.animate = vi.fn(() => {
			const animation = {
				cancel: () => undefined,
				finish: () => undefined,
				onfinish: null as null | (() => void),
				finished: Promise.resolve()
			};
			setTimeout(() => animation.onfinish?.(), 0);
			return animation;
		}) as unknown as typeof Element.prototype.animate;
		vi.stubGlobal(
			'ResizeObserver',
			class {
				observe() {}
				unobserve() {}
				disconnect() {}
			}
		);
		mocks.setProjectParent.mockResolvedValue({});
		// jsdom has no matchMedia; the card asks whether it is on a phone.
		vi.stubGlobal('matchMedia', (query: string) => ({
			matches: false,
			media: query,
			onchange: null,
			addEventListener: () => undefined,
			removeEventListener: () => undefined,
			addListener: () => undefined,
			removeListener: () => undefined,
			dispatchEvent: () => false
		}));
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
		vi.unstubAllGlobals();
	});

	it('draws a project that holds others as one folder tile that opens in place', async () => {
		renderDesktop();

		const folder = screen.getByRole('link', {
			name: 'Wayne Strategies, Moving, holds 1 project, 10 open tasks, 3 docs. Opens as a folder'
		});
		// One cell: the folder's own icon large, the project inside small beside it.
		expect(folder.querySelectorAll('.mini')).toHaveLength(2);
		expect(folder.querySelector('.mini.lead.desk-pulse-moving')).toBeTruthy();
		expect(folder.getAttribute('data-drop-id')).toBe('ws');
		// The project inside isn't a tile of its own on the grid.
		expect(screen.queryByRole('link', { name: /^Redline/ })).toBeNull();
		const nine = screen.getByRole('link', {
			name: '9takes, Being shaped · 11 overdue, 34 open tasks, 0 docs'
		});
		// Overdue: a red count in the corner on phones (CSS), the task bar on wider screens.
		expect(nine.querySelector('.due')?.textContent).toBe('11');
		expect(nine.querySelector('.seg.desk-task-overdue')).toBeTruthy();
		// The color legend sits under the tiles, after the last project.
		const key = screen.getByRole('group', { name: 'What the colors mean' });
		const lastTile = screen.getAllByRole('link').at(-1)!;
		expect(
			lastTile.compareDocumentPosition(key) & Node.DOCUMENT_POSITION_FOLLOWING
		).toBeTruthy();

		await fireEvent.click(folder);
		expect(page.state.desktopCard).toBeUndefined();
		// No pop-up: the folder opens on the grid, under its own tile.
		expect(screen.queryByRole('dialog')).toBeNull();
		expect(folder.getAttribute('aria-expanded')).toBe('true');
		const opened = await screen.findByRole('region', { name: 'Wayne Strategies' });
		expect(folder.getAttribute('aria-controls')).toBe(opened.id);
		expect(within(opened).getByRole('link', { name: /^Open Wayne Strategies/ })).toBeTruthy();
		const child = within(opened).getByRole('link', {
			name: /^Redline, inside Wayne Strategies/
		});
		expect(child.getAttribute('href')).toBe('/projects/redline');
		await fireEvent.click(child);
		expect(page.state.desktopCard).toBe('redline');
		expect(await screen.findByRole('heading', { name: 'Redline' })).toBeTruthy();
		// Backing out lands in the folder, still open, on the project you left.
		page.state = {};
		await waitFor(() => expect(document.activeElement).toBe(child));
		expect(screen.getByRole('region', { name: 'Wayne Strategies' })).toBeTruthy();

		// Tapping the folder again (or Escape) folds it away.
		await fireEvent.keyDown(window, { key: 'Escape' });
		await waitFor(() =>
			expect(screen.queryByRole('region', { name: 'Wayne Strategies' })).toBeNull()
		);
		expect(folder.getAttribute('aria-expanded')).toBe('false');
		expect(document.activeElement).toBe(folder);
	});

	it('draws four projects inside and counts the rest, filter matches first; the open folder lists all', async () => {
		const parent = PROJECTS[0]!;
		const kids = Array.from({ length: 9 }, (_, i) =>
			project(`child-${i}`, `Child ${i}`, {
				parent_project_id: parent.id,
				updated_at: ago(i),
				signals: {
					last_touch_at: ago(i),
					done_recent: i,
					overdue: i,
					in_progress: 2,
					scheduled: 1,
					backlog: 3
				}
			})
		);
		renderDesktop({ projects: [parent, ...kids], visible: kids.slice(1) });
		const folder = screen.getByRole('link', { name: /^Wayne Strategies/ });
		const minis = [...folder.querySelectorAll('.mini')];
		// The lead, Child 1 to 4 (Child 0 is filtered out, so it goes last), then "+5".
		expect(minis).toHaveLength(6);
		expect(minis.at(-1)?.textContent).toBe('+5');
		expect(minis[1]!.classList.contains('desk-pulse-moving')).toBe(true);

		await fireEvent.click(folder);
		const sheet = await screen.findByRole('region', { name: 'Wayne Strategies' });
		expect(within(sheet).getAllByRole('link', { name: /^Child/ })).toHaveLength(9);
		const last = within(sheet).getByRole('link', { name: /^Child 8,/ });
		expect(last.getAttribute('aria-label')).toContain('8 overdue');
		await fireEvent.click(last);
		expect(page.state.desktopCard).toBe('child-8');
	});

	it('lists projects as rows that open the projects inside under them', async () => {
		renderDesktop();
		await arrange('List');
		expect(localStorage.getItem('projects-desktop-view')).toBe('list');

		const rows = screen.getAllByRole('listitem');
		// Same activity time for all three, so they fall back to name order.
		expect(rows.map((row) => row.querySelector('.row-name')?.textContent)).toEqual([
			'9takes',
			'Shared Thing',
			'Wayne Strategies'
		]);
		expect(rows[2]!.querySelector('.row-meta')?.textContent).toMatch(/^1 inside · updated /);
		expect(rows[0]!.querySelector('.row-due')?.textContent).toBe('11');

		const toggle = screen.getByRole('button', {
			name: 'Show 1 project inside Wayne Strategies'
		});
		expect(toggle.getAttribute('aria-expanded')).toBe('false');
		await fireEvent.click(toggle);
		expect(toggle.getAttribute('aria-expanded')).toBe('true');
		const child = await screen.findByRole('link', { name: /^Redline/ });
		expect(child.closest('.row')?.classList.contains('nested')).toBe(true);
		await fireEvent.click(child);
		expect(page.state.desktopCard).toBe('redline');
	});

	it('shows search matches as individual tiles and keeps the parent name on matching children', () => {
		renderDesktop({ visible: PROJECTS.slice(0, 2), searching: true });
		expect(screen.queryByRole('link', { name: /Opens as a folder/ })).toBeNull();
		expect(screen.getByRole('link', { name: /^Redline/ }).textContent).toContain(
			'in Wayne Strategies'
		);
		expect(screen.getAllByRole('link', { name: /^Redline/ })).toHaveLength(1);
	});

	it('keeps completed children in their folder in the Completed group', async () => {
		const family = PROJECTS.slice(0, 2).map((p) => ({ ...p, state_key: 'completed' as const }));
		renderDesktop({ projects: family, visible: [], completed: family });
		await fireEvent.click(screen.getByRole('button', { name: /Completed/ }));
		await fireEvent.click(screen.getByRole('link', { name: /^Wayne Strategies/ }));
		const sheet = await screen.findByRole('region', { name: 'Wayne Strategies' });
		expect(within(sheet).getByRole('link', { name: /^Redline/ })).toBeTruthy();
	});

	it('nests a project from the keyboard: M, pick, confirm, then Undo', async () => {
		const { onPatch } = renderDesktop();
		const tile = screen.getByRole('link', { name: /^9takes/ });
		tile.focus();

		await fireEvent.keyDown(tile, { key: 'm' });
		const picker = screen.getByRole('dialog', { name: 'Move “9takes” to…' });
		const shared = within(picker).getByRole('button', { name: /Shared Thing/ });
		expect((shared as HTMLButtonElement).disabled).toBe(true);
		expect(shared.textContent).toContain('needs admin access on both');

		await fireEvent.click(within(picker).getByRole('button', { name: /Wayne Strategies/ }));
		const confirm = screen.getByRole('dialog', { name: 'Put 9takes inside Wayne Strategies?' });
		await fireEvent.click(within(confirm).getByRole('button', { name: 'Move inside' }));

		await waitFor(() => expect(mocks.setProjectParent).toHaveBeenCalledWith('nine', 'ws'));
		await waitFor(() =>
			expect(onPatch).toHaveBeenCalledWith([
				{ id: 'nine', patch: { parent_project_id: 'ws' } }
			])
		);
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		const toast = mocks.toastAdd.mock.calls.at(-1)![0];
		expect(toast.message).toBe('9takes is now inside Wayne Strategies.');

		toast.action!.onClick();
		// Undo spends the toast so it can't be pressed twice.
		expect(mocks.toastRemove).toHaveBeenCalledWith('toast-1');
		await waitFor(() => expect(mocks.setProjectParent).toHaveBeenLastCalledWith('nine', null));
	});

	it('groups tiles by what actually happened', async () => {
		renderDesktop();

		await arrange('By activity');

		const headings = screen
			.getAllByRole('heading', { level: 2 })
			.map((h) => h.textContent?.trim());
		expect(headings).toEqual(['Moving 1', 'Being shaped 1', 'No history yet 1']);
	});

	it('explains why a project that holds others cannot go inside one', async () => {
		renderDesktop();
		const tile = screen.getByRole('link', { name: /^Wayne Strategies/ });
		tile.focus();

		await fireEvent.keyDown(tile, { key: 'M' });
		const option = within(screen.getByRole('dialog')).getByRole('button', { name: /9takes/ });
		expect((option as HTMLButtonElement).disabled).toBe(true);
		expect(option.textContent).toContain('Wayne Strategies holds projects');
	});

	// The page's chat buttons (no longer the top bar's) ask the app shell to open the chat
	// about what is on screen: the open card's project, otherwise the whole Workspace.
	it('opens the page chat for the visible card as you switch projects and return to Workspace', async () => {
		const projects = [...PROJECTS, project('loose', 'Workspace', { kind: 'workspace' })];
		render(WorkspaceWithNavigation, { projects });
		await screen.findByRole('navigation');
		const open = async (_scope: 'Workspace' | 'Project') => {
			// Let the page settle on what it shows (the card, or none) before asking.
			await tick();
			openContextChat();
			return screen.findByRole('dialog', { name: 'Chat' });
		};
		const minimize = (chat: HTMLElement) =>
			fireEvent.click(within(chat).getByRole('button', { name: 'Minimize' }));

		const workspace = await open('Workspace');
		await minimize(workspace);
		await openFolderCard();
		const parent = await open('Project');
		expect(parent).toHaveAttribute('data-entity', 'ws');
		await minimize(parent);
		expect(await open('Project')).toBe(parent);
		await minimize(parent);

		await fireEvent.click(screen.getByRole('button', { name: /Redline/ }));
		const child = await open('Project');
		expect(child).toHaveAttribute('data-context', 'project');
		expect(child).toHaveAttribute('data-entity', 'redline');
		expect(JSON.parse(within(child).getByRole('status').textContent!)).toMatchObject({
			focusType: 'project-wide',
			projectId: 'redline',
			projectName: 'Redline'
		});
		await minimize(child);

		// Back clears the shallow card selection. Opening a loose item then selects
		// the Workspace's own card, which also belongs to Workspace chat.
		page.state = {};
		const home = await open('Workspace');
		expect(home).toHaveAttribute('data-context', 'global');
		await minimize(home);
		page.state = { desktopCard: 'loose' };
		await screen.findByRole('heading', { name: 'Unsorted' });
		expect(await open('Workspace')).toBe(home);
	});

	// A button can also say what its chat is about. A view opens at once; an id is looked up.
	it('opens the chat a button names by address, and brings the same one back', async () => {
		const TASK = 'c3000000-0000-4000-8000-000000000003';
		const focus = {
			focusType: 'task',
			focusEntityId: TASK,
			focusEntityName: 'Call Ana',
			projectId: 'redline',
			projectName: 'Redline'
		};
		const addressCalls = () =>
			fetchMock.mock.calls.filter(([url]) => url.startsWith('/api/agent/v2/address'));
		const answerTask = () =>
			fetchMock.mockImplementationOnce(async () =>
				ok({
					place: { kind: 'task', id: TASK, title: 'Call Ana' },
					launch: { contextType: 'global', initialProjectFocus: focus }
				})
			);
		const minimize = (chat: HTMLElement) =>
			fireEvent.click(within(chat).getByRole('button', { name: 'Minimize' }));
		render(WorkspaceWithNavigation, { projects: PROJECTS });
		await screen.findByRole('navigation');
		await tick();

		openContextChat({ view: 'calendar' });
		const calendar = await screen.findByRole('dialog', { name: 'Chat' });
		expect(calendar).toHaveAttribute('data-context', 'calendar');
		expect(addressCalls()).toHaveLength(0);
		await minimize(calendar);
		openContextChat({ view: 'calendar' });
		expect(await screen.findByRole('dialog', { name: 'Chat' })).toBe(calendar);
		await minimize(calendar);

		// A different thing: the calendar chat goes to the stack and the task's chat opens.
		answerTask();
		openContextChat({ id: TASK, kind: 'task' });
		const task = await screen.findByRole('dialog', { name: 'Chat' });
		expect(task).not.toBe(calendar);
		expect(addressCalls().map(([url]) => url)).toEqual([
			`/api/agent/v2/address?id=${TASK}&kind=task`
		]);
		expect(JSON.parse(within(task).getByRole('status').textContent!)).toEqual(focus);
		await minimize(task);

		answerTask();
		openContextChat({ id: TASK, kind: 'task' });
		expect(await screen.findByRole('dialog', { name: 'Chat' })).toBe(task);
		expect(mocks.logClientError).not.toHaveBeenCalled();
	});

	it("opens the page's own chat when an address is unknown or its lookup fails", async () => {
		const UNKNOWN = 'd4000000-0000-4000-8000-000000000004';
		render(WorkspaceWithNavigation, { projects: PROJECTS });
		await screen.findByRole('navigation');
		await tick();

		// Not found, or not readable by this person.
		fetchMock.mockImplementationOnce(
			async () =>
				new Response(JSON.stringify({ success: false, error: 'Item not found' }), {
					status: 404,
					headers: { 'Content-Type': 'application/json' }
				})
		);
		openContextChat({ id: UNKNOWN, kind: 'goal' });
		const fallback = await screen.findByRole('dialog', { name: 'Chat' });
		expect(fallback).toHaveAttribute('data-context', 'global');
		expect(within(fallback).getByRole('status').textContent).toBe('null');
		expect(mocks.logClientError).toHaveBeenCalledTimes(1);
		expect(mocks.logClientError.mock.calls[0]![1]).toMatchObject({
			endpoint: '/api/agent/v2/address',
			operation: 'chat_address_lookup',
			entityId: UNKNOWN,
			entityType: 'goal',
			metadata: { status: 404 }
		});
		await fireEvent.click(within(fallback).getByRole('button', { name: 'Minimize' }));

		// The network is down: the same page chat comes back, never an empty window.
		fetchMock.mockImplementationOnce(async () => {
			throw new TypeError('Failed to fetch');
		});
		openContextChat({ id: UNKNOWN });
		expect(await screen.findByRole('dialog', { name: 'Chat' })).toBe(fallback);
		expect(mocks.logClientError).toHaveBeenCalledTimes(2);
	});

	it('opens a project card in shallow history as the project view, its sub-projects beside', async () => {
		renderDesktop();

		await openFolderCard();
		// The card's address can be refreshed or shared (tasker 159).
		expect(pushState).toHaveBeenCalledWith('/projects?open=project:ws', {
			desktopCard: 'ws',
			desktopDepth: 1
		});
		await screen.findByRole('heading', { name: 'Wayne Strategies' });
		// The card's crumb and Collapse frame the view; its sub-projects stay draggable.
		const card = within(screen.getByRole('article', { name: 'Wayne Strategies' }));
		expect(card.getByRole('button', { name: 'Workspace' })).toBeTruthy();
		expect(
			card.getByRole('button', { name: 'Collapse and go back to your Workspace' })
		).toBeTruthy();
		const nested = screen.getByRole('region', { name: 'Nested projects' });
		const row = within(nested).getByRole('button', { name: /Redline/ });
		expect(row.closest('[data-drag-kind="project"]')?.getAttribute('data-drag-id')).toBe(
			'redline'
		);
		// The full page link is gone: this is the project's page now.
		expect(screen.queryByRole('link', { name: /Open project/ })).toBeNull();
	});

	it('opens a link to an old project page in place, without leaving /projects', async () => {
		renderDesktop();
		await openFolderCard();
		await screen.findByRole('heading', { name: 'Wayne Strategies' });
		// "Move to…" in an editor goes to the old Organize address.
		mocks.linkTarget.mockReturnValueOnce({
			projectId: 'ws',
			item: null,
			arrival: new URLSearchParams('tool=organize&ref=task:t1')
		});
		const cancel = vi.fn();
		const navigate = mocks.beforeNavigate.at(-1)!;
		navigate({
			type: 'goto',
			to: { url: new URL(`${window.location.origin}/projects/ws/organize?task=t1`) },
			cancel
		});
		expect(cancel).toHaveBeenCalled();
		expect((await screen.findByTestId('view-arrived')).textContent).toBe(
			'tool=organize&ref=task%3At1'
		);
		// Any other navigation goes ahead.
		const other = vi.fn();
		navigate({
			type: 'link',
			to: { url: new URL(`${window.location.origin}/today`) },
			cancel: other
		});
		expect(other).not.toHaveBeenCalled();
	});

	it('moves a doc with its nested docs from the Workspace card', async () => {
		page.state = { desktopCard: 'ws', desktopDepth: 1 };
		const { onPatch } = renderDesktop({ projects: WS_AS_WORKSPACE });

		await fireEvent.click(await screen.findByRole('tab', { name: /docs/i }));
		await screen.findByText('Pricing notes');
		// START HERE never leaves its project.
		expect(screen.getByTitle('START HERE stays in this project.')).toBeTruthy();
		// Calendar moves are on in production, so dated tasks move like any other.
		await fireEvent.click(screen.getByRole('tab', { name: /Tasks/ }));
		expect(
			screen.queryByTitle("Dated tasks can't move yet: calendar moves are off.")
		).toBeNull();
		await fireEvent.click(screen.getByRole('tab', { name: /docs/i }));

		const row = screen.getByText('Pricing notes').closest('[data-drag-kind]') as HTMLElement;
		await fireEvent.click(within(row).getByRole('button', { name: 'Move' }));
		const picker = screen.getByRole('dialog', { name: 'Move “Pricing notes” to…' });
		expect(within(picker).getByRole('button', { name: /Shared Thing/ }).textContent).toContain(
			'You can view Shared Thing but not add to it.'
		);
		await fireEvent.click(within(picker).getByRole('button', { name: /9takes/ }));

		const confirm = screen.getByRole('dialog', { name: 'Move “Pricing notes” to 9takes?' });
		await within(confirm).findByText('Its 1 nested doc moves with it. Links keep working.');
		const move = within(confirm).getByRole('button', { name: 'Move' }) as HTMLButtonElement;
		await waitFor(() => expect(move.disabled).toBe(false));
		await fireEvent.click(move);

		await waitFor(() =>
			expect(onPatch).toHaveBeenCalledWith([
				{ id: 'ws', patch: { document_count: 1 } },
				{ id: 'nine', patch: { document_count: 2 } }
			])
		);
		const apply = fetchMock.mock.calls.find(([url]) => url === '/api/onto/organize/apply')!;
		expect(JSON.parse(String(apply[1]!.body))).toMatchObject({
			confirmation_token: 'a'.repeat(32),
			moves: [
				{
					kind: 'document',
					id: 'd1',
					project_id: 'ws',
					destination_project_id: 'nine',
					parent_id: null,
					position: 0
				}
			],
			project_versions: { ws: '3', nine: '7' }
		});
		expect(mocks.toastAdd.mock.calls.at(-1)![0].message).toBe(
			'Moved “Pricing notes” to 9takes.'
		);
	});

	it('opens a document beside the list and walks into its nested folder', async () => {
		page.state = { desktopCard: 'ws', desktopDepth: 1 };
		renderDesktop({ projects: WS_AS_WORKSPACE });

		await fireEvent.click(await screen.findByRole('tab', { name: /docs/i }));
		await fireEvent.click(await screen.findByRole('button', { name: 'Pricing notes' }));
		// Opening pushes one entry, so Back closes the reader before the card.
		expect(pushState).toHaveBeenLastCalledWith('/projects?open=document:d1', {
			desktopCard: 'ws',
			desktopDepth: 2,
			desktopPeek: { kind: 'document', id: 'd1' },
			desktopPeekPushed: true
		});
		await vi.dynamicImportSettled();
		expect(await screen.findByText('Body of d1')).toBeTruthy();
		// The card stays a card: no modal opened.
		expect(screen.queryByRole('dialog')).toBeNull();

		// J walks into the folder: the next doc is nested, and its folder opens.
		await fireEvent.keyDown(window, { key: 'j' });
		expect(replaceState).toHaveBeenLastCalledWith(
			'/projects?open=document:d2',
			expect.objectContaining({ desktopPeek: { kind: 'document', id: 'd2' } })
		);
		expect(await screen.findByText('Body of d2')).toBeTruthy();
		const nested = screen.getByRole('button', { name: 'Old prices' });
		expect(nested.getAttribute('aria-current')).toBe('true');
	});

	it('completes a task from the reader and opens and closes its chat', async () => {
		const back = vi.spyOn(history, 'back').mockImplementation(() => undefined);
		page.state = { desktopCard: 'ws', desktopDepth: 1 };
		const { onDataChanged } = renderDesktop({ projects: WS_AS_WORKSPACE });

		await fireEvent.click(await screen.findByRole('tab', { name: /Tasks/ }));
		await fireEvent.click(await screen.findByRole('button', { name: 'Call Ana' }));
		await vi.dynamicImportSettled();
		// The status row's Done (the header no longer carries a check).
		const markDone = (await screen.findByRole('button', {
			name: 'Done'
		})) as HTMLButtonElement;
		await waitFor(() => expect(markDone.disabled).toBe(false));
		await fireEvent.click(markDone);
		await waitFor(() =>
			expect(
				fetchMock.mock.calls.find(
					([url, init]) => url === '/api/onto/tasks/t1' && init?.method === 'PATCH'
				)?.[1]?.body
			).toBe(JSON.stringify({ state_key: 'done' }))
		);
		await waitFor(() => expect(onDataChanged).toHaveBeenCalled());
		// The row stays where it was, checked off, while you read it (even after the card's
		// next read), and the Done pile counts it at once.
		const row = screen.getByRole('button', { name: 'Call Ana' });
		expect(row.getAttribute('aria-current')).toBe('true');
		expect(row.className).toContain('line-through');
		expect(row.closest('[data-row-id]')?.querySelector('.glyph.checked')).toBeTruthy();
		const rows = [...document.querySelectorAll('[data-row-id]')].map((el) =>
			el.getAttribute('data-row-id')
		);
		expect(rows.indexOf('t1')).toBeLessThan(rows.indexOf('t2'));
		expect(screen.getByRole('button', { name: /^Done\s*1$/ })).toBeTruthy();
		// Archive sits at the end of the task.
		expect(screen.getByRole('button', { name: 'Archive this task' })).toBeTruthy();

		// The reader's brain bolt opens the full chat window about the task.
		await fireEvent.click(screen.getByRole('button', { name: 'Chat about this task' }));
		const chat = await screen.findByRole('dialog', { name: 'chat task in ws' });
		expect(screen.queryByRole('region', { name: 'chat task in ws' })).toBeNull();

		// The window keeps its own keys: Esc under it leaves the reader open.
		await fireEvent.keyDown(window, { key: 'Escape' });
		expect(back).not.toHaveBeenCalled();
		await fireEvent.click(within(chat).getByRole('button', { name: 'Close' }));
		expect(screen.queryByRole('dialog', { name: 'chat task in ws' })).toBeNull();
		await fireEvent.keyDown(window, { key: 'Escape' });
		await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
	});

	it('reads earlier chats only when their tab is asked for, and picks one back up', async () => {
		page.state = { desktopCard: 'ws', desktopDepth: 1 };
		renderDesktop({ projects: WS_AS_WORKSPACE });
		const chatReads = () =>
			fetchMock.mock.calls.filter(([url]) => url.includes('/recent-chats?')).length;

		// Opening the card reads the card and nothing about its chats.
		await fireEvent.click(await screen.findByRole('tab', { name: /docs/i }));
		await screen.findByText('Pricing notes');
		const tab = screen.getByRole('tab', { name: 'Chats' });
		expect(chatReads()).toBe(0);

		await fireEvent.click(tab);
		const row = await screen.findByRole('button', { name: /Pricing page rewrite/ });
		expect(row.textContent).toContain('8 messages · about Pricing notes');
		// The count shows once the list has been read.
		expect(within(tab).getByText('1')).toBeTruthy();
		// Coming back to the tab shows the list already read.
		await fireEvent.click(screen.getByRole('tab', { name: /docs/i }));
		await fireEvent.click(screen.getByRole('tab', { name: /Chats/ }));
		expect(chatReads()).toBe(1);

		// The chat opens in the chat window with its messages, not as a new chat.
		await fireEvent.click(screen.getByRole('button', { name: /Pricing page rewrite/ }));
		const chat = await screen.findByRole('dialog', { name: 'earlier chat chat-1' });
		expect(
			screen
				.getByRole('button', { name: /Pricing page rewrite/ })
				.getAttribute('aria-current')
		).toBe('true');

		// Closing the chat re-reads the list, so a new chat shows up in it.
		await fireEvent.click(within(chat).getByRole('button', { name: 'Close' }));
		await waitFor(() => expect(chatReads()).toBe(2));
	});

	it('opens Workspace chat from the Workspace card, and lists those chats in its tab', async () => {
		const workspace = project('loose', 'Workspace', { kind: 'workspace' });
		page.state = { desktopCard: 'loose', desktopDepth: 1 };
		render(ProjectDesktop, {
			props: {
				projects: [...PROJECTS, workspace],
				visible: [...PROJECTS, workspace],
				completed: [],
				searching: false,
				workspaceId: 'loose',
				onPatch: vi.fn(),
				onOpenFull: vi.fn(),
				onDataChanged: vi.fn()
			}
		});

		await screen.findByRole('heading', { name: 'Unsorted' });
		await fireEvent.click(screen.getByRole('button', { name: 'Open Workspace chat' }));
		// Workspace chat itself: the selector-free global context, no project focus.
		const chat = await screen.findByRole('dialog', { name: 'Workspace chat' });
		expect(screen.queryByText(/All of Workspace/)).toBeNull();
		await fireEvent.click(within(chat).getByRole('button', { name: 'Close' }));

		await fireEvent.click(screen.getByRole('tab', { name: 'Chats' }));
		await screen.findByRole('button', { name: /Pricing page rewrite/ });
		expect(
			fetchMock.mock.calls.some(
				([url]) =>
					url.startsWith('/api/onto/projects/loose/recent-chats?') &&
					url.includes('include=workspace_chats')
			)
		).toBe(true);
	});

	it('keeps the tiles and the Workspace list built under an open card', async () => {
		renderDesktop();
		const tile = screen.getByRole('link', { name: /^Wayne Strategies/ });
		const home = tile.closest<HTMLElement>('.home')!;

		await openFolderCard();
		await screen.findByRole('heading', { name: 'Wayne Strategies' });
		// Hidden under the card (so nothing in it can be reached), not removed.
		expect(home.hidden).toBe(true);
		expect(tile.isConnected).toBe(true);
		expect(screen.queryByRole('link', { name: /^Wayne Strategies/ })).toBeNull();

		// Back out of the card: the same tile, not a rebuilt one.
		page.state = {};
		await waitFor(() => expect(home.hidden).toBe(false));
		expect(screen.getByRole('link', { name: /^Wayne Strategies/ })).toBe(tile);
	});

	it('follows the address when Back lands before a zoom has drawn its first frame', async () => {
		// A browser with View Transitions whose update hasn't run yet when Back arrives.
		const queued: Array<() => Promise<void>> = [];
		const original = Object.getOwnPropertyDescriptor(document, 'startViewTransition');
		const startViewTransition = (update: () => Promise<void> | void) => {
			let done = () => {};
			const updateCallbackDone = new Promise<void>((resolve) => (done = resolve));
			let ran = false;
			const run = async () => {
				if (ran) return;
				ran = true;
				await update();
				done();
			};
			queued.push(run);
			return {
				ready: Promise.resolve(),
				updateCallbackDone,
				finished: updateCallbackDone,
				skipTransition: () => void run()
			};
		};
		Object.defineProperty(document, 'startViewTransition', {
			configurable: true,
			value: startViewTransition
		});
		try {
			renderDesktop();
			const tile = screen.getByRole('link', { name: /^9takes/ });
			const home = tile.closest<HTMLElement>('.home')!;
			await fireEvent.click(tile);
			expect(page.state.desktopCard).toBe('nine');
			await waitFor(() => expect(queued).toHaveLength(1));
			// Back, before the zoom's update has run (the desktop has seen it by then).
			page.state = {};
			flushSync();
			await queued[0]!();
			// The screen catches up with the address: the grid, not a card stranded open.
			await waitFor(() => {
				for (const run of queued) void run();
				expect(home.hidden).toBe(false);
			});
			expect(screen.queryByRole('heading', { name: '9takes' })).toBeNull();
		} finally {
			if (original) Object.defineProperty(document, 'startViewTransition', original);
			else Reflect.deleteProperty(document, 'startViewTransition');
		}
	});

	it('collapses back past every card it pushed', async () => {
		const go = vi.spyOn(history, 'go').mockImplementation(() => undefined);
		page.state = { desktopCard: 'redline', desktopDepth: 2 };
		renderDesktop();

		await screen.findByRole('heading', { name: 'Redline' });
		await fireEvent.keyDown(window, { key: 'Escape' });

		expect(go).toHaveBeenCalledWith(-2);
	});

	it('opens a search result: its project card, then the item in the reader (tasker 159)', async () => {
		const { component } = render(ProjectDesktop, {
			props: {
				projects: PROJECTS,
				visible: PROJECTS,
				completed: [],
				searching: false,
				onPatch: vi.fn(),
				onOpenFull: vi.fn()
			}
		});
		const desktop = component as unknown as {
			openAt: (projectId: string, item?: { kind: 'document'; id: string } | null) => boolean;
		};
		// A project you can open without it being a tile here still gets a card.
		expect(desktop.openAt('not-on-this-desktop')).toBe(true);
		await waitFor(() =>
			expect(pushState).toHaveBeenLastCalledWith(
				'/projects?open=project:not-on-this-desktop',
				expect.objectContaining({ desktopCard: 'not-on-this-desktop' })
			)
		);
		expect(desktop.openAt('ws', { kind: 'document', id: 'd1' })).toBe(true);
		await waitFor(() =>
			expect(pushState).toHaveBeenLastCalledWith(
				'/projects?open=document:d1',
				expect.objectContaining({
					desktopCard: 'ws',
					desktopPeek: { kind: 'document', id: 'd1' }
				})
			)
		);
		expect(pushState).toHaveBeenCalledWith(
			'/projects?open=project:ws',
			expect.objectContaining({ desktopCard: 'ws' })
		);
	});
});
