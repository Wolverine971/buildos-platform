// apps/web/src/lib/components/people/ProjectJoinArrival.test.ts
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/svelte';

const mocks = vi.hoisted(() => ({
	page: {
		url: new URL('https://buildos.app/projects/project-1?joined=1'),
		state: { desktopCard: 'project' }
	},
	afterNavigate: vi.fn(),
	goto: vi.fn(),
	replaceState: vi.fn(),
	success: vi.fn()
}));
vi.mock('$app/navigation', () => ({
	afterNavigate: mocks.afterNavigate,
	goto: mocks.goto,
	replaceState: mocks.replaceState
}));
vi.mock('$app/state', () => ({ page: mocks.page }));
vi.mock('$lib/stores/toast.store', () => ({
	TOAST_DURATION: { EXTENDED: 10000 },
	toastService: { success: mocks.success }
}));

import ProjectJoinArrival from './ProjectJoinArrival.svelte';

function arrive(props = { projectId: 'project-1', projectName: '9takes', isAuthenticated: true }) {
	const view = render(ProjectJoinArrival, { props });
	mocks.afterNavigate.mock.calls[0]?.[0]();
	return view;
}

beforeEach(() => {
	window.history.replaceState(
		{},
		'',
		'/projects/project-1?joined=1&agentSetup=write&tab=tasks#task-list'
	);
	mocks.page.url = new URL(window.location.href);
	mocks.replaceState.mockImplementation((url, state) => {
		// Like SvelteKit's shallow replaceState, update history without changing page.url.
		window.history.replaceState({}, '', url);
		mocks.page.state = state;
	});
	vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

describe('project arrival', () => {
	it('shows one named toast from destination data and consumes only the arrival marker', async () => {
		arrive();
		expect(mocks.success).toHaveBeenCalledExactlyOnceWith(
			'You joined 9takes',
			expect.objectContaining({ action: expect.objectContaining({ label: 'Agent setup' }) })
		);
		mocks.success.mock.calls[0]![1].action.onClick();
		expect(mocks.goto).toHaveBeenCalledWith('/integrations#project=project-1&intent=write');
		expect(mocks.replaceState).toHaveBeenCalledWith(
			new URL('/projects/project-1?tab=tasks#task-list', window.location.origin),
			{ desktopCard: 'project' }
		);
		mocks.afterNavigate.mock.calls[0]?.[0]();
		expect(mocks.success).toHaveBeenCalledTimes(1);
		// Nothing else lands on the first look: no push-notification bar.
		expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
		expect(screen.queryByRole('button', { name: /push notifications/i })).toBeNull();
		expect(fetch).not.toHaveBeenCalled();
	});

	it('does not replay arrival when Back remounts the project with its original route URL', async () => {
		const view = arrive();
		expect(mocks.page.url.searchParams.get('joined')).toBe('1');
		expect(new URL(window.location.href).searchParams.has('joined')).toBe(false);
		view.unmount();
		mocks.afterNavigate.mockClear();

		// Back restores the consumed address, but route data retains SvelteKit's original URL.
		arrive();
		expect(mocks.success).toHaveBeenCalledExactlyOnceWith(
			'You joined 9takes',
			expect.objectContaining({ action: expect.objectContaining({ label: 'Agent setup' }) })
		);
		expect(mocks.replaceState).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
	});

	it('welcomes a person-only invite without offering to connect an agent', () => {
		window.history.replaceState({}, '', '/projects/project-1?joined=1');
		arrive();
		expect(mocks.success).toHaveBeenCalledExactlyOnceWith('You joined 9takes');
	});

	it('does nothing on ordinary project visits or without authenticated data', () => {
		window.history.replaceState({}, '', '/projects/project-1');
		mocks.page.url = new URL(window.location.href);
		arrive().unmount();
		mocks.afterNavigate.mockClear();
		window.history.replaceState({}, '', '/projects/project-1?joined=1');
		mocks.page.url = new URL(window.location.href);
		arrive({ projectId: 'project-1', projectName: '9takes', isAuthenticated: false });
		expect(mocks.success).not.toHaveBeenCalled();
		expect(mocks.replaceState).not.toHaveBeenCalled();
		expect(fetch).not.toHaveBeenCalled();
	});
});
