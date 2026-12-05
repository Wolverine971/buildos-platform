// apps/web/src/lib/server/agent-operatives.test.ts
import { describe, expect, it, vi, afterEach } from 'vitest';
import {
	calculateOneTimeRunAt,
	normalizeJobWebAddresses,
	normalizeOperativePayload
} from './agent-operatives';

afterEach(() => vi.useRealTimers());

const PROJECT = '11111111-1111-4111-8111-111111111111';

function base(schedule: Record<string, unknown>) {
	return {
		goal: 'Check the pricing page and update the notes doc',
		context_type: 'project',
		project_id: PROJECT,
		scope_mode: 'read_write',
		review: true,
		schedule: { enabled: true, timezone: 'America/New_York', ...schedule }
	};
}

describe('one-time scheduled jobs (2026-12-03)', () => {
	it('reads a day and time in the job timezone', () => {
		expect(
			calculateOneTimeRunAt({
				date: '2026-12-05',
				timeOfDay: '16:30:00',
				timezone: 'America/New_York'
			})?.toISOString()
		).toBe('2026-12-05T21:30:00.000Z');
		expect(calculateOneTimeRunAt({ date: '2026-02-30', timeOfDay: '09:00' })).toBeNull();
	});

	it('saves "once" with its exact run time and no weekday', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-03T15:00:00Z'));
		const { value, error } = normalizeOperativePayload(
			base({ frequency: 'once', date: '2026-12-05', time_of_day: '16:30', day_of_week: 3 })
		);
		expect(error).toBeUndefined();
		expect(value).toMatchObject({
			schedule_enabled: true,
			schedule_frequency: 'once',
			schedule_time_of_day: '16:30:00',
			schedule_day_of_week: null,
			next_run_at: '2026-12-05T21:30:00.000Z'
		});
	});

	it('refuses a one-time job with no day or in the past', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-03T15:00:00Z'));
		expect(
			normalizeOperativePayload(base({ frequency: 'once', time_of_day: '09:00' })).error
		).toMatch(/date is required/);
		expect(
			normalizeOperativePayload(
				base({ frequency: 'once', date: '2026-12-03', time_of_day: '08:00' })
			).error
		).toMatch(/has not passed/);
	});

	it('keeps a saved one-time job when only its label changes', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-03T15:00:00Z'));
		const existing = {
			...normalizeOperativePayload(
				base({ frequency: 'once', date: '2026-12-05', time_of_day: '16:30' })
			).value!,
			id: 'op-1',
			user_id: 'u-1',
			last_run_at: null,
			last_run_id: null,
			schedule_locked_at: null,
			source_session_id: null,
			created_at: '2026-12-03T15:00:00Z',
			updated_at: '2026-12-03T15:00:00Z'
		};
		const { value, error } = normalizeOperativePayload({ label: 'Renamed' }, existing as never);
		expect(error).toBeUndefined();
		expect(value).toMatchObject({
			label: 'Renamed',
			schedule_frequency: 'once',
			next_run_at: '2026-12-05T21:30:00.000Z'
		});
	});

	function saved(over: Record<string, unknown>) {
		return {
			...normalizeOperativePayload(
				base({ frequency: 'once', date: '2026-12-05', time_of_day: '23:55' })
			).value!,
			id: 'op-1',
			user_id: 'u-1',
			last_run_at: null,
			last_run_id: null,
			schedule_locked_at: null,
			source_session_id: null,
			created_at: '2026-12-03T15:00:00Z',
			updated_at: '2026-12-03T15:00:00Z',
			...over
		};
	}

	it('keeps a job the worker pushed past midnight on its exact time when saved unchanged', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-03T15:00:00Z'));
		// Set for Dec 5 23:55 New York, held back to Dec 6 00:10 (05:10 UTC).
		const existing = saved({ next_run_at: '2026-12-06T05:10:00.000Z' });
		// The editor shows the pushed day with the original time and sends both back.
		const { value, error } = normalizeOperativePayload(
			base({ frequency: 'once', date: '2026-12-06', time_of_day: '23:55' }),
			existing as never
		);
		expect(error).toBeUndefined();
		expect(value?.next_run_at).toBe('2026-12-06T05:10:00.000Z');
	});

	it('will not switch a job that already ran back on for the same moment', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-05T04:51:00Z'));
		// The worker queued the Dec 5 23:55 run early and switched the job off.
		const existing = saved({
			schedule_enabled: false,
			next_run_at: null,
			last_run_at: '2026-12-06T04:55:00.000Z',
			last_run_id: 'run-1'
		});
		expect(
			normalizeOperativePayload(
				base({ frequency: 'once', date: '2026-12-05', time_of_day: '23:55' }),
				existing as never
			).error
		).toMatch(/already ran/);
		// A later time is fine.
		expect(
			normalizeOperativePayload(
				base({ frequency: 'once', date: '2026-12-06', time_of_day: '09:00' }),
				existing as never
			).value?.schedule_enabled
		).toBe(true);
	});
});

