// apps/web/src/hooks.server.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Handle, RequestEvent } from '@sveltejs/kit';

const mocks = vi.hoisted(() => ({
	createServer: vi.fn(),
	createBearer: vi.fn(),
	logError: vi.fn(),
	adminRpc: vi.fn(),
	upgrade: vi.fn(),
	billingEnabled: false,
	autoUpgrade: false,
	currentEvent: null as RequestEvent | null
}));

vi.mock('$app/server', () => ({
	getRequestEvent: () => {
		if (!mocks.currentEvent) throw new Error('outside a request');
		return mocks.currentEvent;
	}
}));
// SvelteKit's sequence wrapper requires its HTTP tracing request store. Compose
// the real application hooks here without the framework's tracing infrastructure.
vi.mock('@sveltejs/kit/hooks', () => ({
	sequence:
		(...handlers: Handle[]): Handle =>
		({ event, resolve }) => {
			const run = (index: number, current: RequestEvent): ReturnType<Handle> =>
				index === handlers.length
					? resolve(current)
					: handlers[index]!({
							event: current,
							resolve: async (next) => run(index + 1, next)
						});
			return run(0, event);
		}
}));
vi.mock('$lib/supabase', () => ({
	createSupabaseServer: mocks.createServer,
	createSupabaseBearer: mocks.createBearer
}));
vi.mock('$lib/supabase/admin', () => ({
	createAdminSupabaseClient: () => ({ rpc: mocks.adminRpc })
}));
vi.mock('$lib/services/stripe-service', () => ({
	StripeService: class {
		maybeAutoUpgradeToPowerTier = mocks.upgrade;
	}
}));
vi.mock('$lib/server/stripe-config', () => ({ isStripeEnabled: () => true }));
vi.mock('$lib/server/calendar-token-crypto', () => ({
	buildEncryptedCalendarTokenPatch: vi.fn(),
	decodeStoredCalendarTokens: vi.fn()
}));
vi.mock('$lib/server/consumption-billing', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/consumption-billing')>()),
	get CONSUMPTION_BILLING_GUARD_ENABLED() {
		return mocks.billingEnabled;
	},
	get CONSUMPTION_AUTO_POWER_UPGRADE_ENABLED() {
		return mocks.autoUpgrade;
	}
}));
vi.mock('$lib/server/error-tracking', () => ({
	logServerError: mocks.logError,
	getClientIpFromHeaders: () => null,
	getRequestIdFromHeaders: () => null,
	getUserAgentFromHeaders: () => null,
	getSameOriginReferer: () => null
}));

import { handle } from './hooks.server';
import { ApiResponse } from '$lib/utils/api-response';

function fixture(path = '/projects', method = 'GET', headers: Record<string, string> = {}) {
	const profile = {
		id: 'verified-user',
		email: 'profile@example.test',
		is_admin: false,
		deletion_status: null
	};
	const auth = {
		getSession: vi.fn().mockResolvedValue({
			data: {
				session: {
					access_token: 'verified-token',
					user: { id: 'forged-user', is_admin: true }
				}
			},
			error: null
		}),
		getClaims: vi.fn().mockResolvedValue({
			data: {
				claims: {
					sub: profile.id,
					email: 'signed@example.test',
					aud: 'authenticated',
					role: 'authenticated'
				}
			},
			error: null
		}),
		getUser: vi.fn().mockResolvedValue({ data: { user: { id: profile.id } }, error: null }),
		signOut: vi.fn().mockResolvedValue({ error: null })
	};
	const query = {
		select: vi.fn().mockReturnThis(),
		eq: vi.fn().mockReturnThis(),
		single: vi.fn().mockResolvedValue({ data: profile, error: null })
	};
	const from = vi.fn().mockReturnValue(query);
	mocks.createServer.mockReturnValue({ auth, from });
	mocks.createBearer.mockReturnValue({ auth, from });
	const url = new URL(path, 'https://build-os.com');
	const event = {
		url,
		request: new Request(url, { method, headers }),
		locals: {},
		route: { id: path },
		params: {},
		cookies: { getAll: () => [], set: vi.fn() }
	} as unknown as RequestEvent;
	return { event, profile, auth, query, from };
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.billingEnabled = false;
	mocks.autoUpgrade = false;
	mocks.adminRpc.mockReset();
	mocks.upgrade.mockResolvedValue({ upgraded: false });
	mocks.logError.mockResolvedValue(undefined);
});

