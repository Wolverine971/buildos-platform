// apps/web/src/lib/server/first-screen-after-sign-in.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { needsOnboarding } = vi.hoisted(() => ({ needsOnboarding: vi.fn() }));
vi.mock('$lib/server/project-visibility', () => ({ needsOnboarding }));

import { firstScreenAfterSignIn } from './first-screen-after-sign-in';

function profileClient(row: Record<string, unknown> | null, error: unknown = null) {
	const query = {
		select: vi.fn(() => query),
		eq: vi.fn(() => query),
		maybeSingle: vi.fn(async () => ({ data: row, error }))
	};
	return { from: vi.fn(() => query) } as never;
}

describe('firstScreenAfterSignIn', () => {
	beforeEach(() => {
		needsOnboarding.mockReset();
	});

	it('sends a brand-new person straight to setup', async () => {
		needsOnboarding.mockResolvedValue(true);
		const user = { id: 'user-1', onboarding_completed_at: null };
		await expect(firstScreenAfterSignIn(profileClient(null), user)).resolves.toBe(
			'/onboarding'
		);
		expect(needsOnboarding).toHaveBeenCalledWith(expect.anything(), user);
	});

	it('sends everyone else to Today', async () => {
		needsOnboarding.mockResolvedValue(false);
		await expect(
			firstScreenAfterSignIn(profileClient(null), {
				id: 'user-1',
				onboarding_completed_at: '2026-01-01'
			})
		).resolves.toBe('/projects');
	});

	it('reads the profile when handed a bare auth user (Google, email links)', async () => {
		needsOnboarding.mockResolvedValue(true);
		const supabase = profileClient({ id: 'user-1', onboarding_completed_at: null });
		await expect(firstScreenAfterSignIn(supabase, { id: 'user-1' })).resolves.toBe(
			'/onboarding'
		);
		expect(needsOnboarding).toHaveBeenCalledWith(supabase, {
			id: 'user-1',
			onboarding_completed_at: null
		});
	});

	it('falls back to Today (which still redirects correctly) on any failure', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await expect(
			firstScreenAfterSignIn(profileClient(null, { message: 'down' }), { id: 'user-1' })
		).resolves.toBe('/projects');
		needsOnboarding.mockRejectedValue(new Error('down'));
		await expect(
			firstScreenAfterSignIn(profileClient(null), {
				id: 'user-1',
				onboarding_completed_at: null
			})
		).resolves.toBe('/projects');
		await expect(firstScreenAfterSignIn(profileClient(null), null)).resolves.toBe('/projects');
		expect(warn).toHaveBeenCalledOnce();
		warn.mockRestore();
	});
});
