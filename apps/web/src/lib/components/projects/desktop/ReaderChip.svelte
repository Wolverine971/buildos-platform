<!-- apps/web/src/lib/components/projects/desktop/ReaderChip.svelte -->
<!--
	A fact in the reader that changes in one click: the chip opens a small picker
	under it (options or a date) and closes on a pick, Esc or a click away.
	Read-only viewers get the plain chip.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { ChevronDown } from '$lib/icons/lucide';
	import './desktop-colors.css';

	let {
		label,
		title,
		prefix,
		row = false,
		late = false,
		empty = false,
		editable = true,
		disabled = false,
		picker
	}: {
		label: string;
		/** What the chip changes, for screen readers and the tooltip ("Due date"). */
		title: string;
		/** A muted lead-in before the value ("Status:"), shown but not read twice. */
		prefix?: string;
		/** A full-width settings row (phone Details): prefix as the label on the left. */
		row?: boolean;
		late?: boolean;
		/** Nothing set yet: the chip reads as an invitation ("+ Due date"). */
		empty?: boolean;
		editable?: boolean;
		disabled?: boolean;
		picker: Snippet<[close: () => void]>;
	} = $props();

	let open = $state(false);
	let wrap = $state<HTMLElement | null>(null);
	let button = $state<HTMLButtonElement | null>(null);

	function close() {
		open = false;
	}

	function toggle() {
		open = !open;
	}

	// A click anywhere else closes it.
	$effect(() => {
		if (!open) return;
		const away = (event: PointerEvent) => {
			if (wrap && event.target instanceof Node && !wrap.contains(event.target)) open = false;
		};
		document.addEventListener('pointerdown', away, true);
		return () => document.removeEventListener('pointerdown', away, true);
	});

	function keydown(event: KeyboardEvent) {
		if (event.key !== 'Escape' || !open) return;
		// The reader closes on Esc too; this Esc only closes the picker.
		event.stopPropagation();
		event.preventDefault();
		open = false;
		button?.focus();
	}
</script>

{#if editable}
	<span class="wrap" class:row bind:this={wrap} onkeydown={keydown} role="presentation">
		<button
			bind:this={button}
			type="button"
			class="chip"
			class:row
			class:late
			class:empty
			aria-haspopup="dialog"
			aria-expanded={open}
			aria-label="{title}: {label}"
			title="Change {title.toLowerCase()}"
			{disabled}
			onclick={toggle}
		>
			{#if prefix}<span class="prefix font-sans" aria-hidden="true">{prefix}</span>{/if}
			<span class="value truncate">{label}</span>
			<ChevronDown class="h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />
		</button>
		{#if open}
			<div class="pop ink-menu" role="dialog" aria-label={title}>
				{@render picker(close)}
			</div>
		{/if}
	</span>
{:else}
	<span class="chip static" class:row class:late
		>{#if prefix}<span class="prefix font-sans">{prefix}</span>{/if}{label}</span
	>
{/if}

<style>
	.prefix {
		color: hsl(var(--muted-foreground));
	}
	.chip.static .prefix {
		margin-right: 4px;
	}
	.wrap {
		position: relative;
		display: inline-flex;
	}
	.chip {
		position: relative;
		display: inline-flex;
		max-width: 100%;
		align-items: center;
		gap: 4px;
		min-height: 28px;
		border-radius: 8px;
		border: 1px solid hsl(var(--border-strong));
		padding: 2px 6px 2px 8px;
		font-family: var(--font-mono);
		font-size: 12px;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		color: hsl(var(--muted-foreground));
		transition:
			background-color var(--motion-hover) var(--ease-out),
			color var(--motion-hover) var(--ease-out);
	}
	button.chip:hover:not(:disabled),
	button.chip[aria-expanded='true'] {
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
	}
	/* Fingers get a 44px target; the chip looks the same. */
	@media (pointer: coarse) {
		button.chip::after {
			content: '';
			position: absolute;
			inset: -8px 0;
		}
	}
	/* A read-only fact: plain text, no frame. */
	.chip.static {
		min-height: 0;
		border-color: hsl(var(--border));
	}
	.chip.empty {
		border-style: dashed;
	}
	.chip.late {
		color: hsl(var(--desk-overdue));
	}
	/* Phone Details: a full-width settings row, label left, value and chevron right. */
	.wrap.row {
		display: flex;
		width: 100%;
	}
	.chip.row {
		width: 100%;
		min-height: 48px;
		gap: 8px;
		border: 0;
		border-bottom: 1px solid hsl(var(--border));
		border-radius: 0;
		padding: 0 4px;
		font-size: 13px;
		color: hsl(var(--foreground));
	}
	.chip.row .prefix {
		flex: 1;
		font-size: 14px;
		text-align: left;
	}
	.chip.row.empty {
		border-bottom-style: solid;
	}
	.chip.row.empty .value {
		color: hsl(var(--muted-foreground));
	}
	.chip.row.static {
		border-color: hsl(var(--border));
	}
	.chip.row.static .prefix {
		margin-right: auto;
	}
	.wrap.row .pop {
		left: auto;
		right: 0;
	}
	/* The panel and rows are .ink-menu / .ink-menu-item; this keeps the place and width. */
	.pop {
		position: absolute;
		top: calc(100% + 4px);
		left: 0;
		z-index: var(--z-popover);
		min-width: 200px;
		max-width: min(280px, calc(100vw - 32px));
	}
	/* The picker's rows, written by the reader. */
	.pop :global(.opt[aria-pressed='true']) {
		font-weight: 500;
	}
	.pop :global(.opt .opt-note) {
		margin-left: auto;
		font-size: 12px;
		color: hsl(var(--muted-foreground));
	}
	.pop :global(.opt.clear) {
		color: hsl(var(--muted-foreground));
	}
	.pop :global(.sep) {
		height: 1px;
		margin: 4px;
		background: hsl(var(--border));
	}
	.pop :global(.pick-day) {
		display: flex;
		gap: 4px;
		padding: 2px;
	}
	.pop :global(.pick-day .set) {
		flex: none;
		min-height: 32px;
		border-radius: 8px;
		border: 1px solid hsl(var(--border-strong));
		padding: 0 12px;
		font-size: 12px;
		font-weight: 500;
		color: hsl(var(--foreground));
	}
	.pop :global(.pick-day .set:hover) {
		background: hsl(var(--muted));
	}
	.pop :global(input[type='date']) {
		min-width: 0;
		flex: 1;
		min-height: 32px;
		border-radius: 8px;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--background));
		padding: 2px 8px;
		font-size: 13px;
		color: hsl(var(--foreground));
		color-scheme: light dark;
	}
	@media (pointer: coarse) {
		.pop :global(.pick-day .set),
		.pop :global(input[type='date']) {
			min-height: 44px;
		}
	}
</style>
