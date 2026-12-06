// apps/web/src/lib/utils/google-oauth.ts
import { APP_HOME_PATH } from '$lib/config/app-home';
import { redirect } from '@sveltejs/kit';
import { PRIVATE_GOOGLE_CLIENT_ID, PRIVATE_GOOGLE_CLIENT_SECRET } from '$env/static/private';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@buildos/shared-types';
import {
	authErrorCodeForGoogleError,
	authErrorPath,
	authNoticePath,
	type AuthErrorCode
} from '$lib/utils/auth-status';
import { ErrorLoggerService } from '$lib/services/errorLogger.service';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { WelcomeSequenceService } from '$lib/server/welcome-sequence.service';
import { getAuthUserCreatedAt, inferAuthUserJustCreated } from '$lib/utils/auth-profile';
import { logSecurityEvent, type SecurityEventLogOptions } from '$lib/server/security-event-logger';
import { captureServerEvent } from '$lib/server/posthog';
import { consumeLegalAcceptanceIntent } from '$lib/server/legal-acceptance';
import { launchSkillIdFromRedirect, skillSignupSource } from '$lib/utils/agent-chat-launch';
import { decodeOAuthStateRedirect, withPostLoginRedirect } from '$lib/server/auth-redirects';
import { inviteFromRedirect } from '$lib/server/people/invite-signup-context';
import { firstScreenAfterSignIn } from '$lib/server/first-screen-after-sign-in';

export interface GoogleProfile {
	id: string;
	email: string;
	name?: string;
	verified_email?: boolean;
}

export interface GoogleTokens {
	access_token: string;
	refresh_token?: string;
	id_token?: string;
	expires_in?: number;
	scope?: string;
	token_type?: string;
}

export class GoogleOAuthError extends Error {
	constructor(
		message: string,
		public code: string,
		public redirectPath: string
	) {
		super(message);
		this.name = 'GoogleOAuthError';
	}
}

type AuthScreenPath = '/auth/login' | '/auth/register';

/** Which sign-in error code a failed step shows; the URL never carries the raw message. */
function authErrorCodeFor(error: unknown, fallback: AuthErrorCode): AuthErrorCode {
	if (!(error instanceof GoogleOAuthError)) return fallback;
	if (error.code === 'profile_setup_failed') return 'account_setup_failed';
	if (error.code === 'no_session_created' || error.code === 'session_creation_failed') {
		return 'session_failed';
	}
	return fallback;
}

export class GoogleOAuthHandler {
	constructor(
		private supabase: SupabaseClient<Database>,
		private locals?: App.Locals,
		private securityEventOptions: SecurityEventLogOptions = {}
	) {}

	private async ensurePublicUserProfile(
		authUser: any,
		tokens: GoogleTokens
	): Promise<{ dbUser: any }> {
		const errorLogger = ErrorLoggerService.getInstance(this.supabase);
		const now = new Date().toISOString();

		const fetchWithClient = async (
			client: SupabaseClient<Database>,
			source: 'session' | 'admin'
		) => {
			const { data, error } = await client
				.from('users')
				.select('*')
				.eq('id', authUser.id)
				.maybeSingle();

			if (!error) {
				return { user: data ?? null, missing: !data };
			}

			if (error.code === 'PGRST116') {
				return { user: null, missing: true };
			}

			await errorLogger.logError(error, {
				endpoint: '/auth/google/callback',
				httpMethod: 'GET',
				operationType: 'auth_google_profile_fetch',
				metadata: {
					source,
					userId: authUser.id
				}
			});
			return { user: null, missing: false };
		};

		const profile = await this.getUserProfile(tokens.access_token).catch(async (error) => {
			await errorLogger.logError(error, {
				endpoint: '/auth/google/callback',
				httpMethod: 'GET',
				operationType: 'auth_google_profile_fetch_google',
				metadata: {
					userId: authUser.id
				}
			});
			return null;
		});

		const profilePayload = {
			id: authUser.id,
			email: authUser.email as string,
			name: profile?.name || authUser.user_metadata?.name || 'User',
			is_admin: false,
			created_at: getAuthUserCreatedAt(authUser),
			updated_at: now
		};

		const insertWithClient = async (
			client: SupabaseClient<Database>,
			source: 'session' | 'admin'
		) => {
			const { data, error } = await client
				.from('users')
				.insert(profilePayload)
				.select()
				.single();
			if (!error) {
				return { user: data, created: true };
			}

			if (error.code === '23505') {
				const { user } = await fetchWithClient(client, source);
				if (user) {
					return { user, created: false };
				}
			}

			await errorLogger.logError(error, {
				endpoint: '/auth/google/callback',
				httpMethod: 'GET',
				operationType: 'auth_google_profile_insert',
				metadata: {
					source,
					userId: authUser.id
				}
			});
			return { user: null, created: false };
		};

		const existingSessionUser = await fetchWithClient(this.supabase, 'session');
		if (existingSessionUser.user) {
			return { dbUser: existingSessionUser.user };
		}

		if (existingSessionUser.missing) {
			const insertedSessionUser = await insertWithClient(this.supabase, 'session');
			if (insertedSessionUser.user) {
				return { dbUser: insertedSessionUser.user };
			}
		}

		try {
			const adminClient = createAdminSupabaseClient();
			const existingAdminUser = await fetchWithClient(adminClient, 'admin');
			if (existingAdminUser.user) {
				return { dbUser: existingAdminUser.user };
			}

			const insertedAdminUser = await insertWithClient(adminClient, 'admin');
			if (insertedAdminUser.user) {
				return { dbUser: insertedAdminUser.user };
			}
		} catch (error) {
			await errorLogger.logError(error, {
				endpoint: '/auth/google/callback',
				httpMethod: 'GET',
				operationType: 'auth_google_profile_admin_fallback',
				metadata: {
					userId: authUser.id
				}
			});
		}

		throw new GoogleOAuthError(
			'Account setup failed. Please try signing in again.',
			'profile_setup_failed',
			'/auth/login'
		);
	}

