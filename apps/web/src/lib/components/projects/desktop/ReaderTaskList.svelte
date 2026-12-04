<!-- apps/web/src/lib/components/projects/desktop/ReaderTaskList.svelte -->
<!--
	Tasks as one list beside the reader: the board's columns stacked (In progress,
	Backlog, Blocked, then Done folded away). Colors match the Projects tiles:
	red overdue, green in progress, blue scheduled, gray backlog.
-->
<script lang="ts">
	import { ChevronRight, Circle, CircleCheck, CircleDot, CircleSlash } from '$lib/icons/lucide';
	import { prefersReducedMotion } from 'svelte/motion';
	import { slide } from 'svelte/transition';
	import './desktop-colors.css';
	import { taskBucket } from './desktop-signals';
	import type { TaskGroup } from './reader-task-groups';
	import { taskDateForDisplay } from '$lib/utils/date-only-semantics';

	let {
		groups,
		selectedId,
		showDone = $bindable(false),
		onOpen,
		dragProjectId = null
	}: {
		groups: readonly TaskGroup[];
		selectedId: string | null;
		showDone?: boolean;
		onOpen: (taskId: string) => void;
		/** On the /projects desktop: rows drag onto a dock tile to move to that project. */
		dragProjectId?: string | null;
	} = $props();

	const now = Date.now();

	function shortDate(value: string | null | undefined, plainDate?: string | null): string {
		const date = taskDateForDisplay(value, 'end', null, plainDate);
		return !date ? '' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	}
</script>

<div class="task-list">
	{#each groups as group (group.key)}
		{#if group.key === 'done'}
			<button
				type="button"
				class="group-head micro-label fold"
				aria-expanded={showDone}
				onclick={() => (showDone = !showDone)}
			>
				<ChevronRight
					class="h-3.5 w-3.5 transition-transform motion-reduce:transition-none {showDone
						? 'rotate-90'
						: ''}"
				/>
				Done <span class="count">{group.tasks.length}</span>
			</button>
		{:else}
			<div class="group-head micro-label">
				{group.label} <span class="count">{group.tasks.length}</span>
			</div>
		{/if}
		{#if group.key !== 'done' || showDone}
			{#each group.tasks as task (task.id)}
				{@const bucket = taskBucket(
					{
						state_key: task.state_key,
						due_at: task.due_at ?? null,
						start_at: task.start_at ?? null
					},
					now
				)}
				{@const selected = selectedId === task.id}
				{@const date =
					task.state_key === 'done' ? '' : shortDate(task.due_at, task.due_date)}
				<button
					type="button"
					class="row"
					class:sel={selected}
					data-row-id={task.id}
					data-drag-kind={dragProjectId ? 'task' : undefined}
					data-drag-id={dragProjectId ? task.id : undefined}
					data-drag-project={dragProjectId ?? undefined}
					aria-current={selected ? 'true' : undefined}
					out:slide={{ duration: prefersReducedMotion.current ? 0 : 160 }}
					onclick={() => onOpen(task.id)}
				>
					<span class="glyph bucket-{bucket}">
						{#if task.state_key === 'done'}<CircleCheck
								class="h-4 w-4"
							/>{:else if task.state_key === 'in_progress'}<CircleDot
								class="h-4 w-4"
							/>{:else if task.state_key === 'blocked'}<CircleSlash
								class="h-4 w-4"
							/>{:else}<Circle class="h-4 w-4" />{/if}
					</span>
					<span class="title" class:done={task.state_key === 'done'}>{task.title}</span>
					{#if date}
						<span class="date stamp date-{bucket}">{date}</span>
					{/if}
				</button>
			{/each}
		{/if}
	{:else}
		<p class="empty">No tasks yet.</p>
	{/each}
</div>

<style>
	.task-list {
		display: grid;
		align-content: start;
		gap: 2px;
		padding: 6px 8px 16px;
	}
	/* Group headings are .micro-label; this lays them out. */
	.group-head {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 32px;
		padding: 10px 8px 4px;
	}
	.group-head.fold {
		border-radius: 8px;
		text-align: left;
	}
	.group-head.fold:hover {
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
	}
	@media (pointer: coarse) {
		.group-head.fold {
			min-height: 44px;
		}
	}
	.count {
		letter-spacing: 0;
	}
	/* Rows match the Workspace card's task rows: 8px radius, gap and side padding. */
	.row {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		border-radius: 8px;
		padding: 4px 8px;
		text-align: left;
		transition: background-color var(--motion-hover) var(--ease-out);
	}
	.row:hover {
		background: hsl(var(--muted));
	}
	.row:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}
	.row.sel {
		background: hsl(var(--accent) / 0.12);
	}
	.row.sel .title {
		color: hsl(var(--accent));
		font-weight: 500;
	}
	.title {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 14px;
		color: hsl(var(--foreground));
	}
	.title.done {
		color: hsl(var(--muted-foreground));
		text-decoration: line-through;
	}
	.glyph {
		display: grid;
		place-items: center;
		width: 28px;
		height: 28px;
		color: hsl(var(--muted-foreground));
	}
	.bucket-overdue {
		color: hsl(var(--desk-overdue));
	}
	.bucket-in_progress {
		color: hsl(var(--desk-in-progress));
	}
	.bucket-scheduled {
		color: hsl(var(--desk-scheduled));
	}
	/* A plain stamp date; only overdue keeps a color (the glyph already says the rest). */
	.date {
		font-size: 12px;
		white-space: nowrap;
		color: hsl(var(--muted-foreground));
	}
	.date.date-overdue {
		color: hsl(var(--desk-overdue));
	}
	.empty {
		padding: 16px 8px;
		font-size: 13px;
		color: hsl(var(--muted-foreground));
	}
</style>
