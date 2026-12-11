// apps/worker/src/workers/brief/ontologyBriefDataLoader.ts
/**
 * Ontology Brief Data Loader
 * Fetches data from ontology tables using graph loader pattern for daily brief generation.
 *
 * Spec Reference: /docs/specs/DAILY_BRIEF_ONTOLOGY_MIGRATION_SPEC.md
 */

import type { TypedSupabaseClient } from '@buildos/supabase-client';
import type { Database } from '@buildos/shared-types';
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
import { endOfDayCalendarDate } from '@buildos/shared-agent-ops/dates/civil-date';
import { addDays, differenceInDays, parseISO, subDays, subHours } from 'date-fns';
import {
	START_HERE_DOCUMENT_TYPE_KEY,
	extractStartHereOrientation,
	parseStartHereStatusRegion,
	pickProjectStartHereDocument,
	readStartHereAuthoredSections,
	stripStartHereScaffolding
} from '@buildos/shared-agent-ops/ontology/start-here';
import { isProjectOwnedByReader, scopeTasksToReader } from './readerTaskScope.js';

// ============================================================================
// ENTITY CAPS (from PROJECT_CONTEXT_ENRICHMENT_SPEC.md)
// ============================================================================

export const ENTITY_CAPS = {
	GOALS: 5,
	RISKS: 5,
	REQUIREMENTS: 5,
	DOCUMENTS: 5,
	MILESTONES: 5,
	PLANS: 5,
	TASKS_RECENT: 10,
	TASKS_UPCOMING: 5
} as const;

import type {
	BuilderFollowsBriefSection,
	CalendarBriefCounts,
	CalendarBriefItem,
	CalendarBriefItemKind,
	CalendarBriefSection,
	CalendarBriefSource,
	CalendarBriefSourceLabel,
	CalendarBriefSyncFreshness,
	CategorizedTasks,
	GoalProgress,
	MilestoneStatus,
	OntoDocument,
	OntoEdge,
	OntoGoal,
	OntoMilestone,
	OntoPlan,
	OntoProject,
	OntoProjectWithRelations,
	OntoRequirement,
	OntoRisk,
	OntoTask,
	OntologyBriefData,
	OntologyBriefMetadata,
	OthersActivityBriefSection,
	ProjectActivityEntry,
	ProjectBriefData,
	ProjectPauseNotice,
	ProjectRecentChange,
	ProjectRecentChangeKind,
	ProjectStartHereContext,
	RecentUpdates,
	UnblockingTask
} from './ontologyBriefTypes.js';
import { buildWorkspaceBriefSection, isWorkspaceProjectRow } from './workspaceBriefSection.js';
import {
	type BuilderFollowsBriefClient,
	fetchBuilderFollowsBriefSection,
	resolveBuilderFollowsSince
} from './builderFollowsBriefSection.js';
import {
	type OthersActivityCaller,
	classifyLogChange,
	fetchOthersActivityBriefSection,
	formatAgentLabel
} from './othersActivityBriefSection.js';

// ============================================================================
// START HERE ORIENTATION (tasker 152)
// ============================================================================

/** Total budget for the START HERE parts injected into one project's brief prompt. */
export const START_HERE_BRIEF_MAX_CHARS = 1200;
const START_HERE_BRIEF_STATUS_MAX_CHARS = 300;
/** Orientation share when Current state also needs room. */
const START_HERE_BRIEF_ORIENTATION_MAX_CHARS = 500;

let sentenceSegmenter: Intl.Segmenter | null = null;

function splitSentences(text: string): string[] {
	sentenceSegmenter ??= new Intl.Segmenter('en', { granularity: 'sentence' });
	return Array.from(sentenceSegmenter.segment(text), (part) => part.segment);
}

/**
 * Fit text into `maxChars` by dropping whole trailing paragraphs, then whole
 * trailing sentences (a line break also ends a sentence, so list items drop one
 * at a time). Only a single sentence longer than the budget is cut, and then at
 * a word boundary with an ellipsis.
 */
export function trimToWholeUnits(
	text: string,
	maxChars: number
): { text: string; truncated: boolean } {
	const normalized = text.trim();
	if (normalized.length <= maxChars) return { text: normalized, truncated: false };
	if (maxChars <= 1) return { text: '', truncated: true };

	const kept: string[] = [];
	let used = 0;
	for (const paragraph of normalized.split(/\n{2,}/)) {
		const separator = kept.length > 0 ? 2 : 0;
		if (used + separator + paragraph.length <= maxChars) {
			kept.push(paragraph);
			used += separator + paragraph.length;
			continue;
		}
		const room = maxChars - used - separator;
		let partial = '';
		for (const sentence of splitSentences(paragraph)) {
			if ((partial + sentence).trimEnd().length > room) break;
			partial += sentence;
		}
		partial = partial.trimEnd();
		if (partial) kept.push(partial);
		break;
	}

	if (kept.length > 0) return { text: kept.join('\n\n'), truncated: true };

	const slice = normalized.slice(0, maxChars - 1);
	const lastBreak = slice.search(/\s\S*$/);
	const cut = (lastBreak > 0 ? slice.slice(0, lastBreak) : slice).trimEnd();
	return { text: cut ? `${cut}…` : '', truncated: true };
}

function flattenWhitespace(value: string): string {
	return value.replace(/\s+/g, ' ').trim();
}

/** The rendered `managed:status` region as one line, or null while it is still template copy. */
function formatStartHereStatusLine(content: string): string | null {
	const status = parseStartHereStatusRegion(content);
	if (!status?.rendered) return null;
	const parts = [
		status.state ? `State: ${status.state}` : null,
		status.scale ? `Scale: ${status.scale}` : null,
		status.stage ? `Stage: ${status.stage}` : null,
		status.now ? `Now: ${status.now}` : null,
		status.nextStep ? `Next step: ${status.nextStep}` : null
	].filter((part): part is string => Boolean(part));
	if (parts.length === 0) return null;
	const line = parts.join(' · ');
	return status.refreshedAt ? `${line} (refreshed ${status.refreshedAt})` : line;
}

/**
 * Brief context from one START HERE doc: the orientation paragraph, the authored
 * "Current state" section when real text was written, and the rendered status
 * region, each trimmed by whole units to share `maxChars`. Returns null when
 * nothing real was written (an unfilled template), so the prompt never carries
 * template scaffolding.
 */
export function buildBriefStartHereContext(
	row: {
		id: string;
		title: string | null;
		content: string | null;
		updated_at: string | null;
	},
	maxChars = START_HERE_BRIEF_MAX_CHARS
): ProjectStartHereContext | null {
	const content = row.content ?? '';
	if (!content.trim()) return null;

	let orientation = extractStartHereOrientation(content, Number.POSITIVE_INFINITY);
	const currentStateSection = readStartHereAuthoredSections(content)['Current state'];
	const currentState = currentStateSection
		? stripStartHereScaffolding(currentStateSection) || null
		: null;

	// When "What this is" is unfilled, the orientation falls back to the first
	// real paragraph, which can be the Current state text itself. Show it once.
	if (
		orientation &&
		currentState &&
		flattenWhitespace(currentState).startsWith(flattenWhitespace(orientation))
	) {
		orientation = null;
	}
	if (!orientation && !currentState) return null;

	let remaining = maxChars;
	let truncated = false;

	const statusLine = formatStartHereStatusLine(content);
	let status: string | null = null;
	if (statusLine) {
		const trimmed = trimToWholeUnits(
			statusLine,
			Math.min(START_HERE_BRIEF_STATUS_MAX_CHARS, remaining)
		);
		status = trimmed.text || null;
		truncated ||= trimmed.truncated;
		remaining -= trimmed.text.length;
	}

	let orientationText: string | null = null;
	if (orientation) {
		const budget = currentState
			? Math.min(START_HERE_BRIEF_ORIENTATION_MAX_CHARS, remaining)
			: remaining;
		const trimmed = trimToWholeUnits(orientation, budget);
		orientationText = trimmed.text || null;
		truncated ||= trimmed.truncated;
		remaining -= trimmed.text.length;
	}

	let currentStateText: string | null = null;
	if (currentState) {
		const trimmed = trimToWholeUnits(currentState, remaining);
		currentStateText = trimmed.text || null;
		truncated ||= trimmed.truncated;
	}

	if (!orientationText && !currentStateText) return null;

	return {
		documentId: row.id,
		title: row.title ?? 'START HERE',
		orientation: orientationText,
		currentState: currentStateText,
		status,
		updatedAt: row.updated_at,
		truncated
	};
}

export const CALENDAR_BRIEF_CAPS = {
	TODAY: 8,
	UPCOMING: 5,
	UPCOMING_DAYS: 7,
	QUERY_LIMIT: 80
} as const;

const CALENDAR_SYNC_STALE_AFTER_MINUTES = 6 * 60;

type OntoEventSyncRow = Database['public']['Tables']['onto_event_sync']['Row'];
type TaskCalendarEventRow = Database['public']['Tables']['task_calendar_events']['Row'];

type OntoCalendarEventRow = Pick<
	Database['public']['Tables']['onto_events']['Row'],
	| 'id'
	| 'title'
	| 'start_at'
	| 'end_at'
	| 'all_day'
	| 'timezone'
	| 'project_id'
	| 'owner_entity_type'
	| 'owner_entity_id'
	| 'state_key'
	| 'type_key'
	| 'props'
	| 'external_link'
	| 'sync_status'
	| 'sync_error'
	| 'last_synced_at'
	| 'deleted_at'
	| 'created_at'
	| 'updated_at'
> & {
	onto_event_sync?: OntoEventSyncRow[] | null;
};

// ============================================================================
// TIMEZONE UTILITIES
// ============================================================================

/**
 * Calculate a date string N days from a given date, respecting the user's timezone.
 * Uses noon to avoid DST edge cases where midnight might not exist or be ambiguous.
 *
 * @param dateStr - The starting date as yyyy-MM-dd in user's local timezone
 * @param days - Number of days to add (can be negative)
 * @param timezone - The user's timezone (e.g., 'America/Los_Angeles')
 * @returns The resulting date as yyyy-MM-dd in user's local timezone
 */
function addDaysToLocalDate(dateStr: string, days: number, timezone: string): string {
	// Convert the user's local date at noon to a UTC Date object
	// Using noon avoids DST edge cases where midnight might not exist
	const localDateAtNoon = fromZonedTime(`${dateStr} 12:00:00`, timezone);
	// Add the specified number of days
	const resultDate = addDays(localDateAtNoon, days);
	// Format back to yyyy-MM-dd in user's timezone
	return formatInTimeZone(resultDate, timezone, 'yyyy-MM-dd');
}

function getLocalDayUtcBounds(dateStr: string, timezone: string): { start: Date; end: Date } {
	const start = fromZonedTime(`${dateStr} 00:00:00`, timezone);
	const nextDateStr = addDaysToLocalDate(dateStr, 1, timezone);
	const end = fromZonedTime(`${nextDateStr} 00:00:00`, timezone);
	return { start, end };
}

function getCalendarBriefWindow(
	briefDate: string,
	timezone: string
): {
	todayStart: Date;
	windowEnd: Date;
} {
	const today = getLocalDayUtcBounds(briefDate, timezone);
	const windowEndDate = addDaysToLocalDate(
		briefDate,
		CALENDAR_BRIEF_CAPS.UPCOMING_DAYS + 1,
		timezone
	);
	return {
		todayStart: today.start,
		windowEnd: fromZonedTime(`${windowEndDate} 00:00:00`, timezone)
	};
}

function asRecord(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return {};
	}
	return value as Record<string, unknown>;
}

