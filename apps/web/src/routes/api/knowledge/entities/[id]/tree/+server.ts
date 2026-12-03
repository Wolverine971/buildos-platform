// apps/web/src/routes/api/knowledge/entities/[id]/tree/+server.ts
/**
 * GET /api/knowledge/entities/:id/tree?offset=&limit=
 *   → { center, paths, orgs, links, people, people_total, ties, suggestions, unavailable? }
 *
 * What sits around one entry (tasker 174). For an organization: the paths up to what it is
 * filed under, everything filed under it, and one page of everyone tied to it or to anything
 * under it, each with the reason. For a person: the organizations they are tied to and what
 * those sit inside. The card's breadcrumb, its People list and the "Show connections" map all
 * read this one answer, and it counts people the same way the "connected to" filter does.
 *
 * `unavailable: true` while the tree functions are not in the database: the card then shows
 * what it showed before nesting existed.
 * The read goes through the caller's own client, so row security applies.
 */
import type { RequestHandler } from './$types';
import { readOrgContext } from '@buildos/shared-agent-ops/knowledge';
import { ApiResponse } from '$lib/utils/api-response';
import { knowledgeDb, UUID_PATTERN } from '$lib/server/knowledge/knowledge.server';

function wholeNumber(value: string | null, fallback: number): number {
	if (value === null || !/^\d{1,6}$/.test(value)) return fallback;
	return Number(value);
}

export const GET: RequestHandler = async ({ params, url, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	if (!UUID_PATTERN.test(params.id)) return ApiResponse.badRequest('Invalid id');

	try {
		const context = await readOrgContext(knowledgeDb(locals.supabase), user.id, params.id, {
			limit: wholeNumber(url.searchParams.get('limit'), 30),
			offset: wholeNumber(url.searchParams.get('offset'), 0)
		});
		if (!context) return ApiResponse.notFound('Entry');
		return ApiResponse.success(context);
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not load what this entry is part of');
	}
};
