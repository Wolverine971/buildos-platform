<!-- apps/web/src/lib/components/workspace/WorkspaceShelf.svelte -->
<!--
	The Workspace's loose items, in the pane beside the project tiles: newest first,
	filterable, each one draggable onto a project. Above them sit the agent's "this looks like a project"
	groupings. Starting a project from them is always the person's call: the card only
	opens a confirm with the name and items, and nothing moves until they say so.
	Select mode makes the same thing possible from any items the person picks.
-->
<script lang="ts">
	import { staggerIn } from '$lib/attachments/stagger-in';
	import {
		FolderInput,
		Layers,
		LoaderCircle,
		MoreHorizontal,
		CheckSquare,
		X
	} from '$lib/icons/lucide';
	import Button from '$lib/components/ui/Button.svelte';
	import type { ProjectListSummary } from '$lib/components/projects/project-list';
	import LooseCard from './LooseCard.svelte';
	import {
		filingByItem,
		isLiveSuggestion,
		itemRef,
		liveSuggestionItems,
		matchesLooseFilter,
		type LooseFilter,
		type LooseItem,
		type WorkspaceHome,
		type WorkspaceSuggestion
	} from './workspace-model';

	let {
		home,
		loading = false,
		projectsById,
		query = '',
		freshIds,
		sortingIds = new Set<string>(),
		lifted = null,
		busyIds,
		refreshing = false,
		onOpen,
		onMove,
		onFile,
		onDismiss,
		onStartProject,
		onComplete,
		onRefreshSuggestions
	}: {
		home: WorkspaceHome | null;
		loading?: boolean;
		projectsById: ReadonlyMap<string, ProjectListSummary>;
		/** The page's search box: loose items match on title and excerpt too. */
		query?: string;
		freshIds: ReadonlySet<string>;
		/** Captures BuildOS is still sorting. */
		sortingIds?: ReadonlySet<string>;
		lifted?: string | null;
		/** Items (or suggestions) with a request in flight. */
		busyIds: ReadonlySet<string>;
		refreshing?: boolean;
		onOpen: (item: LooseItem) => void;
		onMove: (item: LooseItem, anchor: HTMLElement) => void;
		onFile: (suggestion: WorkspaceSuggestion) => void;
		onDismiss: (suggestion: WorkspaceSuggestion) => void;
		onStartProject: (input: {
			suggestion: WorkspaceSuggestion | null;
			items: LooseItem[];
		}) => void;
		onComplete: (item: LooseItem) => void;
		onRefreshSuggestions: () => void;
	} = $props();

	const PAGE = 12;
	const FILTERS: { value: LooseFilter; label: string }[] = [
		{ value: 'all', label: 'All' },
		{ value: 'notes', label: 'Notes' },
		{ value: 'tasks', label: 'Tasks' },
		{ value: 'docs', label: 'Docs' }
	];

	let filter = $state<LooseFilter>('all');
	let showAll = $state(false);
	let selecting = $state(false);
	let menuOpen = $state(false);
	let menuWrap = $state<HTMLElement | null>(null);
	let menuButton = $state<HTMLButtonElement | null>(null);

	// A click anywhere else closes the ⋯ menu.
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
	let selected = $state<Set<string>>(new Set());

	const items = $derived(home?.items ?? []);
	const byRef = $derived(new Map(items.map((item) => [itemRef(item), item])));
	const live = $derived(
		(home?.suggestions ?? []).filter((suggestion) => isLiveSuggestion(suggestion, byRef))
	);
	const groupings = $derived(live.filter((suggestion) => suggestion.kind === 'graduate'));
	const filings = $derived(
		filingByItem(
			live.filter(
				(suggestion) =>
					suggestion.kind === 'file' &&
					suggestion.target_project_id &&
					projectsById.has(suggestion.target_project_id)
			)
		)
	);

	const needle = $derived(query.trim().toLowerCase());
	const shown = $derived(
		items.filter(
			(item) =>
				matchesLooseFilter(item, filter) &&
				(!needle ||
					item.title.toLowerCase().includes(needle) ||
					(item.excerpt ?? '').toLowerCase().includes(needle))
		)
	);
	const visible = $derived(showAll || needle ? shown : shown.slice(0, PAGE));
	const counts = $derived({
		all: items.length,
		notes: items.filter((item) => item.kind === 'note').length,
		tasks: items.filter((item) => item.kind === 'task').length,
		docs: items.filter((item) => item.kind === 'doc').length
	});

	function toggleSelect(item: LooseItem) {
		const key = itemRef(item);
		const next = new Set(selected);
		if (next.has(key)) next.delete(key);
		else next.add(key);
		selected = next;
	}

	function stopSelecting() {
		selecting = false;
		selected = new Set();
	}

	function startFromSelection() {
		const chosen = items.filter((item) => selected.has(itemRef(item)));
		if (!chosen.length) return;
		onStartProject({ suggestion: null, items: chosen });
		stopSelecting();
	}

	function nameOf(id: string | null): string | null {
		return id ? (projectsById.get(id)?.name ?? null) : null;
	}
