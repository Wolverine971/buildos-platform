// apps/web/src/lib/services/agentic-chat/tools/core/executors/calendar-executor.ts
import { BaseExecutor } from './base-executor';
import { CalendarService } from '$lib/services/calendar-service';
import {
	OntoEventSyncService,
	type OntoEventActivityLogOptions
} from '$lib/services/ontology/onto-event-sync.service';
import { ProjectCalendarService } from '$lib/services/project-calendar.service';
import { GoogleOAuthService } from '$lib/services/google-oauth-service';
import type { CalendarEvent } from '$lib/services/calendar-service';
import { logUpdateAsync } from '$lib/services/async-activity-logger';
import {
	normalizeCalendarDateTimeInput,
	isCalendarDateOnly,
	isValidIanaTimezone,
	type NormalizedCalendarDateTime
} from './calendar-datetime';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { createLogger } from '$lib/utils/logger';
import { env as privateEnv } from '$env/dynamic/private';
import { GoogleCalendarReadService } from '$lib/server/google-calendar-read.service';
import type { AggregatedGoogleCalendarEvent } from '$lib/server/google-calendar-read.service';
import { GoogleCalendarWriteService } from '$lib/server/google-calendar-write.service';
import { isMultiCalendarUserAllowed } from '$lib/server/google-calendar-feature';
import { googleAllDayDates } from '@buildos/shared-agent-ops/calendar/onto-event-sync.service';
import {
	createLegacyGoogleCalendarReader,
	type LegacyGoogleCalendarReader
} from '@buildos/shared-agent-ops/calendar/agent-run-calendar-port';
import { calendar as googleCalendar } from '@googleapis/calendar';

/** A new start with no end keeps the event's length (same rule as the worker port). */
function endForStartOnlyMove(
	previousStart: string | null | undefined,
	previousEnd: string | null | undefined,
	nextStart: string
): string | null {
	if (!previousStart || !previousEnd) return null;
	const duration = Date.parse(previousEnd) - Date.parse(previousStart);
	const next = Date.parse(nextStart);
	if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(next)) return null;
	return new Date(next + duration).toISOString();
}

const logger = createLogger('CalendarExecutor');

/** Zero calendar coverage and one-missing-calendar must not read the same to the model. */
type CalendarReadCoverage = 'complete' | 'degraded' | 'unavailable';

type CalendarSourceFailure = {
	calendar: string;
	calendar_source_id: string;
	connection_id: string;
	reason_code: string;
};

function resolveCalendarReadCoverage(
	sourceCount: number,
	successfulSourceCount: number,
	truncated = false
): CalendarReadCoverage {
	// Zero sources means nothing failed, so coverage is vacuously complete.
	if (sourceCount - successfulSourceCount === 0) return truncated ? 'degraded' : 'complete';
	return successfulSourceCount === 0 ? 'unavailable' : 'degraded';
}

/**
 * The model previously saw `partial: true` for both a total calendar outage and a
 * single missing calendar. Say plainly which one happened, and what to do about it.
 */
function describeCalendarCoverage(read: {
	truncated?: boolean;
	coverage: CalendarReadCoverage;
	source_count: number;
	failed_source_count: number;
	source_failures: CalendarSourceFailure[];
}): string | null {
	if (read.coverage === 'complete') return null;
	const truncationWarning = read.truncated
		? 'Calendar results are truncated. More events may be missing; do not infer availability from this list. Narrow the time range to read the remaining events.'
		: '';
	if (read.truncated && read.failed_source_count === 0) return truncationWarning;

	const reasons = Array.from(new Set(read.source_failures.map((f) => f.reason_code))).join(', ');
	const reconnect = read.source_failures.filter((f) => f.reason_code === 'reconnect_required');
	const reconnectSentence = reconnect.length
		? ` Tell the user to reconnect ${reconnect
				.map((f) => f.calendar)
				.join(', ')} from Profile > Calendar (/profile?tab=calendar).`
		: '';
	const agentAccess = read.source_failures.filter(
		(f) => f.reason_code === 'agent_access_required'
	);
	const agentAccessSentence = agentAccess.length
		? ` BuildOS agents are not approved for ${agentAccess
				.map((f) => f.calendar)
				.join(
					', '
				)} yet: tell the user to turn on Agent access in Profile > Calendar (/profile?tab=calendar). Their calendar connection itself is fine; do not ask them to reconnect.`
		: '';

	if (read.coverage === 'unavailable') {
		return (
			`No calendar data was read: all ${read.source_count} connected calendar source(s) failed` +
			`${reasons ? ` (${reasons})` : ''}. Do not assert availability, free time, or that a slot is open ` +
			`from this result — the calendar was not read.${reconnectSentence}${agentAccessSentence}`
		);
	}

	return (
		`Calendar coverage is degraded: ${read.failed_source_count} of ${read.source_count} calendar ` +
		`source(s) failed${reasons ? ` (${reasons})` : ''}. Events on those calendars are missing from ` +
		`this result, so availability may be wrong.${reconnectSentence}${agentAccessSentence}${truncationWarning ? ` ${truncationWarning}` : ''}`
	);
}

type CalendarScope = 'user' | 'project' | 'calendar_id';
type SourceAwareCalendarEvent = CalendarEvent &
	Partial<
		Pick<
			AggregatedGoogleCalendarEvent,
			| 'calendarSourceId'
			| 'connectionId'
			| 'providerCalendarId'
			| 'providerEventId'
			| 'contributingSourceEvents'
		>
	>;

interface ListCalendarEventsArgs {
	timeMin?: string;
	time_min?: string;
	timeMax?: string;
	time_max?: string;
	timezone?: string;
	query?: string;
	q?: string;
	limit?: number;
	max_results?: number;
	offset?: number;
	calendar_scope?: CalendarScope;
	calendarScope?: CalendarScope;
	project_id?: string;
	projectId?: string;
	calendar_id?: string;
	calendarId?: string;
}

interface GetCalendarEventDetailsArgs {
	onto_event_id?: string;
	event_id?: string;
	external_event_id?: string;
	calendar_id?: string;
	calendarId?: string;
	calendar_scope?: CalendarScope;
	calendarScope?: CalendarScope;
	project_id?: string;
	projectId?: string;
	calendar_source_id?: string;
}

interface CreateCalendarEventArgs {
	title: string;
	all_day?: boolean;
	start_at: string;
	end_at?: string | null;
	timezone?: string;
	description?: string;
	location?: string;
	project_id?: string;
	task_id?: string;
	calendar_scope?: CalendarScope;
	calendar_id?: string;
	calendar_source_id?: string;
	sync_to_calendar?: boolean;
}

interface UpdateCalendarEventArgs {
	all_day?: boolean;
	onto_event_id?: string;
	event_id?: string;
	external_event_id?: string;
	calendar_id?: string;
	calendarId?: string;
	calendar_scope?: CalendarScope;
	calendarScope?: CalendarScope;
	project_id?: string;
	projectId?: string;
	calendar_source_id?: string;
	title?: string;
	start_at?: string;
	end_at?: string | null;
	timezone?: string;
	description?: string | null;
	location?: string | null;
	sync_to_calendar?: boolean;
}

