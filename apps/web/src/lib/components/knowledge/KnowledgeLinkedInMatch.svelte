<!-- apps/web/src/lib/components/knowledge/KnowledgeLinkedInMatch.svelte -->
<!--
	"Match to LinkedIn": the phone contacts that are probably someone from LinkedIn under another
	spelling ("Matt Solo" / "Matt Solowynsky"), one at a time, likeliest first. "Same person"
	folds the phone contact into the LinkedIn one (the LinkedIn name stays, the phone name becomes
	an "also known as", the number and everything else carry over). The merge waits five seconds
	behind an Undo, since a merge can't be taken back once it's saved. "Not them" remembers the
	answer so the pair never comes back here, on the card or in the duplicates review. "Someone
	else?" searches every LinkedIn person by name. Free: names and employers, no model.
-->
<script lang="ts">
	import Modal from '$lib/components/ui/Modal.svelte';
	import { GitMerge, Loader2, Search, Undo2, X } from '$lib/icons/lucide';
	import { toastService } from '$lib/stores/toast.store';
	import {
		knowledgeApi,
		type LinkedInCandidate,
		type LinkedInQueueItem
	} from './knowledge-client';

	interface Props {
		/** `changed`: something merged, so the list should reload. */
		onClose: (changed: boolean) => void;
		onOpenEntry?: (id: string) => void;
	}

	let { onClose, onOpenEntry }: Props = $props();

	const UNDO_MS = 5000;

	let items = $state.raw<LinkedInQueueItem[]>([]);
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	let phoneOnly = $state(0);
	let matched = $state(0);
	let skipped = $state<string[]>([]);
	let answering = $state(false);
	let changed = false;
	let closing = $state(false);

	/** A "Same person" waiting out its Undo window. */
	let pending = $state<{
		item: LinkedInQueueItem;
		into: LinkedInCandidate;
		timer: ReturnType<typeof setTimeout>;
	} | null>(null);

	let query = $state('');
	let results = $state.raw<LinkedInCandidate[]>([]);
	let searchingOpen = $state(false);
	let searchLoading = $state(false);

	const current = $derived(items[0] ?? null);

	async function loadMore() {
		loading = true;
		loadError = null;
		try {
			const skip = [...skipped, ...(pending ? [pending.item.person.id] : [])];
			const page = await knowledgeApi.linkedinQueue(skip);
			phoneOnly = page.phone_only;
			const have = new Set(items.map((i) => i.person.id));
			items = [...items, ...page.items.filter((i) => !have.has(i.person.id))];
		} catch (error) {
			loadError = error instanceof Error ? error.message : 'Could not load matches';
		} finally {
			loading = false;
		}
	}

	void loadMore();

	function next() {
		items = items.slice(1);
		query = '';
		results = [];
		searchingOpen = false;
		if (items.length <= 1 && !loading) void loadMore();
	}

	/** Save a waiting merge now (another answer came in, or the window is closing). */
	async function commit() {
		const job = pending;
		if (!job) return;
		clearTimeout(job.timer);
		pending = null;
		try {
			await knowledgeApi.merge(job.into.id, job.item.person.id);
			changed = true;
			matched += 1;
		} catch (error) {
			toastService.error(
				error instanceof Error
					? error.message
					: `Could not merge ${job.item.person.name} into ${job.into.name}`
			);
			// Put it back so it can be answered again.
			items = [job.item, ...items];
		}
	}

	async function same(into: LinkedInCandidate) {
		if (!current || answering) return;
		await commit();
		const item = current;
		pending = { item, into, timer: setTimeout(() => void commit(), UNDO_MS) };
		next();
	}

	function undo() {
		const job = pending;
		if (!job) return;
		clearTimeout(job.timer);
		pending = null;
		items = [job.item, ...items];
		query = '';
		results = [];
	}

	async function notThem() {
		if (!current || answering) return;
		answering = true;
		const item = current;
		try {
			// One answer per pair: telling two LinkedIn people apart isn't this question.
			await Promise.all(
				item.candidates.map((c) => knowledgeApi.markDifferent([item.person.id, c.id]))
			);
			next();
		} catch (error) {
			toastService.error(error instanceof Error ? error.message : 'Could not save that');
		} finally {
			answering = false;
		}
	}

	function skip() {
		if (!current) return;
		skipped = [...skipped, current.person.id];
		next();
	}

	// "Someone else?": name search over every LinkedIn person (debounced, stale replies dropped).
	$effect(() => {
		const id = current?.person.id;
		const text = query.trim();
		if (!id || !searchingOpen || !text) {
			results = [];
			return;
		}
		const controller = new AbortController();
		const timer = setTimeout(() => {
			searchLoading = true;
			knowledgeApi
				.linkedinMatches(id, text, controller.signal)
				.then((r) => (results = r.people))
				.catch(() => {
					if (!controller.signal.aborted) results = [];
				})
				.finally(() => {
					if (!controller.signal.aborted) searchLoading = false;
				});
		}, 200);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	});

	async function close() {
		if (closing) return;
		closing = true;
		await commit();
		onClose(changed);
	}

	async function openEntry(id: string) {
		if (closing) return;
		closing = true;
		await commit();
		onOpenEntry?.(id);
	}

	// Leaving any other way (the page navigates): a waiting merge still saves.
	$effect(() => () => {
		if (pending) void commit();
	});

	function aboutLines(about: LinkedInQueueItem['person']['about'], summary: string | null) {
		const lines = [...(summary ? [summary] : []), ...(about?.details ?? [])];
		return [...new Set(lines)].slice(0, 3);
	}

	function onKeydown(event: KeyboardEvent) {
		if (event.defaultPrevented || !current || answering) return;
		const target = event.target as HTMLElement | null;
		if (target?.closest('input, textarea, select')) return;
		if (event.key === 'z' && (event.metaKey || event.ctrlKey) && pending) {
			event.preventDefault();
			undo();
		} else if (event.key === 's') skip();
		else if (event.key === '1' && current.candidates[0]) void same(current.candidates[0]);
	}

	const action =
		'inline-flex min-h-9 items-center gap-1.5 rounded-md px-3 text-sm font-medium pressable focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60';
