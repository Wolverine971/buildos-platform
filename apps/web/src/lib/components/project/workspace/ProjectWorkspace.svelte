<!-- apps/web/src/lib/components/project/workspace/ProjectWorkspace.svelte -->
<!--
	Project workspace prototype body

	Information architecture:
	- Overview is the default project map: trajectory, direction, milestones, and risks.
	- Tasks is the operating surface: the real Kanban board.
	- Docs gives the real document tree a dedicated, full-width workspace.
	- Activity owns change history and upcoming events.

	The route intentionally reuses the production project loader and existing task/document
	editors. It is a live prototype, not a static mock.

	Docs, tasks and goals open in the reader (the Projects card's): beside the doc tree or
	the task list on wide screens (the board folds into a list while one is open), across
	the page on Overview and Activity, and as a sheet on phones. The URL keeps
	`?entity=…&entity_id=…`, so Back closes it and links still land on the item.
-->
<script lang="ts">
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import {
		dataMutationEvents,
		mutationAffectsProject,
		notifyDataMutation
	} from '$lib/stores/projectDataMutations';
	import type { DataMutation, DataMutationSummary } from '$lib/components/agent/agent-chat.types';
	import {
		collectProjectMutations,
		createProjectRefreshQueue,
		fetchProjectMutationPatch,
		type ProjectMutationPatch
	} from '$lib/components/project/project-mutation-refresh';
	import { browser } from '$app/environment';
	import { goto, pushState, replaceState } from '$app/navigation';
	import { MediaQuery } from 'svelte/reactivity';
	import ReaderPanes from '$lib/components/projects/desktop/ReaderPanes.svelte';
	import {
		treeWithoutRemoved,
		withoutRemoved
	} from '$lib/components/projects/desktop/reader-removals.svelte';
	import {
		groupTasksForReader,
		taskReaderOrder
	} from '$lib/components/projects/desktop/reader-task-groups';
	import { TaskHold } from '$lib/components/projects/desktop/reader-task-hold.svelte';
	import type {
		ChatScope,
		ReaderItem,
		ReaderKind
	} from '$lib/components/projects/desktop/reader-model';
	import { buildRecordHref } from '@buildos/shared-types';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Modal from '$lib/components/ui/Modal.svelte';
	import Alert from '$lib/components/ui/Alert.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import IconButton from '$lib/components/ui/IconButton.svelte';
	import { DocDeleteConfirmModal, DocMoveModal } from '$lib/components/ontology/doc-tree';
	import ProjectEmojiButton from '$lib/components/project/emoji/ProjectEmojiButton.svelte';
	import type { ProjectEmoji } from '$lib/components/project/emoji/project-emoji';
	import ProjectMemoryCard from '$lib/components/project/ProjectMemoryCard.svelte';
	import ProjectBreadcrumb from '$lib/components/project/ProjectBreadcrumb.svelte';
	import ProjectChildrenSection from '$lib/components/project/ProjectChildrenSection.svelte';
	import {
		copyInheritedDocument,
		fetchProjectFamily,
		type CopiedDocument,
		type DocumentInheritance
	} from '$lib/components/project/project-family';
	import type { ProjectFamilyV1 } from '@buildos/shared-types';
	import ProjectEntitySearchCombobox from '$lib/components/project/v2/ProjectEntitySearchCombobox.svelte';
	import PulseStrip from '$lib/components/project/v2/PulseStrip.svelte';
	import {
		ProjectFreshnessState,
		setProjectFreshnessContext
	} from '$lib/components/project/freshness/freshness-context.svelte';
	import {
		resolveEntityOpenAction,
		type EntityOpenAction
	} from '$lib/components/project/project-page-interactions';
	import { preloadProjectEntityModal } from '$lib/components/project/project-entity-modal-loader';
	import { prepareEntityModalData } from '$lib/components/project/entity-modal-data';
	import { handleRovingTabKeydown } from '$lib/components/project/v2/board-a11y';
	import {
		archiveProjectDocument,
		createProjectTask,
		fetchProjectDocument,
		fetchProjectFullData,
		fetchProjectTaskBucket,
		moveProjectDocument,
		recoverProjectStartHere,
		type OntoEventWithSync,
		type ProjectFullData
	} from '$lib/components/project/project-page-data-controller';
	import { parseStartHereStatusRegion } from '@buildos/shared-agent-ops/ontology/start-here';
	import { THINKING_LOG_TYPE_KEY } from '@buildos/shared-agent-ops/ontology/thinking-log';
	import ProjectEmptyStart from '$lib/components/project/ProjectEmptyStart.svelte';
	import { firstThinkingLogWords, isEmptyProject } from '$lib/components/project/empty-project';
	import { collectDocIds, parseDocStructure } from '$lib/services/ontology/doc-structure.service';
	import { createCompleteProjectTasksCoverage } from '$lib/utils/project-task-board';
	import { toastService } from '$lib/stores/toast.store';
	import { onReturnAfterAway } from '$lib/utils/return-refresh';
	import { trackLoopEvent } from '$lib/services/loop-telemetry';
	import ProjectPeopleTab from '$lib/components/knowledge/ProjectPeopleTab.svelte';
	import type { Document, Goal, Milestone, Plan, Project, Risk, Task } from '$lib/types/onto';
	import type { DocStructure, OntoDocument } from '$lib/types/onto-api';
	import type {
		ProjectActiveTaskBucketKey,
		ProjectTasksCoverage
	} from '$lib/types/project-full-data';
	import {
		Activity,
		AlertTriangle,
		AtSign,
		ChevronRight,
		Compass,
		FileText,
		FolderTree,
		CalendarRange,
		LayoutGrid,
		LayoutDashboard,
		ListTree,
		LoaderCircle,
		Plus,
		Search,
		Target,
		UserPlus,
		Users,
		X
	} from '$lib/icons/lucide';
	import type { Snippet } from 'svelte';
	import type { ProjectEmoji as ProjectEmojiValue } from '$lib/components/project/emoji/project-emoji';
	import { takeCardArrival } from '$lib/components/projects/desktop/card-arrival';
	import { projectTourOfferOpen } from '$lib/utils/project-tour-state';
	import { projectTour } from './project-tour.svelte';
	import ProjectToolPanel from './ProjectToolPanel.svelte';
	import { setCardLeaveGuard } from '$lib/components/projects/desktop/card-leave-guard';
	import type {
		ProjectTool,
		EmbeddedHost,
		ProjectWorkspaceAccess,
		ProjectWorkspaceData
	} from './workspace-data';
	import ProjectProgressOverview from '$lib/components/project/ProjectProgressOverview.svelte';
	import ProjectTeamSection from '$lib/components/project/ProjectTeamSection.svelte';
	import ProjectForYou from '$lib/components/project/ProjectForYou.svelte';
	import ScheduledJobsList from '$lib/components/agent/ScheduledJobsList.svelte';
	import ProjectStatusPill from '$lib/components/project/ProjectStatusPill.svelte';
	import ProjectCalendarButton from '$lib/components/project/ProjectCalendarButton.svelte';
	import type { ProjectCalendarSummary } from '$lib/components/project/project-calendar-summary';
	import ProjectLiveWork from '$lib/components/live-work/ProjectLiveWork.svelte';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import ProjectRecentChats from './ProjectRecentChats.svelte';
	import ProjectWorkspaceEntityModals from './ProjectWorkspaceEntityModals.svelte';
	import ProjectWorkspaceOptionsMenu from './ProjectWorkspaceOptionsMenu.svelte';
	import ProjectOverviewAddMenu from './ProjectOverviewAddMenu.svelte';
	import ProjectStructure from '$lib/components/project/structure/ProjectStructure.svelte';

	type WorkspaceTab = 'work' | 'overview' | 'docs' | 'activity' | 'people' | 'nested';
	type TaskView = 'outline' | 'board' | 'timeline';
	const TASK_VIEW_KEY = 'buildos:project-task-view';
	/** The main tabs, in TAB_ORDER's order (Nested projects sits apart at the end). */
	const MAIN_TABS: Array<{
		id: Exclude<WorkspaceTab, 'nested'>;
		label: string;
		icon: typeof LayoutDashboard;
	}> = [
		{ id: 'overview', label: 'Overview', icon: LayoutDashboard },
		{ id: 'work', label: 'Structure', icon: ListTree },
		{ id: 'docs', label: 'Knowledge base', icon: FileText },
		{ id: 'activity', label: 'Activity', icon: Activity },
		{ id: 'people', label: 'Mentioned', icon: AtSign }
	];

	/**
	 * What the view starts from: the /projects card's browser load (always a skeleton with
	 * the records on the way), or the old page's server load, which may carry the records.
	 */
	type PageData =
		| ProjectWorkspaceData
		| ({
				skeleton?: false;
				projectId: string;
				project: Project;
				family?: ProjectFamilyV1 | null;
				projectEmoji?: ProjectEmojiValue | null;
				access?: ProjectWorkspaceAccess;
				deferredFullData?: undefined;
		  } & Omit<ProjectFullData, 'project'>);

	type WorkspaceCreateKind = 'goal' | 'plan' | 'milestone' | 'risk' | 'event';
	type WorkspaceEditTarget = Extract<EntityOpenAction, { kind: WorkspaceCreateKind | 'project' }>;
	const START_HERE_REFRESH_RECHECK_DELAYS_MS = [350, 750, 1500] as const;

	type Access = {
		canEdit: boolean;
		canAdmin: boolean;
		canInvite: boolean;
		canViewLogs: boolean;
		isOwner: boolean;
		isAuthenticated: boolean;
		currentActorId: string | null;
	};

	const DEFAULT_ACCESS: Access = {
		canEdit: false,
		canAdmin: false,
		canInvite: false,
		canViewLogs: false,
		isOwner: false,
		isAuthenticated: false,
		currentActorId: null
	};

	let {
		data,
		embedded = null,
		crumb,
		headerActions,
		nested,
		nestedCount = 0
	}: {
		data: PageData;
		embedded?: EmbeddedHost | null;
		/** Replaces the parent breadcrumb (the card's "Workspace › Parent"). */
		crumb?: Snippet;
		/** Extra buttons after the ⋯ menu (the card's chat button). */
		headerActions?: Snippet;
		/** Sub-projects as their own tab at the end of the row, in place of the Overview list. */
		nested?: Snippet;
		nestedCount?: number;
	} = $props();
	const TAB_ORDER = $derived<WorkspaceTab[]>([
		'overview',
		'work',
		'docs',
		'activity',
		'people',
		...(nested ? (['nested'] as const) : [])
	]);
	const initialData = untrack(() => data);
	// Freshness radar (Tasker 88): one read per page feeds every badge and gauge below.
	const freshness = setProjectFreshnessContext(new ProjectFreshnessState(initialData.projectId));

	function projectFromPageData(source: PageData): Project {
		return source.skeleton
			? ({
					id: source.project.id,
					name: source.project.name,
					description: source.project.description,
					icon_svg: source.project.icon_svg,
					icon_concept: source.project.icon_concept,
					icon_generated_at: source.project.icon_generated_at,
					icon_generation_source: source.project.icon_generation_source,
					icon_generation_prompt: source.project.icon_generation_prompt,
					state_key: source.project.state_key,
					type_key: source.project.type_key || 'project',
					next_step_short: source.project.next_step_short,
					next_step_long: source.project.next_step_long,
					next_step_source: source.project.next_step_source,
					next_step_updated_at: source.project.next_step_updated_at,
					props: {},
					created_by: '',
					created_at: new Date(0).toISOString(),
					updated_at: new Date(0).toISOString()
				} as Project)
			: (source.project as Project);
	}

	/** The page load adds `family` (hierarchy); older loads and skeleton fallbacks may omit it. */
	function familyFromPageData(source: PageData): ProjectFamilyV1 | null {
		const value = (source as unknown as { family?: unknown }).family;
		return value &&
			typeof value === 'object' &&
			typeof (value as ProjectFamilyV1).project_id === 'string'
			? (value as ProjectFamilyV1)
			: null;
	}

	function coverageFromPageData(source: PageData): ProjectTasksCoverage {
		if (source.skeleton) return createCompleteProjectTasksCoverage([]);
		return (
			source.tasks_coverage ??
			createCompleteProjectTasksCoverage((source.tasks ?? []) as Task[])
		);
	}

	function buildDocumentSeed(
		sourceProject: Project,
		sourceDocuments: Document[]
	): {
		structure: DocStructure;
		documents: Record<string, OntoDocument>;
		unlinked: OntoDocument[];
		archived: OntoDocument[];
	} {
		const structure = parseDocStructure(sourceProject.doc_structure);
		const structureDocIds = collectDocIds(structure.root);
		const documentsById: Record<string, OntoDocument> = {};
		const unlinked: OntoDocument[] = [];
		const archived: OntoDocument[] = [];
		for (const document of sourceDocuments as unknown as OntoDocument[]) {
			if (document.deleted_at || document.state_key === 'archived') {
				archived.push(document);
			} else {
				documentsById[document.id] = document;
				// Same rule as the doc-tree API: active documents missing from the tree.
				if (!structureDocIds.has(document.id)) unlinked.push(document);
			}
		}
		return { structure, documents: documentsById, unlinked, archived };
	}

	let activeTab = $state<WorkspaceTab>('overview');
	let tabButtons = $state<Array<HTMLButtonElement | null>>([]);
	let isHydrating = $state(initialData.skeleton === true);
	let hydrationError = $state<string | null>(null);
	let refreshError = $state(false);
	let workspaceActive = true;
	let hydrationPromise = Promise.resolve();
	let taskPageLoad: Promise<void> | null = null;

	let project = $state.raw<Project>(projectFromPageData(initialData));
	let tasks = $state.raw<Task[]>(
		initialData.skeleton ? [] : ((initialData.tasks ?? []) as Task[])
	);
	let tasksCoverage = $state.raw<ProjectTasksCoverage>(coverageFromPageData(initialData));
	let documents = $state.raw<Document[]>(
		initialData.skeleton ? [] : ((initialData.documents ?? []) as Document[])
	);
	let goals = $state.raw<Goal[]>(
		initialData.skeleton ? [] : ((initialData.goals ?? []) as Goal[])
	);
	let milestones = $state.raw<Milestone[]>(
		initialData.skeleton ? [] : ((initialData.milestones ?? []) as Milestone[])
	);
	let plans = $state.raw<Plan[]>(
		initialData.skeleton ? [] : ((initialData.plans ?? []) as Plan[])
	);
	let risks = $state.raw<Risk[]>(
		initialData.skeleton ? [] : ((initialData.risks ?? []) as Risk[])
	);
	let events = $state.raw<OntoEventWithSync[]>(
		initialData.skeleton ? [] : ((initialData.events ?? []) as OntoEventWithSync[])
	);
	let contextDocument = $state.raw<Document | null>(
		initialData.skeleton ? null : ((initialData.context_document ?? null) as Document | null)
	);
	let family = $state.raw<ProjectFamilyV1 | null>(familyFromPageData(initialData));
	/** Header emoji; the picker updates it in place (page data loads it beside the skeleton). */
	let projectEmoji = $state.raw<ProjectEmoji | null>(
		'projectEmoji' in initialData ? (initialData.projectEmoji ?? null) : null
	);
	let familyRequest = 0;

	// Replaced whole, never edited in place, like every other collection on this page.
	let docTreeStructure = $state.raw<DocStructure | null>(null);
	let docTreeDocuments = $state.raw<Record<string, OntoDocument>>({});
	let docTreeUnlinked = $state.raw<OntoDocument[]>([]);
	let docTreeArchived = $state.raw<OntoDocument[]>([]);

	let showTaskCreateModal = $state(false);
	let editingTaskId = $state<string | null>(null);
	let showDocumentModal = $state(false);
	let activeDocumentId = $state<string | null>(null);
	let parentDocumentId = $state<string | null>(null);
	let showMoveDocumentModal = $state(false);
	let moveDocumentId = $state<string | null>(null);
	let moveDocumentTitle = $state('Document');
	let showArchiveDocumentModal = $state(false);
	let archiveDocumentId = $state<string | null>(null);
	let archiveDocumentTitle = $state('Document');
	let archiveDocumentHasChildren = $state(false);
	let archiveDocumentChildCount = $state(0);
	let createEntityKind = $state<WorkspaceCreateKind | null>(null);
	let editingEntity = $state<WorkspaceEditTarget | null>(null);
	let showGraphModal = $state(false);
	let optionsMenu = $state<ReturnType<typeof ProjectWorkspaceOptionsMenu> | null>(null);
	// The header shows the "right now" pill only while something is running. Quiet, its list
	// opens from the options menu, under the header's buttons.
	let liveWork = $state<ReturnType<typeof ProjectLiveWork> | null>(null);
	let liveWorkQuiet = $state(false);
	let actionsRow = $state<HTMLElement | null>(null);
	// Re-checks the header's Calendar button after the calendar is created, changed or removed.
	let calendarRefreshKey = $state(0);
	// Filled in by the header's Calendar button; the Activity tab reuses it.
	let projectCalendar = $state<ProjectCalendarSummary | null>(null);
	let showProjectBriefModal = $state(false);
	let showMemoryUpdateChatModal = $state(false);
	let selectedRecentChatSessionId = $state<string | null>(null);
	let isContextDocumentContentLoading = $state(false);
	let isCreatingStartHere = $state(false);
	let startHereRefreshRequest = 0;
	onDestroy(() => {
		startHereRefreshRequest += 1;
		workspaceActive = false;
		refreshQueue.dispose();
	});
	let showAllRisks = $state(false);
	let entityHistoryOwned = false;
	// Google calendar sign-in's return, handed to this card by the link that opened it.
	const calendarArrival = untrack(() =>
		embedded
			? takeCardArrival(initialData.projectId, ['calendar', 'success', 'connection', 'error'])
			: null
	);
	let entityClosePending = false;

	// ---------- Reader ----------

	type PanesApi = {
		open: (item: ReaderItem) => void;
		close: () => Promise<void>;
		handleKey: (event: KeyboardEvent) => boolean;
	};
	let panes = $state<PanesApi | null>(null);
	let readerItem = $state<ReaderItem | null>(null);
	let readerReload = $state(0);
	let readerChatOpen = $state(false);
	let readerChatScope = $state<ChatScope>('project');
	let showDoneTasks = $state(false);
	// Tasks as a board (columns by status) or a plain list; remembered on this device.
	// Structure tab: the outline (default), the task board, or the timeline; remembered here.
	let taskView = $state<TaskView>('outline');
	if (browser) {
		try {
			const saved = localStorage.getItem(TASK_VIEW_KEY);
			if (saved === 'board' || saved === 'timeline') taskView = saved;
		} catch {
			// Private mode: the outline is the default.
		}
	}
	function setTaskView(next: TaskView) {
		taskView = next;
		try {
			localStorage.setItem(TASK_VIEW_KEY, next);
		} catch {
			// Not remembered; still switched.
		}
	}
	// Phone = under 640px, the same line as this page's phone CSS (Team, status pill, tabs).
	const phoneQuery = new MediaQuery('max-width: 639px', false);
	const phone = $derived(phoneQuery.current);
	// The side-by-side reader needs 768px for a list and a doc; its CSS uses the same line.
	const readerNarrowQuery = new MediaQuery('max-width: 767px', false);
	/** Phones: the search box hides behind a magnifier in the tab row until tapped. */
	let phoneSearchOpen = $state(false);
	let searchRow = $state<HTMLElement | null>(null);

	async function openPhoneSearch() {
		if (phoneSearchOpen) {
			phoneSearchOpen = false;
			return;
		}
		phoneSearchOpen = true;
		await tick();
		searchRow?.querySelector<HTMLInputElement>('input')?.focus();
	}
	/** Wide screens read beside a list; the page then holds still and its panes scroll. */
	const readingWide = $derived(Boolean(readerItem) && !readerNarrowQuery.current);
	/** The item this member has open, so teammates see "looking at …" on their side. */
	const liveViewing = $derived(
		readerItem
			? { type: readerItem.kind, id: readerItem.id }
			: editingEntity && editingEntity.kind !== 'project'
				? { type: editingEntity.kind, id: editingEntity.entityId }
				: null
	);
	// Tabs opened so far in this view (plain closure memory; see the panels in the markup).
	// The first render shows the default tab before the URL's `?view=` is read; that
	// placeholder is not remembered, so a link straight to Docs does not keep Overview built.
	const openedTabs = new Set<WorkspaceTab>();
	let urlViewApplied = $state(false);
	const tabBuilt = $derived.by(() => {
		if (urlViewApplied) openedTabs.add(activeTab);
		const built = (tab: WorkspaceTab) => tab === activeTab || openedTabs.has(tab);
		return { work: built('work'), overview: built('overview'), docs: built('docs') };
	});
	const readerHasList = $derived(activeTab === 'docs' || activeTab === 'work');

	// A task changed in the reader keeps its row until the reader moves off tasks.
	const taskHold = new TaskHold();
	// The Structure tab reads its own tree; it reads again when these records change here.
	const structureRefreshKey = $derived([tasks, goals, plans, milestones]);
	const taskGroups = $derived(groupTasksForReader(withoutRemoved(tasks), taskHold.held));
	const docOrder = $derived.by(() => {
		const ids: string[] = [];
		const walk = (nodes: { id: string; children?: unknown[] }[]) => {
			for (const node of nodes) {
				ids.push(node.id);
				walk((node.children ?? []) as { id: string; children?: unknown[] }[]);
			}
		};
		walk(
			treeWithoutRemoved(
				(docTreeStructure?.root ?? []) as { id: string; children?: { id: string }[] }[]
			) as { id: string; children?: unknown[] }[]
		);
		return ids;
	});

	// Milestones walk by date (undated last), as the Structure's timeline reads them.
	const milestoneOrder = $derived(
		withoutRemoved(milestones)
			.filter((milestone) => !milestone.deleted_at)
			.sort((a, b) => (a.due_at ?? '\uffff').localeCompare(b.due_at ?? '\uffff'))
			.map((milestone) => milestone.id)
	);

	function readerOrder(kind: ReaderKind): string[] {
		if (kind === 'document') return docOrder;
		if (kind === 'task') return taskReaderOrder(taskGroups, showDoneTasks);
		if (kind === 'plan')
			return withoutRemoved(plans)
				.filter((plan) => !plan.deleted_at)
				.map((plan) => plan.id);
		if (kind === 'milestone') return milestoneOrder;
		return activeGoals.map((goal) => goal.id);
	}

	function readerTitle(item: ReaderItem): string {
		if (item.kind === 'document') {
			return (
				docTreeDocuments[item.id]?.title ??
				documents.find((document) => document.id === item.id)?.title ??
				''
			);
		}
		if (item.kind === 'task') return tasks.find((task) => task.id === item.id)?.title ?? '';
		if (item.kind === 'plan') return plans.find((plan) => plan.id === item.id)?.name ?? '';
		if (item.kind === 'milestone')
			return milestones.find((milestone) => milestone.id === item.id)?.title ?? '';
		return goals.find((goal) => goal.id === item.id)?.name ?? '';
	}

	// The reader announces its own changes so the lists catch up; it already shows
	// them (or reads the item again itself), so that announcement must not reload it.
	let readerAnnouncing = false;
	$effect(() => {
		if (readerItem?.kind !== 'task') untrack(() => taskHold.release());
	});
	function readerTaskState(id: string, _state: string, previous: string) {
		taskHold.change(id, previous);
		readerChanged();
	}

	function readerChanged() {
		readerAnnouncing = true;
		try {
			if (readerItem) refreshEntity(readerItem.kind, readerItem.id);
			else void refreshProject();
		} finally {
			readerAnnouncing = false;
		}
	}

	// The page holds still while reading on wide screens: the panes fill the window
	// below the header and scroll on their own. Where the page was is restored after.
	let readerHost = $state<HTMLElement | null>(null);
	let readerHostTop = $state(0);
	let scrollBeforeReading = 0;
	let wasReadingWide = false;
	$effect(() => {
		const wide = readingWide;
		untrack(() => {
			if (wide === wasReadingWide) return;
			wasReadingWide = wide;
			if (wide) {
				scrollBeforeReading = window.scrollY;
				window.scrollTo({ top: 0 });
				void tick().then(() => {
					readerHostTop = Math.max(0, readerHost?.getBoundingClientRect().top ?? 0);
				});
			} else {
				const restore = scrollBeforeReading;
				void tick().then(() => window.scrollTo({ top: restore }));
			}
		});
	});

	function readerKeydown(event: KeyboardEvent) {
		if (embedded || event.defaultPrevented) return;
		// A modal over the reader keeps its own keys.
		if (document.querySelector('[role="dialog"]')) return;
		if (handleKey(event)) event.preventDefault();
	}

	/** Opens the chat pane about this project (the card's bolt button). */
	export function openChat() {
		readerChatScope = 'project';
		readerChatOpen = true;
	}

	/** The reader's and chat's keys (Escape, J/K…); the card calls this before its own. */
	export function handleKey(event: KeyboardEvent): boolean {
		// Organize or Consolidate in place of the tabs: Escape asks it to close; its own keys
		// stay its own.
		if (tool) {
			if (event.key !== 'Escape') return false;
			toolPanel?.requestClose();
			return true;
		}
		if (!readerItem && !readerChatOpen) return false;
		return panes?.handleKey(event) ?? false;
	}

	// ---------- Organize and Consolidate in a card (they were pages once) ----------

	let tool = $state.raw<ProjectTool | null>(null);
	let toolPanel = $state<ReturnType<typeof ProjectToolPanel> | null>(null);
	/** The desktop depth of the history entry the open tool pushed; null when none. */
	let toolEntry: number | null = null;

	function openTool(next: ProjectTool) {
		if (!embedded) return;
		if (tool && toolPanel?.blocksLeave()) return;
		const readerPushed = Boolean(readerItem) && page.state.desktopPeekPushed === true;
		if (readerItem) embedded.onCloseItem();
		tool = next;
		// Closing a reader that pushed its entry steps history back, later: push the tool's
		// entry once that lands, or the step would land past it and close the tool.
		if (readerPushed)
			window.addEventListener('popstate', () => setTimeout(pushToolEntry), { once: true });
		else pushToolEntry();
	}

	function pushToolEntry() {
		if (!tool || toolEntry !== null) return;
		const depth = (page.state.desktopDepth ?? 0) + 1;
		pushState('', { ...page.state, cardTool: true, desktopDepth: depth });
		toolEntry = depth;
	}

	/** The desktop's link opener hands this open project a link's extras. */
	export function arrive(params: URLSearchParams) {
		applyArrivalParams(params);
		if (params.get('share') === '1') pendingShareOpen = true;
		if (params.get('tour') === '1') pendingTour = 'now';
	}

	// Going home, another project, a tab: Organize's planned moves are asked about first.
	$effect(() => {
		if (!embedded || !tool) return;
		return setCardLeaveGuard(() => toolPanel?.blocksLeave() ?? false);
	});

	function closeTool() {
		tool = null;
		const mine =
			toolEntry !== null &&
			page.state.cardTool === true &&
			page.state.desktopDepth === toolEntry;
		toolEntry = null;
		if (mine) history.back();
	}

	// Back from the tool's entry closes it; the card stays.
	$effect(() => {
		if (!embedded) return;
		const marked = page.state.cardTool === true;
		untrack(() => {
			if (marked || toolEntry === null) return;
			if (toolPanel?.hasPendingWork()) {
				// Back can't be cancelled: put the entry back and ask about the planned moves.
				const depth = (page.state.desktopDepth ?? 0) + 1;
				pushState('', { ...page.state, cardTool: true, desktopDepth: depth });
				toolEntry = depth;
				toolPanel.requestClose();
				return;
			}
			toolEntry = null;
			tool = null;
		});
	});

	// ---------- Editors in a card (Back closes the editor, not the card) ----------

	/** The desktop depth of the history entry an open editor pushed; null when none. */
	let editorEntry: number | null = null;

	function pushEditorEntry() {
		if (!embedded || editorEntry !== null) return;
		const depth = (page.state.desktopDepth ?? 0) + 1;
		pushState('', { ...page.state, cardEditor: true, desktopDepth: depth });
		editorEntry = depth;
	}

	function closeEmbeddedEditors() {
		editingEntity = null;
		showDocumentModal = false;
		activeDocumentId = null;
		parentDocumentId = null;
		editingTaskId = null;
	}

	// Back from an editor's entry: the editor closes, the card and its reader stay.
	$effect(() => {
		if (!embedded) return;
		const marked = page.state.cardEditor === true;
		untrack(() => {
			if (marked || editorEntry === null) return;
			editorEntry = null;
			closeEmbeddedEditors();
		});
	});

	// Nested projects went away while their tab showed (this project was nested under
	// another): show Overview rather than an empty card.
	$effect(() => {
		if (activeTab === 'nested' && !nested) untrack(() => (activeTab = 'overview'));
	});

	// In a card, what the reader shows follows the desktop's reader (its URL and history).
	$effect(() => {
		if (!embedded) return;
		const next = embedded.reader;
		untrack(() => {
			if (next?.kind === readerItem?.kind && next?.id === readerItem?.id) return;
			// An item opened over Organize or Consolidate (search, a link): the reader lives
			// under the tabs, so the tool makes way, unless Organize has moves to ask about.
			if (next && tool) {
				if (toolPanel?.blocksLeave()) {
					embedded?.onCloseItem();
					return;
				}
				tool = null;
				toolEntry = null;
			}
			readerItem = next ? { kind: next.kind, id: next.id } : null;
		});
	});

	const access = $derived((data.access ?? DEFAULT_ACCESS) as Access);
	const canEdit = $derived(access.canEdit);

	const workspaceReady = $derived(!isHydrating && !hydrationError);

	// A parent's shared doc opened from this project's shelf edits the parent's copy.
	const inheritedDocument = $derived(
		activeDocumentId && family?.parent
			? (family.shelf.find((document) => document.id === activeDocumentId) ?? null)
			: null
	);
	// Same pin as the doc tree: a hub's "Shared with sub-projects" folder stays put.
	const sharedFolderId = $derived(
		(family?.child_count ?? 0) > 0 ? (family?.own_shared_folder_document_id ?? null) : null
	);
	const documentInheritance = $derived<DocumentInheritance | null>(
		inheritedDocument && family?.parent
			? {
					ownerProjectId: family.parent.id,
					ownerName: family.parent.name || 'the parent project',
					sharedWithCount: family.parent.child_count,
					canEditOwner: family.parent.can_write,
					inheritedIntoProjectId: project.id,
					canCopy: canEdit
				}
			: null
	);

	const activeGoals = $derived(
		withoutRemoved(goals).filter(
			(goal) => !goal.deleted_at && !['achieved', 'abandoned'].includes(goal.state_key)
		)
	);
	const activePlans = $derived(
		plans.filter((plan) => !plan.deleted_at && plan.state_key !== 'completed')
	);
	const openRisks = $derived(
		risks.filter(
			(risk) => !risk.deleted_at && !['mitigated', 'closed'].includes(risk.state_key)
		)
	);
	const upcomingMilestones = $derived.by(() => {
		const now = Date.now();
		return milestones
			.filter((milestone) => {
				if (milestone.deleted_at || milestone.state_key === 'completed') return false;
				const due = milestone.due_at
					? Date.parse(milestone.due_at)
					: Number.POSITIVE_INFINITY;
				return !Number.isFinite(due) || due >= now - 86_400_000;
			})
			.slice()
			.sort((a, b) => {
				const aDue = a.due_at ? Date.parse(a.due_at) : Number.POSITIVE_INFINITY;
				const bDue = b.due_at ? Date.parse(b.due_at) : Number.POSITIVE_INFINITY;
				return aDue - bDue;
			});
	});
	const visibleRisks = $derived(showAllRisks ? openRisks : openRisks.slice(0, 5));

	// A section shows up only when it has something to say: empty cards are hidden and
	// one "+ Add" menu replaces the per-card Add buttons.
	const showDirection = $derived(activeGoals.length > 0 || activePlans.length > 0);
	const showRisksCard = $derived(openRisks.length > 0);
	const showOverviewAside = $derived(showRisksCard);

	// Nothing to track yet: Overview asks for the first task instead of showing zeros.
	const emptyProject = $derived(
		isEmptyProject({
			taskTotal: tasksCoverage.total,
			taskCount: tasks.length,
			goals,
			plans,
			milestones,
			risks,
			childProjectCount: family?.child_count ?? 0
		})
	);
	/** Overview and Docs carry a search row (and the add button beside it). */
	const hasSearchRow = $derived(
		(activeTab === 'docs' || (activeTab === 'overview' && !(workspaceReady && emptyProject))) &&
			!hydrationError &&
			!readingWide
	);
	// On Overview, Share sits in the Team section next to the people it is about.
	const shareInTeamSection = $derived(
		activeTab === 'overview' &&
			!hydrationError &&
			!readingWide &&
			!(workspaceReady && emptyProject)
	);

	const emptyProjectDocuments = $derived.by(() => {
		// `documents` can list a doc twice (tree and unlinked), so keep the first of each.
		const seen = new Set<string>();
		const list: Array<{ id: string; title: string | null }> = [];
		for (const document of documents) {
			if (document.deleted_at || document.state_key === 'archived') continue;
			if (seen.has(document.id)) continue;
			seen.add(document.id);
			list.push({ id: document.id, title: document.title });
		}
		return list;
	});

	// The user's own words come from the project's thinking log, which keeps what they
	// said in project chats close to verbatim. The page loads documents without their
	// text, so the log is read once (a plain document read, no model call) and only
	// while the empty screen is showing.
	const thinkingLogDocumentId = $derived(
		documents.find(
			(document) => document.type_key === THINKING_LOG_TYPE_KEY && !document.deleted_at
		)?.id ?? null
	);
	let firstWords = $state<{ documentId: string; text: string | null } | null>(null);
	let firstWordsLoadingId = $state<string | null>(null);
	const emptyProjectQuote = $derived(
		firstWords && firstWords.documentId === thinkingLogDocumentId ? firstWords.text : null
	);
	$effect(() => {
		const documentId = thinkingLogDocumentId;
		if (!emptyProject || !documentId || !workspaceReady) return;
		untrack(() => {
			if (firstWords?.documentId === documentId || firstWordsLoadingId === documentId) return;
			void loadFirstWords(documentId);
		});
	});

	async function loadFirstWords(documentId: string) {
		firstWordsLoadingId = documentId;
		try {
			const log = await fetchProjectDocument(documentId);
			if (!workspaceActive) return;
			firstWords = { documentId, text: firstThinkingLogWords(log.content) };
		} catch (error) {
			console.warn('[Project workspace] Failed to read the thinking log', error);
			if (workspaceActive) firstWords = { documentId, text: null };
		} finally {
			if (firstWordsLoadingId === documentId) firstWordsLoadingId = null;
		}
	}

	/** The empty screen's one question: its answer becomes a real task in this project. */
	async function createFirstTask(title: string) {
		const task = await createProjectTask({ projectId: project.id, title });
		trackLoopEvent('first_task_added', 'project', {
			project_id: project.id,
			task_id: task.id,
			source: 'empty_project'
		});
		refreshEntity('task', task.id, 'create');
		// Hold the form until the task is on the page, so the screen swaps in one step.
		await refreshQueue.whenIdle();
		// A failed refresh still settles the queue. The task is saved, so put it on the page
		// ourselves; otherwise the empty screen stays and invites typing it in again.
		if (!workspaceActive || tasksCoverage.total > 0 || tasks.some(({ id }) => id === task.id))
			return;
		const withFirst = [task, ...tasks];
		tasks = withFirst;
		tasksCoverage = createCompleteProjectTasksCoverage(withFirst);
	}

	function openProjectChat() {
		trackLoopEvent('loop_chat_opened', 'project', {
			project_id: project.id,
			source: 'empty_project'
		});
		readerChatScope = 'project';
		readerChatOpen = true;
	}

	let emptyProjectShownFor: string | null = null;
	$effect(() => {
		if (activeTab !== 'overview' || !emptyProject || !workspaceReady) return;
		if (emptyProjectShownFor === project.id) return;
		emptyProjectShownFor = project.id;
		trackLoopEvent('empty_project_shown', 'project', {
			project_id: project.id,
			document_count: emptyProjectDocuments.length,
			can_edit: canEdit
		});
	});

	function addFromOverview(kind: 'task' | WorkspaceCreateKind) {
		if (kind === 'task') showTaskCreateModal = true;
		else createWorkspaceEntity(kind);
	}
	const memorySourceUpdatedAt = $derived.by(() => {
		const times = [
			project,
			...tasks,
			...documents.filter((doc) => doc.id !== contextDocument?.id),
			...goals,
			...milestones,
			...plans,
			...risks
		]
			.map((record) => (record.updated_at ? Date.parse(record.updated_at) : NaN))
			.filter(Number.isFinite);
		return times.length ? new Date(Math.max(...times)).toISOString() : null;
	});

	function humanize(value: string | null | undefined): string {
		if (!value) return 'Unknown';
		return value
			.replace(/[._-]+/g, ' ')
			.replace(/\b\w/g, (character) => character.toUpperCase());
	}

	function formatDate(value: string | null | undefined, includeYear = false): string {
		if (!value) return 'No date';
		const date = new Date(value);
		if (Number.isNaN(date.getTime())) return 'No date';
		return date.toLocaleDateString(undefined, {
			month: 'short',
			day: 'numeric',
			...(includeYear ? { year: 'numeric' as const } : {})
		});
	}

	function seedDocumentTree() {
		const seed = buildDocumentSeed(project, documents);
		docTreeStructure = seed.structure;
		docTreeDocuments = seed.documents;
		docTreeArchived = seed.archived;
		docTreeUnlinked = seed.unlinked;
	}

	function applyFullData(fullData: ProjectFullData) {
		project = (fullData.project as Project) ?? project;
		tasks = (fullData.tasks ?? []) as Task[];
		tasksCoverage = fullData.tasks_coverage ?? createCompleteProjectTasksCoverage(tasks);
		documents = (fullData.documents ?? []) as Document[];
		goals = (fullData.goals ?? []) as Goal[];
		milestones = (fullData.milestones ?? []) as Milestone[];
		plans = (fullData.plans ?? []) as Plan[];
		risks = (fullData.risks ?? []) as Risk[];
		events = (fullData.events ?? []) as OntoEventWithSync[];
		contextDocument = (fullData.context_document ?? null) as Document | null;
		seedDocumentTree();
	}

	async function hydrateProject(retry = false) {
		if (!initialData.skeleton) {
			seedDocumentTree();
			isHydrating = false;
			return;
		}

		isHydrating = true;
		hydrationError = null;
		try {
			let fullData: ProjectFullData;
			if (retry) {
				fullData = await fetchProjectFullData(project.id, { profile: 'v2-initial' });
			} else {
				const result = await initialData.deferredFullData;
				if (!result.ok) throw new Error(result.error);
				fullData = result.data;
			}
			if (!workspaceActive) return;
			applyFullData(fullData);
			void hydrateContextDocument();
		} catch (error) {
			if (!workspaceActive) return;
			hydrationError =
				error instanceof Error ? error.message : 'Failed to load project workspace';
		} finally {
			if (workspaceActive) isHydrating = false;
		}
	}

	function retryHydration() {
		if (isHydrating || !workspaceActive) return;
		// The route's deferred promise is settled. Retry the endpoint and keep
		// mutation refreshes behind this request, just like initial hydration.
		hydrationPromise = hydrateProject(true);
	}

	async function hydrateContextDocument(force = false) {
		if (
			!contextDocument?.id ||
			(!force && contextDocument.content) ||
			isContextDocumentContentLoading
		) {
			return;
		}
		isContextDocumentContentLoading = true;
		try {
			const loaded = await fetchProjectDocument(contextDocument.id);
			if (contextDocument?.id === loaded.id) contextDocument = loaded;
		} catch (error) {
			console.warn('[Project workspace prototype] Failed to load project memory', error);
		} finally {
			isContextDocumentContentLoading = false;
		}
	}

	function applyMutationPatch(patch: ProjectMutationPatch) {
		if (patch.tasks) tasks = patch.tasks;
		if (patch.tasks_coverage) tasksCoverage = patch.tasks_coverage;
		if (patch.goals) goals = patch.goals;
		if (patch.plans) plans = patch.plans;
		if (patch.milestones) milestones = patch.milestones;
		if (patch.risks) risks = patch.risks;
		if (patch.events) events = patch.events;
		if (patch.documentTree) handleDocTreeDataLoaded(patch.documentTree);
		if ('context_document' in patch) contextDocument = patch.context_document ?? null;
	}

	const refreshQueue = createProjectRefreshQueue(
		async (summaries) => {
			await hydrationPromise;
			while (taskPageLoad) await taskPageLoad;
			if (!workspaceActive) return;
			const mutations =
				summaries && !hydrationError
					? collectProjectMutations(project.id, summaries)
					: null;
			const previousRefresh = contextDocument?.content
				? (parseStartHereStatusRegion(contextDocument.content)?.refreshedAt ?? null)
				: null;
			if (mutations) {
				if (!mutations.length) return;
				const patch = await fetchProjectMutationPatch(project.id, mutations, {
					project,
					tasks,
					tasks_coverage: tasksCoverage,
					documents,
					goals,
					plans,
					milestones,
					risks,
					events,
					context_document: contextDocument
				});
				if (!workspaceActive) return;
				applyMutationPatch(patch);
			} else {
				const fullData = await fetchProjectFullData(project.id, { profile: 'v2-initial' });
				if (!workspaceActive) return;
				applyFullData(fullData);
				hydrationError = null;
				void hydrateContextDocument();
			}
			// Only a change from outside this page (a chat closing, an agent run) can have
			// queued a Project memory refresh on the server. After the page's own edits there
			// is nothing to wait for, and waiting means six reads of the page's largest record.
			if (summaries?.some((summary) => !ownEdits.has(summary)) && contextDocument)
				void recheckStartHereAfterSnapshot(contextDocument, previousRefresh);
			refreshError = false;
		},
		(error) => {
			console.warn('[Project workspace] Failed to refresh changed data', error);
			if (workspaceActive) refreshError = true;
		}
	);

	function refreshProject() {
		return refreshQueue.enqueue();
	}

	async function refreshFamily() {
		const request = ++familyRequest;
		try {
			const next = await fetchProjectFamily(project.id);
			if (!workspaceActive || request !== familyRequest) return;
			family = next;
		} catch (error) {
			console.warn('[Project workspace] Failed to refresh related projects', error);
		}
	}

	async function copyInheritedDocumentHere(documentId: string) {
		try {
			const copied = await copyInheritedDocument(project.id, documentId);
			toastService.success(`Copied “${copied.title}” into this project`, {
				action: { label: 'Open', onClick: () => openEntity('document', copied.id) }
			});
			void refreshEntity('document', copied.id, 'create');
		} catch (error) {
			toastService.error(error instanceof Error ? error.message : 'Failed to copy document');
		}
	}

	// "Copy here" from inside the shared doc: keep working in this project's copy.
	function handleInheritedCopyFromModal(copied: CopiedDocument) {
		void refreshEntity('document', copied.id, 'create');
		openEntity('document', copied.id);
	}

	/** Change receipts this page published for its own edits (board, reader, modals). */
	const ownEdits = new WeakSet<DataMutationSummary>();

	function refreshEntity(
		entityKind: DataMutation['entityKind'],
		entityId: string | null,
		operation: DataMutation['operation'] = 'update'
	) {
		const summary: DataMutationSummary = {
			hasChanges: true,
			totalMutations: 1,
			affectedProjectIds: [project.id],
			hasMessagesSent: false,
			mutations: [{ entityKind, entityId, operation, projectIds: [project.id] }]
		};
		ownEdits.add(summary);
		notifyDataMutation(summary);
	}

	/** Whether a change could have touched the item open in the reader. */
	function mutationTouchesReaderItem(summary: DataMutationSummary, item: ReaderItem): boolean {
		const mutations = summary.mutations;
		// No list, or a write with no id: the scope is unknown, so assume it did.
		if (!mutations?.length) return true;
		return mutations.some((mutation) => !mutation.entityId || mutation.entityId === item.id);
	}

	function selectTab(tab: WorkspaceTab, updateUrl = true) {
		// A new tab shows its own content: the reader closes with the switch.
		const closingReader = Boolean(readerItem) && tab !== activeTab;
		if (embedded) {
			if (tool) {
				if (toolPanel?.blocksLeave()) return;
				closeTool();
			}
			if (closingReader) embedded.onCloseItem();
			activeTab = tab;
			return;
		}
		if (closingReader) {
			resetEntityEditors();
			entityHistoryOwned = false;
		}
		activeTab = tab;
		const tabIndex = TAB_ORDER.indexOf(tab);
		void tick().then(() => {
			tabButtons[tabIndex]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
		});
		if (!browser || (!updateUrl && !closingReader)) return;
		const url = new URL(window.location.href);
		url.searchParams.set('view', tab);
		if (closingReader) {
			url.searchParams.delete('entity');
			url.searchParams.delete('entity_id');
			url.searchParams.delete('id');
		}
		replaceState(resolve(`${url.pathname}${url.search}${url.hash}` as `/projects/${string}`), {
			...page.state
		});
	}

	function focusTab(index: number) {
		tabButtons[index]?.focus();
	}

	function handleTabKeydown(event: KeyboardEvent, index: number) {
		handleRovingTabKeydown(
			event,
			index,
			TAB_ORDER.length,
			(nextIndex) => selectTab(TAB_ORDER[nextIndex]!),
			focusTab
		);
	}

	function openProjectBrief() {
		showProjectBriefModal = true;
		void hydrateContextDocument(true);
	}

	function openStartHereFromMemory(documentId: string) {
		trackLoopEvent('start_here_opened', 'project', {
			project_id: project.id,
			document_id: documentId,
			source: 'memory_card'
		});
		openStartHereDocument(documentId);
	}

	function openStartHereDocument(documentId: string) {
		if (embedded) {
			openEntity('document', documentId);
			return;
		}
		void goto(
			resolve(buildRecordHref('document', documentId, project.id)! as `/projects/${string}`)
		);
	}

	function openMemoryUpdateChat() {
		trackLoopEvent('memory_update_started', 'project', { project_id: project.id });
		showMemoryUpdateChatModal = true;
	}

	function handleMemorySnapshotShown(info: {
		documentId: string;
		rendered: boolean;
		freshness: 'authored' | 'refreshed' | 'never';
	}) {
		trackLoopEvent('memory_snapshot_shown', 'project', {
			project_id: project.id,
			document_id: info.documentId,
			rendered: info.rendered,
			freshness: info.freshness
		});
	}

	function hasRenderedStartHereSnapshot(document: Document): boolean {
		return Boolean(
			document.content && parseStartHereStatusRegion(document.content)?.refreshedAt
		);
	}

	async function recheckStartHereAfterSnapshot(
		seedDocument: Document,
		afterRefresh?: string | null
	) {
		if (afterRefresh === undefined && hasRenderedStartHereSnapshot(seedDocument)) return;
		const request = ++startHereRefreshRequest;

		const delays =
			afterRefresh === undefined
				? START_HERE_REFRESH_RECHECK_DELAYS_MS
				: [1000, 3000, 6000, 10000, 15000, 25000];
		for (const delayMs of delays) {
			await new Promise((resolveDelay) => setTimeout(resolveDelay, delayMs));
			if (request !== startHereRefreshRequest || contextDocument?.id !== seedDocument.id)
				return;

			try {
				const refreshed = await fetchProjectDocument(seedDocument.id);
				if (!hasRenderedStartHereSnapshot(refreshed)) continue;
				const refreshedAt = parseStartHereStatusRegion(refreshed.content!)?.refreshedAt;
				if (
					afterRefresh &&
					(!refreshedAt || Date.parse(refreshedAt) <= Date.parse(afterRefresh))
				)
					continue;
				contextDocument = refreshed;
				return;
			} catch {
				// Best-effort hydration. The canonical document already exists and a
				// normal project refresh remains the durable fallback.
			}
		}
	}

	async function createStartHere() {
		if (isCreatingStartHere || contextDocument) return;
		isCreatingStartHere = true;
		trackLoopEvent('start_here_recovery_started', 'project', { project_id: project.id });
		try {
			const recovery = await recoverProjectStartHere(project.id);
			contextDocument = recovery.document;
			trackLoopEvent('start_here_recovery_completed', 'project', {
				project_id: project.id,
				document_id: contextDocument.id,
				created: recovery.created,
				refresh_queued: recovery.refreshQueued
			});
			if (recovery.created && recovery.versionRecorded === false) {
				toastService.warning(
					'Project memory was created, but its first history version needs attention.'
				);
			} else if (recovery.refreshQueued) {
				toastService.success(
					recovery.created
						? 'Project memory created. Its live status is refreshing.'
						: 'Project memory found. Its live status is refreshing.'
				);
			} else {
				toastService.warning(
					recovery.created
						? 'Project memory was created, but its live refresh is delayed.'
						: 'Project memory was found, but its live refresh is delayed.'
				);
			}
			if (recovery.refreshQueued) void recheckStartHereAfterSnapshot(recovery.document);
		} catch (error) {
			toastService.error(
				error instanceof Error ? error.message : 'Failed to create project memory'
			);
		} finally {
			isCreatingStartHere = false;
		}
	}

	function openRecentChat(sessionId: string) {
		selectedRecentChatSessionId = sessionId;
	}

	function closeRecentChat() {
		selectedRecentChatSessionId = null;
	}

	function resetEntityEditors() {
		readerItem = null;
		editingTaskId = null;
		showDocumentModal = false;
		activeDocumentId = null;
		parentDocumentId = null;
		editingEntity = null;
	}

	function applyEntityAction(action: EntityOpenAction) {
		resetEntityEditors();
		switch (action.kind) {
			case 'task':
			case 'goal':
			case 'plan':
			case 'milestone':
				readerItem = { kind: action.kind, id: action.entityId };
				break;
			case 'document':
				// A parent's shared doc keeps its modal: it reads and saves in the parent.
				if (family?.parent && family.shelf.some((doc) => doc.id === action.entityId)) {
					activeDocumentId = action.entityId;
					showDocumentModal = true;
				} else {
					readerItem = { kind: 'document', id: action.entityId };
				}
				break;
			case 'risk':
			case 'event':
			case 'project':
				editingEntity = action;
				break;
		}
	}

	const READER_KINDS: readonly string[] = ['document', 'task', 'goal', 'plan', 'milestone'];

	function openEntity(entityType: string, entityId: string) {
		const resolution = resolveEntityOpenAction(entityType, entityId);
		if (resolution.result !== 'opened') {
			const message =
				resolution.result === 'unsupported'
					? `No workspace editor is available for ${entityType}.`
					: `Unknown project entity type: ${entityType}.`;
			console.info(message);
			return;
		}

		// Docs, tasks, goals, plans and milestones open in the reader, which reads a task's
		// docs with it.
		prepareEntityModalData(resolution.action.kind, resolution.action.entityId, {
			withTaskDocuments: true
		});
		if (!READER_KINDS.includes(resolution.action.kind)) {
			void preloadProjectEntityModal(resolution.action.kind).catch((error) => {
				console.warn('[Project workspace] Failed to preload entity editor', error);
			});
		}
		entityClosePending = false;

		if (embedded) {
			const action = resolution.action;
			// A parent's shared doc keeps its modal: it reads and saves in the parent.
			const shelfDocument =
				action.kind === 'document' &&
				Boolean(family?.parent && family.shelf.some((doc) => doc.id === action.entityId));
			if (
				(action.kind === 'task' ||
					action.kind === 'goal' ||
					action.kind === 'plan' ||
					action.kind === 'milestone' ||
					action.kind === 'document') &&
				!shelfDocument
			) {
				embedded.onOpenItem({ kind: action.kind, id: action.entityId });
				return;
			}
			// Editors open over whatever is being read, which stays put underneath, and take
			// a history entry so Back closes the editor rather than the card.
			if (shelfDocument) {
				activeDocumentId = action.entityId;
				showDocumentModal = true;
			} else {
				editingEntity = action as WorkspaceEditTarget;
			}
			pushEditorEntry();
			return;
		}

		if (browser) {
			// `page.url` can lag a same-tick tab replacement. The address bar is the
			// authoritative source here so opening a modal preserves the visible view.
			const url = new URL(window.location.href);
			const replacingExistingEntity = url.searchParams.has('entity');
			url.searchParams.set('entity', resolution.action.kind);
			url.searchParams.set('entity_id', resolution.action.entityId);
			url.searchParams.delete('id');
			if (replacingExistingEntity) {
				replaceState(
					resolve(`${url.pathname}${url.search}${url.hash}` as `/projects/${string}`),
					{
						...page.state
					}
				);
			} else {
				pushState(
					resolve(`${url.pathname}${url.search}${url.hash}` as `/projects/${string}`),
					{
						...page.state
					}
				);
				entityHistoryOwned = true;
			}
		}

		applyEntityAction(resolution.action);
	}

	function closeEntityEditor() {
		if (embedded) {
			// A modal closes first; the reader under it stays until it is closed itself.
			if (editingEntity || showDocumentModal || editingTaskId) {
				closeEmbeddedEditors();
				// Step back off the editor's own entry, if it is still the one showing.
				const mine =
					editorEntry !== null &&
					page.state.cardEditor === true &&
					page.state.desktopDepth === editorEntry;
				editorEntry = null;
				if (mine) history.back();
				return;
			}
			if (readerItem) embedded.onCloseItem();
			return;
		}
		if (entityClosePending) return;
		entityClosePending = true;
		resetEntityEditors();
		if (!browser) {
			entityClosePending = false;
			return;
		}

		if (entityHistoryOwned) {
			entityHistoryOwned = false;
			window.history.back();
			return;
		}

		const url = new URL(window.location.href);
		if (url.searchParams.has('entity') || url.searchParams.has('entity_id')) {
			url.searchParams.delete('entity');
			url.searchParams.delete('entity_id');
			url.searchParams.delete('id');
			replaceState(
				resolve(`${url.pathname}${url.search}${url.hash}` as `/projects/${string}`),
				{
					...page.state
				}
			);
		}
		queueMicrotask(() => {
			entityClosePending = false;
		});
	}

	function syncWorkspaceFromUrl(url: URL) {
		entityClosePending = false;
		const requestedView = url.searchParams.get('view');
		if (requestedView && TAB_ORDER.includes(requestedView as WorkspaceTab)) {
			activeTab = requestedView as WorkspaceTab;
		}

		const entityType = url.searchParams.get('entity');
		const entityId = url.searchParams.get('entity_id') ?? url.searchParams.get('id');
		if (!entityType || !entityId) {
			resetEntityEditors();
			entityHistoryOwned = false;
			return;
		}

		resetEntityEditors();
		const resolution = resolveEntityOpenAction(entityType, entityId);
		if (resolution.result === 'opened') {
			applyEntityAction(resolution.action);
		}
		entityHistoryOwned = false;
	}

	/**
	 * In a card, links forwarded from the old project page carry `?view=` (a tab) and
	 * `?entity=plan|milestone|risk|event&entity_id=` (an editor). They apply once, on
	 * opening (see card-arrival.ts).
	 */
	function applyArrivalParams(params: URLSearchParams) {
		const view = params.get('view');
		const entityType = params.get('entity');
		const entityId = params.get('entity_id') ?? params.get('id');
		if (view && TAB_ORDER.includes(view as WorkspaceTab)) activeTab = view as WorkspaceTab;
		if (entityType && entityId) openEntity(entityType, entityId);
		// Organize or Consolidate, forwarded from their old pages.
		const toolKind = params.get('tool');
		const runId = params.get('run');
		if (toolKind === 'consolidate' && runId) openTool({ kind: 'consolidate', runId });
		else if (toolKind === 'organize')
			openTool({
				kind: 'organize',
				withId: params.get('with'),
				ref: params.get('ref'),
				history: params.get('history') === '1'
			});
	}

	function handleWorkspacePopState() {
		if (!browser || embedded) return;
		syncWorkspaceFromUrl(new URL(window.location.href));
	}

	function createWorkspaceEntity(kind: WorkspaceCreateKind) {
		createEntityKind = kind;
	}

	function handleWorkspaceEntityCreated(kind: WorkspaceCreateKind, entityId: string) {
		createEntityKind = null;
		void refreshEntity(kind, entityId, 'create');
		openEntity(kind, entityId);
	}

	// Refresh only. Editors also report mutations that keep them open (image
	// uploads, nested entity edits); closing here dropped unsaved form edits.
	// Save and delete paths call onClose themselves, which closes the editor.
	function handleWorkspaceEntityMutated(operation?: 'update') {
		const target = editingEntity;
		if (target && operation) refreshEntity(target.kind, target.entityId, operation);
		else void refreshProject();
	}

	function createDocument(parentId: string | null = null) {
		activeDocumentId = null;
		parentDocumentId = parentId;
		showDocumentModal = true;
	}

	function documentTitle(documentId: string): string {
		return (
			docTreeDocuments[documentId]?.title ??
			docTreeUnlinked.find((document) => document.id === documentId)?.title ??
			docTreeArchived.find((document) => document.id === documentId)?.title ??
			'Document'
		);
	}

	function moveDocument(documentId: string) {
		moveDocumentId = documentId;
		moveDocumentTitle = documentTitle(documentId);
		showMoveDocumentModal = true;
	}

	function archiveDocument(documentId: string, hasChildren: boolean) {
		archiveDocumentId = documentId;
		archiveDocumentTitle = documentTitle(documentId);
		archiveDocumentHasChildren = hasChildren;
		archiveDocumentChildCount = 0;

		if (hasChildren && docTreeStructure) {
			type TreeNode = { id: string; children?: TreeNode[] };
			const countChildren = (nodes: TreeNode[]): number => {
				for (const node of nodes) {
					if (node.id === documentId) return node.children?.length ?? 0;
					const nestedCount = node.children ? countChildren(node.children) : 0;
					if (nestedCount > 0) return nestedCount;
				}
				return 0;
			};
			archiveDocumentChildCount = countChildren(docTreeStructure.root);
		}

		showArchiveDocumentModal = true;
	}

	function closeMoveDocumentModal() {
		showMoveDocumentModal = false;
		moveDocumentId = null;
	}

	function closeArchiveDocumentModal() {
		showArchiveDocumentModal = false;
		archiveDocumentId = null;
	}

	async function confirmMoveDocument(newParentId: string | null) {
		if (!moveDocumentId) return;
		try {
			await moveProjectDocument({
				projectId: project.id,
				documentId: moveDocumentId,
				newParentId,
				newPosition: 0
			});
			toastService.success('Document moved');
			void refreshEntity('document', moveDocumentId, 'move');
		} catch (error) {
			toastService.error(error instanceof Error ? error.message : 'Failed to move document');
		} finally {
			closeMoveDocumentModal();
		}
	}

	async function confirmArchiveDocument(
		mode: 'archive_children' | 'promote_children' | 'unlink_children'
	) {
		if (!archiveDocumentId) return;
		try {
			await archiveProjectDocument({ documentId: archiveDocumentId, mode });
			toastService.success('Document archived');
			closeArchiveDocumentModal();
			void refreshEntity('document', archiveDocumentId, 'delete');
		} catch (error) {
			toastService.error(
				error instanceof Error ? error.message : 'Failed to archive document'
			);
		}
	}

	function closeDocumentModal() {
		closeEntityEditor();
	}

	function handleDocTreeDataLoaded(loaded: {
		structure: DocStructure;
		documents: Record<string, OntoDocument>;
		unlinked?: OntoDocument[];
		archived?: OntoDocument[];
	}) {
		docTreeStructure = loaded.structure;
		docTreeDocuments = loaded.documents;
		docTreeUnlinked = loaded.unlinked ?? [];
		docTreeArchived = loaded.archived ?? [];
		documents = [
			...Object.values(loaded.documents),
			...(loaded.unlinked ?? []),
			...(loaded.archived ?? [])
		] as unknown as Document[];
	}

	async function loadMoreTasks(bucket: ProjectActiveTaskBucketKey) {
		await refreshQueue.whenIdle();
		if (!workspaceActive) return;
		while (taskPageLoad) await taskPageLoad;
		if (!workspaceActive) return;
		taskPageLoad = loadTaskPage(bucket);
		try {
			await taskPageLoad;
		} finally {
			taskPageLoad = null;
		}
	}

	async function loadTaskPage(bucket: ProjectActiveTaskBucketKey) {
		const coverage = tasksCoverage.buckets[bucket];
		if (!coverage || coverage.complete) return;
		const page = await fetchProjectTaskBucket({
			projectId: project.id,
			bucket,
			offset: coverage.returned,
			limit: 20,
			asOf: tasksCoverage.as_of
		});
		const incomingIds = new Set(page.tasks.map((task) => task.id));
		tasks = [...tasks.filter((task) => !incomingIds.has(task.id)), ...page.tasks];
		const returned = coverage.returned + page.tasks.length;
		tasksCoverage = {
			...tasksCoverage,
			returned: Math.min(tasksCoverage.total, tasksCoverage.returned + page.tasks.length),
			complete: Object.entries(tasksCoverage.buckets).every(([key, value]) =>
				key === bucket ? !page.hasMore : value.complete
			),
			buckets: {
				...tasksCoverage.buckets,
				[bucket]: {
					...coverage,
					returned,
					complete: !page.hasMore
				}
			}
		};
	}

	// "Show me around": pointers over this screen for a first-time person. It starts once the
	// project has loaded and Overview (where the Team row is) is up.
	//   'now'    the ⋯ menu, the "Show me around" line, or a link with ?tour=1
	//   'first'  arriving from an invite: on its own, once per person. If they landed on
	//            something else (a task, another tab) it does not take over; the line on
	//            Overview offers it instead.
	// Leaving before the last stop keeps that line on Overview for two days (project-tour-state).
	let workspaceRoot = $state<HTMLElement | null>(null);
	let pendingTour = $state<'now' | 'first' | null>(null);
	let tourOn = $state(false);
	$effect(() => {
		if (!pendingTour || !workspaceReady || tool) return;
		const mode = pendingTour;
		pendingTour = null;
		if (mode === 'first') {
			if (projectTour.state.started_at) return;
			if (readerItem || activeTab !== 'overview') {
				projectTour.mark('started');
				return;
			}
		}
		if (activeTab !== 'overview') selectTab('overview');
		projectTour.mark('started');
		tourOn = true;
	});
	const tourOffer = $derived(!tourOn && projectTourOfferOpen(projectTour.state, new Date()));

	/** Starts the pointers over this project (`first`: only if this person never saw them). */
	export function startTour(mode: 'now' | 'first' = 'now') {
		pendingTour = mode;
	}

	function endTour(finished: boolean) {
		tourOn = false;
		if (finished) projectTour.mark('finished');
	}

	// ?share=1 opens the Share window once the project's access has loaded.
	let pendingShareOpen = $state(false);
	$effect(() => {
		if (!pendingShareOpen || !optionsMenu || !access.canViewLogs) return;
		pendingShareOpen = false;
		optionsMenu.openCollaboration();
	});

	onMount(() => {
		if (embedded) {
			// The link that opened this card handed its one-time extras to it (the card's
			// address never carries them); ?share=1 opens Share once access has loaded.
			const arrival = takeCardArrival(initialData.projectId, [
				'view',
				'entity',
				'entity_id',
				'id',
				'share',
				'tour',
				'tool',
				'run',
				'with',
				'ref',
				'history'
			]);
			applyArrivalParams(arrival);
			pendingShareOpen = arrival.get('share') === '1';
			if (arrival.get('tour') === '1') pendingTour = 'now';
			urlViewApplied = true;
		} else {
			const startUrl = new URL(window.location.href);
			// ?share=1 (from Profile > People & agents) opens this project's Share window once.
			const openShare = startUrl.searchParams.get('share') === '1';
			startUrl.searchParams.delete('share');
			syncWorkspaceFromUrl(startUrl);
			urlViewApplied = true;
			if (openShare) {
				pendingShareOpen = true;
				void tick().then(() =>
					replaceState(
						resolve(
							`${startUrl.pathname}${startUrl.search}${startUrl.hash}` as `/projects/${string}`
						),
						{ ...page.state }
					)
				);
			}
		}
		hydrationPromise = hydrateProject();
		void freshness.refresh();
		// Ignore the store's initial value; only react to new completed mutations.
		let initial = true;
		const unsubscribe = dataMutationEvents.subscribe((event) => {
			if (initial) {
				initial = false;
				return;
			}
			if (!event || !mutationAffectsProject(event.summary, project.id)) return;
			// The open item reloads only for a change that could be about it: an agent
			// editing five other tasks is not a reason to fetch this one again.
			if (
				readerItem &&
				!readerAnnouncing &&
				mutationTouchesReaderItem(event.summary, readerItem)
			)
				readerReload += 1;
			void refreshQueue.enqueue(event.summary);
			freshness.scheduleRefresh();
		});
		// Project memory catches up after a real absence (another device or an agent
		// may have refreshed it), not on every alt-tab: it is the page's largest read.
		const stopReturnRefresh = onReturnAfterAway(() => void hydrateContextDocument(true));
		return () => {
			unsubscribe();
			stopReturnRefresh();
			freshness.destroy();
		};
	});
</script>

<svelte:window onpopstate={handleWorkspacePopState} onkeydown={readerKeydown} />

<svelte:head>
	<title>{project.name || 'Project'} · BuildOS</title>
	<meta
		name="description"
		content="A focused BuildOS project workspace for overview, tasks, documents, and activity."
	/>
</svelte:head>

<div
	bind:this={workspaceRoot}
	class={['text-foreground', embedded ? 'workspace-embedded' : 'min-h-screen bg-background']}
>
	<header
		class={[
			'border-b border-border bg-card',
			embedded ? 'rounded-t-2xl' : 'tx tx-frame tx-weak'
		]}
	>
		<div class="mx-auto max-w-7xl px-2 pt-2 sm:px-4 sm:pt-3 lg:px-6">
			<!-- Phones lay this out as a grid (see .head-row below): the buttons share the top
			     line with the crumb, so the name gets the full width under them. -->
			<div
				class="head-row flex min-w-0 items-center justify-between gap-2 pb-1.5 sm:gap-3 sm:pb-3"
			>
				<div class="head-left flex min-w-0 flex-1 items-center gap-1 sm:gap-2">
					<div class="head-left flex min-w-0 flex-1 items-center gap-2.5 sm:py-1">
						<!-- The Workspace's zoom flies the project's tile into this spot. -->
						<span
							class="head-emoji inline-flex flex-none"
							data-desk-tile={project.id}
							data-desk-tile-role="header"
						>
							<ProjectEmojiButton
								projectId={project.id}
								projectName={project.name || 'Untitled project'}
								emoji={projectEmoji}
								{canEdit}
								onChange={(next) => (projectEmoji = next)}
							/>
						</span>
						<div class="head-left min-w-0 flex-1">
							<div class="head-crumb min-w-0">
								{#if crumb}
									{@render crumb()}
								{:else}
									<ProjectBreadcrumb parent={family?.parent ?? null} />
								{/if}
							</div>
							<!-- Phones: the name gets the row (up to two lines) and the status pill
							     sits under it, instead of both fighting for one cut-off line. -->
							<div
								class="head-name flex min-w-0 items-center gap-2 max-sm:flex-wrap max-sm:gap-y-0"
							>
								<h1
									class="min-w-0 text-xl font-medium leading-tight text-foreground max-sm:line-clamp-2 max-sm:basis-full max-sm:text-lg sm:truncate sm:text-2xl"
									style:view-transition-name="project-title-{project.id}"
									style:view-transition-class="project-title"
								>
									{project.name || 'Untitled project'}
								</h1>
								<ProjectStatusPill
									projectId={project.id}
									stateKey={project.state_key}
									{canEdit}
									onChanged={() => refreshEntity('project', project.id)}
								/>
							</div>
							<p
								class="mt-1 hidden max-w-3xl truncate text-sm text-muted-foreground sm:block"
							>
								{project.description || 'No description yet'}
							</p>
						</div>
					</div>
				</div>

				<div
					bind:this={actionsRow}
					class="project-actions flex shrink-0 items-center gap-1"
					aria-label="Project actions"
				>
					{#if access.canViewLogs}
						<!-- Who is here and which agents are working, right now. -->
						<ErrorBoundary area="project-live-work" context={{ projectId: project.id }}>
							{#key project.id}
								<ProjectLiveWork
									bind:this={liveWork}
									bind:quietReachable={liveWorkQuiet}
									quietInMenu
									projectId={project.id}
									viewing={liveViewing}
									onOpenItem={(item) => openEntity(item.type, item.id)}
								/>
							{/key}
						</ErrorBoundary>
						<!-- Setting up the calendar is the owner's job; everyone opens it once it exists.
						     (An invited editor's biggest button was "Create project calendar", 2026-12-09.) -->
						<!-- Phones: hidden here (it still loads, for the ⋯ menu's Calendar item). -->
						<span class="calendar-key">
							<ProjectCalendarButton
								projectId={project.id}
								refreshKey={calendarRefreshKey}
								bind:calendar={projectCalendar}
								canEdit={access.canAdmin}
								onOpen={() => optionsMenu?.openCalendar()}
								onCreate={() => optionsMenu?.openCalendarSetup()}
							/>
						</span>
					{/if}
					{#if access.canViewLogs && !shareInTeamSection && !phone}
						<!-- Owners invite from here; other members see who is in the project.
						     On Overview this button sits in the Team section instead, and on
						     phones it is in the ⋯ menu (the header keeps to ⋯ and Chat). -->
						<Button
							variant="outline"
							size="sm"
							icon={access.canAdmin ? UserPlus : Users}
							class="max-sm:px-2"
							title={access.canAdmin
								? 'Share this project'
								: 'People in this project'}
							onclick={() => optionsMenu?.openCollaboration()}
						>
							<span class="hidden sm:inline"
								>{access.canAdmin ? 'Share' : 'People'}</span
							>
							<span class="sr-only sm:hidden"
								>{access.canAdmin
									? 'Share this project'
									: 'People in this project'}</span
							>
						</Button>
					{/if}
					<ProjectWorkspaceOptionsMenu
						bind:this={optionsMenu}
						onOpenOrganize={embedded
							? () =>
									openTool({
										kind: 'organize',
										withId: null,
										ref: null,
										history: false
									})
							: undefined}
						onOpenConsolidation={embedded
							? (runId) => openTool({ kind: 'consolidate', runId })
							: undefined}
						{project}
						{contextDocument}
						{canEdit}
						canAdmin={access.canAdmin}
						canOpenCollaboration={access.canViewLogs}
						canDeleteProject={access.isOwner}
						onProjectSaved={refreshProject}
						{family}
						onFamilyChanged={refreshFamily}
						onOpenBrief={openProjectBrief}
						onOpenGraph={() => (showGraphModal = true)}
						onStartTour={() => startTour()}
						shareInMenu={phone && access.canViewLogs && !shareInTeamSection
							? access.canAdmin
								? 'Share'
								: 'People'
							: null}
						calendarInMenu={phone && access.canViewLogs
							? projectCalendar
								? 'open'
								: access.canAdmin
									? 'create'
									: null
							: null}
						onOpenLiveWork={access.canViewLogs && liveWorkQuiet
							? () => actionsRow && liveWork?.openUnder(actionsRow)
							: undefined}
						onCalendarChanged={() => (calendarRefreshKey += 1)}
						{calendarArrival}
					/>
					{@render headerActions?.()}
				</div>
			</div>

			<div
				class="-mx-2 flex items-center border-t border-border/80 bg-background/45 px-2 sm:-mx-4 sm:px-4 lg:-mx-6 lg:px-6"
			>
				<nav
					class="workspace-tabs min-w-0 flex-1 overflow-x-auto"
					aria-label="Project workspace views"
				>
					<div
						class="workspace-tablist flex min-w-max gap-1"
						role="tablist"
						aria-orientation="horizontal"
					>
						{#each MAIN_TABS as tab, index (tab.id)}
							<button
								bind:this={tabButtons[index]}
								type="button"
								id="workspace-tab-{tab.id}"
								data-tour="tab-{tab.id}"
								role="tab"
								aria-selected={activeTab === tab.id}
								aria-controls="workspace-{tab.id}"
								tabindex={activeTab === tab.id ? 0 : -1}
								onclick={() => selectTab(tab.id)}
								onkeydown={(event) => handleTabKeydown(event, index)}
								class={[
									'workspace-tab',
									activeTab === tab.id && 'workspace-tab-active'
								]}
							>
								<tab.icon class="hidden h-4 w-4 sm:block" />
								{tab.label}
							</button>
						{/each}
						{#if nested}
							<!-- Sub-projects sit apart at the end of the row: they're other projects,
						     not part of this one's work. -->
							<span class="flex-1" aria-hidden="true"></span>
							<button
								bind:this={tabButtons[5]}
								type="button"
								id="workspace-tab-nested"
								role="tab"
								aria-selected={activeTab === 'nested'}
								aria-controls="workspace-nested"
								tabindex={activeTab === 'nested' ? 0 : -1}
								onclick={() => selectTab('nested')}
								onkeydown={(event) => handleTabKeydown(event, 5)}
								class="workspace-tab workspace-tab-side {activeTab === 'nested'
									? 'workspace-tab-active'
									: ''}"
							>
								<FolderTree class="hidden h-4 w-4 sm:block" />
								<span class="hidden sm:inline">Nested projects</span>
								<span class="sm:hidden">Nested</span>
								{#if nestedCount > 0}<span class="tab-count">{nestedCount}</span
									>{/if}
							</button>
						{/if}
					</div>
				</nav>
				{#if phone && hasSearchRow}
					<!-- Phones: search and add pinned at the end of the tabs, not a row of their own. -->
					<div class="tab-tools">
						<!-- focusInset: the tab row clips anything past its edges. -->
						<IconButton
							label={activeTab === 'docs'
								? 'Search documents'
								: 'Search goals, plans, milestones'}
							icon={Search}
							size="lg"
							focusInset
							aria-expanded={phoneSearchOpen}
							aria-controls="workspace-search"
							disabled={isHydrating}
							onclick={openPhoneSearch}
						/>
						{#if canEdit && activeTab === 'overview' && !isHydrating}
							<ProjectOverviewAddMenu onAdd={addFromOverview} quiet />
						{:else if canEdit && activeTab === 'docs'}
							<IconButton
								label="New document"
								icon={Plus}
								size="lg"
								focusInset
								onclick={() => createDocument()}
							/>
						{/if}
					</div>
				{/if}
			</div>
		</div>
	</header>

	{#if tool}
		<ErrorBoundary area="project-tool" context={{ projectId: project.id }}>
			{#key tool}
				<ProjectToolPanel
					bind:this={toolPanel}
					{tool}
					projectId={project.id}
					projectName={project.name || 'Project'}
					childIds={(family?.children ?? []).map((child) => child.id)}
					onClose={closeTool}
					onOpenTool={openTool}
				/>
			{/key}
		</ErrorBoundary>
	{/if}
	<main
		hidden={Boolean(tool)}
		class="mx-auto max-w-7xl px-2 sm:px-4 lg:px-6 {readingWide
			? 'py-3'
			: 'py-3 sm:py-5 lg:py-6'}"
	>
		{#if hydrationError}
			<Alert variant="error" title="The workspace did not finish loading" class="mb-4">
				<p>{hydrationError}</p>
				<Button variant="outline" size="sm" class="mt-3" onclick={retryHydration}>
					Try again
				</Button>
			</Alert>
		{/if}

		{#if refreshError}
			<Alert variant="error" class="mb-4">
				<div class="flex items-center justify-between gap-3">
					<p>Your changes were saved, but this view could not refresh.</p>
					<Button
						variant="outline"
						size="sm"
						onclick={() => {
							refreshError = false;
							void refreshQueue.retry();
						}}>Try again</Button
					>
				</div>
			</Alert>
		{/if}

		{#if tourOffer && activeTab === 'overview' && !tool}
			<!-- They left the tour before the end: it waits here for two days, then goes. -->
			<div class="tour-offer mb-3" role="note">
				<Compass class="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
				<!-- Grows to fill the row; below ~13rem the button drops to its own line. -->
				<span class="tour-offer-text text-sm">
					New to this screen? Four quick stops show where everything is.
				</span>
				<Button variant="outline" size="sm" onclick={() => startTour()}>
					Show me around
				</Button>
				<IconButton
					label="No thanks, hide this"
					icon={X}
					onclick={() => projectTour.mark('dismissed')}
				/>
			</div>
		{/if}

		{#if hasSearchRow && (!phone || phoneSearchOpen)}
			<div class="workspace-toolbar mb-3" id="workspace-search" bind:this={searchRow}>
				{#if isHydrating}
					<div
						class="h-11 flex-1 animate-pulse rounded-md bg-muted"
						aria-label="Loading project search"
					></div>
				{:else}
					<div class="min-w-0 flex-1">
						<ProjectEntitySearchCombobox
							projectId={project.id}
							scope={activeTab === 'docs' ? 'docs' : 'overview'}
							variant="toolbar"
							placeholder={activeTab === 'overview'
								? 'Search goals, plans, milestones'
								: 'Search documents'}
							onSelectEntity={(type, id) => openEntity(type, id)}
						/>
					</div>
				{/if}
				{#if phone}
					<!-- The + lives in the tab row on phones; here only a way to fold search away. -->
					<IconButton
						label="Close search"
						icon={X}
						size="lg"
						onclick={() => (phoneSearchOpen = false)}
					/>
				{:else if canEdit && activeTab === 'overview'}
					{#if !isHydrating}
						<ProjectOverviewAddMenu onAdd={addFromOverview} />
					{/if}
				{:else if canEdit && activeTab === 'docs'}
					<Button
						variant="outline"
						size="sm"
						icon={Plus}
						onclick={() => createDocument()}
					>
						<span class="hidden sm:inline">New document</span>
						<span class="sr-only sm:hidden">New document</span>
					</Button>
				{/if}
			</div>
		{/if}

		<div
			class="reader-host"
			class:reading={readingWide}
			bind:this={readerHost}
			style:--host-top="{readerHostTop}px"
		>
			<ReaderPanes
				bind:this={panes}
				pageLink={!embedded}
				bind:chatOpen={readerChatOpen}
				bind:chatScope={readerChatScope}
				projectId={project.id}
				projectName={project.name || 'Untitled project'}
				canWrite={canEdit}
				reader={readerItem}
				reloadKey={readerReload}
				hasList={readerHasList}
				order={readerOrder}
				titleOf={readerTitle}
				onOpenItem={(item) => openEntity(item.kind, item.id)}
				onCloseItem={closeEntityEditor}
				onChanged={readerChanged}
				onTaskState={readerTaskState}
				onMoveItem={embedded?.onMoveItem}
			>
				{#snippet list()}
					<!-- Work, Overview and Docs stay built once opened and are only hidden when another
					     tab shows, so the board's filters and archived column and the doc tree's open
					     folders survive a tab switch and nothing is rebuilt or refetched on the way back.
					     Activity and People are built on each visit: opening them is how they refresh. -->
					{#if tabBuilt.work}
						<div
							id="workspace-work"
							class="workspace-panel"
							hidden={activeTab !== 'work'}
							role="tabpanel"
							aria-labelledby="workspace-tab-work"
							aria-busy={isHydrating}
							tabindex="0"
						>
							{#if isHydrating}
								<div
									class="min-h-[430px] animate-pulse rounded-md bg-muted"
									aria-label="Loading task board"
								></div>
							{:else if workspaceReady}
								<!-- Structure: goals › milestones › plans › tasks as one outline (or a
								     timeline). Beside the reader on wide screens it is the narrow list. -->
								{#if readingWide || taskView !== 'board'}
									<ErrorBoundary
										area="project-structure"
										context={{ projectId: project.id }}
									>
										<ProjectStructure
											projectId={project.id}
											projectName={project.name || 'Untitled project'}
											{canEdit}
											view={taskView}
											compact={readingWide}
											selectedId={readerItem?.id ?? null}
											refreshKey={structureRefreshKey}
											onOpen={(kind, id) => openEntity(kind, id)}
											onChanged={(kind, id) =>
												void refreshEntity(kind, id, 'update')}
										>
											{#snippet viewSwitch()}
												{#if !readingWide}{@render taskViewSwitch()}{/if}
											{/snippet}
											{#snippet createAction()}
												{#if canEdit && !readingWide}
													<Button
														variant="outline"
														size="sm"
														icon={Plus}
														onclick={() => (showTaskCreateModal = true)}
														>New task</Button
													>
												{/if}
											{/snippet}
										</ProjectStructure>
									</ErrorBoundary>
								{/if}
								<div hidden={readingWide || taskView !== 'board'}>
									{#await import('$lib/components/project/v2/TaskKanbanBoard.svelte')}
										<div
											class="min-h-[430px] animate-pulse rounded-md bg-muted"
											aria-label="Loading task board"
										></div>
									{:then { default: TaskKanbanBoard }}
										<TaskKanbanBoard
											projectId={project.id}
											{tasks}
											{tasksCoverage}
											{canEdit}
											onEditTask={(id) => openEntity('task', id)}
											onTaskMoved={(id, state) =>
												void refreshEntity(
													'task',
													id,
													state === 'archived' ? 'delete' : 'update'
												)}
											onLoadMoreTasks={loadMoreTasks}
										>
											{#snippet search()}
												<ProjectEntitySearchCombobox
													projectId={project.id}
													scope="work"
													variant="toolbar"
													placeholder="Search tasks"
													onSelectEntity={(type, id) =>
														openEntity(type, id)}
												/>
											{/snippet}
											{#snippet createAction()}
												<div class="flex items-center gap-2">
													{@render taskViewSwitch()}
													{#if canEdit}
														<Button
															variant="outline"
															size="sm"
															icon={Plus}
															onclick={() =>
																(showTaskCreateModal = true)}
															>New task</Button
														>
													{/if}
												</div>
											{/snippet}
										</TaskKanbanBoard>
									{:catch boardError}
										<Alert variant="error">
											<p>
												{boardError instanceof Error
													? boardError.message
													: 'The task board could not be loaded.'}
											</p>
										</Alert>
									{/await}
								</div>
							{/if}
						</div>
					{/if}
					{#if tabBuilt.overview}
						<div
							id="workspace-overview"
							class="workspace-panel"
							hidden={activeTab !== 'overview'}
							role="tabpanel"
							aria-labelledby="workspace-tab-overview"
							aria-busy={isHydrating}
							tabindex="0"
						>
							{#if isHydrating}
								<div
									class="min-h-[430px] animate-pulse rounded-md bg-muted"
									role="status"
								>
									<span class="sr-only">Loading project overview</span>
								</div>
							{:else if workspaceReady}
								<div class="space-y-5">
									{#if emptyProject}
										<ProjectEmptyStart
											quote={emptyProjectQuote}
											quoteLoading={Boolean(thinkingLogDocumentId) &&
												firstWords?.documentId !== thinkingLogDocumentId}
											documents={emptyProjectDocuments}
											{canEdit}
											viewerIsOwner={access.isOwner}
											onOpenDocument={(documentId) =>
												openEntity('document', documentId)}
											onOpenAllDocuments={() => selectTab('docs')}
											onCreateTask={createFirstTask}
											onAddOther={addFromOverview}
											onTalk={canEdit ? openProjectChat : undefined}
										/>
									{:else}
										{#if !access.isOwner}
											<!-- In someone else's project, first say what is yours to do. -->
											<ErrorBoundary
												area="project-for-you"
												context={{ projectId: project.id }}
											>
												<ProjectForYou
													projectId={project.id}
													onOpenTask={(taskId) =>
														openEntity('task', taskId)}
													onOpenStartHere={contextDocument?.id
														? () =>
																openStartHereFromMemory(
																	contextDocument!.id
																)
														: undefined}
												/>
											</ErrorBoundary>
										{/if}

										<!-- People before tasks: who's here, what their agents did, comments. -->
										<ErrorBoundary
											area="project-team"
											context={{ projectId: project.id }}
										>
											<ProjectTeamSection
												projectId={project.id}
												canPost={canEdit}
												canInvite={access.canInvite && access.canViewLogs}
												onInvite={() => optionsMenu?.openCollaboration()}
												onOpenEntity={(type, id) => openEntity(type, id)}
												onSeeAllActivity={() => selectTab('activity')}
												onShare={access.canViewLogs
													? () => optionsMenu?.openCollaboration()
													: undefined}
												shareLabel={access.canAdmin ? 'Share' : 'People'}
											/>
										</ErrorBoundary>

										<ErrorBoundary
											area="project-scheduled-jobs"
											context={{ projectId: project.id }}
										>
											<ScheduledJobsList projectId={project.id} />
										</ErrorBoundary>

										{#if !nested}
											<ProjectChildrenSection
												projectId={project.id}
												projectName={project.name || 'this project'}
												{canEdit}
												subProjects={family?.children ?? []}
												lockedProjects={family?.locked_children ?? []}
												totalCount={family?.locked_children
													? family.children.length +
														family.locked_children.length
													: (family?.child_count ?? 0)}
												onFamilyChanged={refreshFamily}
											/>
										{/if}

										<ProjectProgressOverview
											{project}
											{tasksCoverage}
											{milestones}
											{risks}
											onOpenTasks={() => selectTab('work')}
											onOpenMilestone={(milestoneId) =>
												openEntity('milestone', milestoneId)}
										/>

										<!-- Start Here sits with the goals it explains, above them. -->
										<div
											class={[
												'grid gap-x-8 gap-y-5',
												showOverviewAside &&
													'lg:grid-cols-[minmax(0,1.65fr)_minmax(18rem,0.8fr)]'
											]}
										>
											<div class="min-w-0 space-y-5">
												<section
													class="overview-section"
													aria-labelledby="overview-direction-title"
												>
													<header class="overview-section-header">
														<div
															class="flex min-w-0 items-center gap-2"
														>
															<Target
																class="h-4 w-4 shrink-0 text-muted-foreground"
															/>
															<h2
																id="overview-direction-title"
																class="text-sm font-medium"
															>
																Direction
															</h2>
														</div>
													</header>
													<ProjectMemoryCard
														document={contextDocument}
														contentLoading={isContextDocumentContentLoading}
														creating={isCreatingStartHere}
														sourceUpdatedAt={memorySourceUpdatedAt}
														nextStepShort={project.next_step_short ??
															null}
														{canEdit}
														onOpenStartHere={openStartHereFromMemory}
														onUpdateProject={openMemoryUpdateChat}
														onCreateStartHere={access.canAdmin &&
														['planning', 'active'].includes(
															project.state_key
														)
															? createStartHere
															: undefined}
														onShown={handleMemorySnapshotShown}
													/>
													{#if showDirection || upcomingMilestones.length > 0}
														<!-- Goals, plans and milestones live in the Structure tab now; Overview
														     keeps one line about them and the next checkpoint. -->
														<button
															type="button"
															class="structure-summary"
															onclick={() => selectTab('work')}
														>
															<ListTree
																class="h-4 w-4 shrink-0 text-muted-foreground"
															/>
															<span class="min-w-0 flex-1">
																<span
																	class="block text-sm font-medium text-foreground"
																>
																	{[
																		activeGoals.length &&
																			`${activeGoals.length} goal${activeGoals.length === 1 ? '' : 's'}`,
																		upcomingMilestones.length &&
																			`${upcomingMilestones.length} milestone${upcomingMilestones.length === 1 ? '' : 's'}`,
																		activePlans.length &&
																			`${activePlans.length} plan${activePlans.length === 1 ? '' : 's'}`
																	]
																		.filter(Boolean)
																		.join(' · ')}
																</span>
																{#if upcomingMilestones[0]}
																	{@const next =
																		upcomingMilestones[0]}
																	<span
																		class="block truncate text-xs text-muted-foreground"
																	>
																		Next checkpoint: {next.title}{next.due_at
																			? `, ${formatDate(next.due_at)}`
																			: ''}
																	</span>
																{/if}
															</span>
															<span
																class="text-xs font-medium text-accent"
																>See the structure</span
															>
															<ChevronRight
																class="h-4 w-4 shrink-0 text-muted-foreground"
															/>
														</button>
													{/if}
												</section>
											</div>

											{#if showOverviewAside}
												<aside class="min-w-0 space-y-5">
													{#if showRisksCard}
														<section
															class="overview-section"
															aria-labelledby="overview-risks-title"
														>
															<header class="overview-section-header">
																<div
																	class="flex min-w-0 items-center gap-2"
																>
																	<AlertTriangle
																		class="h-4 w-4 shrink-0 text-muted-foreground"
																	/>
																	<h2
																		id="overview-risks-title"
																		class="text-sm font-medium"
																	>
																		Risks
																	</h2>
																</div>
																{#if openRisks.length > 0}
																	<span
																		class="stamp text-xs text-muted-foreground"
																	>
																		{openRisks.length} open
																	</span>
																{/if}
															</header>
															<div class="entity-list-box">
																{#if visibleRisks.length > 0}
																	{#snippet riskRows()}
																		{#each visibleRisks as risk (risk.id)}
																			<button
																				{@attach staggerIn()}
																				type="button"
																				class="entity-row"
																				onclick={() =>
																					openEntity(
																						'risk',
																						risk.id
																					)}
																			>
																				<div
																					class="min-w-0 flex-1"
																				>
																					<p
																						class="truncate text-sm font-medium"
																					>
																						{risk.title}
																					</p>
																					<p
																						class="truncate text-xs text-muted-foreground"
																					>
																						{humanize(
																							risk.impact
																						)} impact
																						{risk.probability !==
																							null &&
																						risk.probability !==
																							undefined
																							? ` · ${Math.round(risk.probability * 100)}% likelihood`
																							: ''}
																					</p>
																				</div>
																				<span
																					class="inline-flex shrink-0 items-center gap-2 text-xs text-muted-foreground"
																				>
																					<span
																						class="h-1.5 w-1.5 rounded-full bg-destructive"
																						aria-hidden="true"
																					></span>
																					{humanize(
																						risk.state_key
																					)}
																				</span>
																			</button>
																		{/each}
																	{/snippet}
																	{@render entityList(
																		riskRows,
																		openRisks.length,
																		showAllRisks,
																		() =>
																			(showAllRisks =
																				!showAllRisks),
																		'risk'
																	)}
																{/if}
															</div>
														</section>
													{/if}
												</aside>
											{/if}
										</div>
									{/if}
								</div>
							{/if}
						</div>
					{/if}
					{#if tabBuilt.docs}
						<div
							id="workspace-docs"
							class="workspace-panel"
							hidden={activeTab !== 'docs'}
							role="tabpanel"
							aria-labelledby="workspace-tab-docs"
							aria-busy={isHydrating}
							tabindex="0"
						>
							<h2 class="sr-only">Project documents</h2>

							<div class="min-w-0" class:compact-tree={readingWide}>
								{#if isHydrating}
									<div
										class="min-h-[420px] animate-pulse rounded-md bg-muted"
										aria-label="Loading project documents"
									></div>
								{:else if workspaceReady}
									{#await import('$lib/components/project/ProjectDocumentsSection.svelte')}
										<div
											class="min-h-[420px] animate-pulse rounded-md bg-muted"
											aria-label="Loading project documents"
										></div>
									{:then { default: ProjectDocumentsSection }}
										<ProjectDocumentsSection
											projectId={project.id}
											{documents}
											{canEdit}
											activeDocumentId={readerItem?.kind === 'document'
												? readerItem.id
												: activeDocumentId}
											onCreateDocument={createDocument}
											onOpenDocument={(id) => openEntity('document', id)}
											onMoveDocument={moveDocument}
											onDeleteDocument={archiveDocument}
											onDataLoaded={handleDocTreeDataLoaded}
											initialStructure={docTreeStructure}
											initialDocuments={docTreeDocuments}
											initialUnlinked={docTreeUnlinked}
											initialArchived={docTreeArchived}
											maxInitialDepth={1}
											pollInterval={activeTab === 'docs' ? 30000 : 0}
											variant="workspace"
											{family}
											onOpenInheritedDocument={(id) =>
												openEntity('document', id)}
											onCopyInheritedDocument={copyInheritedDocumentHere}
										/>
									{/await}
								{/if}
							</div>
						</div>
					{/if}
					{#if activeTab === 'nested' && nested}
						<div
							id="workspace-nested"
							class="workspace-panel"
							role="tabpanel"
							aria-labelledby="workspace-tab-nested"
							tabindex="0"
						>
							{@render nested()}
						</div>
					{:else if activeTab === 'people'}
						<!-- Everyone this project's tasks and docs name, and who knows them (tasker 168). -->
						<div
							id="workspace-people"
							class="workspace-panel"
							role="tabpanel"
							aria-labelledby="workspace-tab-people"
							tabindex="0"
						>
							<h2 class="sr-only">
								People, organizations and places mentioned in this project
							</h2>
							<div class="mx-auto max-w-5xl py-2">
								<ProjectPeopleTab
									projectId={project.id}
									projectName={project.name}
									onOpenRecord={(kind, id) => openEntity(kind, id)}
									rememberInUrl
								/>
							</div>
						</div>
					{:else if activeTab === 'activity'}
						<div
							id="workspace-activity"
							class="workspace-panel"
							role="tabpanel"
							aria-labelledby="workspace-tab-activity"
							aria-busy={isHydrating}
							tabindex="0"
						>
							<h2 class="sr-only">Project activity</h2>

							{#if isHydrating}
								<div
									class="min-h-[360px] animate-pulse rounded-md bg-muted"
									aria-label="Loading project activity"
								></div>
							{:else if workspaceReady}
								<ProjectRecentChats
									projectId={project.id}
									onOpenChat={openRecentChat}
								/>

								<div class="mt-6">
									<PulseStrip
										projectId={project.id}
										{tasks}
										{milestones}
										{goals}
										{events}
										loadActivity={true}
										mode="workspace"
										onOpenEntity={(type, id) => openEntity(type, id)}
										onOpenCalendar={projectCalendar
											? () => optionsMenu?.openCalendar()
											: undefined}
									/>
								</div>
							{/if}
						</div>
					{/if}
				{/snippet}
			</ReaderPanes>
		</div>
	</main>
</div>

{#if showTaskCreateModal}
	{#await import('$lib/components/ontology/TaskCreateModal.svelte') then { default: TaskCreateModal }}
		<TaskCreateModal
			projectId={project.id}
			onClose={() => (showTaskCreateModal = false)}
			onCreated={(taskId) => {
				showTaskCreateModal = false;
				void refreshEntity('task', taskId, 'create');
				openEntity('task', taskId);
			}}
		/>
	{/await}
{/if}

{#if editingTaskId}
	{#await import('$lib/components/ontology/TaskEditModal.svelte') then { default: TaskEditModal }}
		<TaskEditModal
			taskId={editingTaskId}
			projectId={project.id}
			onClose={closeEntityEditor}
			onUpdated={() => {
				void refreshEntity('task', editingTaskId);
				closeEntityEditor();
			}}
			onDeleted={() => {
				void refreshEntity('task', editingTaskId, 'delete');
				closeEntityEditor();
			}}
		/>
	{/await}
{/if}

{#if showDocumentModal}
	{#await import('$lib/components/ontology/DocumentModal.svelte') then { default: DocumentModal }}
		<DocumentModal
			isOpen={showDocumentModal}
			projectId={documentInheritance?.ownerProjectId ?? project.id}
			documentId={activeDocumentId}
			{parentDocumentId}
			inheritance={documentInheritance}
			sharedFolderId={documentInheritance ? null : sharedFolderId}
			onCopiedHere={handleInheritedCopyFromModal}
			onClose={closeDocumentModal}
			onSaved={() =>
				documentInheritance
					? void refreshFamily()
					: void refreshEntity('document', activeDocumentId)}
			onDeleted={() => {
				void refreshEntity('document', activeDocumentId, 'delete');
				closeDocumentModal();
			}}
			onCreateChildRequested={documentInheritance
				? undefined
				: (parentId) => createDocument(parentId)}
		/>
	{/await}
{/if}

{#if showMoveDocumentModal && moveDocumentId}
	<DocMoveModal
		isOpen={showMoveDocumentModal}
		projectId={project.id}
		documentId={moveDocumentId}
		documentTitle={moveDocumentTitle}
		structure={docTreeStructure}
		documents={docTreeDocuments}
		pinned={moveDocumentId === sharedFolderId}
		onClose={closeMoveDocumentModal}
		onMove={confirmMoveDocument}
	/>
{/if}

{#if showArchiveDocumentModal && archiveDocumentId}
	<DocDeleteConfirmModal
		isOpen={showArchiveDocumentModal}
		documentTitle={archiveDocumentTitle}
		hasChildren={archiveDocumentHasChildren}
		childCount={archiveDocumentChildCount}
		onClose={closeArchiveDocumentModal}
		onDelete={confirmArchiveDocument}
	/>
{/if}

<ProjectWorkspaceEntityModals
	{project}
	{contextDocument}
	{goals}
	{tasks}
	tasksComplete={tasksCoverage.complete}
	createKind={createEntityKind}
	editTarget={editingEntity}
	onCloseCreate={() => (createEntityKind = null)}
	onCreated={handleWorkspaceEntityCreated}
	onCloseEdit={closeEntityEditor}
	onMutated={handleWorkspaceEntityMutated}
/>

<!-- Loaded when opened: it renders markdown, and the renderer and its sanitizer are a quarter
     of this page's script. -->
{#if showProjectBriefModal}
	{#await import('./ProjectBriefHubModal.svelte') then { default: ProjectBriefHubModal }}
		<ProjectBriefHubModal
			isOpen={showProjectBriefModal}
			projectId={project.id}
			{contextDocument}
			{canEdit}
			onClose={() => (showProjectBriefModal = false)}
			onOpenStartHere={openStartHereDocument}
		/>
	{/await}
{/if}

{#if tourOn && workspaceRoot}
	{#await import('./ProjectTour.svelte') then { default: ProjectTour }}
		<ProjectTour root={workspaceRoot} onDone={endTour} />
	{/await}
{/if}

<Modal
	isOpen={showGraphModal}
	onClose={() => (showGraphModal = false)}
	title="Project graph"
	size="xl"
	ariaLabel="Project relationship graph"
>
	<div class="h-[60vh] sm:h-[70vh]">
		{#if showGraphModal}
			{#await import('$lib/components/ontology/ProjectGraphSection.svelte')}
				<div
					class="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground"
				>
					<LoaderCircle class="h-4 w-4 animate-spin motion-reduce:animate-none" />
					Loading project graph…
				</div>
			{:then { default: ProjectGraphSection }}
				<ProjectGraphSection
					projectId={project.id}
					onNodeClick={(node) => {
						showGraphModal = false;
						openEntity(node.type, node.id);
					}}
				/>
			{:catch graphError}
				<div class="flex h-full items-center justify-center px-4 text-sm text-destructive">
					{graphError instanceof Error
						? graphError.message
						: 'The project graph could not be loaded.'}
				</div>
			{/await}
		{/if}
	</div>
</Modal>

{#if selectedRecentChatSessionId}
	{#await import('$lib/components/agent/AgentChatModal.svelte') then { default: AgentChatModal }}
		<AgentChatModal
			isOpen={true}
			initialChatSessionId={selectedRecentChatSessionId}
			onClose={closeRecentChat}
		/>
	{/await}
{/if}

{#if showMemoryUpdateChatModal}
	{#await import('$lib/components/agent/AgentChatModal.svelte') then { default: AgentChatModal }}
		<AgentChatModal
			isOpen={true}
			contextType="project"
			entityId={project.id}
			onClose={() => {
				showMemoryUpdateChatModal = false;
			}}
		/>
	{/await}
{/if}

<!-- One Overview list (goals, plans, milestones, risks): its rows, then "Show all N"
     past five, then the Add row. -->
{#snippet entityList(
	rows: Snippet,
	total: number,
	expanded: boolean,
	toggle: () => void,
	kind: 'goal' | 'plan' | 'milestone' | 'risk'
)}
	<div class="space-y-2">
		{@render rows()}
		{#if total > 5}
			<button type="button" class="view-all-row" aria-expanded={expanded} onclick={toggle}>
				{expanded ? `Show fewer ${kind}s` : `Show all ${total} ${kind}s`}
			</button>
		{/if}
		{#if canEdit}
			<button
				type="button"
				class="entity-create-row"
				onclick={() => createWorkspaceEntity(kind)}
			>
				<Plus class="h-4 w-4" />
				Add {kind}
			</button>
		{/if}
	</div>
{/snippet}

{#snippet taskViewSwitch()}
	<div class="view-switch" role="group" aria-label="Show as">
		<button
			type="button"
			aria-pressed={taskView === 'outline'}
			onclick={() => setTaskView('outline')}
		>
			<ListTree class="h-3.5 w-3.5" />
			<span>Outline</span>
		</button>
		<button
			type="button"
			aria-pressed={taskView === 'board'}
			onclick={() => setTaskView('board')}
		>
			<LayoutGrid class="h-3.5 w-3.5" />
			<span>Board</span>
		</button>
		<button
			type="button"
			aria-pressed={taskView === 'timeline'}
			onclick={() => setTaskView('timeline')}
		>
			<CalendarRange class="h-3.5 w-3.5" />
			<span>Timeline</span>
		</button>
	</div>
{/snippet}

<style>
	/* One line on Overview about the Structure tab (goals, milestones, plans). */
	.structure-summary {
		display: flex;
		width: 100%;
		min-height: 52px;
		align-items: center;
		gap: 10px;
		margin-top: 12px;
		border-radius: 10px;
		border: 1px solid hsl(var(--border));
		padding: 8px 12px;
		text-align: left;
		transition: background-color var(--motion-hover) var(--ease-out);
	}
	.structure-summary:hover {
		background: hsl(var(--muted));
	}
	.structure-summary:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
	}
	.view-switch {
		display: inline-flex;
		overflow: hidden;
		border-radius: 8px;
		border: 1px solid hsl(var(--border-strong));
	}
	.view-switch button {
		display: inline-flex;
		min-height: 36px;
		align-items: center;
		gap: 6px;
		padding: 0 10px;
		font-size: 0.75rem;
		font-weight: 500;
		color: hsl(var(--muted-foreground));
		transition:
			background-color var(--motion-hover) var(--ease-out),
			color var(--motion-hover) var(--ease-out);
	}
	.view-switch button + button {
		border-left: 1px solid hsl(var(--border-strong));
	}
	.view-switch button:hover {
		color: hsl(var(--foreground));
	}
	.view-switch button[aria-pressed='true'] {
		background: hsl(var(--foreground));
		color: hsl(var(--background));
	}
	.view-switch button:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}
	.workspace-tab-side {
		border-left: 1px solid hsl(var(--border));
		white-space: nowrap;
	}
	.tab-count {
		border-radius: 999px;
		background: hsl(var(--muted));
		padding: 0 6px;
		font-size: 0.6875rem;
		font-variant-numeric: tabular-nums;
	}
	/* In a /projects card the card is the frame: no page-height floor. */
	.workspace-embedded {
		min-width: 0;
	}
	.workspace-tab {
		display: inline-flex;
		min-height: 48px;
		align-items: center;
		gap: 0.5rem;
		border-bottom: 2px solid transparent;
		padding: 12px;
		color: hsl(var(--muted-foreground));
		font-size: 0.875rem;
		font-weight: 500;
		transition:
			color var(--motion-hover) var(--ease-out),
			border-color var(--motion-hover) var(--ease-out);
	}

	.workspace-tab:hover {
		color: hsl(var(--foreground));
	}

	.workspace-tab:focus-visible {
		border-radius: 0.5rem 0.5rem 0 0;
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}

	.workspace-tab-active {
		border-bottom-color: hsl(var(--accent));
		color: hsl(var(--foreground));
	}

	.calendar-key {
		display: contents;
	}

	.workspace-toolbar {
		display: flex;
		align-items: flex-start;
		gap: 0.5rem;
	}

	.tour-offer-text {
		min-width: 0;
		flex: 1 1 13rem;
	}

	.tour-offer > :global(button:first-of-type) {
		margin-left: auto;
	}

	/* The "Show me around" line for someone who left the tour early: quiet, one row. */
	.tour-offer {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 0.625rem;
		border: 1px solid hsl(var(--accent) / 0.4);
		border-radius: 0.75rem;
		background: hsl(var(--accent) / 0.06);
		padding: 0.375rem 0.375rem 0.375rem 0.75rem;
	}

	/* Every Overview section header: a line above, 16px, then the title row. Team, Nested
	   projects and Progress use the same numbers in their own components. */
	.overview-section {
		min-width: 0;
		border-top: 1px solid hsl(var(--border));
		padding-top: 1rem;
	}

	.overview-section-header {
		display: flex;
		min-width: 0;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 0 4px 12px;
	}

	/* Goals and plans sit in two columns; milestones and risks use the same inset so
	   every list lines up. */
	.entity-list-box {
		padding: 12px;
	}

	@media (min-width: 640px) {
		.entity-list-box {
			padding: 16px;
		}
	}

	/* The page's one row: 44px, 8px corners, 8px 12px inside, muted fill on hover. */
	.entity-row {
		display: flex;
		width: 100%;
		min-width: 0;
		min-height: 44px;
		align-items: center;
		gap: 12px;
		border-radius: 8px;
		padding: 8px 12px;
		text-align: left;
		transition: background-color var(--motion-hover) var(--ease-out);
	}

	.entity-row:hover {
		background: hsl(var(--muted) / 0.5);
	}

	/* "Show all N" and "Add goal": quiet rows at the end of a list. */
	.view-all-row,
	.entity-create-row {
		display: flex;
		min-height: 44px;
		width: 100%;
		align-items: center;
		justify-content: flex-start;
		gap: 12px;
		border-radius: 8px;
		padding: 8px 12px;
		color: hsl(var(--muted-foreground));
		font-size: 0.75rem;
		font-weight: 500;
		transition:
			background-color var(--motion-hover) var(--ease-out),
			color var(--motion-hover) var(--ease-out);
	}

	.view-all-row:hover,
	.entity-create-row:hover {
		background: hsl(var(--muted) / 0.5);
		color: hsl(var(--foreground));
	}

	.entity-row:focus-visible,
	.view-all-row:focus-visible,
	.entity-create-row:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}

	/* Per-card Add rows: on a mouse they wait for hover or focus so a full card reads
	   clean; they keep their space and stay in the tab order, so keyboard focus shows
	   them. Touch screens (no hover) always show them. */
	@media (hover: hover) and (pointer: fine) {
		.overview-section .entity-create-row {
			opacity: 0;
			transition:
				opacity var(--motion-hover) var(--ease-out),
				background-color var(--motion-hover) var(--ease-out),
				color var(--motion-hover) var(--ease-out);
		}

		.overview-section:hover .entity-create-row,
		.overview-section:focus-within .entity-create-row {
			opacity: 1;
		}
	}

	.workspace-panel {
		min-width: 0;
		border-radius: 0.75rem;
	}

	.reader-host {
		display: flex;
		min-width: 0;
		flex-direction: column;
	}

	/* Reading on a wide screen: the panes fill the window below the header. */
	@media (min-width: 768px) {
		.reader-host.reading {
			--list-w: 360px;
			height: calc(100dvh - var(--host-top, 220px) - 12px);
			min-height: 420px;
			overflow: hidden;
			border: 1px solid hsl(var(--border));
			border-radius: 16px;
			background: hsl(var(--card));
			box-shadow: var(--shadow-ink);
		}

		.reader-host.reading .workspace-panel {
			animation: none;
			padding: 6px 4px;
		}
	}

	/* The doc tree beside a reader drops its dates to fit the column. */
	.compact-tree :global(.stamp),
	.compact-tree :global(.doc-tree-updated-head) {
		display: none;
	}

	.workspace-panel:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 3px;
	}

	.tab-tools {
		display: flex;
		flex-shrink: 0;
		align-items: center;
		gap: 0.125rem;
		margin-left: 0.25rem;
		border-left: 1px solid hsl(var(--border) / 0.8);
		padding-left: 0.25rem;
	}

	/* Phones: one calm line. The emoji, the name with its status under it, and two buttons
	   (⋯ and Chat). No Home link (the bottom strip's Home tile is the way back) and the
	   calendar opens from ⋯. A parent project, when there is one, is a small line above the
	   name. (Two earlier layouts, a crumb line with bare icons and then a crumb line with
	   framed keys, both read as clutter, 2026-12-16.) The wrappers step aside so their
	   children sit in the grid. */
	@media (max-width: 639px) {
		.head-row {
			display: grid;
			grid-template-columns: auto minmax(0, 1fr) auto;
			grid-template-areas:
				'emoji crumb actions'
				'emoji name actions';
			column-gap: 0.75rem;
			row-gap: 0;
			align-items: center;
		}
		.head-left {
			display: contents;
		}
		.head-emoji {
			grid-area: emoji;
		}
		.head-crumb {
			grid-area: crumb;
		}
		/* Nothing to say above the name (no parent): no line at all. */
		.head-crumb:not(:has(:global(.dk-crumb-parent))) {
			display: none;
		}
		.head-crumb:has(:global(.dk-crumb-parent)) {
			margin-bottom: 0.125rem;
		}
		.head-name {
			grid-area: name;
		}
		.head-row > .project-actions {
			grid-area: actions;
			gap: 0.375rem;
		}
		.calendar-key {
			display: none;
		}

		/* The header's buttons are one set of keys: same size, same edge, close together, so
		   they read as buttons and as a group. Chat, the one with a word, is the main one.
		   Beats inkprint's .tx-button:not(:disabled) rules on specificity. */
		.project-actions :global(button.tx-button:not(:disabled):not([aria-disabled='true'])),
		.project-actions :global(.icon-btn) {
			position: relative;
			width: 2.25rem;
			height: 2.25rem;
			min-height: 0;
			min-width: 0;
			padding: 0;
			border: 1px solid hsl(var(--border-strong));
			border-radius: 0.5rem;
			background: hsl(var(--card));
			box-shadow: none;
			color: hsl(var(--foreground));
		}
		/* Fingers get 44px; the key looks the same size. */
		.project-actions
			:global(button.tx-button:not(:disabled):not([aria-disabled='true']))::after {
			content: '';
			position: absolute;
			inset: -0.25rem;
		}
		/* While the "right now" pill is up there is no room for Chat's word. */
		.project-actions:has(:global(.pill)) :global(.dk-action-chat) {
			width: 2.25rem;
			justify-content: center;
			padding: 0;
		}
		.project-actions:has(:global(.pill)) :global(.dk-action-word) {
			display: none;
		}
	}

	/* Phones: the tabs are one line that slides sideways, fading out where there are more.
	   (They used to squeeze to fit: "Knowledge base" wrapped to two lines.) */
	@media (max-width: 639px) {
		.workspace-tabs {
			scroll-padding-inline: 0.5rem;
			scrollbar-width: none;
			mask-image: linear-gradient(to right, #000 calc(100% - 1.5rem), transparent);
		}

		.workspace-tabs::-webkit-scrollbar {
			display: none;
		}

		.workspace-tablist {
			gap: 0;
			/* Room to slide the last tab clear of the fade. */
			padding-right: 1.25rem;
		}

		.workspace-tab {
			min-height: 44px;
			gap: 4px;
			padding: 8px 10px;
			font-size: 0.8125rem;
			white-space: nowrap;
		}
	}

	@keyframes workspace-panel-in {
		from {
			opacity: 0.72;
			transform: translateY(3px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	@media (prefers-reduced-motion: no-preference) {
		.workspace-panel {
			animation: workspace-panel-in var(--motion-enter) var(--ease-out);
		}
	}
	/* Arriving through the Workspace's zoom, the panel is already settled in its picture. */
	:global(html[data-zooming]) .workspace-panel {
		animation: none;
	}
</style>
