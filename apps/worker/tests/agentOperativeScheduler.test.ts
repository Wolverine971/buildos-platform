// apps/worker/tests/agentOperativeScheduler.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const schedulerMocks = vi.hoisted(() => ({
	queueAdd: vi.fn(),
	supabaseFrom: vi.fn()
}));

vi.mock('../src/lib/queue', () => ({
	queue: {
		add: schedulerMocks.queueAdd
	}
}));

vi.mock('../src/lib/supabase', () => ({
	supabase: {
		from: schedulerMocks.supabaseFrom
	}
}));

import { checkAndScheduleAgentOperatives } from '../src/scheduler/agentOperatives';

type QueryResult = {
	data?: unknown;
	error?: { message: string } | null;
	count?: number | null;
};

type QueryBuilder = PromiseLike<QueryResult> & {
	select: ReturnType<typeof vi.fn>;
	insert: ReturnType<typeof vi.fn>;
	update: ReturnType<typeof vi.fn>;
	eq: ReturnType<typeof vi.fn>;
	is: ReturnType<typeof vi.fn>;
	in: ReturnType<typeof vi.fn>;
	or: ReturnType<typeof vi.fn>;
	not: ReturnType<typeof vi.fn>;
	lte: ReturnType<typeof vi.fn>;
	order: ReturnType<typeof vi.fn>;
	limit: ReturnType<typeof vi.fn>;
	single: ReturnType<typeof vi.fn>;
	maybeSingle: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
	schedulerMocks.supabaseFrom.mockReset();
	schedulerMocks.queueAdd.mockReset().mockResolvedValue({ queue_job_id: 'queue-job-1' });
});

