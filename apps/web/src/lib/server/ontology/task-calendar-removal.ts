// apps/web/src/lib/server/ontology/task-calendar-removal.ts
/**
 * What happens to a task's calendar events when the task is archived or deleted, and when it
 * comes back. The rule mirrors Google: whoever created the event owns it.
 *
 * - You created it, "delete": it comes off everyone's calendar (every project member's copy,
 *   and any guests added in Google get Google's cancellation).
 * - You created it, "keep": the events stay on every calendar, just no longer linked to BuildOS.
 * - Someone else created it, "delete": it comes off your calendar only ("I'm not going"). Their
 *   event and the team's copies stay.
 * - Someone else created it, "keep": nothing changes on any calendar.
 *
 * Defaults: events still to come are deleted, past ones are kept (history stays). A copy on a
 * calendar you can only view is always kept. Each removal is marked in the event's props so
 * restoring the task puts back exactly what this removal took away.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { OntoEventSyncService } from '$lib/services/ontology/onto-event-sync.service';

export type CalendarChoice = 'delete' | 'keep';

export type TaskCalendarEvent = {
	id: string;
	title: string;
	start_at: string;
	end_at: string | null;
	all_day: boolean;
	recurring: boolean;
	created_by_you: boolean;
	creator_name: string | null;
	/** Your own Google copy exists and is live. */
	on_your_calendar: boolean;
	your_calendar_name: string | null;
	/** Your copy sits on a calendar you can only view: it can't be deleted from here. */
	your_calendar_read_only: boolean;
	/** How many other people have a live copy. */
	teammate_copies: number;
	is_past: boolean;
	default_action: CalendarChoice;
};

export type CalendarOutcome = {
	event_id: string;
	title: string;
	outcome: 'deleted_for_everyone' | 'unlinked' | 'removed_from_your_calendar' | 'kept' | 'failed';
};

type EventRow = {
	id: string;
	title: string;
	start_at: string;
	end_at: string | null;
	all_day: boolean;
	recurrence: unknown;
	created_by: string;
	props: Record<string, unknown> | null;
	project_id: string | null;
	updated_at: string;
	created_at: string;
	deleted_at: string | null;
};

const READ_ONLY_ROLES = new Set(['reader', 'freeBusyReader']);
/** The database hands times back as "+00:00", JS writes "Z": compare instants, not text. */
const sameInstant = (a: unknown, b: unknown) =>
	typeof a === 'string' && typeof b === 'string' && Date.parse(a) === Date.parse(b);
const REMOVED_WITH_TASK = 'removed_with_task';
const REMOVED_COPIES = 'task_removed_copies';

function hasRecurrence(value: unknown): boolean {
	if (!value) return false;
	if (Array.isArray(value)) return value.length > 0;
	if (typeof value === 'object') return Object.keys(value as object).length > 0;
	return typeof value === 'string' && value.trim().length > 0;
}

async function loadEvents(
	supabase: SupabaseClient,
	taskId: string,
	live: boolean
): Promise<EventRow[]> {
	let query = supabase
		.from('onto_events')
		.select(
			'id, title, start_at, end_at, all_day, recurrence, created_by, props, project_id, updated_at, created_at, deleted_at'
		)
		.eq('owner_entity_type', 'task')
		.eq('owner_entity_id', taskId);
	query = live ? query.is('deleted_at', null) : query;
	const { data, error } = await query;
	if (error) throw new Error(error.message);
	return (data ?? []) as EventRow[];
}

