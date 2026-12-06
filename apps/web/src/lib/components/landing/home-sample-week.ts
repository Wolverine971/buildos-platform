// apps/web/src/lib/components/landing/home-sample-week.ts
// The made-up week the homepage's calendar and daily brief show, built around whatever day it is
// for the person looking. Items sit at day offsets from today, so today is always the busy,
// interesting day and the brief's "Today" list matches the calendar's today column.
// Also used by the screenshot harnesses in /design-system/home-shots (calendar, daily-brief).

import { addDays, format } from 'date-fns';
import {
	decorateDashboardCalendarItems,
	getDashboardCalendarItemTitle,
	isConnectedGoogleCalendarItem
} from '$lib/services/dashboard-calendar-items';
import type { CalendarItem } from '$lib/types/calendar-items';

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const PERSONAL = { id: 'gcal-personal', label: 'Personal', color: '#7986cb' };

type Kind = 'block' | 'start' | 'due' | 'event' | 'google';

/** [day offset from today, kind, title, project, start "HH:MM" or null for all day, end "HH:MM"] */
type Row = [number, Kind, string, string | null, string | null, string | null];

const LAUNCH = '[your project]';
const NOVEL = 'Fading Crown';
const PODCAST = 'Podcast';

const ROWS: Row[] = [
	[-6, 'event', 'Writing block: chapter 10', NOVEL, '10:00', '12:00'],
	[-5, 'google', 'Gym', null, '08:00', '09:00'],
	[-5, 'due', 'Outline episode 13', PODCAST, '16:30', '17:00'],
	[-4, 'block', 'Collect launch photos', LAUNCH, '09:30', '11:00'],
	[-4, 'event', 'Writing block: chapter 11', NOVEL, '14:00', '16:00'],
	[-3, 'google', 'Call with Maya (editor)', null, '13:00', '14:00'],
	[-3, 'due', 'Outline episode 14', PODCAST, '16:30', '17:00'],
	[-2, 'google', 'Gym', null, '08:00', '09:00'],
	[-2, 'event', 'Writing block: chapter 12', NOVEL, '10:00', '12:00'],
	[-2, 'start', 'Landing page copy', LAUNCH, '15:00', '15:30'],
	[-1, 'block', 'Draft launch email', LAUNCH, '09:00', '11:00'],
	[-1, 'block', 'Record episode 14', PODCAST, '13:00', '15:00'],
	// Today
	[0, 'block', 'Read beta-reader notes', NOVEL, '09:00', '10:30'],
	[0, 'google', 'Weekly sync with Jordan', null, '11:00', '11:45'],
	[0, 'event', 'Edit episode 14 audio', PODCAST, '13:30', '15:30'],
	[0, 'due', 'Pricing page review', LAUNCH, '16:30', '17:00'],
	[1, 'google', 'Coffee with Sam', null, '10:00', '11:00'],
	[1, 'event', 'Writing block: chapter 13', NOVEL, '14:00', '16:00'],
	[1, 'due', 'Send beta-reader invite', NOVEL, '17:30', '18:00'],
	[2, 'google', 'Launch week', null, null, null],
	[2, 'block', 'Schedule launch posts', LAUNCH, '09:00', '10:30'],
	[2, 'google', 'Podcast guest: Lena Park', null, '13:00', '14:00'],
	[2, 'due', 'Publish episode 14', PODCAST, '15:30', '16:00'],
	[3, 'google', 'Book fair', null, null, null],
	[3, 'event', 'Writing block: chapter 14', NOVEL, '10:00', '12:00'],
	[4, 'google', 'Gym', null, '08:00', '09:00'],
	[4, 'block', 'Book the launch photographer', LAUNCH, '13:00', '14:00'],
	[5, 'google', 'Call with Maya (editor)', null, '13:00', '14:00'],
	[6, 'event', 'Writing block: chapter 15', NOVEL, '10:00', '12:00']
];

const dayKey = (date: Date) => format(date, 'yyyy-MM-dd');

/** The sample week's calendar items, placed around `today` (local time). */
export function sampleCalendarItems(today: Date): CalendarItem[] {
	const stamp = `${dayKey(addDays(today, -14))}T12:00:00`;
	return ROWS.map(([offset, kind, title, project, start, end], index) => {
		const day = dayKey(addDays(today, offset));
		const allDay = start === null;
		const isTask = kind === 'block' || kind === 'start' || kind === 'due';
		const google = kind === 'google';
		// user_calendar_items builds marker titles as 'Start: ' || title and 'Due: ' || title.
		const shown =
			kind === 'start' ? `Start: ${title}` : kind === 'due' ? `Due: ${title}` : title;
		return {
			calendar_item_id: `sample-${index}`,
			item_type: isTask ? 'task' : 'event',
			item_kind: kind === 'block' ? 'range' : isTask ? kind : 'event',
			source_table: google ? 'google_calendar' : isTask ? 'onto_tasks' : 'onto_events',
			title: shown,
			start_at: allDay ? day : `${day}T${start}:00`,
			end_at: allDay ? dayKey(addDays(today, offset + 1)) : `${day}T${end}:00`,
			all_day: allDay,
			timezone: null,
			project_id: project,
			owner_entity_type: null,
			owner_entity_id: null,
			task_id: isTask ? `task-${index}` : null,
			event_id: isTask ? null : `event-${index}`,
			state_key: null,
			type_key: null,
			props: null,
			calendar_source_id: google ? PERSONAL.id : null,
			calendar_source_ids: google ? [PERSONAL.id] : [],
			calendar_source_label: google ? PERSONAL.label : null,
			calendar_source_color: google ? PERSONAL.color : null,
			created_at: stamp,
			updated_at: stamp
		};
	});
}

