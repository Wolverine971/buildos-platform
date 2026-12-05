// packages/shared-agent-ops/src/ops/async-activity-logger.ts
//
// Core async activity logging extracted from apps/web (R2). Takes a supabase client
// + plain params; no Request/SvelteKit coupling. The getChangeSourceFromRequest /
// getChatSessionIdFromRequest helpers stay web-side.
/**
 * Async Activity Logger - Non-blocking activity logging utility
 *
 * This module provides a fire-and-forget-compatible pattern for logging activity
 * changes to the onto_project_logs table. Callers may ignore the returned
 * promise for non-blocking behavior, or await it when the log must be attempted
 * before the request completes.
 *
 * Usage:
 * ```ts
 * import { logActivityAsync } from '@buildos/shared-agent-ops';
 *
 * // Fire and forget - doesn't block the main thread
 * logActivityAsync(supabase, {
 *   projectId: 'project-123',
 *   entityType: 'task',
 *   entityId: 'task-456',
 *   action: 'created',
 *   afterData: { title: 'New Task' },
 *   changedBy: userId,
 *   changeSource: 'form'
 * });
 * ```
 *
 * @see /apps/web/src/lib/services/project-activity-log.service.ts
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@buildos/shared-types';
import {
	archiveChangeBetween,
	inferProjectLogChannel,
	PROJECT_LOG_ARCHIVE_CHANGE_KEY,
	type ProjectLogEntityType,
	type ProjectLogAction,
	type ProjectLogChangeChannel,
	type ProjectLogChangeSource
} from '@buildos/shared-types';

// =============================================================================
// Types
// =============================================================================

export interface ActivityLogParams {
	projectId: string;
	entityType: ProjectLogEntityType;
	entityId: string;
	action: ProjectLogAction;
	beforeData?: Record<string, unknown> | null;
	afterData?: Record<string, unknown> | null;
	changedBy: string;
	changedByActorId?: string | null;
	changeSource?: ProjectLogChangeSource;
	chatSessionId?: string;
	externalAgentCallerId?: string | null;
	agentCallSessionId?: string | null;
	/**
	 * Who the change came through. Set it where the ids below cannot tell: BuildOS's
	 * own workers, and a person's click that runs through the agent write path.
	 * Otherwise it is worked out from the ids and the source (inferProjectLogChannel).
	 */
	changeChannel?: ProjectLogChangeChannel | null;
	/** The background run the change came from. */
	agentRunId?: string | null;
}

export interface BulkActivityLogParams {
	logs: ActivityLogParams[];
}

export interface ActivityLogActorContext {
	changedByActorId?: string | null;
	externalAgentCallerId?: string | null;
	agentCallSessionId?: string | null;
	changeChannel?: ProjectLogChangeChannel | null;
	agentRunId?: string | null;
}

/**
 * The two columns that say who a change came through (2026-12-04). Stored at write
 * time so no reader has to guess. A channel that cannot be told stays null.
 */
function channelColumns(params: ActivityLogParams): {
	change_channel: ProjectLogChangeChannel | null;
	agent_run_id: string | null;
} {
	const agentRunId = params.agentRunId ?? null;
	return {
		change_channel: inferProjectLogChannel({
			change_channel: params.changeChannel ?? null,
			change_source: params.changeSource ?? null,
			chat_session_id: params.chatSessionId ?? null,
			external_agent_caller_id: params.externalAgentCallerId ?? null,
			agent_run_id: agentRunId
		}),
		agent_run_id: agentRunId
	};
}

// =============================================================================
// Core Async Logging Functions
// =============================================================================

/**
 * Log a single activity change asynchronously.
 *
 * Errors are logged to console but do not throw. Ignore the returned promise for
 * fire-and-forget behavior, or await it to ensure the insert attempt completes.
 *
 * @param supabase - Supabase client
 * @param params - Activity log parameters
 */
