<!-- apps/web/src/lib/components/workspace/AppHome.svelte -->
<!-- The app's home screen, shown at the bare address to a signed-in person (src/routes/+page.ts
     picks it; signed-out visitors get landing/PublicHome.svelte). Today sits at the top of the
     sidebar, then loose items and recent chats; the project tiles fill the page. -->
<script lang="ts">
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import { onDestroy, onMount, untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import {
		afterNavigate,
		goto,
		refreshAll,
		preloadData,
		pushState,
		replaceState
	} from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import type { PageData } from '../../../routes/$types';
	import { APP_HOME_PATH, appHomeHref } from '$lib/config/app-home';
	import { toastService, TOAST_DURATION } from '$lib/stores/toast.store';
	import type { DataMutationSummary } from '$lib/components/agent/agent-chat.types';
	import Button from '$lib/components/ui/Button.svelte';
	import IconButton from '$lib/components/ui/IconButton.svelte';
	import LoadingSkeleton from '$lib/components/ui/LoadingSkeleton.svelte';
	import type {
		ViewMode,
		GraphNode,
		OntologyGraphInstance,
		GraphStats
	} from '$lib/components/ontology/graph/lib/graph.types';
	import {
		DEFAULT_GRAPH_SCOPE_FILTERS,
		buildGraphRequestKey,
		type GraphScopeFilters
	} from '$lib/components/ontology/graph/lib/graph.filters';
	import { ontologyGraphStore } from '$lib/stores/ontology-graph.store';
	import {
		Calendar,
		LoaderCircle,
		Plus,
		SlidersHorizontal,
		ChevronDown,
		Search,
		Folder,
		X,
		ArrowLeft
	} from '$lib/icons/lucide';
	import FilterGroup from '$lib/components/ui/FilterGroup.svelte';
	import { setNavigationData } from '$lib/stores/project-navigation.store';
	import PullToRefresh from '$lib/components/pwa/PullToRefresh.svelte';
	import WorkspaceInvites from '$lib/components/dashboard/WorkspaceInvites.svelte';
	import TodayWindows from '$lib/components/dashboard/TodayWindows.svelte';
	import RecentActivityPanels from '$lib/components/dashboard/RecentActivityPanels.svelte';
	import ScheduledJobsList from '$lib/components/agent/ScheduledJobsList.svelte';
	import ProjectTrashSection from '$lib/components/project/ProjectTrashSection.svelte';
	import { prefetchDashboardCalendar } from '$lib/services/dashboard-calendar-cache';
	import type { UserDashboardAnalytics } from '$lib/types/dashboard-analytics';
	import ProjectDesktop, {
		type ContentMoved,
		type LooseApi,
		type ProjectPatch,
		type RailApi
	} from '$lib/components/projects/desktop/ProjectDesktop.svelte';
	import type { DesktopItem } from '$lib/components/projects/desktop/desktop-rules';
	import { undoContentMove } from '$lib/components/projects/desktop/desktop-moves';
	import WorkspaceShelf from '$lib/components/workspace/WorkspaceShelf.svelte';
	import WorkspaceSidebar from '$lib/components/workspace/WorkspaceSidebar.svelte';
	import WorkspaceSidebarRail from '$lib/components/workspace/WorkspaceSidebarRail.svelte';
	import { createSidebarSections } from '$lib/components/workspace/workspace-sidebar.svelte';
	import { createSharedWithMe } from '$lib/components/workspace/shared-with-me.svelte';
	import SharedWithMeList from '$lib/components/workspace/SharedWithMeList.svelte';
	import WorkspaceToday from '$lib/components/workspace/WorkspaceToday.svelte';
	import WorkspaceFirstRun from '$lib/components/workspace/WorkspaceFirstRun.svelte';
	import { createWorkspaceToday } from '$lib/components/workspace/workspace-today.svelte';
	import { ensureTodaysBrief } from '$lib/services/ensure-today-brief';
	import { getSupabaseContext } from '$lib/supabase/context';
	import { trackLoopEvent } from '$lib/services/loop-telemetry';
	import { formatInTimeZone } from 'date-fns-tz';
	import type { ChatContextType } from '@buildos/shared-types';
	import type { TodayWaitingItem } from '$lib/types/today';
	import type { DailyBrief } from '$lib/types/daily-brief';
	import GraduateDialog from '$lib/components/workspace/GraduateDialog.svelte';
	import FindResults from '$lib/components/workspace/FindResults.svelte';
	import { createFindSearch } from '$lib/components/workspace/find-search.svelte';
	import { registerFindHost } from '$lib/components/workspace/find-bridge';
	import { PANE_LIMITS, type OpenKind } from '$lib/components/workspace/find-model';
	import { seedChatProjectTiles } from '$lib/components/chat/project-selector-browser';
	import { openContextChat } from '$lib/components/agent/open-context-chat';
	import { warmAgentChatModal } from '$lib/components/agent/load-agent-chat-modal';
	import type { ReaderItem } from '$lib/components/projects/desktop/reader-model';
	import { stashCardArrival } from '$lib/components/projects/desktop/card-arrival';
	import {
		AUTO_FILE_CONFIDENCE,
		type AutoFiled,
		type LooseItem,
		type WorkspaceHome,
		type WorkspaceSuggestion
	} from '$lib/components/workspace/workspace-model';
	import {
		normalizeProjectState,
		isPrimaryTier,
		emptyProjectStateCounts
	} from '$lib/config/project-states';
	import {
		PROJECT_LIST_SCOPE_OPTIONS,
		getProjectListScopeLabel,
		matchesProjectListScope,
		normalizeProjectListScope,
		type ProjectListScope,
		type ProjectListSummary,
		mergeProjectSummaries
	} from '$lib/components/projects/project-list';

	let { data }: { data: Extract<PageData, { app: true }> } = $props();

	// The page's own chat window: a new project, a drafted follow-up from Today's "Waiting on"
	// list, or what the person said happened in the evening close-out.
	let showChatModal = $state(false);
	let AgentChatModal = $state<any>(null);
	let chatSeed = $state<{
		contextType: ChatContextType;
		entityId?: string;
		draft?: string;
		/** Send the draft as soon as chat opens (the person already pressed Send). */
		autoSend?: boolean;
	}>({
		contextType: 'project_create'
	});
	let isPullRefreshing = $state(false);
	let todayModalOpen = $state(false);
	let firstRunChatOpen = $state(false);
	let isOpeningCalendar = $state(false);
	// Phones get a search hint short enough to read whole beside the Filters button.
	const narrowScreen = new MediaQuery('max-width: 639px');
	/** Wide screens get the sidebar (Today, Unsorted, Recent chats) beside the projects. */
	const wideScreen = new MediaQuery('min-width: 1024px', false);
	const sidebarSections = createSidebarSections();
	onMount(() => sidebarSections.restore());
	// Documents other people shared with this person (one at a time, not whole projects).
	const sharedWithMe = createSharedWithMe();
	onMount(() => void sharedWithMe.load());

	// ---------- Today (the top of the sidebar; its own side on phones) ----------
	// The day arrives streamed with the page and is re-read in place after that.
	const today = createWorkspaceToday({ looseProjectId: () => data.workspaceId });
	const supabase = getSupabaseContext();
	let todayWindows = $state<{
		viewBrief: (brief: DailyBrief) => Promise<void>;
		preloadBrief: () => void;
		openOverdue: (overdueCount?: number) => Promise<void>;
		openCloseOut: () => Promise<void>;
	} | null>(null);
	const todaySource = $derived(data.today);
	let todayStreamVersion = 0;
	let briefEnsured = false;
	$effect(() => {
		const incoming = todaySource;
		const version = ++todayStreamVersion;
		void Promise.resolve(incoming)
			.catch(() => null)
			.then((result) => {
				if (version !== todayStreamVersion) return;
				today.land(result ?? null);
				// Opening the app starts today's brief when there isn't one yet (one request per
				// tab and day, shared with the brief line itself).
				if (!briefEnsured && !result?.briefChip && data.user) {
					briefEnsured = true;
					void ensureTodaysBrief({
						user: {
							id: data.user.id,
							email: data.user.email,
							is_admin: data.user.is_admin,
							timezone: data.userTimezone
						},
						supabaseClient: supabase
					});
				}
			});
	});
	const todayDateLabel = $derived(
		today.feed
			? formatInTimeZone(new Date(today.feed.dayStart), today.feed.timezone, 'EEE, MMM d')
			: null
	);
	/** Home's heading is the date, in the person's timezone (known before the day lands). */
	const homeHeading = $derived.by(() => {
		const at = today.feed ? new Date(today.feed.dayStart) : new Date();
		const zone =
			today.feed?.timezone ??
			data.userTimezone ??
			Intl.DateTimeFormat().resolvedOptions().timeZone;
		return {
			long: formatInTimeZone(at, zone, 'EEEE, MMMM d'),
			short: formatInTimeZone(at, zone, 'EEE, MMM d')
		};
	});
	/** One line for the folded Today section: what's next, or how the day stands. */
	const todayNextLine = $derived.by(() => {
		if (!today.feed) return null;
		const next = today.timeline.next;
		if (next) return `Next: ${next.time} ${next.title}`;
		const left = today.timeline.ahead.length + today.timeline.tasks.length;
		if (left > 0) return `${left} left today`;
		return 'Nothing else on today';
	});
	const briefUser = $derived({
		id: data.user?.id ?? '',
		email: data.user?.email,
		is_admin: data.user?.is_admin,
		timezone: data.userTimezone
	});
	function openTodayTask(task: { id: string; project_id: string }) {
		openFound({ kind: 'task', id: task.id, project_id: task.project_id });
	}
	function openTodayProject(projectId: string) {
		openFound({ kind: 'project', id: projectId, project_id: projectId });
	}

	async function handleCreateProject() {
		// Lazy load the AgentChatModal
		if (!AgentChatModal) {
			try {
				const module = await import('$lib/components/agent/AgentChatModal.svelte');
				AgentChatModal = module.default;
			} catch (err) {
				console.error('Failed to load AgentChatModal:', err);
				// Fallback to navigation
				goto(resolve('/projects/create'));
				return;
			}
		}
		chatSeed = { contextType: 'project_create' };
		showChatModal = true;
	}

	// "Draft a follow-up" on someone you're waiting on: chat opens in that project (or the
	// Workspace) with the ask already written.
	async function nudgeWaiting(item: TodayWaitingItem) {
		try {
			AgentChatModal ??= (await import('$lib/components/agent/AgentChatModal.svelte'))
				.default;
		} catch {
			toastService.error('Chat couldn’t be opened. Try again.');
			return;
		}
		const draft = `Help me follow up with ${item.who}. I'm waiting on: ${item.what}`;
		chatSeed = item.project_id
			? { contextType: 'project', entityId: item.project_id, draft }
			: { contextType: 'general', draft };
		showChatModal = true;
		trackLoopEvent('loop_chat_opened', 'today', {
			chat_source: 'waiting_nudge',
			source_ref_id: item.id,
			project_id: item.project_id
		});
	}

	// The close-out's "anything else happen?" note: chat takes it and updates the projects.
	async function talkCloseOut(text: string) {
		try {
			AgentChatModal ??= (await import('$lib/components/agent/AgentChatModal.svelte'))
				.default;
		} catch {
			toastService.error('Chat couldn’t be opened. Try again.');
			return;
		}
		chatSeed = {
			contextType: 'general',
			draft: `Closing out my day. Here's what happened:\n${text}`,
			autoSend: true
		};
		showChatModal = true;
		trackLoopEvent('loop_chat_opened', 'today', { chat_source: 'close_out' });
	}

	function handleChatClose(summary?: DataMutationSummary) {
		showChatModal = false;
		if (!summary?.hasChanges) return;
		if (chatSeed.contextType !== 'project_create') {
			void refreshToday();
			return;
		}
		if (summary.affectedProjectIds.length > 0) {
			toastService.success('Project created. It’s on your home screen.', {
				duration: TOAST_DURATION.LONG
			});
			// refreshAll, not invalidateAll: invalidate wipes page.state, which holds the
			// open project card and its reader.
			void refreshAll();
		}
	}

	// Hover/focus/touch intent: start the calendar's route data and items before the click
	// lands, so it paints with data instead of a loading state.
	function warmCalendar() {
		prefetchDashboardCalendar();
		void preloadData('/dashboard/calendar').catch(() => undefined);
	}

	async function openCalendar() {
		if (isOpeningCalendar) return;
		isOpeningCalendar = true;
		try {
			await goto(resolve('/dashboard/calendar'));
		} finally {
			isOpeningCalendar = false;
		}
	}

	// After the overdue, inbox or brief-chat window changed something: the day, the recent
	// chats, the tiles and the Workspace list are each re-read on their own. (This used to be
	// invalidate('dashboard:analytics'), which re-ran the page's whole load and reset
	// page.state, so the project card open under the window snapped shut.)
	async function refreshToday() {
		await Promise.all([
			today.refresh(),
			refreshDashboard(),
			refreshProjects(),
			refreshWorkspace()
		]);
	}

	async function handlePullRefresh() {
		if (isPullRefreshing || showChatModal || todayModalOpen || firstRunChatOpen) return;

		isPullRefreshing = true;
		try {
			await refreshAll();
		} finally {
			isPullRefreshing = false;
		}
	}

	/**
	 * Set navigation data before navigating to project detail.
	 * This enables instant skeleton rendering with accurate counts.
	 */
	function handleProjectClick(project: ProjectListSummary) {
		setNavigationData({
			id: project.id,
			name: project.name,
			description: project.description,
			icon_svg: project.icon_svg,
			icon_concept: project.icon_concept,
			icon_generated_at: project.icon_generated_at,
			icon_generation_source: project.icon_generation_source,
			icon_generation_prompt: project.icon_generation_prompt,
			state_key: project.state_key,
			next_step_short: project.next_step_short,
			next_step_long: project.next_step_long,
			next_step_source: project.next_step_source,
			next_step_updated_at: project.next_step_updated_at,
			task_count: project.task_count,
			document_count: project.document_count,
			goal_count: project.goal_count,
			plan_count: project.plan_count,
			milestone_count: 0, // Not available in summary, default to 0
			risk_count: 0 // Not available in summary, default to 0
		});
	}

	// Check if user is admin - only admins see filters, graph, and mobile nav
	const isAdmin = $derived(data?.user?.is_admin ?? false);

	// projectCount is available immediately for skeleton rendering
	const projectCount = $derived(data?.projectCount ?? 0);

	const graphStore = ontologyGraphStore;
	let GraphControlsComponent = $state<any>(null);
	let OntologyGraphComponent = $state<any>(null);
	let NodeDetailsPanelComponent = $state<any>(null);
	let graphComponentLoading = $state(false);
	let graphComponentError = $state<string | null>(null);

	let activeTab = $state<'overview' | 'graph'>(
		untrack(() =>
			isAdmin && page.url.searchParams.get('view') === 'graph' ? 'graph' : 'overview'
		)
	);
	let graphViewMode = $state<ViewMode>('projects'); // Default to Projects & Entities
	let graphScopeFilters = $state<GraphScopeFilters>({ ...DEFAULT_GRAPH_SCOPE_FILTERS });
	let graphInstance = $state<OntologyGraphInstance | null>(null);
	let selectedGraphNode = $state<GraphNode | null>(null);
	const graphScopeKey = $derived(data?.actorId ? `actor:${data.actorId}` : 'actor:unknown');
	const graphRequestKey = $derived(
		`${graphScopeKey}|${buildGraphRequestKey(graphViewMode, graphScopeFilters)}`
	);
	const graphComponentsReady = $derived(
		Boolean(GraphControlsComponent && OntologyGraphComponent && NodeDetailsPanelComponent)
	);
	const emptyGraphStats: GraphStats = {
		totalProjects: 0,
		activeProjects: 0,
		totalEdges: 0,
		totalTasks: 0,
		totalDocuments: 0,
		totalPlans: 0,
		totalGoals: 0,
		totalMilestones: 0,
		totalRisks: 0
	};

	function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
		return !!value && typeof (value as PromiseLike<T>).then === 'function';
	}

	function getErrorMessage(error: unknown, fallback: string): string {
		if (error instanceof Error && error.message) return error.message;
		if (typeof error === 'string' && error.length > 0) return error;
		return fallback;
	}

	const initialProjects = untrack(() => data.projects);
	let projectsStreamVersion = 0;
	let projectsLoading = $state(
		isPromiseLike<ProjectListSummary[]>(initialProjects) ? true : false
	);
	let projectsError = $state<string | null>(null);
	// Replaced whole (a load, or a `.map` patch), never edited in place: no deep tracking.
	let projectSummaries = $state.raw<ProjectListSummary[]>(
		Array.isArray(initialProjects) ? (initialProjects as ProjectListSummary[]) : []
	);

	// The three loads below are read through these, not straight off `data`. SvelteKit hands
	// the page a new `data` object whenever ANY load re-runs, the root layout's included
	// (declining an invite does that). An effect that read `data.projects` itself would run
	// again on the same, already-answered promise and put the first load's list back over
	// every change made since (a nest, a filed note, a shelf removal). A derived only
	// reports a change when the promise itself is a new one.
	const projectsSource = $derived(data.projects);
	const workspaceSource = $derived(data.workspace);
	const dashboardSource = $derived(data.dashboard);

	$effect(() => {
		const incoming = projectsSource;
		const currentVersion = ++projectsStreamVersion;
		projectsError = null;

		if (isPromiseLike<ProjectListSummary[]>(incoming)) {
			// A refresh (pull, or a Today modal that changed things) keeps the tiles on
			// screen and swaps them when the new list lands; skeletons are for first load.
			projectsLoading = untrack(() => projectSummaries.length === 0);

			incoming
				.then((result) => {
					if (currentVersion !== projectsStreamVersion) return;
					landProjects(Array.isArray(result) ? result : []);
					projectsLoading = false;
				})
				.catch((err) => {
					if (currentVersion !== projectsStreamVersion) return;
					projectsError = getErrorMessage(err, 'Failed to load ontology projects');
					projectSummaries = [];
					projectsLoading = false;
				});
			return;
		}

		const landed = Array.isArray(incoming) ? (incoming as ProjectListSummary[]) : [];
		untrack(() => landProjects(landed));
		projectsLoading = false;
	});

	// The server's list, merged by id so only the tiles that changed get a new object and
	// the rest are left alone. A project that left the list may have been deleted (by a
	// chat, say), so the trash below is read again; otherwise it is read once per visit.
	let trash = $state<{ reload: () => void } | null>(null);
	function landProjects(next: ProjectListSummary[]) {
		const before = projectSummaries;
		projectSummaries = mergeProjectSummaries(before, next);
		// The chat's start screen draws these same tiles: hand them over so it opens drawn.
		seedChatProjectTiles(next);
		const kept = new Set(next.map((project) => project.id));
		if (before.some((project) => !kept.has(project.id))) trash?.reload();
	}

	const projects = $derived(projectSummaries);
	// The Workspace rides in the summaries (kind = 'workspace') so the desktop's drop rules
	// know it; it is never a tile, a count or a filter result.
	const realProjects = $derived(projects.filter((project) => project.kind !== 'workspace'));
	const workspaceId = $derived<string | null>(
		projects.find((project) => project.kind === 'workspace')?.id ?? data.workspaceId ?? null
	);
	const projectsById = $derived(new Map(realProjects.map((project) => [project.id, project])));

	// ---------- Workspace search (tasker 159) ----------
	// The search box finds across the Workspace and every project, note text included; the
	// results take the Workspace pane's place while there's a query. Tiles still filter by name.

	const find = createFindSearch();
	onDestroy(() => find.destroy());

	let searchInput = $state<HTMLInputElement | null>(null);
	let desktop = $state<{
		openAt: (projectId: string, item?: ReaderItem | null) => boolean;
	} | null>(null);

	function setSearch(value: string) {
		searchQuery = value;
		find.set(value);
	}

	/** Open a result (or a link target) in its card and reader. */
	function openFound(item: { kind: OpenKind; id: string; project_id: string }): boolean {
		const reader: ReaderItem | null =
			item.kind === 'project' ? null : { kind: item.kind, id: item.id };
		if (desktop?.openAt(item.project_id, reader)) return true;
		// Only before the desktop has mounted. A project's page is its card here now
		// (/projects/<id> forwards to this page), so there is nowhere else to send it.
		toastService.add({ type: 'info', message: 'Still loading. Try that again in a moment.' });
		return false;
	}

	async function saveSearchAsNote(text: string) {
		try {
			const result = await workspaceRequest<{ item: LooseItem }>('/api/workspace/capture', {
				kind: 'note',
				text,
				source: 'search'
			});
			addLoose([result.item]);
			setSearch('');
			toastService.success('Saved to your Workspace.');
		} catch (err) {
			toastService.error(err instanceof Error ? err.message : 'Could not save that note.');
		}
	}

	onMount(() =>
		registerFindHost({
			open: (item) => openFound(item),
			focus: () => {
				if (!searchInput || page.state.desktopCard) return false;
				searchInput.focus();
				searchInput.select();
				return true;
			}
		})
	);

	// `?open=kind:id`: open the item once the tiles are in. The landing entry loses the
	// parameter first, so Back from the card returns to plain home.
	// Only a navigation honors it. A refresh after an edit (invalidate) reruns the load with
	// the landing address, `?open` and all, and used to reopen that item over whatever you
	// had moved on to.
	let openArmed = $state(false);
	afterNavigate(() => {
		openArmed = true;
	});
	$effect(() => {
		const pending = data.openTarget;
		if (!openArmed || !pending || projectsLoading || !desktop) return;
		openArmed = false;
		void Promise.resolve(pending).then((target) => {
			const url = new URL(page.url);
			url.searchParams.delete('open');
			// The link's one-time extras (a tab, an editor, Share, the invite welcome) go to the
			// project it opens, not into the address every later card is built from.
			if (target) stashCardArrival(target.project_id, url);
			if (!page.state.desktopCard)
				replaceState(`${url.pathname}${url.search}${url.hash}`, page.state);
			if (!target) {
				toastService.add({
					type: 'info',
					message: 'That item isn’t available. It may have moved or been deleted.'
				});
				return;
			}
			openFound(target);
		});
	});

	// ---------- Workspace (loose items, suggestions) ----------

	let workspaceHome = $state.raw<WorkspaceHome | null>(null);
	let workspaceLoading = $state(true);
	let workspaceStreamVersion = 0;
	$effect(() => {
		const incoming = workspaceSource;
		const currentVersion = ++workspaceStreamVersion;
		void Promise.resolve(incoming)
			.then((result) => {
				if (currentVersion !== workspaceStreamVersion) return;
				if (result) workspaceHome = result;
				workspaceLoading = false;
				if (result) void autoFileConfident(result);
			})
			.catch(() => {
				if (currentVersion === workspaceStreamVersion) workspaceLoading = false;
			});
	});

	let freshIds = $state<Set<string>>(new Set());
	let busyIds = $state<Set<string>>(new Set());
	let refreshingSuggestions = $state(false);
	let graduate = $state<{
		open: boolean;
		suggestion: WorkspaceSuggestion | null;
		items: LooseItem[];
		busy: boolean;
		error: string;
	}>({ open: false, suggestion: null, items: [], busy: false, error: '' });

	function markBusy(id: string, on: boolean) {
		const next = new Set(busyIds);
		if (on) next.add(id);
		else next.delete(id);
		busyIds = next;
	}

	async function workspaceRequest<T = unknown>(url: string, body?: unknown): Promise<T> {
		const response = await fetch(url, {
			method: body === undefined ? 'GET' : 'POST',
			headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
			body: body === undefined ? undefined : JSON.stringify(body)
		});
		const payload = await response.json().catch(() => null);
		if (!response.ok) {
			const message =
				(typeof payload?.error === 'string' && payload.error) ||
				payload?.message ||
				'Something went wrong. Please try again.';
			throw new Error(message);
		}
		return (payload?.data ?? payload) as T;
	}

	// After a change to a project the tiles are re-read on their own and merged by id: one
	// request, and only the tiles that changed get a new object. (This used to be
	// invalidate('ontology:projects'), which re-ran the page's whole load, the Workspace and
	// the Today analytics included, and reset page.state, closing whatever card was open. So
	// a refresh had to wait for the card to close. It no longer does.)
	let projectsRefresh = 0;
	async function refreshProjects() {
		const request = ++projectsRefresh;
		const stream = projectsStreamVersion;
		try {
			const { projects: next } = await workspaceRequest<{ projects: ProjectListSummary[] }>(
				'/api/projects/summaries'
			);
			// A newer refresh, or a full page load, has the say.
			if (request !== projectsRefresh || stream !== projectsStreamVersion) return;
			landProjects(next ?? []);
		} catch (err) {
			console.error('[Projects] refresh failed', err);
		}
	}

	async function refreshWorkspace() {
		try {
			workspaceHome = await workspaceRequest<WorkspaceHome>('/api/workspace');
		} catch (err) {
			console.error('[Workspace] refresh failed', err);
		}
	}

	function removeLoose(ids: Iterable<string>) {
		if (!workspaceHome) return;
		const gone = new Set(ids);
		workspaceHome = {
			...workspaceHome,
			items: workspaceHome.items.filter((item) => !gone.has(item.id))
		};
	}

	function addLoose(items: LooseItem[]) {
		if (!items.length) return;
		if (!workspaceHome) {
			void refreshWorkspace();
			return;
		}
		const ids = new Set(items.map((item) => item.id));
		workspaceHome = {
			...workspaceHome,
			items: [...items, ...workspaceHome.items.filter((item) => !ids.has(item.id))]
		};
		freshIds = new Set([...freshIds, ...ids]);
		setTimeout(() => {
			const next = new Set(freshIds);
			for (const id of ids) next.delete(id);
			freshIds = next;
		}, 6000);
	}

	function looseTitle(item: DesktopItem): string | null {
		if (item.kind === 'project') return null;
		return workspaceHome?.items.find((loose) => loose.id === item.id)?.title ?? null;
	}

	function handleContentMoved(event: ContentMoved) {
		if (event.from === workspaceId && !event.undone) removeLoose([event.item.id]);
		if (event.from === workspaceId || event.to === workspaceId) void refreshWorkspace();
	}

	async function fileSuggestion(suggestion: WorkspaceSuggestion) {
		const target = suggestion.target_project_id
			? projectsById.get(suggestion.target_project_id)
			: null;
		markBusy(suggestion.id, true);
		try {
			const receipt = await workspaceRequest<{ batch_id: string; moved: number }>(
				`/api/workspace/suggestions/${suggestion.id}`,
				{ action: 'accept' }
			);
			removeLoose(suggestion.items.map((ref) => ref.id));
			void refreshProjects();
			const label = receipt.moved === 1 ? '1 item' : `${receipt.moved} items`;
			const toastId: string = toastService.add({
				type: 'success',
				message: `Moved ${label} to ${target?.name ?? 'the project'}.`,
				duration: TOAST_DURATION.LONG,
				action: {
					label: 'Undo',
					onClick: () => {
						toastService.remove(toastId);
						void undoFiling(receipt.batch_id);
					}
				}
			});
			void refreshWorkspace();
		} catch (err) {
			toastService.error(err instanceof Error ? err.message : 'Could not move those items.');
		} finally {
			markBusy(suggestion.id, false);
		}
	}

	// The agent's confident filings run when the Workspace opens, each with Undo (tasker 152).
	let autoFiling = false;
	async function autoFileConfident(home: WorkspaceHome) {
		const loose = new Set(home.items.map((item) => item.id));
		const due = home.suggestions.some(
			(suggestion) =>
				suggestion.kind === 'file' &&
				(suggestion.confidence ?? 0) >= AUTO_FILE_CONFIDENCE &&
				suggestion.items.every((ref) => ref.entity === 'document' && loose.has(ref.id))
		);
		if (!due || autoFiling) return;
		autoFiling = true;
		try {
			const { filed } = await workspaceRequest<{ filed: AutoFiled[] }>(
				'/api/workspace/suggestions/auto-file',
				{}
			);
			if (!filed.length) return;
			removeLoose(filed.flatMap((entry) => entry.item_ids));
			void refreshProjects();
			for (const entry of filed) {
				const name = projectsById.get(entry.project_id)?.name ?? 'a project';
				const what =
					entry.titles.length === 1
						? `“${entry.titles[0]}”`
						: `${entry.titles.length} notes`;
				const toastId: string = toastService.add({
					type: 'success',
					message: `Filed ${what} into ${name}.`,
					duration: TOAST_DURATION.STANDARD,
					action: {
						label: 'Undo',
						onClick: () => {
							toastService.remove(toastId);
							void undoFiling(entry.batch_id);
							// Don't let the agent file it there again.
							void workspaceRequest(
								`/api/workspace/suggestions/${entry.suggestion_id}`,
								{
									action: 'forget'
								}
							).catch(() => {});
						}
					}
				});
			}
			void refreshWorkspace();
		} catch (err) {
			// Nothing moved that the person can't see; the chips stay.
			console.warn('[Workspace] auto-file failed', err);
		} finally {
			autoFiling = false;
		}
	}

	async function undoFiling(batchId: string) {
		try {
			const result = await undoContentMove(batchId);
			toastService.add({
				type: result === 'undone' ? 'success' : 'info',
				message:
					result === 'undone'
						? 'Moved back to your Workspace.'
						: 'Nothing to undo: it changed since the move.'
			});
		} catch (err) {
			toastService.error(err instanceof Error ? err.message : 'Could not undo that.');
		} finally {
			void refreshProjects();
			void refreshWorkspace();
		}
	}

	async function dismissSuggestion(suggestion: WorkspaceSuggestion) {
		if (workspaceHome) {
			workspaceHome = {
				...workspaceHome,
				suggestions: workspaceHome.suggestions.filter((item) => item.id !== suggestion.id)
			};
		}
		try {
			await workspaceRequest(`/api/workspace/suggestions/${suggestion.id}`, {
				action: 'dismiss'
			});
		} catch (err) {
			toastService.error(err instanceof Error ? err.message : 'Could not save that.');
			void refreshWorkspace();
		}
	}

	function openGraduate(input: { suggestion: WorkspaceSuggestion | null; items: LooseItem[] }) {
		graduate = {
			open: true,
			suggestion: input.suggestion,
			items: input.items,
			busy: false,
			error: ''
		};
	}

	async function confirmGraduate(input: { name: string; items: LooseItem[] }) {
		graduate = { ...graduate, busy: true, error: '' };
		try {
			const receipt = await workspaceRequest<{
				project_id: string;
				project_name: string;
				batch_id: string;
				moved: number;
			}>('/api/workspace/graduate', {
				name: input.name,
				items: input.items.map((item) => ({ entity: item.entity, id: item.id })),
				suggestion_id: graduate.suggestion?.id ?? null
			});
			graduate = { ...graduate, open: false, busy: false };
			removeLoose(input.items.map((item) => item.id));
			const moved = receipt.moved === 1 ? '1 item' : `${receipt.moved} items`;
			const toastId: string = toastService.add({
				type: 'success',
				message: `Started “${receipt.project_name}” with ${moved}.`,
				duration: TOAST_DURATION.EXTENDED,
				action: {
					label: 'Undo',
					onClick: () => {
						toastService.remove(toastId);
						void undoGraduate(receipt.project_id, receipt.batch_id);
					}
				}
			});
			await refreshProjects();
			void refreshWorkspace();
			// Open the new project's card on the desktop.
			pushState('', {
				...page.state,
				desktopCard: receipt.project_id,
				desktopDepth: (page.state.desktopDepth ?? 0) + 1,
				desktopPeek: undefined,
				desktopPeekPushed: undefined
			});
		} catch (err) {
			graduate = {
				...graduate,
				busy: false,
				error: err instanceof Error ? err.message : 'Could not start that project.'
			};
		}
	}

	async function undoGraduate(projectId: string, batchId: string) {
		try {
			const result = await workspaceRequest<{ status: string }>(
				'/api/workspace/graduate/undo',
				{ project_id: projectId, batch_id: batchId }
			);
			toastService.add({
				type: result.status === 'nothing' ? 'info' : 'success',
				message:
					result.status === 'undone'
						? 'Undone: the items are back in your Workspace.'
						: result.status === 'items_back_project_kept'
							? 'The items are back in your Workspace. The project stays, since something else was added to it.'
							: 'Nothing to undo: those items changed since.'
			});
			if (page.state.desktopCard === projectId) history.back();
		} catch (err) {
			toastService.error(err instanceof Error ? err.message : 'Could not undo that.');
		} finally {
			void refreshProjects();
			void refreshWorkspace();
		}
	}

	async function setTaskState(id: string, state: string) {
		const response = await fetch(`/api/onto/tasks/${id}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ state_key: state })
		});
		if (!response.ok) throw new Error('Could not update that task.');
	}

	async function completeLooseTask(item: LooseItem) {
		markBusy(item.id, true);
		try {
			await setTaskState(item.id, 'done');
			removeLoose([item.id]);
			const toastId: string = toastService.add({
				type: 'success',
				message: `Done: “${item.title}”.`,
				duration: TOAST_DURATION.LONG,
				action: {
					label: 'Undo',
					onClick: () => {
						toastService.remove(toastId);
						void setTaskState(item.id, item.state_key ?? 'todo')
							.catch(() => toastService.error('Could not undo that.'))
							.finally(() => void refreshWorkspace());
					}
				}
			});
		} catch (err) {
			toastService.error(err instanceof Error ? err.message : 'Could not mark that done.');
		} finally {
			markBusy(item.id, false);
		}
	}

	let refreshTimers: ReturnType<typeof setTimeout>[] = [];
	async function askForSuggestions() {
		if (refreshingSuggestions) return;
		refreshingSuggestions = true;
		try {
			await workspaceRequest('/api/workspace/suggestions/refresh', {});
			toastService.add({
				type: 'info',
				message:
					'Looking over your unsorted items. Suggestions show up here in a minute or two.'
			});
			refreshTimers.forEach(clearTimeout);
			refreshTimers = [45_000, 100_000].map((delay, index, all) =>
				setTimeout(() => {
					void refreshWorkspace();
					if (index === all.length - 1) refreshingSuggestions = false;
				}, delay)
			);
		} catch (err) {
			refreshingSuggestions = false;
			toastService.error(err instanceof Error ? err.message : 'Could not ask right now.');
		}
	}
	onDestroy(() => refreshTimers.forEach(clearTimeout));

	// Streamed analytics for the Today row and the activity panels. Null until the first
	// payload lands; later refreshes keep the last payload until the new one arrives.
	let dashboard = $state.raw<UserDashboardAnalytics | null>(null);
	let dashboardStreamVersion = 0;
	$effect(() => {
		const incoming = dashboardSource;
		const currentVersion = ++dashboardStreamVersion;
		void Promise.resolve(incoming)
			.then((result) => {
				if (currentVersion === dashboardStreamVersion) dashboard = result ?? null;
			})
			.catch(() => undefined);
	});
	let dashboardRefresh = 0;
	async function refreshDashboard() {
		const request = ++dashboardRefresh;
		const stream = dashboardStreamVersion;
		try {
			const { dashboard: next } = await workspaceRequest<{
				dashboard: UserDashboardAnalytics;
			}>('/api/projects/dashboard');
			// A newer refresh, or a full page load, has the say.
			if (request !== dashboardRefresh || stream !== dashboardStreamVersion) return;
			if (!next) return;
			// The first load's payload, should it still be on its way, is older than this one.
			dashboardStreamVersion += 1;
			dashboard = next;
		} catch (err) {
			console.error('[Projects] Today refresh failed', err);
		}
	}
	// Admin-only ontology facets stay available inside the secondary filter panel.
	const availableContexts = $derived(
		Array.from(
			new Set(
				realProjects
					.map((project) => project.facet_context)
					.filter((context): context is string => Boolean(context))
			)
		).sort()
	);
	const availableScales = $derived(
		Array.from(
			new Set(
				realProjects
					.map((project) => project.facet_scale)
					.filter((scale): scale is string => Boolean(scale))
			)
		).sort()
	);
	const availableStages = $derived(
		Array.from(
			new Set(
				realProjects
					.map((project) => project.facet_stage)
					.filter((stage): stage is string => Boolean(stage))
			)
		).sort()
	);

	type OwnershipFilter = 'all' | 'owned' | 'shared';
	const OWNERSHIP_FILTER_OPTIONS: readonly OwnershipFilter[] = ['all', 'owned', 'shared'];
	/** One look for every active-filter chip (tap to clear it). */
	const FILTER_CHIP_CLASS =
		'inline-flex min-h-11 items-center gap-1 rounded-lg border border-border bg-muted px-2 py-1 text-xs font-medium text-foreground pressable focus:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:fine)]:min-h-7';

	let searchQuery = $state('');
	let selectedScope = $state<ProjectListScope>(
		normalizeProjectListScope(page.url.searchParams.get('state'))
	);
	let selectedOwnership = $state<OwnershipFilter>('all');
	let selectedContexts = $state<string[]>([]);
	let selectedScales = $state<string[]>([]);
	let selectedStages = $state<string[]>([]);
	let filtersExpanded = $state(false);

	const hasFilters = $derived(
		Boolean(
			searchQuery.trim() ||
				selectedScope !== 'current' ||
				selectedOwnership !== 'all' ||
				selectedContexts.length ||
				selectedScales.length ||
				selectedStages.length
		)
	);

	// Count of active filters (excluding search)
	const activeFilterCount = $derived(
		(selectedScope !== 'current' ? 1 : 0) +
			(selectedOwnership !== 'all' ? 1 : 0) +
			selectedContexts.length +
			selectedScales.length +
			selectedStages.length
	);
	// Check if any filter options are available
	const hasFilterOptions = $derived(
		availableContexts.length > 0 || availableScales.length > 0 || availableStages.length > 0
	);

	// Apply every filter except project state so the status choices can show
	// useful counts without becoming a second navigation bar.
	const projectsMatchingNonStateFilters = $derived.by(() => {
		const query = searchQuery.trim().toLowerCase();
		return realProjects.filter((project) => {
			if (query) {
				const matchesQuery =
					project.name.toLowerCase().includes(query) ||
					(project.description ?? '').toLowerCase().includes(query);
				if (!matchesQuery) return false;
			}

			if (selectedOwnership === 'owned' && project.is_shared) return false;
			if (selectedOwnership === 'shared' && !project.is_shared) return false;

			if (selectedContexts.length) {
				if (!project.facet_context || !selectedContexts.includes(project.facet_context)) {
					return false;
				}
			}

			if (selectedScales.length) {
				if (!project.facet_scale || !selectedScales.includes(project.facet_scale)) {
					return false;
				}
			}

			if (selectedStages.length) {
				if (!project.facet_stage || !selectedStages.includes(project.facet_stage)) {
					return false;
				}
			}

			return true;
		});
	});

	const filteredProjects = $derived.by(() => {
		// Search is intentionally global by default so a known project never
		// disappears only because it was paused or completed.
		const searchAcrossAllStates = selectedScope === 'current' && searchQuery.trim().length > 0;
		return projectsMatchingNonStateFilters
			.filter(
				(project) =>
					searchAcrossAllStates ||
					matchesProjectListScope(project.state_key, selectedScope)
			)
			.sort((a, b) => parseProjectUpdatedAt(b) - parseProjectUpdatedAt(a));
	});

	const isSearching = $derived(searchQuery.trim().length > 0);
	// The Workspace column shows only when it has something in it (or holds search results),
	// so an empty one doesn't take a third of the page from Projects. It stays up while the
	// Workspace is still loading so it never pops in afterward (and on phones never flips the
	// view after the page has settled); it hides only once it's known to be empty.
	const showLooseColumn = $derived(
		isSearching ||
			find.active ||
			workspaceLoading ||
			Boolean(
				workspaceHome &&
					(workspaceHome.items.length > 0 || workspaceHome.suggestions.length > 0)
			)
	);
	// The sidebar also holds Today and Recent chats (on phones, Today is a side of the
	// switch), so it stays up even with nothing unsorted, except on an empty account
	// (nothing to show yet).
	const sidebarOn = $derived(showLooseColumn || !(realProjects.length === 0 && !projectsLoading));
	// A desktop card takes the page; search and filters come back when it closes.
	// Follows the project on screen, not the address: the desktop zooms between them, and the
	// search row and panels below hide and show in the same frame as the zoom.
	let desktopCardId = $state<string | null>(page.state.desktopCard ?? null);
	const desktopCardOpen = $derived(Boolean(desktopCardId));
	// A real project (not the Unsorted card) takes the page: Home's top row (the date,
	// Calendar, New project) steps aside, and the project's header has its own Calendar.
	const projectCardOpen = $derived(desktopCardOpen && desktopCardId !== workspaceId);

	function applyProjectPatches(patches: ProjectPatch[]) {
		const byId = new Map(patches.map(({ id, patch }) => [id, patch]));
		projectSummaries = projectSummaries.map((project) => {
			const patch = byId.get(project.id);
			return patch ? { ...project, ...patch } : project;
		});
	}

	function parseProjectUpdatedAt(project: ProjectListSummary): number {
		const timestamp = Date.parse(project.updated_at);
		return Number.isNaN(timestamp) ? 0 : timestamp;
	}

	// Counts remain available inside Filters without becoming a second tab bar.
	const stateCounts = $derived.by(() => {
		const counts = emptyProjectStateCounts();
		for (const project of projectsMatchingNonStateFilters) {
			const state = normalizeProjectState(project.state_key);
			counts[state] += 1;
			counts.total += 1;
			if (isPrimaryTier(state)) counts.primaryTotal += 1;
			else counts.secondaryTotal += 1;
		}
		return counts;
	});

	const completedProjects = $derived(
		projectsMatchingNonStateFilters
			.filter((project) => normalizeProjectState(project.state_key) === 'completed')
			.sort((a, b) => parseProjectUpdatedAt(b) - parseProjectUpdatedAt(a))
	);
	const showCompletedDisclosure = $derived(
		selectedScope === 'current' &&
			searchQuery.trim().length === 0 &&
			completedProjects.length > 0
	);
	function toggleValue<T extends string>(list: T[], value: T): T[] {
		return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
	}

	function clearFilters() {
		setSearch('');
		selectedOwnership = 'all';
		selectedContexts = [];
		selectedScales = [];
		selectedStages = [];
		void setProjectScope('current');
	}

	async function setProjectScope(scope: ProjectListScope) {
		selectedScope = scope;
		const params = new URLSearchParams(page.url.searchParams);
		if (scope === 'current') params.delete('state');
		else params.set('state', scope);

		const query = params.toString();
		const nextUrl = appHomeHref(query);
		if (nextUrl === `${page.url.pathname}${page.url.search}`) return;
		await goto(appHomeHref(query), {
			replaceState: true,
			keepFocus: true,
			noScroll: true
		});
	}

	async function ensureGraphComponents() {
		if (graphComponentsReady || graphComponentLoading) return;
		graphComponentLoading = true;
		graphComponentError = null;

		try {
			const [controlsModule, graphModule, detailsModule] = await Promise.all([
				import('$lib/components/ontology/graph/GraphControls.svelte'),
				import('$lib/components/ontology/graph/OntologyGraph.svelte'),
				import('$lib/components/ontology/graph/NodeDetailsPanel.svelte')
			]);

			GraphControlsComponent = controlsModule.default;
			OntologyGraphComponent = graphModule.default;
			NodeDetailsPanelComponent = detailsModule.default;
		} catch (error) {
			console.error('[Projects] Failed to load graph components:', error);
			graphComponentError = 'Failed to load graph view.';
		} finally {
			graphComponentLoading = false;
		}
	}

	async function setActiveTab(tab: 'overview' | 'graph') {
		if (activeTab === tab) return;
		activeTab = tab;

		if (typeof window !== 'undefined') {
			window.dispatchEvent(
				new CustomEvent('ontology-view.change', {
					detail: { view: tab }
				})
			);
		}

		const params = new URLSearchParams(page.url.searchParams);
		if (tab === 'graph') {
			params.set('view', 'graph');
		} else {
			params.delete('view');
			selectedGraphNode = null;
		}

		const query = params.toString();
		await goto(appHomeHref(query), {
			replaceState: true,
			keepFocus: true,
			noScroll: tab === 'graph'
		});
	}

	function refreshGraph() {
		graphStore.load({
			viewMode: graphViewMode,
			scopeFilters: graphScopeFilters,
			scopeKey: graphScopeKey,
			force: true
		});
	}

	$effect(() => {
		const viewParam =
			isAdmin && page.url.searchParams.get('view') === 'graph' ? 'graph' : 'overview';
		if (viewParam !== activeTab) {
			activeTab = viewParam;
		}
	});

	// Deep-link support: /?state=active applies the same scope used by Filters.
	$effect(() => {
		const scope = normalizeProjectListScope(page.url.searchParams.get('state'));
		untrack(() => {
			if (selectedScope !== scope) selectedScope = scope;
		});
	});

	$effect(() => {
		if (isAdmin && activeTab === 'graph') {
			ensureGraphComponents();
		}
	});

	$effect(() => {
		const state = $graphStore;
		const loadedRequestKey = state.metadata?.requestKey ?? null;
		const shouldLoadGraph =
			isAdmin &&
			activeTab === 'graph' &&
			(state.status === 'idle' ||
				(state.status === 'ready' && loadedRequestKey !== graphRequestKey) ||
				(state.status === 'error' && loadedRequestKey !== graphRequestKey));

		if (shouldLoadGraph) {
			graphStore.load({
				viewMode: graphViewMode,
				scopeFilters: graphScopeFilters,
				scopeKey: graphScopeKey
			});
		}
	});

	$effect(() => {
		const state = $graphStore;
		if (state.status === 'loading') {
			selectedGraphNode = null;
		}
	});
</script>

<svelte:head>
	<title>BuildOS</title>
</svelte:head>

<PullToRefresh
	onRefresh={handlePullRefresh}
	disabled={isPullRefreshing ||
		showChatModal ||
		todayModalOpen ||
		firstRunChatOpen ||
		projectsLoading}
>
	<!-- An open project is the only thing on the page (the rows around it are hidden), so it
	     sits at the sheet's own padding, without the gap that spaces Home's rows. -->
	<div
		class={[
			'mx-auto max-w-7xl px-4 py-4 lg:px-6 lg:py-6',
			activeTab === 'overview' && projectCardOpen ? 'space-y-0' : 'space-y-4'
		]}
	>
		<!-- Title, pending project invites (when there are any), then Calendar + New project.
		     One line on wide screens; on phones the invites chip wraps onto its own row.
		     The row belongs to Home: an open project takes the page, and its Home crumb is
		     the way back to the date, the calendar and New project. (The Unsorted card
		     keeps it: that card has no calendar of its own.) -->
		<header
			class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 lg:grid-cols-[auto_minmax(0,1fr)_auto] [&[hidden]]:hidden"
			hidden={activeTab === 'overview' && projectCardOpen}
			data-zoom-still
		>
			<!-- Home has no name of its own (it is BuildOS, and the logo says so): the heading is
			     the date. Phones with a project open: it steps aside, leaving New. -->
			<div
				class={[
					'min-w-0 space-y-1',
					activeTab === 'overview' && desktopCardOpen && 'max-lg:sr-only'
				]}
			>
				<div class="flex items-center gap-2.5">
					<h1 class="text-2xl font-medium text-foreground">
						{#if activeTab === 'overview'}
							<span class="sr-only">BuildOS, </span><span class="sm:hidden"
								>{homeHeading.short}</span
							><span class="hidden sm:inline">{homeHeading.long}</span>
						{:else}
							Ontology graph
						{/if}
					</h1>
					{#if activeTab === 'overview' && projectsLoading}
						<LoaderCircle
							class="h-4 w-4 animate-spin text-muted-foreground motion-reduce:animate-none"
						/>
					{/if}
				</div>
				{#if activeTab === 'graph'}
					<p class="text-sm text-muted-foreground">
						Admin tool for exploring project and entity relationships.
					</p>
				{/if}
			</div>

			{#if activeTab === 'overview'}
				<div
					class="col-start-2 row-start-1 flex items-center gap-1.5 sm:gap-2 lg:col-start-3"
				>
					<!-- Chat about everything. An open project's card has its own bolt
					     (chat about that project), so this one steps aside while a card is open. -->
					{#if !desktopCardOpen}
						<Button
							variant="outline"
							size="sm"
							onclick={() => openContextChat()}
							onpointerenter={warmAgentChatModal}
							onfocus={warmAgentChatModal}
							ontouchstart={warmAgentChatModal}
							class="shrink-0 gap-1.5 px-1 text-xs sm:pl-1.5 sm:pr-3 [@media(pointer:fine)]:min-h-8 [@media(pointer:fine)]:py-1"
							aria-label="Open chat"
							title="Chat about anything in BuildOS"
						>
							<img
								src="/brain-bolt.webp"
								alt=""
								class="h-6 w-6 shrink-0 rounded object-cover"
								width="24"
								height="24"
								decoding="async"
							/>
							<span class="hidden sm:inline">Chat</span>
						</Button>
					{/if}
					<!-- One Calendar button at a time. Inside a project its header has the
					     project's calendar, so the everything-calendar waits back on Home. -->
					{#if !projectCardOpen}
						<Button
							variant="outline"
							size="sm"
							onclick={openCalendar}
							onpointerenter={warmCalendar}
							onfocus={warmCalendar}
							ontouchstart={warmCalendar}
							disabled={isOpeningCalendar}
							class="shrink-0 px-2.5 text-xs sm:px-3 [@media(pointer:fine)]:min-h-8 [@media(pointer:fine)]:py-1.5"
							aria-label="Open calendar"
							title="Calendar"
						>
							{#if isOpeningCalendar}
								<LoaderCircle
									class="h-3.5 w-3.5 animate-spin motion-reduce:animate-none sm:mr-1.5"
								/>
							{:else}
								<Calendar class="h-3.5 w-3.5 sm:mr-1.5" />
							{/if}
							<span class="hidden sm:inline">Calendar</span>
						</Button>
					{/if}
					<Button
						variant="primary"
						size="sm"
						icon={Plus}
						onclick={handleCreateProject}
						class="shrink-0 whitespace-nowrap text-xs [@media(pointer:fine)]:min-h-8 [@media(pointer:fine)]:py-1.5"
						aria-label="New project"
					>
						<span class="sm:hidden">New</span><span class="hidden sm:inline"
							>New project</span
						>
					</Button>
				</div>
				{#if data.user && (data.pendingInvites ?? []).length > 0}
					<ErrorBoundary
						area="workspace-invites"
						class="col-span-full lg:col-span-1 lg:col-start-2 lg:row-start-1"
					>
						<WorkspaceInvites
							pendingInvites={data.pendingInvites ?? []}
							class="col-span-full lg:col-span-1 lg:col-start-2 lg:row-start-1"
						/>
					</ErrorBoundary>
				{/if}
			{:else}
				<Button
					variant="outline"
					size="sm"
					icon={ArrowLeft}
					onclick={() => setActiveTab('overview')}
					class="shrink-0 whitespace-nowrap"
				>
					Back
				</Button>
			{/if}
		</header>

		{#if activeTab === 'overview'}
			<!-- The first project: the brain-dump box on an empty account, and what was just
			     created after setup. Draws nothing (and takes no room) for everyone else. -->
			{#if data.user}
				<div class="space-y-4 [&:not(:has(*))]:hidden" hidden={desktopCardOpen}>
					<ErrorBoundary area="workspace-first-run">
						<WorkspaceFirstRun
							userId={data.user.id}
							ready={!projectsLoading && !projectsError}
							hasProjects={realProjects.length > 0}
							projects={today.feed?.projects ?? []}
							activatedProjectId={data.activatedProjectId}
							onChanged={() => void refreshAll()}
							bind:chatOpen={firstRunChatOpen}
						/>
					</ErrorBoundary>
				</div>
			{/if}
			<section class="space-y-4">
				{#if projectsError}
					<div class="wt-card p-6 text-center">
						<h2 class="text-base font-medium text-foreground">
							Could not load your projects
						</h2>
						<p class="mt-2 text-sm text-muted-foreground">
							{projectsError}
						</p>
						<div class="mt-4 flex justify-center">
							<Button
								variant="primary"
								size="sm"
								onclick={() => goto(APP_HOME_PATH, { replaceState: true })}
							>
								Try again
							</Button>
						</div>
					</div>
				{:else}
					<!-- Hidden, not removed, under an open card: search and filters come back as they were. -->
					<div class="space-y-2" hidden={desktopCardOpen}>
						<div class="flex min-w-0 items-stretch gap-2">
							<div class="relative min-w-0 flex-1">
								<Search
									class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
								/>
								<input
									bind:this={searchInput}
									type="search"
									aria-label="Find in your Workspace and projects"
									autocomplete="off"
									class="min-h-11 w-full rounded-lg border border-border-strong bg-card py-2 pl-9 pr-12 text-base text-foreground shadow-ink-inner placeholder:text-muted-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-ring sm:text-sm [&::-webkit-search-cancel-button]:appearance-none [@media(pointer:fine)]:min-h-9 [@media(pointer:fine)]:py-1.5 [@media(pointer:fine)]:pr-10"
									placeholder={narrowScreen.current
										? 'Find notes, tasks, docs'
										: 'Find anything: notes, tasks, docs, projects'}
									bind:value={searchQuery}
									oninput={() => find.set(searchQuery)}
									onkeydown={(event) => {
										if (event.key === 'Escape' && searchQuery) {
											event.preventDefault();
											setSearch('');
										}
									}}
								/>
								{#if searchQuery}
									<IconButton
										label="Clear search"
										icon={X}
										tooltip={false}
										class="absolute right-1 top-1/2 -translate-y-1/2"
										onclick={() => {
											setSearch('');
											searchInput?.focus();
										}}
									/>
								{/if}
							</div>
							<Button
								variant="outline"
								size="sm"
								icon={SlidersHorizontal}
								onclick={() => (filtersExpanded = !filtersExpanded)}
								aria-expanded={filtersExpanded}
								aria-controls="filter-panel-content"
								class="shrink-0 text-xs max-sm:px-3 [@media(pointer:fine)]:min-h-9 [@media(pointer:fine)]:py-1.5"
								aria-label={activeFilterCount > 0
									? `Filters, ${activeFilterCount} on`
									: 'Filters'}
							>
								<span class="hidden sm:inline">Filters</span>
								{#if activeFilterCount > 0}
									<span
										class="font-mono text-xs font-normal tabular-nums text-muted-foreground"
									>
										{activeFilterCount}
									</span>
								{/if}
								<ChevronDown
									class="hidden h-4 w-4 transition-transform motion-reduce:transition-none sm:block {filtersExpanded
										? 'rotate-180'
										: ''}"
								/>
							</Button>
						</div>

						{#if filtersExpanded}
							<div
								id="filter-panel-content"
								class="space-y-4 rounded-xl border border-border bg-card p-4"
							>
								<div class="space-y-1.5">
									<p class="text-xs text-muted-foreground">Status</p>
									<div class="flex flex-wrap gap-1.5">
										{#each PROJECT_LIST_SCOPE_OPTIONS as scope (scope)}
											{@const scopeCount =
												scope === 'current'
													? stateCounts.primaryTotal
													: scope === 'all'
														? stateCounts.total
														: stateCounts[scope]}
											<button
												type="button"
												class="inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium pressable [@media(pointer:fine)]:min-h-8 [@media(pointer:fine)]:py-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default {selectedScope ===
												scope
													? 'border-foreground/20 bg-muted text-foreground'
													: scopeCount === 0
														? 'border-border text-muted-foreground/60'
														: 'border-border text-muted-foreground hover:bg-muted/50 hover:text-foreground'}"
												onclick={() => setProjectScope(scope)}
												title={scope === 'current'
													? 'Planning and active projects'
													: undefined}
												aria-pressed={selectedScope === scope}
												disabled={scopeCount === 0 &&
													selectedScope !== scope}
											>
												<span>{getProjectListScopeLabel(scope)}</span>
												<span
													class="font-mono text-xs tabular-nums text-muted-foreground"
													>{scopeCount}</span
												>
											</button>
										{/each}
									</div>
								</div>

								<div class="space-y-1.5">
									<p class="text-xs text-muted-foreground">Ownership</p>
									<div class="ink-seg">
										{#each OWNERSHIP_FILTER_OPTIONS as option (option)}
											<button
												type="button"
												onclick={() => (selectedOwnership = option)}
												aria-pressed={selectedOwnership === option}
											>
												{option === 'all'
													? 'All'
													: option === 'owned'
														? 'Mine'
														: 'Shared'}
											</button>
										{/each}
									</div>
								</div>

								{#if isAdmin && hasFilterOptions}
									<details class="group/advanced border-t border-border pt-1">
										<summary
											class="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden [@media(pointer:fine)]:min-h-8"
										>
											Advanced filters
											<ChevronDown
												class="h-3.5 w-3.5 transition-transform group-open/advanced:rotate-180 motion-reduce:transition-none"
												aria-hidden="true"
											/>
										</summary>
										<div class="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-3">
											<FilterGroup
												label="Context"
												options={availableContexts}
												selected={selectedContexts}
												onToggle={(ctx) =>
													(selectedContexts = toggleValue(
														selectedContexts,
														ctx
													))}
											/>
											<FilterGroup
												label="Scale"
												options={availableScales}
												selected={selectedScales}
												onToggle={(scale) =>
													(selectedScales = toggleValue(
														selectedScales,
														scale
													))}
											/>
											<FilterGroup
												label="Stage"
												options={availableStages}
												selected={selectedStages}
												onToggle={(stage) =>
													(selectedStages = toggleValue(
														selectedStages,
														stage
													))}
											/>
										</div>
									</details>
								{/if}

								{#if hasFilters}
									<Button variant="ghost" size="sm" onclick={clearFilters}>
										Clear filters
									</Button>
								{/if}
							</div>
						{/if}

						{#if activeFilterCount > 0}
							<div
								class="flex flex-wrap items-center gap-1.5"
								aria-label="Active filters"
							>
								{#if selectedScope !== 'current'}
									<button
										type="button"
										class={FILTER_CHIP_CLASS}
										onclick={() => setProjectScope('current')}
										aria-label="Clear status filter: {getProjectListScopeLabel(
											selectedScope
										)}"
									>
										Status: {getProjectListScopeLabel(selectedScope)}
										<X class="h-3.5 w-3.5" />
									</button>
								{/if}
								{#if selectedOwnership !== 'all'}
									<button
										type="button"
										class={FILTER_CHIP_CLASS}
										onclick={() => (selectedOwnership = 'all')}
										aria-label="Clear ownership filter"
									>
										{selectedOwnership === 'owned' ? 'Mine' : 'Shared'}
										<X class="h-3.5 w-3.5" />
									</button>
								{/if}
								{#each selectedContexts as value (value)}
									<button
										type="button"
										class={FILTER_CHIP_CLASS}
										onclick={() =>
											(selectedContexts = toggleValue(
												selectedContexts,
												value
											))}
										aria-label="Clear context filter: {value}"
									>
										Context: {value}
										<X class="h-3.5 w-3.5" />
									</button>
								{/each}
								{#each selectedScales as value (value)}
									<button
										type="button"
										class={FILTER_CHIP_CLASS}
										onclick={() =>
											(selectedScales = toggleValue(selectedScales, value))}
										aria-label="Clear scale filter: {value}"
									>
										Scale: {value}
										<X class="h-3.5 w-3.5" />
									</button>
								{/each}
								{#each selectedStages as value (value)}
									<button
										type="button"
										class={FILTER_CHIP_CLASS}
										onclick={() =>
											(selectedStages = toggleValue(selectedStages, value))}
										aria-label="Clear stage filter: {value}"
									>
										Stage: {value}
										<X class="h-3.5 w-3.5" />
									</button>
								{/each}
							</div>
						{/if}
					</div>
				{/if}
			</section>

			<ProjectDesktop
				bind:this={desktop}
				{projects}
				loadingCount={projectsLoading ? projectCount || 6 : null}
				visible={filteredProjects}
				completed={showCompletedDisclosure ? completedProjects : []}
				searching={isSearching}
				{workspaceId}
				loose={sidebarOn ? looseShelf : undefined}
				today={sidebarOn && !wideScreen.current ? todaySide : undefined}
				rail={sideRail}
				emptyTiles={tilesEmpty}
				looseCount={workspaceHome ? workspaceHome.items.length : null}
				titleFor={looseTitle}
				onContentMoved={handleContentMoved}
				onPatch={applyProjectPatches}
				onOpenFull={handleProjectClick}
				onCardShown={(id) => (desktopCardId = id)}
				onDataChanged={() => {
					void refreshProjects();
					void refreshWorkspace();
					void today.refresh();
				}}
			/>

			<!-- Scheduled jobs, and on phones the latest chats. Hidden while a card has the
			     page; left out for an empty account (nothing to show yet). Wide screens show
			     the chats in the sidebar instead. What moved lately is Today's "Earlier". -->
			{#if !(realProjects.length === 0 && !projectsLoading)}
				<div
					class="border-border max-lg:border-t max-lg:pt-4 lg:[&:has(.jobs)]:border-t lg:[&:has(.jobs)]:pt-4"
					hidden={desktopCardOpen}
				>
					<ErrorBoundary area="workspace-scheduled-jobs">
						<ScheduledJobsList />
					</ErrorBoundary>
					<section class="lg:hidden" aria-label="Recent chats">
						<h2 class="mb-2 text-sm font-medium text-foreground">Recent chats</h2>
						<RecentActivityPanels recent={dashboard?.recent ?? null} only="chats" />
					</section>
				</div>
			{/if}

			<!-- Deleted projects (30 days to restore). Mounts once the tiles have landed and
			     reads the trash on its own, so it stays off the page's critical load. Shown
			     even with no projects left, so deleting the last one is never a dead end.
			     Hidden under an open card and read again only when a project leaves the list
			     (it used to be rebuilt, and the trash re-read, every time a card closed). -->
			{#if !projectsLoading}
				<ProjectTrashSection
					bind:this={trash}
					hidden={desktopCardOpen}
					onRestored={() => void refreshProjects()}
				/>
			{/if}
			<!-- Graph view - Admin Only -->
		{:else if isAdmin}
			<section class="space-y-4">
				{#if $graphStore.metadata?.truncated}
					<div class="wt-paper p-3 text-sm text-muted-foreground tx tx-thread tx-weak">
						Showing {$graphStore.metadata.returnedNodeCount ??
							$graphStore.graph?.nodes?.length ??
							0} of {$graphStore.metadata.originalNodeCount ?? 'many'} nodes. Open an individual
						project for its complete graph.
					</div>
				{/if}

				<div class="wt-paper overflow-hidden touch-none tx tx-frame tx-weak">
					<div class="relative h-[60vh] sm:h-[70vh] lg:h-[calc(100vh-18rem)]">
						{#if graphComponentError}
							<div
								class="flex h-full flex-col items-center justify-center gap-3 p-6 text-center tx tx-static tx-weak"
							>
								<h3 class="text-base font-semibold text-foreground">
									Unable to load graph view
								</h3>
								<p class="text-sm text-muted-foreground">
									{graphComponentError}
								</p>
								<Button variant="primary" size="sm" onclick={ensureGraphComponents}
									>Try again</Button
								>
							</div>
						{:else if !graphComponentsReady}
							<LoadingSkeleton
								message={graphComponentLoading
									? 'Loading graph view...'
									: 'Preparing graph view...'}
								height="100%"
							/>
						{:else if $graphStore.status === 'loading'}
							<LoadingSkeleton message="Preparing ontology graph..." height="100%" />
						{:else if $graphStore.status === 'error'}
							<div
								class="flex h-full flex-col items-center justify-center gap-3 p-6 text-center tx tx-static tx-weak"
							>
								<h3 class="text-base font-semibold text-foreground">
									Unable to load graph
								</h3>
								<p class="text-sm text-muted-foreground">
									{$graphStore.error ??
										'An unexpected error occurred while loading your ontology data.'}
								</p>
								<Button variant="primary" size="sm" onclick={refreshGraph}
									>Try again</Button
								>
							</div>
						{:else if $graphStore.data}
							<OntologyGraphComponent
								data={$graphStore.data}
								viewMode={graphViewMode}
								bind:selectedNode={selectedGraphNode}
								bind:graphInstance
							/>
						{:else}
							<div
								class="flex h-full flex-col items-center justify-center gap-3 p-6 text-center tx tx-thread tx-weak"
							>
								<h3 class="text-base font-semibold text-foreground">
									No ontology data yet
								</h3>
								<p class="text-sm text-muted-foreground">
									Start by creating a project or template to visualize your
									ontology relationships.
								</p>
								<Button variant="primary" size="sm" onclick={handleCreateProject}>
									Create project
								</Button>
							</div>
						{/if}
					</div>
				</div>

				<div class="grid gap-4 lg:grid-cols-2">
					<section class="wt-paper overflow-hidden tx tx-frame tx-weak">
						{#if GraphControlsComponent}
							<GraphControlsComponent
								bind:viewMode={graphViewMode}
								bind:scopeFilters={graphScopeFilters}
								{graphInstance}
								stats={$graphStore.stats ?? emptyGraphStats}
								scopeCounts={$graphStore.metadata?.scopeCounts}
							/>
						{:else}
							<div class="p-4 text-sm text-muted-foreground">
								Loading graph controls...
							</div>
						{/if}
					</section>

					<section class="wt-paper overflow-hidden tx tx-frame tx-weak">
						{#if selectedGraphNode && $graphStore.status === 'ready' && NodeDetailsPanelComponent}
							<NodeDetailsPanelComponent
								node={selectedGraphNode}
								onClose={() => (selectedGraphNode = null)}
							/>
						{:else}
							<div
								class="flex h-full items-center justify-center p-6 text-sm text-muted-foreground"
							>
								{#if $graphStore.status === 'ready'}
									Select a node to view details.
								{:else}
									Graph details will appear here once loaded.
								{/if}
							</div>
						{/if}
					</section>
				</div>
			</section>
		{/if}
	</div>
</PullToRefresh>

{#snippet looseShelf(api: LooseApi)}
	{#if find.active}
		<ErrorBoundary area="workspace-search">
			<FindResults
				search={find}
				limits={PANE_LIMITS}
				onOpen={(item) => {
					const reader =
						item.kind === 'project' ? null : { kind: item.kind, id: item.id };
					api.openAt(item.project_id, reader);
				}}
				onSaveNote={(text) => void saveSearchAsNote(text)}
			/>
		</ErrorBoundary>
	{:else if wideScreen.current}
		<WorkspaceSidebar
			sections={sidebarSections}
			todayDate={todayDateLabel}
			todayNext={todayNextLine}
			unsortedCount={workspaceHome && !projectsLoading ? workspaceHome.items.length : null}
			unsortedNewest={workspaceHome?.items[0]?.title ?? null}
			shared={sharedWithMe.documents}
			recent={dashboard?.recent ?? null}
		>
			{#snippet todayBody()}
				{@render todaySide()}
			{/snippet}
			{#snippet unsorted()}
				{@render shelfList(api, true)}
			{/snippet}
		</WorkspaceSidebar>
	{:else}
		{@render shelfList(api)}
	{/if}
{/snippet}

{#snippet todaySide()}
	<ErrorBoundary area="workspace-today">
		<WorkspaceToday
			{today}
			user={briefUser}
			hasProjects={realProjects.length > 0}
			onOpenTask={openTodayTask}
			onOpenProject={openTodayProject}
			onOpenCalendar={openCalendar}
			onViewBrief={(brief) => void todayWindows?.viewBrief(brief)}
			onPreloadBrief={() => todayWindows?.preloadBrief()}
			onOpenOverdue={() => void todayWindows?.openOverdue(today.overdueCount)}
			onNudge={(item) => void nudgeWaiting(item)}
			onOpenCloseOut={() => void todayWindows?.openCloseOut()}
		/>
	</ErrorBoundary>
	<!-- Phones have no sidebar: documents other people shared sit at the end of Today. -->
	{#if !wideScreen.current && sharedWithMe.documents.length > 0}
		<section class="mt-6" aria-labelledby="shared-with-me-heading">
			<h2 id="shared-with-me-heading" class="micro-label px-2 pb-1 text-muted-foreground">
				Shared with me
			</h2>
			<ErrorBoundary area="home-shared-with-me">
				<SharedWithMeList documents={sharedWithMe.documents} />
			</ErrorBoundary>
		</section>
	{/if}
{/snippet}

{#snippet sideRail(api: RailApi)}
	<WorkspaceSidebarRail
		sections={sidebarSections}
		todayNext={today.timeline.next?.time ?? null}
		todayAlert={today.overdueCount > 0}
		unsortedCount={workspaceHome ? workspaceHome.items.length : null}
		sharedCount={sharedWithMe.documents.length}
		onPick={(section) => {
			api.reveal();
			sidebarSections.show(section);
		}}
	/>
{/snippet}

{#snippet shelfList(api: LooseApi, inSidebar = false)}
	<WorkspaceShelf
		hideTitle={inSidebar}
		home={projectsLoading ? null : workspaceHome}
		loading={workspaceLoading || projectsLoading}
		{projectsById}
		query={searchQuery}
		{freshIds}
		lifted={api.lifted}
		{busyIds}
		refreshing={refreshingSuggestions}
		onOpen={(item) => api.open({ kind: item.entity, id: item.id })}
		onMove={(item, anchor) => api.move({ kind: item.entity, id: item.id }, anchor)}
		onFile={fileSuggestion}
		onDismiss={dismissSuggestion}
		onStartProject={openGraduate}
		onComplete={completeLooseTask}
		onRefreshSuggestions={askForSuggestions}
	/>
{/snippet}

{#snippet tilesEmpty()}
	{#if realProjects.length === 0}
		<!-- The first-project box above (WorkspaceFirstRun) is the way in; this just says why
		     the grid is empty. -->
		<div class="wt-paper border-dashed px-4 py-6 text-center sm:px-6">
			<Folder class="mx-auto mb-3 h-5 w-5 text-muted-foreground" />
			<h2 class="text-base font-medium text-foreground">No projects yet</h2>
			<p class="mx-auto mt-1.5 max-w-md text-sm text-muted-foreground">
				Your projects will sit here as tiles. Notes you save for later wait under Unsorted
				until they add up to one.
			</p>
		</div>
	{:else if searchQuery.trim() && activeFilterCount === 0}
		<!-- Searching: the results beside this list what's inside projects; only names
		     filter the tiles, so say so quietly. -->
		<p class="text-sm text-muted-foreground">No project names match “{searchQuery.trim()}”.</p>
	{:else}
		<div class="wt-paper border-dashed px-4 py-8 text-center">
			<p class="text-sm font-medium text-foreground">
				{selectedScope === 'current' && !searchQuery.trim()
					? 'No current projects'
					: 'No matching projects'}
			</p>
			<p class="mt-1 text-xs text-muted-foreground">
				{selectedScope === 'current' && !searchQuery.trim()
					? 'Planning and active projects show up here'
					: 'Try another search or clear the filters'}
			</p>
			{#if hasFilters}
				<div class="mt-4 flex justify-center">
					<Button variant="outline" size="sm" onclick={clearFilters}>Clear filters</Button
					>
				</div>
			{/if}
		</div>
	{/if}
{/snippet}

<GraduateDialog
	open={graduate.open}
	suggestion={graduate.suggestion}
	items={graduate.items}
	busy={graduate.busy}
	error={graduate.error}
	onConfirm={confirmGraduate}
	onClose={() => {
		if (!graduate.busy) graduate = { ...graduate, open: false };
	}}
/>

<!-- The page's chat window: a new project, a drafted follow-up, or the close-out's note. -->
{#if AgentChatModal && showChatModal}
	<AgentChatModal
		isOpen={showChatModal}
		contextType={chatSeed.contextType}
		entityId={chatSeed.entityId}
		initialDraft={chatSeed.draft ?? null}
		autoSendInitialDraft={chatSeed.autoSend ?? false}
		onClose={handleChatClose}
	/>
{/if}

<!-- The brief, brief chat, overdue and close-out windows that Today's lines open. -->
<TodayWindows
	bind:this={todayWindows}
	bind:open={todayModalOpen}
	{today}
	onchanged={refreshToday}
	ontalk={(text) => void talkCloseOut(text)}
/>
