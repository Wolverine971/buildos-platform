// apps/web/src/routes/api/auth/login/server.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { createAuthenticatedSupabaseClientMock, logErrorMock, preflightMock } = vi.hoisted(() => ({
	createAuthenticatedSupabaseClientMock: vi.fn(),
	logErrorMock: vi.fn(),
	preflightMock: vi.fn()
}));

vi.mock('$lib/server/project-visibility', () => ({
	preflightProjectVisibility: preflightMock
}));

vi.mock('$lib/services/errorLogger.service', () => ({
	ErrorLoggerService: {
		getInstance: vi.fn(() => ({
			logError: logErrorMock
		}))
	}
}));

vi.mock('$lib/supabase/authenticated', () => ({
	createAuthenticatedSupabaseClient: createAuthenticatedSupabaseClientMock
}));

import { POST } from './+server';

function createUsersClient({
	existingUser = null,
	insertedUser = null,
	insertError = null
}: {
	existingUser?: Record<string, any> | null;
	insertedUser?: Record<string, any> | null;
	insertError?: { code?: string; message?: string } | null;
}) {
	const maybeSingle = vi.fn().mockResolvedValue({
		data: existingUser,
		error: existingUser ? null : { code: 'PGRST116', message: 'Not found' }
	});
	const insertSingle = vi.fn().mockResolvedValue({
		data: insertError ? null : insertedUser,
		error: insertError
	});
	const insertSelectChain: any = {
		select: vi.fn(() => insertSelectChain),
		single: insertSingle
	};
	const queryBuilder: any = {
		select: vi.fn(() => queryBuilder),
		eq: vi.fn(() => queryBuilder),
		maybeSingle
	};

	return {
		from: vi.fn((table: string) => {
			if (table !== 'users') {
				throw new Error(`Unexpected table: ${table}`);
			}

			return {
				...queryBuilder,
				insert: vi.fn(() => insertSelectChain)
			};
		})
	};
}

function createLocals({
	sessionClient,
	signInUser,
	pendingInvites = []
}: {
	sessionClient: ReturnType<typeof createUsersClient>;
	signInUser: Record<string, any>;
	pendingInvites?: unknown[];
}) {
	return {
		supabase: {
			rpc: vi.fn().mockResolvedValue({ data: pendingInvites, error: null }),
			auth: {
				signInWithPassword: vi.fn().mockResolvedValue({
					data: {
						user: signInUser,
						session: {
							access_token: 'access-token-1',
							refresh_token: 'refresh-token-1'
						}
					},
					error: null
				}),
				setSession: vi.fn().mockResolvedValue({ error: null })
			},
			...sessionClient
		},
		safeGetSession: vi.fn().mockResolvedValue({ user: null }),
		session: null,
		user: null
	};
}

