<!-- apps/web/src/lib/components/knowledge/ProjectPeopleTab.svelte -->
<!--
	People on a project (tasker 168): everyone this project's tasks and docs name, grouped into
	People, Organizations and Places. Find a name, filter by kind, sort (most mentioned, recently
	active, open tasks, A to Z). Clicking a name opens its knowledge card without leaving the
	project: in a side pane when there's room (one click, or ↑/↓, flips to the next name; the
	link remembers who is open), otherwise a popover, or a bottom sheet on phones.

	Each card leads with "In this project": the tasks and docs here that name them, with the
	sentence that did, opening in the project's reader. Entries that look like one entry written
	two ways show up top to merge or keep apart. "Ask in chat" opens chat about that person.
	In a shared project the card adds what other members' People know, and names only another
	member has filed open their "From Alice's People" card with Ask. Free: nothing here calls a
	model. Loads when the tab opens.
-->
<script lang="ts">
	import { tick } from 'svelte';
	import { browser } from '$app/environment';
	import { replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import type { KnowledgeFocusRef } from '@buildos/shared-agent-ops/knowledge';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { loadAgentChatModal } from '$lib/components/agent/load-agent-chat-modal';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import { Building, MapPin, RefreshCw, Search, User, X } from '$lib/icons/lucide';
	import { toastService } from '$lib/stores/toast.store';
	import { knowledgeApi } from './knowledge-client';
	import { lensEntriesFor, lensOnlyNames } from './lens-match';
	import ProjectPeopleLookAlikes from './ProjectPeopleLookAlikes.svelte';
	import ProjectPersonMentions from './ProjectPersonMentions.svelte';
	import {
		asPeopleKind,
		isPeopleSort,
		longAgo,
		nameInitials,
		PEOPLE_SORTS,
		shortAgo,
		sortPeopleRows,
		type PeopleSort,
		type ProjectPeopleEntry,
		type ProjectPeopleKind,
		type ProjectPeopleLookAlike,
		type ProjectPeopleRecord,
		type ProjectPeopleResponse,
		type ProjectPeopleRow,
		type ProjectRecordKind
	} from './project-people';
	import type { LensEntry } from './sharing-types';

	interface Props {
		projectId: string;
		projectName: string;
		/** Open a task or doc in the project (its reader); without it mentions aren't links. */
		onOpenRecord?: (kind: ProjectRecordKind, id: string) => void;
		/**
		 * Keep the picked name in the address bar (`?person=`), so a reload or a shared link opens
		 * it. Only the project page owns its address; elsewhere (the desktop) leave it off.
		 */
		rememberInUrl?: boolean;
	}

	let { projectId, projectName, onOpenRecord, rememberInUrl = false }: Props = $props();

	const SORT_KEY = 'buildos:project-people-sort';
	const PERSON_PARAM = 'person';

	let status = $state<'loading' | 'ready' | 'error'>('loading');
	let mine = $state.raw<ProjectPeopleEntry[]>([]);
	let records = $state.raw<Record<string, ProjectPeopleRecord>>({});
	let lookalikes = $state.raw<ProjectPeopleLookAlike[]>([]);
	let others = $state.raw<LensEntry[]>([]);
	let filter = $state<'all' | ProjectPeopleKind>('all');
	let query = $state('');
	let sort = $state<PeopleSort>(readSort());
	let opened = $state<{ key: string; anchor: HTMLElement | null } | null>(null);
	let width = $state(0);
	/** Wide enough for list + card side by side (the project page; not the desktop card). */
	const paned = $derived(width >= 760);
	let deps = $state<typeof import('./record-knowledge-deps') | null>(null);
	let mergeIds = $state<string[] | null>(null);
	let chatFocus = $state<KnowledgeFocusRef | null>(null);
	let searchInput = $state<HTMLInputElement | null>(null);
	let listEl = $state<HTMLElement | null>(null);
	let brokenImages = $state(new Set<string>());

	function readSort(): PeopleSort {
		try {
			const saved = globalThis.localStorage?.getItem(SORT_KEY);
			return isPeopleSort(saved) ? saved : 'mentions';
		} catch {
			return 'mentions';
		}
	}

	function setSort(value: string) {
		if (!isPeopleSort(value)) return;
		sort = value;
		try {
			localStorage.setItem(SORT_KEY, value);
		} catch {
			// Private mode: the choice lasts this visit.
		}
	}

	async function load(id: string, quiet = false) {
		if (!quiet) status = 'loading';
		try {
			const response = await fetch(`/api/knowledge/project-people?project_id=${id}`);
			const body = await response.json().catch(() => null);
			if (!response.ok || !body?.data) throw new Error();
			if (id !== projectId) return;
			const data = body.data as Partial<ProjectPeopleResponse>;
			mine = data.mine ?? [];
			records = data.records ?? {};
			lookalikes = data.lookalikes ?? [];
			others = data.others ?? [];
			status = 'ready';
			// Arriving from a link that names someone: open them.
			const wanted =
				rememberInUrl && browser
					? new URL(window.location.href).searchParams.get(PERSON_PARAM)
					: null;
			if (!quiet && wanted && !opened) opened = { key: wanted, anchor: null };
			// A popover needs its row on screen: after a reload the row may be a new element (its
			// type changed, so it moved group), and a link-opened name has none yet.
			if (opened && !paned) {
				await tick();
				const row = rowButton(opened.key);
				if (opened && !paned) opened = row ? { key: opened.key, anchor: row } : null;
			}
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

	/** Tasks and docs a list of record ids points at, as mentions and counts. */
	function fromRecordIds(ids: string[]) {
		const known = [...new Set(ids)].filter((id) => records[id]);
		known.sort((a, b) => records[b]!.updated_at.localeCompare(records[a]!.updated_at));
		return {
			mentions: known.map((record_id) => ({ record_id, quote: null })),
			open_tasks: known.filter(
				(id) => records[id]!.kind === 'task' && records[id]!.state !== 'done'
			).length,
			last_at: known.length ? records[known[0]!]!.updated_at : null
		};
	}

	const rows = $derived<ProjectPeopleRow[]>([
		...mine.map((entry) => ({
			key: entry.id,
			kind: asPeopleKind(entry.kind),
			name: entry.name,
			summary: entry.summary,
			image_url: entry.image_url,
			records: entry.records,
			open_tasks: entry.open_tasks,
			last_at: entry.last_at,
			mentions: entry.mentions,
			mineId: entry.id as string | null,
			lens: lensEntriesFor(others, [entry.name])
		})),
		...lensOnlyNames(
			others,
			mine.map((m) => m.name)
		).map((entry) => {
			const lens = lensEntriesFor(others, [entry.entity.name, ...entry.quotes]);
			const ids = lens.flatMap((e) => e.record_ids);
			return {
				key: `lens:${entry.entity.id}`,
				kind: asPeopleKind(entry.entity.kind),
				name: entry.entity.name,
				summary: entry.entity.summary,
				image_url: null,
				records: new Set(ids).size,
				...fromRecordIds(ids),
				mineId: null as string | null,
				lens
			};
		})
	]);

	const GROUPS: Array<{ kind: ProjectPeopleKind; label: string; chip: string }> = [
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
			rows: sortPeopleRows(
				matching.filter((r) => r.kind === group.kind),
				sort
			)
		})).filter((group) => group.rows.length)
	);
	// A kind with nothing left in it (merged away, retyped, searched out) shows everything rather
	// than an empty list with no button to undo it.
	const activeFilter = $derived(
		filter !== 'all' && groups.some((group) => group.kind === filter) ? filter : 'all'
	);
	const shownGroups = $derived(
		activeFilter === 'all' ? groups : groups.filter((group) => group.kind === activeFilter)
	);
	const chips = $derived([
		{ kind: 'all' as const, chip: 'All', count: matching.length },
		...groups.map((g) => ({ kind: g.kind, chip: g.chip, count: g.rows.length }))
	]);

	// Side by side, the pane shows the first name until you pick one (and falls back to it when
	// a filter hides the picked name).
	const shownRows = $derived(shownGroups.flatMap((group) => group.rows));
	const openRow = $derived.by(() => {
		if (paned) return shownRows.find((r) => r.key === opened?.key) ?? shownRows[0] ?? null;
		// A popover hangs from its row: without one (the pane just narrowed) nothing is open.
		return opened?.anchor ? (rows.find((r) => r.key === opened!.key) ?? null) : null;
	});

	const rowButton = (key: string) =>
		listEl?.querySelector<HTMLButtonElement>(`[data-person-key="${CSS.escape(key)}"]`) ?? null;

	// The address bar, written a beat after the last pick so holding ↓ doesn't flood history
	// (Safari refuses after 100 writes in 10 seconds). Read from window.location: the project page
	// rewrites the address without navigating, so `page.url` can be stale.
	let rememberTimer: ReturnType<typeof setTimeout> | undefined;
	function remember(key: string | null) {
		if (!rememberInUrl || !browser) return;
		clearTimeout(rememberTimer);
		rememberTimer = setTimeout(() => {
			const url = new URL(window.location.href);
			if (key) url.searchParams.set(PERSON_PARAM, key);
			else url.searchParams.delete(PERSON_PARAM);
			if (url.search === window.location.search) return;
			replaceState(
				resolve(`${url.pathname}${url.search}${url.hash}` as `/projects/${string}`),
				{ ...page.state }
			);
		}, 250);
	}
	$effect(() => () => clearTimeout(rememberTimer));

	function pick(row: ProjectPeopleRow, anchor: HTMLElement) {
		if (paned) {
			opened = { key: row.key, anchor: null };
			remember(row.key);
		} else opened = openRow?.key === row.key ? null : { key: row.key, anchor };
	}
	const close = () => (opened = null);

	/** ↑/↓ (and Home/End) walk the list side by side; the card follows. */
	function onListKeydown(event: KeyboardEvent) {
		if (!paned || event.altKey || event.metaKey || event.ctrlKey) return;
		const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
		if (!keys.includes(event.key) || !shownRows.length) return;
		event.preventDefault();
		// From the row you're on (Tab may have moved you past the open one).
		const focused = (document.activeElement as HTMLElement | null)?.dataset?.personKey;
		const at = shownRows.findIndex((r) => r.key === (focused ?? openRow?.key));
		const next =
			event.key === 'Home'
				? 0
				: event.key === 'End'
					? shownRows.length - 1
					: Math.min(
							shownRows.length - 1,
							Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1))
						);
		const row = shownRows[next]!;
		opened = { key: row.key, anchor: null };
		remember(row.key);
		rowButton(row.key)?.focus();
	}

	/** "/" jumps to Find a name, unless you're typing somewhere or a dialog is up. */
	function onWindowKeydown(event: KeyboardEvent) {
		if (event.key !== '/' || event.defaultPrevented || event.metaKey || event.ctrlKey) return;
		if (!searchInput || !paned) return;
		// The reader can cover the list (it stays mounted, hidden): leave "/" alone then.
		if (searchInput.checkVisibility?.({ visibilityProperty: true }) === false) return;
		const target = event.target as HTMLElement | null;
		if (
			target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]') ||
			document.querySelector('[role="dialog"][aria-modal="true"]')
		)
			return;
		event.preventDefault();
		searchInput.focus();
		searchInput.select();
	}

	// Duplicates: Review opens the merge dialog; Different keeps the pair apart for good.
	const nameOf = (id: string) => mine.find((m) => m.id === id)?.name ?? 'Unknown';
	async function keepApart(ids: [string, string]) {
		try {
			await knowledgeApi.markDifferent(ids);
			lookalikes = lookalikes.filter((p) => p.ids.join('|') !== ids.join('|'));
			toastService.success(`Kept ${nameOf(ids[0])} and ${nameOf(ids[1])} apart`);
		} catch {
			toastService.error('Could not save that. Try again.');
		}
	}
	function onMerged(result: { kept: string; merged: string[]; failed?: unknown[] }) {
		if (!result.failed?.length) mergeIds = null;
		if (!result.merged.length) return;
		toastService.success(
			result.merged.length === 1 ? 'Merged' : `Merged ${result.merged.length + 1} into one`
		);
		followMerge(result);
		void load(projectId, true);
	}
	/** The open name was merged away: open the one it became. */
	function followMerge(result: { kept: string; merged: string[] }) {
		const shown = openRow?.key;
		if (!shown || !result.merged.includes(shown)) return;
		opened = { key: result.kept, anchor: null };
		remember(result.kept);
	}

	function askInChat(entity: { id: string; name: string; kind: string }) {
		chatFocus = {
			entity_id: entity.id,
			name: entity.name,
			kind: entity.kind
		} as KnowledgeFocusRef;
	}
	function closeChat() {
		chatFocus = null;
		// The chat may have saved details: the list and card pick them up.
		void load(projectId, true);
	}

	/** Other members whose People have this name ("Alice, Ben"). */
	const othersWhoKnow = (row: ProjectPeopleRow) =>
		[...new Set(row.lens.map((e) => e.owner.name))].join(', ');
	const subtitle = (row: ProjectPeopleRow) => {
		if (!row.mineId) return `In ${othersWhoKnow(row)}'s People · not in yours`;
		const knownBy = othersWhoKnow(row);
		return [
			row.summary,
			row.open_tasks ? `${row.open_tasks} open task${row.open_tasks === 1 ? '' : 's'}` : '',
			knownBy ? `${knownBy} knows them too` : ''
		]
			.filter(Boolean)
			.join(' · ');
	};
	/** "In 9 tasks and docs here, last active 3 days ago" (tooltip and screen readers). */
	const statsLine = (row: ProjectPeopleRow) =>
		`In ${row.records} ${row.records === 1 ? 'task or doc' : 'tasks and docs'} here` +
		(row.last_at ? `, last active ${longAgo(row.last_at)}` : '');
	const photo = (row: ProjectPeopleRow) =>
		row.image_url?.startsWith('https://') && !brokenImages.has(row.key) ? row.image_url : null;
	const iconFor = (kind: ProjectPeopleKind) =>
		kind === 'org' ? Building : kind === 'place' ? MapPin : User;
