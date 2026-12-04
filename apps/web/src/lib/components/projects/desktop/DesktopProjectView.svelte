<!-- apps/web/src/lib/components/projects/desktop/DesktopProjectView.svelte -->
<!--
	A project opened on the /projects desktop: the whole project view (Overview, Tasks as a
	board or list, Docs, Activity, Mentioned, and the header's status, emoji, live work,
	calendar, Share and ⋯ menu), inside the card's frame. The card adds where the project
	lives (Workspace / Parent), the chat button, Collapse, and its sub-projects as the last
	tab, where they can still be dragged out to the dock.

	The view's reader follows the desktop's (`?open=kind:id`, Back closes it), and the
	desktop asks `handleKey` first for Escape and the reader's keys.
-->
<script lang="ts">
	import { staggerIn } from '$lib/attachments/stagger-in';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import ProjectJoinArrival from '$lib/components/people/ProjectJoinArrival.svelte';
	import ProjectWorkspace from '$lib/components/project/workspace/ProjectWorkspace.svelte';
	import {
		takeProjectWorkspaceData,
		type ProjectWorkspaceData
	} from '$lib/components/project/workspace/workspace-data';
	import { GripVertical, Minimize2, RefreshCw } from '$lib/icons/lucide';
	import { formatProjectResumeCue, type ProjectListSummary } from '../project-list';
	import './desktop-colors.css';
	import './desktop-card.css';
	import DesktopTile from './DesktopTile.svelte';
	import DesktopKey from './DesktopKey.svelte';
	import { shortName } from './desktop-model';
	import type { DesktopItem } from './desktop-rules';
	import type { ReaderItem } from './reader-model';
	import { clearCardArrival } from './card-arrival';
	import { onDestroy, untrack } from 'svelte';

	let {
		project,
		parent,
		inside,
		canHold,
		over,
		lifted,
		reader,
		onOpenItem,
		onCloseItem,
		onCollapse,
		onOpenProject,
		onMove
	}: {
		project: ProjectListSummary;
		parent: ProjectListSummary | null;
		inside: readonly ProjectListSummary[];
		/** Only top-level projects hold others. */
		canHold: boolean;
		over: { key: string; ok: boolean } | null;
		lifted: string | null;
		/** The doc, task or goal open in the reader (the desktop's shallow history). */
		reader: ReaderItem | null;
		onOpenItem: (item: ReaderItem) => void;
		onCloseItem: () => void;
		onCollapse: () => void;
		onOpenProject: (projectId: string) => void;
		onMove: (item: DesktopItem, anchor: HTMLElement) => void;
	} = $props();

	type Load =
		| { status: 'loading' }
		| { status: 'ready'; data: ProjectWorkspaceData }
		| { status: 'error'; message: string };
	// Reads started when the tile was pressed are usually in by now: the card's first frame is
	// the project itself, which is what the zoom into it captures.
	let reads = untrack(() => takeProjectWorkspaceData(project.id));
	let load = $state.raw<Load>(
		untrack(() =>
			reads.value ? { status: 'ready', data: reads.value } : { status: 'loading' }
		)
	);
	let attempt = $state(0);
	let view = $state<ReturnType<typeof ProjectWorkspace> | null>(null);

	// The desktop remounts this per project ({#key}); a retry reads again.
	$effect(() => {
		const tries = attempt;
		let live = true;
		untrack(() => {
			if (tries > 0) {
				reads = takeProjectWorkspaceData(project.id);
				load = { status: 'loading' };
			}
			if (reads.value) {
				if (load.status !== 'ready') load = { status: 'ready', data: reads.value };
				return;
			}
			reads.promise.then(
				(data) => {
					if (live) load = { status: 'ready', data };
				},
				(cause: unknown) => {
					if (live)
						load = {
							status: 'error',
							message:
								cause instanceof Error
									? cause.message
									: 'This project could not be opened.'
						};
				}
			);
		});
		return () => {
			live = false;
		};
	});

	// Keyed per project; the id is read once, as the prop is gone by the time this goes.
	const projectId = untrack(() => project.id);
	onDestroy(() => clearCardArrival(projectId));

	export function handleKey(event: KeyboardEvent): boolean {
		return view?.handleKey(event) ?? false;
	}

	/** A link's extras for this open project (a tab, an editor, Organize, a run). */
	export function arrive(params: URLSearchParams) {
		view?.arrive(params);
	}

	function dropClass(key: string) {
		if (over?.key !== key) return '';
		return over.ok ? 'drop-ok' : 'drop-no';
	}
</script>

<article
	class="dk-card-shell {dropClass(`project:${project.id}`)}"
	data-drop-kind="project"
	data-drop-id={project.id}
	aria-label={project.name}
