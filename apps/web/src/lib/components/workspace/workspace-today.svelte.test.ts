// apps/web/src/lib/components/workspace/workspace-today.svelte.test.ts
// @vitest-environment jsdom
//
// The day's controller: Start here (the one best next thing, never shown twice), the evening
// close-out line, and what loose items call their place.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TodayTask, WorkspaceTodayData } from '$lib/types/today';

vi.mock('$lib/services/loop-telemetry', () => ({ trackLoopEvent: vi.fn() }));
vi.mock('$lib/stores/toast.store', () => ({
	toastService: { error: vi.fn(), success: vi.fn() }
}));
vi.mock('$lib/services/calendar-items.service', () => ({
	fetchConnectedGoogleCalendarEvents: vi.fn(async () => ({ events: [] }))
}));

import { createWorkspaceToday, type WorkspaceToday } from './workspace-today.svelte';

const TZ = 'America/New_York';
/** 2:15 PM in New York on Sunday, December 6. */
const AFTERNOON = Date.parse('2026-12-06T19:15:00.000Z');
/** 6:30 PM the same day. */
const EVENING = Date.parse('2026-12-06T23:30:00.000Z');

function task(id: string, extra: Partial<TodayTask> = {}): TodayTask {
	return {
		id,
		project_id: 'p1',
		project_name: 'Launch',
		title: id,
		description: null,
		state_key: 'todo',
		due_at: null,
		start_at: null,
		priority: null,
		updated_at: '2026-12-06T12:00:00.000Z',
		bucket: 'due_today',
		due_in_days: 0,
		...extra
	};
}

function day(tasks: TodayTask[]): WorkspaceTodayData {
	return {
		feed: {
			date: '2026-12-06',
			timezone: TZ,
			dayStart: '2026-12-06T05:00:00.000Z',
			dayEnd: '2026-12-07T05:00:00.000Z',
			events: [],
			twoWeeks: {
				start: '2026-12-06',
				startAt: '2026-12-06T05:00:00.000Z',
				endAt: '2026-12-20T05:00:00.000Z',
				items: []
			},
			tasks,
			overdueCount: 0,
			degradedSections: [],
			projectNames: { p1: 'Launch', loose: 'Workspace' },
			projects: []
		},
		attention: { waiting: [], repeated: [] },
		briefChip: null,
		changes: {
			since: '2026-12-06T05:00:00.000Z',
			entries: [
				{
					id: 'c1',
					project_id: 'loose',
					project_name: 'Workspace',
					entity_type: 'document',
					entity_id: 'd1',
					entity_name: 'A loose note',
					action: 'created',
					change_source: null,
					actor_kind: 'you',
					actor_label: 'You',
					occurrences: 1,
					latest_at: '2026-12-06T15:00:00.000Z'
				}
			],
			totalLogCount: 1,
			truncated: false
		},
		changesSince: '2026-12-06T05:00:00.000Z',
		calendarSources: [],
		calendarConnected: true
	};
}

/** The controller uses effects, so it lives inside a root for the length of a test. */
function mount(): { today: WorkspaceToday; stop: () => void } {
	let today!: WorkspaceToday;
	const stop = $effect.root(() => {
		today = createWorkspaceToday({ looseProjectId: () => 'loose' });
	});
	return { today, stop };
}

const untimedTitles = (today: WorkspaceToday) => today.timeline.tasks.map((line) => line.task.id);

