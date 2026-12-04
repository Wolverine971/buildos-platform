// apps/web/src/routes/api/onto/projects/[id]/archived/+server.ts
/**
 * GET /api/onto/projects/[id]/archived
 *
 * Everything archived in the project that can be brought back: goals, milestones, plans and
 * tasks (deleted_at and archived_at both set), newest first, up to 100 of each. Deleted items
 * (archived_at NULL) are not listed; they are erased 30 days after deletion. Restoring is
 * POST /api/onto/<kind>s/<id>/restore. Archived docs keep their own flow (state 'archived').
 */
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { requireProjectMemberAccess } from '$lib/server/ontology-project-access';

const LIMIT = 100;
const KINDS = [
	{ kind: 'goal', table: 'onto_goals', name: 'name' },
	{ kind: 'milestone', table: 'onto_milestones', name: 'title' },
	{ kind: 'plan', table: 'onto_plans', name: 'name' },
	{ kind: 'task', table: 'onto_tasks', name: 'title' }
] as const;

export type ArchivedItem = {
	kind: (typeof KINDS)[number]['kind'];
	id: string;
	name: string;
	state_key: string | null;
	archived_at: string;
};

export const GET: RequestHandler = async ({ params, locals }) => {
	try {
		const access = await requireProjectMemberAccess({
			locals,
			projectId: params.id,
			requiredAccess: 'read'
		});
		if (!access.ok) return access.response;
		const supabase = locals.supabase;

		const results = await Promise.all(
			KINDS.map(({ table, name }) =>
				supabase
					.from(table)
					.select(`id, ${name}, state_key, archived_at`)
					.eq('project_id', access.projectId)
					.not('deleted_at', 'is', null)
					.not('archived_at', 'is', null)
					.order('archived_at', { ascending: false })
					.limit(LIMIT)
			)
		);

		const items: ArchivedItem[] = [];
		for (const [index, { kind, name }] of KINDS.entries()) {
			const { data, error } = results[index]!;
			if (error) {
				console.error(`[Archived API] ${kind} fetch failed:`, error);
				return ApiResponse.error('Failed to load archived items', 500);
			}
			for (const row of (data ?? []) as unknown as Array<Record<string, unknown>>) {
				items.push({
					kind,
					id: String(row.id),
					name: String(row[name] ?? '') || 'Untitled',
					state_key: (row.state_key as string | null) ?? null,
					archived_at: String(row.archived_at)
				});
			}
		}
		items.sort((a, b) => b.archived_at.localeCompare(a.archived_at));

		return ApiResponse.success({ items });
	} catch (err) {
		console.error('[Archived API] unexpected error:', err);
		return ApiResponse.internalError(err, 'Failed to load archived items');
	}
};
