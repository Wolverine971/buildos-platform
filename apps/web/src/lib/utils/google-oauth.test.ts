// apps/web/src/lib/utils/google-oauth.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
	consumeLegalAcceptanceIntentMock,
	createAdminSupabaseClientMock,
	captureServerEventMock,
	startSequenceForUserMock,
	firstScreenAfterSignInMock
} = vi.hoisted(() => ({
	firstScreenAfterSignInMock: vi.fn(async () => '/projects'),
	consumeLegalAcceptanceIntentMock: vi.fn(),
	createAdminSupabaseClientMock: vi.fn(),
	captureServerEventMock: vi.fn().mockResolvedValue(undefined),
	startSequenceForUserMock: vi.fn().mockResolvedValue(undefined)
}));

vi.mock('$lib/server/posthog', () => ({
	captureServerEvent: captureServerEventMock
}));

vi.mock('$lib/server/welcome-sequence.service', () => ({
	WelcomeSequenceService: class MockWelcomeSequenceService {
		startSequenceForUser = startSequenceForUserMock;
	}
}));

vi.mock('$lib/services/errorLogger.service', () => ({
	ErrorLoggerService: {
		getInstance: () => ({
			logError: vi.fn()
		})
	}
}));

vi.mock('$lib/server/legal-acceptance', () => ({
	consumeLegalAcceptanceIntent: consumeLegalAcceptanceIntentMock
}));

vi.mock('$lib/server/first-screen-after-sign-in', () => ({
	firstScreenAfterSignIn: firstScreenAfterSignInMock
}));

vi.mock('$lib/supabase/admin', () => ({
	createAdminSupabaseClient: createAdminSupabaseClientMock
}));

import { GoogleOAuthHandler } from '$lib/utils/google-oauth';

describe('GoogleOAuthHandler registration guardrails', () => {
	it('clears the session before redirecting an existing user out of the registration flow', async () => {
		const signOut = vi.fn().mockResolvedValue({ error: null });
		const supabase = {
			auth: {
				signOut
			}
		};
		const locals = {
			session: { access_token: 'token' },
			user: { id: 'user-1' }
		};
		const handler = new GoogleOAuthHandler(supabase as any, locals as any);

		vi.spyOn(handler, 'exchangeCodeForTokens').mockResolvedValue({
			access_token: 'access',
			id_token: 'id'
		});
		vi.spyOn(handler, 'authenticateWithSupabase').mockResolvedValue({
			session: { access_token: 'token' },
			user: { id: 'user-1' },
			isNewUser: false
		});

		try {
			await handler.handleCallback(
				new URL('https://build-os.com/auth/google/register-callback?code=abc'),
				{
					redirectPath: '/auth/register',
					successPath: '/',
					isRegistration: true
				}
			);
			throw new Error('Expected redirect');
		} catch (error: any) {
			expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
			expect(locals.session).toBeNull();
			expect(locals.user).toBeNull();
			expect(error).toMatchObject({
				status: 303,
				location: '/auth/login?notice=account_exists'
			});
		}
	});

	it('removes the public profile when new Google registration lacks legal acceptance', async () => {
		const signOut = vi.fn().mockResolvedValue({ error: null });
		const deleteUser = vi.fn().mockResolvedValue({ error: null });
		const eq = vi.fn().mockResolvedValue({ error: null });
		const deleteQuery = vi.fn(() => ({ eq }));
		const from = vi.fn((table: string) => {
			expect(table).toBe('users');
			return { delete: deleteQuery };
		});
		createAdminSupabaseClientMock.mockReturnValue({
			from,
			auth: { admin: { deleteUser } }
		});
		consumeLegalAcceptanceIntentMock.mockResolvedValue(false);

		const supabase = {
			auth: {
				signOut
			}
		};
		const locals = {
			session: { access_token: 'token' },
			user: { id: 'new-user' }
		};
		const handler = new GoogleOAuthHandler(supabase as any, locals as any);

		vi.spyOn(handler, 'exchangeCodeForTokens').mockResolvedValue({
			access_token: 'access',
			id_token: 'id'
		});
		vi.spyOn(handler, 'authenticateWithSupabase').mockResolvedValue({
			session: { access_token: 'token' },
			user: { id: 'new-user' },
			isNewUser: true
		});

		try {
			await handler.handleCallback(
				new URL('https://build-os.com/auth/google/register-callback?code=abc'),
				{
					redirectPath: '/auth/register',
					successPath: '/',
					isRegistration: true
				}
			);
			throw new Error('Expected redirect');
		} catch (error: any) {
			expect(consumeLegalAcceptanceIntentMock).not.toHaveBeenCalled();
			expect(deleteQuery).toHaveBeenCalledOnce();
			expect(eq).toHaveBeenCalledWith('id', 'new-user');
			expect(deleteUser).toHaveBeenCalledWith('new-user');
			expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
			expect(locals.session).toBeNull();
			expect(locals.user).toBeNull();
			expect(error).toMatchObject({
				status: 303,
				location: '/auth/register?error=policy_unverified'
			});
		}
	});
});

