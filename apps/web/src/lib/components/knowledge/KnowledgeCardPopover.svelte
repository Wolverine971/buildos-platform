<!-- apps/web/src/lib/components/knowledge/KnowledgeCardPopover.svelte -->
<!--
	The knowledge card wherever a name in your work opens it: a task's text, a doc's text (tasker
	160). The same card /knowledge shows (contacts, connections you can click through — Secular
	Talk → Kyle Kulinski → back — where it shows up in your work, Find more, "All people"),
	anchored to the name on desktop and a bottom sheet on phones, with an optional line saying
	what the surrounding text said ("In this task: …") and a footer the host owns.

	Stays mounted while its host is: the popover shows while `anchor` and `rootId` are set, and
	the "What should we look for?" dialog it opens outlives the popover (Find more closes the
	popover so the dialog isn't stacked under it). Research then runs in the background; the
	app-wide tray and toast follow it.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import TablePopover from '$lib/components/tables/TablePopover.svelte';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import { MapPin } from '$lib/icons/lucide';
	import { toastService } from '$lib/stores/toast.store';
	import KnowledgeEntityCard from './KnowledgeEntityCard.svelte';
	import KnowledgeEnrichDialog from './KnowledgeEnrichDialog.svelte';
	import KnowledgeMergeDialog from './KnowledgeMergeDialog.svelte';
	import {
		knowledgeResearch,
		knowledgeResearchStarted,
		watchKnowledgeResearch
	} from './research-session.svelte';
	import type { EnrichEntry, EnrichStarted } from './research-tray';
	import type { KnowledgeKind } from './knowledge-client';

	interface Props {
		/** The name it hangs from; null while closed. */
		anchor: HTMLElement | null;
		/** The entry the name is; null while closed. */
		rootId: string | null;
		/** Accessible name, e.g. "About Kyle Kulinski". */
		label: string;
		onClose: () => void;
		/** What the host's text said about it, shown above the card on the first card. */
		context?: { label: string; quote: string | null; mapUrl?: string | null } | null;
		/** Host content under the first card's name and actions (a project's "In this project"). */
		lead?: Snippet;
		/** Host actions under the first card (e.g. "Hide here" on a task). */
		footer?: Snippet<[{ depth: number }]>;
		/** "Ask in chat" on the card; without it the card has no chat button. */
		onAskChat?: (entity: { id: string; name: string; kind: KnowledgeKind }) => void;
		/** The entry was hidden or deleted from inside the card. */
		onRemoved?: (id: string) => void;
		/** The card renamed or combined entries: the host's highlights may have changed. */
		onChanged?: () => void;
		/** Entries were merged from inside the card (`kept` survives; `merged` are gone). */
		onMerged?: (result: { kept: string; merged: string[] }) => void;
		/**
		 * Render in the host's layout (a side pane) instead of floating by `anchor`. Find more and
		 * Merge then leave the card open behind their dialogs.
		 */
		inline?: boolean;
	}

	let {
		anchor,
		rootId,
		label,
		onClose,
		context = null,
		lead,
		footer,
		onAskChat,
		onRemoved,
		onChanged,
		onMerged: onMergedHost,
		inline = false
	}: Props = $props();

	// "Merge…" (or a rename onto a name another card has): the dialog outlives the popover, like
	// Find more's, so it isn't stacked under it.
	let mergeIds = $state<string[] | null>(null);
	function openMerge(entity: { id: string; with?: string[] }) {
		if (!inline) onClose();
		mergeIds = [entity.id, ...(entity.with ?? [])];
	}
	function onMerged(result: {
		kept: string;
		merged: string[];
		failed?: Array<{ id: string; error: string }>;
	}) {
		// Some couldn't be merged: the dialog stays open and says why under each one.
		if (!result.failed?.length) mergeIds = null;
		if (!result.merged.length) return;
		toastService.success(
			result.merged.length === 1 ? 'Merged' : `Merged ${result.merged.length + 1} into one`
		);
		onMergedHost?.({ kept: result.kept, merged: result.merged });
		onChanged?.();
	}

	// Writable derived: back to the root whenever another name opens; drilling pushes onto it.
	// `root` settles the id first, so a host that re-renders with the same id (a list reload)
	// keeps you where you drilled to.
	const root = $derived(rootId);
	let stack = $derived<string[]>(root ? [root] : []);
	const top = $derived(stack.at(-1) ?? null);
	// Inline, the first card leaves focus with the host (its list or search). After drilling in
	// or going back, focus follows the card, since the button you pressed is gone.
	let moved = $derived.by(() => {
		void root;
		return false;
	});

	let enrichEntries = $state<EnrichEntry[] | null>(null);
	function findMore(entry: EnrichEntry) {
		watchKnowledgeResearch(); // loads today's research allowance for the dialog
		if (!inline) onClose();
		enrichEntries = [entry];
	}
	function onEnrichStarted(result: EnrichStarted) {
		const name = enrichEntries?.[0]?.name ?? 'this';
		enrichEntries = null;
		if (result.queued) {
			toastService.success(`Researching ${name}. We'll let you know what turns up.`);
			knowledgeResearchStarted();
		} else {
			toastService.info(
				result.refused ??
					result.skipped[0]?.reason ??
					'Research did not start. Try again later.'
			);
		}
	}
</script>

{#snippet body(top: string)}
	{#if context?.quote && stack.length === 1}
		<div
			class="mx-4 mt-3 flex min-w-0 items-start gap-2 rounded-md bg-muted/50 px-2.5 py-1.5 text-xs text-muted-foreground"
		>
			<p class="min-w-0 flex-1">
				<span class="font-medium text-foreground">{context.label}:</span>
				<span class="line-clamp-2">“{context.quote}”</span>
			</p>
			{#if context.mapUrl}
				<a
					href={context.mapUrl}
					target="_blank"
					rel="noopener noreferrer"
					class="inline-flex shrink-0 items-center gap-1 rounded font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					><MapPin class="h-3 w-3" aria-hidden="true" /> Map</a
				>
			{/if}
		</div>
	{/if}
	<ErrorBoundary area="knowledge card">
		{#key top}
			<KnowledgeEntityCard
				entityId={top}
				onOpen={(id) => {
					moved = true;
					stack = [...stack, id];
				}}
				onBack={stack.length > 1
					? () => {
							moved = true;
							stack = stack.slice(0, -1);
						}
					: undefined}
				onClose={inline ? undefined : onClose}
				research={knowledgeResearch.byEntity.get(top) ?? null}
				onFindMore={findMore}
				{onAskChat}
				lead={stack.length === 1 ? lead : undefined}
				focusOnLoad={!inline || moved}
				{onChanged}
				onMerge={openMerge}
				onRemoved={(id) => {
					onRemoved?.(id);
					if (!inline) onClose();
				}}
			/>
		{/key}
	</ErrorBoundary>
	{@render footer?.({ depth: stack.length })}
{/snippet}

{#if inline && top}
	<div
		class="rounded-lg border border-border bg-card shadow-ink tx tx-frame tx-weak"
		aria-label={label}
		role="region"
	>
		{@render body(top)}
	</div>
{:else if anchor && top}
	<TablePopover {anchor} {label} width="w-96" {onClose}>
		{@render body(top)}
	</TablePopover>
{/if}

{#if mergeIds}
	<KnowledgeMergeDialog ids={mergeIds} onClose={() => (mergeIds = null)} {onMerged} />
{/if}

{#if enrichEntries}
	<KnowledgeEnrichDialog
		entries={enrichEntries}
		allowance={knowledgeResearch.allowance}
		onClose={() => (enrichEntries = null)}
		onStarted={onEnrichStarted}
	/>
{/if}
