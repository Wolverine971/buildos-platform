<!-- apps/web/src/lib/components/live-work/ProjectLiveWork.svelte -->
<!--
	The small pill in a project's header: "2 working · 1 needs you", plus whoever
	else is in the project right now. Closed it is one line; open it lists every
	person and agent here, and your own work can be opened from it.

	It also sends this member's "still here" check-in while the project is open, so
	teammates see them on their own tiles and pills.

	Nothing shows while nothing is happening, except on a shared project, where a
	quiet button keeps the list (and the "hide me" switch) reachable. A page that has
	a menu for it (`quietInMenu`) leaves the quiet button out and opens the list from
	that menu with `openUnder`, so the header only carries the pill when it has
	something to say.
-->
<script lang="ts">
	import './live-work.css';
	import { portal } from '$lib/attachments/portal';
	import { Activity, Eye, EyeOff } from '$lib/icons/lucide';
	import { createLiveWork, isLiveCard } from './live-work.svelte';
	import { startProjectPresence, type PresenceViewing } from './project-presence';
	import type { LiveWorkItem } from '$lib/types/live-work';
	import LiveWorkRows from './LiveWorkRows.svelte';

	let {
		projectId,
		viewing = null,
		onOpenItem,
		quietInMenu = false,
		quietReachable = $bindable(false)
	}: {
		/** Mount under `{#key projectId}`: one instance follows one project. */
		projectId: string;
		/** The item the member has open, so teammates can see "looking at …". */
		viewing?: PresenceViewing;
		/** Opens an item someone changed in the last hour. */
		onOpenItem?: (item: LiveWorkItem) => void;
		/** The page opens the quiet list from its own menu; no icon-only button here. */
		quietInMenu?: boolean;
		/** Out: nothing is running, but the list still has something to show (for that menu). */
		quietReachable?: boolean;
	} = $props();

	// svelte-ignore state_referenced_locally
	const live = createLiveWork({ projectId, busyMs: 8_000, idleMs: 20_000 });
	$effect(() => live.start());

	// svelte-ignore state_referenced_locally
	const id = projectId;
	let presence: ReturnType<typeof startProjectPresence> | null = null;
	$effect(() => {
		if (live.hidden) return;
		const started = startProjectPresence(id, () => viewing);
		presence = started;
		return () => {
			presence = null;
			started.stop();
		};
	});
	// Tell teammates right away when the open item changes (the first check-in
	// already carried whatever was open at the start).
	let sentViewingId: string | null | undefined;
	$effect(() => {
		const current = viewing?.id ?? null;
		if (sentViewingId !== undefined && sentViewingId !== current) presence?.beat();
		sentViewingId = current;
	});

	const project = $derived(live.project(projectId));
	const shared = $derived(live.isShared(projectId));
	const liveCards = $derived(project.cards.filter(isLiveCard));
	const busy = $derived(liveCards.length > 0);
	// Your scheduled jobs here this week: the pill stays reachable for them even in a
	// solo project with nothing running.
	const upcoming = $derived(project.cards.some((card) => card.state === 'upcoming'));
	// Something happened here in the last hour (an edit, a finished job): the pill stays
	// reachable for that too.
	const recent = $derived(project.cards.length > 0);
	const summary = $derived.by(() => {
		const parts: string[] = [];
		if (project.working > 0) parts.push(`${project.working} working`);
		if (project.needsYou > 0)
			parts.push(`${project.needsYou} ${project.needsYou === 1 ? 'needs' : 'need'} you`);
		if (parts.length === 0 && project.people.length > 0) {
			parts.push(
				project.people.length === 1
					? `${firstName(project.people[0]!.name)} is here`
					: `${project.people.length} people here`
			);
		}
		return parts.join(' · ');
	});

	/** The list's width in px (22rem); it shrinks to fit a narrow screen. */
	const PANEL_WIDTH = 352;
	let open = $state(false);
	let button = $state<HTMLButtonElement | null>(null);
	let panel = $state<HTMLElement | null>(null);
	let place = $state.raw({ top: 0, right: 8 });
	let saving = $state(false);

	function firstName(name: string): string {
		return name.trim().split(/\s+/)[0] || 'Someone';
	}

	/** Under `anchor`, lined up with its right edge, and pulled back on screen when it
	    sits too far left for the list to fit (a phone). */
	function placeUnder(anchor: HTMLElement) {
		const rect = anchor.getBoundingClientRect();
		const width = Math.min(PANEL_WIDTH, window.innerWidth - 16);
		place = {
			top: rect.bottom + 6,
			right: Math.max(
				8,
				Math.min(window.innerWidth - rect.right, window.innerWidth - width - 8)
			)
		};
		void live.refresh();
	}

	function toggle() {
		if (!open && button) placeUnder(button);
		open = !open;
	}

	/** Opens the list from the page's menu, under whatever the menu hangs from. */
	export function openUnder(anchor: HTMLElement) {
		placeUnder(anchor);
		open = true;
	}

	$effect(() => {
		quietReachable = !busy && (shared || upcoming || recent);
	});

	function close(refocus = false) {
		open = false;
		if (refocus) button?.focus();
	}

	$effect(() => {
		if (!open) return;
		const outside = (event: PointerEvent) => {
			const target = event.target as Node | null;
			if (target && (panel?.contains(target) || button?.contains(target))) return;
			close();
		};
		const key = (event: KeyboardEvent) => {
			if (event.key === 'Escape') {
				event.stopPropagation();
				close(true);
			}
		};
		const scrolled = () => close();
		document.addEventListener('pointerdown', outside, true);
		document.addEventListener('keydown', key, true);
		window.addEventListener('scroll', scrolled, { passive: true });
		return () => {
			document.removeEventListener('pointerdown', outside, true);
			document.removeEventListener('keydown', key, true);
			window.removeEventListener('scroll', scrolled);
		};
	});

	async function setHidden(hidden: boolean) {
		if (saving) return;
		saving = true;
		await live.setHidden(hidden);
		saving = false;
	}
