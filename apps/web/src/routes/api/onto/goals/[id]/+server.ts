// apps/web/src/routes/api/onto/goals/[id]/+server.ts
/**
 * Goal CRUD API Endpoints (GET, PATCH, DELETE)
 *
 * Handles read, update, and delete operations for goals in the ontology system.
 *
 * Documentation:
 * - Ontology System: /apps/web/docs/features/ontology/README.md
 * - Data Models: /apps/web/docs/features/ontology/DATA_MODELS.md
 * - Implementation: /apps/web/docs/features/ontology/IMPLEMENTATION_SUMMARY.md
 * - API Patterns: /apps/web/docs/technical/api/PATTERNS.md
 *
 * GET /api/onto/goals/[id]:
 * - Returns goal with template and FSM information
 * - Includes project ownership verification
 *
 * PATCH /api/onto/goals/[id]:
 * - Updates goal properties (name, description, priority, target_date)
 * - Maintains props object integrity
 *
 * DELETE /api/onto/goals/[id]:
 * - Removes goal and associated edges
 * - Verifies ownership before deletion
 *
 * Related Files:
 * - UI Component: /apps/web/src/lib/components/ontology/GoalEditModal.svelte
 * - Create Endpoint: /apps/web/src/routes/api/onto/goals/create/+server.ts
 * - Database: onto_goals, onto_edges tables
 *
 * Security:
 * - Uses locals.supabase for RLS enforcement
 * - Actor-based authorization
 * - Project ownership verification
 */
import type { RequestHandler } from './$types';
import type { Database, Json } from '@buildos/shared-types';
import { ApiResponse } from '$lib/utils/api-response';
import { jsonObjectSchema, parseJsonRequest } from '$lib/utils/request-validation';
import {
	logUpdateAsync,
	logArchiveAsync,
	logDeleteAsync,
	getChangeSourceFromRequest,
	getChatSessionIdFromRequest
} from '$lib/services/async-activity-logger';
import {
	notifyEntityMentionsAdded,
	resolveEntityMentionUserIds
} from '$lib/server/entity-mention-notification.service';
import { GOAL_STATES } from '$lib/types/onto';
import {
	assertEntityRefsInProject,
	AutoOrganizeError,
	prepareRelationshipMutationPlan,
	relationshipMutationErrorFromDatabase
} from '$lib/services/ontology/auto-organizer.service';
import type { ConnectionRef } from '$lib/services/ontology/relationship-resolver';
import { logOntologyApiError } from '../../shared/error-logging';
import {
	needsCivilTimezone,
	normalizeDateTimeInput,
	normalizeTypeKeyInput,
	resolveUserCivilTimezone
} from '../../shared/input-normalization';
import {
	AgenticChatToolAccessDeniedError,
	loadOntoGoalDetail
} from '@buildos/agentic-chat-runtime/tools';
import { createWebAgenticChatSharedReadContext } from '$lib/services/agentic-chat/tools/core/executors/web-access-adapter';

type GoalRow = Database['public']['Tables']['onto_goals']['Row'];

