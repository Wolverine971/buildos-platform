// packages/shared-agent-ops/src/gateway/op-execution-gateway.tasks.test.ts
import { describe, expect, it, vi } from 'vitest';

const { syncCreatedTaskSideEffectsMock, syncUpdatedTaskSideEffectsMock } = vi.hoisted(() => ({
	syncCreatedTaskSideEffectsMock: vi.fn(async () => undefined),
	syncUpdatedTaskSideEffectsMock: vi.fn(async () => undefined)
}));

vi.mock('./op-execution-gateway.activity', () => ({
	syncCreatedTaskSideEffects: syncCreatedTaskSideEffectsMock,
	syncUpdatedTaskSideEffects: syncUpdatedTaskSideEffectsMock
}));

import {
	createTask,
	detectNoEffectTaskUpdate,
	syncLegacyDescriptionMirror,
	updateTask
} from './op-execution-gateway.tasks';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const TASK_ID = '22222222-2222-4222-8222-222222222222';
const OWNER_ACTOR_ID = '33333333-3333-4333-8333-333333333333';
const ASSIGNEE_ACTOR_ID = '44444444-4444-4444-8444-444444444444';
const USER_ID = '55555555-5555-4555-8555-555555555555';
const GOAL_ID = '66666666-6666-4666-8666-666666666666';
const MILESTONE_ID = '77777777-7777-4777-8777-777777777777';
const PLAN_ID = '88888888-8888-4888-8888-888888888888';

function projectSummary() {
	return {
		id: PROJECT_ID,
		name: 'Atomic project',
		description: null,
		type_key: 'project.default',
		state_key: 'active',
		props: {},
		created_at: '2026-08-01T00:00:00.000Z',
		updated_at: '2026-08-01T00:00:00.000Z',
		task_count: 1,
		goal_count: 1,
		plan_count: 1,
		document_count: 0,
		owner_actor_id: OWNER_ACTOR_ID,
		access_role: 'owner',
		access_level: 'admin',
		is_shared: false
	};
}

describe('detectNoEffectTaskUpdate', () => {
	const existingTask = {
		id: '33333333-3333-4333-8333-333333333333',
		title: 'Existing task',
		description: null,
		type_key: 'task.default',
		state_key: 'todo',
		priority: 2,
		start_at: '2026-08-09T12:00:00.000Z',
		due_at: null,
		props: { retained: true }
	};

	it('detects scalar echoes with trimmed text and equivalent timestamps', () => {
		expect(
			detectNoEffectTaskUpdate(
				existingTask,
				{
					title: ' Existing task ',
					start_at: '2026-08-09T08:00:00-04:00',
					updated_at: 'ignored'
				},
				['title', 'start_at']
			)
		).toEqual({
			noEffect: true,
			comparedFields: ['title', 'start_at'],
			taskTitle: 'Existing task'
		});
	});

	it('allows a scalar update when at least one value changes', () => {
		expect(
			detectNoEffectTaskUpdate(
				existingTask,
				{ title: 'Existing task', state_key: 'in_progress' },
				['title', 'state_key']
			)
		).toMatchObject({ noEffect: false, comparedFields: ['title', 'state_key'] });
	});

	it('skips deep props and archival comparisons like the legacy executor', () => {
		expect(
			detectNoEffectTaskUpdate(existingTask, { props: existingTask.props }, ['props'])
		).toEqual({ noEffect: false, comparedFields: [] });
		expect(detectNoEffectTaskUpdate(existingTask, { archived_at: null }, ['archived'])).toEqual(
			{ noEffect: false, comparedFields: [] }
		);
	});
});

