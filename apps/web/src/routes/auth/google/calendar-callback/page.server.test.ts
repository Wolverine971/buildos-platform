// apps/web/src/routes/auth/google/calendar-callback/page.server.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	GoogleOAuthService,
	LEGACY_CALENDAR_STATE_TTL_MS
} from '$lib/services/google-oauth-service';
import { load } from './+page.server';

const { upsert, logSecurityEvent } = vi.hoisted(() => ({
	upsert: vi.fn(),
	logSecurityEvent: vi.fn()
}));

vi.mock('$lib/supabase/admin', () => ({
	createAdminSupabaseClient: () => ({
		from: (table: string) => {
			expect(table).toBe('calendar_oauth_states');
			return { upsert };
		}
	})
}));
vi.mock('$lib/services/calendar-webhook-service', () => ({
	CalendarWebhookService: class {
		async registerWebhook() {
			return { success: true };
		}
	}
}));
vi.mock('$lib/server/google-calendar-feature', () => ({ isMultiCalendarUserAllowed: () => false }));
vi.mock('$lib/server/security-event-logger', () => ({
	getSecurityRequestContext: () => ({}),
	getSecurityEventLogOptions: () => ({}),
	logSecurityEvent
}));
vi.mock('$lib/server/error-tracking', () => ({ logServerError: vi.fn() }));

const secret = 'test-only-signing-key';
const owner = 'calendar-owner';

function signedState(issuedAt = Date.now()) {
	return GoogleOAuthService.encodeCalendarState(
		{ userId: owner, nonce: 'n'.repeat(32), issuedAt, redirectPath: '/calendar' },
		secret
	);
}

async function callback(state: string, query: Record<string, string>, userId = owner) {
	const url = new URL('https://build-os.example/auth/google/calendar-callback');
	url.search = new URLSearchParams({ state, ...query }).toString();
	try {
		await load({
			url,
			request: new Request(url),
			locals: { safeGetSession: async () => ({ user: { id: userId } }), supabase: {} }
		} as unknown as Parameters<typeof load>[0]);
	} catch (redirect) {
		if (redirect && typeof redirect === 'object' && 'location' in redirect) {
			return new URL(String(redirect.location), url).searchParams;
		}
		throw redirect;
	}
	throw new Error('Expected callback redirect');
}

describe('legacy Calendar callback', () => {
	beforeEach(() => {
		vi.stubEnv('PRIVATE_GOOGLE_CLIENT_SECRET', secret);
		vi.spyOn(GoogleOAuthService.prototype, 'exchangeCodeForTokens').mockResolvedValue({
			success: true
		});
		const claimed = new Set<string>();
		upsert.mockReset().mockImplementation((row, options) => ({
			select: async () => {
				expect(options).toEqual({ onConflict: 'state_hash', ignoreDuplicates: true });
				expect(row.consumed_at).toBeTruthy();
				if (claimed.has(row.state_hash)) return { data: [], error: null };
				claimed.add(row.state_hash);
				return { data: [{ id: 'claim' }], error: null };
			}
		}));
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
	});

	it('allows one exchange when two callbacks arrive together for the same signed nonce', async () => {
		const state = signedState();
		const results = await Promise.all([
			callback(state, { code: 'fixture' }),
			callback(state, { code: 'fixture' })
		]);
		expect(results.map((p) => p.get('success') ?? p.get('error')).sort()).toEqual([
			'calendar_connected',
			'invalid_state'
		]);
		expect(GoogleOAuthService.prototype.exchangeCodeForTokens).toHaveBeenCalledOnce();
	});

	it.each([
		[{ error: 'access_denied' }, 'access_denied'],
		[{}, 'no_authorization_code']
	] as const)(
		'consumes a callback without a code before returning its error',
		async (query, error) => {
			const state = signedState();
			expect((await callback(state, query)).get('error')).toBe(error);
			expect((await callback(state, { code: 'fixture' })).get('error')).toBe('invalid_state');
			expect(GoogleOAuthService.prototype.exchangeCodeForTokens).not.toHaveBeenCalled();
		}
	);

	it('rejects another user, expired state, and invalid signatures before claiming', async () => {
		const state = signedState();
		for (const [value, user] of [
			[state, 'another-user'],
			[signedState(Date.now() - LEGACY_CALENDAR_STATE_TTL_MS - 1000), owner],
			['invalid', owner]
		] as const) {
			expect((await callback(value, { code: 'fixture' }, user)).get('error')).toBe(
				'invalid_state'
			);
		}
		expect(upsert).not.toHaveBeenCalled();
		expect((await callback(state, { code: 'fixture' })).get('success')).toBe(
			'calendar_connected'
		);
	});

	it('stops before exchanging a code when the claim cannot be recorded', async () => {
		upsert.mockReturnValueOnce({ select: async () => ({ error: { code: 'unavailable' } }) });
		expect((await callback(signedState(), { code: 'fixture' })).get('error')).toBe(
			'invalid_state'
		);
		expect(GoogleOAuthService.prototype.exchangeCodeForTokens).not.toHaveBeenCalled();
	});
});
