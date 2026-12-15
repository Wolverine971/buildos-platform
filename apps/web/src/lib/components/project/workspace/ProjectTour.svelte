<!-- apps/web/src/lib/components/project/workspace/ProjectTour.svelte -->
<!--
	"Show me around": a few pointers over an open project for someone seeing it for the
	first time. Each stop lights up one real thing on the page (the Structure tab, the
	Knowledge base tab, the Team row, the Chat button) and says what it is for in a
	sentence. Nothing on the page changes and nothing is clicked for the person.

	Stops whose target is not on the page are left out (a solo project has no Team row),
	so the count on the card stays right. The light follows its target every frame: the
	Team row loads late and the page can still be settling when the tour starts.

	Skip, Escape and Done all end it through `onDone`, which says whether they got to the
	end: someone who left early is offered the tour again for two days (project-tour-state).
	While another window is open over the page the tour waits out of sight.
-->
<script lang="ts">
	import { portal } from '$lib/attachments/portal';

	type Stop = { target: string; title: string; body: string };

	// One sentence each. `target` is a `data-tour` value on the page.
	const STOPS: Stop[] = [
		{
			target: 'tab-work',
			title: 'All the work',
			body: 'Every goal, plan and task in this project, in one outline. Overview, where you are now, is the short version.'
		},
		{
			target: 'tab-docs',
			title: 'What is written down',
			body: 'Notes, plans and reference docs the team keeps for this project.'
		},
		{
			target: 'team',
			title: 'The people',
			body: 'Who is on this project and what changed lately. Open the row to see each person.'
		},
		{
			target: 'chat',
			title: 'Chat about anything in BuildOS',
			body: 'Create tasks, create documents, find things easily, or just chat with an AI agent.'
		}
	];

	const GAP = 12;
	const EDGE = 12;
	const CARD_WIDTH = 320;
	/** Breathing room between the target and the ring around it. */
	const PAD = 5;
	/** The longest the first card waits for a target that is still loading. */
	const SETTLE_MS = 3000;

	let {
		root,
		onDone
	}: {
		/** The open project; targets are looked up inside it. */
		root: HTMLElement;
		/** `finished`: they pressed Done on the last stop (not Skip, not Escape). */
		onDone: (finished: boolean) => void;
	} = $props();

	type Box = { top: number; left: number; width: number; height: number };

	function find(stop: Stop): HTMLElement | null {
		for (const el of root.querySelectorAll<HTMLElement>(`[data-tour="${stop.target}"]`)) {
			const rect = el.getBoundingClientRect();
			if (rect.width > 0 && rect.height > 0) return el;
		}
		return null;
	}

	let stops = $state.raw(STOPS.filter((stop) => find(stop)));
	let index = $state(0);
	let box = $state.raw<Box | null>(null);
	let viewport = $state.raw({ width: 0, height: 0 });
	let cardHeight = $state(0);
	/** The light glides between stops, then sticks to its target without lag. */
	let gliding = $state(false);
	let card = $state<HTMLElement | null>(null);
	let nextButton = $state<HTMLButtonElement | null>(null);

	const stop = $derived(stops[index]);
	const last = $derived(index === stops.length - 1);

	// The card sits under its target, or above when there is no room under, and never
	// leaves the screen.
	const cardPlace = $derived.by(() => {
		if (!box) return null;
		const width = Math.min(CARD_WIDTH, viewport.width - EDGE * 2);
		const left = Math.max(EDGE, Math.min(box.left, viewport.width - width - EDGE));
		const under = box.top + box.height + GAP;
		const above = under + cardHeight + EDGE > viewport.height && box.top - GAP - cardHeight > 0;
		const top = above
			? box.top - GAP - cardHeight
			: Math.max(EDGE, Math.min(under, viewport.height - cardHeight - EDGE));
		// The pointer aims at the middle of the target, kept inside the card's corners.
		const aim = box.left + box.width / 2 - left;
		return { top, left, width, above, aim: Math.max(18, Math.min(aim, width - 18)) };
	});

	function go(to: number) {
		if (to >= stops.length) return onDone(true);
		index = Math.max(0, to);
	}

	/**
	 * Another window is up over the page (a welcome, Share, an editor). It sits above the
	 * tour and owns the keyboard, so the tour steps out of sight until it closes.
	 */
	let covered = $state(false);

	// On each stop: bring the target on screen and glide the light to it. The keyboard
	// goes to Next (below), once the card is up.
	$effect(() => {
		const current = stop;
		if (!current) return;
		const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		find(current)?.scrollIntoView({
			block: 'nearest',
			inline: 'nearest',
			behavior: reduce ? 'auto' : 'smooth'
		});
		gliding = !reduce;
		const settle = setTimeout(() => (gliding = false), 380);
		return () => clearTimeout(settle);
	});

	$effect(() => {
		void index;
		nextButton?.focus({ preventScroll: true });
	});

	// Follow the target frame by frame, and keep the list of stops true to the page: the
	// Team row arrives late, and on a solo project it turns out not to be there at all.
	$effect(() => {
		let frame = 0;
		const began = performance.now();
		const follow = () => {
			frame = requestAnimationFrame(follow);
			// Hold the first card until a target that is still loading settles (a moment,
			// at most): the count should not change under the reader's eyes.
			if (
				!box &&
				performance.now() - began < SETTLE_MS &&
				root.querySelector('[data-tour][aria-busy="true"]')
			) {
				return;
			}
			const over = Boolean(
				document.querySelector('[aria-modal="true"]:not([data-project-tour])')
			);
			if (over !== covered) covered = over;
			if (over) return;
			const present = STOPS.filter((item) => find(item));
			if (present.length === 0) return onDone(false);
			if (
				present.map((item) => item.target).join() !==
				stops.map((item) => item.target).join()
			) {
				const at = present.indexOf(stops[index] as Stop);
				stops = present;
				index = at === -1 ? Math.min(index, present.length - 1) : at;
			}
			const el = find(stops[index] as Stop);
			if (!el) return;
			const rect = el.getBoundingClientRect();
			const next = {
				top: rect.top - PAD,
				left: rect.left - PAD,
				width: rect.width + PAD * 2,
				height: rect.height + PAD * 2
			};
			if (
				!box ||
				Math.abs(box.top - next.top) > 0.5 ||
				Math.abs(box.left - next.left) > 0.5 ||
				Math.abs(box.width - next.width) > 0.5 ||
				Math.abs(box.height - next.height) > 0.5
			) {
				box = next;
			}
			if (viewport.width !== window.innerWidth || viewport.height !== window.innerHeight) {
				viewport = { width: window.innerWidth, height: window.innerHeight };
			}
		};
		frame = requestAnimationFrame(follow);
		return () => cancelAnimationFrame(frame);
	});

	// Keys belong to the tour while it is up: Escape must not also close the project.
	$effect(() => {
		const key = (event: KeyboardEvent) => {
			if (covered) return;
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopPropagation();
				onDone(false);
			} else if (event.key === 'ArrowRight') {
				event.preventDefault();
				event.stopPropagation();
				go(index + 1);
			} else if (event.key === 'ArrowLeft') {
				event.preventDefault();
				event.stopPropagation();
				go(index - 1);
			} else if (event.key === 'Tab' && card) {
				// Stay on the card's own buttons.
				const buttons = [...card.querySelectorAll<HTMLButtonElement>('button')];
				const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
				const to = at === -1 ? 0 : at + (event.shiftKey ? -1 : 1);
				event.preventDefault();
				event.stopPropagation();
				buttons[(to + buttons.length) % buttons.length]?.focus();
			}
		};
		document.addEventListener('keydown', key, true);
		return () => document.removeEventListener('keydown', key, true);
	});