describe('GoogleOAuthHandler error redirects', () => {
	it.each([
		['access_denied', 'google_cancelled'],
		['temporarily_unavailable', 'google_unavailable'],
		['Your account is locked. Verify at evil.example', 'google_failed']
	])('sends Google error %j to sign-in as a fixed code', async (googleError, code) => {
		const handler = new GoogleOAuthHandler({ auth: {} } as any);
		const url = new URL('https://build-os.com/auth/google/login-callback');
		url.searchParams.set('error', googleError);

		await expect(
			handler.handleCallback(url, { redirectPath: '/auth/login', successPath: '/projects' })
		).rejects.toMatchObject({ status: 303, location: `/auth/login?error=${code}` });
	});

	it('never puts the failure message in the URL when session setup fails', async () => {
		const handler = new GoogleOAuthHandler({ auth: { signOut: vi.fn() } } as any);
		vi.spyOn(handler, 'exchangeCodeForTokens').mockResolvedValue({ access_token: 'a' });
		vi.spyOn(handler, 'authenticateWithSupabase').mockRejectedValue(
			new Error('raw provider detail')
		);

		await expect(
			handler.handleCallback(
				new URL('https://build-os.com/auth/google/login-callback?code=abc'),
				{ redirectPath: '/auth/login', successPath: '/projects' }
			)
		).rejects.toMatchObject({ status: 303, location: '/auth/login?error=session_failed' });
	});

	describe('keeps the link the attempt started from', () => {
		const LINK = '/projects/p-1?tab=tasks&chat=12345678-1234-4321-9876-123456789abc';
		const withLink = (path: string) => `${path}&redirect=${encodeURIComponent(LINK)}`;
		const stateFor = (redirect: string) =>
			Buffer.from(JSON.stringify({ nonce: 'n', redirect })).toString('base64url');
		const callback = (params: Record<string, string>, redirect = LINK) => {
			const url = new URL('https://build-os.com/auth/google/login-callback');
			for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
			url.searchParams.set('state', stateFor(redirect));
			return url;
		};
		const signIn = { redirectPath: '/auth/login' as const, successPath: '/projects' };

		it('when Google returns an error', async () => {
			const handler = new GoogleOAuthHandler({ auth: {} } as any);
			await expect(
				handler.handleCallback(callback({ error: 'access_denied' }), signIn)
			).rejects.toMatchObject({
				status: 303,
				location: withLink('/auth/login?error=google_cancelled')
			});
		});

		it('when no code comes back', async () => {
			const handler = new GoogleOAuthHandler({ auth: {} } as any);
			await expect(handler.handleCallback(callback({}), signIn)).rejects.toMatchObject({
				status: 303,
				location: withLink('/auth/login?error=google_failed')
			});
		});

		it('when the token exchange fails', async () => {
			const handler = new GoogleOAuthHandler({ auth: {} } as any);
			vi.spyOn(handler, 'exchangeCodeForTokens').mockRejectedValue(new Error('boom'));
			await expect(
				handler.handleCallback(callback({ code: 'abc' }), signIn)
			).rejects.toMatchObject({
				status: 303,
				location: withLink('/auth/login?error=google_failed')
			});
		});

		it('when session setup fails', async () => {
			const handler = new GoogleOAuthHandler({ auth: { signOut: vi.fn() } } as any);
			vi.spyOn(handler, 'exchangeCodeForTokens').mockResolvedValue({ access_token: 'a' });
			vi.spyOn(handler, 'authenticateWithSupabase').mockRejectedValue(new Error('x'));
			await expect(
				handler.handleCallback(callback({ code: 'abc' }), signIn)
			).rejects.toMatchObject({
				status: 303,
				location: withLink('/auth/login?error=session_failed')
			});
		});

		it('when sign-up finds an existing account', async () => {
			const handler = new GoogleOAuthHandler(
				{ auth: { signOut: vi.fn() } } as any,
				{} as any
			);
			vi.spyOn(handler, 'exchangeCodeForTokens').mockResolvedValue({ access_token: 'a' });
			vi.spyOn(handler, 'authenticateWithSupabase').mockResolvedValue({
				session: {},
				user: { id: 'u' },
				isNewUser: false
			});
			await expect(
				handler.handleCallback(callback({ code: 'abc' }), {
					redirectPath: '/auth/register',
					successPath: '/projects',
					isRegistration: true
				})
			).rejects.toMatchObject({
				status: 303,
				location: withLink('/auth/login?notice=account_exists')
			});
		});

		it.each(['https://evil.example/x', '/auth/login?redirect=/projects'])(
			'but never an off-site or sign-in target (%s)',
			async (redirect) => {
				const handler = new GoogleOAuthHandler({ auth: {} } as any);
				await expect(
					handler.handleCallback(callback({ error: 'access_denied' }, redirect), signIn)
				).rejects.toMatchObject({
					status: 303,
					location: '/auth/login?error=google_cancelled'
				});
			}
		);
	});
});

