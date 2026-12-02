<!-- apps/web/src/lib/components/knowledge/ProjectPersonMentions.svelte -->
<!--
	"In this project" on a person's card in a project's People tab (tasker 168): every task and doc
	here that names them, newest work first, with the task's state and the sentence that named
	them. Clicking one opens it in the project's reader, so you never leave the project. Shows six,
	then "Show all".
-->
<script lang="ts">
	import { CircleCheck, CircleDot, Circle, CircleAlert, FileText } from '$lib/icons/lucide';
	import {
		longAgo,
		shortAgo,
		TASK_STATE_LABEL,
		type ProjectPeopleMention,
		type ProjectPeopleRecord,
		type ProjectRecordKind
	} from './project-people';

	interface Props {
		mentions: ProjectPeopleMention[];
		records: Record<string, ProjectPeopleRecord>;
		projectName: string;
		/** Open a task or doc in the project; without it rows are plain text. */
		onOpenRecord?: (kind: ProjectRecordKind, id: string) => void;
	}

	let { mentions, records, projectName, onOpenRecord }: Props = $props();

	const PREVIEW = 6;
	let showAll = $state(false);

	const items = $derived(
		mentions
			.map((mention) => ({ ...mention, record: records[mention.record_id] }))
			.filter((item): item is typeof item & { record: ProjectPeopleRecord } =>
				Boolean(item.record)
			)
	);
	const shown = $derived(showAll ? items : items.slice(0, PREVIEW));
	const open = $derived(
		items.filter((i) => i.record.kind === 'task' && i.record.state !== 'done').length
	);

	const stateIcon = (state: string | null) =>
		state === 'done'
			? CircleCheck
			: state === 'in_progress'
				? CircleDot
				: state === 'blocked'
					? CircleAlert
					: Circle;
	const stateTone = (state: string | null) =>
		state === 'done'
			? 'text-success'
			: state === 'in_progress'
				? 'text-accent'
				: state === 'blocked'
					? 'text-destructive'
					: 'text-muted-foreground';
</script>

{#if items.length}
	<section class="flex min-w-0 flex-col gap-1" aria-label="In {projectName}">
		<div class="flex items-baseline justify-between gap-2">
			<p class="micro-label truncate text-muted-foreground">In {projectName}</p>
			<p class="shrink-0 text-xs text-muted-foreground">
				{items.length}
				{items.length === 1 ? 'task or doc' : 'tasks and docs'}{open
					? ` · ${open} open`
					: ''}
			</p>
		</div>
		<ul class="-mx-2 flex min-w-0 flex-col">
			{#each shown as item (item.record_id)}
				{@const Icon =
					item.record.kind === 'task' ? stateIcon(item.record.state) : FileText}
				{@const stateLabel =
					item.record.kind === 'task'
						? (TASK_STATE_LABEL[item.record.state ?? ''] ?? 'Task')
						: 'Doc'}
				<li class="min-w-0">
					<button
						type="button"
						class="group flex w-full min-w-0 items-start gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent motion-reduce:transition-none"
						disabled={!onOpenRecord}
						onclick={() => onOpenRecord?.(item.record.kind, item.record_id)}
					>
						<Icon
							class="mt-0.5 h-4 w-4 shrink-0 {item.record.kind === 'task'
								? stateTone(item.record.state)
								: 'text-muted-foreground'}"
							aria-hidden="true"
						/>
						<span class="min-w-0 flex-1">
							<span class="flex min-w-0 items-baseline gap-2">
								<span
									class="min-w-0 flex-1 truncate text-sm text-foreground {item
										.record.state === 'done'
										? 'text-muted-foreground line-through decoration-muted-foreground/50'
										: ''}">{item.record.title}</span
								>
								<span
									class="shrink-0 text-xs tabular-nums text-muted-foreground"
									title="Changed {longAgo(item.record.updated_at)}"
								>
									<span class="sr-only">{stateLabel}, changed </span>{shortAgo(
										item.record.updated_at
									)}
								</span>
							</span>
							{#if item.quote}
								<span class="mt-0.5 line-clamp-2 text-xs text-muted-foreground"
									>“{item.quote}”</span
								>
							{/if}
						</span>
					</button>
				</li>
			{/each}
		</ul>
		{#if items.length > PREVIEW}
			<button
				type="button"
				class="self-start rounded-md px-0 text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				onclick={() => (showAll = !showAll)}
			>
				{showAll ? 'Show fewer' : `Show all ${items.length}`}
			</button>
		{/if}
	</section>
{/if}
