// apps/web/src/routes/oauth/register/server.test.ts
import { describe, expect, it, vi } from 'vitest';
import { FakeDb } from '$lib/server/agent-call/cross-user-isolation.test-helpers';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { POST } from './+server';

vi.mock('$lib/supabase/admin', () => ({ createAdminSupabaseClient: vi.fn() }));

async function register(metadata: Record<string, string> = {}) {
	vi.mocked(createAdminSupabaseClient).mockReturnValue(new FakeDb() as never);
	const request = new Request('https://build-os.com/oauth/register', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			client_name: 'Desktop client',
			redirect_uris: ['http://127.0.0.1:3250/callback'],
			scope: 'buildos.read',
			...metadata
		})
	});
	const response = await POST({
		request,
		getClientAddress: () => '127.0.0.1'
	} as Parameters<typeof POST>[0]);
	expect(response.status).toBe(201);
	return response.json();
}

describe('OAuth dynamic client registration response', () => {
	it('omits optional website and logo URLs when a client leaves them out', async () => {
		const client = await register();
		expect(client.client_id).toBeTruthy();
		expect(client).not.toHaveProperty('client_uri');
		expect(client).not.toHaveProperty('logo_uri');
	});

	it('returns the supplied website and logo URLs', async () => {
		const metadata = {
			client_uri: 'https://example.com/client',
			logo_uri: 'https://example.com/logo.png'
		};
		expect(await register(metadata)).toMatchObject(metadata);
	});
});
