<!-- apps/web/src/lib/components/landing/HomepageV2.svelte -->
<!--
  Homepage: seven blocks, told once, mostly in pictures (Dec 1 2026 overload audit; blocks 2
  and 4 added Dec 5): 1 headline + one playing demo · 2 and so can your friends, your agents,
  and their agents (1-2-3 invite stepper) · 3 tell it what changed · 4 screenshots of the
  calendar and the daily brief · 5 bring your agents · 6 what happens with your Google data ·
  7 start with the messy version.
  Strategy: docs/marketing/strategy/project-workspace-rollout-2026-09-10.md
-->
<script lang="ts">
	import { BRAND_TAGLINE, START_PROJECT_CTA } from '$lib/constants/brand';
	import { onMount } from 'svelte';
	import type { Attachment } from 'svelte/attachments';
	import { ArrowRight, Calendar, ListChecks, Mail, ShieldCheck } from '$lib/icons/lucide';
	import { captureEvent } from '$lib/services/posthog';
	import HomeSoloTour from './HomeSoloTour.svelte';
	import HomeSwoopArrow from './HomeSwoopArrow.svelte';
	import HomeTeamStepper from './HomeTeamStepper.svelte';
	import HomeAskAnywhere from './HomeAskAnywhere.svelte';

	const SECTION_ORDER = [
		'hero',
		'team',
		'changes',
		'calendar_brief',
		'agents',
		'google',
		'start'
	] as const;
	const SECTION_VIEW_THRESHOLD = 0.4;

	/**
	 * "How far did they scroll": one `homepage_section_viewed` event the first time 40% of a
	 * block (or half the screen, for a tall block) is visible. Sends nothing without analytics consent (captureEvent no-ops).
	 */
	const trackSection: Attachment<HTMLElement> = (node) => {
		const section = node.dataset.homeSection ?? 'unknown';
		const order = SECTION_ORDER.indexOf(section as (typeof SECTION_ORDER)[number]) + 1;
		const observer = new IntersectionObserver(
			(entries) => {
				// 40% of the block, or half the screen for a block taller than the screen.
				const seen = entries.some(
					(entry) =>
						entry.intersectionRatio >= SECTION_VIEW_THRESHOLD ||
						(entry.isIntersecting &&
							(entry.intersectionRect?.height ?? 0) >= window.innerHeight * 0.5)
				);
				if (!seen) return;
				observer.disconnect();
				void captureEvent('homepage_section_viewed', {
					section,
					section_order: order,
					sections_total: SECTION_ORDER.length
				});
			},
			// Several steps, so a block taller than the screen is re-checked as it scrolls by.
			{ threshold: [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, SECTION_VIEW_THRESHOLD] }
		);
		observer.observe(node);
		return () => observer.disconnect();
	};

	// The calendar and brief section draws the real components live around the visitor's today
	// (HomeLiveWeek). Its code loads when the section gets near the screen; the screenshots
	// show until then and for anyone without JavaScript.
	let LiveWeek = $state<typeof import('./HomeLiveWeek.svelte').default | null>(null);
	const loadLiveWeekNearby: Attachment<HTMLElement> = (node) => {
		const observer = new IntersectionObserver(
			(entries) => {
				if (!entries.some((entry) => entry.isIntersecting)) return;
				observer.disconnect();
				import('./HomeLiveWeek.svelte')
					.then((module) => (LiveWeek = module.default))
					.catch((error) =>
						console.error('[HomepageV2] Live calendar failed to load:', error)
					);
			},
			{ rootMargin: '1200px 0px' }
		);
		observer.observe(node);
		return () => observer.disconnect();
	};

	let demoStepsClicked = 0;
	function handleDemoStep(step: number, reason: 'auto' | 'click') {
		if (reason !== 'click') return;
		demoStepsClicked += 1;
		// One event per visit is enough to know people use the step buttons.
		if (demoStepsClicked === 1)
			void captureEvent('homepage_demo_step_clicked', { step: step + 1 });
	}

	let isExampleOpen = $state(false);
	let ExampleModal = $state<any>(null);
	let PublicProjectView = $state<any>(null);
	let publicProjectLoadFailed = $state(false);
	let exampleComponentsLoadPromise: Promise<void> | undefined;

	function loadExampleComponents(): Promise<void> {
		if (ExampleModal && PublicProjectView) {
			return Promise.resolve();
		}
		if (exampleComponentsLoadPromise) return exampleComponentsLoadPromise;

		publicProjectLoadFailed = false;
		const modalLoad = import('$lib/components/ui/Modal.svelte')
			.then((module) => {
				ExampleModal = module.default;
			})
			.catch((error) => {
				console.error('[HomepageV2] Failed to load the example modal:', error);
			});
		const projectLoad = import(
			'$lib/components/landing/public-project-preview/PublicProjectView.svelte'
		)
			.then((module) => {
				PublicProjectView = module.default;
			})
			.catch((error) => {
				console.error('[HomepageV2] Failed to load PublicProjectView:', error);
				publicProjectLoadFailed = true;
			});

		exampleComponentsLoadPromise = Promise.all([modalLoad, projectLoad])
			.then(() => undefined)
			.finally(() => {
				exampleComponentsLoadPromise = undefined;
			});

		return exampleComponentsLoadPromise;
	}

	function preloadExampleModal() {
		void loadExampleComponents();
	}

	async function openExampleModal() {
		isExampleOpen = true;
		await loadExampleComponents();
	}

	onMount(() => {
		const rawHash = window.location.hash.slice(1);
		if (!rawHash) return;

		let targetId = rawHash;
		try {
			targetId = decodeURIComponent(rawHash);
		} catch {
			// Keep the literal fragment when it is not valid URI-encoded text.
		}

		const target = document.getElementById(targetId);
		if (!target) return;

		// Native fragment scrolling runs before deferred sections have stable geometry.
		// Align once to reveal the path, then again after that reveal has settled.
		const alignTarget = () =>
			target.scrollIntoView({ block: 'start', behavior: 'instant' as ScrollBehavior });

		requestAnimationFrame(() => {
			alignTarget();
			requestAnimationFrame(() => requestAnimationFrame(alignTarget));
		});
	});
