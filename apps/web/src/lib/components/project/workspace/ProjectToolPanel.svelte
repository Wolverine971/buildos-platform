<!-- apps/web/src/lib/components/project/workspace/ProjectToolPanel.svelte -->
<!--
	Organize and Consolidate inside a project's card, where the tabs were: everything about a
	project stays in one place on /projects. Each reads what its old page's load used to
	(Organize: the project snapshots; Consolidate: the run), then shows the same view.
	"← <project>" (or Escape, or Back) closes it; Organize asks first when moves are planned.
-->
<script lang="ts">
	import { ArrowLeft, RefreshCw } from '$lib/icons/lucide';
	import OrganizeView from '$lib/components/organize/OrganizeView.svelte';
	import ConsolidationRun from '$lib/components/consolidation/ConsolidationRun.svelte';
	import type { OrganizeProject, OrganizeRef } from '$lib/components/organize/organize-plan';
	import type { ConsolidationRunView } from '$lib/components/consolidation/consolidation-types';
	import type { ProjectTool } from './workspace-data';

	let {
		tool,
		projectId,
		projectName,
		childIds,
		onClose,
		onOpenTool
	}: {
		tool: ProjectTool;
		projectId: string;
		projectName: string;
		/** This project's sub-projects: a run over them is "this project and its sub-projects". */
		childIds: readonly string[];
		onClose: () => void;
		onOpenTool: (tool: ProjectTool) => void;
	} = $props();

	type Snapshot = { project: OrganizeProject; related_projects?: { id: string; name: string }[] };
	type Loaded =
		| {
				kind: 'organize';
				project: OrganizeProject;
				secondary: OrganizeProject | null;
				related: { id: string; name: string }[];
				initialRef: OrganizeRef | null;
		  }
		| { kind: 'consolidate'; view: ConsolidationRunView };
	type Load =
		| { status: 'loading' }
		| { status: 'ready'; loaded: Loaded }
		| { status: 'error'; message: string };

	let load = $state.raw<Load>({ status: 'loading' });
	let attempt = $state(0);
	let organize = $state<ReturnType<typeof OrganizeView> | null>(null);

	async function read<T>(url: string, fallback: string): Promise<T> {
		const response = await fetch(url);
		const body = await response.json().catch(() => null);
		if (!response.ok || !body?.data)
			throw new Error(body?.error?.message ?? body?.error ?? fallback);
		return body.data as T;
	}

	async function loadTool(current: ProjectTool): Promise<Loaded> {
		if (current.kind === 'consolidate') {
			const view = await read<ConsolidationRunView>(
				`/api/consolidation/runs/${encodeURIComponent(current.runId)}`,
				'Could not load this consolidation.'
			);
			return { kind: 'consolidate', view };
		}
		const snapshot = (id: string) =>
			read<Snapshot>(
				`/api/onto/organize/snapshot?project_id=${encodeURIComponent(id)}`,
				'Could not load Organize.'
			);
		const [primary, secondary] = await Promise.all([
			snapshot(projectId),
			current.withId ? snapshot(current.withId) : null
		]);
		const [kind, id] = (current.ref ?? '').split(':');
		const items =
			kind === 'document'
				? primary.project.documents
				: kind === 'task'
					? primary.project.tasks
					: [];
		const initialRef: OrganizeRef | null =
			(kind === 'document' || kind === 'task') && items.some((item) => item.id === id)
				? { kind, id: id!, project_id: projectId }
				: null;
		return {
			kind: 'organize',
			project: primary.project,
			secondary: secondary?.project ?? null,
			related: primary.related_projects ?? [],
			initialRef
		};
	}

	$effect(() => {
		void attempt;
		const current = tool;
		let live = true;
		load = { status: 'loading' };
		loadTool(current).then(
			(loaded) => {
				if (live) load = { status: 'ready', loaded };
			},
			(cause: unknown) => {
				if (live)
					load = {
						status: 'error',
						message: cause instanceof Error ? cause.message : 'This did not open.'
					};
			}
		);
		return () => {
			live = false;
		};
	});

	/** Escape and Back: Organize may ask about planned moves first. */
	export function requestClose() {
		if (organize) organize.requestClose();
		else onClose();
	}

	/** Organize has planned moves (or a request in flight) that leaving would drop. */
	export function hasPendingWork(): boolean {
		return organize?.hasPendingWork() ?? false;
	}

	/** Leaving now would drop work: ask (Organize shows its question) and say so. */
	export function blocksLeave(): boolean {
		if (!hasPendingWork()) return false;
		organize?.requestClose();
		return true;
	}

	const scopeIsFamily = $derived(
		load.status === 'ready' && load.loaded.kind === 'consolidate'
			? load.loaded.view.run.project_ids.every(
					(id) => id === projectId || childIds.includes(id)
				)
			: true
	);
</script>

<section class="tool-panel" aria-label={tool.kind === 'organize' ? 'Organize' : 'Consolidate'}>
	{#if load.status === 'ready' && load.loaded.kind === 'organize'}
		<OrganizeView
			bind:this={organize}
			project={load.loaded.project}
			secondaryProject={load.loaded.secondary}
			relatedProjects={load.loaded.related}
			initialRef={load.loaded.initialRef}
			initialHistory={tool.kind === 'organize' && tool.history}
			{onClose}
		/>
	{:else}
		<div class="mx-auto grid w-full max-w-3xl gap-6 px-4 py-6 sm:px-6">
			<header class="grid gap-2">
				<button
					type="button"
					class="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
					onclick={onClose}
				>
					<ArrowLeft class="h-4 w-4" />{projectName}
				</button>
				<h2 class="text-2xl font-semibold text-foreground">
					{#if tool.kind === 'organize'}Organize{:else if load.status === 'ready' && load.loaded.kind === 'consolidate' && load.loaded.view.run.mode === 'check'}Duplicate
						check{:else}Consolidate docs{/if}
				</h2>
			</header>
			{#if load.status === 'ready' && load.loaded.kind === 'consolidate'}
				{#key load.loaded.view.run.id}
					<ConsolidationRun
						initial={load.loaded.view}
						{projectName}
						{scopeIsFamily}
						embedded
						onOpenRun={(runId) => onOpenTool({ kind: 'consolidate', runId })}
					/>
				{/key}
			{:else if load.status === 'error'}
				<div
					class="rounded-lg border border-destructive/30 bg-destructive/10 p-4"
					role="alert"
				>
					<p class="text-sm text-foreground">{load.message}</p>
					<button
						type="button"
						class="mt-3 inline-flex items-center gap-2 text-sm font-medium underline"
						onclick={() => (attempt += 1)}
					>
						<RefreshCw class="h-4 w-4" /> Try again
					</button>
				</div>
			{:else}
				<div class="grid gap-3" aria-busy="true" aria-label="Loading">
					{#each [0, 1, 2] as index (index)}
						<div
							class="h-20 animate-pulse rounded-lg border border-border bg-muted/40 motion-reduce:animate-none"
						></div>
					{/each}
				</div>
			{/if}
		</div>
	{/if}
</section>

<style>
	.tool-panel {
		min-width: 0;
	}
</style>
