// packages/shared-agent-ops/src/calendar/google-calendar-read.service.ts
import { calendar as googleCalendar, type calendar_v3 } from '@googleapis/calendar';
import type { OAuth2Client } from 'google-auth-library';
import type { TypedSupabaseClient } from '@buildos/supabase-client';
import type { GoogleCalendarSourceEventIdentity } from '@buildos/shared-types';
import { toZonedTime } from 'date-fns-tz';
import type { GoogleCalendarAuthPort } from './google-calendar-source.service';
import { GoogleCalendarTargetService, type CalendarTarget } from './google-calendar-target.service';

const DEFAULT_INTERACTIVE_BUDGET_MS = 4000;
const DEFAULT_BACKGROUND_BUDGET_MS = 20_000;
const MAX_CONCURRENCY = 3;
const MAX_EVENTS_PER_SOURCE = 500;
const MAX_FREE_BUSY_ITEMS = 50;

type CalendarApi = Pick<calendar_v3.Calendar, 'events' | 'freebusy'>;

/**
 * Why one calendar source failed to read. `status` stays `'error' | 'timeout'`
 * for existing callers; `reasonCode` is the actionable detail they were missing.
 */
export type GoogleCalendarSourceReadFailureReason =
	| 'reconnect_required'
	/** This server has no Calendar credentials configured. Not a Google outage. */
	| 'credentials_not_configured'
	| 'agent_access_required'
	/** Credentials exist but this server's key cannot decrypt them (key drift). */
	| 'credentials_unreadable'
	/** The source exists but is not enabled for reading (or is freeBusy-only). */
	| 'source_not_readable'
	| 'timeout'
	| 'rate_limited'
	| 'forbidden'
	| 'not_found'
	| 'network'
	| 'provider_error';

export type GoogleCalendarReadWarning = {
	code: 'CALENDAR_SOURCE_READ_FAILED' | 'CALENDAR_PARTIAL_RESULT';
	message: string;
	calendarSourceId: string;
	connectionId: string;
	reasonCode?: GoogleCalendarSourceReadFailureReason;
};

export type GoogleCalendarSourceReadStatus = {
	calendarSourceId: string;
	connectionId: string;
	providerCalendarId: string;
	status: 'success' | 'error' | 'timeout';
	itemCount: number;
	/** Present only when `status` is not `'success'`. */
	reasonCode?: GoogleCalendarSourceReadFailureReason;
	/** Provider HTTP status when the failure carried one. */
	httpStatus?: number;
};

export type AggregatedGoogleCalendarEvent = calendar_v3.Schema$Event & {
	calendarSourceId: string;
	contributingCalendarSourceIds: string[];
	contributingSourceEvents: GoogleCalendarSourceEventIdentity[];
	connectionId: string;
	connectionLabel: string;
	calendarSummary: string;
	providerCalendarId: string;
	providerEventId: string;
};

export type AggregatedGoogleCalendarEventsResponse = {
	/** More provider pages or merged events exist beyond this bounded read. */
	truncated?: boolean;
	event_count: number;
	time_range: {
		start: string;
		end: string;
		timeZone?: string;
	};
	events: AggregatedGoogleCalendarEvent[];
	partial: boolean;
	warnings: GoogleCalendarReadWarning[];
	sourceStatuses: GoogleCalendarSourceReadStatus[];
};

export type GoogleCalendarBusyInterval = {
	start: string;
	end: string;
	calendarSourceIds: string[];
};

export type AggregatedGoogleCalendarFreeBusyResponse = {
	timeMin: string;
	timeMax: string;
	busy: GoogleCalendarBusyInterval[];
	partial: boolean;
	warnings: GoogleCalendarReadWarning[];
	sourceStatuses: GoogleCalendarSourceReadStatus[];
};

export type GoogleCalendarReadServiceOptions = {
	connectionService: GoogleCalendarAuthPort;
	targetService?: Pick<
		GoogleCalendarTargetService,
		| 'listEnabledReadTargets'
		| 'listAvailabilityTargets'
		| 'listAnalysisTargets'
		| 'resolveExplicitSource'
		| 'resolveLegacyCalendarId'
		| 'reconcileDefaultWriteSourceId'
	>;
	createCalendarApi?: (auth: unknown) => CalendarApi;
	now?: () => Date;
	clock?: () => number;
};

class CalendarReadBudgetExpiredError extends Error {
	constructor() {
		super('calendar_read_budget_expired');
		this.name = 'CalendarReadBudgetExpiredError';
	}
}

const CALENDAR_READ_LOG_PREFIX = '[GoogleCalendarRead] Calendar source read failed';
const MAX_LOGGED_MESSAGE_LENGTH = 200;