// Same color mapping as /dashboard/calendar/+page.svelte.
function colorClass(item: CalendarItem): string {
	if (item.item_type === 'task') {
		if (item.item_kind === 'range') return 'bg-success/10 border border-success/30';
		if (item.item_kind === 'start') return 'bg-info/10 border border-info/30';
		return 'bg-warning/15 border border-warning/35';
	}
	if (isConnectedGoogleCalendarItem(item))
		return 'calendar-source-event bg-muted/60 border border-border';
	return 'bg-accent/10 border border-accent/25';
}

function accentColor(item: CalendarItem): string | undefined {
	if (!isConnectedGoogleCalendarItem(item)) return undefined;
	const color = item.calendar_source_color;
	return color && HEX_COLOR.test(color) ? color : undefined;
}

function colorStyle(item: CalendarItem): string | undefined {
	const color = accentColor(item);
	if (!color) return undefined;
	return [
		`--calendar-source-color: ${color}`,
		'border-left-width: 3px',
		`border-left-color: ${color}`,
		`background-color: color-mix(in srgb, ${color} 12%, hsl(var(--card)))`
	].join('; ');
}

/** The sample week as CalendarView events, the way /dashboard/calendar builds them. */
export function sampleCalendarEvents(today: Date) {
	return decorateDashboardCalendarItems(sampleCalendarItems(today), new Map()).map((item) => ({
		summary: getDashboardCalendarItemTitle(item),
		start: { dateTime: item.start_at },
		end: { dateTime: item.end_at || item.start_at },
		allDay: item.all_day ?? false,
		itemType: item.item_type,
		itemKind: item.item_kind,
		colorClass: colorClass(item),
		colorStyle: colorStyle(item),
		accentColor: accentColor(item),
		sourceLabel: item.calendar_source_label ?? undefined,
		calendarItem: item
	}));
}

/** The real page shows the whole day; the sample keeps the waking hours. */
export const SAMPLE_WORKING_HOURS = {
	work_start_time: '08:00',
	work_end_time: '18:00',
	working_days: [0, 1, 2, 3, 4, 5, 6]
};

/**
 * The morning brief for `today`, in the shape the worker writes
 * (apps/worker/src/workers/brief/ontologyBriefGenerator.ts, generateMainBriefMarkdown):
 * date heading, Executive Brief, day line, Start Here, Calendar, Recent Wins, While you were away.
 */
export function sampleBriefMarkdown(today: Date): string {
	const launch = '/projects/your-project';
	const novel = '/projects/fading-crown';
	const podcast = '/projects/podcast';
	const tomorrow = format(addDays(today, 1), 'EEEE');
	const inTwoDays = format(addDays(today, 2), 'EEEE');

	return `# ${format(today, 'MMM d, yyyy')}

## Executive Brief

**Solid day with one deadline that matters.** Start with **Read beta-reader notes**: the invite for Fading Crown goes out ${tomorrow}, and these notes decide which chapters go with it.

- ⚠️ **Pricing page review** for [your project] is due at 5 PM, and the launch posts are set for ${inTwoDays}.
- ✅ **Record episode 14** is done, so the Podcast is on track to publish ${inTwoDays}.
- 🔴 **Landing page copy** is waiting on the pricing call. Make it today.

🎯 **Solid workload**: 5 tasks across 3 projects

## Start Here

- **[Read beta-reader notes](${novel}/tasks/1)**
- **[Pricing page review](${launch}/tasks/2)**
- **[Edit episode 14 audio](${podcast}/tasks/3)**

## Calendar

**Today:** 4 items / 1 Google / 3 internal
**Upcoming:** 9 items / 5 Google / 4 internal

### Today
- **[Read beta-reader notes](${novel}/tasks/1)**
  - 9:00 AM-10:30 AM / Internal only / Task block / [Fading Crown](${novel})
- **Weekly sync with Jordan**
  - 11:00 AM-11:45 AM / [Google Calendar](https://calendar.google.com)
- **Edit episode 14 audio**
  - 1:30 PM-3:30 PM / Internal only / [Podcast](${podcast})
- **[Pricing page review](${launch}/tasks/2)**
  - 5:00 PM / Internal only / Task due / [\\[your project\\]](${launch})

## ✅ Recent Wins

**2 tasks completed** in the last 24h:
- ✅ [Record episode 14](${podcast}/tasks/4) · [Podcast](${podcast})
- ✅ [Draft launch email](${launch}/tasks/5) · [\\[your project\\]](${launch})

## While you were away

_What other people and agents changed since your last brief._

### [Fading Crown](${novel})
- **Claude** added 2 tasks: [Chapter 13 continuity check](${novel}/tasks/6), [Questions for beta readers](${novel}/tasks/7)
- **Maya** updated 1 doc: [Chapter 12 edits](${novel}/documents/8)
`;
}