>
	{#if load.status === 'ready'}
		<!-- Arriving from an invite (`?joined=1`): the welcome and the push offer. -->
		<ProjectJoinArrival
			projectId={project.id}
			projectName={project.name}
			isAuthenticated={load.data.access.isAuthenticated}
			inCard
		/>
		<ErrorBoundary area="desktop-project-view" context={{ projectId: project.id }}>
			<ProjectWorkspace
				bind:this={view}
				data={load.data}
				embedded={{
					reader,
					onOpenItem,
					onCloseItem,
					onMoveItem: (item, anchor) => onMove({ ...item, projectId: project.id }, anchor)
				}}
				{crumb}
				{headerActions}
				nested={canHold ? nested : undefined}
				nestedCount={inside.length}
			/>
		</ErrorBoundary>
	{:else}
		<!-- The tile's own name and place paint at once; the project's reads follow. -->
		<header class="grid gap-3 px-4 py-4 sm:px-5">
			{@render crumb()}
			<div class="flex items-center gap-3">
				<span class="inline-flex" data-desk-tile={project.id} data-desk-tile-role="header">
					<DesktopTile {project} size="md" />
				</span>
				<h2 class="min-w-0 flex-1 truncate text-xl font-medium leading-tight">
					{project.name}
				</h2>
				{@render headerActions()}
			</div>
		</header>
		{#if load.status === 'error'}
			<div class="dk-alert m-4" role="alert">
				<p>{load.message}</p>
				<button type="button" class="dk-action" onclick={() => (attempt += 1)}>
					<RefreshCw class="h-4 w-4" /> Try again
				</button>
			</div>
		{:else}
			<div class="grid gap-3 px-4 pb-5 sm:px-5" aria-busy="true" aria-label="Loading project">
				{#each [0, 1, 2] as index (index)}
					<div
						class="h-24 animate-pulse rounded-lg border border-border bg-muted/40 motion-reduce:animate-none"
					></div>
				{/each}
			</div>
		{/if}
	{/if}
</article>

{#snippet crumb()}
	<nav
		class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
		aria-label="Where this project lives"
	>
		<button type="button" class="dk-crumb" onclick={onCollapse}>Workspace</button>
		{#if parent}
			<span aria-hidden="true">/</span>
			<button type="button" class="dk-crumb" onclick={() => onOpenProject(parent.id)}>
				{shortName(parent.name)}
			</button>
		{/if}
	</nav>
{/snippet}

{#snippet headerActions()}
	<!-- The chat bolt is how you chat about this project (the top bar has no chat button).
	     Phones keep the name's room: the bolt stays as a plain icon, Collapse goes (the
	     Workspace crumb takes you back). -->
	<span class="card-actions">
		{#if load.status === 'ready'}
			<button
				type="button"
				class="dk-action dk-action-icon card-chat"
				onclick={() => view?.openChat()}
				title="Chat about this project"
				aria-label="Chat about {project.name}"
			>
				<img src="/brain-bolt.webp" alt="" class="h-6 w-6 rounded object-cover" />
			</button>
		{/if}
		<button
			type="button"
			class="dk-action card-collapse"
			onclick={onCollapse}
			aria-label="Collapse and go back to your Workspace"
		>
			<Minimize2 class="h-4 w-4" />
			<span class="hidden sm:inline">Collapse</span>
		</button>
	</span>
{/snippet}

{#snippet nested()}
	<div class="mx-auto max-w-3xl py-2">
		{#if inside.length}
			<p class="dk-hint">Drag one onto the dock to take it out or move it</p>
		{/if}
		{#each inside as child (child.id)}
			{@const cue =
				formatProjectResumeCue(child.next_step_short) ||
				formatProjectResumeCue(child.description)}
			<div
				{@attach staggerIn()}
				class="dk-row {dropClass(`project:${child.id}`)}"
				class:lifted={lifted === `project:${child.id}`}
				data-drag-kind="project"
				data-drag-id={child.id}
				data-drop-kind="project"
				data-drop-id={child.id}
			>
				<GripVertical class="dk-grip h-3.5 w-3.5" />
				<DesktopTile project={child} />
				<button
					type="button"
					class="min-w-0 text-left"
					draggable="false"
					data-zoom-open={child.id}
					onclick={() => onOpenProject(child.id)}
				>
					<span class="block truncate text-sm text-foreground">{child.name}</span>
					<span class="block truncate text-xs text-muted-foreground">
						{cue || 'No next step yet'}
					</span>
				</button>
				<button
					type="button"
					class="dk-mv"
					data-nodrag
					onclick={(event) =>
						onMove({ kind: 'project', id: child.id }, event.currentTarget)}
				>
					Move
				</button>
			</div>
		{/each}
		{#if inside.length}
			<div class="border-t border-border px-2 pt-3"><DesktopKey /></div>
		{/if}
		{#if !inside.length || lifted?.startsWith('project:')}
			<div class="dk-empty-drop">
				Drag a project from the dock here to nest it in {shortName(project.name)}
			</div>
		{/if}
	</div>
{/snippet}

<style>
	/* The frame, crumbs, buttons and nested rows are shared with the Workspace card
	   (desktop-card.css). */
	.card-actions {
		display: contents;
	}
	/* Kept on the 639px line of the project view's own header (ProjectWorkspace). */
	@media (max-width: 639px) {
		.card-collapse {
			display: none;
		}
		/* A plain icon like the header's other phone buttons, not a raised key. */
		.card-chat {
			border-color: transparent;
			background: none;
		}
	}
</style>
