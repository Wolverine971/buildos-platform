// apps/web/src/routes/projects/[id]/organize/+page.server.ts
/**
 * Organize's old page. It opens inside the project's card on /projects now
 * (`?open=project:<id>&tool=organize`), carrying `with`, the item to move and `history`.
 * A combined project forwards to its destination, as before; the card checks access.
 */
import type { PageServerLoad } from './$types';
import { error, redirect } from '@sveltejs/kit';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { readMergedProjectDestination } from '$lib/server/projects/merged-project-redirect';
import { toolPopupLocation } from '$lib/server/projects/project-popup-location';

export const load: PageServerLoad = async ({ params, locals, url }) => {
	const { user } = await locals.safeGetSession();
	if (!user)
		redirect(303, `/auth/login?redirect=${encodeURIComponent(url.pathname + url.search)}`);
	if (!isValidUUID(params.id)) error(400, 'Invalid project ID');
	const projectId = (await readMergedProjectDestination(locals.supabase, params.id)) ?? params.id;
	redirect(307, toolPopupLocation(projectId, { kind: 'organize', url }));
};
