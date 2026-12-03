// apps/web/src/lib/components/project/project-calendar-overlay.test.ts
import { describe, expect, it } from 'vitest';
import type { CalendarItem } from '$lib/types/calendar-items';
import {
	formatProjectRangeSummary,
	getHiddenOverlaySourceIds,
	getOverlaySources,
	getThisProjectSourceIds,
	summarizeProjectRange,
	toOverlayItems
} from './project-calendar-overlay';

function item(overrides: Partial<CalendarItem>): CalendarItem {
	return {
		calendar_item_id: overrides.calendar_item_id ?? Math.random().toString(),
		item_type: 'task',
		item_kind: 'due',
		source_table: 'onto_events',
		title: 'Item',
		start_at: '2026-12-15T14:00:00',
		end_at: '2026-12-15T14:30:00',
		all_day: false,
		timezone: null,
		project_id: 'p1',
		owner_entity_type: null,
		owner_entity_id: null,
		task_id: null,
		event_id: null,
		state_key: null,
		type_key: null,
		props: null,
		created_at: '',
		updated_at: '',
		...overrides
	};
}

const source = (id: string, extra: Record<string, unknown> = {}) => ({
	id,
	providerCalendarId: id,
	summary: id,
	summaryOverride: null,
	timezone: null,
	colorId: null,
	backgroundColor: '#7986cb',
	foregroundColor: null,
	accessRole: 'owner' as const,
	isPrimary: false,
	isHidden: false,
	isSelectedInGoogle: true,
	readEnabled: true,
	availabilityEnabled: true,
	analysisEnabled: true,
	syncEnabled: true,
	providerDeletedAt: null,
	lastSeenAt: '',
	isDefaultWriteSource: false,
	...extra
});

const payload = {
	available: true,
	maxConnections: 5,
	defaultWriteCalendarSourceId: null,
	connections: [
		{
			id: 'c1',
			emailAddress: 'me@example.com',
			displayName: null,
			accountLabel: 'Me',
			status: 'active' as const,
			connectedAt: '',
			lastVerifiedAt: null,
			lastUsedAt: null,
			sources: [
				source('personal'),
				source('project-cal'),
				source('off', { readEnabled: false })
			]
		}
	]
};

const range = { start: new Date(2026, 11, 1), end: new Date(2027, 0, 1) };