function getStringProp(record: Record<string, unknown>, key: string): string | null {
	const value = record[key];
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function isCalendarItemKind(value: string | null): value is CalendarBriefItemKind {
	return value === 'event' || value === 'range' || value === 'start' || value === 'due';
}

function getCalendarSourceLabel(source: CalendarBriefSource): CalendarBriefSourceLabel {
	switch (source) {
		case 'google':
			return 'Google Calendar';
		case 'google_legacy':
			return 'Google Calendar (legacy sync)';
		case 'google_unconfirmed':
			return 'Google Calendar (unconfirmed)';
		case 'sync_issue':
			return 'Google sync issue';
		case 'internal':
			return 'Internal only';
	}
}

function hasGoogleCalendarLink(value: string | null | undefined): boolean {
	if (!value) return false;
	const normalized = value.toLowerCase();
	return (
		normalized.includes('calendar.google.com') ||
		normalized.includes('google.com/calendar') ||
		normalized.includes('www.google.com/calendar')
	);
}

function createCalendarCounts(): CalendarBriefCounts {
	return {
		total: 0,
		google: 0,
		internal: 0,
		syncIssue: 0,
		unconfirmedGoogle: 0,
		staleGoogle: 0
	};
}

function countCalendarItems(items: CalendarBriefItem[]): CalendarBriefCounts {
	const counts = createCalendarCounts();
	for (const item of items) {
		counts.total++;
		if (item.source === 'google' || item.source === 'google_legacy') {
			counts.google++;
		} else if (item.source === 'google_unconfirmed') {
			counts.unconfirmedGoogle++;
		} else if (item.source === 'sync_issue') {
			counts.syncIssue++;
		} else {
			counts.internal++;
		}
		if (
			(item.source === 'google' || item.source === 'google_legacy') &&
			item.syncFreshness === 'stale'
		) {
			counts.staleGoogle++;
		}
	}
	return counts;
}

export function createEmptyCalendarBriefSection(): CalendarBriefSection {
	return {
		allItems: [],
		today: [],
		upcoming: [],
		todayTotal: 0,
		upcomingTotal: 0,
		hiddenTodayCount: 0,
		hiddenUpcomingCount: 0,
		counts: {
			today: createCalendarCounts(),
			upcoming: createCalendarCounts(),
			all: createCalendarCounts()
		}
	};
}

function formatCalendarDisplayTime(
	startAt: string,
	endAt: string | null,
	allDay: boolean,
	timezone: string
): string {
	if (allDay) return 'All day';

	const start = parseISO(startAt);
	const startLabel = formatInTimeZone(start, timezone, 'h:mm a');
	if (!endAt) return startLabel;

	const end = parseISO(endAt);
	if (Number.isNaN(end.getTime()) || end.getTime() <= start.getTime()) {
		return startLabel;
	}

	const startDate = formatInTimeZone(start, timezone, 'yyyy-MM-dd');
	const endDate = formatInTimeZone(end, timezone, 'yyyy-MM-dd');
	if (startDate !== endDate) {
		return `${startLabel}-${formatInTimeZone(end, timezone, 'MMM d h:mm a')}`;
	}

	return `${startLabel}-${formatInTimeZone(end, timezone, 'h:mm a')}`;
}

function formatCalendarDisplayDate(startAt: string, timezone: string): string {
	return formatInTimeZone(parseISO(startAt), timezone, 'EEE MMM d');
}

function getCalendarLocalDate(item: Pick<CalendarBriefItem, 'startAt'>, timezone: string): string {
	return formatInTimeZone(parseISO(item.startAt), timezone, 'yyyy-MM-dd');
}

function getCalendarItemEnd(item: Pick<CalendarBriefItem, 'startAt' | 'endAt'>): Date | null {
	const start = parseISO(item.startAt);
	if (Number.isNaN(start.getTime())) return null;
	if (!item.endAt) return start;

	const end = parseISO(item.endAt);
	if (Number.isNaN(end.getTime()) || end.getTime() <= start.getTime()) {
		return start;
	}
	return end;
}

function calendarItemOverlapsRange(
	item: Pick<CalendarBriefItem, 'startAt' | 'endAt'>,
	rangeStart: Date,
	rangeEnd: Date
): boolean {
	const start = parseISO(item.startAt);
	const end = getCalendarItemEnd(item);
	if (Number.isNaN(start.getTime()) || !end) return false;
	if (end.getTime() === start.getTime()) {
		return start >= rangeStart && start < rangeEnd;
	}
	return start < rangeEnd && end > rangeStart;
}

function compareCalendarItems(
	a: CalendarBriefItem,
	b: CalendarBriefItem,
	timezone: string
): number {
	const aLocalDate = getCalendarLocalDate(a, timezone);
	const bLocalDate = getCalendarLocalDate(b, timezone);
	const dateDelta = aLocalDate.localeCompare(bLocalDate);
	if (dateDelta !== 0) return dateDelta;

	if (a.allDay !== b.allDay) {
		return a.allDay ? -1 : 1;
	}

	if (a.allDay && b.allDay) {
		const titleDelta = a.title.localeCompare(b.title);
		if (titleDelta !== 0) return titleDelta;
	}

	const startDelta = parseISO(a.startAt).getTime() - parseISO(b.startAt).getTime();
	if (startDelta !== 0) return startDelta;

	const sourceOrder: Record<CalendarBriefSource, number> = {
		google: 0,
		google_legacy: 1,
		sync_issue: 2,
		google_unconfirmed: 3,
		internal: 4
	};
	const sourceDelta = sourceOrder[a.source] - sourceOrder[b.source];
	if (sourceDelta !== 0) return sourceDelta;

	return a.title.localeCompare(b.title);
}

function getCalendarDedupeKey(item: CalendarBriefItem): string {
	if (item.googleEventId) {
		return `google:${item.googleEventId}`;
	}
	if (item.eventId) {
		return `event:${item.eventId}`;
	}
	if (item.taskId) {
		return `task:${item.taskId}:${item.itemKind}:${item.startAt}`;
	}
	return `fallback:${item.title.toLowerCase()}:${item.startAt}:${item.endAt ?? ''}`;
}

function getCalendarDedupePriority(item: CalendarBriefItem): number {
	if (item.source === 'google') return 0;
	if (item.source === 'google_legacy') return 1;
	if (item.source === 'sync_issue') return 2;
	if (item.source === 'google_unconfirmed') return 3;
	if (item.eventId) return 4;
	if (item.taskId) return 5;
	return 6;
}

function dedupeCalendarItems(items: CalendarBriefItem[]): CalendarBriefItem[] {
	const byKey = new Map<string, CalendarBriefItem>();
	for (const item of items) {
		const key = getCalendarDedupeKey(item);
		const existing = byKey.get(key);
		if (!existing || getCalendarDedupePriority(item) < getCalendarDedupePriority(existing)) {
			byKey.set(key, item);
		}
	}
	return Array.from(byKey.values());
}

export function selectCalendarBriefItems(
	items: CalendarBriefItem[],
	briefDate: string,
	timezone: string
): CalendarBriefSection {
	if (items.length === 0) {
		return createEmptyCalendarBriefSection();
	}

	const todayBounds = getLocalDayUtcBounds(briefDate, timezone);
	const tomorrowDate = addDaysToLocalDate(briefDate, 1, timezone);
	const upcomingEndDate = addDaysToLocalDate(
		briefDate,
		CALENDAR_BRIEF_CAPS.UPCOMING_DAYS,
		timezone
	);
	const upcomingEndBounds = getLocalDayUtcBounds(upcomingEndDate, timezone);
	const deduped = dedupeCalendarItems(items).sort((a, b) => compareCalendarItems(a, b, timezone));
	const todayAll = deduped.filter((item) =>
		calendarItemOverlapsRange(item, todayBounds.start, todayBounds.end)
	);
	const upcomingAll = deduped.filter((item) => {
		if (todayAll.includes(item)) return false;
		const localDate = getCalendarLocalDate(item, timezone);
		return (
			localDate >= tomorrowDate &&
			localDate <= upcomingEndDate &&
			calendarItemOverlapsRange(item, todayBounds.end, upcomingEndBounds.end)
		);
	});

	const today = todayAll.slice(0, CALENDAR_BRIEF_CAPS.TODAY);
	const upcoming = upcomingAll.slice(0, CALENDAR_BRIEF_CAPS.UPCOMING);
	const allVisible = [...today, ...upcoming];
	const allInWindow = [...todayAll, ...upcomingAll];

	return {
		allItems: allInWindow,
		today,
		upcoming,
		todayTotal: todayAll.length,
		upcomingTotal: upcomingAll.length,
		hiddenTodayCount: Math.max(0, todayAll.length - today.length),
		hiddenUpcomingCount: Math.max(0, upcomingAll.length - upcoming.length),
		counts: {
			today: countCalendarItems(todayAll),
			upcoming: countCalendarItems(upcomingAll),
			all: countCalendarItems(allInWindow.length > 0 ? allInWindow : allVisible)
		}
	};
}

function isTaskCompleteOrCancelled(task: OntoTask): boolean {
	const state = String(task.state_key);
	return state === 'done' || state === 'cancelled' || state === 'archived';
}

function getTaskCompletionTimestamp(task: OntoTask): string {
	return task.completed_at ?? task.updated_at;
}

function isWithinCalendarWindow(timestamp: string | null, start: Date, end: Date): boolean {
	if (!timestamp) return false;
	const date = parseISO(timestamp);
	if (Number.isNaN(date.getTime())) return false;
	return date >= start && date < end;
}

function hasCalendarSyncFailure(
	status: string | null | undefined,
	error: string | null | undefined
): boolean {
	return status === 'failed' || status === 'error' || Boolean(error);
}

function getCalendarSyncAgeMinutes(lastSyncedAt: string | null, now: Date): number | null {
	if (!lastSyncedAt) return null;
	const syncedAt = parseISO(lastSyncedAt);
	if (Number.isNaN(syncedAt.getTime())) return null;
	return Math.max(0, Math.floor((now.getTime() - syncedAt.getTime()) / 60000));
}

function resolveCalendarSyncFreshness(params: {
	source: CalendarBriefSource;
	lastSyncedAt: string | null;
	hasFailure?: boolean;
	now?: Date;
}): { syncFreshness: CalendarBriefSyncFreshness; syncAgeMinutes: number | null } {
	if (params.source === 'internal') {
		return { syncFreshness: 'not_synced', syncAgeMinutes: null };
	}
	if (params.hasFailure || params.source === 'sync_issue') {
		return { syncFreshness: 'failed', syncAgeMinutes: null };
	}

	const syncAgeMinutes = getCalendarSyncAgeMinutes(params.lastSyncedAt, params.now ?? new Date());
	if (syncAgeMinutes === null) {
		return { syncFreshness: 'unknown', syncAgeMinutes: null };
	}
	if (syncAgeMinutes >= CALENDAR_SYNC_STALE_AFTER_MINUTES) {
		return { syncFreshness: 'stale', syncAgeMinutes };
	}
	return { syncFreshness: 'fresh', syncAgeMinutes };
}

function createCalendarItem(params: {
	id: string;
	title: string | null;
	startAt: string;
	endAt: string | null;
	allDay?: boolean | null;
	timezone?: string | null;
	projectId?: string | null;
	projectName?: string | null;
	taskId?: string | null;
	eventId?: string | null;
	itemType: 'event' | 'task';
	itemKind: CalendarBriefItemKind;
	stateKey?: string | null;
	source: CalendarBriefSource;
	lastSyncedAt?: string | null;
	syncAgeMinutes?: number | null;
	syncFreshness?: CalendarBriefSyncFreshness;
	googleEventId?: string | null;
	googleCalendarId?: string | null;
	externalLink?: string | null;
	displayTimezone: string;
}): CalendarBriefItem {
	return {
		id: params.id,
		title: params.title?.trim() || 'Untitled',
		startAt: params.startAt,
		endAt: params.endAt,
		allDay: params.allDay ?? false,
		timezone: params.timezone ?? null,
		projectId: params.projectId ?? null,
		projectName: params.projectName ?? null,
		taskId: params.taskId ?? null,
		eventId: params.eventId ?? null,
		itemType: params.itemType,
		itemKind: params.itemKind,
		stateKey: params.stateKey ?? null,
		source: params.source,
		sourceLabel: getCalendarSourceLabel(params.source),
		lastSyncedAt: params.lastSyncedAt ?? null,
		syncAgeMinutes: params.syncAgeMinutes ?? null,
		syncFreshness: params.syncFreshness ?? 'not_synced',
		googleEventId: params.googleEventId ?? null,
		googleCalendarId: params.googleCalendarId ?? null,
		externalLink: params.externalLink ?? null,
		displayTime: formatCalendarDisplayTime(
			params.startAt,
			params.endAt,
			params.allDay ?? false,
			params.displayTimezone
		),
		displayDate: formatCalendarDisplayDate(params.startAt, params.displayTimezone)
	};
}

function resolveOntologyEventTaskId(row: OntoCalendarEventRow): string | null {
	const props = asRecord(row.props);
	if (row.owner_entity_type === 'task' && row.owner_entity_id) {
		return row.owner_entity_id;
	}
	const propTaskId = getStringProp(props, 'task_id');
	return propTaskId;
}

function resolveOntologyEventKind(row: OntoCalendarEventRow): CalendarBriefItemKind {
	const props = asRecord(row.props);
	const kind = getStringProp(props, 'task_event_kind');
	return isCalendarItemKind(kind) ? kind : 'event';
}

type CalendarBriefSyncSourceRow = Pick<
	OntoEventSyncRow,
	| 'external_calendar_id'
	| 'user_id'
	| 'provider'
	| 'external_event_id'
	| 'sync_status'
	| 'sync_error'
	| 'last_synced_at'
>;

export function resolveCalendarBriefSource(params: {
	userId: string;
	syncRows?: CalendarBriefSyncSourceRow[] | null;
	propProvider?: string | null;
	propExternalEventId?: string | null;
	propExternalCalendarId?: string | null;
	externalLink?: string | null;
	rowSyncStatus?: string | null;
	rowSyncError?: string | null;
	rowLastSyncedAt?: string | null;
	now?: Date;
}): {
	source: CalendarBriefSource;
	googleEventId: string | null;
	googleCalendarId: string | null;
	lastSyncedAt: string | null;
	syncAgeMinutes: number | null;
	syncFreshness: CalendarBriefSyncFreshness;
} {
	const syncRows = params.syncRows ?? [];
	const currentUserSync =
		syncRows.find((sync) => sync.user_id === params.userId && sync.provider === 'google') ??
		null;
	const legacySync = syncRows.find((sync) => !sync.user_id && sync.provider === 'google') ?? null;
	const otherUserSync =
		syncRows.find(
			(sync) =>
				Boolean(sync.user_id) &&
				sync.user_id !== params.userId &&
				sync.provider === 'google'
		) ?? null;
	const selectedSync = currentUserSync ?? legacySync ?? otherUserSync ?? null;

	const googleEventId = selectedSync?.external_event_id ?? params.propExternalEventId ?? null;
	const googleCalendarId =
		selectedSync?.external_calendar_id ?? params.propExternalCalendarId ?? null;
	const selectedFailure = selectedSync
		? hasCalendarSyncFailure(selectedSync.sync_status, selectedSync.sync_error)
		: false;
	const rowFailure = hasCalendarSyncFailure(params.rowSyncStatus, params.rowSyncError);
	const hasGoogleIntent =
		selectedSync !== null ||
		params.propProvider === 'google' ||
		Boolean(googleEventId) ||
		hasGoogleCalendarLink(params.externalLink);

	let source: CalendarBriefSource = 'internal';
	let hasFailure = false;

	if (currentUserSync) {
		if (selectedFailure || rowFailure) {
			source = 'sync_issue';
			hasFailure = true;
		} else {
			source = googleEventId ? 'google' : 'google_unconfirmed';
		}
	} else if (legacySync) {
		if (selectedFailure || rowFailure) {
			source = 'sync_issue';
			hasFailure = true;
		} else {
			source = googleEventId ? 'google_legacy' : 'google_unconfirmed';
		}
	} else if (otherUserSync || hasGoogleIntent) {
		source = rowFailure ? 'sync_issue' : 'google_unconfirmed';
		hasFailure = rowFailure;
	}

	const lastSyncedAt =
		selectedSync?.last_synced_at ??
		(source !== 'internal' ? (params.rowLastSyncedAt ?? null) : null);
	const freshness = resolveCalendarSyncFreshness({
		source,
		lastSyncedAt,
		hasFailure,
		now: params.now
	});

	return {
		source,
		googleEventId: source === 'internal' ? null : googleEventId,
		googleCalendarId: source === 'internal' ? null : googleCalendarId,
		lastSyncedAt,
		syncAgeMinutes: freshness.syncAgeMinutes,
		syncFreshness: freshness.syncFreshness
	};
}

function resolveOntologyEventSource(
	row: OntoCalendarEventRow,
	userId: string
): ReturnType<typeof resolveCalendarBriefSource> {
	const props = asRecord(row.props);
	return resolveCalendarBriefSource({
		userId,
		syncRows: row.onto_event_sync ?? [],
		propProvider: getStringProp(props, 'provider'),
		propExternalEventId: getStringProp(props, 'external_event_id'),
		propExternalCalendarId: getStringProp(props, 'external_calendar_id'),
		externalLink: row.external_link,
		rowSyncStatus: row.sync_status,
		rowSyncError: row.sync_error,
		rowLastSyncedAt: row.last_synced_at
	});
}

function normalizeOntologyCalendarEvent(
	row: OntoCalendarEventRow,
	userId: string,
	projectNameMap: Map<string, string>,
	taskProjectMap: Map<string, { projectId: string; projectName: string }>,
	timezone: string
): CalendarBriefItem | null {
	if (!row.start_at || row.deleted_at || row.state_key === 'cancelled') {
		return null;
	}

	const kind = resolveOntologyEventKind(row);
	const taskId = resolveOntologyEventTaskId(row);
	const taskProject = taskId ? (taskProjectMap.get(taskId) ?? null) : null;
	const projectId = row.project_id ?? taskProject?.projectId ?? null;
	const itemType = kind !== 'event' || taskId ? 'task' : 'event';
	const source = resolveOntologyEventSource(row, userId);

	return createCalendarItem({
		id: `onto_event:${row.id}`,
		title: row.title,
		startAt: row.start_at,
		endAt: row.end_at,
		allDay: row.all_day,
		timezone: row.timezone,
		projectId,
		projectName: projectId
			? (projectNameMap.get(projectId) ?? taskProject?.projectName ?? null)
			: null,
		taskId,
		eventId: row.id,
		itemType,
		itemKind: kind,
		stateKey: row.state_key,
		source: source.source,
		lastSyncedAt: source.lastSyncedAt,
		syncAgeMinutes: source.syncAgeMinutes,
		syncFreshness: source.syncFreshness,
		googleEventId: source.googleEventId,
		googleCalendarId: source.googleCalendarId,
		externalLink: row.external_link,
		displayTimezone: timezone
	});
}

function normalizeLegacyTaskCalendarEvent(
	row: TaskCalendarEventRow,
	taskProjectMap: Map<string, { projectId: string; projectName: string }>,
	timezone: string
): CalendarBriefItem | null {
	const syncStatus = String(row.sync_status);
	if (!row.event_start || syncStatus === 'cancelled') {
		return null;
	}

	const taskProject = taskProjectMap.get(row.task_id);
	let source: CalendarBriefSource = 'internal';
	let lastSyncedAt: string | null = null;
	let syncFreshness: CalendarBriefSyncFreshness = 'not_synced';
	let syncAgeMinutes: number | null = null;
	if (syncStatus === 'synced') {
		source = 'google';
		lastSyncedAt = row.last_synced_at ?? null;
		const freshness = resolveCalendarSyncFreshness({
			source,
			lastSyncedAt
		});
		syncFreshness = freshness.syncFreshness;
		syncAgeMinutes = freshness.syncAgeMinutes;
	} else if (row.calendar_event_id || row.sync_error) {
		source = 'sync_issue';
		lastSyncedAt = row.last_synced_at ?? null;
		syncFreshness = 'failed';
	}

	return createCalendarItem({
		id: `legacy_task_calendar:${row.id}`,
		title: row.event_title,
		startAt: row.event_start,
		endAt: row.event_end,
		allDay: false,
		timezone: null,
		projectId: taskProject?.projectId ?? null,
		projectName: taskProject?.projectName ?? null,
		taskId: row.task_id,
		eventId: null,
		itemType: 'task',
		itemKind: 'range',
		stateKey: row.sync_status,
		source,
		lastSyncedAt,
		syncAgeMinutes,
		syncFreshness,
		googleEventId: row.calendar_event_id,
		googleCalendarId: row.calendar_id,
		externalLink: row.event_link,
		displayTimezone: timezone
	});
}

function buildSyntheticTaskCalendarItems(
	tasks: OntoTask[],
	projectNameMap: Map<string, string>,
	tasksWithExplicitEvents: Set<string>,
	windowStart: Date,
	windowEnd: Date,
	timezone: string
): CalendarBriefItem[] {
	const items: CalendarBriefItem[] = [];
	const maxRangeMs = 10 * 60 * 60 * 1000;

	for (const task of tasks) {
		if (tasksWithExplicitEvents.has(task.id) || isTaskCompleteOrCancelled(task)) {
			continue;
		}

		const hasStart = isWithinCalendarWindow(task.start_at, windowStart, windowEnd);
		const hasDue = isWithinCalendarWindow(task.due_at, windowStart, windowEnd);
		if (!hasStart && !hasDue) {
			continue;
		}

		const startDate = task.start_at ? parseISO(task.start_at) : null;
		const dueDate = task.due_at ? parseISO(task.due_at) : null;
		const shouldCreateRange =
			startDate &&
			dueDate &&
			dueDate > startDate &&
			dueDate.getTime() - startDate.getTime() <= maxRangeMs &&
			isWithinCalendarWindow(task.start_at, windowStart, windowEnd);

		if (shouldCreateRange) {
			items.push(
				createCalendarItem({
					id: `task:${task.id}:range`,
					title: task.title,
					startAt: task.start_at!,
					endAt: task.due_at,
					allDay: false,
					timezone: null,
					projectId: task.project_id,
					projectName: projectNameMap.get(task.project_id) ?? null,
					taskId: task.id,
					eventId: null,
					itemType: 'task',
					itemKind: 'range',
					stateKey: task.state_key,
					source: 'internal',
					displayTimezone: timezone
				})
			);
			continue;
		}

		if (hasStart && task.start_at) {
			items.push(
				createCalendarItem({
					id: `task:${task.id}:start`,
					title: `Start: ${task.title}`,
					startAt: task.start_at,
					endAt: new Date(
						parseISO(task.start_at).getTime() + 30 * 60 * 1000
					).toISOString(),
					allDay: false,
					timezone: null,
					projectId: task.project_id,
					projectName: projectNameMap.get(task.project_id) ?? null,
					taskId: task.id,
					eventId: null,
					itemType: 'task',
					itemKind: 'start',
					stateKey: task.state_key,
					source: 'internal',
					displayTimezone: timezone
				})
			);
		}

		if (hasDue && task.due_at) {
			const due = parseISO(task.due_at);
			items.push(
				createCalendarItem({
					id: `task:${task.id}:due`,
					title: `Due: ${task.title}`,
					startAt: new Date(due.getTime() - 30 * 60 * 1000).toISOString(),
					endAt: task.due_at,
					allDay: false,
					timezone: null,
					projectId: task.project_id,
					projectName: projectNameMap.get(task.project_id) ?? null,
					taskId: task.id,
					eventId: null,
					itemType: 'task',
					itemKind: 'due',
					stateKey: task.state_key,
					source: 'internal',
					displayTimezone: timezone
				})
			);
		}
	}

	return items;
}

// ============================================================================
// TASK CATEGORIZATION UTILITIES
// ============================================================================

/**
 * Categorize tasks by time, status, and work mode
 * Uses 7-day windows per PROJECT_CONTEXT_ENRICHMENT_SPEC.md
 */
export function categorizeTasks(
	tasks: OntoTask[],
	briefDate: string,
	timezone: string
): CategorizedTasks {
	const now = new Date();
	const cutoff24h = subHours(now, 24); // For recently completed
	const cutoff7d = subDays(now, 7); // For recently updated (per spec)
	const todayStr = briefDate; // yyyy-MM-dd (user-local date)
	// Calculate week end date (7 days from today) in user's timezone
	const weekEndStr = addDaysToLocalDate(todayStr, 7, timezone);

	// Time-based categorization
	const todaysTasks: OntoTask[] = [];
	const overdueTasks: OntoTask[] = [];
	const upcomingTasks: OntoTask[] = [];
	const recentlyCompleted: OntoTask[] = [];

	// Status-based
	const blockedTasks: OntoTask[] = [];
	const inProgressTasks: OntoTask[] = [];
	const staleInProgressTasks: OntoTask[] = [];

	// Work mode categories
	const executeTasks: OntoTask[] = [];
	const createTasks: OntoTask[] = [];
	const refineTasks: OntoTask[] = [];
	const researchTasks: OntoTask[] = [];
	const reviewTasks: OntoTask[] = [];
	const coordinateTasks: OntoTask[] = [];
	const adminTasks: OntoTask[] = [];
	const planTasks: OntoTask[] = [];

	// Relationship-based (populated later via edges)
	const unblockingTasks: OntoTask[] = [];
	const recentlyUpdated: OntoTask[] = [];

	const taskSort = (a: OntoTask, b: OntoTask): number => {
		const priorityA = a.priority ?? Number.POSITIVE_INFINITY;
		const priorityB = b.priority ?? Number.POSITIVE_INFINITY;
		if (priorityA !== priorityB) return priorityA - priorityB;

		const dueA = a.due_at ? parseISO(a.due_at).getTime() : Number.POSITIVE_INFINITY;
		const dueB = b.due_at ? parseISO(b.due_at).getTime() : Number.POSITIVE_INFINITY;
		if (dueA !== dueB) return dueA - dueB;

		return a.title.localeCompare(b.title);
	};

	const recentlyCompletedSort = (a: OntoTask, b: OntoTask): number => {
		const completedA = parseMaybeDate(getTaskCompletionTimestamp(a))?.getTime() ?? 0;
		const completedB = parseMaybeDate(getTaskCompletionTimestamp(b))?.getTime() ?? 0;
		if (completedA !== completedB) return completedB - completedA;
		return taskSort(a, b);
	};

	for (const task of tasks) {
		const dueAt = task.due_at ? parseISO(task.due_at) : null;
		// A plain due date keeps the day it was set for, even from another timezone.
		const dueDateStr = dueAt
			? (task.due_date ??
				endOfDayCalendarDate(task.due_at!) ??
				formatInTimeZone(dueAt, timezone, 'yyyy-MM-dd'))
			: null;
		const startAt = task.start_at ? parseISO(task.start_at) : null;
		const startDateStr = startAt ? formatInTimeZone(startAt, timezone, 'yyyy-MM-dd') : null;
		const updatedAt = parseMaybeDate(task.updated_at);
		const state = task.state_key;

		if (state === 'done') {
			const completedAt = parseMaybeDate(getTaskCompletionTimestamp(task));
			if (completedAt && completedAt >= cutoff24h) {
				recentlyCompleted.push(task);
			}
			continue;
		}

		if (isTaskCompleteOrCancelled(task)) {
			continue;
		}

		if (state === 'blocked') {
			blockedTasks.push(task);
			continue;
		}

		if (state === 'in_progress') {
			inProgressTasks.push(task);
			if (updatedAt && updatedAt <= cutoff7d) {
				staleInProgressTasks.push(task);
			}
		}

		// Recently updated (last 7 days, per PROJECT_CONTEXT_ENRICHMENT_SPEC.md)
		if (updatedAt && updatedAt >= cutoff7d) {
			recentlyUpdated.push(task);
		}

		// Time-based
		if (dueDateStr || startDateStr) {
			// Check overdue first (only for tasks with due dates)
			if (dueDateStr && dueDateStr < todayStr) {
				overdueTasks.push(task);
			} else if (dueDateStr === todayStr || startDateStr === todayStr) {
				todaysTasks.push(task);
			} else {
				// Upcoming: due_at in next 7 days OR start_at in next 7 days (per spec)
				const isDueUpcoming =
					dueDateStr && dueDateStr > todayStr && dueDateStr <= weekEndStr;
				const isStartUpcoming =
					startDateStr && startDateStr >= todayStr && startDateStr <= weekEndStr;
				if (isDueUpcoming || isStartUpcoming) {
					upcomingTasks.push(task);
				}
			}
		}

		// Work mode categorization (based on type_key)
		const typeKey = task.type_key || '';
		if (typeKey.startsWith('task.execute') || typeKey.includes('action')) {
			executeTasks.push(task);
		} else if (typeKey.startsWith('task.create') || typeKey.includes('produce')) {
			createTasks.push(task);
		} else if (
			typeKey.startsWith('task.refine') ||
			typeKey.includes('edit') ||
			typeKey.includes('improve')
		) {
			refineTasks.push(task);
		} else if (
			typeKey.startsWith('task.research') ||
			typeKey.includes('learn') ||
			typeKey.includes('discover')
		) {
			researchTasks.push(task);
		} else if (
			typeKey.startsWith('task.review') ||
			typeKey.includes('feedback') ||
			typeKey.includes('assess')
		) {
			reviewTasks.push(task);
		} else if (
			typeKey.startsWith('task.coordinate') ||
			typeKey.includes('discuss') ||
			typeKey.includes('meeting')
		) {
			coordinateTasks.push(task);
		} else if (
			typeKey.startsWith('task.admin') ||
			typeKey.includes('setup') ||
			typeKey.includes('config')
		) {
			adminTasks.push(task);
		} else if (
			typeKey.startsWith('task.plan') ||
			typeKey.includes('strategy') ||
			typeKey.includes('define')
		) {
			planTasks.push(task);
		}
	}

	// Sort for "Recent Updates" per spec: updated_at desc
	const recentUpdatedSort = (a: OntoTask, b: OntoTask): number => {
		return parseISO(b.updated_at).getTime() - parseISO(a.updated_at).getTime();
	};

	// Sort for "Upcoming" per spec: earliest due_at/start_at, then updated_at desc
	const upcomingSort = (a: OntoTask, b: OntoTask): number => {
		// Get earliest date (due or start) for each task
		const aEarliest = Math.min(
			a.due_at ? parseISO(a.due_at).getTime() : Number.POSITIVE_INFINITY,
			a.start_at ? parseISO(a.start_at).getTime() : Number.POSITIVE_INFINITY
		);
		const bEarliest = Math.min(
			b.due_at ? parseISO(b.due_at).getTime() : Number.POSITIVE_INFINITY,
			b.start_at ? parseISO(b.start_at).getTime() : Number.POSITIVE_INFINITY
		);
		if (aEarliest !== bEarliest) return aEarliest - bEarliest;
		// Tie-breaker: updated_at desc
		return parseISO(b.updated_at).getTime() - parseISO(a.updated_at).getTime();
	};

	return {
		todaysTasks: todaysTasks.sort(taskSort),
		overdueTasks: overdueTasks.sort(taskSort),
		upcomingTasks: upcomingTasks.sort(upcomingSort),
		recentlyCompleted: recentlyCompleted.sort(recentlyCompletedSort),
		blockedTasks: blockedTasks.sort(taskSort),
		inProgressTasks: inProgressTasks.sort(taskSort),
		staleInProgressTasks: staleInProgressTasks.sort(taskSort),
		executeTasks: executeTasks.sort(taskSort),
		createTasks: createTasks.sort(taskSort),
		refineTasks: refineTasks.sort(taskSort),
		researchTasks: researchTasks.sort(taskSort),
		reviewTasks: reviewTasks.sort(taskSort),
		coordinateTasks: coordinateTasks.sort(taskSort),
		adminTasks: adminTasks.sort(taskSort),
		planTasks: planTasks.sort(taskSort),
		unblockingTasks, // Will be populated later
		recentlyUpdated: recentlyUpdated.sort(recentUpdatedSort)
	};
}

/**
 * Get work mode from task type_key
 */
export function getWorkMode(typeKey: string | null): string | null {
	if (!typeKey) return null;
	const key = typeKey.toLowerCase();
	if (key.startsWith('task.execute') || key.includes('action')) return 'execute';
	if (key.startsWith('task.create') || key.includes('produce')) return 'create';
	if (key.startsWith('task.refine') || key.includes('edit') || key.includes('improve'))
		return 'refine';
	if (key.startsWith('task.research') || key.includes('learn') || key.includes('discover'))
		return 'research';
	if (key.startsWith('task.review') || key.includes('feedback') || key.includes('assess'))
		return 'review';
	if (key.startsWith('task.coordinate') || key.includes('discuss') || key.includes('meeting'))
		return 'coordinate';
	if (key.startsWith('task.admin') || key.includes('setup') || key.includes('config'))
		return 'admin';
	if (key.startsWith('task.plan') || key.includes('strategy') || key.includes('define'))
		return 'plan';
	return null;
}

/**
 * Build a project visibility filter that tolerates migration-era data.
 *
 * Some older ontology projects still store `created_by` as the auth user id
 * instead of the canonical actor id, and some are missing owner membership rows.
 * The brief loader must include both shapes until the data is fully reconciled.
 */
export function buildProjectAccessFilter(params: {
	actorId: string;
	userId: string;
	memberProjectIds: Iterable<string>;
}): string {
	const memberProjectIds = Array.from(
		new Set(Array.from(params.memberProjectIds).filter((id): id is string => Boolean(id)))
	);
	const filters = [`created_by.eq.${params.actorId}`, `created_by.eq.${params.userId}`];

	if (memberProjectIds.length > 0) {
		filters.push(`id.in.(${memberProjectIds.join(',')})`);
	}

	return filters.join(',');
}

/**
 * Find accessible owned projects that still lack an owner membership row.
 * This self-heals migration seams the next time the brief worker touches them.
 */
export function findMissingOwnerMembershipProjectIds(params: {
	projects: Array<Pick<OntoProject, 'id' | 'created_by'>>;
	actorId: string;
	userId: string;
	memberProjectIds: Iterable<string>;
}): string[] {
	const memberProjectIds = new Set(
		Array.from(params.memberProjectIds).filter((id): id is string => Boolean(id))
	);

	return params.projects
		.filter((project) => {
			if (!project?.id || memberProjectIds.has(project.id)) {
				return false;
			}

			return project.created_by === params.actorId || project.created_by === params.userId;
		})
		.map((project) => project.id);
}

/**
 * Tasks in shared projects that are someone else's work (not in `readerTasks`).
 * Empty when no project was narrowed to the reader.
 */
export function collectOthersTaskIds(
	projectsData: Array<Pick<OntoProjectWithRelations, 'tasks' | 'readerTasks'>>
): Set<string> {
	const ids = new Set<string>();
	for (const data of projectsData) {
		if (!data.readerTasks) continue;
		const readerIds = new Set(data.readerTasks.map((task) => task.id));
		for (const task of data.tasks) {
			if (!readerIds.has(task.id)) ids.add(task.id);
		}
	}
	return ids;
}

// ============================================================================
// GOAL PROGRESS UTILITIES
// ============================================================================

function getGoalTargetStatus(
	goal: OntoGoal,
	todayStr: string,
	timezone: string
): {
	targetDate: string | null;
	targetDaysAway: number | null;
	status: 'on_track' | 'at_risk' | 'behind';
} {
	if (!goal.target_date) {
		return { targetDate: null, targetDaysAway: null, status: 'on_track' };
	}

	const targetDate = formatInTimeZone(parseISO(goal.target_date), timezone, 'yyyy-MM-dd');
	const today = parseISO(`${todayStr}T12:00:00`);
	const targetDay = parseISO(`${targetDate}T12:00:00`);
	const targetDaysAway = differenceInDays(targetDay, today);

	let status: 'on_track' | 'at_risk' | 'behind';
	if (targetDaysAway < 0) {
		status = 'behind';
	} else if (targetDaysAway <= 7) {
		status = 'at_risk';
	} else {
		status = 'on_track';
	}

	return { targetDate, targetDaysAway, status };
}

/**
 * Calculate goal progress from supporting tasks via edges
 */
export function calculateGoalProgress(
	goal: OntoGoal,
	edges: OntoEdge[],
	allTasks: OntoTask[],
	todayStr: string,
	timezone: string
): GoalProgress {
	// Find tasks that support this goal (task -[supports_goal]-> goal)
	const supportingEdges = edges.filter(
		(e) => e.dst_id === goal.id && e.rel === 'supports_goal' && e.src_kind === 'task'
	);

	const contributingTaskIds = new Set(supportingEdges.map((e) => e.src_id));
	const contributingTasks = allTasks.filter((t) => contributingTaskIds.has(t.id));

	const totalTasks = contributingTasks.length;
	const completedTasks = contributingTasks.filter((t) => t.state_key === 'done').length;
	const { targetDate, targetDaysAway, status } = getGoalTargetStatus(goal, todayStr, timezone);

	return {
		goal,
		totalTasks,
		completedTasks,
		targetDate,
		targetDaysAway,
		status,
		contributingTasks
	};
}

/**
 * Get milestone status with risk assessment.
 *
 * Note: This function calculates days away using calendar dates in the user's timezone,
 * not absolute time differences. A milestone due "tomorrow" in the user's timezone
 * will show as 1 day away regardless of the exact hour.
 *
 * @param milestone - The milestone to check
 * @param project - The parent project
 * @param todayStr - Today's date as yyyy-MM-dd in user's timezone
 * @param timezone - The user's timezone
 */
export function getMilestoneStatus(
	milestone: OntoMilestone,
	project: OntoProject,
	todayStr: string,
	timezone: string
): MilestoneStatus {
	// Handle milestones without due dates
	if (!milestone.due_at) {
		return {
			milestone,
			daysAway: Infinity,
			isAtRisk: false,
			projectName: project.name
		};
	}

	// Format the milestone due date in user's timezone
	const dueDateStr =
		milestone.due_date ??
		endOfDayCalendarDate(milestone.due_at) ??
		formatInTimeZone(parseISO(milestone.due_at), timezone, 'yyyy-MM-dd');

	// Calculate days away using date strings to avoid timezone confusion
	// This gives calendar day difference, not 24-hour periods
	const today = parseISO(`${todayStr}T12:00:00`);
	const dueDay = parseISO(`${dueDateStr}T12:00:00`);
	const daysAway = differenceInDays(dueDay, today);

	const isAtRisk = daysAway <= 7 && milestone.state_key !== 'completed';

	return {
		milestone,
		daysAway,
		isAtRisk,
		projectName: project.name
	};
}

function formatMilestoneDueDistance(daysAway: number): string {
	if (daysAway >= 0) {
		return `${daysAway}d`;
	}
	return `${Math.abs(daysAway)}d overdue`;
}

/**
 * `stable` swaps the day count for upcoming / today / overdue: the same milestone
 * then reads the same every day until it is due or late (the write-up fingerprint).
 */
function formatMilestoneForBrief(
	milestone: OntoMilestone,
	briefDate: string,
	timezone: string,
	options: { stable?: boolean } = {}
): string | null {
	if (!milestone.due_at) return milestone.title || null;

	const dueDate = parseISO(milestone.due_at);
	if (Number.isNaN(dueDate.getTime())) return milestone.title || null;

	const dueDateStr = formatInTimeZone(dueDate, timezone, 'yyyy-MM-dd');
	const today = parseISO(`${briefDate}T12:00:00`);
	const dueDay = parseISO(`${dueDateStr}T12:00:00`);
	const daysAway = differenceInDays(dueDay, today);
	const dueLabel = formatInTimeZone(dueDate, timezone, 'MMM d');
	const distance = options.stable
		? daysAway < 0
			? 'overdue'
			: daysAway === 0
				? 'today'
				: 'upcoming'
		: formatMilestoneDueDistance(daysAway);

	return `${milestone.title} — due ${dueLabel} (${distance})`;
}

/**
 * Newest created / updated / completed stamp across everything loaded for a project.
 * Activity-log rows are left out on purpose: they are a 24-hour window, so counting
 * them would move this stamp the day after a change with nothing new having happened.
 */
export function getProjectLastChangedAt(
	data: Pick<
		OntoProjectWithRelations,
		'tasks' | 'goals' | 'plans' | 'milestones' | 'risks' | 'documents' | 'requirements'
	>
): string | null {
	let latestMs = Number.NEGATIVE_INFINITY;
	const consider = (entity: {
		updated_at?: string | null;
		created_at?: string | null;
		completed_at?: string | null;
	}) => {
		for (const stamp of [entity.updated_at, entity.created_at, entity.completed_at]) {
			const parsed = parseMaybeDate(stamp);
			if (parsed && parsed.getTime() > latestMs) latestMs = parsed.getTime();
		}
	};

	for (const entities of [
		data.tasks,
		data.goals,
		data.plans,
		data.milestones,
		data.risks,
		data.documents,
		data.requirements
	]) {
		for (const entity of entities ?? []) consider(entity);
	}

	return Number.isFinite(latestMs) ? new Date(latestMs).toISOString() : null;
}

/**
 * Find unblocking tasks (tasks that, when completed, unblock others)
 */
export function findUnblockingTasks(tasks: OntoTask[], edges: OntoEdge[]): UnblockingTask[] {
	const unblockingTasks: UnblockingTask[] = [];
	const taskMap = new Map(tasks.map((t) => [t.id, t]));

	// Find all dependency edges (task -[depends_on]-> task)
	const dependencyEdges = edges.filter(
		(e) => e.rel === 'depends_on' && e.src_kind === 'task' && e.dst_kind === 'task'
	);

	// Group by target (the task being depended on)
	const blockedByMap = new Map<string, string[]>();
	for (const edge of dependencyEdges) {
		const blockerTaskId = edge.dst_id;
		const blockedTaskId = edge.src_id;
		if (!blockedByMap.has(blockerTaskId)) {
			blockedByMap.set(blockerTaskId, []);
		}
		blockedByMap.get(blockerTaskId)!.push(blockedTaskId);
	}

	// Find incomplete tasks that block other tasks
	for (const [blockerTaskId, blockedTaskIds] of blockedByMap.entries()) {
		const blockerTask = taskMap.get(blockerTaskId);
		if (blockerTask && blockerTask.state_key !== 'done') {
			const blockedTasks = blockedTaskIds
				.map((id) => taskMap.get(id))
				.filter((t): t is OntoTask => t !== undefined);

			if (blockedTasks.length > 0) {
				unblockingTasks.push({
					task: blockerTask,
					blockedTasks
				});
			}
		}
	}

	// Sort by number of blocked tasks (most impact first)
	return unblockingTasks.sort((a, b) => b.blockedTasks.length - a.blockedTasks.length);
}

// ============================================================================
// RECENT UPDATES
// ============================================================================

const RECENT_CHANGE_WINDOW_DAYS = 7;

function parseMaybeDate(timestamp: string | null | undefined): Date | null {
	if (!timestamp) return null;
	const parsed = parseISO(timestamp);
	return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function isRecentTimestamp(
	timestamp: string | null | undefined,
	cutoff: Date
): timestamp is string {
	const parsed = parseMaybeDate(timestamp);
	return Boolean(parsed && parsed >= cutoff);
}

function getEntityChangedAt(entity: { updated_at?: string | null; created_at?: string | null }): {
	changedAt: string | null;
	source: 'updated_at' | 'created_at';
} {
	if (entity.updated_at) {
		return { changedAt: entity.updated_at, source: 'updated_at' };
	}
	return { changedAt: entity.created_at ?? null, source: 'created_at' };
}

function normalizeActivityEntityKind(entityType: string): ProjectRecentChangeKind | null {
	const normalized = entityType.replace(/^onto_/, '').replace(/s$/, '');
	switch (normalized) {
		case 'project':
		case 'task':
		case 'goal':
		case 'plan':
		case 'document':
		case 'milestone':
		case 'risk':
		case 'requirement':
		case 'event':
			return normalized;
		default:
			return null;
	}
}

function addRecentChange(
	changes: ProjectRecentChange[],
	seen: Set<string>,
	change: ProjectRecentChange
): void {
	const key = `${change.kind}:${change.id}:${change.action}`;
	if (seen.has(key)) return;
	seen.add(key);
	changes.push(change);
}

function truncateRecentChangeTitle(title: string): string {
	const trimmed = title.trim();
	if (!trimmed) return 'Untitled';
	return trimmed.length > 120 ? `${trimmed.slice(0, 117)}...` : trimmed;
}

function buildCurrentEntityNames(project: OntoProjectWithRelations): Map<string, string> {
	const names = new Map<string, string>();
	const add = (id: string | null | undefined, name: string | null | undefined) => {
		const trimmed = name?.trim();
		if (id && trimmed) names.set(id, trimmed);
	};
	add(project.project.id, project.project.name);
	for (const task of project.tasks) add(task.id, task.title);
	for (const doc of project.documents) add(doc.id, doc.title);
	for (const goal of project.goals) add(goal.id, goal.name);
	for (const plan of project.plans) add(plan.id, plan.name);
	for (const milestone of project.milestones) add(milestone.id, milestone.title);
	for (const risk of project.risks) add(risk.id, risk.title);
	return names;
}

function buildProjectRecentChanges(params: {
	project: OntoProjectWithRelations;
	recentTasks: OntoTask[];
}): ProjectRecentChange[] {
	const cutoff = subDays(new Date(), RECENT_CHANGE_WINDOW_DAYS);
	const changes: ProjectRecentChange[] = [];
	const seen = new Set<string>();
	// A content-only edit logs no title; fall back to the record's current name, never its id.
	const currentNames = buildCurrentEntityNames(params.project);

	for (const log of params.project.activityLogs) {
		const kind = normalizeActivityEntityKind(log.entityType);
		if (!kind) continue;
		addRecentChange(changes, seen, {
			kind,
			id: log.entityId,
			title: truncateRecentChangeTitle(
				log.entityLabel ?? currentNames.get(log.entityId) ?? `Untitled ${kind}`
			),
			action: log.action,
			changedAt: log.createdAt,
			actorName: log.actorName,
			source: 'activity_log'
		});
	}

	for (const task of params.recentTasks) {
		const { changedAt, source } = getEntityChangedAt(task);
		if (!changedAt || !isRecentTimestamp(changedAt, cutoff)) continue;
		addRecentChange(changes, seen, {
			kind: 'task',
			id: task.id,
			title: truncateRecentChangeTitle(task.title),
			action: source === 'created_at' ? 'created' : 'updated',
			changedAt,
			actorName: null,
			source
		});
	}

	for (const goal of params.project.goals) {
		const { changedAt, source } = getEntityChangedAt(goal);
		if (!changedAt || !isRecentTimestamp(changedAt, cutoff)) continue;
		addRecentChange(changes, seen, {
			kind: 'goal',
			id: goal.id,
			title: truncateRecentChangeTitle(goal.name),
			action: source === 'created_at' ? 'created' : 'updated',
			changedAt,
			actorName: null,
			source
		});
	}

	for (const plan of params.project.plans) {
		const { changedAt, source } = getEntityChangedAt(plan);
		if (!changedAt || !isRecentTimestamp(changedAt, cutoff)) continue;
		addRecentChange(changes, seen, {
			kind: 'plan',
			id: plan.id,
			title: truncateRecentChangeTitle(plan.name ?? 'Plan'),
			action: source === 'created_at' ? 'created' : 'updated',
			changedAt,
			actorName: null,
			source
		});
	}

	for (const document of params.project.documents) {
		const { changedAt, source } = getEntityChangedAt(document);
		if (!changedAt || !isRecentTimestamp(changedAt, cutoff)) continue;
		addRecentChange(changes, seen, {
			kind: 'document',
			id: document.id,
			title: truncateRecentChangeTitle(document.title || document.description || 'Document'),
			action: source === 'created_at' ? 'created' : 'updated',
			changedAt,
			actorName: null,
			source
		});
	}

	return changes
		.sort((a, b) => parseISO(b.changedAt).getTime() - parseISO(a.changedAt).getTime())
		.slice(0, 10);
}

/**
 * Get recent updates across all entity types
 */
export function getRecentUpdates(
	data: OntoProjectWithRelations,
	hoursAgo: number = 24
): RecentUpdates {
	const cutoff = subHours(new Date(), hoursAgo);
	const recentTasks = data.tasks.filter((t) => parseISO(t.updated_at) >= cutoff);
	const recentTaskIds = new Set(recentTasks.map((t) => t.id));

	return {
		tasks: recentTasks,
		// Goals may have updated_at in newer rows; fall back to created_at or supporting task activity.
		goals: data.goals.filter((g) => {
			if (isRecentTimestamp(g.updated_at, cutoff)) return true;
			if (parseISO(g.created_at) >= cutoff) return true;
			return data.edges.some(
				(e) =>
					e.rel === 'supports_goal' &&
					e.src_kind === 'task' &&
					e.dst_kind === 'goal' &&
					e.dst_id === g.id &&
					recentTaskIds.has(e.src_id)
			);
		}),
		documents: data.documents.filter((d) => parseISO(d.updated_at) >= cutoff),
		plans: data.plans.filter((p) => parseISO(p.updated_at) >= cutoff)
	};
}

// ============================================================================
// ACTIVITY LOG UTILITIES
// ============================================================================

const ACTIVITY_WINDOW_HOURS = 24;
const ACTIVITY_LOG_LIMIT = 200;
const ACTIVITY_PER_PROJECT_LIMIT = 8;

// Actions that are meaningful for the daily brief (reduces noise)
const MEANINGFUL_ACTIONS = [
	'created',
	'completed',
	'updated',
	'blocked',
	'unblocked',
	'state_changed',
	'priority_changed',
	'assigned',
	'unassigned',
	'moved',
	'archived',
	'restored'
] as const;

function resolveActivityEntityLabel(log: {
	before_data: unknown;
	after_data: unknown;
}): string | null {
	const data = (
		typeof log.after_data === 'object' && log.after_data !== null
			? log.after_data
			: typeof log.before_data === 'object' && log.before_data !== null
				? log.before_data
				: null
	) as Record<string, unknown> | null;

	if (!data) return null;

	const label =
		(typeof data.title === 'string' && data.title.trim()) ||
		(typeof data.name === 'string' && data.name.trim()) ||
		(typeof data.text === 'string' && data.text.trim()) ||
		(typeof data.description === 'string' && data.description.trim())
			? data.title || data.name || data.text || data.description
			: null;

	if (typeof label !== 'string') return null;

	const trimmed = label.trim();
	if (!trimmed) return null;
	if (trimmed.length > 120) {
		return `${trimmed.slice(0, 117)}...`;
	}
	return trimmed;
}

function resolveActorDisplayName(
	actor: { name: string | null; email: string | null } | null,
	fallback: string
): string {
	if (actor?.name?.trim()) return actor.name.trim();
	if (actor?.email?.trim()) return actor.email.trim();
	return fallback;
}

// ============================================================================
// MAIN DATA LOADER CLASS
// ============================================================================

export class OntologyBriefDataLoader {
	constructor(private supabase: TypedSupabaseClient) {}

	/**
	 * Load all ontology data for a user for brief generation
	 */
	async loadUserOntologyData(
		userId: string,
		actorId: string,
		briefDate: Date,
		timezone: string
	): Promise<OntoProjectWithRelations[]> {
		console.log('[OntologyBriefDataLoader] Loading data for user:', userId, 'actor:', actorId);

		// Fetch all active projects the actor can access (owned + shared)
		const { data: memberRows, error: memberError } = await this.supabase
			.from('onto_project_members')
			.select('project_id')
			.eq('actor_id', actorId)
			.is('removed_at', null);

		if (memberError) {
			console.error(
				'[OntologyBriefDataLoader] Error loading project memberships:',
				memberError
			);
			throw new Error(`Failed to load project memberships: ${memberError.message}`);
		}

		const memberProjectIds = (memberRows || [])
			.map((row) => row.project_id)
			.filter((id): id is string => Boolean(id));

		if (memberProjectIds.length === 0) {
			console.log(
				'[OntologyBriefDataLoader] No membership rows found, falling back to owned project lookup'
			);
		}

		const projectAccessFilter = buildProjectAccessFilter({
			actorId,
			userId,
			memberProjectIds
		});
		const { data: projectsData, error: projectsError } = await this.supabase
			.from('onto_projects')
			.select(
				'id, name, kind, state_key, type_key, description, next_step_short, next_step_long, created_at, updated_at, created_by'
			)
			.or(projectAccessFilter)
			.in('state_key', ['planning', 'active'])
			.is('deleted_at', null)
			.is('archived_at', null)
			.order('updated_at', { ascending: false });

		if (projectsError) {
			console.error('[OntologyBriefDataLoader] Error loading projects:', projectsError);
			throw new Error(`Failed to load projects: ${projectsError.message}`);
		}

		const projects = (projectsData || []) as OntoProject[];

		if (projects.length === 0) {
			console.log('[OntologyBriefDataLoader] No active projects found');
			return [];
		}

		const missingOwnerMembershipProjectIds = findMissingOwnerMembershipProjectIds({
			projects,
			actorId,
			userId,
			memberProjectIds
		});

		if (missingOwnerMembershipProjectIds.length > 0) {
			const { error: membershipRepairError } = await this.supabase
				.from('onto_project_members')
				.upsert(
					missingOwnerMembershipProjectIds.map((projectId) => ({
						project_id: projectId,
						actor_id: actorId,
						role_key: 'owner',
						access: 'admin',
						added_by_actor_id: actorId,
						removed_at: null,
						removed_by_actor_id: null
					})),
					{ onConflict: 'project_id,actor_id' }
				);

			if (membershipRepairError) {
				console.warn(
					'[OntologyBriefDataLoader] Failed to reconcile owner memberships:',
					membershipRepairError
				);
			} else {
				console.log(
					`[OntologyBriefDataLoader] Reconciled ${missingOwnerMembershipProjectIds.length} missing owner membership(s)`
				);
			}
		}

		const projectIds = projects.map((p) => p.id);
		const projectsById = new Map(projects.map((project) => [project.id, project]));

		// Load recent project activity logs (last 24h)
		// Filter to meaningful actions only to reduce noise in briefs
		const activityCutoff = subHours(new Date(), ACTIVITY_WINDOW_HOURS).toISOString();
		const { data: activityLogs, error: activityError } = await this.supabase
			.from('onto_project_logs')
			.select(
				'id, project_id, entity_type, entity_id, action, before_data, after_data, created_at, changed_by_actor_id, changed_by, external_agent_caller_id'
			)
			.in('project_id', projectIds)
			.in('action', MEANINGFUL_ACTIONS)
			.gte('created_at', activityCutoff)
			.order('created_at', { ascending: false })
			.limit(ACTIVITY_LOG_LIMIT);

		if (activityError) {
			console.warn(
				'[OntologyBriefDataLoader] Error loading project activity logs:',
				activityError
			);
		}

		const activityLogRows = (activityLogs || []) as Array<{
			project_id: string;
			entity_type: string;
			entity_id: string;
			action: string;
			before_data: unknown;
			after_data: unknown;
			created_at: string;
			changed_by_actor_id: string | null;
			changed_by: string;
			external_agent_caller_id: string | null;
		}>;

		const actorIds = Array.from(
			new Set(
				activityLogRows
					.map((log) => log.changed_by_actor_id)
					.filter((id): id is string => Boolean(id))
			)
		);

		const actorsById = new Map<
			string,
			{ name: string | null; email: string | null; user_id: string | null }
		>();

		if (actorIds.length > 0) {
			const { data: actors, error: actorError } = await this.supabase
				.from('onto_actors')
				.select('id, name, email, user_id')
				.in('id', actorIds);

			if (actorError) {
				console.warn(
					'[OntologyBriefDataLoader] Error loading activity actors:',
					actorError
				);
			} else {
				for (const actor of actors || []) {
					actorsById.set(actor.id, {
						name: actor.name,
						email: actor.email,
						user_id: actor.user_id
					});
				}
			}
		}

		const userIdsForActors = Array.from(
			new Set(
				activityLogRows
					.filter((log) => !log.changed_by_actor_id && log.changed_by)
					.map((log) => log.changed_by)
			)
		);

		if (userIdsForActors.length > 0) {
			const { data: actorByUser, error: actorByUserError } = await this.supabase
				.from('onto_actors')
				.select('id, name, email, user_id')
				.in('user_id', userIdsForActors);

			if (actorByUserError) {
				console.warn(
					'[OntologyBriefDataLoader] Error loading activity actors by user:',
					actorByUserError
				);
			} else {
				for (const actor of actorByUser || []) {
					if (actor.user_id && !actorsById.has(actor.id)) {
						actorsById.set(actor.id, {
							name: actor.name,
							email: actor.email,
							user_id: actor.user_id
						});
					}
				}
			}
		}

		const actorByUserId = new Map<string, { name: string | null; email: string | null }>();
		for (const actor of actorsById.values()) {
			if (actor.user_id) {
				actorByUserId.set(actor.user_id, {
					name: actor.name,
					email: actor.email
				});
			}
		}

		// Agent edits are signed with the caller; name them "Your Codex" instead of crediting the owner.
		const agentCallerIds = Array.from(
			new Set(
				activityLogRows
					.map((log) => log.external_agent_caller_id)
					.filter((id): id is string => Boolean(id))
			)
		);
		const agentCallersById = new Map<string, OthersActivityCaller>();
		if (agentCallerIds.length > 0) {
			const { data: callerRows, error: callerError } = await this.supabase
				.from('external_agent_callers')
				.select('id, user_id, provider, metadata')
				.in('id', agentCallerIds);
			if (callerError) {
				console.warn(
					'[OntologyBriefDataLoader] Error loading activity agent callers:',
					callerError
				);
			}
			for (const caller of callerRows ?? []) agentCallersById.set(caller.id, caller);
		}

		const activityByProject = new Map<string, ProjectActivityEntry[]>();
		for (const log of activityLogRows) {
			const project = projectsById.get(log.project_id);
			if (!project) continue;

			const actor =
				(log.changed_by_actor_id && actorsById.get(log.changed_by_actor_id)) ||
				actorByUserId.get(log.changed_by) ||
				null;
			const agentCaller = log.external_agent_caller_id
				? agentCallersById.get(log.external_agent_caller_id)
				: undefined;
			const agentOwnerUserId = agentCaller?.user_id ?? log.changed_by;

			const entry: ProjectActivityEntry = {
				projectId: log.project_id,
				projectName: project.name || 'Untitled Project',
				isShared: !isProjectOwnedByReader(project.created_by, { actorId, userId }),
				actorId: log.changed_by_actor_id,
				actorName: log.external_agent_caller_id
					? formatAgentLabel({
							caller: agentCaller ?? { provider: null, metadata: null },
							isYours: agentOwnerUserId === userId,
							ownerName: actorByUserId.get(agentOwnerUserId)?.name ?? null
						})
					: resolveActorDisplayName(actor, 'Someone'),
				// The log has no 'completed' action; finishing is an update whose state moved to done.
				action: classifyLogChange(log) === 'finished' ? 'completed' : log.action,
				entityType: log.entity_type,
				entityId: log.entity_id,
				entityLabel: resolveActivityEntityLabel(log),
				createdAt: log.created_at
			};

			const list = activityByProject.get(log.project_id) ?? [];
			if (list.length >= ACTIVITY_PER_PROJECT_LIMIT) continue;
			list.push(entry);
			activityByProject.set(log.project_id, list);
		}

		// Load all entities in parallel with timing
		const queryStartTime = Date.now();
		const [
			tasksResult,
			goalsResult,
			plansResult,
			milestonesResult,
			risksResult,
			documentsResult,
			startHereDocsResult,
			requirementsResult,
			edgesResult
		] = await Promise.all([
			this.supabase
				.from('onto_tasks')
				.select(
					'id, title, project_id, state_key, type_key, priority, due_at, start_at, due_date, start_date, description, completed_at, updated_at, created_at, created_by'
				)
				.in('project_id', projectIds)
				.is('deleted_at', null)
				// task_state is todo | in_progress | blocked | done. A filter on
				// 'cancelled'/'archived' (2026-07-06) made Postgres reject the
				// whole query (22P02), so every brief from July to 2026-09-25
				// loaded zero tasks. Archival is archived_at, filtered above.
				.is('archived_at', null),
			this.supabase
				.from('onto_goals')
				.select(
					'id, name, project_id, state_key, created_at, target_date, description, updated_at, completed_at, type_key'
				)
				.in('project_id', projectIds)
				.is('deleted_at', null)
				.is('archived_at', null),
			this.supabase
				.from('onto_plans')
				.select(
					'id, project_id, name, state_key, type_key, description, created_at, updated_at, facet_context, facet_scale, facet_stage'
				)
				.in('project_id', projectIds)
				.is('deleted_at', null)
				.is('archived_at', null),
			this.supabase
				.from('onto_milestones')
				.select(
					'id, project_id, title, due_at, due_date, state_key, created_at, description, updated_at, completed_at, type_key'
				)
				.in('project_id', projectIds)
				.is('deleted_at', null)
				.is('archived_at', null)
				.not('state_key', 'in', '(completed,missed)'), // Only fetch active milestones
			this.supabase
				.from('onto_risks')
				.select(
					'id, project_id, title, impact, state_key, created_at, updated_at, probability, content, type_key'
				)
				.in('project_id', projectIds)
				.is('deleted_at', null)
				.is('archived_at', null),
			this.supabase
				.from('onto_documents')
				.select(
					'id, project_id, title, description, state_key, type_key, created_at, updated_at'
				)
				.in('project_id', projectIds)
				.is('deleted_at', null)
				.is('archived_at', null),
			// START HERE candidates without bodies: one body per project is read
			// below, after the pick.
			this.supabase
				.from('onto_documents')
				.select('id, project_id, title, props, created_at, updated_at')
				.in('project_id', projectIds)
				.eq('type_key', START_HERE_DOCUMENT_TYPE_KEY)
				.is('deleted_at', null)
				.is('archived_at', null),
			this.supabase
				.from('onto_requirements')
				.select('id, project_id, text, created_at, updated_at, priority, type_key')
				.in('project_id', projectIds)
				.is('deleted_at', null),
			this.supabase
				.from('onto_edges')
				.select('id, project_id, src_id, dst_id, src_kind, dst_kind, rel')
				.in('project_id', projectIds)
		]);
		const queryDuration = Date.now() - queryStartTime;
		console.log(
			`[OntologyBriefDataLoader] Loaded ontology data in ${queryDuration}ms for ${projectIds.length} projects`
		);

		// Check for errors
		const errors = [
			{ name: 'tasks', error: tasksResult.error },
			{ name: 'goals', error: goalsResult.error },
			{ name: 'plans', error: plansResult.error },
			{ name: 'milestones', error: milestonesResult.error },
			{ name: 'risks', error: risksResult.error },
			{ name: 'documents', error: documentsResult.error },
			{ name: 'start_here_documents', error: startHereDocsResult.error },
			{ name: 'requirements', error: requirementsResult.error },
			{ name: 'edges', error: edgesResult.error }
		].filter((e) => e.error);

		if (errors.length > 0) {
			console.error('[OntologyBriefDataLoader] Errors loading entities:', errors);
			// Never write a brief from partial data: a failed task query once
			// shipped "no tasks scheduled" to every user for 11 weeks. Failing
			// hands the job to the brief queue's retry and error reporting.
			throw new Error(
				`Failed to load ontology entities for the brief: ${errors
					.map((entry) => `${entry.name} (${entry.error?.message ?? 'unknown error'})`)
					.join(', ')}`
			);
		}

		const tasks = (tasksResult.data || []) as OntoTask[];
		const goals = (goalsResult.data || []) as OntoGoal[];
		const plans = (plansResult.data || []) as OntoPlan[];
		const milestones = (milestonesResult.data || []) as OntoMilestone[];
		const risks = (risksResult.data || []) as OntoRisk[];
		const documents = (documentsResult.data || []) as OntoDocument[];
		const startHereRows = (startHereDocsResult.data || []) as Array<{
			id: string;
			project_id: string;
			title: string | null;
			props: unknown;
			created_at: string | null;
			updated_at: string | null;
		}>;
		const requirements = (requirementsResult.data || []) as OntoRequirement[];
		const edges = (edgesResult.data || []) as OntoEdge[];
		const startHereByProject = await this.loadStartHereContexts(startHereRows);
		// In projects someone else owns, only tasks assigned to the reader (or theirs and
		// unassigned) are their to-dos. The full list stays on `tasks` as context.
		const readerScope = await scopeTasksToReader({
			supabase: this.supabase,
			tasks,
			projects,
			reader: { actorId, userId },
			logLabel: '[OntologyBriefDataLoader]'
		});
		const readerTaskIds = new Set(readerScope.tasks.map((task) => task.id));

		console.log('[OntologyBriefDataLoader] Loaded entities:', {
			projects: projects.length,
			tasks: tasks.length,
			goals: goals.length,
			plans: plans.length,
			milestones: milestones.length,
			risks: risks.length,
			documents: documents.length,
			startHereDocuments: startHereByProject.size,
			requirements: requirements.length,
			edges: edges.length
		});

		const briefDateStr = formatInTimeZone(briefDate, timezone, 'yyyy-MM-dd');

		// Build project-specific data structures
		return projects.map((project) => {
			const projectTasks = tasks.filter((t) => t.project_id === project.id);
			const projectGoals = goals.filter((g) => g.project_id === project.id);
			const projectPlans = plans.filter((p) => p.project_id === project.id);
			const projectMilestones = milestones.filter((m) => m.project_id === project.id);
			const projectRisks = risks.filter((r) => r.project_id === project.id);
			const projectDocuments = documents.filter((d) => d.project_id === project.id);
			const projectRequirements = requirements.filter((r) => r.project_id === project.id);
			const projectEdges = edges.filter((e) => e.project_id === project.id);

			// Build computed relationships
			const taskDependencies = this.buildTaskDependencies(projectEdges);
			const goalProgress = this.buildGoalProgressMap(
				projectGoals,
				projectEdges,
				projectTasks,
				briefDateStr,
				timezone
			);
			const isShared = !isProjectOwnedByReader(project.created_by, { actorId, userId });
			const readerTasks = readerScope.scopedProjectIds.has(project.id)
				? projectTasks.filter((task) => readerTaskIds.has(task.id))
				: undefined;
			const projectActivityLogs = activityByProject.get(project.id) ?? [];
			const recentUpdates = getRecentUpdates({
				project,
				isShared,
				activityLogs: projectActivityLogs,
				startHere: startHereByProject.get(project.id) ?? null,
				tasks: projectTasks,
				goals: projectGoals,
				plans: projectPlans,
				milestones: projectMilestones,
				risks: projectRisks,
				documents: projectDocuments,
				requirements: projectRequirements,
				edges: projectEdges,
				taskDependencies,
				goalProgress,
				recentUpdates: { tasks: [], goals: [], documents: [] }
			});

			return {
				project,
				isShared,
				activityLogs: projectActivityLogs,
				startHere: startHereByProject.get(project.id) ?? null,
				tasks: projectTasks,
				...(readerTasks ? { readerTasks } : {}),
				goals: projectGoals,
				plans: projectPlans,
				milestones: projectMilestones,
				risks: projectRisks,
				documents: projectDocuments,
				requirements: projectRequirements,
				edges: projectEdges,
				taskDependencies,
				goalProgress,
				recentUpdates
			};
		});
	}

	/**
	 * Pick one START HERE per project from body-less candidates, then read only
	 * the picked bodies in one query.
	 *
	 * The pick runs without `content`, so `isExplicitStartHereDocument` sees only
	 * `props.origin` and the title, not a `# START HERE` first line; anything
	 * else falls back to the newest candidate. Only a handful of prod projects
	 * (6 on 2026-11-05) have more than one candidate, so that is acceptable.
	 */
	private async loadStartHereContexts(
		candidates: Array<{
			id: string;
			project_id: string;
			title: string | null;
			props: unknown;
			created_at: string | null;
			updated_at: string | null;
		}>
	): Promise<Map<string, ProjectStartHereContext>> {
		const byProject = new Map<string, typeof candidates>();
		for (const row of candidates) {
			if (!row.project_id) continue;
			const rows = byProject.get(row.project_id) ?? [];
			rows.push(row);
			byProject.set(row.project_id, rows);
		}
		const picked: typeof candidates = [];
		for (const rows of byProject.values()) {
			const row = pickProjectStartHereDocument(rows);
			if (row) picked.push(row);
		}

		const contexts = new Map<string, ProjectStartHereContext>();
		if (picked.length === 0) return contexts;

		const { data, error } = await this.supabase
			.from('onto_documents')
			.select('id, content')
			.in(
				'id',
				picked.map((row) => row.id)
			);
		if (error) {
			// Same rule as the entity queries: never write a brief from partial data.
			throw new Error(
				`Failed to load ontology entities for the brief: start_here_content (${error.message})`
			);
		}
		const contentById = new Map(
			(data ?? []).map((row) => [row.id, row.content as string | null])
		);

		for (const row of picked) {
			const context = buildBriefStartHereContext({
				id: row.id,
				title: row.title,
				content: contentById.get(row.id) ?? null,
				updated_at: row.updated_at
			});
			if (context) contexts.set(row.project_id, context);
		}
		return contexts;
	}

	async loadRecentlyPausedProjects(
		userId: string,
		actorId: string
	): Promise<ProjectPauseNotice[]> {
		const { data: memberRows, error: memberError } = await this.supabase
			.from('onto_project_members')
			.select('project_id')
			.eq('actor_id', actorId)
			.is('removed_at', null);

		if (memberError) {
			console.warn(
				'[OntologyBriefDataLoader] Error loading memberships for paused notices:',
				memberError
			);
			return [];
		}

		const memberProjectIds = (memberRows || [])
			.map((row) => row.project_id)
			.filter((id): id is string => Boolean(id));
		const projectAccessFilter = buildProjectAccessFilter({
			actorId,
			userId,
			memberProjectIds
		});

		const { data: pausedProjects, error: projectError } = await this.supabase
			.from('onto_projects')
			.select('id, name, state_key, updated_at, created_by')
			.or(projectAccessFilter)
			.eq('state_key', 'paused')
			.is('deleted_at', null)
			.is('archived_at', null);

		if (projectError) {
			console.warn('[OntologyBriefDataLoader] Error loading paused projects:', projectError);
			return [];
		}

		const projects = (pausedProjects || []) as Array<
			Pick<OntoProject, 'id' | 'name' | 'state_key' | 'updated_at' | 'created_by'>
		>;
		if (projects.length === 0) return [];

		const projectById = new Map(projects.map((project) => [project.id, project]));
		const cutoff = subHours(new Date(), ACTIVITY_WINDOW_HOURS).toISOString();
		const { data: logs, error: logError } = await this.supabase
			.from('onto_project_logs')
			.select('project_id, before_data, after_data, created_at, changed_by')
			.in(
				'project_id',
				projects.map((project) => project.id)
			)
			.eq('entity_type', 'project')
			.eq('action', 'updated')
			.gte('created_at', cutoff)
			.order('created_at', { ascending: false });

		if (logError) {
			console.warn('[OntologyBriefDataLoader] Error loading paused project logs:', logError);
			return [];
		}

		const getState = (value: unknown): string | null => {
			if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
			const state = (value as Record<string, unknown>).state_key;
			return typeof state === 'string' ? state : null;
		};

		const notices: ProjectPauseNotice[] = [];
		const seen = new Set<string>();
		for (const log of logs || []) {
			const project = log.project_id ? projectById.get(log.project_id) : null;
			if (!project || seen.has(project.id)) continue;

			const previousState = getState(log.before_data);
			const nextState = getState(log.after_data);
			if (nextState !== 'paused' || previousState === 'paused') continue;

			notices.push({
				projectId: project.id,
				projectName: project.name,
				pausedAt: log.created_at,
				actorName: typeof log.changed_by === 'string' ? log.changed_by : null,
				previousState
			});
			seen.add(project.id);
		}

		return notices;
	}

	/**
	 * Builder profiles: lines that people the user follows published since their last brief,
	 * plus the user's own drafted lines. Never throws; null when there is nothing to show.
	 */
	async loadBuilderFollowsBriefSection(
		userId: string,
		briefDate: string
	): Promise<BuilderFollowsBriefSection | null> {
		const client = this.supabase as unknown as BuilderFollowsBriefClient;
		const since = await resolveBuilderFollowsSince(client, userId, briefDate);
		return fetchBuilderFollowsBriefSection(client, userId, since);
	}

	/**
	 * "While you were away": what other people, their agents, and the user's own agents
	 * changed since the last brief. Never throws; null when nothing changed.
	 */
	loadOthersActivityBriefSection(
		userId: string,
		projectsData: OntoProjectWithRelations[],
		briefDate: string
	): Promise<OthersActivityBriefSection | null> {
		return fetchOthersActivityBriefSection(this.supabase, { userId, projectsData, briefDate });
	}

	/**
	 * Load compact calendar data for the daily brief.
	 *
	 * This intentionally loads a narrow, user-scoped 8-day window and returns capped
	 * visible rows plus counts. LLM prompts consume the counts and first few items,
	 * not a raw calendar dump.
	 */
	async loadCalendarBriefData(
		userId: string,
		actorId: string,
		projectsData: OntoProjectWithRelations[],
		briefDate: string,
		timezone: string
	): Promise<CalendarBriefSection> {
		const projectIds = projectsData.map((data) => data.project.id);
		const projectNameMap = new Map(
			projectsData.map((data) => [data.project.id, data.project.name || 'Untitled Project'])
		);
		const allTasks = projectsData.flatMap((data) => data.tasks);
		// Dates on someone else's tasks in a shared project are not the reader's day.
		const readerTasks = projectsData.flatMap((data) => data.readerTasks ?? data.tasks);
		const othersTaskIds = collectOthersTaskIds(projectsData);
		const taskProjectMap = new Map(
			allTasks.map((task) => [
				task.id,
				{
					projectId: task.project_id,
					projectName: projectNameMap.get(task.project_id) ?? 'Unknown Project'
				}
			])
		);

		const { todayStart, windowEnd } = getCalendarBriefWindow(briefDate, timezone);
		const windowStartIso = todayStart.toISOString();
		const windowEndIso = windowEnd.toISOString();
		const overlapFilter = `start_at.gte.${windowStartIso},end_at.gte.${windowStartIso}`;
		const legacyOverlapFilter = `event_start.gte.${windowStartIso},event_end.gte.${windowStartIso}`;
		const eventSelect = `
			id,
			title,
			start_at,
			end_at,
			all_day,
			timezone,
			project_id,
			owner_entity_type,
			owner_entity_id,
			state_key,
			type_key,
			props,
			external_link,
			sync_status,
			sync_error,
			last_synced_at,
			deleted_at,
			created_at,
			updated_at,
			onto_event_sync (
				id,
				event_id,
				external_calendar_id,
				user_id,
				provider,
				external_event_id,
				sync_status,
				sync_error,
				last_synced_at,
				sync_token,
				created_at,
				updated_at
			)
		`;

		const eventRows: OntoCalendarEventRow[] = [];

		const appendRows = (
			rows: unknown[] | null,
			error: { message?: string } | null,
			label: string
		) => {
			if (error) {
				console.warn(`[OntologyBriefDataLoader] Failed to load ${label}:`, error);
				return;
			}
			eventRows.push(...((rows ?? []) as OntoCalendarEventRow[]));
		};

		if (projectIds.length > 0) {
			const { data, error } = await this.supabase
				.from('onto_events')
				.select(eventSelect)
				.in('project_id', projectIds)
				.is('deleted_at', null)
				.lt('start_at', windowEndIso)
				.or(overlapFilter)
				.order('start_at', { ascending: true })
				.limit(CALENDAR_BRIEF_CAPS.QUERY_LIMIT);

			appendRows(data as unknown[] | null, error, 'project calendar events');
		}

		const { data: actorEvents, error: actorEventsError } = await this.supabase
			.from('onto_events')
			.select(eventSelect)
			.eq('owner_entity_type', 'actor')
			.eq('owner_entity_id', actorId)
			.is('deleted_at', null)
			.lt('start_at', windowEndIso)
			.or(overlapFilter)
			.order('start_at', { ascending: true })
			.limit(CALENDAR_BRIEF_CAPS.QUERY_LIMIT);

		appendRows(actorEvents as unknown[] | null, actorEventsError, 'actor calendar events');

		const { data: standaloneEvents, error: standaloneEventsError } = await this.supabase
			.from('onto_events')
			.select(eventSelect)
			.eq('owner_entity_type', 'standalone')
			.in('created_by', [actorId, userId])
			.is('deleted_at', null)
			.lt('start_at', windowEndIso)
			.or(overlapFilter)
			.order('start_at', { ascending: true })
			.limit(CALENDAR_BRIEF_CAPS.QUERY_LIMIT);

		appendRows(
			standaloneEvents as unknown[] | null,
			standaloneEventsError,
			'standalone calendar events'
		);

		const ontologyItems = eventRows
			.map((row) =>
				normalizeOntologyCalendarEvent(
					row,
					userId,
					projectNameMap,
					taskProjectMap,
					timezone
				)
			)
			.filter((item): item is CalendarBriefItem => item !== null)
			.filter((item) => !item.taskId || !othersTaskIds.has(item.taskId));

		const { data: legacyRows, error: legacyError } = await this.supabase
			.from('task_calendar_events')
			.select('*')
			.eq('user_id', userId)
			.lt('event_start', windowEndIso)
			.or(legacyOverlapFilter)
			.order('event_start', { ascending: true })
			.limit(CALENDAR_BRIEF_CAPS.QUERY_LIMIT);

		if (legacyError) {
			console.warn(
				'[OntologyBriefDataLoader] Failed to load legacy calendar events:',
				legacyError
			);
		}

		const legacyItems = ((legacyRows ?? []) as TaskCalendarEventRow[])
			.map((row) => normalizeLegacyTaskCalendarEvent(row, taskProjectMap, timezone))
			.filter((item): item is CalendarBriefItem => item !== null);

		const tasksWithExplicitEvents = new Set(
			[...ontologyItems, ...legacyItems]
				.map((item) => item.taskId)
				.filter((taskId): taskId is string => Boolean(taskId))
		);
		const syntheticTaskItems = buildSyntheticTaskCalendarItems(
			readerTasks,
			projectNameMap,
			tasksWithExplicitEvents,
			todayStart,
			windowEnd,
			timezone
		);

		return selectCalendarBriefItems(
			[...ontologyItems, ...legacyItems, ...syntheticTaskItems],
			briefDate,
			timezone
		);
	}

	/**
	 * Get actor ID for a user
	 */
	async getActorIdForUser(userId: string): Promise<string | null> {
		const { data, error } = await this.supabase.rpc('ensure_actor_for_user', {
			p_user_id: userId
		});

		if (!error && data) {
			return data as string;
		}

		console.warn(
			'[OntologyBriefDataLoader] RPC actor resolution failed, attempting direct fallback:',
			userId,
			error
		);

		const { data: user, error: userError } = await this.supabase
			.from('users')
			.select('id, name, email')
			.eq('id', userId)
			.single();

		if (userError || !user) {
			console.warn(
				'[OntologyBriefDataLoader] Failed to load user for actor fallback:',
				userId,
				userError
			);
			return null;
		}

		const fallbackName = user.name?.trim() || user.email?.trim() || 'BuildOS User';
		const { data: actor, error: actorError } = await this.supabase
			.from('onto_actors')
			.upsert(
				{
					user_id: userId,
					kind: 'human',
					name: fallbackName,
					email: user.email ?? null
				},
				{ onConflict: 'user_id' }
			)
			.select('id')
			.single();

		if (actorError || !actor?.id) {
			console.warn(
				'[OntologyBriefDataLoader] Failed to create actor via fallback:',
				userId,
				actorError
			);
			return null;
		}

		console.log('[OntologyBriefDataLoader] Created missing actor via fallback:', actor.id);
		return actor.id;
	}

	/**
	 * Build task dependencies map
	 */
	private buildTaskDependencies(edges: OntoEdge[]): Map<string, string[]> {
		const dependencies = new Map<string, string[]>();

		const dependencyEdges = edges.filter(
			(e) => e.rel === 'depends_on' && e.src_kind === 'task' && e.dst_kind === 'task'
		);

		for (const edge of dependencyEdges) {
			if (!dependencies.has(edge.src_id)) {
				dependencies.set(edge.src_id, []);
			}
			dependencies.get(edge.src_id)!.push(edge.dst_id);
		}

		return dependencies;
	}

	/**
	 * Build goal progress map
	 */
	private buildGoalProgressMap(
		goals: OntoGoal[],
		edges: OntoEdge[],
		tasks: OntoTask[],
		todayStr: string,
		timezone: string
	): Map<string, GoalProgress> {
		const progressMap = new Map<string, GoalProgress>();

		for (const goal of goals) {
			progressMap.set(goal.id, calculateGoalProgress(goal, edges, tasks, todayStr, timezone));
		}

		return progressMap;
	}

	/**
	 * Prepare brief data for LLM analysis
	 */
	prepareBriefData(
		projectsData: OntoProjectWithRelations[],
		briefDate: string,
		timezone: string,
		calendar: CalendarBriefSection = createEmptyCalendarBriefSection(),
		recentlyPausedProjects: ProjectPauseNotice[] = [],
		builderFollows: BuilderFollowsBriefSection | null = null
	): OntologyBriefData {
		// Aggregate data across all projects
		const allTasks = projectsData.flatMap((p) => p.tasks);
		const allRisks = projectsData.flatMap((p) => p.risks);
		const allRequirements = projectsData.flatMap((p) => p.requirements);

		// The reader's to-dos: due today, overdue, upcoming, blocked, work modes, Start
		// Here. In a project someone else owns, only tasks that are the reader's count.
		const readerTasks = projectsData.flatMap((p) => p.readerTasks ?? p.tasks);
		const categorizedTasks = categorizeTasks(readerTasks, briefDate, timezone);
		// What changed and what got done stay whole-project context.
		const contextTasks = projectsData.some((p) => p.readerTasks !== undefined)
			? categorizeTasks(allTasks, briefDate, timezone)
			: categorizedTasks;

		const groupTasksByProject = (tasks: OntoTask[]): Map<string, OntoTask[]> => {
			const grouped = new Map<string, OntoTask[]>();
			for (const task of tasks) {
				const list = grouped.get(task.project_id);
				if (list) {
					list.push(task);
				} else {
					grouped.set(task.project_id, [task]);
				}
			}
			return grouped;
		};

		const todaysTasksByProject = groupTasksByProject(categorizedTasks.todaysTasks);
		const overdueTasksByProject = groupTasksByProject(categorizedTasks.overdueTasks);
		const upcomingTasksByProject = groupTasksByProject(categorizedTasks.upcomingTasks);
		const blockedTasksByProject = groupTasksByProject(categorizedTasks.blockedTasks);
		const recentlyUpdatedByProject = groupTasksByProject(contextTasks.recentlyUpdated);
		const taskProjectIds = new Map(allTasks.map((task) => [task.id, task.project_id]));

		const groupCalendarByProject = (
			items: CalendarBriefItem[]
		): Map<string, CalendarBriefItem[]> => {
			const grouped = new Map<string, CalendarBriefItem[]>();
			for (const item of items) {
				const projectId =
					item.projectId ?? (item.taskId ? taskProjectIds.get(item.taskId) : null);
				if (!projectId) continue;
				const list = grouped.get(projectId);
				if (list) {
					list.push(item);
				} else {
					grouped.set(projectId, [item]);
				}
			}
			return grouped;
		};

		const allCalendarItems =
			calendar.allItems.length > 0
				? calendar.allItems
				: [...calendar.today, ...calendar.upcoming];
		const briefDayBounds = getLocalDayUtcBounds(briefDate, timezone);
		const projectUpcomingEndDate = addDaysToLocalDate(
			briefDate,
			CALENDAR_BRIEF_CAPS.UPCOMING_DAYS,
			timezone
		);
		const projectUpcomingEndBounds = getLocalDayUtcBounds(projectUpcomingEndDate, timezone);
		const projectCalendarTodayItems = allCalendarItems.filter((item) =>
			calendarItemOverlapsRange(item, briefDayBounds.start, briefDayBounds.end)
		);
		const calendarTodayByProject = groupCalendarByProject(projectCalendarTodayItems);
		const calendarUpcomingByProject = groupCalendarByProject(
			allCalendarItems.filter(
				(item) =>
					!projectCalendarTodayItems.includes(item) &&
					calendarItemOverlapsRange(
						item,
						briefDayBounds.end,
						projectUpcomingEndBounds.end
					)
			)
		);

		// Reuse precomputed goal progress from project data to avoid recomputation
		const goals: GoalProgress[] = [];
		for (const data of projectsData) {
			for (const goal of data.goals) {
				const progress = data.goalProgress.get(goal.id);
				if (progress) {
					goals.push(progress);
				}
			}
		}

		// Get active risks (not mitigated or closed), apply cap per spec
		const activeRisks = allRisks
			.filter((r) => r.state_key !== 'mitigated' && r.state_key !== 'closed')
			.sort((a, b) => parseISO(b.created_at).getTime() - parseISO(a.created_at).getTime())
			.slice(0, ENTITY_CAPS.RISKS);

		// Count high priority tasks (P1/P2) that are due today or overdue
		const highPriorityCount = [
			...categorizedTasks.overdueTasks,
			...categorizedTasks.todaysTasks
		].filter((t) => t.priority !== null && t.priority <= 2 && t.state_key !== 'done').length;

		// Aggregate recent updates
		const allRecentUpdates: RecentUpdates = {
			tasks: projectsData.flatMap((p) => p.recentUpdates.tasks),
			goals: projectsData.flatMap((p) => p.recentUpdates.goals),
			documents: projectsData.flatMap((p) => p.recentUpdates.documents),
			plans: projectsData.flatMap((p) => p.recentUpdates.plans ?? [])
		};

		// Tasks by work mode
		const tasksByWorkMode: Record<string, OntoTask[]> = {
			execute: categorizedTasks.executeTasks,
			create: categorizedTasks.createTasks,
			refine: categorizedTasks.refineTasks,
			research: categorizedTasks.researchTasks,
			review: categorizedTasks.reviewTasks,
			coordinate: categorizedTasks.coordinateTasks,
			admin: categorizedTasks.adminTasks,
			plan: categorizedTasks.planTasks
		};

		// Strategic task splits per PROJECT_CONTEXT_ENRICHMENT_SPEC.md
		// 1) Recent Updates: updated in last 7 days, order by updated_at desc, cap 10
		const recentlyUpdatedTasks = contextTasks.recentlyUpdated.slice(
			0,
			ENTITY_CAPS.TASKS_RECENT
		);
		const recentlyUpdatedIds = new Set(recentlyUpdatedTasks.map((t) => t.id));

		// 2) Upcoming: due/start in next 7 days, deduplicated from Recent, cap 5
		const upcomingTasks = categorizedTasks.upcomingTasks
			.filter((t) => !recentlyUpdatedIds.has(t.id))
			.slice(0, ENTITY_CAPS.TASKS_UPCOMING);

		// Apply entity caps to requirements per spec
		const cappedRequirements = allRequirements
			.sort((a, b) => parseISO(b.created_at).getTime() - parseISO(a.created_at).getTime())
			.slice(0, ENTITY_CAPS.REQUIREMENTS);

		// Cap goals by status priority (at_risk/behind first, then on_track)
		const cappedGoals = goals
			.sort((a, b) => {
				const statusOrder = { behind: 0, at_risk: 1, on_track: 2 };
				const aOrder = statusOrder[a.status] ?? 3;
				const bOrder = statusOrder[b.status] ?? 3;
				if (aOrder !== bOrder) return aOrder - bOrder;
				// Tie-breaker: updated_at desc on the goal object
				return (
					parseISO(b.goal.created_at).getTime() - parseISO(a.goal.created_at).getTime()
				);
			})
			.slice(0, ENTITY_CAPS.GOALS);

		// Build project brief data. The Workspace is not a project: its tasks still count
		// in the day's task lists above, but it gets its own "Loose ends" section instead
		// of a project write-up.
		const workspaceData =
			projectsData.find((data) => isWorkspaceProjectRow(data.project)) ?? null;
		const projects: ProjectBriefData[] = projectsData
			.filter((data) => !isWorkspaceProjectRow(data.project))
			.map((data) => {
				const projectGoals = data.goals
					.map((g) => data.goalProgress.get(g.id))
					.filter((g): g is GoalProgress => g !== undefined);
				const readerTaskIds = data.readerTasks
					? new Set(data.readerTasks.map((task) => task.id))
					: null;
				const unblockingTasks = findUnblockingTasks(data.tasks, data.edges).filter(
					(unblocking) => !readerTaskIds || readerTaskIds.has(unblocking.task.id)
				);
				const projectRequirements = [...data.requirements].sort(
					(a, b) => parseISO(b.created_at).getTime() - parseISO(a.created_at).getTime()
				);

				// Get active plan
				const activePlan = data.plans.find((p) => p.state_key === 'active') || null;

				// Get next steps from project
				const nextSteps: string[] = [];
				if (data.project.next_step_short) {
					nextSteps.push(data.project.next_step_short);
				}
				if (data.project.next_step_long) {
					nextSteps.push(data.project.next_step_long);
				}

				// Get next milestone (already pre-filtered to exclude completed/missed at DB level)
				const nextMilestone = data.milestones
					.filter((m) => m.due_at !== null)
					.sort(
						(a, b) => parseISO(a.due_at!).getTime() - parseISO(b.due_at!).getTime()
					)[0];

				const projectTodaysTasks = todaysTasksByProject.get(data.project.id) ?? [];
				const projectOverdueTasks = overdueTasksByProject.get(data.project.id) ?? [];
				const projectUpcomingAll = upcomingTasksByProject.get(data.project.id) ?? [];
				const projectBlockedTasks = blockedTasksByProject.get(data.project.id) ?? [];
				const projectOpenTasks = data.tasks.filter((t) => !isTaskCompleteOrCancelled(t));
				const projectRecentlyUpdatedAll =
					recentlyUpdatedByProject.get(data.project.id) ?? [];
				const projectCalendarToday = calendarTodayByProject.get(data.project.id) ?? [];
				const projectCalendarUpcoming =
					calendarUpcomingByProject.get(data.project.id) ?? [];

				// Project-level strategic task splits with deduplication
				const projectRecentlyUpdated = projectRecentlyUpdatedAll.slice(
					0,
					ENTITY_CAPS.TASKS_RECENT
				);
				const projectRecentIds = new Set(projectRecentlyUpdated.map((t) => t.id));
				const projectUpcoming = projectUpcomingAll
					.filter((t) => !projectRecentIds.has(t.id))
					.slice(0, ENTITY_CAPS.TASKS_UPCOMING);
				const recentChanges = buildProjectRecentChanges({
					project: data,
					recentTasks: projectRecentlyUpdated
				});

				return {
					project: data.project,
					isShared: data.isShared,
					activityLogs: data.activityLogs,
					startHere: data.startHere,
					recentChanges,
					goals: projectGoals.slice(0, ENTITY_CAPS.GOALS),
					plans: data.plans.slice(0, ENTITY_CAPS.PLANS),
					requirements: projectRequirements.slice(0, ENTITY_CAPS.REQUIREMENTS),
					documents: [...data.documents]
						.sort(
							(a, b) =>
								parseISO(b.updated_at).getTime() - parseISO(a.updated_at).getTime()
						)
						.slice(0, ENTITY_CAPS.DOCUMENTS),
					nextSteps,
					nextMilestone: nextMilestone
						? formatMilestoneForBrief(nextMilestone, briefDate, timezone)
						: null,
					nextMilestoneStable: nextMilestone
						? formatMilestoneForBrief(nextMilestone, briefDate, timezone, {
								stable: true
							})
						: null,
					lastChangedAt: getProjectLastChangedAt(data),
					activePlan,
					calendarToday: projectCalendarToday,
					calendarUpcoming: projectCalendarUpcoming,
					todaysTasks: projectTodaysTasks,
					overdueTasks: projectOverdueTasks,
					thisWeekTasks: [...projectTodaysTasks, ...projectUpcomingAll],
					openTaskCount: projectOpenTasks.length,
					blockedTasks: projectBlockedTasks,
					unblockingTasks: unblockingTasks.map((u) => u.task),
					tasksScopedToReader: data.readerTasks !== undefined,
					recentlyUpdatedTasks: projectRecentlyUpdated,
					upcomingTasks: projectUpcoming
				};
			});

		return {
			briefDate,
			timezone,
			goals: cappedGoals,
			risks: activeRisks,
			requirements: cappedRequirements,
			todaysTasks: categorizedTasks.todaysTasks,
			blockedTasks: categorizedTasks.blockedTasks,
			overdueTasks: categorizedTasks.overdueTasks,
			inProgressTasks: categorizedTasks.inProgressTasks,
			staleInProgressTasks: categorizedTasks.staleInProgressTasks,
			highPriorityCount,
			recentUpdates: allRecentUpdates,
			recentlyCompletedTasks: contextTasks.recentlyCompleted,
			recentlyPausedProjects,
			tasksByWorkMode,
			projects,
			workspace: workspaceData ? buildWorkspaceBriefSection(workspaceData) : null,
			builderFollows,
			calendar,
			// Strategic task splits per PROJECT_CONTEXT_ENRICHMENT_SPEC.md
			recentlyUpdatedTasks,
			upcomingTasks
		};
	}

	/**
	 * Calculate brief metadata
	 */
	calculateMetadata(
		projectsData: OntoProjectWithRelations[],
		briefData: OntologyBriefData,
		briefDate: string,
		timezone: string
	): OntologyBriefMetadata {
		// Calculate week end date (7 days from today) in user's timezone
		const weekEndStr = addDaysToLocalDate(briefDate, 7, timezone);

		const allTasks = projectsData.flatMap((p) => p.tasks);
		const allGoals = projectsData.flatMap((p) => p.goals);
		const allMilestones = projectsData.flatMap((p) => p.milestones);
		const allRisks = projectsData.flatMap((p) => p.risks);
		const allEdges = projectsData.flatMap((p) => p.edges);
		const allGoalProgress = projectsData.flatMap((p) => Array.from(p.goalProgress.values()));

		// Count milestones this week (already pre-filtered to exclude completed/missed at DB level)
		const milestonesThisWeek = allMilestones.filter((m) => {
			if (!m.due_at) return false;
			const dueDateStr =
				m.due_date ??
				endOfDayCalendarDate(m.due_at) ??
				formatInTimeZone(parseISO(m.due_at), timezone, 'yyyy-MM-dd');
			return dueDateStr >= briefDate && dueDateStr <= weekEndStr;
		}).length;

		// Count active risks and goals at risk (use full sets, not capped brief data)
		const activeRisksCount = allRisks.filter(
			(r) => r.state_key !== 'mitigated' && r.state_key !== 'closed'
		).length;
		const goalsAtRisk = allGoalProgress.filter(
			(g) => g.status === 'at_risk' || g.status === 'behind'
		).length;

		// Count dependency chains (simplified)
		const dependencyChains = projectsData.reduce(
			(count, p) => count + p.taskDependencies.size,
			0
		);

		// Count recent updates
		const recentUpdatesCount =
			briefData.recentUpdates.tasks.length +
			briefData.recentUpdates.goals.length +
			briefData.recentUpdates.documents.length +
			(briefData.recentUpdates.plans?.length ?? 0);

		return {
			totalProjects: projectsData.filter((p) => !isWorkspaceProjectRow(p.project)).length,
			totalTasks: allTasks.length,
			totalGoals: allGoals.length,
			totalMilestones: allMilestones.length,
			activeRisksCount,
			recentUpdatesCount,
			blockedCount: briefData.blockedTasks.length,
			overdueCount: briefData.overdueTasks.length,
			goalsAtRisk,
			milestonesThisWeek,
			totalEdges: allEdges.length,
			dependencyChains,
			calendarTodayCount: briefData.calendar.todayTotal,
			calendarUpcomingCount: briefData.calendar.upcomingTotal,
			calendarGoogleCount: briefData.calendar.counts.all.google,
			calendarInternalCount: briefData.calendar.counts.all.internal,
			calendarSyncIssueCount: briefData.calendar.counts.all.syncIssue,
			calendarUnconfirmedGoogleCount: briefData.calendar.counts.all.unconfirmedGoogle,
			calendarStaleGoogleCount: briefData.calendar.counts.all.staleGoogle,
			recentlyPausedProjectCount: briefData.recentlyPausedProjects.length,
			generatedVia: 'ontology_v1',
			timezone
		};
	}
}
