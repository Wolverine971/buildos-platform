<!-- apps/web/src/lib/components/projects/desktop/ProjectDesktop.svelte -->
<!--
	The Projects desktop: every project as a compact tile, or as a row in List view. A
	project that holds others is a folder, like one on a phone's home screen: one cell,
	its own icon large and the projects inside small around it; a tap opens it as a sheet.
	In List view its row opens the projects inside as rows under it. Clicking a tile opens
	its card in place (the rest dock);
	dragging puts projects inside each other and moves docs and tasks between
	projects. Every drop asks first and offers Undo after. The no-drag path
	(Move buttons, right-click, the M key) opens the same rules as a list.
	The open card lives in shallow history, so Back closes it; a doc, task or goal
	open in the card's reader gets one more entry, so Back closes the reader first.
	The Workspace (the person's loose notes, docs and tasks) is no tile: its items sit
	on the desktop above the projects (the `loose` snippet), drag onto tiles like any
	doc or task, and dropping a project's doc or task on the dock's Workspace slot
	sends it back there.
-->
<script lang="ts">
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { onMount, tick, untrack, type Snippet } from 'svelte';
	import type { Attachment } from 'svelte/attachments';
	import { SvelteSet } from 'svelte/reactivity';
	import { beforeNavigate, pushState, replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { registerWorkspaceChatProject } from '$lib/components/layout/reader-chat-context';
	import {
		ChevronDown,
		ChevronRight,
		Circle,
		FileText,
		PanelLeftClose,
		PanelLeftOpen
	} from '$lib/icons/lucide';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import { toastService, TOAST_DURATION } from '$lib/stores/toast.store';
	import {
		dataMutationEvents,
		mutationAffectsProject,
		notifyDataMutation
	} from '$lib/stores/projectDataMutations';
	import { setProjectParent } from '$lib/components/project/project-family';
	import { isPrimaryTier, normalizeProjectState } from '$lib/config/project-states';
	import type { ProjectListSummary } from '../project-list';
	import './desktop-colors.css';
	import DesktopTile from './DesktopTile.svelte';
	import DesktopKey from './DesktopKey.svelte';
	import DesktopHoverCard from './DesktopHoverCard.svelte';
	import DesktopLiveCard from './DesktopLiveCard.svelte';
	import DesktopDock from './DesktopDock.svelte';
	import DesktopArrangeMenu from './DesktopArrangeMenu.svelte';
	import DesktopFolderPanel from './DesktopFolderPanel.svelte';
	import DesktopProjectCard, { type CardTab } from './DesktopProjectCard.svelte';
	import DesktopProjectView from './DesktopProjectView.svelte';
	import { handCardArrival, withoutArrival } from './card-arrival';
	import { cardLeaveBlocked } from './card-leave-guard';
	import { projectLinkTarget, type ProjectLinkTarget } from './project-link';
	import { warmProjectWorkspaceData } from '$lib/components/project/workspace/workspace-data';
	import {
		canZoom,
		findTile,
		projectsZoom,
		shown,
		type ProjectsZoomDirection
	} from './projects-zoom';
	import type { ReaderItem } from './reader-model';
	import DesktopMovePopover, {
		type PickerOption,
		type PopoverView
	} from './DesktopMovePopover.svelte';
	import {
		folderFace,
		groupDesktop,
		indexProjects,
		isOnDesktop,
		relativeDay,
		shortName,
		sortRecent,
		type DesktopSort,
		type DesktopView
	} from './desktop-model';
	import {
		confirmCopy,
		dropVerdict,
		type DesktopItem,
		type DropTarget,
		type DropVerdict
	} from './desktop-rules';
	import {
		applyContentMove,
		createCardCache,
		prepareContentMove,
		undoContentMove,
		type ContentItem,
		type DesktopCard,
		type PreparedMove
	} from './desktop-moves';
	import { createDesktopDrag, readItem } from './useDesktopDrag.svelte';
	import { setDesktopLive, setDesktopLooks } from './desktop-context';
	import { createLiveWork } from '$lib/components/live-work/live-work.svelte';
	import LiveWorkStrip from '$lib/components/live-work/LiveWorkStrip.svelte';
	import { PULSE_META, buildLooks, shiftTask, type Pulse } from './desktop-signals';

	export type ProjectPatch = { id: string; patch: Partial<ProjectListSummary> };
	/** What the loose shelf can ask of the desktop. */
	export type LooseApi = {
		open: (item: { kind: 'document' | 'task'; id: string }) => void;
		/** Open any project's card, and one of its docs, tasks or goals in the reader. */
		openAt: (projectId: string, item?: ReaderItem | null) => boolean;
		move: (item: { kind: 'document' | 'task'; id: string }, anchor: HTMLElement) => void;
		lifted: string | null;
	};
	/** What the sidebar's icon strip can ask of the desktop. */
	export type RailApi = {
		/** Slide the sidebar out (it already is when kept open). */
		reveal: () => void;
	};
	export type ContentMoved = {
		item: { kind: 'document' | 'task'; id: string };
		from: string;
		to: string;
		undone: boolean;
	};

	let {
		projects,
		visible,
		completed,
		searching,
		loadingCount = null,
		onPatch,
		onOpenFull,
		onDataChanged,
		workspaceId = null,
		loose,
		emptyTiles,
		titleFor,
		onContentMoved,
		looseCount = null,
		today,
		rail,
		onCardShown
	}: {
		/** Everything the viewer can see; the rules and folders need the whole family. */
		projects: readonly ProjectListSummary[];
		/** Projects passing the page's search and filters. */
		visible: readonly ProjectListSummary[];
		/** Finished projects, shown in a closed group under the desktop. */
		completed: readonly ProjectListSummary[];
		searching: boolean;
		/** Estimated tile count while the first project list is streaming. */
		loadingCount?: number | null;
		onPatch: (patches: ProjectPatch[]) => void;
		/** Leaving for the full project page (skeleton data for an instant open). */
		onOpenFull: (project: ProjectListSummary) => void;
		/** A modal or chat opened from a card changed something; reload the tiles. */
		onDataChanged?: () => void;
		/** The viewer's Workspace project (kind = 'workspace'); it is in `projects`, never a tile. */
		workspaceId?: string | null;
		/** The loose shelf, drawn above the tiles inside the desktop so its cards drag. */
		loose?: Snippet<[LooseApi]>;
		/** Shown in place of the tiles when no project passes the filters. */
		emptyTiles?: Snippet;
		/** Titles for items the open card doesn't hold (loose cards). */
		titleFor?: (item: DesktopItem) => string | null;
		/** A doc or task moved (or moved back on Undo). */
		onContentMoved?: (event: ContentMoved) => void;
		/** Loose items in the Workspace, for the phone's Today / Unsorted / Projects switch. */
		looseCount?: number | null;
		/**
		 * Phones and tablets: the day, as its own side of the switch. (Wide screens show it at
		 * the top of the sidebar, inside `loose`.)
		 */
		today?: Snippet;
		/** Wide screens: the icons on the folded sidebar strip. */
		rail?: Snippet<[RailApi]>;
		/**
		 * The project on screen changed (null: back on the grid). It follows the address
		 * through a zoom, so the page hides and shows its own parts in the same frame.
		 */
		onCardShown?: (projectId: string | null) => void;
	} = $props();

	const isWorkspace = (project: ProjectListSummary) => project.kind === 'workspace';
	const verdictOf = (item: DesktopItem, target: DropTarget) =>
		dropVerdict(item, target, index, workspaceId);

	const HOVER_MS = 320;
	const SPRING_MS = 650;
	const SORT_KEY = 'projects-desktop-sort';
	const SHOW_KEY = 'projects-desktop-show';
	const VIEW_KEY = 'projects-desktop-view';
	const PIN_KEY = 'projects-unsorted-pinned';

	type Allowed = Extract<NonNullable<DropVerdict>, { ok: true }>;
	type Pending =
		| {
				mode: 'confirm';
				seq: number;
				item: DesktopItem;
				verdict: Allowed;
				anchor: DOMRect | null;
				/** Dock targets sit at the right; the confirm opens beside them, not over them. */
				side: 'below' | 'left';
				itemTitle: string;
				title: string;
				body: string;
				cta: string;
				checking: boolean;
				busy: boolean;
				error: string;
				effects: string[];
				blockers: string[];
				prepared: PreparedMove | null;
				controller: AbortController | null;
		  }
		| {
				mode: 'picker';
				seq: number;
				item: DesktopItem;
				anchor: DOMRect | null;
				title: string;
				options: PickerOption[];
		  };

	const cache = createCardCache();
	const index = $derived(indexProjects(projects));
	// Every tile's color, bars and task mix, computed once and read by tiles
	// anywhere below (desktop, dock, card, Move list).
	const looks = $derived(buildLooks(projects, Date.now()));
	setDesktopLooks((id) => looks.get(id));
	// What is live right now (agents working, people here), for the corner marks on
	// every tile, the "right now" line and the hover card. Its own timer: it never
	// reloads the page data, so an open card or reader is left alone.
	const liveWork = createLiveWork({ busyMs: 12_000, idleMs: 30_000 });
	setDesktopLive((id) => liveWork.payload?.projects[id]);
	$effect(() => liveWork.start());

	// ---------- Desktop ----------

	let sort = $state<DesktopSort>('recent');
	let view = $state<DesktopView>('icons');
	let completedOpen = $state(false);
	/** List view: projects whose rows show the projects inside them. */
	const expandedFolders = new SvelteSet<string>();
	/** Icons view: the folder opened in place on the grid (the tiles below make room). */
	let folderId = $state<string | null>(null);
	/** Nested rows revealed by opening a project's row unfold one by one. */
	const revealIn =
		(parentId: string): Attachment<HTMLElement> =>
		(node) => {
			if (untrack(() => expandedFolders.has(parentId))) staggerIn()(node);
		};
	/** Narrow screens: which side shows. Wide screens show both. */
	type Show = 'today' | 'workspace' | 'projects';
	// Starts on the day when there is one to show; a saved choice wins once the page is up.
	// svelte-ignore state_referenced_locally
	let show = $state<Show>(today ? 'today' : 'workspace');
	function setShow(next: Show) {
		show = next;
		try {
			localStorage.setItem(SHOW_KEY, next);
		} catch {
			// The choice still holds for this visit.
		}
	}

	// ---------- The sidebar (wide screens) ----------
	// Folded to a slim strip of icons by default. Hovering it slides the sidebar out over
	// the projects; the button at the foot of the strip keeps it open beside them.
	let sidePinned = $state(false);
	let sidePeek = $state(false);
	let sideDock = $state<HTMLElement | null>(null);
	let peekTimer: ReturnType<typeof setTimeout> | null = null;
	const PEEK_OPEN_MS = 90;
	const PEEK_CLOSE_MS = 220;

	function clearPeekTimer() {
		if (peekTimer) clearTimeout(peekTimer);
		peekTimer = null;
	}
	/** Something the list opened is still up (its ⋯ menu, a Move picker, a confirm). */
	function peekHeld(): boolean {
		return (
			Boolean(pending) ||
			Boolean(sideDock?.querySelector('[aria-haspopup][aria-expanded="true"]'))
		);
	}
	function closePeekSoon(delay = PEEK_CLOSE_MS) {
		clearPeekTimer();
		peekTimer = setTimeout(function check() {
			if (sideDock?.matches(':hover') && !drag.lifted) {
				peekTimer = null;
				return;
			}
			// Keep it out while a menu or picker it opened is still showing; look again shortly.
			if (peekHeld() && !drag.lifted) {
				peekTimer = setTimeout(check, PEEK_CLOSE_MS);
				return;
			}
			peekTimer = null;
			sidePeek = false;
		}, delay);
	}
	/** Open the slide-out, sized to the screen left below the strip's top. */
	function openPeek() {
		const top = sideDock?.getBoundingClientRect().top ?? 80;
		sideDock?.style.setProperty(
			'--side-room',
			`${Math.max(240, window.innerHeight - top - 16)}px`
		);
		sidePeek = true;
	}
	function onDockEnter(event: PointerEvent) {
		if (event.pointerType === 'touch' || sidePinned || drag.lifted) return;
		clearPeekTimer();
		if (!sidePeek) peekTimer = setTimeout(openPeek, PEEK_OPEN_MS);
	}
	function onDockLeave(event: PointerEvent) {
		if (event.pointerType === 'touch' || sidePinned) return;
		if (!sidePeek) clearPeekTimer();
		else closePeekSoon();
	}
	function onDockFocusIn(event: FocusEvent) {
		if (sidePinned) return;
		if ((event.target as HTMLElement | null)?.matches(':focus-visible')) {
			clearPeekTimer();
			openPeek();
		}
	}
	function onDockFocusOut(event: FocusEvent) {
		const next = event.relatedTarget as Node | null;
		if (sidePeek && !(next && sideDock?.contains(next))) closePeekSoon(0);
	}
	function onDockKey(event: KeyboardEvent) {
		if (event.key !== 'Escape' || !sidePeek || peekHeld()) return;
		clearPeekTimer();
		sidePeek = false;
		sideDock?.querySelector<HTMLElement>('.rail button')?.focus();
	}
	const railApi: RailApi = {
		reveal() {
			if (sidePinned) return;
			clearPeekTimer();
			openPeek();
		}
	};
	// A tap outside (touch has no hover to leave) folds the sidebar away.
	$effect(() => {
		if (!sidePeek) return;
		const outside = (event: PointerEvent) => {
			const target = event.target as Element | null;
			if (
				!target ||
				sideDock?.contains(target) ||
				target.closest('[role="menu"], [role="dialog"]')
			)
				return;
			if (peekHeld()) return;
			clearPeekTimer();
			sidePeek = false;
		};
		document.addEventListener('pointerdown', outside, true);
		return () => document.removeEventListener('pointerdown', outside, true);
	});
	function toggleSidePin() {
		clearPeekTimer();
		sidePinned = !sidePinned;
		sidePeek = false;
		try {
			localStorage.setItem(PIN_KEY, sidePinned ? '1' : '0');
		} catch {
			// The choice still holds for this visit.
		}
	}
	onMount(() => clearPeekTimer);

	onMount(() => {
		try {
			sidePinned = localStorage.getItem(PIN_KEY) === '1';
			const shown = localStorage.getItem(SHOW_KEY);
			if (shown === 'projects' || shown === 'workspace' || (shown === 'today' && today))
				show = shown;
			const saved = localStorage.getItem(SORT_KEY);
			// 'state' is the old name of By activity.
			if (saved === 'recent') sort = saved;
			else if (saved === 'activity' || saved === 'state') sort = 'activity';
			const savedView = localStorage.getItem(VIEW_KEY);
			if (savedView === 'icons' || savedView === 'list') view = savedView;
		} catch {
			// Storage can be unavailable (private mode); Recent stays.
		}
	});

	function setSort(next: DesktopSort) {
		sort = next;
		try {
			localStorage.setItem(SORT_KEY, next);
		} catch {
			// The choice still holds for this visit.
		}
	}

	function setView(next: DesktopView) {
		view = next;
		try {
			localStorage.setItem(VIEW_KEY, next);
		} catch {
			// The choice still holds for this visit.
		}
	}

	const childrenOf = (id: string) => index.children.get(id) ?? [];
	const visibleIds = $derived(new Set(visible.map((project) => project.id)));
	const completedIds = $derived(new Set(completed.map((project) => project.id)));

	// A folder stays on the desktop when it or anything inside it passes the
	// filters. A search lays matches out flat, sub-projects included.
	const tiles = $derived.by(() => {
		if (searching) return visible.filter((project) => !isWorkspace(project));
		return projects.filter(
			(project) =>
				!isWorkspace(project) &&
				isOnDesktop(project, index) &&
				(visibleIds.has(project.id) ||
					childrenOf(project.id).some((child) => visibleIds.has(child.id)))
		);
	});
	const groups = $derived(
		groupDesktop(tiles, index, sort, (project) => looks.get(project.id)?.pulse ?? null)
	);
	const completedTiles = $derived.by(() => {
		if (searching) return [];
		const placed = new Set(tiles.map((project) => project.id));
		return sortRecent(
			completed.filter(
				(project) =>
					!isWorkspace(project) && isOnDesktop(project, index) && !placed.has(project.id)
			),
			index
		);
	});

	function parentOf(project: ProjectListSummary): ProjectListSummary | null {
		return project.parent_project_id
			? (index.byId.get(project.parent_project_id) ?? null)
			: null;
	}

	/** A list row's second line: "8 inside · updated 3 days ago". */
	function rowMeta(project: ProjectListSummary, inside: number): string {
		const parent = searching ? parentOf(project) : null;
		const active = index.activity(project);
		return [
			inside ? `${inside} inside` : '',
			parent ? `in ${shortName(parent.name, 24)}` : '',
			`updated ${relativeDay(active ? new Date(active).toISOString() : null)}`
		]
			.filter(Boolean)
			.join(' · ');
	}

	/** "2 agents working, 1 needs you, Phil is here" for a tile's spoken label. */
	function liveLabel(projectId: string): string {
		const live = liveWork.payload?.projects[projectId];
		if (!live) return '';
		return [
			live.working
				? `${live.working} ${live.working === 1 ? 'agent' : 'agents'} working`
				: '',
			live.needsYou ? `${live.needsYou} ${live.needsYou === 1 ? 'needs' : 'need'} you` : '',
			live.people.length === 1
				? `${live.people[0]!.name} is here`
				: live.people.length > 1
					? `${live.people.length} people here`
					: ''
		]
			.filter(Boolean)
			.join(', ');
	}

	function tileLabel(project: ProjectListSummary): string {
		const inside = childrenOf(project.id).length;
		const parent = parentOf(project);
		const look = looks.get(project.id);
		// The tile color's meaning lives here and in the hover card, not in a legend:
		// "Moving · 3 overdue".
		const status = [
			look?.pulse ? PULSE_META[look.pulse].label : '',
			look?.mix.overdue ? `${look.mix.overdue} overdue` : ''
		]
			.filter(Boolean)
			.join(' · ');
		return [
			project.name,
			status,
			inside ? `holds ${inside} ${inside === 1 ? 'project' : 'projects'}` : '',
			parent ? `inside ${parent.name}` : '',
			look ? `${look.open} open ${look.open === 1 ? 'task' : 'tasks'}` : '',
			`${project.document_count} ${project.document_count === 1 ? 'doc' : 'docs'}`,
			liveLabel(project.id)
		]
			.filter(Boolean)
			.join(', ');
	}

	// ---------- Open card (shallow history) ----------

	// The address says which project is open; what's on screen follows it through a zoom
	// (zoomTo below), so Back, Forward, links and clicks all glide the same way.
	const wantedId = $derived(page.state.desktopCard ?? null);
	let shownId = $state<string | null>(untrack(() => page.state.desktopCard ?? null));
	const openId = $derived(shownId);
	// A project you can open that isn't a tile here (an admin opening someone's project from
	// a link): its card still opens, named by its own view once that loads.
	let outside = $state.raw<ProjectListSummary | null>(null);
	const openProject = $derived(
		openId ? (index.byId.get(openId) ?? (outside?.id === openId ? outside : null)) : null
	);
	registerWorkspaceChatProject(() =>
		openProject && !isWorkspace(openProject) ? openProject : null
	);
	const openParent = $derived(openProject ? parentOf(openProject) : null);
	// Fold the Unsorted list when something else takes over: a card picked up (the projects
	// under it must take the drop), an item opened, or a search (the grid goes away).
	$effect(() => {
		if ((drag.lifted || openProject || searching) && untrack(() => sidePeek)) {
			clearPeekTimer();
			sidePeek = false;
		}
	});
	const openInside = $derived(openProject ? childrenOf(openProject.id) : []);
	// The Workspace holds loose items, never projects.
	const canHold = $derived(
		Boolean(openProject) &&
			!openParent &&
			openProject?.kind !== 'workspace' &&
			index.byId.has(openProject!.id)
	);

	let tabChoice = $state<{ id: string; tab: CardTab } | null>(null);
	const tab = $derived.by<CardTab>(() => {
		if (tabChoice && tabChoice.id === openId && (tabChoice.tab !== 'inside' || canHold))
			return tabChoice.tab;
		return canHold && openInside.length ? 'inside' : 'docs';
	});

	let card = $state.raw<{ id: string; data: DesktopCard | null; error: string } | null>(null);
	let cardVersion = $state(0);
	$effect(() => {
		const id = openId;
		void cardVersion;
		if (!id) return;
		let live = true;
		untrack(() => {
			if (card?.id !== id) card = { id, data: null, error: '' };
		});
		cache.get(id).then(
			(data) => {
				if (live) card = { id, data, error: '' };
			},
			(cause) => {
				if (!live) return;
				const kept = untrack(() => (card?.id === id ? card.data : null));
				card = { id, data: kept, error: errorMessage(cause) };
			}
		);
		return () => {
			live = false;
		};
	});
	const openCardData = $derived(card && card.id === openId ? card : null);

	function refreshCards(...ids: (string | null | undefined)[]) {
		cache.invalidate(...ids.filter((id): id is string => Boolean(id)));
		cardVersion += 1;
	}

	let openedEl = $state<HTMLElement | null>(null);
	let root = $state<HTMLElement | null>(null);
	let restoreFocusTo: string | null = null;
	let gridOpener: HTMLElement | null = null;

	/**
	 * The address for what's open: `?open=project:<id>` for a card, `?open=<kind>:<id>` for an
	 * item in its reader (tasker 159). Refresh reopens it and the link can be shared; Back
	 * still steps out through shallow history.
	 */
	function urlFor(open: string | null): string {
		const url = withoutArrival(new URL(page.url));
		if (open) url.searchParams.set('open', open);
		else url.searchParams.delete('open');
		// Keep the address readable: open=task:<id>, not open=task%3A<id>.
		const search = url.search.replace(/([?&]open=[a-z]+)%3A/, '$1:');
		return `${url.pathname}${search}${url.hash}`;
	}

	function openCard(id: string) {
		if (drag.swallowsClick()) return;
		hover = null;
		clearHoverTimer();
		if (id === wantedId) {
			if (openId !== id) void zoomTo(id);
			return;
		}
		if (cardLeaveBlocked()) return;
		pushState(urlFor(`project:${id}`), {
			...page.state,
			desktopCard: id,
			desktopDepth: (page.state.desktopDepth ?? 0) + 1,
			desktopPeek: undefined,
			desktopPeekPushed: undefined
		});
	}

	// ---------- Reader (shallow history) ----------

	// The reader's item belongs to the address's project: while the screen is still zooming
	// toward it, the card on screen doesn't take it.
	const peek = $derived(openId && openId === wantedId ? (page.state.desktopPeek ?? null) : null);
	let readerReload = $state(0);
	let cardApi = $state<{
		handleKey: (event: KeyboardEvent) => boolean;
		arrive?: (params: URLSearchParams) => void;
	} | null>(null);

	// Opening pushes one entry; moving to another item replaces it, so Back
	// leaves the reader in one step instead of walking every item read.
	function openItem(item: ReaderItem) {
		if (peek?.kind === item.kind && peek.id === item.id) return;
		const url = urlFor(`${item.kind}:${item.id}`);
		if (peek) {
			replaceState(url, { ...page.state, desktopPeek: item });
			return;
		}
		pushState(url, {
			...page.state,
			desktopPeek: item,
			desktopPeekPushed: true,
			desktopDepth: (page.state.desktopDepth ?? 0) + 1
		});
	}

	function closeItem() {
		if (!peek) return;
		if (page.state.desktopPeekPushed) history.back();
		else
			replaceState(urlFor(openId ? `project:${openId}` : null), {
				...page.state,
				desktopPeek: undefined
			});
	}

	// The chat (and anything else that announces a change) may have touched this
	// project: reload the card, the open item and the tiles.
	onMount(() => {
		// The store replays its last event on subscribe; only new ones count.
		let primed = false;
		return dataMutationEvents.subscribe((event) => {
			if (!primed) {
				primed = true;
				return;
			}
			const id = untrack(() => openId);
			if (!event || !id || !mutationAffectsProject(event.summary, id)) return;
			refreshCards(id);
			readerReload += 1;
			onDataChanged?.();
		});
	});

	/** The least a card needs for a project that isn't on this desktop. */
	function outsideProject(id: string): ProjectListSummary {
		const now = new Date().toISOString();
		return {
			id,
			name: 'Project',
			kind: 'project',
			description: null,
			icon_svg: null,
			icon_concept: null,
			icon_generated_at: null,
			icon_generation_source: null,
			icon_generation_prompt: null,
			type_key: 'project',
			state_key: 'active',
			props: {},
			facet_context: null,
			facet_scale: null,
			facet_stage: null,
			created_at: now,
			updated_at: now,
			task_count: 0,
			goal_count: 0,
			plan_count: 0,
			document_count: 0,
			owner_actor_id: '',
			access_role: null,
			access_level: null,
			is_shared: true,
			next_step_short: null,
			next_step_long: null,
			next_step_source: null,
			next_step_updated_at: null,
			has_collaborators: false,
			parent_project_id: null
		} as ProjectListSummary;
	}

	function closeCard() {
		if (wantedId && cardLeaveBlocked()) return;
		if (!wantedId) {
			// The address is already on the grid; only the screen lagged behind it.
			if (openId) void zoomTo(null);
			return;
		}
		restoreFocusTo = openId;
		manualSprung = new Set();
		const depth = page.state.desktopDepth ?? 0;
		if (depth > 0) history.go(-depth);
		else
			replaceState(urlFor(null), {
				...page.state,
				desktopCard: undefined,
				desktopDepth: undefined
			});
	}

	/**
	 * Open a project's card and, optionally, one of its records in the reader: search results,
	 * ⌘K and `?open=` links. A project that isn't a tile here (one you can open without being a
	 * member) still gets a card. Always true.
	 */
	// Links to a project's old pages (a doc's [[links]], "Move to…", the chat's review link)
	// open here in place: following them would load the redirect and bounce the card.
	beforeNavigate((navigation) => {
		if (navigation.type !== 'link' && navigation.type !== 'goto') return;
		const to = navigation.to?.url;
		if (!to || to.origin !== window.location.origin) return;
		const target = projectLinkTarget(to);
		if (!target) return;
		navigation.cancel();
		openLinkTarget(target);
	});

	function openLinkTarget(target: ProjectLinkTarget) {
		if (target.arrival.size) {
			// The card on screen takes them now; a card about to open takes them as it mounts.
			if (openId === target.projectId && wantedId === target.projectId && cardApi?.arrive)
				cardApi.arrive(target.arrival);
			else if (wantedId !== target.projectId)
				handCardArrival(target.projectId, Object.fromEntries(target.arrival));
		}
		openAt(target.projectId, target.item);
	}

	export function openAt(projectId: string, item: ReaderItem | null = null): boolean {
		if (!index.byId.has(projectId)) outside = outsideProject(projectId);
		if (wantedId !== projectId) openCard(projectId);
		if (item) void tick().then(() => openItem(item));
		return true;
	}

	// ---------- Zoom ----------

	/** What was pressed last (a tile, a row, a dock item), for the zoom to grow out of. */
	let press: { id: string; element: HTMLElement; at: number } | null = null;
	/** Where the grid was scrolled when a project opened over it, to land back there. */
	let gridScroll = 0;
	let zoomSeq = 0;

	/** Pressing anything that opens a project starts reading it, so the zoom lands on it. */
	function pressCapture(event: PointerEvent | MouseEvent) {
		const target = event.target instanceof Element ? event.target : null;
		const element = target?.closest<HTMLElement>('[data-zoom-open]');
		const id = element?.dataset.zoomOpen;
		if (!element || !id || !root?.contains(element)) return;
		press = { id, element, at: Date.now() };
		const project = index.byId.get(id);
		// A mouse press is nearly always a click to come; a finger on a tile is as often the start
		// of a scroll, so touch starts reading on the tap itself (the zoom waits a moment for it).
		const willOpen =
			event.type === 'click' ||
			((event as PointerEvent).pointerType === 'mouse' && event.button === 0);
		if (willOpen && project && !isWorkspace(project)) warmProjectWorkspaceData(id);
	}

	const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

	function directionOf(prev: string | null, next: string | null): ProjectsZoomDirection {
		if (!prev) return 'in';
		if (!next) return 'out';
		const nextProject = index.byId.get(next) ?? null;
		const prevProject = index.byId.get(prev) ?? null;
		if (nextProject?.parent_project_id === prev) return 'in';
		if (prevProject?.parent_project_id === next) return 'out';
		return 'across';
	}

	/** Put the screen where the arriving view belongs: a project at the top, the grid back where it was. */
	function settleScroll(next: string | null, prev: string | null) {
		if (next) {
			window.scrollTo({ top: 0, behavior: 'instant' });
			return;
		}
		window.scrollTo({ top: gridScroll, behavior: 'instant' });
		const tile = prev ? findTile(root ?? document, prev, 'place') : null;
		const placed = prev
			? root?.querySelector<HTMLElement>(`.home [data-tile-id="${CSS.escape(prev)}"]`)
			: null;
		// The project you left is in view when you land (the grid may have changed under it).
		if (!tile && placed && shown(placed))
			placed.scrollIntoView({ block: 'center', behavior: 'instant' });
	}

	/**
	 * A project's spot on screen: its own tile, or the folder it sits in when that is closed
	 * (a project reached from the dock zooms back into its folder).
	 */
	function placeOf(scope: ParentNode, id: string): HTMLElement | null {
		const own = findTile(scope, id, 'place');
		if (own) return own;
		const parentId = index.byId.get(id)?.parent_project_id;
		return parentId ? findTile(scope, parentId, 'place') : null;
	}

	async function zoomTo(next: string | null) {
		const seq = ++zoomSeq;
		const pressed =
			press && press.id === next && Date.now() - press.at < 2000 ? press.element : null;
		press = null;
		const nextProject = next ? (index.byId.get(next) ?? null) : null;
		const zooms = canZoom();
		// Give the project's own reads a moment (they started when the tile was pressed), so
		// the zoom lands on the project itself rather than a placeholder that then jumps.
		if (zooms && next && !(nextProject && isWorkspace(nextProject))) {
			const reads = warmProjectWorkspaceData(next);
			if (!reads.fullReady) await Promise.race([reads.full, wait(320)]);
		}
		if (seq !== zoomSeq) return;
		// Read after the wait: a zoom that landed meanwhile changed what's on screen.
		const prev = shownId;
		if (prev === next) return;
		const direction = directionOf(prev, next);
		if (!prev) gridScroll = window.scrollY;
		// Backing out of a project inside another shows it among its siblings.
		const landOnNested = Boolean(
			direction === 'out' && next && prev && index.byId.get(prev)?.parent_project_id === next
		);

		const scope: ParentNode = root ?? document;
		const tileFrom =
			direction === 'out'
				? prev
					? findTile(scope, prev, 'header')
					: null
				: next
					? (pressed?.querySelector<HTMLElement>('[data-desk-tile]') ?? null) ||
						placeOf(scope, next)
					: null;
		await projectsZoom(
			async () => {
				if (landOnNested && next) handCardArrival(next, { view: 'nested' });
				shownId = next;
				onCardShown?.(next);
				await tick();
				// A project whose records were already read fills in on the next turn.
				await wait(0);
				await tick();
				settleScroll(next, prev);
			},
			{
				direction,
				tileFrom,
				tileTo: () =>
					direction === 'out'
						? prev
							? placeOf(scope, prev)
							: null
						: next
							? findTile(scope, next, 'header')
							: null
			}
		);
		// The address may have moved again while this zoom was starting (Back pressed in its
		// first frame): follow it, so the screen never stays on a project the address left.
		const want = untrack(() => wantedId);
		if (untrack(() => shownId) !== want) {
			void zoomTo(want);
			return;
		}
		if (seq !== zoomSeq) return;
		void tick().then(() => settleFocus(next, prev));
	}

	// The page hides its search row and panels under a card; it learns from here, from the start.
	onMount(() => onCardShown?.(untrack(() => shownId)));

	$effect(() => {
		const next = wantedId;
		if (next === untrack(() => shownId)) {
			// Back to what's already on screen: drop a zoom still waiting to start.
			zoomSeq += 1;
			return;
		}
		// Only the address drives this; what the zoom reads on its way is not a reason to rerun.
		untrack(() => void zoomTo(next));
	});

	// Opening puts focus on the project's name; closing returns it to the tile it came from.
	function settleFocus(next: string | null, prev: string | null) {
		if (next !== openId) return;
		if (next && openedEl) {
			openedEl.querySelector<HTMLElement>('h1, h2')?.focus({ preventScroll: true });
		} else if (!next && (gridOpener || restoreFocusTo || prev)) {
			const id = restoreFocusTo ?? prev;
			const tile = gridOpener?.isConnected
				? gridOpener
				: id
					? root?.querySelector<HTMLElement>(`[data-tile-id="${CSS.escape(id)}"]`)
					: null;
			gridOpener = null;
			restoreFocusTo = null;
			tile?.focus({ preventScroll: true });
		}
	}

	// ---------- Dock ----------

	const dockItems = $derived.by(() => {
		const top = sortRecent(
			projects.filter(
				(project) =>
					!isWorkspace(project) && isOnDesktop(project, index) && project.id !== openId
			),
			index
		);
		const current = (project: ProjectListSummary) =>
			isPrimaryTier(normalizeProjectState(project.state_key));
		return [...top.filter(current), ...top.filter((project) => !current(project))].map(
			(project) => ({ project, inside: childrenOf(project.id) })
		);
	});
	let manualSprung = $state<Set<string>>(new Set());
	let dragSprung = $state<Set<string>>(new Set());
	const sprung = $derived(new Set([...manualSprung, ...dragSprung]));
	let springTimer: ReturnType<typeof setTimeout> | null = null;

	function toggleSpring(id: string) {
		const next = new Set(manualSprung);
		if (next.has(id) || dragSprung.has(id)) {
			next.delete(id);
			if (dragSprung.has(id)) dragSprung = new Set([...dragSprung].filter((x) => x !== id));
		} else next.add(id);
		manualSprung = next;
	}

	function clearSpringTimer() {
		if (springTimer) clearTimeout(springTimer);
		springTimer = null;
	}

	// ---------- Hover card ----------

	let hover = $state.raw<{ id: string; anchor: DOMRect } | null>(null);
	let hoverTimer: ReturnType<typeof setTimeout> | null = null;
	const hoverProject = $derived(hover ? (index.byId.get(hover.id) ?? null) : null);

	function clearHoverTimer() {
		if (hoverTimer) clearTimeout(hoverTimer);
		hoverTimer = null;
	}

	// Opening or closing a parent's box slides a different tile under a pointer that hasn't
	// moved; its hover card would cover what was just revealed.
	let hoverQuietUntil = 0;
	async function toggleFamily(id: string) {
		if (!expandedFolders.delete(id)) expandedFolders.add(id);
		hoverQuietUntil = performance.now() + 600;
		tileLeave();
		// The control that opens a box and the one that closes it are different elements.
		await tick();
		root?.querySelector<HTMLElement>(`[data-family-toggle="${id}"]`)?.focus({
			preventScroll: true
		});
	}

	function tileEnter(event: PointerEvent, id: string) {
		if (event.pointerType !== 'mouse' || drag.dragging || pending) return;
		if (performance.now() < hoverQuietUntil) return;
		clearHoverTimer();
		const element = event.currentTarget as HTMLElement;
		hoverTimer = setTimeout(() => {
			hoverTimer = null;
			if (drag.dragging || pending || !element.isConnected) return;
			hover = { id, anchor: element.getBoundingClientRect() };
			cache.prefetch(id);
		}, HOVER_MS);
	}

	function tileLeave() {
		clearHoverTimer();
		hover = null;
	}

	// ---------- The orange dot: what's working in a project ----------

	/** Opened by resting the mouse on a tile's dot, or pinned by clicking it. */
	let liveDot = $state.raw<{ id: string; anchor: DOMRect; pinned: boolean } | null>(null);
	let liveDotTimer: ReturnType<typeof setTimeout> | null = null;
	const liveDotProject = $derived(liveDot ? (index.byId.get(liveDot.id) ?? null) : null);
	const liveDotWork = $derived(liveDot ? liveWork.payload?.projects[liveDot.id] : undefined);

	function liveMarkOf(event: Event): HTMLElement | null {
		const target = event.target as Element | null;
		return target?.closest<HTMLElement>('[data-live-mark]') ?? null;
	}

	function keepLiveDot() {
		if (liveDotTimer) clearTimeout(liveDotTimer);
		liveDotTimer = null;
	}

	function leaveLiveDot() {
		keepLiveDot();
		if (liveDot?.pinned) return;
		// A short grace so the mouse can cross from the dot onto the card.
		liveDotTimer = setTimeout(() => {
			liveDotTimer = null;
			if (!liveDot?.pinned) liveDot = null;
		}, 220);
	}

	function closeLiveDot() {
		keepLiveDot();
		liveDot = null;
	}

	function liveDotOver(event: PointerEvent) {
		if (event.pointerType !== 'mouse' || drag.dragging || pending) return;
		const mark = liveMarkOf(event);
		const id = mark?.dataset.liveMark;
		if (!mark || !id) return;
		keepLiveDot();
		clearHoverTimer();
		hover = null;
		if (liveDot?.id === id) return;
		liveDot = { id, anchor: mark.getBoundingClientRect(), pinned: false };
	}

	function liveDotOut(event: PointerEvent) {
		const mark = liveMarkOf(event);
		if (!mark || mark.contains(event.relatedTarget as Node | null)) return;
		leaveLiveDot();
	}

	/** A click or tap on the dot pins its card instead of opening the project. */
	function liveDotClick(event: MouseEvent): boolean {
		const mark = liveMarkOf(event);
		const id = mark?.dataset.liveMark;
		if (!mark || !id) return false;
		event.preventDefault();
		event.stopPropagation();
		keepLiveDot();
		clearHoverTimer();
		hover = null;
		liveDot =
			liveDot?.id === id && liveDot.pinned
				? null
				: { id, anchor: mark.getBoundingClientRect(), pinned: true };
		return true;
	}

	// ---------- Drag ----------

	let announcement = $state('');

	const drag = createDesktopDrag({
		verdict: verdictOf,
		onStart: (item) => {
			hover = null;
			clearHoverTimer();
			announcement = `Picked up ${itemTitle(item)}. Drop it on a project.`;
		},
		onOver: (item, target, element) => {
			clearSpringTimer();
			if (target?.kind === 'project' && item.kind !== 'project') cache.prefetch(target.id);
			const springId = element?.dataset.springId;
			if (!springId || sprung.has(springId)) return;
			springTimer = setTimeout(async () => {
				springTimer = null;
				if (!drag.dragging) return;
				dragSprung = new Set([...dragSprung, springId]);
				await tick();
				drag.retrack();
			}, SPRING_MS);
		},
		onEnd: (dropped) => {
			clearSpringTimer();
			if (!dropped) dragSprung = new Set();
		},
		onDrop: (item, _target, verdict, anchor) =>
			startConfirm(
				item,
				verdict,
				anchor.getBoundingClientRect(),
				anchor.closest('[data-dock]') ? 'left' : 'below'
			),
		onRefused: (reason) => {
			announcement = reason;
			toastService.add({ type: 'info', message: reason, duration: TOAST_DURATION.STANDARD });
		}
	});

	$effect(() => {
		document.body.classList.toggle('desktop-dragging', drag.dragging);
		return () => document.body.classList.remove('desktop-dragging');
	});

	function dropClass(key: string) {
		const over = drag.over;
		if (over?.key !== key) return '';
		return over.ok ? 'drop-ok' : 'drop-no';
	}

	function itemTitle(item: DesktopItem): string {
		if (item.kind === 'project') return index.byId.get(item.id)?.name ?? 'This project';
		const named = titleFor?.(item);
		if (named) return named;
		const data = card?.id === item.projectId ? card.data : null;
		if (item.kind === 'document')
			return data?.project.documents.find((doc) => doc.id === item.id)?.title || 'this doc';
		return data?.project.tasks.find((task) => task.id === item.id)?.title || 'this task';
	}

	// ---------- Confirm and the "Move to…" list ----------

	let pending = $state.raw<Pending | null>(null);
	let seq = 0;

	const popoverView = $derived.by<PopoverView | null>(() => {
		if (!pending) return null;
		if (pending.mode === 'picker')
			return { mode: 'picker', title: pending.title, options: pending.options };
		return {
			mode: 'confirm',
			title: pending.title,
			body: pending.body,
			cta: pending.cta,
			effects: pending.effects,
			blockers: pending.blockers,
			checking: pending.checking,
			busy: pending.busy,
			error: pending.error
		};
	});

	function closePopover() {
		if (pending?.mode === 'confirm') pending.controller?.abort();
		pending = null;
		dragSprung = new Set();
	}

	function startConfirm(
		item: DesktopItem,
		verdict: Allowed,
		anchor: DOMRect | null,
		side: 'below' | 'left' = 'below'
	) {
		if (pending?.mode === 'confirm') pending.controller?.abort();
		hover = null;
		const title = itemTitle(item);
		const copy = confirmCopy(item, verdict.action, index, {
			title,
			targetId: verdict.targetId
		});
		const controller =
			item.kind !== 'project' && verdict.targetId !== null ? new AbortController() : null;
		const id = ++seq;
		pending = {
			mode: 'confirm',
			seq: id,
			item,
			verdict,
			anchor,
			side,
			itemTitle: title,
			...copy,
			checking: controller !== null,
			busy: false,
			error: '',
			effects: [],
			blockers: [],
			prepared: null,
			controller
		};
		if (controller && item.kind !== 'project' && verdict.targetId)
			void prepare(id, item, verdict.targetId, title, controller);
	}

	async function prepare(
		id: number,
		item: ContentItem,
		targetId: string,
		title: string,
		controller: AbortController
	) {
		try {
			const [source, destination] = await Promise.all([
				cache.get(item.projectId),
				cache.get(targetId)
			]);
			const prepared = await prepareContentMove(
				item,
				source.project,
				destination.project,
				controller.signal
			);
			if (pending?.seq !== id || pending.mode !== 'confirm') return;
			const copy = confirmCopy(item, 'move', index, {
				title,
				targetId,
				nestedCount: prepared.nestedCount
			});
			pending = {
				...pending,
				body: copy.body,
				checking: false,
				prepared,
				effects: prepared.effects,
				blockers: prepared.blockers
			};
		} catch (cause) {
			if (controller.signal.aborted || pending?.seq !== id || pending.mode !== 'confirm')
				return;
			// A stale snapshot is the usual cause; the next try starts fresh.
			cache.invalidate(item.projectId, targetId);
			pending = { ...pending, checking: false, blockers: [errorMessage(cause)] };
		}
	}

	async function confirm() {
		const current = pending;
		if (current?.mode !== 'confirm' || current.busy || current.checking) return;
		if (current.blockers.length) return;
		// Keep the card on the tab in use, even if the move empties it.
		if (openId) tabChoice = { id: openId, tab };
		pending = { ...current, busy: true, error: '' };
		try {
			if (current.item.kind === 'project')
				await applyNest(current.item.id, current.verdict.targetId);
			else if (current.prepared && current.verdict.targetId)
				await applyContent(
					current.item,
					current.prepared,
					current.verdict.targetId,
					current.itemTitle
				);
			if (pending?.seq === current.seq) closePopover();
		} catch (cause) {
			if (pending?.seq === current.seq && pending.mode === 'confirm')
				pending = { ...pending, busy: false, error: errorMessage(cause) };
		}
	}

	function openPicker(item: DesktopItem, anchorElement: HTMLElement | null) {
		hover = null;
		clearHoverTimer();
		const options: PickerOption[] = [];
		const consider = (target: DropTarget, option: Omit<PickerOption, 'reason'>) => {
			const verdict = verdictOf(item, target);
			if (verdict)
				options.push({ ...option, reason: verdict.ok ? undefined : verdict.reason });
		};
		if (item.kind === 'project' && index.byId.get(item.id)?.parent_project_id)
			consider({ kind: 'desktop' }, { key: 'desktop', label: 'Workspace (top level)' });
		if (item.kind !== 'project')
			consider({ kind: 'desktop' }, { key: 'desktop', label: 'Workspace (unsorted)' });
		const top = sortRecent(
			projects.filter((project) => !isWorkspace(project) && isOnDesktop(project, index)),
			index
		);
		for (const project of top) {
			const inside = childrenOf(project.id);
			consider(
				{ kind: 'project', id: project.id },
				{ key: project.id, label: project.name, project, inside }
			);
			if (item.kind === 'project') continue;
			for (const child of inside)
				consider(
					{ kind: 'project', id: child.id },
					{ key: child.id, label: child.name, project: child, indent: true }
				);
		}
		pending = {
			mode: 'picker',
			seq: ++seq,
			item,
			anchor: anchorElement?.getBoundingClientRect() ?? null,
			title: `Move “${shortName(itemTitle(item), 40)}” to…`,
			options
		};
	}

	function pick(key: string) {
		if (pending?.mode !== 'picker') return;
		const { item, anchor } = pending;
		const target: DropTarget =
			key === 'desktop' ? { kind: 'desktop' } : { kind: 'project', id: key };
		const verdict = verdictOf(item, target);
		if (!verdict?.ok) return;
		const landing = root?.querySelector<HTMLElement>(
			key === 'desktop'
				? '[data-drop-kind="desktop"]'
				: `[data-drop-kind="project"][data-drop-id="${key}"]:not(article)`
		);
		const rect = landing?.getBoundingClientRect();
		const onScreen = rect && rect.bottom > 0 && rect.top < window.innerHeight;
		startConfirm(
			item,
			verdict,
			onScreen ? rect : anchor,
			onScreen && landing?.closest('[data-dock]') ? 'left' : 'below'
		);
	}

	// ---------- Loose items (the Workspace shelf) ----------

	async function openLoose(item: { kind: 'document' | 'task'; id: string }) {
		if (!workspaceId) return;
		openCard(workspaceId);
		await tick();
		openItem({ kind: item.kind, id: item.id });
	}

	const looseApi: LooseApi = {
		open: (item) => void openLoose(item),
		openAt: (projectId, item) => openAt(projectId, item ?? null),
		move: (item, anchor) => {
			if (workspaceId) openPicker({ ...item, projectId: workspaceId }, anchor);
		},
		get lifted() {
			return drag.lifted;
		}
	};

	// ---------- Writes ----------

	async function applyNest(id: string, targetId: string | null) {
		const project = index.byId.get(id);
		if (!project) return;
		const previous = project.parent_project_id ?? null;
		const name = shortName(project.name);
		const targetName = targetId ? shortName(index.byId.get(targetId)?.name ?? '') : '';
		await setProjectParent(id, targetId);
		onPatch([{ id, patch: { parent_project_id: targetId } }]);
		cache.invalidate(id);
		const message = targetId
			? `${name} is now inside ${targetName}.`
			: `${name} is back at the top level of Projects.`;
		announcement = message;
		const toastId: string = toastService.add({
			type: 'success',
			message,
			duration: TOAST_DURATION.LONG,
			action: {
				label: 'Undo',
				onClick: () => {
					toastService.remove(toastId);
					void undoNest(id, previous);
				}
			}
		});
	}

	async function undoNest(id: string, previous: string | null) {
		try {
			await setProjectParent(id, previous);
			onPatch([{ id, patch: { parent_project_id: previous } }]);
			cache.invalidate(id);
			toastService.success('Undone.');
		} catch (cause) {
			toastService.error(errorMessage(cause));
		}
	}

	type TaskFacts = { state_key: string; start_at: string | null; due_at: string | null };

	function shiftCounts(
		item: ContentItem,
		from: string,
		to: string,
		count: number,
		task?: TaskFacts
	) {
		const field = item.kind === 'document' ? 'document_count' : 'task_count';
		const patch = (id: string, delta: number): ProjectPatch[] => {
			const project = index.byId.get(id);
			if (!project) return [];
			const value = Math.max(0, project[field] + delta);
			return [
				{
					id,
					patch:
						field === 'document_count'
							? { document_count: value }
							: { task_count: value }
				}
			];
		};
		const patches = [...patch(from, -count), ...patch(to, count)];
		// A task also moves between the projects' T bars.
		if (task) {
			const now = Date.now();
			for (const entry of patches) {
				const signals = index.byId.get(entry.id)?.signals;
				const shifted = shiftTask(signals, task, entry.id === from ? -1 : 1, now);
				if (shifted) entry.patch = { ...entry.patch, signals: shifted };
			}
		}
		onPatch(patches);
	}

	function cardTask(item: ContentItem): TaskFacts | undefined {
		if (item.kind !== 'task') return undefined;
		const data = card?.id === item.projectId ? card.data : null;
		return data?.project.tasks.find((task) => task.id === item.id);
	}

	async function applyContent(
		item: ContentItem,
		prepared: PreparedMove,
		targetId: string,
		title: string
	) {
		const task = cardTask(item);
		const receipt = await applyContentMove(prepared);
		const count = item.kind === 'document' ? 1 + prepared.nestedCount : 1;
		shiftCounts(item, item.projectId, targetId, count, task);
		refreshCards(item.projectId, targetId);
		// It left the project open here: its reader closes and the project view's lists catch up.
		if (peek?.id === item.id) closeItem();
		announceContentMove(item, item.projectId, targetId);
		onContentMoved?.({ item, from: item.projectId, to: targetId, undone: false });
		const message =
			targetId === workspaceId
				? `Sent “${shortName(title, 48)}” to your Workspace.`
				: `Moved “${shortName(title, 48)}” to ${shortName(index.byId.get(targetId)?.name ?? '')}.`;
		announcement = message;
		const toastId: string = toastService.add({
			type: 'success',
			message,
			duration: TOAST_DURATION.LONG,
			action: {
				label: 'Undo',
				onClick: () => {
					toastService.remove(toastId);
					void undoContent(receipt.batch_id, item, targetId, count, task);
				}
			}
		});
	}

	/** Open project views (and the tiles) hear about a doc or task changing projects. */
	function announceContentMove(item: ContentItem, from: string, to: string) {
		notifyDataMutation({
			hasChanges: true,
			totalMutations: 1,
			affectedProjectIds: [from, to],
			hasMessagesSent: false,
			mutations: [
				{
					entityKind: item.kind,
					entityId: item.id,
					operation: 'move',
					projectIds: [from, to]
				}
			]
		});
	}

	async function undoContent(
		batchId: string,
		item: ContentItem,
		targetId: string,
		count: number,
		task?: TaskFacts
	) {
		try {
			const result = await undoContentMove(batchId);
			if (result === 'nothing') {
				toastService.add({
					type: 'info',
					message: 'Nothing to undo: it changed since the move.'
				});
				return;
			}
			shiftCounts(item, targetId, item.projectId, count, task);
			refreshCards(item.projectId, targetId);
			announceContentMove(item, targetId, item.projectId);
			onContentMoved?.({ item, from: targetId, to: item.projectId, undone: true });
			toastService.success('Moved back.');
		} catch (cause) {
			toastService.error(errorMessage(cause));
		}
	}

	function errorMessage(cause: unknown): string {
		return cause instanceof Error && cause.message
			? cause.message
			: 'Something went wrong. Please try again.';
	}

	// ---------- Pointer, clicks and keys ----------

	function tileClick(event: MouseEvent, project: ProjectListSummary) {
		// Modified clicks keep the link's own behavior (new tab, new window).
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
			return;
		event.preventDefault();
		gridOpener = event.currentTarget as HTMLElement;
		openCard(project.id);
	}

	function tileMenu(event: MouseEvent, project: ProjectListSummary) {
		if (drag.dragging || drag.touchPressed) return;
		event.preventDefault();
		openPicker({ kind: 'project', id: project.id }, event.currentTarget as HTMLElement);
	}

	// ---------- Folders (icons view) ----------

	// A folder that is no longer one (its last project moved out, a search) closes.
	$effect(() => {
		if (folderId && (searching || view !== 'icons' || !childrenOf(folderId).length))
			folderId = null;
	});

	function folderClick(event: MouseEvent, project: ProjectListSummary) {
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
			return;
		event.preventDefault();
		if (drag.swallowsClick()) return;
		hover = null;
		clearHoverTimer();
		// Safari doesn't focus a tapped link; closing the folder hands focus back here.
		(event.currentTarget as HTMLElement).focus({ preventScroll: true });
		folderId = folderId === project.id ? null : project.id;
	}

	function closeFolder() {
		const id = folderId;
		if (!id) return;
		folderId = null;
		root?.querySelector<HTMLElement>(`.home [data-tile-id="${CSS.escape(id)}"]`)?.focus({
			preventScroll: true
		});
	}

	/**
	 * A project picked in an open folder zooms in out of it. The folder stays open behind the
	 * card, so backing out lands where you were.
	 */
	function openFromFolder(project: ProjectListSummary, anchor: HTMLElement) {
		gridOpener = anchor;
		openCard(project.id);
	}

	function isTyping(event: KeyboardEvent): boolean {
		// Keys sent to the window itself have no element target.
		const target = event.target;
		return (
			target instanceof Element &&
			Boolean(
				target.closest(
					'input, textarea, select, [contenteditable="true"], [role="textbox"]'
				)
			)
		);
	}

	function keydown(event: KeyboardEvent) {
		if (event.defaultPrevented || pending) return;
		// The reader and chat take their keys first; a modal over them keeps its own.
		if (
			openId &&
			!drag.dragging &&
			!document.querySelector('[role="dialog"]') &&
			cardApi?.handleKey(event)
		) {
			event.preventDefault();
			return;
		}
		if (event.key === 'Escape') {
			if (drag.dragging) {
				event.preventDefault();
				drag.cancel();
			} else if (liveDot) {
				closeLiveDot();
			} else if (hover) {
				hover = null;
			} else if (
				(openId || wantedId) &&
				!isTyping(event) &&
				!document.querySelector('[role="dialog"]')
			) {
				event.preventDefault();
				closeCard();
			} else if (
				!openId &&
				!wantedId &&
				folderId &&
				!isTyping(event) &&
				!document.querySelector('[role="dialog"]')
			) {
				event.preventDefault();
				closeFolder();
			}
			return;
		}
		if (event.key !== 'm' && event.key !== 'M') return;
		if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event)) return;
		const element = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(
			'[data-drag-kind]'
		);
		const item = element && root?.contains(element) ? readItem(element) : null;
		if (!item || !element) return;
		event.preventDefault();
		openPicker(item, element);
	}

	function swallowDropClick(event: MouseEvent) {
		if (drag.swallowsClick()) {
			event.preventDefault();
			event.stopPropagation();
		}
	}
