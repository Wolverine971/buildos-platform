// apps/web/src/routes/auth/register/+page.server.ts
import { signedInRedirectTarget } from '$lib/server/auth-redirects';
import {
	inviteSignupLine,
	loadInviteSignupContext
} from '$lib/server/people/invite-signup-context';
import { normalizeRedirectPath } from '$lib/utils/auth-redirect';
import { fail, redirect } from '@sveltejs/kit';
import { APP_HOME_PATH } from '$lib/config/app-home';
import { createLegalAcceptanceIntent } from '$lib/server/legal-acceptance';
import { CURRENT_POLICY_VERSIONS } from '$lib/legal/policy-versions';
import type { Actions, PageServerLoad } from './$types';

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

// The browser submits here when the sign-up page has not hydrated. Use the same
// registration endpoint so it issues the same PKCE cookie and email confirmation link.
export const actions = {
	default: async (event) => {
		const fields = await event.request.formData();
		const email = fields.get('email');
		const name = fields.get('name');
		const password = fields.get('password');
		const retry = (status: number, error: string, existingAccount = false) =>
			fail(status, {
				error,
				existingAccount,
				email: typeof email === 'string' ? email : '',
				name: typeof name === 'string' ? name : ''
			});
		if (fields.get('legalAccepted') !== 'yes') {
			return retry(400, 'Please accept the Terms of Use and Privacy Policy to continue.');
		}
		if (
			fields.get('termsVersion') !== CURRENT_POLICY_VERSIONS.terms ||
			fields.get('privacyVersion') !== CURRENT_POLICY_VERSIONS.privacy
		) {
			return retry(400, 'The policy version changed. Please review and accept again.');
		}
		if (
			typeof email !== 'string' ||
			!email.trim() ||
			typeof password !== 'string' ||
			!password
		) {
			return retry(400, 'Email and password are required.');
		}
		if (password !== fields.get('confirmPassword')) return retry(400, 'Passwords do not match');

		const target = normalizeRedirectPath(event.url.searchParams.get('redirect'));
		let destination: string;
		try {
			const { token } = await createLegalAcceptanceIntent(event, 'email_signup');
			const response = await event.fetch('/api/auth/register', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					email: email.trim(),
					password,
					name,
					redirect: target,
					legalAcceptanceToken: token
				})
			});
			const result = await response.json();
			if (!response.ok) {
				return retry(
					response.status,
					result.error || 'Registration failed. Please try again.',
					result.code === 'ALREADY_EXISTS'
				);
			}
			if (result.data.requiresEmailConfirmation) {
				const query = new URLSearchParams({ notice: 'check_email' });
				if (target) query.set('redirect', target);
				destination = `/auth/register?${query}`;
			} else if (target) {
				destination = target;
			} else {
				const pending = await event.fetch('/api/onto/invites/pending').catch(() => null);
				const list = pending?.ok ? await pending.json().catch(() => null) : null;
				destination = list?.data?.invites?.length
					? `/invites?message=${encodeURIComponent('You have project invites to review')}`
					: APP_HOME_PATH;
			}
		} catch {
			return retry(503, 'We couldn’t finish sign-up. Please try again.');
		}
		redirect(303, destination);
	}
} satisfies Actions;
