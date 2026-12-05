// packages/shared-agent-ops/src/gateway/op-execution-gateway.activity.ts
//
// Activity context and task write side effects for gateway mutations.
import {
	logCreateAsync,
	logUpdateAsync,
	type ActivityLogActorContext
} from '../ops/async-activity-logger';
import { guestCalendarWriteUser } from '../calendar/guest-task-calendar';
import {
	notifyEntityMentionsAdded,
	resolveEntityMentionUserIds
} from '../ops/entity-mention-notification.service';
import { notifyTaskAssignmentAdded } from '../ops/task-assignment-notification.service';
import type { OntologyProjectSummary } from '../ontology/ontology-projects.service';
import type { GatewayCalendarSyncMode } from './op-execution-gateway.normalization';
import {
	asTaskEventSyncSummary,
	type TaskCalendarEventReceipt,
	type TaskEventRemovalOutcome,
	type ToolExecutionContext
} from './op-execution-gateway.types';

/**
 * What the calendar side of a task write actually did, reported verbatim in the
 * tool receipt. Before this existed a receipt built from the task row alone let
 * the chat truthfully say "no event was created" while an event had just been
 * created and queued for Google sync.
 */
export type GatewayCalendarSyncReceipt = {
	/**
	 * synced   - sync ran; `calendar_events` lists the resulting events.
	 * skipped  - caller passed calendar_sync: 'none'; nothing was created/queued.
	 * unchanged- no field changed that requires event reconciliation.
	 * failed   - sync ran and threw; the task write still committed.
	 */
	calendar_sync: 'synced' | 'skipped' | 'unchanged' | 'failed';
	calendar_events?: TaskCalendarEventReceipt[];
	removed_calendar_event_count?: number;
	/** Archive: what happened to each of the task's calendar events. */
	calendar_event_outcomes?: TaskEventRemovalOutcome[];
	/** Restore: how many events went back (in BuildOS and on calendars). */
	restored_calendar_event_count?: number;
};

const EVENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `calendar_events: { <event id>: 'delete' | 'keep' }`; anything else is dropped. */
export function normalizeCalendarEventChoices(
	value: unknown
): Record<string, 'delete' | 'keep'> | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
	const out: Record<string, 'delete' | 'keep'> = {};
	for (const [eventId, choice] of Object.entries(value as Record<string, unknown>)) {
		if (EVENT_ID.test(eventId) && (choice === 'delete' || choice === 'keep'))
			out[eventId] = choice;
	}
	return Object.keys(out).length ? out : undefined;
}

function syncedReceipt(result: unknown): GatewayCalendarSyncReceipt {
	const summary = asTaskEventSyncSummary(result);
	if (!summary) return { calendar_sync: 'synced', calendar_events: [] };
	return {
		calendar_sync: 'synced',
		calendar_events: summary.events,
		...(summary.removed_event_count > 0
			? { removed_calendar_event_count: summary.removed_event_count }
			: {})
	};
}

export function getExternalAgentActivityContext(
	context: ToolExecutionContext
): ActivityLogActorContext | undefined {
	if (
		!context.callerId &&
		!context.callSessionId &&
		!context.agentRunId &&
		!context.changeChannel
	) {
		return undefined;
	}

	return {
		externalAgentCallerId: context.callerId ?? null,
		agentCallSessionId: context.callSessionId ?? null,
		// Who the change came through (2026-12-04): the run it belongs to, and the
		// channel a worker or a person's click names outright.
		agentRunId: context.agentRunId ?? null,
		changeChannel: context.changeChannel ?? null
	};
}