describe('project calendar overlay', () => {
	it('offers only calendars BuildOS reads, never the project’s own calendar', () => {
		expect(
			getOverlaySources(payload, { projectCalendarSourceId: 'project-cal' }).map((s) => s.id)
		).toEqual(['personal']);
	});

	it('drops events from the project calendar and from calendars you hid', () => {
		const event = (calendarSourceId: string) => ({
			calendarSourceId,
			contributingCalendarSourceIds: [],
			providerEventId: calendarSourceId,
			connectionLabel: 'Me',
			calendarSummary: calendarSourceId,
			providerCalendarId: calendarSourceId,
			connectionId: 'c1',
			summary: 'x',
			start: { dateTime: '2026-12-15T14:00:00Z' },
			end: { dateTime: '2026-12-15T15:00:00Z' }
		});
		const sources = getOverlaySources(payload, { projectCalendarSourceId: 'project-cal' });
		const items = toOverlayItems([event('personal'), event('project-cal'), event('hidden')], {
			sources,
			projectCalendarSourceId: 'project-cal',
			hiddenSourceIds: ['hidden']
		});
		expect(items).toHaveLength(1);
		expect(items[0]?.calendar_source_color).toBe('#7986cb');
	});

	it('recognizes this project’s calendar by project when no source is linked', () => {
		const tagged = {
			...payload,
			connections: [
				{
					...payload.connections[0]!,
					sources: [
						source('personal'),
						source('this-project', { projectId: 'p1' }),
						source('other-project', { projectId: 'p2' })
					]
				}
			]
		};
		const sources = getOverlaySources(tagged, { projectId: 'p1' });
		expect(sources.map((s) => [s.id, s.isProjectCalendar])).toEqual([
			['personal', false],
			['other-project', true]
		]);
	});

	it('never draws a second copy of events from this project’s own calendar', () => {
		const tagged = {
			...payload,
			connections: [
				{
					...payload.connections[0]!,
					sources: [source('personal'), source('older-project-cal', { projectId: 'p1' })]
				}
			]
		};
		const projectSourceIds = getThisProjectSourceIds(tagged, { projectId: 'p1' });
		expect(projectSourceIds).toEqual(['older-project-cal']);
		const items = toOverlayItems(
			[
				{
					calendarSourceId: 'older-project-cal',
					summary: 'Standup',
					start: { dateTime: '2026-12-15T14:00:00Z' }
				} as never
			],
			{
				sources: getOverlaySources(tagged, { projectId: 'p1' }),
				projectCalendarSourceId: null,
				projectSourceIds,
				hiddenSourceIds: []
			}
		);
		expect(items).toHaveLength(0);
	});

	it('shows your own calendars and keeps other projects off until turned on', () => {
		const sources = [
			{ ...source('gmail'), isProjectCalendar: false },
			{ ...source('hidden-gmail'), isProjectCalendar: false },
			{ ...source('proj-a'), isProjectCalendar: true },
			{ ...source('proj-b'), isProjectCalendar: true }
		].map((s) => ({ ...s, connectionId: 'c1', connectionLabel: 'Me', emailAddress: '' }));
		expect(
			getHiddenOverlaySourceIds(sources, {
				hiddenSourceIds: ['hidden-gmail'],
				shownProjectSourceIds: ['proj-b']
			})
		).toEqual(['hidden-gmail', 'proj-a']);
		expect(
			getHiddenOverlaySourceIds(sources, { hiddenSourceIds: [], shownProjectSourceIds: [] })
		).toEqual(['proj-a', 'proj-b']);
	});

	it('shows an event copied into a hidden calendar when another copy is on', () => {
		const sources = getOverlaySources(payload, {});
		const items = toOverlayItems(
			[
				{
					calendarSourceId: 'project-cal',
					contributingCalendarSourceIds: ['personal'],
					summary: 'Both',
					start: { dateTime: '2026-12-15T14:00:00Z' },
					end: { dateTime: '2026-12-15T15:00:00Z' }
				} as never
			],
			{ sources, projectCalendarSourceId: null, hiddenSourceIds: ['project-cal'] }
		);
		expect(items).toHaveLength(1);
	});

	it('maps plain Google events from the older single-account sign-in', () => {
		const items = toOverlayItems(
			[{ id: 'g1', summary: 'Dentist', start: { dateTime: '2026-12-15T14:00:00Z' } }],
			{ sources: [], projectCalendarSourceId: null, hiddenSourceIds: [] }
		);
		expect(items[0]?.title).toBe('Dentist');
		expect(items[0]?.source_table).toBe('google_calendar');
	});

	it('counts a work block that overlaps your event as a clash, but not a due date', () => {
		const project = [
			item({
				item_kind: 'range',
				start_at: '2026-12-15T13:00:00',
				end_at: '2026-12-15T15:00:00'
			}),
			item({ item_kind: 'due' }),
			item({
				item_type: 'event',
				item_kind: 'event',
				start_at: '2026-12-20T09:00:00',
				end_at: '2026-12-20T10:00:00'
			})
		];
		const own = [
			item({
				item_type: 'event',
				item_kind: 'event',
				start_at: '2026-12-15T14:00:00',
				end_at: '2026-12-15T15:00:00'
			})
		];
		const summary = summarizeProjectRange(project, own, range);
		expect(summary).toEqual({ events: 1, due: 1, work: 1, clashes: 1 });
		expect(formatProjectRangeSummary(summary)).toBe(
			'In view: 1 event · 1 due date · 1 work block'
		);
	});

	it('a due date lands on a clash only when you are away all day', () => {
		const project = [
			item({
				item_kind: 'due',
				start_at: '2026-12-23T23:29:00',
				end_at: '2026-12-23T23:59:00'
			})
		];
		const travel = [
			item({
				item_type: 'event',
				item_kind: 'event',
				all_day: true,
				start_at: '2026-12-22',
				end_at: '2026-12-27'
			})
		];
		expect(summarizeProjectRange(project, travel, range).clashes).toBe(1);
	});

	it('ignores items outside the view', () => {
		const summary = summarizeProjectRange(
			[item({ start_at: '2027-03-02T10:00:00', end_at: '2027-03-02T10:30:00' })],
			[],
			range
		);
		expect(formatProjectRangeSummary(summary)).toBe('Nothing from this project in view');
	});
});