</script>

<section class="shelf" aria-label="Unsorted items in your Workspace">
	{#if groupings.length && !selecting && !needle}
		<div class="groupings" aria-label="Suggested projects">
			{#each groupings as suggestion (suggestion.id)}
				{@const members = liveSuggestionItems(suggestion, byRef)}
				{@const busy = busyIds.has(suggestion.id)}
				<article {@attach staggerIn()} class="grouping wt-paper">
					<p class="eyebrow">
						<Layers class="h-3.5 w-3.5" /> Looks like a project
					</p>
					<h3 class="name">{suggestion.proposed_name}</h3>
					{#if suggestion.reason}
						<p class="why">{suggestion.reason}</p>
					{/if}
					<ul class="members" aria-label="Items in this group">
						{#each members.slice(0, 4) as member (itemRef(member))}
							<li>
								<button type="button" class="member" onclick={() => onOpen(member)}>
									{member.title}
								</button>
							</li>
						{/each}
						{#if members.length > 4}
							<li class="more">+{members.length - 4} more</li>
						{/if}
					</ul>
					<div class="flex flex-wrap gap-2">
						<Button
							variant="primary"
							size="sm"
							disabled={busy}
							onclick={() => onStartProject({ suggestion, items: members })}
						>
							Start a project
						</Button>
						<Button
							variant="ghost"
							size="sm"
							disabled={busy}
							onclick={() => onDismiss(suggestion)}
						>
							Not now
						</Button>
					</div>
				</article>
			{/each}
		</div>
	{/if}

	<header class="head">
		<h2 class="section-title">
			Unsorted <span class="section-count">{loading && !home ? '…' : items.length}</span>
		</h2>
		{#if (items.length || (loading && !home)) && !selecting}
			<div class="filters" role="group" aria-label="Show">
				{#each FILTERS as { value, label } (value)}
					<button
						type="button"
						class:on={filter === value}
						aria-pressed={filter === value}
						disabled={(loading && !home) || (value !== 'all' && counts[value] === 0)}
						onclick={() => (filter = value)}
					>
						{label}{#if value !== 'all' && counts[value]}<span class="n"
								>{counts[value]}</span
							>{/if}
					</button>
				{/each}
			</div>
		{/if}
		<div class="tools">
			{#if selecting}
				<span class="text-xs text-muted-foreground">{selected.size} selected</span>
				<Button
					variant="primary"
					size="sm"
					icon={Layers}
					disabled={selected.size === 0}
					onclick={startFromSelection}
				>
					Start a project
				</Button>
				<button
					type="button"
					class="tool"
					onclick={stopSelecting}
					aria-label="Stop selecting"
				>
					<X class="h-4 w-4" />
				</button>
			{:else if items.length >= 2}
				{#if refreshing}
					<span class="sr-only" role="status">Looking for where these go…</span>
				{/if}
				<!-- Rare actions live behind ⋯ so the header stays one row. -->
				<div
					class="menu-wrap"
					bind:this={menuWrap}
					onkeydown={menuKeydown}
					role="presentation"
				>
					<button
						type="button"
						class="tool icon"
						bind:this={menuButton}
						aria-haspopup="menu"
						aria-expanded={menuOpen}
						aria-label="More actions for unsorted items"
						title={refreshing ? 'Looking for where these go…' : 'More'}
						onclick={() => (menuOpen = !menuOpen)}
					>
						{#if refreshing}
							<LoaderCircle class="h-4 w-4 animate-spin motion-reduce:animate-none" />
						{:else}
							<MoreHorizontal class="h-4 w-4" />
						{/if}
					</button>
					{#if menuOpen}
						<div class="menu" role="menu" aria-label="Unsorted items">
							{#if items.length >= 3}
								<button
									type="button"
									role="menuitem"
									disabled={refreshing}
									onclick={() => {
										menuOpen = false;
										onRefreshSuggestions();
									}}
								>
									<FolderInput class="h-4 w-4 shrink-0 text-muted-foreground" />
									<span class="grid">
										<span>Suggest where these go</span>
										<span class="hint">BuildOS looks for projects that fit</span
										>
									</span>
								</button>
							{/if}
							<button
								type="button"
								role="menuitem"
								onclick={() => {
									menuOpen = false;
									selecting = true;
								}}
							>
								<CheckSquare class="h-4 w-4 shrink-0 text-muted-foreground" />
								<span class="grid">
									<span>Select items</span>
									<span class="hint">Pick a few to start a project</span>
								</span>
							</button>
						</div>
					{/if}
				</div>
			{/if}
		</div>
	</header>

	{#if loading && !home}
		<div class="list-cards" role="status" aria-busy="true" aria-label="Loading unsorted items">
			{#each ['w-2/3', 'w-5/6', 'w-1/2'] as titleWidth (titleWidth)}
				<div class="wt-paper rounded-[10px]" aria-hidden="true">
					<div class="grid gap-0.5 px-2.5 py-2 motion-safe:animate-pulse">
						<div class="flex h-4 items-center gap-1">
							<span class="size-3 rounded-sm bg-muted"></span>
							<span class="h-2.5 w-16 rounded bg-muted"></span>
						</div>
						<div class="flex h-5 items-center">
							<span class="h-3 rounded bg-muted {titleWidth}"></span>
						</div>
					</div>
					<div
						class="flex h-8 items-center justify-end px-3 [@media(pointer:fine)]:hidden"
					>
						<span class="h-2.5 w-7 rounded bg-muted motion-safe:animate-pulse"></span>
					</div>
				</div>
			{/each}
		</div>
	{:else if !items.length}
		<p class="empty">
			Nothing unsorted. Notes and tasks that aren't in a project wait here until they belong
			somewhere.
		</p>
	{:else if !shown.length}
		<p class="empty">Nothing here matches.</p>
	{:else}
		<div class="list-cards">
			{#each visible as item (itemRef(item))}
				{@const suggestion = filings.get(itemRef(item)) ?? null}
				<LooseCard
					{item}
					workspaceId={home?.workspaceId ?? ''}
					fresh={freshIds.has(item.id)}
					sorting={sortingIds.has(item.id)}
					lifted={lifted === itemRef(item)}
					{selecting}
					selected={selected.has(itemRef(item))}
					filing={suggestion}
					filingName={nameOf(suggestion?.target_project_id ?? null)}
					busy={busyIds.has(item.id) || (suggestion ? busyIds.has(suggestion.id) : false)}
					compact
					{onOpen}
					onToggleSelect={toggleSelect}
					{onMove}
					{onFile}
					onKeep={onDismiss}
					{onComplete}
				/>
			{/each}
		</div>
		{#if !showAll && !needle && shown.length > PAGE}
			<button type="button" class="more-btn" onclick={() => (showAll = true)}>
				Show all {shown.length}
			</button>
		{/if}
	{/if}
</section>

<style>
	.shelf {
		display: grid;
		gap: 12px;
	}
	/* One row in the side pane: title, filters, ⋯ (sized to fit its ~356px). */
	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	/* Below 1024px the Workspace page's Unsorted / Projects switch names and counts this
	   list, so the header keeps only the filters and the ⋯ menu. */
	@media (max-width: 1023px) {
		.head .section-title {
			display: none;
		}
	}
	.section-title {
		font-size: 14px;
		font-weight: 500;
		line-height: 20px;
		color: hsl(var(--foreground));
	}
	.section-count {
		margin-left: 4px;
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 12px;
		font-weight: 400;
		font-variant-numeric: tabular-nums;
		color: hsl(var(--muted-foreground));
	}
	.tools {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		margin-left: auto;
	}
	.tool {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-height: 36px;
		min-width: 36px;
		justify-content: center;
		padding: 0 8px;
		border-radius: 8px;
		font-size: 12px;
		font-weight: 500;
		color: hsl(var(--muted-foreground));
	}
	@media (pointer: fine) {
		.tool {
			min-height: 28px;
		}
		.tool.icon {
			min-width: 28px;
			padding: 0;
		}
	}
	.menu-wrap {
		position: relative;
	}
	.menu {
		position: absolute;
		top: calc(100% + 4px);
		right: 0;
		z-index: 30;
		display: grid;
		gap: 2px;
		min-width: 240px;
		max-width: min(300px, calc(100vw - 48px));
		border-radius: 12px;
		border: 1px solid hsl(var(--border-strong));
		background: hsl(var(--card));
		padding: 4px;
		box-shadow: 0 8px 24px hsl(0 0% 0% / 0.12);
		animation: menu-in 160ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.menu button {
		display: flex;
		width: 100%;
		min-height: 40px;
		align-items: center;
		gap: 10px;
		border-radius: 8px;
		padding: 6px 8px;
		text-align: left;
		font-size: 14px;
		line-height: 18px;
		color: hsl(var(--foreground));
	}
	.menu button:hover:not(:disabled),
	.menu button:focus-visible {
		background: hsl(var(--muted));
		outline: none;
	}
	.menu button:disabled {
		opacity: 0.5;
	}
	.menu .hint {
		font-size: 12px;
		line-height: 16px;
		color: hsl(var(--muted-foreground));
	}
	@keyframes menu-in {
		from {
			opacity: 0;
			transform: translateY(-4px);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.menu {
			animation: none;
		}
	}
	.tool:hover:not(:disabled) {
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
	}
	.tool:focus-visible,
	.filters button:focus-visible,
	.member:focus-visible,
	.more-btn:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 1px;
	}
	.filters {
		display: inline-flex;
		border-radius: 8px;
		background: hsl(var(--muted));
		padding: 2px;
	}
	.filters button {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-height: 36px;
		padding: 0 8px;
		border-radius: 6px;
		font-size: 12px;
		font-weight: 500;
		color: hsl(var(--muted-foreground));
	}
	@media (pointer: fine) {
		.filters button {
			min-height: 28px;
		}
	}
	.filters button.on {
		background: hsl(var(--card));
		color: hsl(var(--foreground));
		box-shadow: var(--shadow-ink);
	}
	.filters button:disabled {
		opacity: 0.45;
	}
	.n {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 11px;
		font-variant-numeric: tabular-nums;
		color: hsl(var(--muted-foreground));
	}
	/* The Workspace pane beside the projects (tasker 159): a list, newest first. */
	.list-cards {
		display: grid;
		gap: 6px;
		min-width: 0;
	}
	.empty {
		padding: 4px 0;
		font-size: 13px;
		color: hsl(var(--muted-foreground));
	}
	.more-btn {
		justify-self: start;
		min-height: 36px;
		padding: 0 8px;
		border-radius: 8px;
		font-size: 12px;
		font-weight: 500;
		color: hsl(var(--accent));
	}
	.groupings {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
		gap: 8px;
	}
	.grouping {
		display: grid;
		gap: 8px;
		align-content: start;
		padding: 16px;
		border-radius: 12px;
	}
	.eyebrow {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		line-height: 16px;
		color: hsl(var(--muted-foreground));
	}
	.name {
		font-size: 16px;
		font-weight: 500;
		line-height: 1.25;
		color: hsl(var(--foreground));
	}
	.why {
		font-size: 13px;
		color: hsl(var(--muted-foreground));
	}
	.members {
		display: grid;
		gap: 0;
		margin: 0 0 4px;
	}
	.member {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		text-align: left;
		font-size: 13px;
		color: hsl(var(--foreground));
		min-height: 28px;
	}
	.member::before {
		content: '· ';
		color: hsl(var(--muted-foreground));
	}
	.member:hover {
		color: hsl(var(--accent));
	}
	.more {
		font-size: 12px;
		color: hsl(var(--muted-foreground));
	}
</style>