	/**
	 * Tag a brand-new account that started from a Try in BuildOS link. The post-login redirect rode
	 * the OAuth state, so this is the link the user clicked (first-party, no consent gate). Never
	 * overwrites a source that is already set, and never blocks sign-in.
	 */
	private async recordLaunchSignupSource(userId: string, launchSkillId: string | null) {
		if (!launchSkillId) return;
		try {
			// The session client signInWithIdToken just authenticated; RLS lets a user write
			// their own (unguarded) attribution columns.
			const { error } = await this.supabase
				.from('users')
				.update({ signup_source: skillSignupSource(launchSkillId) })
				.eq('id', userId)
				.is('signup_source', null);
			if (error) console.error('Failed to record Google signup source:', error);
		} catch (error) {
			console.error('Failed to record Google signup source:', error);
		}
	}

	private async clearAuthSession(): Promise<void> {
		try {
			await this.supabase.auth.signOut({ scope: 'local' });
		} catch (error) {
			console.warn('Failed to clear local auth session after OAuth flow issue:', error);
		}

		if (this.locals) {
			this.locals.session = null;
			this.locals.user = null;
		}
	}

	/**
	 * Handle OAuth callback errors
	 */
	handleOAuthError(error: string, redirectPath: AuthScreenPath): never {
		throw redirect(303, authErrorPath(redirectPath, authErrorCodeForGoogleError(error)));
	}

