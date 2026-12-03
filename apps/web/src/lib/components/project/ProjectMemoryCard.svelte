<!-- apps/web/src/lib/components/project/ProjectMemoryCard.svelte -->
<!--
	A compact live projection of the canonical START HERE document. This surface
	never owns a second copy of project memory: it parses the managed status region
	and deep-links back to the document or a project-scoped agent conversation.
-->
<script lang="ts">
	import { BookOpen, Compass, LoaderCircle, Sparkles, TriangleAlert } from '$lib/icons/lucide';
	import {
		extractStartHereOrientation,
		parseStartHereStatusRegion
	} from '@buildos/shared-agent-ops/ontology/start-here';
	import { formatRelativeTime } from '$lib/utils/date-utils';
	import type { Document } from '$lib/types/onto';

	let {
		document,
		contentLoading = false,
		creating = false,
		sourceUpdatedAt = null,
		nextStepShort = null,
		canEdit = false,
		onOpenStartHere,
		onUpdateProject,
		onCreateStartHere,
		onShown
	}: {
		document: Document | null;
		contentLoading?: boolean;
		creating?: boolean;
		sourceUpdatedAt?: string | null;
		nextStepShort?: string | null;
		canEdit?: boolean;
		onOpenStartHere: (documentId: string) => void;
		onUpdateProject?: () => void;
		onCreateStartHere?: () => void;
		onShown?: (info: {
			documentId: string;
			rendered: boolean;
			freshness: 'authored' | 'refreshed' | 'never';
		}) => void;
	} = $props();

	// `content` is authoritative. The props copy predates managed regions on many
	// documents, so falling back to it would make a refreshed document look stale.
	const content = $derived(typeof document?.content === 'string' ? document.content : null);
	const status = $derived(content ? parseStartHereStatusRegion(content) : null);
	// Full paragraph: the card clamps it visually (line-clamp + ellipsis) and keeps
	// the whole text in the title tooltip instead of slicing mid-word.
	const orientation = $derived(
		content ? extractStartHereOrientation(content, Number.POSITIVE_INFINITY) : null
	);
	const nextStep = $derived(status?.nextStep ?? nextStepShort ?? null);
	const rendered = $derived(status?.rendered === true);
	// A change queues an automatic refresh, so give it a few minutes before calling the doc
	// out of date. Otherwise adding a first task shows "Out of date · refreshed just now".
	const STALE_GRACE_MS = 10 * 60_000;
	const stale = $derived.by(() => {
		if (!sourceUpdatedAt || !status?.refreshedAt) return false;
		const changedMs = Date.parse(sourceUpdatedAt);
		if (!(changedMs > Date.parse(status.refreshedAt))) return false;
		return Date.now() - changedMs > STALE_GRACE_MS;
	});

	// A meaningful edit after the snapshot is fresher than machine refresh noise.
	// The one-minute buffer avoids classifying the same refresh transaction as an
	// authored update when database and worker timestamps differ slightly.
	const freshness = $derived.by(
		(): { kind: 'authored' | 'refreshed' | 'never'; at: string | null } => {
			const refreshedAt = status?.refreshedAt ?? null;
			const updatedAt = document?.updated_at ?? null;
			const refreshedMs = refreshedAt ? Date.parse(refreshedAt) : Number.NaN;
			const updatedMs = updatedAt ? Date.parse(updatedAt) : Number.NaN;
			if (
				Number.isFinite(updatedMs) &&
				Number.isFinite(refreshedMs) &&
				updatedMs > refreshedMs + 60_000
			) {
				return { kind: 'authored', at: updatedAt };
			}
			if (Number.isFinite(refreshedMs)) return { kind: 'refreshed', at: refreshedAt };
			return { kind: 'never', at: null };
		}
	);

	/**
	 * One line: the next step when there is one, else the live "now" line, else the
	 * opening of the doc. The whole text stays in the tooltip when the line is clipped.
	 */
	const line = $derived.by((): { label: string | null; text: string } | null => {
		if (nextStep) return { label: 'Next:', text: nextStep };
		if (rendered && status?.now)
			return { label: stale ? 'At last refresh:' : 'Now:', text: status.now };
		if (orientation) return { label: null, text: orientation };
		return null;
	});

	let shownForDocumentId: string | null = null;
	$effect(() => {
		if (!document?.id || content === null || shownForDocumentId === document.id) return;
		shownForDocumentId = document.id;
		onShown?.({
			documentId: document.id,
			rendered,
			freshness: freshness.kind
		});
	});
</script>

<section
	class="overflow-hidden rounded-xl border border-border bg-card shadow-ink tx tx-frame tx-weak"
	aria-label="Project memory"
