// apps/web/src/routes/dashboard/+page.server.ts
import { APP_ENTRY_PATH } from '$lib/config/app-home';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

// /dashboard was the old home. Home is the bare address now; old links and bookmarks keep
// their query string and go through the entry address, which asks a signed-out person to
// sign in first.
export const load: PageServerLoad = async ({ url }) => {
	redirect(303, `${APP_ENTRY_PATH}${url.search}`);
};