</script>

{#if stop && box && cardPlace && !covered}
	<div class="tour" {@attach portal()}>
		<!-- Catches clicks, so the page under the tour stays as it is. -->
		<div class="catch" aria-hidden="true"></div>
		<div
			class={['light', gliding && 'gliding']}
			aria-hidden="true"
			style:top="{box.top}px"
			style:left="{box.left}px"
			style:width="{box.width}px"
			style:height="{box.height}px"
		></div>
		<div
			bind:this={card}
			bind:clientHeight={cardHeight}
			class={['card shadow-ink-strong', gliding && 'gliding', cardPlace.above && 'above']}
			role="dialog"
			aria-modal="true"
			data-project-tour
			aria-labelledby="project-tour-title"
			aria-describedby="project-tour-body"
			style:top="{cardPlace.top}px"
			style:left="{cardPlace.left}px"
			style:width="{cardPlace.width}px"
			style:--aim="{cardPlace.aim}px"
		>
			<p class="count micro-label" aria-live="polite">{index + 1} of {stops.length}</p>
			<h2 id="project-tour-title">{stop.title}</h2>
			<p id="project-tour-body" class="body">{stop.body}</p>
			<div class="row">
				{#if !last}
					<button type="button" class="skip" onclick={() => onDone(false)}>Skip</button>
				{/if}
				<span class="grow"></span>
				{#if index > 0}
					<button type="button" class="back" onclick={() => go(index - 1)}>Back</button>
				{/if}
				<button
					bind:this={nextButton}
					type="button"
					class="next pressable"
					onclick={() => go(index + 1)}
				>
					{last ? 'Done' : 'Next'}
				</button>
			</div>
		</div>
	</div>
{/if}

<style>
	.tour {
		position: fixed;
		inset: 0;
		z-index: var(--z-coach);
	}

	.catch {
		position: absolute;
		inset: 0;
	}

	/* The lit target: everything else dims around it. */
	.light {
		position: absolute;
		border-radius: 10px;
		box-shadow:
			0 0 0 2px hsl(var(--accent)),
			0 0 0 200vmax var(--scrim);
		pointer-events: none;
	}

	.card {
		position: absolute;
		border: 1px solid hsl(var(--border-strong));
		border-radius: 12px;
		background: hsl(var(--card));
		padding: 14px 16px 12px;
		color: hsl(var(--foreground));
	}

	/* The pointer: a small corner of the card aimed at the target. */
	.card::before {
		content: '';
		position: absolute;
		top: -6px;
		left: calc(var(--aim) - 6px);
		width: 11px;
		height: 11px;
		border-top: 1px solid hsl(var(--border-strong));
		border-left: 1px solid hsl(var(--border-strong));
		background: hsl(var(--card));
		transform: rotate(45deg);
	}

	.card.above::before {
		top: auto;
		bottom: -6px;
		transform: rotate(225deg);
	}

	.light.gliding,
	.card.gliding {
		transition:
			top var(--motion-panel) var(--ease-out),
			left var(--motion-panel) var(--ease-out),
			width var(--motion-panel) var(--ease-out),
			height var(--motion-panel) var(--ease-out);
	}

	.count {
		color: hsl(var(--muted-foreground));
	}

	h2 {
		margin-top: 2px;
		font-size: 16px;
		font-weight: 600;
		line-height: 1.3;
	}

	.body {
		margin-top: 4px;
		font-size: 14px;
		line-height: 1.5;
		color: hsl(var(--muted-foreground));
	}

	.row {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-top: 12px;
	}

	.grow {
		flex: 1;
	}

	.row button {
		min-height: 34px;
		border-radius: 8px;
		padding: 0 12px;
		font-size: 13px;
		font-weight: 500;
	}

	.skip,
	.back {
		color: hsl(var(--muted-foreground));
	}

	.skip {
		margin-left: -12px;
	}

	.skip:hover,
	.back:hover {
		color: hsl(var(--foreground));
	}

	.next {
		min-width: 68px;
		background: hsl(var(--accent));
		color: hsl(var(--accent-foreground));
	}

	.row button:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
	}

	@media (pointer: coarse) {
		.row button {
			min-height: 44px;
		}
	}
</style>
