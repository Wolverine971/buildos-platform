// apps/web/src/lib/components/project/workspace/ProjectWorkspace.test.ts
// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { goto, pushState } from '$app/navigation';
import { createCompleteProjectTasksCoverage } from '$lib/utils/project-task-board';
import { notifyDataMutation } from '$lib/stores/projectDataMutations';
import { fetchProjectCalendarSummary } from '$lib/components/project/project-calendar-summary';
import ProjectWorkspace from './ProjectWorkspace.svelte';

const mocks = vi.hoisted(() => ({
	trackLoopEvent: vi.fn()
}));

vi.mock('$app/navigation', () => ({
	goto: vi.fn(),
	pushState: vi.fn(),
	replaceState: vi.fn()
}));

vi.mock('$app/state', () => ({
	page: { state: {} }
}));

// The header's Calendar shortcut makes its own request; keep it out of the fetch counts here.
vi.mock('$lib/components/project/project-calendar-summary', () => ({
	fetchProjectCalendarSummary: vi.fn(async () => null)
}));
vi.mock('$lib/services/loop-telemetry', () => ({
	trackLoopEvent: mocks.trackLoopEvent
}));

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const LONG_NAME =
	'International multi-market research, launch operations, customer migration, partner enablement, and post-launch learning program';
const LONG_BRIEF = `Build a durable operating system for a complex launch spanning product, research, partnerships, customer migration, and post-launch learning. The team needs one place to understand the decision, the current constraint, and what changes next.

The work crosses several owners and time zones. This brief deliberately contains enough detail to test whether the page preserves scan speed without hiding the full context from people who need it.

Success means the team can see the current objective, understand the sequence of commitments, and recover the reasoning behind important changes without scheduling another status meeting.`;
const CONTEXT_DOCUMENT_ID = '33333333-3333-4333-8333-333333333333';
const THINKING_LOG_ID = '55555555-5555-4555-8555-555555555555';

function apiResponse(data: Record<string, unknown>) {
	return new Response(JSON.stringify({ success: true, data }), {
		status: 200,
		headers: { 'Content-Type': 'application/json' }
	});
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((resolvePromise) => {
		resolve = resolvePromise;
	});
	return { promise, resolve };
}

function skeletonData(deferredFullData: Promise<unknown>) {
	return projectData({
		skeleton: true,
		counts: {
			task_count: 0,
			document_count: 0,
			goal_count: 0,
			plan_count: 0,
			milestone_count: 0,
			risk_count: 0,
			image_count: 0
		},
		deferredFullData
	});
}

function contextDocument() {
	const content = [
		'# START HERE - Project',
		'',
		'<!-- managed:status v=1 -->',
		'**State:** active · **Stage:** execution',
		'**Now:** 4 open tasks · 1 overdue',
		'**Next step:** Ship the launch email.',
		'_Last refreshed 2026-07-22T12:00:00.000Z from project snapshot._',
		'<!-- /managed:status -->',
		'',
		'## What this is',
		'This is the canonical project brief.'
	].join('\n');
	return {
		id: CONTEXT_DOCUMENT_ID,
		project_id: PROJECT_ID,
		title: 'START HERE - Project',
		type_key: 'document.context.project',
		state_key: 'active',
		content,
		props: {},
		created_at: '2026-07-01T12:00:00.000Z',
		updated_at: '2026-07-22T12:00:00.000Z',
		deleted_at: null
	};
}

function seededContextDocument() {
	return {
		...contextDocument(),
		content: [
			'# START HERE - Project',
			'',
			'<!-- managed:status v=1 -->',
			'**State:** Unknown',
			'**Now:** No project snapshot has been rendered yet.',
			'**Next step:** Not captured yet.',
			'<!-- /managed:status -->',
			'',
			'## What this is',
			'This is the canonical project brief.'
		].join('\n'),
		updated_at: '2026-08-27T12:00:00.000Z'
	};
}

function projectDocument() {
	return {
		id: '44444444-4444-4444-8444-444444444444',
		project_id: PROJECT_ID,
		title: 'Launch research',
		type_key: 'document',
		state_key: 'active',
		content: '# Launch research',
		props: {},
		created_by: '22222222-2222-4222-8222-222222222222',
		created_at: '2026-08-01T12:00:00.000Z',
		updated_at: '2026-08-14T12:00:00.000Z',
		deleted_at: null
	};
}

function projectData(overrides: Record<string, unknown> = {}) {
	return {
		skeleton: false,
		projectId: PROJECT_ID,
		access: {
			canEdit: true,
			canAdmin: true,
			canInvite: true,
			canViewLogs: true,
			isOwner: true,
			isAuthenticated: true,
			currentActorId: '22222222-2222-4222-8222-222222222222'
		},
		project: {
			id: PROJECT_ID,
			name: 'Project',
			description: null,
			state_key: 'active',
			type_key: 'project',
			next_step_short: null,
			start_at: '2026-07-01T12:00:00.000Z',
			end_at: '2027-02-28T12:00:00.000Z',
			doc_structure: null,
			props: {},
			icon_svg: null,
			icon_concept: null,
			created_by: '22222222-2222-4222-8222-222222222222',
			created_at: '2026-07-01T12:00:00.000Z',
			updated_at: '2026-07-22T12:00:00.000Z'
		},
		tasks: [],
		tasks_coverage: createCompleteProjectTasksCoverage([]),
		documents: [],
		goals: [],
		plans: [],
		milestones: [],
		risks: [],
		events: [],
		context_document: null,
		images: [],
		...overrides
	};
}

function goals(count: number) {
	return Array.from({ length: count }, (_, index) => ({
		id: `goal-${index}`,
		name: `Goal ${index + 1}`,
		state_key: 'active',
		target_date: '2027-01-15T12:00:00.000Z',
		deleted_at: null
	}));
}

function plans(count: number) {
	return Array.from({ length: count }, (_, index) => ({
		id: `plan-${index}`,
		name: `Plan ${index + 1}`,
		description: 'Coordinate the launch workstreams.',
		state_key: 'active',
		deleted_at: null
	}));
}

