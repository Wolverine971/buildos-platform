<!-- apps/web/src/routes/knowledge/explore/+page.svelte -->
<!--
	The explorer (tasker 174, follow-on 2): put one thing in the middle and see everything tied
	to it; click any box and it becomes the middle. With nothing asked for, you are the middle.

	The middle is named in the URL by id only (?e=, ?project=, ?task=, ?doc=), so every view can
	be linked, and the server composes each answer with the signed-in person's own access.

	PRIVACY: as on /knowledge, the search text stays in component state, never in the URL.
	Picking a match navigates by the entry's id.

	Search is the free list read (`knowledgeApi.list`, a database lookup): it never starts a
	paid web search.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { goto, invalidateAll } from '$app/navigation';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import KnowledgeExplorer from '$lib/components/knowledge/KnowledgeExplorer.svelte';
	import { EXPLORE_MARK_CLASS } from '$lib/components/knowledge/explore-layout';
	import { exploreHref, type ExploreKind } from '$lib/components/knowledge/explore-types';
	import {
		KIND_LABEL,
		knowledgeApi,
		type KnowledgeKind
	} from '$lib/components/knowledge/knowledge-client';
	import { ArrowLeft, Loader2, Search, X } from '$lib/icons/lucide';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const explore = $derived(data.explore);

	interface Hit {
		id: string;
		name: string;
		kind: ExploreKind;
		/** "Person", "Organization", "Website"... */
		kindLabel: string;
	}

	/** Shortest text worth searching for. */
	const MIN_QUERY = 2;
	const SEARCH_DELAY_MS = 220;
	const uid = $props.id();
	const listId = `${uid}-matches`;

	let query = $state('');
	let hits = $state.raw<Hit[]>([]);
	let open = $state(false);
	let searching = $state(false);
	let searchFailed = $state(false);
	let active = $state(0);
	let retrying = $state(false);

	let timer: ReturnType<typeof setTimeout> | undefined;
	/** The search in flight. Aborting it means its answer is thrown away. */
	let inFlight: AbortController | null = null;

	/** Anything saved can be the middle; only these three have their own mark. */
	const exploreKindOf = (kind: KnowledgeKind): ExploreKind =>
		kind === 'person' || kind === 'org' || kind === 'place' ? kind : 'other';

	function stopSearch() {
		clearTimeout(timer);
		inFlight?.abort();
		inFlight = null;
	}

	function onSearchInput() {
		stopSearch();
		const text = query.trim();
		searchFailed = false;
		if (text.length < MIN_QUERY) {
			hits = [];
			open = false;
			searching = false;
			return;
		}
		open = true;
		searching = true;
		timer = setTimeout(() => void runSearch(text), SEARCH_DELAY_MS);
	}

	async function runSearch(text: string) {
		const controller = new AbortController();
		inFlight = controller;
		try {
			const found = await knowledgeApi.list({ q: text, view: 'all', limit: 8 });
			if (controller.signal.aborted) return;
			hits = found.entities.map((entry) => ({
				id: entry.id,
				name: entry.name,
				kind: exploreKindOf(entry.kind),
				kindLabel: KIND_LABEL[entry.kind]?.one ?? ''
			}));
			active = 0;
		} catch {
			if (controller.signal.aborted) return;
			hits = [];
			searchFailed = true;
		} finally {
			if (!controller.signal.aborted) searching = false;
		}
	}

	function clearSearch() {
		stopSearch();
		query = '';
		hits = [];
		open = false;
		searching = false;
		searchFailed = false;
	}

	function pick(hit: Hit) {
		clearSearch();
		void goto(exploreHref(hit.kind, hit.id), { noScroll: true, keepFocus: true });
	}

	function onSearchKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			if (!open && !query) return;
			event.preventDefault();
			if (open) open = false;
			else clearSearch();
			return;
		}
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			if (!hits.length) return;
			event.preventDefault();
			if (!open) {
				open = true;
				return;
			}
			const step = event.key === 'ArrowDown' ? 1 : -1;
			active = (active + step + hits.length) % hits.length;
			return;
		}
		if (event.key === 'Enter') {
			const hit = open ? hits[active] : undefined;
			if (!hit) return;
			event.preventDefault();
			pick(hit);
		}
	}

	/** Leaving the search box closes the list; a press inside it does not. */
	function onSearchFocusOut(event: FocusEvent & { currentTarget: HTMLElement }) {
		const next = event.relatedTarget;
		if (next instanceof Node && event.currentTarget.contains(next)) return;
		open = false;
	}

	async function retry() {
		retrying = true;
		try {
			await invalidateAll();
		} finally {
			retrying = false;
		}
	}

	onDestroy(stopSearch);

	const optionId = (index: number) => `${uid}-match-${index}`;
	const panel = 'rounded-lg border border-border bg-card p-6 shadow-ink tx tx-frame tx-weak';
	const action =
		'inline-flex min-h-9 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-sm font-medium text-foreground pressable hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
</script>

<svelte:head>
	<title>{explore ? `${explore.center.name} · ` : ''}Explorer · Knowledge · BuildOS</title>
</svelte:head>

