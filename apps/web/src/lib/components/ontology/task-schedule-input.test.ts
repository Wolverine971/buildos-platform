// apps/web/src/lib/components/ontology/task-schedule-input.test.ts
import { describe, expect, it } from 'vitest';
import {
	describeSchedule,
	isScheduleDuePast,
	scheduleDay,
	scheduleInputFor,
	scheduleRequestValue,
	scheduleTime,
	withScheduleDay,
	withScheduleTime
} from './task-schedule-input';

describe('task schedule fields', () => {
	it('opens a plain due date as its day, even one a teammate set in another timezone', () => {
		// Phil in Denver set "Dec 2": 23:59:59 Mountain.
		expect(scheduleInputFor('2026-12-03T06:59:59.000Z', '2026-12-02', 'end')).toBe(
			'2026-12-02'
		);
		expect(scheduleInputFor('2026-12-03T06:59:59.000Z', null, 'end')).toBe('2026-12-02');
		expect(scheduleInputFor(null, null, 'end')).toBe('');
	});

	it('opens a clock time as a local day and time', () => {
		const value = scheduleInputFor('2026-12-02T22:30:00.000Z', null, 'end');
		expect(scheduleDay(value)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(scheduleTime(value)).toMatch(/^\d{2}:\d{2}$/);
	});

	it('adds, changes and removes a time without losing the day', () => {
		expect(withScheduleTime('2026-12-02', '17:00', '')).toBe('2026-12-02T17:00');
		expect(withScheduleDay('2026-12-02T17:00', '2026-12-05')).toBe('2026-12-05T17:00');
		expect(withScheduleTime('2026-12-05T17:00', '', '')).toBe('2026-12-05');
		expect(withScheduleDay('2026-12-05', '')).toBe('');
		expect(withScheduleTime('', '09:00', '2026-12-07')).toBe('2026-12-07T09:00');
	});

	it('sends a plain date bare and a clock time as an instant', () => {
		expect(scheduleRequestValue('2026-12-02')).toBe('2026-12-02');
		expect(scheduleRequestValue('2026-12-02T17:00')).toMatch(
			/^2026-12-0[23]T\d{2}:00:00\.000Z$/
		);
		expect(scheduleRequestValue('')).toBeNull();
	});

	it('describes a plain date without a time and keeps it due through its day', () => {
		expect(describeSchedule('2026-12-02')).toBe('Wed, Dec 2');
		expect(describeSchedule('2026-12-02T17:00')).toMatch(/^Wed, Dec 2 · 5:00\sPM$/);
		expect(isScheduleDuePast('2026-12-02', new Date(2026, 11, 2, 23, 0).getTime())).toBe(false);
		expect(isScheduleDuePast('2026-12-02', new Date(2026, 11, 3, 0, 1).getTime())).toBe(true);
	});
});
