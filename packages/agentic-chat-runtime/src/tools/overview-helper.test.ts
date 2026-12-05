// packages/agentic-chat-runtime/src/tools/overview-helper.test.ts
import { describe, expect, it } from 'vitest';
import {
	buildProjectOverviewPayload,
	buildWorkspaceOverviewPayload,
	resolveProjectMatch
} from './overview-helper';

describe('overview-helper', () => {
	it('builds a workspace overview across multiple projects', () => {
		const now = new Date('2026-03-30T12:00:00.000Z');
		const payload = buildWorkspaceOverviewPayload({
			now,
			maybeMore: true,
			projects: [
				{
					id: 'proj-1',
					name: '9takes',
					state_key: 'active',
					description: 'Main project',
					next_step_short: 'Ship the next cut',
					updated_at: '2026-03-30T10:00:00.000Z',
					task_count: 4,
					document_count: 3,
					plan_count: 2,
					goal_count: 1
				},
				{
					id: 'proj-2',
					name: 'Shared Alpha',
					state_key: 'active',
					description: 'Shared project',
					next_step_short: null,
					updated_at: '2026-03-29T10:00:00.000Z',
					task_count: 1,
					document_count: 0,
					plan_count: 0,
					goal_count: 1
				}
			],
			tasks: [
				{
					id: 'task-1',
					project_id: 'proj-1',
					title: 'Blocked task',
					state_key: 'blocked',
					priority: 5,
					due_at: '2026-03-29T12:00:00.000Z',
					completed_at: null,
					updated_at: '2026-03-30T09:00:00.000Z'
				},
				{
					id: 'task-2',
					project_id: 'proj-1',
					title: 'Due soon task',
					state_key: 'in_progress',
					priority: 3,
					due_at: '2026-04-02T12:00:00.000Z',
					completed_at: null,
					updated_at: '2026-03-30T08:00:00.000Z'
				},
				{
					id: 'task-3',
					project_id: 'proj-2',
					title: 'Shared task',
					state_key: 'todo',
					priority: 1,
					due_at: null,
					completed_at: null,
					updated_at: '2026-03-29T09:00:00.000Z'
				}
			],
			milestones: [
				{
					id: 'milestone-1',
					project_id: 'proj-1',
					title: 'Launch',
					state_key: 'pending',
					due_at: '2026-04-05T12:00:00.000Z',
					completed_at: null,
					updated_at: '2026-03-30T07:00:00.000Z'
				}
			],
			plans: [
				{
					id: 'plan-1',
					project_id: 'proj-1',
					name: 'Cutover plan',
					state_key: 'active',
					updated_at: '2026-03-30T06:00:00.000Z'
				}
			],
			risks: [
				{
					id: 'risk-1',
					project_id: 'proj-1',
					title: 'Launch risk',
					state_key: 'open',
					impact: 'high',
					updated_at: '2026-03-30T05:00:00.000Z'
				}
			],
			events: [
				{
					id: 'event-1',
					project_id: 'proj-1',
					title: 'Launch review',
					start_at: '2026-04-01T12:00:00.000Z',
					end_at: '2026-04-01T13:00:00.000Z',
					updated_at: '2026-03-30T04:00:00.000Z'
				}
			],
			projectLogs: [
				{
					project_id: 'proj-1',
					entity_type: 'task',
					entity_id: 'task-4',
					action: 'deleted',
					created_at: '2026-03-30T11:45:00.000Z',
					changed_by: 'agent',
					changed_by_actor_id: 'actor-1',
					change_source: 'agent_call',
					before_data: { title: 'Deleted task' },
					after_data: null
				},
				{
					project_id: 'proj-1',
					entity_type: 'task',
					entity_id: 'task-1',
					action: 'updated',
					created_at: '2026-03-30T11:30:00.000Z',
					after_data: { title: 'Blocked task' }
				}
			],
			members: [
				{
					id: 'member-1',
					project_id: 'proj-1',
					actor_id: 'actor-1',
					role_key: 'owner',
					access: 'admin',
					role_name: 'Project Owner',
					role_description: 'Owns project direction.',
					created_at: '2026-03-01T00:00:00.000Z',
					actor: {
						id: 'actor-1',
						name: 'Dana Owner',
						email: 'dana@example.com'
					}
				}
			]
		});

		expect(payload.scope).toBe('workspace');
		expect(payload.projects_returned).toBe(2);
		expect(payload.maybe_more).toBe(true);
		expect(payload.totals.projects).toBe(2);
		expect(payload.totals.active_tasks).toBe(3);
		expect(payload.totals.blocked_tasks).toBe(1);
		expect(payload.totals.overdue_tasks).toBe(1);
		expect(payload.totals.due_soon_tasks).toBe(1);
		expect(payload.totals.open_milestones).toBe(1);
		expect(payload.totals.open_plans).toBe(1);
		expect(payload.totals.open_risks).toBe(1);
		expect(payload.totals.upcoming_events).toBe(1);
		expect(payload.entity_totals).toMatchObject({
			projects: 2,
			tasks: 5,
			documents: 3,
			plans: 2,
			goals: 2,
			collaborators: 1
		});
		expect(payload.projects[0]?.name).toBe('9takes');
		expect(payload.projects[0]?.entity_counts).toMatchObject({
			tasks: 4,
			documents: 3,
			plans: 2,
			goals: 1,
			collaborators: 1
		});
		expect(payload.projects[0]?.recent_activity[0]).toMatchObject({
			action: 'deleted',
			title: 'Deleted task',
			change_source: 'agent_call'
		});
	});

	// AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F113: the overview is bounded where
	// it is built, so eight projects fit the model budget without dropping any.
	it('bounds project prose and per-project activity at the source', () => {
		const now = new Date('2026-03-30T12:00:00.000Z');
		const longDescription = 'A very long project description. '.repeat(20);
		const logs = Array.from({ length: 4 }, (_, index) => ({
			project_id: 'proj-1',
			entity_type: 'task',
			entity_id: `task-${index}`,
			action: 'updated',
			created_at: `2026-03-30T1${index}:00:00.000Z`,
			after_data: { title: `Task ${index}`, description: 'x'.repeat(600) },
			before_data: { title: `Task ${index}`, description: 'y'.repeat(600) }
		}));
		const project = {
			id: 'proj-1',
			name: '9takes',
			state_key: 'active',
			description: longDescription,
			next_step_short: longDescription,
			updated_at: '2026-03-30T10:00:00.000Z'
		};

		const workspace = buildWorkspaceOverviewPayload({
			now,
			maybeMore: false,
			projects: [project],
			tasks: [],
			milestones: [],
			risks: [],
			events: [],
			projectLogs: logs
		});
		expect(workspace.projects[0]?.description?.length).toBeLessThanOrEqual(200);
		expect(workspace.projects[0]?.description?.endsWith('...')).toBe(true);
		expect(workspace.projects[0]?.next_step_short?.length).toBeLessThanOrEqual(200);
		expect(workspace.projects[0]?.recent_activity).toHaveLength(2);
		expect(workspace.projects[0]?.recent_activity[0]?.created_at).toBe(
			'2026-03-30T13:00:00.000Z'
		);
		for (const activity of workspace.projects[0]?.recent_activity ?? []) {
			expect(activity.description.length).toBeLessThanOrEqual(200);
		}

		const single = buildProjectOverviewPayload({
			now,
			project,
			tasks: [],
			milestones: [],
			risks: [],
			events: [],
			projectLogs: logs
		});
		expect(single.project?.description?.length).toBeLessThanOrEqual(200);
		expect(single.recent_activity).toHaveLength(4);
	});

	it('resolves exact project matches and returns ambiguity when multiple names fit', () => {
		const exact = resolveProjectMatch(
			[
				{ id: 'proj-1', name: '9takes', state_key: 'active', updated_at: null },
				{ id: 'proj-2', name: 'Alpha', state_key: 'active', updated_at: null }
			],
			'9takes'
		);
		expect(exact).toMatchObject({
			status: 'resolved',
			project: { id: 'proj-1', name: '9takes' }
		});

		const ambiguous = resolveProjectMatch(
			[
				{ id: 'proj-1', name: 'Alpha', state_key: 'active', updated_at: null },
				{ id: 'proj-2', name: 'Alpha', state_key: 'active', updated_at: null }
			],
			'Alpha'
		);
		expect(ambiguous.status).toBe('ambiguous');
		if (ambiguous.status === 'ambiguous') {
			expect(ambiguous.candidates).toHaveLength(2);
		}
	});

	it('builds a project overview that prioritizes blocked and overdue work', () => {
		const now = new Date('2026-03-30T12:00:00.000Z');
		const payload = buildProjectOverviewPayload({
			now,
			query: '9takes',
			project: {
				id: 'proj-1',
				name: '9takes',
				state_key: 'active',
				description: 'Main project',
				start_at: null,
				end_at: null,
				next_step_short: 'Ship the next cut',
				updated_at: '2026-03-30T10:00:00.000Z',
				task_count: 3,
				document_count: 2,
				plan_count: 1,
				goal_count: 1
			},
			tasks: [
				{
					id: 'task-1',
					project_id: 'proj-1',
					title: 'Blocked task',
					state_key: 'blocked',
					priority: 1,
					due_at: '2026-03-29T12:00:00.000Z',
					completed_at: null,
					updated_at: '2026-03-30T09:00:00.000Z'
				},
				{
					id: 'task-2',
					project_id: 'proj-1',
					title: 'Due soon task',
					state_key: 'in_progress',
					priority: 2,
					due_at: '2026-04-01T12:00:00.000Z',
					completed_at: null,
					updated_at: '2026-03-30T08:00:00.000Z'
				},
				{
					id: 'task-3',
					project_id: 'proj-1',
					title: 'Completed task',
					state_key: 'done',
					priority: 3,
					due_at: '2026-03-28T12:00:00.000Z',
					completed_at: '2026-03-28T12:30:00.000Z',
					updated_at: '2026-03-28T12:30:00.000Z'
				}
			],
			milestones: [
				{
					id: 'milestone-1',
					project_id: 'proj-1',
					title: 'Launch',
					state_key: 'pending',
					due_at: '2026-04-05T12:00:00.000Z',
					completed_at: null,
					updated_at: '2026-03-30T07:00:00.000Z'
				}
			],
			plans: [
				{
					id: 'plan-1',
					project_id: 'proj-1',
					name: 'Cutover plan',
					state_key: 'active',
					updated_at: '2026-03-30T06:00:00.000Z'
				}
			],
			risks: [
				{
					id: 'risk-1',
					project_id: 'proj-1',
					title: 'Launch risk',
					state_key: 'open',
					impact: 'critical',
					updated_at: '2026-03-30T05:00:00.000Z'
				}
			],
			events: [
				{
					id: 'event-1',
					project_id: 'proj-1',
					title: 'Launch review',
					start_at: '2026-04-01T12:00:00.000Z',
					end_at: '2026-04-01T13:00:00.000Z',
					updated_at: '2026-03-30T04:00:00.000Z'
				}
			],
			projectLogs: [
				{
					project_id: 'proj-1',
					entity_type: 'task',
					entity_id: 'task-4',
					action: 'deleted',
					created_at: '2026-03-30T11:45:00.000Z',
					changed_by: 'agent',
					changed_by_actor_id: 'actor-1',
					change_source: 'agent_call',
					before_data: { title: 'Deleted task' },
					after_data: null
				},
				{
					project_id: 'proj-1',
					entity_type: 'task',
					entity_id: 'task-1',
					action: 'updated',
					created_at: '2026-03-30T11:30:00.000Z',
					after_data: { title: 'Blocked task' }
				}
			],
			members: [
				{
					id: 'member-1',
					project_id: 'proj-1',
					actor_id: 'actor-1',
					role_key: 'owner',
					access: 'admin',
					role_name: 'Project Owner',
					role_description: 'Owns project direction.',
					created_at: '2026-03-01T00:00:00.000Z',
					actor: {
						id: 'actor-1',
						name: 'Dana Owner',
						email: 'dana@example.com'
					}
				}
			],
			currentActorId: 'actor-1'
		});

		expect(payload.scope).toBe('project');
		expect(payload.match).toMatchObject({
			status: 'resolved',
			project_id: 'proj-1',
			query: '9takes'
		});
		expect(payload.counts).toMatchObject({
			active_tasks: 2,
			blocked_tasks: 1,
			overdue_tasks: 1,
			due_soon_tasks: 1,
			open_milestones: 1,
			open_plans: 1,
			open_risks: 1,
			upcoming_events: 1,
			collaborators: 1
		});
		expect(payload.entity_counts).toMatchObject({
			tasks: 3,
			documents: 2,
			plans: 1,
			goals: 1,
			collaborators: 1
		});
		expect(payload.collaborators?.members[0]).toMatchObject({
			actor_id: 'actor-1',
			display_name: 'Dana Owner',
			email: 'dana@example.com',
			role_key: 'owner',
			is_current_user: true
		});
		expect(payload.recent_activity?.[0]).toMatchObject({
			entity_type: 'task',
			entity_id: 'task-4',
			action: 'deleted',
			title: 'Deleted task',
			changed_by: 'agent',
			changed_by_actor_id: 'actor-1',
			change_source: 'agent_call',
			created_at: '2026-03-30T11:45:00.000Z'
		});
		expect(payload.tasks?.[0]?.id).toBe('task-1');
		expect(payload.tasks?.map((task) => task.id)).not.toContain('task-3');
		expect(payload.risks?.[0]?.impact).toBe('critical');
		expect(payload.upcoming_events?.[0]?.id).toBe('event-1');
	});
});

