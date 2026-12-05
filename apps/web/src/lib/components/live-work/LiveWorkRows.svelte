<!-- apps/web/src/lib/components/live-work/LiveWorkRows.svelte -->
<!--
	One line per person or agent on a project right now: who, what they are doing,
	and when they last showed a sign of life. Your own work can be opened (one zoom
	level deeper); a teammate's is read only. Under "In the last hour", what people
	and their agents changed, each line opening the item when it was just one.
	`passive` drops the buttons so the list can sit inside a hover card that must
	never trap the pointer.
-->
<script lang="ts">
	import './live-work.css';
	import type { LiveWorkCard, LiveWorkItem } from '$lib/types/live-work';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { CalendarClock, Check, TriangleAlert } from '$lib/icons/lucide';
	import { agoShort, inShort, isLiveCard } from './live-work.svelte';
	import { openLiveWorkCard } from './open-live-work';

	let {
		cards,
		now,
		passive = false,
		limit = null,
		onOpened,
		onOpenItem
	}: {
		cards: readonly LiveWorkCard[];
		/** Clock for "20s ago", ticking from the live store. */
		now: number;
		passive?: boolean;
		/** Show at most this many live rows, then "and N more". */
		limit?: number | null;
		/** After a row opened something (the panel closes). */
		onOpened?: () => void;
		/** Opens an item someone changed (the project page passes its own opener). */
		onOpenItem?: (item: LiveWorkItem) => void;
	} = $props();

	const live = $derived(cards.filter(isLiveCard));
	const shown = $derived(limit === null ? live : live.slice(0, limit));
	const more = $derived(live.length - shown.length);
	// Your scheduled jobs that run this week, soonest first. Not in the hover card.
	const upcoming = $derived(passive ? [] : cards.filter((card) => card.state === 'upcoming'));
	const recent = $derived(
		passive ? [] : cards.filter((card) => !isLiveCard(card) && card.state !== 'upcoming')
	);

	function initial(name: string): string {
		return name.trim().charAt(0).toUpperCase() || '?';
	}

	function open(card: LiveWorkCard) {
		if (card.open) openLiveWorkCard(card);
		else if (card.item && onOpenItem) onOpenItem(card.item);
		onOpened?.();
	}

	function canOpen(card: LiveWorkCard): boolean {
		if (passive) return false;
		return Boolean(
			card.open ||
				((card.kind === 'change' || card.kind === 'background') && card.item && onOpenItem)
		);
	}
</script>

{#snippet marker(card: LiveWorkCard)}
	{#if card.kind === 'person' || (card.kind === 'change' && card.runsOn === '')}
		<span class="avatar" class:past={card.kind === 'change'} aria-hidden="true"
			>{initial(card.actorName ?? card.who)}</span
		>
	{:else if card.state === 'upcoming'}
		<span class="bot idle" aria-hidden="true"><CalendarClock class="h-3 w-3" /></span>
	{:else if card.state === 'done'}
		<span class="bot idle" aria-hidden="true"><Check class="h-3 w-3" /></span>
	{:else if card.state === 'failed' || card.state === 'lost_contact'}
		<span class="bot warn" aria-hidden="true"><TriangleAlert class="h-3 w-3" /></span>
	{:else}
		<span
			class="bot"
			class:need={card.state === 'needs_you'}
			class:wait={card.state === 'waiting'}
			aria-hidden="true"><i class="live-dot" class:still={card.state !== 'working'}></i></span
		>
	{/if}
{/snippet}

{#snippet row(card: LiveWorkCard)}
	<li class="row" {@attach staggerIn()}>
		{@render marker(card)}
		<div class="min-w-0">
			<p class="truncate text-sm font-medium text-foreground">
				{card.who}{#if card.kind === 'person'}{' '}<span
						class="font-normal text-muted-foreground">is here</span
					>{/if}
			</p>
			{#if card.said}
				<p class="said truncate text-xs" title={card.said}>“{card.said}”</p>
			{/if}
			<p class="truncate text-xs text-muted-foreground">
				{card.doing}{#if (card.kind === 'change' || card.kind === 'connected_agent') && canOpen(card)}{' · '}{agoShort(
						card.lastSeenAt,
						now
					)}{/if}
			</p>
		</div>
		{#if canOpen(card)}
			<button
				type="button"
				class="open pressable"
				class:go={card.state === 'needs_you'}
				onclick={() => open(card)}
			>
				{card.state === 'needs_you' ? 'Review' : 'Open'}
				<span class="sr-only"
					>{card.kind === 'change' ? `${card.who}: ${card.doing}` : card.who}</span
				>
			</button>
		{:else}
			<span class="when"
				>{card.state === 'upcoming'
					? inShort(card.lastSeenAt, now)
					: agoShort(card.lastSeenAt, now)}</span
			>
		{/if}
	</li>
{/snippet}

<ul class="rows">
	{#each shown as card (card.id)}
		{@render row(card)}
	{/each}
	{#if more > 0}
		<li class="px-0.5 pt-1.5 text-xs text-muted-foreground">and {more} more</li>
	{/if}
	{#if upcoming.length}
		<li class="micro-label pt-3 text-muted-foreground">Coming up</li>
		{#each upcoming as card (card.id)}
			{@render row(card)}
		{/each}
	{/if}
	{#if recent.length}
		<li class="micro-label pt-3 text-muted-foreground">In the last hour</li>
		{#each recent as card (card.id)}
			{@render row(card)}
		{/each}
	{/if}
</ul>

<style>
	.rows {
		display: grid;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.row {
		display: grid;
		grid-template-columns: 24px minmax(0, 1fr) auto;
		align-items: center;
		gap: 10px;
		padding: 7px 0;
	}
	.row + .row {
		border-top: 1px solid hsl(var(--border));
	}
	.avatar {
		display: grid;
		place-items: center;
		width: 24px;
		height: 24px;
		border-radius: 99px;
		background: hsl(var(--foreground));
		color: hsl(var(--background));
		font-size: 11px;
		font-weight: 600;
		line-height: 1;
	}
	.said {
		color: hsl(var(--foreground));
	}
	.avatar.past {
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
	}
	.bot {
		display: grid;
		place-items: center;
		width: 24px;
		height: 24px;
		border-radius: 7px;
		border: 1.5px solid hsl(var(--accent));
		color: hsl(var(--accent));
	}
	.bot.need {
		background: hsl(var(--accent));
	}
	.bot.need .live-dot {
		background: hsl(var(--accent-foreground));
	}
	.bot.wait,
	.bot.idle {
		border-color: hsl(var(--border-strong));
		color: hsl(var(--muted-foreground));
	}
	.bot.wait .live-dot {
		background: hsl(var(--border-strong));
	}
	.bot.warn {
		border-color: hsl(var(--warning));
		color: hsl(var(--warning));
	}
	.when {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 11px;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		color: hsl(var(--muted-foreground));
	}
	.open {
		min-height: 28px;
		padding: 0 10px;
		border-radius: 7px;
		border: 1px solid hsl(var(--border-strong) / 0.7);
		background: hsl(var(--background));
		color: hsl(var(--foreground));
		font-size: 12px;
		font-weight: 500;
		white-space: nowrap;
	}
	.open.go {
		border-color: transparent;
		background: hsl(var(--accent));
		color: hsl(var(--accent-foreground));
	}
	.open:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
	}
	@media (pointer: coarse) {
		.open {
			min-height: 36px;
		}
	}
</style>