interface DeleteCalendarEventArgs {
	onto_event_id?: string;
	event_id?: string;
	external_event_id?: string;
	calendar_id?: string;
	calendarId?: string;
	calendar_scope?: CalendarScope;
	calendarScope?: CalendarScope;
	project_id?: string;
	projectId?: string;
	calendar_source_id?: string;
	sync_to_calendar?: boolean;
}

interface ProjectCalendarArgs {
	project_id: string;
	name?: string;
	description?: string;
	color_id?: string;
	calendar_id?: string;
	sync_enabled?: boolean;
	action?: 'create' | 'update';
}

interface ResolvedListCalendarRange {
	timeMin: string;
	timeMax: string;
	timezone: string;
	defaultsApplied: {
		timeMin: boolean;
		timeMax: boolean;
	};
}

const DAY_IN_MS = 24 * 60 * 60 * 1000;
const DEFAULT_LIST_LOOKBACK_DAYS = 7;
const DEFAULT_LIST_LOOKAHEAD_DAYS = 90;
const DEFAULT_LIST_LIMIT = 100;
const MAX_LIST_LIMIT = 200;
const MAX_LIST_FETCH = 300;
const MAX_LIST_OFFSET = MAX_LIST_FETCH - 1;

export interface CalendarExecutorDependencies {
	googleCalendarWriteService?: GoogleCalendarWriteService;
	legacyCalendarReader?: LegacyGoogleCalendarReader;
}

export class CalendarExecutor extends BaseExecutor {
	private readonly calendarService: CalendarService;
	private readonly eventSyncService: OntoEventSyncService;
	private readonly projectCalendarService: ProjectCalendarService;
	private readonly googleOAuthService: GoogleOAuthService;
	private readonly googleCalendarWriteService: GoogleCalendarWriteService;
	private readonly legacyCalendarReader: LegacyGoogleCalendarReader;
	private cachedUserTimezone: string | null = null;

	constructor(
		context: ConstructorParameters<typeof BaseExecutor>[0],
		dependencies: CalendarExecutorDependencies = {}
	) {
		super(context);
		this.calendarService = new CalendarService(this.supabase as any, { agentAccess: true });
		this.eventSyncService = new OntoEventSyncService(this.supabase as any, {
			agentAccess: true
		});
		this.projectCalendarService = new ProjectCalendarService(this.supabase as any, {
			agentAccess: true
		});
		this.googleOAuthService = new GoogleOAuthService(this.supabase as any, undefined, {
			agentAccess: true
		});
		// Retain the provider page token that CalendarService's list response omits,
		// using the agent-authorized OAuth service above.
		this.legacyCalendarReader =
			dependencies.legacyCalendarReader ??
			createLegacyGoogleCalendarReader(
				{ admin: this.getAdminSupabase(), userId: this.userId },
				{
					calendar: async () =>
						googleCalendar({
							version: 'v3',
							auth: await this.googleOAuthService.getAuthenticatedClient(this.userId)
						})
				}
			);
		this.googleCalendarWriteService =
			dependencies.googleCalendarWriteService ??
			new GoogleCalendarWriteService(this.getAdminSupabase(), { agentAccess: true });
	}

	private async resolveSourceAwareEventRoute(
		calendarSourceId: string | undefined,
		capability: 'read' | 'write',
		args: GetCalendarEventDetailsArgs | UpdateCalendarEventArgs | DeleteCalendarEventArgs
	): Promise<{ sourceAware: boolean; selector: { calendarSourceId?: string } }> {
		const scope = this.normalizeListCalendarScope(
			this.getStringArg(args.calendar_scope, args.calendarScope),
			'user'
		);
		if (scope === 'project') {
			const projectId = this.getUuidArg(
				'project_id',
				this.getStringArg(args.project_id, args.projectId)
			);
			if (!projectId)
				throw new Error('project_id is required when calendar_scope is project');
			await this.assertProjectAccess(projectId, capability);
			const { data: projectCalendar, error } = await this.supabase
				.from('project_calendars')
				.select('calendar_source_id')
				.eq('project_id', projectId)
				.eq('user_id', this.userId)
				.maybeSingle();
			if (error) throw new Error('Failed to resolve project calendar');
			if (!projectCalendar?.calendar_source_id)
				throw new Error('Project calendar source not found');
			if (calendarSourceId && calendarSourceId !== projectCalendar.calendar_source_id) {
				throw new Error('calendar_source_id does not match the project calendar');
			}
			return {
				sourceAware: true,
				selector: { calendarSourceId: projectCalendar.calendar_source_id }
			};
		}
		if (calendarSourceId) {
			return { sourceAware: true, selector: { calendarSourceId } };
		}
		if (isMultiCalendarUserAllowed(this.userId, privateEnv)) {
			return { sourceAware: true, selector: {} };
		}
		return {
			sourceAware: await this.googleCalendarWriteService.hasActiveTarget(
				this.userId,
				capability
			),
			selector: {}
		};
	}

	private buildEventActivityLog(actorId?: string | null): OntoEventActivityLogOptions {
		const isExternalAgent = Boolean(this.activityLogActorContext?.externalAgentCallerId);
		return {
			changeSource: isExternalAgent ? 'agent_call' : 'chat',
			chatSessionId: isExternalAgent ? undefined : this.sessionId,
			actorContext: {
				...(this.activityLogActorContext ?? {}),
				changedByActorId: this.activityLogActorContext?.changedByActorId ?? actorId ?? null
			}
		};
	}

	private normalizeCalendarId(value?: string | null): string | null {
		if (typeof value !== 'string') {
			return null;
		}
		const trimmed = value.trim();
		if (!trimmed) {
			return null;
		}
		if (trimmed.length > 200) {
			return null;
		}
		if (/\s/.test(trimmed)) {
			return null;
		}
		if (trimmed === 'primary') {
			return trimmed;
		}
		if (trimmed.includes('@')) {
			return trimmed;
		}
		return null;
	}

	private async getUserTimezone(): Promise<string> {
		if (this.cachedUserTimezone) {
			return this.cachedUserTimezone;
		}

		const { data } = await this.supabase
			.from('users')
			.select('timezone')
			.eq('id', this.userId)
			.maybeSingle();

		const timezone =
			typeof data?.timezone === 'string' && isValidIanaTimezone(data.timezone)
				? data.timezone
				: 'America/New_York';

		this.cachedUserTimezone = timezone;
		return timezone;
	}

	private async resolveInputTimezone(candidate?: string | null): Promise<string> {
		const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
		if (trimmed.length === 0) {
			return this.getUserTimezone();
		}
		if (!isValidIanaTimezone(trimmed)) {
			throw new Error(
				`Invalid timezone "${trimmed}". Use an IANA timezone like "America/New_York".`
			);
		}
		return trimmed;
	}

	private parseCalendarDateTime(
		value: string,
		timezone: string,
		fieldName: string,
		dateBoundary: 'start' | 'end',
		allDay = false
	): NormalizedCalendarDateTime {
		return normalizeCalendarDateTimeInput(value, timezone, {
			fieldName,
			dateBoundary,
			allDay
		});
	}

	private getStringArg(...values: unknown[]): string | undefined {
		for (const value of values) {
			if (typeof value !== 'string') continue;
			const trimmed = value.trim();
			if (trimmed.length > 0) {
				return trimmed;
			}
		}
		return undefined;
	}

