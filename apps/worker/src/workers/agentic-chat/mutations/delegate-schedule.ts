// apps/worker/src/workers/agentic-chat/mutations/delegate-schedule.ts
//
// The optional `schedule` on delegate_task: run the hand-off later or on a repeat
// instead of now. A schedule becomes a saved agent (agent_operatives) that the worker
// timer starts at each run time. 'once' is a check-back ("look again Friday").
import {
	calculateNextOperativeRunTime,
	calculateOneTimeRunAt
} from '../../../scheduler/operativeScheduleTime';
import { isRecord, knownFailure } from './adapter-boundary';

export type DelegateScheduleFrequency = 'once' | 'daily' | 'weekly';

export interface DelegateSchedule {
	frequency: DelegateScheduleFrequency;
	/** HH:MM:00, the user's local time. */
	timeOfDay: string;
	dayOfWeek: number | null;
	/** YYYY-MM-DD for 'once'. */
	date: string | null;
	timezone: string;
	nextRunAt: Date;
}

/** A one-time job must be at least this far ahead, so the timer cannot miss it. */
const MIN_LEAD_MS = 2 * 60 * 1000;
/** A check-back further out than this is almost certainly a misread date. */
const MAX_ONE_TIME_LEAD_MS = 366 * 24 * 60 * 60 * 1000;

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
/** A relative one-time job ("in 2 hours") may be at most a year out, in minutes. */
const MAX_IN_MINUTES = 366 * 24 * 60;

/** The calendar day and wall-clock minute of `at` in `timezone`. */
function localParts(at: Date, timezone: string): { date: string; time: string } {
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat('en-CA', {
			timeZone: timezone || 'UTC',
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			hourCycle: 'h23'
		})
			.formatToParts(at)
			.map((part) => [part.type, part.value])
	);
	return {
		date: `${parts.year}-${parts.month}-${parts.day}`,
		time: `${parts.hour}:${parts.minute}:00`
	};
}

function admitted(message: string) {
	return knownFailure('mutation_arguments_not_admitted', message);
}

/**
 * Reads the model's `schedule` argument. Undefined or null means "start now".
 * Throws a known failure the model can correct when the schedule is malformed.
 */
export function parseDelegateSchedule(
	value: unknown,
	timezone: string,
	now: Date = new Date()
): DelegateSchedule | null {
	if (value === undefined || value === null) return null;
	if (!isRecord(value)) throw admitted('schedule must be an object');

	const frequency = value.frequency;
	if (frequency !== 'once' && frequency !== 'daily' && frequency !== 'weekly') {
		throw admitted('schedule.frequency must be "once", "daily" or "weekly"');
	}

	// "In 2 hours": the chat knows today's date but not the minute, so a run relative to
	// now is given as minutes and placed here, on the server's clock.
	if (value.in_minutes !== undefined && value.in_minutes !== null) {
		if (frequency !== 'once') throw admitted('schedule.in_minutes is only for a one-time job');
		const minutes = value.in_minutes;
		if (
			typeof minutes !== 'number' ||
			!Number.isInteger(minutes) ||
			minutes < 2 ||
			minutes > MAX_IN_MINUTES
		) {
			throw admitted('schedule.in_minutes must be a whole number of minutes, at least 2');
		}
		const runAt = new Date(Math.ceil((now.getTime() + minutes * 60_000) / 60_000) * 60_000);
		const local = localParts(runAt, timezone);
		return {
			frequency,
			timeOfDay: local.time,
			dayOfWeek: null,
			date: local.date,
			timezone,
			nextRunAt: runAt
		};
	}

	if (typeof value.time_of_day !== 'string' || !TIME_PATTERN.test(value.time_of_day.trim())) {
		throw admitted('schedule.time_of_day must be HH:MM in 24-hour time');
	}
	const timeOfDay = `${value.time_of_day.trim()}:00`;

	let dayOfWeek: number | null = null;
	if (frequency === 'weekly') {
		if (
			typeof value.day_of_week !== 'number' ||
			!Number.isInteger(value.day_of_week) ||
			value.day_of_week < 0 ||
			value.day_of_week > 6
		) {
			throw admitted(
				'schedule.day_of_week (0 = Sunday to 6 = Saturday) is required for weekly'
			);
		}
		dayOfWeek = value.day_of_week;
	}

	if (frequency === 'once') {
		if (typeof value.date !== 'string') {
			throw admitted(
				'a one-time job needs schedule.date (YYYY-MM-DD) and time_of_day, or in_minutes for a time relative to now'
			);
		}
		const date = value.date.trim();
		const runAt = calculateOneTimeRunAt(date, timeOfDay, timezone);
		if (!runAt) throw admitted('schedule.date must be a real YYYY-MM-DD day');
		const lead = runAt.getTime() - now.getTime();
		if (lead < MIN_LEAD_MS) {
			throw admitted(
				`schedule is in the past or within two minutes (${formatLocal(runAt, timezone)} in ${timezone}); pick a later time, or leave schedule out to start now`
			);
		}
		if (lead > MAX_ONE_TIME_LEAD_MS) {
			throw admitted('a one-time job must be within the next year');
		}
		return { frequency, timeOfDay, dayOfWeek: null, date, timezone, nextRunAt: runAt };
	}

	const nextRunAt = calculateNextOperativeRunTime(
		{
			schedule_frequency: frequency,
			schedule_time_of_day: timeOfDay,
			schedule_day_of_week: dayOfWeek,
			schedule_timezone: timezone
		},
		now
	);
	if (!nextRunAt) throw admitted('could not work out when this schedule runs next');
	return { frequency, timeOfDay, dayOfWeek, date: null, timezone, nextRunAt };
}

/** "in 4 minutes", "in 5 hours 4 minutes", "in 3 days": how far off a run is. */
export function describeRunsIn(at: Date, now: Date): string {
	const minutes = Math.max(0, Math.round((at.getTime() - now.getTime()) / 60_000));
	if (minutes < 60) return `in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
	if (minutes < 48 * 60) {
		const hours = Math.floor(minutes / 60);
		const rest = minutes % 60;
		return `in ${hours} ${hours === 1 ? 'hour' : 'hours'}${rest > 0 ? ` ${rest} ${rest === 1 ? 'minute' : 'minutes'}` : ''}`;
	}
	const days = Math.round(minutes / (24 * 60));
	return `in ${days} days`;
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "Mon, Dec 8, 9:00 AM" in the job's timezone. */
export function formatLocal(at: Date, timezone: string): string {
	return new Intl.DateTimeFormat('en-US', {
		timeZone: timezone || 'UTC',
		weekday: 'short',
		month: 'short',
		day: 'numeric',
		hour: 'numeric',
		minute: '2-digit'
	}).format(at);
}

function formatClock(timeOfDay: string): string {
	const [h = '0', m = '00'] = timeOfDay.split(':');
	const hours = Number(h);
	const suffix = hours < 12 ? 'AM' : 'PM';
	return `${hours % 12 === 0 ? 12 : hours % 12}:${m} ${suffix}`;
}

/** How a person would say the schedule: "every Monday at 9:00 AM". */
export function describeDelegateSchedule(schedule: DelegateSchedule): string {
	if (schedule.frequency === 'once')
		return `once, ${formatLocal(schedule.nextRunAt, schedule.timezone)}`;
	if (schedule.frequency === 'daily') return `every day at ${formatClock(schedule.timeOfDay)}`;
	return `every ${DAY_NAMES[schedule.dayOfWeek ?? 1]} at ${formatClock(schedule.timeOfDay)}`;
}
