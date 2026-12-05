// apps/web/src/routes/auth/register/+page.server.ts
import { signedInRedirectTarget } from '$lib/server/auth-redirects';
import {
	inviteSignupLine,
	loadInviteSignupContext
} from '$lib/server/people/invite-signup-context';
import { normalizeRedirectPath } from '$lib/utils/auth-redirect';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals: { safeGetSession, supabase }, url }) => {
	const { session, user } = await safeGetSession();

	if (session && user) {
		// Same as sign-in: an invite or chat link someone opened while signed in still lands.
		throw redirect(303, signedInRedirectTarget(url));
	}

	// Someone coming from an invite sees who invited them and to what.
	const inviteContext = await loadInviteSignupContext(
		supabase,
		normalizeRedirectPath(url.searchParams.get('redirect'))
	);
	return {
		inviteContext,
		inviteLine: inviteContext ? inviteSignupLine(inviteContext) : null
	};
};
