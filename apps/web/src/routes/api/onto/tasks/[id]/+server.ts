// apps/web/src/routes/api/onto/tasks/[id]/+server.ts
/**
 * Task CRUD API Endpoints (GET, PATCH, DELETE)
 *
 * Handles read, update, and delete operations for tasks in the ontology system.
 *
 * Documentation:
 * - Ontology System: /apps/web/docs/features/ontology/README.md
 * - Data Models: /apps/web/docs/features/ontology/DATA_MODELS.md
 * - Implementation: /apps/web/docs/features/ontology/IMPLEMENTATION_SUMMARY.md
 * - API Patterns: /apps/web/docs/technical/api/PATTERNS.md
 *
 * GET /api/onto/tasks/[id]:
 * - Returns task with FSM information
 * - Includes project ownership verification
 *
 * PATCH /api/onto/tasks/[id]:
 * - Updates task properties
 * - Validates state transitions against FSM
 * - Maintains props object integrity
 *
 * DELETE /api/onto/tasks/[id]:
 * - Soft-deletes a live task; it is erased 30 days later
 * - `{ archive: true }` archives it instead (also sets archived_at): kept until
 *   the user restores or deletes it
 * - On an archived task, deletes it (clears archived_at, restarts the 30 days)
 * - Verifies ownership before deletion
 *
 * Related Files:
 * - UI Component: /apps/web/src/lib/components/ontology/TaskEditModal.svelte
 * - Create Endpoint: /apps/web/src/routes/api/onto/tasks/create/+server.ts
 * - Database: onto_tasks, onto_edges tables
 *
 * Security:
 * - Uses locals.supabase for RLS enforcement
 * - Actor-based authorization
 * - Project ownership verification
 */
import {
	removeTaskCalendarEvents,
	type CalendarChoice,
	type CalendarOutcome
} from '$lib/server/ontology/task-calendar-removal';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import type { RequestHandler } from './$types';
import type { Database, Json } from '@buildos/shared-types';
import { ApiResponse } from '$lib/utils/api-response';
import { jsonObjectSchema, parseJsonRequest } from '$lib/utils/request-validation';
import { TASK_STATES } from '$lib/types/onto';
import {
	logUpdateAsync,
	logDeleteAsync,
	logArchiveAsync,
	getChangeSourceFromRequest,
	getChatSessionIdFromRequest
} from '$lib/services/async-activity-logger';
import { normalizeTaskStateInput } from '../../shared/task-state';
import { captureServerEvent } from '$lib/server/posthog';
import { TaskEventSyncService } from '$lib/services/ontology/task-event-sync.service';
import {
	AutoOrganizeError,
	ENTITY_TABLES,
	assertEntityRefsInProject,
	relationshipMutationErrorFromDatabase,
	toParentRefs
} from '$lib/services/ontology/auto-organizer.service';
import type { ConnectionRef } from '$lib/services/ontology/relationship-resolver';
import type { EntityKind } from '$lib/services/ontology/edge-direction';
import { prepareTaskUpdateRelationshipPlan } from '../task-relationship-helpers';
import { logOntologyApiError } from '../../shared/error-logging';
import {
	type TaskCalendarSyncReceipt,
	needsCivilTimezone,
	normalizeCalendarSyncInput,
	normalizeDateTimeInput,
	plainDateInput,
	normalizePriorityInput,
	normalizeTypeKeyInput,
	resolveUserCivilTimezone,
	toTaskCalendarSyncReceipt
} from '../../shared/input-normalization';
import {
	TaskAssignmentValidationError,
	attachAssigneesToTask,
	fetchTaskAssigneesMap,
	notifyTaskAssignmentAdded,
	parseAssigneeActorIds,
	validateAssigneesAreProjectEligible
} from '$lib/server/task-assignment.service';
import {
	notifyEntityMentionsAdded,
	resolveEntityMentionUserIds
} from '$lib/server/entity-mention-notification.service';
import {
	queueProjectLoopReviewSignalAsync,
	queueProjectLoopBurstAsync,
	readProjectLoopReviewContext,
	shouldDebounceProjectLoopBurstForTaskUpdate,
	shouldSuppressProjectLoopBurstForTaskUpdate,
	shouldSkipProjectLoopBurst
} from '$lib/server/project-loop-burst.service';
import {
	AgenticChatDetailReadQueryError,
	AgenticChatToolAccessDeniedError,
	loadOntoTaskDetail
} from '@buildos/agentic-chat-runtime/tools';
import { createWebAgenticChatSharedReadContext } from '$lib/services/agentic-chat/tools/core/executors/web-access-adapter';

