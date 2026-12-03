<!-- apps/web/src/lib/components/project/ProjectCalendarButton.svelte -->
<!--
	Header shortcut to the project's own calendar. Shows only when the project has one linked;
	projects without one set it up from the ⋯ menu.
-->
<script lang="ts">
	import Button from '$lib/components/ui/Button.svelte';
	import { Calendar } from '$lib/icons/lucide';
	import {
		fetchProjectCalendarSummary,
		type ProjectCalendarSummary
	} from './project-calendar-summary';

	let {
		projectId,
		refreshKey = 0,
		onOpen
	}: {
		projectId: string;
		/** Bump after the calendar is created, changed or removed to re-check it. */
		refreshKey?: number;
		onOpen: () => void;
	} = $props();

	let calendar = $state<ProjectCalendarSummary | null>(null);
	let requestId = 0;

	async function load(id: string) {
		const request = ++requestId;
		try {
			const next = await fetchProjectCalendarSummary(id);
			if (request === requestId) calendar = next;
		} catch {
			// A missing shortcut is fine; the ⋯ menu still opens the calendar.
			if (request === requestId) calendar = null;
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
		class="rounded-lg shadow-none"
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
{/if}
