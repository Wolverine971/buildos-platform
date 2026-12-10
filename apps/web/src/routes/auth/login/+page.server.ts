// apps/web/src/routes/auth/login/+page.server.ts
import { signedInRedirectTarget } from '$lib/server/auth-redirects';
import { loadInviteSignupContext } from '$lib/server/people/invite-signup-context';
import { normalizeRedirectPath } from '$lib/utils/auth-redirect';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals: { safeGetSession, supabase }, url }) => {
	const { session, user } = await safeGetSession();

	if (session && user) {
		throw redirect(303, signedInRedirectTarget(url));
	}

	// Someone signing in from an invite sees which project they're about to join.
	const inviteContext = await loadInviteSignupContext(
		supabase,
		normalizeRedirectPath(url.searchParams.get('redirect'))
	);
	return { inviteContext };
};

// Disable prerendering for this page since it requires session data at runtime
export const prerender = false;
