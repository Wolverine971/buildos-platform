// apps/web/src/routes/api/onto/tasks/[id]/task-patch-assignment-mentions.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const syncTaskAssigneesMock = vi.fn();
const notifyTaskAssignmentAddedMock = vi.fn();
const resolveEntityMentionUserIdsMock = vi.fn();
const notifyEntityMentionsAddedMock = vi.fn();
const prepareRelationshipMutationPlanMock = vi.fn();
let capturedAtomicArgs: Record<string, unknown> | null = null;

vi.mock('$lib/services/async-activity-logger', () => ({
	logUpdateAsync: vi.fn(),
	logDeleteAsync: vi.fn(),
	getChangeSourceFromRequest: vi.fn(() => 'ui'),
	getChatSessionIdFromRequest: vi.fn(() => null)
}));

vi.mock('$lib/services/ontology/task-event-sync.service', () => ({
	TaskEventSyncService: vi.fn().mockImplementation(function () {
		return {
			syncTaskEvents: vi.fn()
		};
	})
}));

vi.mock('$lib/services/ontology/onto-event-sync.service', () => ({
	OntoEventSyncService: vi.fn().mockImplementation(function () {
		return {
			deleteEvent: vi.fn()
		};
	})
}));

vi.mock('$lib/services/ontology/auto-organizer.service', () => ({
	AutoOrganizeError: class AutoOrganizeError extends Error {
		status = 400;
	},
	ENTITY_TABLES: {
		project: 'onto_projects',
		plan: 'onto_plans',
		goal: 'onto_goals',
		milestone: 'onto_milestones',
		task: 'onto_tasks',
		document: 'onto_documents'
	},
	assertEntityRefsInProject: vi.fn(),
	prepareRelationshipMutationPlan: prepareRelationshipMutationPlanMock,
	relationshipMutationErrorFromDatabase: vi.fn(() => null),
	toParentRefs: vi.fn(() => [])
}));

vi.mock('../../shared/error-logging', () => ({
	logOntologyApiError: vi.fn()
}));

vi.mock('$lib/server/task-assignment.service', () => ({
	TaskAssignmentValidationError: class TaskAssignmentValidationError extends Error {
		status: number;
		constructor(message: string, status = 400) {
			super(message);
			this.status = status;
		}
	},
	parseAssigneeActorIds: vi.fn(() => ({
		hasInput: true,
		assigneeActorIds: ['actor-assignee']
	})),
	validateAssigneesAreProjectEligible: vi.fn(async () => {}),
	syncTaskAssignees: syncTaskAssigneesMock,
	notifyTaskAssignmentAdded: notifyTaskAssignmentAddedMock,
	fetchTaskAssigneesMap: vi.fn(async () => new Map()),
	attachAssigneesToTask: vi.fn((task: Record<string, unknown>) => ({
		...task,
		assignees: []
	}))
}));

vi.mock('$lib/server/entity-mention-notification.service', () => ({
	resolveEntityMentionUserIds: resolveEntityMentionUserIdsMock,
	notifyEntityMentionsAdded: notifyEntityMentionsAddedMock
}));

class QueryBuilderMock {
	private action: 'select' | 'update' | null = null;
	private updatePayload: Record<string, unknown> | null = null;

	constructor(private readonly table: string) {}

	select() {
		if (!this.action) this.action = 'select';
		return this;
	}

	update(payload: Record<string, unknown>) {
		this.action = 'update';
		this.updatePayload = payload;
		return this;
	}

	eq() {
		return this;
	}

	is() {
		return this;
	}

	async single() {
		if (this.table === 'onto_tasks' && this.action === 'select') {
			return {
				data: {
					id: 'task-1',
					project_id: 'project-1',
					title: 'Old title',
					description: 'Old description',
					type_key: 'task.default',
					state_key: 'todo',
					props: {},
					project: {
						id: 'project-1',
						created_by: 'actor-owner',
						name: 'Project One'
					}
				},
				error: null
			};
		}

		if (this.table === 'onto_tasks' && this.action === 'update') {
			return {
				data: {
					id: 'task-1',
					project_id: 'project-1',
					title: this.updatePayload?.title ?? 'Old title',
					description: this.updatePayload?.description ?? 'Old description',
					type_key: 'task.default',
					state_key: this.updatePayload?.state_key ?? 'todo',
					props: {}
				},
				error: null
			};
		}

		return { data: null, error: null };
	}
}

function createSupabaseMock() {
	return {
		rpc: vi.fn(async (fn: string, args?: Record<string, unknown>) => {
			if (fn === 'ensure_actor_for_user') {
				return { data: 'actor-current', error: null };
			}
			if (fn === 'current_actor_has_project_member_access') {
				return { data: true, error: null };
			}
			if (fn === 'onto_task_update_with_relationships_atomic') {
				capturedAtomicArgs = args ?? null;
				return {
					data: {
						task: {
							id: 'task-1',
							project_id: 'project-1',
							title: 'Old title',
							description:
								(args?.p_updates as Record<string, unknown> | undefined)
									?.description ?? 'Old description',
							type_key: 'task.default',
							state_key: 'todo',
							props: {}
						},
						added_actor_ids: ['actor-assignee']
					},
					error: null
				};
			}
			return { data: null, error: null };
		}),
		from: (table: string) => new QueryBuilderMock(table)
	};
}

