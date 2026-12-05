// apps/web/src/lib/server/agent-operatives.ts
import { addDays, isBefore, setHours, setMinutes, setSeconds } from 'date-fns';
import { fromZonedTime, toZonedTime } from 'date-fns-tz';
import { validateAgentRunMetadata, type AgentOperativeRowShape } from '@buildos/shared-types';
import { normalizeAgentRunAllowedOps } from './agent-runs/normalization';
import { resolveAgentRunEffortBudgets } from './agent-runs/dispatch';

export { normalizeAgentRunAllowedOps };

type AdminClient = any;

export const AGENT_OPERATIVE_ACTIVE_RUN_STATUSES = [
	'queued',
	'running',
	'paused',
	'needs_input',
	'proposal_ready'
] as const;

/** Scheduled jobs one person can have switched on at once (editor and chat alike). */
export const MAX_ENABLED_SCHEDULED_JOBS = 25;

/** How many scheduled jobs a person has switched on, leaving out `exceptId`. */
export async function countEnabledScheduledJobs(
	admin: AdminClient,
	userId: string,
	exceptId?: string
): Promise<number> {
	let query = admin
		.from('agent_operatives')
		.select('id', { count: 'exact', head: true })
		.eq('user_id', userId)
		.eq('schedule_enabled', true);
	if (exceptId) query = query.neq('id', exceptId);
	const { count, error } = await query;
	if (error) throw new Error(error.message);
	return count ?? 0;
}

export interface NormalizedOperativeWrite {
	label: string;
	goal: string;
	instructions: string | null;
	expected_output: string | null;
	context_type: 'global' | 'project';
	project_id: string | null;
	scope_mode: 'read_only' | 'read_write';
	allowed_ops: string[] | null;
	review_required: boolean;
	budgets: Record<string, number>;
	schedule_enabled: boolean;
	schedule_frequency: 'once' | 'daily' | 'weekly' | null;
	schedule_time_of_day: string | null;
	schedule_day_of_week: number | null;
	schedule_timezone: string;
	next_run_at: string | null;
	schedule_error: string | null;
	/**
	 * Websites the person typed into the editor; runs of this job may open only these
	 * (plus addresses typed in its chat). Present only when the request sent the field,
	 * so a save that leaves it out keeps what was there.
	 */
	web_addresses?: string[];
}

/** At most this many websites per job (matches the database check). */
export const MAX_JOB_WEB_ADDRESSES = 5;
/** All of a job's websites together, joined by line breaks (matches the database check). */
const MAX_JOB_WEB_ADDRESSES_CHARS = 10_000;

/** Hosts that are never a public website: the server itself, its network, or a bare IP. */
function isPrivateHost(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
	return (
		host.includes(':') || // an IPv6 address
		/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || // an IPv4 address
		host === 'localhost' ||
		/\.(localhost|local|internal|lan|home|arpa)$/.test(host)
	);
}

/**
 * The editor's "Websites it may read" field: one address per line (or a list). A bare
 * "example.com" becomes "https://example.com/". Only public http(s) addresses without a
 * login. Addresses split on line breaks and spaces only: commas and brackets belong to
 * real addresses ("?ids=1,2", "/wiki/Foo_(bar)").
 */
export function normalizeJobWebAddresses(value: unknown): { addresses?: string[]; error?: string } {
	const parts =
		typeof value === 'string'
			? value.split(/\s+/)
			: Array.isArray(value)
				? value
				: value === null
					? []
					: null;
	if (!parts) return { error: '`web_addresses` must be a list of web addresses' };
	const addresses: string[] = [];
	for (const part of parts) {
		if (typeof part !== 'string')
			return { error: '`web_addresses` must be a list of web addresses' };
		const raw = part.trim();
		if (!raw) continue;
		const withScheme = raw.includes('://') ? raw : `https://${raw}`;
		let url: URL;
		try {
			url = new URL(withScheme);
		} catch {
			return { error: `"${raw.slice(0, 80)}" is not a web address` };
		}
		if (
			!['http:', 'https:'].includes(url.protocol) ||
			url.username ||
			url.password ||
			!url.hostname.includes('.') ||
			isPrivateHost(url.hostname)
		) {
			return { error: `"${raw.slice(0, 80)}" is not a web address` };
		}
		url.hash = '';
		const address = url.toString();
		if (address.length > 2_000) return { error: 'A web address is too long' };
		if (!addresses.includes(address)) addresses.push(address);
	}
	if (addresses.length > MAX_JOB_WEB_ADDRESSES) {
		return { error: `A job can read at most ${MAX_JOB_WEB_ADDRESSES} websites` };
	}
	if (addresses.join('\n').length > MAX_JOB_WEB_ADDRESSES_CHARS) {
		return { error: 'These web addresses are too long together' };
	}
	return { addresses };
}

