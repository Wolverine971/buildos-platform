<!-- apps/web/src/lib/components/knowledge/KnowledgeNeighborhood.svelte -->
<!--
	The map of what is around one entry: organizations as boxes, people as dots, a solid line
	for "filed under" and a dashed line for "tied to". Click a box or a person to open it.

	Fills its parent, so give the parent a height. Loaded on demand
	(`import('./KnowledgeNeighborhood.svelte')`) because the drawing library is heavy.

	Without a pointer: tab into the map and the same entries show up as a list of buttons.
-->
<script lang="ts">
	import { neighborhoodGraph } from '$lib/attachments/knowledge-neighborhood';
	import type { KnowledgeOrgContext } from './knowledge-client';
	import { buildNeighborhood, organizationCount, peopleCount } from './knowledge-neighborhood';

	let { context, onOpen }: { context: KnowledgeOrgContext; onOpen: (id: string) => void } =
		$props();

	const picture = $derived(buildNeighborhood(context));
	const hasOrganizations = $derived(context.orgs.length > 0);
	/** Two ties to the same organization (worked there, studied there) count once. */
	const tiedOrganizations = $derived(new Set(context.ties.map((tie) => tie.org_id)).size);
	const caption = $derived(
		context.center.kind === 'person'
			? `${context.center.name} is tied to ${organizationCount(tiedOrganizations)}`
			: `${context.center.name}: ${organizationCount(context.orgs.length)}, ${peopleCount(context.people_total)}`
	);
	/** Everything on the map that opens, for the keyboard list. */
	const entries = $derived(picture.nodes.filter((item) => !item.more));
</script>

<div class="relative flex h-full w-full flex-col">
	{#if hasOrganizations}
		<p
			class="shrink-0 truncate border-b border-border px-3 py-1.5 text-xs text-muted-foreground"
		>
			{caption}
		</p>

		<!-- Hidden until it has keyboard focus, then it sits over the top left of the map. -->
		<ul
			class="sr-only focus-within:not-sr-only focus-within:absolute focus-within:left-2 focus-within:top-10 focus-within:z-20 focus-within:max-h-[70%] focus-within:w-64 focus-within:max-w-[calc(100%-1rem)] focus-within:overflow-y-auto focus-within:rounded-md focus-within:border focus-within:border-border focus-within:bg-card focus-within:p-1 focus-within:shadow-ink"
			aria-label="Open an entry from the map"
		>
			{#each entries as item (item.id)}
				<li>
					<button
						type="button"
						class="block w-full rounded px-2 py-1 text-left text-xs text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
						onclick={() => onOpen(item.id)}
					>
						{item.label.split('\n').join(', ')}
					</button>
				</li>
			{/each}
		</ul>

		<div
			class="neighborhood-surface min-h-0 w-full flex-1 bg-background tx tx-grid tx-weak"
			role="img"
			aria-label="Map of connections. {caption}."
			{@attach neighborhoodGraph(() => ({
				elements: picture,
				onOpen: (id) => onOpen(id)
			}))}
		></div>

		<ul
			class="pointer-events-none absolute bottom-2 left-2 z-10 flex max-w-[calc(100%-1rem)] flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border bg-background/90 px-2 py-1 text-xs text-muted-foreground"
			aria-label="What the shapes and lines mean"
		>
			<li class="flex items-center gap-1.5">
				<span class="h-2.5 w-4 rounded-sm border border-border bg-card" aria-hidden="true"
				></span>
				Organization
			</li>
			<li class="flex items-center gap-1.5">
				<span class="h-2 w-2 rounded-full bg-muted-foreground" aria-hidden="true"></span>
				Person
			</li>
			<li class="flex items-center gap-1.5">
				<span class="w-5 border-t-2 border-border" aria-hidden="true"></span>
				filed under
			</li>
			<li class="flex items-center gap-1.5">
				<span
					class="w-5 border-t border-dashed border-muted-foreground/60"
					aria-hidden="true"
				></span>
				tied to
			</li>
		</ul>
	{:else}
		<p
			class="flex h-full w-full items-center justify-center px-4 text-center text-sm text-muted-foreground"
		>
			Nothing is connected to this yet.
		</p>
	{/if}
</div>

<style>
	.neighborhood-surface {
		touch-action: none;
		-webkit-user-select: none;
		user-select: none;
		-webkit-overflow-scrolling: touch;
		overscroll-behavior: contain;
	}
</style>
