<!-- apps/web/src/lib/components/projects/desktop/DesktopKey.svelte -->
<!--
	What the tile colors and the bar mean, in one quiet strip under the tiles: reference,
	not the first thing you read. Each item's tooltip gives the rule behind it.
-->
<script lang="ts">
	import './desktop-colors.css';
	import { PULSES, PULSE_META, TASK_BUCKETS, TASK_BUCKET_LABEL } from './desktop-signals';

	/** List rows carry a red overdue count, not the task bar, so the key explains that. */
	let { bars = true }: { bars?: boolean } = $props();
</script>

<div
	class:no-bars={!bars}
	class="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2 text-xs text-muted-foreground"
	aria-label="What the colors mean"
	role="group"
>
	<span class="font-medium text-foreground">Activity</span>
	<span class="flex flex-wrap items-center gap-x-3 gap-y-1">
		{#each PULSES as pulse (pulse)}
			<span
				class="inline-flex items-center gap-1.5"
				title="{PULSE_META[pulse].label}: {PULSE_META[pulse].rule}"
			>
				<i class="swatch desk-pulse-{pulse}"></i>{PULSE_META[pulse].label}
			</span>
		{/each}
	</span>
	<span class="bars-key font-medium text-foreground">Tasks</span>
	<span
		class="bars-key flex flex-wrap items-center gap-x-3 gap-y-1"
		title="The bar is open tasks, longer means more than your other projects"
	>
		{#each TASK_BUCKETS as bucket (bucket)}
			<span
				class="inline-flex items-center gap-1.5"
				title={bucket === 'backlog'
					? 'Backlog: no date yet, or blocked'
					: TASK_BUCKET_LABEL[bucket]}
			>
				<i class="bar desk-task-{bucket}"></i>{TASK_BUCKET_LABEL[bucket].toLowerCase()}
			</span>
		{/each}
	</span>
	<!-- Phones swap the bar for a red count in the tile's corner. -->
	<span class="due-key font-medium text-foreground">Tasks</span>
	<span class="due-key inline-flex items-center gap-1.5"
		><i class="desk-overdue-count desk-overdue-count-sm">3</i>overdue</span
	>
</div>

<style>
	.swatch {
		display: inline-block;
		width: 12px;
		height: 12px;
		border-radius: 4px;
		border: 1px solid hsl(var(--c) / 0.5);
		background: hsl(var(--card));
		background-image: linear-gradient(hsl(var(--c) / 0.24), hsl(var(--c) / 0.24));
	}
	.bar {
		display: inline-block;
		width: 12px;
		height: 4px;
		border-radius: 2px;
	}
	.due-key {
		display: none;
	}
	@media (max-width: 639px) {
		.bars-key {
			display: none;
		}
		.due-key {
			display: inline-flex;
		}
	}
	.no-bars .bars-key {
		display: none;
	}
	.no-bars .due-key {
		display: inline-flex;
	}
</style>
