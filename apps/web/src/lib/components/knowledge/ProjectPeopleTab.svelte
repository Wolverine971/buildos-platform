<!-- apps/web/src/lib/components/knowledge/ProjectPeopleTab.svelte -->
<!--
	People on a project (tasker 168): everyone this project's tasks and docs name, grouped into
	People, Organizations and Places, most mentioned first. Clicking a name opens its knowledge
	card without leaving the project: in a side pane when there's room (one click flips to the
	next name), otherwise a popover, or a bottom sheet on phones. In a shared project the card
	adds what other members' People know, and names only another member has filed open their
	"From Alice's People" card with Ask. Loads when the tab opens.
-->
<script lang="ts">
	import { staggerIn } from '$lib/attachments/stagger-in';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import { Building, MapPin, RefreshCw, Search, User, X } from '$lib/icons/lucide';
	import { lensEntriesFor, lensOnlyNames } from './lens-match';
	import type { LensEntry } from './sharing-types';

	interface Props {
		projectId: string;
		projectName: string;
	}

	let { projectId, projectName }: Props = $props();

	type Mine = { id: string; kind: string; name: string; summary: string | null; records: number };
	type Kind = 'person' | 'org' | 'place';
	type Row = {
		key: string;
		kind: Kind;
		name: string;
		summary: string | null;
		records: number;
		mineId: string | null;
		lens: LensEntry[];
	};

	let status = $state<'loading' | 'ready' | 'error'>('loading');
	let mine = $state.raw<Mine[]>([]);
	let others = $state.raw<LensEntry[]>([]);
	let filter = $state<'all' | Kind>('all');
	let query = $state('');
	let opened = $state<{ key: string; anchor: HTMLElement | null } | null>(null);
	let width = $state(0);
	/** Wide enough for list + card side by side (the project page; not the desktop card). */
	const paned = $derived(width >= 760);
	let deps = $state<typeof import('./record-knowledge-deps') | null>(null);

	async function load(id: string, quiet = false) {
		if (!quiet) status = 'loading';
		try {
			const response = await fetch(`/api/knowledge/project-people?project_id=${id}`);
			const body = await response.json().catch(() => null);
			if (!response.ok || !body?.data) throw new Error();
			if (id !== projectId) return;
			mine = body.data.mine ?? [];
			others = body.data.others ?? [];
			status = 'ready';
		} catch {
			if (id === projectId && !quiet) status = 'error';
		}
	}

	$effect(() => {
		opened = null;
		filter = 'all';
		query = '';
		void load(projectId);
	});

	// The card's code loads once there is something to open.
	$effect(() => {
		if (deps || status !== 'ready' || (!mine.length && !others.length)) return;
		void import('./record-knowledge-deps').then((module) => (deps = module));
	});

	const asKind = (kind: string): Kind => (kind === 'org' || kind === 'place' ? kind : 'person');

	const rows = $derived<Row[]>([
		...mine.map((entry) => ({
			key: entry.id,
			kind: asKind(entry.kind),
			name: entry.name,
			summary: entry.summary,
			records: entry.records,
			mineId: entry.id as string | null,
			lens: lensEntriesFor(others, [entry.name])
		})),
		...lensOnlyNames(
			others,
			mine.map((m) => m.name)
		).map((entry) => {
			const lens = lensEntriesFor(others, [entry.entity.name, ...entry.quotes]);
			return {
				key: `lens:${entry.entity.id}`,
				kind: asKind(entry.entity.kind),
				name: entry.entity.name,
				summary: entry.entity.summary,
				records: new Set(lens.flatMap((e) => e.record_ids)).size,
				mineId: null as string | null,
				lens
			};
		})
	]);

	const GROUPS: Array<{ kind: Kind; label: string; chip: string }> = [
		{ kind: 'person', label: 'People', chip: 'People' },
		{ kind: 'org', label: 'Organizations', chip: 'Orgs' },
		{ kind: 'place', label: 'Places', chip: 'Places' }
	];
	const needle = $derived(query.trim().toLowerCase());
	const matching = $derived(
		needle ? rows.filter((r) => r.name.toLowerCase().includes(needle)) : rows
	);
	const groups = $derived(
		GROUPS.map((group) => ({
			...group,
			rows: matching.filter((r) => r.kind === group.kind)
		})).filter((group) => group.rows.length)
	);
	const shownGroups = $derived(
		filter === 'all' ? groups : groups.filter((group) => group.kind === filter)
	);

	// Side by side, the pane shows the most mentioned name until you pick one (and falls back to
	// it when a filter hides the picked name).
	const shownRows = $derived(shownGroups.flatMap((group) => group.rows));
	const openRow = $derived.by(() => {
		if (paned) {
			return shownRows.find((r) => r.key === opened?.key) ?? shownRows[0] ?? null;
		}
		return opened ? (rows.find((r) => r.key === opened!.key) ?? null) : null;
	});

	function pick(row: Row, anchor: HTMLElement) {
		if (paned) opened = { key: row.key, anchor: null };
		else opened = opened?.key === row.key ? null : { key: row.key, anchor };
	}

	const chips = $derived([
		{ kind: 'all' as const, chip: 'All', count: matching.length },
		...groups.map((g) => ({ kind: g.kind, chip: g.chip, count: g.rows.length }))
	]);
	const close = () => (opened = null);

	function initials(name: string): string {
		const words = name
			.replace(/[^\p{L}\p{N}\s]/gu, ' ')
			.split(/\s+/)
			.filter(Boolean);
		if (!words.length) return '?';
		const first = words[0]![0] ?? '';
		const last = words.length > 1 ? (words.at(-1)![0] ?? '') : '';
		return (first + last).toUpperCase();
	}

	/** Other members whose People have this name ("Alice, Ben"). */
	const othersWhoKnow = (row: Row) => [...new Set(row.lens.map((e) => e.owner.name))].join(', ');

	const iconFor = (kind: Kind) => (kind === 'org' ? Building : kind === 'place' ? MapPin : User);