</script>

<svelte:window
	onkeydown={keydown}
	onscroll={() => {
		if (hover) hover = null;
	}}
/>

<div
	bind:this={root}
	class="desktop"
	role="presentation"
	onpointerdown={drag.pointerdown}
	onpointerdowncapture={pressCapture}
	onpointerover={liveDotOver}
	onpointerout={liveDotOut}
	onclickcapture={(event) => {
		if (liveDotClick(event)) return;
		swallowDropClick(event);
		if (!event.defaultPrevented) pressCapture(event);
	}}
>
	{#if openProject}
		<div class="opened" bind:this={openedEl}>
			{#key openProject.id}
				{#if openProject.kind !== 'workspace'}
					<DesktopProjectView
						bind:this={cardApi}
						project={openProject}
						parent={openParent}
						inside={openInside}
						{canHold}
						over={drag.over}
						lifted={drag.lifted}
						reader={peek}
						onOpenItem={openItem}
						onCloseItem={closeItem}
						onCollapse={closeCard}
						onOpenProject={openCard}
						onMove={openPicker}
					/>
				{:else}
					<DesktopProjectCard
						bind:this={cardApi}
						reader={peek}
						reloadKey={readerReload}
						onOpenItem={openItem}
						onCloseItem={closeItem}
						project={openProject}
						parent={openParent}
						inside={openInside}
						{canHold}
						updatedAt={index.activity(openProject)}
						data={openCardData?.data ?? null}
						error={openCardData?.error ?? ''}
						{tab}
						over={drag.over}
						lifted={drag.lifted}
						canTakeOut={Boolean(
							openParent &&
								dropVerdict(
									{ kind: 'project', id: openProject.id },
									{ kind: 'desktop' },
									index
								)?.ok
						)}
						onTab={(next) => (tabChoice = { id: openProject.id, tab: next })}
						onCollapse={closeCard}
						onOpenProject={openCard}
						onOpenFull={() => onOpenFull(openProject)}
						onTakeOut={(anchor) => {
							const verdict = dropVerdict(
								{ kind: 'project', id: openProject.id },
								{ kind: 'desktop' },
								index
							);
							if (verdict?.ok)
								startConfirm(
									{ kind: 'project', id: openProject.id },
									verdict,
									anchor.getBoundingClientRect()
								);
						}}
						onMove={openPicker}
						onRetry={() => refreshCards(openProject.id)}
						onChanged={() => {
							refreshCards(openProject.id);
							onDataChanged?.();
						}}
					/>
				{/if}
			{/key}
			<DesktopDock
				items={dockItems}
				openId={openProject.id}
				{sprung}
				over={drag.over}
				lifted={drag.lifted}
				hold={pending?.mode === 'confirm' && pending.side === 'left'}
				onOpen={openCard}
				onDesktop={closeCard}
				onToggleSpring={toggleSpring}
			/>
		</div>
	{/if}
	<!-- Workspace beside the projects (tasker 159, direction C): the loose list and search
	     results on the left, projects on the right. Narrower screens get a Today / Unsorted /
	     Projects switch, with the Arrange button on the same line; a search shows both, results first.
	     Hidden, not removed, while a card is open: the Workspace list keeps its filter and
	     picked items, and closing the card shows the projects again without rebuilding them. -->
	<div
		class={['home', { split: Boolean(loose), 'has-rail': Boolean(loose) && !searching }]}
		data-show={searching ? 'both' : show}
		data-side={sidePinned ? 'pinned' : sidePeek ? 'peek' : 'folded'}
		hidden={Boolean(openProject)}
	>
		{#if loose}
			{#if !searching}
				<div class="switch-row">
					<div class="ink-seg" role="group" aria-label="Show">
						{#if today}
							<button
								type="button"
								aria-pressed={show === 'today'}
								onclick={() => setShow('today')}
							>
								Today
							</button>
						{/if}
						<button
							type="button"
							aria-pressed={show === 'workspace'}
							onclick={() => setShow('workspace')}
						>
							Unsorted{#if looseCount !== null}<span class="n stamp text-2xs"
									>{looseCount}</span
								>{/if}
						</button>
						<button
							type="button"
							aria-pressed={show === 'projects'}
							onclick={() => setShow('projects')}
						>
							Projects<span class="n stamp text-2xs"
								>{loadingCount === null ? tiles.length : '…'}</span
							>
						</button>
					</div>
					{#if show === 'projects'}
						<DesktopArrangeMenu {view} {sort} onView={setView} onSort={setSort} />
					{/if}
				</div>
			{/if}
			<aside class="pane" aria-label="Your Workspace">
				<!-- Hover previews the sidebar. The button in the strip opens it. -->
				<!-- svelte-ignore a11y_no_static_element_interactions -->
				<div
					class="dock"
					bind:this={sideDock}
					onpointerenter={onDockEnter}
					onpointerleave={onDockLeave}
					onfocusin={onDockFocusIn}
					onfocusout={onDockFocusOut}
					onkeydown={onDockKey}
				>
					<div class="rail">
						{@render rail?.(railApi)}
						<button
							type="button"
							class="pin"
							aria-pressed={sidePinned}
							aria-label={sidePinned
								? 'Fold the sidebar away'
								: 'Keep the sidebar open'}
							title={sidePinned ? 'Fold away' : 'Keep open'}
							onclick={toggleSidePin}
						>
							{#if sidePinned}
								<PanelLeftClose class="h-4 w-4" aria-hidden="true" />
							{:else}
								<PanelLeftOpen class="h-4 w-4" aria-hidden="true" />
							{/if}
						</button>
					</div>
					<div class="body">
						{#if today && show === 'today' && !searching}
							<div class="today-side">{@render today()}</div>
						{/if}
						<div class="loose-side">{@render loose(looseApi)}</div>
					</div>
				</div>
			</aside>
		{/if}
		<div class="tiles-col">
			{#if loadingCount === null && emptyTiles && !tiles.length && !completedTiles.length}
				{#if loose}
					<h2 class="section-title -mb-3">Projects</h2>
				{/if}
				{@render emptyTiles()}
			{:else}
				<ErrorBoundary area="projects-live-strip">
					<LiveWorkStrip
						live={liveWork}
						projectName={(id) => index.byId.get(id)?.name ?? null}
					/>
				</ErrorBoundary>
				{#if searching && loadingCount === null}
					<p class="text-xs text-muted-foreground">
						{tiles.length}
						{tiles.length === 1 ? 'match' : 'matches'} across all states
					</p>
				{/if}
				<div class="toolbar">
					{#if loose}
						<h2 class="section-title projects-title">
							Projects <span class="section-count"
								>{loadingCount === null ? tiles.length : '…'}</span
							>
						</h2>
					{/if}
					<DesktopArrangeMenu {view} {sort} onView={setView} onSort={setSort} />
				</div>

				{#if loadingCount !== null}
					<div
						class="grid-tiles"
						role="status"
						aria-label="Loading projects"
						aria-busy="true"
					>
						{#each Array(Math.min(loadingCount, 48)) as _, index (index)}
							<div
								class="tile-link pointer-events-none motion-safe:animate-pulse"
								aria-hidden="true"
							>
								<span
									class="size-[62px] rounded-[14px] border border-border bg-muted"
								></span>
								<span class="my-0.5 h-3 w-2/3 rounded bg-muted"></span>
							</div>
						{/each}
					</div>
				{:else}
					{#each groups as group (group.key)}
						{@const rule =
							sort === 'activity' && group.key in PULSE_META
								? PULSE_META[group.key as Pulse].rule
								: ''}
						<section
							class="grid gap-2"
							aria-label={sort === 'activity' ? group.label : 'Projects'}
						>
							{#if sort === 'activity'}
								<div class="flex min-w-0 flex-wrap items-baseline gap-x-2">
									<h2 class="section-title">
										{group.label}
										<span class="section-count">{group.projects.length}</span>
									</h2>
									{#if rule}
										<p class="text-xs text-muted-foreground">{rule}</p>
									{/if}
								</div>
							{/if}
							{@render projectSet(group.projects, visibleIds)}
						</section>
					{/each}
				{/if}

				{#if completedTiles.length}
					<section class="grid gap-2">
						<button
							type="button"
							class="completed-toggle flex min-h-11 items-center gap-1.5 self-start rounded-lg px-1 text-left [@media(pointer:fine)]:min-h-9"
							aria-expanded={completedOpen}
							onclick={() => (completedOpen = !completedOpen)}
						>
							<ChevronRight
								class="h-3.5 w-3.5 transition-transform motion-reduce:transition-none {completedOpen
									? 'rotate-90'
									: ''}"
							/>
							Completed <span class="section-count">{completedTiles.length}</span>
						</button>
						{#if completedOpen}
							{@render projectSet(completedTiles, completedIds)}
						{/if}
					</section>
				{/if}
				{#if loadingCount || tiles.length || completedTiles.length}
					<footer class="desk-key">
						<DesktopKey bars={view === 'icons'} />
					</footer>
				{/if}
			{/if}
		</div>
	</div>
</div>

{#snippet projectSet(list: readonly ProjectListSummary[], matchingIds: ReadonlySet<string>)}
	{#if view === 'list'}
		<ul class="rows" role="list">
			{#each list as project (project.id)}
				{@render row(project, false)}
			{/each}
		</ul>
	{:else}
		<div class="grid-tiles">
			{#each list as project (project.id)}
				{@render tile(project, matchingIds)}
			{/each}
		</div>
	{/if}
{/snippet}

<!-- Icons: one cell per project. A project with projects inside is a folder: its own icon
     large in the corner, the projects inside small around it; a tap opens it as a sheet. -->
{#snippet tile(project: ProjectListSummary, matchingIds: ReadonlySet<string>)}
	{@const inside = searching ? [] : childrenOf(project.id)}
	{#if inside.length}
		<ErrorBoundary area="project-folder">
			<a
				{@attach staggerIn()}
				href={resolve('/projects/[id]', { id: project.id })}
				class={[
					'tile-link',
					dropClass(`project:${project.id}`),
					{ lifted: drag.lifted === `project:${project.id}` }
				]}
				draggable="false"
				data-tile-id={project.id}
				data-drag-kind="project"
				data-drag-id={project.id}
				data-drop-kind="project"
				data-drop-id={project.id}
				aria-label={`${tileLabel(project)}. Opens as a folder`}
				aria-expanded={folderId === project.id}
				aria-controls={folderId === project.id ? `folder-${project.id}` : undefined}
				class:open-folder={folderId === project.id}
				onclick={(event) => folderClick(event, project)}
				oncontextmenu={(event) => tileMenu(event, project)}
				onpointerenter={(event) => tileEnter(event, project.id)}
				onpointerleave={tileLeave}
			>
				<DesktopTile
					{project}
					face={folderFace(inside, (child) => matchingIds.has(child.id))}
					badge
				/>
				<span class="label">{project.name}</span>
			</a>
		</ErrorBoundary>
		{#if folderId === project.id}
			<DesktopFolderPanel
				id="folder-{project.id}"
				parent={project}
				{inside}
				label={tileLabel}
				over={drag.over}
				lifted={drag.lifted}
				onOpen={openFromFolder}
				onMenu={(child, anchor) => {
					if (drag.dragging || drag.touchPressed) return;
					openPicker({ kind: 'project', id: child.id }, anchor);
				}}
				onClose={closeFolder}
			/>
		{/if}
	{:else}
		{@const parent = searching ? parentOf(project) : null}
		<a
			{@attach staggerIn()}
			href={resolve('/projects/[id]', { id: project.id })}
			class={[
				'tile-link',
				dropClass(`project:${project.id}`),
				{ lifted: drag.lifted === `project:${project.id}` }
			]}
			draggable="false"
			data-tile-id={project.id}
			data-zoom-open={project.id}
			data-drag-kind="project"
			data-drag-id={project.id}
			data-drop-kind="project"
			data-drop-id={project.id}
			aria-label={tileLabel(project)}
			onclick={(event) => tileClick(event, project)}
			oncontextmenu={(event) => tileMenu(event, project)}
			onpointerenter={(event) => tileEnter(event, project.id)}
			onpointerleave={tileLeave}
		>
			<DesktopTile {project} badge />
			<span class="label">{project.name}</span>
			{#if parent}
				<span class="meta"><span>in {shortName(parent.name, 24)}</span></span>
			{/if}
		</a>
	{/if}
{/snippet}

<!-- List: one row per project; a project with projects inside opens them as rows under it. -->
{#snippet row(project: ProjectListSummary, nested: boolean)}
	{@const inside = searching || nested ? [] : childrenOf(project.id)}
	{@const overdue = looks.get(project.id)?.mix.overdue ?? 0}
	{@const expanded = inside.length > 0 && expandedFolders.has(project.id)}
	<li
		{@attach nested && project.parent_project_id
			? revealIn(project.parent_project_id)
			: staggerIn()}
		class={[
			'row',
			{ nested, lifted: drag.lifted === `project:${project.id}` },
			dropClass(`project:${project.id}`)
		]}
		data-drop-kind="project"
		data-drop-id={project.id}
	>
		<a
			href={resolve('/projects/[id]', { id: project.id })}
			class="row-link"
			draggable="false"
			data-tile-id={project.id}
			data-zoom-open={project.id}
			data-drag-kind="project"
			data-drag-id={project.id}
			aria-label={tileLabel(project)}
			onclick={(event) => tileClick(event, project)}
			oncontextmenu={(event) => tileMenu(event, project)}
			onpointerenter={(event) => tileEnter(event, project.id)}
			onpointerleave={tileLeave}
		>
			<DesktopTile {project} size={nested ? 'sm' : 'md'} />
			<span class="row-text">
				<span class="row-name">{project.name}</span>
				<span class="row-meta">{rowMeta(project, inside.length)}</span>
			</span>
		</a>
		{#if overdue > 0}
			<span class="row-due desk-overdue-count" aria-hidden="true" title="{overdue} overdue"
				>{overdue}</span
			>
		{/if}
		{#if inside.length}
			<button
				type="button"
				class="row-toggle"
				aria-expanded={expanded}
				aria-label={`${expanded ? 'Hide' : 'Show'} ${inside.length} ${inside.length === 1 ? 'project' : 'projects'} inside ${project.name}`}
				data-family-toggle={project.id}
				onclick={() => toggleFamily(project.id)}
			>
				<ChevronDown
					class="size-4 transition-transform motion-reduce:transition-none {expanded
						? ''
						: '-rotate-90'}"
					aria-hidden="true"
				/>
			</button>
		{/if}
	</li>
	{#if expanded}
		{#each inside as child (child.id)}
			{@render row(child, true)}
		{/each}
	{/if}
{/snippet}

{#if liveDot && liveDotProject && liveDotWork && !openProject && !drag.dragging}
	<ErrorBoundary area="projects-live-dot">
		<DesktopLiveCard
			projectName={liveDotProject.name}
			live={liveDotWork}
			anchor={liveDot.anchor}
			now={liveWork.now}
			pinned={liveDot.pinned}
			onEnter={keepLiveDot}
			onLeave={leaveLiveDot}
			onClose={closeLiveDot}
		/>
	</ErrorBoundary>
{/if}

{#if hoverProject && hover && !openProject && !liveDot}
	<DesktopHoverCard
		project={hoverProject}
		inside={childrenOf(hoverProject.id)}
		parentName={parentOf(hoverProject)?.name ?? null}
		updatedAt={index.activity(hoverProject)}
		look={looks.get(hoverProject.id)}
		anchor={hover.anchor}
		live={liveWork.payload?.projects[hoverProject.id]}
		now={liveWork.now}
	/>
{/if}

{#if drag.ghost}
	{@const ghost = drag.ghost}
	{@const ghostProject =
		ghost.item.kind === 'project' ? index.byId.get(ghost.item.id) : undefined}
	<div
		class="ghost"
		style:transform="translate({ghost.x + 14}px, {ghost.y + 12}px)"
		aria-hidden="true"
	>
		<div class="flex items-center gap-2.5">
			{#if ghostProject}
				<DesktopTile
					project={ghostProject}
					inside={childrenOf(ghostProject.id)}
					size="xs"
				/>
			{:else}
				<span class="glyph">
					{#if ghost.item.kind === 'document'}<FileText class="h-4 w-4" />{:else}<Circle
							class="h-4 w-4"
						/>{/if}
				</span>
			{/if}
			<span class="truncate text-sm font-semibold text-foreground">
				{itemTitle(ghost.item)}
			</span>
		</div>
		{#if ghost.reason}
			<p class="text-xs text-destructive">{ghost.reason}</p>
		{/if}
	</div>
{/if}

{#if popoverView && pending}
	{#key pending.mode === 'picker' ? `picker:${pending.seq}` : `confirm:${pending.seq}`}
		<DesktopMovePopover
			view={popoverView}
			anchor={pending.anchor}
			side={pending.mode === 'confirm' ? pending.side : 'below'}
			onConfirm={() => void confirm()}
			onCancel={closePopover}
			onPick={pick}
		/>
	{/key}
{/if}

<p class="sr-only" aria-live="polite">{announcement}</p>

<style>
	.desktop {
		display: grid;
		gap: 24px;
	}
	.home,
	.tiles-col {
		display: grid;
		gap: 24px;
		min-width: 0;
		align-content: start;
	}
	.home[hidden] {
		display: none;
	}
	/* The color legend: reference, so it sits last and quiet. */
	.desk-key {
		padding-top: 12px;
		border-top: 1px solid hsl(var(--border));
	}
	.pane {
		display: grid;
		gap: 12px;
		min-width: 0;
		align-content: start;
	}
	/* Phones and tablets: Unsorted / Projects on the left, Arrange on the right, one line. */
	.switch-row {
		display: none;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		min-width: 0;
	}
	/* The switch itself is the shared .ink-seg; its counts stay light and quiet. */
	.n {
		font-weight: 400;
		color: hsl(var(--muted-foreground));
	}
	@media (max-width: 1023px) {
		.home.split {
			gap: 16px;
		}
		.home.split .switch-row {
			display: flex;
		}
		.home.split[data-show='workspace'] .tiles-col,
		.home.split[data-show='today'] .tiles-col,
		.home.split[data-show='today'] .loose-side,
		.home.split[data-show='projects'] .pane {
			display: none;
		}
		/* The switch row above already names this side, counts it and holds Arrange. */
		.home.split:not([data-show='both']) .toolbar {
			display: none;
		}
	}
	@media (min-width: 1024px) {
		/* Wide screens show the day at the top of the sidebar instead. */
		.today-side {
			display: none;
		}
		.home.split {
			grid-template-columns: minmax(300px, 376px) minmax(0, 1fr);
			align-items: start;
			gap: 28px;
		}
		/* A search gives the results the wider side; tiles narrow to the name matches. */
		.home.split[data-show='both'] {
			grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
		}
		.home.split .pane {
			padding-right: 20px;
			border-right: 1px solid hsl(var(--border));
			min-height: 240px;
		}
		/* The Unsorted sidebar: a slim strip that slides the list out on hover, or keeps it
		   open beside the projects once clicked. It sticks under the nav as the page scrolls. */
		.home.split.has-rail {
			grid-template-columns: auto minmax(0, 1fr);
			align-items: stretch;
			gap: 24px;
		}
		.home.split.has-rail .pane {
			display: block;
			padding-right: 0;
			border-right: 0;
			min-height: 0;
		}
		.home.has-rail .dock {
			position: sticky;
			top: 80px;
			/* Above the tiles, which paint later and carry their own layers. */
			z-index: var(--z-dock);
			display: flex;
			/* As tall as the screen allows, never taller than the projects beside it, so a
			   short page doesn't grow a gap under the tiles. */
			height: min(calc(100dvh - 104px), 100%);
			min-height: 200px;
		}
		.home.has-rail .rail {
			display: flex;
		}
		.home.has-rail .body {
			width: 400px;
			height: 100%;
			overflow-y: auto;
			overscroll-behavior: contain;
			padding: 2px 12px 16px 14px;
		}
		/* Folded: the list waits off to the side, over the projects, until hovered. */
		.home.has-rail:not([data-side='pinned']) .body {
			position: absolute;
			top: 0;
			left: 100%;
			height: auto;
			min-height: 100%;
			max-height: var(--side-room, calc(100dvh - 104px));
			padding-top: 12px;
			background: hsl(var(--card));
			border: 1px solid hsl(var(--border));
			border-left: 0;
			border-radius: 0 14px 14px 0;
			box-shadow:
				0 18px 40px -16px rgba(0, 0, 0, 0.28),
				var(--shadow-ink-strong);
			clip-path: inset(-48px 100% -48px 0);
			opacity: 0;
			visibility: hidden;
			transition:
				clip-path var(--motion-panel) var(--ease-out),
				opacity var(--motion-enter) var(--ease-out),
				visibility 0s linear var(--motion-panel);
		}
		.home.has-rail[data-side='peek'] .body {
			clip-path: inset(-48px -48px -48px 0);
			opacity: 1;
			visibility: visible;
			transition:
				clip-path var(--motion-panel) var(--ease-out),
				opacity var(--motion-pop) var(--ease-out),
				visibility 0s;
		}
		.home.has-rail[data-side='pinned'] .body {
			border-right: 1px solid hsl(var(--border));
		}
	}
	@media (min-width: 1024px) and (prefers-reduced-motion: reduce) {
		.home.has-rail .body {
			transition: none !important;
		}
	}
	/* The strip itself: one icon per section, the keep-open button at its foot. */
	.rail {
		display: none;
		flex-direction: column;
		align-items: center;
		gap: 8px;
		width: 52px;
		height: 100%;
		padding: 10px 0;
		border: 1px solid hsl(var(--border));
		border-radius: 14px;
		background: hsl(var(--card) / 0.6);
		transition:
			background-color var(--motion-hover) var(--ease-out),
			border-radius var(--motion-panel) var(--ease-out);
	}
	[data-side='peek'] .rail,
	[data-side='pinned'] .rail {
		background: hsl(var(--card));
		border-radius: 14px 0 0 14px;
	}
	[data-side='pinned'] .rail {
		border-right-color: transparent;
	}
	.pin {
		display: grid;
		place-items: center;
		width: 36px;
		height: 36px;
		margin-top: auto;
		border-radius: 10px;
		color: hsl(var(--muted-foreground));
		transition:
			color var(--motion-hover) var(--ease-out),
			background-color var(--motion-hover) var(--ease-out);
	}
	.pin:hover {
		color: hsl(var(--foreground));
		background: hsl(var(--muted) / 0.6);
	}
	.pin:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 1px;
	}
	.section-title {
		font-size: 14px;
		font-weight: 500;
		line-height: 20px;
		color: hsl(var(--foreground));
	}
	/* Completed: a quiet section title that is also a button. */
	.completed-toggle {
		font-size: 14px;
		font-weight: 500;
		line-height: 20px;
		color: hsl(var(--muted-foreground));
		transition: color var(--motion-hover) var(--ease-out);
	}
	.completed-toggle:hover {
		color: hsl(var(--foreground));
	}
	.section-count {
		margin-left: 4px;
		font-family: var(--font-mono);
		font-size: 12px;
		font-weight: 400;
		font-variant-numeric: tabular-nums;
		color: hsl(var(--muted-foreground));
	}
	.toolbar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		min-width: 0;
	}
	/* One cell per project, folders included, so every row lines up. */
	.grid-tiles {
		--cell-min: 100px;
		--cell-gap: 8px;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(var(--cell-min), 1fr));
		/* An open folder spans the row under it; dense keeps the tiles after the folder in the
		   folder's own row, so only the rows below move down to make room. */
		grid-auto-flow: row dense;
		gap: var(--cell-gap);
	}
	/* Phones: four across, like a home screen. Names get two short lines. */
	@media (max-width: 639px) {
		.grid-tiles {
			--cell-min: 74px;
			--cell-gap: 4px;
			row-gap: 10px;
		}
	}
	.tile-link {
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
		touch-action: pan-y;
		transition:
			background-color var(--motion-hover) var(--ease-out),
			opacity var(--motion-hover) var(--ease-out);
	}
	.tile-link:hover {
		background: hsl(var(--foreground) / 0.05);
	}
	/* The folder that is open: held down, so the panel under it reads as coming out of it. */
	.tile-link.open-folder {
		background: hsl(var(--foreground) / 0.06);
	}
	/* A press sinks the tile a touch before the zoom carries it into its project. */
	.tile-link:active :global(.tile),
	.row-link:active :global(.tile) {
		transform: scale(0.94);
	}
	.label {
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
		.tile-link {
			gap: 6px;
			padding: 8px 2px 4px;
		}
		.label {
			font-size: 11px;
			line-height: 14px;
		}
	}
	.meta {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 0 6px;
		margin-top: -4px;
		font-size: 11px;
		line-height: 16px;
		font-variant-numeric: tabular-nums;
		color: hsl(var(--muted-foreground));
	}
	/* List rows: an inset group like a phone's settings list. */
	.rows {
		display: grid;
		border: 1px solid hsl(var(--border));
		border-radius: 14px;
		background: hsl(var(--card));
		overflow: hidden;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
		padding-right: 8px;
		border-top: 1px solid hsl(var(--border));
		transition:
			background-color var(--motion-hover) var(--ease-out),
			opacity var(--motion-hover) var(--ease-out);
	}
	.row:first-child {
		border-top: 0;
	}
	.row.nested {
		background: hsl(var(--muted) / 0.55);
	}
	.row-link {
		display: flex;
		flex: 1;
		align-items: center;
		gap: 12px;
		min-width: 0;
		min-height: 56px;
		padding: 8px 4px 8px 12px;
		color: hsl(var(--foreground));
		-webkit-user-select: none;
		user-select: none;
		-webkit-touch-callout: none;
		touch-action: pan-y;
	}
	.nested .row-link {
		min-height: 48px;
		padding-left: 40px;
	}
	.row:hover {
		background: hsl(var(--foreground) / 0.04);
	}
	.row-link:focus-visible,
	.row-toggle:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
		border-radius: 8px;
	}
	.row-text {
		display: grid;
		min-width: 0;
		gap: 1px;
	}
	.row-name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 16px;
		font-weight: 500;
		line-height: 20px;
	}
	.nested .row-name {
		font-size: 14px;
	}
	.row-meta {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 12px;
		line-height: 16px;
		color: hsl(var(--muted-foreground));
	}
	@media (pointer: fine) {
		.row-name {
			font-size: 14px;
		}
		.row-link {
			min-height: 52px;
		}
	}
	/* The count's look is the shared desk-overdue-count. */
	.row-due {
		flex: none;
	}
	.row-toggle {
		display: grid;
		flex: none;
		place-items: center;
		width: 44px;
		height: 44px;
		border-radius: 10px;
		color: hsl(var(--muted-foreground));
	}
	.row-toggle:hover {
		color: hsl(var(--foreground));
		background: hsl(var(--muted));
	}
	.row.drop-ok {
		background: hsl(var(--accent) / var(--desk-drop-alpha));
		box-shadow: inset 0 0 0 2px hsl(var(--accent));
	}
	.tile-link.drop-ok :global(.tile) {
		outline: 2px solid hsl(var(--accent));
		outline-offset: 3px;
		transform: scale(1.07);
	}
	.drop-ok {
		background: hsl(var(--accent) / var(--desk-drop-alpha));
	}
	.drop-no {
		opacity: var(--desk-drop-no-opacity);
	}
	.lifted {
		opacity: var(--desk-lifted-opacity);
	}
	.opened {
		display: grid;
		/* The dock is a strip of icons here; its names slide out over the card. */
		grid-template-columns: minmax(0, 1fr) 52px;
		align-items: start;
		gap: 12px;
		scroll-margin-top: 0.75rem;
	}
	@media (max-width: 767px) {
		.opened {
			grid-template-columns: minmax(0, 1fr);
			/* Clear the dock's bottom strip (it publishes its height) plus a little air. */
			padding-bottom: calc(var(--projects-dock-height, 104px) + 16px);
		}
	}
	.ghost {
		position: fixed;
		left: 0;
		top: 0;
		z-index: var(--z-drag);
		display: grid;
		gap: 4px;
		max-width: 280px;
		padding: 6px 12px 6px 6px;
		border-radius: 12px;
		border: 1px solid hsl(var(--border-strong));
		background: hsl(var(--card));
		box-shadow: var(--shadow-ink-strong);
		pointer-events: none;
	}
	.glyph {
		display: grid;
		place-items: center;
		width: 28px;
		height: 28px;
		flex: none;
		border-radius: 8px;
		background: hsl(var(--muted));
		color: hsl(var(--muted-foreground));
	}
	:global(body.desktop-dragging),
	:global(body.desktop-dragging *) {
		cursor: grabbing !important;
		-webkit-user-select: none !important;
		user-select: none !important;
	}
	/* Toasts sit over the dock (top-right on wide screens, bottom on phones);
	   mid-drag they fade and let the pointer reach the drop target beneath. */
	:global(body.desktop-dragging [data-toast-region]) {
		opacity: 0.2;
		transition: opacity var(--motion-hover) var(--ease-out);
	}
	:global(body.desktop-dragging [data-toast-region] *) {
		pointer-events: none !important;
	}
	/* The drop ring stays; only the lift is motion. */
	@media (prefers-reduced-motion: reduce) {
		.drop-ok :global(.tile) {
			transform: none;
		}
	}
</style>