const NETWORK_ERROR_CODES = new Set([
	'ECONNRESET',
	'ECONNREFUSED',
	'ECONNABORTED',
	'ENOTFOUND',
	'ETIMEDOUT',
	'EAI_AGAIN',
	'EPIPE',
	'EHOSTUNREACH',
	'ENETUNREACH',
	'ERR_NETWORK',
	'UND_ERR_CONNECT_TIMEOUT',
	'UND_ERR_SOCKET',
	'UND_ERR_HEADERS_TIMEOUT'
]);

type CalendarReadFailure = {
	status: 'error' | 'timeout';
	reasonCode: GoogleCalendarSourceReadFailureReason;
	httpStatus?: number;
	errorName: string;
	message: string;
};

/** A source that was asked for but can never be read, reported per source. */
type UnreadableCalendarSource = {
	calendarSourceId: string;
	providerCalendarId: string;
	sourceSummary: string;
	failure: CalendarReadFailure;
};

type ResolvedReadTargets = {
	targets: CalendarTarget[];
	unreadable: UnreadableCalendarSource[];
};

function isCalendarTarget(target: CalendarTarget | null): target is CalendarTarget {
	return target !== null;
}

/** Google's connection errors cross bundle boundaries, so match by shape, not identity. */
function googleCalendarConnectionErrorCode(error: unknown): string | undefined {
	if (!error || typeof error !== 'object') return undefined;
	const candidate = error as { name?: unknown; code?: unknown };
	if (candidate.name !== 'GoogleCalendarConnectionError') return undefined;
	return typeof candidate.code === 'string' ? candidate.code : undefined;
}

/** Same reasoning for target errors: match by shape, not identity. */
function googleCalendarTargetErrorCode(error: unknown): string | undefined {
	if (!error || typeof error !== 'object') return undefined;
	const candidate = error as { name?: unknown; code?: unknown };
	if (candidate.name !== 'GoogleCalendarTargetError') return undefined;
	return typeof candidate.code === 'string' ? candidate.code : undefined;
}

function errorCodeString(error: unknown): string | undefined {
	if (!error || typeof error !== 'object') return undefined;
	const code = (error as { code?: unknown }).code;
	return typeof code === 'string' ? code : undefined;
}

function httpStatusFromError(error: unknown): number | undefined {
	if (!error || typeof error !== 'object') return undefined;
	const candidate = error as {
		code?: unknown;
		status?: unknown;
		response?: { status?: unknown };
	};
	for (const value of [candidate.response?.status, candidate.status, candidate.code]) {
		if (typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599) {
			return value;
		}
		if (typeof value === 'string' && /^[1-5]\d{2}$/.test(value)) return Number(value);
	}
	return undefined;
}

function isNetworkError(error: unknown): boolean {
	const code = errorCodeString(error);
	if (code && NETWORK_ERROR_CODES.has(code)) return true;
	const message = error instanceof Error ? error.message.toLowerCase() : '';
	const name = error instanceof Error ? error.name : '';
	return (
		name === 'FetchError' ||
		message.includes('fetch failed') ||
		message.includes('socket hang up') ||
		message.includes('network error')
	);
}

/**
 * Collapsing every non-budget failure to `'error'` is why a two-calendar outage
 * was undiagnosable. Keep the legacy `status`, but carry the reason with it.
 */
function classifyCalendarReadError(error: unknown): CalendarReadFailure {
	const errorName = error instanceof Error ? error.name : typeof error;
	const rawMessage = error instanceof Error ? error.message : String(error);
	const message = rawMessage.slice(0, MAX_LOGGED_MESSAGE_LENGTH);

	if (error instanceof CalendarReadBudgetExpiredError) {
		return { status: 'timeout', reasonCode: 'timeout', errorName, message };
	}

	const connectionCode = googleCalendarConnectionErrorCode(error);
	if (connectionCode === 'reconnect_required' || connectionCode === 'refresh_token_required') {
		return { status: 'error', reasonCode: 'reconnect_required', errorName, message };
	}
	if (connectionCode === 'agent_access_required') {
		return { status: 'error', reasonCode: 'agent_access_required', errorName, message };
	}
	// Server configuration, not a provider fault. Collapsing these into
	// `provider_error` is what made the assistant blame "a transient OAuth/sync
	// issue on Google's side" for an unset Railway variable.
	if (connectionCode === 'not_configured') {
		return { status: 'error', reasonCode: 'credentials_not_configured', errorName, message };
	}
	if (connectionCode === 'database_error') {
		return { status: 'error', reasonCode: 'credentials_unreadable', errorName, message };
	}
	if (googleCalendarTargetErrorCode(error) === 'CALENDAR_SOURCE_NOT_CAPABLE') {
		return { status: 'error', reasonCode: 'source_not_readable', errorName, message };
	}

	const httpStatus = httpStatusFromError(error);
	if (httpStatus === 401) {
		return {
			status: 'error',
			reasonCode: 'reconnect_required',
			httpStatus,
			errorName,
			message
		};
	}
	if (httpStatus === 429) {
		return { status: 'error', reasonCode: 'rate_limited', httpStatus, errorName, message };
	}
	if (httpStatus === 403) {
		return { status: 'error', reasonCode: 'forbidden', httpStatus, errorName, message };
	}
	if (httpStatus === 404) {
		return { status: 'error', reasonCode: 'not_found', httpStatus, errorName, message };
	}
	if (httpStatus === undefined && isNetworkError(error)) {
		return { status: 'error', reasonCode: 'network', errorName, message };
	}

	return { status: 'error', reasonCode: 'provider_error', httpStatus, errorName, message };
}