</script>

{#if busy || (!quietInMenu && (shared || upcoming || recent))}
	<button
		bind:this={button}
		type="button"
		class="pill pressable"
		class:quiet={!busy}
		aria-expanded={open}
		aria-haspopup="dialog"
		title={busy
			? 'See who and what is working here'
			: upcoming
				? 'Nothing running now; see what is coming up'
				: recent
					? 'Nothing running now; see the last hour'
					: 'Nothing running here right now'}
		onclick={toggle}
	>
		{#if busy}
			{#if project.needsYou > 0 || project.working > 0}
				<i class="live-dot" class:still={project.working === 0}></i>
			{/if}
			{#if project.people.length > 0}
				<span class="faces" aria-hidden="true">
					{#each project.people.slice(0, 3) as person (person.actorId)}
						<span class="face">{person.name.trim().charAt(0).toUpperCase()}</span>
					{/each}
				</span>
			{/if}
			<!-- A phone header has no room for words: the dot, faces and a number say it. -->
			{#if project.working + project.needsYou > 0}
				<span class="count" aria-hidden="true">{project.working + project.needsYou}</span>
			{/if}
			<span class="label truncate">{summary}</span>
		{:else}
			<Activity class="h-4 w-4" />
			<span class="sr-only">Live activity in this project</span>
		{/if}
	</button>
{/if}

{#if open}
	<div
		bind:this={panel}
		{@attach portal()}
		class="panel shadow-ink-strong tx tx-frame tx-weak"
		role="dialog"
		aria-label="Happening in this project right now"
		style:top="{place.top}px"
		style:right="{place.right}px"
	>
		<p class="micro-label text-muted-foreground">Right now</p>
		{#if !busy}
			<p class="py-2 text-sm text-muted-foreground">
				Nothing running, and no one else is here.
			</p>
		{/if}
		{#if project.cards.length > 0}
			<LiveWorkRows
				cards={project.cards}
				now={live.now}
				{onOpenItem}
				onOpened={() => close()}
			/>
		{/if}
		{#if shared}
			<div class="foot">
				{#if live.hidden}
					<span class="flex min-w-0 items-center gap-1.5">
						<EyeOff class="h-3.5 w-3.5 shrink-0" />
						<span>Teammates can’t see when you’re in a project.</span>
					</span>
					<button type="button" disabled={saving} onclick={() => setHidden(false)}>
						Show me
					</button>
				{:else}
					<span class="flex min-w-0 items-center gap-1.5">
						<Eye class="h-3.5 w-3.5 shrink-0" />
						<span>Teammates can see when you’re here.</span>
					</span>
					<button type="button" disabled={saving} onclick={() => setHidden(true)}>
						Hide me
					</button>
				{/if}
			</div>
		{/if}
	</div>
{/if}

<style>
	.pill {
		display: inline-flex;
		min-width: 0;
		max-width: 16rem;
		align-items: center;
		gap: 8px;
		height: 32px;
		padding: 0 11px 0 10px;
		border-radius: 99px;
		border: 1.5px solid hsl(var(--accent) / 0.75);
		background: hsl(var(--accent) / 0.07);
		color: hsl(var(--foreground));
		font-size: 12.5px;
		font-weight: 500;
		line-height: 1;
		white-space: nowrap;
	}
	.pill.quiet {
		width: 32px;
		justify-content: center;
		padding: 0;
		border: 1px solid hsl(var(--border));
		background: transparent;
		color: hsl(var(--muted-foreground));
	}
	.pill:focus-visible,
	.foot button:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
	}
	.faces {
		display: inline-flex;
	}
	.face {
		display: grid;
		place-items: center;
		width: 18px;
		height: 18px;
		border-radius: 99px;
		border: 1.5px solid hsl(var(--card));
		background: hsl(var(--foreground));
		color: hsl(var(--background));
		font-size: 9.5px;
		font-weight: 600;
	}
	.face + .face {
		margin-left: -6px;
	}
	.count {
		display: none;
		font-variant-numeric: tabular-nums;
	}
	@media (max-width: 639px) {
		.pill:not(.quiet) {
			gap: 6px;
			padding: 0 10px;
		}
		.count {
			display: inline;
		}
		/* Read out by the button's title and the list; hidden only from sight. */
		.label {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
		}
	}
	.panel {
		position: fixed;
		z-index: 70;
		display: grid;
		gap: 4px;
		width: 22rem;
		max-width: calc(100vw - 16px);
		max-height: min(70vh, 32rem);
		overflow-y: auto;
		padding: 14px 16px 12px;
		border-radius: 12px;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
	}
	.foot {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		margin-top: 8px;
		padding-top: 10px;
		border-top: 1px solid hsl(var(--border));
		font-size: 12px;
		color: hsl(var(--muted-foreground));
	}
	.foot button {
		flex: none;
		min-height: 28px;
		padding: 0 8px;
		border-radius: 6px;
		color: hsl(var(--foreground));
		font-weight: 500;
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.foot button:disabled {
		opacity: 0.5;
	}
	@media (pointer: coarse) {
		.pill {
			height: 36px;
		}
		.pill.quiet {
			width: 36px;
		}
	}
</style>