>
	<!-- Phones: the step gets two lines and is itself the way into the doc; only a small
	     Update icon sits beside it. Wider: one line, Update and Open on the right. -->
	<div class="memory-row px-3 py-2.5 sm:px-4 sm:py-2">
		<Compass class="memory-icon h-4 w-4 shrink-0 text-muted-foreground" />
		<h2 class="sr-only">Start here</h2>
		<div class="memory-text min-w-0 sm:py-1">
			{#if !document}
				<p class="text-sm text-foreground sm:truncate">
					{canEdit && onCreateStartHere
						? 'This project has no Start Here doc yet.'
						: 'No Start Here doc yet.'}
				</p>
			{:else if content === null && contentLoading}
				<div
					class="h-3 w-3/4 animate-status-pulse rounded bg-muted/40 motion-reduce:animate-none"
					aria-hidden="true"
				></div>
			{:else if line}
				<!-- A bigger tap target for the doc on phones; keyboards and screen readers use
				     the Open button, so this one stays out of their way. -->
				<button
					type="button"
					tabindex="-1"
					aria-hidden="true"
					class="memory-line block w-full text-left text-sm leading-snug text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:line-clamp-2 sm:truncate"
					title={line.text}
					onclick={() => onOpenStartHere(document.id)}
				>
					{#if line.label}<span class="text-muted-foreground">{line.label}</span
						>{' '}{/if}{line.text}
				</button>
			{:else if content !== null}
				<p class="truncate text-sm text-muted-foreground">
					Start here fills in as the project changes.
				</p>
			{/if}
		</div>
		{#if document && stale}
			<p class="memory-note min-w-0 text-2xs text-muted-foreground sm:text-xs">
				<TriangleAlert
					class="inline h-3 w-3 align-[-2px] text-warning"
					aria-hidden="true"
				/>
				Out of date · last refreshed {formatRelativeTime(status?.refreshedAt)}
			</p>
		{/if}

		<div class="memory-actions flex items-center gap-2">
			{#if !document && canEdit && onCreateStartHere}
				<button
					type="button"
					aria-label="Create Start Here"
					disabled={creating}
					onclick={onCreateStartHere}
					class="pressable flex min-h-11 shrink-0 items-center gap-2 rounded-lg border border-accent/30 bg-accent/10 px-2 text-2xs font-medium text-accent transition-colors hover:bg-accent/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transition-none sm:px-3 sm:text-xs"
				>
					{#if creating}
						<LoaderCircle class="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
						<span>Creating…</span>
					{:else}
						<Sparkles class="h-3.5 w-3.5" />
						<span>Create Start Here</span>
					{/if}
				</button>
			{:else if document}
				{#if canEdit && onUpdateProject}
					<!-- Asks the AI to bring this summary up to date (was "Update project memory"). -->
					<button
						type="button"
						title="Ask the AI to bring this summary up to date"
						onclick={onUpdateProject}
						class="pressable flex min-h-11 shrink-0 items-center gap-2 rounded-lg border px-2 text-2xs font-medium transition-colors hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none sm:px-3 sm:text-xs {stale
							? 'border-warning/40 text-foreground'
							: 'border-border text-muted-foreground'}"
					>
						<Sparkles class="h-3.5 w-3.5" />
						<span class="max-sm:sr-only">Update</span>
					</button>
				{/if}
				<button
					type="button"
					aria-label="Open doc (Start Here)"
					onclick={() => onOpenStartHere(document.id)}
					class="pressable flex min-h-11 shrink-0 items-center gap-2 rounded-lg border border-border px-2 text-2xs font-medium text-foreground transition-colors hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none max-sm:sr-only sm:px-3 sm:text-xs"
				>
					<BookOpen class="h-3.5 w-3.5 text-muted-foreground" />
					<span>Open</span>
				</button>
			{/if}
		</div>
	</div>
</section>

<style>
	.memory-row {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		grid-template-areas:
			'icon text actions'
			'. note note';
		align-items: center;
		column-gap: 0.625rem;
		row-gap: 0.25rem;
	}
	.memory-line:hover {
		color: hsl(var(--foreground));
		text-decoration: underline;
		text-decoration-color: hsl(var(--border));
		text-underline-offset: 3px;
	}
	.memory-row :global(.memory-icon) {
		grid-area: icon;
		align-self: start;
		margin-top: 0.125rem;
	}
	.memory-text {
		grid-area: text;
	}
	.memory-note {
		grid-area: note;
	}
	.memory-actions {
		grid-area: actions;
		justify-self: end;
	}
	/* Phones: Update is a square icon button beside the step. */
	.memory-actions > :global(button) {
		min-height: 2.25rem;
		min-width: 2.25rem;
		justify-content: center;
	}

	@media (min-width: 640px) {
		.memory-row {
			grid-template-areas:
				'icon text actions'
				'icon note actions';
			column-gap: 0.75rem;
			row-gap: 0;
		}
		.memory-row :global(.memory-icon) {
			align-self: center;
			margin-top: 0;
		}
		.memory-text {
			align-self: end;
		}
		.memory-note {
			align-self: start;
			margin-top: 0.125rem;
		}
		.memory-actions > :global(button) {
			min-height: 2.75rem;
			min-width: 0;
		}
	}
</style>