// GET /api/onto/goals/[id] - Get a single goal
export const GET: RequestHandler = async ({ params, locals }) => {
	const session = await locals.safeGetSession();
	if (!session?.user) {
		return ApiResponse.error('Unauthorized', 401);
	}

	const supabase = locals.supabase;

	try {
		// Get user's actor ID
		const { data: actorId, error: actorError } = await supabase.rpc('ensure_actor_for_user', {
			p_user_id: session.user.id
		});

		if (actorError || !actorId) {
			console.error('[Goal GET] Failed to resolve actor:', actorError);
			await logOntologyApiError({
				supabase,
				error: actorError || new Error('Failed to resolve user actor'),
				endpoint: `/api/onto/goals/${params.id}`,
				method: 'GET',
				userId: session.user.id,
				entityType: 'goal',
				entityId: params.id,
				operation: 'goal_actor_resolve'
			});
			return ApiResponse.error('Failed to get user actor', 500);
		}

		const details = await loadOntoGoalDetail(
			createWebAgenticChatSharedReadContext({
				supabase: supabase as never,
				userId: session.user.id,
				timezone: null,
				getActorId: async () => actorId
			}),
			params.id
		);

		if (!details) {
			return ApiResponse.error('Goal not found', 404);
		}

		return ApiResponse.success(details);
	} catch (error) {
		if (error instanceof AgenticChatToolAccessDeniedError) {
			return ApiResponse.error('Access denied', 403);
		}
		console.error('Error fetching goal:', error);
		await logOntologyApiError({
			supabase: locals.supabase,
			error,
			endpoint: `/api/onto/goals/${params.id}`,
			method: 'GET',
			userId: (await locals.safeGetSession()).user?.id,
			entityType: 'goal',
			entityId: params.id,
			operation: 'goal_get'
		});
		return ApiResponse.error('Internal server error', 500);
	}
};

