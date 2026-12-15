<!-- apps/web/src/routes/design-system/home-shots/tour/+page.svelte -->
<!-- Screenshot harness for the homepage tour: one person's day in BuildOS, drawn by the app's
     real home screen (workspace/AppHome.svelte) and chat with sample data (tour-fixtures.ts).
     `?frame=` picks the screen:
       today      home with the sidebar open on Today (phones: the Today side of the switch)
       workspace  home with the sidebar folded, so the projects have the room (phones: Projects)
       project    a project open in its card        changed  the same project after the chat
       ask, change  the project's chat
     `?guide=1` starts the open project's "Show me around" pointers (project frame).
     `?phone=1` is the phone layout. The shot is the [data-shot="tour"] element, 960x600 (phone
     390x720); click targets carry data-tour-target. No database, no network: tour-stub.ts
     answers the components' API calls in the browser.
     Captured by scripts/home-tour-shots.mjs, which also sets the clock to mid-morning. -->
<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { page } from '$app/state';
	import { pushState } from '$app/navigation';
	import Navigation from '$lib/components/layout/Navigation.svelte';
	import AppHome from '$lib/components/workspace/AppHome.svelte';
	import { handCardArrival } from '$lib/components/projects/desktop/card-arrival';
	import { createEmptyUserDashboardAnalytics } from '$lib/types/dashboard-analytics';
	import TourChat from './TourChat.svelte';
	import { askMessages, askTimeline, changeMessages, changeTimeline, focus } from './tour-chat';
	import {
		GOAL_ID,
		LAUNCH_WEEK_PLAN_ID,
		LOOSE_PROJECT_ID,
		PLAN_ID,
		PROJECT_ID,
		WORKSPACE_PROJECTS,
		YOU,
		recentActivity,
		tourLooseItems,
		tourToday
	} from './tour-fixtures';
	import { installTourStub, setTourStage } from './tour-stub';

	type Frame = 'today' | 'workspace' | 'project' | 'ask' | 'change' | 'changed';
	const FRAMES: Frame[] = ['today', 'workspace', 'project', 'ask', 'change', 'changed'];

	const params = page.url.searchParams;
	const asked = params.get('frame') as Frame | null;
	const frame: Frame = asked && FRAMES.includes(asked) ? asked : 'today';
	const phone = params.get('phone') === '1';
	/** `?guide=1`: the open project starts its "Show me around" pointers. */
	const guide = params.get('guide') === '1';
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

	// How the home screen is arranged for this shot (the app remembers these per browser):
	// the sidebar docked open on Today, or folded to its strip; on phones, which side of the
	// Today / Unsorted / Projects switch shows.
	localStorage.setItem('projects-unsorted-pinned', frame === 'today' ? '1' : '0');
	localStorage.setItem('projects-sidebar-sections-v2', 'today');
	localStorage.setItem('projects-desktop-show', frame === 'today' ? 'today' : 'projects');

	const user = {
		id: YOU,
		name: 'You',
		email: 'you@example.com',
		is_admin: false,
		completed_onboarding: true
	};
	const projectCard = frame === 'project' || frame === 'changed';

	// What the home screen's own load would hand it, from the sample data.
	const homeData = {
		app: true,
		user,
		pendingInvites: [],
		actorId: YOU,
		openTarget: null,
		projects: Promise.resolve(WORKSPACE_PROJECTS),
		projectCount: WORKSPACE_PROJECTS.length,
		workspaceId: LOOSE_PROJECT_ID,
		workspace: Promise.resolve(tourLooseItems()),
		dashboard: Promise.resolve({
			...createEmptyUserDashboardAnalytics(),
			recent: recentActivity()
		}),
		today: Promise.resolve(tourToday()),
		activatedProjectId: null,
		userTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone
		// `any`: sample data stands in for the page's load.
	} as any;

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
			// The same words can sit in a folded part of the screen (the sidebar lists tasks
			// too): only an element that is actually drawn counts.
			if (!el || el.getBoundingClientRect().width === 0) continue;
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
			const arrival: Record<string, string> = {};
			if (tab !== 'overview') arrival.view = tab;
			if (guide) arrival.tour = '1';
			if (Object.keys(arrival).length > 0) handCardArrival(PROJECT_ID, arrival);
			void tick().then(() =>
				pushState('', { ...page.state, desktopCard: PROJECT_ID, desktopDepth: 1 })
			);
		}
		// Targets live inside real components; mark them once they have drawn.
		const marks: Record<Frame, () => boolean> = {
			// Phones step from the Today side to the Projects side with the switch. On a laptop
			// both are on screen at once, so there is nothing to click.
			today: () => (phone ? markByText('Projects', 'projects-switch') : true),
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
	class="tour-shot {frame === 'ask' || frame === 'change'
		? 'bg-background'
		: 'bg-bench bench-grain'}"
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

			<!-- The home screen itself, on the app's sheet. -->
			<main
				class="app-sheet relative mx-auto my-2 w-full flex-1 bg-background sm:my-4 sm:w-[calc(100%-2rem)] sm:rounded-xl max-w-7xl"
			>
				<AppHome data={homeData} />
			</main>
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
		display: flex;
		flex-direction: column;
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