export async function syncCreatedTaskSideEffects(params: {
	context: ToolExecutionContext;
	project: OntologyProjectSummary;
	actorId: string;
	task: Record<string, unknown>;
	addedAssigneeActorIds?: string[];
	/** 'none' suppresses every calendar side effect for this write. */
	calendarSync?: GatewayCalendarSyncMode;
}): Promise<GatewayCalendarSyncReceipt> {
	const actorDisplayName = 'BuildOS agent';
	const mentionUserIds = await resolveEntityMentionUserIds({
		supabase: params.context.admin,
		projectId: params.project.id,
		projectOwnerActorId: params.project.owner_actor_id,
		actorUserId: params.context.userId,
		nextTextValues: [
			typeof params.task.title === 'string' ? params.task.title : null,
			typeof params.task.description === 'string' ? params.task.description : null
		]
	});

	let assignmentRecipientUserIds: string[] = [];
	if (params.addedAssigneeActorIds) {
		const { recipientUserIds } = await notifyTaskAssignmentAdded({
			supabase: params.context.admin,
			projectId: params.project.id,
			projectName: params.project.name,
			taskId: String(params.task.id),
			taskTitle: typeof params.task.title === 'string' ? params.task.title : 'Task',
			actorUserId: params.context.userId,
			actorDisplayName,
			addedAssigneeActorIds: params.addedAssigneeActorIds,
			coalescedMentionUserIds: mentionUserIds
		});
		assignmentRecipientUserIds = recipientUserIds;
	}

	await notifyEntityMentionsAdded({
		supabase: params.context.admin,
		projectId: params.project.id,
		projectName: params.project.name,
		entityType: 'task',
		entityId: String(params.task.id),
		entityTitle: typeof params.task.title === 'string' ? params.task.title : null,
		actorUserId: params.context.userId,
		actorDisplayName,
		mentionedUserIds: mentionUserIds,
		skipUserIds: assignmentRecipientUserIds,
		source: 'agent_ping'
	});

	let calendarReceipt: GatewayCalendarSyncReceipt =
		params.calendarSync === 'none'
			? { calendar_sync: 'skipped' }
			: { calendar_sync: 'unchanged' };

	if (params.calendarSync !== 'none' && params.context.taskSync) {
		try {
			const syncResult = await params.context.taskSync.syncTaskEvents(
				params.context.userId,
				params.actorId,
				params.task as any,
				{
					...(guestCalendarWriteUser(params)
						? { calendarSyncUserId: params.context.userId }
						: {}),
					activityLog: {
						changeSource: 'agent_call',
						actorContext: getExternalAgentActivityContext(params.context)
					}
				}
			);
			calendarReceipt = syncedReceipt(syncResult);
		} catch (eventError) {
			calendarReceipt = { calendar_sync: 'failed' };
			console.warn(
				'[External Tool Gateway] Failed to sync task events on create:',
				eventError
			);
		}
	}

	await logCreateAsync(
		params.context.admin,
		params.project.id,
		'task',
		String(params.task.id),
		{
			title: params.task.title,
			type_key: params.task.type_key,
			state_key: params.task.state_key
		},
		params.context.userId,
		'agent_call',
		params.context.chatSessionId,
		getExternalAgentActivityContext(params.context)
	);

	return calendarReceipt;
}

