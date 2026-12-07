// apps/web/src/routes/workspace/+page.server.ts
import { APP_ENTRY_PATH } from '$lib/config/app-home';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ url }) => {
	redirect(307, `${APP_ENTRY_PATH}${url.search}`);
};
