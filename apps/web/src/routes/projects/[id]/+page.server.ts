// apps/web/src/routes/projects/[id]/+page.server.ts
/**
 * The old project page. A project now lives in its card on /projects (the whole project view
 * inside the Workspace desktop), so this address only forwards there:
 *   /projects/<id>?entity=task&entity_id=<t>  →  /?open=task:<t>
 *   /projects/<id>?view=work                  →  /?open=project:<id>&view=work
 *
 * It still answers the questions only it can, before forwarding: no session → sign in;
 * combined into another project → that one; no access → this route's 403 screen (which
 * offers switching accounts); not found → 404; the Workspace → home.
 * `?doc=<id>` opens that document in the card (`open=document:<id>`). `openPublish` (the
 * public page's "Edit") is not carried; the old page dropped it too.
 */
import { APP_HOME_PATH } from '$lib/config/app-home';
import type { PageServerLoad } from './$types';
import { error, redirect } from '@sveltejs/kit';
import { readMergedProjectDestination } from '$lib/server/projects/merged-project-redirect';
import {
	projectPopupLocation,
	itemPopupLocation
} from '$lib/server/projects/project-popup-location';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { sanitizeLogData } from '$lib/utils/logging-helpers';

type RouteBundle = {
	kind?: string | null;
	route_access_state?: 'allowed' | 'forbidden' | 'not_found' | 'unauthenticated';
};

export const load: PageServerLoad = async ({ params, locals, url }) => {
	const { id } = params;
	if (!id) throw error(400, 'Project ID required');
	if (!isValidUUID(id)) throw error(400, 'Invalid project ID');

	// `/projects/{id}?doc={documentId}` is the document deep link that chat entity cards,
	// session receipts, collaboration notices and the public-page owner bar emit. It opens the
	// document in the card, in one hop; a malformed id just opens the project.
	const requestedDocumentId = url.searchParams.get('doc');
	if (requestedDocumentId !== null) {
		const remaining = new URLSearchParams(url.searchParams);
		remaining.delete('doc');
		const suffix = remaining.size > 0 ? `?${remaining.toString()}` : '';
		if (isValidUUID(requestedDocumentId))
			throw redirect(307, itemPopupLocation('document', requestedDocumentId));
		throw redirect(307, projectPopupLocation(new URL(`${url.pathname}${suffix}`, url), id));
	}

	// Layout and page loads run concurrently (and data navigation can skip the layout).
	// These RPCs deny anon execution; don't start them for a logged-out visitor.
	const { user } = await locals.safeGetSession();
	if (!user) {
		const destination = `${url.pathname}${url.search}`;
		throw redirect(303, `/auth/login?redirect=${encodeURIComponent(destination)}`);
	}

	const supabase = locals.supabase;
	const measure = <T>(name: string, fn: () => Promise<T> | T) =>
		locals.serverTiming ? locals.serverTiming.measure(name, fn) : fn();

	// A project combined into another forwards there (tasker 122), before any access answer:
	// people removed from the source still reach the destination.
	const [merged, bundle] = await Promise.all([
		measure('db.project_route_redirect', () => readMergedProjectDestination(supabase, id)),
		measure('db.project_skeleton_with_access_v2', () =>
			(supabase as any).rpc('get_project_skeleton_with_access_v2', { p_project_id: id })
		)
	]);
	if (merged) throw redirect(307, projectPopupLocation(url, merged));

	const { data, error: bundleError } = bundle as {
		data: RouteBundle | null;
		error: unknown;
	};
	if (bundleError) {
		// The card does its own access check; send them on rather than fail here.
		console.error('[Project Page] Access check failed, forwarding anyway:', {
			projectId: id,
			error: sanitizeLogData(bundleError)
		});
		throw redirect(307, projectPopupLocation(url, id));
	}
	if (!data || data.route_access_state === 'not_found') throw error(404, 'Project not found');
	if (data.route_access_state === 'forbidden')
		throw error(403, 'You do not have access to this project.');
	if (data.route_access_state === 'unauthenticated') {
		const destination = `${url.pathname}${url.search}`;
		throw redirect(303, `/auth/login?redirect=${encodeURIComponent(destination)}`);
	}
	// The Workspace (the viewer's loose items) is /projects itself.
	if (data.kind === 'workspace') throw redirect(307, APP_HOME_PATH);

	throw redirect(307, projectPopupLocation(url, id));
};
