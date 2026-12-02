<!-- apps/web/src/lib/components/knowledge/ProjectPeopleLookAlikes.svelte -->
<!--
	"May be the same" on a project's People tab (tasker 168): entries this project names that look
	like one entry written two ways ("Cadre" and "The Cadre"). "Review" opens the merge dialog with
	both; "Different" answers it so the pair never comes back here or in the duplicates review.
	Free: name comparisons and the existing review, no model. Renders nothing without pairs.
-->
<script lang="ts">
	import { GitMerge, Loader2 } from '$lib/icons/lucide';
	import type { ProjectPeopleLookAlike } from './project-people';

	interface Props {
		pairs: ProjectPeopleLookAlike[];
		nameOf: (id: string) => string;
		onReview: (ids: [string, string]) => void;
		onDifferent: (ids: [string, string]) => Promise<void>;
	}

	let { pairs, nameOf, onReview, onDifferent }: Props = $props();

	const PREVIEW = 2;
	let expanded = $state(false);
	let busy = $state<string | null>(null);
	const shown = $derived(expanded ? pairs : pairs.slice(0, PREVIEW));

	async function different(ids: [string, string]) {
		busy = ids.join('|');
		try {
			await onDifferent(ids);
		} finally {
			busy = null;
		}
	}
</script>

{#if pairs.length}
	<section
		class="mb-4 rounded-lg border border-border bg-muted/30 px-3 py-2.5"
		aria-labelledby="people-lookalikes-heading"
	>
		<p
			id="people-lookalikes-heading"
			class="flex items-center gap-2 text-xs font-medium text-muted-foreground"
		>
			<GitMerge class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
			{pairs.length === 1 ? 'These may be the same' : `${pairs.length} pairs may be the same`}
		</p>
		<ul class="mt-1.5 flex flex-col gap-1">
			{#each shown as pair (pair.ids.join('|'))}
				{@const key = pair.ids.join('|')}
				<li class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
					<span class="min-w-0 flex-1 truncate text-sm text-foreground">
						{nameOf(pair.ids[0])}
						<span class="px-1 text-muted-foreground" aria-label="and">·</span>
						{nameOf(pair.ids[1])}
					</span>
					<span class="flex shrink-0 items-center gap-1">
						<button
							type="button"
							class="inline-flex h-7 items-center rounded-md border border-border bg-card px-2.5 text-xs font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							onclick={() => onReview(pair.ids)}>Review</button
						>
						<button
							type="button"
							class="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
							disabled={busy !== null}
							onclick={() => void different(pair.ids)}
						>
							{#if busy === key}
								<Loader2
									class="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
									aria-hidden="true"
								/>
							{/if}
							Different
						</button>
					</span>
				</li>
			{/each}
		</ul>
		{#if pairs.length > PREVIEW}
			<button
				type="button"
				class="mt-1 text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				onclick={() => (expanded = !expanded)}
			>
				{expanded ? 'Show fewer' : `Show ${pairs.length - PREVIEW} more`}
			</button>
		{/if}
	</section>
{/if}