describe('createTask atomic idempotent surface', () => {
	it.each([true, false])(
		'stamps the trusted guest recipient on undated tasks (guest=%s)',
		async (guest) => {
			let payload: any;
			const actorId = guest ? ASSIGNEE_ACTOR_ID : OWNER_ACTOR_ID;
			const rpc = vi.fn(async (name: string, args?: any) => {
				if (name === 'ensure_actor_for_user') return { data: actorId, error: null };
				if (name === 'get_onto_project_summaries_v1')
					return { data: [{ ...projectSummary(), is_shared: guest }], error: null };
				if (name === 'onto_task_create_with_relationships_atomic') {
					payload = args.p_task;
					return { data: { task: payload, idempotent_replay: false }, error: null };
				}
				throw new Error(`unexpected rpc ${name}`);
			});
			await createTask(
				{
					admin: { rpc },
					callerId: 'connector',
					userId: USER_ID,
					scope: { mode: 'read_write' }
				} as any,
				{
					project_id: PROJECT_ID,
					title: 'Undated task',
					calendar_sync: 'none',
					props: { guest_agent_calendar_user_id: 'spoofed-user', retained: true }
				}
			);
			expect(payload.props).toEqual(
				guest
					? { retained: true, guest_agent_calendar_user_id: USER_ID }
					: { retained: true }
			);
		}
	);
	it('commits the task, assignees, and relationships with the stable downstream key', async () => {
		syncCreatedTaskSideEffectsMock.mockClear();
		let createdTaskId = '';
		const rpc = vi.fn(async (name: string, args?: Record<string, unknown>) => {
			if (name === 'ensure_actor_for_user') return { data: OWNER_ACTOR_ID, error: null };
			if (name === 'get_onto_project_summaries_v1') {
				return { data: [projectSummary()], error: null };
			}
			if (name === 'onto_task_create_with_relationships_atomic') {
				const task = args?.p_task as Record<string, unknown>;
				createdTaskId = String(task.id);
				return {
					data: {
						task: {
							...task,
							idempotency_key: 'chat-effect:stable-create',
							created_at: '2026-08-10T12:00:00.000Z',
							updated_at: '2026-08-10T12:00:00.000Z'
						},
						added_actor_ids: [ASSIGNEE_ACTOR_ID],
						idempotent_replay: false
					},
					error: null
				};
			}
			throw new Error(`unexpected rpc ${name}`);
		});

		class Query {
			constructor(private readonly table: string) {}
			select() {
				return this;
			}
			eq() {
				return this;
			}
			in() {
				return this;
			}
			is() {
				return this;
			}
			order() {
				return this;
			}
			then<TResult1 = unknown, TResult2 = never>(
				onfulfilled?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null,
				onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
			) {
				let result: { data: unknown[]; error: null };
				if (this.table === 'onto_project_members') {
					result = {
						data: [
							{
								actor_id: ASSIGNEE_ACTOR_ID,
								actor: {
									id: ASSIGNEE_ACTOR_ID,
									user_id: 'assignee-user',
									name: 'Sam Person',
									email: 'sam@example.com'
								}
							}
						],
						error: null
					};
				} else if (this.table === 'onto_plans') {
					result = { data: [{ id: PLAN_ID }], error: null };
				} else if (this.table === 'onto_milestones') {
					result = { data: [{ id: MILESTONE_ID }], error: null };
				} else if (this.table === 'onto_task_assignees') {
					result = {
						data: [
							{
								created_at: '2026-08-10T12:00:00.000Z',
								assignee: {
									id: ASSIGNEE_ACTOR_ID,
									user_id: 'assignee-user',
									name: 'Sam Person',
									email: 'sam@example.com'
								}
							}
						],
						error: null
					};
				} else {
					throw new Error(`unexpected awaited table ${this.table}`);
				}
				return Promise.resolve(result).then(onfulfilled, onrejected);
			}
		}

		const admin = { rpc, from: vi.fn((table: string) => new Query(table)) };
		const result = await createTask(
			{
				admin,
				userId: USER_ID,
				downstreamIdempotencyKey: 'chat-effect:stable-create',
				scope: {
					mode: 'read_write',
					allowed_ops: ['onto.task.create'],
					project_ids: [PROJECT_ID],
					write_project_ids: [PROJECT_ID]
				}
			} as never,
			{
				project_id: PROJECT_ID,
				title: 'Atomic create',
				assignee_handles: ['@sam'],
				plan_id: PLAN_ID,
				supporting_milestone_id: MILESTONE_ID,
				props: { retained: true }
			}
		);

		const atomicCall = rpc.mock.calls.find(
			([name]) => name === 'onto_task_create_with_relationships_atomic'
		);
		expect(createdTaskId).toMatch(/^[0-9a-f-]{36}$/);
		expect(atomicCall?.[1]).toMatchObject({
			p_sync_assignees: true,
			p_assignee_actor_ids: [ASSIGNEE_ACTOR_ID],
			p_assigned_by_actor_id: OWNER_ACTOR_ID,
			p_source: 'manual',
			p_idempotency_key: 'chat-effect:stable-create',
			p_task: {
				id: createdTaskId,
				project_id: PROJECT_ID,
				title: 'Atomic create',
				priority: 3,
				props: {
					retained: true,
					supporting_milestone_id: MILESTONE_ID
				}
			}
		});
		expect(atomicCall?.[1]?.p_relationship_plan).toMatchObject({
			entityContainment: { child: { kind: 'task', id: createdTaskId } },
			semantic: expect.arrayContaining([
				expect.objectContaining({
					entity: { kind: 'task', id: createdTaskId },
					rel: 'targets_milestone'
				})
			])
		});
		expect(syncCreatedTaskSideEffectsMock).toHaveBeenCalledWith(
			expect.objectContaining({ addedAssigneeActorIds: [ASSIGNEE_ACTOR_ID] })
		);
		expect(result).toMatchObject({
			task: {
				id: createdTaskId,
				project_id: PROJECT_ID,
				assignees: [expect.objectContaining({ actor_id: ASSIGNEE_ACTOR_ID })]
			}
		});
		expect(result.task).not.toHaveProperty('idempotency_key');
	});

	it('returns the existing task without replaying post-commit side effects', async () => {
		syncCreatedTaskSideEffectsMock.mockClear();
		const existing = {
			id: TASK_ID,
			project_id: PROJECT_ID,
			title: 'Existing task',
			props: {}
		};
		const admin = {
			rpc: vi.fn(async (name: string) => {
				if (name === 'get_onto_project_summaries_v1') {
					return { data: [projectSummary()], error: null };
				}
				if (name === 'ensure_actor_for_user') return { data: OWNER_ACTOR_ID, error: null };
				if (name === 'onto_task_create_with_relationships_atomic') {
					return {
						data: { task: existing, added_actor_ids: [], idempotent_replay: true },
						error: null
					};
				}
				throw new Error(`unexpected rpc ${name}`);
			}),
			from: vi.fn(() => ({
				select: () => ({
					eq: () => ({
						eq: () => ({
							order: async () => ({ data: [], error: null })
						})
					})
				})
			}))
		};

		await expect(
			createTask(
				{
					admin,
					userId: USER_ID,
					downstreamIdempotencyKey: 'chat-effect:stable-create',
					scope: {
						mode: 'read_write',
						allowed_ops: ['onto.task.create'],
						project_ids: [PROJECT_ID],
						write_project_ids: [PROJECT_ID]
					}
				} as never,
				{ project_id: PROJECT_ID, title: 'Existing task' }
			)
		).resolves.toMatchObject({ task: { id: TASK_ID, assignees: [] } });
		expect(syncCreatedTaskSideEffectsMock).not.toHaveBeenCalled();
	});
});

