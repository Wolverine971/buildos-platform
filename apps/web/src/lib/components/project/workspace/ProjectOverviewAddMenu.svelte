<!-- apps/web/src/lib/components/project/workspace/ProjectOverviewAddMenu.svelte -->
<!--
	One "+ Add" menu for the Overview instead of an always-visible Add button per card.
	The shared Menu handles placement, keys, focus and closing.
-->
<script lang="ts">
	import Button from '$lib/components/ui/Button.svelte';
	import IconButton from '$lib/components/ui/IconButton.svelte';
	import Menu from '$lib/components/ui/Menu.svelte';
	import MenuItem from '$lib/components/ui/MenuItem.svelte';
	import { AlertTriangle, Flag, ListChecks, Plus, Target, Workflow } from '$lib/icons/lucide';

	type OverviewAddKind = 'task' | 'goal' | 'plan' | 'milestone' | 'risk';

	let {
		onAdd,
		quiet = false
	}: {
		onAdd: (kind: OverviewAddKind) => void;
		/** A plain icon (the phone tab row) instead of an outlined button. */
		quiet?: boolean;
	} = $props();

	const ITEMS = [
		{ kind: 'task', label: 'Task', icon: ListChecks },
		{ kind: 'goal', label: 'Goal', icon: Target },
		{ kind: 'plan', label: 'Plan', icon: Workflow },
		{ kind: 'milestone', label: 'Milestone', icon: Flag },
		{ kind: 'risk', label: 'Risk', icon: AlertTriangle }
	] as const;
</script>

<Menu label="Add to this project">
	{#snippet trigger(props)}
		{#if quiet}
			<!-- The phone tab row clips its edges, so the focus ring sits inside. -->
			<IconButton {...props} label="Add to this project" icon={Plus} size="lg" focusInset />
		{:else}
			<Button
				{...props}
				variant="outline"
				size="sm"
				icon={Plus}
				aria-label="Add to this project"
			>
				<span class="hidden sm:inline">Add</span>
			</Button>
		{/if}
	{/snippet}
	{#each ITEMS as item (item.kind)}
		<MenuItem icon={item.icon} onSelect={() => onAdd(item.kind)}>{item.label}</MenuItem>
	{/each}
</Menu>