export async function syncUpdatedTaskSideEffects(params: {
	context: ToolExecutionContext;
	project: OntologyProjectSummary;
	actorId: string;
	existingTask: Record<string, unknown>;
	updatedTask: Record<string, unknown>;
	changedArgs: Record<string, unknown>;
	addedAssigneeActorIds?: string[];
	/** 'none' suppresses every calendar side effect for this write. */
	calendarSync?: GatewayCalendarSyncMode;
}): Promise<GatewayCalendarSyncReceipt> {
	const isTransitioningToDone =
		params.changedArgs.state_key !== undefined &&
		params.existingTask.state_key !== 'done' &&
		params.updatedTask.state_key === 'done';
	const isTransitioningFromDone =
		params.changedArgs.state_key !== undefined &&
		params.existingTask.state_key === 'done' &&
		params.updatedTask.state_key !== 'done';
	const hasSchedulingEdit =
		params.changedArgs.start_at !== undefined || params.changedArgs.due_at !== undefined;
	const shouldSyncFromTitleEdit =
		params.changedArgs.title !== undefined && !isTransitioningFromDone;
	const isArchiving =
		params.changedArgs.archived === true && Boolean(params.updatedTask.archived_at);
	const isRestoring =
		params.changedArgs.archived === false &&
		Boolean(params.existingTask.archived_at) &&
		!params.updatedTask.archived_at;
	const shouldSyncEvents =
		shouldSyncFromTitleEdit || hasSchedulingEdit || isTransitioningToDone || isArchiving;
	const taskSync = params.context.taskSync;

	let calendarReceipt: GatewayCalendarSyncReceipt =
		params.calendarSync === 'none'
			? { calendar_sync: 'skipped' }
			: { calendar_sync: 'unchanged' };

	if (isArchiving && taskSync?.archiveTaskEvents) {
		// The app's rule: whoever created an event owns it. calendar_sync 'none' keeps every
		// event on every calendar (only unlinked from the archived task).
		try {
			const outcomes = await taskSync.archiveTaskEvents({
				userId: params.context.userId,
				actorId: params.actorId,
				taskId: String(params.updatedTask.id),
				removedAt: String(params.updatedTask.archived_at),
				choices: normalizeCalendarEventChoices(params.changedArgs.calendar_events),
				keepAll: params.calendarSync === 'none'
			});
			calendarReceipt = {
				calendar_sync: params.calendarSync === 'none' ? 'skipped' : 'synced',
				calendar_event_outcomes: outcomes
			};
		} catch (eventError) {
			calendarReceipt = { calendar_sync: 'failed' };
			console.warn('[External Tool Gateway] Failed to archive task events:', eventError);
		}
	} else if (isRestoring && taskSync?.restoreTaskEvents) {
		try {
			const restored = await taskSync.restoreTaskEvents({
				userId: params.context.userId,
				taskId: String(params.updatedTask.id),
				removedAt: String(params.existingTask.archived_at)
			});
			calendarReceipt = { calendar_sync: 'synced', restored_calendar_event_count: restored };
		} catch (eventError) {
			calendarReceipt = { calendar_sync: 'failed' };
			console.warn('[External Tool Gateway] Failed to restore task events:', eventError);
		}
	} else if (params.calendarSync !== 'none' && shouldSyncEvents && taskSync) {
		try {
			const syncResult = await taskSync.syncTaskEvents(
				params.context.userId,
				params.actorId,
				params.updatedTask as any,
				{
					...(guestCalendarWriteUser(params)
						? { calendarSyncUserId: params.context.userId }
						: {}),
					activityLog: {
						changeSource: 'agent_call',
						actorContext: getExternalAgentActivityContext(params.context)
					}
				}
			);
			calendarReceipt = syncedReceipt(syncResult);
		} catch (eventError) {
			calendarReceipt = { calendar_sync: 'failed' };
			console.warn(
				'[External Tool Gateway] Failed to sync task events on update:',
				eventError
			);
		}
	}

	const actorDisplayName = 'BuildOS agent';
	const mentionUserIds = await resolveEntityMentionUserIds({
		supabase: params.context.admin,
		projectId: params.project.id,
		projectOwnerActorId: params.project.owner_actor_id,
		actorUserId: params.context.userId,
		nextTextValues: [
			typeof params.updatedTask.title === 'string' ? params.updatedTask.title : null,
			typeof params.updatedTask.description === 'string'
				? params.updatedTask.description
				: null
		],
		previousTextValues: [
			typeof params.existingTask.title === 'string' ? params.existingTask.title : null,
			typeof params.existingTask.description === 'string'
				? params.existingTask.description
				: null
		]
	});
	let assignmentRecipientUserIds: string[] = [];

	if (params.addedAssigneeActorIds) {
		const { recipientUserIds } = await notifyTaskAssignmentAdded({
			supabase: params.context.admin,
			projectId: params.project.id,
			projectName: params.project.name,
			taskId: String(params.updatedTask.id),
			taskTitle:
				typeof params.updatedTask.title === 'string' ? params.updatedTask.title : 'Task',
			actorUserId: params.context.userId,
			actorDisplayName,
			addedAssigneeActorIds: params.addedAssigneeActorIds,
			coalescedMentionUserIds: mentionUserIds
		});
		assignmentRecipientUserIds = recipientUserIds;
	}

	await notifyEntityMentionsAdded({
		supabase: params.context.admin,
		projectId: params.project.id,
		projectName: params.project.name,
		entityType: 'task',
		entityId: String(params.updatedTask.id),
		entityTitle: typeof params.updatedTask.title === 'string' ? params.updatedTask.title : null,
		actorUserId: params.context.userId,
		actorDisplayName,
		mentionedUserIds: mentionUserIds,
		skipUserIds: assignmentRecipientUserIds,
		source: 'agent_ping'
	});

	await logUpdateAsync(
		params.context.admin,
		params.project.id,
		'task',
		String(params.updatedTask.id),
		{
			title: params.existingTask.title,
			state_key: params.existingTask.state_key,
			props: params.existingTask.props,
			// Lets the logger mark an archive or restore (archived_at flipped).
			archived_at: params.existingTask.archived_at ?? null
		},
		{
			title: params.updatedTask.title,
			state_key: params.updatedTask.state_key,
			props: params.updatedTask.props,
			archived_at: params.updatedTask.archived_at ?? null
		},
		params.context.userId,
		'agent_call',
		params.context.chatSessionId,
		getExternalAgentActivityContext(params.context)
	);

	return calendarReceipt;
}