describe('updateTask atomic relationship surface', () => {
	it('commits assignees plus goal/milestone plans through one RPC and returns enrichment', async () => {
		const existingPlanHome = {
			id: 'edge-plan-home',
			project_id: PROJECT_ID,
			src_kind: 'plan',
			src_id: 'plan-existing',
			dst_kind: 'task',
			dst_id: TASK_ID,
			rel: 'has_task',
			props: { is_primary: true }
		};
		syncUpdatedTaskSideEffectsMock.mockClear();
		const existingTask = {
			id: TASK_ID,
			project_id: PROJECT_ID,
			title: 'Original task',
			description: 'Original description',
			type_key: 'task.default',
			state_key: 'todo',
			priority: 2,
			start_at: null,
			due_at: null,
			completed_at: null,
			props: { retained: true },
			created_at: '2026-08-01T00:00:00.000Z',
			updated_at: '2026-08-01T00:00:00.000Z',
			archived_at: null
		};
		const rpc = vi.fn(async (name: string, args?: Record<string, unknown>) => {
			if (name === 'ensure_actor_for_user') return { data: OWNER_ACTOR_ID, error: null };
			if (name === 'get_onto_project_summaries_v1') {
				return {
					data: [
						{
							id: PROJECT_ID,
							name: 'Atomic project',
							description: null,
							type_key: 'project.default',
							state_key: 'active',
							props: {},
							created_at: '2026-08-01T00:00:00.000Z',
							updated_at: '2026-08-01T00:00:00.000Z',
							task_count: 1,
							goal_count: 1,
							plan_count: 0,
							document_count: 0,
							owner_actor_id: OWNER_ACTOR_ID,
							access_role: 'owner',
							access_level: 'admin',
							is_shared: false
						}
					],
					error: null
				};
			}
			if (name === 'onto_task_update_with_relationships_atomic') {
				const updates = args?.p_updates as Record<string, unknown>;
				return {
					data: {
						task: { ...existingTask, ...updates, title: 'Atomic update' },
						added_actor_ids: [ASSIGNEE_ACTOR_ID]
					},
					error: null
				};
			}
			throw new Error(`unexpected rpc ${name}`);
		});

		class Query {
			constructor(private readonly table: string) {}
			select() {
				return this;
			}
			eq() {
				return this;
			}
			in() {
				return this;
			}
			is() {
				return this;
			}
			order() {
				return this;
			}
			async maybeSingle() {
				if (this.table !== 'onto_tasks')
					throw new Error(`unexpected maybeSingle ${this.table}`);
				return { data: existingTask, error: null };
			}
			then<TResult1 = unknown, TResult2 = never>(
				onfulfilled?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null,
				onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
			) {
				let result: { data: unknown[]; error: null };
				if (this.table === 'onto_project_members') {
					result = {
						data: [
							{
								actor_id: ASSIGNEE_ACTOR_ID,
								actor: {
									id: ASSIGNEE_ACTOR_ID,
									user_id: 'assignee-user',
									name: 'Sam Person',
									email: 'sam@example.com'
								}
							}
						],
						error: null
					};
				} else if (this.table === 'onto_goals') {
					result = { data: [{ id: GOAL_ID }], error: null };
				} else if (this.table === 'onto_milestones') {
					result = { data: [{ id: MILESTONE_ID }], error: null };
				} else if (this.table === 'onto_edges') {
					// The task already sits in a plan; setting its goal must keep it there.
					result = { data: [existingPlanHome], error: null };
				} else if (this.table === 'onto_plans') {
					result = { data: [{ id: 'plan-existing' }], error: null };
				} else if (this.table === 'onto_task_assignees') {
					result = {
						data: [
							{
								created_at: '2026-08-10T12:00:00.000Z',
								assignee: {
									id: ASSIGNEE_ACTOR_ID,
									user_id: 'assignee-user',
									name: 'Sam Person',
									email: 'sam@example.com'
								}
							}
						],
						error: null
					};
				} else {
					throw new Error(`unexpected awaited table ${this.table}`);
				}
				return Promise.resolve(result).then(onfulfilled, onrejected);
			}
		}

		const admin = {
			rpc,
			from: vi.fn((table: string) => new Query(table))
		};
		const result = await updateTask(
			{
				admin,
				userId: USER_ID,
				scope: {
					mode: 'read_write',
					allowed_ops: ['onto.task.update'],
					project_ids: [PROJECT_ID],
					write_project_ids: [PROJECT_ID]
				}
			} as never,
			{
				task_id: TASK_ID,
				title: 'Atomic update',
				assignee_handles: ['@sam'],
				goal_id: GOAL_ID,
				supporting_milestone_id: MILESTONE_ID
			}
		);

		const atomicCall = rpc.mock.calls.find(
			([name]) => name === 'onto_task_update_with_relationships_atomic'
		);
		expect(atomicCall?.[1]).toMatchObject({
			p_task_id: TASK_ID,
			p_sync_assignees: true,
			p_assignee_actor_ids: [ASSIGNEE_ACTOR_ID],
			p_assigned_by_actor_id: OWNER_ACTOR_ID,
			p_source: 'manual',
			p_updates: {
				title: 'Atomic update',
				props: {
					retained: true,
					goal_id: GOAL_ID,
					supporting_milestone_id: MILESTONE_ID
				}
			}
		});
		expect(atomicCall?.[1]?.p_relationship_plan).toMatchObject({
			entityContainment: { child: { kind: 'task', id: TASK_ID } },
			semantic: expect.arrayContaining([
				expect.objectContaining({
					entity: { kind: 'task', id: TASK_ID },
					rel: 'targets_milestone'
				})
			])
		});
		// Bug 2026-12-03: setting a goal used to delete the task's plan link.
		const relationshipPlan = atomicCall?.[1]?.p_relationship_plan as {
			entityContainment: { desiredEdges: Array<{ src_kind: string; src_id: string }> };
			semantic: Array<{ rel: string; desiredEdges: Array<{ dst_id: string }> }>;
		};
		expect(
			relationshipPlan.entityContainment.desiredEdges.map((edge) => [
				edge.src_kind,
				edge.src_id
			])
		).toEqual([['plan', 'plan-existing']]);
		expect(
			relationshipPlan.semantic
				.find((mutation) => mutation.rel === 'supports_goal')
				?.desiredEdges.map((edge) => edge.dst_id)
		).toEqual([GOAL_ID]);
		expect(syncUpdatedTaskSideEffectsMock).toHaveBeenCalledWith(
			expect.objectContaining({ addedAssigneeActorIds: [ASSIGNEE_ACTOR_ID] })
		);
		expect(result).toMatchObject({
			task: {
				id: TASK_ID,
				project_id: PROJECT_ID,
				title: 'Atomic update',
				assignees: [
					expect.objectContaining({ actor_id: ASSIGNEE_ACTOR_ID, name: 'Sam Person' })
				]
			}
		});
	});
});