function logCalendarSourceReadFailure(params: {
	operation: 'listEvents' | 'getFreeBusy';
	target: Pick<CalendarTarget, 'calendarSourceId' | 'connectionId' | 'providerCalendarId'>;
	failure: CalendarReadFailure;
}): void {
	// Identifiers only: no OAuth material, no event bodies, nothing beyond what the
	// per-source status already carries back to the caller.
	console.warn(CALENDAR_READ_LOG_PREFIX, {
		operation: params.operation,
		calendarSourceId: params.target.calendarSourceId,
		connectionId: params.target.connectionId,
		providerCalendarId: params.target.providerCalendarId,
		status: params.failure.status,
		reasonCode: params.failure.reasonCode,
		httpStatus: params.failure.httpStatus ?? null,
		errorName: params.failure.errorName,
		errorMessage: params.failure.message
	});
}

function describeSourceFailure(
	sourceSummary: string,
	failure: CalendarReadFailure | null,
	kind: 'events' | 'availability'
): string {
	const subject = kind === 'availability' ? `availability for ${sourceSummary}` : sourceSummary;
	const reasonCode = failure?.reasonCode ?? 'provider_error';
	if (reasonCode === 'reconnect_required') {
		return `Could not read ${subject}: this calendar needs to be reconnected (its Google access expired or was revoked) before BuildOS can read it (reason: reconnect_required)`;
	}
	if (reasonCode === 'agent_access_required') {
		return `Could not read ${subject}: the user has not approved BuildOS agents for this Google Calendar yet (or the approval lapsed). They can turn on Agent access for it in Profile → Calendar; their calendar connection itself is fine (reason: agent_access_required)`;
	}
	if (reasonCode === 'credentials_not_configured') {
		return `Could not read ${subject}: this server's Google Calendar credentials are not configured, so Google Calendar was never contacted (reason: credentials_not_configured)`;
	}
	if (reasonCode === 'credentials_unreadable') {
		return `Could not read ${subject}: the stored Google Calendar credentials could not be decrypted on this server (reason: credentials_unreadable)`;
	}
	if (reasonCode === 'source_not_readable') {
		return `Could not read ${subject}: this calendar source is not enabled for reading (reason: source_not_readable)`;
	}
	if (reasonCode === 'timeout') {
		return `Calendar read budget expired for ${subject} (reason: timeout)`;
	}
	return `Could not read ${subject} (reason: ${reasonCode})`;
}

function failureDetail(
	failure: CalendarReadFailure | null
): Pick<GoogleCalendarSourceReadStatus, 'reasonCode' | 'httpStatus'> {
	if (!failure) return {};
	return { reasonCode: failure.reasonCode, httpStatus: failure.httpStatus };
}

function chunk<T>(values: T[], size: number): T[][] {
	const chunks: T[][] = [];
	for (let index = 0; index < values.length; index += size) {
		chunks.push(values.slice(index, index + size));
	}
	return chunks;
}

function interleaveTargetsByConnection(targets: CalendarTarget[]): CalendarTarget[] {
	const groups = new Map<string, CalendarTarget[]>();
	for (const target of targets) {
		groups.set(target.connectionId, [...(groups.get(target.connectionId) ?? []), target]);
	}
	const queues = Array.from(groups.values());
	const interleaved: CalendarTarget[] = [];
	for (let index = 0; ; index += 1) {
		let appended = false;
		for (const queue of queues) {
			const target = queue[index];
			if (!target) continue;
			interleaved.push(target);
			appended = true;
		}
		if (!appended) return interleaved;
	}
}

function eventStart(event: calendar_v3.Schema$Event): string {
	return event.start?.dateTime ?? event.start?.date ?? event.created ?? '';
}

function eventOccurrenceKey(event: calendar_v3.Schema$Event): string {
	return (
		event.originalStartTime?.dateTime ??
		event.originalStartTime?.date ??
		event.start?.dateTime ??
		event.start?.date ??
		''
	);
}

/**
 * Event fields `listEvents` itself reads, whatever the caller asks for: the
 * identity, the recurring-occurrence dedupe key (`eventOccurrenceKey`) and the
 * sort key (`eventStart`).
 */
const LIST_EVENTS_OWN_EVENT_FIELDS = ['id', 'iCalUID', 'originalStartTime', 'start', 'created'];

