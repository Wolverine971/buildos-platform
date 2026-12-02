// apps/web/src/lib/services/dashboard/user-dashboard-analytics.service.test.ts
import { describe, expect, it, vi } from 'vitest';
import { getUserDashboardAnalytics } from './user-dashboard-analytics.service';

const recentProject = (id: string, name: string) => ({
	id,
	name,
	description: null,
	state_key: 'active',
	is_shared: false,
	updated_at: '2026-09-30T12:00:00.000Z',
	task_count: 1,
	goal_count: 0,
	document_count: 2
});

/** The RPC payload plus the project rows RLS lets this viewer read. */
function client(visibleRows: unknown[] | null, labelError: unknown = null) {
	const filters: unknown[][] = [];
	const query: any = {
		select: vi.fn(() => query),
		is: vi.fn((...args: unknown[]) => {
			filters.push(['is', ...args]);
			return query;
		}),
		or: vi.fn((...args: unknown[]) => {
			filters.push(['or', ...args]);
			return query;
		}),
		then: (resolve: any, reject: any) =>
			Promise.resolve({ data: visibleRows, error: labelError }).then(resolve, reject)
	};
	return {
		filters,
		from: vi.fn(() => query),
		rpc: vi.fn(async () => ({
			data: {
				snapshot: {},
				attention: {},
				recent: {
					projects: [
						recentProject('redline', 'Redline'),
						recentProject('cadre', 'The Cadre'),
						recentProject('notes', 'Notes')
					]
				}
			},
			error: null
		}))
	};
}

describe('dashboard parent labels', () => {
	it('names a sub-project parent only when the viewer can open it', async () => {
		const supabase = client([
			{ id: 'hub', name: 'Wayne Strategies', parent_project_id: null },
			{ id: 'redline', name: 'Redline', parent_project_id: 'hub' },
			// Its parent is not readable by this viewer, so RLS did not return it.
			{ id: 'cadre', name: 'The Cadre', parent_project_id: 'hidden-hub' }
		]);
		const analytics = await getUserDashboardAnalytics(
			supabase as never,
			'user-1',
			undefined,
			'actor-1'
		);
		const byId = new Map(analytics.recent.projects.map((project) => [project.id, project]));
		expect(byId.get('redline')).toMatchObject({
			parent_project_id: 'hub',
			parent_project_name: 'Wayne Strategies'
		});
		expect(byId.get('cadre')).not.toHaveProperty('parent_project_id');
		expect(byId.get('notes')).not.toHaveProperty('parent_project_name');
		// One read through the viewer's client, never the admin client.
		expect(supabase.from).toHaveBeenCalledOnce();
		expect(supabase.from).toHaveBeenCalledWith('onto_projects');
		expect(supabase.filters).toContainEqual(['is', 'deleted_at', null]);
	});

	it('skips the label read when the caller does not show recent projects', async () => {
		const supabase = client([{ id: 'redline', name: 'Redline', parent_project_id: 'hub' }]);
		const analytics = await getUserDashboardAnalytics(
			supabase as never,
			'user-1',
			undefined,
			'actor-1',
			{ projectParents: false }
		);
		expect(supabase.rpc).toHaveBeenCalledOnce();
		expect(supabase.from).not.toHaveBeenCalled();
		expect(analytics.recent.projects[0]).not.toHaveProperty('parent_project_name');
	});

	it('keeps the dashboard when the label read fails', async () => {
		const analytics = await getUserDashboardAnalytics(
			client(null, { message: 'timeout' }) as never,
			'user-1',
			undefined,
			'actor-1'
		);
		expect(analytics.recent.projects.map((project) => project.id)).toEqual([
			'redline',
			'cadre',
			'notes'
		]);
		expect(analytics.recent.projects[0]).not.toHaveProperty('parent_project_name');
	});
});

// The recent panels show a title, a project and a time. Descriptions were sent along anyway:
// 65 KB of the 87 KB this payload added to the projects page for a 51-project account.
describe('dashboard recent items', () => {
	it('leaves descriptions out of what the page receives', async () => {
		const at = '2026-09-30T12:00:00.000Z';
		const row = { project_id: 'redline', state_key: 'todo', created_at: at, updated_at: at };
		const supabase = client([]);
		supabase.rpc.mockResolvedValueOnce({
			data: {
				snapshot: {},
				attention: {},
				recent: {
					projects: [
						{ ...recentProject('redline', 'Redline'), description: 'Long text' }
					],
					tasks: [
						{ ...row, id: 'task-1', title: 'Call the venue', description: 'Long text' }
					],
					documents: [
						{ ...row, id: 'doc-1', title: 'Run sheet', description: 'Long text' }
					],
					goals: [{ ...row, id: 'goal-1', name: 'Sell out', description: 'Long text' }]
				}
			},
			error: null
		} as never);

		const { recent } = await getUserDashboardAnalytics(
			supabase as never,
			'user-1',
			undefined,
			'actor-1',
			{ projectParents: false }
		);

		expect(recent.tasks.map((task) => task.title)).toEqual(['Call the venue']);
		expect(recent.documents.map((document) => document.title)).toEqual(['Run sheet']);
		expect(recent.goals.map((goal) => goal.name)).toEqual(['Sell out']);
		for (const item of [
			...recent.projects,
			...recent.tasks,
			...recent.documents,
			...recent.goals
		]) {
			expect(item).not.toHaveProperty('description');
		}
	});
});

describe('dashboard recent chats', () => {
	it('adds the first user message to untitled chats with no summary, and only those', async () => {
		const at = '2026-09-30T12:00:00.000Z';
		const reads: Record<string, unknown>[] = [];
		const messages: Record<string, string> = { 'chat-1': '  Plan the launch week  ' };
		const from = vi.fn((table: string) => {
			const filters: Record<string, unknown> = { table };
			reads.push(filters);
			const query: any = {
				select: () => query,
				eq: (column: string, value: unknown) => {
					filters[column] = value;
					return query;
				},
				order: () => query,
				limit: () => query,
				maybeSingle: async () => ({
					data: messages[filters.session_id as string]
						? { content: messages[filters.session_id as string] }
						: null,
					error: null
				})
			};
			return query;
		});
		const chat = (id: string, extra: Record<string, unknown> = {}) => ({
			id,
			title: 'Untitled chat session',
			summary: null,
			context_type: 'global',
			context_label: 'Chat session in global context',
			last_activity_at: at,
			...extra
		});
		const supabase = {
			from,
			rpc: vi.fn(async () => ({
				data: {
					snapshot: {},
					attention: {},
					recent: {
						chatSessions: [
							chat('chat-1'),
							chat('chat-2', { title: 'Pricing ideas' }),
							chat('chat-3', { summary: 'Sorted the inbox' }),
							chat('chat-4')
						]
					}
				},
				error: null
			}))
		};

		const { recent } = await getUserDashboardAnalytics(
			supabase as never,
			'user-1',
			undefined,
			'actor-1',
			{ projectParents: false }
		);

		expect(reads).toEqual([
			{ table: 'chat_messages', session_id: 'chat-1', role: 'user' },
			{ table: 'chat_messages', session_id: 'chat-4', role: 'user' }
		]);
		expect(recent.chatSessions.map((session) => session.first_message)).toEqual([
			'Plan the launch week',
			undefined,
			undefined,
			undefined
		]);
	});
});
