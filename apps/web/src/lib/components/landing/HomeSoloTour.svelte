<!-- apps/web/src/lib/components/landing/HomeSoloTour.svelte -->
<!--
  The hero walkthrough: one person using BuildOS on their own, as a click-through of real
  screens. Home with the day open, the projects beside it, open a project, ask what's going
  on, get the answer, ask for a change, see it land. A pointer moves to what gets clicked, and
  each screen grows out of the spot that was clicked, the way the app zooms.
  The screens are screenshots of the real app with sample data, captured from
  /design-system/home-shots/tour (?frame=…, ?phone=1), light and dark, to static/home/tour by
  `node apps/web/scripts/home-tour-shots.mjs`, which also prints the click targets below.
  It plays while on screen, pauses offscreen and in a hidden tab, and stops for good once
  someone picks a step. Reduced motion shows each screen without the pointer or zoom.
-->
<script lang="ts">
	import type { Attachment } from 'svelte/attachments';
	import { SvelteSet } from 'svelte/reactivity';
	import { Pause, Play } from '$lib/icons/lucide';

	type FrameName = 'today' | 'workspace' | 'project' | 'ask' | 'change' | 'changed';
	type Box = { x: number; y: number; w: number; h: number };

	type Props = {
		onStepChange?: (step: number, reason: 'auto' | 'click') => void;
	};
	let { onStepChange }: Props = $props();

	/**
	 * Where each frame's click target sits, as fractions of the frame (printed by
	 * scripts/home-tour-shots.mjs). A laptop shows the day and the projects at once, so its
	 * `today` screen has nothing to click; a phone taps "Projects" on the switch.
	 */
	const TARGETS: Record<'desktop' | 'phone', Partial<Record<FrameName, Box>>> = {
		desktop: {
			workspace: { x: 0.0906, y: 0.3283, w: 0.0822, h: 0.1325 },
			project: { x: 0.7504, y: 0.2342, w: 0.0281, h: 0.045 },
			ask: { x: 0.2, y: 0.8517, w: 0.6, h: 0.1167 },
			changed: { x: 0.0583, y: 0.57, w: 0.1964, h: 0.0761 }
		},
		phone: {
			today: { x: 0.4439, y: 0.2917, w: 0.2196, h: 0.0611 },
			workspace: { x: 0.041, y: 0.3778, w: 0.2218, h: 0.15 },
			project: { x: 0.8231, y: 0.2181, w: 0.1128, h: 0.0611 },
			ask: { x: 0.0462, y: 0.8472, w: 0.9077, h: 0.1333 },
			changed: { x: 0.0872, y: 0.7139, w: 0.6462, h: 0.0837 }
		}
	};

	type Beat = {
		frame: FrameName;
		/** The line under the screen while this beat shows. */
		say: string;
		/** Point at this frame's target (and click it at the end of the beat). */
		click?: boolean;
		ms: number;
	};

	/** The steps on the bar; each runs one or more beats. */
	const STEPS: { label: string; beats: Beat[] }[] = [
		{
			label: 'Today',
			beats: [
				{
					frame: 'today',
					say: 'Open BuildOS and your day is right there: what happened, what is next.',
					ms: 3200
				},
				{
					frame: 'today',
					say: 'Your projects are on the same screen.',
					click: true,
					ms: 1900
				}
			]
		},
		{
			label: 'Projects',
			beats: [
				{
					frame: 'workspace',
					say: 'Every project you have going, in one place.',
					ms: 2600
				},
				{ frame: 'workspace', say: 'Open one.', click: true, ms: 1900 }
			]
		},
		{
			label: 'Project',
			beats: [
				{ frame: 'project', say: 'Tasks, docs and goals for [your project].', ms: 2800 },
				{ frame: 'project', say: 'Ask it what is going on.', click: true, ms: 1900 }
			]
		},
		{
			label: 'Ask',
			beats: [
				{
					frame: 'ask',
					say: '“What’s going on? What changed last?” It tells you who did what.',
					ms: 4600
				}
			]
		},
		{
			label: 'Change it',
			beats: [
				{
					frame: 'change',
					say: '“Move the photographer to Friday and plan launch week.” Done.',
					ms: 4400
				},
				{ frame: 'changed', say: 'Your project shows the change.', click: true, ms: 3400 }
			]
		}
	];

	const BEATS = STEPS.flatMap((step, stepIndex) =>
		step.beats.map((beat) => ({ ...beat, step: stepIndex }))
	);
	const FRAMES: FrameName[] = ['today', 'workspace', 'project', 'ask', 'change', 'changed'];

	/**
	 * How each screen arrives, the way the app moves: the day folds away to leave the projects
	 * (the same screen, so it just fades), a project grows out of its tile, the chat opens over the project like its window does
	 * (a sheet from the bottom on phones), a new chat turn swaps in place, and closing the chat
	 * drops back to the project.
	 */
	type Move = 'fade' | 'zoom' | 'open' | 'swap' | 'close';
	const MOVE_INTO: Record<FrameName, Move> = {
		today: 'fade',
		workspace: 'fade',
		project: 'zoom',
		ask: 'open',
		change: 'swap',
		changed: 'close'
	};
	const MOVE_MS = 600;

	let beatIndex = $state(0);
	/** The screen on its way out, kept on screen while the next one arrives. */
	let leaving = $state<FrameName | null>(null);
	let move = $state<Move>('fade');
	let leaveTimer: ReturnType<typeof setTimeout> | undefined;
	/** Bumped on each play/pause click, to flash the icon. */
	let flash = $state(0);
	let playing = $state(true);
	let visible = $state(false);
	let reducedMotion = $state(false);
	let phone = $state(false);
	let finished = $state(false);

	const beat = $derived(BEATS[beatIndex]!);
	const step = $derived(beat.step);
	const autoplay = $derived(playing && visible && !reducedMotion);
	const targets = $derived(TARGETS[phone ? 'phone' : 'desktop']);

	/**
	 * Screens whose pictures are fetched: the one showing and the one after it, plus any already
	 * shown. All six sit stacked in one spot, so "lazy" alone fetched every one on page load
	 * (about 400 KB a visitor who never watches past the first screen didn't need).
	 */
	const fetched = new SvelteSet<FrameName>([BEATS[0]!.frame, BEATS[1 % BEATS.length]!.frame]);
	function fetchAround(index: number) {
		fetched.add(BEATS[index]!.frame);
		fetched.add(BEATS[(index + 1) % BEATS.length]!.frame);
	}

	/** Where the last click was: the next frame grows from there. */
	let origin = $state({ x: 50, y: 50 });

	function center(box: Box | undefined) {
		return box ? { x: (box.x + box.w / 2) * 100, y: (box.y + box.h / 2) * 100 } : null;
	}

	// The pointer: parked low on the frame, then glides to the target on a click beat.
	const pointer = $derived.by(() => {
		if (reducedMotion || !beat.click) return null;
		return center(targets[beat.frame]);
	});
	const ring = $derived(beat.frame === 'changed' ? targets.changed : undefined);

	function goToBeat(next: number, reason: 'auto' | 'click') {
		const current = BEATS[beatIndex]!;
		const spot = current.click ? center(targets[current.frame]) : null;
		if (spot) origin = spot;
		const previousStep = current.step;
		const nextFrame = BEATS[next]!.frame;
		if (nextFrame !== current.frame) {
			// Picked steps and the loop back to the start just fade; played steps move like the app.
			move = reason === 'auto' && next > beatIndex ? MOVE_INTO[nextFrame] : 'fade';
			leaving = current.frame;
			clearTimeout(leaveTimer);
			leaveTimer = setTimeout(() => (leaving = null), MOVE_MS);
		}
		beatIndex = next;
		fetchAround(next);
		finished = false;
		if (BEATS[next]!.step !== previousStep) onStepChange?.(BEATS[next]!.step, reason);
	}

	function pickStep(index: number) {
		playing = false;
		origin = { x: 50, y: 50 };
		const first = BEATS.findIndex((item) => item.step === index);
		goToBeat(first, 'click');
	}

	// Time already played of the current beat, so a pause resumes where it stopped, like a video.
	// The end card (finished) counts as its own beat.
	let elapsed = 0;
	let elapsedFor = '';

	$effect(() => {
		if (!autoplay) return;
		const key = finished ? 'end' : String(beatIndex);
		const ms = finished ? 4200 : beat.ms;
		if (elapsedFor !== key) {
			elapsed = 0;
			elapsedFor = key;
		}
		const started = performance.now();
		const timer = setTimeout(
			() => {
				if (finished) {
					origin = { x: 50, y: 50 };
					goToBeat(0, 'auto');
				} else if (beatIndex === BEATS.length - 1) {
					// Rest on the last screen with the "one person" note, then start over.
					finished = true;
				} else {
					goToBeat(beatIndex + 1, 'auto');
				}
			},
			Math.max(0, ms - elapsed)
		);
		return () => {
			clearTimeout(timer);
			if (elapsedFor === key) elapsed += performance.now() - started;
		};
	});

	$effect(() => () => clearTimeout(leaveTimer));

	/** Clicking the picture pauses and plays it. With reduced motion it steps to the next screen. */
	function onPictureClick() {
		if (reducedMotion) {
			goToBeat((beatIndex + 1) % BEATS.length, 'click');
			return;
		}
		playing = !playing;
		flash += 1;
	}

	const watch: Attachment<HTMLElement> = (node) => {
		const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
		const narrow = window.matchMedia('(max-width: 640px)');
		const sync = () => {
			reducedMotion = motion.matches;
			phone = narrow.matches;
		};
		sync();
		motion.addEventListener('change', sync);
		narrow.addEventListener('change', sync);

		let inViewport = false;
		const syncVisible = () => (visible = inViewport && document.visibilityState === 'visible');
		const observer = new IntersectionObserver(
			(entries) => {
				const latest = entries.at(-1);
				if (!latest) return;
				inViewport = latest.intersectionRatio >= 0.35;
				syncVisible();
			},
			{ threshold: 0.35 }
		);
		observer.observe(node);
		document.addEventListener('visibilitychange', syncVisible);
		return () => {
			motion.removeEventListener('change', sync);
			narrow.removeEventListener('change', sync);
			observer.disconnect();
			document.removeEventListener('visibilitychange', syncVisible);
		};
	};

	const ALT: Record<FrameName, string> = {
		today: 'BuildOS when you open it: today as one timeline (what already happened, a line for now, where to start, what is coming up) next to your projects.',
		workspace: 'Your projects in BuildOS as a grid of tiles, some shared and some private.',
		project: '[your project] open in BuildOS: its tasks, docs and goals.',
		ask: "The project's chat. You ask what is going on and what changed last; BuildOS answers with who changed what.",
		change: 'You ask BuildOS to move the photographer task to Friday and plan launch week. It makes the change and lists what changed.',
		changed:
			'[your project] again, with the photographer task now due Friday and the new launch-week tasks.'
	};