describe('createTask civil-date normalization', () => {
	function adminFor(timezoneRow: { timezone?: string } | null, capture: { task?: any }) {
		const rpc = vi.fn(async (name: string, args?: Record<string, unknown>) => {
			if (name === 'ensure_actor_for_user') return { data: OWNER_ACTOR_ID, error: null };
			if (name === 'get_onto_project_summaries_v1') {
				return { data: [projectSummary()], error: null };
			}
			if (
				name === 'onto_task_create_with_relationships_atomic' ||
				name === 'onto_chat_create_subproject_task'
			) {
				capture.task = args?.p_task as Record<string, unknown>;
				return {
					data: {
						task: { ...capture.task },
						added_actor_ids: [],
						idempotent_replay: false
					},
					error: null
				};
			}
			throw new Error(`unexpected rpc ${name}`);
		});

		const from = vi.fn((table: string) => {
			if (table === 'users') {
				return {
					select: () => ({
						eq: () => ({
							maybeSingle: async () => ({ data: timezoneRow, error: null })
						})
					})
				};
			}
			// Assignee enrichment read.
			return {
				select: () => ({
					eq: () => ({ eq: () => ({ order: async () => ({ data: [], error: null }) }) })
				})
			};
		});

		return { rpc, from };
	}

	function contextFor(admin: unknown) {
		return {
			admin,
			userId: USER_ID,
			scope: {
				mode: 'read_write',
				allowed_ops: ['onto.task.create'],
				project_ids: [PROJECT_ID],
				write_project_ids: [PROJECT_ID]
			}
		} as never;
	}

	it('commits in the child via the guarded RPC and displays the saved date in the user timezone', async () => {
		const capture: { task?: any } = {};
		const admin = adminFor({ timezone: 'America/New_York' }, capture);
		const parent = '81000000-0000-4000-8000-000000000001';
		const result = await createTask(
			{ ...(contextFor(admin) as object), parentChatProjectId: parent } as never,
			{
				project_id: PROJECT_ID,
				title: 'Contact Rod',
				due_at: '2026-12-02'
			}
		);
		expect(admin.rpc).toHaveBeenCalledWith(
			'onto_chat_create_subproject_task',
			expect.objectContaining({
				p_parent_project_id: parent,
				p_task: expect.objectContaining({
					project_id: PROJECT_ID,
					due_at: '2026-12-03T04:59:59.000Z'
				})
			})
		);
		expect(result.task).toMatchObject({
			project_id: PROJECT_ID,
			due_date_display: 'December 2, 2026'
		});
	});

	it('resolves a date-only due_at to the end of that civil day in the user timezone', async () => {
		const capture: { task?: any } = {};
		const admin = adminFor({ timezone: 'America/New_York' }, capture);

		await createTask(contextFor(admin), {
			project_id: PROJECT_ID,
			title: 'Ship it',
			due_at: '2026-09-18'
		});

		// Previously the gateway stored the raw "2026-09-18", which Postgres read
		// as midnight UTC — Sept 17, 8:00 PM in New York.
		expect(capture.task?.due_at).toBe('2026-09-19T03:59:59.000Z');
		expect(admin.from).toHaveBeenCalledWith('users');
	});

	it('resolves a date-only start_at to the start of that civil day', async () => {
		const capture: { task?: any } = {};
		const admin = adminFor({ timezone: 'America/New_York' }, capture);

		await createTask(contextFor(admin), {
			project_id: PROJECT_ID,
			title: 'Ship it',
			start_at: '2026-09-18'
		});

		expect(capture.task?.start_at).toBe('2026-09-18T04:00:00.000Z');
	});

	it('falls back to UTC when the user has no usable timezone', async () => {
		const capture: { task?: any } = {};
		const admin = adminFor(null, capture);

		await createTask(contextFor(admin), {
			project_id: PROJECT_ID,
			title: 'Ship it',
			due_at: '2026-09-18'
		});

		expect(capture.task?.due_at).toBe('2026-09-18T23:59:59.000Z');
	});

	it('passes a full datetime through without reading the user timezone', async () => {
		const capture: { task?: any } = {};
		const admin = adminFor({ timezone: 'America/New_York' }, capture);

		await createTask(contextFor(admin), {
			project_id: PROJECT_ID,
			title: 'Ship it',
			due_at: '2026-09-18T17:00:00.000Z'
		});

		expect(capture.task?.due_at).toBe('2026-09-18T17:00:00.000Z');
		expect(admin.from).not.toHaveBeenCalledWith('users');
	});

	it('resolves an offset-less due_at as wall-clock time in the user timezone', async () => {
		const capture: { task?: any } = {};
		const admin = adminFor({ timezone: 'America/New_York' }, capture);

		await createTask(contextFor(admin), {
			project_id: PROJECT_ID,
			title: 'Ship it',
			due_at: '2026-09-23T17:00:00'
		});

		// 5 PM in New York, not 5 PM UTC (which Postgres assumes for a naive string).
		expect(capture.task?.due_at).toBe('2026-09-23T21:00:00.000Z');
		expect(admin.from).toHaveBeenCalledWith('users');
	});

	it('rejects an unusable date', async () => {
		const capture: { task?: any } = {};
		const admin = adminFor({ timezone: 'America/New_York' }, capture);

		await expect(
			createTask(contextFor(admin), {
				project_id: PROJECT_ID,
				title: 'Ship it',
				due_at: 'next tuesday'
			})
		).rejects.toThrow(/due_at must be a valid ISO date/);
	});

	it('shares one set of lookups across a turn and skips the empty assignee read', async () => {
		// Tasker 101: each create re-resolved the actor twice, the project
		// summaries and the timezone, then read assignees it could not have.
		const capture: { task?: any } = {};
		const admin = adminFor({ timezone: 'America/New_York' }, capture);
		const memo = {};
		for (const title of ['Order cabinets', 'Electrical rough-in']) {
			await createTask({ ...(contextFor(admin) as object), memo } as never, {
				project_id: PROJECT_ID,
				title,
				due_at: '2026-09-18'
			});
		}
		const rpcNames = admin.rpc.mock.calls.map(([name]) => name);
		expect(rpcNames.filter((name) => name === 'ensure_actor_for_user')).toHaveLength(1);
		expect(rpcNames.filter((name) => name === 'get_onto_project_summaries_v1')).toHaveLength(1);
		const tables = admin.from.mock.calls.map(([table]) => table);
		expect(tables.filter((table) => table === 'users')).toHaveLength(1);
		expect(tables).not.toContain('onto_task_assignees');
	});

	it('passes calendar_sync: none through to the side-effect layer', async () => {
		const capture: { task?: any } = {};
		const admin = adminFor({ timezone: 'America/New_York' }, capture);
		syncCreatedTaskSideEffectsMock.mockClear();
		syncCreatedTaskSideEffectsMock.mockResolvedValue({ calendar_sync: 'skipped' } as never);

		const result = await createTask(contextFor(admin), {
			project_id: PROJECT_ID,
			title: 'Ship it',
			due_at: '2026-09-18',
			calendar_sync: 'none'
		});

		expect(syncCreatedTaskSideEffectsMock).toHaveBeenCalledWith(
			expect.objectContaining({ calendarSync: 'none' })
		);
		expect(result).toMatchObject({ calendar_sync: 'skipped' });
		syncCreatedTaskSideEffectsMock.mockResolvedValue(undefined as never);
	});

	it('marks a deadlocked create as rolled back so the caller can retry it', async () => {
		const capture: { task?: any } = {};
		const admin = adminFor({ timezone: 'America/New_York' }, capture);
		const base = admin.rpc.getMockImplementation()!;
		admin.rpc.mockImplementation(async (name: string, args?: Record<string, unknown>) =>
			name === 'onto_task_create_with_relationships_atomic'
				? ({ data: null, error: { code: '40P01', message: 'deadlock detected' } } as never)
				: base(name, args)
		);

		syncCreatedTaskSideEffectsMock.mockClear();

		const failure = await createTask(contextFor(admin), {
			project_id: PROJECT_ID,
			title: 'Ship it'
		}).catch((error: unknown) => error);

		expect(failure).toMatchObject({
			code: 'INTERNAL',
			message: 'deadlock detected',
			details: { write_rolled_back: true, database_code: '40P01' }
		});
		expect(syncCreatedTaskSideEffectsMock).not.toHaveBeenCalled();
	});

	it('does not mark a deterministic database failure as rolled back', async () => {
		const capture: { task?: any } = {};
		const admin = adminFor({ timezone: 'America/New_York' }, capture);
		const base = admin.rpc.getMockImplementation()!;
		admin.rpc.mockImplementation(async (name: string, args?: Record<string, unknown>) =>
			name === 'onto_task_create_with_relationships_atomic'
				? ({
						data: null,
						error: { code: '23514', message: 'new row violates check constraint' }
					} as never)
				: base(name, args)
		);

		const failure = await createTask(contextFor(admin), {
			project_id: PROJECT_ID,
			title: 'Ship it'
		}).catch((error: unknown) => error);

		expect(failure).toMatchObject({ code: 'INTERNAL' });
		expect((failure as { details?: unknown }).details).toBeUndefined();
	});

	it('rejects an unknown calendar_sync value', async () => {
		const capture: { task?: any } = {};
		const admin = adminFor({ timezone: 'America/New_York' }, capture);

		await expect(
			createTask(contextFor(admin), {
				project_id: PROJECT_ID,
				title: 'Ship it',
				calendar_sync: 'off'
			})
		).rejects.toThrow(/calendar_sync must be one of: auto, none/);
	});
});

