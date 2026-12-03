// packages/shared-agent-ops/src/gateway/op-execution-gateway.tasks.ts
import {
	isDateOnlyValue,
	isValidIanaTimezone,
	resolveUserCivilTimezone
} from '../dates/civil-date';
import { buildFieldChanges } from './field-changes';
import { reconcileLegacyTaskEstimate } from './task-estimate';
import {
	guestCalendarWriteUser,
	guestTaskCalendarUserId,
	withGuestTaskCalendarUser
} from '../calendar/guest-task-calendar';
import { isValidUUID, type Json } from '@buildos/shared-types';
import {
	AutoOrganizeError,
	ENTITY_TABLES,
	assertEntityRefsInProject,
	prepareRelationshipMutationPlan,
	relationshipMutationErrorFromDatabase,
	toParentRefs
} from '../ontology/auto-organizer.service';
import type { ConnectionRef } from '../ontology/relationship-resolver';
import { normalizeTaskStateInput } from '../ontology/task-state';
import {
	assertAccessibleProject,
	assertProjectWriteAccess,
	assertVisibleEntityProject,
	contextActorId,
	loadVisibleProjects
} from './op-execution-gateway.access';
import {
	type GatewayCalendarSyncReceipt,
	syncCreatedTaskSideEffects,
	syncUpdatedTaskSideEffects
} from './op-execution-gateway.activity';
import {
	applyArchivedReadFilter,
	normalizeArchivedUpdate,
	normalizeCalendarSyncMode,
	normalizeEntityStateFilter,
	normalizeEntityTypeFilter,
	normalizeOptionalDate,
	normalizeOptionalUuid,
	normalizeProps,
	requireTrimmedString,
	resolveGatewayCivilTimezone
} from './op-execution-gateway.normalization';
import {
	buildPaginationForRows,
	clampLimit,
	normalizeOffset
} from './op-execution-gateway.pagination';
import { ExternalToolGatewayError, rolledBackWriteDetails } from './op-execution-gateway.responses';
import { searchEntitiesByType } from './op-execution-gateway.search';
import {
	fetchGatewayTaskAssignees,
	resolveGatewayTaskAssignees
} from './op-execution-gateway.task-assignment';
import type { ToolExecutionContext } from './op-execution-gateway.types';
import { TASK_DOCUMENT_REL } from './op-execution-gateway.edges';
import {
	isTableTypeKey,
	parseRowHandle,
	rowHandle,
	TABLE_ROW_EDGE_ROLE
} from '../tables/table-types';

/**
 * The plain date (no time) an agent's date input names: the day for a bare
 * YYYY-MM-DD, null for a clock time or a cleared date. Saved next to the
 * instant so teammates in every timezone see the same day.
 */
function plainDateArg(value: unknown): string | null {
	return typeof value === 'string' && isDateOnlyValue(value) ? value.trim() : null;
}

type AtomicTaskUpdateResult = {
	task?: Record<string, unknown>;
	added_actor_ids?: string[];
};

type AtomicTaskCreateResult = AtomicTaskUpdateResult & {
	idempotent_replay?: boolean;
	table_row_linked?: boolean;
};

const ALLOWED_TASK_PARENT_KINDS = new Set(Object.keys(ENTITY_TABLES));

type TableRowAnchor = { documentId: string; rowId: string; rowNumber: number };

/**
 * `table_row: { table_id, row: "r12" }` on a task create: the row must be a
 * live row of a table in the task's project. Resolved before the task exists
 * so a bad handle fails the call instead of leaving an unanchored task.
 */
async function resolveTaskTableRowAnchor(
	context: ToolExecutionContext,
	projectId: string,
	value: unknown
): Promise<TableRowAnchor | null> {
	if (value === undefined || value === null) return null;
	if (typeof value !== 'object' || Array.isArray(value)) {
		throw new ExternalToolGatewayError(
			'VALIDATION_ERROR',
			'table_row must be { table_id, row } with a row handle such as "r12"'
		);
	}
	const raw = value as Record<string, unknown>;
	const tableId = normalizeOptionalUuid(raw.table_id, 'table_row.table_id');
	const rowNumber =
		typeof raw.row === 'string' || typeof raw.row === 'number' ? parseRowHandle(raw.row) : null;
	if (!tableId || rowNumber === null) {
		throw new ExternalToolGatewayError(
			'VALIDATION_ERROR',
			'table_row needs table_id and row, a handle such as "r12" copied from read_table_rows'
		);
	}

	const { data: document, error: documentError } = await context.admin
		.from('onto_documents')
		.select('id, type_key')
		.eq('id', tableId)
		.eq('project_id', projectId)
		.is('deleted_at', null)
		.maybeSingle();
	if (documentError) {
		throw new ExternalToolGatewayError('INTERNAL', 'Failed to load the table for table_row');
	}
	if (!document || !isTableTypeKey(document.type_key)) {
		throw new ExternalToolGatewayError(
			'VALIDATION_ERROR',
			"table_row.table_id is not a table in this task's project"
		);
	}

	const { data: row, error: rowError } = await context.admin
		.from('onto_document_rows')
		.select('id, row_number')
		.eq('document_id', tableId)
		.eq('row_number', rowNumber)
		.is('deleted_at', null)
		.maybeSingle();
	if (rowError) {
		throw new ExternalToolGatewayError('INTERNAL', 'Failed to load the row for table_row');
	}
	if (!row) {
		throw new ExternalToolGatewayError(
			'VALIDATION_ERROR',
			`Row ${rowHandle(rowNumber)} is not in that table. Copy a handle from read_table_rows.`
		);
	}
	return { documentId: tableId, rowId: row.id, rowNumber: row.row_number };
}

