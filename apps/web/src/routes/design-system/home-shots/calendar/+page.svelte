<!-- apps/web/src/routes/design-system/home-shots/calendar/+page.svelte -->
<!-- Screenshot harness for the homepage: the real dashboard calendar (CalendarView) showing a
     made-up week for a solo creator (home-sample-week.ts), placed around today. Fixture data
     only: no database, no network. ?phone=1 shows the phone shot: today's day view, full width.
     Captures are the homepage's fallback before its live calendar loads, and the email picture. -->
<script lang="ts">
	import { page } from '$app/state';
	import { startOfDay } from 'date-fns';
	import { ArrowLeft, SlidersHorizontal } from '$lib/icons/lucide';
	import CalendarView from '$lib/components/scheduling/CalendarView.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import {
		SAMPLE_WORKING_HOURS,
		sampleCalendarEvents
	} from '$lib/components/landing/home-sample-week';

	// Today, or the capture script's pinned clock. The homepage draws the same week live.
	const today = startOfDay(new Date());
	const phone = $derived(page.url.searchParams.get('phone') === '1');
	const calendarEvents = sampleCalendarEvents(today);
	const workingHours = SAMPLE_WORKING_HOURS;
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
			currentDate={today}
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
