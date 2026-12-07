// apps/web/src/routes/+page.server.ts
import type { PageServerLoad } from './$types';
import { isAppHomeLink } from '$lib/config/app-home';
import { loadAppHome } from '$lib/server/app-home';
import { redirectToLogin } from '$lib/server/auth-redirects';

/** Tells the installed app's service worker (static/sw.js) this response is the app, not the marketing page. */
const APP_HOME_HEADER = 'x-buildos-home';

/**
 * The bare address. Signed in, it is the app (a brand-new person is sent to setup from
 * inside loadAppHome). Signed out, it is the marketing homepage, unless the link was meant
 * for the app (`?open=...` and friends): then they sign in first and come back to it.
 */
export const load: PageServerLoad = async (event) => {
	const { user } = await event.locals.safeGetSession();
	if (!user) {
		if (isAppHomeLink(event.url.searchParams)) redirectToLogin(event.url);
		return { app: false as const };
	}

	// The same address answers differently per person: never let a shared cache keep it.
	event.setHeaders({ [APP_HOME_HEADER]: 'app', 'cache-control': 'private, no-store' });
	return { app: true as const, ...(await loadAppHome(event, user)) };
};