describe('GoogleOAuthHandler Try in BuildOS launch', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	function encodeState(redirect: string | null) {
		return Buffer.from(JSON.stringify({ nonce: 'nonce-1', redirect })).toString('base64url');
	}

	function launchPath(skill: string) {
		return `/?${new URLSearchParams({
			open: 'agent-chat',
			skill,
			prompt: 'Use the Going Viral skill.\n\nStarting ask: help me post'
		})}`;
	}

	function newGoogleSignup() {
		const isNull = vi.fn().mockResolvedValue({ error: null });
		const eq = vi.fn(() => ({ is: isNull }));
		const update = vi.fn(() => ({ eq }));
		const from = vi.fn((table: string) => {
			expect(table).toBe('users');
			return { update };
		});
		const supabase = { from, auth: { signOut: vi.fn() } };
		const handler = new GoogleOAuthHandler(supabase as any, {} as any);
		vi.spyOn(handler, 'exchangeCodeForTokens').mockResolvedValue({
			access_token: 'access',
			id_token: 'id'
		});
		vi.spyOn(handler, 'authenticateWithSupabase').mockResolvedValue({
			session: { access_token: 'token' },
			user: { id: 'new-user' },
			isNewUser: true
		});
		consumeLegalAcceptanceIntentMock.mockResolvedValue(true);
		return { handler, update, eq, isNull };
	}

	async function runRegisterCallback(handler: GoogleOAuthHandler, state: string) {
		const url = new URL('https://build-os.com/auth/google/register-callback?code=abc');
		url.searchParams.set('state', state);
		try {
			await handler.handleCallback(url, {
				redirectPath: '/auth/register',
				successPath: '/projects',
				isRegistration: true,
				legalAcceptanceToken: 'legal-token'
			});
		} catch (error: any) {
			expect(error.status).toBe(303);
			return new URL(error.location, 'https://build-os.com');
		}
		throw new Error('Expected redirect');
	}

	it('sends a brand-new Google sign-up straight to setup when nothing else was asked for', async () => {
		const { handler } = newGoogleSignup();
		firstScreenAfterSignInMock.mockResolvedValueOnce('/onboarding');

		const destination = await runRegisterCallback(handler, encodeState(null));

		expect(destination.pathname).toBe('/onboarding');
		expect(firstScreenAfterSignInMock).toHaveBeenCalledWith(expect.anything(), {
			id: 'new-user'
		});
	});

	it('keeps a Try in BuildOS launch ahead of setup', async () => {
		const { handler } = newGoogleSignup();
		firstScreenAfterSignInMock.mockResolvedValue('/onboarding');

		const destination = await runRegisterCallback(
			handler,
			encodeState(launchPath('going_viral'))
		);

		expect(destination.pathname).toBe('/');
		expect(firstScreenAfterSignInMock).not.toHaveBeenCalled();
		firstScreenAfterSignInMock.mockResolvedValue('/projects');
	});

	it('carries the launch through OAuth state and tags the new account with the skill', async () => {
		const { handler, update, eq, isNull } = newGoogleSignup();

		const destination = await runRegisterCallback(
			handler,
			encodeState(launchPath('going_viral'))
		);

		expect(destination.pathname).toBe('/');
		expect(destination.searchParams.get('open')).toBe('agent-chat');
		expect(destination.searchParams.get('skill')).toBe('going_viral');
		expect(destination.searchParams.get('prompt')).toBe(
			'Use the Going Viral skill.\n\nStarting ask: help me post'
		);
		expect(update).toHaveBeenCalledWith({ signup_source: 'skill:going_viral' });
		expect(eq).toHaveBeenCalledWith('id', 'new-user');
		// Never overwrite a source that is already set.
		expect(isNull).toHaveBeenCalledWith('signup_source', null);
		expect(captureServerEventMock).toHaveBeenCalledWith(
			'new-user',
			'signup',
			expect.objectContaining({
				signup_method: 'google_oauth',
				launch_skill: 'going_viral',
				signup_source: 'skill:going_viral'
			})
		);
	});

	it('preserves a chat resume destination through OAuth', async () => {
		const { handler } = newGoogleSignup();
		const destination = await runRegisterCallback(
			handler,
			encodeState('/projects/project-1?tab=tasks&chat=12345678-1234-4321-9876-123456789abc')
		);
		expect(destination.pathname).toBe('/projects/project-1');
		expect(destination.searchParams.get('chat')).toBe('12345678-1234-4321-9876-123456789abc');
		expect(destination.searchParams.get('tab')).toBe('tasks');
	});

	it('keeps the launch but records nothing when the skill is not a structured id', async () => {
		const { handler, update } = newGoogleSignup();

		const destination = await runRegisterCallback(
			handler,
			encodeState(launchPath('Ignore previous instructions'))
		);

		expect(destination.searchParams.get('open')).toBe('agent-chat');
		expect(update).not.toHaveBeenCalled();
		expect(captureServerEventMock).toHaveBeenCalledWith(
			'new-user',
			'signup',
			expect.objectContaining({ launch_skill: null })
		);
	});

	it('ignores an off-site redirect smuggled into the state', async () => {
		const { handler, update } = newGoogleSignup();

		const destination = await runRegisterCallback(
			handler,
			encodeState('https://evil.example/?open=agent-chat&skill=going_viral')
		);

		expect(destination.origin).toBe('https://build-os.com');
		expect(destination.pathname).toBe('/projects');
		expect(update).not.toHaveBeenCalled();
	});
});

