// apps/web/src/routes/__tests__/authenticated-pages.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockGetUserDashboardAnalytics = vi.fn();
const mockLoadBlogPosts = vi.fn();
const mockCreateEmptyDashboard = vi.fn(() => ({
	snapshot: { totalProjects: 0 },
	recent: { projects: [], tasks: [], goals: [], documents: [], chatSessions: [] },
	attention: { overdueTasks: 0, staleProjects7d: 0, staleProjects30d: 0 }
}));
const mockEnsureActorId = vi.fn();
const mockEnsureWorkspaceProjectId = vi.fn();
const mockFetchProjectSummaries = vi.fn();
const mockLoadWorkspaceHome = vi.fn();
const mockSendNewPersonToSetup = vi.fn();
const mockLoadWorkspaceToday = vi.fn();
const mockResolveChangesSince = vi.fn();

vi.mock('$lib/services/dashboard/user-dashboard-analytics.service', () => ({
	getUserDashboardAnalytics: mockGetUserDashboardAnalytics
}));

vi.mock('$lib/types/dashboard-analytics', () => ({
	createEmptyUserDashboardAnalytics: mockCreateEmptyDashboard
}));

vi.mock('$lib/services/ontology/ontology-projects.service', () => ({
	ensureActorId: mockEnsureActorId,
	ensureWorkspaceProjectId: mockEnsureWorkspaceProjectId,
	fetchProjectSummaries: mockFetchProjectSummaries
}));

// The Workspace is home: it sends brand-new people to setup and streams the day (both have
// their own tests; here they only need to be asked).
vi.mock('$lib/server/new-person-gate', () => ({
	sendNewPersonToSetup: mockSendNewPersonToSetup
}));
vi.mock('$lib/server/workspace-today', () => ({
	loadWorkspaceToday: mockLoadWorkspaceToday,
	resolveChangesSince: mockResolveChangesSince
}));

vi.mock('$lib/server/workspace/workspace.service', () => ({
	loadWorkspaceHome: mockLoadWorkspaceHome
}));

vi.mock('$lib/utils/blog', () => ({
	loadBlogPosts: mockLoadBlogPosts
}));

const mockUser = {
	id: 'test-user-id',
	email: 'test@example.com',
	onboarding_completed_at: null
};

const emptyWorkspace = {
	workspaceId: 'workspace-1',
	items: [],
	suggestions: [],
	totals: { notes: 0, docs: 0, tasks: 0 }
};

function createCountQuery(count: number) {
	const query: any = {
		select: vi.fn(() => query),
		eq: vi.fn(() => query),
		in: vi.fn(() => ({
			is: vi.fn(() => Promise.resolve({ data: [], error: null })),
			// Project hierarchy: the list loads visible parent ids.
			not: vi.fn(() => Promise.resolve({ data: [], error: null }))
		})),
		is: vi.fn(() => query),
		then: (resolve: (result: { count: number; error: null }) => unknown) =>
			Promise.resolve({ count, error: null }).then(resolve)
	};
	return query;
}

