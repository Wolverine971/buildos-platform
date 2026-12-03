// apps/mobile/tests/password-fetch.test.ts
import { createClient } from '@supabase/supabase-js';
import { afterEach, expect, it, vi } from 'vitest';
import { passwordAwareFetch } from '../src/lib/password-fetch';

afterEach(() => vi.unstubAllGlobals());

it('sends the SDK password check to BuildOS and leaves token refreshes with Supabase', async () => {
	const transport = vi.fn().mockImplementation(
		async () =>
			new Response(
				JSON.stringify({
					code: 'invalid_credentials',
					message: 'Invalid login credentials'
				}),
				{
					status: 400,
					headers: {
						'Content-Type': 'application/json',
						'X-Supabase-Api-Version': '2024-01-01'
					}
				}
			)
	);
	vi.stubGlobal('fetch', transport);
	const authFetch = passwordAwareFetch('https://fixture.supabase.co', 'https://app.example.test');
	const client = createClient('https://fixture.supabase.co', 'public-test-key', {
		global: { fetch: authFetch },
		auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
	});
	const { error } = await client.auth.signInWithPassword({
		email: 'user@example.test',
		password: 'fixture'
	});
	expect(error?.code).toBe('invalid_credentials');
	expect(transport.mock.calls[0][0]).toBe('https://app.example.test/api/auth/mobile-password');
	expect(transport.mock.calls[0][1].headers).toEqual({ 'Content-Type': 'application/json' });
	await authFetch('https://fixture.supabase.co/auth/v1/token?grant_type=refresh_token', {
		method: 'POST'
	});
	expect(transport.mock.calls[1][0]).toBe(
		'https://fixture.supabase.co/auth/v1/token?grant_type=refresh_token'
	);
});
