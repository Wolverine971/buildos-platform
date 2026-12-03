<!-- apps/web/src/lib/components/project/workspace/ProjectOverviewAddMenu.svelte -->
<!--
	One "+ Add" menu for the Overview instead of an always-visible Add button per card.
	Same menu pattern as ProjectWorkspaceOptionsMenu: portalled, arrow-key navigation,
	Escape and outside click close it and hand focus back to the trigger.
-->
<script lang="ts">
	import { portal } from '$lib/attachments/portal';
	import Button from '$lib/components/ui/Button.svelte';
	import { AlertTriangle, Flag, ListChecks, Plus, Target, Workflow } from '$lib/icons/lucide';

	type OverviewAddKind = 'task' | 'goal' | 'plan' | 'milestone' | 'risk';

	let { onAdd }: { onAdd: (kind: OverviewAddKind) => void } = $props();

	const ITEMS = [
		{ kind: 'task', label: 'Task', icon: ListChecks },
		{ kind: 'goal', label: 'Goal', icon: Target },
		{ kind: 'plan', label: 'Plan', icon: Workflow },
		{ kind: 'milestone', label: 'Milestone', icon: Flag },
		{ kind: 'risk', label: 'Risk', icon: AlertTriangle }
	] as const;

	let showMenu = $state(false);
	let menuPosition = $state({ top: 0, right: 8 });
	let menuTrigger = $state<HTMLButtonElement | null>(null);

	function menuItems(menu: HTMLElement): HTMLButtonElement[] {
		return Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
	}

	/** Focus lands on the first item when the menu opens. */
	function focusFirstItem(menu: HTMLElement) {
		menuItems(menu)[0]?.focus();
	}

	function openMenu(event: MouseEvent) {
		const trigger = event.currentTarget as HTMLButtonElement;
		const rect = trigger.getBoundingClientRect();
		const estimatedMenuHeight = 240;
		menuTrigger = trigger;
		menuPosition = {
			top: Math.max(
				8,
				Math.min(rect.bottom + 4, window.innerHeight - estimatedMenuHeight - 8)
			),
			right: Math.max(8, window.innerWidth - rect.right)
		};
		showMenu = true;
	}

	function closeMenu(restoreFocus = true) {
		if (!showMenu) return;
		showMenu = false;
		if (restoreFocus) menuTrigger?.focus();
	}

	function choose(kind: OverviewAddKind) {
		closeMenu(false);
		onAdd(kind);
	}

	function handleMenuKeydown(event: KeyboardEvent) {
		const items = menuItems(event.currentTarget as HTMLElement);
		if (items.length === 0) return;
		const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
		switch (event.key) {
			case 'ArrowDown':
				event.preventDefault();
				items[(currentIndex + 1 + items.length) % items.length]?.focus();
				break;
			case 'ArrowUp':
				event.preventDefault();
				items[(currentIndex - 1 + items.length) % items.length]?.focus();
				break;
			case 'Home':
				event.preventDefault();
				items[0]?.focus();
				break;
			case 'End':
				event.preventDefault();
				items[items.length - 1]?.focus();
				break;
			case 'Escape':
				event.preventDefault();
				closeMenu();
				break;
			case 'Tab':
				closeMenu(false);
				break;
		}
	}
</script>

<svelte:window onresize={() => closeMenu(false)} onscroll={() => closeMenu(false)} />

<Button
	variant="outline"
	size="sm"
	icon={Plus}
	aria-label="Add to this project"
	aria-haspopup="menu"
	aria-expanded={showMenu}
	onclick={openMenu}
>
	<span class="hidden sm:inline">Add</span>
</Button>

{#if showMenu}
	<button
		{@attach portal()}
		type="button"
		tabindex="-1"
		aria-hidden="true"
		class="fixed inset-0 z-[9998] bg-transparent"
		onclick={() => closeMenu()}
	></button>
	<div
		{@attach portal()}
		{@attach focusFirstItem}
		role="menu"
		aria-label="Add to this project"
		tabindex="-1"
		onkeydown={handleMenuKeydown}
		class="fixed z-[9999] w-48 rounded-lg border border-border bg-card py-1 shadow-ink-strong"
		style="top: {menuPosition.top}px; right: {menuPosition.right}px;"
	>
		{#each ITEMS as item (item.kind)}
			{@const Icon = item.icon}
			<button
				type="button"
				role="menuitem"
				tabindex="-1"
				class="menu-item"
				onclick={() => choose(item.kind)}
			>
				<Icon class="h-4 w-4 text-muted-foreground" />
				{item.label}
			</button>
		{/each}
	</div>
{/if}

<style>
	.menu-item {
		display: flex;
		min-height: 44px;
		width: 100%;
		align-items: center;
		gap: 0.75rem;
		padding: 0.5rem 0.75rem;
		text-align: left;
		font-size: 0.875rem;
		color: hsl(var(--foreground));
		transition: background-color 120ms ease;
	}

	.menu-item:hover {
		background: hsl(var(--muted));
	}

	.menu-item:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}

	@media (prefers-reduced-motion: reduce) {
		.menu-item {
			transition: none;
		}
	}
</style>