/**
 * Google partial-response mask for `events.list`. `nextPageToken` stays in the
 * mask or a masked read silently stops after its first page.
 */
export function buildEventListFieldMask(eventFields?: readonly string[]): string | undefined {
	if (!eventFields || eventFields.length === 0) return undefined;
	const fields = Array.from(new Set([...LIST_EVENTS_OWN_EVENT_FIELDS, ...eventFields]));
	return `nextPageToken,items(${fields.join(',')})`;
}

function targetRank(target: CalendarTarget, defaultSourceId: string | null): string {
	return [
		target.calendarSourceId === defaultSourceId ? '0' : '1',
		target.connectionConnectedAt,
		target.sourceCreatedAt,
		target.calendarSourceId
	].join('|');
}

function safeBudget(value: number | undefined, fallback: number): number {
	if (!Number.isFinite(value) || value == null) return fallback;
	return Math.max(50, Math.min(value, DEFAULT_BACKGROUND_BUDGET_MS));
}

export class GoogleCalendarReadService {
	private readonly connectionService: GoogleCalendarAuthPort;
	private readonly targetService: Pick<
		GoogleCalendarTargetService,
		| 'listEnabledReadTargets'
		| 'listAvailabilityTargets'
		| 'listAnalysisTargets'
		| 'resolveExplicitSource'
		| 'resolveLegacyCalendarId'
		| 'reconcileDefaultWriteSourceId'
	>;
	private readonly createCalendarApi: (auth: unknown) => CalendarApi;
	private readonly now: () => Date;
	private readonly clock: () => number;

	constructor(admin: TypedSupabaseClient, options: GoogleCalendarReadServiceOptions) {
		this.connectionService = options.connectionService;
		this.targetService = options.targetService ?? new GoogleCalendarTargetService(admin);
		this.createCalendarApi =
			options.createCalendarApi ??
			((auth) => googleCalendar({ version: 'v3', auth: auth as OAuth2Client }));
		this.now = options.now ?? (() => new Date());
		this.clock = options.clock ?? (() => Date.now());
	}

	/**
	 * One requested source that is not enabled for reading used to abort the
	 * whole read: the `GoogleCalendarTargetError` escaped past the per-target
	 * try/catch and the caller reported `mode: 'none'` with a raw error string.
	 * That is one source's problem, so it comes back as a source failure and the
	 * other requested calendars still read. Every other resolver error still
	 * throws — a missing or ambiguous source is a bad request, not a partial read.
	 */
	private async resolveReadTargets(params: {
		userId: string;
		calendarSourceId?: string;
		calendarSourceIds?: string[];
		calendarId?: string;
		capability?: 'read' | 'analysis';
	}): Promise<ResolvedReadTargets> {
		const capability = params.capability ?? 'read';
		const unreadable: UnreadableCalendarSource[] = [];

		const resolveRequested = async (
			descriptor: { calendarSourceId?: string; calendarId?: string },
			resolve: () => Promise<CalendarTarget>
		): Promise<CalendarTarget | null> => {
			try {
				return await resolve();
			} catch (error) {
				const failure = classifyCalendarReadError(error);
				if (failure.reasonCode !== 'source_not_readable') throw error;
				unreadable.push({
					calendarSourceId: descriptor.calendarSourceId ?? '',
					providerCalendarId: descriptor.calendarId ?? '',
					sourceSummary:
						descriptor.calendarSourceId ??
						descriptor.calendarId ??
						'the requested calendar',
					failure
				});
				return null;
			}
		};

		if (params.calendarSourceIds?.length) {
			const sourceIds = Array.from(new Set(params.calendarSourceIds));
			const resolved = await Promise.all(
				sourceIds.map((sourceId) =>
					resolveRequested({ calendarSourceId: sourceId }, () =>
						this.targetService.resolveExplicitSource(
							params.userId,
							sourceId,
							capability
						)
					)
				)
			);
			return { targets: resolved.filter(isCalendarTarget), unreadable };
		}
		if (params.calendarSourceId) {
			const sourceId = params.calendarSourceId;
			const target = await resolveRequested({ calendarSourceId: sourceId }, () =>
				this.targetService.resolveExplicitSource(params.userId, sourceId, capability)
			);
			return { targets: target ? [target] : [], unreadable };
		}
		if (params.calendarId) {
			const calendarId = params.calendarId;
			const target = await resolveRequested({ calendarId }, () =>
				this.targetService.resolveLegacyCalendarId(params.userId, calendarId, capability)
			);
			return { targets: target ? [target] : [], unreadable };
		}
		return {
			targets: await (capability === 'analysis'
				? this.targetService.listAnalysisTargets(params.userId)
				: this.targetService.listEnabledReadTargets(params.userId)),
			unreadable
		};
	}

