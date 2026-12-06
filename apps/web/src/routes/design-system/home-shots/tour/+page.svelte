<!-- apps/web/src/routes/design-system/home-shots/tour/+page.svelte -->
<!-- Screenshot harness for the homepage tour: one person's day in BuildOS, drawn by the app's
     real components with sample data (tour-fixtures.ts). `?frame=` picks the screen (today,
     workspace, project, ask, change, changed) and `?phone=1` the phone layout. The shot is the
     [data-shot="tour"] element, 960x600 (phone 390x720); click targets carry data-tour-target.
     No database, no network: tour-stub.ts answers the components' API calls in the browser. -->
<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { page } from '$app/state';
	import { pushState } from '$app/navigation';
	import Navigation from '$lib/components/layout/Navigation.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import ProjectDesktop from '$lib/components/projects/desktop/ProjectDesktop.svelte';
	import { handCardArrival } from '$lib/components/projects/desktop/card-arrival';
	import TodayPickCard from '$lib/components/today/TodayPickCard.svelte';
	import TodayPlanButton from '$lib/components/today/TodayPlanButton.svelte';
	import TodayTaskGroups from '$lib/components/today/TodayTaskGroups.svelte';
	import RecentActivityPanels from '$lib/components/dashboard/RecentActivityPanels.svelte';
	import WhatChangedSection from '$lib/components/today/WhatChangedSection.svelte';
	import { Calendar, Plus, RefreshCcw } from '$lib/icons/lucide';
	import TourChat from './TourChat.svelte';
	import { askMessages, askTimeline, changeMessages, changeTimeline, focus } from './tour-chat';
	import {
		GOAL_ID,
		LAUNCH_WEEK_PLAN_ID,
		PLAN_ID,
		PROJECT_ID,
		TODAY_PICKS,
		WORKSPACE_PROJECTS,
		YOU,
		recentActivity,
		todayTasks,
		whatChangedFeed
	} from './tour-fixtures';
	import { installTourStub, setTourStage } from './tour-stub';

	type Frame = 'today' | 'workspace' | 'project' | 'ask' | 'change' | 'changed';
	const FRAMES: Frame[] = ['today', 'workspace', 'project', 'ask', 'change', 'changed'];

	const params = page.url.searchParams;
	const asked = params.get('frame') as Frame | null;
	const frame: Frame = asked && FRAMES.includes(asked) ? asked : 'today';
	const phone = params.get('phone') === '1';
	/** Which project tab the card opens on (project: Overview, changed: Structure). */
	const tab = params.get('tab') ?? (frame === 'changed' ? 'work' : 'overview');

	/**
	 * Structure's view (outline, board or timeline). `changed` uses the board: its cards say
	 * when a task is due in relative words ("in 5d"), where the outline prints a calendar date.
	 */
	const view = params.get('view') ?? (frame === 'changed' ? 'board' : null);

	// Before any component mounts: their API calls get the sample answers.
	setTourStage(frame === 'changed' ? 'after' : 'before');
	const removeStub = installTourStub();

	// The outline opens with the goal and its plans unfolded (remembered per project, so this
	// only touches the sample project). A view asked for in the address is put back after.
	const TASK_VIEW_KEY = 'buildos:project-task-view';
	const savedView = localStorage.getItem(TASK_VIEW_KEY);
	localStorage.setItem(
		`buildos:structure:${PROJECT_ID}`,
		JSON.stringify({
			open: [GOAL_ID, PLAN_ID, LAUNCH_WEEK_PLAN_ID],
			closed: [],
			showDone: true
		})
	);
	if (view) localStorage.setItem(TASK_VIEW_KEY, view);

	const user = {
		id: YOU,
		name: 'You',
		email: 'you@example.com',
		is_admin: false,
		completed_onboarding: true
	};
	const projectCard = frame === 'project' || frame === 'changed';
	const feed = whatChangedFeed();
	const agendaTasks = todayTasks();
	const DUE_WORDS: Record<number, string> = { 2: 'Due in 2 days', 3: 'Due in 3 days' };

	let shot = $state<HTMLElement | null>(null);

	/** Puts the person's own Structure view back once the card has read the tour's. */
	function restoreView() {
		if (!view) return;
		if (savedView === null) localStorage.removeItem(TASK_VIEW_KEY);
		else localStorage.setItem(TASK_VIEW_KEY, savedView);
	}

	/** Marks the clickable element around the words `title` (a task card or row). */
	function markByText(title: string, target: string) {
		if (!shot) return false;
		const walker = document.createTreeWalker(shot, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			if (node.textContent?.trim() !== title) continue;
			const el = node.parentElement?.closest<HTMLElement>('button, a, [role="treeitem"], li');
			if (!el) continue;
			el.setAttribute('data-tour-target', target);
			return true;
		}
		return false;
	}

	/** Marks a real component's element as the tour's click target (it has no prop for it). */
	function mark(selector: string, target: string, closest?: string) {
		const found = shot?.querySelector<HTMLElement>(selector);
		const el = closest ? (found?.closest<HTMLElement>(closest) ?? found) : found;
		el?.setAttribute('data-tour-target', target);
		return Boolean(el);
	}

	onMount(() => {
		let stopped = false;
		const timers: ReturnType<typeof setTimeout>[] = [];
		// The project card opens the way a tile press opens it: the desktop's shallow history.
		if (projectCard) {
			if (tab !== 'overview') handCardArrival(PROJECT_ID, { view: tab });
			void tick().then(() =>
				pushState('', { ...page.state, desktopCard: PROJECT_ID, desktopDepth: 1 })
			);
		}
		// Targets live inside real components; mark them once they have drawn.
		const marks: Record<Frame, () => boolean> = {
			// Phones reach the Workspace through the nav's menu button.
			today: () =>
				mark(
					phone
						? 'nav button[aria-label="Toggle mobile menu"]'
						: 'nav a[href="/projects"]',
					'workspace-link'
				),
			workspace: () =>
				mark(
					`[data-desk-tile="${PROJECT_ID}"]`,
					'project-tile',
					'button, a, [role="button"]'
				),
			project: () => mark('.card-chat', 'chat-button'),
			ask: () => mark('[data-composer-wrap] > *', 'composer'),
			change: () => true,
			changed: () => {
				const done = markByText('Book the launch photographer', 'changed-task');
				if (!done) return false;
				restoreView();
				// Phones show one board column at a time: bring the changed task's into view.
				const card = shot?.querySelector<HTMLElement>('[data-tour-target="changed-task"]');
				const board = card?.closest<HTMLElement>('.kanban-scroll');
				// (The board snaps each column to its start.)
				if (phone && card && board)
					board.scrollLeft +=
						card.getBoundingClientRect().left - board.getBoundingClientRect().left;
				return true;
			}
		};
		const tryMark = (left: number) => {
			if (stopped || marks[frame]() || left <= 0) return;
			timers.push(setTimeout(() => tryMark(left - 1), 150));
		};
		tryMark(40);
		return () => {
			stopped = true;
			timers.forEach(clearTimeout);
			removeStub();
			restoreView();
		};
	});
