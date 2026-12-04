<!-- apps/web/src/lib/components/ui/MenuItem.svelte -->
<!--
	One row of a Menu. A pick runs onSelect and closes the menu (keepOpen leaves it open).
	Give `checked` for a choice among options: the row becomes a radio (or a checkbox with
	kind="checkbox") and shows a check when picked. `hint` adds a muted second line;
	tone="danger" colors it as destructive.
-->
<script lang="ts">
	import { getContext, type Snippet } from 'svelte';
	import type { HTMLButtonAttributes } from 'svelte/elements';
	import { Check, type Icon as LucideIcon } from '$lib/icons/lucide';
	import { MENU_CONTEXT, type MenuContext } from './Menu.svelte';

	let {
		onSelect,
		icon: Icon,
		hint,
		checked,
		kind = 'radio',
		tone = 'default',
		keepOpen = false,
		disabled = false,
		children,
		class: extraClass = '',
		...rest
	}: Omit<HTMLButtonAttributes, 'onselect' | 'children'> & {
		onSelect?: () => void;
		icon?: LucideIcon;
		hint?: string;
		checked?: boolean;
		kind?: 'radio' | 'checkbox';
		tone?: 'default' | 'danger';
		keepOpen?: boolean;
		children: Snippet;
	} = $props();

	const menu = getContext<MenuContext | undefined>(MENU_CONTEXT);
	const role = $derived(
		checked === undefined
			? 'menuitem'
			: kind === 'checkbox'
				? 'menuitemcheckbox'
				: 'menuitemradio'
	);

	function select() {
		onSelect?.();
		if (!keepOpen) void menu?.close();
	}
</script>

<button
	{...rest}
	type="button"
	{role}
	tabindex="-1"
	aria-checked={checked === undefined ? undefined : checked}
	{disabled}
	data-tone={tone === 'danger' ? 'danger' : undefined}
	class="ink-menu-item {extraClass}"
	onclick={select}
>
	{#if Icon}
		<Icon class="size-4 shrink-0 {tone === 'danger' ? '' : 'text-muted-foreground'}" />
	{/if}
	{#if hint}
		<span class="flex min-w-0 flex-1 flex-col">
			<span>{@render children()}</span>
			<span class="text-xs text-muted-foreground">{hint}</span>
		</span>
	{:else}
		<span class="min-w-0 flex-1">{@render children()}</span>
	{/if}
	{#if checked}
		<Check class="size-4 shrink-0" aria-hidden="true" />
	{/if}
</button>