/** The row-anchored table link, the same edge the table's "Make a task" writes. */
async function linkTaskToTableRow(
	context: ToolExecutionContext,
	args: { projectId: string; taskId: string; actorId: string; anchor: TableRowAnchor }
): Promise<boolean> {
	const { projectId, taskId, actorId, anchor } = args;
	const { error } = await context.admin.from('onto_edges').insert({
		project_id: projectId,
		src_kind: 'task',
		src_id: taskId,
		rel: TASK_DOCUMENT_REL,
		dst_kind: 'document',
		dst_id: anchor.documentId,
		props: {
			role: TABLE_ROW_EDGE_ROLE,
			row_id: anchor.rowId,
			row_number: anchor.rowNumber,
			origin_task_id: taskId,
			created_at: new Date().toISOString(),
			created_by: actorId
		}
	});
	if (error) {
		console.warn('[External Tool Gateway] Task created but its table row link failed:', error);
		return false;
	}
	return true;
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
	return Object.prototype.hasOwnProperty.call(record, key);
}

// The atomic RPC is its op's only write, so a transient abort left nothing behind.
function atomicTaskUpdateError(
	error: { code?: string; message?: string } | null | undefined
): never {
	const message = error?.message ?? 'Failed to update task atomically';
	const relationshipError = relationshipMutationErrorFromDatabase({ message });
	if (relationshipError) {
		const code =
			relationshipError.status === 404
				? 'NOT_FOUND'
				: relationshipError.status === 403
					? 'FORBIDDEN'
					: relationshipError.status === 409
						? 'CONFLICT'
						: relationshipError.status === 400
							? 'VALIDATION_ERROR'
							: 'INTERNAL';
		throw new ExternalToolGatewayError(code, relationshipError.message);
	}
	if (message.includes('task_not_found')) {
		throw new ExternalToolGatewayError('NOT_FOUND', 'Task not found');
	}
	if (message.includes('access_denied')) {
		throw new ExternalToolGatewayError('FORBIDDEN', 'Access denied');
	}
	if (message.includes('invalid_state_key')) {
		throw new ExternalToolGatewayError('VALIDATION_ERROR', message);
	}
	throw new ExternalToolGatewayError('INTERNAL', message, rolledBackWriteDetails(error));
}

// The atomic RPC is its op's only write, so a transient abort left nothing behind.
function atomicTaskCreateError(
	error: { code?: string; message?: string } | null | undefined
): never {
	const message = error?.message ?? 'Failed to create task atomically';
	const relationshipError = relationshipMutationErrorFromDatabase({ message });
	if (relationshipError) {
		const code =
			relationshipError.status === 404
				? 'NOT_FOUND'
				: relationshipError.status === 403
					? 'FORBIDDEN'
					: relationshipError.status === 409
						? 'CONFLICT'
						: relationshipError.status === 400
							? 'VALIDATION_ERROR'
							: 'INTERNAL';
		throw new ExternalToolGatewayError(code, relationshipError.message);
	}
	if (message.includes('access_denied')) {
		throw new ExternalToolGatewayError('FORBIDDEN', 'Access denied');
	}
	if (message.includes('invalid_state_key')) {
		throw new ExternalToolGatewayError('VALIDATION_ERROR', message);
	}
	throw new ExternalToolGatewayError('INTERNAL', message, rolledBackWriteDetails(error));
}

function relationshipPlanningError(error: unknown): never {
	if (!(error instanceof AutoOrganizeError)) throw error;
	const code =
		error.status === 404
			? 'NOT_FOUND'
			: error.status === 403
				? 'FORBIDDEN'
				: error.status === 409
					? 'CONFLICT'
					: error.status === 400
						? 'VALIDATION_ERROR'
						: 'INTERNAL';
	throw new ExternalToolGatewayError(code, error.message);
}

function normalizePriority(
	value: unknown,
	fieldName: string,
	options?: { allowNull?: boolean }
): number | null | undefined {
	if (value === undefined) {
		return undefined;
	}

	if (value === null) {
		if (options?.allowNull) {
			return null;
		}
		throw new ExternalToolGatewayError(
			'VALIDATION_ERROR',
			`${fieldName} must be a number from 1 to 5`
		);
	}

	if (typeof value !== 'number' || !Number.isFinite(value)) {
		throw new ExternalToolGatewayError(
			'VALIDATION_ERROR',
			`${fieldName} must be a number from 1 to 5`
		);
	}

	const normalized = Math.floor(value);
	if (normalized < 1 || normalized > 5) {
		throw new ExternalToolGatewayError(
			'VALIDATION_ERROR',
			`${fieldName} must be a number from 1 to 5`
		);
	}

	return normalized;
}