describe('deployment cookies through the real server hook', () => {
	beforeEach(() => {
		vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_current');
		vi.stubEnv('VERCEL_SKEW_PROTECTION_ENABLED', '1');
	});
	afterEach(() => vi.unstubAllEnvs());

	it.each(['empty', 'document'])(
		'keeps HTML and its assets on the same deployment with Sec-Fetch-Dest: %s',
		async (destination) => {
			const f = fixture('/projects', 'GET', {
				'sec-fetch-dest': destination,
				'sec-fetch-mode': 'navigate',
				cookie: '__vdpl=dpl_previous'
			});
			const response = await handle({
				event: f.event,
				resolve: async () =>
					new Response('<main>Today</main>', {
						headers: {
							'content-type': 'text/html; charset=utf-8',
							'set-cookie': 'session=refreshed; Path=/; HttpOnly'
						}
					})
			});
			expect(response.headers.getSetCookie()).toEqual([
				'session=refreshed; Path=/; HttpOnly',
				'__vdpl=dpl_current; Path=/; SameSite=Strict; Secure; HttpOnly'
			]);
			expect(await response.text()).toBe('<main>Today</main>');
		}
	);

	it.each(['/projects/__data.json', '/api/notifications/unread-count'])(
		'does not repin an open app on a background data request to %s',
		async (path) => {
			const response = await handle({
				event: fixture(path).event,
				resolve: async () => Response.json({ ok: true })
			});
			expect(response.headers.has('set-cookie')).toBe(false);
		}
	);

	it('does not create a deployment cookie outside Vercel', async () => {
		vi.stubEnv('VERCEL_DEPLOYMENT_ID', undefined);
		const response = await handle({
			event: fixture().event,
			resolve: async () =>
				new Response('<main>Today</main>', { headers: { 'content-type': 'text/html' } })
		});
		expect(response.headers.has('set-cookie')).toBe(false);
	});

	it.each(['public, max-age=60, s-maxage=300', 'max-age=0, s-maxage=300'])(
		'keeps CDN-cached pages cookie-free (cache-control: %s)',
		async (cacheControl) => {
			const response = await handle({
				event: fixture('/@someone', 'GET', { 'sec-fetch-dest': 'document' }).event,
				resolve: async () =>
					new Response('<main>Profile</main>', {
						headers: { 'content-type': 'text/html', 'cache-control': cacheControl }
					})
			});
			expect(response.headers.has('set-cookie')).toBe(false);
		}
	);

	it('respects disabled skew protection', async () => {
		vi.stubEnv('VERCEL_SKEW_PROTECTION_ENABLED', undefined);
		const response = await handle({
			event: fixture().event,
			resolve: async () =>
				new Response('<main>Today</main>', { headers: { 'content-type': 'text/html' } })
		});
		expect(response.headers.has('set-cookie')).toBe(false);
	});
});

