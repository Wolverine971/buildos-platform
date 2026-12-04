<!-- apps/web/src/lib/components/ui/IconButton.svelte -->
<!--
	The one icon-only button (close, back, ⋯, search, add). Gray icon, a soft fill on hover,
	open or pressed (pass aria-pressed for a toggle). Sizes: sm 32px, md 36px (default),
	lg 40px. On touch screens an invisible hit area grows every size to 44px without moving
	the layout. `label` names it for screen
	readers and, unless `tooltip={false}`, as the hover tooltip. Use `focusInset` when the
	button sits in a strip that clips its edges (a tab row).
	Any other button attribute (onclick, disabled, aria-expanded, Menu's trigger props) passes
	through.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLButtonAttributes } from 'svelte/elements';
	import type { Icon as LucideIcon } from '$lib/icons/lucide';

	let {
		label,
		icon: Icon,
		size = 'md',
		variant = 'ghost',
		tooltip = true,
		focusInset = false,
		iconClass = 'size-4',
		children,
		class: extraClass = '',
		type = 'button',
		...rest
	}: Omit<HTMLButtonAttributes, 'children'> & {
		label: string;
		icon?: LucideIcon;
		size?: 'sm' | 'md' | 'lg';
		variant?: 'ghost' | 'outline';
		tooltip?: boolean;
		focusInset?: boolean;
		iconClass?: string;
		/** Instead of `icon`, for a custom glyph. */
		children?: Snippet;
	} = $props();
</script>

<button
	{...rest}
	{type}
	aria-label={label}
	title={rest.title ?? (tooltip ? label : undefined)}
	class="icon-btn ib-{size} ib-{variant} {extraClass}"
	class:ib-inset={focusInset}
>
	{#if children}
		{@render children()}
	{:else if Icon}
		<Icon class="{iconClass} shrink-0" aria-hidden="true" />
	{/if}
</button>

<style>
	/* Zero specificity for layout, so a caller's Tailwind class (absolute, hidden, sm:grid)
	   wins over these defaults. */
	:where(.icon-btn) {
		position: relative;
		display: inline-grid;
		flex-shrink: 0;
	}
	.icon-btn {
		place-items: center;
		border-radius: 0.5rem;
		color: hsl(var(--muted-foreground));
		transition:
			background-color var(--motion-hover) var(--ease-out),
			color var(--motion-hover) var(--ease-out);
	}
	.ib-sm {
		width: 2rem;
		height: 2rem;
	}
	.ib-md {
		width: 2.25rem;
		height: 2.25rem;
	}
	.ib-lg {
		width: 2.5rem;
		height: 2.5rem;
	}
	.ib-outline {
		border: 1px solid hsl(var(--border-strong));
		background: hsl(var(--card));
	}
	.icon-btn:hover:not(:disabled),
	.icon-btn[aria-expanded='true'],
	.icon-btn[aria-pressed='true'] {
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
	}
	.icon-btn:disabled {
		cursor: default;
		opacity: 0.45;
	}
	.ib-inset:focus-visible {
		outline-offset: -2px;
	}
	/* Fingers get 44px; the button looks the same size. */
	@media (pointer: coarse) {
		.icon-btn::after {
			content: '';
			position: absolute;
			inset: -0.375rem;
		}
		.ib-md::after {
			inset: -0.25rem;
		}
		.ib-lg::after {
			inset: -0.125rem;
		}
	}
</style>
