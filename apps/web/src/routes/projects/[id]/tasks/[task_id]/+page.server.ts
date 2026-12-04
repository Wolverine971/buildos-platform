// apps/web/src/routes/projects/[id]/tasks/[task_id]/+page.server.ts
/**
 * A task's old page. Everything lives in its project's card on /projects now, so this
 * forwards there with the task open (`?open=task:<id>`). /projects finds the task's
 * current project itself (it may have moved) and says so when it can't be opened.
 */
import type { PageServerLoad } from './$types';
import { error, redirect } from '@sveltejs/kit';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { itemPopupLocation } from '$lib/server/projects/project-popup-location';

export const load: PageServerLoad = async ({ params, locals, url }) => {
	const { user } = await locals.safeGetSession();
	if (!user)
		redirect(303, `/auth/login?redirect=${encodeURIComponent(url.pathname + url.search)}`);
	if (!isValidUUID(params.id) || !isValidUUID(params.task_id)) error(400, 'Invalid link');
	redirect(307, itemPopupLocation('task', params.task_id));
};
