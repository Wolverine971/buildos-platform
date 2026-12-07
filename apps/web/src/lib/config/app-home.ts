// apps/web/src/lib/config/app-home.ts
//
// Home. Signed in, the bare address IS the app: the day (Today, at the top of the sidebar),
// loose notes and tasks, and every project. Signed out, the same address is the marketing
// homepage. `src/routes/+page.server.ts` decides which one a visitor gets.
//
// History: Today was home until 2026-12-06, then `/projects` ("the Workspace") for a day.
// Both still forward here. Keep HOME_PATH in `static/sw.js` and `start_url` in
// `static/site.webmanifest` in step with APP_HOME_PATH.
export const APP_HOME_PATH = '/';

/**
 * "Open the app" for someone who may be signed out: emails, phone notifications, old
 * bookmarks. Signed in, it forwards to home (keeping the query). Signed out, it asks them
 * to sign in first and then lands on home, where a link straight to APP_HOME_PATH would
 * show them the marketing page instead.
 */
export const APP_ENTRY_PATH = '/projects';

/** Home with a query string, e.g. `appHomeHref('open=task:123')` → `/?open=task:123`. */
export function appHomeHref(query?: string | URLSearchParams | null): string {
	const search = typeof query === 'string' ? query.replace(/^\?/, '') : (query?.toString() ?? '');
	return search ? `${APP_HOME_PATH}?${search}` : APP_HOME_PATH;
}

/**
 * Query parameters only the app understands. A signed-out visitor who arrives at the bare
 * address with one of these followed a link into the app, so they are asked to sign in
 * (and come back to the same link) instead of being shown the marketing page.
 *
 * `open` counts only as an item link (`open=task:<id>`). `open=agent-chat` is the public
 * "Try in BuildOS" launch, which the marketing page handles for signed-out visitors.
 */
const APP_HOME_ONLY_PARAMS = ['briefDate', 'activated_project', 'billing'] as const;

export function isAppHomeLink(searchParams: URLSearchParams): boolean {
	if (searchParams.get('open')?.includes(':')) return true;
	return APP_HOME_ONLY_PARAMS.some((name) => searchParams.has(name));
}