describe('ProjectWorkspace edge states', () => {
	it('does not present loading data as empty and hydrates without a duplicate fetch', async () => {
		const load = deferred<unknown>();
		render(ProjectWorkspace, { props: { data: skeletonData(load.promise) as any } });
		expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'true');
		expect(screen.getByText('Loading project overview')).toBeInTheDocument();
		expect(screen.queryByText('No direction set yet')).not.toBeInTheDocument();
		expect(screen.queryByText('No milestones yet')).not.toBeInTheDocument();
		expect(screen.queryByText('No open risks')).not.toBeInTheDocument();
		expect(screen.getByRole('tab', { name: 'Structure' })).toBeInTheDocument();
		expect(screen.getByRole('tab', { name: 'Knowledge base' })).toBeInTheDocument();
		load.resolve({
			ok: true,
			data: projectData({ goals: goals(1), documents: [projectDocument()] })
		});
		expect(await screen.findByText('1 goal')).toBeInTheDocument();
		expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-busy', 'false');
		expect(screen.getByRole('tab', { name: 'Structure' })).toBeInTheDocument();
		expect(screen.getByRole('tab', { name: 'Knowledge base' })).toBeInTheDocument();
		expect(
			vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/full?'))
		).toHaveLength(0);
	});

	it.each(['overview', 'work', 'docs', 'activity'])(
		'keeps a failed %s load distinct from an empty workspace',
		async (view) => {
			window.history.replaceState({}, '', `/workspace?view=${view}`);
			render(ProjectWorkspace, {
				props: {
					data: skeletonData(
						Promise.resolve({ ok: false, error: 'Temporary outage' })
					) as any
				}
			});
			expect(await screen.findByRole('alert')).toHaveTextContent('Temporary outage');
			expect(screen.getByRole('tab', { name: 'Structure' })).toBeInTheDocument();
			expect(screen.getByRole('tab', { name: 'Knowledge base' })).toBeInTheDocument();
			expect(screen.queryByText('No direction set yet')).not.toBeInTheDocument();
			expect(screen.queryByText('No open risks')).not.toBeInTheDocument();
			// None of the data-dependent panels should mount from failed hydration.
			expect(
				screen.getByRole('tabpanel').querySelector('section, button, [role="region"]')
			).toBeNull();
		}
	);

	it('retries the endpoint once, then shows the fresh data', async () => {
		render(ProjectWorkspace, {
			props: {
				data: skeletonData(Promise.resolve({ ok: false, error: 'Temporary outage' })) as any
			}
		});
		const retryButton = await screen.findByRole('button', { name: 'Try again' });
		const retry = deferred<Response>();
		vi.mocked(fetch).mockClear();
		vi.mocked(fetch).mockReturnValueOnce(retry.promise);
		await fireEvent.click(retryButton);
		await fireEvent.click(retryButton);
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(fetch).toHaveBeenCalledWith(
			`/api/onto/projects/${PROJECT_ID}/full?profile=v2-initial`,
			undefined
		);
		expect(screen.getByText('Loading project overview')).toBeInTheDocument();
		retry.resolve(
			apiResponse(projectData({ goals: goals(1), documents: [projectDocument()] }))
		);
		expect(await screen.findByText('1 goal')).toBeInTheDocument();
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
		expect(screen.getByRole('tab', { name: 'Knowledge base' })).toBeInTheDocument();
	});

	it('allows another fresh retry after the endpoint fails', async () => {
		render(ProjectWorkspace, {
			props: {
				data: skeletonData(Promise.resolve({ ok: false, error: 'Initial failure' })) as any
			}
		});
		await screen.findByRole('alert');
		vi.mocked(fetch).mockClear();
		vi.mocked(fetch).mockRejectedValueOnce(new Error('Still offline'));
		await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByRole('alert')).toHaveTextContent('Still offline');
		vi.mocked(fetch).mockResolvedValueOnce(apiResponse(projectData({ goals: goals(1) })));
		await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText('1 goal')).toBeInTheDocument();
		// Project-data fetches only: the Overview's Team section loads on its own.
		const projectDataCalls = vi
			.mocked(fetch)
			.mock.calls.filter(([url]) =>
				String(url).includes(`/api/onto/projects/${PROJECT_ID}/full`)
			);
		expect(projectDataCalls).toHaveLength(2);
	});

	it('holds chat mutation refreshes behind a pending hydration retry', async () => {
		window.history.replaceState({}, '', '/workspace?view=work');
		const task = {
			id: 'task-1',
			project_id: PROJECT_ID,
			title: 'Before chat',
			state_key: 'todo',
			props: {},
			deleted_at: null,
			start_at: null,
			due_at: null,
			priority: 3
		};
		render(ProjectWorkspace, {
			props: {
				data: skeletonData(Promise.resolve({ ok: false, error: 'Temporary outage' })) as any
			}
		});
		await screen.findByRole('alert');
		const retry = deferred<Response>();
		vi.mocked(fetch).mockClear();
		vi.mocked(fetch).mockReturnValueOnce(retry.promise);
		vi.mocked(fetch).mockResolvedValueOnce(
			apiResponse({ task: { ...task, title: 'After chat' } })
		);
		await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		notifyDataMutation({
			hasChanges: true,
			totalMutations: 1,
			affectedProjectIds: [PROJECT_ID],
			hasMessagesSent: true,
			mutations: [
				{
					entityKind: 'task',
					entityId: task.id,
					operation: 'update',
					projectIds: [PROJECT_ID]
				}
			]
		});
		await Promise.resolve();
		expect(fetch).toHaveBeenCalledTimes(1);
		retry.resolve(
			apiResponse(
				projectData({
					tasks: [task],
					tasks_coverage: createCompleteProjectTasksCoverage([task] as any)
				})
			)
		);
		// The full suite under coverage on CI renders slowly; the wait is generous, the check is not.
		expect(await screen.findByText('After chat', {}, { timeout: 5_000 })).toBeInTheDocument();
		expect(screen.queryByText('Before chat')).not.toBeInTheDocument();
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(fetch).toHaveBeenLastCalledWith('/api/onto/tasks/task-1', undefined);
	});

	it('does not fetch document content from hydration that finishes after unmount', async () => {
		const load = deferred<unknown>();
		const { unmount } = render(ProjectWorkspace, {
			props: { data: skeletonData(load.promise) as any }
		});
		unmount();
		vi.mocked(fetch).mockClear();
		load.resolve({
			ok: true,
			data: projectData({ context_document: { ...contextDocument(), content: null } })
		});
		await load.promise;
		expect(fetch).not.toHaveBeenCalled();
	});

	it('updates a visible task after chat closes without refetching the project', async () => {
		window.history.replaceState({}, '', '/workspace?view=work');
		const task = {
			id: 'task-1',
			project_id: PROJECT_ID,
			title: 'Before chat',
			state_key: 'todo',
			props: {},
			deleted_at: null,
			start_at: null,
			due_at: null,
			priority: 3
		};
		render(ProjectWorkspace, {
			props: {
				data: projectData({
					tasks: [task],
					tasks_coverage: createCompleteProjectTasksCoverage([task] as any)
				}) as any
			}
		});
		expect(await screen.findByText('Before chat')).toBeInTheDocument();
		vi.mocked(fetch).mockClear();
		vi.mocked(fetch).mockResolvedValueOnce(
			apiResponse({ task: { ...task, title: 'After chat' } })
		);
		notifyDataMutation({
			hasChanges: true,
			totalMutations: 1,
			affectedProjectIds: [PROJECT_ID],
			hasMessagesSent: true,
			mutations: [
				{
					entityKind: 'task',
					entityId: task.id,
					operation: 'update',
					projectIds: [PROJECT_ID]
				}
			]
		});
		// The full suite under coverage on CI renders slowly; the wait is generous, the check is not.
		expect(await screen.findByText('After chat', {}, { timeout: 5_000 })).toBeInTheDocument();
		expect(screen.queryByText('Before chat')).not.toBeInTheDocument();
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(fetch).toHaveBeenCalledWith('/api/onto/tasks/task-1', undefined);
		expect(screen.getByRole('tab', { name: /Structure/ })).toHaveAttribute(
			'aria-selected',
			'true'
		);
	});

	it('refreshes an already mounted document tree after a chat document write', async () => {
		window.history.replaceState({}, '', '/workspace?view=docs');
		const doc = projectDocument();
		const data = projectData({ documents: [doc] });
		data.project.doc_structure = { version: 1, root: [{ id: doc.id, order: 0 }] } as any;
		render(ProjectWorkspace, { props: { data: data as any } });
		expect(await screen.findByText(doc.title)).toBeInTheDocument();
		vi.mocked(fetch).mockClear();
		vi.mocked(fetch).mockImplementation(async (input) => {
			const url = String(input);
			if (url === `/api/onto/projects/${PROJECT_ID}/doc-tree/images`)
				return apiResponse({ images: [], links: [] });
			if (url === `/api/onto/projects/${PROJECT_ID}/doc-tree?include_content=false`)
				return apiResponse({
					structure: data.project.doc_structure,
					documents: { [doc.id]: { ...doc, title: 'Edited through chat' } },
					unlinked: [],
					archived: []
				});
			throw new Error(`Unexpected fetch: ${url}`);
		});
		notifyDataMutation({
			hasChanges: true,
			totalMutations: 1,
			affectedProjectIds: [PROJECT_ID],
			hasMessagesSent: true,
			mutations: [
				{
					entityKind: 'document',
					entityId: doc.id,
					operation: 'update',
					projectIds: [PROJECT_ID]
				}
			]
		});
		expect(await screen.findByText('Edited through chat')).toBeInTheDocument();
		expect(screen.queryByText(doc.title)).not.toBeInTheDocument();
		expect(fetch).toHaveBeenCalledWith(
			`/api/onto/projects/${PROJECT_ID}/doc-tree?include_content=false`,
			undefined
		);
		expect(
			vi
				.mocked(fetch)
				.mock.calls.filter(
					([url]) =>
						String(url) ===
						`/api/onto/projects/${PROJECT_ID}/doc-tree?include_content=false`
				)
		).toHaveLength(1);
	});

	it('labels old counts and reloads the latest snapshot when returning to the workspace', async () => {
		render(ProjectWorkspace, {
			props: {
				data: projectData({
					// Not empty: an empty project shows its first-step screen instead of Start Here.
					goals: goals(1),
					context_document: contextDocument(),
					documents: [projectDocument()]
				}) as any
			}
		});
		expect(await screen.findByText(/Out of date · last refreshed/)).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Update' })).toBeInTheDocument();
		expect(screen.getByText('Ship the launch email.')).toBeInTheDocument();
		const refreshed = {
			...contextDocument(),
			content: contextDocument()
				.content.replace('2026-07-22T12:00:00.000Z', '2026-08-15T12:00:00.000Z')
				.replace('Ship the launch email.', 'Send the launch email to the waitlist.')
		};
		const documentReads = () =>
			vi
				.mocked(fetch)
				.mock.calls.filter(([url]) =>
					String(url).startsWith(`/api/onto/documents/${contextDocument().id}`)
				).length;
		const start = Date.now();
		const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
		try {
			// A quick alt-tab reads nothing again.
			const readsBefore = documentReads();
			await fireEvent.blur(window);
			await fireEvent.focus(window);
			expect(documentReads()).toBe(readsBefore);

			// Back after a real absence: the snapshot catches up.
			await fireEvent.blur(window);
			clock.mockReturnValue(start + 61_000);
			// Route by URL: the Overview's Team section refreshes on return too.
			const defaultFetch = vi.mocked(fetch).getMockImplementation();
			vi.mocked(fetch).mockImplementation(async (input, init) =>
				String(input).startsWith(`/api/onto/documents/${contextDocument().id}`)
					? apiResponse({ document: refreshed })
					: defaultFetch
						? defaultFetch(input, init)
						: apiResponse({})
			);
			await fireEvent.focus(window);
			await waitFor(() =>
				expect(screen.queryByText(/Out of date · last refreshed/)).not.toBeInTheDocument()
			);
			expect(screen.getByText('Send the launch email to the waitlist.')).toBeInTheDocument();
		} finally {
			clock.mockRestore();
		}
	});
	beforeEach(() => {
		// These tests drive the task board; the Structure tab's outline has its own tests.
		localStorage.setItem('buildos:project-task-view', 'board');
		window.history.replaceState({}, '', '/workspace?view=overview');
		vi.stubGlobal('scrollTo', vi.fn());
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith(`/api/projects/${PROJECT_ID}/briefs/latest`)) {
					return apiResponse({
						brief: {
							id: 'brief-1',
							project_id: PROJECT_ID,
							brief_content:
								"# Today's focus\n\nShip the simplified project workspace.",
							brief_date: '2026-08-14',
							generation_status: 'completed',
							generation_error: null,
							metadata: null,
							created_at: '2026-08-14T12:00:00.000Z',
							updated_at: '2026-08-14T12:00:00.000Z'
						}
					});
				}
				if (url.endsWith(`/api/onto/projects/${PROJECT_ID}/notification-settings`)) {
					return apiResponse({
						settings: {
							project_id: PROJECT_ID,
							member_count: 2,
							is_shared_project: true,
							project_default_enabled: true,
							member_enabled: true,
							effective_enabled: true,
							member_overridden: false,
							can_manage_default: true
						}
					});
				}
				if (url.endsWith(`/api/onto/projects/${PROJECT_ID}/start-here`)) {
					return apiResponse({
						document: seededContextDocument(),
						created: true,
						version_recorded: true,
						refresh_queued: true,
						refresh_job_id: 'snapshot-job-1'
					});
				}
				if (url.endsWith(`/api/onto/documents/${CONTEXT_DOCUMENT_ID}`)) {
					return apiResponse({ document: contextDocument() });
				}
				if (url.includes(`/api/onto/projects/${PROJECT_ID}/logs?`)) {
					return apiResponse({ logs: [], total: 0, hasMore: false });
				}
				if (url.includes(`/api/onto/projects/${PROJECT_ID}/recent-chats?`)) {
					return apiResponse({
						chats: [
							{
								id: 'chat-1',
								title: 'Launch positioning review',
								summary: 'Compared the launch narrative with customer research.',
								chat_topics: ['positioning'],
								context_type: 'project',
								entity_id: PROJECT_ID,
								message_count: 8,
								status: 'completed',
								focus_label: 'Launch plan',
								focus_type: 'plan',
								created_at: '2026-08-20T10:00:00.000Z',
								updated_at: '2026-08-20T11:00:00.000Z',
								last_message_at: '2026-08-20T11:00:00.000Z',
								last_activity_at: '2026-08-20T11:00:00.000Z'
							}
						],
						total: 1,
						hasMore: false
					});
				}
				throw new Error(`Unexpected fetch: ${url}`);
			})
		);
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
		vi.clearAllMocks();
	});

	it('reads a goal in the reader, edits it in its full form, and refreshes only that goal', async () => {
		const originalFetch = vi.mocked(fetch).getMockImplementation()!;
		let goal = { ...goals(1)[0]!, name: 'Launch goal', project_id: PROJECT_ID };
		vi.mocked(fetch).mockImplementation(async (input, init) => {
			const url = String(input);
			if (url.includes(`/api/onto/goals/${goal.id}`)) {
				if (init?.method === 'PATCH') goal = { ...goal, ...JSON.parse(String(init.body)) };
				return apiResponse({ goal });
			}
			if (url.includes('/api/onto/comments')) return apiResponse({ comments: [], total: 0 });
			if (url.endsWith(`/api/onto/projects/${PROJECT_ID}/structure`)) {
				return apiResponse({
					items: [
						{ kind: 'goal', id: goal.id, title: goal.name, state: 'active', due: null }
					],
					homes: {},
					aims: {},
					filings: {},
					sorter: { available: false, running: false },
					truncated: false
				});
			}
			return originalFetch(input, init);
		});
		// Goals live in the Structure tab's outline now.
		localStorage.setItem('buildos:project-task-view', 'outline');
		render(ProjectWorkspace, { data: projectData({ goals: [goal] }) as any });
		await fireEvent.click(screen.getByRole('tab', { name: 'Structure' }));
		const tree = await screen.findByRole('tree', { name: 'Project structure' });
		await fireEvent.click((await within(tree).findByText('Launch goal')).closest('button')!);
		// The reader is lazy-loaded. Wait for its import separately so a cold CI
		// transform is not mistaken for a missing reader by the DOM query timeout.
		await vi.dynamicImportSettled();
		await screen.findByRole('heading', { name: 'Launch goal' });
		// The click starts the read; the reader takes it instead of reading again.
		expect(
			vi
				.mocked(fetch)
				.mock.calls.filter(([url]) => String(url).includes(`/goals/${goal.id}/full`))
		).toHaveLength(1);

		// The goal's full form opens from the Details panel (words and facts edit in place).
		await fireEvent.click(screen.getByRole('button', { name: 'Expand details' }));
		await vi.dynamicImportSettled();
		await fireEvent.click(await screen.findByRole('button', { name: 'Open the full editor' }));
		await vi.dynamicImportSettled();
		await fireEvent.input(await screen.findByDisplayValue('Launch goal'), {
			target: { value: 'Updated launch goal' }
		});
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		// The Structure outline reads the goal again and shows its new name.
		await waitFor(() =>
			expect(
				within(screen.getByRole('tree', { name: 'Project structure' })).getByText(
					'Updated launch goal'
				)
			).toBeInTheDocument()
		);
		expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
		expect(
			vi
				.mocked(fetch)
				.mock.calls.some(([url]) => String(url).includes(`/projects/${PROJECT_ID}/full`))
		).toBe(false);
		// Three lazy imports (reader, details, full editor): cold transforms under CI coverage
		// took over the 10 s default.
	}, 30_000);

	it('opens a plan and a milestone from Structure in the reader, not a modal', async () => {
		const originalFetch = vi.mocked(fetch).getMockImplementation()!;
		const plan = {
			...plans(1)[0]!,
			name: 'Outreach plan',
			plan: 'Week 1: call the venues.',
			props: { end_date: '2027-03-05' },
			project_id: PROJECT_ID,
			updated_at: '2026-07-22T12:00:00.000Z'
		};
		const milestone = {
			id: 'milestone-1',
			title: 'Soft launch',
			description: 'Doors open to the first 20 members.',
			state_key: 'pending',
			due_at: '2027-02-01T04:59:59.000Z',
			due_date: '2027-01-31',
			project_id: PROJECT_ID,
			deleted_at: null,
			updated_at: '2026-07-22T12:00:00.000Z'
		};
		vi.mocked(fetch).mockImplementation(async (input, init) => {
			const url = String(input);
			if (url.includes(`/api/onto/plans/${plan.id}`)) return apiResponse({ plan });
			if (url.includes(`/api/onto/milestones/${milestone.id}`))
				return apiResponse({ milestone });
			if (url.endsWith(`/api/onto/projects/${PROJECT_ID}/structure`)) {
				return apiResponse({
					items: [
						{ kind: 'plan', id: plan.id, title: plan.name, state: 'active', due: null },
						{
							kind: 'milestone',
							id: milestone.id,
							title: milestone.title,
							state: 'pending',
							due: milestone.due_date
						}
					],
					homes: {},
					aims: {},
					filings: {},
					sorter: { available: false, running: false },
					truncated: false
				});
			}
			return originalFetch(input, init);
		});
		localStorage.setItem('buildos:project-task-view', 'outline');
		render(ProjectWorkspace, {
			data: projectData({ plans: [plan], milestones: [milestone] }) as any
		});
		await fireEvent.click(screen.getByRole('tab', { name: 'Structure' }));
		const tree = await screen.findByRole('tree', { name: 'Project structure' });

		await fireEvent.click((await within(tree).findByText('Outreach plan')).closest('button')!);
		await vi.dynamicImportSettled();
		await screen.findByRole('heading', { name: 'Outreach plan' });
		expect(await screen.findByText('Coordinate the launch workstreams.')).toBeInTheDocument();
		expect(screen.getByText('Week 1: call the venues.')).toBeInTheDocument();
		// A plan's plain end day reads as that day, not the day before in western timezones.
		const march5 = new Intl.DateTimeFormat(undefined, {
			month: 'short',
			day: 'numeric'
		}).format(new Date(2027, 2, 5));
		expect(screen.getByRole('button', { name: /^End date:/ })).toHaveAccessibleName(
			`End date: Ends ${march5}`
		);
		expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
		// One read: the click starts it and the reader takes it.
		expect(
			vi
				.mocked(fetch)
				.mock.calls.filter(([url]) => String(url).includes(`/plans/${plan.id}/full`))
		).toHaveLength(1);

		// The milestone sits in "Not under a goal"; open that section, then the milestone.
		const milestoneRow = await within(
			screen.getByRole('tree', { name: 'Project structure' })
		).findByText('Soft launch');
		await fireEvent.click(milestoneRow.closest('button')!);
		await screen.findByRole('heading', { name: 'Soft launch' });
		expect(await screen.findByText('Doors open to the first 20 members.')).toBeInTheDocument();
		expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
	}, 30_000);

	it('keeps the persistent shell focused on project identity, the brief, and workspace tabs', async () => {
		const { container } = render(ProjectWorkspace, {
			props: {
				data: projectData({ context_document: contextDocument() }) as any
			}
		});

		const navigation = await screen.findByRole('navigation', {
			name: 'Project workspace views'
		});

		// Brief and Graph live in the options menu; the header keeps Share and the menu.
		expect(
			screen.queryByRole('button', { name: 'Open Brief / Start Here' })
		).not.toBeInTheDocument();
		expect(screen.queryByTitle('Open project graph')).not.toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Project options' })).toBeInTheDocument();
		expect(screen.getByTitle('Share this project')).toBeInTheDocument();
		const tabs = within(navigation).getAllByRole('tab');
		expect(tabs.map((tab) => tab.textContent?.trim())).toEqual([
			'Overview',
			'Structure',
			'Knowledge base',
			'Activity',
			'Mentioned'
		]);

		expect(container.querySelector('[aria-label="Project focus"]')).not.toBeInTheDocument();
		expect(
			container.querySelector('[aria-label="Project status summary"]')
		).not.toBeInTheDocument();
		expect(screen.queryByText('ACTIVE NOW')).not.toBeInTheDocument();
		expect(screen.queryByText('RECOMMENDED NEXT')).not.toBeInTheDocument();
		expect(
			container.querySelector('header [aria-label="All projects"]')
		).not.toBeInTheDocument();
		expect(container.querySelector('header .rounded-full')).not.toBeInTheDocument();

		await fireEvent.click(screen.getByRole('button', { name: 'Project options' }));
		await fireEvent.click(await screen.findByRole('menuitem', { name: 'Brief / Start Here' }));
		await waitFor(() => {
			expect(screen.getByRole('dialog', { name: 'Brief / Start Here' })).toBeInTheDocument();
		});
		const briefDialog = screen.getByRole('dialog', { name: 'Brief / Start Here' });
		expect(screen.getByRole('tab', { name: 'Daily brief' })).toHaveAttribute(
			'aria-selected',
			'true'
		);
		await waitFor(() => {
			expect(screen.getByRole('heading', { name: "Today's focus" })).toBeInTheDocument();
		});
		expect(
			within(briefDialog).queryByRole('heading', { name: 'Project' })
		).not.toBeInTheDocument();
		expect(within(briefDialog).getByLabelText(/^Brief date:/)).toHaveAttribute(
			'datetime',
			'2026-08-14'
		);

		await fireEvent.click(screen.getByRole('tab', { name: 'Start Here document' }));
		expect(
			within(briefDialog).getByText('This is the canonical project brief.')
		).toBeInTheDocument();
		expect(
			within(briefDialog).queryByText('Canonical project context')
		).not.toBeInTheDocument();
		expect(
			within(briefDialog).getAllByRole('heading', { name: 'START HERE - Project' })
		).toHaveLength(1);
		await fireEvent.click(screen.getByRole('button', { name: 'Open document' }));
		expect(goto).toHaveBeenCalledWith(
			`/projects/${PROJECT_ID}/documents/${CONTEXT_DOCUMENT_ID}`
		);
		expect(pushState).not.toHaveBeenCalled();
	});

	it('surfaces the live Start Here snapshot and deep-links to its canonical document', async () => {
		render(ProjectWorkspace, {
			props: {
				data: projectData({ goals: goals(1), context_document: contextDocument() }) as any
			}
		});

		const memory = await screen.findByRole('region', { name: 'Project memory' });
		// One line: the next step. The "now" line and the doc's opening stay in the doc.
		expect(within(memory).getByText('Next:')).toBeInTheDocument();
		expect(within(memory).getByText('Ship the launch email.')).toBeInTheDocument();
		expect(within(memory).queryByText('4 open tasks · 1 overdue')).not.toBeInTheDocument();
		expect(
			within(memory).queryByText('This is the canonical project brief.')
		).not.toBeInTheDocument();
		// Not stale, so no freshness warning: just Update (ask the AI) and Open.
		expect(within(memory).queryByText(/Out of date/)).not.toBeInTheDocument();
		expect(
			within(memory)
				.getAllByRole('button')
				.map((button) => button.textContent?.trim())
		).toEqual(['Update', 'Open']);
		await waitFor(() => {
			expect(mocks.trackLoopEvent).toHaveBeenCalledWith(
				'memory_snapshot_shown',
				'project',
				expect.objectContaining({
					project_id: PROJECT_ID,
					document_id: CONTEXT_DOCUMENT_ID,
					rendered: true,
					freshness: 'refreshed'
				})
			);
		});

		await fireEvent.click(
			within(memory).getByRole('button', { name: 'Open doc (Start Here)' })
		);
		expect(mocks.trackLoopEvent).toHaveBeenCalledWith(
			'start_here_opened',
			'project',
			expect.objectContaining({ source: 'memory_card' })
		);
		expect(goto).toHaveBeenCalledWith(
			`/projects/${PROJECT_ID}/documents/${CONTEXT_DOCUMENT_ID}`
		);
	});

	it('recovers a missing Start Here document from the Overview', async () => {
		render(ProjectWorkspace, {
			props: { data: projectData({ goals: goals(1) }) as any }
		});

		const memory = await screen.findByRole('region', { name: 'Project memory' });
		expect(
			within(memory).getByText('This project has no Start Here doc yet.')
		).toBeInTheDocument();
		await fireEvent.click(within(memory).getByRole('button', { name: 'Create Start Here' }));

		await waitFor(() => {
			expect(
				within(memory).getByRole('button', { name: 'Open doc (Start Here)' })
			).toBeInTheDocument();
		});
		expect(
			within(memory).getByText('This is the canonical project brief.')
		).toBeInTheDocument();
		expect(fetch).toHaveBeenCalledWith(`/api/onto/projects/${PROJECT_ID}/start-here`, {
			method: 'POST'
		});
		await waitFor(() => {
			expect(within(memory).getByText('Ship the launch email.')).toBeInTheDocument();
		});
		expect(fetch).toHaveBeenCalledWith(`/api/onto/documents/${CONTEXT_DOCUMENT_ID}`, undefined);
		expect(mocks.trackLoopEvent).toHaveBeenCalledWith(
			'start_here_recovery_completed',
			'project',
			expect.objectContaining({
				project_id: PROJECT_ID,
				document_id: CONTEXT_DOCUMENT_ID,
				created: true,
				refresh_queued: true
			})
		);
	});

	it('defaults to Overview when the URL does not select a workspace view', async () => {
		window.history.replaceState({}, '', '/workspace');
		render(ProjectWorkspace, {
			props: { data: projectData() as any }
		});

		expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute(
			'aria-selected',
			'true'
		);
		expect(screen.getByRole('tab', { name: 'Structure' })).toHaveAttribute(
			'aria-selected',
			'false'
		);
		expect(screen.getByRole('tabpanel', { name: 'Overview' })).toBeInTheDocument();
	});

	it('folds search into a magnifier at the end of the tabs on phones', async () => {
		vi.stubGlobal(
			'matchMedia',
			vi.fn((query: string) => ({
				matches: query.includes('max-width: 767px') || query.includes('max-width: 639px'),
				media: query,
				onchange: null,
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
				addListener: vi.fn(),
				removeListener: vi.fn(),
				dispatchEvent: vi.fn()
			}))
		);
		render(ProjectWorkspace, {
			props: { data: projectData({ goals: goals(1) }) as any }
		});

		const toggle = await screen.findByRole('button', {
			name: 'Search goals, plans, milestones'
		});
		expect(screen.queryByPlaceholderText('Search goals, plans, milestones')).toBeNull();
		expect(screen.getByRole('button', { name: 'Add to this project' })).toBeInTheDocument();

		await fireEvent.click(toggle);
		const input = await screen.findByPlaceholderText('Search goals, plans, milestones');
		expect(toggle).toHaveAttribute('aria-expanded', 'true');
		await waitFor(() => expect(input).toHaveFocus());

		await fireEvent.click(screen.getByRole('button', { name: 'Close search' }));
		expect(screen.queryByPlaceholderText('Search goals, plans, milestones')).toBeNull();
	});

	it('restores the original project options without crowding the header', async () => {
		render(ProjectWorkspace, {
			props: {
				// Not empty, so the Start Here card (with its Update button) shows.
				data: projectData({ goals: goals(1), context_document: contextDocument() }) as any
			}
		});

		// Edit project lives only in the menu now, not beside the Overview search bar.
		expect(screen.queryByRole('button', { name: 'Edit project' })).not.toBeInTheDocument();
		await fireEvent.click(screen.getByRole('button', { name: 'Project options' }));
		const menu = await screen.findByRole('menu', { name: 'Project options' });
		expect(menu).toBeInTheDocument();
		expect(menu.parentElement).toBe(document.body);
		expect(screen.getByRole('menuitem', { name: 'Brief / Start Here' })).toBeInTheDocument();
		expect(screen.getByRole('menuitem', { name: 'Project graph' })).toBeInTheDocument();
		// Share lives on the page (header, or the Team section on Overview), not in the menu.
		expect(screen.queryByRole('menuitem', { name: 'Share…' })).not.toBeInTheDocument();
		expect(screen.getByRole('menuitem', { name: 'Edit project' })).toBeInTheDocument();
		expect(screen.getByRole('menuitem', { name: 'Calendar settings' })).toBeInTheDocument();
		expect(screen.getByRole('menuitem', { name: 'Delete project' })).toBeInTheDocument();
		// The AI summary refresh moved to the Start Here card's "Update" button.
		expect(
			screen.queryByRole('menuitem', { name: 'Update project memory' })
		).not.toBeInTheDocument();
		// Long menus scroll inside themselves (Menu caps the height) without dragging the page.
		expect(menu).toHaveClass('overscroll-contain');
		await waitFor(() => {
			expect(screen.getByRole('menuitem', { name: 'Turn notifications off' })).toBeEnabled();
		});
		await fireEvent.keyDown(menu, { key: 'Escape' });
		expect(screen.queryByRole('menu', { name: 'Project options' })).not.toBeInTheDocument();
		await fireEvent.click(await screen.findByRole('button', { name: 'Update' }));
		expect(mocks.trackLoopEvent).toHaveBeenCalledWith(
			'memory_update_started',
			'project',
			expect.objectContaining({ project_id: PROJECT_ID })
		);
		expect(screen.queryByRole('menu', { name: 'Project options' })).not.toBeInTheDocument();
		await fireEvent.click(screen.getByRole('button', { name: 'Project options' }));
		await screen.findByRole('menu', { name: 'Project options' });
		await waitFor(() => {
			expect(screen.getByRole('menuitem', { name: 'Turn notifications off' })).toBeEnabled();
		});
		// A press anywhere else on the page closes it (no invisible full-screen layer).
		await fireEvent.pointerDown(document.body);
		expect(screen.queryByRole('menu', { name: 'Project options' })).not.toBeInTheDocument();
	});

	it('puts Share beside the team on Overview and back in the header on other tabs', async () => {
		render(ProjectWorkspace, {
			props: {
				data: projectData({ goals: goals(1), context_document: contextDocument() }) as any
			}
		});
		await screen.findByRole('region', { name: 'Project memory' });
		expect(screen.queryByTitle('Share this project')).not.toBeInTheDocument();
		await fireEvent.click(screen.getByRole('tab', { name: 'Structure' }));
		expect(await screen.findByTitle('Share this project')).toBeInTheDocument();
	});

	it('shows the project status beside the title and changes it in one click', async () => {
		const originalFetch = vi.mocked(fetch).getMockImplementation()!;
		vi.mocked(fetch).mockImplementation(async (input, init) => {
			const url = String(input);
			if (url === `/api/onto/projects/${PROJECT_ID}` && init?.method === 'PATCH') {
				return apiResponse({ project: { ...projectData().project, state_key: 'paused' } });
			}
			try {
				return await originalFetch(input, init);
			} catch {
				// The page's own refresh after the save: answer with the saved status.
				return apiResponse(
					projectData({
						goals: goals(1),
						context_document: contextDocument(),
						project: { ...projectData().project, state_key: 'paused' }
					})
				);
			}
		});
		render(ProjectWorkspace, {
			props: {
				data: projectData({ goals: goals(1), context_document: contextDocument() }) as any
			}
		});
		const pill = await screen.findByRole('button', { name: /^Project status: / });
		await fireEvent.click(pill);
		const statusMenu = await screen.findByRole('menu', { name: 'Project status' });
		await fireEvent.click(within(statusMenu).getByRole('menuitemradio', { name: 'Paused' }));
		await waitFor(() => {
			expect(fetch).toHaveBeenCalledWith(
				`/api/onto/projects/${PROJECT_ID}`,
				expect.objectContaining({
					method: 'PATCH',
					body: JSON.stringify({ state_key: 'paused' })
				})
			);
		});
		expect(
			await screen.findByRole('button', { name: 'Project status: Paused. Change status' })
		).toBeInTheDocument();
	});

	it('puts a Calendar button in the header when the project has a linked calendar', async () => {
		vi.mocked(fetchProjectCalendarSummary).mockResolvedValueOnce({
			name: 'Launch - Tasks',
			color: '#42d692'
		});
		render(ProjectWorkspace, {
			props: {
				data: projectData({ goals: goals(1), context_document: contextDocument() }) as any
			}
		});
		expect(await screen.findByTitle('Open Launch - Tasks')).toBeInTheDocument();
	});

	it('constrains long identity text without repeating the brief in Overview', async () => {
		render(ProjectWorkspace, {
			props: {
				data: projectData({
					project: {
						...projectData().project,
						name: LONG_NAME,
						description: LONG_BRIEF
					},
					goals: goals(1)
				}) as any
			}
		});

		await waitFor(() => {
			expect(screen.getByRole('tabpanel', { name: 'Overview' })).toBeInTheDocument();
		});

		const title = screen.getByRole('heading', { level: 1, name: LONG_NAME });
		// One line on wider screens; phones give long names two lines.
		expect(title).toHaveClass('min-w-0', 'sm:truncate', 'max-sm:line-clamp-2');
		expect(document.title).toBe(`${LONG_NAME} · BuildOS`);

		const overview = screen.getByRole('tabpanel', { name: 'Overview' });
		expect(
			within(overview).queryByRole('heading', { name: 'Project map' })
		).not.toBeInTheDocument();
		expect(within(overview).queryByText(LONG_BRIEF)).not.toBeInTheDocument();
		expect(within(overview).queryByText('PROJECT BRIEF')).not.toBeInTheDocument();
		expect(within(overview).queryByText('STATUS')).not.toBeInTheDocument();
		expect(within(overview).queryByText('TARGET')).not.toBeInTheDocument();
		expect(within(overview).getByRole('heading', { name: 'Progress' })).toBeInTheDocument();
		expect(within(overview).getByText(/^No tasks yet · Target Feb 28/)).toBeInTheDocument();
		// No milestones: no timeline with only "Today" on it.
		expect(within(overview).queryByText('Milestone timeline')).not.toBeInTheDocument();
	});

	it('sums up goals and plans on Overview in one line that opens Structure', async () => {
		render(ProjectWorkspace, {
			props: {
				data: projectData({ goals: goals(12), plans: plans(8) }) as any
			}
		});
		const overview = await screen.findByRole('tabpanel', { name: 'Overview' });
		const summary = await within(overview).findByRole('button', {
			name: /12 goals · 8 plans/
		});
		// No per-item goal or plan rows on Overview any more.
		expect(within(overview).queryByText('Goal 5')).not.toBeInTheDocument();
		await fireEvent.click(summary);
		expect(screen.getByRole('tab', { name: 'Structure' })).toHaveAttribute(
			'aria-selected',
			'true'
		);
	});

	it('asks for the first task instead of showing a dashboard of zeros', async () => {
		render(ProjectWorkspace, {
			props: {
				data: projectData({
					context_document: contextDocument(),
					events: [
						{
							id: 'event-1',
							title: 'Launch review',
							start_at: '2027-01-20T12:00:00.000Z',
							all_day: false
						}
					]
				}) as any
			}
		});

		expect(
			await screen.findByLabelText("What's the first thing you need to do?")
		).toBeInTheDocument();
		const overview = screen.getByRole('tabpanel', { name: 'Overview' });
		expect(
			within(overview).queryByRole('heading', { name: 'Progress' })
		).not.toBeInTheDocument();
		expect(within(overview).queryByText('Direction')).not.toBeInTheDocument();
		expect(within(overview).queryByText('Milestones')).not.toBeInTheDocument();
		expect(within(overview).queryByText('Risks')).not.toBeInTheDocument();
		for (const name of ['Add goal', 'Add plan', 'Add milestone', 'Add risk']) {
			expect(within(overview).queryByRole('button', { name })).not.toBeInTheDocument();
		}
		expect(
			screen.queryByRole('button', { name: 'Add to this project' })
		).not.toBeInTheDocument();
		expect(
			screen.queryByPlaceholderText('Search goals, plans, milestones')
		).not.toBeInTheDocument();
		expect(within(overview).queryByText('Coming up')).not.toBeInTheDocument();
		expect(within(overview).queryByText('Launch review')).not.toBeInTheDocument();
		expect(
			within(overview).getByRole('button', { name: 'Talk it through instead' })
		).toBeInTheDocument();
		// Without the toolbar, the other things an editor can add sit under the question.
		expect(
			within(overview)
				.getAllByRole('button', { name: /^(goal|milestone|plan|risk)$/ })
				.map((button) => button.textContent?.trim())
		).toEqual(['goal', 'milestone', 'plan', 'risk']);
		expect(mocks.trackLoopEvent).toHaveBeenCalledWith(
			'empty_project_shown',
			'project',
			expect.objectContaining({ project_id: PROJECT_ID, can_edit: true })
		);

		await fireEvent.click(screen.getByRole('tab', { name: 'Knowledge base' }));
		await waitFor(() => {
			expect(screen.getByRole('tabpanel', { name: 'Knowledge base' })).toBeInTheDocument();
		});
		expect(screen.queryByText('RECENTLY UPDATED')).not.toBeInTheDocument();
	});

	it('quotes the user, lists what was made, and turns the first answer into a real task', async () => {
		const thinkingLog = {
			id: THINKING_LOG_ID,
			project_id: PROJECT_ID,
			title: 'Thinking log — Clients',
			type_key: 'document.context.thinking_log',
			state_key: 'active',
			props: {},
			created_at: '2026-08-01T12:00:00.000Z',
			updated_at: '2026-08-01T12:00:00.000Z',
			deleted_at: null
		};
		const created = {
			id: 'task-first',
			project_id: PROJECT_ID,
			title: 'Email three past clients',
			state_key: 'todo',
			props: {},
			deleted_at: null,
			start_at: null,
			due_at: null,
			priority: 3,
			created_at: '2026-08-27T12:00:00.000Z',
			updated_at: '2026-08-27T12:00:00.000Z'
		};
		const baseFetch = vi.mocked(fetch).getMockImplementation()!;
		vi.mocked(fetch).mockImplementation(async (input, init) => {
			const url = String(input);
			if (url.endsWith(`/api/onto/documents/${THINKING_LOG_ID}`)) {
				return apiResponse({
					document: {
						...thinkingLog,
						content: [
							'# Thinking log — Clients',
							'',
							'_Your own words from project chats, newest first._',
							'',
							'## 2026-08-02 · Pricing',
							'',
							'_From a project chat_',
							'',
							'Later thought about pricing.',
							'',
							'## 2026-08-01 · Getting clients',
							'',
							'_From chat "New project" · 9:14 AM_',
							'',
							"I'm working on getting clients for my business"
						].join('\n')
					}
				});
			}
			if (url === '/api/onto/tasks/create') {
				expect(init?.method).toBe('POST');
				expect(JSON.parse(String(init?.body))).toEqual({
					project_id: PROJECT_ID,
					title: 'Email three past clients',
					state_key: 'todo'
				});
				return apiResponse({ task: created });
			}
			if (url === `/api/onto/tasks/${created.id}`) return apiResponse({ task: created });
			return baseFetch(input, init);
		});

		render(ProjectWorkspace, {
			props: {
				data: projectData({ documents: [thinkingLog, projectDocument()] }) as any
			}
		});

		expect(
			await screen.findByText("“I'm working on getting clients for my business”")
		).toBeInTheDocument();
		expect(screen.getByText('You said')).toBeInTheDocument();
		expect(screen.getByText('BuildOS made 2 docs')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Launch research' })).toBeInTheDocument();

		const input = screen.getByLabelText("What's the first thing you need to do?");
		await fireEvent.input(input, { target: { value: '  Email three past clients ' } });
		await fireEvent.submit(input.closest('form')!);

		// The task now exists, so the regular overview takes over.
		expect(await screen.findByRole('heading', { name: 'Progress' })).toBeInTheDocument();
		expect(screen.getByText(/^0 of 1 done · Target Feb 28/)).toBeInTheDocument();
		expect(
			screen.queryByLabelText("What's the first thing you need to do?")
		).not.toBeInTheDocument();
		expect(mocks.trackLoopEvent).toHaveBeenCalledWith(
			'first_task_added',
			'project',
			expect.objectContaining({ project_id: PROJECT_ID, task_id: created.id })
		);
	});

	it('puts the first task on the page even when the refresh after saving fails', async () => {
		const created = {
			id: 'task-first',
			project_id: PROJECT_ID,
			title: 'Call Dana',
			state_key: 'todo',
			props: {},
			deleted_at: null,
			start_at: null,
			due_at: null,
			priority: 3,
			created_at: '2026-08-27T12:00:00.000Z',
			updated_at: '2026-08-27T12:00:00.000Z'
		};
		const failure = () =>
			new Response(JSON.stringify({ success: false, error: 'Server hiccup' }), {
				status: 500,
				headers: { 'Content-Type': 'application/json' }
			});
		const baseFetch = vi.mocked(fetch).getMockImplementation()!;
		const createCalls = vi.fn();
		vi.mocked(fetch).mockImplementation(async (input, init) => {
			const url = String(input);
			if (url === '/api/onto/tasks/create') {
				createCalls();
				return apiResponse({ task: created });
			}
			// Every read the refresh makes fails.
			if (
				url.includes('/api/onto/tasks/') ||
				url.includes(`/api/onto/projects/${PROJECT_ID}`)
			)
				return failure();
			return baseFetch(input, init);
		});
		render(ProjectWorkspace, { props: { data: projectData() as any } });

		const input = await screen.findByLabelText("What's the first thing you need to do?");
		await fireEvent.input(input, { target: { value: 'Call Dana' } });
		await fireEvent.submit(input.closest('form')!);

		// The empty screen gives way, so nobody types the task in a second time.
		expect(await screen.findByRole('heading', { name: 'Progress' })).toBeInTheDocument();
		expect(screen.getByText(/^0 of 1 done/)).toBeInTheDocument();
		expect(
			screen.queryByLabelText("What's the first thing you need to do?")
		).not.toBeInTheDocument();
		expect(createCalls).toHaveBeenCalledOnce();
	});

	it('labels the quote "Where this started" for a collaborator, not "You said"', async () => {
		const thinkingLog = {
			id: THINKING_LOG_ID,
			project_id: PROJECT_ID,
			title: 'Thinking log — Clients',
			type_key: 'document.context.thinking_log',
			state_key: 'active',
			props: {},
			created_at: '2026-08-01T12:00:00.000Z',
			updated_at: '2026-08-01T12:00:00.000Z',
			deleted_at: null
		};
		const baseFetch = vi.mocked(fetch).getMockImplementation()!;
		vi.mocked(fetch).mockImplementation(async (input, init) => {
			if (String(input).endsWith(`/api/onto/documents/${THINKING_LOG_ID}`)) {
				return apiResponse({
					document: {
						...thinkingLog,
						content: [
							'# Thinking log — Clients',
							'',
							'## 2026-08-01 · Getting clients',
							'',
							'_From a project chat_',
							'',
							'We need more clients this quarter'
						].join('\n')
					}
				});
			}
			return baseFetch(input, init);
		});
		const documents = Array.from({ length: 7 }, (_, index) => ({
			...projectDocument(),
			id: `doc-${index}`,
			title: `Doc ${index + 1}`
		}));
		render(ProjectWorkspace, {
			props: {
				data: projectData({
					documents: [thinkingLog, ...documents],
					access: { ...projectData().access, isOwner: false, canAdmin: false }
				}) as any
			}
		});

		expect(await screen.findByText('“We need more clients this quarter”')).toBeInTheDocument();
		expect(screen.getByText('Where this started')).toBeInTheDocument();
		expect(screen.queryByText('You said')).not.toBeInTheDocument();
		// Eight docs: five listed, the rest one click away in Docs.
		expect(screen.getByText('BuildOS made 8 docs')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Doc 4' })).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Doc 5' })).not.toBeInTheDocument();
		await fireEvent.click(screen.getByRole('button', { name: '+3 more' }));
		await waitFor(() => {
			expect(screen.getByRole('tabpanel', { name: 'Knowledge base' })).toBeInTheDocument();
		});
	});

	it('keeps the question on screen with an inline error when the task does not save', async () => {
		const baseFetch = vi.mocked(fetch).getMockImplementation()!;
		vi.mocked(fetch).mockImplementation(async (input, init) => {
			if (String(input) === '/api/onto/tasks/create') {
				return new Response(
					JSON.stringify({ success: false, error: 'You can only view this project.' }),
					{ status: 403, headers: { 'Content-Type': 'application/json' } }
				);
			}
			return baseFetch(input, init);
		});
		render(ProjectWorkspace, { props: { data: projectData() as any } });

		const input = await screen.findByLabelText("What's the first thing you need to do?");
		await fireEvent.input(input, { target: { value: 'Call Dana' } });
		await fireEvent.submit(input.closest('form')!);

		expect(await screen.findByRole('alert')).toHaveTextContent(
			'You can only view this project.'
		);
		expect(input).toHaveValue('Call Dana');
		expect(screen.queryByRole('heading', { name: 'Progress' })).not.toBeInTheDocument();
	});

	it('shows read-only viewers what was made without the question', async () => {
		render(ProjectWorkspace, {
			props: {
				data: projectData({
					documents: [projectDocument()],
					access: { ...projectData().access, canEdit: false, canAdmin: false }
				}) as any
			}
		});

		expect(await screen.findByText('BuildOS made a doc')).toBeInTheDocument();
		expect(
			screen.queryByLabelText("What's the first thing you need to do?")
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole('button', { name: 'Talk it through instead' })
		).not.toBeInTheDocument();
	});

	it('hides empty cards and gathers adding into one menu', async () => {
		const task = {
			id: 'task-1',
			project_id: PROJECT_ID,
			title: 'Draft the outline',
			state_key: 'todo',
			props: {},
			deleted_at: null,
			start_at: null,
			due_at: null,
			priority: 3
		};
		render(ProjectWorkspace, {
			props: {
				data: projectData({
					tasks: [task],
					tasks_coverage: createCompleteProjectTasksCoverage([task] as any),
					goals: goals(1)
				}) as any
			}
		});

		const overview = await screen.findByRole('tabpanel', { name: 'Overview' });
		// Goals, plans and milestones live in Structure; Overview keeps one line about them.
		expect(await within(overview).findByText('1 goal')).toBeInTheDocument();
		expect(within(overview).getByText('Direction')).toBeInTheDocument();
		expect(within(overview).queryByText('Milestones')).not.toBeInTheDocument();
		expect(within(overview).queryByText('Risks')).not.toBeInTheDocument();
		expect(
			within(overview).queryByRole('button', { name: 'Add plan' })
		).not.toBeInTheDocument();
		expect(
			within(overview).queryByRole('button', { name: 'Add milestone' })
		).not.toBeInTheDocument();
		expect(
			within(overview).queryByRole('button', { name: 'Add risk' })
		).not.toBeInTheDocument();

		await fireEvent.click(screen.getByRole('button', { name: 'Add to this project' }));
		const menu = await screen.findByRole('menu', { name: 'Add to this project' });
		expect(
			within(menu)
				.getAllByRole('menuitem')
				.map((item) => item.textContent?.trim())
		).toEqual(['Task', 'Goal', 'Plan', 'Milestone', 'Risk']);
		await fireEvent.keyDown(menu, { key: 'Escape' });
		expect(screen.queryByRole('menu', { name: 'Add to this project' })).not.toBeInTheDocument();
	});

	it('waits for a Project memory refresh after a chat changes the project, never after an edit made on the page', async () => {
		window.history.replaceState({}, '', '/workspace?view=work');
		const task = {
			id: 'task-1',
			project_id: PROJECT_ID,
			title: 'Draft the email',
			state_key: 'todo',
			props: {},
			deleted_at: null,
			start_at: null,
			due_at: null,
			priority: 3
		};
		render(ProjectWorkspace, {
			props: {
				data: projectData({
					tasks: [task],
					tasks_coverage: createCompleteProjectTasksCoverage([task] as any),
					context_document: contextDocument()
				}) as any
			}
		});
		const inProgress = await screen.findByRole('region', { name: 'In progress column' });
		vi.mocked(fetch).mockImplementation(async (input) =>
			String(input).includes(`/api/onto/documents/${CONTEXT_DOCUMENT_ID}`)
				? apiResponse({ document: contextDocument() })
				: apiResponse({ task: { ...task, state_key: 'in_progress' } })
		);
		const startHereReads = () =>
			vi
				.mocked(fetch)
				.mock.calls.filter(([url]) =>
					String(url).includes(`/api/onto/documents/${CONTEXT_DOCUMENT_ID}`)
				).length;
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			vi.mocked(fetch).mockClear();
			// The page's own edit: a card dragged to another column. Nothing on the server
			// refreshes Project memory for it, so the page must not sit re-reading it.
			await fireEvent.drop(inProgress, {
				dataTransfer: { getData: () => task.id, setData: () => undefined }
			});
			await vi.advanceTimersByTimeAsync(61_000);
			expect(fetch).toHaveBeenCalledWith('/api/onto/tasks/task-1', expect.anything());
			expect(startHereReads()).toBe(0);

			// A chat closing can queue that refresh: the page looks for it.
			notifyDataMutation({
				hasChanges: true,
				totalMutations: 1,
				affectedProjectIds: [PROJECT_ID],
				hasMessagesSent: true,
				sessionId: 'chat-1',
				mutations: [
					{
						entityKind: 'task',
						entityId: task.id,
						operation: 'update',
						projectIds: [PROJECT_ID]
					}
				]
			});
			await vi.advanceTimersByTimeAsync(1_500);
			expect(startHereReads()).toBe(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('keeps the board built while another tab shows, so coming back rebuilds nothing', async () => {
		window.history.replaceState({}, '', '/workspace?view=work');
		const task = {
			id: 'task-1',
			project_id: PROJECT_ID,
			title: 'Draft the email',
			state_key: 'todo',
			props: {},
			deleted_at: null,
			start_at: null,
			due_at: null,
			priority: 3
		};
		render(ProjectWorkspace, {
			props: {
				data: projectData({
					tasks: [task],
					tasks_coverage: createCompleteProjectTasksCoverage([task] as any)
				}) as any
			}
		});
		const backlog = await screen.findByRole('region', { name: 'Backlog column' });

		await fireEvent.click(screen.getByRole('tab', { name: 'Knowledge base' }));
		expect(await screen.findByRole('tabpanel', { name: 'Knowledge base' })).toBeInTheDocument();
		// Hidden, not gone: only the tab that shows is exposed.
		expect(screen.queryByRole('tabpanel', { name: /Structure/ })).not.toBeInTheDocument();
		expect(backlog.isConnected).toBe(true);

		await fireEvent.click(screen.getByRole('tab', { name: /Structure/ }));
		expect(screen.getByRole('region', { name: 'Backlog column' })).toBe(backlog);
		expect(screen.queryByRole('tabpanel', { name: 'Knowledge base' })).not.toBeInTheDocument();
	});

	it('gives documents one full-width hierarchy without a duplicate recent list', async () => {
		const document = projectDocument();
		render(ProjectWorkspace, {
			props: {
				data: projectData({
					documents: [document],
					project: {
						...projectData().project,
						doc_structure: {
							version: 1,
							root: [{ id: document.id, order: 0 }]
						}
					}
				}) as any
			}
		});

		await fireEvent.click(screen.getByRole('tab', { name: 'Knowledge base' }));
		const docs = await screen.findByRole('tabpanel', { name: 'Knowledge base' });

		expect(
			within(docs).getByRole('heading', { name: 'Project documents' })
		).toBeInTheDocument();
		expect(
			within(docs).queryByText('Find, open, and organize the knowledge behind this project.')
		).not.toBeInTheDocument();
		expect(await within(docs).findByLabelText('Project document tree')).toBeInTheDocument();
		expect(within(docs).getByText('Launch research')).toBeInTheDocument();
		expect(within(docs).queryByText('RECENTLY UPDATED')).not.toBeInTheDocument();
		expect(within(docs).queryByText('Quick access')).not.toBeInTheDocument();
	});

	it('opens a doc in the reader beside the tree instead of a modal', async () => {
		const originalFetch = vi.mocked(fetch).getMockImplementation()!;
		const document = { ...projectDocument(), content: 'Body of the research doc' };
		vi.mocked(fetch).mockImplementation(async (input, init) => {
			if (String(input).includes(`/api/onto/documents/${document.id}/full`)) {
				return apiResponse({ document });
			}
			return originalFetch(input, init);
		});
		render(ProjectWorkspace, {
			props: {
				data: projectData({
					documents: [document],
					project: {
						...projectData().project,
						doc_structure: { version: 1, root: [{ id: document.id, order: 0 }] }
					}
				}) as any
			}
		});

		await fireEvent.click(screen.getByRole('tab', { name: 'Knowledge base' }));
		const docs = await screen.findByRole('tabpanel', { name: 'Knowledge base' });
		await fireEvent.click(await within(docs).findByText('Launch research'));
		await vi.dynamicImportSettled();

		expect(await screen.findByText('Body of the research doc')).toBeInTheDocument();
		expect(screen.getByRole('heading', { name: 'Launch research' })).toBeInTheDocument();
		expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
		// The tree stays beside the reader.
		expect(within(docs).getByLabelText('Project document tree')).toBeInTheDocument();
	});

	it('lists documents missing from the tree as unlinked without refetching the tree', async () => {
		const linked = projectDocument();
		const loose = {
			...projectDocument(),
			id: '55555555-5555-4555-8555-555555555555',
			title: 'Loose interview notes'
		};
		render(ProjectWorkspace, {
			props: {
				data: projectData({
					documents: [linked, loose],
					project: {
						...projectData().project,
						doc_structure: { version: 1, root: [{ id: linked.id, order: 0 }] }
					}
				}) as any
			}
		});

		await fireEvent.click(screen.getByRole('tab', { name: 'Knowledge base' }));
		const docs = await screen.findByRole('tabpanel', { name: 'Knowledge base' });
		expect(
			await within(docs).findByRole('button', { name: /Unlinked documents \(1\)/ })
		).toBeInTheDocument();
		expect(
			vi
				.mocked(fetch)
				.mock.calls.some(([url]) => String(url).includes('/doc-tree?include_content=false'))
		).toBe(false);
	});

	it('keeps Activity focused on recent chats, change history, and the project schedule', async () => {
		render(ProjectWorkspace, {
			props: {
				data: projectData({
					events: [
						{
							id: 'event-1',
							title: 'Launch review',
							state_key: 'scheduled',
							start_at: '2027-01-20T12:00:00.000Z',
							end_at: '2027-01-20T13:00:00.000Z',
							all_day: false,
							deleted_at: null
						}
					]
				}) as any
			}
		});

		await fireEvent.click(screen.getByRole('tab', { name: 'Activity' }));
		const activity = await screen.findByRole('tabpanel', { name: 'Activity' });

		expect(
			within(activity).getByRole('heading', { name: 'Project activity' })
		).toBeInTheDocument();
		expect(
			within(activity).queryByText(
				'See recent chats, project changes, and what is scheduled.'
			)
		).not.toBeInTheDocument();
		expect(
			await within(activity).findByRole('heading', { name: 'Recent chats' })
		).toBeInTheDocument();
		expect(
			await within(activity).findByRole('button', {
				name: 'Reopen chat: Launch positioning review'
			})
		).toBeInTheDocument();
		expect(within(activity).getAllByText('Change history').length).toBeGreaterThan(0);
		expect(within(activity).getAllByText('Schedule').length).toBeGreaterThan(0);
		expect(within(activity).queryByText('Up next')).not.toBeInTheDocument();
		expect(screen.queryByRole('region', { name: 'Project search' })).not.toBeInTheDocument();
		expect(screen.queryByPlaceholderText('Find a project entity...')).not.toBeInTheDocument();
	});
});
