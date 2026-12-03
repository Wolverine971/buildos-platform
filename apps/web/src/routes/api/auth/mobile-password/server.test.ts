// apps/web/src/routes/api/auth/mobile-password/server.test.ts
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST } from './+server';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('$lib/supabase/admin', () => ({ createAdminSupabaseClient: () => ({ rpc }) }));
vi.mock('$env/static/public', () => ({
	PUBLIC_SUPABASE_ANON_KEY: 'public-fixture',
	PUBLIC_SUPABASE_URL: 'https://fixture.supabase.co'
}));
beforeEach(() => {
	rpc.mockReset().mockResolvedValue({ error: null });
});
afterEach(() => vi.unstubAllGlobals());

it.each([
	[400, { code: 'invalid_credentials' }, 1],
	[400, { code: 'email_not_confirmed' }, 0],
	[429, { code: 'over_request_rate_limit' }, 0],
	[200, { access_token: 'fixture-session' }, 0]
] as const)(
	'preserves the provider result and counts verified failures (%s %j)',
	async (status, payload, calls) => {
		const upstream = vi.fn(async () => Response.json(payload, { status }));
		vi.stubGlobal('fetch', upstream);
		const request = new Request('https://fixture.test/api/auth/mobile-password', {
			method: 'POST',
			headers: { authorization: 'Bearer untrusted' },
			body: JSON.stringify({
				email: 'person@example.test',
				password: 'fixture',
				error_code: 'invalid_credentials'
			})
		});
		const response = await POST({ request } as Parameters<typeof POST>[0]);
		expect(response.status).toBe(status);
		expect(await response.json()).toEqual(payload);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(upstream).toHaveBeenCalledOnce();
		expect(rpc).toHaveBeenCalledTimes(calls);
		if (calls)
			expect(rpc).toHaveBeenCalledWith('record_password_failure', {
				p_email: 'person@example.test'
			});
	}
);
