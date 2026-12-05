// apps/web/src/lib/components/agent/scheduled-job-text.ts
//
// Plain words for a scheduled job in the Jobs lists (project page, Workspace): when it
// runs, and how its last run went.
import type { AgentOperativeRowShape } from '@buildos/shared-types';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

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

function formatIn(at: string, timezone: string, options: Intl.DateTimeFormatOptions): string {
	try {
		return new Intl.DateTimeFormat('en-US', {
			timeZone: timezone || undefined,
			...options
		}).format(new Date(at));
	} catch {
		return new Intl.DateTimeFormat('en-US', options).format(new Date(at));
	}
}

/** "9:00 AM" from "09:00:00". */
function clock(timeOfDay: string | null): string {
	const [hours, minutes] = (timeOfDay ?? '09:00').split(':').map(Number);
	const h = Number.isFinite(hours) ? hours! : 9;
	const m = Number.isFinite(minutes) ? minutes! : 0;
	return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** "Every Monday at 9:00 AM", "Every day at 7:30 AM", "Once, Thu, Dec 3, 10:33 AM". */
export function describeJobSchedule(job: ScheduledJobListRow): string {
	if (job.schedule_frequency === 'daily')
		return `Every day at ${clock(job.schedule_time_of_day)}`;
	if (job.schedule_frequency === 'weekly') {
		return `Every ${WEEKDAYS[job.schedule_day_of_week ?? 1]} at ${clock(job.schedule_time_of_day)}`;
	}
	const at = job.next_run_at ?? job.last_run_at;
	if (job.schedule_frequency === 'once' && at) {
		return `Once, ${formatIn(at, job.schedule_timezone, {
			weekday: 'short',
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit'
		})}`;
	}
	return 'Runs when you start it';
}

/** "Next: Mon, Dec 7, 9:00 AM", "Off", or why the last due run was held back. */
export function describeJobNext(job: ScheduledJobListRow): string {
	if (job.schedule_error?.trim()) return job.schedule_error.trim();
	if (!job.schedule_enabled || !job.next_run_at) {
		return job.schedule_frequency === 'once' && job.last_run_at ? 'Done' : 'Off';
	}
	return `Next: ${formatIn(job.next_run_at, job.schedule_timezone, {
		weekday: 'short',
		month: 'short',
		day: 'numeric',
		hour: 'numeric',
		minute: '2-digit'
	})}`;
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
		case 'queued':
		case 'running':
		case 'paused':
			return { text: 'Running now', tone: 'working' };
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
