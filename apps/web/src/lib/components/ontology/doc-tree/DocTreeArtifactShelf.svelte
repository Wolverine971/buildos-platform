<!-- apps/web/src/lib/components/ontology/doc-tree/DocTreeArtifactShelf.svelte -->
<!--
	Artifacts shelf in the document tree, under the Files shelf.

	Lists the project's saved artifacts (interactive pages made in its chat). Opening one shows
	it in a window over the project (ArtifactViewerModal) with its versions. The shelf loads
	its own list, reloads when a chat card saves one (artifactChanges) and when the chat closes
	with changes, and is hidden while the project has none: there is nothing to add from here,
	artifacts are asked for in chat.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { browser } from '$app/environment';
	import { AlertTriangle, LayoutDashboard, RefreshCw } from '$lib/icons/lucide';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import { artifactChanges } from '$lib/stores/artifactEvents';
	import { dataMutationEvents, mutationAffectsProject } from '$lib/stores/projectDataMutations';
	import {
		artifactShelfLine,
		type ArtifactListItem
	} from '$lib/components/artifacts/artifact-view';

	let { projectId }: { projectId: string } = $props();

	const quietButton =
		'inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none pressable';

	// Replaced whole on every load, never edited in place.
	let artifacts = $state.raw<ArtifactListItem[]>([]);
	let loaded = $state(false);
	let loadError = $state<string | null>(null);
	let open = $state<ArtifactListItem | null>(null);
	let viewerOpen = $state(false);
	let listRequest = 0;

	async function loadArtifacts() {
		if (!browser) return;
		const request = ++listRequest;
		let failure = 'Artifacts could not be loaded.';
		try {
			const response = await fetch(
				`/api/artifacts?${new URLSearchParams({ project_id: projectId }).toString()}`
			);
			const payload = await response.json().catch(() => null);
			if (request !== listRequest) return;
			if (!response.ok) {
				if (typeof payload?.error === 'string') failure = payload.error;
				throw new Error(failure);
			}
			artifacts = Array.isArray(payload?.data?.artifacts) ? payload.data.artifacts : [];
			loaded = true;
			loadError = null;
		} catch {
			if (request !== listRequest) return;
			// A failed refresh keeps the last good list; only a first load shows the error.
			if (!loaded) loadError = failure;
		}
	}

	// First load, and again if the shelf is handed another project.
	$effect(() => {
		void projectId;
		untrack(() => {
			artifacts = [];
			loaded = false;
			loadError = null;
			void loadArtifacts();
		});
	});

	// A card saved or undone in the chat beside the project, or a chat that closed with changes.
	$effect(() => {
		let first = true;
		const offArtifacts = artifactChanges.subscribe((change) => {
			if (first || !change || change.projectId !== projectId) return;
			void loadArtifacts();
		});
		const offMutations = dataMutationEvents.subscribe((event) => {
			if (first || !event || !mutationAffectsProject(event.summary, projectId)) return;
			void loadArtifacts();
		});
		first = false;
		return () => {
			offArtifacts();
			offMutations();
		};
	});

	function openArtifact(item: ArtifactListItem) {
		open = item;
		viewerOpen = true;
	}
</script>

{#if artifacts.length > 0 || loadError}
	<section
		class="border-b border-border px-1 pb-2 pt-1"
		aria-label="Project artifacts"
		data-testid="artifact-shelf"
	>
		<div class="flex min-h-[44px] items-center gap-2 px-2">
			<LayoutDashboard
				class="h-3.5 w-3.5 shrink-0 text-muted-foreground"
				aria-hidden="true"
			/>
			<h3 class="text-xs font-medium text-muted-foreground">Artifacts</h3>
			{#if artifacts.length > 0}
				<span class="font-mono text-xs tabular-nums text-muted-foreground"
					>{artifacts.length}</span
				>
			{/if}
		</div>

		{#if artifacts.length > 0}
			<ErrorBoundary area="doc-tree-artifact-shelf">
				<ul class="px-1 pb-1" aria-label="Artifacts in this project">
					{#each artifacts as item (item.id)}
						<li class="flex min-w-0 items-center">
							<button
								type="button"
								onclick={() => openArtifact(item)}
								class="group flex min-h-[44px] min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1 text-left transition-colors hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none pressable"
								aria-label={`Open ${item.title}`}
								title={item.title}
								data-testid="artifact-shelf-item"
							>
								<LayoutDashboard
									class="h-4 w-4 shrink-0 text-accent"
									aria-hidden="true"
								/>
								<span class="min-w-0 flex-1">
									<span class="block truncate text-sm text-foreground"
										>{item.title}</span
									>
									<span class="block truncate text-xs text-muted-foreground">
										{artifactShelfLine(item)}
									</span>
								</span>
							</button>
						</li>
					{/each}
				</ul>
			</ErrorBoundary>
		{:else if loadError}
			<div class="flex items-center gap-2 px-2 pb-1">
				<AlertTriangle class="h-3.5 w-3.5 shrink-0 text-destructive" aria-hidden="true" />
				<p class="min-w-0 flex-1 text-xs text-foreground">{loadError}</p>
				<button type="button" class={quietButton} onclick={() => void loadArtifacts()}>
					<RefreshCw class="h-3.5 w-3.5" aria-hidden="true" />
					Retry
				</button>
			</div>
		{/if}
	</section>
{/if}

{#if open}
	{#await import('$lib/components/artifacts/ArtifactViewerModal.svelte') then { default: ArtifactViewerModal }}
		<ArtifactViewerModal
			artifactId={open.id}
			fallbackTitle={open.title}
			isOpen={viewerOpen}
			onClose={() => {
				viewerOpen = false;
				void loadArtifacts();
			}}
		/>
	{/await}
{/if}
