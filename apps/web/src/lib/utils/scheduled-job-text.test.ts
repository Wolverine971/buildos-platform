// apps/web/src/lib/utils/scheduled-job-text.test.ts
import { describe, expect, it } from 'vitest';
import {
	describeJobLastRun,
	describeJobNext,
	describeJobSchedule,
	sortJobs,
	type ScheduledJobListRow
} from './scheduled-job-text';

const job = (over: Partial<ScheduledJobListRow> = {}): ScheduledJobListRow => ({
	id: 'job-1',
	label: 'Weekly pricing check',
	project_id: 'p1',
	review_required: true,
	schedule_enabled: true,
	schedule_frequency: 'weekly',
	schedule_time_of_day: '09:00:00',
	schedule_day_of_week: 1,
	schedule_timezone: 'America/New_York',
	// Monday 2026-12-07 09:00 New York
	next_run_at: '2026-12-07T14:00:00.000Z',
	last_run_at: null,
	last_run_id: null,
	schedule_error: null,
	...over
});

const NY = 'America/New_York';

describe('scheduled job words', () => {
	it('says when a job runs', () => {
		expect(describeJobSchedule(job(), NY)).toBe('Every Monday at 9:00 AM');
		expect(
			describeJobSchedule(
				job({ schedule_frequency: 'daily', schedule_time_of_day: '17:30:00' }),
				NY
			)
		).toBe('Every day at 5:30 PM');
		expect(
			describeJobSchedule(
				job({ schedule_frequency: 'once', next_run_at: '2026-12-03T15:33:00.000Z' }),
				NY
			)
		).toBe('Once, Thu, Dec 3, 10:33 AM');
		expect(describeJobSchedule(job({ schedule_time_of_day: '00:05:00' }), NY)).toBe(
			'Every Monday at 12:05 AM'
		);
	});

	it('says what comes next, or why not', () => {
		expect(describeJobNext(job(), NY)).toBe('Next: Mon, Dec 7, 9:00 AM');
		// In another time zone the job's own zone is named, so the time makes sense.
		expect(describeJobNext(job(), 'America/Los_Angeles')).toBe(
			'Next: Mon, Dec 7, 9:00 AM (EST)'
		);
		expect(describeJobSchedule(job(), 'Europe/London')).toBe('Every Monday at 9:00 AM (EST)');
		// Two names for the same zone need no note.
		expect(describeJobNext(job(), 'US/Eastern')).toBe('Next: Mon, Dec 7, 9:00 AM');
		expect(describeJobNext(job({ schedule_enabled: false }))).toBe('Off');
		expect(
			describeJobNext(
				job({
					schedule_frequency: 'once',
					schedule_enabled: false,
					next_run_at: null,
					last_run_at: '2026-12-03T15:33:00.000Z'
				})
			)
		).toBe('Done');
		expect(
			describeJobNext(job({ schedule_error: '3 of your agents are already running' }))
		).toBe('3 of your agents are already running');
	});

	it('names the last run plainly, loud only when it waits on you or broke', () => {
		const last = (status: string) =>
			describeJobLastRun(
				job({ last_run_id: 'r1', last_run: { status, completed_at: null } })
			);
		expect(last('proposal_ready')).toEqual({
			text: 'Changes waiting for you',
			tone: 'needs_you'
		});
		expect(last('failed').tone).toBe('problem');
		// A run the timer queued early has not started yet.
		expect(last('queued').text).toBe('Starting soon');
		expect(last('running').text).toBe('Running now');
		expect(last('completed').text).toBe('Last run finished');
		expect(describeJobLastRun(job())).toEqual({ text: 'Not run yet', tone: 'none' });
	});

	it('lists switched-on jobs first, soonest first', () => {
		const sorted = sortJobs([
			job({ id: 'off', schedule_enabled: false, next_run_at: null }),
			job({ id: 'later', next_run_at: '2026-12-09T14:00:00.000Z' }),
			job({ id: 'soon', next_run_at: '2026-12-06T14:00:00.000Z' })
		]);
		expect(sorted.map((row) => row.id)).toEqual(['soon', 'later', 'off']);
	});
});
