// apps/web/src/lib/server/today-attention.service.test.ts
import { describe, expect, it, vi } from 'vitest';

const feedMocks = vi.hoisted(() => ({
	getTodayFeed: vi.fn(),
	todayDateFor: vi.fn(async () => '2026-11-04')
}));
vi.mock('$lib/server/today-feed.service', () => feedMocks);
const ontologyMocks = vi.hoisted(() => ({
	ensureActorId: vi.fn(),
	fetchProjectSummaries: vi.fn()
}));
vi.mock('$lib/services/ontology/ontology-projects.service', () => ontologyMocks);

import { getTodayFeedWithAttention, repeatedActionStreaks } from './today-attention.service';

describe('repeatedActionStreaks', () => {
	const briefs = [
		{ brief_date: '2026-11-04', priority_actions: ['Trash to the Curb', 'Send invites'] },
		{ brief_date: '2026-11-03', priority_actions: ['Trash to the Curb', 'Send invites'] },
		{ brief_date: '2026-11-02', priority_actions: ['Trash to the Curb'] },
		// Nov 1 missing: the run ends there.
		{ brief_date: '2026-10-31', priority_actions: ['Trash to the Curb'] }
	];

	it('counts consecutive briefs ending with the newest one', () => {
		const streaks = repeatedActionStreaks(briefs, '2026-11-04');
		expect(streaks.get('Trash to the Curb')).toBe(3);
		expect(streaks.get('Send invites')).toBe(2);
	});

	it("uses yesterday's brief before today's is written", () => {
		expect(repeatedActionStreaks(briefs, '2026-11-05').get('Trash to the Curb')).toBe(3);
	});

	it('returns nothing when the newest brief is older than yesterday', () => {
		expect(repeatedActionStreaks(briefs, '2026-11-08').size).toBe(0);
	});
});

/** A query builder that records its table and resolves to `rows` when awaited. */
function fakeSupabase(rowsByTable: Record<string, unknown[]>) {
	const tablesRead: string[] = [];
	const from = vi.fn((table: string) => {
		tablesRead.push(table);
		const builder: Record<string, unknown> = {};
		for (const method of ['select', 'eq', 'gte', 'order', 'limit', 'in', 'is', 'neq']) {
			builder[method] = () => builder;
		}
		builder.maybeSingle = async () => ({ data: rowsByTable[table]?.[0] ?? null, error: null });
		builder.then = (resolve: (value: unknown) => void) =>
			resolve({ data: rowsByTable[table] ?? [], error: null });
		return builder;
	});
	return { supabase: { from } as never, tablesRead };
}

describe('getTodayFeedWithAttention', () => {
	it('reads the waiting list and brief history while the feed is still loading', async () => {
		let finishFeed!: (feed: unknown) => void;
		feedMocks.getTodayFeed.mockImplementation(
			({ onActiveProjects }: { onActiveProjects: (info: unknown) => void }) =>
				new Promise((resolve) => {
					finishFeed = (feed) => {
						onActiveProjects({ date: '2026-11-04', projectNames: {} });
						resolve(feed);
					};
				})
		);
		const { supabase, tablesRead } = fakeSupabase({});

		const result = getTodayFeedWithAttention({ supabase, userId: 'user-1', timezone: 'UTC' });
		await Promise.resolve();
		expect(tablesRead).toEqual(
			expect.arrayContaining(['today_waiting_items', 'ontology_daily_briefs'])
		);

		finishFeed({ date: '2026-11-04' });
		await expect(result).resolves.toEqual({
			feed: { date: '2026-11-04' },
			attention: { waiting: [], repeated: [] },
			briefChip: null,
			changes: null
		});
	});

	it('fails with the feed instead of waiting forever for its project list', async () => {
		feedMocks.getTodayFeed.mockRejectedValue(new Error('feed down'));
		const { supabase } = fakeSupabase({
			ontology_daily_briefs: [{ brief_date: '2026-11-04', priority_actions: ['Ship it'] }]
		});

		await expect(
			getTodayFeedWithAttention({ supabase, userId: 'user-1', timezone: 'UTC' })
		).rejects.toThrow('feed down');
	});

	it('brings the brief chip and What changed with the page, reusing the feed projects', async () => {
		feedMocks.getTodayFeed.mockImplementation(
			async ({ onActiveProjects }: { onActiveProjects: (info: unknown) => void }) => {
				onActiveProjects({
					date: '2026-11-04',
					projectNames: { p1: 'Launch' },
					projects: [{ id: 'p1', name: 'Launch', state_key: 'active' }]
				});
				return { date: '2026-11-04' };
			}
		);
		const { supabase, tablesRead } = fakeSupabase({
			ontology_daily_briefs: [
				{
					id: 'brief-1',
					brief_date: '2026-11-04',
					priority_actions: ['Ship it', 'Call Sam'],
					audio_status: 'ready',
					audio_storage_path: 'briefs/brief-1.mp3'
				}
			]
		});

		const result = await getTodayFeedWithAttention({
			supabase,
			userId: 'user-1',
			timezone: 'UTC',
			includeBriefChip: true,
			changesSince: '2026-11-03T12:00:00.000Z'
		});

		expect(result.briefChip).toEqual({
			id: 'brief-1',
			brief_date: '2026-11-04',
			priority_count: 2,
			audio_ready: true
		});
		await expect(result.changes).resolves.toMatchObject({ entries: [], totalLogCount: 0 });
		expect(tablesRead).toContain('onto_project_logs');
		// The feed already had the projects: no second actor or project lookup.
		expect(ontologyMocks.ensureActorId).not.toHaveBeenCalled();
		expect(ontologyMocks.fetchProjectSummaries).not.toHaveBeenCalled();
	});
});
