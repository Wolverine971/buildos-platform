// apps/web/src/lib/components/today/today-timeline.test.ts
import { describe, expect, it } from 'vitest';
import type { CalendarItem } from '$lib/types/calendar-items';
import type { TodayFeed, TodayTask, WhatChangedEntry } from '$lib/types/today';
import { buildTodayTimeline, earlierWhen, rowIsCurrent } from './today-timeline';

const TZ = 'America/New_York';
const TODAY = '2026-12-06'; // a Sunday
/** 2:15 PM in New York. */
const NOW = Date.parse('2026-12-06T19:15:00.000Z');

function event(id: string, start: string, end: string | null, extra: Partial<CalendarItem> = {}) {
	return {
		calendar_item_id: id,
		item_type: 'event',
		item_kind: 'event',
		source_table: 'onto_events',
		title: id,
		start_at: start,
		end_at: end,
		all_day: false,
		timezone: TZ,
		project_id: null,
		owner_entity_type: null,
		owner_entity_id: null,
		task_id: null,
		event_id: id,
		state_key: 'scheduled',
		type_key: null,
		props: null,
		created_at: start,
		updated_at: start,
		...extra
	} as CalendarItem;
}

function task(id: string, bucket: TodayTask['bucket'], extra: Partial<TodayTask> = {}): TodayTask {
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
		bucket,
		...extra
	};
}

function change(id: string, at: string, extra: Partial<WhatChangedEntry> = {}): WhatChangedEntry {
	return {
		id,
		project_id: 'p1',
		project_name: 'Launch',
		entity_type: 'task',
		entity_id: `entity-${id}`,
		entity_name: id,
		action: 'updated',
		change_source: null,
		actor_kind: 'you',
		actor_label: 'You',
		occurrences: 1,
		latest_at: at,
		...extra
	};
}

function feed(items: CalendarItem[], tasks: TodayTask[]): TodayFeed {
	return {
		date: TODAY,
		timezone: TZ,
		dayStart: '2026-12-06T05:00:00.000Z',
		dayEnd: '2026-12-07T05:00:00.000Z',
		events: items,
		twoWeeks: {
			start: TODAY,
			startAt: '2026-12-06T05:00:00.000Z',
			endAt: '2026-12-20T05:00:00.000Z',
			items
		},
		tasks,
		overdueCount: 0,
		degradedSections: [],
		projectNames: { p1: 'Launch' },
		projects: []
	};
}

function build(
	items: CalendarItem[],
	tasks: TodayTask[] = [],
	changes: WhatChangedEntry[] = [],
	nowMs = NOW
) {
	return buildTodayTimeline({
		feed: feed(items, tasks),
		tasks,
		changes: {
			since: '2026-12-06T05:00:00.000Z',
			entries: changes,
			totalLogCount: 0,
			truncated: false
		},
		nowMs
	});
}