// PATCH /api/onto/goals/[id] - Update a goal
export const PATCH: RequestHandler = async ({ params, request, locals }) => {
	const session = await locals.safeGetSession();
	if (!session?.user) {
		return ApiResponse.error('Unauthorized', 401);
	}

	const supabase = locals.supabase;
	const chatSessionId = getChatSessionIdFromRequest(request);

	try {
		const parsed = await parseJsonRequest(request, jsonObjectSchema);
		if (!parsed.ok) return parsed.response;
		const body = parsed.data as Record<string, any>;
		const {
			name,
			goal,
			description,
			type_key,
			priority,
			target_date,
			measurement_criteria,
			state_key,
			props,
			connections
		} = body;

		if (state_key !== undefined && !GOAL_STATES.includes(state_key)) {
			return ApiResponse.badRequest(`state_key must be one of: ${GOAL_STATES.join(', ')}`);
		}

		// Get user's actor ID
		const { data: actorId, error: actorError } = await supabase.rpc('ensure_actor_for_user', {
			p_user_id: session.user.id
		});

		if (actorError || !actorId) {
			console.error('[Goal PATCH] Failed to resolve actor:', actorError);
			await logOntologyApiError({
				supabase,
				error: actorError || new Error('Failed to resolve user actor'),
				endpoint: `/api/onto/goals/${params.id}`,
				method: 'PATCH',
				userId: session.user.id,
				entityType: 'goal',
				entityId: params.id,
				operation: 'goal_actor_resolve'
			});
			return ApiResponse.error('Failed to get user actor', 500);
		}

		// Get goal with project to verify ownership (exclude soft-deleted)
		const { data: existingGoal, error: fetchError } = await supabase
			.from('onto_goals')
			.select(
				`
				*,
				project:onto_projects!inner(
					id,
					name,
					created_by
				)
			`
			)
			.eq('id', params.id)
			.is('deleted_at', null)
			.single();

		if (fetchError || !existingGoal) {
			if (fetchError) {
				await logOntologyApiError({
					supabase,
					error: fetchError,
					endpoint: `/api/onto/goals/${params.id}`,
					method: 'PATCH',
					userId: session.user.id,
					entityType: 'goal',
					entityId: params.id,
					operation: 'goal_fetch',
					tableName: 'onto_goals'
				});
			}
			return ApiResponse.error('Goal not found', 404);
		}

		const { data: hasAccess, error: accessError } = await supabase.rpc(
			'current_actor_has_project_member_access',
			{
				p_project_id: existingGoal.project.id,
				p_required_access: 'write'
			}
		);

		if (accessError) {
			console.error('[Goal PATCH] Failed to check access:', accessError);
			await logOntologyApiError({
				supabase,
				error: accessError,
				endpoint: `/api/onto/goals/${params.id}`,
				method: 'PATCH',
				userId: session.user.id,
				projectId: existingGoal.project_id,
				entityType: 'goal',
				entityId: params.id,
				operation: 'goal_access_check'
			});
			return ApiResponse.error('Failed to check project access', 500);
		}

		if (!hasAccess) {
			return ApiResponse.error('Access denied', 403);
		}

		// A bare YYYY-MM-DD closes the civil day in this user's timezone. Only
		// date-only input pays for the users.timezone read.
		const civilTimezone = needsCivilTimezone(target_date)
			? await resolveUserCivilTimezone(supabase, session.user.id)
			: null;

		const normalizedTargetDate = normalizeDateTimeInput(
			target_date,
			'target_date',
			'end',
			civilTimezone
		);
		if (!normalizedTargetDate.ok) {
			return ApiResponse.badRequest(normalizedTargetDate.error);
		}

		// Build update object
		const updateData: Record<string, unknown> = {
			updated_at: new Date().toISOString()
		};

		if (name !== undefined) updateData.name = name;
		if (state_key !== undefined) updateData.state_key = state_key;
		if (goal !== undefined) updateData.goal = goal || null;

		// Update dedicated columns
		if (description !== undefined) {
			updateData.description = description || null;
		}
		if (target_date !== undefined) {
			updateData.target_date = normalizedTargetDate.value ?? null;
		}
		if (type_key !== undefined) {
			updateData.type_key = normalizeTypeKeyInput(
				type_key,
				'goal',
				existingGoal.type_key || 'goal.default'
			);
		}

		if (state_key === 'achieved' && existingGoal.state_key !== 'achieved') {
			updateData.completed_at = new Date().toISOString();
		} else if (state_key && state_key !== 'achieved' && existingGoal.state_key === 'achieved') {
			updateData.completed_at = null;
		}

		// Handle props update - merge with existing
		const propsUpdate: Record<string, unknown> = {
			...(existingGoal.props as Record<string, unknown>)
		};
		let hasPropsUpdate = false;

		if (
			props !== undefined &&
			props !== null &&
			(typeof props !== 'object' || Array.isArray(props))
		) {
			return ApiResponse.badRequest('props must be an object');
		}

		if (props !== undefined && typeof props === 'object' && props !== null) {
			Object.assign(propsUpdate, props);
			hasPropsUpdate = true;
		}

		// Maintain backwards compatibility by also storing in props
		if (goal !== undefined) {
			propsUpdate.goal = goal || null;
			hasPropsUpdate = true;
		}
		if (description !== undefined) {
			propsUpdate.description = description || null;
			hasPropsUpdate = true;
		}
		if (priority !== undefined) {
			propsUpdate.priority = priority || null;
			hasPropsUpdate = true;
		}
		if (target_date !== undefined) {
			propsUpdate.target_date = normalizedTargetDate.value ?? null;
			hasPropsUpdate = true;
		}
		if (measurement_criteria !== undefined) {
			propsUpdate.measurement_criteria = measurement_criteria || null;
			hasPropsUpdate = true;
		}

		if (state_key !== undefined) {
			propsUpdate.state_key = state_key;
			hasPropsUpdate = true;
		}

		if (hasPropsUpdate) {
			updateData.props = propsUpdate;
		}

		// Reject invalid relationship input before mutating goal fields. The fully
		// transactional goal command remains a later phase, but validation errors
		// must not leave a partially updated row behind in the meantime.
		const hasConnectionsInput = Array.isArray(connections);
		const connectionList: ConnectionRef[] =
			hasConnectionsInput && connections.length > 0 ? connections : [];

		if (hasConnectionsInput && connectionList.length > 0) {
			await assertEntityRefsInProject({
				supabase,
				projectId: existingGoal.project_id,
				refs: connectionList,
				allowProject: true
			});
		}

		const relationshipPlan = hasConnectionsInput
			? await prepareRelationshipMutationPlan({
					supabase,
					projectId: existingGoal.project_id,
					entity: { kind: 'goal', id: params.id },
					connections: connectionList,
					options: { mode: 'replace' },
					referencesValidated: true
				})
			: null;

		// Update the goal
		const { data: updateResult, error: updateError } = await supabase.rpc(
			'onto_goal_update_atomic',
			{
				p_goal_id: params.id,
				p_updates: updateData as Json,
				p_relationship_plan: relationshipPlan as unknown as Json
			}
		);
		const updatedGoal = (updateResult as { goal?: GoalRow } | null)?.goal ?? null;

		if (updateError) {
			const relationshipError = relationshipMutationErrorFromDatabase(updateError);
			if (relationshipError) throw relationshipError;
			console.error('Error updating goal:', updateError);
			await logOntologyApiError({
				supabase,
				error: updateError,
				endpoint: `/api/onto/goals/${params.id}`,
				method: 'PATCH',
				userId: session.user.id,
				projectId: existingGoal.project_id,
				entityType: 'goal',
				entityId: params.id,
				operation: 'goal_update',
				tableName: 'onto_goals'
			});
			return ApiResponse.error('Failed to update goal', 500);
		}

		if (!updatedGoal) {
			throw new Error('Atomic goal update returned no goal');
		}

		const actorDisplayName =
			(typeof session.user.name === 'string' && session.user.name) ||
			session.user.email?.split('@')[0] ||
			'A teammate';
		const mentionUserIds = await resolveEntityMentionUserIds({
			supabase,
			projectId: existingGoal.project_id,
			projectOwnerActorId: existingGoal.project.created_by,
			actorUserId: session.user.id,
			nextTextValues: [updatedGoal.name, updatedGoal.goal, updatedGoal.description],
			previousTextValues: [existingGoal.name, existingGoal.goal, existingGoal.description]
		});

		await notifyEntityMentionsAdded({
			supabase,
			projectId: existingGoal.project_id,
			projectName: existingGoal.project.name,
			entityType: 'goal',
			entityId: params.id,
			entityTitle: updatedGoal.name,
			actorUserId: session.user.id,
			actorDisplayName,
			mentionedUserIds: mentionUserIds
		});

		// Log activity async (non-blocking)
		logUpdateAsync(
			supabase,
			existingGoal.project_id,
			'goal',
			params.id,
			{ name: existingGoal.name, props: existingGoal.props },
			{ name: updatedGoal.name, props: updatedGoal.props },
			session.user.id,
			getChangeSourceFromRequest(request),
			chatSessionId
		);

		return ApiResponse.success({ goal: updatedGoal });
	} catch (error) {
		if (error instanceof AutoOrganizeError) {
			return ApiResponse.error(error.message, error.status);
		}
		console.error('Error updating goal:', error);
		await logOntologyApiError({
			supabase: locals.supabase,
			error,
			endpoint: `/api/onto/goals/${params.id}`,
			method: 'PATCH',
			userId: (await locals.safeGetSession()).user?.id,
			entityType: 'goal',
			entityId: params.id,
			operation: 'goal_update'
		});
		return ApiResponse.error('Internal server error', 500);
	}
};

