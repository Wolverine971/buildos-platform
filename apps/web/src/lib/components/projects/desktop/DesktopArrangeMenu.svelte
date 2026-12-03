<!-- apps/web/src/lib/components/projects/desktop/DesktopArrangeMenu.svelte -->
<!--
	One small button for how the projects are laid out: as icons or as a list, and in what
	order. It fits on the same line as the Unsorted / Projects switch on a phone.
-->
<script lang="ts">
	import { Check, ChevronDown, LayoutGrid, List } from '$lib/icons/lucide';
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

	const panelId = $props.id();
	let open = $state(false);
	let wrap = $state<HTMLElement | null>(null);
	let trigger = $state<HTMLButtonElement | null>(null);
	const viewLabel = $derived(VIEWS.find((option) => option.value === view)!.label);
	const sortLabel = $derived(SORTS.find((option) => option.value === sort)!.label);
	const ViewIcon = $derived(view === 'list' ? List : LayoutGrid);

	function choose(apply: () => void) {
		apply();
		open = false;
		trigger?.focus();
	}

	function outside(event: PointerEvent) {
		if (open && wrap && !wrap.contains(event.target as Node)) open = false;
	}

	function key(event: KeyboardEvent) {
		if (!open || event.key !== 'Escape') return;
		// The menu takes this Escape; an open card underneath stays open.
		event.preventDefault();
		event.stopPropagation();
		open = false;
		trigger?.focus();
	}
</script>

<svelte:window onpointerdown={outside} />

<div class="relative" bind:this={wrap} onkeydown={key} role="presentation">
	<button
		bind:this={trigger}
		type="button"
		class="trigger pressable"
		aria-expanded={open}
		aria-controls={panelId}
		aria-label={`Arrange projects: ${viewLabel}, ${sortLabel}`}
		onclick={() => (open = !open)}
	>
		<ViewIcon class="size-4 shrink-0" aria-hidden="true" />
		<span>{sortLabel}</span>
		<ChevronDown
			class="size-3.5 shrink-0 transition-transform motion-reduce:transition-none {open
				? 'rotate-180'
				: ''}"
			aria-hidden="true"
		/>
	</button>
	{#if open}
		<div id={panelId} class="panel">
			<div role="group" aria-label="Show projects as" class="grid gap-0.5">
				<p class="heading">Show as</p>
				{#each VIEWS as option (option.value)}
					{@const Icon = option.icon}
					<button
						type="button"
						class="choice"
						aria-pressed={view === option.value}
						onclick={() => choose(() => onView(option.value))}
					>
						<Icon class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
						<span class="flex-1">{option.label}</span>
						{#if view === option.value}<Check
								class="size-4 shrink-0"
								aria-hidden="true"
							/>{/if}
					</button>
				{/each}
			</div>
			<div
				role="group"
				aria-label="Order projects"
				class="mt-1 grid gap-0.5 border-t border-border pt-1"
			>
				<p class="heading">Order</p>
				{#each SORTS as option (option.value)}
					<button
						type="button"
						class="choice"
						aria-pressed={sort === option.value}
						onclick={() => choose(() => onSort(option.value))}
					>
						<span class="flex-1 pl-6">{option.label}</span>
						{#if sort === option.value}<Check
								class="size-4 shrink-0"
								aria-hidden="true"
							/>{/if}
					</button>
				{/each}
			</div>
		</div>
	{/if}
</div>

<style>
	.trigger {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 44px;
		padding: 0 10px;
		border-radius: 10px;
		font-size: 13px;
		font-weight: 500;
		white-space: nowrap;
		color: hsl(var(--muted-foreground));
		transition:
			color 140ms cubic-bezier(0.22, 1, 0.36, 1),
			background-color 140ms cubic-bezier(0.22, 1, 0.36, 1);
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
	.trigger:focus-visible,
	.choice:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}
	.panel {
		position: absolute;
		right: 0;
		top: calc(100% + 4px);
		z-index: 40;
		width: 208px;
		padding: 6px;
		border-radius: 12px;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
		box-shadow: var(--shadow-ink-strong);
	}
	.heading {
		padding: 6px 10px 2px;
		font-size: 11px;
		font-weight: 500;
		color: hsl(var(--muted-foreground));
	}
	.choice {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		padding: 0 10px;
		border-radius: 8px;
		font-size: 14px;
		text-align: left;
		color: hsl(var(--foreground));
	}
	@media (pointer: fine) {
		.choice {
			min-height: 34px;
			font-size: 13px;
		}
	}
	.choice:hover {
		background: hsl(var(--muted));
	}
</style>