interface DispatchOperativeRunParams {
	admin: AdminClient;
	userId: string;
	operative: AgentOperativeRowShape;
	trigger: 'manual' | 'scheduled';
	scheduledFor?: Date;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeString(value: unknown): string | null {
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function normalizeAgentRunBudgets(input: unknown): {
	budgets: Record<string, number>;
	error?: string;
} {
	const out: Record<string, number> = {};
	if (input === undefined || input === null) return { budgets: out };
	if (!isRecord(input)) return { budgets: out, error: '`budgets` must be an object' };

	for (const field of ['wall_clock_ms', 'max_tokens', 'max_tool_calls'] as const) {
		const value = input[field];
		if (value === undefined) continue;
		if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
			return { budgets: out, error: `budgets.${field} must be a non-negative number` };
		}
		if ((field === 'max_tokens' || field === 'max_tool_calls') && !Number.isInteger(value)) {
			return { budgets: out, error: `budgets.${field} must be an integer` };
		}
		out[field] = value;
	}
	return { budgets: out };
}

function parseTimeOfDay(value: unknown): { time: string | null; error?: string } {
	if (typeof value !== 'string' || !value.trim()) {
		return { time: null, error: 'schedule.time_of_day is required when scheduling is enabled' };
	}
	const match = value.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
	if (!match) return { time: null, error: 'schedule.time_of_day must be HH:MM or HH:MM:SS' };

	const hours = Number(match[1]);
	const minutes = Number(match[2]);
	const seconds = Number(match[3] ?? '0');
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
		return { time: null, error: 'schedule.time_of_day contains invalid time components' };
	}

	return {
		time: `${hours.toString().padStart(2, '0')}:${minutes
			.toString()
			.padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`
	};
}

/**
 * The moment a one-time job runs: a calendar day (YYYY-MM-DD) and a time of day,
 * read in the job's timezone. Null when the day is not a real date.
 */
export function calculateOneTimeRunAt(params: {
	date: string;
	timeOfDay: string;
	timezone?: string | null;
}): Date | null {
	const match = params.date.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
	if (!match) return null;
	const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
	const probe = new Date(Date.UTC(year, month - 1, day));
	if (
		probe.getUTCFullYear() !== year ||
		probe.getUTCMonth() !== month - 1 ||
		probe.getUTCDate() !== day
	) {
		return null;
	}
	const [hours = '00', minutes = '00', seconds = '00'] = params.timeOfDay.split(':');
	const local = `${match[1]}-${match[2]}-${match[3]}T${hours.padStart(2, '0')}:${minutes.padStart(2, '0')}:${seconds.padStart(2, '0')}`;
	const at = fromZonedTime(local, params.timezone || 'UTC');
	return Number.isFinite(at.getTime()) ? at : null;
}

/** The calendar day (YYYY-MM-DD) an instant falls on in a timezone. */
export function calendarDayIn(at: string | Date, timezone: string): string {
	return new Intl.DateTimeFormat('en-CA', {
		timeZone: timezone || 'UTC',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit'
	}).format(new Date(at));
}

function isValidTimezone(timezone: string): boolean {
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date());
		return true;
	} catch {
		return false;
	}
}