</script>

<svelte:window onkeydown={onKeydown} />

<Modal
	isOpen={true}
	onClose={() => void close()}
	size="md"
	showCloseButton={false}
	ariaLabel="Match phone contacts to LinkedIn"
>
	{#snippet header()}
		<header class="flex items-center gap-3 border-b border-border px-4 py-3">
			<div class="min-w-0 flex-1">
				<h2 class="text-lg font-semibold text-foreground">Match to LinkedIn</h2>
				<p class="text-xs text-muted-foreground" aria-live="polite">
					Phone contacts who might be someone you're connected to on LinkedIn
					{#if matched}· {matched} matched{/if}
				</p>
			</div>
			<button
				type="button"
				class="{action} text-foreground hover:bg-muted"
				disabled={closing}
				onclick={() => void close()}
			>
				{#if closing}<Loader2 class="h-4 w-4 animate-spin" aria-hidden="true" />{/if}
				Done
			</button>
		</header>
	{/snippet}

	<div class="flex min-h-[22rem] flex-col gap-4 p-4">
		{#if pending}
			<div
				class="flex items-center gap-2 rounded-md border border-accent/30 bg-accent/5 px-3 py-2 text-sm"
				role="status"
			>
				<GitMerge class="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
				<span class="min-w-0 flex-1 truncate">
					{pending.item.person.name} → {pending.into.name}
				</span>
				<button
					type="button"
					class="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-accent pressable hover:bg-accent/10"
					onclick={undo}
				>
					<Undo2 class="h-3.5 w-3.5" aria-hidden="true" /> Undo
				</button>
			</div>
		{/if}

		{#if current}
			<section class="flex flex-col gap-1">
				<p class="micro-label text-muted-foreground">In your phone</p>
				<button
					type="button"
					class="text-left text-lg font-semibold text-foreground hover:underline"
					title="Open this card"
					onclick={() => void openEntry(current.person.id)}
				>
					{current.person.name}
				</button>
				{#each aboutLines(current.person.about, current.person.summary) as line (line)}
					<p class="text-sm text-muted-foreground">{line}</p>
				{/each}
			</section>

			<section class="flex flex-col gap-1.5">
				<p class="micro-label text-muted-foreground">
					Same person as {current.candidates.length === 1 ? 'this' : 'one of these'} on LinkedIn?
				</p>
				<ul class="flex flex-col gap-1.5">
					{#each current.candidates as person, i (person.id)}
						<li
							class="flex items-start gap-3 rounded-md border border-border bg-card px-3 py-2"
						>
							<div class="min-w-0 flex-1">
								<p class="truncate text-sm font-medium text-foreground">
									{person.name}
								</p>
								{#each aboutLines(person.about, person.summary) as line (line)}
									<p class="truncate text-xs text-muted-foreground">{line}</p>
								{/each}
								{#if person.reason}
									<p class="mt-0.5 text-xs text-accent">{person.reason}</p>
								{/if}
							</div>
							<button
								type="button"
								class="{action} shrink-0 bg-accent text-accent-foreground"
								disabled={answering}
								aria-keyshortcuts={i === 0 ? '1' : undefined}
								onclick={() => void same(person)}
							>
								<GitMerge class="h-4 w-4" aria-hidden="true" /> Same person
							</button>
						</li>
					{/each}
				</ul>
			</section>

			{#if searchingOpen}
				<section class="flex flex-col gap-1.5">
					<label class="flex items-center gap-2 rounded-md border border-border px-2">
						<Search class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
						<!-- svelte-ignore a11y_autofocus -->
						<input
							class="min-h-9 min-w-0 flex-1 bg-transparent text-sm text-foreground focus:outline-none"
							placeholder="Search your LinkedIn people"
							aria-label="Search your LinkedIn people"
							bind:value={query}
							autocomplete="off"
							spellcheck="false"
							autofocus
						/>
						{#if searchLoading}<Loader2
								class="h-4 w-4 animate-spin text-muted-foreground"
								aria-hidden="true"
							/>{/if}
					</label>
					{#if results.length}
						<ul class="flex flex-col gap-0.5">
							{#each results as person (person.id)}
								<li>
									<button
										type="button"
										class="flex min-h-10 w-full items-center gap-2 rounded-md px-2 text-left pressable hover:bg-muted"
										onclick={() => void same(person)}
									>
										<span class="flex min-w-0 flex-1 flex-col">
											<span class="truncate text-sm text-foreground"
												>{person.name}</span
											>
											{#if person.summary}<span
													class="truncate text-xs text-muted-foreground"
													>{person.summary}</span
												>{/if}
										</span>
										<span class="shrink-0 text-xs font-medium text-accent"
											>Same person</span
										>
									</button>
								</li>
							{/each}
						</ul>
					{:else if query.trim() && !searchLoading}
						<p class="px-1 text-xs text-muted-foreground">
							None of your LinkedIn people go by that name.
						</p>
					{/if}
				</section>
			{/if}

			<div class="mt-auto flex flex-wrap items-center gap-2 border-t border-border pt-3">
				<button
					type="button"
					class="{action} text-foreground hover:bg-muted"
					disabled={answering}
					onclick={() => void notThem()}
				>
					<X class="h-4 w-4" aria-hidden="true" />
					{current.candidates.length === 1 ? 'Not them' : 'None of these'}
				</button>
				{#if !searchingOpen}
					<button
						type="button"
						class="{action} text-muted-foreground hover:bg-muted hover:text-foreground"
						onclick={() => (searchingOpen = true)}
					>
						<Search class="h-4 w-4" aria-hidden="true" /> Someone else?
					</button>
				{/if}
				<button
					type="button"
					class="{action} ml-auto text-muted-foreground hover:bg-muted hover:text-foreground"
					aria-keyshortcuts="s"
					onclick={skip}
				>
					Skip
				</button>
			</div>
		{:else if loading}
			<p class="m-auto flex items-center gap-2 text-sm text-muted-foreground">
				<Loader2 class="h-4 w-4 animate-spin" aria-hidden="true" /> Looking for matches…
			</p>
		{:else if loadError}
			<p class="m-auto text-sm text-destructive" role="alert">{loadError}</p>
		{:else}
			<div class="m-auto flex max-w-sm flex-col items-center gap-2 text-center">
				<p class="text-base font-medium text-foreground">
					{matched
						? `${matched} matched. That's everyone with a likely match.`
						: 'No likely matches left.'}
				</p>
				<p class="text-sm text-muted-foreground">
					{phoneOnly.toLocaleString()} phone contacts have no LinkedIn yet, but their names
					don't look like anyone you're connected to there. On any person's card, use LinkedIn…
					to search by name or paste their link.
				</p>
			</div>
		{/if}
	</div>
</Modal>
