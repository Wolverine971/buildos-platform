// apps/web/src/routes/api/knowledge/tidy/groups/+server.ts
//
// Organizations that look like one thing under several names, grouped (tasker 174). Free: name
// comparisons over the owner's own list, no model, nothing saved. The /knowledge page shows the
// count and the biggest groups, each with a way into Tidy up. Also free: organizations that look
// like a person you have ("Saved as the wrong kind?", wrong-kind.server.ts).
import type { RequestHandler } from './$types';
import { ApiResponse } from '$lib/utils/api-response';
import { groupSimilarOrgs } from '@buildos/shared-agent-ops/knowledge';
import { knowledgeDb } from '$lib/server/knowledge/knowledge.server';
import { readWrongKind } from '$lib/server/knowledge/wrong-kind.server';

const SHOWN = 12;
const PAGE = 1000;

export const GET: RequestHandler = async ({ locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	const db = knowledgeDb(locals.supabase);
	try {
		const orgs: Array<{ id: string; name: string }> = [];
		for (let from = 0; from < 20 * PAGE; from += PAGE) {
			const { data, error } = await db
				.from('knowledge_entities')
				.select('id, name')
				.eq('owner_user_id', user.id)
				.eq('status', 'active')
				.eq('kind', 'org')
				.order('id')
				.range(from, from + PAGE - 1);
			if (error) return ApiResponse.databaseError(error);
			orgs.push(...((data ?? []) as Array<{ id: string; name: string }>));
			if (!data || data.length < PAGE) break;
		}
		// Pairs the owner already called different never pull a group together again.
		const { data: rejected, error: rejectedError } = await db
			.from('knowledge_merge_candidates')
			.select('entity_a, entity_b')
			.eq('owner_user_id', user.id)
			.eq('status', 'rejected')
			.limit(5000);
		if (rejectedError) return ApiResponse.databaseError(rejectedError);
		const different = new Set(
			((rejected ?? []) as Array<{ entity_a: string; entity_b: string }>).map(
				(pair) => `${pair.entity_a}|${pair.entity_b}`
			)
		);
		const groups = groupSimilarOrgs(orgs, {
			exclude: (a, b) => different.has(`${a}|${b}`) || different.has(`${b}|${a}`)
		});
		const shown = groups.slice(0, SHOWN);
		// A tidy-up starts best from the name the owner's records use most.
		const ids = shown.flatMap((group) => group.ids);
		const mentions = new Map<string, number>();
		for (let i = 0; i < ids.length; i += 150) {
			const { data } = await db
				.from('knowledge_record_links')
				.select('entity_id')
				.eq('owner_user_id', user.id)
				.in('entity_id', ids.slice(i, i + 150))
				.limit(5000);
			for (const row of (data ?? []) as Array<{ entity_id: string }>)
				mentions.set(row.entity_id, (mentions.get(row.entity_id) ?? 0) + 1);
		}
		// A nicety beside the groups: a failed read only means that list is not shown.
		const wrongKind = await readWrongKind(db, user.id).catch(() => []);
		return ApiResponse.success({
			wrong_kind: wrongKind.slice(0, SHOWN),
			wrong_kind_total: wrongKind.length,
			total: groups.length,
			groups: shown.map((group) => {
				const entry = [...group.ids].sort(
					(a, b) => (mentions.get(b) ?? 0) - (mentions.get(a) ?? 0)
				)[0]!;
				return { entry_id: entry, names: group.names, size: group.ids.length };
			})
		});
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not look for look-alikes');
	}
};
