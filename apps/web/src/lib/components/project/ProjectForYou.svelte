<!-- apps/web/src/lib/components/project/ProjectForYou.svelte -->
<!--
	"For you" on the Overview of a project someone else owns: the open tasks assigned to the
	viewer, or a plain line saying nothing is yet. An invited editor landed on the owner's
	project with no sign of what was theirs to do (2026-12-09).
-->
<script lang="ts">
	import { ChevronRight, UserCheck } from '$lib/icons/lucide';

	type ForYouTask = { id: string; title: string; state_key: string; due_at: string | null };

	let {
		projectId,
		onOpenTask,
		onOpenStartHere
	}: {
		projectId: string;
		onOpenTask: (taskId: string) => void;
		/** Shown as "Read Start Here" when nothing is assigned yet. */
		onOpenStartHere?: () => void;
	} = $props();

	const SHOWN = 5;

	let loaded = $state(false);
	let failed = $state(false);
	let ownerName = $state<string | null>(null);
	let tasks = $state<ForYouTask[]>([]);
	let requestId = 0;

	async function load(id: string) {
		const request = ++requestId;
		loaded = false;
		failed = false;
		try {
			const response = await fetch(`/api/onto/projects/${id}/for-you`);
			const body = await response.json().catch(() => null);
			if (request !== requestId) return;
			if (!response.ok || !body?.success) throw new Error('for-you failed');
			ownerName = body.data?.owner_name ?? null;
			tasks = Array.isArray(body.data?.tasks) ? body.data.tasks : [];
		} catch {
			if (request === requestId) failed = true;
		} finally {
			if (request === requestId) loaded = true;
		}
	}

	$effect(() => {
		void load(projectId);
	});

	const owner = $derived(ownerName?.split(/\s+/)[0] || 'The owner');
	const shown = $derived(tasks.slice(0, SHOWN));

	function dueLabel(task: ForYouTask): string {
		const parts: string[] = [];
		if (task.state_key === 'in_progress') parts.push('In progress');
		if (task.state_key === 'blocked') parts.push('Blocked');
		if (task.due_at) {
			const due = new Date(task.due_at);
			if (!Number.isNaN(due.getTime()))
				parts.push(
					`Due ${due.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
				);
		}
		return parts.join(' · ');
	}
</script>

{#if !failed}
	<section class="min-w-0" aria-labelledby="overview-for-you-title">
		<header class="flex min-w-0 items-center gap-2 px-1 pb-2">
			<UserCheck class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
			<h2 id="overview-for-you-title" class="text-sm font-medium text-foreground">For you</h2>
		</header>

		{#if !loaded}
			<div class="mx-1 h-4 w-2/3 animate-pulse rounded-md bg-muted" aria-hidden="true"></div>
		{:else if tasks.length === 0}
			<div
				class="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border bg-card px-3 py-2.5"
			>
				<p class="min-w-0 flex-1 text-sm text-muted-foreground">
					Nothing is assigned to you yet. When {owner} gives you a task, it shows up here and
					on your Today.
				</p>
				{#if onOpenStartHere}
					<button
						type="button"
						class="inline-flex min-h-11 items-center rounded-md px-1 text-sm font-medium text-accent hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring [@media(pointer:fine)]:min-h-9"
						onclick={onOpenStartHere}
					>
						Read Start Here
					</button>
				{/if}
			</div>
		{:else}
			<p class="px-1 pb-2 text-xs text-muted-foreground">
				{owner} assigned you {tasks.length}
				{tasks.length === 1 ? 'task' : 'tasks'}.
			</p>
			<ul class="overflow-hidden rounded-lg border border-border bg-card">
				{#each shown as task (task.id)}
					{@const meta = dueLabel(task)}
					<li class="border-b border-border last:border-b-0">
						<button
							type="button"
							class="flex min-h-11 w-full min-w-0 items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
							onclick={() => onOpenTask(task.id)}
						>
							<span class="min-w-0 flex-1">
								<span class="block truncate text-sm font-medium text-foreground">
									{task.title}
								</span>
								{#if meta}
									<span class="block truncate text-xs text-muted-foreground"
										>{meta}</span
									>
								{/if}
							</span>
							<ChevronRight
								class="h-4 w-4 shrink-0 text-muted-foreground"
								aria-hidden="true"
							/>
						</button>
					</li>
				{/each}
			</ul>
			{#if tasks.length > SHOWN}
				<p class="px-1 pt-1.5 text-xs text-muted-foreground">
					And {tasks.length - SHOWN} more in Structure.
				</p>
			{/if}
		{/if}
	</section>
{/if}