describe('Websites it may read (2026-12-05)', () => {
	it('turns typed lines into clean web addresses', () => {
		expect(
			normalizeJobWebAddresses(
				'example.com/pricing\n  https://news.example.org/#top \n\nexample.com/pricing'
			)
		).toEqual({ addresses: ['https://example.com/pricing', 'https://news.example.org/'] });
		expect(normalizeJobWebAddresses([])).toEqual({ addresses: [] });
		expect(normalizeJobWebAddresses(null)).toEqual({ addresses: [] });
	});

	it('keeps commas and brackets inside an address, splitting only on lines and spaces', () => {
		expect(
			normalizeJobWebAddresses('example.com/report?ids=1,2 en.wikipedia.org/wiki/Foo_(bar)')
		).toEqual({
			addresses: [
				'https://example.com/report?ids=1,2',
				'https://en.wikipedia.org/wiki/Foo_(bar)'
			]
		});
	});

	it('refuses private and internal addresses at save time', () => {
		for (const bad of [
			'127.0.0.1',
			'http://169.254.169.254/latest',
			'10.0.0.5/admin',
			'http://[::1]/',
			'printer.local',
			'db.internal'
		]) {
			expect(normalizeJobWebAddresses(bad).error, bad).toBeTruthy();
		}
	});

	it('refuses what is not a public web address, and more than 5', () => {
		for (const bad of [
			'javascript:alert(1)',
			'ftp://example.com',
			'https://user:pw@example.com',
			'not a site',
			'localhost'
		]) {
			expect(normalizeJobWebAddresses(bad).error, bad).toBeTruthy();
		}
		expect(
			normalizeJobWebAddresses(['a.com', 'b.com', 'c.com', 'd.com', 'e.com', 'f.com']).error
		).toMatch(/at most 5/);
		expect(normalizeJobWebAddresses({}).error).toBeTruthy();
	});

	it('saves the field only when sent, and never on a job outside one project', () => {
		const project = normalizeOperativePayload({
			goal: 'Read the pricing page and update my notes',
			context_type: 'project',
			project_id: PROJECT,
			web_addresses: 'example.com/pricing'
		});
		expect(project.value?.web_addresses).toEqual(['https://example.com/pricing']);
		const untouched = normalizeOperativePayload({
			goal: 'Read the pricing page',
			context_type: 'project',
			project_id: PROJECT
		});
		expect(untouched.value && 'web_addresses' in untouched.value).toBe(false);
		const global = normalizeOperativePayload({
			goal: 'Read the pricing page',
			context_type: 'global',
			web_addresses: 'example.com'
		});
		expect(global.value?.web_addresses).toEqual([]);
		// Switching a job to all projects clears its websites even when the editor (which
		// hides the field there) does not send it.
		const switched = normalizeOperativePayload({ context_type: 'global' }, {
			goal: 'Read the pricing page',
			context_type: 'project',
			project_id: PROJECT,
			web_addresses: ['https://example.com/']
		} as never);
		expect(switched.value?.web_addresses).toEqual([]);
		expect(
			normalizeOperativePayload({
				goal: 'x',
				context_type: 'project',
				project_id: PROJECT,
				web_addresses: 'javascript:alert(1)'
			}).error
		).toBeTruthy();
	});
});