describe('server hook session verification', () => {
	it('uses the signed identity for the profile query and memoizes checks within a request', async () => {
		const f = fixture();
		await handle({
			event: f.event,
			resolve: async (event) => {
				const [first, second] = await Promise.all([
					event.locals.safeGetSession(),
					event.locals.safeGetSession()
				]);
				expect(first).toBe(second);
				expect(first.user).toBe(f.profile);
				expect(first.session?.user).toEqual({
					id: f.profile.id,
					email: 'signed@example.test'
				});
				return new Response('ok');
			}
		});
		expect(f.auth.getClaims).toHaveBeenCalledTimes(1);
		expect(f.auth.getUser).not.toHaveBeenCalled();
		expect(f.query.eq).toHaveBeenCalledWith('id', f.profile.id);
		expect(f.query.single).toHaveBeenCalledTimes(1);
	});

	it('does not load application data when token verification fails', async () => {
		const f = fixture();
		f.auth.getClaims.mockResolvedValue({ data: null, error: new Error('Invalid signature') });
		await handle({
			event: f.event,
			resolve: async (event) => {
				expect(event.locals.user).toBeNull();
				expect(await event.locals.safeGetSession()).toEqual({ user: null, session: null });
				return new Response('ok');
			}
		});
		expect(f.from).not.toHaveBeenCalled();
	});

	it('fails closed when the SDK throws for an expired or malformed token', async () => {
		const f = fixture();
		f.auth.getClaims.mockRejectedValue(new Error('JWT has expired'));
		const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			await handle({
				event: f.event,
				resolve: async (event) => {
					expect(await event.locals.safeGetSession()).toEqual({
						user: null,
						session: null
					});
					return new Response('ok');
				}
			});
			expect(f.from).not.toHaveBeenCalled();
		} finally {
			errorLog.mockRestore();
		}
	});

	it.each(['pending', 'processing'])('keeps %s account deletions signed out', async (status) => {
		const f = fixture();
		f.query.single.mockResolvedValue({
			data: { ...f.profile, deletion_status: status },
			error: null
		});
		await handle({
			event: f.event,
			resolve: async (event) => {
				expect(event.locals.user).toBeNull();
				expect(event.locals._explicitlyCleared).toBe(true);
				return new Response('ok');
			}
		});
		expect(f.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
	});

	it('retains the fresh Auth check on writes', async () => {
		const f = fixture('/api/onto/projects/id', 'PATCH');
		await handle({ event: f.event, resolve: async () => new Response('ok') });
		expect(f.auth.getUser).toHaveBeenCalledWith('verified-token');
		expect(f.auth.getClaims).not.toHaveBeenCalled();
	});

	it('uses the resolved route for live checks even when URL segments are encoded', async () => {
		const f = fixture('/api/%61dmin/users');
		f.event.route.id = '/api/admin/users';
		await handle({ event: f.event, resolve: async () => new Response('ok') });
		expect(f.auth.getUser).toHaveBeenCalledWith('verified-token');
		expect(f.auth.getClaims).not.toHaveBeenCalled();
	});

	// SvelteKit strips `/__data.json` (and its `x-sveltekit-invalidated` param) before the
	// hook runs, so a client-side admin data load arrives as the page URL plus `isDataRequest`.
	function adminDataRequest() {
		const f = fixture('/admin/users?x=1');
		Object.assign(f.event, { isDataRequest: true, route: { id: '/admin/users' } });
		return f;
	}

	it('checks live Auth and database admin status on SvelteKit admin data requests', async () => {
		const f = adminDataRequest();
		const resolve = vi.fn();
		await expect(handle({ event: f.event, resolve })).rejects.toMatchObject({
			status: 303,
			location: '/projects'
		});
		expect(f.auth.getUser).toHaveBeenCalledWith('verified-token');
		expect(resolve).not.toHaveBeenCalled();
	});

	// SvelteKit routes on the decoded path, so `/%61dmin/users` reaches the admin route while
	// `event.url.pathname` still reads `/%61dmin/users`. A data request can also skip the admin
	// layout's own check, which leaves this hook as the only gate.
	it.each([
		['the matched route', '/admin/users'],
		['no matched route', null]
	])('gates an admin page requested with an encoded path (%s)', async (_label, routeId) => {
		const f = fixture('/%61dmin/users');
		Object.assign(f.event, { isDataRequest: true, route: { id: routeId } });
		const resolve = vi.fn();
		await expect(handle({ event: f.event, resolve })).rejects.toMatchObject({
			status: 303,
			location: '/projects'
		});
		expect(resolve).not.toHaveBeenCalled();
	});

	it('answers a path that cannot be decoded without running the route', async () => {
		const f = fixture('/admin/%E0%A4%A');
		const resolve = vi.fn();
		const response = await handle({ event: f.event, resolve });
		expect(response.status).toBe(400);
		expect(resolve).not.toHaveBeenCalled();
	});

	it('does not fall back to claims after live Auth rejects a sensitive request', async () => {
		const f = adminDataRequest();
		f.auth.getUser.mockResolvedValue({ data: { user: null }, error: new Error('Revoked') });
		await expect(handle({ event: f.event, resolve: vi.fn() })).rejects.toMatchObject({
			status: 303,
			location: '/auth/login?redirect=%2Fadmin%2Fusers%3Fx%3D1'
		});
		expect(f.auth.getClaims).not.toHaveBeenCalled();
		expect(f.from).not.toHaveBeenCalled();
	});
});

