// apps/web/src/routes/oauth/revoke/server.test.ts
import { createHash } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from './+server';
const { rpc, lookup } = vi.hoisted(() => ({ rpc: vi.fn(), lookup: vi.fn() }));
vi.mock('$lib/supabase/admin', () => ({
	createAdminSupabaseClient: () => ({
		rpc,
		from: () => ({ select: () => ({ eq: () => ({ maybeSingle: lookup }) }) })
	})
}));
beforeEach(() => {
	rpc.mockReset().mockResolvedValue({ error: null });
	lookup.mockResolvedValue({
		data: {
			client_id: 'fixture',
			status: 'active',
			client_type: 'confidential',
			client_secret_hash: createHash('sha256').update('fixture-secret').digest('hex'),
			redirect_uris: ['https://fixture.example.test/callback'],
			allowed_scopes: ['buildos.read']
		}
	});
});

it.each([
	['fixture-secret', 200],
	['incorrect', 401],
	['', 401]
] as const)('authenticates the confidential client before revocation', async (secret, expected) => {
	const request = new Request('https://buildos.example.test/oauth/revoke', {
		method: 'POST',
		body: new URLSearchParams({
			token: 'fixture-token',
			client_id: 'fixture',
			client_secret: secret
		})
	});
	const response = await POST({ request } as Parameters<typeof POST>[0]);
	expect(response.status).toBe(expected);
	if (expected === 200)
		expect(rpc).toHaveBeenCalledWith('revoke_agent_oauth_credential', {
			p_client_id: 'fixture',
			p_token_hash: createHash('sha256').update('fixture-token').digest('hex')
		});
	else expect(rpc).not.toHaveBeenCalled();
});
