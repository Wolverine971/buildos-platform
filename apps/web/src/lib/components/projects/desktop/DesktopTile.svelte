<!-- apps/web/src/lib/components/projects/desktop/DesktopTile.svelte -->
<!--
	Unslop pass: one bar per tile (open tasks, split by state) instead of D and T bars
	plus a red count. Softer pulse tint.

	A project drawn as a printed tile. Its color is its pulse (moving, being
	shaped, gone quiet, parked: see desktop-signals.ts). At full size it also
	carries two bars, D for documents and T for open tasks split into overdue,
	in progress, scheduled and backlog, plus a red count when tasks are overdue.
	A project that holds others gets a folder tab. Its identity is the two emojis
	picked for it (project.emoji; one at dock sizes, faded when parked), or
	its initials until it has a pick. Decorative: the caller labels the control.

	Live work sits in the corners, never in the color: top right, agents working here
	(or a solid count when some need you); bottom left, people who have the project
	open. Small tiles get one dot. See $lib/types/live-work.
-->
<script lang="ts">
	import './desktop-colors.css';
	import '$lib/components/live-work/live-work.css';
	import type { ProjectListSummary } from '../project-list';
	import { monogram, type FolderFace } from './desktop-model';
	import { getDesktopLive, getDesktopLook } from './desktop-context';
	import { TASK_BUCKETS, type TileLook } from './desktop-signals';

	type Size = 'lg' | 'md' | 'sm' | 'xs';
	const PX: Record<Size, number> = { lg: 62, md: 48, sm: 36, xs: 28 };

	let {
		project,
		inside = [],
		size = 'lg',
		bar = false,
		badge = false,
		face = null,
		look: given
	}: {
		project: Pick<ProjectListSummary, 'id' | 'name' | 'emoji'>;
		/** Sub-projects; any gives the tile a folder tab. */
		inside?: readonly ProjectListSummary[];
		size?: Size;
		/** The task bar on a mid-size tile too (the full-size tile always carries it). */
		bar?: boolean;
		/**
		 * Overdue tasks as a red count in the corner, like an app badge. Phones only: there it
		 * stands in for the task bar, which is too thin to read at that size.
		 */
		badge?: boolean;
		/** Draw the tile as a folder: this project's icon large, the projects inside around it. */
		face?: FolderFace<Pick<ProjectListSummary, 'id' | 'name' | 'emoji'>> | null;
		/** Defaults to the look ProjectDesktop computed for this project. */
		look?: TileLook;
	} = $props();

	const lookUp = getDesktopLook();
	const look = $derived(given ?? lookUp(project.id));
	const liveLookUp = getDesktopLive();
	const live = $derived(liveLookUp(project.id));
	const liveAny = $derived(
		Boolean(live && (live.working > 0 || live.needsYou > 0 || live.people.length > 0))
	);
	const folder = $derived(inside.length > 0 && !face);
	const full = $derived(!face && (size === 'lg' || (size === 'md' && bar)) && Boolean(look));
	const overdue = $derived(badge && look ? look.mix.overdue : 0);
	/** One glyph for a small icon inside a folder: its first emoji, else its first letter. */
	const miniGlyph = (item: Pick<ProjectListSummary, 'name' | 'emoji'>) =>
		item.emoji?.[0] ?? monogram(item.name).charAt(0);
	/** Two emojis read at tile sizes; the dock and pickers have room for one. */
	const glyphs = $derived.by(() => {
		const emoji = project.emoji;
		if (!emoji?.length) return null;
		return size === 'sm' || size === 'xs' ? emoji.slice(0, 1) : emoji.slice(0, 2);
	});
</script>

<span
	class="tile pulse-{face ? 'none' : (look?.pulse ?? 'none')} font-mono"
	class:folder
	class:full
	class:folder-face={Boolean(face)}
	class:has-due={overdue > 0}
	style:--size="{PX[size]}px"
	data-desk-tile={project.id}
	aria-hidden="true"