</script>

<svelte:head>
	<meta name="robots" content="noindex" />
	<title>Homepage shot: tour</title>
</svelte:head>

<div
	{@attach (node: HTMLDivElement) => void (shot = node)}
	data-shot="tour"
	data-frame={frame}
	class="tour-shot bg-background"
	class:phone
>
	<div class="tour-app">
		{#if frame === 'ask' || frame === 'change'}
			<!-- The project's chat button opens the full chat window over the page. -->
			<div class="chat-stage">
				<TourChat
					messages={frame === 'ask' ? askMessages : changeMessages(phone)}
					timelineItems={frame === 'ask' ? askTimeline : changeTimeline}
					{focus}
					anchorText={frame === 'change'
						? 'Move the photographer task'
						: 'What’s going on with'}
				/>
			</div>
		{:else}
			<Navigation
				{user}
				completedOnboarding={true}
				onboardingProgress={100}
				hasConnectedAgents={true}
			/>

			{#if frame === 'today'}
				<!-- The Today page's own layout (routes/today), with its real parts. -->
				<main class="mx-auto max-w-3xl px-3 py-4 sm:px-5 sm:py-6">
					<header>
						<div class="flex items-center justify-between gap-3">
							<div class="min-w-0">
								<div class="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
									<h1 class="text-2xl font-medium text-foreground">Today</h1>
									<p class="text-xs text-muted-foreground">
										Your day, at a glance
									</p>
								</div>
								<p class="mt-0.5 text-xs text-muted-foreground">
									<span class="font-medium tabular-nums text-foreground">2</span>
									events
									<span class="mx-1 text-muted-foreground/50" aria-hidden="true"
										>·</span
									>
									<span class="font-medium tabular-nums text-foreground">5</span>
									tasks
								</p>
							</div>
							<TodayPlanButton onPlan={() => {}} options={[]} />
						</div>
						<div
							class="mt-2 flex flex-wrap items-center border-b border-border/70 pb-1"
						>
							<Button
								variant="ghost"
								size="sm"
								class="ml-auto px-2 [@media(pointer:fine)]:min-h-8 [@media(pointer:fine)]:min-w-8 [@media(pointer:fine)]:py-1"
								title="Refresh"
								aria-label="Refresh today's agenda"
							>
								<RefreshCcw class="h-4 w-4" />
							</Button>
						</div>
					</header>
					<TodayPickCard
						picks={TODAY_PICKS}
						time="morning"
						onOpen={() => {}}
						onTaskState={() => {}}
						onAskStatus={() => {}}
					/>
					<section class="mt-4" aria-label="Due this week and new">
						<div class="mb-2 flex items-center gap-2">
							<h2 class="text-sm font-medium text-foreground">
								Due this week and new
							</h2>
							<span class="text-xs stamp text-muted-foreground"
								>{agendaTasks.length}</span
							>
						</div>
						<TodayTaskGroups
							tasks={agendaTasks}
							doneIds={new Set()}
							onChat={() => {}}
							onOpenTask={() => {}}
							onToggleDone={() => {}}
							metaOf={(task) =>
								task.due_in_days != null
									? (DUE_WORDS[task.due_in_days] ?? null)
									: null}
						/>
					</section>
					<WhatChangedSection {feed} />
				</main>
			{:else}
				<!-- The Workspace page (routes/projects): header, then the desktop of tiles. -->
				<div class="mx-auto max-w-7xl space-y-4 px-4 py-4 lg:px-6 lg:py-6">
					<header
						class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 lg:grid-cols-[auto_minmax(0,1fr)_auto]"
					>
						<div class={['min-w-0 space-y-1', projectCard && 'max-lg:sr-only']}>
							<h1 class="text-2xl font-medium text-foreground">Workspace</h1>
						</div>
						<div
							class="col-start-2 row-start-1 flex items-center gap-1.5 sm:gap-2 lg:col-start-3"
						>
							{#if !projectCard}
								<Button
									variant="outline"
									size="sm"
									class="shrink-0 gap-1.5 px-1 text-xs sm:pl-1.5 sm:pr-3 [@media(pointer:fine)]:min-h-8 [@media(pointer:fine)]:py-1"
									aria-label="Open Workspace chat"
									title="Chat about your Workspace"
								>
									<img
										src="/brain-bolt.webp"
										alt=""
										class="h-6 w-6 shrink-0 rounded object-cover"
										width="24"
										height="24"
									/>
									<span class="hidden sm:inline">Workspace chat</span>
								</Button>
							{/if}
							<Button
								variant="outline"
								size="sm"
								class="shrink-0 px-2.5 text-xs sm:px-3 [@media(pointer:fine)]:min-h-8 [@media(pointer:fine)]:py-1.5"
								aria-label="Open calendar"
								title="Calendar"
							>
								<Calendar class="h-3.5 w-3.5 sm:mr-1.5" />
								<span class="hidden sm:inline">Calendar</span>
							</Button>
							<Button
								variant="primary"
								size="sm"
								icon={Plus}
								class="shrink-0 whitespace-nowrap text-xs [@media(pointer:fine)]:min-h-8 [@media(pointer:fine)]:py-1.5"
								aria-label="New project"
							>
								<span class="sm:hidden">New</span><span class="hidden sm:inline"
									>New project</span
								>
							</Button>
						</div>
					</header>
					<ProjectDesktop
						projects={WORKSPACE_PROJECTS}
						visible={WORKSPACE_PROJECTS}
						completed={[]}
						searching={false}
						onPatch={() => {}}
						onOpenFull={() => {}}
					/>
					{#if !projectCard}
						<div class="border-t border-border pt-4">
							<RecentActivityPanels recent={recentActivity()} />
						</div>
					{/if}
				</div>
			{/if}
		{/if}
	</div>
</div>

<style>
	/* The shot covers the site's own nav and footer: it is the whole app window. */
	.tour-shot {
		position: fixed;
		top: 0;
		left: 0;
		z-index: 200;
		width: 960px;
		height: 600px;
		overflow: hidden;
	}
	.tour-shot.phone {
		width: 100%;
		height: 720px;
	}
	/* Desktop: the app drawn as a 1280x800 laptop window, shown at 960x600, so a whole screen
	   of it fits (capture with a 1280px-wide viewport so the app lays out for that width). */
	.tour-app {
		width: 1280px;
		height: 800px;
		zoom: 0.75;
		overflow: hidden;
		position: relative;
	}
	.phone .tour-app {
		width: 100%;
		height: 100%;
		zoom: 1;
	}
	/* The chat window as Modal size="full" draws it at this width: the page dimmed behind,
	   a small margin all round. */
	.chat-stage {
		height: 100%;
		padding: 12px;
		background: hsl(var(--foreground) / 0.35);
	}
	.phone .chat-stage {
		padding: 0;
	}
	.phone .chat-stage :global(.chat-frame) {
		border-radius: 0;
	}
</style>