describe('syncLegacyDescriptionMirror', () => {
	const existing = {
		props: { description: 'One-page agreement incl. deliberate exclusions.', keep: 1 }
	};

	it('rewrites a stale props.description copy when the description changes', () => {
		const updateData: Record<string, unknown> = { description: 'One-page agreement.' };
		syncLegacyDescriptionMirror(existing, updateData, undefined);
		expect(updateData.props).toEqual({ description: 'One-page agreement.', keep: 1 });
	});

	it('drops the copy when the description is cleared, so the UI cannot fall back to it', () => {
		const updateData: Record<string, unknown> = { description: null };
		syncLegacyDescriptionMirror(existing, updateData, undefined);
		expect(updateData.props).toEqual({ keep: 1 });
	});

	it('leaves props alone without a description edit, a copy, or when the caller set it', () => {
		const untouched: Record<string, unknown> = { title: 'x' };
		syncLegacyDescriptionMirror(existing, untouched, undefined);
		expect(untouched.props).toBeUndefined();

		const noCopy: Record<string, unknown> = { description: 'y' };
		syncLegacyDescriptionMirror({ props: {} }, noCopy, undefined);
		expect(noCopy.props).toBeUndefined();

		const explicit: Record<string, unknown> = {
			description: 'y',
			props: { description: 'caller copy' }
		};
		syncLegacyDescriptionMirror(existing, explicit, { description: 'caller copy' });
		expect(explicit.props).toEqual({ description: 'caller copy' });
	});
});

