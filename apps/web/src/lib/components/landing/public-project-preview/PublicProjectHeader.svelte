<!-- apps/web/src/lib/components/landing/public-project-preview/PublicProjectHeader.svelte -->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import DesktopTile from '$lib/components/projects/desktop/DesktopTile.svelte';
	import { monogram } from '$lib/components/projects/desktop/desktop-model';
	import { svgIconMaskImage } from '$lib/utils/svg-icon-mask';
	import type { PublicProjectInfo, ViewportMode } from './lib/public-project-types';

	let {
		project,
		viewport = 'desktop',
		actions
	}: {
		project: PublicProjectInfo;
		viewport?: ViewportMode;
		actions?: Snippet;
	} = $props();
	const iconMask = $derived(svgIconMaskImage(project.icon_svg));
</script>

<header class="flex min-w-0 items-start gap-3 bg-card px-3 py-4 sm:px-4">
	{#if project.emoji?.length}
		<DesktopTile {project} size="md" />
	{:else}
		<div
			class="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-border bg-muted/30"
			aria-hidden="true"
		>
			{#if iconMask}
				<span class="icon-mask h-8 w-8" style:--icon-mask={iconMask}></span>
			{:else}
				<span class="font-mono text-sm font-semibold text-muted-foreground"
					>{monogram(project.name)}</span
				>
			{/if}
		</div>
	{/if}
	<div class="min-w-0 flex-1">
		<h3 class="break-words text-xl font-medium leading-tight text-foreground">
			{project.name}
		</h3>
		{#if project.description && viewport === 'desktop'}
			<p class="mt-1 line-clamp-2 text-sm text-muted-foreground" title={project.description}>
				{project.description}
			</p>
		{/if}
	</div>
	{@render actions?.()}
</header>

<style>
	.icon-mask {
		background-color: currentColor;
		-webkit-mask: var(--icon-mask) center / contain no-repeat;
		mask: var(--icon-mask) center / contain no-repeat;
	}
</style>