	private async resolveAvailabilityTargets(params: {
		userId: string;
		calendarSourceId?: string;
		calendarId?: string;
	}): Promise<CalendarTarget[]> {
		if (params.calendarSourceId) {
			return [
				await this.targetService.resolveExplicitSource(
					params.userId,
					params.calendarSourceId,
					'availability'
				)
			];
		}
		if (params.calendarId) {
			return [
				await this.targetService.resolveLegacyCalendarId(
					params.userId,
					params.calendarId,
					'availability'
				)
			];
		}
		return this.targetService.listAvailabilityTargets(params.userId);
	}

	private async withinBudget<T>(operation: Promise<T>, deadline: number): Promise<T> {
		const remaining = deadline - this.clock();
		if (remaining <= 0) throw new CalendarReadBudgetExpiredError();

		let timeout: ReturnType<typeof setTimeout> | undefined;
		try {
			return await Promise.race([
				operation,
				new Promise<T>((_, reject) => {
					timeout = setTimeout(
						() => reject(new CalendarReadBudgetExpiredError()),
						remaining
					);
				})
			]);
		} finally {
			if (timeout) clearTimeout(timeout);
		}
	}

	private async mapBounded<T, R>(values: T[], mapper: (value: T) => Promise<R>): Promise<R[]> {
		const results = new Array<R>(values.length);
		let cursor = 0;
		const worker = async () => {
			while (cursor < values.length) {
				const index = cursor++;
				results[index] = await mapper(values[index]!);
			}
		};
		await Promise.all(
			Array.from({ length: Math.min(MAX_CONCURRENCY, values.length) }, () => worker())
		);
		return results;
	}

	private clientForConnection(
		userId: string,
		connectionId: string,
		cache: Map<string, Promise<unknown>>
	): Promise<unknown> {
		let client = cache.get(connectionId);
		if (!client) {
			client = this.connectionService.getAuthenticatedClient(userId, connectionId);
			cache.set(connectionId, client);
		}
		return client;
	}

	private async listTargetEvents(params: {
		userId: string;
		target: CalendarTarget;
		timeMin: string;
		timeMax: string;
		maxResults: number;
		q?: string;
		timeZone?: string;
		fields?: string;
		deadline: number;
		clientCache: Map<string, Promise<unknown>>;
	}): Promise<{ events: calendar_v3.Schema$Event[]; truncated: boolean }> {
		const auth = await this.withinBudget(
			this.clientForConnection(params.userId, params.target.connectionId, params.clientCache),
			params.deadline
		);
		const calendar = this.createCalendarApi(auth);
		const events: calendar_v3.Schema$Event[] = [];
		let pageToken: string | undefined;

		do {
			const remaining = params.maxResults - events.length;
			if (remaining <= 0) break;
			const response = await this.withinBudget(
				calendar.events.list({
					calendarId: params.target.providerCalendarId,
					timeMin: params.timeMin,
					timeMax: params.timeMax,
					singleEvents: true,
					orderBy: 'startTime',
					maxResults: Math.min(250, remaining),
					pageToken,
					q: params.q,
					timeZone: params.timeZone,
					...(params.fields ? { fields: params.fields } : {})
				}),
				params.deadline
			);
			events.push(...(response.data.items ?? []));
			pageToken = response.data.nextPageToken ?? undefined;
		} while (pageToken);

		return {
			events: events.slice(0, params.maxResults),
			truncated: Boolean(pageToken) || events.length > params.maxResults
		};
	}

