// apps/worker/src/scheduler/operativeScheduleTime.ts
//
// When a saved agent (a scheduled job) runs next. Pure date math, no database, so
// the worker timer and the chat tool that saves a job compute times the same way.
import { addDays, isBefore, setHours, setMinutes, setSeconds } from 'date-fns';
import { fromZonedTime, toZonedTime } from 'date-fns-tz';

import type { AgentOperativeRowShape } from '@buildos/shared-types';

type ScheduleFields = Pick<
	AgentOperativeRowShape,
	'schedule_frequency' | 'schedule_time_of_day' | 'schedule_day_of_week' | 'schedule_timezone'
>;

export function parseOperativeTimeOfDay(value: string | null): {
	hours: number;
	minutes: number;
	seconds: number;
} | null {
	if (!value) return null;
	const parts = value.split(':');
	if (parts.length < 2) return null;
	const hours = Number(parts[0]);
	const minutes = Number(parts[1]);
	const seconds = Number(parts[2] ?? '0');
	if (
		!Number.isInteger(hours) ||
		!Number.isInteger(minutes) ||
		!Number.isInteger(seconds) ||
		hours < 0 ||
		hours > 23 ||
		minutes < 0 ||
		minutes > 59 ||
		seconds < 0 ||
		seconds > 59
	) {
		return null;
	}
	return { hours, minutes, seconds };
}

export function calculateNextOperativeRunTime(
	operative: ScheduleFields,
	now: Date = new Date()
): Date | null {
	const time = parseOperativeTimeOfDay(operative.schedule_time_of_day);
	if (!time) return null;
	const frequency = operative.schedule_frequency;
	if (frequency !== 'daily' && frequency !== 'weekly') return null;

	const timezone = operative.schedule_timezone || 'UTC';
	const nowInTz = toZonedTime(now, timezone);
	let targetInTz = setHours(nowInTz, time.hours);
	targetInTz = setMinutes(targetInTz, time.minutes);
	targetInTz = setSeconds(targetInTz, time.seconds);
	targetInTz.setMilliseconds(0);

	if (frequency === 'weekly') {
		const desiredDay = operative.schedule_day_of_week ?? 1;
		if (desiredDay < 0 || desiredDay > 6) return null;
		const currentDay = nowInTz.getDay();
		let daysUntilTarget = desiredDay - currentDay;
		if (daysUntilTarget < 0 || (daysUntilTarget === 0 && isBefore(targetInTz, nowInTz))) {
			daysUntilTarget += 7;
		}
		if (daysUntilTarget > 0) targetInTz = addDays(targetInTz, daysUntilTarget);
		return fromZonedTime(targetInTz, timezone);
	}

	if (isBefore(targetInTz, nowInTz)) targetInTz = addDays(targetInTz, 1);
	return fromZonedTime(targetInTz, timezone);
}

/**
 * The moment a one-time job runs: a calendar day (YYYY-MM-DD) and HH:MM[:SS], read in
 * the job's timezone. Null when the day or time is not real.
 */
export function calculateOneTimeRunAt(
	date: string,
	timeOfDay: string,
	timezone: string
): Date | null {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
	const time = parseOperativeTimeOfDay(timeOfDay);
	if (!match || !time) return null;
	const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
	const probe = new Date(Date.UTC(year, month - 1, day));
	if (
		probe.getUTCFullYear() !== year ||
		probe.getUTCMonth() !== month - 1 ||
		probe.getUTCDate() !== day
	) {
		return null;
	}
	const pad = (value: number) => value.toString().padStart(2, '0');
	const at = fromZonedTime(
		`${match[1]}-${match[2]}-${match[3]}T${pad(time.hours)}:${pad(time.minutes)}:${pad(time.seconds)}`,
		timezone || 'UTC'
	);
	return Number.isFinite(at.getTime()) ? at : null;
}
