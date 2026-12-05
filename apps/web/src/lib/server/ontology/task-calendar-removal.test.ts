// apps/web/src/lib/server/ontology/task-calendar-removal.test.ts
//
// Whoever created a task's calendar event owns it. These check what archiving or deleting the
// task does to each event, and that restoring puts back exactly what was taken away.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const deleteEvent = vi.fn(async (_userId: string, _request: Record<string, unknown>) => ({}));
const enqueueRestoreToCalendar = vi.fn(
	async (_userId: string, _event: { id: string }, _onlyUserId?: string) => true
);
const enqueueRemoveOwnCopy = vi.fn(async (_userId: string, _event: unknown) => true);
vi.mock('$lib/services/ontology/onto-event-sync.service', () => ({
	OntoEventSyncService: vi.fn().mockImplementation(function () {
		return { deleteEvent, enqueueRestoreToCalendar, enqueueRemoveOwnCopy };
	})
}));

type Row = Record<string, unknown>;
const db: Record<string, Row[]> = {};
const updates: Array<{ table: string; values: Row; id: unknown }> = [];

function table(name: string) {
	let filters: Array<(row: Row) => boolean> = [];
	let patch: Row | null = null;
	const builder = {
		select: () => builder,
		update: (values: Row) => {
			patch = values;
			return builder;
		},
		eq: (column: string, value: unknown) => {
			filters.push((row) => row[column] === value);
			return builder;
		},
		is: (column: string, value: unknown) => {
			filters.push((row) => (row[column] ?? null) === value);
			return builder;
		},
		single: async () => {
			const rows = (db[name] ?? []).filter((row) => filters.every((f) => f(row)));
			if (patch) for (const row of rows) Object.assign(row, patch);
			filters = [];
			patch = null;
			return { data: rows[0] ? { ...rows[0] } : null, error: null };
		},
		in: (column: string, values: unknown[]) => {
			filters.push((row) => values.includes(row[column]));
			return builder;
		},
		then: (resolve: (value: unknown) => void) => {
			const rows = (db[name] ?? []).filter((row) => filters.every((f) => f(row)));
			if (patch) {
				for (const row of rows) {
					updates.push({ table: name, values: patch, id: row.id });
					Object.assign(row, patch);
				}
				filters = [];
				return resolve({ data: null, error: null });
			}
			filters = [];
			return resolve({ data: rows.map((row) => ({ ...row })), error: null });
		}
	};
	return builder;
}
const client = { from: table };
vi.mock('$lib/supabase/admin', () => ({ createAdminSupabaseClient: () => client }));

const { removeTaskCalendarEvents, restoreTaskCalendarEvents, listTaskCalendarEvents } =
	await import('./task-calendar-removal');

const ME = 'user-me';
const MY_ACTOR = 'actor-me';
const ANA_ACTOR = 'actor-ana';
const future = new Date(Date.now() + 3 * 86_400_000).toISOString();
const past = new Date(Date.now() - 3 * 86_400_000).toISOString();
const event = (id: string, extra: Row = {}): Row => ({
	id,
	title: id,
	start_at: future,
	end_at: null,
	all_day: false,
	recurrence: {},
	created_by: MY_ACTOR,
	props: {},
	project_id: 'p1',
	updated_at: future,
	created_at: past,
	deleted_at: null,
	owner_entity_type: 'task',
	owner_entity_id: 't1',
	...extra
});
const sync = (eventId: string, userId: string, sourceId = 'src-main', status = 'synced'): Row => ({
	event_id: eventId,
	user_id: userId,
	sync_status: status,
	calendar_source_id: sourceId
});
const base = { supabase: client as never, taskId: 't1', userId: ME, actorId: MY_ACTOR };

beforeEach(() => {
	deleteEvent.mockClear();
	enqueueRestoreToCalendar.mockClear();
	enqueueRemoveOwnCopy.mockClear();
	updates.length = 0;
	db.onto_actors = [
		{ id: MY_ACTOR, name: 'Me' },
		{ id: ANA_ACTOR, name: 'Ana' }
	];
	db.user_calendar_sources = [
		{
			id: 'src-main',
			summary: 'me@x',
			summary_override: null,
			access_role: 'owner',
			is_primary: true
		},
		{
			id: 'src-view',
			summary: 'Team',
			summary_override: null,
			access_role: 'reader',
			is_primary: false
		}
	];
});