// Tasker 113: a connector archive left deleted_at NULL, so 34 archived tasks read as live
// work in chat context. Archive and restore now match the board (20260924190350).
describe('updateTask archive matches the board', () => {
	function archiveHarness(existingTask: Record<string, unknown>) {
		const filters: Array<[string, string, unknown]> = [];
		const updates: Record<string, unknown>[] = [];
		const rpc = vi.fn(async (name: string) => {
			if (name === 'ensure_actor_for_user') return { data: OWNER_ACTOR_ID, error: null };
			if (name === 'get_onto_project_summaries_v1') {
				return { data: [projectSummary()], error: null };
			}
			throw new Error(`unexpected rpc ${name}`);
		});
		class Query {
			private updated: Record<string, unknown> | null = null;
			constructor(private readonly table: string) {}
			select() {
				return this;
			}
			eq() {
				return this;
			}
			in() {
				return this;
			}
			is(column: string, value: unknown) {
				filters.push(['is', column, value]);
				return this;
			}
			update(data: Record<string, unknown>) {
				this.updated = data;
				updates.push(data);
				return this;
			}
			async maybeSingle() {
				if (this.table !== 'onto_tasks') throw new Error(`unexpected table ${this.table}`);
				return { data: existingTask, error: null };
			}
			async single() {
				return { data: { ...existingTask, ...this.updated }, error: null };
			}
		}
		const context = {
			admin: { rpc, from: vi.fn((table: string) => new Query(table)) },
			userId: USER_ID,
			scope: {
				mode: 'read_write',
				allowed_ops: ['onto.task.update'],
				project_ids: [PROJECT_ID],
				write_project_ids: [PROJECT_ID]
			}
		} as never;
		return { context, filters, updates };
	}

	const liveTask = {
		id: TASK_ID,
		project_id: PROJECT_ID,
		title: 'Reach out to Julian',
		description: null,
		type_key: 'task.default',
		state_key: 'todo',
		priority: null,
		start_at: null,
		due_at: null,
		completed_at: null,
		props: {},
		created_at: '2026-03-01T00:00:00.000Z',
		updated_at: '2026-03-01T00:00:00.000Z',
		archived_at: null,
		deleted_at: null
	};

	it('sets deleted_at with archived_at and only archives a live task', async () => {
		const { context, filters, updates } = archiveHarness(liveTask);
		await updateTask(context, { task_id: TASK_ID, archived: true });

		expect(filters).toEqual(
			expect.arrayContaining([
				['is', 'archived_at', null],
				['is', 'deleted_at', null]
			])
		);
		expect(updates).toHaveLength(1);
		expect(updates[0]!.archived_at).toEqual(expect.any(String));
		expect(updates[0]!.deleted_at).toBe(updates[0]!.archived_at);
		expect(updates[0]).not.toHaveProperty('state_key');
		expect(updates[0]).not.toHaveProperty('completed_at');
	});

	it('preserves the guest recipient when the owner replaces task properties', async () => {
		const { context, updates } = archiveHarness({
			...liveTask,
			props: { guest_agent_calendar_user_id: 'guest-user' }
		});
		await updateTask(context, {
			task_id: TASK_ID,
			props: { guest_agent_calendar_user_id: USER_ID, label: 'updated' }
		});
		expect(updates[0]?.props).toEqual({
			guest_agent_calendar_user_id: 'guest-user',
			label: 'updated'
		});
	});

	it('restore clears both columns', async () => {
		const archivedAt = '2026-07-02T12:00:00.000Z';
		const { context, updates } = archiveHarness({
			...liveTask,
			archived_at: archivedAt,
			deleted_at: archivedAt
		});
		await updateTask(context, { task_id: TASK_ID, archived: false });

		expect(updates[0]).toMatchObject({ archived_at: null, deleted_at: null });
	});

	it('restore never brings back a deleted task that was not archived', async () => {
		const { context, updates } = archiveHarness({
			...liveTask,
			deleted_at: '2026-09-01T00:00:00.000Z'
		});
		await expect(
			updateTask(context, { task_id: TASK_ID, archived: false })
		).rejects.toMatchObject({ code: 'NOT_FOUND' });
		expect(updates).toHaveLength(0);
	});
});