function toNullableText(value: string | null | undefined): string | null {
	if (typeof value !== 'string') {
		return value ?? null;
	}

	return value.trim().length > 0 ? value : null;
}

export async function listTasks(context: ToolExecutionContext, args: Record<string, unknown>) {
	const visible = await loadVisibleProjects(context);
	const limit = clampLimit(args.limit, 20, 1, 50);
	const offset = normalizeOffset(args.offset);
	const stateKey = normalizeEntityStateFilter(args.state_key, 'task');
	const typeKey = normalizeEntityTypeFilter(args.type_key, 'task');
	let projectIds = visible.projects.map((project) => project.id);

	if (args.project_id !== undefined) {
		const project = assertAccessibleProject(visible.projectMap, args.project_id);
		projectIds = [project.id];
	}

	if (projectIds.length === 0) {
		return {
			tasks: [],
			total: 0,
			pagination: buildPaginationForRows(offset, limit, 0, 0)
		};
	}

	let query = context.admin
		.from('onto_tasks')
		.select(
			'id, project_id, title, description, type_key, state_key, priority, start_at, due_at, start_date, due_date, completed_at, archived_at, updated_at',
			{ count: 'exact' }
		)
		.in('project_id', projectIds)
		.order('updated_at', { ascending: false })
		.range(offset, offset + limit - 1);
	query = applyArchivedReadFilter(query, args, 'task');

	if (stateKey) {
		query = query.eq('state_key', stateKey);
	}
	if (typeKey) {
		query = query.eq('type_key', typeKey);
	}

	const { data, error, count } = await query;
	if (error) {
		throw new ExternalToolGatewayError('INTERNAL', error.message || 'Failed to list tasks');
	}

	const tasks = (data ?? []).map((task: Record<string, unknown>) => ({
		...task,
		project_name: visible.projectMap.get(String(task.project_id))?.name ?? null
	}));

	return {
		tasks,
		total: count ?? tasks.length,
		pagination: buildPaginationForRows(offset, limit, count ?? tasks.length, tasks.length)
	};
}

export async function searchTasks(context: ToolExecutionContext, args: Record<string, unknown>) {
	return searchEntitiesByType(context, args, ['task']);
}

export async function getTask(context: ToolExecutionContext, args: Record<string, unknown>) {
	const taskId = args.task_id;
	if (typeof taskId !== 'string' || !isValidUUID(taskId)) {
		throw new ExternalToolGatewayError('VALIDATION_ERROR', 'task_id must be a valid UUID');
	}

	const visible = await loadVisibleProjects(context);
	if (visible.projects.length === 0) {
		throw new ExternalToolGatewayError('NOT_FOUND', 'Task not found');
	}

	let query = context.admin
		.from('onto_tasks')
		.select(
			'id, project_id, title, description, type_key, state_key, priority, start_at, due_at, start_date, due_date, completed_at, props, created_at, updated_at, archived_at'
		)
		.eq('id', taskId)
		.in(
			'project_id',
			visible.projects.map((project) => project.id)
		);
	query = applyArchivedReadFilter(query, args, 'task');

	const { data, error } = await query.maybeSingle();

	if (error) {
		throw new ExternalToolGatewayError('INTERNAL', error.message || 'Failed to load task');
	}

	if (!data) {
		throw new ExternalToolGatewayError('NOT_FOUND', 'Task not found');
	}

	const project = assertVisibleEntityProject(visible.projectMap, data.project_id);

	return {
		task: {
			...data,
			project_name: project.name
		}
	};
}