describe('removeTaskCalendarEvents', () => {
	it('mine and still to come: off every calendar by default, marked for restore', async () => {
		db.onto_events = [event('e1')];
		db.onto_event_sync = [sync('e1', ME), sync('e1', 'user-sam')];
		const [listed] = await listTaskCalendarEvents(base);
		expect(listed).toMatchObject({
			created_by_you: true,
			teammate_copies: 1,
			your_calendar_name: 'Your main calendar',
			default_action: 'delete'
		});
		const out = await removeTaskCalendarEvents({ ...base, removedAt: 'T1' });
		expect(deleteEvent).toHaveBeenCalledWith(ME, { eventId: 'e1', syncToCalendar: true });
		expect(out).toEqual([{ event_id: 'e1', title: 'e1', outcome: 'deleted_for_everyone' }]);
		expect(db.onto_events[0]!.props).toMatchObject({
			removed_with_task: { at: 'T1', calendar: 'delete' }
		});
	});

	it('mine and past: kept on calendars by default, only unlinked', async () => {
		db.onto_events = [event('e1', { start_at: past })];
		db.onto_event_sync = [sync('e1', ME)];
		const out = await removeTaskCalendarEvents({ ...base, removedAt: 'T1' });
		expect(deleteEvent).toHaveBeenCalledWith(ME, { eventId: 'e1', syncToCalendar: false });
		expect(out[0]!.outcome).toBe('unlinked');
	});

	it("someone else's: only my own copy comes off; their event stays live", async () => {
		db.onto_events = [event('e1', { created_by: ANA_ACTOR })];
		db.onto_event_sync = [sync('e1', ME), sync('e1', 'user-ana')];
		const [listed] = await listTaskCalendarEvents(base);
		expect(listed).toMatchObject({
			created_by_you: false,
			creator_name: 'Ana',
			default_action: 'delete'
		});
		const out = await removeTaskCalendarEvents({ ...base, removedAt: 'T1' });
		expect(deleteEvent).not.toHaveBeenCalled();
		expect(enqueueRemoveOwnCopy).toHaveBeenCalledTimes(1);
		expect(out[0]!.outcome).toBe('removed_from_your_calendar');
		expect(db.onto_events[0]!.deleted_at).toBeNull();
		expect(db.onto_events[0]!.props).toMatchObject({ task_removed_copies: { [ME]: 'T1' } });
	});

	it("someone else's on a calendar I can only view, or not on mine at all: always kept", async () => {
		db.onto_events = [
			event('e1', { created_by: ANA_ACTOR }),
			event('e2', { created_by: ANA_ACTOR })
		];
		db.onto_event_sync = [sync('e1', ME, 'src-view'), sync('e2', 'user-ana')];
		const listed = await listTaskCalendarEvents(base);
		expect(listed.map((e) => e.default_action)).toEqual(['keep', 'keep']);
		const out = await removeTaskCalendarEvents({
			...base,
			removedAt: 'T1',
			choices: { e1: 'delete', e2: 'delete' }
		});
		expect(enqueueRemoveOwnCopy).not.toHaveBeenCalled();
		expect(deleteEvent).not.toHaveBeenCalled();
		expect(out.map((o) => o.outcome)).toEqual(['kept', 'kept']);
	});

	it('the old "also delete calendar events" box unticked keeps everything', async () => {
		db.onto_events = [event('e1')];
		db.onto_event_sync = [sync('e1', ME)];
		await removeTaskCalendarEvents({ ...base, removedAt: 'T1', keepAll: true });
		expect(deleteEvent).toHaveBeenCalledWith(ME, { eventId: 'e1', syncToCalendar: false });
	});
});

describe('restoreTaskCalendarEvents', () => {
	it('brings back what that removal took, and nothing else', async () => {
		// Saved by JS with "Z"; the task's deleted_at comes back from the database as "+00:00".
		const T1 = '2026-12-04T21:53:12.123Z';
		const T1_DB = '2026-12-04T21:53:12.123+00:00';
		const T0 = '2026-12-01T10:00:00.000Z';
		db.onto_events = [
			event('deleted', {
				deleted_at: T1,
				props: { removed_with_task: { at: T1, calendar: 'delete' } }
			}),
			event('unlinked', {
				deleted_at: T1,
				props: { removed_with_task: { at: T1, calendar: 'keep' } }
			}),
			event('older', {
				deleted_at: T0,
				props: { removed_with_task: { at: T0, calendar: 'delete' } }
			}),
			event('anas', {
				created_by: ANA_ACTOR,
				props: { task_removed_copies: { [ME]: T1, other: T1 } }
			})
		];
		db.onto_event_sync = [];
		const restored = await restoreTaskCalendarEvents({
			supabase: client as never,
			taskId: 't1',
			userId: ME,
			removedAt: T1_DB
		});
		expect(restored).toBe(3);
		const byId = Object.fromEntries(db.onto_events.map((e) => [e.id, e]));
		expect(byId.deleted!.deleted_at).toBeNull();
		expect(byId.unlinked!.deleted_at).toBeNull();
		expect(byId.older!.deleted_at).toBe(T0);
		// Back on calendars: everyone's for mine that was deleted, and each removed copy of
		// Ana's (mine and the other person's), whoever restores.
		const calls = enqueueRestoreToCalendar.mock.calls.map(([who, ev, only]) => [
			who,
			ev.id,
			only
		]);
		expect(calls).toEqual([
			[ME, 'deleted', undefined],
			[ME, 'anas', ME],
			[ME, 'anas', 'other']
		]);
		expect(byId.anas!.props).toMatchObject({ task_removed_copies: {} });
	});
});
