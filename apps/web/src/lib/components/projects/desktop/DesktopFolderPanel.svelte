<!-- apps/web/src/lib/components/projects/desktop/DesktopFolderPanel.svelte -->
<!--
	A folder opened in place on the Workspace grid. It unfolds under the folder's row and the
	tiles below slide down to make room, like a folder on a phone's home screen opening where it
	sits instead of covering the page. The main project is on top with its own Open; under it,
	every project inside as a tile. Picking either zooms into that project out of its tile (the
	folder stays open behind the card, so backing out lands here). Right-click or long press
	offers Move; the tiles drag like the grid's.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { slide } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import { prefersReducedMotion } from 'svelte/motion';
	import type { Attachment } from 'svelte/attachments';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { ChevronRight, X } from '$lib/icons/lucide';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import type { ProjectListSummary } from '../project-list';
	import DesktopTile from './DesktopTile.svelte';

	let {
		id,
		parent,
		inside,
		label,
		over,
		lifted,
		onOpen,
		onMenu,
		onClose
	}: {
		id: string;
		parent: ProjectListSummary;
		inside: readonly ProjectListSummary[];
		/** The spoken label a tile on the grid gets: name, activity, tasks, docs. */
		label: (project: ProjectListSummary) => string;
		over: { key: string; ok: boolean } | null;
		lifted: string | null;
		/** Open a project's card, zooming out of the element pressed. */
		onOpen: (project: ProjectListSummary, anchor: HTMLElement) => void;
		/** Move… for a project inside. */
		onMenu: (project: ProjectListSummary, anchor: HTMLElement) => void;
		onClose: () => void;
	} = $props();

	function pick(event: MouseEvent, project: ProjectListSummary) {
		// Modified clicks keep the link's own behavior (new tab, new window).
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
			return;
		event.preventDefault();
		onOpen(project, event.currentTarget as HTMLElement);
	}

	function menu(event: MouseEvent, project: ProjectListSummary) {
		event.preventDefault();
		onMenu(project, event.currentTarget as HTMLElement);
	}

	function dropClass(key: string) {
		if (over?.key !== key) return '';
		return over.ok ? 'drop-ok' : 'drop-no';
	}

	/** The little point on top sits under the folder's tile, wherever it is in its row. */
	const pointAtFolder: Attachment<HTMLElement> = (node) => {
		const place = () => {
			const grid = node.parentElement;
			const folder = grid?.querySelector<HTMLElement>(
				`[data-tile-id="${CSS.escape(parent.id)}"]`
			);
			if (!folder) return;
			const tile = folder.getBoundingClientRect();
			const box = node.getBoundingClientRect();
			node.style.setProperty(
				'--point-x',
				`${Math.round(tile.left + tile.width / 2 - box.left)}px`
			);
		};
		place();
		const observer = new ResizeObserver(place);
		observer.observe(node);
		return () => observer.disconnect();
	};

	const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
	const duration = $derived(prefersReducedMotion.current ? 0 : 320);
</script>

<section
	{id}
	class="panel"
	aria-label={parent.name}
	transition:slide={{ duration, easing: cubicOut }}
	{@attach pointAtFolder}
