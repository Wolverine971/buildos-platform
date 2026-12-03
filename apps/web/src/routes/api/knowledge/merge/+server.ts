// apps/web/src/routes/api/knowledge/merge/+server.ts
/**
 * GET   /api/knowledge/merge                       → pending "same person?" questions (why each
 *                                                    was asked, which entry "Same" keeps), plus
 *                                                    same-name groups ("Craig" ×2), what tells
 *                                                    each entry apart (`about`, by id) and what
 *                                                    each group shares (`evidence`)
 * GET   /api/knowledge/merge?ids=a,b,c              → what merging these would move
 * GET   /api/knowledge/merge?detail=id              → one entry in full, for "Details" in the
 *                                                    review: every detail with where it came
 *                                                    from, and the tasks and docs it is on
 * POST  /api/knowledge/merge { keep, merge }        → fold `merge` (one id, or up to 25) into
 *                                                    `keep` (own entries). A refusal comes back
 *                                                    as a 400 whose message says why.
 * PATCH /api/knowledge/merge { candidate_id }        → "These are different"
 * PATCH /api/knowledge/merge { entity_ids }          → "Different people" for a same-name group
 */
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { MERGE_MAX } from '@buildos/shared-agent-ops/knowledge';
import {
	knowledgeDb,
	knowledgeErrorResponse,
	knowledgeStoreFor,
	loadLinkedRecords,
	UUID_PATTERN
} from '$lib/server/knowledge/knowledge.server';
import { widenTagsToName } from '$lib/server/knowledge/tag-widening.server';

export const GET: RequestHandler = async ({ url, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	const store = knowledgeStoreFor(locals.supabase, user.id);
	const detailId = url.searchParams.get('detail');
	if (detailId !== null) {
		if (!UUID_PATTERN.test(detailId)) return ApiResponse.badRequest('Invalid id');
		try {
			const detail = await store.getEntity(detailId);
			if (!detail) return ApiResponse.notFound('Entry');
			const [records, origins] = await Promise.all([
				loadLinkedRecords(locals.supabase, detail.links),
				store.factOrigins([...detail.facts, ...detail.incoming])
			]);
			return ApiResponse.success({ ...detail, records, origins });
		} catch (error) {
			return knowledgeErrorResponse(error, 'Could not load this entry');
		}
	}
	const ids = url.searchParams.get('ids');
	if (ids !== null) {
		const list = ids.split(',').filter(Boolean);
		if (
			!list.length ||
			list.length > MERGE_MAX + 1 ||
			list.some((id) => !UUID_PATTERN.test(id))
		)
			return ApiResponse.badRequest('Invalid ids');
		try {
			return ApiResponse.success(await store.mergePreview(list));
		} catch (error) {
			return knowledgeErrorResponse(error, 'Could not load those entries');
		}
	}
	try {
		return ApiResponse.success(await store.reviewList(50));
	} catch (error) {
		return knowledgeErrorResponse(error, 'Could not load suggestions');
	}
};

export const POST: RequestHandler = async ({ request, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	let body: { keep?: string; merge?: string | string[]; name?: string };
	try {
		body = await request.json();
	} catch {
		return ApiResponse.badRequest('Invalid JSON');
	}
	if (!body || typeof body !== 'object') return ApiResponse.badRequest('Invalid request body');
	const keep = body.keep ?? '';
	const merge = Array.isArray(body.merge) ? body.merge : [body.merge ?? ''];
	if (
		!UUID_PATTERN.test(keep) ||
		!merge.length ||
		merge.length > MERGE_MAX ||
		merge.some((id) => typeof id !== 'string' || !UUID_PATTERN.test(id) || id === keep)
	) {
		return ApiResponse.badRequest('Pick two different entries');
	}
	try {
		const store = knowledgeStoreFor(locals.supabase, user.id);
		// The folded entries' tags now belong to `keep`; any that sat on part of its name
		// ("Strategies" inside "Wayne Strategies") grow to the whole name. Best effort.
		const widen = () =>
			widenTagsToName(knowledgeDb(locals.supabase), user.id, keep).catch((error) => {
				console.warn('[knowledge] widening tags after merge failed', error);
				return { widened: 0, records: 0 };
			});
		// The name the person picked for the combined entry, when it is not the kept entry's own.
		// The old name stays findable ("also known as"). A failed rename never undoes the merge.
		const picked = typeof body.name === 'string' ? body.name.replace(/\s+/g, ' ').trim() : '';
		const rename = async () => {
			if (!picked || picked.length > 160) return false;
			try {
				await store.updateEntity(keep, { name: picked }, { byOwner: true });
				return true;
			} catch (error) {
				console.warn('[knowledge] naming the merged entry failed', error);
				return false;
			}
		};
		if (!Array.isArray(body.merge)) {
			const merged = await store.merge(keep, merge[0]!);
			const renamed = await rename();
			return ApiResponse.success({ ...merged, renamed, widened: (await widen()).widened });
		}
		const result = await store.mergeMany(keep, merge);
		if (!result.merged.length && result.failed.length) {
			// Nothing merged: say why, one reason per entry (a long list is cut short).
			const reasons = [...new Set(result.failed.map((f) => f.error))];
			const more = reasons.length - 3;
			return ApiResponse.badRequest(
				reasons.slice(0, 3).join(' ') + (more > 0 ? ` (and ${more} more)` : ''),
				{ failed: result.failed }
			);
		}
		const renamed = result.merged.length ? await rename() : false;
		return ApiResponse.success({ ...result, renamed, widened: (await widen()).widened });
	} catch (error) {
		return knowledgeErrorResponse(error, 'Could not combine these');
	}
};

export const PATCH: RequestHandler = async ({ request, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	let body: { candidate_id?: string; entity_ids?: unknown };
	try {
		body = await request.json();
	} catch {
		return ApiResponse.badRequest('Invalid JSON');
	}
	if (!body || typeof body !== 'object') return ApiResponse.badRequest('Invalid request body');
	const store = knowledgeStoreFor(locals.supabase, user.id);
	if (body.entity_ids !== undefined) {
		const ids = body.entity_ids;
		if (
			!Array.isArray(ids) ||
			ids.length < 2 ||
			ids.length > MERGE_MAX + 1 ||
			ids.some((id) => typeof id !== 'string' || !UUID_PATTERN.test(id))
		)
			return ApiResponse.badRequest('Invalid ids');
		try {
			await store.markDifferent(ids as string[]);
			return ApiResponse.success({ ok: true });
		} catch (error) {
			return knowledgeErrorResponse(error, 'Could not save that');
		}
	}
	if (!UUID_PATTERN.test(body.candidate_id ?? '')) return ApiResponse.badRequest('Invalid id');
	try {
		await store.resolveMergeCandidate(body.candidate_id!, 'rejected');
		return ApiResponse.success({ ok: true });
	} catch (error) {
		return knowledgeErrorResponse(error, 'Could not save that');
	}
};