describe('createTask table_row anchor', () => {
	const TABLE_ID = '99999999-9999-4999-8999-999999999999';
	const ROW_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

	function adminFor(opts: {
		document?: { id: string; type_key: string } | null;
		row?: { id: string; row_number: number } | null;
		edgeError?: { message: string } | null;
	}) {
		const capture: {
			task?: Record<string, unknown>;
			edge?: Record<string, unknown>;
			filters: Record<string, Array<[string, unknown]>>;
		} = { filters: {} };
		const rpc = vi.fn(async (name: string, args?: Record<string, unknown>) => {
			if (name === 'ensure_actor_for_user') return { data: OWNER_ACTOR_ID, error: null };
			if (name === 'get_onto_project_summaries_v1') {
				return { data: [projectSummary()], error: null };
			}
			if (name === 'onto_task_create_with_relationships_atomic') {
				capture.task = args?.p_task as Record<string, unknown>;
				return {
					data: {
						task: { ...capture.task },
						added_actor_ids: [],
						idempotent_replay: false
					},
					error: null
				};
			}
			throw new Error(`unexpected rpc ${name}`);
		});
		const from = vi.fn((table: string) => {
			const filters: Array<[string, unknown]> = (capture.filters[table] ??= []);
			const single = async () => {
				if (table === 'onto_documents') return { data: opts.document ?? null, error: null };
				if (table === 'onto_document_rows') return { data: opts.row ?? null, error: null };
				return { data: null, error: null };
			};
			const chain = {
				select: () => chain,
				eq: (column: string, value: unknown) => {
					filters.push([column, value]);
					return chain;
				},
				is: () => chain,
				order: async () => ({ data: [], error: null }),
				maybeSingle: single,
				insert: async (row: Record<string, unknown>) => {
					capture.edge = row;
					return { error: opts.edgeError ?? null };
				}
			};
			return chain;
		});
		return { admin: { rpc, from }, capture };
	}

	function contextFor(admin: unknown) {
		return {
			admin,
			userId: USER_ID,
			scope: {
				mode: 'read_write',
				allowed_ops: ['onto.task.create'],
				project_ids: [PROJECT_ID],
				write_project_ids: [PROJECT_ID]
			}
		} as never;
	}

	it('anchors the task to the row: task props, a row edge, and the receipt', async () => {
		const { admin, capture } = adminFor({
			document: { id: TABLE_ID, type_key: 'document.table' },
			row: { id: ROW_ID, row_number: 12 }
		});
		const result = (await createTask(contextFor(admin), {
			project_id: PROJECT_ID,
			title: 'Prep for the Twenty screen',
			table_row: { table_id: TABLE_ID, row: 'r12' }
		})) as Record<string, unknown>;

		expect(capture.filters.onto_documents).toEqual(
			expect.arrayContaining([
				['id', TABLE_ID],
				['project_id', PROJECT_ID]
			])
		);
		expect(capture.filters.onto_document_rows).toEqual(
			expect.arrayContaining([
				['document_id', TABLE_ID],
				['row_number', 12]
			])
		);
		expect(capture.task?.props).toEqual({
			table_row: { document_id: TABLE_ID, row_id: ROW_ID, row_number: 12 }
		});
		expect(capture.edge).toMatchObject({
			project_id: PROJECT_ID,
			src_kind: 'task',
			src_id: capture.task?.id,
			rel: 'task_has_document',
			dst_kind: 'document',
			dst_id: TABLE_ID,
			props: { role: 'table_row', row_id: ROW_ID, row_number: 12 }
		});
		expect(result.table_row).toEqual({ table_id: TABLE_ID, row: 'r12', linked: true });
	});

	it('reports linked false when the task saved but the row edge did not', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		const { admin } = adminFor({
			document: { id: TABLE_ID, type_key: 'document.table' },
			row: { id: ROW_ID, row_number: 3 },
			edgeError: { message: 'boom' }
		});
		const result = (await createTask(contextFor(admin), {
			project_id: PROJECT_ID,
			title: 'Follow up',
			table_row: { table_id: TABLE_ID, row: 'r3' }
		})) as Record<string, unknown>;
		expect(result.table_row).toEqual({ table_id: TABLE_ID, row: 'r3', linked: false });
		warn.mockRestore();
	});

	it('fails before creating anything for a missing row or a non-table document', async () => {
		const missingRow = adminFor({
			document: { id: TABLE_ID, type_key: 'document.table' },
			row: null
		});
		await expect(
			createTask(contextFor(missingRow.admin), {
				project_id: PROJECT_ID,
				title: 'Follow up',
				table_row: { table_id: TABLE_ID, row: 'r40' }
			})
		).rejects.toThrow(/Row r40 is not in that table/);
		expect(missingRow.capture.task).toBeUndefined();

		const notTable = adminFor({ document: { id: TABLE_ID, type_key: 'document.default' } });
		await expect(
			createTask(contextFor(notTable.admin), {
				project_id: PROJECT_ID,
				title: 'Follow up',
				table_row: { table_id: TABLE_ID, row: 'r1' }
			})
		).rejects.toThrow(/not a table/);

		const badHandle = adminFor({});
		await expect(
			createTask(contextFor(badHandle.admin), {
				project_id: PROJECT_ID,
				title: 'Follow up',
				table_row: { table_id: TABLE_ID, row: 'Stripe' }
			})
		).rejects.toThrow(/row handle|handle such as/);
		expect(badHandle.capture.task).toBeUndefined();
	});
});