	/**
	 * Exchange authorization code for tokens
	 */
	async exchangeCodeForTokens(code: string, redirectUri: string): Promise<GoogleTokens> {
		const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded',
				Accept: 'application/json'
			},
			body: new URLSearchParams({
				client_id: PRIVATE_GOOGLE_CLIENT_ID,
				client_secret: PRIVATE_GOOGLE_CLIENT_SECRET,
				code,
				grant_type: 'authorization_code',
				redirect_uri: redirectUri
			})
		});

		if (!tokenResponse.ok) {
			const errorData = await tokenResponse.text();
			console.error('Token exchange failed:', errorData);
			throw new GoogleOAuthError(
				'Token exchange failed',
				'token_exchange_failed',
				'/auth/login'
			);
		}

		return await tokenResponse.json();
	}

	/**
	 * Get user profile from Google
	 */
	async getUserProfile(accessToken: string): Promise<GoogleProfile> {
		// Try userinfo v1 endpoint first (most reliable)
		let profileResponse = await fetch(
			'https://www.googleapis.com/oauth2/v1/userinfo?alt=json',
			{
				headers: {
					Authorization: `Bearer ${accessToken}`,
					Accept: 'application/json'
				}
			}
		);

		if (profileResponse.ok) {
			return await profileResponse.json();
		}

		// Fallback to userinfo v2 endpoint
		profileResponse = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
			headers: {
				Authorization: `Bearer ${accessToken}`,
				Accept: 'application/json'
			}
		});

		if (!profileResponse.ok) {
			throw new GoogleOAuthError(
				'Profile fetch failed',
				'profile_fetch_failed',
				'/auth/login'
			);
		}

		return await profileResponse.json();
	}

	/**
	 * Sign in or create user with Supabase
	 */
	async authenticateWithSupabase(tokens: GoogleTokens): Promise<{
		session: any;
		user: any;
		isNewUser: boolean;
	}> {
		const { data, error: authError } = await this.supabase.auth.signInWithIdToken({
			provider: 'google',
			token: tokens.id_token!,
			access_token: tokens.access_token
		});

		if (authError) {
			console.error('Supabase auth error:', authError);
			throw new GoogleOAuthError(
				'Authentication failed',
				'supabase_auth_failed',
				'/auth/login'
			);
		}

		if (!data.session || !data.user) {
			throw new GoogleOAuthError('No session created', 'no_session_created', '/auth/login');
		}

		// IMPORTANT: Verify the session is properly stored
		const { data: sessionData } = await this.supabase.auth.getSession();
		if (!sessionData.session) {
			console.error('Session not properly stored after authentication');
			// Try to set the session manually
			await this.supabase.auth.setSession({
				access_token: data.session.access_token,
				refresh_token: data.session.refresh_token
			});

			// Verify again
			const { data: verifyData } = await this.supabase.auth.getSession();
			if (!verifyData.session) {
				throw new GoogleOAuthError(
					'Failed to establish session',
					'session_creation_failed',
					'/auth/login'
				);
			}
		}

		const isNewUser = inferAuthUserJustCreated(data.user);
		const { dbUser } = await this.ensurePublicUserProfile(data.user, tokens);

		// CRITICAL: Update server-side locals if available
		// This ensures immediate recognition of the authenticated state
		if (this.locals) {
			this.locals.session = data.session;
			this.locals.user = dbUser;
			if (this.locals.user) {
				console.log('Updated server locals with authenticated user:', this.locals.user.id);
			}
		}

		return {
			session: data.session,
			user: data.user,
			isNewUser
		};
	}

	/**
	 * Handle common OAuth callback flow
	 */
	async handleCallback(
		url: URL,
		config: {
			redirectPath: AuthScreenPath;
			successPath: string;
			isRegistration?: boolean;
			legalAcceptanceToken?: string;
		}
	): Promise<never> {
		const code = url.searchParams.get('code');
		const error = url.searchParams.get('error');
		const state = url.searchParams.get('state');
		const stateRedirect = decodeOAuthStateRedirect(state);
		const launchSkillId = launchSkillIdFromRedirect(stateRedirect);
		const flow = config.isRegistration ? 'register' : 'login';
		// A failed attempt goes back to the sign-in screen with the link it started from, so a
		// retry still lands on that page (and its `?chat=`), not on the Workspace.
		const retryPath = (path: string) => withPostLoginRedirect(path, stateRedirect);

		console.log(`Google ${flow} callback received:`, {
			hasCode: !!code,
			hasError: !!error,
			hasState: !!state
		});

		// Handle OAuth errors
		if (error) {
			console.error('Google OAuth error:', error);
			await logSecurityEvent(
				{
					eventType: config.isRegistration
						? 'auth.oauth.register.failed'
						: 'auth.oauth.login.failed',
					category: 'auth',
					outcome: 'failure',
					severity: 'low',
					actorType: 'anonymous',
					reason: error,
					metadata: {
						provider: 'google',
						flow,
						oauthError: error
					}
				},
				this.securityEventOptions
			);
			throw redirect(
				303,
				retryPath(authErrorPath(config.redirectPath, authErrorCodeForGoogleError(error)))
			);
		}

		if (!code) {
			console.error('No authorization code received');
			await logSecurityEvent(
				{
					eventType: config.isRegistration
						? 'auth.oauth.register.failed'
						: 'auth.oauth.login.failed',
					category: 'auth',
					outcome: 'failure',
					severity: 'low',
					actorType: 'anonymous',
					reason: 'missing_authorization_code',
					metadata: {
						provider: 'google',
						flow
					}
				},
				this.securityEventOptions
			);
			throw redirect(303, retryPath(authErrorPath(config.redirectPath, 'google_failed')));
		}

		// Process authentication
		let tokens: GoogleTokens;
		let authResult: { session: any; user: any; isNewUser: boolean };

		// Step 1: Exchange code for tokens
		try {
			const redirectUri = `${url.origin}${url.pathname}`;
			tokens = await this.exchangeCodeForTokens(code, redirectUri);
		} catch (error: any) {
			console.error('Token exchange failed:', error);
			const errorMessage =
				error instanceof GoogleOAuthError
					? error.message
					: 'Failed to exchange authorization code';
			await logSecurityEvent(
				{
					eventType: config.isRegistration
						? 'auth.oauth.register.failed'
						: 'auth.oauth.login.failed',
					category: 'auth',
					outcome: 'failure',
					severity: 'medium',
					actorType: 'anonymous',
					reason: errorMessage,
					metadata: {
						provider: 'google',
						flow,
						stage: 'token_exchange'
					}
				},
				this.securityEventOptions
			);
			throw redirect(
				303,
				retryPath(
					authErrorPath(config.redirectPath, authErrorCodeFor(error, 'google_failed'))
				)
			);
		}

		// Step 2: Authenticate with Supabase
		try {
			authResult = await this.authenticateWithSupabase(tokens);
			console.log(
				`Google ${config.isRegistration ? 'registration' : 'login'} successful for user:`,
				authResult.user.id
			);
		} catch (error: any) {
			console.error('Supabase authentication failed:', error);
			await this.clearAuthSession();
			const errorMessage =
				error instanceof GoogleOAuthError
					? error.message
					: 'Authentication failed. Please try again.';
			await logSecurityEvent(
				{
					eventType: config.isRegistration
						? 'auth.oauth.register.failed'
						: 'auth.oauth.login.failed',
					category: 'auth',
					outcome: 'failure',
					severity: 'medium',
					actorType: 'anonymous',
					reason: errorMessage,
					metadata: {
						provider: 'google',
						flow,
						stage: 'supabase_auth'
					}
				},
				this.securityEventOptions
			);
			throw redirect(
				303,
				retryPath(
					authErrorPath(config.redirectPath, authErrorCodeFor(error, 'session_failed'))
				)
			);
		}

		// Step 3: Handle registration-specific logic
		if (config.isRegistration && !authResult.isNewUser) {
			await this.clearAuthSession();
			await logSecurityEvent(
				{
					eventType: 'auth.oauth.register_denied',
					category: 'auth',
					outcome: 'denied',
					severity: 'low',
					actorType: 'user',
					actorUserId: authResult.user?.id ?? null,
					reason: 'account_already_exists',
					metadata: {
						provider: 'google',
						flow,
						isNewUser: authResult.isNewUser
					}
				},
				this.securityEventOptions
			);
			throw redirect(303, retryPath(authNoticePath('/auth/login', 'account_exists')));
		}

		// A Google account that has never signed in is created on the sign-in path as well as
		// the sign-up path, so every brand-new account gets the same treatment: policy
		// acceptance, the signup event, and the welcome sequence.
		if (authResult.isNewUser) {
			let legalAcceptanceRecorded = false;
			try {
				legalAcceptanceRecorded = config.legalAcceptanceToken
					? await consumeLegalAcceptanceIntent({
							token: config.legalAcceptanceToken,
							userId: authResult.user.id,
							surface: 'google_signup'
						})
					: false;
			} catch (acceptanceError) {
				console.error('Google registration legal acceptance error:', acceptanceError);
			}

			if (!legalAcceptanceRecorded) {
				try {
					const adminClient = createAdminSupabaseClient();
					const { error: profileCleanupError } = await adminClient
						.from('users')
						.delete()
						.eq('id', authResult.user.id);
					if (profileCleanupError) {
						console.error(
							'Failed to clean up Google public user without legal acceptance:',
							profileCleanupError
						);
					}
					await adminClient.auth.admin.deleteUser(authResult.user.id);
				} catch (cleanupError) {
					console.error(
						'Failed to clean up Google account without legal acceptance:',
						cleanupError
					);
				}
				await this.clearAuthSession();
				throw redirect(
					303,
					retryPath(authErrorPath('/auth/register', 'policy_unverified'))
				);
			}

			// UTM attribution can't ride the OAuth redirect; the client-side
			// identify() attaches first-touch person properties after login.
			// The Try in BuildOS launch does ride it (state.redirect).
			await captureServerEvent(authResult.user.id, 'signup', {
				signup_method: 'google_oauth',
				signup_flow: flow,
				launch_skill: launchSkillId,
				...(launchSkillId ? { signup_source: skillSignupSource(launchSkillId) } : {})
			});

			try {
				const adminClient = createAdminSupabaseClient();
				await new WelcomeSequenceService(adminClient).startSequenceForUser({
					userId: authResult.user.id,
					signupMethod: 'google_oauth',
					// From an invite: the hourly run sends email 1 after they accept.
					deferFirstEmail: Boolean(inviteFromRedirect(stateRedirect))
				});
			} catch (welcomeError) {
				console.error(
					'Failed to start welcome sequence after Google registration:',
					welcomeError
				);
				const errorLogger = ErrorLoggerService.getInstance(this.supabase);
				await errorLogger.logError(welcomeError, {
					userId: authResult.user.id,
					endpoint: '/auth/google/callback',
					httpMethod: 'GET',
					operationType: 'welcome_sequence_start',
					metadata: {
						flow: 'google_oauth',
						isRegistration: Boolean(config.isRegistration)
					}
				});
			}
		}

		if (authResult.isNewUser) {
			await this.recordLaunchSignupSource(authResult.user.id, launchSkillId);
		}

		// Step 4: Add delay to ensure everything propagates
		await new Promise((resolve) => setTimeout(resolve, 200));

		// Optional: route to pending invites when no explicit redirect is provided
		let pendingInviteRedirect: string | null = null;
		if (!stateRedirect) {
			try {
				const { data: pendingInvites, error: pendingError } = await this.supabase.rpc(
					'list_pending_project_invites'
				);
				if (pendingError) {
					const errorLogger = ErrorLoggerService.getInstance(this.supabase);
					await errorLogger.logError(pendingError, {
						userId: authResult?.user?.id,
						endpoint: '/api/onto/invites/pending',
						httpMethod: 'GET',
						operationType: 'project_invites_pending_list',
						metadata: {
							source: 'google_oauth',
							flow: config.isRegistration ? 'register' : 'login'
						}
					});
				}
				if (!pendingError && Array.isArray(pendingInvites) && pendingInvites.length > 0) {
					pendingInviteRedirect = `/invites?message=${encodeURIComponent(
						'You have pending invites'
					)}`;
				}
			} catch (err) {
				console.warn('[Auth] Failed to check pending invites after OAuth:', err);
				const errorLogger = ErrorLoggerService.getInstance(this.supabase);
				await errorLogger.logError(err, {
					userId: authResult?.user?.id,
					endpoint: '/api/onto/invites/pending',
					httpMethod: 'GET',
					operationType: 'project_invites_pending_list',
					metadata: {
						source: 'google_oauth',
						flow: config.isRegistration ? 'register' : 'login'
					}
				});
			}
		}

		// Step 5: Build and execute redirect. Without a more specific destination, a brand-new
		// person goes straight to setup instead of loading the Workspace only to be redirected there.
		const successPath =
			!stateRedirect && !pendingInviteRedirect && config.successPath === APP_HOME_PATH
				? await firstScreenAfterSignIn(this.supabase, authResult.user)
				: config.successPath;
		const redirectUrl = new URL(
			stateRedirect ?? pendingInviteRedirect ?? successPath,
			url.origin
		);

		// Add parameters to trigger client-side refresh
		redirectUrl.searchParams.set('auth_success', 'true');
		redirectUrl.searchParams.set('auth_time', Date.now().toString());

		// Add a unique key to force invalidation
		const authKey = Math.random().toString(36).substring(2) + Date.now().toString(36);
		redirectUrl.searchParams.set('auth_key', authKey);

		if (authResult.isNewUser || config.isRegistration) {
			redirectUrl.searchParams.set('new_user', 'true');
			if (config.isRegistration) {
				redirectUrl.searchParams.set('onboarding', 'true');
				redirectUrl.searchParams.set(
					'message',
					'Welcome to BuildOS! Your account has been created successfully.'
				);
			}
		}

		await logSecurityEvent(
			{
				eventType: config.isRegistration
					? 'auth.oauth.register.succeeded'
					: 'auth.oauth.login.succeeded',
				category: 'auth',
				outcome: 'success',
				severity: 'info',
				actorType: 'user',
				actorUserId: authResult.user?.id ?? null,
				metadata: {
					provider: 'google',
					flow,
					isNewUser: authResult.isNewUser,
					redirectPath: redirectUrl.pathname
				}
			},
			this.securityEventOptions
		);

		console.log('Redirecting to:', redirectUrl.pathname);
		throw redirect(303, redirectUrl.pathname + redirectUrl.search);
	}
}