describe('Authenticated Pages', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockEnsureActorId.mockResolvedValue('actor-1');
		mockEnsureWorkspaceProjectId.mockResolvedValue('workspace-1');
		mockLoadWorkspaceHome.mockResolvedValue(emptyWorkspace);
		mockSendNewPersonToSetup.mockResolvedValue(undefined);
		mockResolveChangesSince.mockReturnValue('2026-12-06T05:00:00.000Z');
		mockLoadWorkspaceToday.mockResolvedValue({ feed: { date: '2026-12-06' } });
		mockFetchProjectSummaries.mockResolvedValue([{ id: 'proj-1', name: 'Test project' }]);
		mockLoadBlogPosts.mockResolvedValue([
			{ slug: 'how-buildos-works', title: 'How BuildOS Works' },
			{ slug: 'first-project-setup', title: 'First Project Setup' },
			{ slug: 'daily-brief-guide', title: 'Daily Brief Guide' },
			{ slug: 'not-featured', title: 'Ignore Me' }
		]);
	});

	describe('Homepage (/) - landing/redirect', () => {
		it('returns an empty payload for unauthenticated users', async () => {
			const { load } = await import('../+page.server');

			const result = await load({
				locals: {
					safeGetSession: vi.fn().mockResolvedValue({ user: null })
				},
				url: new URL('https://build-os.com/')
			} as any);

			expect(result).toEqual({});
		});

		it('redirects an un-onboarded authenticated user into /onboarding, preserving the query string', async () => {
			const { load } = await import('../+page.server');

			// mockUser.onboarding_completed_at is null and they have no projects → onboarding.
			await expect(
				load({
					locals: {
						safeGetSession: vi.fn().mockResolvedValue({ user: mockUser }),
						supabase: { from: vi.fn(() => createCountQuery(0)) }
					},
					url: new URL('https://build-os.com/?open=agent-chat')
				} as any)
			).rejects.toMatchObject({
				status: 303,
				location: '/onboarding?open=agent-chat'
			});
		});

		it('sends a returning user with projects to /projects even when onboarding is unset', async () => {
			const { load } = await import('../+page.server');

			await expect(
				load({
					locals: {
						safeGetSession: vi.fn().mockResolvedValue({ user: mockUser }),
						supabase: { from: vi.fn(() => createCountQuery(2)) }
					},
					url: new URL('https://build-os.com/?open=agent-chat')
				} as any)
			).rejects.toMatchObject({
				status: 303,
				location: '/projects?open=agent-chat'
			});
		});

		it('redirects a completed user to /projects, preserving the query string', async () => {
			const { load } = await import('../+page.server');

			await expect(
				load({
					locals: {
						safeGetSession: vi.fn().mockResolvedValue({
							user: {
								...mockUser,
								onboarding_completed_at: '2026-01-01T00:00:00.000Z'
							}
						})
					},
					url: new URL('https://build-os.com/?open=agent-chat')
				} as any)
			).rejects.toMatchObject({
				status: 303,
				location: '/projects?open=agent-chat'
			});
		});
	});

	describe('/projects page', () => {
		it('returns actorId, projectCount, and streamed projects', async () => {
			const { load } = await import('../projects/+page.server');
			const depends = vi.fn();
			const cookies = { get: vi.fn(), set: vi.fn() };
			const untrack = <T>(fn: () => T) => fn();
			const countQuery = createCountQuery(3);
			const supabase = {
				from: vi.fn((table: string) => {
					if (table === 'onto_project_members') return countQuery;
					if (table === 'onto_projects') return createCountQuery(0);
					return createCountQuery(0);
				}),
				rpc: vi.fn()
			};

			const result = await load({
				locals: {
					safeGetSession: vi.fn().mockResolvedValue({ user: mockUser }),
					supabase,
					serverTiming: null
				},
				depends,
				cookies,
				untrack,
				url: new URL('https://build-os.com/projects?activated_project=proj-1')
			} as any);
			if (!result) throw new Error('Expected authenticated projects page data');

			expect(depends).toHaveBeenCalledWith('ontology:projects');
			// Home's two extra jobs: the setup check, then the day streamed for the sidebar.
			expect(mockSendNewPersonToSetup).toHaveBeenCalledWith(
				expect.objectContaining({ supabase, user: mockUser, cookies, untrack })
			);
			expect(depends).toHaveBeenCalledWith('today:feed');
			expect(mockLoadWorkspaceToday).toHaveBeenCalledWith(
				expect.objectContaining({
					supabase,
					user: mockUser,
					changesSince: '2026-12-06T05:00:00.000Z'
				})
			);
			expect(await result.today).toEqual({ feed: { date: '2026-12-06' } });
			expect(result.activatedProjectId).toBe('proj-1');
			expect(result.actorId).toBe('actor-1');
			expect(result.projectCount).toBe(3);
			expect(countQuery.eq).toHaveBeenCalledWith('onto_projects.kind', 'project');
			expect(result.workspaceId).toBe('workspace-1');
			expect(await result.workspace).toEqual(emptyWorkspace);
			expect(mockLoadWorkspaceHome).toHaveBeenCalledWith(supabase, 'workspace-1');
			expect(await result.projects).toEqual([
				{
					id: 'proj-1',
					name: 'Test project',
					has_collaborators: false,
					parent_project_id: null,
					emoji: null,
					// The mock can't serve the desktop-signal reads; tiles fall back to no color.
					signals: null
				}
			]);
		});

		it('rejects unauthenticated users', async () => {
			const { load } = await import('../projects/+page.server');
			await expect(
				load({
					locals: {
						safeGetSession: vi.fn().mockResolvedValue({ user: null }),
						supabase: {},
						serverTiming: null
					},
					depends: vi.fn()
				} as any)
			).rejects.toBeDefined();
		});
	});

	describe('/briefs page', () => {
		it('returns parent user and URL params', async () => {
			const { load } = await import('../briefs/+page.server');
			const result = await load({
				parent: vi.fn().mockResolvedValue({ user: mockUser }),
				url: {
					searchParams: {
						get: vi.fn((key) => {
							if (key === 'date') return '2024-01-15';
							if (key === 'view') return 'week';
							return null;
						})
					}
				}
			} as any);

			expect(result).toEqual({
				user: mockUser,
				initialDate: '2024-01-15',
				initialView: 'week'
			});
		});

		it('redirects unauthenticated users to login and preserves the requested URL', async () => {
			const { load } = await import('../briefs/+page.server');

			await expect(
				load({
					parent: vi.fn().mockResolvedValue({ user: null }),
					url: new URL('https://build-os.com/briefs?date=2024-01-15&view=week')
				} as any)
			).rejects.toMatchObject({
				status: 303,
				location: '/auth/login?redirect=%2Fbriefs%3Fdate%3D2024-01-15%26view%3Dweek'
			});
		});
	});

	describe('/history page', () => {
		it('calls depends and redirects unauthenticated users', async () => {
			const { load } = await import('../history/+page.server');
			const depends = vi.fn();

			await expect(
				load({
					locals: {
						safeGetSession: vi.fn().mockResolvedValue({ user: null }),
						supabase: {}
					},
					url: new URL(
						'https://build-os.com/history?chat=12345678-1234-4321-9876-123456789abc'
					),
					depends
				} as any)
			).rejects.toMatchObject({
				status: 303,
				location:
					'/auth/login?redirect=%2Fhistory%3Fchat%3D12345678-1234-4321-9876-123456789abc'
			});

			expect(depends).toHaveBeenCalledWith('history:data');
		});
	});
});