describe('Saved Operative scheduler', () => {
	it('does nothing when the due scan is empty', async () => {
		schedulerMocks.supabaseFrom.mockReturnValueOnce(query({ data: [], error: null }));

		await checkAndScheduleAgentOperatives(new Date('2026-08-26T10:00:00.000Z'));

		expect(schedulerMocks.supabaseFrom).toHaveBeenCalledOnce();
		expect(schedulerMocks.supabaseFrom).toHaveBeenCalledWith('agent_operatives');
		expect(schedulerMocks.queueAdd).not.toHaveBeenCalled();
	});

	it.each([0, 2])('claims and queues a due schedule with %i active runs', async (activeCount) => {
		const operative = scheduledOperative();
		const dueScan = query({ data: [operative], error: null });
		const lockClaim = query({ data: operative, error: null });
		const activeRunCheck = query({ count: activeCount, error: null });
		const runInsert = query({
			data: { id: '22222222-2222-4222-8222-222222222222' },
			error: null
		});
		const scheduleUpdate = query({ data: null, error: null });
		schedulerMocks.supabaseFrom
			.mockReturnValueOnce(dueScan)
			.mockReturnValueOnce(lockClaim)
			.mockReturnValueOnce(activeRunCheck)
			.mockReturnValueOnce(runInsert)
			.mockReturnValueOnce(scheduleUpdate);

		await checkAndScheduleAgentOperatives(new Date('2026-08-26T10:00:00.000Z'));

		expect(lockClaim.update).toHaveBeenCalledWith({
			schedule_locked_at: '2026-08-26T10:00:00.000Z',
			schedule_error: null
		});
		expect(lockClaim.is).toHaveBeenCalledWith('schedule_locked_at', null);
		expect(lockClaim.eq).toHaveBeenCalledWith('id', operative.id);
		expect(lockClaim.eq).toHaveBeenCalledWith('next_run_at', operative.next_run_at);
		expect(runInsert.insert).toHaveBeenCalledWith(
			expect.objectContaining({
				operative_id: operative.id,
				user_id: operative.user_id,
				trigger: 'scheduled',
				status: 'queued'
			})
		);
		expect(schedulerMocks.queueAdd).toHaveBeenCalledWith(
			'agent_run',
			operative.user_id,
			expect.objectContaining({
				run_id: '22222222-2222-4222-8222-222222222222',
				trigger: 'scheduled'
			}),
			expect.objectContaining({
				priority: 8,
				dedupKey: `agent-operative:${operative.id}:${operative.next_run_at}`
			})
		);
		expect(scheduleUpdate.update).toHaveBeenCalledWith(
			expect.objectContaining({
				last_run_id: '22222222-2222-4222-8222-222222222222',
				last_run_at: operative.next_run_at,
				schedule_locked_at: null,
				schedule_error: null
			})
		);
	});

	it('counts only runs in flight toward the limit, not results waiting for review', async () => {
		const operative = scheduledOperative();
		const dueScan = query({ data: [operative], error: null });
		const lockClaim = query({ data: operative, error: null });
		const activeRunCheck = query({ count: 0, error: null });
		const runInsert = query({
			data: { id: '22222222-2222-4222-8222-222222222222' },
			error: null
		});
		const scheduleUpdate = query({ data: null, error: null });
		schedulerMocks.supabaseFrom
			.mockReturnValueOnce(dueScan)
			.mockReturnValueOnce(lockClaim)
			.mockReturnValueOnce(activeRunCheck)
			.mockReturnValueOnce(runInsert)
			.mockReturnValueOnce(scheduleUpdate);

		await checkAndScheduleAgentOperatives(new Date('2026-08-26T10:00:00.000Z'));

		expect(activeRunCheck.in).toHaveBeenCalledWith('status', ['queued', 'running', 'paused']);
	});

	it('runs a one-time check-back once, turns its schedule off, and reports back to its chat', async () => {
		const operative = {
			...scheduledOperative(),
			schedule_frequency: 'once',
			source_session_id: '66666666-6666-4666-8666-666666666666'
		};
		const dueScan = query({ data: [operative], error: null });
		const lockClaim = query({ data: operative, error: null });
		const activeRunCheck = query({ count: 0, error: null });
		const runInsert = query({
			data: { id: '22222222-2222-4222-8222-222222222222' },
			error: null
		});
		const scheduleUpdate = query({ data: null, error: null });
		schedulerMocks.supabaseFrom
			.mockReturnValueOnce(dueScan)
			.mockReturnValueOnce(lockClaim)
			.mockReturnValueOnce(activeRunCheck)
			.mockReturnValueOnce(runInsert)
			.mockReturnValueOnce(scheduleUpdate);

		await checkAndScheduleAgentOperatives(new Date('2026-08-26T10:00:00.000Z'));

		expect(runInsert.insert).toHaveBeenCalledWith(
			expect.objectContaining({
				trigger: 'scheduled',
				parent_session_id: '66666666-6666-4666-8666-666666666666'
			})
		);
		expect(schedulerMocks.queueAdd).toHaveBeenCalledOnce();
		expect(scheduleUpdate.update).toHaveBeenCalledWith(
			expect.objectContaining({
				last_run_id: '22222222-2222-4222-8222-222222222222',
				schedule_enabled: false,
				next_run_at: null,
				schedule_error: null
			})
		);
	});

	it('claims an abandoned lock only while its observed timestamp and schedule still match', async () => {
		const operative = {
			...scheduledOperative(),
			schedule_locked_at: '2026-08-26T09:40:00.000Z'
		};
		const dueScan = query({ data: [operative], error: null });
		const lostClaim = query({ data: null, error: null });
		schedulerMocks.supabaseFrom.mockReturnValueOnce(dueScan).mockReturnValueOnce(lostClaim);

		await checkAndScheduleAgentOperatives(new Date('2026-08-26T10:00:00.000Z'));

		expect(dueScan.eq).toHaveBeenCalledWith('schedule_enabled', true);
		expect(dueScan.or).toHaveBeenCalledWith(
			'schedule_locked_at.is.null,schedule_locked_at.lt.2026-08-26T09:45:00.000Z'
		);
		expect(dueScan.lte).toHaveBeenCalledWith('next_run_at', '2026-08-26T10:05:00.000Z');
		expect(lostClaim.eq.mock.calls).toEqual([
			['id', operative.id],
			['next_run_at', operative.next_run_at],
			['schedule_locked_at', operative.schedule_locked_at]
		]);
		expect(lostClaim.is).not.toHaveBeenCalled();
		expect(schedulerMocks.supabaseFrom).toHaveBeenCalledTimes(2);
		expect(schedulerMocks.queueAdd).not.toHaveBeenCalled();
	});

	it.each([
		{
			label: 'active-run limit reached',
			count: 3,
			error: null,
			message: '3 of your agents are already running'
		},
		{
			label: 'active-run lookup failed',
			count: null,
			error: { message: 'database unavailable' },
			message: 'Failed to check active runs'
		}
	])('defers without creating a run when $label', async ({ count, error, message }) => {
		const operative = scheduledOperative();
		const active = query({ count, error });
		const defer = query({ error: null });
		schedulerMocks.supabaseFrom
			.mockReturnValueOnce(query({ data: [operative], error: null }))
			.mockReturnValueOnce(query({ data: operative, error: null }))
			.mockReturnValueOnce(active)
			.mockReturnValueOnce(defer);

		await checkAndScheduleAgentOperatives(new Date('2026-08-26T10:00:00.000Z'));

		expect(active.eq).toHaveBeenCalledWith('user_id', operative.user_id);
		expect(active.in).toHaveBeenCalledWith('status', ['queued', 'running', 'paused']);
		expect(defer.update).toHaveBeenCalledWith({
			next_run_at: expect.any(String),
			schedule_locked_at: null,
			schedule_error: expect.stringContaining(message)
		});
		expect(defer.eq).toHaveBeenCalledWith('id', operative.id);
		expect(schedulerMocks.supabaseFrom).toHaveBeenCalledTimes(4);
		expect(schedulerMocks.supabaseFrom).toHaveBeenNthCalledWith(4, 'agent_operatives');
		expect(active.insert).not.toHaveBeenCalled();
		expect(schedulerMocks.queueAdd).not.toHaveBeenCalled();
	});

	it('gives a saved agent with no spend cap the default one, so its run can make a model call', async () => {
		const operative = scheduledOperative();
		const runInsert = query({
			data: { id: '22222222-2222-4222-8222-222222222222' },
			error: null
		});
		schedulerMocks.supabaseFrom
			.mockReturnValueOnce(query({ data: [operative], error: null }))
			.mockReturnValueOnce(query({ data: operative, error: null }))
			.mockReturnValueOnce(query({ count: 0, error: null }))
			.mockReturnValueOnce(runInsert)
			.mockReturnValue(query({ error: null }));
		schedulerMocks.queueAdd.mockResolvedValueOnce({ id: 'job-1' });

		await checkAndScheduleAgentOperatives(new Date('2026-08-26T10:00:00.000Z'));

		// The run worker fails any run without max_cost_usd before its first model call.
		expect(runInsert.insert).toHaveBeenCalledWith(
			expect.objectContaining({ budgets: { max_cost_usd: 0.5 } })
		);
		expect(schedulerMocks.queueAdd).toHaveBeenCalledWith(
			'agent_run',
			operative.user_id,
			expect.objectContaining({ budgets: { max_cost_usd: 0.5 } }),
			expect.anything()
		);
	});

	it('marks the run failed and releases the schedule lock when queue admission fails', async () => {
		const operative = scheduledOperative();
		const runId = '22222222-2222-4222-8222-222222222222';
		const failRun = query({ error: null });
		const defer = query({ error: null });
		schedulerMocks.supabaseFrom
			.mockReturnValueOnce(query({ data: [operative], error: null }))
			.mockReturnValueOnce(query({ data: operative, error: null }))
			.mockReturnValueOnce(query({ count: 0, error: null }))
			.mockReturnValueOnce(query({ data: { id: runId }, error: null }))
			.mockReturnValueOnce(failRun)
			.mockReturnValueOnce(defer);
		schedulerMocks.queueAdd.mockRejectedValueOnce(new Error('queue unavailable'));

		await checkAndScheduleAgentOperatives(new Date('2026-08-26T10:00:00.000Z'));

		expect(failRun.update).toHaveBeenCalledWith({
			status: 'failed',
			error: 'queue_error: queue unavailable'
		});
		expect(failRun.eq).toHaveBeenCalledWith('id', runId);
		expect(schedulerMocks.supabaseFrom).toHaveBeenNthCalledWith(5, 'agent_runs');
		expect(defer.update).toHaveBeenCalledWith({
			next_run_at: expect.any(String),
			schedule_locked_at: null,
			schedule_error: 'queue unavailable'
		});
		expect(defer.eq).toHaveBeenCalledWith('id', operative.id);
		expect(schedulerMocks.supabaseFrom).toHaveBeenNthCalledWith(6, 'agent_operatives');
		expect(schedulerMocks.queueAdd).toHaveBeenCalledOnce();
	});

	it('does not defer an already queued run when advancing the schedule fails', async () => {
		const operative = scheduledOperative();
		const scheduleUpdate = query({ error: { message: 'update unavailable' } });
		schedulerMocks.supabaseFrom
			.mockReturnValueOnce(query({ data: [operative], error: null }))
			.mockReturnValueOnce(query({ data: operative, error: null }))
			.mockReturnValueOnce(query({ count: 0, error: null }))
			.mockReturnValueOnce(
				query({ data: { id: '22222222-2222-4222-8222-222222222222' }, error: null })
			)
			.mockReturnValueOnce(scheduleUpdate);

		await checkAndScheduleAgentOperatives(new Date('2026-08-26T10:00:00.000Z'));

		expect(schedulerMocks.queueAdd).toHaveBeenCalledOnce();
		expect(scheduleUpdate.update).toHaveBeenCalledWith(
			expect.objectContaining({
				next_run_at: '2026-08-27T09:00:00.000Z',
				last_run_at: operative.next_run_at
			})
		);
		expect(schedulerMocks.supabaseFrom).toHaveBeenCalledTimes(5);
	});

	it('disables the schedule instead of creating a paid run once the project is deleted', async () => {
		const operative = {
			...scheduledOperative(),
			context_type: 'project',
			project_id: '44444444-4444-4444-8444-444444444444'
		};
		const dueScan = query({ data: [operative], error: null });
		const lockClaim = query({ data: operative, error: null });
		const projectCheck = query({ data: null, error: null });
		const disable = query({ data: null, error: null });
		schedulerMocks.supabaseFrom
			.mockReturnValueOnce(dueScan)
			.mockReturnValueOnce(lockClaim)
			.mockReturnValueOnce(projectCheck)
			.mockReturnValueOnce(disable);

		await checkAndScheduleAgentOperatives(new Date('2026-08-26T10:00:00.000Z'));

		expect(schedulerMocks.supabaseFrom).toHaveBeenNthCalledWith(3, 'onto_projects');
		expect(projectCheck.is).toHaveBeenCalledWith('deleted_at', null);
		expect(disable.update).toHaveBeenCalledWith(
			expect.objectContaining({
				schedule_enabled: false,
				next_run_at: null,
				schedule_locked_at: null,
				schedule_error: expect.stringContaining('deleted')
			})
		);
		expect(schedulerMocks.supabaseFrom).not.toHaveBeenCalledWith('agent_runs');
		expect(schedulerMocks.queueAdd).not.toHaveBeenCalled();
	});

	it('disables the schedule when the owner lost access to the project', async () => {
		const operative = {
			...scheduledOperative(),
			context_type: 'project',
			project_id: '44444444-4444-4444-8444-444444444444'
		};
		const disable = query({ data: null, error: null });
		schedulerMocks.supabaseFrom
			.mockReturnValueOnce(query({ data: [operative], error: null }))
			.mockReturnValueOnce(query({ data: operative, error: null }))
			.mockReturnValueOnce(query({ data: { id: operative.project_id }, error: null }))
			.mockReturnValueOnce(query({ data: { id: 'actor-1' }, error: null }))
			.mockReturnValueOnce(query({ data: null, error: null }))
			.mockReturnValueOnce(disable);

		await checkAndScheduleAgentOperatives(new Date('2026-08-26T10:00:00.000Z'));

		expect(schedulerMocks.supabaseFrom).toHaveBeenNthCalledWith(5, 'onto_project_members');
		expect(disable.update).toHaveBeenCalledWith(
			expect.objectContaining({
				schedule_enabled: false,
				schedule_error: expect.stringContaining('no longer have access')
			})
		);
		expect(schedulerMocks.queueAdd).not.toHaveBeenCalled();
	});

	it('rejects invalid run metadata before inserting an Agent Run row', async () => {
		// A project-context Operative with no project cannot produce a valid run.
		const operative = { ...scheduledOperative(), context_type: 'project', project_id: null };
		const defer = query({ data: null, error: null });
		schedulerMocks.supabaseFrom
			.mockReturnValueOnce(query({ data: [operative], error: null }))
			.mockReturnValueOnce(query({ data: operative, error: null }))
			.mockReturnValueOnce(query({ count: 0, error: null }))
			.mockReturnValueOnce(defer);

		await checkAndScheduleAgentOperatives(new Date('2026-08-26T10:00:00.000Z'));

		// due scan, lock, active-run count, defer — no agent_runs insert.
		expect(schedulerMocks.supabaseFrom).toHaveBeenCalledTimes(4);
		expect(schedulerMocks.supabaseFrom).toHaveBeenNthCalledWith(4, 'agent_operatives');
		expect(defer.update).toHaveBeenCalledWith(
			expect.objectContaining({ schedule_error: expect.stringContaining('project_id') })
		);
		expect(schedulerMocks.queueAdd).not.toHaveBeenCalled();
	});

	it('does not create a run when another scheduler replica wins the lock', async () => {
		const dueScan = query({ data: [scheduledOperative()], error: null });
		const lostLock = query({ data: null, error: null });
		schedulerMocks.supabaseFrom.mockReturnValueOnce(dueScan).mockReturnValueOnce(lostLock);

		await checkAndScheduleAgentOperatives(new Date('2026-08-26T10:00:00.000Z'));

		expect(schedulerMocks.supabaseFrom).toHaveBeenCalledTimes(2);
		expect(schedulerMocks.queueAdd).not.toHaveBeenCalled();
	});
});