export function calculateNextOperativeRunAt(params: {
	frequency: 'daily' | 'weekly';
	timeOfDay: string;
	dayOfWeek?: number | null;
	timezone?: string | null;
	now?: Date;
}): Date {
	const now = params.now ?? new Date();
	const timezone = params.timezone || 'UTC';
	const parts = params.timeOfDay.split(':');
	const hours = Number(parts[0] ?? 0);
	const minutes = Number(parts[1] ?? 0);
	const seconds = Number(parts[2] ?? 0);

	const nowInTz = toZonedTime(now, timezone);
	let targetInTz = setHours(nowInTz, hours);
	targetInTz = setMinutes(targetInTz, minutes);
	targetInTz = setSeconds(targetInTz, seconds || 0);
	targetInTz.setMilliseconds(0);

	if (params.frequency === 'weekly') {
		const desiredDay = params.dayOfWeek ?? 1;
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

export function normalizeOperativePayload(
	payload: unknown,
	existing?: AgentOperativeRowShape
): { value?: NormalizedOperativeWrite; error?: string } {
	if (!isRecord(payload)) return { error: 'Request body must be an object' };

	const existingBudgets = isRecord(existing?.budgets) ? existing.budgets : {};
	const rawGoal =
		payload.goal === undefined
			? existing?.goal
			: typeof payload.goal === 'string'
				? payload.goal
				: null;
	const goal = normalizeString(rawGoal);
	if (!goal) return { error: 'A non-empty `goal` is required' };

	const label =
		normalizeString(payload.label === undefined ? existing?.label : payload.label) ??
		goal.slice(0, 80);
	const contextType =
		payload.context_type === undefined
			? (existing?.context_type ?? 'global')
			: payload.context_type === 'project'
				? 'project'
				: 'global';
	const projectId =
		contextType === 'project'
			? normalizeString(
					payload.project_id === undefined ? existing?.project_id : payload.project_id
				)
			: null;
	if (contextType === 'project' && !projectId) {
		return { error: '`project_id` is required for project context' };
	}

	const scopeMode =
		payload.scope_mode === undefined
			? (existing?.scope_mode ?? 'read_only')
			: payload.scope_mode === 'read_write'
				? 'read_write'
				: 'read_only';
	const reviewRequired =
		payload.review === undefined && payload.review_required === undefined
			? (existing?.review_required ?? false)
			: payload.review === true || payload.review_required === true;
	if (reviewRequired && scopeMode === 'read_only') {
		return { error: '`review` requires scope_mode "read_write" (nothing to stage)' };
	}

	const { budgets, error: budgetError } = normalizeAgentRunBudgets(
		payload.budgets === undefined ? existingBudgets : payload.budgets
	);
	if (budgetError) return { error: budgetError };

	const { allowedOps, error: allowedOpsError } = normalizeAgentRunAllowedOps(
		payload.allowed_ops === undefined ? existing?.allowed_ops : payload.allowed_ops
	);
	if (allowedOpsError) return { error: allowedOpsError };

	let scheduleEnabled = existing?.schedule_enabled ?? false;
	let scheduleFrequency = existing?.schedule_frequency ?? null;
	let scheduleTimeOfDay = existing?.schedule_time_of_day ?? null;
	let scheduleDayOfWeek = existing?.schedule_day_of_week ?? null;
	let scheduleTimezone = existing?.schedule_timezone ?? 'UTC';
	let nextRunAt = existing?.next_run_at ?? null;
	let scheduleError: string | null = null;
	// A one-time job's day. Kept from the saved run time unless the request names a new day.
	let scheduleDate: string | null =
		existing?.schedule_frequency === 'once' && existing.next_run_at
			? calendarDayIn(existing.next_run_at, existing.schedule_timezone || 'UTC')
			: null;

	if (payload.schedule !== undefined) {
		if (payload.schedule === null) {
			scheduleEnabled = false;
		} else if (!isRecord(payload.schedule)) {
			return { error: '`schedule` must be an object or null' };
		} else {
			const schedule = payload.schedule;
			scheduleEnabled = schedule.enabled === true;
			scheduleFrequency =
				schedule.frequency === undefined
					? scheduleFrequency
					: schedule.frequency === 'once' ||
						  schedule.frequency === 'daily' ||
						  schedule.frequency === 'weekly'
						? schedule.frequency
						: null;
			if (schedule.date !== undefined && schedule.date !== null) {
				if (typeof schedule.date !== 'string') {
					return { error: 'schedule.date must be a YYYY-MM-DD day' };
				}
				scheduleDate = schedule.date.trim();
			}
			const parsedTime = parseTimeOfDay(
				schedule.time_of_day === undefined ? scheduleTimeOfDay : schedule.time_of_day
			);
			if (parsedTime.error && scheduleEnabled) return { error: parsedTime.error };
			scheduleTimeOfDay = parsedTime.time ?? scheduleTimeOfDay;
			scheduleTimezone =
				normalizeString(
					schedule.timezone === undefined ? scheduleTimezone : schedule.timezone
				) ?? 'UTC';
			if (!isValidTimezone(scheduleTimezone)) {
				return { error: 'schedule.timezone must be a valid IANA timezone' };
			}
			if (schedule.day_of_week !== undefined && schedule.day_of_week !== null) {
				if (
					typeof schedule.day_of_week !== 'number' ||
					!Number.isInteger(schedule.day_of_week) ||
					schedule.day_of_week < 0 ||
					schedule.day_of_week > 6
				) {
					return { error: 'schedule.day_of_week must be an integer from 0 to 6' };
				}
				scheduleDayOfWeek = schedule.day_of_week;
			}
		}
	}

	if (!scheduleEnabled) {
		scheduleFrequency = null;
		scheduleTimeOfDay = null;
		scheduleDayOfWeek = null;
		nextRunAt = null;
	} else {
		if (
			scheduleFrequency !== 'once' &&
			scheduleFrequency !== 'daily' &&
			scheduleFrequency !== 'weekly'
		) {
			return { error: 'schedule.frequency must be "once", "daily" or "weekly"' };
		}
		if (!scheduleTimeOfDay) {
			return { error: 'schedule.time_of_day is required when scheduling is enabled' };
		}
		if (scheduleFrequency === 'weekly' && scheduleDayOfWeek === null) {
			return { error: 'schedule.day_of_week is required for weekly schedules' };
		}
		if (scheduleFrequency === 'once') {
			if (!scheduleDate) return { error: 'schedule.date is required for a one-time job' };
			scheduleDayOfWeek = null;
			// A waiting one-time job whose day, time and timezone did not change keeps its
			// exact run time. The worker may have pushed it 15 minutes later (even past
			// midnight) while it waited; rebuilding from day + time would move it a day or
			// call it past.
			const waitingAndUnchanged =
				existing?.schedule_frequency === 'once' &&
				existing.schedule_enabled &&
				Boolean(existing.next_run_at) &&
				existing.schedule_time_of_day === scheduleTimeOfDay &&
				(existing.schedule_timezone || 'UTC') === scheduleTimezone &&
				calendarDayIn(existing.next_run_at!, existing.schedule_timezone || 'UTC') ===
					scheduleDate;
			if (waitingAndUnchanged) {
				nextRunAt = existing!.next_run_at;
			} else {
				const runAt = calculateOneTimeRunAt({
					date: scheduleDate,
					timeOfDay: scheduleTimeOfDay,
					timezone: scheduleTimezone
				});
				if (!runAt) return { error: 'schedule.date must be a real YYYY-MM-DD day' };
				if (runAt.getTime() <= Date.now()) {
					return { error: 'A one-time job must be set for a time that has not passed' };
				}
				// Saving an editor opened before the job ran must not switch it back on for
				// the same moment and run it twice.
				const lastRunAt = existing?.last_run_at ? Date.parse(existing.last_run_at) : NaN;
				if (
					existing?.schedule_frequency === 'once' &&
					Number.isFinite(lastRunAt) &&
					runAt.getTime() <= lastRunAt
				) {
					return {
						error: 'This one-time job already ran. Pick a later day or time to run it again.'
					};
				}
				nextRunAt = runAt.toISOString();
			}
		} else {
			nextRunAt = calculateNextOperativeRunAt({
				frequency: scheduleFrequency,
				timeOfDay: scheduleTimeOfDay,
				dayOfWeek: scheduleDayOfWeek,
				timezone: scheduleTimezone
			}).toISOString();
		}
	}

	// Only a job that works in one project reads websites: any other job's list is
	// cleared, whether or not the request sent it (the editor hides the field there).
	let webAddresses: string[] | undefined = contextType === 'project' ? undefined : [];
	if (contextType === 'project' && payload.web_addresses !== undefined) {
		const parsed = normalizeJobWebAddresses(payload.web_addresses);
		if (parsed.error) return { error: parsed.error };
		webAddresses = parsed.addresses!;
	}

	return {
		value: {
			label,
			goal,
			instructions:
				payload.instructions === undefined
					? (existing?.instructions ?? null)
					: normalizeString(payload.instructions),
			expected_output:
				payload.expected_output === undefined
					? (existing?.expected_output ?? null)
					: normalizeString(payload.expected_output),
			context_type: contextType,
			project_id: projectId,
			scope_mode: scopeMode,
			allowed_ops: allowedOps,
			review_required: reviewRequired,
			budgets,
			schedule_enabled: scheduleEnabled,
			schedule_frequency: scheduleFrequency,
			schedule_time_of_day: scheduleTimeOfDay,
			schedule_day_of_week: scheduleFrequency === 'weekly' ? scheduleDayOfWeek : null,
			schedule_timezone: scheduleTimezone,
			next_run_at: nextRunAt,
			schedule_error: scheduleError,
			...(webAddresses !== undefined ? { web_addresses: webAddresses } : {})
		}
	};
}

export async function assertAgentOperativeProjectAccess(params: {
	admin: AdminClient;
	userId: string;
	projectId: string | null;
}): Promise<{ ok: true } | { ok: false; status: number; message: string; detail?: string }> {
	if (!params.projectId) return { ok: true };

	const { data: actorId, error: actorError } = await params.admin.rpc('ensure_actor_for_user', {
		p_user_id: params.userId
	});
	if (actorError || !actorId) {
		return {
			ok: false,
			status: 500,
			message: 'Failed to resolve actor id',
			detail: actorError?.message
		};
	}
	const { data: membership, error: membershipError } = await params.admin
		.from('onto_project_members')
		.select('project_id')
		.eq('actor_id', actorId)
		.eq('project_id', params.projectId)
		.is('removed_at', null)
		.maybeSingle();
	if (membershipError) {
		return {
			ok: false,
			status: 500,
			message: 'Failed to validate project access',
			detail: membershipError.message
		};
	}
	if (!membership?.project_id) {
		return { ok: false, status: 403, message: 'You do not have access to that project_id' };
	}
	return { ok: true };
}

export async function dispatchOperativeRun({
	admin,
	userId,
	operative,
	trigger,
	scheduledFor
}: DispatchOperativeRunParams): Promise<
	| { ok: true; run: unknown }
	| { ok: false; status: number; message: string; code?: string; detail?: string }
> {
	// A saved agent stores no spend cap, and the worker refuses to run without one
	// ("The run has no cost budget"), so add the same default a chat hand-off gets.
	const { budgets } = resolveAgentRunEffortBudgets(
		'standard',
		isRecord(operative.budgets) ? (operative.budgets as Record<string, number>) : {}
	);
	const scheduledAt = scheduledFor ?? new Date();

	const { data: run, error: runError } = await admin
		.from('agent_runs')
		.insert({
			user_id: userId,
			trigger,
			operative_id: operative.id,
			label: operative.label,
			goal: operative.goal,
			instructions: operative.instructions,
			expected_output: operative.expected_output,
			context_type: operative.context_type,
			project_id: operative.project_id,
			scope_mode: operative.scope_mode,
			allowed_ops: operative.allowed_ops,
			review_required: operative.review_required,
			status: 'queued',
			budgets
		})
		.select('*')
		.single();

	if (runError || !run) {
		return {
			ok: false,
			status: 500,
			message: 'Failed to create agent run',
			code: 'DATABASE_ERROR',
			detail: runError?.message
		};
	}

	const metadata = {
		run_id: run.id,
		trigger,
		context_type: operative.context_type,
		project_id: operative.project_id,
		scope_mode: operative.scope_mode,
		allowed_ops: operative.allowed_ops,
		review_required: operative.review_required,
		budgets
	};
	try {
		validateAgentRunMetadata(metadata);
	} catch (error) {
		await admin
			.from('agent_runs')
			.update({ status: 'failed', error: 'Invalid job metadata' })
			.eq('id', run.id);
		return {
			ok: false,
			status: 400,
			message: error instanceof Error ? error.message : 'Invalid job metadata'
		};
	}

	const { error: jobError } = await admin.rpc('add_queue_job', {
		p_user_id: userId,
		p_job_type: 'agent_run',
		p_metadata: metadata,
		p_priority: trigger === 'scheduled' ? 8 : 7,
		p_scheduled_for: scheduledAt.toISOString(),
		p_dedup_key: `agent-run:${run.id}`
	});
	if (jobError) {
		await admin
			.from('agent_runs')
			.update({ status: 'failed', error: `queue_error: ${jobError.message}` })
			.eq('id', run.id);
		return {
			ok: false,
			status: 500,
			message: 'Failed to queue agent run',
			code: 'DATABASE_ERROR',
			detail: jobError.message
		};
	}

	return { ok: true, run };
}
