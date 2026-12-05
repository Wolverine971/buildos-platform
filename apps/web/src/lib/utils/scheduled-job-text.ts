// apps/web/src/lib/utils/scheduled-job-text.ts
//
// Plain words for a scheduled job: when it runs and how its last run went. Used by the
// Scheduled jobs lists (project page, Workspace); the live panel's "Coming up" line shares
// the weekday and time formatting. Only the lists add a time-zone note, since they know
// the viewer's zone (the panel's words are built on the server).
import type { AgentOperativeRowShape } from '@buildos/shared-types';

export const WEEKDAYS = [
	'Sunday',
	'Monday',
	'Tuesday',
	'Wednesday',
	'Thursday',
	'Friday',
	'Saturday'
] as const;

export type ScheduledJobListRow = Pick<
	AgentOperativeRowShape,
	| 'id'
	| 'label'
	| 'project_id'
	| 'review_required'
	| 'schedule_enabled'
	| 'schedule_frequency'
	| 'schedule_time_of_day'
	| 'schedule_day_of_week'
	| 'schedule_timezone'
	| 'next_run_at'
	| 'last_run_at'
	| 'last_run_id'
	| 'schedule_error'
> & {
	project_name?: string | null;
	last_run?: { status: string; completed_at: string | null } | null;
};

/** The weekday a weekly job runs on; Monday when the saved day is missing. */
export function weekdayName(dayOfWeek: number | null | undefined): string {
	return WEEKDAYS[dayOfWeek ?? 1] ?? 'Monday';
}

/** "Mon, Dec 7, 9:00 AM" in the job's time zone (the viewer's when that zone is unknown). */
export function formatJobTime(at: string, timezone: string | null | undefined): string {
	const options: Intl.DateTimeFormatOptions = {
		weekday: 'short',
		month: 'short',
		day: 'numeric',
		hour: 'numeric',
		minute: '2-digit'
	};
	try {
		return new Intl.DateTimeFormat('en-US', {
			...options,
			timeZone: timezone || undefined
		}).format(new Date(at));
	} catch {
		return new Intl.DateTimeFormat('en-US', options).format(new Date(at));
	}
}

/** The viewer's own time zone. */
export function localTimezone(): string {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
	} catch {
		return 'UTC';
	}
}

/**
 * " (EST)" when the job keeps a different time zone from the viewer, so a time that does not
 * match their clock says why; "" when they match.
 */
function zoneNote(job: ScheduledJobListRow, viewerTimezone: string, at?: string): string {
	const zone = job.schedule_timezone || 'UTC';
	if (zone === viewerTimezone) return '';
	const when = at ? new Date(at) : new Date();
	try {
		// Compare the clocks, not the names: "US/Eastern" and "America/New_York" match.
		if (utcOffset(zone, when) === utcOffset(viewerTimezone, when)) return '';
		const name = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' })
			.formatToParts(when)
			.find((part) => part.type === 'timeZoneName')?.value;
		return name ? ` (${name})` : '';
	} catch {
		return '';
	}
}

/** "GMT-5", the zone's offset from UTC at that moment. */
function utcOffset(timezone: string, at: Date): string {
	return (
		new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'longOffset' })
			.formatToParts(at)
			.find((part) => part.type === 'timeZoneName')?.value ?? timezone
	);
}

/** "9:00 AM" from "09:00:00". */
function clock(timeOfDay: string | null): string {
	const [hours, minutes] = (timeOfDay ?? '09:00').split(':').map(Number);
	const h = Number.isFinite(hours) ? hours! : 9;
	const m = Number.isFinite(minutes) ? minutes! : 0;
	return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** "Every Monday at 9:00 AM", "Every day at 7:30 AM", "Once, Thu, Dec 3, 10:33 AM". */
export function describeJobSchedule(
	job: ScheduledJobListRow,
	viewerTimezone: string = localTimezone()
): string {
	if (job.schedule_frequency === 'daily') {
		return `Every day at ${clock(job.schedule_time_of_day)}${zoneNote(job, viewerTimezone)}`;
	}
	if (job.schedule_frequency === 'weekly') {
		return `Every ${weekdayName(job.schedule_day_of_week)} at ${clock(job.schedule_time_of_day)}${zoneNote(job, viewerTimezone)}`;
	}
	const at = job.next_run_at ?? job.last_run_at;
	if (job.schedule_frequency === 'once' && at) {
		return `Once, ${formatJobTime(at, job.schedule_timezone)}${zoneNote(job, viewerTimezone, at)}`;
	}
	return 'Runs when you start it';
}

/** "Next: Mon, Dec 7, 9:00 AM", "Off", or why the last due run was held back. */
export function describeJobNext(
	job: ScheduledJobListRow,
	viewerTimezone: string = localTimezone()
): string {
	if (job.schedule_error?.trim()) return job.schedule_error.trim();
	if (!job.schedule_enabled || !job.next_run_at) {
		return job.schedule_frequency === 'once' && job.last_run_at ? 'Done' : 'Off';
	}
	return `Next: ${formatJobTime(job.next_run_at, job.schedule_timezone)}${zoneNote(job, viewerTimezone, job.next_run_at)}`;
}

export type JobResultTone = 'needs_you' | 'working' | 'done' | 'problem' | 'none';

/** How the last run went, in plain words, and how loudly to show it. */
export function describeJobLastRun(job: ScheduledJobListRow): {
	text: string;
	tone: JobResultTone;
} {
	switch (job.last_run?.status) {
		case 'proposal_ready':
			return { text: 'Changes waiting for you', tone: 'needs_you' };
		case 'needs_input':
			return { text: 'Needs your answer', tone: 'needs_you' };
		// The timer queues a run up to 5 minutes before its time.
		case 'queued':
			return { text: 'Starting soon', tone: 'working' };
		case 'running':
			return { text: 'Running now', tone: 'working' };
		case 'paused':
			return { text: 'Paused', tone: 'working' };
		case 'completed':
			return { text: 'Last run finished', tone: 'done' };
		case 'partial':
			return { text: 'Last run finished part of it', tone: 'done' };
		case 'failed':
			return { text: 'Last run stopped with a problem', tone: 'problem' };
		case 'cancelled':
			return { text: 'Last run was cancelled', tone: 'done' };
		default:
			return { text: job.last_run_id ? '' : 'Not run yet', tone: 'none' };
	}
}

/** Switched-on jobs first, soonest next run first; then the rest, newest run first. */
export function sortJobs<T extends ScheduledJobListRow>(jobs: readonly T[]): T[] {
	const time = (value: string | null | undefined) => (value ? Date.parse(value) : Number.NaN);
	return [...jobs].sort((a, b) => {
		const on =
			Number(b.schedule_enabled && Boolean(b.next_run_at)) -
			Number(a.schedule_enabled && Boolean(a.next_run_at));
		if (on !== 0) return on;
		if (a.schedule_enabled && b.schedule_enabled) {
			return (time(a.next_run_at) || Infinity) - (time(b.next_run_at) || Infinity);
		}
		return (time(b.last_run_at) || 0) - (time(a.last_run_at) || 0);
	});
}
