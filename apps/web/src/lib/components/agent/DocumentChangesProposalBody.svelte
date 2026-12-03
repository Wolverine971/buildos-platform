<!-- apps/web/src/lib/components/agent/DocumentChangesProposalBody.svelte -->
<!--
	The document changes card's body: one row per document, each with the draft that was
	written for it. A row says what happens to the document, what the draft kept and removed,
	and anything the draft was not sure about; "See changes" opens the before and after.
	A rewrite that was checked line by line says so, and its details list every line taken out
	with the words from the research that back it up, and every line the draft wanted out that
	was kept. One that could not be checked says that instead, so it gets read before saving.
	The card itself carries only a fingerprint of each document's text. The text is fetched
	the first time a row is opened, and checked against those fingerprints, so what is shown
	is exactly what Save would write.
	Until the person chooses, each row has a tick box, so one document can be left out
	without losing the rest. After the click each row says what happened to it.
	Built from the card's structured fields only; nothing is saved until the user chooses.
	INKPRINT: inset inside the card's Frame. Grain for reshaping existing work, Static for
	what a draft could not settle.
-->
<script lang="ts">
	import {
		Archive,
		ChevronDown,
		FilePen,
		FilePlus,
		ShieldCheck,
		TriangleAlert
	} from '$lib/icons/lucide';
	import type {
		DocumentChangeDetailsV1,
		DocumentChangeRowV1,
		DocumentChangesProposalPayloadV1,
		DocumentChangesReceiptV1,
		DocumentChangesUndoReceiptV1
	} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import UnifiedDiffView from '$lib/components/ui/UnifiedDiffView.svelte';
	import { createDocumentFieldDiff, type DocumentFieldDiff } from '$lib/utils/document-diff';
	import {
		alignListNumbers,
		documentChangeRowStatus,
		fetchDocumentChangeDetails
	} from './proposal-cards';

	let {
		card,
		payload,
		uid,
		skipKeys = $bindable([]),
		choosing = false,
		locked = false,
		receipt = null,
		undoReceipt = null
	}: {
		/** Which card this is, for fetching its text. */
		card: Parameters<typeof fetchDocumentChangeDetails>[0];
		payload: DocumentChangesProposalPayloadV1;
		/** Id prefix from the card frame. */
		uid: string;
		/** Rows the person unticked. */
		skipKeys?: string[];
		/** The card is still waiting for a choice, so rows can be ticked. */
		choosing?: boolean;
		/** A request is in flight, or the reply is still streaming. */
		locked?: boolean;
		receipt?: DocumentChangesReceiptV1 | null;
		undoReceipt?: DocumentChangesUndoReceiptV1 | null;
	} = $props();

	let open = $state<string[]>([]);
	// The text of every row, fetched once, the first time any row is opened.
	let details = $state.raw<DocumentChangeDetailsV1 | null>(null);
	let loading = $state(false);
	let loadError = $state<string | null>(null);
	// Diffing a long document is real work: do it when a row is opened, and once.
	// A plain Map on purpose: it is filled while the row renders, and writing to reactive
	// state there is an error. Nothing needs to react to it.
	const diffs = new Map<string, DocumentFieldDiff>();

	function diffFor(row: DocumentChangeRowV1, text: DocumentChangeDetailsV1): DocumentFieldDiff {
		const cached = diffs.get(row.key);
		if (cached) return cached;
		const before = text[row.key]?.before ?? '';
		const after = text[row.key]?.after ?? '';
		// A shortened list is renumbered; that alone should not read as a change.
		const diff = createDocumentFieldDiff(
			'content',
			'Changes',
			alignListNumbers(before, after),
			after
		);
		diffs.set(row.key, diff);
		return diff;
	}

	async function loadDetails() {
		if (details || loading) return;
		loading = true;
		loadError = null;
		const result = await fetchDocumentChangeDetails(card, payload);
		loading = false;
		if (result.status === 'ok') details = result.details;
		else loadError = result.message;
	}

	function toggleOpen(key: string) {
		const opening = !open.includes(key);
		open = opening ? [...open, key] : open.filter((entry) => entry !== key);
		if (opening) void loadDetails();
	}

	const lines = (n: number) => `${n} ${n === 1 ? 'line' : 'lines'}`;

	/** "4 lines removed", "3 lines added or changed, 4 removed": only the parts that happened. */
	function changeCount(diff: DocumentFieldDiff): string {
		const added = diff.stats.added + diff.stats.modified;
		const removed = diff.stats.removed;
		if (added === 0) return `${lines(removed)} removed`;
		if (removed === 0) return `${lines(added)} added or changed`;
		return `${lines(added)} added or changed, ${removed} removed`;
	}

	function toggleRow(key: string, include: boolean) {
		skipKeys = include
			? skipKeys.filter((entry) => entry !== key)
			: [...skipKeys.filter((entry) => entry !== key), key];
	}

	const ACTION_LABEL: Record<DocumentChangeRowV1['action'], string> = {
		rewrite: 'Rewrite',
		create: 'New',
		archive: 'Archive'
	};

	const sourcesLine = (row: DocumentChangeRowV1) =>
		row.sources.length === 0
			? null
			: `Checked against ${row.sources.map((source) => source.title).join(', ')}`;