<div class="min-h-screen bg-background">
	<div class="mx-auto max-w-[1468px] space-y-4 px-4 py-4 lg:px-6 lg:py-6">
		<header class="flex flex-wrap items-center gap-x-3 gap-y-2">
			<a
				href="/knowledge"
				class="inline-flex items-center gap-1 rounded-md px-1 text-sm text-muted-foreground hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
			>
				<ArrowLeft class="h-4 w-4" aria-hidden="true" /> Knowledge
			</a>
			<h1 class="text-xl font-semibold text-foreground">Explorer</h1>
			<p class="hidden text-sm text-muted-foreground lg:block">
				One thing in the middle, everything tied to it around it. Click any box to put it in
				the middle.
			</p>

			{#if !data.unavailable}
				<div
					class="relative min-w-0 flex-[1_1_16rem] sm:ml-auto sm:max-w-xs"
					onfocusout={onSearchFocusOut}
				>
					<label class="relative block">
						<span class="sr-only">Find a person, organization or place</span>
						<Search
							class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
							aria-hidden="true"
						/>
						<input
							type="text"
							inputmode="search"
							enterkeyhint="search"
							role="combobox"
							aria-expanded={open}
							aria-controls={listId}
							aria-autocomplete="list"
							aria-activedescendant={open && hits[active]
								? optionId(active)
								: undefined}
							autocomplete="off"
							spellcheck="false"
							class="min-h-9 w-full rounded-md border border-border bg-card py-1.5 pl-9 pr-9 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
							placeholder="Find a person, organization or place"
							bind:value={query}
							oninput={onSearchInput}
							onkeydown={onSearchKeydown}
							onfocus={() => {
								if (query.trim().length >= MIN_QUERY) open = true;
							}}
						/>
					</label>
					{#if query}
						<button
							type="button"
							class="absolute right-1 top-1/2 inline-grid h-7 w-7 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							aria-label="Clear search"
							onclick={clearSearch}
						>
							<X class="h-4 w-4" aria-hidden="true" />
						</button>
					{/if}

					<div
						class="absolute right-0 top-full z-30 mt-1 w-full min-w-[16rem] rounded-lg border border-border bg-card p-1 shadow-ink-strong {open
							? ''
							: 'hidden'}"
					>
						<!-- A press on a match must not take the keyboard out of the box. -->
						<ul
							id={listId}
							role="listbox"
							aria-label="Matches"
							onpointerdown={(event) => event.preventDefault()}
						>
							{#each hits as hit, index (hit.id)}
								<li
									id={optionId(index)}
									role="option"
									aria-selected={index === active}
									tabindex="-1"
									class="flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm text-foreground {index ===
									active
										? 'bg-muted'
										: 'hover:bg-muted'}"
									onclick={() => pick(hit)}
									onkeydown={(event) => {
										if (event.key === 'Enter') pick(hit);
									}}
									onpointermove={() => (active = index)}
								>
									<span
										class="shrink-0 {EXPLORE_MARK_CLASS[hit.kind]}"
										aria-hidden="true"
									></span>
									<span class="min-w-0 flex-1 truncate">{hit.name}</span>
									<span class="shrink-0 text-xs text-muted-foreground"
										>{hit.kindLabel}</span
									>
								</li>
							{/each}
						</ul>
						{#if searching || searchFailed || !hits.length}
							<p class="px-2 py-1.5 text-xs text-muted-foreground" role="status">
								{#if searching}
									<Loader2
										class="mr-1 inline h-3 w-3 animate-spin motion-reduce:animate-none"
										aria-hidden="true"
									/>Searching…
								{:else if searchFailed}
									Search did not work. Try again.
								{:else}
									Nothing saved by that name.
								{/if}
							</p>
						{/if}
					</div>
				</div>
			{/if}
		</header>

		{#if data.unavailable}
			<section class={panel}>
				<h2 class="text-lg font-semibold text-foreground">The explorer couldn't load</h2>
				<p class="mt-1 max-w-prose text-sm text-muted-foreground">
					Nothing is lost. Give it another go in a moment.
				</p>
				<button type="button" class="{action} mt-3" disabled={retrying} onclick={retry}>
					{#if retrying}
						<Loader2
							class="h-4 w-4 animate-spin motion-reduce:animate-none"
							aria-hidden="true"
						/>
					{/if}
					Try again
				</button>
			</section>
		{:else if data.missing}
			<section class={panel}>
				<h2 class="text-lg font-semibold text-foreground">That one isn't here</h2>
				<p class="mt-1 max-w-prose text-sm text-muted-foreground">
					It may have been removed, or it isn't yours to see. Search above for a person,
					organization or place to put in the middle.
				</p>
				<div class="mt-3 flex flex-wrap gap-2">
					<a href="/knowledge/explore" class={action}>Start from you</a>
					<a href="/knowledge" class={action}>Back to Knowledge</a>
				</div>
			</section>
		{:else if !explore}
			<section class={panel}>
				<h2 class="text-lg font-semibold text-foreground">Pick where to start</h2>
				<p class="mt-1 max-w-prose text-sm text-muted-foreground">
					The explorer opens on you, and you don't have your own entry yet. Search above
					for a person, organization or place and everything tied to it is drawn around
					it.
				</p>
				<a href="/knowledge" class="{action} mt-3">Back to Knowledge</a>
			</section>
		{:else}
			<ErrorBoundary
				area="knowledge explorer"
				resetKey="{explore.center.kind}:{explore.center.id}"
			>
				<KnowledgeExplorer {explore} />
			</ErrorBoundary>
		{/if}
	</div>
</div>