export function logActivityAsync(
	supabase: SupabaseClient<Database>,
	params: ActivityLogParams
): Promise<void> {
	return performLogInsert(supabase, params).catch((error) => {
		console.error('[AsyncActivityLogger] Failed to log activity:', error, {
			entityType: params.entityType,
			entityId: params.entityId,
			action: params.action
		});
	});
}

/**
 * Log multiple activity changes asynchronously.
 *
 * Errors are logged to console but do not throw. Ignore the returned promise for
 * fire-and-forget behavior, or await it to ensure the insert attempt completes.
 *
 * @param supabase - Supabase client
 * @param params - Bulk activity log parameters
 */
export function logActivitiesAsync(
	supabase: SupabaseClient<Database>,
	params: BulkActivityLogParams
): Promise<void> {
	if (params.logs.length === 0) return Promise.resolve();

	return performBulkLogInsert(supabase, params.logs).catch((error) => {
		console.error('[AsyncActivityLogger] Failed to log bulk activities:', error, {
			count: params.logs.length
		});
	});
}

// =============================================================================
// Internal Implementation
// =============================================================================

/**
 * after_data, marked as an archive or restore when the before/after snapshots
 * both carry `archived_at` and it flipped. A caller's own marker wins.
 */
function afterDataWithArchiveChange(params: ActivityLogParams): Record<string, unknown> | null {
	const after = params.afterData ?? null;
	if (after && PROJECT_LOG_ARCHIVE_CHANGE_KEY in after) return after;
	const change = archiveChangeBetween(params.beforeData, after);
	return change && after ? { ...after, [PROJECT_LOG_ARCHIVE_CHANGE_KEY]: change } : after;
}

async function performLogInsert(
	supabase: SupabaseClient<Database>,
	params: ActivityLogParams
): Promise<void> {
	// Use any to bypass Supabase's strict type inference issues
	// The structure is correct and matches onto_project_logs schema
	const insertData = {
		project_id: params.projectId,
		entity_type: params.entityType,
		entity_id: params.entityId,
		action: params.action,
		before_data: params.beforeData ?? null,
		after_data: afterDataWithArchiveChange(params),
		changed_by: params.changedBy,
		changed_by_actor_id: params.changedByActorId ?? null,
		external_agent_caller_id: params.externalAgentCallerId ?? null,
		agent_call_session_id: params.agentCallSessionId ?? null,
		change_source: params.changeSource ?? null,
		chat_session_id: params.chatSessionId ?? null,
		...channelColumns(params)
	};

	const { error } = await supabase.from('onto_project_logs').insert(insertData as any);

	if (error) {
		throw error;
	}
}

async function performBulkLogInsert(
	supabase: SupabaseClient<Database>,
	logs: ActivityLogParams[]
): Promise<void> {
	// Use any to bypass Supabase's strict type inference issues
	// The structure is correct and matches onto_project_logs schema
	const insertData = logs.map((log) => ({
		project_id: log.projectId,
		entity_type: log.entityType,
		entity_id: log.entityId,
		action: log.action,
		before_data: log.beforeData ?? null,
		after_data: afterDataWithArchiveChange(log),
		changed_by: log.changedBy,
		changed_by_actor_id: log.changedByActorId ?? null,
		external_agent_caller_id: log.externalAgentCallerId ?? null,
		agent_call_session_id: log.agentCallSessionId ?? null,
		change_source: log.changeSource ?? null,
		chat_session_id: log.chatSessionId ?? null,
		...channelColumns(log)
	}));

	const { error } = await supabase.from('onto_project_logs').insert(insertData as any);

	if (error) {
		throw error;
	}
}

// =============================================================================
// Convenience Functions for Common Operations
// =============================================================================

/**
 * Log entity creation asynchronously
 */