/** The task's live events, as the person deleting it sees them. */
export async function listTaskCalendarEvents(params: {
	supabase: SupabaseClient;
	taskId: string;
	userId: string;
	actorId: string;
}): Promise<TaskCalendarEvent[]> {
	const events = await loadEvents(params.supabase, params.taskId, true);
	if (!events.length) return [];
	// Teammates' copies and the creators' names are outside a member's own rows; the caller
	// has already checked project access, and only counts and names leave this function.
	const admin = createAdminSupabaseClient() as unknown as SupabaseClient;
	const ids = events.map((event) => event.id);
	const creatorIds = [...new Set(events.map((event) => event.created_by))];
	const [{ data: syncRows }, { data: actors }] = await Promise.all([
		admin
			.from('onto_event_sync')
			.select('event_id, user_id, sync_status, calendar_source_id')
			.in('event_id', ids),
		admin.from('onto_actors').select('id, name').in('id', creatorIds)
	]);
	const rows = (syncRows ?? []) as Array<{
		event_id: string;
		user_id: string | null;
		sync_status: string;
		calendar_source_id: string | null;
	}>;
	const liveRows = rows.filter((row) => row.sync_status !== 'cancelled');
	const mySourceIds = [
		...new Set(
			liveRows
				.filter((row) => row.user_id === params.userId && row.calendar_source_id)
				.map((row) => row.calendar_source_id as string)
		)
	];
	const { data: sources } = mySourceIds.length
		? await admin
				.from('user_calendar_sources')
				.select('id, summary, summary_override, access_role, is_primary')
				.in('id', mySourceIds)
		: { data: [] };
	const sourceById = new Map(
		(
			(sources ?? []) as Array<{
				id: string;
				summary: string;
				summary_override: string | null;
				access_role: string;
				is_primary: boolean;
			}>
		).map((source) => [source.id, source])
	);
	const actorName = new Map(
		((actors ?? []) as Array<{ id: string; name: string | null }>).map((actor) => [
			actor.id,
			actor.name
		])
	);
	const now = Date.now();

	return events.map((event) => {
		const mine = liveRows.find(
			(row) => row.event_id === event.id && row.user_id === params.userId
		);
		const source = mine?.calendar_source_id
			? sourceById.get(mine.calendar_source_id)
			: undefined;
		const readOnly = Boolean(source && READ_ONLY_ROLES.has(source.access_role));
		const createdByYou = event.created_by === params.actorId;
		const ends = Date.parse(event.end_at ?? event.start_at);
		const isPast = Number.isFinite(ends) && ends < now;
		const teammateCopies = new Set(
			liveRows
				.filter(
					(row) =>
						row.event_id === event.id && row.user_id && row.user_id !== params.userId
				)
				.map((row) => row.user_id)
		).size;
		// Nothing of yours to remove, or a view-only calendar: keep.
		const canRemove = createdByYou || (Boolean(mine) && !readOnly);
		return {
			id: event.id,
			title: event.title,
			start_at: event.start_at,
			end_at: event.end_at,
			all_day: event.all_day,
			recurring: hasRecurrence(event.recurrence),
			created_by_you: createdByYou,
			creator_name: createdByYou ? null : (actorName.get(event.created_by) ?? null),
			on_your_calendar: Boolean(mine),
			your_calendar_name: source
				? source.is_primary
					? 'Your main calendar'
					: source.summary_override || source.summary
				: null,
			your_calendar_read_only: readOnly,
			teammate_copies: teammateCopies,
			is_past: isPast,
			default_action: canRemove && !isPast ? 'delete' : 'keep'
		};
	});
}

/**
 * Apply the choices for a task that was just archived or deleted at `removedAt`. Events with no
 * choice get their default. `keepAll` is the old "Also delete calendar events" box unticked.
 */
