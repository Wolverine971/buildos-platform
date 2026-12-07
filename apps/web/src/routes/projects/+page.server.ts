// apps/web/src/routes/projects/+page.server.ts
import type { PageServerLoad } from './$types';
import { redirect } from '@sveltejs/kit';
import { appHomeHref } from '$lib/config/app-home';

/**
 * The app used to live here ("the Workspace"). It is at the bare address now, so this
 * forwards there and keeps the query (`?open=...`, `?source=pwa`, ...).
 *
 * It stays as the "open the app" link for people who may be signed out (APP_ENTRY_PATH):
 * they are asked to sign in first, then land on home. Old emails and bookmarks point here.
 */
export const load: PageServerLoad = async ({ locals, url }) => {
	const { user } = await locals.safeGetSession();
	const home = appHomeHref(url.searchParams);
	if (!user) {
		throw redirect(303, `/auth/login?redirect=${encodeURIComponent(home)}`);
	}
	throw redirect(307, home);
};
