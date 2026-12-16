<!-- apps/web/src/lib/components/artifacts/ArtifactViewerModal.svelte -->
<!--
	A saved artifact in a window over whatever the person is on: the chat (the card's Open) or
	the project (its Artifacts shelf). Closing it puts them right back where they were. Shows
	the same view as the full-size page (ArtifactView), with "Open as a page" for its own
	address.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { LoaderCircle, RefreshCw, TriangleAlert } from '$lib/icons/lucide';
	import Modal from '$lib/components/ui/Modal.svelte';
	import ArtifactView from './ArtifactView.svelte';
	import type { ArtifactView as ArtifactViewData } from './artifact-view';

	let {
		artifactId,
		isOpen,
		onClose,
		fallbackTitle = 'Artifact'
	}: {
		artifactId: string;
		isOpen: boolean;
		onClose: () => void;
		/** Shown in the title bar until the artifact has loaded. */
		fallbackTitle?: string;
	} = $props();

	let artifact = $state.raw<ArtifactViewData | null>(null);
	let error = $state<string | null>(null);
	let switching = $state(false);
	let request = 0;

	async function load(version: number | null) {
		const mine = ++request;
		if (artifact) switching = true;
		error = null;
		try {
			const query = version ? `?v=${version}` : '';
			const response = await fetch(`/api/artifacts/${artifactId}${query}`);
			const payload = (await response.json().catch(() => null)) as {
				success?: boolean;
				data?: { artifact?: ArtifactViewData };
				error?: string;
			} | null;
			if (mine !== request) return;
			if (!response.ok || !payload?.data?.artifact) {
				error = payload?.error ?? 'This artifact could not be loaded. Try again.';
				return;
			}
			artifact = payload.data.artifact;
		} catch {
			if (mine === request)
				error = 'Couldn’t reach BuildOS. Check your connection and try again.';
		} finally {
			if (mine === request) switching = false;
		}
	}

	// A fresh copy each time the window opens, so it never shows a stale version.
	$effect(() => {
		if (!isOpen) return;
		void artifactId;
		untrack(() => {
			artifact = null;
			void load(null);
		});
	});
</script>

<Modal
	{isOpen}
	{onClose}
	title={artifact?.shown.title ?? fallbackTitle}
	size="full"
	contentScrollable={false}
>
	<div class="h-[min(86vh,62rem)] min-h-0 pt-2" data-testid="artifact-viewer">
		{#if isOpen}
			{#if artifact}
				<ArtifactView
					{artifact}
					variant="window"
					{switching}
					onShowVersion={(version) => load(version)}
					onReload={() => load(null)}
				/>
			{:else if error}
				<div
					class="flex h-full flex-col items-center justify-center gap-3 px-4 text-center"
				>
					<p class="flex items-start gap-2 text-sm text-foreground">
						<TriangleAlert
							class="mt-0.5 h-4 w-4 shrink-0 text-warning"
							aria-hidden="true"
						/>
						{error}
					</p>
					<button
						type="button"
						class="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-border-strong bg-card px-3 text-xs font-semibold text-foreground shadow-ink pressable hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-9"
						onclick={() => void load(null)}
					>
						<RefreshCw class="h-3.5 w-3.5" aria-hidden="true" />
						Try again
					</button>
				</div>
			{:else}
				<p
					class="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground"
					role="status"
				>
					<LoaderCircle
						class="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
						aria-hidden="true"
					/>
					Opening the artifact…
				</p>
			{/if}
		{/if}
	</div>
</Modal>