export async function removeTaskCalendarEvents(params: {
	supabase: SupabaseClient;
	taskId: string;
	userId: string;
	actorId: string;
	removedAt: string;
	choices?: Record<string, CalendarChoice>;
	keepAll?: boolean;
	/** An outside agent acting for the user (the BuildOS connector). */
	agentAccess?: boolean;
}): Promise<CalendarOutcome[]> {
	const events = await listTaskCalendarEvents(params);
	if (!events.length) return [];
	const rows = new Map(
		(await loadEvents(params.supabase, params.taskId, true)).map((e) => [e.id, e])
	);
	const service = new OntoEventSyncService(params.supabase as never, {
		agentAccess: params.agentAccess
	});
	const outcomes: CalendarOutcome[] = [];

	for (const event of events) {
		const row = rows.get(event.id);
		if (!row) continue;
		let choice: CalendarChoice = params.keepAll
			? 'keep'
			: (params.choices?.[event.id] ?? event.default_action);
		// A view-only copy can't be deleted by its viewer.
		if (!event.created_by_you && (event.your_calendar_read_only || !event.on_your_calendar))
			choice = 'keep';
		try {
			if (event.created_by_you) {
				// Yours: off every calendar, or kept everywhere and unlinked. The restore note is
				// written first so the calendar jobs queued next see the event's final version.
				await params.supabase
					.from('onto_events')
					.update({
						props: {
							...(row.props ?? {}),
							[REMOVED_WITH_TASK]: { at: params.removedAt, calendar: choice }
						}
					})
					.eq('id', event.id);
				await service.deleteEvent(params.userId, {
					eventId: event.id,
					syncToCalendar: choice === 'delete'
				});
				outcomes.push({
					event_id: event.id,
					title: event.title,
					outcome: choice === 'delete' ? 'deleted_for_everyone' : 'unlinked'
				});
			} else if (choice === 'delete') {
				// Someone else's: only your own copy comes off. Note it first (for restore), then
				// queue the removal against the event as it now stands.
				const copies =
					(row.props?.[REMOVED_COPIES] as Record<string, string> | undefined) ?? {};
				const { data: marked, error: markError } = await createAdminSupabaseClient()
					.from('onto_events')
					.update({
						props: {
							...(row.props ?? {}),
							[REMOVED_COPIES]: { ...copies, [params.userId]: params.removedAt }
						}
					} as never)
					.eq('id', event.id)
					.select('*')
					.single();
				if (markError || !marked)
					throw new Error(markError?.message ?? 'Could not mark the event');
				const queued = await service.enqueueRemoveOwnCopy(params.userId, marked as never);
				if (!queued) {
					await createAdminSupabaseClient()
						.from('onto_events')
						.update({ props: row.props ?? {} } as never)
						.eq('id', event.id);
					throw new Error('Could not queue the calendar removal');
				}
				outcomes.push({
					event_id: event.id,
					title: event.title,
					outcome: 'removed_from_your_calendar'
				});
			} else {
				outcomes.push({ event_id: event.id, title: event.title, outcome: 'kept' });
			}
		} catch (error) {
			console.error('[TaskCalendarRemoval] Failed for event', event.id, error);
			outcomes.push({ event_id: event.id, title: event.title, outcome: 'failed' });
		}
	}
	return outcomes;
}

/**
 * Put back what removing the task (at `removedAt`) took away: the events it deleted or
 * unlinked, and your own copies it removed. Google keeps a deleted event for a while, so the
 * sync job restores the same event where it can and creates it again where it can't.
 */
export async function restoreTaskCalendarEvents(params: {
	supabase: SupabaseClient;
	taskId: string;
	userId: string;
	removedAt: string;
	agentAccess?: boolean;
}): Promise<number> {
	const service = new OntoEventSyncService(params.supabase as never, {
		agentAccess: params.agentAccess
	});
	const all = await loadEvents(params.supabase, params.taskId, false);
	let restored = 0;
	for (const event of all) {
		const props = event.props ?? {};
		const removed = props[REMOVED_WITH_TASK] as { at?: string; calendar?: string } | undefined;
		const copies = (props[REMOVED_COPIES] as Record<string, string> | undefined) ?? {};
		try {
			if (event.deleted_at && removed && sameInstant(removed.at, params.removedAt)) {
				const { [REMOVED_WITH_TASK]: _gone, ...rest } = props;
				const { data: live, error } = await params.supabase
					.from('onto_events')
					.update({ deleted_at: null, props: rest })
					.eq('id', event.id)
					.select('*')
					.single();
				if (error || !live)
					throw new Error(error?.message ?? 'Could not restore the event');
				// Only what came off calendars goes back on; an unlinked one never left them.
				if (removed.calendar === 'delete')
					await service.enqueueRestoreToCalendar(params.userId, live as never);
				restored += 1;
			} else if (!event.deleted_at) {
				// Own copies people removed when the task went (whoever restores it now).
				const back = Object.entries(copies)
					.filter(([, at]) => sameInstant(at, params.removedAt))
					.map(([userId]) => userId);
				if (!back.length) continue;
				const others = Object.fromEntries(
					Object.entries(copies).filter(([userId]) => !back.includes(userId))
				);
				const { data: live, error } = await createAdminSupabaseClient()
					.from('onto_events')
					.update({ props: { ...props, [REMOVED_COPIES]: others } } as never)
					.eq('id', event.id)
					.select('*')
					.single();
				if (error || !live)
					throw new Error(error?.message ?? 'Could not restore the event');
				for (const userId of back)
					await service.enqueueRestoreToCalendar(params.userId, live as never, userId);
				restored += 1;
			}
		} catch (error) {
			console.error('[TaskCalendarRemoval] Restore failed for event', event.id, error);
		}
	}
	return restored;
}
