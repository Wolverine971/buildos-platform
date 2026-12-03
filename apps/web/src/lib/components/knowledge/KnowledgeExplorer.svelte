<!-- apps/web/src/lib/components/knowledge/KnowledgeExplorer.svelte -->
<!--
	The explorer (tasker 174, follow-on 2): one thing in the middle and everything tied to it
	drawn around it. People, organizations and places fan out to the left, the work (projects,
	tasks, documents) to the right. Every box is a link that puts that thing in the middle, so
	Back, Forward, cmd-click and "copy link" all work and the server composes each answer.

	Two forms from one set of elements. On wide screens it is a mind map: boxes are placed by
	explore-layout.ts and joined with curved lines, and the whole drawing scales down to fit its
	container. When it would have to shrink past readable (or on a phone) the same elements stack
	as a list: the middle as a card, then each group as a section. Reading order is the same in
	both: the middle, the left groups, the right groups, each heading before its items.

	Kept while you click around (not across reloads): the trail of where you came from and
	which kinds are switched off. How many items a group shows starts over with each new middle.

	Words come from the server (label, note, count_label, kind_label, open_label, notes); this
	component only adds the counts' formatting and the controls' own copy.
-->
<script lang="ts">
	import { tick } from 'svelte';
	import type { Attachment } from 'svelte/attachments';
	import { prefersReducedMotion } from 'svelte/motion';
	import { SvelteSet } from 'svelte/reactivity';
	import { afterNavigate } from '$app/navigation';
	import { navigating, page } from '$app/state';
	import { elementWidth } from '$lib/attachments/element-width';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { ArrowUpRight, Loader2 } from '$lib/icons/lucide';
	import {
		exploreHref,
		type ExploreItem,
		type ExploreKind,
		type ExplorePayload
	} from './explore-types';
	import {
		EXPLORE_KIND_LABEL,
		EXPLORE_MARK_CLASS,
		EXPLORE_MIN_SCALE,
		EXPLORE_PROJECT_GROUPS,
		EXPLORE_WIDTH,
		exploreKindsPresent,
		exploreLayout,
		exploreNumber,
		exploreSummary,
		exploreTrail,
		type ExploreLaidGroup,
		type ExploreMoreProjectsBox,
		type ExploreRect,
		type ExploreStop
	} from './explore-layout';

	let { explore }: { explore: ExplorePayload } = $props();

	const uid = $props.id();

	/** The explorer's own element, for scrolling back to its top after a click. */
	let root: HTMLElement | undefined;
	const holdRoot: Attachment<HTMLElement> = (node) => {
		root = node;
		return () => {
			root = undefined;
		};
	};
	/** The middle's name, where the keyboard lands after a click to a new middle. */
	let middle: HTMLElement | undefined;
	const holdMiddle: Attachment<HTMLElement> = (node) => {
		middle = node;
		return () => {
			middle = undefined;
		};
	};

	const center = $derived(explore.center);
	const centerKey = $derived(`${center.kind}:${center.id}`);

	/** Kinds switched off under "Show". Kept while clicking from one middle to the next. */
	const hiddenKinds = new SvelteSet<ExploreKind>();

	/** What "+N more" has opened, for one middle. A new middle starts over. */
	let revealed = $state.raw<{
		for: string;
		shown: Record<string, number>;
		projectGroups: number;
	}>({ for: '', shown: {}, projectGroups: EXPLORE_PROJECT_GROUPS });
	const shown = $derived(revealed.for === centerKey ? revealed.shown : {});
	const projectGroups = $derived(
		revealed.for === centerKey ? revealed.projectGroups : EXPLORE_PROJECT_GROUPS
	);

	const layout = $derived(exploreLayout(explore.groups, { shown, hiddenKinds, projectGroups }));
	const summary = $derived(exploreSummary(explore));
	const kinds = $derived(exploreKindsPresent(explore.groups));
	const nothingTied = $derived(!explore.groups.some((group) => group.items.length || group.head));
	const allHidden = $derived(!nothingTied && layout.left.length + layout.right.length === 0);

	/**
	 * Where you came from this session. Names come from answers already seen, never the URL.
	 * `stops` is plain memory, not state: each new middle extends it as the trail is worked
	 * out, and exploreTrail hands back the same list when the middle has not changed, so
	 * working it out twice is harmless.
	 */
	let stops: readonly ExploreStop[] = [];
	const trail = $derived.by(() => (stops = exploreTrail(stops, center)));

	/**
	 * The container's width once measured. Until then (the server-drawn page) CSS picks map or
	 * list, and the map's scale, from the screen width.
	 */
	let width = $state<number | null>(null);
	const scale = $derived(width === null ? 1 : Math.min(1, width / EXPLORE_WIDTH));
	const form = $derived(width === null ? 'auto' : scale < EXPLORE_MIN_SCALE ? 'list' : 'map');

	/** Another middle is on its way: keep the drawing, dimmed. */
	const loading = $derived(navigating.to?.url.pathname === page.url.pathname);

	afterNavigate((navigation) => {
		// Back and Forward return to where the page was scrolled; arriving from another page
		// already starts at the top. Only a click from one middle to the next needs this.
		if (navigation.type !== 'link' && navigation.type !== 'goto') return;
		if (navigation.from?.url.pathname !== navigation.to?.url.pathname) return;
		// The box that was clicked is gone. Put the keyboard on the new middle, so the next Tab
		// goes into its groups instead of starting over at the top of the page. (A pick from
		// the search box leaves the keyboard in the search box.)
		if (navigation.type === 'link') middle?.focus({ preventScroll: true });
		if (!root || root.getBoundingClientRect().top >= 0) return;
		root.scrollIntoView({
			block: 'start',
			behavior: prefersReducedMotion.current ? 'auto' : 'smooth'
		});
	});

	function toggleKind(kind: ExploreKind) {
		if (!hiddenKinds.delete(kind)) hiddenKinds.add(kind);
	}

	const boxId = (key: string) => `${uid}-${key}`;

	/** Show more of a group, then put the keyboard on the first newly shown item. */
	async function showMore(group: ExploreLaidGroup, next: number) {
		const firstNew = group.items.length;
		revealed = { for: centerKey, shown: { ...shown, [group.key]: next }, projectGroups };
		await tick();
		const now = [...layout.left, ...layout.right].find((entry) => entry.key === group.key);
		const target = now?.items[firstNew];
		if (target) document.getElementById(boxId(target.key))?.focus();
	}

	async function showMoreProjects(box: ExploreMoreProjectsBox) {
		const before = layout.right.map((group) => group.key);
		revealed = { for: centerKey, shown, projectGroups: box.next };
		await tick();
		const added = layout.right.find((group) => !before.includes(group.key));
		if (added) document.getElementById(boxId(added.heading.key))?.focus();
	}

	/** Where a box sits on the map. The list form ignores these. */
	const place = (rect: ExploreRect) => `--x:${rect.x}px;--y:${rect.y}px;--w:${rect.w}px`;

	function itemTitle(item: ExploreItem): string {
		return [
			item.name,
			EXPLORE_KIND_LABEL[item.kind].one + (item.done ? ' · Done' : ''),
			item.note,
			item.count_label
		]
			.filter(Boolean)
			.join('\n');
	}

	const chip =
		'inline-flex min-h-8 max-w-[14rem] items-center gap-1.5 rounded-full border px-2.5 text-xs pressable focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
