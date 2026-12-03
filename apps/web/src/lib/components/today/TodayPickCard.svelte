<!-- apps/web/src/lib/components/today/TodayPickCard.svelte -->
<!-- What's next on top of Today: one card at a time from a short ranked deck. On desktop,
     Next sits top right and Previous top left once there's a card behind you; on a phone you
     swipe left and right (the arrow keys work too). The title opens the task and the project
     name opens the project. The status menu changes the task in place: Done or Blocked takes
     the card out of the deck and the one after it slides into its place. On a phone, the edge
     of the next card peeks out on the right so the deck reads as swipeable. Given a
     `rememberKey`, the card you were on is kept for the day (this browser), so reopening Today
     doesn't put card 1 back in front of you. With no pick and nothing just done, it has
     nothing to say and renders nothing. -->
<script lang="ts">
	import {
		Check,
		ChevronDown,
		Circle,
		CircleCheck,
		CircleDot,
		CircleSlash,
		ChevronLeft,
		ChevronRight,
		FolderKanban
	} from '$lib/icons/lucide';
	import { resolve } from '$app/paths';
	import { fly } from 'svelte/transition';
	import { on } from 'svelte/events';
	import { prefersReducedMotion } from 'svelte/motion';
	import { swipe, type SwipeDirection } from '$lib/attachments/swipe';
	import { TASK_STATES } from '$lib/components/projects/desktop/reader-model';
	import { PICK_TAGS, type DeckVia, type TimeOfDay, type TodayPick } from './today-picks';

	type TaskState = (typeof TASK_STATES)[number]['key'];
	/** An ask with no task behind it can only be settled, not moved through task states. */
	type AskChoice = 'resolved' | 'dismissed';
	const ASK_CHOICES: { key: AskChoice; label: string; note: string }[] = [
		{ key: 'resolved', label: 'Handled', note: 'You took care of it' },
		{ key: 'dismissed', label: 'Not needed', note: 'Drop this ask' }
	];

	let {
		picks,
		time,
		lastDone = null,
		lastTouched = null,
		rememberKey = null,
		onOpen,
		onTaskState,
		onAskStatus,
		onBrowse
	}: {
		/** Best first. */
		picks: TodayPick[];
		time: TimeOfDay;
		/** Title of the pick just marked done, shown once above the next one. */
		lastDone?: string | null;
		lastTouched?: string | null;
		/** Storage key for the card you're on; set it per day so a new day starts on card 1. */
		rememberKey?: string | null;
		/** Opens the pick's task. Only called for picks that have one. */
		onOpen: (pick: TodayPick) => void;
		onTaskState: (pick: TodayPick, state: TaskState) => void;
		onAskStatus: (pick: TodayPick, status: AskChoice) => void;
		/** After each step through the deck: the new 1-based position and how it was reached. */
		onBrowse?: (step: { position: number; total: number; via: DeckVia }) => void;
	} = $props();

	// Which card is showing. Followed by key so a reorder keeps you on the same item; when that
	// item leaves the deck (done, blocked), the card that took its place shows instead.
	let shownKey = $state<string | null>(null);
	let shownAt = $state(0);
	const index = $derived.by(() => {
		if (picks.length === 0) return -1;
		const found = shownKey ? picks.findIndex((entry) => entry.key === shownKey) : -1;
		return found >= 0 ? found : Math.min(shownAt, picks.length - 1);
	});
	const pick = $derived(index >= 0 ? picks[index]! : null);
	// Once a stand-in card shows (or the deck reorders), follow it from here on.
	$effect.pre(() => {
		if (!pick) return;
		if (pick.key !== shownKey) shownKey = pick.key;
		if (index !== shownAt) shownAt = index;
	});
	// Back to the card you were on today. Once restored, every change of card is saved.
	let restoredFor: string | null = null;
	$effect(() => {
		const key = rememberKey;
		if (!key || restoredFor === key) return;
		restoredFor = key;
		try {
			const saved: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
			if (
				saved &&
				typeof saved === 'object' &&
				'key' in saved &&
				typeof saved.key === 'string' &&
				'at' in saved &&
				typeof saved.at === 'number'
			) {
				enterFrom = 0; // Back where you were: no slide-in.
				shownKey = saved.key;
				shownAt = Math.max(0, Math.floor(saved.at));
			}
		} catch {
			// Nothing saved, or storage unavailable: start on card 1.
		}
	});
	$effect(() => {
		const key = rememberKey;
		const at = index;
		const current = pick?.key;
		if (!key || restoredFor !== key || !current) return;
		try {
			localStorage.setItem(key, JSON.stringify({ key: current, at }));
		} catch {
			// Storage unavailable: the place lasts until reload.
		}
	});
	const total = $derived(picks.length);
	const hasPrevious = $derived(index > 0);
	const hasNext = $derived(index >= 0 && index < total - 1);
	/** +1 when the new card comes in from the right (Next), -1 from the left, 0 not at all. */
	let enterFrom = $state<1 | -1 | 0>(1);

	const hasSomethingToSay = $derived(Boolean(pick) || Boolean(lastDone) || Boolean(lastTouched));
	const heading = $derived(
		index > 0 ? 'Or this' : lastDone ? 'Next up' : time === 'morning' ? 'Start here' : 'Next up'
	);
	/** The task this pick stands for; an ask can point at one without it being on today's list. */
	const hasTask = $derived(Boolean(pick?.task || pick?.waiting?.task_id));
	const stateKey = $derived(pick?.task?.state_key ?? null);
	const stateLabel = $derived(
		TASK_STATES.find((entry) => entry.key === stateKey)?.label ?? 'To do'
	);

	let menuOpen = $state(false);
	let menuWrap = $state<HTMLElement | null>(null);
	let menuButton = $state<HTMLButtonElement | null>(null);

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
		if (event.key !== 'Escape' || !menuOpen) return;
		event.stopPropagation();
		event.preventDefault();
		menuOpen = false;
		menuButton?.focus();
	}

	function showAt(target: number, from: 1 | -1, via: DeckVia) {
		const next = picks[target];
		if (!next) return;
		menuOpen = false;
		enterFrom = from;
		shownAt = target;
		shownKey = next.key;
		onBrowse?.({ position: target + 1, total: picks.length, via });
	}
	const goNext = (via: DeckVia) => hasNext && showAt(index + 1, 1, via);
	const goPrevious = (via: DeckVia) => hasPrevious && showAt(index - 1, -1, via);

	function canSwipe(direction: SwipeDirection): boolean {
		if (menuOpen) return false;
		return direction === 'next' ? hasNext : hasPrevious;
	}

	// Left and right arrows step through the deck, unless the status menu has the keys.
	function deckKeydown(event: KeyboardEvent) {
		if (menuOpen || event.altKey || event.ctrlKey || event.metaKey) return;
		if (event.key === 'ArrowRight' && hasNext) {
			event.preventDefault();
			goNext('key');
		} else if (event.key === 'ArrowLeft' && hasPrevious) {
			event.preventDefault();
			goPrevious('key');
		}
	}

	const enter = (node: Element) =>
		fly(node, {
			x: 28 * enterFrom,
			duration: prefersReducedMotion.current || enterFrom === 0 ? 0 : 220,
			opacity: 0
		});

	function chooseState(target: TodayPick, state: TaskState) {
		menuOpen = false;
		if (state !== target.task?.state_key) onTaskState(target, state);
	}

	function chooseAsk(target: TodayPick, status: AskChoice) {
		menuOpen = false;
		onAskStatus(target, status);
	}