</script>

<div
	class="mt-2 space-y-2 px-3 text-xs leading-snug text-foreground"
	data-testid="document-changes-proposal-body"
>
	<p class="text-muted-foreground [overflow-wrap:anywhere]">
		<span class="font-semibold text-foreground">What each draft does:</span>
		{payload.goal}
	</p>
	{#if payload.note}
		<p class="text-muted-foreground [overflow-wrap:anywhere]">{payload.note}</p>
	{/if}

	<ul
		class="divide-y divide-border rounded-md border border-border bg-background/60 tx tx-grain tx-weak"
		aria-label="Documents this card changes"
	>
		{#each payload.rows as row (row.key)}
			{@const included = !skipKeys.includes(row.key)}
			{@const isOpen = open.includes(row.key)}
			{@const status = documentChangeRowStatus(row.key, receipt, undoReceipt)}
			{@const sources = sourcesLine(row)}
			<li
				class="px-2.5 py-2 {choosing && !included ? 'opacity-60' : ''}"
				data-testid="document-changes-row"
				data-action={row.action}
				data-status={status?.code ?? 'draft'}
				{@attach staggerIn()}
			>
				<div class="flex min-w-0 items-start gap-2">
					{#if choosing}
						<input
							type="checkbox"
							id="{uid}-row-{row.key}"
							class="mt-0.5 h-4 w-4 shrink-0 rounded-sm border-border-strong accent-[hsl(var(--accent))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							checked={included}
							disabled={locked}
							aria-label="Include {row.new_title ?? row.title}"
							onchange={(event) => toggleRow(row.key, event.currentTarget.checked)}
						/>
					{/if}
					<span
						class="mt-px shrink-0 {row.action === 'archive'
							? 'text-muted-foreground'
							: 'text-accent'}"
						aria-hidden="true"
					>
						{#if row.action === 'create'}
							<FilePlus class="h-3.5 w-3.5" />
						{:else if row.action === 'archive'}
							<Archive class="h-3.5 w-3.5" />
						{:else}
							<FilePen class="h-3.5 w-3.5" />
						{/if}
					</span>
					<div class="min-w-0 flex-1">
						<p class="[overflow-wrap:anywhere]">
							<span class="font-semibold">{row.new_title ?? row.title}</span>
							<span
								class="ml-1 rounded-sm px-1 py-px text-2xs font-semibold {row.action ===
								'archive'
									? 'bg-muted text-muted-foreground'
									: 'bg-accent/10 text-accent'}">{ACTION_LABEL[row.action]}</span
							>
							{#if row.check?.status === 'checked'}
								<span
									class="ml-1 inline-flex items-center gap-0.5 rounded-sm bg-success/10 px-1 py-px text-2xs font-semibold text-success"
									data-testid="document-changes-check"
									data-check="checked"
								>
									<ShieldCheck class="h-3 w-3" aria-hidden="true" />Checked
								</span>
							{:else if row.check?.status === 'unchecked'}
								<span
									class="ml-1 rounded-sm bg-warning/15 px-1 py-px text-2xs font-semibold text-foreground"
									data-testid="document-changes-check"
									data-check="unchecked">Not checked</span
								>
							{/if}
						</p>
						{#if row.new_title}
							<p class="text-muted-foreground [overflow-wrap:anywhere]">
								Title was “{row.title}”
							</p>
						{/if}
						<p class="mt-0.5 [overflow-wrap:anywhere]">{row.summary}</p>
						{#if sources}
							<p class="text-muted-foreground [overflow-wrap:anywhere]">{sources}</p>
						{/if}
						{#each row.unsure as line, index (index)}
							<p
								class="mt-1 flex items-start gap-1.5 [overflow-wrap:anywhere]"
								data-testid="document-changes-unsure"
							>
								<TriangleAlert
									class="mt-px h-3.5 w-3.5 shrink-0 text-warning"
									aria-hidden="true"
								/>
								<span class="min-w-0"
									><span class="font-semibold">Not sure:</span>
									{line}</span
								>
							</p>
						{/each}
						{#if status}
							<p
								class="mt-1 font-semibold {status.tone === 'good'
									? 'text-success'
									: status.tone === 'warn'
										? 'text-foreground'
										: 'text-muted-foreground'}"
								data-testid="document-changes-row-status"
							>
								{status.text}
							</p>
						{/if}
						{#if row.action !== 'archive'}
							<button
								type="button"
								class="mt-1 inline-flex min-h-11 items-center gap-1 rounded-sm font-semibold text-accent underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0"
								aria-expanded={isOpen}
								aria-controls="{uid}-detail-{row.key}"
								onclick={() => toggleOpen(row.key)}
							>
								{isOpen ? 'Hide changes' : 'See changes'}
								<ChevronDown
									class="h-3.5 w-3.5 transition-transform motion-reduce:transition-none {isOpen
										? 'rotate-180'
										: ''}"
									aria-hidden="true"
								/>
							</button>
						{/if}
					</div>
				</div>

				{#if isOpen && row.action !== 'archive'}
					<div id="{uid}-detail-{row.key}" class="mt-2 space-y-2">
						{#if details}
							{@const text = details[row.key]}
							{@const diff = diffFor(row, details)}
							{#if text && (text.kept.length > 0 || text.removed.length > 0)}
								<div class="grid gap-2 sm:grid-cols-2">
									{#if text.kept.length > 0}
										<section>
											<h4 class="micro-label text-muted-foreground">
												{row.action === 'create'
													? 'What it covers'
													: 'Kept'}
											</h4>
											<ul class="mt-0.5 list-disc space-y-0.5 pl-4">
												{#each text.kept as line, index (index)}
													<li class="[overflow-wrap:anywhere]">{line}</li>
												{/each}
											</ul>
										</section>
									{/if}
									{#if text.removed.length > 0}
										<section>
											<h4 class="micro-label text-muted-foreground">
												Removed
											</h4>
											<ul class="mt-0.5 list-disc space-y-0.5 pl-4">
												{#each text.removed as line, index (index)}
													<li class="[overflow-wrap:anywhere]">{line}</li>
												{/each}
											</ul>
										</section>
									{/if}
								</div>
							{/if}
							{#if text?.proof && text.proof.length > 0}
								<section data-testid="document-changes-proof">
									<h4 class="micro-label text-muted-foreground">
										Taken out, and what the research says
									</h4>
									<ul class="mt-0.5 space-y-1">
										{#each text.proof as entry, index (index)}
											<li class="[overflow-wrap:anywhere]">
												<span class="font-medium">{entry.line}</span>
												{#if entry.quote}
													<span
														class="mt-0.5 block border-l-2 border-border pl-2 text-muted-foreground"
													>
														“{entry.quote}”{entry.source
															? ` (${entry.source})`
															: ''}
													</span>
												{/if}
											</li>
										{/each}
									</ul>
									{#if (row.check?.removed ?? 0) > text.proof.length}
										<p class="mt-1 text-muted-foreground">
											And {(row.check?.removed ?? 0) - text.proof.length} more,
											shown in the before and after below.
										</p>
									{/if}
								</section>
							{/if}
							{#if text?.put_back && text.put_back.length > 0}
								<section data-testid="document-changes-put-back">
									<h4 class="micro-label text-muted-foreground">
										Kept, though the draft wanted {text.put_back.length === 1
											? 'it'
											: 'them'} out
									</h4>
									<ul class="mt-0.5 space-y-1">
										{#each text.put_back as entry, index (index)}
											<li class="[overflow-wrap:anywhere]">
												<span class="font-medium">{entry.line}</span>
												<span class="block text-muted-foreground"
													>{entry.why}</span
												>
											</li>
										{/each}
									</ul>
								</section>
							{/if}
							{#if text && text.unsure.length > row.unsure.length}
								<section>
									<h4 class="micro-label text-muted-foreground">Also not sure</h4>
									<ul class="mt-0.5 list-disc space-y-0.5 pl-4">
										{#each text.unsure.slice(row.unsure.length) as line, index (index)}
											<li class="[overflow-wrap:anywhere]">{line}</li>
										{/each}
									</ul>
								</section>
							{/if}
							<div
								class="overflow-hidden rounded-md border border-border bg-background shadow-ink-inner"
							>
								{#if diff.hasChanges}
									<p
										class="border-b border-border bg-muted/50 px-2.5 py-1 text-2xs text-muted-foreground"
									>
										{row.action === 'create'
											? 'The new document'
											: 'Before and after'}:
										{changeCount(diff)}
									</p>
									<div class="max-h-80 overflow-y-auto overscroll-contain">
										<UnifiedDiffView fields={[diff]} bare />
									</div>
								{:else}
									<p class="px-2.5 py-2 text-muted-foreground">
										The text stays as it is. Only the title changes.
									</p>
								{/if}
							</div>
						{:else if loadError}
							<p
								class="text-muted-foreground"
								role="alert"
								data-testid="document-changes-load-error"
							>
								{loadError}
								<button
									type="button"
									class="ml-1 font-semibold text-accent underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
									onclick={() => void loadDetails()}
								>
									Try again
								</button>
							</p>
						{:else}
							<p class="text-muted-foreground" aria-live="polite">
								Loading the changes…
							</p>
						{/if}
					</div>
				{/if}
			</li>
		{/each}
	</ul>

	{#if payload.failed.length > 0}
		<section
			class="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-2 tx tx-static tx-weak"
			aria-labelledby="{uid}-not-drafted"
			data-testid="document-changes-not-drafted"
		>
			<h4 id="{uid}-not-drafted" class="flex items-center gap-1.5 font-semibold">
				<TriangleAlert class="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
				Not included
			</h4>
			<ul class="mt-1 list-disc space-y-0.5 pl-5">
				{#each payload.failed as row (row.key)}
					<li class="[overflow-wrap:anywhere]">
						<span class="font-semibold">{row.title}</span>: {row.reason}
					</li>
				{/each}
			</ul>
		</section>
	{/if}
</div>