describe('the day on the home screen', () => {
	let stop: () => void = () => undefined;
	beforeEach(() => {
		vi.useFakeTimers();
		localStorage.clear();
	});
	afterEach(() => {
		stop();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('lifts the best next thing out of the list as Start here, never showing it twice', () => {
		vi.setSystemTime(AFTERNOON);
		const mounted = mount();
		stop = mounted.stop;
		const { today } = mounted;
		today.land(
			day([
				task('pay-invoice'),
				task('write-post', {
					bucket: 'in_progress',
					state_key: 'in_progress',
					due_in_days: null
				}),
				task('yesterday', { bucket: 'due_soon', due_in_days: -1 })
			])
		);

		// Was due yesterday outranks due today.
		expect(today.startHere?.task?.id).toBe('yesterday');
		expect(today.startHere?.why).toBe('Was due yesterday.');
		expect(untimedTitles(today)).not.toContain('yesterday');
		expect(untimedTitles(today)).toEqual(expect.arrayContaining(['pay-invoice', 'write-post']));
		expect(today.canSkipStartHere).toBe(true);
	});

	it('Skip walks the picks and comes back around; the skipped task returns to the list', () => {
		vi.setSystemTime(AFTERNOON);
		const mounted = mount();
		stop = mounted.stop;
		const { today } = mounted;
		today.land(day([task('first', { due_in_days: -1, bucket: 'due_soon' }), task('second')]));

		expect(today.startHere?.task?.id).toBe('first');
		today.skipStartHere();
		expect(today.startHere?.task?.id).toBe('second');
		expect(untimedTitles(today)).toContain('first');
		expect(untimedTitles(today)).not.toContain('second');
		// Past the last pick it starts over.
		today.skipStartHere();
		expect(today.startHere?.task?.id).toBe('first');
	});

	it('has no Start here (and nothing to skip) on an empty day', () => {
		vi.setSystemTime(AFTERNOON);
		const mounted = mount();
		stop = mounted.stop;
		const { today } = mounted;
		today.land(day([]));

		expect(today.startHere).toBeNull();
		expect(today.canSkipStartHere).toBe(false);
		expect(today.closeOutDue).toBe(false);
	});

	it('offers the close-out only from 5pm, for the top three picks', () => {
		const tasks = ['a', 'b', 'c', 'd'].map((id) => task(id));

		vi.setSystemTime(AFTERNOON);
		const afternoon = mount();
		afternoon.today.land(day(tasks));
		expect(afternoon.today.closeOutDue).toBe(false);
		afternoon.stop();

		vi.setSystemTime(EVENING);
		const evening = mount();
		stop = evening.stop;
		evening.today.land(day(tasks));
		expect(evening.today.closeOutDue).toBe(true);
		expect(evening.today.closeOutPicks).toHaveLength(3);
	});

	it('saves the close-out answers, then hides the line for the rest of the day (this browser)', async () => {
		vi.setSystemTime(EVENING);
		const calls: { url: string; method: string; body: unknown }[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				calls.push({
					url,
					method: init?.method ?? 'GET',
					body: init?.body ? JSON.parse(String(init.body)) : null
				});
				// The follow-up re-read of the day is not under test.
				return new Response(JSON.stringify({ success: false }), { status: 500 });
			})
		);
		const mounted = mount();
		stop = mounted.stop;
		const { today } = mounted;
		today.land(day([task('done-it'), task('moved-it'), task('drop-it'), task('skip-it')]));
		const [a, b, c] = today.closeOutPicks;

		const saved = await today.applyCloseOut([
			{ pick: a!, answer: 'done' },
			{ pick: b!, answer: 'progress' },
			{ pick: c!, answer: 'let_go' }
		]);

		// The stubbed server refuses, so nothing counts as saved and the line stays.
		expect(saved).toBe(0);
		expect(today.closeOutDue).toBe(true);
		expect(calls.filter((call) => call.url.startsWith('/api/onto/tasks/'))).toEqual([
			{ url: `/api/onto/tasks/${a!.task!.id}`, method: 'PATCH', body: { state_key: 'done' } },
			{
				url: `/api/onto/tasks/${b!.task!.id}`,
				method: 'PATCH',
				body: { state_key: 'in_progress' }
			},
			{ url: `/api/onto/tasks/${c!.task!.id}`, method: 'DELETE', body: { archive: true } }
		]);

		// "Not today" changes nothing but still answers the check: the line goes away...
		expect(await today.applyCloseOut([{ pick: a!, answer: 'not_today' }])).toBe(0);
		expect(today.closeOutDue).toBe(false);
		expect(localStorage.getItem('buildos:today:closeout-done:2026-12-06')).toBe('1');

		// ...and stays away after a reload the same evening.
		const reloaded = mount();
		reloaded.today.land(day([task('done-it'), task('moved-it')]));
		await vi.advanceTimersByTimeAsync(0);
		expect(reloaded.today.closeOutDue).toBe(false);
		reloaded.stop();
	});

	it('says loose items are in "Unsorted", the sidebar\'s name for that place', () => {
		vi.setSystemTime(AFTERNOON);
		const mounted = mount();
		stop = mounted.stop;
		const { today } = mounted;
		today.land(day([task('loose-task', { project_id: 'loose', project_name: 'Workspace' })]));

		expect(today.startHere?.projectName).toBe('Unsorted');
		const change = today.timeline.earlier.find((item) => item.kind === 'change');
		expect(change?.kind === 'change' && change.entry.project_name).toBe('Unsorted');
	});
});
