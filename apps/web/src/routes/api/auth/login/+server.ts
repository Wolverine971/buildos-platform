// apps/web/src/routes/api/auth/login/+server.ts
import { APP_HOME_PATH } from '$lib/config/app-home';
import type { RequestEvent, RequestHandler } from './$types';
import { passwordLoginDestination } from '$lib/utils/auth-redirect';
import { authErrorPath } from '$lib/utils/auth-status';
import { withPostLoginRedirect } from '$lib/server/auth-redirects';
import type { User } from '@supabase/supabase-js';
import { firstScreenFromProjectCheck } from '$lib/server/first-screen-after-sign-in';
import { preflightProjectVisibility } from '$lib/server/project-visibility';
import { z } from 'zod';
import {
	buildUserProfilePayload,
	ensureUserProfileWithAuthenticatedSession
} from '$lib/server/auth-user-profile';
import { ApiResponse, ErrorCode, HttpStatus } from '$lib/utils/api-response';
import { ErrorLoggerService } from '$lib/services/errorLogger.service';
import {
	getEmailDomain,
	getSecurityEventLogOptions,
	getSecurityRequestContext,
	logSecurityEvent
} from '$lib/server/security-event-logger';
import { parseJsonRequest } from '$lib/utils/request-validation';
import { recordInvalidPassword } from '$lib/server/password-failures';

const loginRequestSchema = z
	.object({
		email: z.string(),
		password: z.string()
	})
	.strict();

function isEmailNotConfirmedError(error: { message?: string } | null | undefined): boolean {
	const message = (error?.message || '').toLowerCase();
	return message.includes('email not confirmed') || message.includes('email not verified');
}

function buildFallbackUser(authUser: User) {
	return {
		...buildUserProfilePayload(authUser),
		timezone: 'UTC'
	};
}

/** Never fails the login: an unanswered invite check just means the default landing page. */
async function checkPendingInvites(
	supabase: App.Locals['supabase'],
	errorLogger: ReturnType<typeof ErrorLoggerService.getInstance>,
	requestId: string | undefined
): Promise<boolean> {
	try {
		const { data, error } = await supabase.rpc('list_pending_project_invites');
		if (error) throw error;
		return Array.isArray(data) && data.length > 0;
	} catch (error) {
		await errorLogger.logError(
			error,
			{
				endpoint: '/api/auth/login',
				httpMethod: 'POST',
				operationType: 'auth_login_pending_invites',
				requestId
			},
			'warning'
		);
		return false;
	}
}

export const POST: RequestHandler = async (event) => {
	const mediaType = event.request.headers
		.get('content-type')
		?.split(';', 1)[0]
		?.trim()
		.toLowerCase();
	if (mediaType === 'application/x-www-form-urlencoded') {
		const form = new URLSearchParams(await event.request.text());
		const response = await signIn(event, {
			email: form.get('email') ?? '',
			password: form.get('password') ?? ''
		});
		const result = await response.json();
		const target = form.get('redirect');
		const errorCode =
			result.code === ErrorCode.EMAIL_NOT_CONFIRMED
				? 'email_not_confirmed'
				: 'password_failed';
		const location = response.ok
			? passwordLoginDestination(target, result.data)
			: withPostLoginRedirect(authErrorPath('/auth/login', errorCode), target);
		return new Response(null, {
			status: 303,
			headers: { Location: location, 'Cache-Control': 'no-store' }
		});
	}

	const parsed = await parseJsonRequest(event.request, loginRequestSchema);
	if (!parsed.ok) return parsed.response;
	return signIn(event, parsed.data);
};

