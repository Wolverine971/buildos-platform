// apps/web/src/routes/knowledge/accounts/+page.server.ts
// The accounts board: one row per person, a column for each place you know them from (phone,
// LinkedIn, Instagram, Facebook), and "same person?" suggestions to fold two rows into one.
import type { PageServerLoad } from './$types';
import { redirectToLogin } from '$lib/server/auth-redirects';
import { loadAccountBoard } from '$lib/server/knowledge/account-board.server';

export const load: PageServerLoad = async ({ locals, url }) => {
	const { user } = await locals.safeGetSession();
	if (!user) redirectToLogin(url);
	try {
		return { board: await loadAccountBoard(locals.supabase, user.id), unavailable: false };
	} catch (error) {
		console.error('[knowledge accounts] load failed', error);
		return { board: null, unavailable: true };
	}
};
