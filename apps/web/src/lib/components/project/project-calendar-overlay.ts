// apps/web/src/lib/components/project/project-calendar-overlay.ts
/**
 * Your own Google events laid behind a project's calendar: which calendars can show, turning
 * Google's events into calendar rows, and the "what's in view" line (with clashes).
 */
import { mapConnectedGoogleEvent } from '$lib/services/dashboard-calendar-items';
import type { CalendarItem } from '$lib/types/calendar-items';
import type {
	ConnectedGoogleCalendarEvent,
	GoogleCalendarConnectionsPayload,
	GoogleCalendarSourceSummary
} from '$lib/types/google-calendar-integration';

export type OverlaySource = GoogleCalendarSourceSummary & {
	connectionId: string;
	connectionLabel: string;
	emailAddress: string;
};

/** Calendars BuildOS reads for you, minus this project's own calendar (it is the project). */
export function getOverlaySources(
	payload: GoogleCalendarConnectionsPayload | null,
	projectCalendarSourceId: string | null
): OverlaySource[] {
	if (!payload) return [];
	return payload.connections.flatMap((connection) =>
		connection.status === 'active'
			? connection.sources
					.filter(
						(source) =>
							source.readEnabled &&
							!source.providerDeletedAt &&
							source.id !== projectCalendarSourceId
					)
					.map((source) => ({
						...source,
						connectionId: connection.id,
						connectionLabel: connection.accountLabel,
						emailAddress: connection.emailAddress
					}))
			: []
	);
}

export function getOverlaySourceName(source: OverlaySource): string {
	if (source.isPrimary) return source.emailAddress || source.summary;
	return source.summaryOverride || source.summary || source.emailAddress;
}

type LooseGoogleEvent = Partial<ConnectedGoogleCalendarEvent> & {
	id?: string | null;
	summary?: string | null;
};

/**
 * Google events → calendar rows. Multi-account reads carry their calendar; the older
 * single-account read returns plain Google events, mapped here without one.
 */
export function toOverlayItems(
	events: LooseGoogleEvent[],
	options: {
		sources: OverlaySource[];
		projectCalendarSourceId: string | null;
		hiddenSourceIds: string[];
	}
): CalendarItem[] {
	const lookup = new Map(options.sources.map((source) => [source.id, source] as const));
	const hidden = new Set(options.hiddenSourceIds);
	const items: CalendarItem[] = [];

	for (const event of events) {
		if (event.status === 'cancelled') continue;
		if (event.calendarSourceId) {
			const sourceIds = [
				event.calendarSourceId,
				...(event.contributingCalendarSourceIds ?? [])
			];
			if (
				options.projectCalendarSourceId &&
				sourceIds.includes(options.projectCalendarSourceId)
			) {
				continue;
			}
			if (hidden.has(event.calendarSourceId)) continue;
			const mapped = mapConnectedGoogleEvent(event as ConnectedGoogleCalendarEvent, lookup);
			if (mapped) items.push(mapped);
			continue;
		}

		const startAt = event.start?.dateTime ?? event.start?.date;
		if (!startAt) continue;
		const now = new Date().toISOString();
		items.push({
			calendar_item_id: `google:legacy:${event.id ?? startAt}`,
			item_type: 'event',
			item_kind: 'event',
			source_table: 'google_calendar',
			title: event.summary || '(Untitled)',
			start_at: startAt,
			end_at: event.end?.dateTime ?? event.end?.date ?? null,
			all_day: Boolean(event.start?.date && !event.start?.dateTime),
			timezone: event.start?.timeZone ?? null,
			project_id: null,
			owner_entity_type: null,
			owner_entity_id: null,
			task_id: null,
			event_id: null,
			state_key: event.status ?? null,
			type_key: 'google_calendar_event',
			props: {
				external_link: event.htmlLink ?? null,
				provider_event_id: event.id ?? null
			},
			calendar_source_label: 'Your Google Calendar',
			created_at: event.created ?? now,
			updated_at: event.updated ?? now
		});
	}
	return items;
}

function interval(item: CalendarItem): { start: number; end: number } | null {
	const start = Date.parse(item.start_at);
	if (Number.isNaN(start)) return null;
	const parsedEnd = item.end_at ? Date.parse(item.end_at) : NaN;
	const fallback = item.all_day ? 86_400_000 : 30 * 60_000;
	const end = Number.isNaN(parsedEnd) || parsedEnd <= start ? start + fallback : parsedEnd;
	return { start, end };
}

export interface ProjectCalendarSummary {
	events: number;
	due: number;
	work: number;
	clashes: number;
}

/**
 * What a range holds: project events, due dates and work blocks, plus how many of those
 * overlap one of your own events (a 2pm dentist on a day a class runs 9 to 5 counts).
 */
export function summarizeProjectRange(
	projectItems: CalendarItem[],
	ownItems: CalendarItem[],
	range: { start: Date; end: Date }
): ProjectCalendarSummary {
	const rangeStart = range.start.getTime();
	const rangeEnd = range.end.getTime();
	const inRange = (span: { start: number; end: number }) =>
		span.start < rangeEnd && span.end > rangeStart;

	const own = ownItems
		.map(interval)
		.filter((span): span is { start: number; end: number } => span !== null && inRange(span));

	const summary: ProjectCalendarSummary = { events: 0, due: 0, work: 0, clashes: 0 };
	for (const item of projectItems) {
		const span = interval(item);
		if (!span || !inRange(span)) continue;
		if (item.item_type === 'event') summary.events += 1;
		else if (item.item_kind === 'due') summary.due += 1;
		else if (item.item_kind === 'range') summary.work += 1;
		// Due markers are a deadline, not time you're busy: they clash only with all-day plans.
		const clashes =
			item.item_kind === 'due' || item.item_kind === 'start'
				? ownItems.some((ownItem) => {
						if (!ownItem.all_day) return false;
						const ownSpan = interval(ownItem);
						return (
							ownSpan !== null && ownSpan.start < span.end && ownSpan.end > span.start
						);
					})
				: own.some((ownSpan) => ownSpan.start < span.end && ownSpan.end > span.start);
		if (clashes) summary.clashes += 1;
	}
	return summary;
}

export function formatProjectRangeSummary(summary: ProjectCalendarSummary): string {
	const parts: string[] = [];
	if (summary.events)
		parts.push(`${summary.events} ${summary.events === 1 ? 'event' : 'events'}`);
	if (summary.due) parts.push(`${summary.due} due ${summary.due === 1 ? 'date' : 'dates'}`);
	if (summary.work) parts.push(`${summary.work} work ${summary.work === 1 ? 'block' : 'blocks'}`);
	return parts.length ? `In view: ${parts.join(' · ')}` : 'Nothing from this project in view';
}
