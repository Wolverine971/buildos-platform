// apps/web/src/lib/utils/date-only-semantics.ts
import { endOfDayCalendarDate } from '@buildos/shared-agent-ops/dates/civil-date';

const UTC_SUFFIX_PATTERN = '(?:Z|\\+00(?::00)?)';
const DATE_ONLY_START_PATTERN = new RegExp(
	`^(\\d{4}-\\d{2}-\\d{2})T00:00:00(?:\\.0+)?${UTC_SUFFIX_PATTERN}$`
);
const DATE_ONLY_END_PATTERN = new RegExp(
	`^(\\d{4}-\\d{2}-\\d{2})T23:59:59(?:\\.0+)?${UTC_SUFFIX_PATTERN}$`
);

export type DateOnlyBoundary = 'start' | 'end';

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function wallClockParts(value: string, timezone: string): { date: string; time: string } | null {
	const instant = new Date(value);
	if (Number.isNaN(instant.getTime())) return null;
	let formatter = formatterCache.get(timezone);
	if (!formatter) {
		try {
			formatter = new Intl.DateTimeFormat('en-US', {
				timeZone: timezone,
				year: 'numeric',
				month: '2-digit',
				day: '2-digit',
				hour: '2-digit',
				minute: '2-digit',
				second: '2-digit',
				hourCycle: 'h23'
			});
		} catch {
			return null;
		}
		formatterCache.set(timezone, formatter);
	}
	const parts = Object.fromEntries(
		formatter.formatToParts(instant).map((part) => [part.type, part.value])
	);
	return {
		date: `${parts.year}-${parts.month}-${parts.day}`,
		time: `${parts.hour}:${parts.minute}:${parts.second}`
	};
}

/**
 * A date-only task boundary represents a calendar date, not an instant that
 * should be shifted into the viewer's timezone. Encodings in the wild:
 *
 * - Legacy rows (before 2026-09-03) store UTC sentinels: `T00:00:00Z` for a
 *   start, `T23:59:59Z` for a due date.
 * - Current rows store the boundary in the WRITER's timezone (`2026-09-18`
 *   due in America/New_York -> `2026-09-19T03:59:59Z`). A teammate in another
 *   zone sees a different clock time, so a due date is recognized when it is
 *   23:59:59 at any real UTC offset (see endOfDayCalendarDate), not just the
 *   viewer's. Start dates are only recognized in the viewer's zone, because
 *   midnight at some offset matches every on-the-hour clock time.
 */
export function getDateOnlyCalendarDate(
	value: string | null | undefined,
	boundary: DateOnlyBoundary,
	timezone?: string | null
): string | null {
	if (!value) return null;
	const pattern = boundary === 'start' ? DATE_ONLY_START_PATTERN : DATE_ONLY_END_PATTERN;
	const legacy = pattern.exec(value)?.[1];
	if (legacy) return legacy;
	if (boundary === 'end') {
		const anyOffset = endOfDayCalendarDate(value);
		if (anyOffset) return anyOffset;
	}
	if (!timezone) return null;
	const wall = wallClockParts(value, timezone);
	if (!wall) return null;
	const expected = boundary === 'start' ? '00:00:00' : '23:59:59';
	return wall.time === expected ? wall.date : null;
}

const PLAIN_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The calendar day a task date means, or null for a clock time. The stored
 * plain date (`due_date` / `start_date`) is the truth when the row carries it;
 * rows read without it fall back to reading the instant.
 */
export function plainDayOf(
	value: string | null | undefined,
	boundary: DateOnlyBoundary,
	timezone?: string | null,
	plainDate?: string | null
): string | null {
	if (plainDate && PLAIN_DATE_PATTERN.test(plainDate)) return plainDate;
	return getDateOnlyCalendarDate(value, boundary, timezone);
}

/**
 * A task or milestone date ready for date-only formatting: a plain date comes
 * back as local noon on that calendar day, so `toLocaleDateString`, `format`
 * and day-difference math show the day it was set for, in every viewer's zone.
 * A real clock time comes back as that instant.
 */
export function taskDateForDisplay(
	value: string | null | undefined,
	boundary: DateOnlyBoundary = 'end',
	timezone?: string | null,
	plainDate?: string | null
): Date | null {
	if (!value && !plainDate) return null;
	const calendarDate = plainDayOf(value, boundary, timezone, plainDate);
	if (calendarDate) {
		const [year, month, day] = calendarDate.split('-').map(Number);
		return new Date(year!, month! - 1, day!, 12);
	}
	const date = new Date(value!);
	return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Whether a due date has passed. A plain date is due through the end of that
 * day on the viewer's clock; a clock time is due at that instant.
 */
export function isTaskDuePast(
	value: string | null | undefined,
	now: number = Date.now(),
	timezone?: string | null,
	plainDate?: string | null
): boolean {
	if (!value && !plainDate) return false;
	const calendarDate = plainDayOf(value, 'end', timezone, plainDate);
	if (calendarDate) {
		const [year, month, day] = calendarDate.split('-').map(Number);
		return now >= new Date(year!, month! - 1, day! + 1).getTime();
	}
	const ms = Date.parse(value!);
	return !Number.isNaN(ms) && ms < now;
}

export function isDateOnlyTaskTimestamp(
	value: string | null | undefined,
	timezone?: string | null
): boolean {
	return (
		getDateOnlyCalendarDate(value, 'start', timezone) !== null ||
		getDateOnlyCalendarDate(value, 'end', timezone) !== null
	);
}