</script>

{#snippet stateIcon(key: string | null)}
	{#if key === 'done'}<CircleCheck class="h-4 w-4 shrink-0 text-success" />
	{:else if key === 'in_progress'}<CircleDot class="h-4 w-4 shrink-0 text-accent" />
	{:else if key === 'blocked'}<CircleSlash class="h-4 w-4 shrink-0 text-warning" />
	{:else}<Circle class="h-4 w-4 shrink-0 text-muted-foreground" />{/if}
{/snippet}

{#if hasSomethingToSay}
	<div class="deck mt-4" class:stacked={total > 1}>
		<!-- The next card's edge, behind this one (phones only, styled below). -->
		{#if total > 1}
			<div class="deck-peek" class:shown={hasNext} aria-hidden="true"></div>
		{/if}
		<section
			class="deck-card rounded-xl border border-border bg-card p-4 sm:p-5"
			aria-label="What to work on"
			aria-roledescription={total > 1 ? 'carousel' : undefined}
			{@attach (node) => on(node, 'keydown', deckKeydown)}
			{@attach swipe({
				onSwipe: (direction) =>
					direction === 'next' ? goNext('swipe') : goPrevious('swipe'),
				canSwipe
			})}
		>
			{#if lastDone}
				<p class="mb-2 flex items-center gap-2 text-sm text-muted-foreground">
					<Check class="h-4 w-4 shrink-0 text-success" /> Marked done: {lastDone}
				</p>
			{/if}
			{#if pick}
				<div class="flex min-h-6 items-center gap-2">
					{#if hasPrevious}
						<button
							type="button"
							class="deck-nav -ml-2 hidden sm:inline-flex"
							aria-label="Previous suggestion"
							onclick={() => goPrevious('button')}
						>
							<ChevronLeft class="h-4 w-4 shrink-0" aria-hidden="true" />
							Previous
						</button>
					{/if}
					<span class="text-xs font-medium text-muted-foreground">{heading}</span>
					<span
						class="inline-flex min-w-0 items-center gap-2 text-xs text-muted-foreground"
						><span
							class="h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground/50"
							aria-hidden="true"
						></span><span class="truncate">{PICK_TAGS[pick.kind]}</span></span
					>
					{#if total > 1}
						<span class="ml-auto flex shrink-0 items-center gap-1">
							<span
								class="text-xs tabular-nums text-muted-foreground"
								aria-live="polite"
								aria-label={`Suggestion ${index + 1} of ${total}`}
								>{index + 1} of {total}</span
							>
							<button
								type="button"
								class="deck-nav -mr-2 hidden sm:inline-flex"
								aria-label="Next suggestion"
								disabled={!hasNext}
								onclick={() => goNext('button')}
							>
								Next
								<ChevronRight class="h-4 w-4 shrink-0" aria-hidden="true" />
							</button>
						</span>
					{/if}
				</div>
				{#key pick.key}
					<div in:enter>
						<h2
							class="mt-2 text-lg font-medium leading-snug text-foreground [overflow-wrap:anywhere] sm:text-2xl"
						>
							{#if hasTask}
								<button
									type="button"
									class="rounded-lg text-left underline decoration-border-strong decoration-1 underline-offset-4 hover:decoration-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
									aria-label={`Open task "${pick.title}"`}
									onclick={() => onOpen(pick)}>{pick.title}</button
								>
							{:else}
								{pick.title}
							{/if}
						</h2>
						<!-- Project on its own line: long names wrap, and a trailing "·" would dangle. -->
						{#if pick.projectName && pick.projectId}
							<p class="mt-1 text-sm text-muted-foreground">
								<a
									href={resolve('/projects/[id]', { id: pick.projectId })}
									data-sveltekit-preload-data="hover"
									class="inline-flex min-h-6 max-w-full items-center gap-1 rounded-lg underline decoration-border-strong underline-offset-2 hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
									aria-label={`Open project ${pick.projectName}`}
								>
									<FolderKanban class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
									<span class="truncate">{pick.projectName}</span>
								</a>
							</p>
						{:else if pick.projectName}
							<p class="mt-1 text-sm text-muted-foreground">{pick.projectName}</p>
						{/if}
						<p class="mt-0.5 text-sm text-muted-foreground">{pick.why}</p>
						<div class="mt-3 flex flex-wrap items-center gap-2">
							<span
								class="relative inline-flex"
								bind:this={menuWrap}
								onkeydown={menuKeydown}
								role="presentation"
							>
								<button
									bind:this={menuButton}
									type="button"
									class="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-medium text-foreground hover:border-border-strong hover:bg-muted/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:fine)]:min-h-9"
									aria-haspopup="menu"
									aria-expanded={menuOpen}
									aria-label={pick.task
										? `Status: ${stateLabel}. Change status`
										: 'Change status'}
									onclick={() => (menuOpen = !menuOpen)}
								>
									{#if pick.task}
										{@render stateIcon(stateKey)}
										{stateLabel}
									{:else}
										{@render stateIcon(null)}
										Status
									{/if}
									<ChevronDown
										class="h-3.5 w-3.5 shrink-0 opacity-60"
										aria-hidden="true"
									/>
								</button>
								{#if menuOpen}
									<div class="status-menu" role="menu" aria-label="Status">
										{#if pick.task}
											{#each TASK_STATES as entry (entry.key)}
												<button
													type="button"
													role="menuitemradio"
													aria-checked={stateKey === entry.key}
													onclick={() => chooseState(pick, entry.key)}
												>
													{@render stateIcon(entry.key)}
													<span>{entry.label}</span>
													{#if stateKey === entry.key}
														<Check
															class="ml-auto h-3.5 w-3.5 text-muted-foreground"
															aria-hidden="true"
														/>
													{/if}
												</button>
											{/each}
										{:else}
											{#each ASK_CHOICES as choice (choice.key)}
												<button
													type="button"
													role="menuitem"
													onclick={() => chooseAsk(pick, choice.key)}
												>
													{@render stateIcon(
														choice.key === 'resolved' ? 'done' : null
													)}
													<span>{choice.label}</span>
													<span class="note">{choice.note}</span>
												</button>
											{/each}
										{/if}
									</div>
								{/if}
							</span>
						</div>
					</div>
				{/key}
				{#if total > 1}
					<!-- Phones swipe; the dots say there's more and where you are. -->
					<div class="mt-3 flex justify-center gap-1.5 sm:hidden" aria-hidden="true">
						{#each picks as entry, i (entry.key)}
							<span
								class="h-1.5 rounded-full transition-all duration-200 {i === index
									? 'w-4 bg-foreground/70'
									: 'w-1.5 bg-muted-foreground/35'}"
							></span>
						{/each}
					</div>
				{/if}
			{/if}
			{#if lastTouched}
				<p class="mt-3 border-t border-border/70 pt-2 text-xs text-muted-foreground">
					{lastTouched}
				</p>
			{/if}
		</section>
	</div>
{/if}

<style>
	/* Phones: the next card's edge sticks out on the right, so the deck reads as swipeable.
	   The gap stays while there are 2+ cards so the card doesn't change width at the end. */
	.deck {
		position: relative;
	}
	.deck-card {
		position: relative;
	}
	.deck-peek {
		position: absolute;
		top: 12px;
		bottom: 12px;
		right: 0;
		width: 48px;
		border-radius: 12px;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--muted));
		opacity: 0;
		transition: opacity 200ms ease;
		pointer-events: none;
	}
	.deck-peek.shown {
		opacity: 1;
	}
	@media (max-width: 639.98px) {
		.deck.stacked .deck-card {
			margin-right: 10px;
		}
	}
	@media (min-width: 640px) {
		.deck-peek {
			display: none;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.deck-peek {
			transition: none;
		}
	}
	.deck-nav {
		min-height: 32px;
		align-items: center;
		gap: 2px;
		border-radius: 8px;
		padding: 0 8px;
		font-size: 13px;
		font-weight: 500;
		color: hsl(var(--muted-foreground));
	}
	.deck-nav:hover:not(:disabled) {
		background: hsl(var(--muted) / 0.6);
		color: hsl(var(--foreground));
	}
	.deck-nav:focus-visible {
		outline: none;
		box-shadow: 0 0 0 2px hsl(var(--ring));
	}
	.deck-nav:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.status-menu {
		position: absolute;
		top: calc(100% + 4px);
		left: 0;
		z-index: 30;
		display: grid;
		gap: 2px;
		min-width: 220px;
		max-width: min(300px, calc(100vw - 48px));
		border-radius: 12px;
		border: 1px solid hsl(var(--border-strong));
		background: hsl(var(--card));
		padding: 4px;
		box-shadow: 0 8px 24px hsl(0 0% 0% / 0.12);
		animation: status-menu-in 160ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.status-menu button {
		display: flex;
		width: 100%;
		min-height: 36px;
		align-items: center;
		gap: 8px;
		border-radius: 8px;
		padding: 4px 8px;
		text-align: left;
		font-size: 14px;
		color: hsl(var(--foreground));
	}
	.status-menu button:hover,
	.status-menu button:focus-visible {
		background: hsl(var(--muted));
		outline: none;
	}
	.status-menu button[aria-checked='true'] {
		font-weight: 500;
	}
	.status-menu .note {
		margin-left: auto;
		font-size: 12px;
		color: hsl(var(--muted-foreground));
	}
	@keyframes status-menu-in {
		from {
			opacity: 0;
			transform: translateY(-4px);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.status-menu {
			animation: none;
		}
	}
</style>
