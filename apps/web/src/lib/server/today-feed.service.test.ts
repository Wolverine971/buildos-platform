// apps/web/src/lib/server/today-feed.service.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ontologyMocks = vi.hoisted(() => ({
	ensureActorId: vi.fn(),
	fetchProjectSummaries: vi.fn()
}));

vi.mock('$lib/services/ontology/ontology-projects.service', () => ontologyMocks);

import { getTodayFeed, resolveTodayTaskBucket, resolveTodayWeekBucket } from './today-feed.service';

function makeQuery(result: { data?: unknown; count?: number | null; error?: unknown }) {
	const builder: Record<string, ReturnType<typeof vi.fn>> & {
		then?: (resolve: (value: unknown) => void) => void;
	} = {};
	for (const method of ['select', 'in', 'is', 'or', 'order', 'limit', 'lt']) {
		builder[method] = vi.fn(() => builder);
	}
	builder.then = (resolve) =>
		resolve({
			data: result.data ?? null,
			count: result.count ?? null,
			error: result.error ?? null
		});
	return builder;
}

function project(id: string, state_key: string) {
	return {
		id,
		name: `${state_key} project`,
		state_key,
		updated_at: '2026-07-01T00:00:00.000Z',
		created_by: 'actor-1',
		owner_actor_id: 'actor-1',
		is_shared: false,
		next_step_short: null,
		next_step_long: null
	};
}

describe('resolveTodayTaskBucket', () => {
	it('uses the sentinel calendar date instead of shifting it across timezones', () => {
		const newYorkStart = Date.parse('2026-07-15T04:00:00.000Z');
		const newYorkEnd = Date.parse('2026-07-16T04:00:00.000Z');

		expect(
			resolveTodayTaskBucket(
				{ due_at: null, start_at: '2026-07-15T00:00:00Z', state_key: 'todo' },
				'2026-07-15',
				newYorkStart,
				newYorkEnd
			)
		).toBe('starts_today');

		// This instant is 8 PM on July 15 in New York, but the stored calendar date is July 16.
		expect(
			resolveTodayTaskBucket(
				{ due_at: null, start_at: '2026-07-16T00:00:00Z', state_key: 'todo' },
				'2026-07-15',
				newYorkStart,
				newYorkEnd
			)
		).toBeNull();
	});

	it('keeps date-only due tasks on their date even when the sentinel instant is tomorrow locally', () => {
		const parisStart = Date.parse('2026-07-14T22:00:00.000Z');
		const parisEnd = Date.parse('2026-07-15T22:00:00.000Z');

		expect(
			resolveTodayTaskBucket(
				{ due_at: '2026-07-15T23:59:59+00:00', start_at: null, state_key: 'todo' },
				'2026-07-15',
				parisStart,
				parisEnd
			)
		).toBe('due_today');
		expect(
			resolveTodayTaskBucket(
				{ due_at: '2026-07-14T23:59:59Z', start_at: null, state_key: 'todo' },
				'2026-07-15',
				parisStart,
				parisEnd
			)
		).toBeNull();
	});
});