export async function createTask(context: ToolExecutionContext, args: Record<string, unknown>) {
	const visible = await loadVisibleProjects(context);
	const project = assertAccessibleProject(visible.projectMap, args.project_id);
	assertProjectWriteAccess(project, context.scope);

	const title = requireTrimmedString(args.title, 'title');
	const description =
		args.description === undefined
			? undefined
			: requireTrimmedString(args.description, 'description', { allowEmpty: true });
	const stateKeyInput =
		args.state_key === undefined
			? undefined
			: requireTrimmedString(args.state_key, 'state_key');
	const stateKey = stateKeyInput === undefined ? 'todo' : normalizeTaskStateInput(stateKeyInput);

	if (!stateKey) {
		throw new ExternalToolGatewayError(
			'VALIDATION_ERROR',
			'state_key must be one of: todo, in_progress, blocked, done'
		);
	}

	const typeKey =
		args.type_key === undefined
			? 'task.default'
			: (requireTrimmedString(args.type_key, 'type_key') ?? 'task.default');
	const priority = normalizePriority(args.priority, 'priority');
	// A bare YYYY-MM-DD is a civil day in the user's timezone: start_at opens it,
	// due_at closes it. An offset-less datetime is wall-clock time there. Only
	// those two shapes trigger the timezone lookup.
	const civilTimezone = await resolveGatewayCivilTimezone(context, [args.start_at, args.due_at]);
	const startAt = normalizeOptionalDate(args.start_at, 'start_at', {
		boundary: 'start',
		timezone: civilTimezone
	});
	const dueAt = normalizeOptionalDate(args.due_at, 'due_at', {
		boundary: 'end',
		timezone: civilTimezone
	});
	const calendarSync = normalizeCalendarSyncMode(args.calendar_sync);
	const props = normalizeProps(args.props, 'props');
	const actorId = await contextActorId(context);
	const assignees = await resolveGatewayTaskAssignees({
		admin: context.admin,
		projectId: project.id,
		projectOwnerActorId: project.owner_actor_id,
		args
	});
	const planId = normalizeOptionalUuid(args.plan_id, 'plan_id');
	const goalId = normalizeOptionalUuid(args.goal_id, 'goal_id');
	const milestoneId = normalizeOptionalUuid(
		args.supporting_milestone_id,
		'supporting_milestone_id'
	);
	const explicitParents = toParentRefs({
		parent:
			args.parent && typeof args.parent === 'object' && !Array.isArray(args.parent)
				? (args.parent as never)
				: null
	});
	const invalidParent = explicitParents.find(
		(parent) => !ALLOWED_TASK_PARENT_KINDS.has(parent.kind)
	);
	if (invalidParent) {
		throw new ExternalToolGatewayError(
			'VALIDATION_ERROR',
			`Unsupported parent kind: ${invalidParent.kind}`
		);
	}
	const connections: ConnectionRef[] = [
		...explicitParents,
		...(planId ? [{ kind: 'plan' as const, id: planId }] : []),
		...(goalId ? [{ kind: 'goal' as const, id: goalId }] : []),
		...(milestoneId
			? [
					{
						kind: 'milestone' as const,
						id: milestoneId,
						rel: 'targets_milestone' as const
					}
				]
			: [])
	];
	try {
		if (connections.length > 0) {
			await assertEntityRefsInProject({
				supabase: context.admin,
				projectId: project.id,
				refs: connections,
				allowProject: true
			});
		}
	} catch (error) {
		relationshipPlanningError(error);
	}
	const tableRowAnchor = await resolveTaskTableRowAnchor(context, project.id, args.table_row);

	const taskId = crypto.randomUUID();
	let relationshipPlan: Awaited<ReturnType<typeof prepareRelationshipMutationPlan>>;
	try {
		relationshipPlan = await prepareRelationshipMutationPlan({
			supabase: context.admin,
			projectId: project.id,
			entity: { kind: 'task', id: taskId },
			connections,
			options: { mode: 'replace' },
			referencesValidated: true
		});
	} catch (error) {
		relationshipPlanningError(error);
	}

	const insertPayload: Record<string, unknown> = {
		id: taskId,
		project_id: project.id,
		title,
		description: toNullableText(description),
		type_key: typeKey,
		state_key: stateKey,
		priority: priority ?? 3,
		created_by: actorId,
		start_at: startAt ?? null,
		due_at: dueAt ?? null,
		start_date: plainDateArg(args.start_at),
		due_date: plainDateArg(args.due_at),
		props: withGuestTaskCalendarUser(
			{
				...(props ?? {}),
				...(goalId ? { goal_id: goalId } : {}),
				...(milestoneId ? { supporting_milestone_id: milestoneId } : {}),
				...(tableRowAnchor
					? {
							table_row: {
								document_id: tableRowAnchor.documentId,
								row_id: tableRowAnchor.rowId,
								row_number: tableRowAnchor.rowNumber
							}
						}
					: {})
			},
			guestCalendarWriteUser({ context, project, actorId })
		)
	};

	if (stateKey === 'done') {
		insertPayload.completed_at = new Date().toISOString();
	}

	const { data: atomicResult, error: atomicError } = await context.admin.rpc(
		context.parentChatProjectId
			? 'onto_chat_create_subproject_task'
			: 'onto_task_create_with_relationships_atomic',
		{
			...(context.parentChatProjectId
				? {
						p_parent_project_id: context.parentChatProjectId,
						...(tableRowAnchor ? { p_table_row: tableRowAnchor } : {})
					}
				: {}),
			p_task: insertPayload as Json,
			p_relationship_plan: relationshipPlan as Json,
			p_sync_assignees: assignees.hasInput,
			p_assignee_actor_ids: assignees.hasInput ? assignees.assigneeActorIds : null,
			p_assigned_by_actor_id: assignees.hasInput ? actorId : null,
			p_source: 'manual',
			p_idempotency_key: context.downstreamIdempotencyKey ?? null
		}
	);
	if (atomicError?.message === 'chat_subproject_table_row_unavailable')
		throw new ExternalToolGatewayError(
			'VALIDATION_ERROR',
			'The selected table row is unavailable in the subproject. Nothing was saved.'
		);
	if (atomicError?.message === 'chat_subproject_access_changed')
		throw new ExternalToolGatewayError(
			'FORBIDDEN',
			'The subproject or its write access changed. Nothing was saved. Choose a destination before trying again.'
		);
	if (atomicError || !atomicResult) atomicTaskCreateError(atomicError);
	const atomic = atomicResult as AtomicTaskCreateResult;
	if (!atomic.task) atomicTaskCreateError(null);
	const task = atomic.task as Record<string, unknown>;
	if (task.project_id !== project.id) {
		throw new ExternalToolGatewayError(
			'CONFLICT',
			'Task idempotency key resolved outside the requested project'
		);
	}

	// A replayed create already linked its row the first time.
	const tableRowLinked = tableRowAnchor
		? context.parentChatProjectId
			? atomic.table_row_linked === true
			: atomic.idempotent_replay ||
				(await linkTaskToTableRow(context, {
					projectId: project.id,
					taskId: String(task.id),
					actorId,
					anchor: tableRowAnchor
				}))
		: null;

	let calendarReceipt: GatewayCalendarSyncReceipt = { calendar_sync: 'unchanged' };
	if (!atomic.idempotent_replay) {
		calendarReceipt = await syncCreatedTaskSideEffects({
			context,
			project,
			actorId,
			task,
			calendarSync,
			addedAssigneeActorIds: assignees.hasInput
				? (atomic.added_actor_ids ?? []).filter(
						(id): id is string => typeof id === 'string'
					)
				: undefined
		});
	} else if (calendarSync === 'none') {
		calendarReceipt = { calendar_sync: 'skipped' };
	}

	const responseTaskBase = { ...task };
	// The domain key is internal replay authority, not part of the public task
	// contract. The former direct-insert gateway did not expose this column.
	delete responseTaskBase.idempotency_key;
	let responseTask: Record<string, unknown> = { ...responseTaskBase, assignees: [] };
	// A fresh create inserts assignees only when asked (onto_task_create_atomic)
	// and no trigger adds any, so the read is needed only for requested
	// assignees or a replay of an earlier create.
	if (assignees.hasInput || atomic.idempotent_replay) {
		try {
			responseTask = {
				...responseTaskBase,
				assignees: await fetchGatewayTaskAssignees({
					admin: context.admin,
					projectId: project.id,
					taskId: String(task.id)
				})
			};
		} catch (assigneeError) {
			console.warn('[External Tool Gateway] Failed to enrich task assignees:', assigneeError);
		}
	}

	// The saved instant may be on the next UTC day. Report the destination
	// user's calendar date, including when replay returns an edited task.
	let subprojectDueDate: string | undefined;
	if (context.parentChatProjectId && typeof task.due_at === 'string') {
		const savedDue = new Date(task.due_at);
		if (Number.isFinite(savedDue.valueOf())) {
			const zone =
				civilTimezone ??
				context.timezone ??
				(await resolveUserCivilTimezone(context.admin, context.userId));
			subprojectDueDate = new Intl.DateTimeFormat('en-US', {
				year: 'numeric',
				month: 'long',
				day: 'numeric',
				timeZone: isValidIanaTimezone(zone) ? zone : 'UTC'
			}).format(savedDue);
		}
	}

	return {
		task: {
			...responseTask,
			...(subprojectDueDate ? { due_date_display: subprojectDueDate } : {}),
			project_name: project.name
		},
		...(tableRowAnchor
			? {
					table_row: {
						table_id: tableRowAnchor.documentId,
						row: rowHandle(tableRowAnchor.rowNumber),
						linked: tableRowLinked === true
					}
				}
			: {}),
		...calendarReceipt
	};
}

