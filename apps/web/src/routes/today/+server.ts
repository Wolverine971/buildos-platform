// apps/web/src/routes/today/+server.ts
//
// Today used to be its own page and the app's home. It is now the top section of the
// Workspace sidebar, so old links, bookmarks, emails and installed apps that still open /today
// land on the Workspace with whatever they carried (a chat launch, ?activated_project=…).
import { redirect } from '@sveltejs/kit';
import { APP_ENTRY_PATH } from '$lib/config/app-home';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ url }) => {
	redirect(307, `${APP_ENTRY_PATH}${url.search}`);
};
