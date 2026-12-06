// apps/web/src/routes/dashboard/+page.server.ts
import { APP_HOME_PATH } from '$lib/config/app-home';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

// /dashboard was the old home. Home is the Workspace now (it was /today from 2026-10-04 to 2026-12-06); the dashboard's panels
// (Today row, activity, chats) live on /projects. Old links and bookmarks keep their
// query string.
export const load: PageServerLoad = async ({ url }) => {
	redirect(303, `${APP_HOME_PATH}${url.search}`);
};
