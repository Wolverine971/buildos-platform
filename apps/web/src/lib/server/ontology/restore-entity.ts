// apps/web/src/lib/server/ontology/restore-entity.ts
/**
 * POST /api/onto/{goals,plans,milestones}/[id]/restore
 *
 * Brings back an archived (or soft-deleted, inside its 30 days) goal, plan or milestone by
 * clearing `deleted_at` and `archived_at`, the same as POST /api/onto/tasks/[id]/restore.
 * Its links were never removed (readers skip links to removed items), so they come back with
 * it. Requires write access on the parent project.
 */
import type { RequestHandler } from '@sveltejs/kit';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiResponse } from '$lib/utils/api-response';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { logOntologyApiError } from '$lib/server/ontology-api-error-logging';
import {
	getChangeSourceFromRequest,
	getChatSessionIdFromRequest,
	logUpdateAsync
} from '$lib/services/async-activity-logger';
import { ensureActorId } from '$lib/services/ontology/ontology-projects.service';

export type RestorableKind = 'goal' | 'plan' | 'milestone';

const SHAPE: Record<RestorableKind, { table: string; nameColumn: 'name' | 'title' }> = {
	goal: { table: 'onto_goals', nameColumn: 'name' },
	plan: { table: 'onto_plans', nameColumn: 'name' },
	milestone: { table: 'onto_milestones', nameColumn: 'title' }
};

export function restoreHandler(kind: RestorableKind): RequestHandler {
	const { table, nameColumn } = SHAPE[kind];
	const label = kind.charAt(0).toUpperCase() + kind.slice(1);

	return async ({ params, request, locals }) => {
		const { user } = await locals.safeGetSession();
		if (!user) return ApiResponse.unauthorized('Authentication required');

		const id = params.id;
		if (!id || !isValidUUID(id)) return ApiResponse.badRequest(`Invalid ${kind} ID`);

		const supabase = locals.supabase;
		// The table is picked per kind, so read and write it through the untyped client.
		const rows = supabase as unknown as SupabaseClient;
		const endpoint = `/api/onto/${kind}s/${id}/restore`;

		try {
			await ensureActorId(supabase, user.id);

			const { data: row, error: fetchError } = await rows
				.from(table)
				.select(`id, project_id, deleted_at, archived_at, state_key, ${nameColumn}`)
				.eq('id', id)
				.not('deleted_at', 'is', null)
				.maybeSingle();
			if (fetchError) {
				await logOntologyApiError({
					supabase,
					error: fetchError,
					endpoint,
					method: 'POST',
					userId: user.id,
					entityType: kind,
					entityId: id,
					operation: `${kind}_restore_fetch`
				});
				return ApiResponse.error(`Failed to look up ${kind}`, 500);
			}
			const found = row as unknown as Record<string, unknown> | null;
			if (!found) return ApiResponse.notFound(`Archived ${kind}`);
			const projectId = String(found.project_id);

			const { data: hasAccess, error: accessError } = await supabase.rpc(
				'current_actor_has_project_member_access',
				{ p_project_id: projectId, p_required_access: 'write' }
			);
			if (accessError) return ApiResponse.error('Failed to check project access', 500);
			if (!hasAccess) return ApiResponse.forbidden('Access denied');

			const { data: updated, error: updateError } = await rows
				.from(table)
				.update({ deleted_at: null, archived_at: null, updated_at: new Date().toISOString() })
				.eq('id', id)
				.select('*')
				.single();
			if (updateError || !updated) {
				await logOntologyApiError({
					supabase,
					error: updateError || new Error('Update returned no row'),
					endpoint,
					method: 'POST',
					userId: user.id,
					projectId,
					entityType: kind,
					entityId: id,
					operation: `${kind}_restore_update`,
					tableName: table
				});
				return ApiResponse.error(`Failed to restore ${kind}`, 500);
			}

			// Logged as an update; the logger reads the cleared archived_at as a restore.
			logUpdateAsync(
				supabase,
				projectId,
				kind,
				id,
				{
					deleted_at: found.deleted_at,
					archived_at: found.archived_at,
					[nameColumn]: found[nameColumn],
					state_key: found.state_key
				},
				{
					deleted_at: null,
					archived_at: null,
					[nameColumn]: found[nameColumn],
					state_key: found.state_key
				},
				user.id,
				getChangeSourceFromRequest(request),
				getChatSessionIdFromRequest(request)
			);

			return ApiResponse.success({ [kind]: updated, message: `${label} restored` });
		} catch (error) {
			console.error(`[${label} Restore] Unexpected error:`, error);
			return ApiResponse.internalError(error, `Failed to restore ${kind}`);
		}
	};
}