	private getNumericArg(...values: unknown[]): number | undefined {
		for (const value of values) {
			if (typeof value === 'number' && Number.isFinite(value)) {
				return value;
			}
			if (typeof value === 'string') {
				const trimmed = value.trim();
				if (!trimmed) continue;
				const parsed = Number(trimmed);
				if (Number.isFinite(parsed)) {
					return parsed;
				}
			}
		}
		return undefined;
	}

	private getUuidArg(fieldName: string, ...values: unknown[]): string | undefined {
		const value = this.getStringArg(...values);
		if (!value) {
			return undefined;
		}
		if (!isValidUUID(value)) {
			throw new Error(`Invalid ${fieldName}: expected UUID`);
		}
		return value;
	}

	// Mutations stay strict about onto vs Google ids: deleting/updating through the
	// Google path when the model meant a synced ontology event would leave the onto
	// row behind, so a wrong-field id gets a corrective error instead of a fallback.
	private requireOntoEventUuid(value: unknown, action: 'update' | 'delete'): string | undefined {
		const raw = this.getStringArg(value);
		if (!raw) {
			return undefined;
		}
		if (!isValidUUID(raw)) {
			throw new Error(
				`Invalid onto_event_id: expected the UUID from list_calendar_events results. '${raw}' looks like a Google Calendar event id — pass it as event_id to ${action} the Google event, or use the event's onto_event_id UUID to ${action} the ontology event.`
			);
		}
		return raw;
	}

	private normalizeListCalendarScope(rawScope: unknown, fallback: CalendarScope): CalendarScope {
		if (typeof rawScope !== 'string') {
			return fallback;
		}

		const normalized = rawScope.trim();
		if (!normalized) {
			return fallback;
		}
		if (normalized === 'user' || normalized === 'project' || normalized === 'calendar_id') {
			return normalized;
		}
		throw new Error('calendar_scope must be one of: user, project, calendar_id');
	}

	private async resolveCalendarIdForScope(input: {
		calendarScope?: CalendarScope;
		calendarId?: string;
		projectId?: string;
		access: 'read' | 'write';
	}): Promise<string> {
		const scope = this.normalizeListCalendarScope(input.calendarScope, 'user');
		const requestedCalendarId = this.normalizeCalendarId(input.calendarId);
		const projectId = this.getUuidArg('project_id', input.projectId);

		if (scope === 'project') {
			if (!projectId) {
				throw new Error('project_id is required when calendar_scope is project');
			}
			await this.assertProjectAccess(projectId, input.access);
			const { data: projectCalendar } = await this.supabase
				.from('project_calendars')
				.select('calendar_id')
				.eq('project_id', projectId)
				.eq('user_id', this.userId)
				.maybeSingle();
			if (!projectCalendar?.calendar_id) {
				throw new Error('Project calendar not found');
			}
			return projectCalendar.calendar_id;
		}

		if (scope === 'calendar_id') {
			if (!requestedCalendarId) {
				throw new Error('calendar_id must be a valid Google Calendar ID');
			}
			return requestedCalendarId;
		}

		return requestedCalendarId ?? 'primary';
	}

	private normalizeListLimit(rawLimit: number | undefined): number {
		if (rawLimit === undefined) {
			return DEFAULT_LIST_LIMIT;
		}
		return Math.min(Math.max(Math.floor(rawLimit), 1), MAX_LIST_LIMIT);
	}

	private normalizeListOffset(rawOffset: number | undefined): number {
		if (rawOffset === undefined) {
			return 0;
		}
		const offset = Math.floor(rawOffset);
		if (offset < 0 || offset > MAX_LIST_OFFSET) {
			throw new Error(`offset must be between 0 and ${MAX_LIST_OFFSET}`);
		}
		return offset;
	}

	private async resolveListCalendarRange(
		args: ListCalendarEventsArgs
	): Promise<ResolvedListCalendarRange> {
		const timezone = await this.resolveInputTimezone(args.timezone);
		const rawTimeMin = this.getStringArg(args.timeMin, args.time_min);
		const rawTimeMax = this.getStringArg(args.timeMax, args.time_max);
		const defaultsApplied = {
			timeMin: false,
			timeMax: false
		};

		let timeMin = rawTimeMin
			? this.parseCalendarDateTime(rawTimeMin, timezone, 'time_min', 'start').iso
			: null;
		let timeMax = rawTimeMax
			? this.parseCalendarDateTime(rawTimeMax, timezone, 'time_max', 'end').iso
			: null;

		const now = Date.now();
		if (!timeMin) {
			defaultsApplied.timeMin = true;
			timeMin = new Date(now - DEFAULT_LIST_LOOKBACK_DAYS * DAY_IN_MS).toISOString();
		}
		if (!timeMax) {
			defaultsApplied.timeMax = true;
			timeMax = new Date(now + DEFAULT_LIST_LOOKAHEAD_DAYS * DAY_IN_MS).toISOString();
		}

		if (Date.parse(timeMax) <= Date.parse(timeMin)) {
			throw new Error('time_max must be after time_min');
		}

		return {
			timeMin,
			timeMax,
			timezone,
			defaultsApplied
		};
	}

	private async resolveTaskMetadata(
		taskId: string,
		expectedProjectId?: string
	): Promise<{
		taskId: string;
		taskTitle: string;
		projectId: string;
		taskLink: string;
	}> {
		const { data: task, error } = await this.supabase
			.from('onto_tasks')
			.select('id, title, project_id')
			.eq('id', taskId)
			.is('deleted_at', null)
			.maybeSingle();

		if (error) {
			throw new Error(error.message);
		}

		if (!task) {
			throw new Error('Task not found');
		}

		if (expectedProjectId && task.project_id !== expectedProjectId) {
			throw new Error('Task does not belong to the specified project');
		}

		await this.assertProjectAccess(task.project_id, 'write');

		const taskTitle = task.title ?? 'Task';
		return {
			taskId: task.id,
			taskTitle,
			projectId: task.project_id,
			taskLink: `/projects/${task.project_id}/tasks/${task.id}`
		};
	}

	private enrichTaskProps(
		existing: Record<string, unknown> | null | undefined,
		metadata: {
			taskId: string;
			taskTitle: string;
			projectId: string;
			taskLink: string;
		}
	) {
		return {
			...(existing ?? {}),
			task_id: metadata.taskId,
			task_title: metadata.taskTitle,
			task_link: metadata.taskLink,
			project_id: metadata.projectId
		};
	}