export function logCreateAsync(
	supabase: SupabaseClient<Database>,
	projectId: string,
	entityType: ProjectLogEntityType,
	entityId: string,
	entityData: Record<string, unknown>,
	changedBy: string,
	changeSource?: ProjectLogChangeSource,
	chatSessionId?: string,
	actorContext?: ActivityLogActorContext
): Promise<void> {
	return logActivityAsync(supabase, {
		projectId,
		entityType,
		entityId,
		action: 'created',
		beforeData: null,
		afterData: entityData,
		changedBy,
		changedByActorId: actorContext?.changedByActorId,
		changeSource,
		chatSessionId,
		externalAgentCallerId: actorContext?.externalAgentCallerId,
		agentCallSessionId: actorContext?.agentCallSessionId,
		changeChannel: actorContext?.changeChannel,
		agentRunId: actorContext?.agentRunId
	});
}

/**
 * Log entity update asynchronously
 */
export function logUpdateAsync(
	supabase: SupabaseClient<Database>,
	projectId: string,
	entityType: ProjectLogEntityType,
	entityId: string,
	beforeData: Record<string, unknown>,
	afterData: Record<string, unknown>,
	changedBy: string,
	changeSource?: ProjectLogChangeSource,
	chatSessionId?: string,
	actorContext?: ActivityLogActorContext
): Promise<void> {
	return logActivityAsync(supabase, {
		projectId,
		entityType,
		entityId,
		action: 'updated',
		beforeData,
		afterData,
		changedBy,
		changedByActorId: actorContext?.changedByActorId,
		changeSource,
		chatSessionId,
		externalAgentCallerId: actorContext?.externalAgentCallerId,
		agentCallSessionId: actorContext?.agentCallSessionId,
		changeChannel: actorContext?.changeChannel,
		agentRunId: actorContext?.agentRunId
	});
}

/**
 * Log entity deletion asynchronously
 */
export function logDeleteAsync(
	supabase: SupabaseClient<Database>,
	projectId: string,
	entityType: ProjectLogEntityType,
	entityId: string,
	entityData: Record<string, unknown>,
	changedBy: string,
	changeSource?: ProjectLogChangeSource,
	chatSessionId?: string,
	actorContext?: ActivityLogActorContext
): Promise<void> {
	return logActivityAsync(supabase, {
		projectId,
		entityType,
		entityId,
		action: 'deleted',
		beforeData: entityData,
		afterData: null,
		changedBy,
		changedByActorId: actorContext?.changedByActorId,
		changeSource,
		chatSessionId,
		externalAgentCallerId: actorContext?.externalAgentCallerId,
		agentCallSessionId: actorContext?.agentCallSessionId,
		changeChannel: actorContext?.changeChannel,
		agentRunId: actorContext?.agentRunId
	});
}

/**
 * Log an archive. The row stays a `deleted` action (an archived item is hidden
 * like a deleted one, and readers that ignore the marker keep treating it so),
 * with `after_data.archive_change: 'archived'` so feeds can say "archived".
 */
export function logArchiveAsync(
	supabase: SupabaseClient<Database>,
	projectId: string,
	entityType: ProjectLogEntityType,
	entityId: string,
	entityData: Record<string, unknown>,
	changedBy: string,
	changeSource?: ProjectLogChangeSource,
	chatSessionId?: string,
	actorContext?: ActivityLogActorContext
): Promise<void> {
	return logActivityAsync(supabase, {
		projectId,
		entityType,
		entityId,
		action: 'deleted',
		beforeData: entityData,
		afterData: { ...entityData, [PROJECT_LOG_ARCHIVE_CHANGE_KEY]: 'archived' },
		changedBy,
		changedByActorId: actorContext?.changedByActorId,
		changeSource,
		chatSessionId,
		externalAgentCallerId: actorContext?.externalAgentCallerId,
		agentCallSessionId: actorContext?.agentCallSessionId,
		changeChannel: actorContext?.changeChannel,
		agentRunId: actorContext?.agentRunId
	});
}