describe('getTodayFeed', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-07-15T12:00:00.000Z'));
		ontologyMocks.ensureActorId.mockResolvedValue('actor-1');
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.clearAllMocks();
	});

	it('marks individually failed queries as degraded instead of reporting a clear day', async () => {
		ontologyMocks.fetchProjectSummaries.mockResolvedValue([project('active-1', 'active')]);
		const taskQuery = makeQuery({ error: { message: 'tasks failed' } });
		const overdueQuery = makeQuery({ error: { message: 'overdue failed' } });
		const supabase = {
			rpc: vi.fn().mockResolvedValue({ data: null, error: { message: 'events failed' } }),
			from: vi.fn().mockReturnValueOnce(taskQuery).mockReturnValueOnce(overdueQuery)
		};

		const feed = await getTodayFeed({
			supabase: supabase as never,
			userId: 'user-1',
			timezone: 'UTC'
		});

		expect(feed.events).toEqual([]);
		expect(feed.tasks).toEqual([]);
		expect(feed.overdueCount).toBe(0);
		expect(feed.degradedSections).toEqual(['events', 'tasks', 'overdue']);
	});

	it('queries and hydrates tasks only for planning and active projects', async () => {
		ontologyMocks.fetchProjectSummaries.mockResolvedValue([
			project('active-1', 'active'),
			project('planning-1', 'planning'),
			project('completed-1', 'completed'),
			project('cancelled-1', 'cancelled')
		]);
		const taskQuery = makeQuery({
			data: [
				{
					id: 'task-active',
					project_id: 'active-1',
					title: 'Active task',
					description: null,
					state_key: 'todo',
					due_at: '2026-07-15T23:59:59+00:00',
					start_at: null,
					priority: null,
					updated_at: '2026-07-15T10:00:00.000Z'
				},
				{
					id: 'task-completed-project',
					project_id: 'completed-1',
					title: 'Should stay hidden',
					description: null,
					state_key: 'todo',
					due_at: '2026-07-15T23:59:59+00:00',
					start_at: null,
					priority: null,
					updated_at: '2026-07-15T10:00:00.000Z'
				}
			]
		});
		const overdueQuery = makeQuery({ count: 0 });
		const supabase = {
			rpc: vi.fn().mockResolvedValue({ data: [], error: null }),
			from: vi.fn().mockReturnValueOnce(taskQuery).mockReturnValueOnce(overdueQuery)
		};

		const feed = await getTodayFeed({
			supabase: supabase as never,
			userId: 'user-1',
			timezone: 'UTC'
		});

		expect(taskQuery.in).toHaveBeenCalledWith('project_id', ['active-1', 'planning-1']);
		expect(taskQuery.or).toHaveBeenCalledWith(
			expect.stringContaining('due_at.eq.2026-07-15T23:59:59.000Z')
		);
		expect(taskQuery.or).toHaveBeenCalledWith(
			expect.stringContaining('start_at.eq.2026-07-15T00:00:00.000Z')
		);
		expect(overdueQuery.in).toHaveBeenCalledWith('project_id', ['active-1', 'planning-1']);
		expect(feed.tasks.map((task) => task.id)).toEqual(['task-active']);
		expect(feed.projects).toHaveLength(4);
		expect(feed.degradedSections).toEqual([]);
	});

	it('in a project someone else owns, keeps only tasks assigned to you or added by you', async () => {
		ontologyMocks.fetchProjectSummaries.mockResolvedValue([
			{ ...project('cadre', 'active'), owner_actor_id: 'actor-owner', is_shared: true }
		]);
		const task = (id: string, created_by = 'actor-owner') => ({
			id,
			project_id: 'cadre',
			created_by,
			title: id,
			description: null,
			state_key: 'todo',
			due_at: '2026-07-15T23:59:59+00:00',
			start_at: null,
			priority: null,
			updated_at: '2026-07-15T10:00:00.000Z'
		});
		const taskQuery = makeQuery({
			data: [
				task('phils-task'),
				task('mine'),
				task('owners-unassigned'),
				task('added-by-me', 'actor-1'),
				task('shared-with-me')
			]
		});
		const assigneeQuery = makeQuery({
			data: [
				{ task_id: 'phils-task', assignee_actor_id: 'actor-phil' },
				{ task_id: 'mine', assignee_actor_id: 'actor-1' },
				{ task_id: 'shared-with-me', assignee_actor_id: 'actor-phil' },
				{ task_id: 'shared-with-me', assignee_actor_id: 'actor-1' }
			]
		});
		const overdueQuery = makeQuery({
			data: [
				{ id: 'owners-late', project_id: 'cadre', created_by: 'actor-owner' },
				{ id: 'my-late', project_id: 'cadre', created_by: 'actor-1' }
			]
		});
		const from = vi.fn((table: string) =>
			table === 'onto_task_assignees'
				? assigneeQuery
				: from.mock.calls.filter(([t]) => t === 'onto_tasks').length === 1
					? taskQuery
					: overdueQuery
		);
		const feed = await getTodayFeed({
			supabase: { rpc: vi.fn().mockResolvedValue({ data: [], error: null }), from } as never,
			userId: 'user-1',
			timezone: 'UTC'
		});
		expect(feed.tasks.map((t) => t.id).sort()).toEqual([
			'added-by-me',
			'mine',
			'shared-with-me'
		]);
		// A teammate's task is never "You added this".
		const byId = new Map(feed.tasks.map((t) => [t.id, t]));
		expect(byId.get('mine')).toMatchObject({
			created_by_you: false,
			added_by_someone_else: true
		});
		expect(byId.get('added-by-me')).toMatchObject({
			created_by_you: true,
			added_by_someone_else: false
		});
		// Only overdue work that is yours counts toward Today's overdue alert.
		expect(feed.overdueCount).toBe(1);
	});

	it('reads two weeks of events once: today keeps its slice, the strip gets the rest', async () => {
		// "Now" is Wednesday 2026-07-15 12:00 UTC; in New York the week opened Sunday July 12.
		ontologyMocks.fetchProjectSummaries.mockResolvedValue([]);
		const event = (id: string, start_at: string, end_at: string) => ({
			calendar_item_id: id,
			item_type: 'event',
			title: id,
			start_at,
			end_at,
			all_day: false,
			props: { description: 'Private notes', external_link: 'https://example.test/e' }
		});
		const supabase = {
			rpc: vi.fn().mockResolvedValue({
				data: [
					event('monday', '2026-07-13T15:00:00Z', '2026-07-13T16:00:00Z'),
					event('today', '2026-07-15T15:00:00Z', '2026-07-15T16:00:00Z'),
					// 11 PM tonight in New York: tomorrow in UTC, still today for the person.
					event('tonight', '2026-07-16T03:00:00Z', '2026-07-16T03:30:00Z'),
					event('next-week', '2026-07-22T15:00:00Z', '2026-07-22T16:00:00Z')
				],
				error: null
			}),
			from: vi.fn()
		};

		const feed = await getTodayFeed({
			supabase: supabase as never,
			userId: 'user-1',
			timezone: 'America/New_York'
		});

		expect(supabase.rpc).toHaveBeenCalledTimes(1);
		expect(supabase.rpc).toHaveBeenCalledWith(
			'list_calendar_items',
			expect.objectContaining({
				p_start: '2026-07-12T04:00:00.000Z',
				p_end: '2026-07-26T04:00:00.000Z'
			})
		);
		expect(feed.events.map((item) => item.calendar_item_id)).toEqual(['today', 'tonight']);
		expect(feed.twoWeeks.start).toBe('2026-07-12');
		expect(feed.twoWeeks.items.map((item) => item.calendar_item_id)).toEqual([
			'monday',
			'today',
			'tonight',
			'next-week'
		]);
		expect(feed.twoWeeks.items[0]?.props).toEqual({
			external_link: 'https://example.test/e'
		});
	});

	it('marks view-only shares as not writable so the reader hides edit controls', async () => {
		ontologyMocks.fetchProjectSummaries.mockResolvedValue([
			{ ...project('owned', 'active'), access_role: 'owner', access_level: 'admin' },
			{ ...project('edits', 'active'), access_role: 'editor', access_level: 'write' },
			{ ...project('views', 'active'), access_role: 'viewer', access_level: 'read' },
			{ ...project('legacy', 'active'), access_role: null, access_level: null }
		]);
		const supabase = {
			rpc: vi.fn().mockResolvedValue({ data: [], error: null }),
			from: vi
				.fn()
				.mockReturnValueOnce(makeQuery({ data: [] }))
				.mockReturnValueOnce(makeQuery({ count: 0 }))
		};

		const feed = await getTodayFeed({
			supabase: supabase as never,
			userId: 'user-1',
			timezone: 'UTC'
		});

		expect(Object.fromEntries(feed.projects.map((p) => [p.id, p.can_write]))).toEqual({
			owned: true,
			edits: true,
			views: false,
			legacy: true
		});
	});
});