	async listCalendarEvents(args: ListCalendarEventsArgs) {
		const projectId = this.getUuidArg('project_id', args.project_id, args.projectId);
		const textQuery = this.getStringArg(args.query, args.q);
		const requestedScope = this.getStringArg(args.calendar_scope, args.calendarScope);
		const scope = this.normalizeListCalendarScope(
			requestedScope,
			projectId ? 'project' : 'user'
		);
		const { timeMin, timeMax, timezone, defaultsApplied } =
			await this.resolveListCalendarRange(args);
		const limit = this.normalizeListLimit(this.getNumericArg(args.limit, args.max_results));
		const offset = this.normalizeListOffset(this.getNumericArg(args.offset));
		const fetchLimit = Math.min(limit + offset, MAX_LIST_FETCH);

		let googleEvents: SourceAwareCalendarEvent[] = [];
		let googleError: string | null = null;
		let googleCalendarId: string | null = null;
		let googleCalendarSourceId: string | null = null;
		let googleRead = {
			truncated: false,
			mode: 'none' as 'none' | 'legacy_single_account' | 'source_aware',
			source_count: 0,
			successful_source_count: 0,
			failed_source_count: 0,
			partial: false,
			// `partial` alone cannot separate 0-of-N from N-1-of-N. Coverage can.
			coverage: 'complete' as CalendarReadCoverage,
			source_failures: [] as CalendarSourceFailure[]
		};
		const requestedCalendarId = this.normalizeCalendarId(
			this.getStringArg(args.calendar_id, args.calendarId)
		);

		if (scope === 'project') {
			if (!projectId) {
				throw new Error('project_id is required when calendar_scope is project');
			}
			await this.assertProjectAccess(projectId, 'read');

			const { data: projectCalendar } = await this.supabase
				.from('project_calendars')
				.select('id, calendar_id, calendar_source_id, sync_enabled')
				.eq('project_id', projectId)
				.eq('user_id', this.userId)
				.maybeSingle();

			if (projectCalendar?.calendar_id && projectCalendar.sync_enabled !== false) {
				googleCalendarId = projectCalendar.calendar_id;
				googleCalendarSourceId = projectCalendar.calendar_source_id ?? null;
			}
		} else if (scope === 'calendar_id') {
			if (!requestedCalendarId) {
				throw new Error('calendar_id must be a valid Google Calendar ID');
			}
			googleCalendarId = requestedCalendarId;
		} else {
			googleCalendarId = requestedCalendarId ?? 'primary';
		}

		if (googleCalendarId) {
			try {
				const multiCalendarEnabled = isMultiCalendarUserAllowed(this.userId, privateEnv);
				let usedSourceAwareRead = false;
				try {
					const response = await new GoogleCalendarReadService(this.getAdminSupabase(), {
						agentAccess: true
					}).listEvents({
						userId: this.userId,
						calendarSourceId: googleCalendarSourceId ?? undefined,
						// An implicit user/primary scope means every enabled read source in
						// the multi-account model. Explicit/project calendar ids still resolve
						// to one exact source through the compatibility target resolver.
						calendarId:
							scope === 'user' && !requestedCalendarId ? undefined : googleCalendarId,
						timeMin,
						timeMax,
						maxResults: fetchLimit,
						q: textQuery,
						timeZone: timezone,
						// Multi-account fan-out can cover dozens of enabled sources. The
						// default 4s interactive budget is too short for that bounded set and
						// can turn every source into a timeout before the first useful read.
						budgetMs: 20_000
					});
					// Migrated users may already own active source rows before the UI
					// rollout flag is enabled. Those rows are authoritative for reads;
					// legacy OAuth is only a fallback when no active source exists.
					if (multiCalendarEnabled || response.sourceStatuses.length > 0) {
						usedSourceAwareRead = true;
						googleEvents = response.events as unknown as CalendarEvent[];
						const successfulSourceCount = response.sourceStatuses.filter(
							(status) => status.status === 'success'
						).length;
						const sourceCount = response.sourceStatuses.length;
						const failedSourceCount = sourceCount - successfulSourceCount;
						const sourceFailures = response.sourceStatuses
							.filter((status) => status.status !== 'success')
							.map((status) => ({
								calendar: status.providerCalendarId,
								calendar_source_id: status.calendarSourceId,
								connection_id: status.connectionId,
								reason_code: status.reasonCode ?? 'provider_error'
							}));
						googleRead = {
							mode: 'source_aware',
							truncated: Boolean(response.truncated),
							source_count: sourceCount,
							successful_source_count: successfulSourceCount,
							failed_source_count: failedSourceCount,
							partial: Boolean(response.partial || response.truncated),
							coverage: resolveCalendarReadCoverage(
								sourceCount,
								successfulSourceCount,
								response.truncated
							),
							source_failures: sourceFailures
						};
						const coverageWarning = describeCalendarCoverage(googleRead);
						if (coverageWarning) {
							googleError = coverageWarning;
						} else if (response.partial) {
							googleError = `Calendar read returned partial results for ${response.warnings.length} source(s).`;
						}
					}
				} catch (error) {
					if (multiCalendarEnabled) throw error;
				}

				if (!usedSourceAwareRead) {
					const response = await this.legacyCalendarReader.listEvents({
						calendarId: googleCalendarId,
						timeMin,
						timeMax,
						maxResults: fetchLimit,
						q: textQuery,
						timeZone: timezone
					});
					googleEvents = (response.events ?? []) as unknown as CalendarEvent[];
					googleRead = {
						...googleRead,
						mode: 'legacy_single_account',
						source_count: 1,
						successful_source_count: 1,
						failed_source_count: 0,
						truncated: response.truncated,
						partial: response.truncated,
						coverage: resolveCalendarReadCoverage(1, 1, response.truncated)
					};
					googleError = describeCalendarCoverage(googleRead);
				}
			} catch (error) {
				// The Google read produced nothing at all, so the model must not treat
				// an empty event list as evidence that the time is free.
				googleRead = { ...googleRead, coverage: 'unavailable' };
				const detail =
					error instanceof Error ? error.message : 'Failed to load Google events';
				googleError = `No calendar data was read (${detail}). Do not assert availability or that time is free from this result.`;
			}
		}

		let ontoEvents: any[] = [];
		if (scope === 'project' && projectId) {
			ontoEvents = await this.eventSyncService.listProjectEvents(
				projectId,
				{
					timeMin,
					timeMax,
					includeDeleted: false,
					limit: fetchLimit
				},
				this.userId
			);
		} else {
			const actorId = await this.getActorId();
			let query = this.supabase
				.from('onto_events')
				.select(
					`*,
					onto_event_sync (
						id,
						project_calendar_id,
						calendar_source_id,
						user_id,
						provider,
						external_event_id,
						sync_status,
						sync_error,
						last_synced_at
					)`
				)
				.eq('created_by', actorId)
				.is('deleted_at', null)
				.order('start_at', { ascending: true })
				.limit(fetchLimit);

			if (projectId) {
				query = query.eq('project_id', projectId);
			}
			if (timeMin) {
				query = query.gte('start_at', timeMin);
			}
			if (timeMax) {
				query = query.lte('start_at', timeMax);
			}

			const { data, error } = await query;
			if (error) {
				throw new Error(error.message);
			}
			ontoEvents = (data ?? []).map((event) => ({
				...event,
				onto_event_sync: (event.onto_event_sync ?? []).filter(
					(syncRow: any) => syncRow.user_id === this.userId
				)
			}));
		}

		if (textQuery) {
			const normalizedQuery = textQuery.toLowerCase();
			ontoEvents = ontoEvents.filter((event) => {
				const props = (event.props as Record<string, unknown> | null) ?? {};
				const taskTitle =
					typeof props.task_title === 'string' ? props.task_title : undefined;
				const candidates = [event.title, event.description, event.location, taskTitle];
				return candidates.some((candidate) =>
					typeof candidate === 'string'
						? candidate.toLowerCase().includes(normalizedQuery)
						: false
				);
			});
		}

		const normalizeTitle = (value?: string | null) => (value ?? '').trim().toLowerCase();

		const taskTitleById = new Map<string, string>();
		const taskIds = Array.from(
			new Set(
				ontoEvents
					.filter((event) => event.owner_entity_type === 'task' && event.owner_entity_id)
					.map((event) => event.owner_entity_id as string)
			)
		);

		if (taskIds.length > 0) {
			const { data: tasks, error } = await this.supabase
				.from('onto_tasks')
				.select('id, title')
				.in('id', taskIds);

			if (error) {
				throw new Error(error.message);
			}

			for (const task of tasks ?? []) {
				if (task.id) {
					taskTitleById.set(task.id, task.title ?? '');
				}
			}
		}

		const googleEventKey = (event: SourceAwareCalendarEvent): string =>
			`${event.calendarSourceId ?? 'legacy'}\u0000${event.providerEventId ?? event.id}`;
		const googlePrimaryById = new Map<string, SourceAwareCalendarEvent>();
		const googleByQualifiedIdentity = new Map<string, SourceAwareCalendarEvent>();
		const googleByProviderEventId = new Map<string, Set<SourceAwareCalendarEvent>>();
		const googleByTitle = new Map<string, SourceAwareCalendarEvent[]>();
		for (const event of googleEvents) {
			if (!event.id) continue;
			googlePrimaryById.set(googleEventKey(event), event);
			const identities = [
				{
					calendarSourceId: event.calendarSourceId,
					providerEventId: event.providerEventId ?? event.id
				},
				...(event.contributingSourceEvents ?? [])
			];
			for (const identity of identities) {
				if (!identity.calendarSourceId || !identity.providerEventId) continue;
				googleByQualifiedIdentity.set(
					`${identity.calendarSourceId}\u0000${identity.providerEventId}`,
					event
				);
				const providerBucket =
					googleByProviderEventId.get(identity.providerEventId) ?? new Set();
				providerBucket.add(event);
				googleByProviderEventId.set(identity.providerEventId, providerBucket);
			}
			const summaryKey = normalizeTitle(event.summary);
			if (summaryKey) {
				const bucket = googleByTitle.get(summaryKey) ?? [];
				bucket.push(event);
				googleByTitle.set(summaryKey, bucket);
			}
		}

		const merged: Array<Record<string, any>> = [];

		for (const event of ontoEvents) {
			const syncRows = event.onto_event_sync || [];
			const syncRow = syncRows.find((candidate: any) => candidate.user_id === this.userId);
			const externalId = syncRow?.external_event_id ?? null;
			const calendarSourceId = syncRow?.calendar_source_id ?? null;
			let matchedGoogle: SourceAwareCalendarEvent | undefined;

			if (externalId) {
				matchedGoogle = calendarSourceId
					? googleByQualifiedIdentity.get(`${calendarSourceId}\u0000${externalId}`)
					: Array.from(googleByProviderEventId.get(externalId) ?? []).filter(
								(candidate) => googlePrimaryById.has(googleEventKey(candidate))
						  ).length === 1
						? Array.from(googleByProviderEventId.get(externalId) ?? []).find(
								(candidate) => googlePrimaryById.has(googleEventKey(candidate))
							)
						: undefined;
				if (matchedGoogle) {
					googlePrimaryById.delete(googleEventKey(matchedGoogle));
				}
			}

			if (!matchedGoogle && !externalId) {
				const titleKey = normalizeTitle(event.title);
				const taskTitleKey = normalizeTitle(
					taskTitleById.get(event.owner_entity_id as string) ?? ''
				);
				const canMatchByTitle =
					event.owner_entity_type === 'task' && titleKey && titleKey === taskTitleKey;

				if (canMatchByTitle) {
					const bucket = googleByTitle.get(titleKey);
					if (bucket && bucket.length > 0) {
						matchedGoogle = bucket.find((candidate) =>
							googlePrimaryById.has(googleEventKey(candidate))
						);
						if (matchedGoogle?.id) {
							googlePrimaryById.delete(googleEventKey(matchedGoogle));
						}
					}
				}
			}

			const props = (event.props as Record<string, unknown>) ?? {};
			const taskLink =
				typeof props.task_link === 'string'
					? props.task_link
					: event.owner_entity_type === 'task' &&
						  event.project_id &&
						  event.owner_entity_id
						? `/projects/${event.project_id}/tasks/${event.owner_entity_id}`
						: null;
			const matchedTopLevelSource =
				matchedGoogle &&
				(calendarSourceId === null || calendarSourceId === matchedGoogle.calendarSourceId);

			merged.push({
				source: 'ontology',
				is_synced: Boolean(externalId),
				external_event_id:
					externalId ?? matchedGoogle?.providerEventId ?? matchedGoogle?.id ?? null,
				calendar_source_id: calendarSourceId ?? matchedGoogle?.calendarSourceId ?? null,
				connection_id: matchedTopLevelSource ? (matchedGoogle?.connectionId ?? null) : null,
				provider_calendar_id: matchedTopLevelSource
					? (matchedGoogle?.providerCalendarId ?? null)
					: null,
				onto_event_id: event.id,
				title: event.title,
				start_at: event.start_at,
				end_at: event.end_at,
				owner_entity_type: event.owner_entity_type,
				owner_entity_id: event.owner_entity_id,
				task_link: taskLink,
				sync_status: event.sync_status,
				sync_error: event.sync_error,
				event
			});
		}

		for (const event of googlePrimaryById.values()) {
			const startAt = event.start?.dateTime || event.start?.date || null;
			const endAt = event.end?.dateTime || event.end?.date || null;
			merged.push({
				source: 'google',
				is_synced: false,
				external_event_id: event.providerEventId ?? event.id ?? null,
				calendar_source_id: event.calendarSourceId ?? null,
				connection_id: event.connectionId ?? null,
				provider_calendar_id: event.providerCalendarId ?? null,
				title: event.summary,
				start_at: startAt,
				end_at: endAt,
				event
			});
		}

		merged.sort((a, b) => {
			const aTime = new Date(a.start_at || 0).getTime();
			const bTime = new Date(b.start_at || 0).getTime();
			return aTime - bTime;
		});

		const totalAvailable = merged.length;
		const pagedEvents = merged.slice(offset, offset + limit);
		const hasMore = googleRead.truncated || offset + limit < totalAvailable;
		const warnings: string[] = [];
		if (googleError) {
			warnings.push(googleError);
		}
		if (defaultsApplied.timeMin || defaultsApplied.timeMax) {
			warnings.push(
				`Applied default event window (${DEFAULT_LIST_LOOKBACK_DAYS}d past, ${DEFAULT_LIST_LOOKAHEAD_DAYS}d future). Pass time_min/time_max for exact range control.`
			);
		}

		return {
			events: pagedEvents,
			google_event_count: googleEvents.length,
			ontology_event_count: ontoEvents.length,
			merged_event_count: totalAvailable,
			pagination: {
				offset,
				limit,
				returned: pagedEvents.length,
				total_available: totalAvailable,
				has_more: hasMore,
				next_offset: hasMore && offset + limit < MAX_LIST_FETCH ? offset + limit : null
			},
			queried_range: {
				time_min: timeMin,
				time_max: timeMax,
				timezone,
				query: textQuery ?? null,
				default_time_min_applied: defaultsApplied.timeMin,
				default_time_max_applied: defaultsApplied.timeMax
			},
			google_read: googleRead,
			warnings
		};
	}

