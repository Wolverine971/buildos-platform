<!-- apps/web/src/lib/components/agent/ArtifactProposalBody.svelte -->
<!--
	The body of an artifact card: the page itself, live, inside its lock (ArtifactFrame).

	The card carries only fingerprints of the page. The page text is fetched by card id when
	the card comes into view and checked against those fingerprints, so what is shown is what
	Save would write. A discarded or undone card does not load its page.
	INKPRINT: the page sits in a bench well so it reads as a thing inside the card.
-->
<script lang="ts">
	import { LoaderCircle, Maximize2, TriangleAlert } from '$lib/icons/lucide';
	import type {
		ArtifactCardDetailsV1,
		ArtifactProposalPayloadV1,
		ProposalCardEnvelopeV1
	} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
	import ArtifactFrame from '$lib/components/artifacts/ArtifactFrame.svelte';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import Modal from '$lib/components/ui/Modal.svelte';
	import { fetchArtifactCardDetails } from './proposal-cards';

	let {
		card,
		payload,
		show
	}: {
		card: ProposalCardEnvelopeV1;
		payload: ArtifactProposalPayloadV1;
		/** False once the draft was discarded or its save undone: nothing to look at. */
		show: boolean;
	} = $props();

	let details = $state<ArtifactCardDetailsV1 | null>(null);
	let loadError = $state<string | null>(null);
	let loading = $state(false);
	let expanded = $state(false);
	let attempt = $state(0);

	$effect(() => {
		if (!show) return;
		// Re-run on Try again; the card and its fingerprints never change.
		void attempt;
		let cancelled = false;
		loading = true;
		loadError = null;
		fetchArtifactCardDetails(card, payload).then((result) => {
			if (cancelled) return;
			loading = false;
			if (result.status === 'ok') details = result.details;
			else loadError = result.message;
		});
		return () => {
			cancelled = true;
		};
	});

	const dataLine = $derived(
		payload.data_source === 'project'
			? `Uses ${payload.project.name}’s tasks, milestones, goals and plans as they were when this was made.`
			: 'Uses no project data.'
	);
</script>

{#if show}
	<div class="mt-2.5 px-3" data-testid="artifact-card-body">
		<div class="overflow-hidden rounded-md border border-border bg-background shadow-ink-inner">
			{#if details}
				<ErrorBoundary area="artifact-card" context={{ cardId: card.card_id }}>
					<ArtifactFrame
						title={details.title}
						body={details.body}
						dataJson={details.data_json}
						maxHeight={520}
					/>
				</ErrorBoundary>
			{:else if loadError}
				<div
					class="flex flex-col items-start gap-2 px-3 py-4 text-xs text-muted-foreground"
				>
					<p class="flex items-start gap-1.5">
						<TriangleAlert
							class="mt-px h-3.5 w-3.5 shrink-0 text-warning"
							aria-hidden="true"
						/>
						<span>{loadError}</span>
					</p>
					<button
						type="button"
						class="inline-flex min-h-11 items-center rounded-md border border-border-strong bg-card px-3 text-xs font-semibold text-foreground shadow-ink pressable hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-9"
						onclick={() => (attempt += 1)}
					>
						Try again
					</button>
				</div>
			{:else}
				<p
					class="flex h-40 items-center justify-center gap-2 text-xs text-muted-foreground"
					role="status"
				>
					{#if loading}
						<LoaderCircle
							class="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
							aria-hidden="true"
						/>
					{/if}
					Opening the page…
				</p>
			{/if}
		</div>
		<div class="mt-1.5 flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
			<p
				class="min-w-0 flex-1 text-2xs leading-snug text-muted-foreground [overflow-wrap:anywhere]"
			>
				{dataLine}
			</p>
			{#if details}
				<button
					type="button"
					class="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-sm text-2xs font-semibold text-accent underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0"
					onclick={() => (expanded = true)}
					data-testid="artifact-card-expand"
				>
					<Maximize2 class="h-3 w-3" aria-hidden="true" />
					Full size
				</button>
			{/if}
		</div>
	</div>

	{#if details}
		<Modal
			isOpen={expanded}
			onClose={() => (expanded = false)}
			title={details.title}
			size="full"
			contentScrollable={false}
		>
			<div class="h-[80vh] min-h-0">
				{#if expanded}
					<ErrorBoundary area="artifact-card-full" context={{ cardId: card.card_id }}>
						<ArtifactFrame
							title={details.title}
							body={details.body}
							dataJson={details.data_json}
							fill
						/>
					</ErrorBoundary>
				{/if}
			</div>
		</Modal>
	{/if}
{/if}