	async listEvents(params: {
		userId: string;
		calendarSourceId?: string;
		calendarSourceIds?: string[];
		calendarId?: string;
		capability?: 'read' | 'analysis';
		timeMin?: string;
		timeMax?: string;
		maxResults?: number;
		q?: string;
		timeZone?: string;
		budgetMs?: number;
		background?: boolean;
		/**
		 * Opt-in partial response: the event fields this caller reads. Omit it to
		 * get the full provider payload (the calendar UI and analysis need it).
		 * The fields `listEvents` itself needs are always added.
		 */
		eventFields?: readonly string[];
	}): Promise<AggregatedGoogleCalendarEventsResponse> {
		const now = this.now();
		const fields = buildEventListFieldMask(params.eventFields);
		const timeMin = params.timeMin ?? now.toISOString();
		const timeMax =
			params.timeMax ?? new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
		const maxResults = Math.max(
			1,
			Math.min(Math.floor(params.maxResults ?? 200), MAX_EVENTS_PER_SOURCE)
		);
		const budgetMs = safeBudget(
			params.budgetMs,
			params.background ? DEFAULT_BACKGROUND_BUDGET_MS : DEFAULT_INTERACTIVE_BUDGET_MS
		);
		const deadline = this.clock() + budgetMs;
		// The default write source only breaks ties when duplicate events collapse
		// below, and it reads no target state, so reconcile it under the target
		// resolution and provider fan-out instead of ahead of them. A failure still
		// degrades to "no default"; the catch also keeps an early rejection from
		// surfacing as unhandled while the fan-out runs.
		const defaultSourceRead = this.targetService
			.reconcileDefaultWriteSourceId(params.userId)
			.catch(() => null);
		const { targets, unreadable: unreadableSources } = await this.resolveReadTargets(params);
		const clientCache = new Map<string, Promise<unknown>>();

		// A slow credential refresh for one account must not occupy every worker
		// slot while later accounts wait behind all of its sources. Round-robin the
		// connections so bounded concurrency gives each account an early chance.
		const orderedTargets = interleaveTargetsByConnection(targets);
		const targetResults = await this.mapBounded(orderedTargets, async (target) => {
			try {
				const page = await this.listTargetEvents({
					...params,
					target,
					timeMin,
					timeMax,
					maxResults,
					fields,
					deadline,
					clientCache
				});
				return {
					target,
					status: 'success' as const,
					...page,
					failure: null as CalendarReadFailure | null
				};
			} catch (error) {
				const failure = classifyCalendarReadError(error);
				logCalendarSourceReadFailure({ operation: 'listEvents', target, failure });
				return {
					target,
					status: failure.status,
					events: [] as calendar_v3.Schema$Event[],
					truncated: false,
					failure: failure as CalendarReadFailure | null
				};
			}
		});
		const defaultSourceId = await defaultSourceRead;

		const warnings: GoogleCalendarReadWarning[] = [];
		const sourceStatuses: GoogleCalendarSourceReadStatus[] = [];
		const candidates: Array<{
			event: AggregatedGoogleCalendarEvent;
			target: CalendarTarget;
		}> = [];
		for (const source of unreadableSources) {
			const target = {
				calendarSourceId: source.calendarSourceId,
				connectionId: '',
				providerCalendarId: source.providerCalendarId
			};
			logCalendarSourceReadFailure({
				operation: 'listEvents',
				target,
				failure: source.failure
			});
			sourceStatuses.push({
				...target,
				status: source.failure.status,
				itemCount: 0,
				...failureDetail(source.failure)
			});
			warnings.push({
				code: 'CALENDAR_SOURCE_READ_FAILED',
				message: describeSourceFailure(source.sourceSummary, source.failure, 'events'),
				calendarSourceId: source.calendarSourceId,
				connectionId: '',
				reasonCode: source.failure.reasonCode
			});
		}
		for (const result of targetResults) {
			sourceStatuses.push({
				calendarSourceId: result.target.calendarSourceId,
				connectionId: result.target.connectionId,
				providerCalendarId: result.target.providerCalendarId,
				status: result.status,
				itemCount: result.events.length,
				...failureDetail(result.failure)
			});
			if (result.status !== 'success') {
				warnings.push({
					code:
						result.status === 'timeout'
							? 'CALENDAR_PARTIAL_RESULT'
							: 'CALENDAR_SOURCE_READ_FAILED',
					message: describeSourceFailure(
						result.target.sourceSummary,
						result.failure,
						'events'
					),
					calendarSourceId: result.target.calendarSourceId,
					connectionId: result.target.connectionId,
					reasonCode: result.failure?.reasonCode
				});
				continue;
			}

			for (const event of result.events) {
				if (!event.id) continue;
				candidates.push({
					target: result.target,
					event: {
						...event,
						calendarSourceId: result.target.calendarSourceId,
						contributingCalendarSourceIds: [result.target.calendarSourceId],
						contributingSourceEvents: [
							{
								calendarSourceId: result.target.calendarSourceId,
								providerEventId: event.id
							}
						],
						connectionId: result.target.connectionId,
						connectionLabel: result.target.accountLabel,
						calendarSummary: result.target.sourceSummary,
						providerCalendarId: result.target.providerCalendarId,
						providerEventId: event.id
					}
				});
			}
		}

		const chooseCandidate = (
			left: (typeof candidates)[number],
			right: (typeof candidates)[number]
		) =>
			targetRank(left.target, defaultSourceId) <= targetRank(right.target, defaultSourceId)
				? left
				: right;
		const mergeCandidates = (
			left: (typeof candidates)[number],
			right: (typeof candidates)[number]
		) => {
			const selected = chooseCandidate(left, right);
			const sourceIds = Array.from(
				new Set([
					...left.event.contributingCalendarSourceIds,
					...right.event.contributingCalendarSourceIds
				])
			);
			const sourceEvents = Array.from(
				new Map(
					[
						...left.event.contributingSourceEvents,
						...right.event.contributingSourceEvents
					].map((identity) => [
						`${identity.calendarSourceId}\u0000${identity.providerEventId}`,
						identity
					])
				).values()
			);
			return {
				...selected,
				event: {
					...selected.event,
					contributingCalendarSourceIds: sourceIds,
					contributingSourceEvents: sourceEvents
				}
			};
		};

		const exact = new Map<string, (typeof candidates)[number]>();
		for (const candidate of candidates) {
			const key = `${candidate.event.providerCalendarId}\u0000${candidate.event.providerEventId}`;
			const existing = exact.get(key);
			exact.set(key, existing ? mergeCandidates(existing, candidate) : candidate);
		}

		const collapsed = new Map<string, (typeof candidates)[number]>();
		for (const candidate of exact.values()) {
			// Recurring instances share an iCalUID, so include their occurrence start. This still
			// collapses attendee copies across accounts without deleting later series instances.
			const key = candidate.event.iCalUID
				? `ical\u0000${candidate.event.iCalUID}\u0000${eventOccurrenceKey(candidate.event)}`
				: `event\u0000${candidate.event.providerCalendarId}\u0000${candidate.event.providerEventId}`;
			const existing = collapsed.get(key);
			collapsed.set(key, existing ? mergeCandidates(existing, candidate) : candidate);
		}

		const events = Array.from(collapsed.values())
			.map(({ event }) => event)
			.sort((left, right) => eventStart(left).localeCompare(eventStart(right)))
			.slice(0, maxResults);
		const truncated =
			targetResults.some((result) => result.truncated) || collapsed.size > maxResults;
		if (truncated)
			warnings.push({
				code: 'CALENDAR_PARTIAL_RESULT',
				message:
					'Calendar results were truncated by the event limit. Narrow the time range before asserting availability.',
				calendarSourceId: '',
				connectionId: ''
			});
		return {
			truncated,
			event_count: events.length,
			time_range: { start: timeMin, end: timeMax, timeZone: params.timeZone },
			events,
			partial: warnings.length > 0,
			warnings,
			sourceStatuses
		};
	}