	async getCalendarEventDetails(args: GetCalendarEventDetailsArgs) {
		// Models routinely pass the Google event id from list_calendar_events'
		// external_event_id as onto_event_id. A non-UUID value cannot reference an
		// ontology event, so route it to the Google lookup instead of failing the round.
		const rawOntoEventId = this.getStringArg(args.onto_event_id);
		let googleEventIdFromOntoArg: string | undefined;
		if (rawOntoEventId) {
			if (isValidUUID(rawOntoEventId)) {
				const event = await this.eventSyncService.getEvent(rawOntoEventId, this.userId);
				if (!event) {
					throw new Error('Event not found');
				}
				return { source: 'ontology', event };
			}
			googleEventIdFromOntoArg = rawOntoEventId;
		}

		const eventId =
			this.getStringArg(args.event_id, args.external_event_id) ?? googleEventIdFromOntoArg;
		if (!eventId) {
			throw new Error(
				'Provide onto_event_id (the UUID from list_calendar_events results) or event_id (the external_event_id value for Google events).'
			);
		}

		const route = await this.resolveSourceAwareEventRoute(
			this.getStringArg(args.calendar_source_id),
			'read',
			args
		);
		if (route.sourceAware) {
			const result = await this.googleCalendarWriteService.getEvent({
				userId: this.userId,
				providerEventId: eventId,
				selector: route.selector
			});
			return {
				source: 'google',
				calendar_source_id: result.calendarSourceId,
				connection_id: result.connectionId,
				provider_calendar_id: result.providerCalendarId,
				external_event_id: result.providerEventId,
				event: result.event
			};
		}

		const calendarId = await this.resolveCalendarIdForScope({
			calendarScope: this.getStringArg(args.calendar_scope, args.calendarScope) as
				| CalendarScope
				| undefined,
			calendarId: this.getStringArg(args.calendar_id, args.calendarId),
			projectId: this.getStringArg(args.project_id, args.projectId),
			access: 'read'
		});

		const event = await this.calendarService.getCalendarEvent(this.userId, {
			event_id: eventId,
			calendar_id: calendarId
		});

		return { source: 'google', event };
	}

