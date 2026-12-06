// apps/web/src/routes/auth/google/login-callback/+page.server.ts
import { APP_HOME_PATH } from '$lib/config/app-home';
import type { PageServerLoad } from './$types';
import { redirect } from '@sveltejs/kit';
import { GoogleOAuthHandler } from '$lib/utils/google-oauth';
import { authErrorPath } from '$lib/utils/auth-status';
import { decodeOAuthStateRedirect, withPostLoginRedirect } from '$lib/server/auth-redirects';
import {
	getSecurityEventLogOptions,
	getSecurityRequestContext,
	logSecurityEvent
} from '$lib/server/security-event-logger';

export const load: PageServerLoad = async ({ url, request, platform, locals, cookies }) => {
	const state = url.searchParams.get('state');
	const expectedState = cookies.get('buildos_oauth_state');
	// The sign-in page records a policy-acceptance intent before sending anyone to Google,
	// because a Google account that has never signed in is created on this path too.
	const legalAcceptanceToken = cookies.get('buildos_legal_acceptance');
	cookies.delete('buildos_oauth_state', { path: '/' });
	cookies.delete('buildos_legal_acceptance', { path: '/' });
	const securityEventOptions = getSecurityEventLogOptions(platform);

	if (!state || !expectedState || state !== expectedState) {
		await logSecurityEvent(
			{
				eventType: 'auth.oauth.state_mismatch',
				category: 'auth',
				outcome: 'blocked',
				severity: 'medium',
				actorType: 'anonymous',
				reason: 'state_mismatch',
				...getSecurityRequestContext(request),
				metadata: {
					provider: 'google',
					flow: 'login',
					hasState: Boolean(state),
					hasExpectedState: Boolean(expectedState)
				}
			},
			securityEventOptions
		);
		// The state no longer proves this attempt, but its link is only a same-origin path
		// (validated again, sign-in screens refused), no more than any `?redirect=` link carries.
		// Without a decodable state there is nothing to keep.
		throw redirect(
			303,
			withPostLoginRedirect(
				authErrorPath('/auth/login', 'state_mismatch'),
				decodeOAuthStateRedirect(state)
			)
		);
	}

	// Pass locals to the handler so it can update server-side auth state
	const handler = new GoogleOAuthHandler(locals.supabase, locals, securityEventOptions);

	return handler.handleCallback(url, {
		redirectPath: '/auth/login',
		successPath: APP_HOME_PATH,
		isRegistration: false,
		legalAcceptanceToken
	});
};
