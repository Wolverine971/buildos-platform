// apps/web/src/routes/api/knowledge/accounts/absent/+server.ts
/**
 * POST /api/knowledge/accounts/absent { entity_id, platform, absent }
 *   absent: true  → "Not on LinkedIn": the board stops suggesting LinkedIn people for them.
 *   absent: false → take that answer back (the board's Undo).
 * Written with the caller's own client: RLS allows only their own people.
 */
import type { RequestHandler } from './$types';
import { isAccountPlatform } from '@buildos/shared-agent-ops/knowledge';
import { ApiResponse } from '$lib/utils/api-response';
import { knowledgeDb, UUID_PATTERN } from '$lib/server/knowledge/knowledge.server';

export const POST: RequestHandler = async ({ request, locals }) => {
	const { user } = await locals.safeGetSession();
	if (!user) return ApiResponse.unauthorized('Authentication required');
	const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
	const entityId = typeof body?.entity_id === 'string' ? body.entity_id : '';
	const platform = body?.platform;
	if (
		!UUID_PATTERN.test(entityId) ||
		!isAccountPlatform(platform) ||
		typeof body?.absent !== 'boolean'
	)
		return ApiResponse.badRequest('Send entity_id, platform and absent');

	const db = knowledgeDb(locals.supabase);
	const { error } = body.absent
		? await db
				.from('knowledge_account_absences')
				.upsert(
					{ entity_id: entityId, platform, owner_user_id: user.id },
					{ onConflict: 'entity_id,platform', ignoreDuplicates: true }
				)
		: await db
				.from('knowledge_account_absences')
				.delete()
				.eq('entity_id', entityId)
				.eq('platform', platform)
				.eq('owner_user_id', user.id);
	// RLS refuses someone else's person (42501); say "not found" rather than leak that it exists.
	if (error?.code === '42501') return ApiResponse.notFound('Person');
	if (error) return ApiResponse.databaseError(error);
	return ApiResponse.success({ entity_id: entityId, platform, absent: body.absent });
};