</script>

{#snippet mark(kind: ExploreKind, extra = '')}
	<span class="shrink-0 {EXPLORE_MARK_CLASS[kind]} {extra}" aria-hidden="true"></span>
{/snippet}

{#snippet group(entry: ExploreLaidGroup)}
	<div class="group">
		<h3 class="heading placed" style={place(entry.heading.rect)} {@attach staggerIn()}>
			{#if entry.head}
				<a
					id={boxId(entry.heading.key)}
					href={exploreHref(entry.head.kind, entry.head.id)}
					data-sveltekit-noscroll
					data-sveltekit-keepfocus
					class="heading-box heading-link"
					title={`${entry.head.name}\n${EXPLORE_KIND_LABEL[entry.head.kind].one}`}
				>
					{@render mark(entry.head.kind)}
					<span class="heading-label">{entry.label}</span>
					{#if entry.heading.count !== null}
						<span class="count stamp">{exploreNumber(entry.heading.count)}</span>
					{/if}
				</a>
			{:else}
				<span class="heading-box" title={entry.label}>
					<span class="heading-label">{entry.label}</span>
					{#if entry.heading.count !== null}
						<span class="count stamp">{exploreNumber(entry.heading.count)}</span>
					{/if}
				</span>
			{/if}
		</h3>
		{#if entry.items.length || entry.tail}
			<ul class="rows" aria-label={entry.label}>
				{#each entry.items as box (box.key)}
					{@const item = box.item}
					<li class="placed" style={place(box.rect)} {@attach staggerIn()}>
						<a
							id={boxId(box.key)}
							href={exploreHref(item.kind, item.id)}
							data-sveltekit-noscroll
							data-sveltekit-keepfocus
							class="box"
							data-kind={item.kind}
							data-done={item.done ? '' : undefined}
							title={itemTitle(item)}
						>
							{@render mark(item.kind)}
							<span class="text">
								<span class="name">{item.name}</span>
								{#if item.done}<span class="sr-only">(done)</span>{/if}
								{#if item.note}<span class="note">{item.note}</span>{/if}
							</span>
							{#if item.count}
								{#if item.count_label}
									<span
										class="count stamp"
										title={item.count_label}
										aria-hidden="true">{exploreNumber(item.count)}</span
									>
									<span class="sr-only">{item.count_label}</span>
								{:else}
									<span class="count stamp">{exploreNumber(item.count)}</span>
								{/if}
							{/if}
						</a>
					</li>
				{/each}
				{#if entry.tail}
					<li class="placed" style={place(entry.tail.rect)}>
						{#if entry.tail.type === 'more-items'}
							{@const next = entry.tail.next}
							<button
								type="button"
								class="box more"
								onclick={() => showMore(entry, next)}
							>
								{entry.tail.label}<span class="sr-only"> in {entry.label}</span>
							</button>
						{:else}
							<p class="rest" title={entry.tail.label}>{entry.tail.label}</p>
						{/if}
					</li>
				{/if}
			</ul>
		{/if}
	</div>
{/snippet}

<section
	{@attach holdRoot}
	class="explorer scroll-mt-20"
	data-form={form}
	aria-label="Everything tied to {center.name}"
>
	<div class="space-y-2.5">
		<nav class="flex items-center gap-1.5" aria-label="Where you came from">
			<span class="micro-label mr-1" aria-hidden="true">Trail</span>
			<ol class="flex min-w-0 flex-wrap items-center gap-1.5">
				{#each trail as stop, index (`${stop.kind}:${stop.id}`)}
					<li class="flex min-w-0 items-center gap-1.5">
						{#if index > 0}
							<span class="text-xs text-muted-foreground" aria-hidden="true">›</span>
						{/if}
						{#if index === trail.length - 1}
							<span
								class="{chip} border-accent bg-muted font-medium text-foreground"
								aria-current="page"
								title={stop.name}
							>
								{@render mark(stop.kind)}
								<span class="truncate">{stop.name}</span>
							</span>
						{:else}
							<a
								href={exploreHref(stop.kind, stop.id)}
								data-sveltekit-noscroll
								data-sveltekit-keepfocus
								class="{chip} border-border bg-card text-muted-foreground hover:border-accent hover:text-foreground"
								title={stop.name}
							>
								{@render mark(stop.kind)}
								<span class="truncate">{stop.name}</span>
							</a>
						{/if}
					</li>
				{/each}
			</ol>
		</nav>

		{#if kinds.length}
			<div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="Show">
				<span class="micro-label mr-1" aria-hidden="true">Show</span>
				{#each kinds as kind (kind)}
					{@const on = !hiddenKinds.has(kind)}
					<button
						type="button"
						class="{chip} {on
							? 'border-accent/60 bg-muted text-foreground'
							: 'border-dashed border-border bg-transparent text-muted-foreground hover:text-foreground'}"
						aria-pressed={on}
						onclick={() => toggleKind(kind)}
					>
						{@render mark(kind, on ? '' : 'opacity-40')}
						{EXPLORE_KIND_LABEL[kind].many}
					</button>
				{/each}
			</div>
		{/if}

		<p class="text-sm text-muted-foreground">
			<strong class="font-semibold text-foreground">{center.name}</strong>
			{summary.text}
		</p>
		{#each explore.notes as note, index (index)}
			<p class="text-xs text-muted-foreground">{note}</p>
		{/each}
	</div>

	<div
		class="fit"
		style:--map-w="{layout.width}px"
		style:--map-h="{layout.height}px"
		style:--fit={width === null ? null : scale}
		{@attach elementWidth((measured) => (width = measured))}
	>
		<div class="map">
			<div
				class="center placed tx tx-frame tx-weak"
				style="{place(layout.center)};--mid:{layout.center.y + layout.center.h / 2}px"
				aria-busy={loading}
			>
				<!-- Hung above the box, so the box does not change size while it shows. -->
				{#if loading}
					<p class="loading-mark" role="status">
						<Loader2
							class="h-3 w-3 animate-spin motion-reduce:animate-none"
							aria-hidden="true"
						/> Loading…
					</p>
				{/if}
				<p class="micro-label">
					{center.kind_label}{center.is_self ? ' · you' : ''}{center.done
						? ' · done'
						: ''}
				</p>
				<h2
					class="center-name"
					data-done={center.done ? '' : undefined}
					title={center.name}
					tabindex="-1"
					{@attach holdMiddle}
				>
					{center.name}
				</h2>
				{#if center.href}
					<a href={center.href} class="center-open">
						{center.open_label}
						<ArrowUpRight class="h-3.5 w-3.5" aria-hidden="true" />
					</a>
				{/if}
			</div>

			<div class="around" data-loading={loading ? '' : undefined}>
				<svg
					class="wires"
					width={layout.width}
					height={layout.height}
					viewBox="0 0 {layout.width} {layout.height}"
					aria-hidden="true"
					focusable="false"
				>
					{#each layout.paths as path (path.key)}
						<path d={path.d} />
					{/each}
				</svg>

				<!-- A new middle draws every box afresh, so they all fill in one by one. -->
				{#key centerKey}
					{#each layout.left as entry (entry.key)}
						{@render group(entry)}
					{/each}
					{#each layout.right as entry (entry.key)}
						{@render group(entry)}
					{/each}
					{#if layout.moreProjects}
						{@const more = layout.moreProjects}
						<div class="group placed" style={place(more.rect)}>
							<button
								type="button"
								class="box more"
								onclick={() => showMoreProjects(more)}
							>
								{more.label}
							</button>
						</div>
					{/if}
				{/key}
			</div>
		</div>
	</div>

	{#if nothingTied}
		<div class="mt-4 text-center">
			<p class="text-sm text-foreground">Nothing is tied to {center.name} yet.</p>
			<p class="mt-1 text-xs text-muted-foreground">
				Names in your tasks and documents show up here once they are saved.
			</p>
		</div>
	{:else if allHidden}
		<div class="mt-4 text-center">
			<p class="text-sm text-foreground">Everything here is switched off.</p>
			<p class="mt-1 text-xs text-muted-foreground">
				Turn a kind back on under Show to see it again.
			</p>
		</div>
	{/if}
</section>

<style>
	/* ---------- The list form: the default, and what phones get ---------- */

	.fit {
		margin-top: 1rem;
	}

	.wires {
		display: none;
	}

	.center {
		border: 2px solid hsl(var(--accent));
		border-radius: 0.75rem;
		background: hsl(var(--muted));
		padding: 0.625rem 0.75rem;
		box-shadow: var(--shadow-ink);
	}

	.loading-mark {
		position: absolute;
		bottom: 100%;
		left: 0;
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
		margin: 0 0 3px;
		color: hsl(var(--muted-foreground));
		font-size: 0.6875rem;
		line-height: 1;
		white-space: nowrap;
	}

	.center-name {
		margin: 0.125rem 0 0;
		color: hsl(var(--foreground));
		font-size: 1.0625rem;
		font-weight: 600;
		line-height: 1.3;
		overflow-wrap: anywhere;
	}

	.center-name:focus-visible {
		border-radius: 0.25rem;
	}

	.center-name[data-done] {
		color: hsl(var(--muted-foreground));
		text-decoration: line-through;
	}

	.center-open {
		display: inline-flex;
		align-items: center;
		gap: 0.125rem;
		margin-top: 0.25rem;
		border-radius: 0.25rem;
		color: hsl(var(--accent));
		font-size: 0.75rem;
		font-weight: 500;
	}

	.center-open:hover {
		text-decoration: underline;
	}

	.around {
		transition: opacity 150ms ease;
	}

	.around[data-loading] {
		opacity: 0.55;
	}

	.group {
		margin-top: 1.25rem;
	}

	.heading {
		margin: 0 0 0.375rem;
		font-size: 0.8125rem;
		font-weight: 500;
	}

	.heading-box {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-height: 1.75rem;
		padding: 0 0.25rem;
		color: hsl(var(--muted-foreground));
	}

	.heading-link {
		min-height: 2.75rem;
		padding: 0.375rem 0.75rem;
		border: 1px solid hsl(var(--border));
		border-radius: 0.5rem;
		background: hsl(var(--card));
		color: hsl(var(--foreground));
		transition:
			border-color 100ms ease,
			background-color 100ms ease;
	}

	.heading-label {
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.rows {
		display: grid;
		gap: 0.375rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.box {
		display: flex;
		align-items: center;
		gap: 0.625rem;
		width: 100%;
		min-height: 2.75rem;
		padding: 0.375rem 0.75rem;
		border: 1px solid hsl(var(--border));
		border-radius: 0.5rem;
		background: hsl(var(--card));
		color: hsl(var(--foreground));
		font-size: 0.875rem;
		line-height: 1.3;
		text-align: left;
		transition:
			border-color 100ms ease,
			background-color 100ms ease;
	}

	.box:hover,
	.heading-link:hover {
		border-color: hsl(var(--accent));
		background: hsl(var(--muted));
	}

	.box:focus-visible,
	.heading-link:focus-visible,
	.center-open:focus-visible,
	.center-name:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 1px;
	}

	.text {
		display: flex;
		flex: 1 1 auto;
		flex-direction: column;
		min-width: 0;
	}

	.name {
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.note {
		min-width: 0;
		color: hsl(var(--muted-foreground));
		font-size: 0.75rem;
	}

	.count {
		flex: none;
		margin-left: auto;
		color: hsl(var(--muted-foreground));
		font-size: 0.6875rem;
	}

	.box[data-done] .name {
		color: hsl(var(--muted-foreground));
		text-decoration: line-through;
	}

	.more {
		justify-content: center;
		border-style: dashed;
		background: transparent;
		color: hsl(var(--muted-foreground));
		cursor: pointer;
	}

	.more:hover {
		color: hsl(var(--foreground));
	}

	.rest {
		margin: 0;
		padding: 0.125rem 0.25rem;
		color: hsl(var(--muted-foreground));
		font-size: 0.75rem;
	}

	/* ---------- The map form: wide screens, unless measuring says it would be too small ---------- */

	@media (min-width: 1042px) {
		/* Until the container has been measured (the server-drawn page, before the browser takes
		   over) the scale is worked out from the screen width (the page stops growing at 1468px), less
		   the page's side padding and this frame's own, so the first paint is already close. tan(atan2(a, b)) is a / b without the units. */
		.explorer:not([data-form='list']) .fit {
			--fit-guess: min(1, tan(atan2(min(100vw, 1468px) - 5.25rem, var(--map-w))));
		}

		/* Room around the drawing so focus rings at its edges are not clipped. */
		.explorer:not([data-form='list']) .fit {
			height: calc(var(--map-h) * var(--fit, var(--fit-guess)));
			margin: calc(1rem - 4px) -4px -4px;
			padding: 4px;
			box-sizing: content-box;
			overflow: clip;
		}

		.explorer:not([data-form='list']) .map {
			position: relative;
			width: var(--map-w);
			height: var(--map-h);
			margin: 0 auto;
			transform: scale(var(--fit, var(--fit-guess)));
			transform-origin: 0 0;
		}

		.explorer:not([data-form='list']) .wires {
			display: block;
			position: absolute;
			top: 0;
			left: 0;
			pointer-events: none;
		}

		.explorer:not([data-form='list']) .wires path {
			fill: none;
			stroke: hsl(var(--border));
			stroke-width: 1.4;
		}

		.explorer:not([data-form='list']) .placed {
			position: absolute;
			top: var(--y);
			left: var(--x);
			width: var(--w);
			height: 28px;
			margin: 0;
		}

		/* The middle grows with its name, so it is hung from its own centre line. */
		.explorer:not([data-form='list']) .center {
			top: var(--mid);
			height: auto;
			min-height: 56px;
			transform: translateY(-50%);
			box-shadow: var(--shadow-ink-strong);
		}

		.explorer:not([data-form='list']) .center-name {
			font-size: 0.9375rem;
		}

		.explorer:not([data-form='list']) .group {
			margin: 0;
		}

		.explorer:not([data-form='list']) .heading {
			font-size: 0.75rem;
			font-weight: 400;
		}

		.explorer:not([data-form='list']) .heading-box {
			height: 28px;
			min-height: 0;
			padding: 0 10px;
			gap: 7px;
			border: 1px dashed hsl(var(--border));
			border-radius: 8px;
		}

		.explorer:not([data-form='list']) .heading-link {
			border-style: solid;
		}

		.explorer:not([data-form='list']) .heading-label,
		.explorer:not([data-form='list']) .name,
		.explorer:not([data-form='list']) .note,
		.explorer:not([data-form='list']) .rest {
			overflow: hidden;
			overflow-wrap: normal;
			text-overflow: ellipsis;
			white-space: nowrap;
		}

		.explorer:not([data-form='list']) .rows {
			display: block;
		}

		.explorer:not([data-form='list']) .box {
			height: 28px;
			min-height: 0;
			padding: 0 10px;
			gap: 7px;
			border-radius: 8px;
			font-size: 0.8125rem;
		}

		/* One line: the name keeps its room and the note gives way first. */
		.explorer:not([data-form='list']) .text {
			flex-direction: row;
			align-items: baseline;
			gap: 7px;
		}

		/* The name never gives way to the note: it is only cut when it alone is too long. */
		.explorer:not([data-form='list']) .name {
			flex: 0 0 auto;
			max-width: 100%;
		}

		.explorer:not([data-form='list']) .note {
			flex: 1 1 0;
			font-size: 0.71875rem;
		}

		.explorer:not([data-form='list']) .rest {
			padding: 0 10px;
			font-size: 0.71875rem;
			line-height: 28px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.around,
		.box,
		.heading-link {
			transition: none;
		}
	}
</style>