describe('POST /api/auth/login', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		preflightMock.mockResolvedValue({ hasProjects: true, actorId: 'actor-1' });
	});

	it('repairs the public profile through an access-token scoped client', async () => {
		const profileUser = {
			id: 'user-1',
			email: 'user@example.com',
			name: 'User'
		};
		const authUser = {
			id: 'user-1',
			email: 'user@example.com',
			created_at: '2026-04-08T12:00:00.000Z',
			user_metadata: { name: 'User' }
		};

		createAuthenticatedSupabaseClientMock.mockReturnValueOnce(
			createUsersClient({
				insertedUser: profileUser
			})
		);

		const response = await POST({
			request: new Request('http://localhost/api/auth/login', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					email: 'USER@example.com',
					password: 'Password123'
				})
			}),
			locals: createLocals({
				sessionClient: createUsersClient({}),
				signInUser: authUser
			})
		} as any);
		const payload = await response.json();

		expect(response.status).toBe(200);
		expect(payload.success).toBe(true);
		expect(payload.data.user.id).toBe('user-1');
		expect(createAuthenticatedSupabaseClientMock).toHaveBeenCalledWith('access-token-1');
	});

	it('falls back to the request-scoped session client when token-scoped insert fails', async () => {
		const profileUser = {
			id: 'user-1',
			email: 'user@example.com',
			name: 'Recovered User'
		};
		const authUser = {
			id: 'user-1',
			email: 'user@example.com',
			created_at: '2026-04-08T12:00:00.000Z',
			user_metadata: { name: 'Recovered User' }
		};

		createAuthenticatedSupabaseClientMock.mockReturnValueOnce(
			createUsersClient({
				insertError: {
					code: '42501',
					message: 'RLS denied'
				}
			})
		);

		const response = await POST({
			request: new Request('http://localhost/api/auth/login', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					email: 'user@example.com',
					password: 'Password123'
				})
			}),
			locals: createLocals({
				sessionClient: createUsersClient({
					existingUser: profileUser
				}),
				signInUser: authUser
			})
		} as any);
		const payload = await response.json();

		expect(response.status).toBe(200);
		expect(payload.success).toBe(true);
		expect(payload.data.user.name).toBe('Recovered User');
		expect(logErrorMock).toHaveBeenCalledWith(
			expect.objectContaining({ code: '42501' }),
			expect.objectContaining({
				operationType: 'auth_login_profile_insert'
			})
		);
	});

	it('tells the login page about pending invites so it can skip a second round trip', async () => {
		const authUser = {
			id: 'user-1',
			email: 'user@example.com',
			created_at: '2026-04-08T12:00:00.000Z',
			user_metadata: { name: 'User' }
		};
		createAuthenticatedSupabaseClientMock.mockReturnValueOnce(
			createUsersClient({ insertedUser: { id: 'user-1', email: 'user@example.com' } })
		);
		const locals = createLocals({
			sessionClient: createUsersClient({}),
			signInUser: authUser,
			pendingInvites: [{ invite_id: 'invite-1' }]
		});

		const response = await POST({
			request: new Request('http://localhost/api/auth/login', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ email: 'user@example.com', password: 'Password123' })
			}),
			locals
		} as any);
		const payload = await response.json();

		expect(response.status).toBe(200);
		expect(payload.data.hasPendingInvites).toBe(true);
		expect(locals.supabase.rpc).toHaveBeenCalledWith('list_pending_project_invites');
	});

	it('still signs in when the pending-invite check fails', async () => {
		const authUser = {
			id: 'user-1',
			email: 'user@example.com',
			created_at: '2026-04-08T12:00:00.000Z',
			user_metadata: { name: 'User' }
		};
		createAuthenticatedSupabaseClientMock.mockReturnValueOnce(
			createUsersClient({ insertedUser: { id: 'user-1', email: 'user@example.com' } })
		);
		const locals = createLocals({
			sessionClient: createUsersClient({}),
			signInUser: authUser
		});
		locals.supabase.rpc.mockImplementation(async (name: string) =>
			name === 'list_pending_project_invites'
				? { data: null, error: { message: 'rpc unavailable' } }
				: { data: null, error: null }
		);

		const response = await POST({
			request: new Request('http://localhost/api/auth/login', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ email: 'user@example.com', password: 'Password123' })
			}),
			locals
		} as any);
		const payload = await response.json();

		expect(response.status).toBe(200);
		expect(payload.data.hasPendingInvites).toBe(false);
		expect(logErrorMock).toHaveBeenCalledWith(
			expect.objectContaining({ message: 'rpc unavailable' }),
			expect.objectContaining({ operationType: 'auth_login_pending_invites' }),
			'warning'
		);
	});

	it('includes the submitted email when an unconfirmed login is logged', async () => {
		const authError = {
			name: 'AuthApiError',
			message: 'Email not confirmed',
			code: 'email_not_confirmed',
			status: 400
		};
		const locals = {
			supabase: {
				auth: {
					signInWithPassword: vi.fn().mockResolvedValue({
						data: { user: null, session: null },
						error: authError
					})
				}
			},
			safeGetSession: vi.fn(),
			session: null,
			user: null
		};

		const response = await POST({
			request: new Request('http://localhost/api/auth/login', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					email: ' Login.User@AOL.com ',
					password: 'Password123'
				})
			}),
			locals
		} as any);
		const payload = await response.json();

		expect(response.status).toBe(401);
		expect(payload.code).toBe('EMAIL_NOT_CONFIRMED');
		expect(logErrorMock).toHaveBeenCalledWith(
			authError,
			expect.objectContaining({
				submittedEmail: 'login.user@aol.com',
				operationType: 'auth_login',
				metadata: expect.objectContaining({
					emailDomain: 'aol.com',
					reason: 'email_not_confirmed'
				})
			}),
			'warning'
		);
	});

	async function signIn(profile: Record<string, any>) {
		const authUser = {
			id: 'user-1',
			email: 'user@example.com',
			created_at: '2026-04-08T12:00:00.000Z',
			user_metadata: { name: 'User' }
		};
		createAuthenticatedSupabaseClientMock.mockReturnValueOnce(
			createUsersClient({ existingUser: profile })
		);
		const locals = createLocals({ sessionClient: createUsersClient({}), signInUser: authUser });
		const response = await POST({
			request: new Request('http://localhost/api/auth/login', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ email: 'user@example.com', password: 'Password123' })
			}),
			locals
		} as any);
		return { payload: await response.json(), locals };
	}

	const invitePage = '/invites?message=You%20have%20project%20invites%20to%20review';
	it.each([
		{
			redirect: '/oauth/authorize?client_id=desktop&state=keep-me',
			pending: true,
			destination: '/oauth/authorize?client_id=desktop&state=keep-me'
		},
		{ redirect: '/invites/invite-token', pending: false, destination: '/invites/invite-token' },
		{ redirect: '', pending: true, destination: invitePage },
		{ redirect: 'https://example.org', pending: false, destination: '/onboarding' }
	])(
		'continues a native password POST to $destination',
		async ({ redirect, pending, destination }) => {
			const user = { id: 'member', email: 'user@example.com', onboarding_completed_at: null };
			preflightMock.mockResolvedValue({ hasProjects: false, actorId: 'actor-1' });
			createAuthenticatedSupabaseClientMock.mockReturnValue(
				createUsersClient({ existingUser: user })
			);
			const locals = createLocals({
				sessionClient: createUsersClient({ existingUser: user }),
				signInUser: user,
				pendingInvites: pending ? [{}] : []
			});
			const request = new Request('https://build-os.com/api/auth/login', {
				method: 'POST',
				body: new URLSearchParams({
					email: user.email,
					password: 'form-password',
					redirect
				})
			});
			const response = await POST({ request, locals } as any);
			expect(response.status).toBe(303);
			expect(response.headers.get('location')).toBe(destination);
			expect(response.headers.get('cache-control')).toBe('no-store');
			expect(locals.supabase.auth.signInWithPassword).toHaveBeenCalledExactlyOnceWith({
				email: user.email,
				password: 'form-password'
			});
		}
	);

	it('returns a failed native submission to sign-in with the original destination', async () => {
		const target = '/invites/invite-token';
		const request = new Request('https://build-os.com/api/auth/login', {
			method: 'POST',
			body: new URLSearchParams({ email: '', password: 'form-password', redirect: target })
		});
		const response = await POST({ request, locals: {} } as any);
		expect(response.status).toBe(303);
		expect(response.headers.get('location')).toBe(
			'/auth/login?error=password_failed&redirect=' + encodeURIComponent(target)
		);
	});

	it('does not re-check the session Auth just issued (no extra Auth round trip)', async () => {
		const { payload, locals } = await signIn({ id: 'user-1', onboarding_completed_at: null });
		expect(payload.success).toBe(true);
		expect(locals.supabase.auth.setSession).not.toHaveBeenCalled();
	});

	it('sends a brand-new person (no setup, no projects) straight to setup', async () => {
		preflightMock.mockResolvedValue({ hasProjects: false, actorId: 'actor-1' });
		const { payload } = await signIn({ id: 'user-1', onboarding_completed_at: null });
		expect(payload.data.firstScreen).toBe('/onboarding');
		expect(preflightMock).toHaveBeenCalledWith(expect.anything(), 'user-1');
	});

	it('sends people who finished setup, or already have projects, to Today', async () => {
		preflightMock.mockResolvedValue({ hasProjects: false, actorId: 'actor-1' });
		const done = await signIn({ id: 'user-1', onboarding_completed_at: '2026-01-01' });
		expect(done.payload.data.firstScreen).toBe('/');

		preflightMock.mockResolvedValue({ hasProjects: true, actorId: 'actor-1' });
		const hasProjects = await signIn({ id: 'user-1', onboarding_completed_at: null });
		expect(hasProjects.payload.data.firstScreen).toBe('/');
	});
});
