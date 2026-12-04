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
	class="view {dropClass(`project:${project.id}`)}"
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
			<div
				class="m-4 rounded-lg border border-destructive/30 bg-destructive/10 p-4"
				role="alert"
			>
				<p class="text-sm text-foreground">{load.message}</p>
				<button type="button" class="action mt-3" onclick={() => (attempt += 1)}>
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
		<button type="button" class="crumb" onclick={onCollapse}>Workspace</button>
		{#if parent}
			<span aria-hidden="true">/</span>
			<button type="button" class="crumb" onclick={() => onOpenProject(parent.id)}>
				{shortName(parent.name)}
			</button>
		{/if}
	</nav>
{/snippet}

{#snippet headerActions()}
	<!-- Phones keep the name's room: the Workspace crumb collapses, and chat is in the top bar. -->
	<span class="card-actions">
		{#if load.status === 'ready'}
			<button
				type="button"
				class="action bolt"
				onclick={() => view?.openChat()}
				title="Chat about this project"
				aria-label="Chat about {project.name}"
			>
				<img src="/brain-bolt.webp" alt="" class="h-6 w-6 rounded object-cover" />
			</button>
		{/if}
		<button
			type="button"
			class="action"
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
			<p class="hint">Drag one onto the dock to take it out or move it</p>
		{/if}
		{#each inside as child (child.id)}
			{@const cue =
				formatProjectResumeCue(child.next_step_short) ||
				formatProjectResumeCue(child.description)}
			<div
				{@attach staggerIn()}
				class="row {dropClass(`project:${child.id}`)}"
				class:lifted={lifted === `project:${child.id}`}
				data-drag-kind="project"
				data-drag-id={child.id}
				data-drop-kind="project"
				data-drop-id={child.id}
			>
				<GripVertical class="grip h-3.5 w-3.5" />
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
					class="mv"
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
			<div class="empty-drop">
				Drag a project from the dock here to nest it in {shortName(project.name)}
			</div>
		{/if}
	</div>
{/snippet}

<style>
	.view {
		min-width: 0;
		border-radius: 16px;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
		box-shadow: var(--shadow-ink);
		animation: grow 180ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	/* Arriving in a zoom, the card is already whole in the picture the zoom grows. */
	:global(html[data-zooming]) .view {
		animation: none;
	}
	@keyframes grow {
		from {
			opacity: 0;
			transform: scale(0.985);
		}
		to {
			opacity: 1;
			transform: none;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.view {
			animation: none;
		}
	}
	.view.drop-ok {
		outline: 2px dashed hsl(var(--accent));
		outline-offset: -2px;
	}
	.crumb {
		color: hsl(var(--muted-foreground));
		text-decoration: underline;
		text-decoration-color: hsl(var(--border-strong));
		text-underline-offset: 3px;
		transition: color 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.crumb:hover {
		color: hsl(var(--foreground));
	}
	.action {
		display: inline-flex;
		min-height: 2.25rem;
		align-items: center;
		gap: 8px;
		border-radius: 8px;
		border: 1px solid hsl(var(--border-strong));
		background: hsl(var(--card));
		padding: 0 12px;
		font-size: 13px;
		font-weight: 500;
		color: hsl(var(--foreground));
		white-space: nowrap;
		transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.action:hover {
		background: hsl(var(--muted));
	}
	.card-actions {
		display: contents;
	}
	@media (max-width: 639px) {
		.card-actions {
			display: none;
		}
	}
	.action.bolt {
		width: 2.25rem;
		justify-content: center;
		padding: 0;
	}
	.hint {
		padding: 4px 8px 8px;
		font-size: 12px;
		color: hsl(var(--muted-foreground));
	}
	.row {
		display: grid;
		grid-template-columns: 24px auto minmax(0, 1fr) auto;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		padding: 4px 8px;
		border-radius: 8px;
		-webkit-user-select: none;
		user-select: none;
		-webkit-touch-callout: none;
		touch-action: pan-y;
		cursor: grab;
		transition:
			background-color 140ms cubic-bezier(0.22, 1, 0.36, 1),
			opacity 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.row:hover {
		background: hsl(var(--muted));
	}
	.row :global(.grip) {
		color: hsl(var(--border-strong));
		opacity: 0;
		justify-self: center;
		transition: opacity 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.row:hover :global(.grip),
	.row:focus-within :global(.grip) {
		opacity: 1;
	}
	.row.drop-ok {
		background: hsl(var(--accent) / 0.14);
		box-shadow: inset 0 0 0 2px hsl(var(--accent));
	}
	.row.drop-no,
	.lifted {
		opacity: 0.4;
	}
	.mv {
		border-radius: 8px;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
		padding: 4px 8px;
		font-size: 12px;
		color: hsl(var(--muted-foreground));
		opacity: 0;
		transition:
			opacity 140ms cubic-bezier(0.22, 1, 0.36, 1),
			border-color 140ms cubic-bezier(0.22, 1, 0.36, 1),
			color 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.row:hover .mv,
	.row:focus-within .mv,
	.mv:focus-visible {
		opacity: 1;
	}
	.mv:hover {
		border-color: hsl(var(--border-strong));
		color: hsl(var(--foreground));
	}
	.empty-drop {
		margin: 8px 4px;
		padding: 24px 16px;
		border-radius: 8px;
		border: 1px dashed hsl(var(--border-strong));
		text-align: center;
		font-size: 13px;
		color: hsl(var(--muted-foreground));
	}
</style>