const ALLOWED_PARENT_KINDS = new Set(Object.keys(ENTITY_TABLES));
type TaskRow = Database['public']['Tables']['onto_tasks']['Row'];

// GET /api/onto/tasks/[id] - Get a single task
export const GET: RequestHandler = async ({ params, request, locals }) => {
	const session = await locals.safeGetSession();
	if (!session?.user) {
		return ApiResponse.unauthorized('Authentication required');
	}

	const supabase = locals.supabase;
	const _chatSessionId = getChatSessionIdFromRequest(request);
	let projectId: string | undefined;

	try {
		const { data: actorId, error: actorError } = await supabase.rpc('ensure_actor_for_user', {
			p_user_id: session.user.id
		});

		if (actorError || !actorId) {
			console.error('[Task GET] Failed to resolve actor:', actorError);
			await logOntologyApiError({
				supabase,
				error: actorError || new Error('Failed to resolve user actor'),
				endpoint: `/api/onto/tasks/${params.id}`,
				method: 'GET',
				userId: session.user.id,
				projectId,
				entityType: 'task',
				entityId: params.id,
				operation: 'task_actor_resolve'
			});
			return ApiResponse.internalError(
				actorError || new Error('Failed to get user actor'),
				'Failed to get user actor'
			);
		}

		const details = await loadOntoTaskDetail(
			createWebAgenticChatSharedReadContext({
				supabase: supabase as never,
				userId: session.user.id,
				timezone: null,
				getActorId: async () => actorId
			}),
			params.id,
			{
				onAssigneeError: (error) =>
					console.warn('[Task GET] Failed to enrich assignees in response:', error)
			}
		);

		if (!details) {
			return ApiResponse.notFound('Task');
		}

		return ApiResponse.success(details);
	} catch (error) {
		if (error instanceof AgenticChatToolAccessDeniedError) {
			return ApiResponse.forbidden('Access denied');
		}
		if (error instanceof AgenticChatDetailReadQueryError && error.table === 'onto_tasks') {
			console.error('[Task GET] Failed to fetch task:', error.cause);
			await logOntologyApiError({
				supabase,
				error: error.cause,
				endpoint: `/api/onto/tasks/${params.id}`,
				method: 'GET',
				userId: session.user.id,
				projectId: error.projectId ?? projectId,
				entityType: 'task',
				entityId: params.id,
				operation: 'task_fetch',
				tableName: 'onto_tasks'
			});
			return ApiResponse.databaseError(error.cause as never);
		}
		console.error('Error fetching task:', error);
		await logOntologyApiError({
			supabase: locals.supabase,
			error,
			endpoint: `/api/onto/tasks/${params.id}`,
			method: 'GET',
			userId: (await locals.safeGetSession()).user?.id,
			projectId,
			entityType: 'task',
			entityId: params.id,
			operation: 'task_get'
		});
		return ApiResponse.internalError(error, 'Internal server error');
	}
};