</script>

<div class="min-h-screen bg-background text-foreground">
	<!-- ─── 1 · headline + one playing demo ─────────────────────────── -->
	<section class="border-b border-border" data-home-section="hero" {@attach trackSection}>
		<div class="mx-auto max-w-5xl px-3 py-12 sm:px-6 sm:py-16 lg:py-20">
			<div class="mx-auto max-w-3xl space-y-5 text-center">
				<p class="text-sm font-medium text-muted-foreground sm:text-base">
					For creators with too much in their head.
				</p>
				<h1
					class="text-balance text-4xl font-semibold leading-[1.02] tracking-tight sm:text-5xl md:text-6xl"
				>
					{BRAND_TAGLINE}
				</h1>
				<div class="flex flex-wrap items-center justify-center gap-3 pt-1">
					<a
						href="/auth/register"
						class="pressable rounded-md bg-accent px-6 py-3 text-sm font-semibold text-accent-foreground shadow-ink transition-opacity hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 motion-reduce:transition-none"
					>
						{START_PROJECT_CTA}
					</a>
					<button
						type="button"
						onclick={openExampleModal}
						onpointerenter={preloadExampleModal}
						onpointerdown={preloadExampleModal}
						onfocus={preloadExampleModal}
						class="inline-flex min-h-11 items-center gap-2 rounded-md px-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
					>
						Explore the example workspace
						<ArrowRight class="h-4 w-4 shrink-0" />
					</button>
				</div>
			</div>

			<div id="walkthrough" class="mx-auto mt-10 max-w-4xl scroll-mt-4 sm:mt-14">
				<HomeSoloTour onStepChange={handleDemoStep} />
			</div>

			<div class="mx-auto mt-10 max-w-3xl">
				<HomeSwoopArrow />
			</div>
		</div>
	</section>

	<!-- ─── 2 · and so can your friends, your agents, and their agents ── -->
	<section
		id="team"
		class="border-b border-border"
		data-home-section="team"
		{@attach trackSection}
	>
		<!-- Extra room on top: the hero's arrow swoops down into it. -->
		<div class="mx-auto max-w-5xl px-3 pb-12 pt-20 sm:px-6 sm:pb-16 sm:pt-24">
			<HomeTeamStepper />
		</div>
	</section>

	<!-- ─── 3 · tell it what changed: only the row that moved ───────── -->
	<section
		id="loop"
		class="border-b border-border"
		data-home-section="changes"
		{@attach trackSection}
	>
		<div class="mx-auto max-w-5xl px-3 py-12 sm:px-6 sm:py-16">
			<div class="text-center">
				<h2 class="text-2xl font-semibold tracking-tight sm:text-3xl">
					Tell it what changed. See exactly what moved.
				</h2>
				<p class="mx-auto mt-2 max-w-xl text-sm text-muted-foreground sm:text-base">
					One sentence in. The right task or calendar block changes, and nothing else.
				</p>
			</div>

			<div class="mt-8 grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2">
				<article
					class="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 sm:p-5"
				>
					<p class="micro-label text-muted-foreground">Update a task</p>
					<p
						class="ml-auto max-w-sm rounded-lg rounded-br-sm bg-accent px-3 py-2 text-sm text-accent-foreground"
					>
						Push the beta-reader pass out a week and bump it to priority 1.
					</p>
					<div
						class="mt-auto flex flex-wrap items-center justify-between gap-2 rounded-md border border-accent/50 bg-background px-3 py-2.5"
					>
						<span class="flex items-center gap-2 text-sm font-semibold">
							<ListChecks class="h-4 w-4 text-muted-foreground" />
							Beta-reader pass
						</span>
						<span class="text-sm tabular-nums">
							Due <span class="text-muted-foreground line-through">Aug 17</span>
							<span class="rounded bg-accent/15 px-1 font-semibold text-accent"
								>Aug 24</span
							>
							· <span class="text-muted-foreground line-through">P2</span>
							<span class="rounded bg-accent/15 px-1 font-semibold text-accent"
								>P1</span
							>
						</span>
					</div>
				</article>

				<article
					class="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 sm:p-5"
				>
					<p class="micro-label text-muted-foreground">Move something on your calendar</p>
					<p
						class="ml-auto max-w-sm rounded-lg rounded-br-sm bg-accent px-3 py-2 text-sm text-accent-foreground"
					>
						Move my chapter 13 writing block to Thursday afternoon.
					</p>
					<div
						class="mt-auto flex flex-wrap items-center justify-between gap-2 rounded-md border border-accent/50 bg-background px-3 py-2.5"
					>
						<span class="flex items-center gap-2 text-sm font-semibold">
							<Calendar class="h-4 w-4 text-muted-foreground" />
							Writing block: chapter 13
						</span>
						<span class="text-sm tabular-nums">
							<span class="text-muted-foreground line-through">Tue 9 AM</span>
							<span class="rounded bg-accent/15 px-1 font-semibold text-accent"
								>Thu 2 PM</span
							>
						</span>
					</div>
				</article>
			</div>
		</div>
	</section>

	<!-- ─── 4 · what it looks like: the calendar and the daily brief ─────
	     Drawn live for today by HomeLiveWeek once it loads. Before that: screenshots of the real
	     components with made-up data, captured from
	     /design-system/home-shots/{calendar,daily-brief} (?phone=1 for the calendar's
	     phone shot). Phones get their own captures through <source media>. Light and dark
	     swap on the site's dark class; a lazy image that is display:none never downloads. -->
	{#snippet homeShot(name: string, alt: string, size: [number, number, number, number])}
		{@const [width, height, phoneWidth, phoneHeight] = size}
		{#each ['light', 'dark'] as const as theme (theme)}
			<picture>
				<source
					media="(max-width: 640px)"
					srcset="/home/{name}-phone-{theme}.webp"
					width={phoneWidth}
					height={phoneHeight}
				/>
				<img
					src="/home/{name}-{theme}.webp"
					{alt}
					{width}
					{height}
					loading="lazy"
					decoding="async"
					class="h-auto w-full rounded-lg shadow-ink {theme === 'light'
						? 'block dark:hidden'
						: 'hidden dark:block'}"
				/>
			</picture>
		{/each}
	{/snippet}
	<section
		id="calendar-and-brief"
		class="border-b border-border"
		data-home-section="calendar_brief"
		{@attach trackSection}
	>
		<div class="mx-auto max-w-5xl px-3 py-12 sm:px-6 sm:py-16">
			<div class="text-center">
				<h2 class="text-2xl font-semibold tracking-tight sm:text-3xl">
					See your week. Start each morning with a brief.
				</h2>
				<p class="mx-auto mt-2 max-w-xl text-sm text-muted-foreground sm:text-base">
					Tasks, work blocks and Google events share one calendar. Each morning, a short
					brief tells you where to start.
				</p>
			</div>

			<div class="mt-8" {@attach loadLiveWeekNearby}>
				{#if LiveWeek}
					<LiveWeek />
				{:else}
					<!-- 3fr / 2fr matches the two captures' widths, so both show at the same scale. -->
					<div
						class="grid grid-cols-[minmax(0,1fr)] items-start gap-8 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] md:gap-5"
					>
						<figure>
							{@render homeShot(
								'calendar',
								'BuildOS calendar with project tasks, due dates, work blocks like a writing block for chapter 13, and Google Calendar events.',
								[1000, 642, 400, 373]
							)}
							<figcaption class="mt-3 text-center text-sm text-muted-foreground">
								Your calendar: tasks, work blocks and Google events in one place.
							</figcaption>
						</figure>

						<figure>
							{@render homeShot(
								'daily-brief',
								'A BuildOS daily brief: a short read on the day, what is due, what got done, and a Start Here list of three tasks.',
								[664, 680, 400, 744]
							)}
							<figcaption class="mt-3 text-center text-sm text-muted-foreground">
								Your daily brief, ready each morning in the app, or in your inbox if
								you turn on email.
							</figcaption>
						</figure>
					</div>
				{/if}
			</div>
		</div>
	</section>

	<!-- ─── 5 · ask what's going on, from your AI or from BuildOS ─────── -->
	<section
		id="agents"
		class="border-b border-border bg-card/30"
		data-home-section="agents"
		{@attach trackSection}
	>
		<div class="mx-auto max-w-5xl px-3 py-12 sm:px-6 sm:py-16">
			<HomeAskAnywhere />
		</div>
	</section>

	<!-- ─── 6 · Google data, in plain words (people ask; Google review expects it) ── -->
	<section
		id="google-integrations"
		class="border-b border-border"
		data-home-section="google"
		{@attach trackSection}
	>
		<div class="mx-auto max-w-5xl px-3 py-12 sm:px-6 sm:py-16">
			<div class="text-center">
				<h2 class="text-2xl font-semibold tracking-tight sm:text-3xl">
					What happens with your Google data
				</h2>
				<p class="mx-auto mt-2 max-w-2xl text-sm text-muted-foreground sm:text-base">
					BuildOS works without Google. Calendar and Gmail are separate, optional
					connections you turn on yourself.
				</p>
			</div>

			<div class="mt-8 grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-3">
				<article class="rounded-lg border border-border bg-card p-4 sm:p-5">
					<div class="flex items-center gap-2">
						<Calendar class="h-4 w-4 text-muted-foreground" />
						<h3 class="text-base font-semibold">Google Calendar</h3>
					</div>
					<p class="mt-2 text-sm leading-relaxed text-muted-foreground">
						Shows your schedule and answers questions about it. It creates, moves, or
						deletes events when you ask. For events it didn't create, it never stores
						descriptions, locations, or attendees.
					</p>
				</article>

				<article class="rounded-lg border border-border bg-card p-4 sm:p-5">
					<div class="flex items-center gap-2">
						<Mail class="h-4 w-4 text-muted-foreground" />
						<h3 class="text-base font-semibold">Gmail, read-only</h3>
					</div>
					<p class="mt-2 text-sm leading-relaxed text-muted-foreground">
						Searched only when you ask, like "did anything come in about my book?" It
						can't send, delete, or label mail, and we don't keep your email subjects or
						text.
					</p>
				</article>

				<article class="rounded-lg border border-border bg-card p-4 sm:p-5">
					<div class="flex items-center gap-2">
						<ShieldCheck class="h-4 w-4 text-muted-foreground" />
						<h3 class="text-base font-semibold">What we never do</h3>
					</div>
					<p class="mt-2 text-sm leading-relaxed text-muted-foreground">
						Sell it, use it for ads, or train AI models on it. Disconnect anytime in
						Settings: we revoke access at Google and delete the stored credentials.
					</p>
				</article>
			</div>

			<p class="mt-5 text-center text-xs text-muted-foreground sm:text-sm">
				Details in the
				<a class="font-medium text-foreground underline underline-offset-4" href="/privacy"
					>Privacy Policy</a
				>
				and
				<a class="font-medium text-foreground underline underline-offset-4" href="/terms"
					>Terms of Service</a
				>.
			</p>
		</div>
	</section>

	<!-- ─── 7 · close ───────────────────────────────────────────────── -->
	<section class="py-14 sm:py-20" data-home-section="start" {@attach trackSection}>
		<div class="mx-auto max-w-3xl px-4 text-center sm:px-6">
			<h2 class="text-3xl font-semibold tracking-tight sm:text-4xl">
				Start with the messy version.
			</h2>
			<p class="mx-auto mt-4 max-w-xl text-base leading-relaxed text-muted-foreground">
				Bring one thing you're working on, in whatever words you have.
			</p>
			<div class="mt-7 flex flex-wrap items-center justify-center gap-3">
				<a
					href="/auth/register"
					class="pressable rounded-md bg-accent px-6 py-3 text-sm font-semibold text-accent-foreground transition-opacity hover:opacity-90 motion-reduce:transition-none focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
				>
					{START_PROJECT_CTA}
				</a>
				<a
					href="/blogs/philosophy"
					class="pressable rounded-md border border-border bg-background px-6 py-3 text-sm font-semibold transition-colors hover:border-foreground/40 hover:bg-muted/40 motion-reduce:transition-none focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
				>
					Read the philosophy
				</a>
			</div>
		</div>
	</section>
</div>

{#if isExampleOpen && ExampleModal}
	<ExampleModal
		isOpen={isExampleOpen}
		onClose={() => (isExampleOpen = false)}
		size="xl"
		title="Example workspace in BuildOS"
		ariaLabel="Example BuildOS workspace"
	>
		{#if PublicProjectView}
			<PublicProjectView embedded />
		{:else if publicProjectLoadFailed}
			<div class="px-4 sm:px-6 py-12 text-center text-sm text-muted-foreground">
				Couldn't load the example workspace. Close this and try again.
			</div>
		{:else}
			<div
				class="px-4 sm:px-6 py-16 flex items-center justify-center gap-2 text-sm text-muted-foreground"
			>
				<span
					aria-hidden="true"
					class="h-5 w-5 rounded-full border-2 border-border border-t-accent animate-spin motion-reduce:animate-none"
				></span>
				<span>Loading example workspace…</span>
			</div>
		{/if}
	</ExampleModal>
{/if}