describe('the day as one line', () => {
	it('puts finished events and changes in Earlier, oldest first, so the newest sits above Now', () => {
		const line = build(
			[
				event('Standup', '2026-12-06T14:00:00.000Z', '2026-12-06T14:30:00.000Z'),
				event('Call with Jev', '2026-12-06T19:30:00.000Z', '2026-12-06T20:00:00.000Z')
			],
			[],
			[
				change('Edited launch plan', '2026-12-06T13:42:00.000Z'),
				change('Sent invoice', '2026-12-06T18:10:00.000Z'),
				change('Friday cleanup', '2026-12-04T21:00:00.000Z')
			]
		);
		expect(line.earlier.map((item) => item.key)).toEqual([
			'change-Friday cleanup',
			'change-Edited launch plan',
			'event-Standup',
			'change-Sent invoice'
		]);
		expect(
			line.earlier.map((item) => (item.kind === 'change' ? item.when : item.row.time))
		).toEqual(['Fri', '8:42a', '9a', '1:10p']);
		expect(line.ahead.map((row) => row.title)).toEqual(['Call with Jev']);
		expect(line.next?.time).toBe('2:30p');
		expect(line.next?.length).toBe('30m');
	});

	it('folds a burst of changes into one line, newest on top of the pile', () => {
		const agent = { actor_kind: 'external_agent' as const, actor_label: 'Claude Code' };
		const line = build(
			[event('Standup', '2026-12-06T15:00:00.000Z', '2026-12-06T15:30:00.000Z')],
			[],
			[
				change('Task A', '2026-12-06T14:00:00.000Z', agent),
				change('Task B', '2026-12-06T14:05:00.000Z', agent),
				change('Task C', '2026-12-06T14:12:00.000Z', agent),
				// Same agent, but after the standup: a new line.
				change('Task D', '2026-12-06T15:40:00.000Z', agent),
				// Someone else, another project, another kind of change, or much later: new lines.
				change('Mine', '2026-12-06T15:41:00.000Z'),
				change('Elsewhere', '2026-12-06T15:42:00.000Z', { project_id: 'p2' }),
				change('Added', '2026-12-06T15:43:00.000Z', {
					project_id: 'p2',
					action: 'created'
				}),
				change('Much later', '2026-12-06T17:30:00.000Z', {
					project_id: 'p2',
					action: 'created'
				})
			]
		);
		expect(
			line.earlier.map((item) =>
				item.kind === 'change'
					? [item.entry.entity_name, item.burst.map((entry) => entry.entity_name)]
					: item.row.title
			)
		).toEqual([
			['Task C', ['Task A', 'Task B', 'Task C']],
			'Standup',
			['Task D', ['Task D']],
			['Mine', ['Mine']],
			['Elsewhere', ['Elsewhere']],
			['Added', ['Added']],
			['Much later', ['Much later']]
		]);
		// The line says when the burst last moved.
		expect(line.earlier[0]).toMatchObject({ when: '9:12a' });
	});

	it('keeps an event that is going on now below the Now line, and marks it', () => {
		const line = build([
			event('Deep work', '2026-12-06T19:00:00.000Z', '2026-12-06T20:30:00.000Z'),
			event('Dinner', '2026-12-06T23:00:00.000Z', null)
		]);
		expect(line.earlier).toEqual([]);
		expect(line.ahead.map((row) => row.title)).toEqual(['Deep work', 'Dinner']);
		expect(rowIsCurrent(line.ahead[0]!, NOW)).toBe(true);
		expect(rowIsCurrent(line.ahead[1]!, NOW)).toBe(false);
		// "Next" is the next thing to start, not the one already under way.
		expect(line.next?.title).toBe('Dinner');
		// No end on the calendar: no length shown, and it counts as an hour long.
		expect(line.ahead[1]?.length).toBeNull();
	});

	it('lists all-day and carried-over events without a time, and skips cancelled ones', () => {
		const line = build([
			event('Conference', '2026-12-05', '2026-12-08', { all_day: true }),
			event('Overnight deploy', '2026-12-06T03:00:00.000Z', '2026-12-06T22:00:00.000Z'),
			event('Cancelled sync', '2026-12-06T20:00:00.000Z', null, { state_key: 'cancelled' })
		]);
		expect(line.allDay.map((row) => row.title)).toEqual(['Conference', 'Overnight deploy']);
		expect(line.ahead).toEqual([]);
	});

	it('shows a task once: on its calendar slot when it has one', () => {
		const writing = task('Write homepage copy', 'due_today');
		const line = build(
			[
				event(
					'Write homepage copy',
					'2026-12-06T21:00:00.000Z',
					'2026-12-06T22:00:00.000Z',
					{
						task_id: writing.id,
						project_id: 'p1'
					}
				)
			],
			[writing]
		);
		expect(line.ahead).toHaveLength(1);
		expect(line.ahead[0]).toMatchObject({ kind: 'event', projectName: 'Launch' });
		expect(line.ahead[0]?.task?.id).toBe(writing.id);
		expect(line.tasks).toEqual([]);
	});

	it('sorts the rest of today: late first, then due and starting, then in progress', () => {
		const line = build(
			[],
			[
				task('Refactor billing', 'in_progress'),
				task('Fix invite email', 'due_today', { due_at: '2026-12-06T23:59:59-05:00' }),
				task('Kick off research', 'starts_today', {
					start_at: '2026-12-06T00:00:00-05:00'
				}),
				task('Reply to Sam', 'due_soon', { due_in_days: -1 }),
				task('Brand new idea', 'new'),
				// Added this week and already under way: the feed calls it 'new'.
				task('Draft the pricing page', 'new', { state_key: 'in_progress' })
			]
		);
		expect(line.tasks.map((entry) => [entry.task.title, entry.note])).toEqual([
			['Reply to Sam', 'was due yesterday'],
			['Fix invite email', 'due today'],
			['Kick off research', 'starts today'],
			['Draft the pricing page', 'in progress'],
			['Refactor billing', 'in progress']
		]);
	});

	it('puts a task with a clock time on the line, and keeps it there once the time passes', () => {
		const line = build(
			[],
			[
				task('Send the report', 'due_today', { due_at: '2026-12-06T17:00:00.000Z' }),
				task('Start the build', 'starts_today', { start_at: '2026-12-06T21:00:00.000Z' })
			]
		);
		expect(line.ahead.map((row) => [row.time, row.title, row.note])).toEqual([
			['12p', 'Send the report', 'due'],
			['4p', 'Start the build', 'starts']
		]);
		expect(line.earlier).toEqual([]);
		expect(line.next?.title).toBe('Start the build');
	});

	it('gathers the next seven days that hold something into Coming up', () => {
		const line = build(
			[
				event('Standup', '2026-12-07T14:00:00.000Z', '2026-12-07T14:30:00.000Z'),
				event('Demo day', '2026-12-08T18:00:00.000Z', null),
				event('Too far out', '2026-12-15T18:00:00.000Z', null)
			],
			[
				task('Ship v2', 'due_soon', { due_in_days: 1 }),
				task('Pay taxes', 'due_soon', { due_in_days: 4 }),
				task('A week out', 'due_soon', { due_in_days: 7 })
			]
		);
		expect(
			line.coming.map((day) => [
				day.label,
				day.dateLabel,
				day.events.map((entry) => entry.title),
				day.tasks.map((entry) => entry.title)
			])
		).toEqual([
			['Tomorrow', 'Dec 7', ['Standup'], ['Ship v2']],
			['Tue', 'Dec 8', ['Demo day'], []],
			['Thu', 'Dec 10', [], ['Pay taxes']],
			['Sun', 'Dec 13', [], ['A week out']]
		]);
	});

	it('is empty on a clear day', () => {
		const line = build([]);
		expect(line).toMatchObject({
			allDay: [],
			earlier: [],
			ahead: [],
			tasks: [],
			coming: [],
			next: null
		});
	});
});

describe('when something earlier happened', () => {
	it('says the time today, then Yest, the weekday, and finally the date', () => {
		expect(earlierWhen('2026-12-06T14:10:00.000Z', TODAY, TZ)).toBe('9:10a');
		expect(earlierWhen('2026-12-05T23:00:00.000Z', TODAY, TZ)).toBe('Yest');
		expect(earlierWhen('2026-12-03T15:00:00.000Z', TODAY, TZ)).toBe('Thu');
		expect(earlierWhen('2026-11-20T15:00:00.000Z', TODAY, TZ)).toBe('Nov 20');
		expect(earlierWhen('nonsense', TODAY, TZ)).toBe('');
	});
});