describe('bearer sign-in for native clients', () => {
	const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
	const bearerToken = `${encode({ alg: 'ES256' })}.${encode({
		sub: 'verified-user',
		exp: Math.floor(Date.now() / 1000) + 3600
	})}.c2lnbmF0dXJl`;
	const bearer = (path = '/api/today', method = 'GET') =>
		fixture(path, method, { authorization: `Bearer ${bearerToken}` });

	it('signs in from the Authorization header without touching cookies', async () => {
		const f = bearer();
		await handle({
			event: f.event,
			resolve: async (event) => {
				expect(event.locals.authSource).toBe('bearer');
				expect(event.locals.user).toBe(f.profile);
				expect(event.locals.session?.access_token).toBe(bearerToken);
				return new Response('ok');
			}
		});
		expect(mocks.createBearer).toHaveBeenCalledWith(bearerToken);
		expect(mocks.createServer).not.toHaveBeenCalled();
		expect(f.auth.getSession).not.toHaveBeenCalled();
		expect(f.auth.getClaims).toHaveBeenCalledWith(bearerToken);
		expect(f.query.eq).toHaveBeenCalledWith('id', f.profile.id);
		expect(f.event.cookies.set).not.toHaveBeenCalled();
	});

	it('asks Auth for the live user on bearer mutations', async () => {
		const f = bearer('/api/onto/tasks/task-1', 'PATCH');
		await handle({ event: f.event, resolve: async () => new Response('ok') });
		expect(f.auth.getUser).toHaveBeenCalledWith(bearerToken);
		expect(f.auth.getClaims).not.toHaveBeenCalled();
	});

	it('fails closed on a bad bearer token instead of falling back to cookies', async () => {
		const f = bearer();
		f.auth.getClaims.mockResolvedValue({ data: null, error: new Error('Invalid signature') });
		await handle({
			event: f.event,
			resolve: async (event) => {
				expect(event.locals.user).toBeNull();
				expect(await event.locals.safeGetSession()).toEqual({ user: null, session: null });
				return new Response('ok');
			}
		});
		expect(mocks.createServer).not.toHaveBeenCalled();
		expect(f.auth.getSession).not.toHaveBeenCalled();
		expect(f.from).not.toHaveBeenCalled();
	});

	it.each(['boca_live_0123456789abcdef', 'bo_0123456789abcdef'])(
		'leaves agent credentials (%s) to their own routes on the cookie path',
		async (token) => {
			const f = fixture('/api/agent-call', 'POST', { authorization: `Bearer ${token}` });
			f.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
			await handle({
				event: f.event,
				resolve: async (event) => {
					expect(event.locals.authSource).toBe('cookie');
					expect(event.locals.user).toBeNull();
					return new Response('ok');
				}
			});
			expect(mocks.createBearer).not.toHaveBeenCalled();
			expect(mocks.createServer).toHaveBeenCalledTimes(1);
		}
	);

	it('keeps a pending account deletion signed out without a cookie sign-out', async () => {
		const f = bearer();
		f.query.single.mockResolvedValue({
			data: { ...f.profile, deletion_status: 'pending' },
			error: null
		});
		await handle({
			event: f.event,
			resolve: async (event) => {
				expect(event.locals.user).toBeNull();
				expect(event.locals._explicitlyCleared).toBe(true);
				return new Response('ok');
			}
		});
		expect(f.auth.signOut).not.toHaveBeenCalled();
	});

	it('still runs the consumption gate for bearer mutations', async () => {
		mocks.billingEnabled = true;
		mocks.adminRpc.mockResolvedValue({
			data: [{ is_frozen: true, billing_tier: 'explorer' }],
			error: null
		});
		const f = bearer('/api/onto/tasks/task-1', 'POST');
		const resolve = vi.fn(async () => new Response('should not run'));
		const response = await handle({ event: f.event, resolve });
		expect(response.status).toBe(402);
		expect(resolve).not.toHaveBeenCalled();
	});
});

