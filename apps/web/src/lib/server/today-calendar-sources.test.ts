// apps/web/src/lib/server/today-calendar-sources.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Lookup = { count: number | null; error: { message: string } | null };

const lookups: { tokens: Lookup; connections: Lookup } = {
	tokens: { count: 0, error: null },
	connections: { count: 0, error: null }
};

/** A chainable stand-in for the Supabase query builder that resolves to the table's lookup. */
function query(result: Lookup) {
	const chain: Record<string, unknown> = {};
	for (const method of ['select', 'eq', 'is']) chain[method] = () => chain;
	chain.then = (resolve: (value: Lookup) => unknown) => resolve(result);
	return chain;
}

vi.mock('$env/dynamic/private', () => ({ env: {} }));
vi.mock('$lib/server/google-calendar-connection.service', () => ({
	GoogleCalendarConnectionService: vi.fn()
}));
vi.mock('$lib/server/google-calendar-feature', () => ({
	isMultiCalendarUserAllowed: () => true
}));
vi.mock('$lib/supabase/admin', () => ({
	createAdminSupabaseClient: () => ({
		from: (table: string) =>
			query(table === 'user_calendar_tokens' ? lookups.tokens : lookups.connections)
	})
}));

const { hasGoogleCalendarConnection } = await import('./today-calendar-sources');

const failed = { count: null, error: { message: 'lookup failed' } };

describe('hasGoogleCalendarConnection', () => {
	beforeEach(() => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		lookups.tokens = { count: 0, error: null };
		lookups.connections = { count: 0, error: null };
	});

	it('is false only when both lookups worked and found nothing', async () => {
		await expect(hasGoogleCalendarConnection('user-1')).resolves.toBe(false);
	});

	it('is true when either lookup finds a calendar', async () => {
		lookups.tokens = { count: 1, error: null };
		await expect(hasGoogleCalendarConnection('user-1')).resolves.toBe(true);

		lookups.tokens = { count: 0, error: null };
		lookups.connections = { count: 2, error: null };
		await expect(hasGoogleCalendarConnection('user-1')).resolves.toBe(true);
	});

	it("assumes connected when one lookup failed and the other found nothing, so nobody's nagged", async () => {
		lookups.tokens = failed;
		await expect(hasGoogleCalendarConnection('user-1')).resolves.toBe(true);

		lookups.tokens = { count: 0, error: null };
		lookups.connections = failed;
		await expect(hasGoogleCalendarConnection('user-1')).resolves.toBe(true);
	});

	it('assumes connected when both lookups failed', async () => {
		lookups.tokens = failed;
		lookups.connections = failed;
		await expect(hasGoogleCalendarConnection('user-1')).resolves.toBe(true);
	});
});
