<!-- apps/web/src/lib/components/knowledge/KnowledgeAccountsBoard.svelte -->
<!--
	The accounts board: one row per person, a column for each place you know them from (phone,
	LinkedIn, Instagram, Facebook). The same person often sits in two rows ("Porras (Lcpl)" from
	the phone, "@d.porras81" from Instagram); a "?" in a cell means another row probably fills it.
	Pick a row to answer: "Same" folds the two rows into one card (after a five-second Undo,
	since a merge can't be taken back), "Not them" never pairs them again, and "Not on LinkedIn"
	closes that cell for good so the column can reach zero. "Someone else" searches by name.
	Keyboard: ↑/↓ or j/k move, 1–3 "Same", n "Not them", s skip, ⌘Z undo. Free: no model.
-->
<script lang="ts">
	import {
		ArrowLeft,
		Ban,
		Check,
		Facebook,
		GitMerge,
		Instagram,
		Linkedin,
		Loader2,
		Phone,
		Search,
		Undo2,
		Upload,
		X
	} from '$lib/icons/lucide';
	import { toastService } from '$lib/stores/toast.store';
	import {
		ACCOUNT_PLATFORM_LABELS,
		ACCOUNT_PLATFORMS,
		accountKeepFirst,
		accountsConflict,
		searchPeopleByName
	} from '@buildos/shared-agent-ops/knowledge';
	import KnowledgeImportDialog from './KnowledgeImportDialog.svelte';
	import {
		knowledgeApi,
		type AccountBoard,
		type AccountBoardRow,
		type AccountPlatform,
		type AccountSuggestion
	} from './knowledge-client';

	interface Props {
		initial: AccountBoard | null;
		unavailable: boolean;
	}

	let { initial, unavailable }: Props = $props();

	const UNDO_MS = 5000;
	const PAGE = 200;
	const ICONS = { phone: Phone, linkedin: Linkedin, instagram: Instagram, facebook: Facebook };
	type Filter = 'review' | AccountPlatform | 'all';

	// svelte-ignore state_referenced_locally
	let rows = $state.raw<AccountBoardRow[]>(initial?.rows ?? []);
	// svelte-ignore state_referenced_locally
	let failed = $state(unavailable || !initial);
	// svelte-ignore state_referenced_locally
	let startReview = $state(initial?.counts.to_review ?? 0);
	let filter = $state<Filter>('review');
	let query = $state('');
	let limit = $state(PAGE);
	let focusedId = $state<string | null>(null);
	let busy = $state(false);
	let importOpen = $state(false);
	let refreshing = $state(false);
	let searchText = $state('');

	/** A "Same" waiting out its Undo window, or a "Not on" that can still be taken back. */
	type Undoable =
		| {
				kind: 'merge';
				keep: AccountBoardRow;
				merge: AccountBoardRow;
				before: AccountBoardRow[];
				timer: ReturnType<typeof setTimeout>;
		  }
		| {
				kind: 'absent';
				row: AccountBoardRow;
				platform: AccountPlatform;
				before: AccountBoardRow[];
				timer: ReturnType<typeof setTimeout>;
		  };
	let pending = $state<Undoable | null>(null);

	const byId = $derived(new Map(rows.map((r) => [r.id, r])));

	const pairsLeft = $derived.by(() => {
		const pairs = new Set<string>();
		for (const r of rows)
			for (const s of r.suggestions) pairs.add([r.id, s.id].sort().join('|'));
		return pairs.size;
	});
	const linked = $derived(
		Object.fromEntries(
			ACCOUNT_PLATFORMS.map((p) => [p, rows.filter((r) => r.has.includes(p)).length])
		) as Record<AccountPlatform, number>
	);
	const onlyOn = (r: AccountBoardRow, p: AccountPlatform) => r.has.length === 1 && r.has[0] === p;
	const filterCounts = $derived({
		review: rows.filter((r) => r.suggestions.length).length,
		phone: rows.filter((r) => onlyOn(r, 'phone')).length,
		linkedin: rows.filter((r) => onlyOn(r, 'linkedin')).length,
		instagram: rows.filter((r) => onlyOn(r, 'instagram')).length,
		facebook: rows.filter((r) => onlyOn(r, 'facebook')).length,
		all: rows.length
	});
	const best = (r: AccountBoardRow) => r.suggestions[0]?.score ?? 0;
	const visible = $derived.by(() => {
		let list =
			filter === 'review'
				? rows.filter((r) => r.suggestions.length)
				: filter === 'all'
					? rows
					: rows.filter((r) => onlyOn(r, filter as AccountPlatform));
		if (query.trim()) list = searchPeopleByName(query, list, 500);
		else if (filter === 'review')
			list = [...list].sort((a, b) => best(b) - best(a) || a.name.localeCompare(b.name));
		else list = [...list].sort((a, b) => a.name.localeCompare(b.name));
		return list;
	});
	const shown = $derived(visible.slice(0, limit));
	const focused = $derived(focusedId ? (byId.get(focusedId) ?? null) : null);

	const conflicts = (a: AccountBoardRow, b: AccountBoardRow) =>
		a.different_from?.includes(b.id) ||
		b.different_from?.includes(a.id) ||
		accountsConflict(a, b);

	const searchResults = $derived.by(() => {
		const me = focused;
		const text = searchText.trim();
		if (!me || !text) return [];
		const pool = rows.filter((r) => r.id !== me.id && r.has.length && !conflicts(me, r));
		return searchPeopleByName(text, pool, 6);
	});

	function cell(
		row: AccountBoardRow,
		p: AccountPlatform
	): 'linked' | 'absent' | 'suggest' | 'empty' {
		if (row.has.includes(p)) return 'linked';
		if (row.absent.includes(p)) return 'absent';
		if (row.suggestions.some((s) => s.adds.includes(p))) return 'suggest';
		return 'empty';
	}

	function setFilter(next: Filter) {
		filter = next;
		limit = PAGE;
		focusedId = null;
	}

	function focus(id: string | null) {
		focusedId = focusedId === id ? null : id;
		searchText = '';
	}

	/** Move to the row after `id` in the current list (used once a row has been answered). */
	function advanceFrom(id: string, list: AccountBoardRow[]) {
		const at = list.findIndex((r) => r.id === id);
		const next = visible.find((r, i) => i >= Math.max(0, at) && r.id !== id) ?? visible[0];
		focusedId = next?.id ?? null;
		searchText = '';
	}

	function move(step: number) {
		if (!visible.length) return;
		const at = focusedId ? visible.findIndex((r) => r.id === focusedId) : -1;
		const next = visible[Math.min(visible.length - 1, Math.max(0, at + step))];
		focusedId = next?.id ?? null;
		searchText = '';
		if (next)
			document.getElementById(`account-${next.id}`)?.scrollIntoView({ block: 'nearest' });
	}

	async function refresh() {
		refreshing = true;
		try {
			const board = await knowledgeApi.accountBoard();
			// A "Same" still waiting keeps its rows folded on screen until it saves.
			rows =
				pending?.kind === 'merge'
					? fold(board.rows, pending.keep.id, pending.merge.id)
					: board.rows;
			failed = false;
		} catch {
			// The board on screen stays usable; the next action tries again.
		} finally {
			refreshing = false;
		}
	}

	/** The board as it looks once `mergeId` folds into `keepId`. */
	function fold(list: AccountBoardRow[], keepId: string, mergeId: string): AccountBoardRow[] {
		const keep = list.find((r) => r.id === keepId);
		const gone = list.find((r) => r.id === mergeId);
		if (!keep || !gone) return list;
		const has = ACCOUNT_PLATFORMS.filter((p) => keep.has.includes(p) || gone.has.includes(p));
		const strong = (r: AccountBoardRow, p: AccountPlatform) =>
			r.has.includes(p) && !r.weak.includes(p);
		const merged: AccountBoardRow = {
			...keep,
			has,
			weak: has.filter((p) => !strong(keep, p) && !strong(gone, p)),
			values: Object.fromEntries(
				has.map((p) => [
					p,
					strong(keep, p) || !strong(gone, p)
						? (keep.values[p] ?? gone.values[p])
						: gone.values[p]
				])
			),
			handles: { ...gone.handles, ...keep.handles },
			different_from: [
				...new Set([...(keep.different_from ?? []), ...(gone.different_from ?? [])])
			],
			absent: [...new Set([...keep.absent, ...gone.absent])].filter((p) => !has.includes(p)),
			suggestions: []
		};
		const out: AccountBoardRow[] = [];
		for (const r of list) {
			if (r.id === mergeId) continue;
			if (r.id === keepId) {
				merged.suggestions = [...keep.suggestions, ...gone.suggestions].filter(
					(s, i, all) =>
						s.id !== keepId &&
						s.id !== mergeId &&
						all.findIndex((t) => t.id === s.id) === i &&
						!conflictsById(merged, s.id, list)
				);
				out.push(merged);
				continue;
			}
			const suggestions = r.suggestions.filter(
				(s) => s.id !== mergeId && !(s.id === keepId && conflicts(r, merged))
			);
			out.push(suggestions.length === r.suggestions.length ? r : { ...r, suggestions });
		}
		return out;
	}

	function conflictsById(row: AccountBoardRow, otherId: string, list: AccountBoardRow[]) {
		const other = list.find((r) => r.id === otherId);
		return !other || conflicts(row, other);
	}

	/** Save whatever is waiting now (another answer came in, or the page is closing). */
	async function commit() {
		const job = pending;
		if (!job) return;
		clearTimeout(job.timer);
		pending = null;
		if (job.kind === 'absent') return;
		try {
			await knowledgeApi.merge(job.keep.id, job.merge.id);
			void refresh();
		} catch (error) {
			toastService.error(
				error instanceof Error ? error.message : `Could not merge ${job.merge.name}`
			);
			rows = job.before;
		}
	}

	async function same(row: AccountBoardRow, otherId: string) {
		const other = byId.get(otherId);
		if (!other || busy || conflicts(row, other)) return;
		await commit();
		const before = rows;
		const listBefore = visible;
		const [keep, merge] = accountKeepFirst(row, other);
		rows = fold(rows, keep.id, merge.id);
		pending = {
			kind: 'merge',
			keep,
			merge,
			before,
			timer: setTimeout(() => void commit(), UNDO_MS)
		};
		advanceFrom(row.id, listBefore);
	}

	async function notThem(row: AccountBoardRow, ids: string[]) {
		if (busy || !ids.length) return;
		await commit();
		busy = true;
		const before = rows;
		const listBefore = visible;
		const drop = new Set(ids);
		rows = rows.map((r) => {
			const others = r.id === row.id ? drop : drop.has(r.id) ? new Set([row.id]) : null;
			if (!others) return r;
			return {
				...r,
				different_from: [...new Set([...(r.different_from ?? []), ...others])],
				suggestions: r.suggestions.filter((s) => !others.has(s.id))
			};
		});
		if (!byId.get(row.id)?.suggestions.length && filter === 'review')
			advanceFrom(row.id, listBefore);
		try {
			const results = await Promise.allSettled(
				ids.map((id) => knowledgeApi.markDifferent([row.id, id]))
			);
			const failed = results.find((answer) => answer.status === 'rejected');
			if (failed) throw failed.reason;
		} catch (error) {
			rows = before;
			toastService.error(error instanceof Error ? error.message : 'Could not save that');
			await refresh();
		} finally {
			busy = false;
		}
	}

	async function notOn(row: AccountBoardRow, platform: AccountPlatform) {
		if (busy) return;
		await commit();
		busy = true;
		const before = rows;
		const listBefore = visible;
		const marked = { ...row, absent: [...row.absent, platform] };
		rows = rows.map((r) => {
			if (r.id === row.id)
				return {
					...marked,
					suggestions: r.suggestions.filter(
						(s) => !byId.get(s.id)?.has.includes(platform)
					)
				};
			if (r.has.includes(platform) && r.suggestions.some((s) => s.id === row.id))
				return { ...r, suggestions: r.suggestions.filter((s) => s.id !== row.id) };
			return r;
		});
		try {
			await knowledgeApi.setAccountAbsent(row.id, platform, true);
			pending = {
				kind: 'absent',
				row,
				platform,
				before,
				timer: setTimeout(() => {
					if (pending?.kind === 'absent' && pending.row.id === row.id) pending = null;
				}, UNDO_MS)
			};
			if (!byId.get(row.id)?.suggestions.length && filter === 'review')
				advanceFrom(row.id, listBefore);
		} catch (error) {
			rows = before;
			toastService.error(error instanceof Error ? error.message : 'Could not save that');
		} finally {
			busy = false;
		}
	}

	async function undo() {
		const job = pending;
		if (!job) return;
		clearTimeout(job.timer);
		pending = null;
		rows = job.before;
		if (job.kind === 'merge') {
			focusedId = job.keep.id;
			return;
		}
		focusedId = job.row.id;
		try {
			await knowledgeApi.setAccountAbsent(job.row.id, job.platform, false);
		} catch (error) {
			toastService.error(error instanceof Error ? error.message : 'Could not undo that');
			void refresh();
		}
	}

	// Leaving the page: a waiting merge still saves.
	$effect(() => () => {
		if (pending?.kind === 'merge') void commit();
	});

	function onKeydown(event: KeyboardEvent) {
		if (event.defaultPrevented || importOpen) return;
		if ((event.metaKey || event.ctrlKey) && event.key === 'z' && pending) {
			event.preventDefault();
			void undo();
			return;
		}
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		const target = event.target as HTMLElement | null;
		if (target?.closest('input, textarea, select')) {
			if (event.key === 'Escape') (target as HTMLInputElement).blur();
			return;
		}
		const row = focused;
		if (event.key === 'ArrowDown' || event.key === 'j') {
			event.preventDefault();
			move(1);
		} else if (event.key === 'ArrowUp' || event.key === 'k') {
			event.preventDefault();
			move(-1);
		} else if (event.key === 'Escape') focusedId = null;
		else if (row && event.key === 's') {
			event.preventDefault();
			move(1);
		} else if (row && event.key === 'n' && row.suggestions.length) {
			event.preventDefault();
			void notThem(
				row,
				row.suggestions.map((s) => s.id)
			);
		} else if (row && /^[1-3]$/.test(event.key)) {
			const pick = row.suggestions[Number(event.key) - 1];
			if (pick) {
				event.preventDefault();
				void same(row, pick.id);
			}
		}
	}

	function suggestionLine(s: AccountSuggestion) {
		const other = byId.get(s.id);
		return {
			other,
			adds: s.adds.map((p) => ACCOUNT_PLATFORM_LABELS[p]).join(' + ')
		};
	}

	const reviewed = $derived(
		startReview
			? Math.min(100, Math.round(((startReview - pairsLeft) / startReview) * 100))
			: 100
	);
	const n = (v: number) => v.toLocaleString();
	const chip =
		'inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring';
	const action =
		'inline-flex min-h-8 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-sm text-foreground hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';
	const primary =
		'inline-flex min-h-8 items-center gap-1.5 rounded-md bg-accent px-2.5 text-sm font-medium text-accent-foreground hover:bg-accent/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';
</script>

<svelte:window onkeydown={onKeydown} />

{#snippet platformIcon(p: AccountPlatform, cls = 'h-3.5 w-3.5')}
	{@const Icon = ICONS[p]}
	<Icon class={cls} aria-hidden="true" />
{/snippet}

<div class="mx-auto max-w-6xl space-y-4 px-4 py-4 lg:px-6 lg:py-6">
	<header class="flex flex-wrap items-center gap-3">
		<a
			href="/knowledge"
			class="inline-flex items-center gap-1 rounded-md px-1 text-sm text-muted-foreground hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
		>
			<ArrowLeft class="h-4 w-4" aria-hidden="true" /> Knowledge
		</a>
		<h1 class="text-xl font-semibold text-foreground">Accounts</h1>
		{#if refreshing}<Loader2
				class="h-4 w-4 animate-spin text-muted-foreground"
				aria-label="Updating"
			/>{/if}
		<button type="button" class="{action} ml-auto" onclick={() => (importOpen = true)}>
			<Upload class="h-4 w-4" aria-hidden="true" /> Import
		</button>
	</header>

	{#if failed}
		<div class="rounded-lg border border-border bg-card px-4 py-6 text-center">
			<p class="text-sm text-foreground">Your accounts couldn't load.</p>
			<button type="button" class="{action} mt-3" onclick={() => void refresh()}
				>Try again</button
			>
		</div>
	{:else}
		<section class="rounded-lg border border-border bg-card px-4 py-3" aria-label="Progress">
			<div class="flex flex-wrap items-baseline gap-x-4 gap-y-1">
				<p class="text-base font-semibold text-foreground">
					{pairsLeft ? `${n(pairsLeft)} to look at` : 'Nothing left to look at'}
					<span class="text-sm font-normal text-muted-foreground"
						>· {n(rows.length)} people</span
					>
				</p>
				<ul class="flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted-foreground">
					{#each ACCOUNT_PLATFORMS as p (p)}
						<li class="inline-flex items-center gap-1">
							{@render platformIcon(p)}
							{ACCOUNT_PLATFORM_LABELS[p]}
							{n(linked[p])}
						</li>
					{/each}
				</ul>
			</div>
			<div
				class="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"
				role="progressbar"
				aria-label="Looked at this visit"
				aria-valuenow={reviewed}
				aria-valuemin={0}
				aria-valuemax={100}
			>
				<div
					class="h-full rounded-full bg-accent transition-all"
					style="width: {reviewed}%"
				></div>
			</div>
		</section>

		{#if linked.instagram === 0}
			<div
				class="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-border bg-card px-4 py-3"
			>
				<Instagram class="h-5 w-5 text-muted-foreground" aria-hidden="true" />
				<p class="min-w-0 flex-1 text-sm text-foreground">
					Bring in Instagram
					<span class="text-muted-foreground"
						>· the people you follow back and DM, matched to who's already here</span
					>
				</p>
				<button type="button" class={primary} onclick={() => (importOpen = true)}
					>Import</button
				>
			</div>
		{/if}

		<div class="flex flex-wrap items-center gap-2">
			{#each [['review', 'Needs a look'], ['phone', 'Phone only'], ['linkedin', 'LinkedIn only'], ['instagram', 'Instagram only'], ['all', 'Everyone']] as [key, label] (key)}
				<button
					type="button"
					class="{chip} {filter === key
						? 'border-accent bg-accent/10 text-foreground'
						: 'border-border bg-card text-muted-foreground hover:text-foreground'}"
					aria-pressed={filter === key}
					onclick={() => setFilter(key as Filter)}
				>
					{label}
					<span class="text-xs tabular-nums"
						>{n(filterCounts[key as keyof typeof filterCounts])}</span
					>
				</button>
			{/each}
			<label class="relative ml-auto w-full sm:w-56">
				<span class="sr-only">Search people</span>
				<Search
					class="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
					aria-hidden="true"
				/>
				<input
					type="search"
					placeholder="Search…"
					bind:value={query}
					oninput={() => (limit = PAGE)}
					class="min-h-8 w-full rounded-md border border-border bg-card pl-8 pr-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
				/>
			</label>
		</div>

		<div class="rounded-lg border border-border bg-card">
			<div
				class="grid grid-cols-[minmax(0,1fr)_repeat(4,2rem)] items-center gap-2 border-b border-border px-3 py-2 text-xs font-medium text-muted-foreground sm:grid-cols-[minmax(0,1.4fr)_repeat(4,minmax(0,1fr))]"
			>
				<span>Person</span>
				{#each ACCOUNT_PLATFORMS as p (p)}
					<span class="flex items-center gap-1" title={ACCOUNT_PLATFORM_LABELS[p]}>
						{@render platformIcon(p)}<span class="hidden sm:inline"
							>{ACCOUNT_PLATFORM_LABELS[p]}</span
						>
					</span>
				{/each}
			</div>

			{#if !shown.length}
				<p class="px-4 py-8 text-center text-sm text-muted-foreground">
					{query.trim()
						? 'No one by that name here.'
						: filter === 'review'
							? 'Every suggestion is answered. Use Everyone and search to link the rest by hand.'
							: 'No one here.'}
				</p>
			{/if}

			<ul class="divide-y divide-border">
				{#each shown as row (row.id)}
					{@const open = focusedId === row.id}
					<li id="account-{row.id}" class={open ? 'bg-muted/40' : ''}>
						<button
							type="button"
							class="grid w-full grid-cols-[minmax(0,1fr)_repeat(4,2rem)] items-center gap-2 px-3 py-2 text-left hover:bg-muted/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:grid-cols-[minmax(0,1.4fr)_repeat(4,minmax(0,1fr))]"
							aria-expanded={open}
							onclick={() => focus(row.id)}
						>
							<span class="min-w-0">
								<span class="block truncate text-sm font-medium text-foreground"
									>{row.name}</span
								>
								{#if row.summary}<span
										class="block truncate text-xs text-muted-foreground"
										>{row.summary}</span
									>{/if}
							</span>
							{#each ACCOUNT_PLATFORMS as p (p)}
								{@const look = cell(row, p)}
								<span
									class="flex min-w-0 items-center gap-1 text-xs"
									title="{ACCOUNT_PLATFORM_LABELS[p]}: {look === 'linked'
										? row.values[p]
										: look === 'absent'
											? 'not on it'
											: look === 'suggest'
												? 'maybe another row'
												: 'none'}"
								>
									{#if look === 'linked'}
										<Check
											class="h-3.5 w-3.5 shrink-0 text-accent"
											aria-hidden="true"
										/>
										<span class="hidden truncate text-foreground sm:inline"
											>{row.values[p]}</span
										>
									{:else if look === 'absent'}
										<Ban
											class="h-3.5 w-3.5 shrink-0 text-muted-foreground"
											aria-hidden="true"
										/>
										<span class="hidden text-muted-foreground sm:inline"
											>not on</span
										>
									{:else if look === 'suggest'}
										<span
											class="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-accent/15 px-1.5 font-semibold text-accent"
											>?</span
										>
									{:else}
										<span class="text-muted-foreground">–</span>
									{/if}
								</span>
							{/each}
						</button>

						{#if open}
							<div class="space-y-3 border-t border-border px-3 pb-3 pt-2">
								{#if row.suggestions.length}
									<ul class="space-y-1.5">
										{#each row.suggestions as s, i (s.id)}
											{@const line = suggestionLine(s)}
											{#if line.other}
												<li
													class="flex flex-wrap items-center gap-2 rounded-md border border-border bg-card px-2.5 py-2"
												>
													<span class="min-w-0 flex-1">
														<span
															class="block truncate text-sm text-foreground"
														>
															<span class="font-medium"
																>{line.other.name}</span
															>
															<span class="text-muted-foreground"
																>· adds {line.adds}</span
															>
														</span>
														<span
															class="block truncate text-xs text-muted-foreground"
															>{s.reason}{line.other.summary
																? ` · ${line.other.summary}`
																: ''}</span
														>
													</span>
													<button
														type="button"
														class={primary}
														disabled={busy}
														onclick={() => void same(row, s.id)}
													>
														<GitMerge
															class="h-3.5 w-3.5"
															aria-hidden="true"
														/> Same
														<kbd
															class="hidden text-[10px] opacity-70 sm:inline"
															>{i + 1}</kbd
														>
													</button>
													<button
														type="button"
														class={action}
														disabled={busy}
														onclick={() => void notThem(row, [s.id])}
													>
														<X class="h-3.5 w-3.5" aria-hidden="true" />
														Not them
													</button>
												</li>
											{/if}
										{/each}
									</ul>
								{/if}

								<div class="flex flex-wrap items-center gap-2">
									{#each ACCOUNT_PLATFORMS.filter((p) => !row.has.includes(p) && !row.absent.includes(p)) as p (p)}
										<button
											type="button"
											class={action}
											disabled={busy}
											onclick={() => void notOn(row, p)}
										>
											<Ban class="h-3.5 w-3.5" aria-hidden="true" /> Not on {ACCOUNT_PLATFORM_LABELS[
												p
											]}
										</button>
									{/each}
									<a
										href="/knowledge?e={row.id}"
										class="ml-auto text-sm text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
										>Open card</a
									>
								</div>

								<div>
									<label class="relative block">
										<span class="sr-only">Someone else</span>
										<Search
											class="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
											aria-hidden="true"
										/>
										<input
											type="search"
											placeholder="Someone else? Search by name…"
											bind:value={searchText}
											class="min-h-8 w-full rounded-md border border-border bg-card pl-8 pr-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
										/>
									</label>
									{#if searchText.trim()}
										<ul class="mt-1.5 space-y-1">
											{#each searchResults as other (other.id)}
												<li
													class="flex items-center gap-2 rounded-md px-2.5 py-1.5 hover:bg-muted/60"
												>
													<span
														class="min-w-0 flex-1 truncate text-sm text-foreground"
													>
														{other.name}
														<span
															class="inline-flex items-center gap-1 text-muted-foreground"
														>
															{#each other.has as p (p)}{@render platformIcon(
																	p,
																	'h-3 w-3'
																)}{/each}
														</span>
													</span>
													<button
														type="button"
														class={action}
														disabled={busy}
														onclick={() => void same(row, other.id)}
													>
														<GitMerge
															class="h-3.5 w-3.5"
															aria-hidden="true"
														/> Same
													</button>
												</li>
											{:else}
												<li
													class="px-2.5 py-1.5 text-sm text-muted-foreground"
												>
													No one by that name who could be them.
												</li>
											{/each}
										</ul>
									{/if}
								</div>
							</div>
						{/if}
					</li>
				{/each}
			</ul>
			{#if visible.length > shown.length}
				<div class="border-t border-border px-3 py-2 text-center">
					<button type="button" class={action} onclick={() => (limit += PAGE)}>
						Show more ({n(visible.length - shown.length)})
					</button>
				</div>
			{/if}
		</div>
		<p class="hidden text-xs text-muted-foreground sm:block">
			↑ ↓ to move · 1–3 same person · n not them · s skip · ⌘Z undo
		</p>
	{/if}
</div>

{#if pending}
	<div
		class="fixed inset-x-0 bottom-4 z-40 flex justify-center px-4"
		role="status"
		aria-live="polite"
	>
		<div
			class="flex max-w-lg items-center gap-3 rounded-lg border border-border bg-card px-4 py-2 shadow-lg"
		>
			<span class="min-w-0 truncate text-sm text-foreground">
				{#if pending.kind === 'merge'}
					{pending.merge.name} → {pending.keep.name}
				{:else}
					{pending.row.name}: not on {ACCOUNT_PLATFORM_LABELS[pending.platform]}
				{/if}
			</span>
			<button type="button" class={action} onclick={() => void undo()}>
				<Undo2 class="h-3.5 w-3.5" aria-hidden="true" /> Undo
			</button>
		</div>
	</div>
{/if}

<KnowledgeImportDialog
	isOpen={importOpen}
	onClose={() => (importOpen = false)}
	onImported={() => {
		void refresh().then(() => (startReview = pairsLeft));
	}}
	onUndone={() => void refresh()}
/>