describe('task props concurrency', () => {
	function fixture(alwaysConflict = false, writeError = false) {
		let row: Record<string, any> = {
			id: TASK_ID,
			project_id: PROJECT_ID,
			title: 'Task',
			description: 'Original',
			type_key: 'task.default',
			state_key: 'todo',
			props: { human: 'old', description: 'Original' },
			updated_at: 'v1',
			archived_at: null,
			deleted_at: null
		};
		let writes = 0;
		const admin = {
			rpc: vi.fn(async (name: string, args: any) => {
				if (name === 'onto_task_update_with_relationships_atomic') {
					writes++;
					if (writes === 1 || alwaysConflict)
						row = {
							...row,
							props: { ...row.props, human: 'new' },
							updated_at: `v${writes + 1}`
						};
					const { _expected_updated_at, ...patch } = args.p_updates;
					if (
						_expected_updated_at !== undefined &&
						_expected_updated_at !== row.updated_at
					)
						return {
							data: null,
							error: { code: '40001', message: 'task_props_version_conflict' }
						};
					row = { ...row, ...patch };
					return { data: { task: row, added_actor_ids: [] }, error: null };
				}
				return {
					data: name === 'ensure_actor_for_user' ? OWNER_ACTOR_ID : [projectSummary()],
					error: null
				};
			}),
			from: vi.fn(() => {
				let patch: Record<string, unknown> = {};
				const filters: Array<[string, unknown]> = [];
				const query: any = {
					select: () => query,
					in: () => query,
					is: () => query,
					eq: (key: string, value: unknown) => {
						filters.push([key, value]);
						return query;
					},
					update: (value: Record<string, unknown>) => {
						patch = value;
						return query;
					},
					maybeSingle: async () => ({ data: structuredClone(row), error: null }),
					single: async () => {
						writes++;
						if (writeError)
							return {
								data: null,
								error: { message: 'Database unavailable', code: 'XX000' }
							};
						if (writes === 1 || alwaysConflict)
							row = {
								...row,
								props: { ...row.props, human: 'new' },
								updated_at: `v${writes + 1}`
							};
						if (!filters.every(([key, value]) => row[key] === value))
							return { data: null, error: { code: 'PGRST116', message: 'No row' } };
						row = { ...row, ...patch };
						return { data: row, error: null };
					}
				};
				return query;
			})
		};
		return {
			context: {
				admin,
				userId: USER_ID,
				scope: { mode: 'read_write', project_ids: [PROJECT_ID] }
			} as any,
			writes: () => writes,
			row: () => row
		};
	}
	it('reloads and re-merges props and the description mirror once after a racing UI save', async () => {
		const f = fixture();
		await updateTask(f.context, {
			task_id: TASK_ID,
			description: 'Agent edit',
			props: { agent: true }
		});
		expect(f.row().props).toEqual({ human: 'new', description: 'Agent edit', agent: true });
		expect(f.writes()).toBe(2);
	});
	it('returns conflict after the one retry without clobbering the competing edit', async () => {
		const f = fixture(true);
		await expect(
			updateTask(f.context, { task_id: TASK_ID, props: { agent: true } })
		).rejects.toMatchObject({ code: 'CONFLICT' });
		expect(f.writes()).toBe(2);
		expect(f.row().props).not.toHaveProperty('agent');
	});
	it.each([false, true])(
		'guards atomic props updates and bounds retries (persistent contention: %s)',
		async (persistent) => {
			const f = fixture(persistent);
			const run = updateTask(f.context, {
				task_id: TASK_ID,
				goal_id: null,
				props: { agent: true }
			});
			if (persistent) {
				await expect(run).rejects.toMatchObject({ code: 'CONFLICT' });
				expect(f.row().props).not.toHaveProperty('agent');
			} else {
				await run;
				expect(f.row().props).toMatchObject({ human: 'new', agent: true, goal_id: null });
			}
			expect(f.writes()).toBe(2);
		}
	);
	it('does not retry unrelated database failures', async () => {
		const f = fixture(false, true);
		await expect(
			updateTask(f.context, { task_id: TASK_ID, props: { agent: true } })
		).rejects.toMatchObject({ code: 'INTERNAL' });
		expect(f.writes()).toBe(1);
	});
});
