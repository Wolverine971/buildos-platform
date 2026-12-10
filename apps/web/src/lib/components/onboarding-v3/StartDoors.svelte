<!-- apps/web/src/lib/components/onboarding-v3/StartDoors.svelte -->
<!-- The first setup screen: two doors. "Have my AI set it up" connects the AI app the person
     already uses (picker, picture walkthrough, a status line that turns green when it connects,
     and a prompt to paste). "Show me how it works" is a short tour. Someone who joined another
     person's project sees the same doors aimed at that project ("You're in Spring Launch"). -->
<script lang="ts" module>
	export type StartDoor = 'ai' | 'learn';
	export type JoinedProject = {
		id: string;
		name: string;
		role: 'owner' | 'editor' | 'viewer' | null;
		ownerName: string | null;
		/** 'off': the owner keeps AI agents out of this project for this member. */
		agentAccess?: 'on' | 'off';
	};
</script>

<script lang="ts">
	import { tick } from 'svelte';
	import { captureEvent } from '$lib/services/posthog';
	import { writeConnectProjectHint } from '$lib/utils/connect-project-hint';
	import ConnectHub from '$lib/components/agent-setup/connect/ConnectHub.svelte';
	import ConnectLiveCheck from '$lib/components/agent-setup/connect/ConnectLiveCheck.svelte';
	import CopyField from '$lib/components/agent-setup/connect/CopyField.svelte';
	import {
		connectApp,
		type ConnectAppId,
		type ConnectMethod
	} from '$lib/components/agent-setup/connect/connect-guides';
	import Button from '$lib/components/ui/Button.svelte';
	import {
		ArrowLeft,
		ArrowRight,
		Bot,
		CircleCheck,
		Compass,
		FolderOpen,
		ListChecks,
		MessageSquare,
		Sun
	} from '$lib/icons/lucide';

	let {
		joined = null,
		busy = false,
		onFinish,
		onOwnProject
	}: {
		/** Set when this person joined someone else's project. */
		joined?: JoinedProject | null;
		busy?: boolean;
		/** New account: go on to "What are you working on?". Joined: open the project. */
		onFinish: (door: StartDoor | null) => void;
		/** Joined only: skip to making a project of their own. */
		onOwnProject?: () => void;
	} = $props();

	let door = $state<StartDoor | null>(null);
	let slide = $state(0);
	let appId = $state<ConnectAppId>('chatgpt');
	let method = $state<ConnectMethod>('signin');
	let openedAt = $state(0);
	/** Kept here so going Back and in again doesn't reset a connection already seen. */
	let confirmation = $state<{
		appId: ConnectAppId;
		method: ConnectMethod;
		name: string;
	} | null>(null);
	const connected = $derived(
		confirmation?.appId === appId && confirmation.method === method ? confirmation.name : null
	);
	let root = $state<HTMLDivElement>();

	const appName = $derived(connectApp(appId)?.name ?? 'your AI');
	const projectName = $derived(joined?.name ?? '');
	const owner = $derived(joined?.ownerName ?? 'The owner');
	const aiOff = $derived(joined?.agentAccess === 'off');
	const viewer = $derived(joined?.role === 'viewer');
	const projectUrl = $derived(
		joined && typeof window !== 'undefined'
			? `${window.location.origin}/projects/${joined.id}`
			: ''
	);
	const prompt = $derived(
		joined
			? `Use BuildOS to open the “${projectName}” project${projectUrl ? ` (${projectUrl})` : ''}. Catch me up: what it's about, what's happening now, what's next, and where I could help.`
			: "Use BuildOS to set up my first project. Ask me a few questions about what I'm working on, then create the project with tasks, a short plan, and a clear next step."
	);

	// Real BuildOS screens (the homepage tour's captures, sample data) with the spot ringed, so
	// each card shows where the thing lives instead of only naming it (2026-12-09).
	type Spot = { left: number; top: number; width: number; height: number };
	type Picture = { src: string; phone?: string; alt: string; spot?: Spot };
	const pictures = {
		team: {
			src: '/home/tour/project-light.webp',
			phone: '/home/tour/project-phone-light.webp',
			alt: 'A shared project with its Team box: who is in it and what each person changed',
			spot: { left: 4, top: 49, width: 36, height: 44 }
		},
		work: {
			src: '/home/tour/changed-light.webp',
			phone: '/home/tour/changed-phone-light.webp',
			alt: 'The Structure tab: the project’s tasks on a board',
			spot: { left: 13.5, top: 31.5, width: 10, height: 7 }
		},
		ask: {
			src: '/home/tour/ask-light.webp',
			phone: '/home/tour/ask-phone-light.webp',
			alt: 'The project chat answering “What’s going on?” with what changed',
			spot: { left: 20, top: 84, width: 60, height: 13 }
		},
		brief: {
			src: '/home/daily-brief-light.webp',
			phone: '/home/daily-brief-phone-light.webp',
			alt: 'A morning brief listing what matters today'
		},
		today: {
			src: '/home/tour/today-light.webp',
			phone: '/home/tour/today-phone-light.webp',
			alt: 'BuildOS home with today’s list and your projects'
		},
		ai: {
			src: '/home/chatgpt-web.webp',
			phone: '/home/chatgpt-web-phone.webp',
			alt: 'ChatGPT calling BuildOS to catch someone up on a project',
			spot: { left: 13, top: 35.5, width: 31, height: 8.5 }
		}
	} satisfies Record<string, Picture>;

	const slides = $derived([
		joined
			? {
					icon: FolderOpen,
					picture: pictures.team as Picture,
					title: `${projectName} is a shared project`,
					body: `${owner} and everyone they invite see the same tasks, docs and next steps. ${
						joined.role === 'viewer'
							? 'You can read everything in it.'
							: 'You can add and change tasks, docs and plans.'
					}`
				}
			: {
					icon: MessageSquare,
					picture: pictures.today as Picture,
					title: 'Say what’s on your mind',
					body: 'Type or talk through what you’re working on. Messy is fine. BuildOS turns it into a project.'
				},
		{
			icon: ListChecks,
			picture: pictures.work as Picture,
			title: 'A project holds the work',
			body: 'Tasks, docs, goals and plans live in one place. The Structure tab shows them all, with a clear next step at the top.'
		},
		joined
			? {
					icon: MessageSquare,
					picture: pictures.ask as Picture,
					title: 'Ask the project anything',
					// Viewers can read and ask, not add work.
					body:
						joined.role === 'viewer'
							? 'Click the BuildOS brain button at the top of the project to open its chat, then ask what’s going on or what’s next.'
							: 'Click the BuildOS brain button at the top of the project to open its chat. Ask what’s going on, or add work by just saying it.'
				}
			: {
					icon: Sun,
					picture: pictures.brief as Picture,
					title: 'Each day starts with a brief',
					body: 'A short morning brief tells you what matters today across your projects.'
				},
		...(aiOff
			? []
			: [
					{
						icon: Bot,
						picture: pictures.ai as Picture,
						title: 'Your AI can work in it too',
						body: joined
							? `Connect ChatGPT, Claude or Codex and it can read ${projectName} and catch you up${viewer ? '' : ', add tasks and update docs'}. You choose which projects it sees.`
							: 'Connect ChatGPT, Claude or Codex and it can read your projects, add tasks and update docs. You choose which projects it sees.'
					}
				])
	]);
	const current = $derived(slides[slide] ?? slides[0]!);
	const lastSlide = $derived(slide >= slides.length - 1);
	const finishLabel = $derived(joined ? `Open ${projectName}` : 'Start my first project');

	/** Screen readers land on the new heading; everyone lands at the top. */
	async function focusHeading() {
		await tick();
		const heading = root?.querySelector('h1');
		heading?.setAttribute('tabindex', '-1');
		heading?.focus({ preventScroll: true });
		window.scrollTo({ top: 0, behavior: 'instant' });
	}

	function choose(next: StartDoor) {
		door = next;
		slide = 0;
		if (next === 'ai' && !openedAt) openedAt = Date.now();
		// The approval screen pre-ticks this project ("All my projects" leaves shared ones out).
		if (next === 'ai' && joined) writeConnectProjectHint(joined.id);
		captureEvent('onboarding_door_chosen', { door: next, joined_project: Boolean(joined) });
		void focusHeading();
	}

	function keepSetupOpen(event: MouseEvent) {
		const link = (event.target as HTMLElement | null)?.closest('a[href]');
		const href = link?.getAttribute('href') ?? '';
		if (!link || href.startsWith('#')) return;
		link.setAttribute('target', '_blank');
		link.setAttribute('rel', 'noreferrer');
	}

	function back() {
		door = null;
		void focusHeading();
	}
