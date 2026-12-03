<!-- apps/web/src/lib/components/ontology/TaskScheduleField.svelte -->
<!--
	A task's Start or Due: a day, plus a time only when one was added. No time
	means a plain date, the same day for every teammate wherever they are; the
	value is then a bare YYYY-MM-DD (see task-schedule-input.ts).
-->
<script lang="ts">
	import TextInput from '$lib/components/ui/TextInput.svelte';
	import {
		DEFAULT_ADDED_TIME,
		scheduleDay,
		scheduleTime,
		withScheduleDay,
		withScheduleTime
	} from './task-schedule-input';

	let {
		id,
		boundary,
		value = $bindable(''),
		disabled = false,
		size = 'sm'
	}: {
		id: string;
		boundary: 'start' | 'end';
		value?: string;
		disabled?: boolean;
		size?: 'sm' | 'md';
	} = $props();

	const day = $derived(scheduleDay(value));
	const time = $derived(scheduleTime(value));
	const word = $derived(boundary === 'start' ? 'start' : 'due');

	function inputValue(event: Event): string {
		return (event.target as HTMLInputElement | null)?.value ?? '';
	}
</script>

<div class="flex min-w-0 flex-wrap items-center gap-1.5">
	<TextInput
		{id}
		type="date"
		class="min-w-0 flex-1"
		value={day}
		oninput={(event) => (value = withScheduleDay(value, inputValue(event)))}
		{disabled}
		{size}
	/>
	{#if time}
		<TextInput
			type="time"
			class="w-28"
			aria-label={`${word === 'start' ? 'Start' : 'Due'} time`}
			value={time}
			oninput={(event) => (value = withScheduleTime(value, inputValue(event), ''))}
			{disabled}
			{size}
		/>
		<button
			type="button"
			class="min-h-8 whitespace-nowrap rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none"
			onclick={() => (value = withScheduleTime(value, '', ''))}
			{disabled}
			aria-label={`Remove ${word} time`}
		>
			No time
		</button>
	{:else if day}
		<button
			type="button"
			class="min-h-8 whitespace-nowrap rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none"
			onclick={() => (value = withScheduleTime(value, DEFAULT_ADDED_TIME[boundary], ''))}
			{disabled}
			aria-label={`Add a ${word} time`}
		>
			Add time
		</button>
	{/if}
</div>