	async getFreeBusy(params: {
		userId: string;
		calendarSourceId?: string;
		calendarId?: string;
		timeMin: string;
		timeMax: string;
		timeZone?: string;
		budgetMs?: number;
		background?: boolean;
	}): Promise<AggregatedGoogleCalendarFreeBusyResponse> {
		const budgetMs = safeBudget(
			params.budgetMs,
			params.background ? DEFAULT_BACKGROUND_BUDGET_MS : DEFAULT_INTERACTIVE_BUDGET_MS
		);
		const deadline = this.clock() + budgetMs;
		const targets = await this.resolveAvailabilityTargets(params);
		const groups = new Map<string, CalendarTarget[]>();
		for (const target of targets) {
			groups.set(target.connectionId, [...(groups.get(target.connectionId) ?? []), target]);
		}
		const batches = Array.from(groups.values()).flatMap((group) =>
			chunk(group, MAX_FREE_BUSY_ITEMS)
		);
		const clientCache = new Map<string, Promise<unknown>>();
		const warnings: GoogleCalendarReadWarning[] = [];
		const sourceStatuses: GoogleCalendarSourceReadStatus[] = [];
		const intervals: GoogleCalendarBusyInterval[] = [];

		const batchResults = await this.mapBounded(batches, async (batch) => {
			try {
				const auth = await this.withinBudget(
					this.clientForConnection(params.userId, batch[0]!.connectionId, clientCache),
					deadline
				);
				const response = await this.withinBudget(
					this.createCalendarApi(auth).freebusy.query({
						requestBody: {
							timeMin: params.timeMin,
							timeMax: params.timeMax,
							timeZone: params.timeZone,
							items: batch.map((target) => ({ id: target.providerCalendarId }))
						}
					}),
					deadline
				);
				return {
					batch,
					response,
					status: 'success' as const,
					failure: null as CalendarReadFailure | null
				};
			} catch (error) {
				const failure = classifyCalendarReadError(error);
				for (const target of batch) {
					logCalendarSourceReadFailure({ operation: 'getFreeBusy', target, failure });
				}
				return {
					batch,
					response: null,
					status: failure.status,
					failure: failure as CalendarReadFailure | null
				};
			}
		});

		for (const result of batchResults) {
			for (const target of result.batch) {
				if (result.status !== 'success' || !result.response) {
					sourceStatuses.push({
						calendarSourceId: target.calendarSourceId,
						connectionId: target.connectionId,
						providerCalendarId: target.providerCalendarId,
						status: result.status,
						itemCount: 0,
						...failureDetail(result.failure)
					});
					warnings.push({
						code:
							result.status === 'timeout'
								? 'CALENDAR_PARTIAL_RESULT'
								: 'CALENDAR_SOURCE_READ_FAILED',
						message: describeSourceFailure(
							target.sourceSummary,
							result.failure,
							'availability'
						),
						calendarSourceId: target.calendarSourceId,
						connectionId: target.connectionId,
						reasonCode: result.failure?.reasonCode
					});
					continue;
				}

				const providerResult = result.response.data.calendars?.[target.providerCalendarId];
				if (!providerResult || (providerResult.errors?.length ?? 0) > 0) {
					const providerFailure: CalendarReadFailure = {
						status: 'error',
						reasonCode: 'provider_error',
						errorName: 'FreeBusyCalendarError',
						message: (providerResult?.errors ?? [])
							.map((entry) => entry.reason ?? 'unknown')
							.join(',')
							.slice(0, MAX_LOGGED_MESSAGE_LENGTH)
					};
					logCalendarSourceReadFailure({
						operation: 'getFreeBusy',
						target,
						failure: providerFailure
					});
					sourceStatuses.push({
						calendarSourceId: target.calendarSourceId,
						connectionId: target.connectionId,
						providerCalendarId: target.providerCalendarId,
						status: 'error',
						itemCount: 0,
						...failureDetail(providerFailure)
					});
					warnings.push({
						code: 'CALENDAR_SOURCE_READ_FAILED',
						message: `Google did not return availability for ${target.sourceSummary} (reason: provider_error)`,
						calendarSourceId: target.calendarSourceId,
						connectionId: target.connectionId,
						reasonCode: 'provider_error'
					});
					continue;
				}

				const busy = (providerResult.busy ?? []).filter(
					(interval): interval is { start: string; end: string } =>
						Boolean(interval.start && interval.end)
				);
				sourceStatuses.push({
					calendarSourceId: target.calendarSourceId,
					connectionId: target.connectionId,
					providerCalendarId: target.providerCalendarId,
					status: 'success',
					itemCount: busy.length
				});
				intervals.push(
					...busy.map((interval) => ({
						start: interval.start,
						end: interval.end,
						calendarSourceIds: [target.calendarSourceId]
					}))
				);
			}
		}

		const merged: GoogleCalendarBusyInterval[] = [];
		for (const interval of intervals.sort(
			(left, right) => Date.parse(left.start) - Date.parse(right.start)
		)) {
			const previous = merged.at(-1);
			if (previous && Date.parse(interval.start) <= Date.parse(previous.end)) {
				if (Date.parse(interval.end) > Date.parse(previous.end))
					previous.end = interval.end;
				previous.calendarSourceIds = Array.from(
					new Set([...previous.calendarSourceIds, ...interval.calendarSourceIds])
				);
			} else {
				merged.push({ ...interval, calendarSourceIds: [...interval.calendarSourceIds] });
			}
		}

		return {
			timeMin: params.timeMin,
			timeMax: params.timeMax,
			busy: merged,
			partial: warnings.length > 0,
			warnings,
			sourceStatuses
		};
	}