</script>

<div class="mx-auto max-w-4xl px-4 py-8 sm:py-12" bind:this={root}>
	{#if door === null}
		<div class="mx-auto max-w-2xl text-center">
			{#if joined}
				<p class="text-sm text-muted-foreground">
					{joined.ownerName ? `${joined.ownerName}’s project` : 'A shared project'}{viewer
						? '. You can read everything in it.'
						: joined.role === 'editor'
							? '. You’re an editor.'
							: ''}
				</p>
				<h1 class="mt-2 text-3xl font-medium text-foreground sm:text-4xl">
					You’re in {projectName}
				</h1>
				<p class="mt-3 text-lg text-muted-foreground">
					{aiOff
						? 'Take a quick tour, then you’re in.'
						: 'Two ways to get going. Pick one; you can do the other anytime.'}
				</p>
			{:else}
				<h1 class="text-3xl font-medium text-foreground sm:text-4xl">
					How do you want to start?
				</h1>
				<p class="mt-3 text-lg text-muted-foreground">
					BuildOS keeps your projects: the tasks, the docs and what’s next. Your AI can
					set it up for you, or we can show you around first.
				</p>
			{/if}
		</div>

		<div class="mt-8 grid gap-4 {aiOff ? 'mx-auto max-w-md' : 'sm:grid-cols-2'}">
			{#if !aiOff}
				<button type="button" class="door" onclick={() => choose('ai')}>
					<span class="door-icon"><Bot class="h-6 w-6" aria-hidden="true" /></span>
					<span class="block text-xl font-semibold text-foreground">
						{joined ? 'Have my AI catch me up' : 'Have my AI set it up'}
					</span>
					<span class="mt-2 block text-sm text-muted-foreground">
						{joined
							? `Connect ChatGPT, Claude, Codex or another AI you already use, so it can read ${projectName} and tell you what’s going on.`
							: 'Connect ChatGPT, Claude, Codex or another AI you already use. It asks a few questions and builds your first project.'}
					</span>
					<span
						class="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-accent"
					>
						About 2 minutes <ArrowRight class="h-4 w-4" aria-hidden="true" />
					</span>
				</button>
			{/if}
			<button type="button" class="door" onclick={() => choose('learn')}>
				<span class="door-icon"><Compass class="h-6 w-6" aria-hidden="true" /></span>
				<span class="block text-xl font-semibold text-foreground">
					{joined ? 'Show me around' : 'Show me how it works'}
				</span>
				<span class="mt-2 block text-sm text-muted-foreground">
					{joined
						? `A quick tour of how ${projectName} is organized, then you’re in.`
						: 'A quick tour of how BuildOS works, then you start your first project.'}
				</span>
				<span
					class="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-accent"
				>
					About 1 minute <ArrowRight class="h-4 w-4" aria-hidden="true" />
				</span>
			</button>
		</div>

		<div class="mt-8 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm">
			{#if joined}
				<button type="button" class="quiet" disabled={busy} onclick={() => onFinish(null)}>
					Skip, open {projectName}
				</button>
				<button
					type="button"
					class="quiet"
					disabled={busy}
					onclick={() => onOwnProject?.()}
				>
					Start a project of my own
				</button>
			{:else}
				<button type="button" class="quiet" disabled={busy} onclick={() => onFinish(null)}>
					Skip, I’ll describe my project
				</button>
			{/if}
		</div>
	{:else}
		<button type="button" class="quiet -ml-3 inline-flex items-center gap-1.5" onclick={back}>
			<ArrowLeft class="h-4 w-4" aria-hidden="true" /> Back
		</button>

		{#if door === 'ai'}
			<h1 class="mt-3 text-3xl font-medium text-foreground">Connect your AI</h1>
			<p class="mt-2 max-w-2xl text-muted-foreground">
				Pick the app you already use and follow the steps. When you approve it in BuildOS,
				the line below turns green.
			</p>
			{#if joined}
				<p class="mt-2 max-w-2xl text-sm font-medium text-foreground">
					On the BuildOS approval screen, {projectName} is already ticked. Keep it ticked so
					your AI can see it.
				</p>
			{/if}
			<div class="mt-6">
				<!-- Guide and key links open in a new tab so setup stays where it is. -->
				<div onclickcapture={keepSetupOpen} role="presentation">
					<ConnectHub bind:appId bind:method />
				</div>
			</div>
			<div class="mt-6 grid gap-4">
				{#if connected}
					<div
						class="flex items-start gap-3 rounded-lg border border-success/40 bg-success/10 px-4 py-3"
						role="status"
					>
						<CircleCheck
							class="mt-0.5 h-5 w-5 shrink-0 text-success"
							aria-hidden="true"
						/>
						<p class="text-sm">
							<span class="font-semibold">Your AI is connected.</span>
							<span class="text-muted-foreground">BuildOS sees "{connected}".</span>
						</p>
					</div>
				{:else}
					<ConnectLiveCheck
						compact
						{appId}
						{method}
						since={openedAt}
						active={door === 'ai'}
						onConnected={(name) => (confirmation = { appId, method, name })}
					/>
				{/if}
				<div>
					<h2 class="text-lg font-semibold text-foreground">
						{connected ? 'Now paste this' : 'Once it’s connected, paste this'} into {appName}
					</h2>
					<CopyField label="Your first message" value={prompt} />
				</div>
			</div>
			<div class="mt-8 flex flex-wrap items-center gap-3">
				<Button variant="primary" size="lg" loading={busy} onclick={() => onFinish('ai')}>
					{joined ? `Open ${projectName}` : connected ? 'Continue' : 'Continue setup'}
					<ArrowRight class="ml-2 h-4 w-4" aria-hidden="true" />
				</Button>
				<button type="button" class="quiet" onclick={() => choose('learn')}>
					Show me how it works instead
				</button>
			</div>
		{:else}
			{@const Icon = current.icon}
			<div class="mx-auto mt-4 max-w-2xl">
				<p class="text-sm text-muted-foreground">{slide + 1} of {slides.length}</p>
				<div
					class="mt-3 overflow-hidden rounded-xl border border-border bg-card shadow-ink tx tx-frame tx-weak"
					aria-live="polite"
				>
					{#if current.picture}
						<div class="tour-shot">
							<picture>
								{#if current.picture.phone}
									<source
										media="(max-width: 639px)"
										srcset={current.picture.phone}
									/>
								{/if}
								<img src={current.picture.src} alt={current.picture.alt} />
							</picture>
							{#if current.picture.spot}
								<span
									class="tour-spot"
									aria-hidden="true"
									style="left:{current.picture.spot.left}%;top:{current.picture
										.spot.top}%;width:{current.picture.spot
										.width}%;height:{current.picture.spot.height}%"
								></span>
							{/if}
						</div>
					{/if}
					<div class="p-6 sm:p-8">
						<span class="door-icon"><Icon class="h-6 w-6" aria-hidden="true" /></span>
						<h1 class="text-2xl font-semibold text-foreground sm:text-3xl">
							{current.title}
						</h1>
						<p class="mt-3 text-lg text-muted-foreground">{current.body}</p>
					</div>
				</div>
				<div class="mt-3 flex justify-center gap-2" aria-hidden="true">
					{#each slides as item, index (item.title)}
						<span
							class="h-1.5 w-6 rounded-full {index === slide
								? 'bg-accent'
								: 'bg-border'}"
						></span>
					{/each}
				</div>
				<div class="mt-6 flex flex-wrap items-center justify-between gap-3">
					<Button variant="outline" disabled={slide === 0} onclick={() => (slide -= 1)}>
						Back
					</Button>
					{#if lastSlide}
						<Button variant="primary" loading={busy} onclick={() => onFinish('learn')}>
							{finishLabel}
							<ArrowRight class="ml-2 h-4 w-4" aria-hidden="true" />
						</Button>
					{:else}
						<Button variant="primary" onclick={() => (slide += 1)}>
							Next <ArrowRight class="ml-2 h-4 w-4" aria-hidden="true" />
						</Button>
					{/if}
				</div>
				{#if lastSlide}
					<div
						class="mt-6 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm"
					>
						{#if !aiOff}
							<button type="button" class="quiet" onclick={() => choose('ai')}>
								Connect my AI too
							</button>
						{/if}
						<a
							class="quiet"
							href="/docs/getting-started"
							target="_blank"
							rel="noreferrer">Read the full guide</a
						>
					</div>
				{/if}
			</div>
		{/if}
	{/if}
</div>

<style>
	/* A real screen, cropped to its top, with the spot to look at ringed in the accent. */
	.tour-shot {
		position: relative;
		aspect-ratio: 16 / 10;
		overflow: hidden;
		border-bottom: 1px solid hsl(var(--border));
		background: #fff;
	}
	.tour-shot img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
		object-position: top;
	}
	.tour-spot {
		position: absolute;
		border: 3px solid hsl(var(--accent));
		border-radius: 10px;
		box-shadow: 0 0 0 9999px rgb(0 0 0 / 0.18);
	}
	/* Phone pictures are framed differently, so the ring only shows on the wide picture. */
	@media (max-width: 639px) {
		.tour-shot {
			aspect-ratio: 4 / 5;
		}
		.tour-spot {
			display: none;
		}
	}
	.door {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		justify-content: flex-start;
		width: 100%;
		min-height: 12rem;
		padding: 1.5rem;
		text-align: left;
		border-radius: 0.75rem;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
		box-shadow: var(--shadow-ink, 0 1px 2px rgb(0 0 0 / 0.06));
		cursor: pointer;
		transition:
			border-color 0.15s,
			transform 0.15s;
	}
	.door:hover {
		border-color: hsl(var(--accent));
		transform: translateY(-2px);
	}
	.door:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
	}
	.door-icon {
		display: inline-grid;
		place-items: center;
		width: 2.75rem;
		height: 2.75rem;
		margin-bottom: 1rem;
		border-radius: 0.625rem;
		background: hsl(var(--accent) / 0.12);
		color: hsl(var(--accent));
	}
	.quiet {
		display: inline-flex;
		align-items: center;
		min-height: 2.75rem;
		padding: 0 0.75rem;
		border-radius: 0.5rem;
		color: hsl(var(--muted-foreground));
		text-decoration: underline;
		text-underline-offset: 4px;
	}
	.quiet:hover {
		color: hsl(var(--foreground));
	}
	.quiet:focus-visible {
		outline: 2px solid hsl(var(--ring));
	}
	.quiet:disabled {
		opacity: 0.6;
	}
	@media (prefers-reduced-motion: reduce) {
		.door {
			transition: none;
		}
		.door:hover {
			transform: none;
		}
	}
</style>
