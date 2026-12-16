<!-- apps/web/src/routes/artifacts/[id]/+page.svelte -->
<!--
	One saved artifact at full size, with its version history: the address to share with a
	teammate or keep open in its own tab. The same view opens in a window over the chat and the
	project (ArtifactViewerModal); everything on screen is ArtifactView. ?v=<number> shows an
	older version.
-->
<script lang="ts">
	import { goto, invalidateAll } from '$app/navigation';
	import ArtifactView from '$lib/components/artifacts/ArtifactView.svelte';
	import { artifactPageHref } from '$lib/components/artifacts/artifact-view';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head>
	<title>{data.artifact.title} · BuildOS</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<ArtifactView
	artifact={data.artifact}
	onShowVersion={(version) =>
		goto(artifactPageHref(data.artifact.id, version), { invalidateAll: true, noScroll: true })}
	onReload={() => invalidateAll()}
/>