	async findAvailableSlots(params: {
		userId: string;
		calendarSourceId?: string;
		calendarId?: string;
		timeMin: string;
		timeMax: string;
		durationMinutes?: number;
		preferredHours?: number[];
		timeZone?: string;
		budgetMs?: number;
	}): Promise<{
		available_slots: Array<{
			start: string;
			end: string;
			duration_minutes: number;
			timeZone?: string;
		}>;
		total_available: number;
		search_params: {
			timeMin: string;
			timeMax: string;
			duration_minutes: number;
			preferred_hours?: number[];
			timeZone?: string;
		};
		partial: boolean;
		warnings: GoogleCalendarReadWarning[];
		sourceStatuses: GoogleCalendarSourceReadStatus[];
	}> {
		const durationMinutes = Math.max(1, Math.min(params.durationMinutes ?? 60, 24 * 60));
		const freeBusy = await this.getFreeBusy(params);
		const searchStart = new Date(params.timeMin);
		const searchEnd = new Date(params.timeMax);
		const availableSlots: Array<{
			start: string;
			end: string;
			duration_minutes: number;
			timeZone?: string;
		}> = [];

		for (
			let current = new Date(searchStart);
			current < searchEnd;
			current = new Date(current.getTime() + 30 * 60 * 1000)
		) {
			const end = new Date(current.getTime() + durationMinutes * 60 * 1000);
			if (end > searchEnd) break;
			const blocked = freeBusy.busy.some(
				(interval) => current < new Date(interval.end) && end > new Date(interval.start)
			);
			const hour = params.timeZone
				? toZonedTime(current, params.timeZone).getHours()
				: current.getHours();
			if (!blocked && (!params.preferredHours || params.preferredHours.includes(hour))) {
				availableSlots.push({
					start: current.toISOString(),
					end: end.toISOString(),
					duration_minutes: durationMinutes,
					timeZone: params.timeZone
				});
			}
		}

		return {
			available_slots: availableSlots.slice(0, 10),
			total_available: availableSlots.length,
			search_params: {
				timeMin: params.timeMin,
				timeMax: params.timeMax,
				duration_minutes: durationMinutes,
				preferred_hours: params.preferredHours,
				timeZone: params.timeZone
			},
			partial: freeBusy.partial,
			warnings: freeBusy.warnings,
			sourceStatuses: freeBusy.sourceStatuses
		};
	}
}
