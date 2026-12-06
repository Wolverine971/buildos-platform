<!-- apps/web/src/routes/design-system/home-shots/calendar/+page.svelte -->
<!-- Screenshot harness for the homepage: the real dashboard calendar (CalendarView) showing a
     made-up week for a solo creator. Fixture data only: no database, no network.
     Colors and titles go through the same helpers /dashboard/calendar uses.
     ?phone=1 shows the phone shot: day view for Wed Dec 2, full width. -->
<script lang="ts">
	import { page } from '$app/state';
	import { ArrowLeft, SlidersHorizontal } from '$lib/icons/lucide';
	import CalendarView from '$lib/components/scheduling/CalendarView.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import {
		decorateDashboardCalendarItems,
		getDashboardCalendarItemTitle,
		isConnectedGoogleCalendarItem
	} from '$lib/services/dashboard-calendar-items';
	import type { CalendarItem } from '$lib/types/calendar-items';

	const HEX_COLOR = /^#[0-9a-f]{6}$/i;
	const PERSONAL = { id: 'gcal-personal', label: 'Personal', color: '#7986cb' };

	// The week of Sun Nov 29 to Sat Dec 5, 2026. The capture script pins "now" to Wed Dec 2.
	const WEEK_ANCHOR = new Date(2026, 11, 2, 10, 40);
	const phone = $derived(page.url.searchParams.get('phone') === '1');

	type Kind = 'block' | 'start' | 'due' | 'event' | 'google';

	let nextId = 0;
	function item(
		kind: Kind,
		title: string,
		project: string | null,
		start: string,
		end: string | null,
		allDay = false
	): CalendarItem {
		nextId += 1;
		const isTask = kind === 'block' || kind === 'start' || kind === 'due';
		const google = kind === 'google';
		const itemKind = kind === 'block' ? 'range' : isTask ? kind : 'event';
		// user_calendar_items builds marker titles as 'Start: ' || title and 'Due: ' || title.
		const prefixed = kind === 'start' ? `Start: ${title}` : kind === 'due' ? `Due: ${title}` : title;
		return {
			calendar_item_id: `fixture-${nextId}`,
			item_type: isTask ? 'task' : 'event',
			item_kind: itemKind,
			source_table: google ? 'google_calendar' : isTask ? 'onto_tasks' : 'onto_events',
			title: prefixed,
			start_at: start,
			end_at: end,
			all_day: allDay,
			timezone: null,
			project_id: project,
			owner_entity_type: null,
			owner_entity_id: null,
			task_id: isTask ? `task-${nextId}` : null,
			event_id: isTask ? null : `event-${nextId}`,
			state_key: null,
			type_key: null,
			props: null,
			calendar_source_id: google ? PERSONAL.id : null,
			calendar_source_ids: google ? [PERSONAL.id] : [],
			calendar_source_label: google ? PERSONAL.label : null,
			calendar_source_color: google ? PERSONAL.color : null,
			created_at: '2026-11-20T12:00:00',
			updated_at: '2026-11-20T12:00:00'
		};
	}

	const d = (day: number, time: string) =>
		`2026-${day > 5 ? '11' : '12'}-${String(day).padStart(2, '0')}T${time}:00`;

	const fixtureItems: CalendarItem[] = [
		// Sun Nov 29
		item('event', 'Writing block: chapter 12', 'Fading Crown', d(29, '10:00'), d(29, '12:00')),
		// Mon Nov 30
		item('block', 'Draft launch email', '[your project]', d(30, '09:00'), d(30, '11:00')),
		item('google', 'Call with Maya (editor)', null, d(30, '13:00'), d(30, '14:00')),
		item('due', 'Outline episode 14', 'Podcast', d(30, '16:30'), d(30, '17:00')),
		// Tue Dec 1
		item('google', 'Gym', null, d(1, '08:00'), d(1, '09:00')),
		item('block', 'Record episode 14', 'Podcast', d(1, '10:30'), d(1, '12:30')),
		item('start', 'Landing page copy', '[your project]', d(1, '15:00'), d(1, '15:30')),
		// Wed Dec 2 (today)
		item('block', 'Read beta-reader notes', 'Fading Crown', d(2, '09:00'), d(2, '10:30')),
		item('google', 'Weekly sync with Jordan', null, d(2, '11:00'), d(2, '11:45')),
		item('event', 'Edit episode 14 audio', 'Podcast', d(2, '13:30'), d(2, '15:30')),
		item('due', 'Pricing page review', '[your project]', d(2, '16:30'), d(2, '17:00')),
		// Thu Dec 3
		item('google', 'Coffee with Sam', null, d(3, '10:00'), d(3, '11:00')),
		item('event', 'Writing block: chapter 13', 'Fading Crown', d(3, '14:00'), d(3, '16:00')),
		item('due', 'Send beta-reader invite', 'Fading Crown', d(3, '17:30'), d(3, '18:00')),
		// Fri Dec 4
		item('google', 'Launch week', null, '2026-12-04', '2026-12-05', true),
		item('block', 'Schedule launch posts', '[your project]', d(4, '09:00'), d(4, '10:30')),
		item('google', 'Podcast guest: Lena Park', null, d(4, '13:00'), d(4, '14:00')),
		item('due', 'Publish episode 14', 'Podcast', d(4, '15:30'), d(4, '16:00')),
		// Sat Dec 5
		item('google', 'Book fair', null, '2026-12-05', '2026-12-06', true),
		item('event', 'Writing block: chapter 14', 'Fading Crown', d(5, '10:00'), d(5, '12:00'))
	];

	// Same mapping as /dashboard/calendar/+page.svelte.
	function getItemColorClass(calendarItem: CalendarItem): string {
		if (calendarItem.item_type === 'task') {
			if (calendarItem.item_kind === 'range') return 'bg-success/10 border border-success/30';
			if (calendarItem.item_kind === 'start') return 'bg-info/10 border border-info/30';
			return 'bg-warning/15 border border-warning/35';
		}
		if (isConnectedGoogleCalendarItem(calendarItem)) {
			return 'calendar-source-event bg-muted/60 border border-border';
		}
		return 'bg-accent/10 border border-accent/25';
	}

	function getItemAccentColor(calendarItem: CalendarItem): string | undefined {
		if (!isConnectedGoogleCalendarItem(calendarItem)) return undefined;
		const color = calendarItem.calendar_source_color;
		return color && HEX_COLOR.test(color) ? color : undefined;
	}

	function getItemColorStyle(calendarItem: CalendarItem): string | undefined {
		const color = getItemAccentColor(calendarItem);
		if (!color) return undefined;
		return [
			`--calendar-source-color: ${color}`,
			'border-left-width: 3px',
			`border-left-color: ${color}`,
			`background-color: color-mix(in srgb, ${color} 12%, hsl(var(--card)))`
		].join('; ');
	}

	const calendarEvents = decorateDashboardCalendarItems(fixtureItems, new Map()).map(
		(calendarItem) => ({
			summary: getDashboardCalendarItemTitle(calendarItem),
			start: { dateTime: calendarItem.start_at },
			end: { dateTime: calendarItem.end_at || calendarItem.start_at },
			allDay: calendarItem.all_day ?? false,
			itemType: calendarItem.item_type,
			itemKind: calendarItem.item_kind,
			colorClass: getItemColorClass(calendarItem),
			colorStyle: getItemColorStyle(calendarItem),
			accentColor: getItemAccentColor(calendarItem),
			sourceLabel: calendarItem.calendar_source_label ?? undefined,
			calendarItem
		})
	);

	// The real page shows the whole day; the shot keeps the waking hours.
	const workingHours = {
		work_start_time: '08:00',
		work_end_time: '18:00',
		working_days: [0, 1, 2, 3, 4, 5, 6]
	};
</script>

<svelte:head>
	<meta name="robots" content="noindex" />
	<title>Homepage shot: calendar</title>
</svelte:head>

<div class="min-h-screen bg-background {phone ? 'p-0' : 'p-6'}">
	<div
		id="shot"
		class="mx-auto overflow-clip rounded-lg border border-border bg-card shadow-ink {phone
			? 'w-full'
			: 'w-[1000px]'}"
	>
		<CalendarView
			viewMode={phone ? 'day' : 'week'}
			currentDate={WEEK_ANCHOR}
			events={calendarEvents}
			{workingHours}
		>
			{#snippet toolbarStart()}
				<span
					class="-ml-1 inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground"
				>
					<ArrowLeft class="h-4 w-4" />
				</span>
				<h1 class="text-base font-semibold text-foreground">Calendar</h1>
			{/snippet}
			{#snippet toolbarEnd()}
				<Button variant="ghost" size="sm" class="relative p-1.5 sm:px-2.5">
					<SlidersHorizontal class="h-4 w-4 shrink-0 sm:mr-1.5" />
					<span class="sr-only sm:not-sr-only">Filters</span>
				</Button>
			{/snippet}
		</CalendarView>
	</div>
</div>
