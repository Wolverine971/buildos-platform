// apps/web/src/routes/api/onto/link-filings/+server.ts
/**
 * "Where this sits" for a task, plan or milestone: its path up the project tree, and what the
 * link filer did with it (filed it here, or suggested homes).
 *
 * GET  ?projectId&kind&id
 *   -> { path: [{ kind, id, title }] (top first),
 *        filing: null | { decisionId, outcome: 'filed' | 'suggested', filedUnder?, suggestions? },
 *        siblings: null | { total, items: [{ kind, id, title, done }] }  (same kind, same home),
 *        timeline: null | { goal, stops: [{ id, title, dueAt, done, here }] }  (goal's milestones by date) }
 * POST { projectId, kind, id, action: 'undo' | 'accept' | 'dismiss', target?: { kind, id } }
 *   undo:    removes exactly the links the filer wrote (if still there); the item is never filed again
 *   accept:  files the item under one of its suggested homes (only while it still has no home)
 *   dismiss: leave it loose; never asked again
 *
 * Reads use the person's client (RLS). link_filing_decisions is written by the service role
 * only, after the write-access check here.
 */
import type { RequestHandler } from './$types';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiResponse } from '$lib/utils/api-response';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { interpretLink, type LinkInput } from '$lib/services/ontology/link-meaning';
import { autoOrganizeConnections } from '$lib/services/ontology/auto-organizer.service';
import { createAdminSupabaseClient } from '$lib/supabase/admin';

import {
	describeFiling,
	homePath,
	loadDecision,
	HOME_KINDS,
	type HomeKind,
	type ItemKind
} from './filing-context';

const ITEM_KINDS = new Set<ItemKind>(['task', 'plan', 'milestone']);

async function checkAccess(
	supabase: SupabaseClient,
	projectId: string,
	access: 'read' | 'write'
): Promise<boolean> {
	const { data, error } = await supabase.rpc('current_actor_has_project_member_access', {
		p_project_id: projectId,
		p_required_access: access
	});
	return !error && data === true;
}

function parseItem(input: { projectId?: unknown; kind?: unknown; id?: unknown }) {
	const { projectId, kind, id } = input;
	if (typeof projectId !== 'string' || typeof id !== 'string' || typeof kind !== 'string')
		return null;
	if (!isValidUUID(projectId) || !isValidUUID(id) || !ITEM_KINDS.has(kind as ItemKind))
		return null;
	return { projectId, kind: kind as ItemKind, id };
}

export const GET: RequestHandler = async ({ url, locals }) => {
	try {
		const { user } = await locals.safeGetSession();
		if (!user) return ApiResponse.unauthorized('Authentication required');
		const item = parseItem({
			projectId: url.searchParams.get('projectId'),
			kind: url.searchParams.get('kind'),
			id: url.searchParams.get('id')
		});
		if (!item)
			return ApiResponse.badRequest(
				'projectId, kind (task, plan, milestone) and id are required'
			);
		if (!(await checkAccess(locals.supabase, item.projectId, 'read')))
			return ApiResponse.forbidden('You do not have access to this project');
		return ApiResponse.success(await describeFiling(locals.supabase, item.projectId, item));
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not load where this sits');
	}
};

export const POST: RequestHandler = async ({ request, locals }) => {
	try {
		const { user } = await locals.safeGetSession();
		if (!user) return ApiResponse.unauthorized('Authentication required');
		const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
		const item = parseItem(body ?? {});
		const action = body?.action;
		if (!item || (action !== 'undo' && action !== 'accept' && action !== 'dismiss'))
			return ApiResponse.badRequest(
				'projectId, kind, id and action (undo, accept, dismiss) are required'
			);
		const supabase = locals.supabase;
		if (!(await checkAccess(supabase, item.projectId, 'write')))
			return ApiResponse.forbidden('You cannot change this project');

		const admin = createAdminSupabaseClient() as unknown as SupabaseClient;
		const decision = await loadDecision(admin, item);
		if (!decision) return ApiResponse.notFound('Filing');
		const settle = async (fields: Record<string, unknown>) => {
			const { error } = await admin
				.from('link_filing_decisions')
				.update({ ...fields, updated_at: new Date().toISOString() })
				.eq('id', decision.id);
			if (error) throw new Error(`Could not save: ${error.message}`);
		};

		if (action === 'undo') {
			if (decision.outcome !== 'filed')
				return ApiResponse.conflict('This item was not filed');
			// Exactly the links the filer wrote, and only those still there.
			const ids = (decision.edges_written ?? [])
				.map((edge) => edge?.id)
				.filter((id): id is string => typeof id === 'string' && isValidUUID(id));
			if (ids.length > 0) {
				const { error } = await supabase
					.from('onto_edges')
					.delete()
					.in('id', ids)
					.eq('project_id', item.projectId);
				if (error) return ApiResponse.internalError(error, 'Could not undo the filing');
			}
			await settle({ outcome: 'undone' });
		} else if (action === 'dismiss') {
			if (decision.outcome !== 'suggested')
				return ApiResponse.conflict('There is no suggestion to dismiss');
			await settle({ outcome: 'undone', suggestions: [] });
		} else {
			const target = body?.target as { kind?: unknown; id?: unknown } | undefined;
			const suggested = (decision.suggestions ?? []).find(
				(s) => s.kind === target?.kind && s.id === target?.id
			);
			if (
				decision.outcome !== 'suggested' ||
				!suggested ||
				!HOME_KINDS.has(suggested.kind as HomeKind)
			)
				return ApiResponse.badRequest('Pick one of the suggested homes');
			if ((await homePath(supabase, item.projectId, item)).length > 0)
				return ApiResponse.conflict('This item already has a home');
			await autoOrganizeConnections({
				supabase: supabase as never,
				projectId: item.projectId,
				entity: { kind: item.kind, id: item.id },
				connections: [
					{ kind: suggested.kind as HomeKind, id: suggested.id, intent: 'containment' }
				],
				options: { mode: 'merge' }
			});
			// Keep the exact link written, so Undo can take back this filing too.
			const { data: edges } = await supabase
				.from('onto_edges')
				.select('id, src_kind, src_id, rel, dst_kind, dst_id')
				.eq('project_id', item.projectId)
				.or(`src_id.eq.${item.id},dst_id.eq.${item.id}`);
			const written = ((edges ?? []) as Array<LinkInput & { id: string }>).filter((edge) => {
				const link = interpretLink(edge);
				return (
					link.meaning === 'home' &&
					link.child.id === item.id &&
					link.parent.id === suggested.id
				);
			});
			await settle({
				outcome: 'filed',
				target_kind: suggested.kind,
				target_id: suggested.id,
				suggestions: [],
				edges_written: written
			});
		}
		return ApiResponse.success(await describeFiling(supabase, item.projectId, item));
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not change where this sits');
	}
};