>
	{#if face}
		<span class="face-grid">
			<span class="mini lead pulse-{look?.pulse ?? 'none'}">{miniGlyph(project)}</span>
			{#each face.shown as child (child.id)}
				<span class="mini pulse-{lookUp(child.id)?.pulse ?? 'none'}"
					>{miniGlyph(child)}</span
				>
			{/each}
			{#if face.more > 0}
				<span class="mini more">+{face.more}</span>
			{/if}
		</span>
	{:else if glyphs}
		<span class="mono emoji" class:pair={glyphs.length > 1}>
			{#each glyphs as glyph, index (index)}<span>{glyph}</span>{/each}
		</span>
	{:else}
		<span class="mono">{monogram(project.name)}</span>
	{/if}
	{#if full && look}
		<span class="track">
			<span class="fill" style:width="{look.tasks * 100}%">
				{#each TASK_BUCKETS as bucket (bucket)}
					{#if look.mix[bucket] > 0}
						<span
							class="seg {bucket}"
							style:width="{(look.mix[bucket] / look.open) * 100}%"
						></span>
					{/if}
				{/each}
			</span>
		</span>
	{/if}
	{#if overdue > 0}
		<span class="due">{overdue > 99 ? '99+' : overdue}</span>
	{/if}
	{#if live && liveAny}
		{#if size === 'sm' || size === 'xs'}
			<span class="live-pip" class:need={live.needsYou > 0}></span>
		{:else}
			{#if live.needsYou > 0}
				<span class="live-mark need">{live.needsYou}</span>
			{:else if live.working > 0}
				<span class="live-mark">
					<i class="live-dot"></i>{#if live.working > 1}{live.working}{/if}
				</span>
			{/if}
			{#if live.people.length > 0}
				<span class="live-people">
					{#each live.people.slice(0, 2) as person (person.actorId)}
						<span class="face">{person.name.trim().charAt(0).toUpperCase()}</span>
					{/each}
					{#if live.people.length > 2}
						<span class="face more">+{live.people.length - 2}</span>
					{/if}
				</span>
			{/if}
		{/if}
	{/if}
</span>

<style>
	.tile {
		--c: var(--border-strong);
		--tint: 0.12;
		position: relative;
		flex: none;
		display: grid;
		place-items: center;
		width: var(--size);
		height: var(--size);
		border-radius: calc(var(--size) * 0.22);
		color: color-mix(in oklab, hsl(var(--c)) 80%, hsl(var(--foreground)));
		background-color: hsl(var(--card));
		/* A tint of the pulse color with a faint halftone, like ink pressed into paper. */
		background-image:
			radial-gradient(hsl(var(--c) / 0.12) 0.7px, transparent 0.9px),
			linear-gradient(hsl(var(--c) / var(--tint)), hsl(var(--c) / var(--tint)));
		background-size:
			4px 4px,
			auto;
		border: 1px solid hsl(var(--c) / 0.36);
		box-shadow:
			inset 0 1px 0 hsl(0 0% 100% / 0.5),
			0 1px 2px rgb(0 0 0 / 0.05);
		font-size: calc(var(--size) * 0.34);
		font-weight: 500;
		line-height: 1;
		letter-spacing: 0;
		transition:
			transform 160ms cubic-bezier(0.22, 1, 0.36, 1),
			background-color 160ms cubic-bezier(0.22, 1, 0.36, 1),
			border-color 160ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.pulse-moving {
		--c: var(--desk-moving);
	}
	.pulse-shaping {
		--c: var(--desk-shaping);
	}
	.pulse-quiet {
		--c: var(--desk-quiet);
	}
	.pulse-parked {
		--c: var(--desk-parked);
		--tint: 0.07;
		color: hsl(var(--muted-foreground));
	}
	.pulse-none {
		--tint: 0.05;
		color: hsl(var(--muted-foreground));
	}
	.full {
		grid-template-rows: minmax(0, 1fr) auto;
		place-items: stretch;
		padding: calc(var(--size) * 0.1) calc(var(--size) * 0.14) calc(var(--size) * 0.16);
		font-size: calc(var(--size) * 0.25);
	}
	.mono {
		display: grid;
		place-items: center;
	}
	/* A folder: a neutral frosted square, the main project's icon taking the top-left
	   quarter and the projects inside filling the cells around it, like a phone folder. */
	.folder-face {
		--tint: 0.08;
		padding: calc(var(--size) * 0.09);
		background-color: hsl(var(--muted));
		background-image: none;
		border-color: hsl(var(--border-strong) / 0.5);
	}
	.face-grid {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		grid-template-rows: repeat(3, minmax(0, 1fr));
		gap: calc(var(--size) * 0.05);
		width: 100%;
		height: 100%;
	}
	.mini {
		--tint: 0.18;
		display: grid;
		place-items: center;
		min-width: 0;
		border-radius: calc(var(--size) * 0.07);
		border: 1px solid hsl(var(--c) / 0.45);
		background-color: hsl(var(--card));
		background-image: linear-gradient(hsl(var(--c) / var(--tint)), hsl(var(--c) / var(--tint)));
		font-family: 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', sans-serif;
		font-size: calc(var(--size) * 0.15);
		line-height: 1;
		color: hsl(var(--foreground));
		overflow: hidden;
	}
	.mini.lead {
		grid-column: span 2;
		grid-row: span 2;
		border-radius: calc(var(--size) * 0.12);
		font-size: calc(var(--size) * 0.27);
	}
	.mini.more {
		border-color: hsl(var(--border-strong) / 0.6);
		background-image: none;
		font-family: system-ui, sans-serif;
		font-size: calc(var(--size) * 0.12);
		font-weight: 600;
		letter-spacing: -0.02em;
	}
	/* The overdue count, phones only (see the badge prop). */
	.due {
		display: none;
		position: absolute;
		top: -7px;
		right: -8px;
		place-items: center;
		min-width: 20px;
		height: 20px;
		box-sizing: border-box;
		padding: 0 5px;
		border-radius: 99px;
		border: 1.5px solid hsl(var(--background));
		background: hsl(var(--destructive));
		color: hsl(var(--destructive-foreground));
		font-family: system-ui, sans-serif;
		font-size: 11px;
		font-weight: 600;
		line-height: 1;
		font-variant-numeric: tabular-nums;
	}
	@media (max-width: 639px) {
		.due {
			display: grid;
		}
		.full {
			grid-template-rows: minmax(0, 1fr);
			padding-bottom: calc(var(--size) * 0.1);
		}
		.full .track {
			display: none;
		}
		/* The live mark gives the right corner to the overdue count. */
		.has-due .live-mark {
			right: auto;
			left: -6px;
		}
	}
	.emoji {
		grid-auto-flow: column;
		justify-content: center;
		gap: calc(var(--size) * 0.02);
		font-family: 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', sans-serif;
		font-size: calc(var(--size) * 0.5);
		letter-spacing: 0;
	}
	.emoji.pair {
		font-size: calc(var(--size) * 0.33);
	}
	.full .emoji.pair {
		font-size: calc(var(--size) * 0.33);
	}
	/* Parked work fades, emoji included, so the pulse still reads at a glance. */
	.pulse-parked .emoji {
		filter: saturate(0.5);
		opacity: 0.85;
	}
	/* Dark glyphs (🔚 🦇 🕴️) vanish on dark tiles without a faint light edge. */
	:global(.dark) .emoji {
		filter: drop-shadow(0 0 1px hsl(0 0% 100% / 0.2));
	}
	:global(.dark) .pulse-parked .emoji {
		filter: saturate(0.5) drop-shadow(0 0 1px hsl(0 0% 100% / 0.18));
	}
	.track {
		display: block;
		height: 4px;
		border-radius: 99px;
		background: hsl(var(--foreground) / 0.1);
		overflow: hidden;
	}
	.fill {
		display: flex;
		height: 100%;
		border-radius: 99px;
		overflow: hidden;
	}
	.seg {
		display: block;
		height: 100%;
	}
	.seg.overdue {
		background: hsl(var(--desk-overdue));
	}
	.seg.in_progress {
		background: hsl(var(--desk-in-progress));
	}
	.seg.scheduled {
		background: hsl(var(--desk-scheduled));
	}
	.seg.backlog {
		background: hsl(var(--desk-backlog));
	}
	.folder::before {
		content: '';
		position: absolute;
		left: 10%;
		top: calc(var(--size) * -0.11);
		width: 40%;
		height: calc(var(--size) * 0.12);
		border: 1px solid hsl(var(--c) / 0.36);
		border-bottom: 0;
		border-radius: 5px 5px 0 0;
		background: hsl(var(--card));
		background-image: linear-gradient(hsl(var(--c) / 0.16), hsl(var(--c) / 0.16));
	}
	/* Live work: always the accent, always in a corner, so it never reads as a pulse color. */
	.live-mark {
		position: absolute;
		top: -6px;
		right: -6px;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 4px;
		min-width: 18px;
		height: 18px;
		padding: 0 5px;
		border-radius: 99px;
		border: 1.5px solid hsl(var(--accent));
		background: hsl(var(--background));
		color: hsl(var(--accent));
		font-size: 10.5px;
		font-weight: 500;
		line-height: 1;
		font-variant-numeric: tabular-nums;
	}
	.live-mark.need {
		background: hsl(var(--accent));
		color: hsl(var(--accent-foreground));
	}
	.live-mark :global(.live-dot) {
		width: 6px;
		height: 6px;
	}
	.live-mark :global(.live-dot)::after {
		inset: -3px;
	}
	.live-people {
		position: absolute;
		bottom: -6px;
		left: -6px;
		display: flex;
	}
	.face {
		display: grid;
		place-items: center;
		width: 18px;
		height: 18px;
		border-radius: 99px;
		border: 1.5px solid hsl(var(--background));
		background: hsl(var(--foreground));
		color: hsl(var(--background));
		font-family: system-ui, sans-serif;
		font-size: 9.5px;
		font-weight: 600;
		line-height: 1;
	}
	.face + .face {
		margin-left: -6px;
	}
	.face.more {
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
	}
	.live-pip {
		position: absolute;
		top: -3px;
		right: -3px;
		width: 8px;
		height: 8px;
		border-radius: 99px;
		border: 1.5px solid hsl(var(--background));
		background: hsl(var(--accent));
		box-sizing: content-box;
	}
	:global(.dark) .tile {
		box-shadow:
			inset 0 1px 0 hsl(0 0% 100% / 0.06),
			var(--shadow-ink);
	}
	@media (prefers-reduced-motion: reduce) {
		.tile {
			transition: none;
		}
	}
</style>
