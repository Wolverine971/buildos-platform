<!-- apps/web/src/lib/components/projects/desktop/DesktopFolderSheet.svelte -->
<!--
	A folder opened from the Workspace grid, like a folder on a phone's home screen: the main
	project on top with its own Open button, then every project inside as a tile. Picking
	either opens that project's card; a right-click (or long press) offers Move.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { ChevronRight } from '$lib/icons/lucide';
	import Modal from '$lib/components/ui/Modal.svelte';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import type { ProjectListSummary } from '../project-list';
	import DesktopTile from './DesktopTile.svelte';

	let {
		parent,
		inside,
		label,
		onOpen,
		onMenu,
		onClose
	}: {
		parent: ProjectListSummary;
		inside: readonly ProjectListSummary[];
		/** The spoken label a tile on the grid gets: name, activity, tasks, docs. */
		label: (project: ProjectListSummary) => string;
		onOpen: (project: ProjectListSummary) => void;
		/** Move… for a project inside (the sheet closes first so the picker isn't under it). */
		onMenu: (project: ProjectListSummary) => void;
		onClose: () => void;
	} = $props();

	let isOpen = $state(true);

	function pick(event: MouseEvent, project: ProjectListSummary) {
		// Modified clicks keep the link's own behavior (new tab, new window).
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
			return;
		event.preventDefault();
		onOpen(project);
	}

	function menu(event: MouseEvent, project: ProjectListSummary) {
		event.preventDefault();
		onMenu(project);
	}

	const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
</script>

<Modal bind:isOpen {onClose} title={parent.name} size="sm" customClasses="folder-sheet">
	<ErrorBoundary area="project-folder">
		<div class="grid gap-4 p-4 sm:p-5">
			<a
				href={resolve('/projects/[id]', { id: parent.id })}
				class="main pressable"
				aria-label={`Open ${label(parent)}`}
				onclick={(event) => pick(event, parent)}
			>
				<DesktopTile project={parent} size="md" badge />
				<span class="grid min-w-0 flex-1 gap-0.5">
					<span class="truncate text-sm font-semibold text-foreground">{parent.name}</span
					>
					<span class="truncate text-xs text-muted-foreground">
						Main project · {count(parent.task_count, 'task', 'tasks')} · {count(
							parent.document_count,
							'doc',
							'docs'
						)}
					</span>
				</span>
				<span class="open-pill">
					Open<ChevronRight class="size-3.5" aria-hidden="true" />
				</span>
			</a>

			<p class="text-xs font-medium text-muted-foreground">
				Inside <span class="font-mono tabular-nums">{inside.length}</span>
			</p>

			<ul class="kids" role="list">
				{#each inside as child (child.id)}
					<li class="min-w-0">
						<a
							href={resolve('/projects/[id]', { id: child.id })}
							class="kid"
							aria-label={label(child)}
							onclick={(event) => pick(event, child)}
							oncontextmenu={(event) => menu(event, child)}
						>
							<DesktopTile project={child} badge />
							<span class="kid-label">{child.name}</span>
						</a>
					</li>
				{/each}
			</ul>
		</div>
	</ErrorBoundary>
</Modal>

<style>
	.main {
		display: flex;
		align-items: center;
		gap: 12px;
		min-height: 64px;
		padding: 10px;
		border-radius: 14px;
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
		transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.main:hover {
		background: hsl(var(--muted) / 0.7);
	}
	.main:focus-visible,
	.kid:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
	}
	.open-pill {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 2px;
		min-height: 32px;
		padding: 0 10px 0 14px;
		border-radius: 99px;
		background: hsl(var(--accent));
		color: hsl(var(--accent-foreground));
		font-size: 13px;
		font-weight: 600;
	}
	.kids {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(76px, 1fr));
		gap: 14px 6px;
	}
	.kid {
		display: flex;
		min-width: 0;
		flex-direction: column;
		align-items: center;
		gap: 7px;
		padding: 8px 2px 4px;
		border-radius: 12px;
		color: hsl(var(--foreground));
		-webkit-touch-callout: none;
		transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.kid:hover {
		background: hsl(var(--foreground) / 0.05);
	}
	.kid-label {
		max-width: 100%;
		font-size: 12px;
		line-height: 15px;
		text-align: center;
		overflow-wrap: anywhere;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}
	@media (prefers-reduced-motion: reduce) {
		.main,
		.kid {
			transition: none;
		}
	}
</style>
