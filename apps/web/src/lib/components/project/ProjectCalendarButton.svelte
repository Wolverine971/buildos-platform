<!-- apps/web/src/lib/components/project/ProjectCalendarButton.svelte -->
<!--
	Header shortcut to the project's calendar. With a calendar linked it opens it; without one,
	people who can edit the project see "Create project calendar", which starts the setup flow.
-->
<script lang="ts">
	import Button from '$lib/components/ui/Button.svelte';
	import { Calendar, CalendarPlus } from '$lib/icons/lucide';
	import {
		fetchProjectCalendarSummary,
		type ProjectCalendarSummary
	} from './project-calendar-summary';

	let {
		projectId,
		refreshKey = 0,
		canEdit = false,
		onOpen,
		onCreate,
		calendar = $bindable(null)
	}: {
		projectId: string;
		/** Bump after the calendar is created, changed or removed to re-check it. */
		refreshKey?: number;
		canEdit?: boolean;
		onOpen: () => void;
		onCreate?: () => void;
		/** The linked calendar once loaded, so the page can reuse it (Activity's Schedule box). */
		calendar?: ProjectCalendarSummary | null;
	} = $props();

	let loaded = $state(false);
	let requestId = 0;

	async function load(id: string) {
		const request = ++requestId;
		try {
			const next = await fetchProjectCalendarSummary(id);
			if (request === requestId) calendar = next;
		} catch {
			// A missing shortcut is fine; the ⋯ menu still opens the calendar.
			if (request === requestId) calendar = null;
		} finally {
			if (request === requestId) loaded = true;
		}
	}

	$effect(() => {
		void refreshKey;
		void load(projectId);
	});
</script>

{#if calendar}
	<Button
		variant="outline"
		size="sm"
		icon={Calendar}
		class="rounded-lg shadow-none max-sm:px-2"
		title="Open {calendar.name}"
		onclick={onOpen}
	>
		<span class="hidden items-center gap-1.5 sm:inline-flex">
			{#if calendar.color}
				<span
					class="h-2 w-2 rounded-full"
					style:background-color={calendar.color}
					aria-hidden="true"
				></span>
			{/if}
			Calendar
		</span>
		<span class="sr-only sm:hidden">Open project calendar</span>
	</Button>
{:else if loaded && canEdit && onCreate}
	<Button
		variant="outline"
		size="sm"
		icon={CalendarPlus}
		class="rounded-lg shadow-none max-sm:px-2"
		title="Put this project's dates on a calendar"
		onclick={onCreate}
	>
		<span class="hidden sm:inline">Create project calendar</span>
		<span class="sr-only sm:hidden">Create project calendar</span>
	</Button>
{/if}