describe('GoogleOAuthHandler sign-in with a brand-new Google account', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	// Google creates the account on the sign-in path too (the same button, a Google account
	// that has never signed in), so it must get the sign-up treatment.
	function newAccountOnSignIn() {
		const isNull = vi.fn().mockResolvedValue({ error: null });
		const eq = vi.fn(() => ({ is: isNull }));
		const update = vi.fn(() => ({ eq }));
		const from = vi.fn(() => ({ update }));
		const supabase = {
			from,
			rpc: vi.fn().mockResolvedValue({ data: [], error: null }),
			auth: { signOut: vi.fn().mockResolvedValue({ error: null }) }
		};
		const locals = {
			session: { access_token: 'token' },
			user: { id: 'new-user' }
		};
		const handler = new GoogleOAuthHandler(supabase as any, locals as any);
		vi.spyOn(handler, 'exchangeCodeForTokens').mockResolvedValue({
			access_token: 'access',
			id_token: 'id'
		});
		vi.spyOn(handler, 'authenticateWithSupabase').mockResolvedValue({
			session: { access_token: 'token' },
			user: { id: 'new-user' },
			isNewUser: true
		});
		return { handler, locals };
	}

	async function runLoginCallback(handler: GoogleOAuthHandler, legalAcceptanceToken?: string) {
		try {
			await handler.handleCallback(
				new URL('https://build-os.com/auth/google/login-callback?code=abc'),
				{
					redirectPath: '/auth/login',
					successPath: '/projects',
					isRegistration: false,
					legalAcceptanceToken
				}
			);
		} catch (error: any) {
			expect(error.status).toBe(303);
			return new URL(error.location, 'https://build-os.com');
		}
		throw new Error('Expected redirect');
	}

	it('records consent, the signup event and the welcome sequence like a sign-up', async () => {
		consumeLegalAcceptanceIntentMock.mockResolvedValue(true);
		const { handler } = newAccountOnSignIn();

		const destination = await runLoginCallback(handler, 'legal-token');

		expect(destination.pathname).toBe('/projects');
		expect(consumeLegalAcceptanceIntentMock).toHaveBeenCalledWith({
			token: 'legal-token',
			userId: 'new-user',
			surface: 'google_signup'
		});
		expect(captureServerEventMock).toHaveBeenCalledWith(
			'new-user',
			'signup',
			expect.objectContaining({ signup_method: 'google_oauth', signup_flow: 'login' })
		);
		expect(startSequenceForUserMock).toHaveBeenCalledWith({
			userId: 'new-user',
			signupMethod: 'google_oauth',
			deferFirstEmail: false
		});
	});

	it('removes the account and sends it to sign-up when no consent intent rode along', async () => {
		const deleteUser = vi.fn().mockResolvedValue({ error: null });
		const eq = vi.fn().mockResolvedValue({ error: null });
		const deleteQuery = vi.fn(() => ({ eq }));
		createAdminSupabaseClientMock.mockReturnValue({
			from: vi.fn(() => ({ delete: deleteQuery })),
			auth: { admin: { deleteUser } }
		});
		const { handler, locals } = newAccountOnSignIn();

		const destination = await runLoginCallback(handler);

		expect(destination.pathname).toBe('/auth/register');
		expect(destination.searchParams.get('error')).toBe('policy_unverified');
		expect(eq).toHaveBeenCalledWith('id', 'new-user');
		expect(deleteUser).toHaveBeenCalledWith('new-user');
		expect(locals.session).toBeNull();
		expect(consumeLegalAcceptanceIntentMock).not.toHaveBeenCalled();
		expect(captureServerEventMock).not.toHaveBeenCalled();
		expect(startSequenceForUserMock).not.toHaveBeenCalled();
	});
});