describe('resolveTodayWeekBucket', () => {
	const day = {
		start: Date.parse('2026-11-05T05:00:00Z'),
		end: Date.parse('2026-11-06T05:00:00Z')
	};
	const now = Date.parse('2026-11-05T14:00:00Z');
	const base = {
		start_at: null,
		state_key: 'todo',
		created_at: '2026-10-01T00:00:00Z',
		updated_at: '2026-10-01T00:00:00Z'
	};
	const bucket = (over: Partial<typeof base> & { due_at?: string | null }) =>
		resolveTodayWeekBucket(
			{ due_at: null, ...base, ...over },
			'2026-11-05',
			day.start,
			day.end,
			'America/New_York',
			now
		);

	it('puts yesterday through next week under due this week, and today under due today', () => {
		expect(bucket({ due_at: '2026-11-07T04:59:59Z' })).toBe('due_soon'); // Fri Nov 6 end of day ET
		expect(bucket({ due_at: '2026-11-05T04:59:59Z' })).toBe('due_soon'); // yesterday
		expect(bucket({ due_at: '2026-11-06T04:59:59Z' })).toBe('due_today');
		expect(bucket({ due_at: '2026-11-20T04:59:59Z' })).toBeNull();
	});

	it('shows recent additions as new and drops in-progress work nobody touched for weeks', () => {
		expect(bucket({ created_at: '2026-11-04T20:00:00Z' })).toBe('new');
		expect(bucket({ state_key: 'in_progress' })).toBeNull();
		expect(bucket({ state_key: 'in_progress', updated_at: '2026-11-01T00:00:00Z' })).toBe(
			'in_progress'
		);
	});
});