</script>

<svelte:window onkeydown={onWindowKeydown} />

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
		<div class="mx-auto grid max-w-sm justify-items-center gap-2 px-2 py-10 text-center">
			<span
				class="grid h-10 w-10 place-items-center rounded-full bg-muted text-muted-foreground"
				aria-hidden="true"><User class="h-5 w-5" /></span
			>
			<p class="text-sm font-medium text-foreground">No one named here yet</p>
			<p class="text-sm text-muted-foreground">
				When {projectName}'s tasks and docs mention a person, company or place, they show up
				here with everything you know about them.
			</p>
		</div>
	{:else}
		<ProjectPeopleLookAlikes
			pairs={lookalikes}
			{nameOf}
			onReview={(ids) => (mergeIds = [...ids])}
			onDifferent={keepApart}
		/>

		<div class="mb-4 flex flex-wrap items-center gap-2">
			{#if rows.length > 8 || query}
				<label class="relative block w-full sm:w-64">
					<span class="sr-only">Find a name</span>
					<Search
						class="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
						aria-hidden="true"
					/>
					<input
						bind:this={searchInput}
						type="search"
						bind:value={query}
						placeholder="Find a name"
						class="h-9 w-full rounded-md border border-border bg-background pl-8 pr-8 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
						onkeydown={(event) => {
							if (event.key === 'Escape' && query) {
								event.preventDefault();
								event.stopPropagation();
								query = '';
							}
						}}
					/>
					{#if paned && !query}
						<kbd
							class="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-border px-1.5 text-[10px] font-medium text-muted-foreground"
							aria-hidden="true">/</kbd
						>
					{/if}
				</label>
			{/if}
			{#if chips.length > 2}
				<div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="Show">
					{#each chips as chip (chip.kind)}
						<button
							type="button"
							aria-pressed={activeFilter === chip.kind}
							class="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none {activeFilter ===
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
			{#if rows.length > 3}
				<label class="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
					Sort
					<select
						class="h-8 rounded-md border border-border bg-card px-2 text-xs font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
						value={sort}
						onchange={(event) => setSort(event.currentTarget.value)}
					>
						{#each PEOPLE_SORTS as option (option.value)}
							<option value={option.value}>{option.label}</option>
						{/each}
					</select>
				</label>
			{/if}
		</div>
		{#if !shownGroups.length}
			<p class="px-2 py-6 text-center text-sm text-muted-foreground">
				No names match “{query.trim()}”.
			</p>
		{/if}

		<div class="people-layout" class:paned>
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div
				bind:this={listEl}
				class="people-list grid min-w-0 content-start gap-6"
				onkeydown={onListKeydown}
			>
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
								{@const line = subtitle(row)}
								{@const src = photo(row)}
								<li {@attach staggerIn()} class="min-w-0">
									<button
										type="button"
										data-person-key={row.key}
										aria-haspopup={paned ? undefined : 'dialog'}
										aria-expanded={paned ? undefined : isOpen}
										aria-current={paned && isOpen ? 'true' : undefined}
										tabindex={paned && !isOpen ? -1 : undefined}
										class="flex min-h-12 w-full min-w-0 items-center gap-3 rounded-lg px-2.5 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none {isOpen
											? 'bg-accent/10 ring-1 ring-inset ring-accent/40'
											: 'hover:bg-muted'}"
										onclick={(event) => pick(row, event.currentTarget)}
									>
										{#if src}
											<img
												{src}
												alt=""
												loading="lazy"
												referrerpolicy="no-referrer"
												class="h-8 w-8 shrink-0 bg-muted object-cover {row.kind ===
												'person'
													? 'rounded-full'
													: 'rounded-md'}"
												onerror={() =>
													(brokenImages = new Set([
														...brokenImages,
														row.key
													]))}
											/>
										{:else if row.kind === 'person'}
											<span
												class="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold text-foreground"
												aria-hidden="true">{nameInitials(row.name)}</span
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
											{#if line}
												<span
													class="block truncate text-xs text-muted-foreground"
													>{line}</span
												>
											{/if}
										</span>
										<span
											class="flex shrink-0 flex-col items-end text-xs tabular-nums text-muted-foreground"
										>
											<span aria-hidden="true" title={statsLine(row)}
												>{row.records}</span
											>
											{#if row.last_at}
												<span
													class="text-[11px] opacity-80"
													aria-hidden="true">{shortAgo(row.last_at)}</span
												>
											{/if}
											<span class="sr-only">{statsLine(row)}</span>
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
							onAskChat={askInChat}
							onRemoved={() => {
								opened = null;
								remember(null);
								void load(projectId, true);
							}}
							onChanged={() => void load(projectId, true)}
							onMerged={followMerge}
						>
							{#snippet lead()}
								{@render mentionsOf(openRow)}
							{/snippet}
							{#snippet footer({ depth }: { depth: number })}
								{@render lensFooter(depth)}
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
					{/if}
				</div>
			{/if}
		</div>
	{/if}
</div>

{#snippet mentionsOf(row: ProjectPeopleRow | null)}
	{#if row}
		<ErrorBoundary area="project mentions">
			<ProjectPersonMentions
				mentions={row.mentions}
				{records}
				{projectName}
				onOpenRecord={onOpenRecord
					? (kind, id) => {
							if (!paned) close();
							onOpenRecord(kind, id);
						}
					: undefined}
			/>
		</ErrorBoundary>
	{/if}
{/snippet}

{#snippet lensFooter(depth: number)}
	{#if deps && depth === 1 && openRow?.lens.length}
		<deps.KnowledgeLensSection entries={openRow.lens} {projectId} heading="also" />
	{/if}
{/snippet}

{#snippet lensOnlyCard(row: ProjectPeopleRow)}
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
	{#if row.mentions.length}
		<div class="px-4 pt-3">{@render mentionsOf(row)}</div>
	{/if}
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
		onAskChat={(entity) => {
			close();
			askInChat(entity);
		}}
		onRemoved={() => void load(projectId, true)}
		onChanged={() => void load(projectId, true)}
		onMerged={followMerge}
	>
		{#snippet lead()}
			{@render mentionsOf(openRow)}
		{/snippet}
		{#snippet footer({ depth }: { depth: number })}
			{@render lensFooter(depth)}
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

{#if mergeIds}
	{#await import('./KnowledgeMergeDialog.svelte') then { default: KnowledgeMergeDialog }}
		<KnowledgeMergeDialog
			ids={mergeIds}
			onClose={() => (mergeIds = null)}
			{onMerged}
			onDifferent={async () => {
				const ids = mergeIds;
				if (ids?.length === 2) await keepApart([ids[0]!, ids[1]!]);
				mergeIds = null;
			}}
		/>
	{/await}
{/if}

{#if chatFocus}
	{#await loadAgentChatModal() then { default: AgentChatModal }}
		<AgentChatModal isOpen={true} onClose={closeChat} initialKnowledgeFocus={chatFocus} />
	{/await}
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
