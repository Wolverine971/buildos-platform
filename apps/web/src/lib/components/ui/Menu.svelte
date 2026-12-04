<!-- apps/web/src/lib/components/ui/Menu.svelte -->
<!--
	The one popover menu. You render the trigger (any button, usually IconButton or Button) by
	spreading the props it hands you; the menu does the rest:
	- opens under the trigger (above it when there is no room), lined up with its right edge
	  (align="end", default) or left edge (align="start");
	- floats above everything, Modal included, so a scrolling or clipped parent never cuts it;
	- focuses its first row; Up/Down/Home/End move, Esc closes and hands focus back, Tab closes;
	- closes on a pick (MenuItem), a click or tap elsewhere, a scroll or a resize.

	<Menu label="Arrange projects">
		{#snippet trigger(props)}<IconButton {...props} label="More" icon={MoreHorizontal} />{/snippet}
		<MenuItem icon={List} onSelect={() => …}>List</MenuItem>
	</Menu>
-->
<script lang="ts" module>
	import { createAttachmentKey } from 'svelte/attachments';
	import type { Snippet } from 'svelte';

	export type MenuTriggerProps = {
		'aria-haspopup': 'menu';
		'aria-expanded': boolean;
		'aria-controls': string;
		onclick: (event: MouseEvent) => void;
		onkeydown: (event: KeyboardEvent) => void;
		[key: symbol]: (node: HTMLElement) => void;
	};

	export type MenuContext = { close: (restoreFocus?: boolean) => void };
	export const MENU_CONTEXT = Symbol('ink-menu');

	const ROWS = '[role^="menuitem"]:not([disabled]):not([aria-disabled="true"])';
</script>

<script lang="ts">
	import { setContext, tick } from 'svelte';
	import { portal } from '$lib/attachments/portal';

	let {
		label,
		align = 'end',
		width,
		open = $bindable(false),
		onOpenChange,
		class: panelClass = '',
		trigger,
		children
	}: {
		/** Names the menu for screen readers ("Add to this project"). */
		label: string;
		align?: 'start' | 'end';
		/** Panel width, any CSS length. Default: fits its rows, at least 12rem. */
		width?: string;
		open?: boolean;
		onOpenChange?: (open: boolean) => void;
		class?: string;
		trigger: Snippet<[MenuTriggerProps]>;
		children: Snippet;
	} = $props();

	const menuId = $props.id();
	let triggerEl: HTMLElement | null = null;
	let panelEl: HTMLElement | null = null;
	let pos = $state({ top: 0, left: 0 });
	let focusLast = false;

	function setOpen(next: boolean) {
		if (open === next) return;
		open = next;
		onOpenChange?.(next);
	}

	function rows(): HTMLElement[] {
		return panelEl ? Array.from(panelEl.querySelectorAll<HTMLElement>(ROWS)) : [];
	}

	/** Closes the menu. With restoreFocus, focus goes back to the trigger unless the pick
	 *  already moved it somewhere real (a dialog it opened, a field it revealed). */
	async function close(restoreFocus = true) {
		if (!open) return;
		setOpen(false);
		if (!restoreFocus) return;
		await tick();
		const active = document.activeElement;
		if (!active || active === document.body) triggerEl?.focus();
	}

	setContext<MenuContext>(MENU_CONTEXT, { close });

	function place() {
		if (!triggerEl || !panelEl) return;
		const r = triggerEl.getBoundingClientRect();
		const h = panelEl.offsetHeight;
		const w = panelEl.offsetWidth;
		const vw = window.innerWidth;
		const vh = window.innerHeight;
		const gap = 4;
		const edge = 8;
		let top = r.bottom + gap;
		if (top + h > vh - edge && r.top - gap - h >= edge) top = r.top - gap - h;
		top = Math.max(edge, Math.min(top, vh - h - edge));
		let left = align === 'end' ? r.right - w : r.left;
		left = Math.max(edge, Math.min(left, vw - w - edge));
		pos = { top, left };
	}

	function attachPanel(node: HTMLElement) {
		panelEl = node;
		// A direct listener, not a delegated one: Esc must stop here, before any page-level
		// handler (a card or modal that also closes on Esc) can see it.
		node.addEventListener('keydown', onPanelKeydown);
		place();
		const list = rows();
		(focusLast ? list.at(-1) : list[0])?.focus();
		focusLast = false;
		return () => {
			node.removeEventListener('keydown', onPanelKeydown);
			if (panelEl === node) panelEl = null;
		};
	}

	// While open: a press outside, a scroll anywhere but inside the menu, or a resize closes it.
	$effect(() => {
		if (!open) return;
		const away = (event: PointerEvent) => {
			const target = event.target as Node | null;
			if (!target || panelEl?.contains(target) || triggerEl?.contains(target)) return;
			void close(false);
		};
		const scrolled = (event: Event) => {
			if (event.target instanceof Node && panelEl?.contains(event.target)) return;
			void close(false);
		};
		const resized = () => void close(false);
		document.addEventListener('pointerdown', away, true);
		window.addEventListener('scroll', scrolled, true);
		window.addEventListener('resize', resized);
		return () => {
			document.removeEventListener('pointerdown', away, true);
			window.removeEventListener('scroll', scrolled, true);
			window.removeEventListener('resize', resized);
		};
	});

	function onTriggerKeydown(event: KeyboardEvent) {
		if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
		event.preventDefault();
		focusLast = event.key === 'ArrowUp';
		if (open) {
			const list = rows();
			(focusLast ? list.at(-1) : list[0])?.focus();
			focusLast = false;
		} else setOpen(true);
	}

	function onPanelKeydown(event: KeyboardEvent) {
		const list = rows();
		const index = list.indexOf(document.activeElement as HTMLElement);
		const move = (to: number) => {
			event.preventDefault();
			list[(to + list.length) % list.length]?.focus();
		};
		switch (event.key) {
			case 'ArrowDown':
				return move(index + 1);
			case 'ArrowUp':
				return move(index < 0 ? -1 : index - 1);
			case 'Home':
				return move(0);
			case 'End':
				return move(-1);
			case 'Escape':
				// The menu takes this Esc; a card or modal underneath stays open.
				event.preventDefault();
				event.stopPropagation();
				triggerEl?.focus();
				return void close(false);
			case 'Tab':
				event.preventDefault();
				triggerEl?.focus();
				return void close(false);
		}
	}

	const triggerProps: MenuTriggerProps = {
		'aria-haspopup': 'menu',
		get 'aria-expanded'() {
			return open;
		},
		'aria-controls': menuId,
		onclick: () => setOpen(!open),
		onkeydown: onTriggerKeydown,
		[createAttachmentKey()]: (node: HTMLElement) => {
			triggerEl = node;
			return () => {
				if (triggerEl === node) triggerEl = null;
			};
		}
	};
</script>

{@render trigger(triggerProps)}

{#if open}
	<div
		{@attach portal()}
		{@attach attachPanel}
		id={menuId}
		role="menu"
		tabindex="-1"
		aria-label={label}
		class="ink-menu ink-menu-float {panelClass}"
		style:top="{pos.top}px"
		style:left="{pos.left}px"
		style:width
	>
		{@render children()}
	</div>
{/if}

<style>
	.ink-menu-float {
		position: fixed;
		z-index: var(--z-menu);
		min-width: 12rem;
		max-width: calc(100vw - 16px);
		max-height: calc(100vh - 16px);
		overflow-y: auto;
	}
</style>
