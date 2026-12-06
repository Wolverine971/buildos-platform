<!-- apps/web/src/lib/components/landing/HomeLiveWeek.svelte -->
<!--
  The homepage's calendar and daily brief, drawn live by the real components (CalendarView and
  the brief's own text renderer) around the visitor's today, so the day, the date and the
  now-line are always current. Each one renders at the size it was designed for and is scaled
  to fit its column, like a screenshot. Not interactive.
  HomepageV2 loads this when the section gets near the screen and shows the saved screenshots
  until then. The window around the brief mirrors DailyBriefModal (Modal's header, the footer's
  buttons) without opening a dialog.
-->
<script lang="ts">
	import { startOfDay } from 'date-fns';
	import { MediaQuery } from 'svelte/reactivity';
	import { ArrowLeft, Copy, Download, RefreshCw, SlidersHorizontal, X } from '$lib/icons/lucide';
	import CalendarView from '$lib/components/scheduling/CalendarView.svelte';
	import DailyBriefMarkdown from '$lib/components/briefs/DailyBriefMarkdown.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import HomeScaledFrame from './HomeScaledFrame.svelte';
	import {
		SAMPLE_WORKING_HOURS,
		sampleBriefMarkdown,
		sampleCalendarEvents
	} from './home-sample-week';

	/** Phones get the calendar's day view and a narrower brief, like the phone screenshots. */
	const phone = new MediaQuery('max-width: 640px');

	// The visitor's today. This only renders in the browser, so it is their clock and time zone.
	const today = startOfDay(new Date());
	const events = sampleCalendarEvents(today);
	const briefMarkdown = sampleBriefMarkdown(today);
</script>

{#snippet calendar()}
	<div class="h-full overflow-clip rounded-lg border border-border bg-card">
		<CalendarView
			viewMode={phone.current ? 'day' : 'week'}
			currentDate={today}
			{events}
			workingHours={SAMPLE_WORKING_HOURS}
		>
			{#snippet toolbarStart()}
				<span
					class="-ml-1 inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground"
				>
					<ArrowLeft class="h-4 w-4" />
				</span>
				<span class="text-base font-semibold text-foreground">Calendar</span>
			{/snippet}
			{#snippet toolbarEnd()}
				<Button variant="ghost" size="sm" class="relative p-1.5 sm:px-2.5" tabindex={-1}>
					<SlidersHorizontal class="h-4 w-4 shrink-0 sm:mr-1.5" />
					<span class="sr-only sm:not-sr-only">Filters</span>
				</Button>
			{/snippet}
		</CalendarView>
	</div>
{/snippet}

{#snippet brief()}
	<div
		class="wt-plate tx tx-frame tx-weak ink-frame flex h-full flex-col overflow-hidden rounded-lg"
	>
		<div
			class="flex h-12 flex-shrink-0 items-center justify-between gap-3 border-b border-border bg-muted px-4"
		>
			<span class="truncate text-base font-medium text-foreground">Daily Brief</span>
			<span
				class="-mr-2 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-muted-foreground"
			>
				<X class="h-4 w-4" />
			</span>
		</div>
		<div class="min-h-0 flex-1 overflow-hidden px-3 py-4 sm:px-4 sm:py-6">
			<DailyBriefMarkdown markdown={briefMarkdown} />
		</div>
		<div class="flex-shrink-0 border-t border-border bg-muted/50 px-3 py-3 sm:px-4">
			<div class="flex flex-wrap items-center gap-2">
				<Button variant="primary" size="sm" class="min-w-0 gap-1.5 pl-1.5" tabindex={-1}>
					<img
						src="/brain-bolt.webp"
						alt=""
						class="h-6 w-6 shrink-0 rounded object-cover"
						width="24"
						height="24"
						decoding="async"
					/>
					Chat about this brief
				</Button>
				<Button variant="outline" size="sm" icon={Copy} tabindex={-1}>
					<span class="hidden sm:inline">Copy</span>
				</Button>
				<Button variant="outline" size="sm" icon={Download} tabindex={-1}>
					<span class="hidden sm:inline">Download</span>
				</Button>
				<Button
					variant="outline"
					size="sm"
					icon={RefreshCw}
					class="sm:ml-auto"
					tabindex={-1}
				>
					<span class="hidden sm:inline">Regenerate brief</span>
				</Button>
			</div>
		</div>
	</div>
{/snippet}

<!-- 3fr / 2fr matches the two frames' widths, so both show at the same scale. -->
<div
	class="grid grid-cols-[minmax(0,1fr)] items-start gap-8 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] md:gap-5"
>
	<figure>
		<HomeScaledFrame
			width={phone.current ? 400 : 1000}
			height={phone.current ? 373 : 642}
			label="The BuildOS calendar for this week: project tasks, due dates, work blocks, and Google Calendar events, with today highlighted."
		>
			{@render calendar()}
		</HomeScaledFrame>
		<figcaption class="mt-3 text-center text-sm text-muted-foreground">
			Your calendar: tasks, work blocks and Google events in one place.
		</figcaption>
	</figure>

	<figure>
		<HomeScaledFrame
			width={phone.current ? 400 : 664}
			height={phone.current ? 744 : 680}
			label="Today's BuildOS daily brief: a short read on the day, what is due, what got done, and a Start Here list of three tasks."
		>
			{@render brief()}
		</HomeScaledFrame>
		<figcaption class="mt-3 text-center text-sm text-muted-foreground">
			Your daily brief, ready each morning in the app, or in your inbox if you turn on email.
		</figcaption>
	</figure>
</div>