describe('who made a recent change', () => {
	const project = {
		id: 'proj-1',
		name: 'Launch Alpha',
		state_key: 'active',
		updated_at: '2026-12-04T00:00:00.000Z'
	};
	const members = [
		{
			id: 'm-1',
			project_id: 'proj-1',
			actor_id: 'actor-dj',
			role_key: 'owner',
			access: 'admin',
			actor: { id: 'actor-dj', user_id: 'user-dj', name: 'DJ' }
		},
		{
			id: 'm-2',
			project_id: 'proj-1',
			actor_id: 'actor-jane',
			role_key: 'editor',
			access: 'write',
			actor: { id: 'actor-jane', user_id: 'user-jane', name: 'Jane' }
		}
	];
	const log = (extra: Record<string, unknown>, minute: number) => ({
		project_id: 'proj-1',
		entity_type: 'task',
		entity_id: `task-${minute}`,
		action: 'updated',
		created_at: `2026-12-04T10:${String(minute).padStart(2, '0')}:00.000Z`,
		changed_by: 'user-jane',
		change_source: 'agent_call',
		after_data: { title: `Task ${minute}` },
		...extra
	});

	it('gives the chat a name and what the change came through, not just ids', () => {
		const payload = buildProjectOverviewPayload({
			now: new Date('2026-12-04T12:00:00.000Z'),
			project,
			tasks: [],
			milestones: [],
			risks: [],
			events: [],
			members,
			currentActorId: 'actor-dj',
			projectLogs: [
				log({ change_channel: 'chat', chat_session_id: 'chat-1' }, 50),
				log({ change_channel: 'agent_run', agent_run_id: 'run-1' }, 30),
				log({ change_channel: 'buildos', changed_by: 'user-dj' }, 20),
				log({ change_source: 'api', changed_by: 'user-dj' }, 10),
				// Someone who is no longer a member: no name to say, the id still tells.
				log({ change_source: 'api', changed_by: 'user-gone' }, 5)
			]
		} as never);
		const activity = (payload.recent_activity ?? []).map((entry) => [
			entry.changed_by_label,
			entry.changed_through,
			entry.changed_by_is_current_user
		]);
		expect(activity).toEqual([
			['Jane via BuildOS chat', 'chat', false],
			["Jane's background run", 'agent_run', false],
			['BuildOS', 'buildos', true],
			['DJ', 'person', true],
			[null, 'person', undefined]
		]);
		// The chat session a teammate used never reaches the tool result.
		expect(JSON.stringify(payload.recent_activity)).not.toContain('chat-1');
	});
});