// PATCH /api/onto/tasks/[id] - Update a task
export const PATCH: RequestHandler = async ({ params, request, locals }) => {
	const session = await locals.safeGetSession();
	if (!session?.user) {
		return ApiResponse.unauthorized('Authentication required');
	}

	const supabase = locals.supabase;
	const chatSessionId = getChatSessionIdFromRequest(request);

	try {
		const parsed = await parseJsonRequest(request, jsonObjectSchema);
		if (!parsed.ok) return parsed.response;
		const body = parsed.data;
		const projectLoopReviewContext = readProjectLoopReviewContext(body);
		const {
			title,
			description,
			priority,
			state_key,
			type_key,
			props,
			plan_id,
			goal_id,
			supporting_milestone_id,
			start_at,
			due_at,
			parent,
			parents,
			connections
		} = body as {
			title?: string;
			description?: string | null;
			priority?: number | null;
			state_key?: string | null;
			type_key?: string | null;
			props?: Record<string, unknown> | null;
			plan_id?: string | null;
			goal_id?: string | null;
			supporting_milestone_id?: string | null;
			start_at?: string | null;
			due_at?: string | null;
			parent?: NonNullable<Parameters<typeof toParentRefs>[0]>['parent'];
			parents?: NonNullable<Parameters<typeof toParentRefs>[0]>['parents'];
			connections?: ConnectionRef[];
		};
		const { hasInput: hasAssigneeInput, assigneeActorIds } = parseAssigneeActorIds(body);

		// Get user's actor ID
		const { data: actorId, error: actorError } = await supabase.rpc('ensure_actor_for_user', {
			p_user_id: session.user.id
		});

		if (actorError || !actorId) {
			console.error('[Task PATCH] Failed to resolve actor:', actorError);
			await logOntologyApiError({
				supabase,
				error: actorError || new Error('Failed to resolve user actor'),
				endpoint: `/api/onto/tasks/${params.id}`,
				method: 'PATCH',
				userId: session.user.id,
				entityType: 'task',
				entityId: params.id,
				operation: 'task_actor_resolve'
			});
			return ApiResponse.internalError(
				actorError || new Error('Failed to get user actor'),
				'Failed to get user actor'
			);
		}

		const hasGoalInput = Object.prototype.hasOwnProperty.call(body, 'goal_id');
		const hasPlanInput = Object.prototype.hasOwnProperty.call(body, 'plan_id');
		const hasMilestoneInput = Object.prototype.hasOwnProperty.call(
			body,
			'supporting_milestone_id'
		);
		const hasParentField = Object.prototype.hasOwnProperty.call(body, 'parent');
		const hasParentsField = Object.prototype.hasOwnProperty.call(body, 'parents');
		const explicitParents = toParentRefs({ parent, parents });

		let validatedGoalId: string | null | undefined = undefined;
		let validatedMilestoneId: string | null | undefined = undefined;
		let normalizedPlanId: string | null | undefined = undefined;

		// Get task with project to verify ownership
		const { data: existingTask, error: fetchError } = await supabase
			.from('onto_tasks')
			.select(
				`
				*,
				project:onto_projects!inner(
					id,
					created_by,
					name
				)
			`
			)
			.eq('id', params.id)
			.is('deleted_at', null)
			.single();

		if (fetchError || !existingTask) {
			return ApiResponse.notFound('Task');
		}

		const { data: hasAccess, error: accessError } = await supabase.rpc(
			'current_actor_has_project_member_access',
			{
				p_project_id: existingTask.project.id,
				p_required_access: 'write'
			}
		);

		if (accessError) {
			console.error('[Task PATCH] Failed to check access:', accessError);
			await logOntologyApiError({
				supabase,
				error: accessError,
				endpoint: `/api/onto/tasks/${params.id}`,
				method: 'PATCH',
				userId: session.user.id,
				projectId: existingTask.project_id,
				entityType: 'task',
				entityId: params.id,
				operation: 'task_access_check'
			});
			return ApiResponse.error('Failed to check project access', 500);
		}

		if (!hasAccess) {
			return ApiResponse.forbidden('Access denied');
		}

		if (hasAssigneeInput) {
			await validateAssigneesAreProjectEligible({
				supabase,
				projectId: existingTask.project_id,
				assigneeActorIds,
				projectOwnerActorId: existingTask.project.created_by
			});
		}

		const invalidParent = explicitParents.find(
			(parentRef) => !ALLOWED_PARENT_KINDS.has(parentRef.kind)
		);
		if (invalidParent) {
			return ApiResponse.badRequest(`Unsupported parent kind: ${invalidParent.kind}`);
		}

		if (hasPlanInput) {
			normalizedPlanId =
				typeof plan_id === 'string' && plan_id.trim().length > 0 ? plan_id : null;
		}

		if (hasGoalInput) {
			const targetGoalId =
				typeof goal_id === 'string' && goal_id.trim().length > 0 ? goal_id : null;
			if (targetGoalId) {
				validatedGoalId = targetGoalId;
			} else {
				validatedGoalId = null;
			}
		}

		if (hasMilestoneInput) {
			const targetMilestoneId =
				typeof supporting_milestone_id === 'string' &&
				supporting_milestone_id.trim().length > 0
					? supporting_milestone_id
					: null;
			if (targetMilestoneId) {
				validatedMilestoneId = targetMilestoneId;
			} else {
				validatedMilestoneId = null;
			}
		}

		const makeConnection = (
			kind: EntityKind,
			id: string,
			rel?: ConnectionRef['rel']
		): ConnectionRef => (rel ? { kind, id, rel } : { kind, id });

		const legacyConnections: ConnectionRef[] = [
			...explicitParents.map((parent) => makeConnection(parent.kind, parent.id)),
			...(normalizedPlanId ? [makeConnection('plan', normalizedPlanId)] : []),
			...(validatedGoalId ? [makeConnection('goal', validatedGoalId)] : []),
			...(validatedMilestoneId
				? [makeConnection('milestone', validatedMilestoneId, 'targets_milestone')]
				: [])
		];

		const hasConnectionsInput = Array.isArray(connections);
		const connectionList: ConnectionRef[] =
			hasConnectionsInput && connections.length > 0
				? (connections as ConnectionRef[])
				: legacyConnections;

		if (connectionList.length > 0) {
			await assertEntityRefsInProject({
				supabase,
				projectId: existingTask.project_id,
				refs: connectionList,
				allowProject: true
			});
		}

		const normalizedPriority = normalizePriorityInput(priority, { allowNull: true });
		if (!normalizedPriority.ok) {
			return ApiResponse.badRequest(normalizedPriority.error);
		}

		const calendarSync = normalizeCalendarSyncInput(body.calendar_sync);
		if (!calendarSync.ok) {
			return ApiResponse.badRequest(calendarSync.error);
		}

		// A bare YYYY-MM-DD means a civil day in this user's timezone. Only
		// date-only input pays for the users.timezone read.
		const civilTimezone = needsCivilTimezone(start_at, due_at)
			? await resolveUserCivilTimezone(supabase, session.user.id)
			: null;

		const normalizedStartAt = normalizeDateTimeInput(
			start_at,
			'start_at',
			'start',
			civilTimezone
		);
		if (!normalizedStartAt.ok) {
			return ApiResponse.badRequest(normalizedStartAt.error);
		}

		const normalizedDueAt = normalizeDateTimeInput(due_at, 'due_at', 'end', civilTimezone);
		if (!normalizedDueAt.ok) {
			return ApiResponse.badRequest(normalizedDueAt.error);
		}

		if (
			props !== undefined &&
			props !== null &&
			(typeof props !== 'object' || Array.isArray(props))
		) {
			return ApiResponse.badRequest('props must be an object');
		}

		// Build update object
		const updateData: any = {
			updated_at: new Date().toISOString()
		};

		if (title !== undefined) updateData.title = title;
		if (priority !== undefined) updateData.priority = normalizedPriority.value ?? null;
		if (type_key !== undefined) {
			updateData.type_key = normalizeTypeKeyInput(
				type_key,
				'task',
				existingTask.type_key || 'task.default'
			);
		}
		if (start_at !== undefined) {
			updateData.start_at = normalizedStartAt.value ?? null;
			updateData.start_date = plainDateInput(start_at);
		}
		if (due_at !== undefined) {
			updateData.due_at = normalizedDueAt.value ?? null;
			updateData.due_date = plainDateInput(due_at);
		}

		// Handle description as a direct column (no longer in props)
		if (description !== undefined) {
			updateData.description = description || null;
		}

		// Handle state_key transitions and completed_at
		if (state_key !== undefined) {
			const normalizedState = normalizeTaskStateInput(state_key);
			if (!normalizedState) {
				return ApiResponse.badRequest(
					`state_key must be one of: ${TASK_STATES.join(', ')}`
				);
			}
			updateData.state_key = normalizedState;
			const wasNotDone = existingTask.state_key !== 'done';
			const isNowDone = normalizedState === 'done';
			const wasAlreadyDone = existingTask.state_key === 'done';
			const isNoLongerDone = normalizedState !== 'done';

			// Transitioning TO done: set completed_at
			if (wasNotDone && isNowDone) {
				updateData.completed_at = new Date().toISOString();
			}
			// Transitioning FROM done: clear completed_at
			else if (wasAlreadyDone && isNoLongerDone) {
				updateData.completed_at = null;
			}
		}

		// Handle props update - merge with existing (description no longer stored here)
		const currentProps = (existingTask.props as Record<string, unknown> | null) ?? {};
		const propsPatch =
			props && typeof props === 'object' && !Array.isArray(props)
				? (props as Record<string, unknown>)
				: {};
		const nextProps = { ...currentProps, ...propsPatch };
		let includeProps = false;

		if (props !== undefined) {
			includeProps = true;
		}

		if (hasGoalInput) {
			if (validatedGoalId) {
				nextProps.goal_id = validatedGoalId;
			} else {
				nextProps.goal_id = null;
			}
			includeProps = true;
		}

		if (hasMilestoneInput) {
			if (validatedMilestoneId) {
				nextProps.supporting_milestone_id = validatedMilestoneId;
			} else {
				nextProps.supporting_milestone_id = null;
			}
			includeProps = true;
		}

		if (includeProps) {
			updateData.props = nextProps;
		}

		const relationshipPlan = await prepareTaskUpdateRelationshipPlan({
			supabase,
			projectId: existingTask.project_id,
			taskId: params.id,
			connections: connectionList,
			hasPlanInput,
			hasGoalInput,
			hasMilestoneInput,
			hasParentInput: hasParentField || hasParentsField,
			hasConnectionsInput
		});

		// Task fields, assignees, and any requested relationships commit together.
		// Build the JSONB payload — only include keys explicitly touched by
		// this request so the RPC's case-by-case merge can skip the rest.
		const atomicUpdatePayload: Record<string, unknown> = {
			updated_at: new Date().toISOString()
		};
		for (const key of [
			'title',
			'description',
			'priority',
			'type_key',
			'state_key',
			'start_at',
			'due_at',
			'start_date',
			'due_date',
			'completed_at',
			'props'
		] as const) {
			if (key in updateData) {
				atomicUpdatePayload[key] = (updateData as Record<string, unknown>)[key];
			}
		}

		const { data: atomicResult, error: atomicError } = await supabase.rpc(
			'onto_task_update_with_relationships_atomic',
			{
				p_task_id: params.id,
				p_updates: atomicUpdatePayload as Json,
				p_sync_assignees: hasAssigneeInput,
				p_assignee_actor_ids: hasAssigneeInput ? assigneeActorIds : [],
				p_assigned_by_actor_id: actorId,
				p_relationship_plan: relationshipPlan as unknown as Json,
				p_source: 'manual'
			}
		);

		if (atomicError || !atomicResult) {
			const relationshipError = atomicError
				? relationshipMutationErrorFromDatabase(atomicError)
				: null;
			if (relationshipError) throw relationshipError;
			console.error('Error updating task atomically:', atomicError);
			await logOntologyApiError({
				supabase,
				error:
					atomicError ??
					new Error('onto_task_update_with_relationships_atomic returned no data'),
				endpoint: `/api/onto/tasks/${params.id}`,
				method: 'PATCH',
				userId: session.user.id,
				projectId: existingTask.project_id,
				entityType: 'task',
				entityId: params.id,
				operation: 'task_update_atomic',
				tableName: 'onto_tasks'
			});
			// Postgres raises a clean access_denied / task_not_found / invalid_state_key
			// that we can surface. Otherwise fall back to databaseError.
			const message = atomicError?.message ?? '';
			if (message.includes('task_not_found')) {
				return ApiResponse.notFound('Task');
			}
			if (message.includes('access_denied')) {
				return ApiResponse.forbidden('Access denied');
			}
			if (message.includes('invalid_state_key')) {
				return ApiResponse.badRequest(message);
			}
			return ApiResponse.databaseError(
				atomicError ??
					new Error('onto_task_update_with_relationships_atomic returned no data')
			);
		}

		const updatedTask = (atomicResult as { task?: TaskRow }).task;
		if (!updatedTask) {
			throw new Error('Atomic task update returned no task');
		}
		const addedActorIds = ((atomicResult as { added_actor_ids?: string[] }).added_actor_ids ??
			[]) as string[];

		const isTransitioningToDone =
			state_key !== undefined &&
			existingTask.state_key !== 'done' &&
			updatedTask.state_key === 'done';
		const isTransitioningFromDone =
			state_key !== undefined &&
			existingTask.state_key === 'done' &&
			updatedTask.state_key !== 'done';
		// Full-form clients may resend unchanged fields. Reconcile calendar events
		// only when persisted scheduling/title values actually changed.
		const timestamp = (value: string | null | undefined) =>
			value ? new Date(value).getTime() : null;
		const hasSchedulingEdit =
			(start_at !== undefined &&
				timestamp(existingTask.start_at) !== timestamp(updatedTask.start_at)) ||
			(due_at !== undefined &&
				timestamp(existingTask.due_at) !== timestamp(updatedTask.due_at));
		const shouldSyncFromTitleEdit =
			title !== undefined &&
			existingTask.title !== updatedTask.title &&
			!isTransitioningFromDone;
		const shouldSyncEvents =
			shouldSyncFromTitleEdit || hasSchedulingEdit || isTransitioningToDone;

		// `calendar_sync: 'none'` is the explicit "no calendar events/blocks"
		// switch: skip reconciliation entirely and enqueue nothing.
		let calendarReceipt: TaskCalendarSyncReceipt =
			calendarSync.value === 'none'
				? { calendar_sync: 'skipped' }
				: { calendar_sync: 'unchanged' };
		if (calendarSync.value !== 'none' && shouldSyncEvents) {
			try {
				const taskEventSync = new TaskEventSyncService(supabase);
				calendarReceipt = toTaskCalendarSyncReceipt(
					await taskEventSync.syncTaskEvents(session.user.id, actorId, updatedTask)
				);
			} catch (eventError) {
				calendarReceipt = { calendar_sync: 'failed' };
				console.warn('[Task Update] Failed to sync task events:', eventError);
			}
		}

		if (isTransitioningToDone) {
			await captureServerEvent(session.user.id, 'task_completed', {
				task_id: params.id,
				project_id: existingTask.project_id
			});
		}

		const actorDisplayName =
			(typeof session.user.name === 'string' && session.user.name) ||
			session.user.email?.split('@')[0] ||
			'A teammate';
		const mentionUserIds = await resolveEntityMentionUserIds({
			supabase,
			projectId: existingTask.project_id,
			projectOwnerActorId: existingTask.project.created_by,
			actorUserId: session.user.id,
			nextTextValues: [updatedTask.title, updatedTask.description],
			previousTextValues: [existingTask.title, existingTask.description]
		});
		let assignmentRecipientUserIds: string[] = [];

		if (hasAssigneeInput) {
			// Assignees were already synced inside the atomic command above;
			// `addedActorIds` came back with the RPC result. Notifications stay
			// outside the transaction because they fan out via external channels.
			const { recipientUserIds } = await notifyTaskAssignmentAdded({
				supabase,
				projectId: existingTask.project_id,
				projectName: existingTask.project.name,
				taskId: params.id,
				taskTitle: updatedTask.title,
				actorUserId: session.user.id,
				actorDisplayName,
				addedAssigneeActorIds: addedActorIds,
				coalescedMentionUserIds: mentionUserIds
			});
			assignmentRecipientUserIds = recipientUserIds;
		}

		await notifyEntityMentionsAdded({
			supabase,
			projectId: existingTask.project_id,
			projectName: existingTask.project.name,
			entityType: 'task',
			entityId: params.id,
			entityTitle: updatedTask.title,
			actorUserId: session.user.id,
			actorDisplayName,
			mentionedUserIds: mentionUserIds,
			skipUserIds: assignmentRecipientUserIds
		});

		// Log activity async (non-blocking)
		logUpdateAsync(
			supabase,
			existingTask.project_id,
			'task',
			params.id,
			{
				title: existingTask.title,
				state_key: existingTask.state_key,
				start_at: existingTask.start_at,
				due_at: existingTask.due_at,
				props: existingTask.props
			},
			{
				title: updatedTask.title,
				state_key: updatedTask.state_key,
				start_at: updatedTask.start_at,
				due_at: updatedTask.due_at,
				props: updatedTask.props
			},
			session.user.id,
			getChangeSourceFromRequest(request),
			chatSessionId
		);

		let taskWithAssignees = { ...updatedTask, assignees: [] as unknown[] };
		try {
			const assigneeMap = await fetchTaskAssigneesMap({ supabase, taskIds: [params.id] });
			taskWithAssignees = attachAssigneesToTask(updatedTask, assigneeMap);
		} catch (assigneeError) {
			console.warn('[Task PATCH] Failed to enrich assignees in response:', assigneeError);
		}

		if (!shouldSkipProjectLoopBurst(request, projectLoopReviewContext)) {
			const burstParams = {
				projectId: existingTask.project_id,
				userId: session.user.id,
				source: 'task_update',
				entityType: 'task',
				entityId: params.id,
				action: 'updated'
			};
			if (
				shouldDebounceProjectLoopBurstForTaskUpdate({
					body,
					reviewContext: projectLoopReviewContext
				})
			) {
				queueProjectLoopReviewSignalAsync({
					...burstParams,
					reviewContext: projectLoopReviewContext
				});
			} else if (
				!shouldSuppressProjectLoopBurstForTaskUpdate({
					body,
					reviewContext: projectLoopReviewContext
				})
			) {
				queueProjectLoopBurstAsync(burstParams);
			}
		}

		return ApiResponse.success({ task: taskWithAssignees, ...calendarReceipt });
	} catch (error) {
		if (error instanceof TaskAssignmentValidationError) {
			return ApiResponse.error(error.message, error.status);
		}
		if (error instanceof AutoOrganizeError) {
			return ApiResponse.error(error.message, error.status);
		}
		console.error('Error updating task:', error);
		await logOntologyApiError({
			supabase: locals.supabase,
			error,
			endpoint: `/api/onto/tasks/${params.id}`,
			method: 'PATCH',
			userId: (await locals.safeGetSession()).user?.id,
			entityType: 'task',
			entityId: params.id,
			operation: 'task_update'
		});
		return ApiResponse.internalError(error, 'Internal server error');
	}
};