describe('consumption billing through the real server hook', () => {
	beforeEach(() => {
		mocks.billingEnabled = true;
	});
	it.each([
		['/api/onto/tasks/task-1', 'workspace_write'],
		['/api/agent/v2/stream', 'ai_compute']
	])('blocks frozen mutation %s before the handler runs', async (path, capability) => {
		mocks.adminRpc.mockResolvedValue({
			data: [{ is_frozen: true, billing_tier: 'explorer' }],
			error: null
		});
		const f = fixture(path, 'POST');
		const resolve = vi.fn(async () => new Response('should not run'));
		const response = await handle({ event: f.event, resolve });
		expect(response.status).toBe(402);
		expect(await response.json()).toMatchObject({
			code: 'UPGRADE_REQUIRED',
			blocked_capability: capability,
			read_only: true,
			activation_path: '/billing/activate'
		});
		expect(resolve).not.toHaveBeenCalled();
		expect(mocks.adminRpc).toHaveBeenCalledWith(
			'evaluate_user_consumption_gate',
			expect.objectContaining({ p_user_id: 'verified-user' })
		);
	});
	it('blocks a frozen mutation whose path is percent-encoded', async () => {
		mocks.adminRpc.mockResolvedValue({
			data: [{ is_frozen: true, billing_tier: 'explorer' }],
			error: null
		});
		const f = fixture('/%61pi/agent/v2/turns', 'POST');
		f.event.route.id = '/api/agent/v2/turns';
		const resolve = vi.fn(async () => new Response('should not run'));
		const response = await handle({ event: f.event, resolve });
		expect(response.status).toBe(402);
		expect(await response.json()).toMatchObject({ blocked_capability: 'ai_compute' });
		expect(resolve).not.toHaveBeenCalled();
	});
	it.each([
		['/api/onto/tasks/task-1', 'GET'],
		['/api/stripe/checkout', 'POST'],
		['/api/stripe/portal', 'POST'],
		['/api/account/delete', 'POST'],
		['/api/auth/logout', 'POST']
	])('preserves read or recovery access at %s %s', async (path, method) => {
		const f = fixture(path, method);
		const resolve = vi.fn(async () => new Response('allowed'));
		expect((await handle({ event: f.event, resolve })).status).toBe(200);
		expect(resolve).toHaveBeenCalledOnce();
		expect(mocks.adminRpc).not.toHaveBeenCalled();
	});
	it('does not run billing when its rollout flag is off', async () => {
		mocks.billingEnabled = false;
		expect(
			(
				await handle({
					event: fixture('/api/onto/tasks/task-1', 'PATCH').event,
					resolve: async () => new Response('ok')
				})
			).status
		).toBe(200);
		expect(mocks.adminRpc).not.toHaveBeenCalled();
	});
	it.each([false, true])(
		'only checks an automatic tier upgrade when separately enabled (%s)',
		async (enabled) => {
			mocks.autoUpgrade = enabled;
			mocks.adminRpc.mockResolvedValue({
				data: [{ is_frozen: false, billing_tier: 'pro', lifetime_credits_used: 1_000_000 }],
				error: null
			});
			await handle({
				event: fixture('/api/agent/v2/stream', 'POST').event,
				resolve: async () => new Response('ok')
			});
			expect(mocks.adminRpc).toHaveBeenCalledTimes(2);
			expect(mocks.upgrade).toHaveBeenCalledTimes(enabled ? 1 : 0);
			if (enabled)
				expect(mocks.upgrade).toHaveBeenCalledWith('verified-user', expect.any(Object));
		}
	);
	it('does not upgrade after a failed mutation', async () => {
		mocks.autoUpgrade = true;
		mocks.adminRpc.mockResolvedValue({
			data: [{ is_frozen: false, billing_tier: 'pro', lifetime_credits_used: 1_000_000 }],
			error: null
		});
		await handle({
			event: fixture('/api/agent/v2/stream', 'POST').event,
			resolve: async () => new Response('failed', { status: 500 })
		});
		expect(mocks.adminRpc).toHaveBeenCalledTimes(1);
		expect(mocks.upgrade).not.toHaveBeenCalled();
	});
});

describe('generic 500 responses keep their real cause in the error log', () => {
	afterEach(() => {
		mocks.currentEvent = null;
	});

	it('logs the error a route passed to ApiResponse.internalError', async () => {
		const f = fixture('/api/admin/users/u1/activity');
		mocks.currentEvent = f.event;
		const cause = Object.assign(new Error('relation "public.x" does not exist'), {
			code: '42P01'
		});

		const response = await handle({
			event: f.event,
			resolve: async () => ApiResponse.internalError(cause, 'Failed to fetch user activity')
		});

		expect(response.status).toBe(500);
		const body = await response.json();
		expect(JSON.stringify(body)).not.toContain('public.x');
		await vi.waitFor(() =>
			expect(mocks.logError).toHaveBeenCalledWith(
				expect.objectContaining({ operation: 'hooks.response_status' })
			)
		);
		const logged = mocks.logError.mock.calls.find(
			([context]) => context.operation === 'hooks.response_status'
		)?.[0];
		expect(logged.error.message).toBe(
			'Failed to fetch user activity: relation "public.x" does not exist'
		);
		expect(logged.metadata).toMatchObject({
			status: 500,
			publicMessage: 'Failed to fetch user activity',
			causeCode: '42P01'
		});
	});

	it('keeps the plain status message when no cause was reported', async () => {
		const f = fixture('/api/admin/users/u1/activity');
		await handle({
			event: f.event,
			resolve: async () => new Response('boom', { status: 502 })
		});
		await vi.waitFor(() => expect(mocks.logError).toHaveBeenCalled());
		const logged = mocks.logError.mock.calls.find(
			([context]) => context.operation === 'hooks.response_status'
		)?.[0];
		expect(logged.error.message).toBe('Request failed with status 502');
	});
});
