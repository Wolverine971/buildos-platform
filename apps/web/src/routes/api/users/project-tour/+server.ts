// apps/web/src/routes/api/users/project-tour/+server.ts
/**
 * POST /api/users/project-tour  { event: 'started' | 'finished' | 'dismissed' }
 * Records where the signed-in person stands with "Show me around" (the pointers over an open
 * project), in their own `users.preferences.project_tour`. The rule those three stamps feed
 * is in $lib/utils/project-tour-state.
 */
import { ApiResponse } from '$lib/utils/api-response';
import {
	applyProjectTourEvent,
	isProjectTourEvent,
	readProjectTour
} from '$lib/utils/project-tour-state';
import type { Json } from '@buildos/shared-types';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request, locals: { safeGetSession, supabase } }) => {
	const { user } = await safeGetSession();
	if (!user) return ApiResponse.unauthorized();

	const body = (await request.json().catch(() => null)) as { event?: unknown } | null;
	if (!isProjectTourEvent(body?.event)) {
		return ApiResponse.badRequest('event must be started, finished or dismissed');
	}

	// The person's own row, through their own session: row security keeps it to them.
	const { data, error: readError } = await supabase
		.from('users')
		.select('preferences')
		.eq('id', user.id)
		.single();
	if (readError) return ApiResponse.internalError(readError, 'Failed to load your settings');

	const preferences =
		data.preferences && typeof data.preferences === 'object' && !Array.isArray(data.preferences)
			? data.preferences
			: {};
	const tour = applyProjectTourEvent(readProjectTour(preferences), body.event, new Date());
	const { error: saveError } = await supabase
		.from('users')
		.update({ preferences: { ...preferences, project_tour: tour } as Json })
		.eq('id', user.id);
	if (saveError) return ApiResponse.internalError(saveError, 'Failed to save that');

	return ApiResponse.success({ tour });
};