	async createCalendarEvent(args: CreateCalendarEventArgs) {
		if (!args.title || !args.start_at) {
			throw new Error('title and start_at are required');
		}

		const resolvedTimezone = await this.resolveInputTimezone(args.timezone);
		const allDay = args.all_day ?? isCalendarDateOnly(args.start_at);
		const normalizedStart = this.parseCalendarDateTime(
			args.start_at,
			resolvedTimezone,
			'start_at',
			'start',
			allDay
		);
		let normalizedEnd =
			typeof args.end_at === 'string' && args.end_at.trim().length > 0
				? this.parseCalendarDateTime(args.end_at, resolvedTimezone, 'end_at', 'end', allDay)
				: null;
		if (allDay && (!normalizedEnd || normalizedEnd.iso === normalizedStart.iso)) {
			const nextDay = new Date(`${normalizedStart.iso}T00:00:00Z`);
			nextDay.setUTCDate(nextDay.getUTCDate() + 1);
			normalizedEnd = { ...normalizedStart, iso: nextDay.toISOString().slice(0, 10) };
		}

		if (normalizedEnd) {
			const startMs = Date.parse(normalizedStart.iso);
			const endMs = Date.parse(normalizedEnd.iso);
			if (endMs <= startMs) {
				throw new Error('end_at must be after start_at');
			}
		}

		const actorId = await this.getActorId();
		let projectId = this.getUuidArg('project_id', args.project_id) ?? null;
		let taskMetadata: {
			taskId: string;
			taskTitle: string;
			projectId: string;
			taskLink: string;
		} | null = null;

		const taskId = this.getUuidArg('task_id', args.task_id);
		if (taskId) {
			taskMetadata = await this.resolveTaskMetadata(taskId, projectId ?? undefined);
			projectId = taskMetadata.projectId;
		}

		const scope = args.calendar_scope ?? (projectId ? 'project' : 'user');
		if (scope === 'project' && !projectId) {
			throw new Error('project_id is required when calendar_scope is project');
		}
		const requestedCalendarId = this.normalizeCalendarId(args.calendar_id);
		const requestedCalendarSourceId = this.getUuidArg(
			'calendar_source_id',
			args.calendar_source_id
		);
		if (scope === 'calendar_id' && !requestedCalendarId) {
			throw new Error('calendar_id must be a valid Google Calendar ID');
		}

		let ownerType: 'task' | 'project' | 'actor' | 'standalone' = 'actor';
		let ownerId: string | null = actorId;

		if (taskMetadata) {
			ownerType = 'task';
			ownerId = taskMetadata.taskId;
		} else if (projectId) {
			ownerType = 'project';
			ownerId = projectId;
		}

		if (projectId) {
			await this.assertProjectAccess(projectId, 'write');
		}

		const props = taskMetadata
			? {
					...this.enrichTaskProps({}, taskMetadata),
					task_event_kind: normalizedEnd ? 'range' : 'start'
				}
			: undefined;

		const inferredTimezoneUsed =
			!normalizedStart.hadExplicitTimezone || Boolean(normalizedEnd?.assumedTimezone);
		const timezoneForEvent =
			typeof args.timezone === 'string' && args.timezone.trim().length > 0
				? resolvedTimezone
				: inferredTimezoneUsed
					? resolvedTimezone
					: undefined;

		const resolvedOwnerType = ownerType as 'task' | 'project' | 'actor' | 'standalone';
		const result = await this.eventSyncService.createEvent(this.userId, {
			orgId: null,
			projectId,
			owner: {
				type: resolvedOwnerType,
				id: resolvedOwnerType === 'standalone' ? null : ownerId
			},
			typeKey: ownerType === 'task' ? 'event.task_work' : 'event.general',
			title: args.title,
			description: args.description ?? null,
			location: args.location ?? null,
			startAt: normalizedStart.iso,
			endAt: normalizedEnd?.iso ?? null,
			allDay,
			timezone: timezoneForEvent,
			createdBy: actorId,
			props,
			calendarScope: scope,
			calendarId: requestedCalendarId,
			calendarSourceId: requestedCalendarSourceId,
			syncToCalendar: args.sync_to_calendar,
			activityLog: this.buildEventActivityLog(actorId)
		});

		if (taskMetadata && projectId) {
			// D14: The Supabase client does not throw — a failed edge read/insert (RLS/FK)
			// would otherwise be silently dropped while the tool reports full success even
			// though the task↔event link never exists. Check errors and surface the outcome.
			const link = await this.ensureTaskEventEdge({
				projectId,
				taskId: taskMetadata.taskId,
				eventId: result.event.id
			});
			if (!link.created) {
				return { ...result, task_link_created: false, task_link_error: link.error };
			}
			return { ...result, task_link_created: true };
		}

		return result;
	}

