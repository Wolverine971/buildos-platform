// apps/web/src/lib/utils/calendar-zoom.ts
/**
 * Zoom levels for calendars that go past a month: day → week → month → 3 months → 6 months →
 * year. The multi-month levels keep the anchor date's month near the middle of what they show,
 * so zooming out from today keeps today in view.
 */
import { format } from 'date-fns';
import { getMonthDates, getWeekDates } from '$lib/utils/schedulingUtils';

export type CalendarViewMode = 'day' | 'week' | 'month' | 'quarter' | 'half' | 'year';
export type MultiMonthViewMode = 'quarter' | 'half' | 'year';

export const BASIC_VIEW_MODES: ReadonlyArray<{ mode: CalendarViewMode; label: string }> = [
	{ mode: 'day', label: 'Day' },
	{ mode: 'week', label: 'Week' },
	{ mode: 'month', label: 'Month' }
];

export const ZOOM_VIEW_MODES: ReadonlyArray<{ mode: CalendarViewMode; label: string }> = [
	...BASIC_VIEW_MODES,
	{ mode: 'quarter', label: '3 mo' },
	{ mode: 'half', label: '6 mo' },
	{ mode: 'year', label: 'Year' }
];

const MONTHS_IN_VIEW: Record<MultiMonthViewMode, number> = { quarter: 3, half: 6, year: 12 };
/** How many months before the anchor month each level starts. */
const MONTHS_BEFORE: Record<MultiMonthViewMode, number> = { quarter: 1, half: 2, year: 5 };

export function isMultiMonthMode(mode: CalendarViewMode): mode is MultiMonthViewMode {
	return mode === 'quarter' || mode === 'half' || mode === 'year';
}

export function monthsInView(mode: MultiMonthViewMode): number {
	return MONTHS_IN_VIEW[mode];
}

/** First day of each month a multi-month level shows, in order. */
export function getMultiMonthStarts(anchor: Date, mode: MultiMonthViewMode): Date[] {
	const first = new Date(anchor.getFullYear(), anchor.getMonth() - MONTHS_BEFORE[mode], 1);
	return Array.from(
		{ length: MONTHS_IN_VIEW[mode] },
		(_, i) => new Date(first.getFullYear(), first.getMonth() + i, 1)
	);
}

/** The next level in (`-1`) or out (`1`), or the same level at either end. */
export function stepZoom(
	mode: CalendarViewMode,
	direction: -1 | 1,
	modes: ReadonlyArray<{ mode: CalendarViewMode }> = ZOOM_VIEW_MODES
): CalendarViewMode {
	const index = modes.findIndex((option) => option.mode === mode);
	if (index === -1) return mode;
	const next = modes[Math.min(modes.length - 1, Math.max(0, index + direction))];
	return next?.mode ?? mode;
}

/** The date the previous/next arrow lands on: one whole view earlier or later. */
export function shiftAnchor(anchor: Date, mode: CalendarViewMode, direction: -1 | 1): Date {
	const next = new Date(anchor);
	if (mode === 'day') {
		next.setDate(next.getDate() + direction);
		return next;
	}
	if (mode === 'week') {
		next.setDate(next.getDate() + 7 * direction);
		return next;
	}
	const months = mode === 'month' ? 1 : MONTHS_IN_VIEW[mode];
	// Clamp the day first so Jan 31 + 1 month is Feb 28, not Mar 3.
	const day = Math.min(next.getDate(), 28);
	return new Date(next.getFullYear(), next.getMonth() + months * direction, day);
}

/** The local-time span a view shows: `end` is exclusive. */
export function getCalendarViewRange(
	date: Date,
	mode: CalendarViewMode
): { start: Date; end: Date } {
	if (mode === 'day') {
		const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
		return { start, end: new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1) };
	}
	if (mode === 'week') {
		const dates = getWeekDates(date);
		const first = dates[0] ?? date;
		const start = new Date(first.getFullYear(), first.getMonth(), first.getDate());
		return { start, end: new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7) };
	}
	if (mode === 'month') {
		const dates = getMonthDates(date);
		const first = dates[0] ?? date;
		const last = dates[dates.length - 1] ?? first;
		return {
			start: new Date(first.getFullYear(), first.getMonth(), first.getDate()),
			end: new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1)
		};
	}
	const months = getMultiMonthStarts(date, mode);
	const first = months[0] ?? date;
	const last = months[months.length - 1] ?? first;
	return { start: first, end: new Date(last.getFullYear(), last.getMonth() + 1, 1) };
}

/** The toolbar title: "December 2026", "Nov 2026 – Jan 2027", and so on. */
export function formatMultiMonthLabel(anchor: Date, mode: MultiMonthViewMode): string {
	const months = getMultiMonthStarts(anchor, mode);
	const first = months[0] ?? anchor;
	const last = months[months.length - 1] ?? first;
	if (first.getFullYear() === last.getFullYear()) {
		return `${format(first, 'MMM')} – ${format(last, 'MMM yyyy')}`;
	}
	return `${format(first, 'MMM yyyy')} – ${format(last, 'MMM yyyy')}`;
}
