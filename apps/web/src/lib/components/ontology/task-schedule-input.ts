// apps/web/src/lib/components/ontology/task-schedule-input.ts
//
// The task window's Start and Due fields: a day, plus a time only when one was
// added. The field value is either `YYYY-MM-DD` (a plain date: the same day for
// every teammate, sent bare so the server stores it as one) or
// `YYYY-MM-DDTHH:mm` (a clock time on this viewer's clock).
import { format } from 'date-fns';
import { plainDayOf, type DateOnlyBoundary } from '$lib/utils/date-only-semantics';

const PLAIN_DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_AND_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/;

/** Default clock times when someone adds a time to a plain date. */
export const DEFAULT_ADDED_TIME: Record<DateOnlyBoundary, string> = {
	start: '09:00',
	end: '17:00'
};

export function isPlainSchedule(value: string): boolean {
	return PLAIN_DAY.test(value);
}

/** The day part of a field value ('' when empty). */
export function scheduleDay(value: string): string {
	if (PLAIN_DAY.test(value)) return value;
	return DAY_AND_TIME.exec(value)?.[1] ?? '';
}

/** The time part of a field value ('' for a plain date or an empty field). */
export function scheduleTime(value: string): string {
	return DAY_AND_TIME.exec(value)?.[2] ?? '';
}

/** A new day for the field, keeping its time if it has one. Clearing the day clears the field. */
export function withScheduleDay(value: string, day: string): string {
	if (!PLAIN_DAY.test(day)) return '';
	const time = scheduleTime(value);
	return time ? `${day}T${time}` : day;
}

/** A new time for the field ('' removes the time and leaves a plain date). */
export function withScheduleTime(value: string, time: string, fallbackDay: string): string {
	const day = scheduleDay(value) || fallbackDay;
	if (!day) return '';
	return /^\d{2}:\d{2}$/.test(time) ? `${day}T${time}` : day;
}

function localInputValue(iso: string): string {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? '' : format(date, "yyyy-MM-dd'T'HH:mm");
}

/** The field value for a stored task date: its plain day when it has one, else the local clock time. */
export function scheduleInputFor(
	at: string | null | undefined,
	plainDate: string | null | undefined,
	boundary: DateOnlyBoundary
): string {
	if (!at && !plainDate) return '';
	return plainDayOf(at, boundary, null, plainDate) ?? (at ? localInputValue(at) : '');
}

/** What to send for a field value: a bare day for a plain date, an ISO instant for a clock time. */
export function scheduleRequestValue(value: string): string | null {
	if (!value) return null;
	if (PLAIN_DAY.test(value)) return value;
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** A Date for showing a field value: a plain date as local noon on its day. */
export function scheduleDisplayDate(value: string): Date | null {
	if (!value) return null;
	if (PLAIN_DAY.test(value)) {
		const [year, month, day] = value.split('-').map(Number);
		return new Date(year!, month! - 1, day!, 12);
	}
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? null : date;
}

/** "Wed, Dec 2" for a plain date, "Wed, Dec 2 · 5:00 PM" for a clock time. */
export function describeSchedule(value: string, pattern = 'EEE, MMM d'): string {
	const date = scheduleDisplayDate(value);
	if (!date) return '';
	return isPlainSchedule(value) ? format(date, pattern) : format(date, `${pattern} · p`);
}

/** Whether a Due field value has passed: a plain date once its day ends here. */
export function isScheduleDuePast(value: string, nowMs: number = Date.now()): boolean {
	if (!value) return false;
	if (PLAIN_DAY.test(value)) {
		const [year, month, day] = value.split('-').map(Number);
		return nowMs >= new Date(year!, month! - 1, day! + 1).getTime();
	}
	const ms = Date.parse(value);
	return Number.isFinite(ms) && ms < nowMs;
}