	/**
	 * Ensure a `task -> has_event -> event` edge exists, surfacing read/insert failures.
	 *
	 * Supabase clients never throw, so a failed select or insert must be inspected
	 * explicitly. On a read failure we do NOT attempt the insert (we cannot tell whether
	 * an edge already exists, and inserting anyway could create a duplicate).
	 */
	private async ensureTaskEventEdge(params: {
		projectId: string;
		taskId: string;
		eventId: string;
	}): Promise<{ created: boolean; error?: string }> {
		const { projectId, taskId, eventId } = params;

		const { data: existingEdge, error: selectError } = await this.supabase
			.from('onto_edges')
			.select('id')
			.eq('src_id', taskId)
			.eq('src_kind', 'task')
			.eq('dst_id', eventId)
			.eq('dst_kind', 'event')
			.eq('rel', 'has_event')
			.maybeSingle();

		if (selectError) {
			logger.warn('Failed to check for existing task↔event edge; skipping insert', {
				taskId,
				eventId,
				projectId,
				error: selectError.message
			});
			return {
				created: false,
				error: `Could not verify task↔event link (read failed: ${selectError.message}); link was not created to avoid duplicates.`
			};
		}

		if (existingEdge) {
			return { created: true };
		}

		const { error: insertError } = await this.supabase.from('onto_edges').insert({
			project_id: projectId,
			src_id: taskId,
			src_kind: 'task',
			dst_id: eventId,
			dst_kind: 'event',
			rel: 'has_event'
		});

		if (insertError) {
			logger.warn('Failed to insert task↔event edge; event exists but link is missing', {
				taskId,
				eventId,
				projectId,
				error: insertError.message
			});
			return {
				created: false,
				error: `Task↔event link could not be created (${insertError.message}); the event was created but is not linked to the task.`
			};
		}

		return { created: true };
	}

	async updateCalendarEvent(args: UpdateCalendarEventArgs) {
		if (args.onto_event_id) {
			const ontoEventId = this.requireOntoEventUuid(args.onto_event_id, 'update');
			if (!ontoEventId) {
				throw new Error('onto_event_id is required for ontology event update');
			}
			const existing = await this.eventSyncService.getEvent(ontoEventId, this.userId);
			if (!existing) {
				throw new Error('Event not found');
			}

			const resolvedTimezone = await this.resolveInputTimezone(
				args.timezone ?? existing.timezone
			);
			const allDay = args.all_day ?? existing.all_day;
			const normalizedStart =
				typeof args.start_at === 'string'
					? this.parseCalendarDateTime(
							args.start_at,
							resolvedTimezone,
							'start_at',
							'start',
							allDay
						)
					: undefined;
			const normalizedEnd =
				typeof args.end_at === 'string'
					? this.parseCalendarDateTime(
							args.end_at,
							resolvedTimezone,
							'end_at',
							'end',
							allDay
						)
					: args.end_at === null
						? null
						: undefined;
			if (allDay !== existing.all_day && (!normalizedStart || !normalizedEnd)) {
				throw new Error('Changing all_day requires both start_at and end_at');
			}

			// "Move my 2-3pm to 4pm" sends only start_at: keep the event's length
			// rather than stretching it to the old end or saving an end before the start.
			const movedEnd =
				!allDay && normalizedStart && normalizedEnd === undefined
					? endForStartOnlyMove(existing.start_at, existing.end_at, normalizedStart.iso)
					: null;

			const startForValidation =
				normalizedStart?.iso ??
				(allDay ? googleAllDayDates(existing)?.start : null) ??
				existing.start_at;
			if (normalizedEnd && typeof normalizedEnd === 'object') {
				const startMs = Date.parse(startForValidation);
				const endMs = Date.parse(normalizedEnd.iso);
				if (endMs <= startMs) {
					throw new Error('end_at must be after start_at');
				}
			}

			const inferredTimezoneUsed =
				(normalizedStart && !normalizedStart.hadExplicitTimezone) ||
				(normalizedEnd && !normalizedEnd.hadExplicitTimezone);
			const timezoneForUpdate =
				args.timezone !== undefined || inferredTimezoneUsed ? resolvedTimezone : undefined;

			let nextProps: Record<string, unknown> | undefined;
			let linkResult: { created: boolean; error?: string } | undefined;
			if (existing.owner_entity_type === 'task' && existing.owner_entity_id) {
				const existingProps = (existing.props as Record<string, unknown>) ?? {};
				const taskMetadata = await this.resolveTaskMetadata(
					existing.owner_entity_id,
					existing.project_id ?? undefined
				);
				nextProps = this.enrichTaskProps(existingProps, taskMetadata);

				if (!('task_event_kind' in existingProps)) {
					const inferredKind =
						args.end_at !== undefined ? (args.end_at ? 'range' : 'start') : 'range';
					nextProps = {
						...nextProps,
						task_event_kind: inferredKind
					};
				}

				// D14: check read/insert errors instead of silently dropping a failed link.
				linkResult = await this.ensureTaskEventEdge({
					projectId: taskMetadata.projectId,
					taskId: taskMetadata.taskId,
					eventId: existing.id
				});
			}

			const actorId = await this.getActorId();
			const updated = await this.eventSyncService.updateEvent(this.userId, {
				eventId: ontoEventId,
				title: args.title,
				description: Object.prototype.hasOwnProperty.call(args, 'description')
					? (args.description ?? null)
					: undefined,
				location: Object.prototype.hasOwnProperty.call(args, 'location')
					? (args.location ?? null)
					: undefined,
				startAt: normalizedStart?.iso,
				allDay,
				endAt:
					normalizedEnd && typeof normalizedEnd === 'object'
						? normalizedEnd.iso
						: (normalizedEnd ?? movedEnd ?? undefined),
				timezone: timezoneForUpdate,
				props: nextProps as any,
				syncToCalendar: args.sync_to_calendar,
				activityLog: this.buildEventActivityLog(actorId)
			});
			if (linkResult && !linkResult.created) {
				return {
					source: 'ontology',
					event: updated,
					task_link_created: false,
					task_link_error: linkResult.error
				};
			}
			return { source: 'ontology', event: updated };
		}

		const googleEventId = this.getStringArg(args.event_id, args.external_event_id);
		if (args.all_day !== undefined) {
			throw new Error('all_day updates require onto_event_id for a BuildOS event');
		}
		if (!googleEventId) {
			throw new Error('event_id is required for Google event update');
		}

		const shouldResolveTimezone =
			args.timezone !== undefined ||
			typeof args.start_at === 'string' ||
			typeof args.end_at === 'string';
		const resolvedTimezone = shouldResolveTimezone
			? await this.resolveInputTimezone(args.timezone)
			: undefined;
		const normalizedStart =
			typeof args.start_at === 'string'
				? this.parseCalendarDateTime(
						args.start_at,
						resolvedTimezone ?? (await this.getUserTimezone()),
						'start_at',
						'start'
					)
				: undefined;
		const normalizedEnd =
			typeof args.end_at === 'string'
				? this.parseCalendarDateTime(
						args.end_at,
						resolvedTimezone ?? (await this.getUserTimezone()),
						'end_at',
						'end'
					)
				: undefined;

		if (normalizedStart && normalizedEnd) {
			const startMs = Date.parse(normalizedStart.iso);
			const endMs = Date.parse(normalizedEnd.iso);
			if (endMs <= startMs) {
				throw new Error('end_at must be after start_at');
			}
		}

		const inferredTimezoneUsed =
			(normalizedStart && !normalizedStart.hadExplicitTimezone) ||
			(normalizedEnd && !normalizedEnd.hadExplicitTimezone);
		const timezoneForUpdate =
			resolvedTimezone && (args.timezone !== undefined || inferredTimezoneUsed)
				? resolvedTimezone
				: undefined;

		const descriptionForGoogleUpdate = Object.prototype.hasOwnProperty.call(args, 'description')
			? (args.description ?? undefined)
			: undefined;
		const locationForGoogleUpdate = Object.prototype.hasOwnProperty.call(args, 'location')
			? (args.location ?? undefined)
			: undefined;
		const route = await this.resolveSourceAwareEventRoute(
			this.getStringArg(args.calendar_source_id),
			'write',
			args
		);
		if (route.sourceAware) {
			const updated = await this.googleCalendarWriteService.updateEvent({
				userId: this.userId,
				providerEventId: googleEventId,
				selector: route.selector,
				requestBody: {
					...(args.title !== undefined ? { summary: args.title } : {}),
					...(Object.prototype.hasOwnProperty.call(args, 'description')
						? { description: args.description ?? '' }
						: {}),
					...(Object.prototype.hasOwnProperty.call(args, 'location')
						? { location: args.location ?? '' }
						: {}),
					...(normalizedStart
						? {
								start: {
									dateTime: normalizedStart.iso,
									timeZone: timezoneForUpdate
								}
							}
						: {}),
					...(normalizedEnd
						? {
								end: {
									dateTime: normalizedEnd.iso,
									timeZone: timezoneForUpdate
								}
							}
						: {})
				},
				sendUpdates: 'none'
			});
			return {
				source: 'google',
				calendar_source_id: updated.calendarSourceId,
				connection_id: updated.connectionId,
				provider_calendar_id: updated.providerCalendarId,
				external_event_id: updated.providerEventId,
				event: updated.event
			};
		}
		const calendarId = await this.resolveCalendarIdForScope({
			calendarScope: this.getStringArg(args.calendar_scope, args.calendarScope) as
				| CalendarScope
				| undefined,
			calendarId: this.getStringArg(args.calendar_id, args.calendarId),
			projectId: this.getStringArg(args.project_id, args.projectId),
			access: 'write'
		});
		const updated = await this.calendarService.updateCalendarEvent(this.userId, {
			event_id: googleEventId,
			calendar_id: calendarId,
			start_time: normalizedStart?.iso,
			end_time: normalizedEnd?.iso,
			summary: args.title,
			description: descriptionForGoogleUpdate,
			location: locationForGoogleUpdate,
			timeZone: timezoneForUpdate
		});

		return { source: 'google', result: updated };
	}