</script>

<div class="people-tab" bind:clientWidth={width}>
	{#if status === 'loading'}
		<div class="people-grid" aria-busy="true" aria-label="Loading people">
			{#each [0, 1, 2, 3, 4, 5] as index (index)}
				<div
					class="h-12 animate-pulse rounded-lg bg-muted motion-reduce:animate-none"
				></div>
			{/each}
		</div>
	{:else if status === 'error'}
		<div
			class="grid justify-items-center gap-2 px-2 py-6 text-sm text-muted-foreground"
			role="alert"
		>
			<span>Could not load the people in {projectName}.</span>
			<button
				type="button"
				class="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				onclick={() => void load(projectId)}><RefreshCw class="h-4 w-4" /> Try again</button
			>
		</div>
	{:else if !rows.length}
		<p class="px-2 py-6 text-center text-sm text-muted-foreground">
			No people or organizations named in {projectName} yet. Names in its tasks and docs show up
			here.
		</p>
	{:else}
		<div class="mb-4 flex flex-wrap items-center gap-2">
			{#if rows.length > 8}
				<label class="relative block w-full sm:w-64">
					<span class="sr-only">Find a name</span>
					<Search
						class="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
						aria-hidden="true"
					/>
					<input
						type="search"
						bind:value={query}
						placeholder="Find a name"
						class="h-9 w-full rounded-md border border-border bg-background pl-8 pr-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					/>
				</label>
			{/if}
			{#if chips.length > 2}
				<div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="Show">
					{#each chips as chip (chip.kind)}
						<button
							type="button"
							aria-pressed={filter === chip.kind}
							class="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none {filter ===
							chip.kind
								? 'border-foreground/20 bg-foreground text-background'
								: 'border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground'}"
							onclick={() => {
								filter = chip.kind;
								if (!paned) opened = null;
							}}
						>
							{chip.chip}
							<span class="tabular-nums opacity-70">{chip.count}</span>
						</button>
					{/each}
				</div>
			{/if}
		</div>
		{#if !shownGroups.length}
			<p class="px-2 py-6 text-center text-sm text-muted-foreground">
				No names match “{query.trim()}”.
			</p>
		{/if}

		<div class="people-layout" class:paned>
			<div class="people-list grid min-w-0 content-start gap-6">
				{#each shownGroups as group (group.kind)}
					<section aria-labelledby="people-{group.kind}-heading">
						<h3
							id="people-{group.kind}-heading"
							class="mb-2 flex items-baseline gap-2 px-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground"
						>
							{group.label}
							<span class="font-normal tabular-nums">{group.rows.length}</span>
						</h3>
						<ul class="people-grid" class:single={paned}>
							{#each group.rows as row (row.key)}
								{@const Icon = iconFor(row.kind)}
								{@const isOpen = openRow?.key === row.key}
								{@const knownBy = othersWhoKnow(row)}
								<li {@attach staggerIn()} class="min-w-0">
									<button
										type="button"
										aria-haspopup={paned ? undefined : 'dialog'}
										aria-expanded={paned ? undefined : isOpen}
										aria-current={paned && isOpen ? 'true' : undefined}
										class="flex min-h-12 w-full min-w-0 items-center gap-3 rounded-lg px-2.5 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none {isOpen
											? 'bg-accent/10 ring-1 ring-inset ring-accent/40'
											: 'hover:bg-muted'}"
										onclick={(event) => pick(row, event.currentTarget)}
									>
										{#if row.kind === 'person'}
											<span
												class="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold text-foreground"
												aria-hidden="true">{initials(row.name)}</span
											>
										{:else}
											<span
												class="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground"
												aria-hidden="true"><Icon class="h-4 w-4" /></span
											>
										{/if}
										<span class="min-w-0 flex-1">
											<span
												class="block truncate text-sm font-medium text-foreground"
												>{row.name}</span
											>
											{#if !row.mineId}
												<span
													class="block truncate text-xs text-muted-foreground"
													>In {knownBy}'s People · not in yours</span
												>
											{:else if row.summary || knownBy}
												<span
													class="block truncate text-xs text-muted-foreground"
													>{[
														row.summary,
														knownBy ? `${knownBy} knows them too` : ''
													]
														.filter(Boolean)
														.join(' · ')}</span
												>
											{/if}
										</span>
										<span
											class="shrink-0 text-xs tabular-nums text-muted-foreground"
											title="{row.records} mention{row.records === 1
												? ''
												: 's'} in this project"
										>
											{row.records}<span class="sr-only">
												mention{row.records === 1 ? '' : 's'}</span
											>
										</span>
									</button>
								</li>
							{/each}
						</ul>
					</section>
				{/each}
			</div>
			{#if paned}
				<div class="people-pane">
					{#if openRow?.mineId && deps}
						<deps.KnowledgeCardPopover
							inline
							anchor={null}
							rootId={openRow.mineId}
							label="About {openRow.name}"
							onClose={close}
							onRemoved={() => {
								opened = null;
								void load(projectId, true);
							}}
							onChanged={() => void load(projectId, true)}
						>
							{#snippet footer({ depth }: { depth: number })}
								{#if deps && depth === 1 && openRow?.lens.length}
									<deps.KnowledgeLensSection
										entries={openRow.lens}
										{projectId}
										heading="also"
									/>
								{/if}
							{/snippet}
						</deps.KnowledgeCardPopover>
					{:else if openRow && deps}
						<div
							class="rounded-lg border border-border bg-card shadow-ink tx tx-frame tx-weak"
							role="region"
							aria-label="About {openRow.name}"
						>
							{@render lensOnlyCard(openRow)}
						</div>
					{:else if openRow}
						<div
							class="h-64 animate-pulse rounded-lg bg-muted motion-reduce:animate-none"
						></div>
					{:else}
						<p
							class="rounded-lg border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground"
						>
							Pick a name to see what you know about them.
						</p>
					{/if}
				</div>
			{/if}
		</div>
	{/if}
</div>

{#snippet lensOnlyCard(row: Row)}
	<div class="flex items-start gap-2 px-4 pt-3.5">
		<div class="min-w-0 flex-1">
			<p class="text-sm font-semibold text-foreground">{row.name}</p>
			<p class="text-xs text-muted-foreground">
				Not in your People. Others in this project have them.
			</p>
		</div>
		{#if !paned}
			<button
				type="button"
				class="-mr-1.5 -mt-1 inline-grid h-8 w-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				aria-label="Close"
				onclick={close}
			>
				<X class="h-4 w-4" />
			</button>
		{/if}
	</div>
	<div class="mt-3">
		<ErrorBoundary area="shared people">
			{#if deps}
				<deps.KnowledgeLensSection entries={row.lens} {projectId} />
			{/if}
		</ErrorBoundary>
	</div>
{/snippet}

{#if deps && !paned}
	<deps.KnowledgeCardPopover
		anchor={openRow?.mineId ? (opened?.anchor ?? null) : null}
		rootId={openRow?.mineId ?? null}
		label="About {openRow?.name ?? ''}"
		onClose={close}
		onRemoved={() => void load(projectId, true)}
		onChanged={() => void load(projectId, true)}
	>
		{#snippet footer({ depth }: { depth: number })}
			{#if deps && depth === 1 && openRow?.lens.length}
				<deps.KnowledgeLensSection entries={openRow.lens} {projectId} heading="also" />
			{/if}
		{/snippet}
	</deps.KnowledgeCardPopover>

	{#if opened?.anchor && openRow && !openRow.mineId}
		<deps.TablePopover
			anchor={opened.anchor}
			label="About {openRow.name}"
			width="w-96"
			onClose={close}
		>
			{@render lensOnlyCard(openRow)}
		</deps.TablePopover>
	{/if}
{/if}

<style>
	.people-tab {
		container-type: inline-size;
	}
	.people-grid {
		display: grid;
		gap: 0.125rem 0.5rem;
		grid-template-columns: minmax(0, 1fr);
	}
	@container (min-width: 560px) {
		.people-grid:not(.single) {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	.people-layout.paned {
		display: grid;
		gap: 1.25rem;
		grid-template-columns: minmax(16rem, 22rem) minmax(0, 1fr);
		align-items: start;
	}
	/* Side by side, list and card each scroll on their own (the project page's column is an
	   overflow box that never scrolls, so position: sticky can't hold the card in view). */
	.paned > .people-list {
		max-height: calc(100dvh - 2rem);
		overflow-y: auto;
		padding: 2px;
	}
	.people-pane {
		min-width: 0;
		max-height: calc(100dvh - 2rem);
		overflow-y: auto;
		border-radius: 0.5rem;
	}
</style>
