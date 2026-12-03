// apps/web/src/lib/utils/calendar-zoom.test.ts
import { describe, expect, it } from 'vitest';
import {
	BASIC_VIEW_MODES,
	formatMultiMonthLabel,
	getCalendarViewRange,
	getMultiMonthStarts,
	shiftAnchor,
	stepZoom
} from './calendar-zoom';

const dec2 = new Date(2026, 11, 2);

describe('calendar zoom', () => {
	it('steps one level in or out and stops at day and year', () => {
		expect(stepZoom('month', 1)).toBe('quarter');
		expect(stepZoom('quarter', 1)).toBe('half');
		expect(stepZoom('half', 1)).toBe('year');
		expect(stepZoom('year', 1)).toBe('year');
		expect(stepZoom('week', -1)).toBe('day');
		expect(stepZoom('day', -1)).toBe('day');
	});

	it('never zooms past month on calendars without the extra levels', () => {
		expect(stepZoom('month', 1, BASIC_VIEW_MODES)).toBe('month');
	});

	it('keeps the anchor month near the middle when zoomed out', () => {
		const months = (mode: 'quarter' | 'half' | 'year') =>
			getMultiMonthStarts(dec2, mode).map((d) => `${d.getFullYear()}-${d.getMonth() + 1}`);
		expect(months('quarter')).toEqual(['2026-11', '2026-12', '2027-1']);
		expect(months('half')).toEqual([
			'2026-10',
			'2026-11',
			'2026-12',
			'2027-1',
			'2027-2',
			'2027-3'
		]);
		expect(months('year')[0]).toBe('2026-7');
		expect(months('year')[11]).toBe('2027-6');
	});

	it('labels zoomed-out ranges across a year boundary', () => {
		expect(formatMultiMonthLabel(dec2, 'quarter')).toBe('Nov 2026 – Jan 2027');
		expect(formatMultiMonthLabel(new Date(2026, 5, 15), 'quarter')).toBe('May – Jul 2026');
	});

	it('moves one whole view with the arrows, without skipping short months', () => {
		expect(shiftAnchor(new Date(2027, 0, 31), 'month', 1).getMonth()).toBe(1);
		expect(shiftAnchor(dec2, 'quarter', 1).getMonth()).toBe(2);
		expect(shiftAnchor(dec2, 'year', -1).getFullYear()).toBe(2025);
		expect(shiftAnchor(dec2, 'week', 1).getDate()).toBe(9);
	});

	it('fetches exactly the months a zoomed-out view shows', () => {
		const range = getCalendarViewRange(dec2, 'half');
		expect(range.start).toEqual(new Date(2026, 9, 1));
		expect(range.end).toEqual(new Date(2027, 3, 1));
	});
});
