// apps/web/src/routes/projects/[id]/consolidate/[run_id]/+page.server.ts
/**
 * A consolidation run's old page (also the chat's "review" link). It opens inside its project's
 * card on /projects now (`?open=project:<id>&tool=consolidate&run=<run>`). The run says which
 * project it belongs to (a combined project's runs, a link with the wrong id), so read it first.
 */
import type { PageServerLoad } from './$types';
import { error, redirect } from '@sveltejs/kit';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import {
	ConsolidationError,
	loadConsolidationView
} from '$lib/server/consolidation/consolidation.service';
import { toolPopupLocation } from '$lib/server/projects/project-popup-location';

export const load: PageServerLoad = async ({ params, locals, url }) => {
	const { user } = await locals.safeGetSession();
	if (!user)
		redirect(303, `/auth/login?redirect=${encodeURIComponent(url.pathname + url.search)}`);
	if (!isValidUUID(params.id) || !isValidUUID(params.run_id)) error(400, 'Invalid link');
	let rootProjectId: string;
	try {
		const view = await loadConsolidationView(
			createAdminSupabaseClient(),
			locals.supabase,
			user.id,
			params.run_id
		);
		rootProjectId = view.run.root_project_id;
	} catch (err) {
		if (err instanceof ConsolidationError) error(err.status, err.message);
		throw err;
	}
	redirect(307, toolPopupLocation(rootProjectId, { kind: 'consolidate', runId: params.run_id }));
};
