<!-- apps/web/src/lib/components/project/v2/TaskKanbanBoard.svelte -->
<!--
	TaskKanbanBoard — v2 PoC component

	Familiar 4-stage workflow on a single row:
	  Backlog · In Progress · Blocked · Done

	Scheduled and overdue are due-date filters, not workflow stages. Archived is
	available on demand as a secondary column. The row scrolls horizontally so
	each column keeps a comfortable width
	(cards stay readable).

	Drag-and-drop semantics:
	  - State columns (Backlog/In Progress/Blocked/Done) accept any card.
	    A card from Archived is restored first (POST /restore), then PATCHed.
	  - Archived accepts any non-archived card (DELETE { archive: true }: sets
	    deleted_at and archived_at; kept until restored or deleted).
	  - Scheduled and Overdue are derived filters, never drop targets.

	Bucketing is mutually exclusive and combines `state_key`, `due_at`/`start_at`,
	and `archived_at`. Overdue takes precedence over state buckets so slipping
	work is impossible to miss. Deleted tasks (deleted_at without archived_at)
	are never shown; they are erased 30 days after deletion.

	Bucket rules (top to bottom = first match wins):
	  Archived    → archived_at != null
	  Done        → state_key === 'done'
	  Overdue     → has due_at < now
	  Scheduled   → state_key === 'todo' AND has due_at OR start_at >= now
	  In Progress → state_key === 'in_progress'
	  Blocked     → state_key === 'blocked'
	  Backlog     → state_key === 'todo' (everything else)

	Drag rules:
	  - Backlog / In Progress / Blocked / Done accept drops → PATCH state_key
	  - Archived accepts drops → DELETE { archive: true }
	  - Overdue and Scheduled are derived filters; matching cards stay in their
	    persisted workflow column and can be dragged normally.
	  - Archived cards can be dragged back to a workflow column to restore them.
	  - An archived card's Delete action turns it into a deleted task (DELETE).

	Archived cards are not in the standard project loader response, so the
	column lazy-loads them from /api/onto/projects/[id]/tasks/archived.