	async deleteCalendarEvent(args: DeleteCalendarEventArgs) {
		if (args.onto_event_id) {
			const ontoEventId = this.requireOntoEventUuid(args.onto_event_id, 'delete');
			if (!ontoEventId) {
				throw new Error('onto_event_id is required for ontology event delete');
			}
			const actorId = await this.getActorId();
			const deleted = await this.eventSyncService.deleteEvent(this.userId, {
				eventId: ontoEventId,
				syncToCalendar: args.sync_to_calendar,
				activityLog: this.buildEventActivityLog(actorId)
			});
			return { source: 'ontology', event: deleted };
		}

		const googleEventId = this.getStringArg(args.event_id, args.external_event_id);
		if (!googleEventId) {
			throw new Error('event_id is required for Google event delete');
		}

		const route = await this.resolveSourceAwareEventRoute(
			this.getStringArg(args.calendar_source_id),
			'write',
			args
		);
		if (route.sourceAware) {
			const result = await this.googleCalendarWriteService.deleteEvent({
				userId: this.userId,
				providerEventId: googleEventId,
				selector: route.selector,
				sendUpdates: 'none'
			});
			return {
				source: 'google',
				calendar_source_id: result.calendarSourceId,
				connection_id: result.connectionId,
				provider_calendar_id: result.providerCalendarId,
				external_event_id: result.providerEventId,
				deleted: result.deleted,
				already_missing: result.alreadyMissing
			};
		}

		const calendarId = await this.resolveCalendarIdForScope({
			calendarScope: this.getStringArg(args.calendar_scope, args.calendarScope) as
				| CalendarScope
				| undefined,
			calendarId: this.getStringArg(args.calendar_id, args.calendarId),
			projectId: this.getStringArg(args.project_id, args.projectId),
			access: 'write'
		});
		const result = await this.calendarService.deleteCalendarEvent(this.userId, {
			event_id: googleEventId,
			calendar_id: calendarId,
			send_notifications: false
		});

		return { source: 'google', result };
	}

	async getProjectCalendar(args: ProjectCalendarArgs) {
		const projectId = this.getUuidArg('project_id', args.project_id);
		if (!projectId) {
			throw new Error('project_id is required');
		}
		await this.assertProjectAccess(projectId, 'read');
		const response = await this.projectCalendarService.getProjectCalendar(
			projectId,
			this.userId
		);
		const payload = await response.json().catch(() => null);
		if (!payload?.success) {
			throw new Error(payload?.error || 'Failed to fetch project calendar');
		}
		return payload.data ?? null;
	}

	async setProjectCalendar(args: ProjectCalendarArgs) {
		const projectId = this.getUuidArg('project_id', args.project_id);
		if (!projectId) {
			throw new Error('project_id is required');
		}
		await this.assertProjectAccess(projectId, 'write');
		const requestedCalendarId =
			typeof args.calendar_id === 'string'
				? (this.normalizeCalendarId(args.calendar_id) ?? undefined)
				: undefined;
		if (args.calendar_id && !requestedCalendarId) {
			throw new Error('calendar_id must be a valid Google Calendar ID');
		}
		const actorId = await this.getActorId();
		const activityLog = this.buildEventActivityLog(actorId);

		const { data: existing } = await this.supabase
			.from('project_calendars')
			.select('*')
			.eq('project_id', projectId)
			.eq('user_id', this.userId)
			.maybeSingle();

		if (!existing || args.action === 'create') {
			const status = await this.googleOAuthService.safeGetCalendarStatus(this.userId);
			if (!status.isConnected) {
				throw new Error('Google Calendar is not connected');
			}

			const response = await this.projectCalendarService.createProjectCalendar({
				projectId,
				userId: this.userId,
				name: args.name,
				description: args.description,
				colorId: args.color_id as any,
				calendarId: requestedCalendarId
			});

			const payload = await response.json().catch(() => null);
			if (!payload?.success) {
				throw new Error(payload?.error || 'Failed to create project calendar');
			}
			await logUpdateAsync(
				this.supabase as any,
				projectId,
				'project',
				projectId,
				{ project_calendar: null },
				{ project_calendar: payload.data ?? null },
				this.userId,
				activityLog.changeSource,
				activityLog.chatSessionId,
				activityLog.actorContext
			);
			return payload.data ?? null;
		}

		const response = await this.projectCalendarService.updateProjectCalendar(
			projectId,
			this.userId,
			{
				name: args.name,
				description: args.description,
				colorId: args.color_id as any,
				syncEnabled: args.sync_enabled
			}
		);

		const payload = await response.json().catch(() => null);
		if (!payload?.success) {
			throw new Error(payload?.error || 'Failed to update project calendar');
		}

		await logUpdateAsync(
			this.supabase as any,
			projectId,
			'project',
			projectId,
			{ project_calendar: existing },
			{ project_calendar: payload.data ?? null },
			this.userId,
			activityLog.changeSource,
			activityLog.chatSessionId,
			activityLog.actorContext
		);

		return payload.data ?? null;
	}
}