async function signIn(
	{ request, platform, locals }: RequestEvent,
	{ email, password }: z.infer<typeof loginRequestSchema>
): Promise<Response> {
	const { supabase } = locals;

	if (!email || !password) {
		return ApiResponse.error(
			'Email and password are required',
			HttpStatus.BAD_REQUEST,
			ErrorCode.MISSING_FIELD,
			{ fields: ['email', 'password'] }
		);
	}

	const normalizedEmail = email.trim().toLowerCase();
	const emailDomain = getEmailDomain(normalizedEmail);
	const requestContext = getSecurityRequestContext(request);
	const securityEventOptions = getSecurityEventLogOptions(platform);
	const requestId = requestContext.requestId ?? undefined;
	const attemptMetadata = {
		emailDomain,
		flow: 'password'
	};

	// Per-step timings (Server-Timing header in dev, or with PERF_TIMING=true).
	const measure = <T>(name: string, fn: () => Promise<T>): Promise<T> =>
		locals.serverTiming ? locals.serverTiming.measure(name, fn) : fn();

	try {
		const errorLogger = ErrorLoggerService.getInstance(supabase);

		// Sign in using the server-side client
		const { data, error } = await measure('login.password', () =>
			supabase.auth.signInWithPassword({
				email: normalizedEmail,
				password
			})
		);

		if (error) {
			await recordInvalidPassword(normalizedEmail, error);
			const emailNotConfirmed = isEmailNotConfirmedError(error);
			await logSecurityEvent(
				{
					eventType: 'auth.login.failed',
					category: 'auth',
					outcome: 'failure',
					severity: emailNotConfirmed ? 'low' : 'medium',
					actorType: 'anonymous',
					reason: emailNotConfirmed ? 'email_not_confirmed' : 'login_failed',
					...requestContext,
					metadata: {
						...attemptMetadata,
						authProviderErrorCode: error.code,
						authProviderStatus: error.status
					}
				},
				securityEventOptions
			);
			await errorLogger.logError(
				error,
				{
					submittedEmail: normalizedEmail,
					endpoint: '/api/auth/login',
					httpMethod: 'POST',
					operationType: 'auth_login',
					requestId,
					metadata: {
						...attemptMetadata,
						authProviderErrorCode: error.code,
						authProviderStatus: error.status,
						reason: emailNotConfirmed ? 'email_not_confirmed' : 'login_failed'
					}
				},
				'warning'
			);

			if (emailNotConfirmed) {
				return ApiResponse.error(
					'Your email is not confirmed yet. Check your inbox and spam folder for the confirmation email.',
					HttpStatus.UNAUTHORIZED,
					ErrorCode.EMAIL_NOT_CONFIRMED,
					{
						reason: 'email_not_confirmed',
						action: 'check_email'
					}
				);
			}

			return ApiResponse.unauthorized(error.message);
		}

		if (!data.session) {
			await logSecurityEvent(
				{
					eventType: 'auth.login.failed',
					category: 'auth',
					outcome: 'failure',
					severity: 'medium',
					actorType: 'anonymous',
					reason: 'session_missing',
					...requestContext,
					metadata: attemptMetadata
				},
				securityEventOptions
			);
			await errorLogger.logError(
				new Error('Login failed - no session created'),
				{
					endpoint: '/api/auth/login',
					httpMethod: 'POST',
					operationType: 'auth_login',
					requestId,
					metadata: {
						...attemptMetadata
					}
				},
				'warning'
			);
			return ApiResponse.error(
				'Login failed - no session created',
				HttpStatus.UNAUTHORIZED,
				ErrorCode.OPERATION_FAILED
			);
		}

		// signInWithPassword has already stored the new session on this server client (its cookie
		// storage), so the steps below run signed in. A setSession call here used to re-check the
		// token Auth had just issued: one more round trip to Auth on every login, for nothing.
		locals.session = data.session;
		locals.user = null;
		const authUser = data.user;

		// Everything below needs only the signed-in user, so it runs side by side instead of one
		// after another. The project check that picks a brand-new person's first screen starts
		// now too (it never throws), so they don't wait for it after the profile.
		const projectCheck = authUser
			? measure('login.project_check', () =>
					preflightProjectVisibility(supabase, authUser.id)
				)
			: null;

		const profileStep = (async () => {
			if (!authUser) return { user: null, hydrated: false };
			let resolved:
				| Awaited<ReturnType<typeof ensureUserProfileWithAuthenticatedSession>>
				| NonNullable<Awaited<ReturnType<App.Locals['safeGetSession']>>['user']>
				| null = await measure('login.profile', () =>
				ensureUserProfileWithAuthenticatedSession({
					authUser,
					accessToken: data.session.access_token,
					sessionClient: locals.supabase,
					errorLogger,
					endpoint: '/api/auth/login',
					fetchOperationType: 'auth_login_profile_fetch',
					insertOperationType: 'auth_login_profile_insert',
					metadata: {
						emailDomain,
						flow: 'password'
					}
				})
			);

			// If profile resolution failed in ensureUserProfile, retry through the
			// normal session path once before downgrading to a fallback payload.
			if (!resolved) {
				const { user: safeSessionUser } = await locals.safeGetSession();
				if (safeSessionUser) resolved = safeSessionUser;
			}
			if (resolved) return { user: resolved, hydrated: true };

			await errorLogger.logError(
				new Error('Login succeeded but user profile remained unavailable'),
				{
					endpoint: '/api/auth/login',
					httpMethod: 'POST',
					operationType: 'auth_login_profile_required',
					requestId,
					metadata: {
						...attemptMetadata,
						userId: authUser.id
					}
				},
				'warning'
			);
			// Do not hard-fail authentication on profile read race conditions.
			// A subsequent request can rehydrate from the canonical users row.
			return { user: buildFallbackUser(authUser), hydrated: false };
		})();

		const [profile, hasPendingInvites, firstScreen] = await Promise.all([
			profileStep,
			// Answered here so the login page can route straight to /invites without a second
			// round trip after sign-in.
			measure('login.invites', () => checkPendingInvites(supabase, errorLogger, requestId)),
			// A brand-new person goes straight to setup instead of through the Workspace's redirect.
			profileStep.then(({ user, hydrated }) =>
				hydrated && user && projectCheck
					? firstScreenFromProjectCheck(user, projectCheck)
					: APP_HOME_PATH
			),
			profileStep.then(({ hydrated }) =>
				measure('login.security_log', () =>
					logSecurityEvent(
						{
							eventType: 'auth.login.succeeded',
							category: 'auth',
							outcome: 'success',
							severity: 'info',
							actorType: 'user',
							actorUserId: authUser?.id ?? null,
							...requestContext,
							metadata: {
								...attemptMetadata,
								profileHydrated: hydrated
							}
						},
						securityEventOptions
					)
				)
			)
		]);
		const profileUser = profile.user;
		if (profileUser) locals.user = profileUser as any;

		// Return success with user data
		return ApiResponse.success(
			{
				user: profileUser,
				hasPendingInvites,
				firstScreen
			},
			'Logged in successfully'
		);
	} catch (err: any) {
		console.error('Server login error:', err);
		await logSecurityEvent(
			{
				eventType: 'auth.login.error',
				category: 'auth',
				outcome: 'failure',
				severity: 'medium',
				actorType: 'anonymous',
				reason: err instanceof Error ? err.message : 'login_error',
				...requestContext,
				metadata: attemptMetadata
			},
			securityEventOptions
		);
		const errorLogger = ErrorLoggerService.getInstance(supabase);
		await errorLogger.logError(err, {
			endpoint: '/api/auth/login',
			httpMethod: 'POST',
			operationType: 'auth_login',
			requestId,
			metadata: {
				...attemptMetadata
			}
		});
		return ApiResponse.internalError(err, 'Login failed');
	}
}
