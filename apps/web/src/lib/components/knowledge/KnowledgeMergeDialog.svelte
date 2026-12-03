<!-- apps/web/src/lib/components/knowledge/KnowledgeMergeDialog.svelte -->
<!--
	Merge entries by hand (tasker 167 follow-up). Opened three ways: "Merge N" on ticked rows,
	"Merge…" on an entry's card (pick the other one by searching), and "Review" on a same-name
	group in the duplicates review. Shows what each entry carries (tasks and docs it's on,
	highlighted names, details), suggests which to keep, and lets you untick any that aren't the
	same. "Details" opens an entry up: every detail and where it came from. Above the list it
	says what the entries share and where they differ. The button says exactly what happens.
	An entry that can't be merged says why
	under it, before and after you try. Mount it only while open (the parent wraps it in {#if}).
	"Not the same, but connected?" (tasker 174): two organizations (or two places) that look alike
	are often one inside the other. "File under" keeps both, files the others under the kept one,
	and stops the app asking about them again. It never merges, and its toast has Undo.
	"Name" (tasker 174): when the entries carry different names you pick which one the combined
	entry gets. It starts on the fuller name; the others stay as "also known as".
-->
<script lang="ts">
	import Modal from '$lib/components/ui/Modal.svelte';
	import KnowledgeReviewDetails from './KnowledgeReviewDetails.svelte';
	import KnowledgeReviewWhy from './KnowledgeReviewWhy.svelte';
	import {
		AlertTriangle,
		ChevronDown,
		ChevronRight,
		FolderTree,
		GitMerge,
		Loader2,
		Plus,
		Search
	} from '$lib/icons/lucide';
	import { toastService } from '$lib/stores/toast.store';
	import {
		KIND_ICON,
		KIND_LABEL,
		MERGE_MAX,
		knowledgeAddedLine,
		knowledgeApi,
		type KnowledgeEntitySummary,
		type KnowledgeKind,
		type KnowledgeMergeEntry,
		type KnowledgeReviewEvidence
	} from './knowledge-client';

	interface Props {
		/** The entries to start with (one from a card, several from the list). */
		ids: string[];
		/** The entry to start out keeping (else the one with the most attached). */
		initialKeep?: string | null;
		onClose: () => void;
		/**
		 * Called after a merge. With `failed` non-empty the dialog stays open to show why, so the
		 * parent should leave it mounted.
		 */
		onMerged: (result: {
			kept: string;
			merged: string[];
			failed: Array<{ id: string; error: string }>;
		}) => void;
		/** Opened from the duplicates review: answer "these are different" and close. */
		onDifferent?: () => Promise<void> | void;
	}

	let { ids, initialKeep = null, onClose, onMerged, onDifferent }: Props = $props();

	const uid = $props.id();

	let entries = $state<KnowledgeMergeEntry[]>([]);
	let keepId = $state<string | null>(null);
	/** Unticked: shown, but left out of this merge. */
	let left = $state<Set<string>>(new Set());
	let loading = $state(true);
	let merging = $state(false);
	let error = $state<string | null>(null);
	/** What the entries share and where they differ. */
	let evidence = $state.raw<KnowledgeReviewEvidence | null>(null);
	let differentPairs = $state.raw<Array<{ a: string; b: string }>>([]);
	/** Why an entry wasn't merged on the last try, by id. */
	let failures = $state.raw<Record<string, string>>({});
	/** Entries opened up ("Details"). */
	let opened = $state.raw<Set<string>>(new Set());
	let answering = $state(false);
	/** "File under" is running. */
	let filing = $state(false);

	let query = $state('');
	let results = $state<KnowledgeEntitySummary[]>([]);
	let searching = $state(false);
	// svelte-ignore state_referenced_locally
	let adding = $state(ids.length < 2);
	let searchEl = $state<HTMLInputElement | null>(null);

	// The modal focuses its close button on open; the search box is what you want to type in.
	$effect(() => {
		if (!searchEl || loading) return;
		const el = searchEl;
		const timer = setTimeout(() => el.focus(), 50);
		return () => clearTimeout(timer);
	});

	const keep = $derived(entries.find((e) => e.id === keepId) ?? null);
	/** Entries that would be folded into the kept one. */
	const folding = $derived(
		entries.filter(
			(e) => e.id !== keepId && !left.has(e.id) && e.mergeable && e.kind === keep?.kind
		)
	);
	const selectedIds = $derived(new Set([keepId, ...folding.map((entry) => entry.id)]));
	/** The name chip the user pressed. Null until they press one: then the default follows the keep. */
	let pickedName = $state<string | null>(null);
	/**
	 * Every different name among the entries being combined, the kept one's first. None when the
	 * kept entry is a shared one: its name is not yours to change.
	 */
	const nameOptions = $derived(
		keep?.scope === 'private'
			? [...new Set([keep.name, ...folding.map((entry) => entry.name)])]
			: []
	);
	/** The kept entry's name, unless another is clearly fuller: more words, or as many and longer. */
	const defaultName = $derived.by(() => {
		const words = (name: string) => name.trim().split(/\s+/).filter(Boolean).length;
		let best = nameOptions[0] ?? '';
		for (const name of nameOptions.slice(1)) {
			if (
				words(name) > words(best) ||
				(words(name) === words(best) && name.length > best.length)
			)
				best = name;
		}
		return best;
	});
	const chosenName = $derived(
		pickedName !== null && nameOptions.includes(pickedName) ? pickedName : defaultName
	);
	const selectionConflicts = $derived(
		differentPairs.some(({ a, b }) => selectedIds.has(a) && selectedIds.has(b))
	);
	const canAnswerDifferent = $derived(
		onDifferent &&
			ids.length >= 2 &&
			entries.length === ids.length &&
			entries.every((entry) => ids.includes(entry.id) && !left.has(entry.id))
	);
	/**
	 * "Not the same, but connected?": the entries that would fold in can be filed under the kept
	 * one instead. Organizations under an organization, places under a place (`folding` already
	 * holds only entries of the kept one's kind).
	 */
	const canFile = $derived(
		Boolean(keep && folding.length && (keep.kind === 'org' || keep.kind === 'place'))
	);
	const title = $derived(
		entries.length < 2 && keep ? `Merge ${keep.name} with…` : 'Merge entries'
	);

	function plural(n: number, one: string, many = `${one}s`) {
		return `${n} ${n === 1 ? one : many}`;
	}

	function carries(e: KnowledgeMergeEntry) {
		const parts = [
			e.links ? plural(e.links, 'task or doc', 'tasks & docs') : null,
			e.mentions ? plural(e.mentions, 'highlight') : null,
			e.facts ? plural(e.facts, 'detail') : null,
			e.source_count !== undefined ? plural(e.source_count, 'cited source') : null
		].filter(Boolean);
		return parts.length ? parts.join(' · ') : 'Nothing attached yet';
	}

	/** "a person", "an organization". */
	function aKind(kind: KnowledgeKind) {
		const word = KIND_LABEL[kind].one.toLowerCase();
		return `${/^[aeiou]/.test(word) ? 'an' : 'a'} ${word}`;
	}

	/** Why an entry can't be folded into the kept one, if it can't. */
	function blocked(e: KnowledgeMergeEntry): string | null {
		if (e.id === keepId) return null;
		if (e.is_self) return "Can't be merged away: this is you. Pick it as the one to keep.";
		if (!e.mergeable)
			return "Can't be merged away: it's a shared entry. Pick it as the one to keep.";
		if (keep && e.kind !== keep.kind)
			return `Can't merge: this is ${aKind(e.kind)} and ${keep.name} is ${aKind(keep.kind)}. Change the type on one of them first.`;
		return null;
	}

	function markedDifferentFrom(id: string) {
		const partners = new Set(
			differentPairs.flatMap(({ a, b }) => (a === id ? [b] : b === id ? [a] : []))
		);
		return entries.filter((entry) => partners.has(entry.id));
	}

	/** Why the Merge button is off, when it is. */
	const idleReason = $derived.by(() => {
		if (!keep || entries.length < 2 || folding.length) return null;
		const others = entries.filter((e) => e.id !== keepId);
		return others.every(
			(e) => blocked(e) || markedDifferentFrom(e.id).some((p) => p.id === keepId)
		)
			? `These entries must stay separate from ${keep.name}.`
			: `Tick "Same" on the entries that are the same as ${keep.name}.`;
	});

	function toggleDetails(id: string) {
		const next = new Set(opened);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		opened = next;
	}

	let loadSeq = 0;
	async function load(next: string[]) {
		const seq = ++loadSeq;
		loading = true;
		error = null;
		try {
			const preview = await knowledgeApi.mergePreview(next);
			if (seq !== loadSeq) return;
			const previous = new Set(entries.map((entry) => entry.id));
			entries = preview.entries;
			evidence = preview.evidence ?? null;
			differentPairs = preview.different_pairs ?? [];
			// Keep the user's pick across reloads; otherwise where the review said, then the suggestion.
			if (!keepId || !entries.some((e) => e.id === keepId))
				keepId =
					(initialKeep && entries.some((e) => e.id === initialKeep)
						? initialKeep
						: preview.suggested_keep) ??
					entries[0]?.id ??
					null;
			// Prefer a previously included entry over a newly added one. When both are new,
			// let the owner choose either side of the disagreement.
			const excluded = new Set(left);
			if (keepId) excluded.delete(keepId);
			for (const { a, b } of differentPairs) {
				if (a === keepId) excluded.add(b);
				else if (b === keepId) excluded.add(a);
				else if (!left.has(a) && !left.has(b)) {
					if (!previous.has(a) || previous.has(b)) excluded.add(a);
					if (!previous.has(b) || previous.has(a)) excluded.add(b);
				}
			}
			left = excluded;
			if (!entries.length) error = 'Those entries are gone (already merged or deleted).';
			else if (next.length > 1 && entries.length === 1)
				error = `Only ${entries[0]!.name} is left: the other was already merged or deleted.`;
		} catch (err) {
			if (seq !== loadSeq) return;
			error = err instanceof Error ? err.message : 'Could not load those entries';
		} finally {
			if (seq === loadSeq) loading = false;
		}
	}

	$effect(() => {
		void load(ids);
	});

	let searchSeq = 0;
	let searchTimer: ReturnType<typeof setTimeout> | undefined;
	function onSearchInput() {
		clearTimeout(searchTimer);
		const q = query.trim();
		if (!q) {
			results = [];
			return;
		}
		searchTimer = setTimeout(async () => {
			const seq = ++searchSeq;
			searching = true;
			try {
				const found = await knowledgeApi.list({
					q,
					kind: keep?.kind ?? null,
					view: 'all',
					limit: 8
				});
				if (seq !== searchSeq) return;
				results = found.entities.filter((r) => !entries.some((e) => e.id === r.id));
			} catch {
				if (seq === searchSeq) results = [];
			} finally {
				if (seq === searchSeq) searching = false;
			}
		}, 200);
	}

	$effect(() => () => clearTimeout(searchTimer));

	async function add(id: string) {
		query = '';
		results = [];
		adding = false;
		await load([...entries.map((e) => e.id), id]);
	}

	function toggle(id: string) {
		const next = new Set(left);
		if (next.has(id)) {
			if (markedDifferentFrom(id).some((partner) => selectedIds.has(partner.id))) return;
			next.delete(id);
		} else next.add(id);
		left = next;
	}

	function chooseKeep(id: string) {
		keepId = id;
		const next = new Set(left);
		next.delete(id);
		for (const partner of markedDifferentFrom(id)) next.add(partner.id);
		left = next;
	}

	async function merge(event: SubmitEvent) {
		event.preventDefault();
		if (!keep || !folding.length || selectionConflicts || merging || filing || loading) return;
		merging = true;
		error = null;
		failures = {};
		const wanted = folding.length;
		try {
			// The name goes along only when it is not the kept entry's own.
			const mergeIds = folding.map((e) => e.id);
			const result =
				chosenName && chosenName !== keep.name
					? await knowledgeApi.mergeMany(keep.id, mergeIds, chosenName)
					: await knowledgeApi.mergeMany(keep.id, mergeIds);
			onMerged(result);
			if (result.failed.length) {
				// Still open: show what is left, with the reason under each one that didn't merge.
				const gone = new Set(result.merged);
				await load(entries.filter((e) => !gone.has(e.id)).map((e) => e.id));
				failures = Object.fromEntries(result.failed.map((f) => [f.id, f.error]));
				error = `Merged ${result.merged.length} of ${wanted}. The rest are still here, with the reason under each.`;
			}
		} catch (err) {
			// Nothing merged: the message says why.
			error = `Not merged. ${err instanceof Error ? err.message : 'Something went wrong; nothing was changed.'}`;
		} finally {
			merging = false;
		}
	}

	/** Keep them apart and file the others under the kept one. Never merges. */
	async function fileUnder() {
		if (!keep || !canFile || filing || merging || loading) return;
		// Held here: a parent may unmount this dialog from inside `onDifferent`.
		const close = onClose;
		const parent = { id: keep.id, name: keep.name };
		const children = folding.map((entry) => ({ id: entry.id, name: entry.name }));
		// The review's own "different" answer covers every entry it opened with: use it only when
		// that is exactly what is being filed. Otherwise answer for these entries alone.
		const answerReview =
			canAnswerDifferent && children.length === entries.length - 1 ? onDifferent : undefined;
		const quote = (names: string[]) => `"${names.join('", "')}"`;
		/** Links made here, for Undo. */
		const created: string[] = [];
		const filed: string[] = [];
		let added = 0;
		filing = true;
		error = null;
		try {
			for (const child of children) {
				const result = await knowledgeApi.addFacts(child.id, [
					{ predicate: 'part_of', object_id: parent.id }
				]);
				added += result.facts.added;
				for (const link of result.links ?? []) created.push(link.fact_id);
				filed.push(child.name);
			}
		} catch (err) {
			// The server's reason reads as is ("that would make a loop"). Stay open.
			const reason = err instanceof Error ? err.message : 'Could not file that.';
			error = filed.length
				? `${reason} ${quote(filed)} ${filed.length === 1 ? 'was' : 'were'} filed before this stopped.`
				: reason;
			filing = false;
			return;
		}
		// What others are filed under is worth keeping on your list (fails harmlessly for a
		// shared entry), and the app should not ask whether these are the same again.
		await knowledgeApi.update(parent.id, { circle: 'inner' }).catch(() => {});
		try {
			if (answerReview) await answerReview();
			else
				await knowledgeApi.markDifferent([parent.id, ...children.map((child) => child.id)]);
		} catch {
			// The links are saved; at worst the question comes up once more.
		}
		const names = quote(children.map((child) => child.name));
		if (added > 0) {
			toastService.success(`Filed ${names} under "${parent.name}"`, {
				duration: 8000,
				...(created.length
					? {
							action: {
								label: 'Undo',
								onClick: () =>
									void Promise.all(
										created.map((id) => knowledgeApi.deleteFact(id))
									).catch((err) =>
										toastService.error(
											err instanceof Error ? err.message : 'Could not undo'
										)
									)
							}
						}
					: {})
			});
		} else {
			toastService.info(
				`${names} ${children.length === 1 ? 'is' : 'are'} already filed under "${parent.name}"`
			);
		}
		filing = false;
		close();
	}

	async function different() {
		if (!onDifferent || answering) return;
		answering = true;
		error = null;
		try {
			await onDifferent();
			onClose();
		} catch (err) {
			error = err instanceof Error ? err.message : 'Could not save that';
		} finally {
			answering = false;
		}
	}
</script>

<Modal isOpen={true} {onClose} {title} size="lg">
	<form class="flex flex-col gap-4 p-4 sm:p-5" onsubmit={merge}>
		{#if loading && !entries.length}
			<p class="flex items-center gap-2 text-sm text-muted-foreground">
				<Loader2 class="h-4 w-4 animate-spin" aria-hidden="true" /> Loading…
			</p>
		{:else}
			{#if entries.length >= 2}
				<p class="text-sm text-muted-foreground">
					Pick the one to keep. The others fold into it. Untick "Same" on any that should
					stay separate.
				</p>
				<KnowledgeReviewWhy {evidence} />
			{/if}
			<ul class="flex flex-col gap-2" aria-label="Entries to merge">
				{#each entries as entry (entry.id)}
					{@const Icon = KIND_ICON[entry.kind]}
					{@const isKeep = entry.id === keepId}
					{@const why = blocked(entry)}
					{@const differentFrom = markedDifferentFrom(entry.id)}
					{@const conflictsWithSelection = differentFrom.some((other) =>
						selectedIds.has(other.id)
					)}
					{@const out = !isKeep && (left.has(entry.id) || Boolean(why))}
					<li
						class="flex items-start gap-3 rounded-md border p-3 {isKeep
							? 'border-accent bg-accent/5'
							: 'border-border'} {out ? 'opacity-60' : ''}"
					>
						<input
							type="radio"
							name="keep"
							class="mt-1 h-4 w-4 shrink-0 border-border text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							checked={isKeep}
							aria-label="Keep {entry.name}"
							disabled={merging || loading}
							onchange={() => chooseKeep(entry.id)}
						/>
						<div class="min-w-0 flex-1">
							<p
								class="flex items-center gap-1.5 text-sm font-medium text-foreground"
							>
								<Icon
									class="h-4 w-4 shrink-0 text-muted-foreground"
									aria-hidden="true"
								/>
								<span class="truncate">{entry.name}</span>
								{#if isKeep}<span
										class="rounded-full bg-accent/15 px-2 py-0.5 text-xs font-medium text-accent"
										>Keep</span
									>{/if}
							</p>
							{#if entry.summary}
								<p class="mt-0.5 line-clamp-2 text-sm text-muted-foreground">
									{entry.summary}
								</p>
							{/if}
							{#if entry.details?.length}
								<p class="mt-1 text-xs text-foreground">
									{entry.details.join(' · ')}
								</p>
							{/if}
							<p class="mt-1 text-xs text-muted-foreground">
								{carries(entry)} · {knowledgeAddedLine(
									entry.created_at,
									entry.created_via
								)}
							</p>
							{#if why}
								<p class="mt-1 text-xs text-warning">{why}</p>
							{/if}
							{#if differentFrom.length}
								<p class="mt-1 text-xs text-warning">
									You marked this entry as different from
									{differentFrom
										.map((other) =>
											other.summary
												? `${other.name} (${other.summary})`
												: other.name
										)
										.join(', ')}.
								</p>
							{/if}
							{#if failures[entry.id]}
								<p class="mt-1 text-xs text-destructive" role="alert">
									<span class="font-medium">Not merged.</span>
									{failures[entry.id]}
								</p>
							{/if}
							<button
								type="button"
								class="-ml-1 mt-1 inline-flex min-h-7 items-center gap-1 rounded-md px-1 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
								aria-expanded={opened.has(entry.id)}
								onclick={() => toggleDetails(entry.id)}
							>
								{#if opened.has(entry.id)}
									<ChevronDown class="h-3.5 w-3.5" aria-hidden="true" />
								{:else}
									<ChevronRight class="h-3.5 w-3.5" aria-hidden="true" />
								{/if}
								Details<span class="sr-only"> for {entry.name}</span>
							</button>
							{#if opened.has(entry.id)}
								<KnowledgeReviewDetails id={entry.id} />
							{/if}
						</div>
						{#if !isKeep && !why}
							<label
								class="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
							>
								<input
									type="checkbox"
									class="h-4 w-4 rounded border-border text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
									checked={!left.has(entry.id)}
									aria-label="Include {entry.name} in the merge"
									disabled={merging || loading || conflictsWithSelection}
									onchange={() => toggle(entry.id)}
								/>
								Same
							</label>
						{/if}
					</li>
				{/each}
			</ul>

			{#if adding || entries.length < 2}
				<div class="flex flex-col gap-2">
					<label class="relative block">
						<span class="sr-only">Find the other entry</span>
						<Search
							class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
							aria-hidden="true"
						/>
						<input
							type="search"
							class="h-10 w-full rounded-md border border-border bg-background pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
							placeholder={keep
								? `Find the other ${KIND_LABEL[keep.kind].one.toLowerCase()}…`
								: 'Find the other entry…'}
							bind:this={searchEl}
							bind:value={query}
							oninput={onSearchInput}
						/>
					</label>
					{#if searching}
						<p class="text-xs text-muted-foreground">Searching…</p>
					{:else if query.trim() && !results.length}
						<p class="text-xs text-muted-foreground">No other matches.</p>
					{/if}
					{#if results.length}
						<ul
							class="flex flex-col rounded-md border border-border"
							aria-label="Matches"
						>
							{#each results as result (result.id)}
								<li class="border-b border-border last:border-b-0">
									<button
										type="button"
										class="flex w-full min-w-0 flex-col items-start px-3 py-2 text-left pressable hover:bg-muted"
										onclick={() => void add(result.id)}
									>
										<span class="truncate text-sm font-medium text-foreground"
											>{result.name}</span
										>
										{#if result.summary}
											<span class="line-clamp-1 text-xs text-muted-foreground"
												>{result.summary}</span
											>
										{/if}
									</button>
								</li>
							{/each}
						</ul>
					{/if}
				</div>
			{:else if entries.length <= MERGE_MAX}
				<button
					type="button"
					class="inline-flex w-fit items-center gap-1.5 rounded-md px-1 text-sm text-muted-foreground hover:text-foreground"
					onclick={() => (adding = true)}
				>
					<Plus class="h-4 w-4" aria-hidden="true" /> Add another
				</button>
			{/if}

			{#if keep && folding.length && nameOptions.length > 1}
				<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
					<span class="text-sm text-muted-foreground" id="{uid}-name">Name</span>
					<div class="flex flex-wrap gap-1.5" role="group" aria-labelledby="{uid}-name">
						{#each nameOptions as name (name)}
							<button
								type="button"
								class="inline-flex min-h-8 items-center rounded-full border px-3 text-xs pressable disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring {name ===
								chosenName
									? 'border-accent bg-accent font-medium text-accent-foreground'
									: 'border-border bg-card text-foreground hover:bg-muted'}"
								aria-pressed={name === chosenName}
								disabled={merging || filing || loading}
								onclick={() => (pickedName = name)}
							>
								{name}
							</button>
						{/each}
					</div>
					<span class="text-xs text-muted-foreground"
						>Other names stay as also known as.</span
					>
				</div>
			{/if}
			{#if keep && canFile}
				<!-- Its own bordered row, apart from the Merge button: this keeps every entry. -->
				<div
					class="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border border-border p-3"
				>
					<p class="text-sm text-muted-foreground">Not the same, but connected?</p>
					<button
						type="button"
						class="inline-flex min-h-9 min-w-0 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-left text-sm font-medium text-foreground pressable hover:bg-muted disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
						disabled={filing || merging || answering || loading}
						onclick={() => void fileUnder()}
					>
						{#if filing}
							<Loader2 class="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
						{:else}
							<FolderTree
								class="h-4 w-4 shrink-0 text-muted-foreground"
								aria-hidden="true"
							/>
						{/if}
						<span class="min-w-0"
							>{folding.length === 1
								? `File ${folding[0]!.name} under ${keep.name}`
								: `File under ${keep.name}`}</span
						>
					</button>
				</div>
			{/if}
			{#if keep && folding.length}
				<p
					class="flex items-start gap-2 rounded-md bg-muted/60 p-3 text-sm text-foreground"
				>
					<AlertTriangle
						class="mt-0.5 h-4 w-4 shrink-0 text-warning"
						aria-hidden="true"
					/>
					<span>
						{folding.length === 1
							? folding[0]!.name
							: plural(folding.length, 'entry', 'entries')}
						will become part of <span class="font-medium">{keep.name}</span>. Tasks,
						docs, highlights, details and their sources move over. Other spellings stay
						searchable. This can't be undone.
						{#if keep.is_self}
							You are keeping your own entry, so only fold in entries that are also
							you.
						{/if}
					</span>
				</p>
			{:else if idleReason}
				<p class="text-sm text-muted-foreground">{idleReason}</p>
			{/if}
		{/if}

		{#if error}
			<p class="text-sm text-destructive" role="alert">{error}</p>
		{/if}

		<div class="flex flex-wrap justify-end gap-2">
			{#if canAnswerDifferent}
				<button
					type="button"
					class="mr-auto rounded-md border border-border px-3 py-2 text-sm text-foreground pressable hover:bg-muted disabled:opacity-60"
					disabled={answering || merging || filing || loading}
					onclick={() => void different()}
					>{entries.length > 2
						? 'All different'
						: keep?.kind === 'person'
							? 'Different people'
							: 'Different'}</button
				>
			{/if}
			<button
				type="button"
				class="rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-muted"
				onclick={onClose}>{onDifferent ? 'Leave unresolved' : 'Cancel'}</button
			>
			<button
				type="submit"
				class="inline-flex min-h-9 items-center gap-1.5 rounded-md bg-accent px-3 text-sm font-medium text-accent-foreground pressable disabled:opacity-60"
				disabled={!keep ||
					!folding.length ||
					selectionConflicts ||
					merging ||
					filing ||
					loading}
			>
				{#if merging}
					<Loader2 class="h-4 w-4 animate-spin" aria-hidden="true" />
				{:else}
					<GitMerge class="h-4 w-4" aria-hidden="true" />
				{/if}
				{folding.length ? `Merge ${folding.length + 1} into one` : 'Merge'}
			</button>
		</div>
	</form>
</Modal>