describe('PATCH /api/onto/tasks/[id] assignment + mention coalescing', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		capturedAtomicArgs = null;
		prepareRelationshipMutationPlanMock.mockImplementation(async ({ entity }) => ({
			references: [],
			entityContainment: {
				type: 'containment',
				child: entity,
				expectedEdges: null,
				desiredEdges: []
			},
			semantic: [],
			projectEdges: [],
			childContainment: []
		}));
		syncTaskAssigneesMock.mockResolvedValue({ addedActorIds: ['actor-assignee'] });
		notifyTaskAssignmentAddedMock.mockResolvedValue({ recipientUserIds: ['user-assignee'] });
		resolveEntityMentionUserIdsMock.mockResolvedValue(['user-assignee', 'user-mentioned']);
		notifyEntityMentionsAddedMock.mockResolvedValue({ notifiedUserIds: ['user-mentioned'] });
	});

	it('coalesces mention notifications when the same user is newly assigned', async () => {
		const { PATCH } = await import('./+server');
		const response = await PATCH({
			params: { id: 'task-1' },
			request: new Request('http://localhost/api/onto/tasks/task-1', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					description: 'Updated [[user:user-assignee|Sam]] [[user:user-mentioned|Jo]]'
				})
			}),
			locals: {
				supabase: createSupabaseMock() as any,
				safeGetSession: async () => ({
					user: { id: 'user-actor', name: 'DJ', email: 'dj@example.com' }
				})
			}
		} as any);

		expect(response.status).toBe(200);
		expect(syncTaskAssigneesMock).not.toHaveBeenCalled();
		expect(notifyTaskAssignmentAddedMock).toHaveBeenCalledWith(
			expect.objectContaining({
				addedAssigneeActorIds: ['actor-assignee'],
				coalescedMentionUserIds: ['user-assignee', 'user-mentioned']
			})
		);
		expect(notifyEntityMentionsAddedMock).toHaveBeenCalledWith(
			expect.objectContaining({
				mentionedUserIds: ['user-assignee', 'user-mentioned'],
				skipUserIds: ['user-assignee']
			})
		);
		expect(capturedAtomicArgs?.p_relationship_plan).toBeNull();
	});

	it('passes goal replacement through the task transaction', async () => {
		const { PATCH } = await import('./+server');
		const response = await PATCH({
			params: { id: 'task-1' },
			request: new Request('http://localhost/api/onto/tasks/task-1', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ goal_id: 'goal-1' })
			}),
			locals: {
				supabase: createSupabaseMock() as any,
				safeGetSession: async () => ({
					user: { id: 'user-actor', name: 'DJ', email: 'dj@example.com' }
				})
			}
		} as any);

		expect(response.status).toBe(200);
		expect(prepareRelationshipMutationPlanMock).toHaveBeenCalledWith(
			expect.objectContaining({
				entity: { kind: 'task', id: 'task-1' },
				connections: [{ kind: 'goal', id: 'goal-1' }],
				referencesValidated: true,
				options: {
					mode: 'replace',
					explicitKinds: ['goal'],
					skipContainment: false,
					onlyReplaceKinds: ['goal']
				}
			})
		);
		expect(capturedAtomicArgs?.p_relationship_plan).toMatchObject({
			entityContainment: { child: { kind: 'task', id: 'task-1' } }
		});
	});

	it('passes a semantic-only milestone replacement without touching containment', async () => {
		prepareRelationshipMutationPlanMock.mockResolvedValueOnce({
			references: [{ kind: 'milestone', id: 'milestone-1' }],
			entityContainment: null,
			semantic: [
				{
					type: 'semantic',
					entity: { kind: 'task', id: 'task-1' },
					rel: 'targets_milestone',
					direction: 'outgoing',
					mode: 'replace',
					desiredEdges: []
				}
			],
			projectEdges: [],
			childContainment: []
		});
		const { PATCH } = await import('./+server');
		const response = await PATCH({
			params: { id: 'task-1' },
			request: new Request('http://localhost/api/onto/tasks/task-1', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ supporting_milestone_id: 'milestone-1' })
			}),
			locals: {
				supabase: createSupabaseMock() as any,
				safeGetSession: async () => ({
					user: { id: 'user-actor', name: 'DJ', email: 'dj@example.com' }
				})
			}
		} as any);

		expect(response.status).toBe(200);
		expect(prepareRelationshipMutationPlanMock).toHaveBeenCalledWith(
			expect.objectContaining({
				entity: { kind: 'task', id: 'task-1' },
				connections: [{ kind: 'milestone', id: 'milestone-1', rel: 'targets_milestone' }],
				options: {
					mode: 'replace',
					explicitKinds: ['milestone'],
					skipContainment: true,
					onlyReplaceKinds: ['milestone']
				}
			})
		);
		expect(capturedAtomicArgs?.p_relationship_plan).toMatchObject({
			entityContainment: null,
			semantic: [expect.objectContaining({ rel: 'targets_milestone' })]
		});
	});
});
