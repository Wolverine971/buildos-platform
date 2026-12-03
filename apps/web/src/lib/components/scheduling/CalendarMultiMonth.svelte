<!-- apps/web/src/lib/components/scheduling/CalendarMultiMonth.svelte -->
<!--
	The zoomed-out calendar levels: 3 months, 6 months and a year. Each step out shows less per
	day so the whole span stays readable: 3 months shows short titles, 6 months colored bars,
	a year a heat square per day. Clicking a month opens it; clicking a day opens its week.
	Events marked `muted` (the person's own calendar laid behind a project) are drawn faint and
	never count toward the year view's heat.
-->
<script lang="ts">
	import { format } from 'date-fns';
	import { getMonthDates } from '$lib/utils/schedulingUtils';
	import { getMultiMonthStarts, type MultiMonthViewMode } from '$lib/utils/calendar-zoom';

	export interface MultiMonthDayEvent {
		title: string;
		allDay: boolean;
		start: Date;
		muted: boolean;
		markerKind: 'range' | 'start' | 'due' | null;
		accentColor?: string | null;
	}

	interface Props {
		mode: MultiMonthViewMode;
		anchor: Date;
		getDayEvents: (date: Date) => MultiMonthDayEvent[];
		onopenMonth: (monthStart: Date) => void;
		onopenWeek: (date: Date) => void;
	}

	let { mode, anchor, getDayEvents, onopenMonth, onopenWeek }: Props = $props();

	const DOW = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

	let months = $derived(
		getMultiMonthStarts(anchor, mode).map((monthStart) => {
			const dates = getMonthDates(monthStart);
			const weeks: Date[][] = [];
			for (let i = 0; i < dates.length; i += 7) weeks.push(dates.slice(i, i + 7));
			return { monthStart, weeks };
		})
	);

	let gridClass = $derived(
		mode === 'quarter'
			? 'grid-cols-1 md:grid-cols-3'
			: mode === 'half'
				? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
				: 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4'
	);

	function sameDay(a: Date, b: Date): boolean {
		return (
			a.getFullYear() === b.getFullYear() &&
			a.getMonth() === b.getMonth() &&
			a.getDate() === b.getDate()
		);
	}

	const today = new Date();

	function monthTitle(monthStart: Date, index: number): string {
		const showYear = index === 0 || monthStart.getMonth() === 0;
		return format(monthStart, showYear ? 'MMMM yyyy' : 'MMMM');
	}

	function dayLabel(date: Date, events: MultiMonthDayEvent[]): string {
		const day = format(date, 'EEE, MMM d');
		if (events.length === 0) return `${day}: nothing. Open this week`;
		const titles = events.map((event) => event.title).join(', ');
		return `${day}: ${titles}. Open this week`;
	}

	function barClass(event: MultiMonthDayEvent): string {
		if (event.muted) return 'bg-muted-foreground/30';
		if (event.markerKind === 'due') return 'bg-warning';
		if (event.markerKind === 'start') return 'bg-info';
		if (event.markerKind === 'range') return 'bg-success';
		return event.accentColor ? '' : 'bg-accent';
	}

	function barStyle(event: MultiMonthDayEvent): string | undefined {
		if (event.muted || event.markerKind || !event.accentColor) return undefined;
		return `background-color: ${event.accentColor}`;
	}

	function chipClass(event: MultiMonthDayEvent): string {
		if (event.muted) {
			return 'border border-dashed border-border text-muted-foreground calendar-muted-stripes';
		}
		if (event.markerKind === 'due') return 'bg-warning/15 text-foreground';
		if (event.markerKind === 'start') return 'bg-info/10 text-foreground';
		if (event.markerKind === 'range') return 'bg-success/10 text-foreground';
		return 'bg-accent/10 text-foreground';
	}

	/** Year view: how busy a day is with project work. Your own events never add heat. */
	function heatClass(events: MultiMonthDayEvent[]): string {
		const count = events.filter((event) => !event.muted).length;
		if (count === 0) {
			return events.length > 0 ? 'calendar-muted-stripes bg-muted' : 'bg-muted/60';
		}
		if (count === 1) return 'bg-accent/30';
		if (count === 2) return 'bg-accent/50';
		if (count === 3) return 'bg-accent/75';
		return 'bg-accent';
	}
</script>

<div class="grid gap-x-6 gap-y-5 p-3 sm:p-4 {gridClass}">
	{#each months as month, index (month.monthStart.getTime())}
		<section class="min-w-0" aria-label={format(month.monthStart, 'MMMM yyyy')}>
			<button
				type="button"
				onclick={() => onopenMonth(month.monthStart)}
				class="mb-1 rounded-md px-1 py-0.5 text-left text-sm font-semibold text-foreground transition-colors hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
				title="Open {format(month.monthStart, 'MMMM yyyy')}"
			>
				{monthTitle(month.monthStart, index)}
			</button>
			<div class="grid grid-cols-7 {mode === 'year' ? 'gap-0.5' : 'gap-1'}">
				{#each DOW as letter, dowIndex (dowIndex)}
					<span
						class="pb-0.5 text-2xs font-semibold text-muted-foreground {mode === 'year'
							? 'text-center'
							: 'pl-1'}"
						aria-hidden="true">{letter}</span
					>
				{/each}
				{#each month.weeks as week (week[0]?.getTime())}
					{#each week as date (date.getTime())}
						{@const inMonth = date.getMonth() === month.monthStart.getMonth()}
						{#if !inMonth}
							<span aria-hidden="true"></span>
						{:else}
							{@const events = getDayEvents(date)}
							{@const isToday = sameDay(date, today)}
							{#if mode === 'year'}
								<button
									type="button"
									onclick={() => onopenWeek(date)}
									title={dayLabel(date, events)}
									aria-label={dayLabel(date, events)}
									class="h-5 rounded-[3px] transition-[filter] hover:brightness-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none {heatClass(
										events
									)} {isToday ? 'ring-2 ring-foreground ring-inset' : ''}"
								></button>
							{:else}
								<button
									type="button"
									onclick={() => onopenWeek(date)}
									title={dayLabel(date, events)}
									aria-label={dayLabel(date, events)}
									class="flex min-w-0 flex-col items-stretch gap-0.5 overflow-hidden rounded-md border bg-card text-left transition-colors hover:bg-muted/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none {mode ===
									'quarter'
										? 'h-[4.5rem] p-1'
										: 'h-10 px-1 py-0.5'} {isToday
										? 'border-foreground'
										: 'border-border'}"
								>
									<span
										class="tabular-nums leading-none {isToday
											? 'inline-flex h-4 w-4 items-center justify-center self-start rounded-full bg-accent text-2xs font-semibold text-accent-foreground'
											: 'text-2xs font-medium text-foreground'}"
									>
										{date.getDate()}
									</span>
									{#if mode === 'quarter'}
										<!-- Cells are narrow at 3 months: one name, wrapped, reads better
										     than two names cut to a few letters. -->
										{#if events[0]}
											<span
												class="line-clamp-3 hyphens-auto break-words rounded px-1 py-px text-[10.5px] leading-[13px] {chipClass(
													events[0]
												)}">{events[0].title}</span
											>
										{/if}
										{#if events.length > 1}
											<span
												class="px-1 text-[10.5px] leading-3 text-muted-foreground"
												>+{events.length - 1} more</span
											>
										{/if}
									{:else}
										{#each events.slice(0, 2) as event, eventIndex (eventIndex)}
											<span
												class="block h-1 w-full rounded-full {barClass(
													event
												)}"
												style={barStyle(event)}
												aria-hidden="true"
											></span>
										{/each}
									{/if}
								</button>
							{/if}
						{/if}
					{/each}
				{/each}
			</div>
		</section>
	{/each}
</div>

<style>
	:global(.calendar-muted-stripes) {
		background-image: repeating-linear-gradient(
			45deg,
			hsl(var(--muted-foreground) / 0.14) 0 3px,
			transparent 3px 6px
		);
	}
</style>
