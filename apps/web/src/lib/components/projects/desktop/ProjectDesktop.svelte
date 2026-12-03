<!-- apps/web/src/lib/components/projects/desktop/ProjectDesktop.svelte -->
<!--
	The Projects desktop: every project as a compact tile. A project that holds
	others gets a tinted box two tiles wide: itself, then a section with its
	nested projects drawn smaller. Clicking a tile opens its card in place (the rest dock);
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
	import { gridColumns } from '$lib/attachments/grid-columns';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { onMount, tick, untrack, type Snippet } from 'svelte';
	import type { Attachment } from 'svelte/attachments';
	import { SvelteSet } from 'svelte/reactivity';
	import { pushState, replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { registerWorkspaceChatProject } from '$lib/components/layout/reader-chat-context';
	import { ChevronDown, ChevronRight, ChevronUp, Circle, FileText } from '$lib/icons/lucide';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import { toastService, TOAST_DURATION } from '$lib/stores/toast.store';
	import { dataMutationEvents, mutationAffectsProject } from '$lib/stores/projectDataMutations';
	import { setProjectParent } from '$lib/components/project/project-family';
	import { isPrimaryTier, normalizeProjectState } from '$lib/config/project-states';
	import type { ProjectListSummary } from '../project-list';
	import './desktop-colors.css';
	import DesktopTile from './DesktopTile.svelte';
	import DesktopKey from './DesktopKey.svelte';
	import DesktopHoverCard from './DesktopHoverCard.svelte';
	import DesktopDock from './DesktopDock.svelte';
	import DesktopProjectCard, { type CardTab } from './DesktopProjectCard.svelte';
	import type { ReaderItem } from './reader-model';
	import DesktopMovePopover, {
		type PickerOption,
		type PopoverView
	} from './DesktopMovePopover.svelte';
	import {
		familyRow,
		groupDesktop,
		indexProjects,
		isOnDesktop,
		shortName,
		sortRecent,
		type DesktopSort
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
	import { PULSE_META, buildLooks, shiftTask } from './desktop-signals';

	export type ProjectPatch = { id: string; patch: Partial<ProjectListSummary> };
	/** What the loose shelf can ask of the desktop. */
	export type LooseApi = {
		open: (item: { kind: 'document' | 'task'; id: string }) => void;
		/** Open any project's card, and one of its docs, tasks or goals in the reader. */
		openAt: (projectId: string, item?: ReaderItem | null) => boolean;
		move: (item: { kind: 'document' | 'task'; id: string }, anchor: HTMLElement) => void;
		lifted: string | null;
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
		looseCount = null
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
		/** Loose items in the Workspace, for the phone's Workspace / Projects switch. */
		looseCount?: number | null;
	} = $props();

	const isWorkspace = (project: ProjectListSummary) => project.kind === 'workspace';
	const verdictOf = (item: DesktopItem, target: DropTarget) =>
		dropVerdict(item, target, index, workspaceId);

	const HOVER_MS = 320;
	const SPRING_MS = 650;
	const SORT_KEY = 'projects-desktop-sort';
	const SHOW_KEY = 'projects-desktop-show';
	const SORTS: { value: DesktopSort; label: string }[] = [
		{ value: 'recent', label: 'Recent' },
		{ value: 'activity', label: 'By activity' }
	];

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
	let completedOpen = $state(false);
	const expandedFolders = new SvelteSet<string>();
	/** How many tiles fit across, so a parent's box never asks for more room than there is. */
	let columns = $state(0);
	const trackColumns = gridColumns((count) => (columns = count));
	/** Nested projects revealed by opening a parent's box unfold one by one. */
	const revealIn =
		(parentId: string): Attachment<HTMLElement> =>
		(node) => {
			if (untrack(() => expandedFolders.has(parentId))) staggerIn()(node);
		};
	/** Narrow screens: which side shows. Wide screens show both. */
	let show = $state<'workspace' | 'projects'>('workspace');
	function setShow(next: 'workspace' | 'projects') {
		show = next;
		try {
			localStorage.setItem(SHOW_KEY, next);
		} catch {
			// The choice still holds for this visit.
		}
	}
	onMount(() => {
		try {
			const shown = localStorage.getItem(SHOW_KEY);
			if (shown === 'projects' || shown === 'workspace') show = shown;
			const saved = localStorage.getItem(SORT_KEY);
			// 'state' is the old name of By activity.
			if (saved === 'recent') sort = saved;
			else if (saved === 'activity' || saved === 'state') sort = 'activity';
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

	const openId = $derived(page.state.desktopCard ?? null);
	const openProject = $derived(openId ? (index.byId.get(openId) ?? null) : null);
	registerWorkspaceChatProject(() =>
		openProject && !isWorkspace(openProject) ? openProject : null
	);
	const openParent = $derived(openProject ? parentOf(openProject) : null);
	const openInside = $derived(openProject ? childrenOf(openProject.id) : []);
	// The Workspace holds loose items, never projects.
	const canHold = $derived(
		Boolean(openProject) && !openParent && openProject?.kind !== 'workspace'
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
		const url = new URL(page.url);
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
		if (id === openId) return;
		pushState(urlFor(`project:${id}`), {
			...page.state,
			desktopCard: id,
			desktopDepth: (page.state.desktopDepth ?? 0) + 1,
			desktopPeek: undefined,
			desktopPeekPushed: undefined
		});
	}

	// ---------- Reader (shallow history) ----------

	const peek = $derived(openId ? (page.state.desktopPeek ?? null) : null);
	let readerReload = $state(0);
	let cardApi = $state<{ handleKey: (event: KeyboardEvent) => boolean } | null>(null);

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

	function closeCard() {
		if (!openId) return;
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
	 * ⌘K and `?open=` links. False when the project isn't on this desktop (the caller can go to
	 * its full page instead).
	 */
	export function openAt(projectId: string, item: ReaderItem | null = null): boolean {
		if (!index.byId.has(projectId)) return false;
		if (openId !== projectId) openCard(projectId);
		if (item) void tick().then(() => openItem(item));
		return true;
	}

	// Opening lifts the card to the top of the screen so it and the dock fit;
	// closing returns focus to the tile it came from.
	$effect(() => {
		const id = openId;
		void tick().then(() => {
			if (id !== openId) return;
			if (id && openedEl) {
				// The glide is asked for here: the page no longer smooth-scrolls by default.
				openedEl.scrollIntoView({
					block: 'start',
					behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
						? 'auto'
						: 'smooth'
				});
				openedEl.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
			} else if (!id && (gridOpener || restoreFocusTo)) {
				const tile = gridOpener?.isConnected
					? gridOpener
					: root?.querySelector<HTMLElement>(`[data-tile-id="${restoreFocusTo}"]`);
				gridOpener = null;
				restoreFocusTo = null;
				tile?.focus({ preventScroll: false });
			}
		});
	});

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
			} else if (hover) {
				hover = null;
			} else if (openId && !isTyping(event) && !document.querySelector('[role="dialog"]')) {
				event.preventDefault();
				closeCard();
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
	onclickcapture={swallowDropClick}
>
	{#if openProject}
		<div class="opened" bind:this={openedEl}>
			{#key openProject.id}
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
			{/key}
			<DesktopDock
				items={dockItems}
				openId={openProject.id}
				{sprung}
				over={drag.over}
				lifted={drag.lifted}
				onOpen={openCard}
				onDesktop={closeCard}
				onToggleSpring={toggleSpring}
			/>
		</div>
	{/if}
	<!-- Workspace beside the projects (tasker 159, direction C): the loose list and search
	     results on the left, tiles on the right. Narrower screens get a Workspace / Projects
	     switch (Workspace first); a search shows both, results first.
	     Hidden, not removed, while a card is open: the Workspace list keeps its filter and
	     picked items, and closing the card shows the tiles again without rebuilding them. -->
	<div
		class={['home', { split: Boolean(loose) }]}
		data-show={searching ? 'both' : show}
		hidden={Boolean(openProject)}
	>
		{#if loose}
			{#if !searching}
				<div class="switch" role="group" aria-label="Show">
					<button
						type="button"
						aria-pressed={show === 'workspace'}
						onclick={() => setShow('workspace')}
					>
						Unsorted{#if looseCount !== null}<span class="n">{looseCount}</span>{/if}
					</button>
					<button
						type="button"
						aria-pressed={show === 'projects'}
						onclick={() => setShow('projects')}
					>
						Projects<span class="n">{loadingCount === null ? tiles.length : '…'}</span>
					</button>
				</div>
			{/if}
			<aside class="pane" aria-label="Your Workspace">
				{@render loose(looseApi)}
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
				<div class="flex flex-wrap items-center gap-x-3 gap-y-2">
					{#if loose}
						<h2 class="section-title projects-title">
							Projects <span class="section-count"
								>{loadingCount === null ? tiles.length : '…'}</span
							>
						</h2>
					{/if}
					<div
						class="inline-flex rounded-lg bg-muted p-0.5 text-xs font-medium"
						role="group"
						aria-label="Arrange projects"
					>
						{#each SORTS as { value, label } (value)}
							<button
								type="button"
								class="min-h-9 rounded-md px-3 pressable [@media(pointer:fine)]:min-h-7 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset {sort ===
								value
									? 'bg-card text-foreground shadow-sm'
									: 'text-muted-foreground hover:text-foreground'}"
								aria-pressed={sort === value}
								onclick={() => setSort(value)}
							>
								{label}
							</button>
						{/each}
					</div>
				</div>

				{#if loadingCount !== null}
					<div
						{@attach trackColumns}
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
						<section
							class="grid gap-2"
							aria-label={sort === 'activity' ? group.label : 'Projects'}
						>
							{#if sort === 'activity'}
								<h2 class="section-title">
									{group.label}
									<span class="section-count">{group.projects.length}</span>
								</h2>
							{/if}
							<div class="grid-tiles" {@attach trackColumns}>
								{#each group.projects as project (project.id)}
									{@render tile(project, visibleIds)}
								{/each}
							</div>
						</section>
					{/each}
				{/if}

				{#if completedTiles.length}
					<section class="grid gap-2">
						<button
							type="button"
							class="section-title flex min-h-9 items-center gap-1.5 self-start rounded-md px-1 text-left !text-muted-foreground transition-colors hover:!text-foreground"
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
							<div class="grid-tiles" {@attach trackColumns}>
								{#each completedTiles as project (project.id)}
									{@render tile(project, completedIds)}
								{/each}
							</div>
						{/if}
					</section>
				{/if}
				{#if loadingCount || tiles.length || completedTiles.length}
					<footer class="desk-key">
						<DesktopKey />
					</footer>
				{/if}
			{/if}
		</div>
	</div>
</div>

{#snippet tile(project: ProjectListSummary, matchingIds: ReadonlySet<string>)}
	{@const inside = childrenOf(project.id)}
	{#if !searching && inside.length}
		{@const expanded = expandedFolders.has(project.id)}
		{@const row = familyRow(
			inside,
			(child) => matchingIds.has(child.id),
			columns || 6,
			expanded
		)}
		{@const countLabel = `${inside.length} ${inside.length === 1 ? 'project' : 'projects'}`}
		{@const pulse = looks.get(project.id)?.pulse}
		<ErrorBoundary area="project-folder">
			<section
				{@attach staggerIn()}
				class={[
					'family',
					dropClass(`project:${project.id}`),
					{ lifted: drag.lifted === `project:${project.id}` }
				]}
				style:--family-ink={pulse ? `var(--desk-${pulse})` : 'var(--border-strong)'}
				style:grid-column={row.span ? `span ${row.span}` : '1 / -1'}
				aria-label={`Projects inside ${project.name}`}
				data-drop-kind="project"
				data-drop-id={project.id}
			>
				{@render tileLink(project, 'parent')}
				{#if expanded}
					{#each row.shown as child (child.id)}
						{@render tileLink(child, 'child')}
					{/each}
					<button
						type="button"
						class="tile-link less"
						aria-expanded="true"
						aria-label="Show fewer projects"
						data-family-toggle={project.id}
						onclick={() => toggleFamily(project.id)}
					>
						<span class="less-face">
							<ChevronUp class="size-4" aria-hidden="true" />
						</span>
						<span class="label">Show less</span>
					</button>
				{:else if inside.length === 1 && row.shown.length === 1}
					<!-- One nested project has room for its name. -->
					{@render tileLink(row.shown[0]!, 'child')}
				{:else}
					<div class="nest">
						<div class="nest-face">
							{#each row.shown as child (child.id)}
								{@render tileLink(child, 'mini')}
							{/each}
						</div>
						<button
							type="button"
							class="nest-count"
							aria-expanded="false"
							aria-label={`Show all ${countLabel}`}
							data-family-toggle={project.id}
							onclick={() => toggleFamily(project.id)}
						>
							{countLabel}
							<ChevronDown class="size-3 shrink-0" aria-hidden="true" />
						</button>
					</div>
				{/if}
			</section>
		</ErrorBoundary>
	{:else}
		{@render tileLink(project, 'single')}
	{/if}
{/snippet}

{#snippet tileLink(project: ProjectListSummary, placement: 'single' | 'parent' | 'child' | 'mini')}
	{@const inside = childrenOf(project.id)}
	{@const parent = searching ? parentOf(project) : null}
	<a
		{@attach placement === 'single'
			? staggerIn()
			: placement === 'child' && project.parent_project_id
				? revealIn(project.parent_project_id)
				: undefined}
		href={resolve('/projects/[id]', { id: project.id })}
		class={[
			'tile-link',
			placement,
			placement !== 'parent' && dropClass(`project:${project.id}`),
			{ lifted: placement !== 'parent' && drag.lifted === `project:${project.id}` }
		]}
		draggable="false"
		data-tile-id={project.id}
		data-drag-kind="project"
		data-drag-id={project.id}
		data-drop-kind={placement !== 'parent' ? 'project' : undefined}
		data-drop-id={placement !== 'parent' ? project.id : undefined}
		aria-label={tileLabel(project)}
		onclick={(event) => tileClick(event, project)}
		oncontextmenu={(event) => tileMenu(event, project)}
		onpointerenter={(event) => tileEnter(event, project.id)}
		onpointerleave={tileLeave}
	>
		<!-- Nested projects are drawn a size down from their parent, so the two never read as equals. -->
		<DesktopTile
			{project}
			size={placement === 'mini' ? 'xs' : placement === 'child' ? 'md' : 'lg'}
			bar={placement === 'child'}
		/>
		{#if placement !== 'mini'}
			<span class="label">{project.name}</span>
		{/if}
		{#if placement === 'single' && (inside.length || parent)}
			<span class="meta">
				{#if inside.length}<span>{inside.length} nested</span>{/if}
				{#if parent && !inside.length}<span>in {shortName(parent.name, 24)}</span>{/if}
			</span>
		{/if}
	</a>
{/snippet}

{#if hoverProject && hover && !openProject}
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
	.switch {
		display: none;
		justify-self: start;
		border-radius: 8px;
		background: hsl(var(--muted));
		padding: 2px;
	}
	.switch button {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 40px;
		padding: 0 14px;
		border-radius: 6px;
		font-size: 13px;
		font-weight: 600;
		color: hsl(var(--muted-foreground));
	}
	.switch button[aria-pressed='true'] {
		background: hsl(var(--card));
		color: hsl(var(--foreground));
		box-shadow: var(--shadow-ink);
	}
	.switch button:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 1px;
	}
	.switch .n {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 11px;
		font-weight: 400;
		font-variant-numeric: tabular-nums;
		color: hsl(var(--muted-foreground));
	}
	@media (max-width: 1023px) {
		.home.split {
			gap: 16px;
		}
		.home.split .switch {
			display: inline-flex;
		}
		.home.split[data-show='workspace'] .tiles-col,
		.home.split[data-show='projects'] .pane {
			display: none;
		}
		/* The switch above already names this side and counts it. */
		.home.split:not([data-show='both']) .projects-title {
			display: none;
		}
	}
	@media (min-width: 1024px) {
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
	}
	.section-title {
		font-size: 14px;
		font-weight: 500;
		line-height: 20px;
		color: hsl(var(--foreground));
	}
	.section-count {
		margin-left: 4px;
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 12px;
		font-weight: 400;
		font-variant-numeric: tabular-nums;
		color: hsl(var(--muted-foreground));
	}
	/* Every tile, nested or not, sits on this one grid. `dense` lets a later tile fill the
	   gap a wide parent box leaves at the end of a row. */
	.grid-tiles {
		--cell-min: 100px;
		--cell-gap: 8px;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(var(--cell-min), 1fr));
		grid-auto-flow: row dense;
		gap: var(--cell-gap);
	}
	/* Phones: three across, so a name gets about fifteen characters a line and three lines
	   before it's cut, instead of a few letters. */
	@media (max-width: 639px) {
		.grid-tiles {
			--cell-min: 96px;
		}
		.tile-link .label {
			-webkit-line-clamp: 3;
			line-clamp: 3;
		}
	}
	/* A parent and its nested projects: a tinted box over a run of grid cells (subgrid), so
	   the tiles inside line up with the ones outside. Two cells wide until opened; the
	   width is set inline from familyRow. */
	.family {
		--family-fill: color-mix(in srgb, hsl(var(--family-ink)) 7%, hsl(var(--card)));
		--family-edge: color-mix(in srgb, hsl(var(--family-ink)) 30%, hsl(var(--border)));
		display: grid;
		grid-template-columns: subgrid;
		row-gap: 4px;
		min-width: 0;
		/* The border sits just outside the cells, so tiles inside and outside stay level. */
		margin: -1px;
		border: 1px solid var(--family-edge);
		border-radius: 16px;
		background: var(--family-fill);
		transition: opacity 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.tile-link {
		display: flex;
		min-width: 0;
		flex-direction: column;
		align-items: center;
		gap: 8px;
		padding: 12px 4px 8px;
		border-radius: 12px;
		border: 1px solid transparent;
		color: hsl(var(--foreground));
		-webkit-user-select: none;
		user-select: none;
		-webkit-touch-callout: none;
		touch-action: pan-y;
		transition:
			background-color 140ms cubic-bezier(0.22, 1, 0.36, 1),
			opacity 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.tile-link:hover {
		background: hsl(var(--foreground) / 0.05);
	}
	.tile-link:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 1px;
	}
	.family .tile-link {
		border-radius: 14px;
	}
	/* The parent leads its box: a bolder name, and a hairline before what it holds. */
	.tile-link.parent {
		position: relative;
	}
	.tile-link.parent::after {
		content: '';
		position: absolute;
		top: 14px;
		bottom: 14px;
		right: calc(var(--cell-gap) / -2 - 1px);
		width: 1px;
		background: var(--family-edge);
	}
	.parent .label {
		font-weight: 600;
	}
	/* A nested project with its name: a size smaller than its parent, centered on the same
	   line so the names still sit level. */
	.tile-link.child,
	.tile-link.less {
		gap: 15px;
		padding-top: 19px;
	}
	.child .label {
		color: hsl(var(--muted-foreground));
	}
	.tile-link.child:hover .label {
		color: hsl(var(--foreground));
	}
	/* The nested section of a closed box: up to four small tiles, and a count that opens it. */
	.nest {
		display: flex;
		min-width: 0;
		flex-direction: column;
		align-items: center;
		gap: 8px;
		padding: 12px 4px 8px;
	}
	.nest-face {
		display: grid;
		grid-template-columns: repeat(2, 28px);
		place-content: center;
		gap: 6px;
		width: 62px;
		height: 62px;
	}
	.tile-link.mini {
		gap: 0;
		padding: 0;
		border-radius: 8px;
	}
	.tile-link.mini:hover {
		background: none;
	}
	.tile-link.mini:hover :global(.tile) {
		transform: scale(1.1);
	}
	.nest-count {
		display: inline-flex;
		align-items: flex-start;
		gap: 2px;
		min-height: 32px;
		padding: 0 4px;
		border-radius: 6px;
		font-size: 12px;
		line-height: 16px;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		color: hsl(var(--muted-foreground));
		transition: color 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.nest-count :global(svg) {
		margin-top: 2px;
	}
	.nest-count:hover,
	.tile-link.less:hover {
		color: hsl(var(--foreground));
	}
	.nest-count:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 1px;
	}
	.tile-link.less {
		color: hsl(var(--muted-foreground));
	}
	.less-face {
		display: grid;
		place-items: center;
		width: 48px;
		height: 48px;
		border: 1px dashed var(--family-edge);
		border-radius: 11px;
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
	.tile-link.drop-ok :global(.tile) {
		outline: 2px solid hsl(var(--accent));
		outline-offset: 3px;
		transform: scale(1.07);
	}
	.drop-ok {
		background: hsl(var(--accent) / 0.08);
	}
	.family.drop-ok {
		outline: 2px solid hsl(var(--accent));
		outline-offset: 2px;
	}
	.drop-no {
		opacity: 0.45;
	}
	.lifted {
		opacity: 0.35;
	}
	.opened {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 96px;
		align-items: start;
		gap: 14px;
		scroll-margin-top: 0.75rem;
	}
	@media (max-width: 767px) {
		.opened {
			grid-template-columns: minmax(0, 1fr);
			padding-bottom: 120px;
		}
	}
	.ghost {
		position: fixed;
		left: 0;
		top: 0;
		z-index: 80;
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
		border-radius: 7px;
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
		transition: opacity 120ms ease;
	}
	:global(body.desktop-dragging [data-toast-region] *) {
		pointer-events: none !important;
	}
	@media (prefers-reduced-motion: reduce) {
		.tile-link,
		.family,
		.nest-count {
			transition: none;
		}
		.tile-link.mini:hover :global(.tile) {
			transform: none;
		}
		.drop-ok :global(.tile) {
			transform: none;
		}
	}
</style>