function query(result: QueryResult): QueryBuilder {
	const builder = {} as QueryBuilder;
	for (const method of [
		'select',
		'insert',
		'update',
		'eq',
		'is',
		'in',
		'or',
		'not',
		'lte',
		'order',
		'limit'
	] as const) {
		builder[method] = vi.fn(() => builder);
	}
	builder.single = vi.fn(async () => result);
	builder.maybeSingle = vi.fn(async () => result);
	builder.then = (onFulfilled, onRejected) =>
		Promise.resolve(result).then(onFulfilled, onRejected);
	return builder;
}

function scheduledOperative() {
	return {
		id: '11111111-1111-4111-8111-111111111111',
		user_id: '33333333-3333-4333-8333-333333333333',
		label: 'Daily project review',
		goal: 'Review project progress',
		instructions: null,
		expected_output: null,
		context_type: 'global',
		project_id: null,
		scope_mode: 'read_write',
		allowed_ops: null,
		review_required: true,
		budgets: {},
		schedule_enabled: true,
		schedule_frequency: 'daily',
		schedule_time_of_day: '09:00:00',
		schedule_day_of_week: null,
		schedule_timezone: 'UTC',
		next_run_at: '2026-08-26T10:00:00.000Z',
		last_run_at: null,
		last_run_id: null,
		schedule_locked_at: null,
		schedule_error: null,
		created_at: '2026-08-01T00:00:00.000Z',
		updated_at: '2026-08-01T00:00:00.000Z'
	};
}
