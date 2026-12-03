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
			throw admitted('schedule.date (YYYY-MM-DD) is required for a one-time job');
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