>
	<ErrorBoundary area="project-folder">
		<div class="inner">
			<div class="top">
				<a
					href={resolve('/projects/[id]', { id: parent.id })}
					class="main"
					data-zoom-open={parent.id}
					aria-label={`Open ${label(parent)}`}
					onclick={(event) => pick(event, parent)}
				>
					<DesktopTile project={parent} size="md" badge />
					<span class="grid min-w-0 flex-1 gap-0.5">
						<span class="truncate text-sm font-semibold text-foreground"
							>{parent.name}</span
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
				<button
					type="button"
					class="close"
					aria-label="Close {parent.name}"
					title="Close (Esc)"
					onclick={onClose}
				>
					<X class="size-4" />
				</button>
			</div>

			<p class="px-1 text-xs font-medium text-muted-foreground">
				Inside <span class="stamp">{inside.length}</span>
			</p>

			<ul class="kids" role="list">
				{#each inside as child (child.id)}
					<li class="min-w-0" {@attach staggerIn()}>
						<a
							href={resolve('/projects/[id]', { id: child.id })}
							class={[
								'kid',
								dropClass(`project:${child.id}`),
								{ lifted: lifted === `project:${child.id}` }
							]}
							draggable="false"
							data-tile-id={child.id}
							data-zoom-open={child.id}
							data-drag-kind="project"
							data-drag-id={child.id}
							data-drop-kind="project"
							data-drop-id={child.id}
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
</section>

<style>
	.panel {
		grid-column: 1 / -1;
		position: relative;
		/* Room for the point; slide animates this too, so the tiles below move with it. */
		padding-top: 9px;
	}
	.panel::before {
		content: '';
		position: absolute;
		top: 3px;
		left: calc(var(--point-x, 48px) - 7px);
		width: 14px;
		height: 14px;
		transform: rotate(45deg);
		border-radius: 3px 0 0 0;
		border-top: 1px solid hsl(var(--border));
		border-left: 1px solid hsl(var(--border));
		background: hsl(var(--card));
		z-index: 1;
	}
	.inner {
		display: grid;
		gap: 12px;
		padding: 14px;
		border-radius: 18px;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
		box-shadow: var(--shadow-ink);
	}
	.top {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.main {
		display: flex;
		min-width: 0;
		flex: 1;
		align-items: center;
		gap: 12px;
		min-height: 64px;
		padding: 8px 10px;
		border-radius: 14px;
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
		transition: background-color var(--motion-hover) var(--ease-out);
	}
	/* Darkens a step, like every other hover on the desk. */
	.main:hover {
		background: color-mix(in oklab, hsl(var(--muted)), hsl(var(--foreground)) 5%);
	}
	/* Looks like a small primary Button. It sits inside the row's link, so it can't be one. */
	.open-pill {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 2px;
		min-height: 32px;
		padding: 0 8px 0 12px;
		border-radius: 8px;
		border: 1px solid hsl(var(--accent));
		background: hsl(var(--accent));
		color: hsl(var(--accent-foreground));
		font-size: 0.875rem;
		font-weight: 500;
	}
	.close {
		display: grid;
		place-items: center;
		flex: none;
		width: 2.25rem;
		height: 2.25rem;
		border-radius: 8px;
		color: hsl(var(--muted-foreground));
		transition:
			background-color var(--motion-hover) var(--ease-out),
			color var(--motion-hover) var(--ease-out);
	}
	@media (pointer: coarse) {
		.close {
			width: 44px;
			height: 44px;
		}
	}
	.close:hover {
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
	}
	.kids {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(92px, 1fr));
		gap: 10px 6px;
	}
	/* A tile inside the folder is the grid's tile (ProjectDesktop .tile-link): same padding,
	   label, press, drop ring and fades. */
	.kid {
		display: flex;
		min-width: 0;
		flex-direction: column;
		align-items: center;
		gap: 8px;
		padding: 12px 4px 8px;
		border-radius: 12px;
		color: hsl(var(--foreground));
		-webkit-user-select: none;
		user-select: none;
		-webkit-touch-callout: none;
		transition:
			background-color var(--motion-hover) var(--ease-out),
			opacity var(--motion-hover) var(--ease-out);
	}
	.kid:hover {
		background: hsl(var(--foreground) / 0.05);
	}
	.kid:active :global(.tile) {
		transform: scale(0.94);
	}
	.kid.drop-ok {
		background: hsl(var(--accent) / var(--desk-drop-alpha));
	}
	.kid.drop-ok :global(.tile) {
		outline: 2px solid hsl(var(--accent));
		outline-offset: 3px;
		transform: scale(1.07);
	}
	.kid.drop-no {
		opacity: var(--desk-drop-no-opacity);
	}
	.kid.lifted {
		opacity: var(--desk-lifted-opacity);
	}
	.kid-label {
		max-width: 100%;
		font-size: 12px;
		line-height: 16px;
		text-align: center;
		overflow-wrap: anywhere;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}
	@media (max-width: 639px) {
		.inner {
			padding: 10px;
			border-radius: 16px;
		}
		.kids {
			grid-template-columns: repeat(4, minmax(0, 1fr));
			gap: 10px 4px;
		}
		.kid {
			gap: 6px;
			padding: 8px 2px 4px;
		}
		.kid-label {
			font-size: 11px;
			line-height: 14px;
		}
		.main {
			min-height: 56px;
		}
	}
	/* The drop ring stays; only the lift is motion. */
	@media (prefers-reduced-motion: reduce) {
		.kid.drop-ok :global(.tile) {
			transform: none;
		}
	}
</style>
