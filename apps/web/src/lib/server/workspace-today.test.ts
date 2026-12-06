// apps/web/src/lib/server/workspace-today.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
const { getFeed, changesResult } = vi.hoisted(() => ({
	getFeed: vi.fn(),
	changesResult: { current: Promise.resolve(null) as Promise<unknown> }
}));
vi.mock('$lib/server/today-attention.service', () => ({
	getTodayFeedWithAttention: vi.fn(async (args: unknown) => ({
		feed: await getFeed(args),
		attention: { waiting: [], repeated: [] },
		briefChip: null,
		changes: changesResult.current
	}))
}));
vi.mock('$lib/server/today-calendar-sources', () => ({
	loadTodayCalendarSources: vi.fn().mockResolvedValue([]),
	hasGoogleCalendarConnection: vi.fn().mockResolvedValue(false)
}));
import {
	TODAY_CHANGES_SINCE_COOKIE,
	TODAY_LAST_VISIT_COOKIE,
	loadWorkspaceToday,
	resolveChangesSince
} from './workspace-today';

function fakeCookies(initial: Record<string, string> = {}) {
	const jar = new Map(Object.entries(initial));
	return {
		jar,
		get: vi.fn((name: string) => jar.get(name)),
		set: vi.fn((name: string, value: string) => void jar.set(name, value))
	};
}

describe('where "Earlier" begins', () => {
	const NOW = new Date('2026-12-06T19:15:00.000Z'); // 2:15 PM in New York

	it('starts at the last visit when that was before today, holds it, and records this visit', () => {
		const cookies = fakeCookies({ [TODAY_LAST_VISIT_COOKIE]: '2026-12-04T09:00:00.000Z' });
		const since = resolveChangesSince(cookies as never, NOW, 'America/New_York');
		expect(since).toBe('2026-12-04T09:00:00.000Z');
		expect(cookies.jar.get(TODAY_CHANGES_SINCE_COOKIE)).toBe('2026-12-04T09:00:00.000Z');
		expect(cookies.jar.get(TODAY_LAST_VISIT_COOKIE)).toBe(NOW.toISOString());
		expect(cookies.set).toHaveBeenCalledWith(
			TODAY_CHANGES_SINCE_COOKIE,
			'2026-12-04T09:00:00.000Z',
			expect.objectContaining({ path: '/projects', httpOnly: true, maxAge: 1800 })
		);
		// A reload within the half hour keeps the same anchor, not "since a second ago".
		expect(resolveChangesSince(cookies as never, NOW, 'America/New_York')).toBe(
			'2026-12-04T09:00:00.000Z'
		);
	});

	it('reaches back to the start of today when the last visit was a moment ago', () => {
		const cookies = fakeCookies({ [TODAY_LAST_VISIT_COOKIE]: '2026-12-06T19:00:00.000Z' });
		// Midnight in New York is 05:00 UTC.
		expect(resolveChangesSince(cookies as never, NOW, 'America/New_York')).toBe(
			'2026-12-06T05:00:00.000Z'
		);
		// The held anchor is still the visit itself, so tomorrow's first load starts from it.
		expect(cookies.jar.get(TODAY_CHANGES_SINCE_COOKIE)).toBe('2026-12-06T19:00:00.000Z');
	});

	it('covers a day or back to midnight on a first visit, whichever is longer', () => {
		expect(resolveChangesSince(fakeCookies() as never, NOW, 'America/New_York')).toBe(
			'2026-12-05T19:15:00.000Z'
		);
	});

	it('ignores a broken cookie and an unknown timezone', () => {
		const cookies = fakeCookies({ [TODAY_LAST_VISIT_COOKIE]: 'not a date' });
		expect(resolveChangesSince(cookies as never, NOW, 'Mars/Olympus')).toBe(
			'2026-12-05T19:15:00.000Z'
		);
	});
});

describe('the day, streamed with the Workspace', () => {
	const user = { id: 'user-1', timezone: 'UTC' };
	beforeEach(() => {
		vi.clearAllMocks();
		getFeed.mockResolvedValue({ projects: [] });
	});

	it('waits for what changed and hands back the whole day', async () => {
		const ready = { since: 'x', entries: [] };
		changesResult.current = Promise.resolve(ready);
		const day = await loadWorkspaceToday({
			supabase: {} as never,
			user,
			changesSince: '2026-12-06T00:00:00.000Z'
		});
		expect(day).toMatchObject({
			feed: { projects: [] },
			changes: ready,
			changesSince: '2026-12-06T00:00:00.000Z',
			calendarSources: [],
			calendarConnected: false
		});
		expect(getFeed).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: 'user-1',
				includeBriefChip: true,
				changesSince: '2026-12-06T00:00:00.000Z'
			})
		);
	});

	it('answers null instead of throwing when the day cannot be read', async () => {
		getFeed.mockRejectedValue(new Error('database is down'));
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		await expect(
			loadWorkspaceToday({ supabase: {} as never, user, changesSince: 'x' })
		).resolves.toBeNull();
		errors.mockRestore();
	});
});