// DELETE /api/onto/tasks/[id] - Soft delete (or archive) a task
function parseCalendarChoices(value: unknown): Record<string, CalendarChoice> | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
	const out: Record<string, CalendarChoice> = {};
	for (const [eventId, choice] of Object.entries(value as Record<string, unknown>)) {
		if (isValidUUID(eventId) && (choice === 'delete' || choice === 'keep'))
			out[eventId] = choice;
	}
	return out;
}

export const DELETE: RequestHandler = async ({ params, request, locals }) => {
	const session = await locals.safeGetSession();
	if (!session?.user) {
		return ApiResponse.unauthorized('Authentication required');
	}

	const supabase = locals.supabase;
	const chatSessionId = getChatSessionIdFromRequest(request);
	const body = await request.json().catch(() => null);
	const archive = body && typeof body === 'object' ? body.archive === true : false;
	const shouldSyncEventsToCalendar =
		body && typeof body === 'object'
			? (body.sync_to_calendar as boolean | undefined) !== false
			: true;
	const shouldDeleteLinkedEvents =
		body && typeof body === 'object'
			? (body.delete_linked_events as boolean | undefined) !== false
			: true;
	// Per-event choices from the confirm ({ [eventId]: 'delete' | 'keep' }); events without one
	// get their default (see task-calendar-removal.ts).
	const calendarChoices = parseCalendarChoices(
		body && typeof body === 'object' ? (body as Record<string, unknown>).calendar_events : null
	);

	try {
		// Get user's actor ID
		const { data: actorId, error: actorError } = await supabase.rpc('ensure_actor_for_user', {
			p_user_id: session.user.id
		});

		if (actorError || !actorId) {
			console.error('[Task DELETE] Failed to resolve actor:', actorError);
			await logOntologyApiError({
				supabase,
				error: actorError || new Error('Failed to resolve user actor'),
				endpoint: `/api/onto/tasks/${params.id}`,
				method: 'DELETE',
				userId: session.user.id,
				entityType: 'task',
				entityId: params.id,
				operation: 'task_actor_resolve'
			});
			return ApiResponse.internalError(
				actorError || new Error('Failed to get user actor'),
				'Failed to get user actor'
			);
		}

		// Get task with project to verify ownership (fetch full data for logging)
		const { data: task, error: fetchError } = await supabase
			.from('onto_tasks')
			.select(
				`
				*,
				project:onto_projects!inner(
					id,
					created_by
				)
			`
			)
			.eq('id', params.id)
			.single();

		// Live tasks can be archived or deleted; archived tasks can be deleted.
		const isArchived = Boolean(task?.deleted_at && task.archived_at);
		if (fetchError || !task || (task.deleted_at && (archive || !isArchived))) {
			return ApiResponse.notFound('Task');
		}

		const { data: hasAccess, error: accessError } = await supabase.rpc(
			'current_actor_has_project_member_access',
			{
				p_project_id: task.project.id,
				p_required_access: 'write'
			}
		);

		if (accessError) {
			console.error('[Task DELETE] Failed to check access:', accessError);
			await logOntologyApiError({
				supabase,
				error: accessError,
				endpoint: `/api/onto/tasks/${params.id}`,
				method: 'DELETE',
				userId: session.user.id,
				projectId: task.project_id,
				entityType: 'task',
				entityId: params.id,
				operation: 'task_access_check'
			});
			return ApiResponse.error('Failed to check project access', 500);
		}

		if (!hasAccess) {
			return ApiResponse.forbidden('Access denied');
		}

		const projectId = task.project_id;
		const taskDataForLog = {
			title: task.title,
			type_key: task.type_key,
			state_key: task.state_key,
			start_at: task.start_at,
			due_at: task.due_at
		};

		// Soft delete. The privacy purge erases deleted tasks 30 days after
		// deleted_at and skips archived ones (archived_at set).
		const now = new Date().toISOString();
		const { error: deleteError } = await supabase
			.from('onto_tasks')
			.update({
				deleted_at: now,
				archived_at: archive ? now : null,
				updated_at: now
			})
			.eq('id', params.id);

		if (deleteError) {
			console.error('Error soft-deleting task:', deleteError);
			await logOntologyApiError({
				supabase,
				error: deleteError,
				endpoint: `/api/onto/tasks/${params.id}`,
				method: 'DELETE',
				userId: session.user.id,
				projectId,
				entityType: 'task',
				entityId: params.id,
				operation: 'task_delete',
				tableName: 'onto_tasks'
			});
			return ApiResponse.error('Failed to delete task', 500);
		}

		// Calendar events follow Google's rule: whoever created the event owns it. Yours come
		// off everyone's calendar (or stay, unlinked); someone else's come off only yours.
		let calendar: CalendarOutcome[] = [];
		if (shouldDeleteLinkedEvents) {
			try {
				calendar = await removeTaskCalendarEvents({
					supabase,
					taskId: params.id,
					userId: session.user.id,
					actorId,
					removedAt: now,
					choices: calendarChoices,
					keepAll: !shouldSyncEventsToCalendar
				});
			} catch (error) {
				console.error('[Task DELETE] Failed to handle linked events:', error);
				await logOntologyApiError({
					supabase,
					error,
					endpoint: `/api/onto/tasks/${params.id}`,
					method: 'DELETE',
					userId: session.user.id,
					projectId,
					entityType: 'event',
					operation: 'task_delete_linked_events'
				});
			}
		}

		// Note: We keep the edges for soft-deleted tasks to preserve relationships
		// They will be filtered out when querying active tasks

		// Log activity async (non-blocking)
		(archive ? logArchiveAsync : logDeleteAsync)(
			supabase,
			projectId,
			'task',
			params.id,
			taskDataForLog,
			session.user.id,
			getChangeSourceFromRequest(request),
			chatSessionId
		);

		return ApiResponse.success({
			message: archive ? 'Task archived' : 'Task deleted successfully',
			calendar
		});
	} catch (error) {
		console.error('Error deleting task:', error);
		await logOntologyApiError({
			supabase: locals.supabase,
			error,
			endpoint: `/api/onto/tasks/${params.id}`,
			method: 'DELETE',
			userId: (await locals.safeGetSession()).user?.id,
			entityType: 'task',
			entityId: params.id,
			operation: 'task_delete'
		});
		return ApiResponse.error('Internal server error', 500);
	}
};