export async function updateTask(context: ToolExecutionContext, args: Record<string, unknown>) {
	return updateTaskAttempt(context, args, true);
}

async function updateTaskAttempt(
	context: ToolExecutionContext,
	args: Record<string, unknown>,
	canRetry: boolean
): Promise<Record<string, unknown>> {
	const taskId = args.task_id;
	if (typeof taskId !== 'string' || !isValidUUID(taskId)) {
		throw new ExternalToolGatewayError('VALIDATION_ERROR', 'task_id must be a valid UUID');
	}

	const visible = await loadVisibleProjects(context);
	if (visible.projects.length === 0) {
		throw new ExternalToolGatewayError('NOT_FOUND', 'Task not found');
	}

	const archivedAtUpdate = normalizeArchivedUpdate(args.archived);
	const calendarSync = normalizeCalendarSyncMode(args.calendar_sync);
	let existingTaskQuery = context.admin
		.from('onto_tasks')
		.select(
			'id, project_id, title, description, type_key, state_key, priority, start_at, due_at, start_date, due_date, completed_at, props, created_by, created_at, updated_at, archived_at, deleted_at'
		)
		.eq('id', taskId)
		.in(
			'project_id',
			visible.projects.map((project) => project.id)
		);
	if (archivedAtUpdate !== null) {
		existingTaskQuery = existingTaskQuery.is('archived_at', null);
	}
	if (typeof archivedAtUpdate === 'string') {
		existingTaskQuery = existingTaskQuery.is('deleted_at', null);
	}

	const { data: existingTask, error: existingTaskError } = await existingTaskQuery.maybeSingle();

	if (existingTaskError) {
		throw new ExternalToolGatewayError(
			'INTERNAL',
			existingTaskError.message || 'Failed to load task'
		);
	}

	// Restoring un-archives; it never brings back a deleted task that was not archived.
	if (
		!existingTask ||
		(archivedAtUpdate === null && existingTask.deleted_at && !existingTask.archived_at)
	) {
		throw new ExternalToolGatewayError('NOT_FOUND', 'Task not found');
	}

	const project = assertVisibleEntityProject(visible.projectMap, existingTask.project_id);
	assertProjectWriteAccess(project, context.scope);
	const actorId = await contextActorId(context);
	const assignees = await resolveGatewayTaskAssignees({
		admin: context.admin,
		projectId: project.id,
		projectOwnerActorId: project.owner_actor_id,
		args
	});
	const hasGoalInput = hasOwn(args, 'goal_id');
	const hasMilestoneInput = hasOwn(args, 'supporting_milestone_id');
	const goalId = hasGoalInput ? normalizeOptionalUuid(args.goal_id, 'goal_id') : undefined;
	const milestoneId = hasMilestoneInput
		? normalizeOptionalUuid(args.supporting_milestone_id, 'supporting_milestone_id')
		: undefined;
	const requiresAtomicRelationshipUpdate =
		assignees.hasInput || hasGoalInput || hasMilestoneInput;
	if (requiresAtomicRelationshipUpdate && archivedAtUpdate !== undefined) {
		throw new ExternalToolGatewayError(
			'VALIDATION_ERROR',
			'archived cannot be combined with task assignee or relationship updates'
		);
	}

	const updateData: Record<string, unknown> = {
		updated_at: new Date().toISOString()
	};
	let changedFieldCount = 0;
	const changedFields: string[] = [];

	if (args.title !== undefined) {
		updateData.title = requireTrimmedString(args.title, 'title');
		changedFieldCount += 1;
		changedFields.push('title');
	}

	if (args.description !== undefined) {
		if (args.description === null) {
			updateData.description = null;
		} else {
			updateData.description = toNullableText(
				requireTrimmedString(args.description, 'description', {
					allowEmpty: true
				})
			);
		}
		changedFieldCount += 1;
		changedFields.push('description');
	}

	if (args.type_key !== undefined) {
		updateData.type_key = requireTrimmedString(args.type_key, 'type_key');
		changedFieldCount += 1;
		changedFields.push('type_key');
	}

	if (args.priority !== undefined) {
		updateData.priority = normalizePriority(args.priority, 'priority', { allowNull: true });
		changedFieldCount += 1;
		changedFields.push('priority');
	}

	const civilTimezone = await resolveGatewayCivilTimezone(context, [args.start_at, args.due_at]);
	const startAt = normalizeOptionalDate(args.start_at, 'start_at', {
		boundary: 'start',
		timezone: civilTimezone
	});
	if (startAt !== undefined) {
		updateData.start_at = startAt;
		updateData.start_date = plainDateArg(args.start_at);
		changedFieldCount += 1;
		changedFields.push('start_at');
	}

	const dueAt = normalizeOptionalDate(args.due_at, 'due_at', {
		boundary: 'end',
		timezone: civilTimezone
	});
	if (dueAt !== undefined) {
		updateData.due_at = dueAt;
		updateData.due_date = plainDateArg(args.due_at);
		changedFieldCount += 1;
		changedFields.push('due_at');
	}

	const propsPatch = normalizeProps(args.props, 'props');
	if (args.props !== undefined || hasGoalInput || hasMilestoneInput) {
		const nextProps = {
			...((existingTask.props as Record<string, unknown> | null) ?? {}),
			...(propsPatch ?? {})
		};
		if (hasGoalInput) nextProps.goal_id = goalId ?? null;
		if (hasMilestoneInput) nextProps.supporting_milestone_id = milestoneId ?? null;
		updateData.props = nextProps;
	}
	const calendarUser =
		guestTaskCalendarUserId(existingTask) ??
		(existingTask.created_by === actorId
			? guestCalendarWriteUser({ context, project, actorId })
			: null);
	if (updateData.props !== undefined || calendarUser) {
		updateData.props = withGuestTaskCalendarUser(
			updateData.props ?? existingTask.props,
			calendarUser
		);
	}
	if (args.props !== undefined) {
		changedFieldCount += 1;
		changedFields.push('props');
	}
	syncLegacyDescriptionMirror(existingTask, updateData, propsPatch);
	if (reconcileLegacyTaskEstimate(existingTask, updateData)) {
		changedFieldCount += 1;
		changedFields.push('description');
	}
	if (hasGoalInput) {
		changedFieldCount += 1;
		changedFields.push('goal_id');
	}
	if (hasMilestoneInput) {
		changedFieldCount += 1;
		changedFields.push('supporting_milestone_id');
	}
	if (assignees.hasInput) {
		changedFieldCount += 1;
		changedFields.push('assignees');
	}

	if (args.state_key !== undefined) {
		const normalizedStateInput = requireTrimmedString(args.state_key, 'state_key');
		const normalizedState = normalizeTaskStateInput(normalizedStateInput);
		if (!normalizedState) {
			throw new ExternalToolGatewayError(
				'VALIDATION_ERROR',
				'state_key must be one of: todo, in_progress, blocked, done'
			);
		}

		updateData.state_key = normalizedState;
		if (existingTask.state_key !== 'done' && normalizedState === 'done') {
			updateData.completed_at = new Date().toISOString();
		} else if (existingTask.state_key === 'done' && normalizedState !== 'done') {
			updateData.completed_at = null;
		}
		changedFieldCount += 1;
		changedFields.push('state_key');
	}

	if (archivedAtUpdate !== undefined) {
		// The board's canonical archive (20260924190350): deleted_at and archived_at
		// move together, so every reader that hides deleted rows hides archived ones.
		updateData.archived_at = archivedAtUpdate;
		updateData.deleted_at = archivedAtUpdate;
		changedFieldCount += 1;
		changedFields.push('archived');
	}

	if (changedFieldCount === 0) {
		throw new ExternalToolGatewayError(
			'VALIDATION_ERROR',
			'At least one writable task field is required'
		);
	}

	const noEffect = detectNoEffectTaskUpdate(
		existingTask as Record<string, unknown>,
		updateData,
		changedFields
	);
	if (noEffect.noEffect) {
		throw new ExternalToolGatewayError(
			'VALIDATION_ERROR',
			`No-effect update: every supplied field (${noEffect.comparedFields.join(', ')}) already matches task "${noEffect.taskTitle ?? taskId}" — nothing changed. ` +
				'Include a field whose value actually differs; for a reschedule set due_at (or start_at) to the new ISO 8601 datetime.'
		);
	}

	let data: Record<string, unknown>;
	let addedAssigneeActorIds: string[] = [];
	if (requiresAtomicRelationshipUpdate) {
		const connections: ConnectionRef[] = [
			...(goalId ? [{ kind: 'goal' as const, id: goalId }] : []),
			...(milestoneId
				? [
						{
							kind: 'milestone' as const,
							id: milestoneId,
							rel: 'targets_milestone' as const
						}
					]
				: [])
		];
		let relationshipPlan: Awaited<ReturnType<typeof prepareRelationshipMutationPlan>> | null =
			null;
		if (hasGoalInput || hasMilestoneInput) {
			try {
				if (connections.length > 0) {
					await assertEntityRefsInProject({
						supabase: context.admin,
						projectId: project.id,
						refs: connections,
						allowProject: true
					});
				}
				relationshipPlan = await prepareRelationshipMutationPlan({
					supabase: context.admin,
					projectId: project.id,
					entity: { kind: 'task', id: taskId },
					connections,
					options: {
						mode: 'replace',
						explicitKinds: [
							...(hasGoalInput ? (['goal'] as const) : []),
							...(hasMilestoneInput ? (['milestone'] as const) : [])
						],
						skipContainment: !hasGoalInput && hasMilestoneInput,
						// Setting a goal or milestone keeps the task's plan.
						onlyReplaceKinds: [
							...(hasGoalInput ? (['goal'] as const) : []),
							...(hasMilestoneInput ? (['milestone'] as const) : [])
						]
					},
					referencesValidated: true
				});
			} catch (error) {
				relationshipPlanningError(error);
			}
		}

		const { data: atomicResult, error: atomicError } = await context.admin.rpc(
			'onto_task_update_with_relationships_atomic',
			{
				p_task_id: taskId,
				p_updates: {
					...updateData,
					...(updateData.props !== undefined
						? { _expected_updated_at: existingTask.updated_at }
						: {})
				} as Json,
				p_sync_assignees: assignees.hasInput,
				p_assignee_actor_ids: assignees.hasInput ? assignees.assigneeActorIds : null,
				p_assigned_by_actor_id: assignees.hasInput ? actorId : null,
				p_relationship_plan: relationshipPlan as Json | null,
				p_source: 'manual'
			}
		);
		if (
			atomicError?.code === '40001' &&
			atomicError.message === 'task_props_version_conflict'
		) {
			if (canRetry) return updateTaskAttempt(context, args, false);
			throw new ExternalToolGatewayError(
				'CONFLICT',
				'The task changed while saving props. Read it again and retry.'
			);
		}
		if (atomicError || !atomicResult) atomicTaskUpdateError(atomicError);
		const result = atomicResult as AtomicTaskUpdateResult;
		if (!result.task) atomicTaskUpdateError(null);
		data = result.task;
		addedAssigneeActorIds = Array.isArray(result.added_actor_ids)
			? result.added_actor_ids.filter((id): id is string => typeof id === 'string')
			: [];
	} else {
		let updateQuery = context.admin.from('onto_tasks').update(updateData).eq('id', taskId);
		// Full props replacements must be derived from the version we save over.
		const guardsProps = updateData.props !== undefined;
		if (guardsProps) updateQuery = updateQuery.eq('updated_at', existingTask.updated_at);
		const { data: updatedTask, error } = await updateQuery
			.select(
				'id, project_id, title, description, type_key, state_key, priority, start_at, due_at, start_date, due_date, completed_at, props, created_at, updated_at, archived_at'
			)
			.single();

		if (guardsProps && (!error || error.code === 'PGRST116') && !updatedTask) {
			if (canRetry) return updateTaskAttempt(context, args, false);
			throw new ExternalToolGatewayError(
				'CONFLICT',
				'The task changed while saving props. Read it again and retry.'
			);
		}

		if (error || !updatedTask) {
			// This single update is the op's only write.
			throw new ExternalToolGatewayError(
				'INTERNAL',
				error?.message || 'Failed to update task',
				rolledBackWriteDetails(error)
			);
		}
		data = updatedTask as Record<string, unknown>;
	}

	const calendarReceipt = await syncUpdatedTaskSideEffects({
		context,
		project,
		actorId,
		existingTask: existingTask as Record<string, unknown>,
		updatedTask: data as Record<string, unknown>,
		changedArgs: args,
		calendarSync,
		addedAssigneeActorIds: assignees.hasInput ? addedAssigneeActorIds : undefined
	});

	let responseTask: Record<string, unknown> = data;
	if (requiresAtomicRelationshipUpdate) {
		try {
			responseTask = {
				...data,
				assignees: await fetchGatewayTaskAssignees({
					admin: context.admin,
					projectId: project.id,
					taskId
				})
			};
		} catch (assigneeError) {
			console.warn('[External Tool Gateway] Failed to enrich task assignees:', assigneeError);
			responseTask = { ...data, assignees: [] };
		}
	}

	const fieldChanges = buildFieldChanges(existingTask as Record<string, unknown>, data);
	return {
		task: {
			...responseTask,
			project_name: project.name
		},
		...calendarReceipt,
		// Before → after for the chat's step card (tasker 155).
		...(fieldChanges.length ? { field_changes: fieldChanges } : {})
	};
}

