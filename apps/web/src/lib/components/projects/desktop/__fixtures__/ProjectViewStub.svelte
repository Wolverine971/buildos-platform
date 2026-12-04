<!-- apps/web/src/lib/components/projects/desktop/__fixtures__/ProjectViewStub.svelte -->
<!--
	Stands in for the project view (ProjectWorkspace) inside a desktop card: the card's own
	parts (crumb, header buttons, the Nested projects list) render, and the reader item the
	desktop hands down is shown so a test can see it.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		data,
		embedded,
		crumb,
		headerActions,
		nested
	}: {
		data: { project: { name: string } };
		embedded?: { reader: { kind: string; id: string } | null } | null;
		crumb?: Snippet;
		headerActions?: Snippet;
		nested?: Snippet;
	} = $props();

	export function handleKey(_event: KeyboardEvent): boolean {
		return false;
	}
	export function openChat() {}
	let arrived = $state('');
	export function arrive(params: URLSearchParams) {
		arrived = params.toString();
	}
</script>

{@render crumb?.()}
<h2>{data.project.name}</h2>
{@render headerActions?.()}
{#if embedded?.reader}<p data-testid="view-reader">
		{embedded.reader.kind}:{embedded.reader.id}
	</p>{/if}
{#if arrived}<p data-testid="view-arrived">{arrived}</p>{/if}
<section aria-label="Nested projects">{@render nested?.()}</section>
