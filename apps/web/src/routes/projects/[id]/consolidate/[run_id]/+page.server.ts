// apps/web/src/routes/projects/[id]/consolidate/[run_id]/+page.server.ts
/**
 * A consolidation run's old page (also the chat's "review" link). It opens inside the project's
 * card on /projects now (`?open=project:<id>&tool=consolidate&run=<run>`), which reads the run.
 */
import type { PageServerLoad } from './$types';
import { error, redirect } from '@sveltejs/kit';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { toolPopupLocation } from '$lib/server/projects/project-popup-location';

export const load: PageServerLoad = async ({ params, locals, url }) => {
	const { user } = await locals.safeGetSession();
	if (!user)
		redirect(303, `/auth/login?redirect=${encodeURIComponent(url.pathname + url.search)}`);
	if (!isValidUUID(params.id) || !isValidUUID(params.run_id)) error(400, 'Invalid link');
	redirect(307, toolPopupLocation(params.id, { kind: 'consolidate', runId: params.run_id }));
};