</script>

<div
	{@attach watch}
	class="tour overflow-hidden rounded-lg border border-border bg-card text-left shadow-ink"
	class:paused={!autoplay}
	role="region"
	aria-label="How one person uses BuildOS, step by step"
>
	<div class="stage" class:phone>
		{#each FRAMES as frame (frame)}
			{@const shown = frame === beat.frame}
			{@const out = !shown && frame === leaving}
			<div
				class="frame {shown && !reducedMotion ? `in-${move}` : ''} {out && !reducedMotion
					? `out-${move}`
					: ''}"
				class:shown
				class:out
				style="--ox: {origin.x}%; --oy: {origin.y}%"
				aria-hidden={!shown}
			>
				{#each fetched.has(frame) ? (['light', 'dark'] as const) : [] as theme (theme)}
					<picture class={theme === 'light' ? 'block dark:hidden' : 'hidden dark:block'}>
						<source
							media="(max-width: 640px)"
							srcset="/home/tour/{frame}-phone-{theme}.webp"
							width="780"
							height="1440"
						/>
						<img
							src="/home/tour/{frame}-{theme}.webp"
							alt={shown ? ALT[frame] : ''}
							width="1920"
							height="1200"
							loading={frame === 'today' && theme === 'light' ? 'eager' : 'lazy'}
							decoding="async"
						/>
					</picture>
				{/each}
			</div>
		{/each}

		{#if ring && !reducedMotion}
			{#key beatIndex}
				<span
					class="ring"
					style="left: {ring.x * 100}%; top: {ring.y * 100}%; width: {ring.w *
						100}%; height: {ring.h * 100}%"
					aria-hidden="true"
				></span>
			{/key}
		{/if}

		{#if pointer}
			{#key beatIndex}
				<span
					class="pointer"
					style="--px: {pointer.x}%; --py: {pointer.y}%; --ms: {beat.ms}ms"
					aria-hidden="true"
				>
					<svg viewBox="0 0 24 24" width="26" height="26">
						<path
							d="M5 3l14 8-6.2 1.6L10 19z"
							fill="#111"
							stroke="#fff"
							stroke-width="1.6"
							stroke-linejoin="round"
						/>
					</svg>
					<span class="tap"></span>
				</span>
			{/key}
		{/if}

		{#if finished}
			<div class="more" aria-live="polite">
				<p class="text-base font-semibold sm:text-lg">That's BuildOS for one person.</p>
			</div>
		{/if}

		<!-- The whole picture is the play/pause button, like a video. It doubles the Pause button
		     below, which keyboards and screen readers use, so it stays out of their way. -->
		<button
			type="button"
			class="hit"
			tabindex={-1}
			aria-hidden="true"
			onclick={onPictureClick}
			title={reducedMotion
				? 'Next screen'
				: playing
					? 'Pause the walkthrough'
					: 'Play the walkthrough'}
		>
			{#if !reducedMotion && !playing}
				<span class="badge" aria-hidden="true"><Play class="h-7 w-7" /></span>
			{:else if flash > 0 && !reducedMotion}
				{#key flash}
					<span class="badge flash" aria-hidden="true"><Play class="h-7 w-7" /></span>
				{/key}
			{/if}
		</button>
	</div>

	<div class="flex min-h-12 items-center gap-2 border-t border-border px-3 py-2 sm:px-4">
		<p
			class="min-w-0 flex-1 text-sm font-medium text-foreground sm:text-base"
			aria-live="polite"
		>
			{beat.say}
		</p>
		<button
			type="button"
			class="-my-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
			onclick={() => (playing = !playing)}
			disabled={reducedMotion}
			aria-label={playing && !reducedMotion
				? 'Pause the walkthrough'
				: 'Play the walkthrough'}
		>
			{#if playing && !reducedMotion}
				<Pause class="h-4 w-4" />
			{:else}
				<Play class="h-4 w-4" />
			{/if}
		</button>
	</div>

	<div
		class="grid border-t border-border"
		style="grid-template-columns: repeat({STEPS.length}, minmax(0, 1fr))"
	>
		{#each STEPS as item, index (item.label)}
			<button
				type="button"
				class="relative min-h-11 px-1 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:text-sm {index ===
				step
					? 'text-foreground'
					: 'text-muted-foreground hover:text-foreground'} {index > 0
					? 'border-l border-border'
					: ''}"
				aria-current={index === step ? 'step' : undefined}
				onclick={() => pickStep(index)}
			>
				<span class="hidden tabular-nums text-muted-foreground sm:inline">{index + 1}</span>
				<span class="whitespace-nowrap">{item.label}</span>
				{#if index < step || (index === step && finished)}
					<span class="absolute inset-x-0 bottom-0 h-0.5 bg-accent/50"></span>
				{:else if index === step}
					{#key beatIndex}
						<span
							class="progress absolute inset-x-0 bottom-0 h-0.5 origin-left bg-accent"
							style="--ms: {beat.ms}ms; --from: {BEATS.filter(
								(b) => b.step === index
							).indexOf(beat) / STEPS[index]!.beats.length}"
						></span>
					{/key}
				{/if}
			</button>
		{/each}
	</div>
</div>

<style>
	.stage {
		position: relative;
		aspect-ratio: 960 / 600;
		overflow: hidden;
		background: hsl(var(--muted) / 0.4);
	}
	/* Match the picture source on first paint, before the tour starts tracking taps. */
	@media (max-width: 640px) {
		.stage {
			aspect-ratio: 390 / 720;
		}
	}

	.frame {
		position: absolute;
		inset: 0;
		opacity: 0;
	}
	.frame.shown {
		z-index: 2;
		opacity: 1;
	}
	/* The screen on its way out stays put underneath while the next one arrives... */
	.frame.out {
		z-index: 1;
		opacity: 1;
	}
	/* ...except when the chat closes: then it leaves on top of the project. */
	.frame.out.out-close {
		z-index: 3;
		animation: tour-close 280ms cubic-bezier(0.4, 0, 1, 1) both;
	}
	.phone .frame.out.out-close {
		animation-name: tour-sheet-close;
	}
	.frame img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
		object-position: top;
	}

	.in-fade {
		animation: tour-fade 380ms ease-out both;
	}
	/* The project grows out of the tile that was clicked, like the workspace zoom. */
	.in-zoom {
		transform-origin: var(--ox) var(--oy);
		animation: tour-zoom 520ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
	}
	/* The chat window opens over the project like a dialog; on phones it rises as a sheet. */
	.in-open {
		animation: tour-open 260ms cubic-bezier(0.22, 1, 0.36, 1) both;
	}
	.phone .in-open {
		animation: tour-sheet 340ms cubic-bezier(0.22, 1, 0.36, 1) both;
	}
	/* The next chat turn, same window. */
	.in-swap {
		animation: tour-fade 220ms ease-out both;
	}
	/* Behind the closing chat, the project is already there. */
	.in-close {
		animation: none;
	}

	@keyframes tour-fade {
		from {
			opacity: 0;
		}
	}
	@keyframes tour-zoom {
		from {
			opacity: 0.4;
			transform: scale(0.86);
		}
	}
	@keyframes tour-open {
		from {
			opacity: 0;
			transform: scale(0.95);
		}
	}
	@keyframes tour-sheet {
		from {
			transform: translateY(100%);
		}
	}
	@keyframes tour-close {
		to {
			opacity: 0;
			transform: scale(0.95);
		}
	}
	@keyframes tour-sheet-close {
		to {
			transform: translateY(100%);
		}
	}

	.pointer {
		position: absolute;
		z-index: 4;
		left: 0;
		top: 0;
		pointer-events: none;
		filter: drop-shadow(0 2px 3px rgb(0 0 0 / 0.3));
		animation: tour-point var(--ms) cubic-bezier(0.45, 0, 0.2, 1) both;
	}
	@keyframes tour-point {
		0% {
			left: 62%;
			top: 92%;
			opacity: 0;
		}
		12% {
			opacity: 1;
		}
		62%,
		100% {
			left: var(--px);
			top: var(--py);
		}
	}
	.tap {
		position: absolute;
		left: 4px;
		top: 4px;
		width: 34px;
		height: 34px;
		margin: -17px 0 0 -17px;
		border-radius: 999px;
		background: hsl(var(--accent) / 0.35);
		opacity: 0;
		animation: tour-tap var(--ms) ease-out both;
	}
	@keyframes tour-tap {
		0%,
		70% {
			opacity: 0;
			transform: scale(0.3);
		}
		78% {
			opacity: 1;
		}
		100% {
			opacity: 0;
			transform: scale(1.4);
		}
	}

	.ring {
		position: absolute;
		z-index: 4;
		margin: -4px;
		padding: 4px;
		box-sizing: content-box;
		border: 2px solid hsl(var(--accent));
		border-radius: 0.6rem;
		pointer-events: none;
		animation: tour-ring 1400ms ease-out 300ms both;
	}
	@keyframes tour-ring {
		0% {
			opacity: 0;
			transform: scale(1.08);
		}
		40%,
		100% {
			opacity: 1;
			transform: scale(1);
		}
	}

	.more {
		position: absolute;
		z-index: 4;
		inset: auto 0 0 0;
		padding: 2.5rem 1rem 1rem;
		text-align: center;
		background: linear-gradient(to top, hsl(var(--card)) 55%, hsl(var(--card) / 0));
		animation: tour-more 500ms ease-out both;
	}
	@keyframes tour-more {
		from {
			opacity: 0;
			transform: translateY(8px);
		}
	}

	.progress {
		animation: tour-progress var(--ms) linear both;
	}
	@keyframes tour-progress {
		from {
			transform: scaleX(var(--from));
		}
	}

	/* Paused (or off screen): the pointer and progress hold still, like a paused video. A screen
	   already arriving still finishes arriving. */
	.paused .pointer,
	.paused .tap,
	.paused .ring,
	.paused .progress {
		animation-play-state: paused;
	}

	.hit {
		position: absolute;
		inset: 0;
		z-index: 5;
		display: grid;
		place-items: center;
		width: 100%;
		cursor: pointer;
		background: transparent;
	}
	.hit:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -4px;
	}
	.badge {
		display: grid;
		place-items: center;
		width: 4rem;
		height: 4rem;
		padding-left: 0.2rem;
		border-radius: 999px;
		background: rgb(0 0 0 / 0.55);
		color: #fff;
		box-shadow: 0 4px 18px rgb(0 0 0 / 0.25);
	}
	.badge.flash {
		animation: tour-flash 600ms ease-out both;
	}
	@keyframes tour-flash {
		from {
			opacity: 1;
			transform: scale(0.85);
		}
		to {
			opacity: 0;
			transform: scale(1.25);
		}
	}
</style>