/**
 * Legacy-compatible guard for scalar task echoes. Props/archival updates skip
 * this comparison because their deep/derived semantics can create real work.
 */
export function detectNoEffectTaskUpdate(
	existingTask: Record<string, unknown>,
	updateData: Record<string, unknown>,
	changedFields: readonly string[]
): { noEffect: boolean; comparedFields: string[]; taskTitle?: string } {
	const comparableFields = new Set([
		'title',
		'description',
		'type_key',
		'state_key',
		'priority',
		'start_at',
		'due_at'
	]);
	if (
		changedFields.length === 0 ||
		!changedFields.every((field) => comparableFields.has(field))
	) {
		return { noEffect: false, comparedFields: [] };
	}

	const dateFields = new Set(['start_at', 'due_at']);
	const matchesCurrent = changedFields.every((field) => {
		const supplied = updateData[field];
		const current = existingTask[field];
		if (supplied === null || supplied === undefined) {
			return current === null || current === undefined;
		}
		if (dateFields.has(field) && typeof supplied === 'string') {
			const suppliedMs = Date.parse(supplied);
			const currentMs = typeof current === 'string' ? Date.parse(current) : Number.NaN;
			if (Number.isFinite(suppliedMs) || Number.isFinite(currentMs)) {
				return suppliedMs === currentMs;
			}
		}
		if (typeof supplied === 'string' && typeof current === 'string') {
			return supplied.trim() === current.trim();
		}
		return supplied === current;
	});

	return {
		noEffect: matchesCurrent,
		comparedFields: [...changedFields],
		taskTitle: typeof existingTask.title === 'string' ? existingTask.title : undefined
	};
}

/**
 * Older tasks carry a props.description copy. The UI falls back to it when the
 * column is empty and agents read both, so a description edit must not leave
 * the old text behind in the copy (tasker 98: a reviewer demanded both be
 * edited). An explicit props.description from the caller wins.
 */
export function syncLegacyDescriptionMirror(
	existingTask: { props?: unknown },
	updateData: Record<string, unknown>,
	propsPatch: Record<string, unknown> | null | undefined
): void {
	if (!Object.prototype.hasOwnProperty.call(updateData, 'description')) return;
	const existingProps = (existingTask.props as Record<string, unknown> | null) ?? {};
	if (typeof existingProps.description !== 'string') return;
	if (propsPatch && Object.prototype.hasOwnProperty.call(propsPatch, 'description')) return;
	const nextProps = {
		...((updateData.props as Record<string, unknown> | undefined) ?? existingProps)
	};
	if (typeof updateData.description === 'string' && updateData.description) {
		nextProps.description = updateData.description;
	} else {
		delete nextProps.description;
	}
	updateData.props = nextProps;
}