-->
<script lang="ts">
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { preloadEntityModal } from '$lib/attachments/preload-entity-modal';
	import { onMount, type Snippet } from 'svelte';
	import { dataMutationEvents, mutationAffectsProject } from '$lib/stores/projectDataMutations';
	import { slide } from 'svelte/transition';
	import {
		Archive,
		AlertTriangle,
		CalendarClock,
		CheckCircle2,
		Circle,
		Clock,
		Filter,
		Flame,
		LoaderCircle,
		PauseCircle,
		RefreshCw,
		Trash2,
		User,
		X
	} from '$lib/icons/lucide';
	import ConfirmationModal from '$lib/components/ui/ConfirmationModal.svelte';
	import EntityRemoveConfirm from '$lib/components/ontology/EntityRemoveConfirm.svelte';
	import { slideMotion } from '$lib/components/project/v2/board-a11y';
	import { toastService } from '$lib/stores/toast.store';
	import { getRecentlyCreatedContext } from '$lib/stores/recentlyCreatedContext';
	import FreshnessBadge from '$lib/components/project/freshness/FreshnessBadge.svelte';
	import { getProjectFreshnessContext } from '$lib/components/project/freshness/freshness-context.svelte';
	import type { Task, TaskState } from '$lib/types/onto';
	import { taskDateForDisplay } from '$lib/utils/date-only-semantics';
	import type {
		ProjectActiveTaskBucketKey,
		ProjectTasksCoverage
	} from '$lib/types/project-full-data';
	import {
		compareProjectTasksForBucket,
		getProjectTaskAsOfMs,
		getProjectTaskBoardBucket
	} from '$lib/utils/project-task-board';

	const recentlyCreated = getRecentlyCreatedContext();
	const freshness = getProjectFreshnessContext();

	type WorkflowColumnKey = 'backlog' | 'in_progress' | 'blocked' | 'done';
	type ColumnKey = WorkflowColumnKey | 'archived';
	type DueFilterKey = 'scheduled' | 'overdue';

	type ColumnDef = {
		key: ColumnKey;
		label: string;
		icon: typeof Circle;
		/** What kind of drop this column accepts */
		dropAction: 'state' | 'archive';
		/** State that gets PATCHed when dropping (only used when dropAction === 'state') */
		targetState?: TaskState;
	};

	const WORKFLOW_COLUMNS: ColumnDef[] = [
		{
			key: 'backlog',
			label: 'Backlog',
			icon: Circle,
			dropAction: 'state',
			targetState: 'todo'
		},
		{
			key: 'in_progress',
			label: 'In progress',
			icon: Flame,
			dropAction: 'state',
			targetState: 'in_progress'
		},
		{
			key: 'blocked',
			label: 'Blocked',
			icon: PauseCircle,
			dropAction: 'state',
			targetState: 'blocked'
		},
		{
			key: 'done',
			label: 'Done',
			icon: CheckCircle2,
			dropAction: 'state',
			targetState: 'done'
		}
	];

	const ARCHIVED_COLUMN: ColumnDef = {
		key: 'archived',
		label: 'Archived',
		icon: Archive,
		dropAction: 'archive'
	};

	const DUE_FILTERS: Array<{
		key: DueFilterKey;
		label: string;
		icon: typeof CalendarClock;
	}> = [
		{
			key: 'overdue',
			label: 'Overdue',
			icon: AlertTriangle
		},
		{
			key: 'scheduled',
			label: 'Scheduled',
			icon: CalendarClock
		}
	];

	let {
		projectId,
		tasks,
		tasksCoverage,
		canEdit,
		publicPreview = false,
		onEditTask,
		onTaskMoved,
		onLoadMoreTasks,
		search,
		createAction
	}: {
		search?: Snippet;
		createAction?: Snippet;
		projectId: string;
		tasks: Task[];
		tasksCoverage?: ProjectTasksCoverage;
		canEdit: boolean;
		/** The public payload contains active tasks only and uses its own read-only detail view. */
		publicPreview?: boolean;
		onEditTask: (taskId: string) => void;
		onTaskMoved?: (taskId: string, newState: TaskState | 'archived') => void;
		onLoadMoreTasks?: (bucket: ProjectActiveTaskBucketKey) => Promise<void>;
	} = $props();

	// ----------------------------------------------------------------
	// What the board shows
	// ----------------------------------------------------------------
	// The page's `tasks` are the active ones; archived tasks load here when their column
	// opens. A drag shows at once as a "move": the task as it will be, laid over whichever
	// of those two lists the task comes from. Nothing is copied, so every card is the page's
	// own task object unless it is mid-move, and a refresh of one task re-renders one card.
	// (An earlier version cloned the whole list on every page update, which rebuilt every
	// card and could overwrite a move still in flight.)
	type Move = {
		/** The task as the drag left it. */
		value: Task;
		/** The task object the move was laid over; null once the server moved it between lists. */
		base: Task | null;
	};
	let archivedTasks = $state.raw<Task[]>([]);
	let moves = $state.raw<ReadonlyMap<string, Move>>(new Map());

	function sourceOf(taskId: string): Task | null {
		return (
			tasks.find((task) => task.id === taskId) ??
			archivedTasks.find((task) => task.id === taskId) ??
			null
		);
	}

	// A move stands while its request is in flight, and after that until the page (or the
	// archived list) hands the task over again: that newer object is what the server has.
	function moveStands(taskId: string, move: Move, source: Task | null): boolean {
		return pendingTaskIds.has(taskId) || move.base === source;
	}

	const boardTasks = $derived.by(() => {
		const seen = new Set<string>();
		const shown: Task[] = [];
		const add = (task: Task) => {
			if (seen.has(task.id)) return;
			seen.add(task.id);
			const move = moves.get(task.id);
			shown.push(move && moveStands(task.id, move, task) ? move.value : task);
		};
		for (const task of tasks) add(task);
		for (const task of archivedTasks) add(task);
		// A task that is in neither list right now (restored from the archive and not yet
		// in the page's tasks, say) still shows where it was dropped.
		for (const [taskId, move] of moves) {
			if (!seen.has(taskId) && moveStands(taskId, move, null)) shown.push(move.value);
		}
		return shown;
	});

	function setMove(taskId: string, move: Move | undefined) {
		const next = new Map<string, Move>();
		// Moves the page has since caught up with are dropped here.
		for (const [id, known] of moves) {
			if (id !== taskId && moveStands(id, known, sourceOf(id))) next.set(id, known);
		}
		if (move) next.set(taskId, move);
		moves = next;
	}

	// The request landed. Whatever the page holds for this task right now may have been read
	// before the change (a refresh can land mid-drag), so the move is laid over that and
	// waits for the next handover, which the caller's `onTaskMoved` asks for.
	function settleMove(taskId: string, value = moves.get(taskId)?.value) {
		if (value) setMove(taskId, { value, base: sourceOf(taskId) });
	}

	// ----------------------------------------------------------------
	// Archived (lazy-loaded from server when the column is first opened)
	// ----------------------------------------------------------------
	let archivedLoaded = $state(false);
	let archivedLoading = $state(false);
	let archivedError = $state<string | null>(null);
	let archivedTotal = $state(0);
	let archivedServerReturned = $state(0);
	let archivedHasMore = $state(false);
	let archivedRefreshPending = false;

	async function refreshArchivedTasks() {
		if (archivedLoading) {
			archivedRefreshPending = true;
			return;
		}
		if (!archivedLoaded) return;
		const loadedCount = archivedServerReturned;
		await loadArchived();
		while (archivedHasMore && archivedServerReturned < loadedCount) {
			const previousCount = archivedServerReturned;
			await loadArchived(true);
			if (archivedServerReturned <= previousCount) break;
		}
	}

	onMount(() => {
		if (publicPreview) return;
		let initial = true;
		return dataMutationEvents.subscribe((event) => {
			if (initial) {
				initial = false;
				return;
			}
			if (!event || !mutationAffectsProject(event.summary, projectId)) return;
			const mutations = event.summary.mutations;
			if (
				mutations?.length &&
				!mutations.some(
					(mutation) =>
						(!mutation.entityKind || mutation.entityKind === 'task') &&
						(!mutation.projectIds.length || mutation.projectIds.includes(projectId))
				)
			)
				return;
			void refreshArchivedTasks();
		});
	});

	async function loadArchived(loadMore = false) {
		if (archivedLoading) return;
		const activeProjectId = projectId;
		const offset = loadMore ? archivedServerReturned : 0;
		archivedLoading = true;
		archivedError = null;
		try {
			const res = await fetch(
				`/api/onto/projects/${activeProjectId}/tasks/archived?limit=50&offset=${offset}`,
				{ credentials: 'same-origin' }
			);
			if (!res.ok) throw new Error(`Failed (${res.status})`);
			const body = (await res.json()) as {
				data?: { tasks?: Task[]; total?: number; hasMore?: boolean };
				success?: boolean;
			};
			if (projectId !== activeProjectId) return;
			const fetched = (body?.data?.tasks ?? []) as Task[];
			archivedTotal = body?.data?.total ?? fetched.length;
			archivedServerReturned = offset + fetched.length;
			archivedHasMore = body?.data?.hasMore ?? archivedServerReturned < archivedTotal;
			// A first page replaces the list; a later page is added to it.
			const fetchedIds = new Set(fetched.map((t) => t.id));
			archivedTasks = loadMore
				? [...archivedTasks.filter((t) => !fetchedIds.has(t.id)), ...fetched]
				: fetched;
			archivedLoaded = true;
		} catch (err) {
			archivedError = err instanceof Error ? err.message : 'Failed to load archived';
		} finally {
			archivedLoading = false;
			if (archivedRefreshPending) {
				archivedRefreshPending = false;
				void refreshArchivedTasks();
			}
		}
	}

	// ----------------------------------------------------------------
	// Bucketing
	// ----------------------------------------------------------------

	let showFilters = $state(false);
	let showArchived = $state(false);
	let activeDueFilters = $state<Set<DueFilterKey>>(new Set());

	const asOfMs = $derived(getProjectTaskAsOfMs(tasksCoverage?.as_of));
	const selectedDueFilters = $derived(
		DUE_FILTERS.filter((filter) => activeDueFilters.has(filter.key))
	);

	function taskWorkflowColumn(task: Task): ColumnKey {
		if (task.archived_at) return 'archived';
		if (task.state_key === 'done') return 'done';
		if (task.state_key === 'in_progress') return 'in_progress';
		if (task.state_key === 'blocked') return 'blocked';
		return 'backlog';
	}

	function matchesDueFilters(task: Task): boolean {
		if (activeDueFilters.size === 0) return true;
		const dueBucket = getProjectTaskBoardBucket(task, asOfMs);
		return (
			(dueBucket === 'overdue' && activeDueFilters.has('overdue')) ||
			(dueBucket === 'scheduled' && activeDueFilters.has('scheduled'))
		);
	}

	const tasksByColumn = $derived.by(() => {
		const grouped: Record<ColumnKey, Task[]> = {
			backlog: [],
			in_progress: [],
			blocked: [],
			done: [],
			archived: []
		};

		for (const task of boardTasks) {
			if (task.deleted_at && !task.archived_at) continue;
			const column = taskWorkflowColumn(task);
			if (column === 'archived' || matchesDueFilters(task)) grouped[column].push(task);
		}

		for (const column of Object.keys(grouped) as ColumnKey[]) {
			grouped[column].sort((a, b) => compareProjectTasksForBucket(column, a, b));
		}
		return grouped;
	});

	function toggleDueFilter(filter: DueFilterKey) {
		const next = new Set(activeDueFilters);
		if (next.has(filter)) next.delete(filter);
		else next.add(filter);
		activeDueFilters = next;
	}

	function clearDueFilters() {
		activeDueFilters = new Set();
	}

	function dueFilterCount(filter: DueFilterKey): number {
		return (
			tasksCoverage?.buckets[filter]?.total ??
			boardTasks.filter((task) => getProjectTaskBoardBucket(task, asOfMs) === filter).length
		);
	}

	async function toggleArchivedColumn() {
		showArchived = !showArchived;
		if (showArchived && !archivedLoaded) await loadArchived();
	}

	let loadingTaskBuckets = $state<Set<ProjectActiveTaskBucketKey>>(new Set());
	let taskBucketErrors = $state<Partial<Record<ProjectActiveTaskBucketKey, string>>>({});

	async function loadMoreTasks(bucket: ProjectActiveTaskBucketKey) {
		if (!onLoadMoreTasks || loadingTaskBuckets.has(bucket)) return;
		loadingTaskBuckets = new Set(loadingTaskBuckets).add(bucket);
		taskBucketErrors = { ...taskBucketErrors, [bucket]: undefined };
		try {
			await onLoadMoreTasks(bucket);
		} catch (error) {
			taskBucketErrors = {
				...taskBucketErrors,
				[bucket]: error instanceof Error ? error.message : 'Failed to load more tasks'
			};
		} finally {
			const next = new Set(loadingTaskBuckets);
			next.delete(bucket);
			loadingTaskBuckets = next;
		}
	}

	const incompleteTaskBuckets = $derived.by(() => {
		if (!tasksCoverage || !onLoadMoreTasks) return [];
		const relevantBuckets =
			activeDueFilters.size > 0
				? ([...activeDueFilters] as ProjectActiveTaskBucketKey[])
				: (Object.keys(tasksCoverage.buckets) as ProjectActiveTaskBucketKey[]);
		return relevantBuckets.filter((bucket) => !tasksCoverage?.buckets[bucket]?.complete);
	});

	const visibleTaskCoverage = $derived.by(() => {
		if (!tasksCoverage) return null;
		if (activeDueFilters.size === 0) {
			return { returned: tasksCoverage.returned, total: tasksCoverage.total };
		}
		return [...activeDueFilters].reduce(
			(summary, bucket) => {
				const coverage = tasksCoverage?.buckets[bucket];
				return {
					returned: summary.returned + (coverage?.returned ?? 0),
					total: summary.total + (coverage?.total ?? 0)
				};
			},
			{ returned: 0, total: 0 }
		);
	});

	async function loadMoreVisibleTasks() {
		for (const bucket of incompleteTaskBuckets) await loadMoreTasks(bucket);
	}

	// ----------------------------------------------------------------
	// Drag state
	// ----------------------------------------------------------------
	let draggingTaskId = $state<string | null>(null);
	let dragOverColumn = $state<ColumnKey | null>(null);
	let pendingTaskIds = $state<Set<string>>(new Set());

	// Tasks just confirmed done — pulse the card as a small "nice, that's finished" beat.
	let recentlyCompletedIds = $state<Set<string>>(new Set());
	const completionTimers = new Map<string, ReturnType<typeof setTimeout>>();
	function celebrateCompletion(taskId: string) {
		recentlyCompletedIds = new Set(recentlyCompletedIds).add(taskId);
		const existing = completionTimers.get(taskId);
		if (existing) clearTimeout(existing);
		completionTimers.set(
			taskId,
			setTimeout(() => {
				const next = new Set(recentlyCompletedIds);
				next.delete(taskId);
				recentlyCompletedIds = next;
				completionTimers.delete(taskId);
			}, 900)
		);
	}
	$effect(() => () => {
		for (const timer of completionTimers.values()) clearTimeout(timer);
		completionTimers.clear();
	});

	function handleDragStart(event: DragEvent, task: Task) {
		if (!canEdit) {
			event.preventDefault();
			return;
		}
		draggingTaskId = task.id;
		if (event.dataTransfer) {
			event.dataTransfer.effectAllowed = 'move';
			event.dataTransfer.setData('text/plain', task.id);
		}
	}

	function handleDragEnd() {
		draggingTaskId = null;
		dragOverColumn = null;
	}

	function handleDragOver(event: DragEvent, col: ColumnDef) {
		if (!canEdit || !draggingTaskId) return;
		event.preventDefault();
		if (event.dataTransfer) {
			event.dataTransfer.dropEffect = col.dropAction === 'archive' ? 'move' : 'move';
		}
		dragOverColumn = col.key;
	}

	function handleDragLeave(col: ColumnDef) {
		if (dragOverColumn === col.key) dragOverColumn = null;
	}

	async function handleDrop(event: DragEvent, col: ColumnDef) {
		event.preventDefault();
		if (!canEdit) return;

		const taskId = event.dataTransfer?.getData('text/plain') ?? draggingTaskId;
		dragOverColumn = null;
		draggingTaskId = null;
		if (!taskId) return;

		const before = boardTasks.find((t) => t.id === taskId);
		if (!before) return;
		const base = sourceOf(taskId);
		// What stood before this drop, to put back if the request fails.
		const earlierMove = moves.get(taskId);
		const wasArchived = !!before.archived_at;

		// No-op guard: dropping on the column the task already lives in.
		if (taskWorkflowColumn(before) === col.key) return;

		// ----- Re-archive of an already-archived card → no-op -----
		if (col.dropAction === 'archive' && wasArchived) return;

		// ----- Archive (kept until restored or deleted) -----
		if (col.dropAction === 'archive') {
			// A task on someone's Google Calendar asks first (what happens to each event);
			// one without events archives straight away.
			if (await hasCalendarEvents(taskId)) {
				archiveCandidate = before;
				return;
			}
			await archiveDropped(before);
			return;
		}

		// ----- State change (with optional restore-from-archive first) -----
		if (col.dropAction === 'state' && col.targetState) {
			const target = col.targetState;
			pendingTaskIds = new Set(pendingTaskIds).add(taskId);
			setMove(taskId, {
				value: {
					...before,
					deleted_at: wasArchived ? null : before.deleted_at,
					archived_at: wasArchived ? null : before.archived_at,
					state_key: target,
					completed_at:
						target === 'done' ? (before.completed_at ?? new Date().toISOString()) : null
				} as Task,
				base
			});

			// Restored on the server: it is no longer an archived task. Its move, with no
			// list behind it, keeps showing it until the page's tasks include it.
			const leaveArchive = () => {
				archivedTasks = archivedTasks.filter((t) => t.id !== taskId);
			};

			// Track server-side success per step so a partial-failure rollback
			// can mirror server truth instead of clobbering it with `before`.
			let restoredOnServer = false;
			let patchedOnServer = false;

			try {
				// Step 1: if restoring from archive, clear deleted_at/archived_at first
				// so the follow-up PATCH can pass the "deleted_at IS NULL" filter.
				if (wasArchived) {
					const restoreRes = await fetch(`/api/onto/tasks/${taskId}/restore`, {
						method: 'POST',
						credentials: 'same-origin'
					});
					if (!restoreRes.ok) {
						const body = (await restoreRes.json().catch(() => null)) as {
							error?: string;
						} | null;
						throw new Error(body?.error || `Restore failed (${restoreRes.status})`);
					}
					restoredOnServer = true;
				}

				// Step 2: PATCH the new state. Skip the PATCH when restoring into
				// the bucket the task was already in (state already matches target).
				const needsPatch = !wasArchived || target !== before.state_key;
				if (needsPatch) {
					const res = await fetch(`/api/onto/tasks/${taskId}`, {
						method: 'PATCH',
						headers: { 'Content-Type': 'application/json' },
						credentials: 'same-origin',
						body: JSON.stringify({ state_key: target })
					});
					if (!res.ok) {
						const body = (await res.json().catch(() => null)) as {
							error?: string;
						} | null;
						throw new Error(body?.error || `Update failed (${res.status})`);
					}
					patchedOnServer = true;
				}

				// Both server steps succeeded — only now sync the count.
				if (restoredOnServer) {
					archivedTotal = Math.max(0, archivedTotal - 1);
					leaveArchive();
				}
				settleMove(taskId);
				if (target === 'done') celebrateCompletion(taskId);
				onTaskMoved?.(taskId, target);
			} catch (err) {
				// Rollback to whatever the server actually has, not to `before`:
				//   - restore failed → still archived, original state
				//   - restore succeeded but PATCH failed → restored, original state
				//   - both succeeded → unreachable (we'd be in the success path)
				if (restoredOnServer) {
					leaveArchive();
					settleMove(taskId, { ...before, deleted_at: null, archived_at: null } as Task);
				} else {
					setMove(taskId, earlierMove);
				}
				// Decrement archivedTotal here (instead of after restore) so the
				// count reflects server truth even on a partial failure.
				if (restoredOnServer && !patchedOnServer) {
					archivedTotal = Math.max(0, archivedTotal - 1);
				}
				toastService.error(err instanceof Error ? err.message : 'Could not move task');
			} finally {
				const next = new Set(pendingTaskIds);
				next.delete(taskId);
				pendingTaskIds = next;
			}
		}
	}

	// ----------------------------------------------------------------
	// Archive a dropped card, with the confirm's calendar choices if it asked
	// ----------------------------------------------------------------
	let archiveCandidate = $state<Task | null>(null);

	async function hasCalendarEvents(taskId: string): Promise<boolean> {
		try {
			const res = await fetch(`/api/onto/tasks/${taskId}/calendar-events`, {
				credentials: 'same-origin'
			});
			const body = await res.json().catch(() => null);
			// Can't tell: ask, rather than change calendars unseen.
			if (!res.ok || !body?.success) return true;
			return (body.data?.events ?? []).length > 0;
		} catch {
			return true;
		}
	}

	async function archiveDropped(
		before: Task,
		calendarEvents?: Record<string, 'delete' | 'keep'>
	) {
		const taskId = before.id;
		const base = sourceOf(taskId);
		const earlierMove = moves.get(taskId);
		const archivedAt = new Date().toISOString();
		const archivedTask = {
			...before,
			deleted_at: archivedAt,
			archived_at: archivedAt
		} as Task;
		pendingTaskIds = new Set(pendingTaskIds).add(taskId);
		setMove(taskId, { value: archivedTask, base });
		try {
			const res = await fetch(`/api/onto/tasks/${taskId}`, {
				method: 'DELETE',
				headers: { 'Content-Type': 'application/json' },
				credentials: 'same-origin',
				body: JSON.stringify(
					calendarEvents
						? { archive: true, calendar_events: calendarEvents }
						: { archive: true }
				)
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as { error?: string } | null;
				throw new Error(body?.error || `Archive failed (${res.status})`);
			}
			archivedTotal = archivedTotal + 1;
			// It is archived on the server now, so it belongs to the archived list. The
			// move keeps it in place until the page drops it from the active tasks.
			archivedTasks = [...archivedTasks.filter((t) => t.id !== taskId), archivedTask];
			settleMove(taskId);
			onTaskMoved?.(taskId, 'archived');
		} catch (err) {
			setMove(taskId, earlierMove);
			toastService.error(err instanceof Error ? err.message : 'Could not archive task');
		} finally {
			const next = new Set(pendingTaskIds);
			next.delete(taskId);
			pendingTaskIds = next;
		}
	}

	// ----------------------------------------------------------------
	// Delete from Archived (becomes a deleted task, erased in 30 days)
	// ----------------------------------------------------------------
	let deleteCandidate = $state<Task | null>(null);
	let deletingArchived = $state(false);

	async function deleteArchivedTask() {
		const task = deleteCandidate;
		if (!task || deletingArchived) return;
		deletingArchived = true;
		try {
			const res = await fetch(`/api/onto/tasks/${task.id}`, {
				method: 'DELETE',
				credentials: 'same-origin'
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as { error?: string } | null;
				throw new Error(body?.error || `Delete failed (${res.status})`);
			}
			archivedTasks = archivedTasks.filter((t) => t.id !== task.id);
			setMove(task.id, undefined);
			archivedTotal = Math.max(0, archivedTotal - 1);
			archivedServerReturned = Math.max(0, archivedServerReturned - 1);
			deleteCandidate = null;
		} catch (err) {
			toastService.error(err instanceof Error ? err.message : 'Could not delete task');
		} finally {
			deletingArchived = false;
		}
	}

	// ----------------------------------------------------------------
	// Display helpers
	// ----------------------------------------------------------------

	function priorityLabel(p: number | null | undefined): {
		label: string;
		className: string;
	} | null {
		if (typeof p !== 'number') return null;
		if (p <= 1) return { label: 'P1', className: 'text-muted-foreground' };
		if (p === 2) return { label: 'P2', className: 'text-muted-foreground' };
		if (p === 3) return { label: 'P3', className: 'text-muted-foreground' };
		return null;
	}

	function dueLabel(task: Task): { label: string; isOverdue: boolean } | null {
		const ref = task.due_at || task.start_at;
		const date = taskDateForDisplay(
			ref,
			task.due_at ? 'end' : 'start',
			null,
			task.due_at ? task.due_date : task.start_date
		);
		if (!date) return null;
		const diffMs = date.getTime() - Date.now();
		const diffDay = Math.round(diffMs / (1000 * 60 * 60 * 24));
		if (task.state_key === 'done' || task.deleted_at) {
			return {
				label: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
				isOverdue: false
			};
		}
		if (diffDay < 0) return { label: `${Math.abs(diffDay)}d late`, isOverdue: true };
		if (diffDay === 0) return { label: 'today', isOverdue: false };
		if (diffDay === 1) return { label: 'tomorrow', isOverdue: false };
		if (diffDay < 14) return { label: `in ${diffDay}d`, isOverdue: false };
		return {
			label: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
			isOverdue: false
		};
	}

	function archivedLabel(task: Task): string | null {
		if (!task.archived_at) return null;
		const date = new Date(task.archived_at);
		const diffMs = Date.now() - date.getTime();
		const diffDay = Math.round(diffMs / (1000 * 60 * 60 * 24));
		if (diffDay < 1) return 'archived today';
		if (diffDay === 1) return 'archived yesterday';
		if (diffDay < 14) return `archived ${diffDay}d ago`;
		return `archived ${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
	}

	function assigneeLabel(task: Task): string | null {
		const list = task.assignees ?? [];
		if (!list.length) return null;
		const first = list[0]!;
		const name = first.name?.trim() || first.email?.split('@')[0] || null;
		if (!name) return null;
		return list.length > 1 ? `${name} +${list.length - 1}` : name;
	}
</script>

<section class="kanban-board min-w-0 border-b border-border/70" aria-label="Task kanban board">
	<header class="flex flex-wrap items-center gap-2 border-b border-border/60 pb-3">
		{#if search}
			<div class="min-w-0 basis-full sm:basis-0 sm:flex-1">{@render search()}</div>
		{/if}
		<div class="flex w-full items-center gap-1 sm:w-auto">
			<button
				type="button"
				onclick={() => (showFilters = !showFilters)}
				aria-controls="task-board-filters"
				aria-expanded={showFilters}
				aria-label={activeDueFilters.size > 0
					? `Filters, ${activeDueFilters.size} active`
					: 'Filters'}
				class="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card motion-reduce:transition-none pressable
					{showFilters || activeDueFilters.size > 0
					? 'bg-accent/10 text-accent'
					: 'text-muted-foreground hover:bg-muted/50 hover:text-foreground'}"
			>
				<Filter class="h-3.5 w-3.5" />
				Filters
				{#if activeDueFilters.size > 0}
					<span
						class="inline-flex min-w-5 items-center justify-center rounded-md bg-accent px-1 text-2xs text-accent-foreground"
					>
						{activeDueFilters.size}
					</span>
				{/if}
			</button>
			{#if !publicPreview}
				<button
					type="button"
					onclick={() => void toggleArchivedColumn()}
					aria-controls="task-bucket-archived"
					aria-expanded={showArchived}
					aria-label={showArchived ? 'Hide archived tasks' : 'Show archived tasks'}
					class="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card motion-reduce:transition-none pressable
					{showArchived
						? 'bg-muted text-foreground'
						: 'text-muted-foreground hover:bg-muted/50 hover:text-foreground'}"
				>
					<Archive class="h-3.5 w-3.5" />
					<span>Archived</span>
					{#if archivedLoaded && archivedTotal > 0}
						<span class="font-mono text-2xs tabular-nums text-muted-foreground"
							>{archivedTotal}</span
						>
					{/if}
				</button>
			{/if}
			{#if createAction}<div class="ml-auto sm:ml-1">{@render createAction()}</div>{/if}
		</div>
	</header>

	{#if showFilters}
		<div
			id="task-board-filters"
			class="border-b border-border/60 bg-muted/15 px-3 py-3"
			transition:slide={slideMotion()}
		>
			<div
				class="flex flex-wrap items-center gap-2"
				role="group"
				aria-label="Due date filters"
			>
				<span class="mr-1 text-xs text-muted-foreground">Due date</span>
				{#each DUE_FILTERS as filter (filter.key)}
					{@const isActive = activeDueFilters.has(filter.key)}
					<button
						type="button"
						onclick={() => toggleDueFilter(filter.key)}
						aria-pressed={isActive}
						aria-label="Filter by {filter.label.toLowerCase()} tasks"
						class="inline-flex min-h-[44px] items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none pressable
							{isActive
							? 'border-accent/40 bg-accent/10 text-foreground'
							: 'border-border/70 bg-card text-muted-foreground hover:bg-muted/50 hover:text-foreground'}"
					>
						<filter.icon
							class="h-3.5 w-3.5 {filter.key === 'overdue'
								? 'text-destructive'
								: 'text-muted-foreground'}"
						/>
						<span>{filter.label}</span>
						<span class="font-mono text-2xs tabular-nums text-muted-foreground"
							>{dueFilterCount(filter.key)}</span
						>
					</button>
				{/each}
			</div>
		</div>
	{/if}

	{#if selectedDueFilters.length > 0}
		<div
			class="flex flex-wrap items-center gap-2 border-b border-border/50 px-3 py-2"
			aria-label="Active task filters"
		>
			{#each selectedDueFilters as filter (filter.key)}
				<button
					type="button"
					onclick={() => toggleDueFilter(filter.key)}
					aria-label="Remove {filter.label.toLowerCase()} filter"
					class="inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-accent/10 px-2 text-xs font-medium text-foreground transition-colors hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
				>
					{filter.label}
					<X class="h-3 w-3 text-muted-foreground" />
				</button>
			{/each}
			<button
				type="button"
				onclick={clearDueFilters}
				class="min-h-[32px] rounded-lg px-2 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
			>
				Clear filters
			</button>
		</div>
	{/if}

	{#snippet columnView(col: ColumnDef)}
		{@const items = tasksByColumn[col.key] ?? []}
		{@const isOver = dragOverColumn === col.key}
		{@const isArchive = col.key === 'archived'}
		<div
			id="task-bucket-{col.key}"
			data-column-key={col.key}
			tabindex="-1"
			class="kanban-column flex min-h-[220px] flex-col rounded-xl border bg-card/45 transition-colors
				{isOver
				? 'border-foreground/60 bg-foreground/[0.06] ring-1 ring-foreground/20'
				: 'border-border/60'}"
			ondragover={(e) => handleDragOver(e, col)}
			ondragleave={() => handleDragLeave(col)}
			ondrop={(e) => handleDrop(e, col)}
			role="region"
			aria-label="{col.label} column"
		>
			<div
				class="flex items-center justify-between gap-2 border-b border-border/40 px-3 py-3"
			>
				<div class="flex min-w-0 items-center gap-2">
					<col.icon
						class="h-3.5 w-3.5 shrink-0 text-muted-foreground"
						aria-hidden="true"
					/>
					<span class="truncate text-sm font-medium text-foreground">
						{col.label}
					</span>
					<span class="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
						{isArchive && archivedLoaded ? archivedTotal : items.length}
					</span>
				</div>
			</div>

			<!-- Archived tasks are fetched only after the secondary column is opened. -->
			{#if isArchive && !archivedLoaded}
				<div class="px-3 pt-2">
					<button
						type="button"
						onclick={() => void loadArchived()}
						disabled={archivedLoading}
						class="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-2 py-2 text-2xs font-medium text-foreground/80 transition-colors hover:bg-muted/60 hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-50 motion-reduce:transition-none pressable"
					>
						{#if archivedLoading}
							<LoaderCircle
								class="w-3.5 h-3.5 animate-spin motion-reduce:animate-none"
							/> Loading…
						{:else}
							<RefreshCw class="w-3.5 h-3.5" /> Try loading archived again
						{/if}
					</button>
					{#if archivedError}
						<p class="mt-1 text-xs text-destructive">{archivedError}</p>
					{/if}
				</div>
			{/if}

			<div class="max-h-[520px] flex-1 space-y-2 overflow-y-auto p-2">
				{#if items.length === 0}
					<div
						class="rounded-lg border border-dashed border-border/60 px-3 py-6 text-center text-xs text-muted-foreground/70"
					>
						{#if isArchive}
							{archivedLoaded
								? 'No archived tasks'
								: 'Drag a card here to archive it'}
						{:else if activeDueFilters.size > 0}
							No matching tasks
						{:else}
							{canEdit ? 'Drop tasks here' : 'No tasks'}
						{/if}
					</div>
				{:else}
					{#each items as task (task.id)}
						{@const due = dueLabel(task)}
						{@const prio = priorityLabel(task.priority)}
						{@const assignee = assigneeLabel(task)}
						{@const archivedAt = archivedLabel(task)}
						{@const isPending = pendingTaskIds.has(task.id)}
						{@const isDragging = draggingTaskId === task.id}
						{@const isArchivedCard = !!task.archived_at}
						{@const justCreated = recentlyCreated?.has(task.id) ?? false}
						{@const justCompleted = recentlyCompletedIds.has(task.id)}
						{@const freshFlag = freshness?.flagFor('task', task.id) ?? null}
						{@const canDeleteArchived = isArchivedCard && canEdit}
						<div {@attach staggerIn()} class="relative">
							<button
								type="button"
								draggable={canEdit}
								ondragstart={(e) => handleDragStart(e, task)}
								ondragend={handleDragEnd}
								onclick={() => onEditTask(task.id)}
								{@attach publicPreview ? undefined : preloadEntityModal('task')}
								title={isArchivedCard
									? 'Drag to a state column to restore'
									: undefined}
								class="group min-h-[44px] w-full rounded-lg border border-border bg-card px-3 py-2 text-left shadow-none transition-colors hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none pressable
								{isDragging ? 'opacity-40' : ''}
								{isPending ? 'opacity-70' : ''}
								{isArchivedCard ? 'opacity-70' : ''}
								{justCreated ? 'entity-just-created' : ''}
								{justCompleted ? 'task-just-completed' : ''}
								{freshFlag || canDeleteArchived ? 'pb-8' : ''}
								{canEdit ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'}"
							>
								<p
									class="text-sm font-medium text-foreground line-clamp-2 leading-snug
									{col.key === 'done' || isArchivedCard ? 'text-muted-foreground' : ''}"
								>
									{task.title}
								</p>
								{#if task.description && col.key !== 'done'}
									<p
										class="mt-1 line-clamp-1 text-xs leading-snug text-muted-foreground"
									>
										{task.description}
									</p>
								{/if}
								{#if prio || due || assignee || archivedAt}
									<div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
										{#if prio && !isArchivedCard}
											<span
												class="font-mono text-2xs tabular-nums {prio.className}"
												>{prio.label}</span
											>
										{/if}
										{#if due}
											<span
												class="inline-flex items-center gap-1 text-2xs {due.isOverdue
													? 'text-destructive'
													: 'text-muted-foreground'}"
											>
												{#if !due.isOverdue}
													<Clock class="h-3 w-3" />
												{/if}
												{due.label}
											</span>
										{/if}
										{#if assignee && !isArchivedCard}
											<span
												class="inline-flex items-center gap-1 text-2xs text-muted-foreground"
											>
												<User class="h-3 w-3" />
												{assignee}
											</span>
										{/if}
										{#if archivedAt}
											<span
												class="inline-flex items-center gap-1 text-2xs text-muted-foreground/80"
											>
												<Clock class="w-3 h-3" />
												{archivedAt}
											</span>
										{/if}
									</div>
								{/if}
							</button>
							{#if freshFlag}
								<FreshnessBadge
									kind="task"
									id={task.id}
									flag={freshFlag}
									class="absolute bottom-2 left-3 z-10"
								/>
							{/if}
							{#if canDeleteArchived}
								<button
									type="button"
									onclick={() => (deleteCandidate = task)}
									disabled={isPending}
									aria-label="Delete {task.title}"
									class="absolute bottom-2 right-3 z-10 inline-flex min-h-6 items-center gap-1 rounded-lg border border-border bg-muted/60 px-2 py-1 text-2xs font-medium text-muted-foreground transition-colors hover:border-destructive/40 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none"
								>
									<Trash2 class="h-3 w-3" />
									Delete
								</button>
							{/if}
						</div>
					{/each}
				{/if}

				{#if isArchive && archivedLoaded && archivedHasMore}
					<button
						type="button"
						onclick={() => void loadArchived(true)}
						disabled={archivedLoading}
						class="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-2 py-2 text-2xs font-medium text-foreground/80 transition-colors hover:bg-muted/60 hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-50 motion-reduce:transition-none pressable"
					>
						{#if archivedLoading}
							<LoaderCircle
								class="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
							/>
							Loading…
						{:else}
							Load more ({archivedServerReturned}/{archivedTotal})
						{/if}
					</button>
				{/if}
			</div>
		</div>
	{/snippet}

	<!-- Board: single horizontally-scrollable row. Four workflow columns share
	     the desktop width and keep a 270px minimum before the row scrolls. The
	     right-edge fade makes "more columns" obvious when macOS hides the
	     scrollbar (Hyperplexed: make scrollability visible). -->
	<div class="relative">
		<div class="kanban-scroll overflow-x-auto py-3">
			<div class="grid grid-flow-col auto-cols-[minmax(270px,1fr)] gap-3">
				{#each WORKFLOW_COLUMNS as col (col.key)}
					{@render columnView(col)}
				{/each}
				{#if showArchived}
					{@render columnView(ARCHIVED_COLUMN)}
				{/if}
			</div>
		</div>
		<div
			class="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-background to-transparent"
			aria-hidden="true"
		></div>
	</div>

	{#if incompleteTaskBuckets.length > 0 && visibleTaskCoverage}
		<footer
			class="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 px-3 py-2"
		>
			<div>
				<p class="text-xs text-muted-foreground">
					Showing {visibleTaskCoverage.returned} of {visibleTaskCoverage.total}
					{activeDueFilters.size > 0 ? 'matching tasks' : 'tasks'}
				</p>
				{#each incompleteTaskBuckets as bucket (bucket)}
					{#if taskBucketErrors[bucket]}
						<p class="text-xs text-destructive">{taskBucketErrors[bucket]}</p>
					{/if}
				{/each}
			</div>
			<button
				type="button"
				onclick={() => void loadMoreVisibleTasks()}
				disabled={loadingTaskBuckets.size > 0}
				aria-label="Load more tasks ({visibleTaskCoverage.returned}/{visibleTaskCoverage.total})"
				class="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs font-medium text-foreground transition-colors hover:bg-muted/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none pressable"
			>
				{#if loadingTaskBuckets.size > 0}
					<LoaderCircle class="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
					Loading…
				{:else}
					Load more
				{/if}
			</button>
		</footer>
	{/if}
</section>

{#if archiveCandidate}
	<EntityRemoveConfirm
		kind="task"
		id={archiveCandidate.id}
		{projectId}
		name={archiveCandidate.title}
		action="Archive"
		onconfirm={(result) => {
			// Read it before closing: the confirm's props go null with it.
			const dropped = archiveCandidate;
			archiveCandidate = null;
			if (dropped) void archiveDropped(dropped, result.calendarEvents);
		}}
		oncancel={() => (archiveCandidate = null)}
	/>
{/if}

{#if deleteCandidate}
	<ConfirmationModal
		isOpen={!!deleteCandidate}
		title="Delete task"
		confirmText="Delete task"
		confirmVariant="danger"
		loading={deletingArchived}
		loadingText="Deleting..."
		icon="danger"
		onconfirm={() => void deleteArchivedTask()}
		oncancel={() => (deleteCandidate = null)}
	>
		{#snippet content()}
			<p class="text-sm text-muted-foreground">
				“{deleteCandidate?.title}” leaves the archive now and is erased for good after 30
				days.
			</p>
		{/snippet}
	</ConfirmationModal>
{/if}

<style>
	/* A brief success-green pulse when a task is confirmed done. The global
	   reduced-motion guard (app.css) neutralizes this for opted-out users. */
	@keyframes task-completed-pulse {
		0% {
			box-shadow: 0 0 0 0 hsl(var(--success) / 0);
		}
		40% {
			transform: scale(1.015);
			box-shadow:
				0 0 0 2px hsl(var(--success) / 0.5),
				0 8px 22px -10px hsl(var(--success) / 0.55);
		}
		100% {
			transform: scale(1);
			box-shadow: 0 0 0 0 hsl(var(--success) / 0);
		}
	}
	.task-just-completed {
		animation: task-completed-pulse 0.7s cubic-bezier(0.22, 1, 0.36, 1);
	}

	.kanban-board {
		container-type: inline-size;
	}

	@container (max-width: 639px) {
		.kanban-scroll {
			scroll-snap-type: x mandatory;
		}

		.kanban-column {
			scroll-snap-align: start;
		}

		.kanban-column[data-column-key='in_progress'] {
			order: 1;
		}

		.kanban-column[data-column-key='backlog'] {
			order: 2;
		}

		.kanban-column[data-column-key='blocked'] {
			order: 3;
		}

		.kanban-column[data-column-key='done'] {
			order: 4;
		}

		.kanban-column[data-column-key='archived'] {
			order: 5;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.task-just-completed {
			animation: none;
		}
	}
</style>
