<!-- apps/web/src/lib/components/projects/desktop/DesktopArrangeMenu.svelte -->
<!--
	One small button for how the projects are laid out: as icons or as a list, and in what
	order. It fits on the same line as the Unsorted / Projects switch on a phone. The menu
	itself (placement, keys, Esc, outside press) is the shared ui/Menu.
-->
<script lang="ts">
	import { ChevronDown, LayoutGrid, List } from '$lib/icons/lucide';
	import Menu from '$lib/components/ui/Menu.svelte';
	import MenuItem from '$lib/components/ui/MenuItem.svelte';
	import type { DesktopSort, DesktopView } from './desktop-model';

	let {
		view,
		sort,
		onView,
		onSort
	}: {
		view: DesktopView;
		sort: DesktopSort;
		onView: (next: DesktopView) => void;
		onSort: (next: DesktopSort) => void;
	} = $props();

	const VIEWS: { value: DesktopView; label: string; icon: typeof List }[] = [
		{ value: 'icons', label: 'Icons', icon: LayoutGrid },
		{ value: 'list', label: 'List', icon: List }
	];
	const SORTS: { value: DesktopSort; label: string }[] = [
		{ value: 'recent', label: 'Recent' },
		{ value: 'activity', label: 'By activity' }
	];

	const viewLabel = $derived(VIEWS.find((option) => option.value === view)!.label);
	const sortLabel = $derived(SORTS.find((option) => option.value === sort)!.label);
	const ViewIcon = $derived(view === 'list' ? List : LayoutGrid);
</script>

<Menu label="Arrange projects" width="208px">
	{#snippet trigger(props)}
		<button
			{...props}
			type="button"
			class="trigger pressable"
			aria-label={`Arrange projects: ${viewLabel}, ${sortLabel}`}
		>
			<ViewIcon class="size-4 shrink-0" aria-hidden="true" />
			<span>{sortLabel}</span>
			<ChevronDown class="chevron size-3.5 shrink-0" aria-hidden="true" />
		</button>
	{/snippet}
	<div role="group" aria-label="Show projects as">
		<p class="ink-menu-heading">Show as</p>
		{#each VIEWS as option (option.value)}
			<MenuItem
				icon={option.icon}
				checked={view === option.value}
				onSelect={() => onView(option.value)}
			>
				{option.label}
			</MenuItem>
		{/each}
	</div>
	<div class="ink-menu-sep" role="separator"></div>
	<div role="group" aria-label="Order projects">
		<p class="ink-menu-heading">Order</p>
		{#each SORTS as option (option.value)}
			<MenuItem checked={sort === option.value} onSelect={() => onSort(option.value)}>
				<!-- Lines up with the labels above: a 16px icon plus the row's 10px gap. -->
				<span class="pl-[1.625rem]">{option.label}</span>
			</MenuItem>
		{/each}
	</div>
</Menu>

<style>
	.trigger {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 44px;
		padding: 0 10px;
		border-radius: 8px;
		font-size: 12px;
		font-weight: 500;
		white-space: nowrap;
		color: hsl(var(--muted-foreground));
	}
	@media (pointer: fine) {
		.trigger {
			min-height: 32px;
		}
	}
	.trigger:hover,
	.trigger[aria-expanded='true'] {
		color: hsl(var(--foreground));
		background: hsl(var(--muted));
	}
	.trigger :global(.chevron) {
		transition: transform var(--motion-hover) var(--ease-out);
	}
	.trigger[aria-expanded='true'] :global(.chevron) {
		transform: rotate(180deg);
	}
	@media (prefers-reduced-motion: reduce) {
		.trigger :global(.chevron) {
			transition: none;
		}
	}
</style>
