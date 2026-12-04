<!-- apps/web/src/lib/components/today/TodayPlanButton.svelte -->
<!-- The one way to start on the day from Today: "Plan my day" (with the brain bolt) opens the day chat. The other
     ways in (lay out every project's next move, close out the day) sit in a small menu on the
     attached arrow, so the screen has one button instead of several. With no other ways in,
     it is a plain button. -->
<script module lang="ts">
	export type PlanOption = {
		key: string;
		label: string;
		note?: string;
		/** For an option that toggles something on the page (shows a check while on). */
		pressed?: boolean;
		onSelect: () => void;
	};
</script>

<script lang="ts">
	import { Check, ChevronDown } from '$lib/icons/lucide';

	let {
		onPlan,
		options = [],
		quiet = false
	}: {
		onPlan: () => void;
		options?: PlanOption[];
		/** A quiet outline button, for screens where another button leads (first visit). */
		quiet?: boolean;
	} = $props();

	const hasOptions = $derived(options.length > 0);
	// Closed whenever the options come or go, so an emptied list never reopens stale.
	let menuOpen = $derived.by(() => {
		void hasOptions;
		return false;
	});
	let menuWrap = $state<HTMLElement | null>(null);
	let menuButton = $state<HTMLButtonElement | null>(null);

	function menuItems(menu: HTMLElement): HTMLButtonElement[] {
		return Array.from(
			menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemcheckbox"]')
		);
	}

	/** Focus moves into the menu when it opens. */
	function focusFirstItem(menu: HTMLElement) {
		menuItems(menu)[0]?.focus();
	}

	function closeMenu(restoreFocus: boolean) {
		menuOpen = false;
		if (restoreFocus) menuButton?.focus();
	}

	// A click anywhere else closes the menu.
	$effect(() => {
		if (!menuOpen) return;
		const away = (event: PointerEvent) => {
			if (menuWrap && event.target instanceof Node && !menuWrap.contains(event.target))
				menuOpen = false;
		};
		document.addEventListener('pointerdown', away, true);
		return () => document.removeEventListener('pointerdown', away, true);
	});

	function menuKeydown(event: KeyboardEvent) {
		if (!menuOpen) return;
		if (event.key === 'Escape') {
			event.stopPropagation();
			event.preventDefault();
			closeMenu(true);
		}
	}

	function itemKeydown(event: KeyboardEvent) {
		const items = menuItems(event.currentTarget as HTMLElement);
		if (items.length === 0) return;
		const index = items.indexOf(document.activeElement as HTMLButtonElement);
		const go = (next: number) => {
			event.preventDefault();
			items[(next + items.length) % items.length]?.focus();
		};
		if (event.key === 'ArrowDown') go(index + 1);
		else if (event.key === 'ArrowUp') go(index < 0 ? -1 : index - 1);
		else if (event.key === 'Home') go(0);
		else if (event.key === 'End') go(-1);
	}

	// Tabbing out of the button and its menu closes the menu. A null target (a click on
	// something that takes no focus, as Safari treats buttons) is left to the click handlers.
	function wrapFocusout(event: FocusEvent) {
		const next = event.relatedTarget;
		if (!menuOpen || !(next instanceof Node) || menuWrap?.contains(next)) return;
		menuOpen = false;
	}

	function choose(option: PlanOption) {
		closeMenu(true);
		option.onSelect();
	}

	const tone = $derived(
		quiet
			? 'tx-button border-border bg-card text-foreground hover:border-foreground/20 hover:bg-muted/50'
			: 'tx-button tx-button-accent border-accent bg-accent text-accent-foreground hover:bg-accent/90'
	);
</script>

<span
	class="relative inline-flex shrink-0"
	bind:this={menuWrap}
	onkeydown={menuKeydown}
	onfocusout={wrapFocusout}
	role="presentation"
>
	<button
		type="button"
		class={[
			'relative inline-flex min-h-11 items-center gap-1.5 border px-3 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:fine)]:min-h-8',
			tone,
			options.length > 0 ? 'rounded-l-lg' : 'rounded-lg'
		]}
		onclick={onPlan}
	>
		<!-- The brain bolt: this is the day's chat (the top bar has no chat button). -->
		<img
			src="/brain-bolt.webp"
			alt=""
			class="-ml-1 h-6 w-6 shrink-0 rounded object-cover"
			width="24"
			height="24"
			decoding="async"
		/>
		Plan my day
	</button>
	{#if hasOptions}
		<button
			bind:this={menuButton}
			type="button"
			class={[
				'relative inline-flex min-h-11 min-w-9 items-center justify-center rounded-r-lg border px-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:fine)]:min-h-8 [@media(pointer:fine)]:min-w-7',
				tone,
				quiet ? 'border-l-0' : 'border-l-accent-foreground/30'
			]}
			aria-haspopup="menu"
			aria-expanded={menuOpen}
			aria-label="Other ways to plan"
			onclick={() => (menuOpen = !menuOpen)}
		>
			<ChevronDown class="h-3.5 w-3.5" aria-hidden="true" />
		</button>
		{#if menuOpen}
			<div
				class="plan-menu"
				role="menu"
				aria-label="Other ways to plan"
				tabindex="-1"
				onkeydown={itemKeydown}
				{@attach focusFirstItem}
			>
				{#each options as option (option.key)}
					<button
						type="button"
						tabindex="-1"
						role={option.pressed === undefined ? 'menuitem' : 'menuitemcheckbox'}
						aria-checked={option.pressed === undefined ? undefined : option.pressed}
						onclick={() => choose(option)}
					>
						<span class="label">{option.label}</span>
						{#if option.note}<span class="note">{option.note}</span>{/if}
						{#if option.pressed}
							<Check
								class="absolute right-2 top-2.5 h-3.5 w-3.5 text-muted-foreground"
								aria-hidden="true"
							/>
						{/if}
					</button>
				{/each}
			</div>
		{/if}
	{/if}
</span>

<style>
	.plan-menu {
		position: absolute;
		top: calc(100% + 4px);
		right: 0;
		z-index: 30;
		display: grid;
		gap: 2px;
		min-width: 230px;
		max-width: min(300px, calc(100vw - 32px));
		border-radius: 12px;
		border: 1px solid hsl(var(--border-strong));
		background: hsl(var(--card));
		padding: 4px;
		box-shadow: 0 8px 24px hsl(0 0% 0% / 0.12);
		animation: plan-menu-in 160ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.plan-menu button {
		position: relative;
		display: grid;
		width: 100%;
		min-height: 44px;
		align-content: center;
		border-radius: 8px;
		padding: 6px 28px 6px 10px;
		text-align: left;
		color: hsl(var(--foreground));
	}
	@media (pointer: fine) {
		.plan-menu button {
			min-height: 36px;
		}
	}
	.plan-menu button:hover,
	.plan-menu button:focus-visible {
		background: hsl(var(--muted));
		outline: none;
	}
	.plan-menu .label {
		font-size: 14px;
		font-weight: 500;
	}
	.plan-menu .note {
		font-size: 12px;
		color: hsl(var(--muted-foreground));
	}
	@keyframes plan-menu-in {
		from {
			opacity: 0;
			transform: translateY(-4px);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.plan-menu {
			animation: none;
		}
	}
</style>
