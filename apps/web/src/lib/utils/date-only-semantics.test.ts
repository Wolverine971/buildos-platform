// apps/web/src/lib/utils/date-only-semantics.test.ts
import { describe, expect, it } from 'vitest';
import {
	getDateOnlyCalendarDate,
	isDateOnlyTaskTimestamp,
	isTaskDuePast,
	taskDateForDisplay
} from './date-only-semantics';

describe('date-only task timestamp semantics', () => {
	it('recognizes start and end sentinels in API and Postgres timestamp formats', () => {
		expect(getDateOnlyCalendarDate('2026-07-15T00:00:00.000Z', 'start')).toBe('2026-07-15');
		expect(getDateOnlyCalendarDate('2026-07-15T23:59:59+00:00', 'end')).toBe('2026-07-15');
		expect(isDateOnlyTaskTimestamp('2026-07-15T00:00:00Z')).toBe(true);
		expect(isDateOnlyTaskTimestamp('2026-07-15T00:00:00+00')).toBe(true);
		expect(isDateOnlyTaskTimestamp('2026-07-15T23:59:59.000000+00:00')).toBe(true);
	});

	it('applies the sentinel convention to the correct task boundary only', () => {
		// A midnight due time is still a real clock time; date-only due values use end-of-day.
		expect(getDateOnlyCalendarDate('2026-07-15T00:00:00Z', 'end')).toBeNull();
		// Likewise, an end-of-day start time is timed; date-only starts use midnight.
		expect(getDateOnlyCalendarDate('2026-07-15T23:59:59Z', 'start')).toBeNull();
	});

	it('does not hide clock times that merely occur on the same date', () => {
		expect(getDateOnlyCalendarDate('2026-07-15T09:30:00.000Z', 'start')).toBeNull();
		expect(isDateOnlyTaskTimestamp('2026-07-15T09:30:00.000Z')).toBe(false);
		// 11:59 PM picked in a time field has no :59 second, so it stays a clock time.
		expect(getDateOnlyCalendarDate('2026-07-16T03:59:00.000Z', 'end')).toBeNull();
		expect(getDateOnlyCalendarDate('2026-07-16T03:59:59.500Z', 'end')).toBeNull();
	});

	it('recognizes boundaries stored in the user timezone (rows written after 2026-09-03)', () => {
		const ny = 'America/New_York';
		// "2026-09-18" due, end of day in New York.
		expect(getDateOnlyCalendarDate('2026-09-19T03:59:59.000Z', 'end', ny)).toBe('2026-09-18');
		// "2026-09-18" start, midnight in New York.
		expect(getDateOnlyCalendarDate('2026-09-18T04:00:00.000Z', 'start', ny)).toBe('2026-09-18');
		// Postgres offset form of the same instant.
		expect(getDateOnlyCalendarDate('2026-09-18T23:59:59-04:00', 'end', ny)).toBe('2026-09-18');
		expect(isDateOnlyTaskTimestamp('2026-09-18T23:59:59-04:00', ny)).toBe(true);
		// Winter offset (standard time) resolves too.
		expect(getDateOnlyCalendarDate('2026-12-11T04:59:59.000Z', 'end', ny)).toBe('2026-12-10');
	});

	it("recognizes a due date set in a teammate's timezone, whatever the viewer's zone", () => {
		// Phil (Denver) sets "Dec 2": 23:59:59 Mountain = 06:59:59Z on Dec 3.
		const philsDec2 = '2026-12-03T06:59:59.000Z';
		expect(getDateOnlyCalendarDate(philsDec2, 'end', 'America/New_York')).toBe('2026-12-02');
		expect(getDateOnlyCalendarDate(philsDec2, 'end', 'Asia/Calcutta')).toBe('2026-12-02');
		expect(getDateOnlyCalendarDate(philsDec2, 'end')).toBe('2026-12-02');
		expect(isDateOnlyTaskTimestamp('2026-09-18T23:59:59-04:00')).toBe(true);
		// Half-hour zones (India) and Hawaii.
		expect(getDateOnlyCalendarDate('2026-12-02T18:29:59Z', 'end', 'America/Denver')).toBe(
			'2026-12-02'
		);
		expect(getDateOnlyCalendarDate('2026-12-03T09:59:59Z', 'end')).toBe('2026-12-02');
		// New Zealand summer (+13) reads as the earlier UTC day's evening.
		expect(getDateOnlyCalendarDate('2026-12-02T10:59:59Z', 'end')).toBe('2026-12-02');
	});

	it('still recognizes start dates only in the viewer timezone', () => {
		expect(getDateOnlyCalendarDate('2026-09-18T04:00:00.000Z', 'start')).toBeNull();
		expect(
			getDateOnlyCalendarDate('2026-09-18T04:00:00.000Z', 'start', 'America/Denver')
		).toBeNull();
	});

	it('turns a plain date into local noon on that day for display', () => {
		const shown = taskDateForDisplay('2026-12-03T06:59:59.000Z');
		expect(shown && [shown.getFullYear(), shown.getMonth(), shown.getDate()]).toEqual([
			2026, 11, 2
		]);
		expect(shown?.getHours()).toBe(12);
		const timed = taskDateForDisplay('2026-12-03T15:30:00.000Z');
		expect(timed?.toISOString()).toBe('2026-12-03T15:30:00.000Z');
		expect(taskDateForDisplay(null)).toBeNull();
		expect(taskDateForDisplay('not a date')).toBeNull();
	});

	it('does not mistake a real clock time in the user timezone for a boundary', () => {
		const ny = 'America/New_York';
		expect(getDateOnlyCalendarDate('2026-09-18T13:30:00.000Z', 'start', ny)).toBeNull();
		expect(getDateOnlyCalendarDate('2026-09-18T04:00:00.000Z', 'end', ny)).toBeNull();
		expect(isDateOnlyTaskTimestamp('2026-09-18T13:30:00.000Z', ny)).toBe(false);
	});

	it('keeps legacy UTC sentinels recognizable regardless of timezone', () => {
		expect(getDateOnlyCalendarDate('2026-07-15T23:59:59Z', 'end', 'America/New_York')).toBe(
			'2026-07-15'
		);
		expect(getDateOnlyCalendarDate('2026-07-15T00:00:00Z', 'start', 'Asia/Tokyo')).toBe(
			'2026-07-15'
		);
	});

	it('ignores an invalid timezone instead of throwing', () => {
		expect(
			getDateOnlyCalendarDate('2026-09-18T04:00:00.000Z', 'start', 'Not/AZone')
		).toBeNull();
	});

	it('keeps a plain date due through the end of that day on the viewer clock', () => {
		const philsDec2 = '2026-12-03T06:59:59.000Z';
		expect(isTaskDuePast(philsDec2, new Date(2026, 11, 2, 23, 0).getTime())).toBe(false);
		expect(isTaskDuePast(philsDec2, new Date(2026, 11, 3, 0, 1).getTime())).toBe(true);
		expect(isTaskDuePast('2026-12-02T15:00:00.000Z', Date.parse('2026-12-02T15:01:00Z'))).toBe(
			true
		);
		expect(isTaskDuePast(null)).toBe(false);
	});
});