// DELETE /api/onto/goals/[id] - Delete a goal
export const DELETE: RequestHandler = async ({ params, request, locals }) => {
	const session = await locals.safeGetSession();
	if (!session?.user) {
		return ApiResponse.error('Unauthorized', 401);
	}

	const supabase = locals.supabase;
	const chatSessionId = getChatSessionIdFromRequest(request);
	// `{ archive: true }` archives instead (kept and restorable; never purged), like tasks.
	const body = await request.json().catch(() => null);
	const archive = body && typeof body === 'object' ? body.archive === true : false;

	try {
		// Get user's actor ID
		const { data: actorId, error: actorError } = await supabase.rpc('ensure_actor_for_user', {
			p_user_id: session.user.id
		});

		if (actorError || !actorId) {
			console.error('[Goal DELETE] Failed to resolve actor:', actorError);
			await logOntologyApiError({
				supabase,
				error: actorError || new Error('Failed to resolve user actor'),
				endpoint: `/api/onto/goals/${params.id}`,
				method: 'DELETE',
				userId: session.user.id,
				entityType: 'goal',
				entityId: params.id,
				operation: 'goal_actor_resolve'
			});
			return ApiResponse.error('Failed to get user actor', 500);
		}

		// Get goal with project to verify ownership (exclude already deleted)
		const { data: goal, error: fetchError } = await supabase
			.from('onto_goals')
			.select(
				`
				*,
				project:onto_projects!inner(
					id
				)
			`
			)
			.eq('id', params.id)
			.single();

		// Live goals can be archived or deleted; archived ones can be deleted.
		const isArchived = Boolean(goal?.deleted_at && goal.archived_at);
		const unavailable = Boolean(goal?.deleted_at && (archive || !isArchived));
		if (fetchError || !goal || unavailable) {
			if (fetchError) {
				await logOntologyApiError({
					supabase,
					error: fetchError,
					endpoint: `/api/onto/goals/${params.id}`,
					method: 'DELETE',
					userId: session.user.id,
					entityType: 'goal',
					entityId: params.id,
					operation: 'goal_fetch',
					tableName: 'onto_goals'
				});
			}
			return ApiResponse.error('Goal not found', 404);
		}

		const { data: hasAccess, error: accessError } = await supabase.rpc(
			'current_actor_has_project_member_access',
			{
				p_project_id: goal.project.id,
				p_required_access: 'write'
			}
		);

		if (accessError) {
			console.error('[Goal DELETE] Failed to check access:', accessError);
			await logOntologyApiError({
				supabase,
				error: accessError,
				endpoint: `/api/onto/goals/${params.id}`,
				method: 'DELETE',
				userId: session.user.id,
				projectId: goal.project_id,
				entityType: 'goal',
				entityId: params.id,
				operation: 'goal_access_check'
			});
			return ApiResponse.error('Failed to check project access', 500);
		}

		if (!hasAccess) {
			return ApiResponse.error('Access denied', 403);
		}

		const projectId = goal.project_id;
		const goalDataForLog = { name: goal.name, type_key: goal.type_key };

		// Soft delete (deleted_at), or archive (both columns: hidden everywhere, kept for restore).
		const now = new Date().toISOString();
		const { error: deleteError } = await supabase
			.from('onto_goals')
			.update({
				deleted_at: now,
				archived_at: archive ? now : null,
				updated_at: now
			})
			.eq('id', params.id);

		if (deleteError) {
			console.error('Error deleting goal:', deleteError);
			await logOntologyApiError({
				supabase,
				error: deleteError,
				endpoint: `/api/onto/goals/${params.id}`,
				method: 'DELETE',
				userId: session.user.id,
				projectId,
				entityType: 'goal',
				entityId: params.id,
				operation: 'goal_delete',
				tableName: 'onto_goals'
			});
			return ApiResponse.error('Failed to delete goal', 500);
		}

		// Log activity async (non-blocking)
		(archive ? logArchiveAsync : logDeleteAsync)(
			supabase,
			projectId,
			'goal',
			params.id,
			goalDataForLog,
			session.user.id,
			getChangeSourceFromRequest(request),
			chatSessionId
		);

		return ApiResponse.success({
			message: archive ? 'Goal archived' : 'Goal deleted successfully'
		});
	} catch (error) {
		console.error('Error deleting goal:', error);
		await logOntologyApiError({
			supabase: locals.supabase,
			error,
			endpoint: `/api/onto/goals/${params.id}`,
			method: 'DELETE',
			userId: (await locals.safeGetSession()).user?.id,
			entityType: 'goal',
			entityId: params.id,
			operation: 'goal_delete'
		});
		return ApiResponse.error('Internal server error', 500);
	}
};
