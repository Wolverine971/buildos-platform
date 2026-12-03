<!-- apps/web/src/lib/components/ontology/TaskEditModal.svelte -->
<!--
	Task Edit Modal Component

	Provides full CRUD operations for tasks within the BuildOS ontology system:
	- Edit task details (title, description, priority, state, etc.)
	- Select task state from enum dropdown
	- Manage recurring task series
	- Delete tasks with confirmation

	Documentation:
	- Ontology System Overview: /apps/web/docs/features/ontology/README.md
	- Data Models & Schema: /apps/web/docs/features/ontology/DATA_MODELS.md
	- Implementation Guide: /apps/web/docs/features/ontology/IMPLEMENTATION_SUMMARY.md
	- Modal Design Patterns: /apps/web/docs/technical/components/modals/TECHNICAL_ANALYSIS.md

	Related Files:
	- API Endpoints: /apps/web/src/routes/api/onto/tasks/[id]/+server.ts
	- Create Modal: /apps/web/src/lib/components/ontology/TaskCreateModal.svelte
-->
<script lang="ts">
	import { tick } from 'svelte';
	import { slide } from 'svelte/transition';
	import { slideMotion } from '$lib/components/project/v2/board-a11y';
	import {
		Save,
		Loader,
		LoaderCircle,
		Sparkles,
		Trash2,
		ListChecks,
		X,
		ChevronDown,
		CalendarRange,
		CircleAlert,
		Repeat,
		Activity,
		SlidersHorizontal,
		Link as LinkIcon,
		Image as ImageIcon,
		Tag as TagIcon,
		Eye,
		Pencil,
		CircleCheck,
		RotateCcw
	} from '$lib/icons/lucide';
	import { getProseClasses, renderTaskMarkdown } from '$lib/utils/markdown';
	import Button from '$lib/components/ui/Button.svelte';
	import OrganizeEntryButton from '$lib/components/organize/OrganizeEntryButton.svelte';
	import Modal from '$lib/components/ui/Modal.svelte';
	import Select from '$lib/components/ui/Select.svelte';
	import TextInput from '$lib/components/ui/TextInput.svelte';
	import Textarea from '$lib/components/ui/Textarea.svelte';
	import Card from '$lib/components/ui/Card.svelte';
	import CardBody from '$lib/components/ui/CardBody.svelte';
	import TaskAssigneeSelector from './TaskAssigneeSelector.svelte';
	import TaskAffectedWork from './TaskAffectedWork.svelte';
	import LinkedEntities from './linked-entities/LinkedEntities.svelte';
	import TaskEntityPopover from '$lib/components/task-entities/TaskEntityPopover.svelte';
	import TaskKeyDetails from '$lib/components/task-entities/TaskKeyDetails.svelte';
	import { entityMentions } from '$lib/components/task-entities/entity-mentions';
	import { TaskEntities } from '$lib/components/task-entities/task-entities.svelte';
	import TaskEditModal from './TaskEditModal.svelte';
	import TagsDisplay from './TagsDisplay.svelte';
	import EntityActivityLog from './EntityActivityLog.svelte';
	import EntityCommentsSection from './EntityCommentsSection.svelte';
	import EntityModalDetailsDrawer from './EntityModalDetailsDrawer.svelte';
	import EntityModalHeader from './EntityModalHeader.svelte';
	import ImageAssetsPanel from './ImageAssetsPanel.svelte';
	import EntityCollaborationAction from './EntityCollaborationAction.svelte';
	import { TASK_STATES } from '$lib/types/onto';
	import type { EntityKind } from './linked-entities/linked-entities.types';
	// Lazy-loaded modal components for better initial load performance
	type TaskSeriesModalLazy = typeof import('./TaskSeriesModal.svelte').default | null;
	type DocumentModalLazy = typeof import('./DocumentModal.svelte').default | null;
	type GoalEditModalLazy = typeof import('./GoalEditModal.svelte').default | null;
	type PlanEditModalLazy = typeof import('./PlanEditModal.svelte').default | null;
	type AgentChatModalLazy =
		| typeof import('$lib/components/agent/AgentChatModal.svelte').default
		| null;
	let TaskSeriesModalComponent = $state<TaskSeriesModalLazy>(null);
	let DocumentModalComponent = $state<DocumentModalLazy>(null);
	let GoalEditModalComponent = $state<GoalEditModalLazy>(null);
	let PlanEditModalComponent = $state<PlanEditModalLazy>(null);
	let AgentChatModalComponent = $state<AgentChatModalLazy>(null);

	async function loadTaskSeriesModal() {
		if (!TaskSeriesModalComponent) {
			const mod = await import('./TaskSeriesModal.svelte');
			TaskSeriesModalComponent = mod.default;
		}
		return TaskSeriesModalComponent;
	}

	async function loadDocumentModal() {
		if (!DocumentModalComponent) {
			const mod = await import('./DocumentModal.svelte');
			DocumentModalComponent = mod.default;
		}
		return DocumentModalComponent;
	}

	async function loadGoalEditModal() {
		if (!GoalEditModalComponent) {
			const mod = await import('./GoalEditModal.svelte');
			GoalEditModalComponent = mod.default;
		}
		return GoalEditModalComponent;
	}

	async function loadPlanEditModal() {
		if (!PlanEditModalComponent) {
			const mod = await import('./PlanEditModal.svelte');
			PlanEditModalComponent = mod.default;
		}
		return PlanEditModalComponent;
	}

	async function loadAgentChatModal() {
		if (!AgentChatModalComponent) {
			const mod = await import('$lib/components/agent/AgentChatModal.svelte');
			AgentChatModalComponent = mod.default;
		}
		return AgentChatModalComponent;
	}

	import ConfirmationModal from '$lib/components/ui/ConfirmationModal.svelte';
	import { toastService } from '$lib/stores/toast.store';
	import { format } from 'date-fns';
	import type { ProjectFocus } from '$lib/types/agent-chat-enhancement';
	import { logOntologyClientError } from '$lib/utils/ontology-client-logger';
	import { changedFormFields } from '$lib/utils/form-patch';
	import { fetchEntityModalData } from '$lib/components/project/entity-modal-data';
	import { plainDayOf } from '$lib/utils/date-only-semantics';

	interface Props {
		taskId: string;
		projectId: string;
		onClose: () => void;
		onUpdated?: () => void;
		onDeleted?: () => void;
		onLoaded?: () => void;
	}

	let { taskId, projectId, onClose, onUpdated, onDeleted, onLoaded }: Props = $props();

	let modalOpen = $state(true);
	let task = $state<any>(null);
	// Names in the description open a card; the few key details sit under the title.
	const taskEntities = new TaskEntities(() => ({
		taskId: task ? taskId : null,
		title: task?.title ?? '',
		description: task?.description ?? null
	}));
	let isLoading = $state(true);
	let isSaving = $state(false);
	let isDeleting = $state(false);
	let isGeneratingTitle = $state(false);
	let titleGenerationError = $state('');
	let error = $state('');
	let showDeleteConfirm = $state(false);
	let hasCalendarLink = $state(false);
	let deleteFromCalendar = $state(true);
	let _hasChanges = $state(false);
	let taskLoadController: AbortController | null = null;
	let taskLoadRequestId = 0;
	let calendarLinkStatusController: AbortController | null = null;
	let calendarLinkStatusRequestId = 0;
	let taskSessionEpoch = 0;
	let initialForm = $state.raw<ReturnType<typeof formSnapshot> | null>(null);

	type TaskSession = {
		taskId: string;
		projectId: string;
		epoch: number;
	};

	let seriesModalSession: TaskSession | null = null;

	// Form fields
	let title = $state('');
	let description = $state('');
	// Read-first: a written description renders as markdown until the user asks to edit it.
	let descriptionEditing = $state(false);
	let priority = $state<number>(3);
	let stateKey = $state('todo');
	let typeKey = $state('task.default');
	let startAt = $state('');
	let dueAt = $state('');
	let completedAt = $state('');
	let assigneeActorIds = $state<string[]>([]);
	let showSeriesModal = $state(false);
	let showSeriesDeleteConfirm = $state(false);
	let isDeletingSeries = $state(false);
	let seriesActionError = $state('');

	// Document modal state
	let documentModalOpen = $state(false);
	let documentIdForModal = $state<string | null>(null);

	// Modal states for linked entity navigation
	let showGoalModal = $state(false);
	let selectedGoalIdForModal = $state<string | null>(null);
	let showPlanModal = $state(false);
	let selectedPlanIdForModal = $state<string | null>(null);
	let showLinkedTaskModal = $state(false);
	let selectedLinkedTaskId = $state<string | null>(null);
	let showChatModal = $state(false);
	let showActivityLog = $state(false);
	let showLinkedEntities = $state(false);
	let showImages = $state(false);

	type SurfaceBadgeVariant = 'default' | 'success' | 'warning' | 'error' | 'info' | 'accent';

	const TASK_STATE_META: Record<
		string,
		{ label: string; variant: SurfaceBadgeVariant; note: string }
	> = {
		todo: {
			label: 'To do',
			variant: 'default',
			note: 'Ready to be picked up.'
		},
		in_progress: {
			label: 'In progress',
			variant: 'info',
			note: 'Actively being worked on.'
		},
		blocked: {
			label: 'Blocked',
			variant: 'warning',
			note: 'Waiting on something else first.'
		},
		done: {
			label: 'Done',
			variant: 'success',
			note: 'Completed and out of the queue.'
		}
	};

	const PRIORITY_META: Record<
		number,
		{ label: string; variant: SurfaceBadgeVariant; note: string }
	> = {
		1: {
			label: 'P1 Critical',
			variant: 'error',
			note: 'Needs immediate attention.'
		},
		2: {
			label: 'P2 High',
			variant: 'warning',
			note: 'Important enough to prioritize soon.'
		},
		3: {
			label: 'P3 Medium',
			variant: 'info',
			note: 'Standard working priority.'
		},
		4: {
			label: 'P4 Low',
			variant: 'default',
			note: 'Can wait without much risk.'
		},
		5: {
			label: 'P5 Nice to have',
			variant: 'accent',
			note: 'Optional work when there is slack.'
		}
	};

	function parseDisplayDate(value: Date | string | null | undefined): Date | null {
		if (!value) return null;
		const date = value instanceof Date ? value : new Date(value);
		return Number.isNaN(date.getTime()) ? null : date;
	}

	function formatSurfaceDate(
		value: Date | string | null | undefined,
		pattern: string = 'PPp',
		fallback: string = 'Not set'
	): string {
		const date = parseDisplayDate(value);
		return date ? format(date, pattern) : fallback;
	}

	function formatTaskTypeLabel(value: string | null | undefined): string {
		if (!value || value === 'task.default') return 'General task';

		return value
			.replace(/^task\./, '')
			.split(/[._]/)
			.filter(Boolean)
			.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
			.join(' ');
	}

	function getStateMeta(value: string) {
		return (
			TASK_STATE_META[value] ?? {
				label: value,
				variant: 'default' as SurfaceBadgeVariant,
				note: 'Custom workflow state.'
			}
		);
	}

	function getPriorityMeta(value: number) {
		return (
			PRIORITY_META[value] ??
			PRIORITY_META[3] ?? {
				label: 'P3 Medium',
				variant: 'info' as SurfaceBadgeVariant,
				note: 'Standard working priority.'
			}
		);
	}

	const detailsFormId = $derived(`task-edit-${taskId}-details`);
	const titleInputId = $derived(`task-edit-${taskId}-title`);
	const descriptionInputId = $derived(`task-edit-${taskId}-description`);
	const startDateInputId = $derived(`task-edit-${taskId}-start-date`);
	const dueDateInputId = $derived(`task-edit-${taskId}-due-date`);
	const assigneesGroupId = $derived(`task-edit-${taskId}-assignees`);

	const seriesMeta = $derived.by(() => {
		if (!task?.props || typeof task.props !== 'object') return null;
		const meta = (task.props as Record<string, any>).series;
		return meta && typeof meta === 'object' ? meta : null;
	});

	const seriesId = $derived.by(() => {
		if (!task?.props || typeof task.props !== 'object') {
			return null;
		}
		return (task.props as Record<string, any>).series_id ?? null;
	});

	const isSeriesMaster = $derived(seriesMeta?.role === 'master');
	const isSeriesInstance = $derived(seriesMeta?.role === 'instance');
	const stateMeta = $derived.by(() => getStateMeta(stateKey));
	const priorityMeta = $derived.by(() => getPriorityMeta(priority));
	const taskTypeLabel = $derived.by(() => formatTaskTypeLabel(typeKey || task?.type_key));
	const assigneeSummary = $derived.by(() => {
		if (assigneeActorIds.length === 0) return 'Unassigned';
		if (assigneeActorIds.length === 1) return '1 assignee';
		return `${assigneeActorIds.length} assignees`;
	});
	const scheduleSummary = $derived.by(() => {
		const startDate = parseDisplayDate(startAt || task?.start_at);
		const dueDate = parseDisplayDate(dueAt || task?.due_at);

		if (startDate && dueDate) {
			return `${format(startDate, 'EEE, MMM d · p')} to ${format(dueDate, 'EEE, MMM d · p')}`;
		}

		if (startDate) {
			return `Starts ${format(startDate, 'EEE, MMM d · p')}`;
		}

		if (dueDate) {
			return `Due ${format(dueDate, 'EEE, MMM d · p')}`;
		}

		return 'No schedule defined yet';
	});
	const dueMeta = $derived.by(() => {
		const dueDate = parseDisplayDate(dueAt || task?.due_at);

		if (!dueDate) return null;
		if (stateKey === 'done') {
			return {
				label: 'Completed',
				variant: 'success' as SurfaceBadgeVariant,
				note: completedAt
					? `Finished ${formatSurfaceDate(completedAt, 'MMM d, p')}`
					: 'Task is marked complete.'
			};
		}

		if (dueDate.getTime() < Date.now()) {
			return {
				label: 'Overdue',
				variant: 'error' as SurfaceBadgeVariant,
				note: `Deadline passed ${formatSurfaceDate(dueDate, 'MMM d, p')}`
			};
		}

		return {
			label: 'Scheduled',
			variant: 'info' as SurfaceBadgeVariant,
			note: `Due ${formatSurfaceDate(dueDate, 'MMM d, p')}`
		};
	});
	const recurrenceSummary = $derived.by(() => {
		if (isSeriesMaster && seriesMeta) {
			if (seriesMeta.instance_count) {
				return `${seriesMeta.instance_count} upcoming instance${seriesMeta.instance_count === 1 ? '' : 's'}`;
			}
			return 'Recurring series';
		}

		if (isSeriesInstance) {
			return 'Part of a recurring series';
		}

		return 'Does not repeat';
	});

	// Build focus for chat about this task
	const entityFocus = $derived.by((): ProjectFocus | null => {
		if (!task || !projectId) return null;
		return {
			focusType: 'task',
			focusEntityId: taskId,
			focusEntityName: task.title || 'Untitled task',
			projectId: projectId,
			projectName: task.project?.name || 'Project'
		};
	});

	function captureTaskSession(): TaskSession {
		return { taskId, projectId, epoch: taskSessionEpoch };
	}

	function isCurrentTaskSession(session: TaskSession): boolean {
		return (
			modalOpen &&
			session.epoch === taskSessionEpoch &&
			session.taskId === taskId &&
			session.projectId === projectId
		);
	}

	function resetTaskSessionState() {
		initialForm = null;
		cancelCalendarLinkStatusLoad();
		isSaving = false;
		isDeleting = false;
		isGeneratingTitle = false;
		titleGenerationError = '';
		showDeleteConfirm = false;
		hasCalendarLink = false;
		deleteFromCalendar = true;
		showSeriesModal = false;
		seriesModalSession = null;
		showSeriesDeleteConfirm = false;
		isDeletingSeries = false;
		seriesActionError = '';
		documentModalOpen = false;
		documentIdForModal = null;
		showGoalModal = false;
		selectedGoalIdForModal = null;
		showPlanModal = false;
		selectedPlanIdForModal = null;
		showLinkedTaskModal = false;
		selectedLinkedTaskId = null;
		showChatModal = false;
	}

	// Load task data when the task or its project context changes.
	$effect(() => {
		const requestedTaskId = taskId;
		const requestedProjectId = projectId;
		const isModalOpen = modalOpen;
		taskSessionEpoch += 1;
		resetTaskSessionState();

		if (!isModalOpen || !requestedTaskId) {
			isLoading = false;
			return;
		}

		void loadTask(requestedTaskId, requestedProjectId);
		return cancelTaskLoad;
	});

	$effect(() => {
		const session = captureTaskSession();
		if (!showDeleteConfirm) {
			cancelCalendarLinkStatusLoad();
			hasCalendarLink = false;
			return;
		}

		void loadCalendarLinkStatus(session);
		return cancelCalendarLinkStatusLoad;
	});

	/**
	 * A plain due date opens as 11:59 PM on its own day, so a teammate in
	 * another timezone sees the day it was set for, not a shifted clock time.
	 */
	function dueInputValue(value: string, plainDate?: string | null): string {
		const calendarDate = plainDayOf(value, 'end', null, plainDate);
		return calendarDate ? `${calendarDate}T23:59` : formatDateTimeForInput(value);
	}

	/** A plain start date opens as 12:00 AM on its own day. */
	function startInputValue(value: string, plainDate?: string | null): string {
		const calendarDate = plainDayOf(value, 'start', null, plainDate);
		return calendarDate ? `${calendarDate}T00:00` : formatDateTimeForInput(value);
	}

	function formatDateTimeForInput(date: Date | string | null): string {
		if (!date) return '';
		try {
			const dateObj = typeof date === 'string' ? new Date(date) : date;
			if (isNaN(dateObj.getTime())) return '';
			return format(dateObj, "yyyy-MM-dd'T'HH:mm");
		} catch (error) {
			console.warn('Failed to format datetime for input:', date, error);
			return '';
		}
	}

	async function generateTitle(): Promise<void> {
		const session = captureTaskSession();
		const desc = description.trim();
		if (!desc || isGeneratingTitle) return;

		isGeneratingTitle = true;
		titleGenerationError = '';
		try {
			const response = await fetch('/api/onto/tasks/generate-title', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ description: desc })
			});
			const result = await response.json();
			if (!isCurrentTaskSession(session)) return;

			if (!response.ok) {
				throw new Error(result?.error || 'Failed to generate title');
			}
			const generated = result?.data?.title;
			if (typeof generated === 'string' && generated.trim()) {
				title = generated.trim();
			} else {
				throw new Error('Empty title returned');
			}
		} catch (err) {
			if (!isCurrentTaskSession(session)) return;

			console.error('Error generating task title:', err);
			titleGenerationError = err instanceof Error ? err.message : 'Failed to generate title';
		} finally {
			if (isCurrentTaskSession(session)) {
				isGeneratingTitle = false;
			}
		}
	}

	function parseDateTimeFromInput(value: string): string | null {
		if (!value) return null;
		try {
			const date = new Date(value);
			if (isNaN(date.getTime())) return null;
			return date.toISOString();
		} catch (error) {
			console.warn('Failed to parse datetime from input:', value, error);
			return null;
		}
	}

	function cancelTaskLoad() {
		taskLoadRequestId += 1;
		taskLoadController?.abort();
		taskLoadController = null;
	}

	function isCurrentTaskLoad(
		requestId: number,
		requestedTaskId: string,
		requestedProjectId: string,
		controller: AbortController
	): boolean {
		return (
			modalOpen &&
			requestId === taskLoadRequestId &&
			requestedTaskId === taskId &&
			requestedProjectId === projectId &&
			taskLoadController === controller &&
			!controller.signal.aborted
		);
	}

	async function loadTask(
		requestedTaskId: string = taskId,
		requestedProjectId: string = projectId
	) {
		taskLoadRequestId += 1;
		const requestId = taskLoadRequestId;
		taskLoadController?.abort();
		const controller = new AbortController();
		taskLoadController = controller;

		try {
			isLoading = true;
			error = '';
			const response = await fetchEntityModalData('task', requestedTaskId, controller.signal);

			if (!response.ok) throw new Error('Failed to load task');

			const data = await response.json();
			if (!isCurrentTaskLoad(requestId, requestedTaskId, requestedProjectId, controller))
				return;

			const loadedTask = data.data?.task;
			task = loadedTask;

			if (loadedTask) {
				title = loadedTask.title || '';
				description = loadedTask.description || '';
				descriptionEditing = !description.trim();
				priority = loadedTask.priority || 3;
				stateKey = loadedTask.state_key || 'todo';
				typeKey = loadedTask.type_key || 'task.default';
				startAt = loadedTask.start_at
					? startInputValue(loadedTask.start_at, loadedTask.start_date)
					: '';
				dueAt = loadedTask.due_at
					? dueInputValue(loadedTask.due_at, loadedTask.due_date)
					: '';
				completedAt = loadedTask.completed_at || '';
				assigneeActorIds = Array.isArray(loadedTask.assignees)
					? loadedTask.assignees
							.map((assignee: { actor_id?: string }) => assignee.actor_id)
							.filter((actorId: string | undefined): actorId is string =>
								Boolean(actorId)
							)
					: [];
				seriesActionError = '';
				showSeriesDeleteConfirm = false;
				initialForm = formSnapshot();
			}
		} catch (err) {
			if (
				(err as Error)?.name === 'AbortError' ||
				!isCurrentTaskLoad(requestId, requestedTaskId, requestedProjectId, controller)
			) {
				return;
			}

			console.error('Error loading task:', err);
			void logOntologyClientError(err, {
				endpoint: `/api/onto/tasks/${requestedTaskId}/full?include_linked=false`,
				method: 'GET',
				projectId: requestedProjectId,
				entityType: 'task',
				entityId: requestedTaskId,
				operation: 'task_load'
			});
			error = 'Failed to load task';
		} finally {
			if (isCurrentTaskLoad(requestId, requestedTaskId, requestedProjectId, controller)) {
				isLoading = false;
				taskLoadController = null;
				onLoaded?.();
			}
		}
	}

	function cancelCalendarLinkStatusLoad() {
		calendarLinkStatusRequestId += 1;
		calendarLinkStatusController?.abort();
		calendarLinkStatusController = null;
	}

	function isCurrentCalendarLinkStatusLoad(
		session: TaskSession,
		requestId: number,
		controller: AbortController
	): boolean {
		return (
			showDeleteConfirm &&
			isCurrentTaskSession(session) &&
			requestId === calendarLinkStatusRequestId &&
			calendarLinkStatusController === controller &&
			!controller.signal.aborted
		);
	}

	async function loadCalendarLinkStatus(session: TaskSession) {
		calendarLinkStatusController?.abort();
		const controller = new AbortController();
		const requestId = ++calendarLinkStatusRequestId;
		calendarLinkStatusController = controller;

		if (!session.projectId || !session.taskId) {
			if (isCurrentCalendarLinkStatusLoad(session, requestId, controller)) {
				hasCalendarLink = false;
				calendarLinkStatusController = null;
			}
			return;
		}

		try {
			const response = await fetch(
				`/api/onto/projects/${session.projectId}/events?owner_type=task&owner_id=${session.taskId}&limit=10`,
				{ signal: controller.signal }
			);
			if (!isCurrentCalendarLinkStatusLoad(session, requestId, controller)) return;

			if (!response.ok) {
				hasCalendarLink = false;
				return;
			}

			const result = await response.json();
			if (!isCurrentCalendarLinkStatusLoad(session, requestId, controller)) return;

			const events = result?.data?.events ?? [];

			hasCalendarLink = events.some((event: any) => {
				const syncRows = event.onto_event_sync || [];
				const props = event.props || {};
				return (
					syncRows.length > 0 ||
					Boolean(props.external_event_id || props.external_calendar_id)
				);
			});
		} catch (loadError) {
			if (
				(loadError as Error)?.name !== 'AbortError' &&
				isCurrentCalendarLinkStatusLoad(session, requestId, controller)
			) {
				hasCalendarLink = false;
			}
		} finally {
			if (isCurrentCalendarLinkStatusLoad(session, requestId, controller)) {
				calendarLinkStatusController = null;
			}
		}
	}

	function formSnapshot() {
		return {
			title: title.trim(),
			description: description.trim() || null,
			priority: Number(priority),
			state_key: stateKey,
			type_key: typeKey || 'task.default',
			start_at: startAt,
			due_at: dueAt,
			assignee_actor_ids: [...assigneeActorIds].sort()
		};
	}

	async function handleSave() {
		if (isLoading || isSaving || !initialForm) return;
		const session = captureTaskSession();
		if (!title.trim()) {
			error = 'Task title is required';
			return;
		}

		const changes = changedFormFields(initialForm, formSnapshot());
		if (Object.keys(changes).length === 0) {
			handleClose();
			return;
		}

		isSaving = true;
		error = '';

		try {
			const requestBody = {
				...changes,
				...(changes.start_at !== undefined
					? { start_at: parseDateTimeFromInput(changes.start_at) }
					: {}),
				...(changes.due_at !== undefined
					? { due_at: parseDateTimeFromInput(changes.due_at) }
					: {})
			};

			const response = await fetch(`/api/onto/tasks/${session.taskId}`, {
				method: 'PATCH',
				headers: {
					'Content-Type': 'application/json'
				},
				body: JSON.stringify(requestBody)
			});

			const result = await response.json();
			if (!isCurrentTaskSession(session)) return;

			if (!response.ok) {
				throw new Error(result.error || 'Failed to update task');
			}

			const updatedTask = result?.data?.task;
			if (updatedTask) {
				completedAt = updatedTask.completed_at || '';
				stateKey = updatedTask.state_key || stateKey;
			} else {
				completedAt = stateKey === 'done' ? new Date().toISOString() : '';
			}

			onUpdated?.();
			handleClose();
		} catch (err) {
			if (!isCurrentTaskSession(session)) return;

			console.error('Error updating task:', err);
			void logOntologyClientError(err, {
				endpoint: `/api/onto/tasks/${session.taskId}`,
				method: 'PATCH',
				projectId: session.projectId,
				entityType: 'task',
				entityId: session.taskId,
				operation: 'task_update'
			});
			error = err instanceof Error ? err.message : 'Failed to update task';
			isSaving = false;
		}
	}

	async function handleDelete() {
		const session = captureTaskSession();
		isDeleting = true;
		error = '';

		try {
			const response = await fetch(`/api/onto/tasks/${session.taskId}`, {
				method: 'DELETE',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ sync_to_calendar: deleteFromCalendar })
			});

			const result = await response.json();
			if (!isCurrentTaskSession(session)) return;

			if (!response.ok) {
				throw new Error(result.error || 'Failed to delete task');
			}

			onDeleted?.();
			handleClose();
		} catch (err) {
			if (!isCurrentTaskSession(session)) return;

			console.error('Error deleting task:', err);
			void logOntologyClientError(err, {
				endpoint: `/api/onto/tasks/${session.taskId}`,
				method: 'DELETE',
				projectId: session.projectId,
				entityType: 'task',
				entityId: session.taskId,
				operation: 'task_delete'
			});
			error = err instanceof Error ? err.message : 'Failed to delete task';
			isDeleting = false;
			showDeleteConfirm = false;
		}
	}

	async function handleSeriesCreated() {
		const session = seriesModalSession;
		if (!session || !isCurrentTaskSession(session)) return;

		await loadTask(session.taskId, session.projectId);
		if (!isCurrentTaskSession(session)) return;

		showSeriesModal = false;
		seriesModalSession = null;
		toastService.success('Task marked as recurring');
		onUpdated?.();
	}

	async function handleDeleteSeries(force = false) {
		const session = captureTaskSession();
		const requestedSeriesId = seriesId;
		if (!requestedSeriesId) return;

		seriesActionError = '';
		isDeletingSeries = true;

		try {
			const response = await fetch(
				`/api/onto/task-series/${requestedSeriesId}${force ? '?force=true' : ''}`,
				{
					method: 'DELETE'
				}
			);
			const result = await response.json();
			if (!isCurrentTaskSession(session)) return;

			if (!response.ok) {
				throw new Error(result?.error || 'Failed to delete series');
			}

			toastService.success('Series deleted');
			showSeriesDeleteConfirm = false;
			await loadTask(session.taskId, session.projectId);
			if (!isCurrentTaskSession(session)) return;

			onUpdated?.();
		} catch (err) {
			if (!isCurrentTaskSession(session)) return;

			console.error('Failed to delete task series', err);
			void logOntologyClientError(err, {
				endpoint: `/api/onto/task-series/${requestedSeriesId}`,
				method: 'DELETE',
				projectId: session.projectId,
				entityType: 'task_series',
				entityId: requestedSeriesId,
				operation: 'task_series_delete'
			});
			const message = err instanceof Error ? err.message : 'Failed to delete series';
			seriesActionError = message;
			toastService.error(message);
		} finally {
			if (isCurrentTaskSession(session)) {
				isDeletingSeries = false;
			}
		}
	}

	function handleClose() {
		taskSessionEpoch += 1;
		cancelTaskLoad();
		resetTaskSessionState();
		modalOpen = false;
		onClose?.();
	}

	function closeSeriesModal() {
		showSeriesModal = false;
		seriesModalSession = null;
	}

	// Series modal handler with lazy loading
	async function openSeriesModal() {
		const session = captureTaskSession();
		await loadTaskSeriesModal();
		if (!isCurrentTaskSession(session)) return;

		seriesModalSession = session;
		showSeriesModal = true;
	}

	// Linked entity modal handlers with lazy loading
	async function openGoalModal(id: string) {
		const session = captureTaskSession();
		await loadGoalEditModal();
		if (!isCurrentTaskSession(session)) return;

		selectedGoalIdForModal = id;
		showGoalModal = true;
	}

	async function openPlanModal(id: string) {
		const session = captureTaskSession();
		await loadPlanEditModal();
		if (!isCurrentTaskSession(session)) return;

		selectedPlanIdForModal = id;
		showPlanModal = true;
	}

	async function openDocumentModal(id: string) {
		const session = captureTaskSession();
		await loadDocumentModal();
		if (!isCurrentTaskSession(session)) return;

		documentIdForModal = id;
		documentModalOpen = true;
	}

	function openLinkedTaskModal(id: string) {
		selectedLinkedTaskId = id;
		showLinkedTaskModal = true;
	}

	function closeLinkedEntityModals(wasChanged: boolean = true) {
		showGoalModal = false;
		showPlanModal = false;
		showLinkedTaskModal = false;
		documentModalOpen = false;
		selectedGoalIdForModal = null;
		selectedPlanIdForModal = null;
		selectedLinkedTaskId = null;
		documentIdForModal = null;
		if (wasChanged) {
			_hasChanges = true;
			loadTask();
		}
	}

	function handleLinksChanged() {
		_hasChanges = true;
	}

	// Unified handler for LinkedEntities component clicks
	function handleLinkedEntityClick(kind: EntityKind, id: string) {
		switch (kind) {
			case 'goal':
				openGoalModal(id);
				break;
			case 'plan':
				openPlanModal(id);
				break;
			case 'document':
				openDocumentModal(id);
				break;
			case 'task':
				openLinkedTaskModal(id);
				break;
		}
	}

	async function toggleDescriptionEditing() {
		descriptionEditing = !descriptionEditing;
		if (!descriptionEditing) return;
		await tick();
		document.getElementById(descriptionInputId)?.focus();
	}

	// One-tap completion: flips state and saves with any other pending edits.
	function toggleDone() {
		stateKey = stateKey === 'done' ? 'todo' : 'done';
		void handleSave();
	}

	// Chat about this task handlers
	async function openChatAbout() {
		if (!task || !projectId) return;
		const session = captureTaskSession();
		await loadAgentChatModal();
		if (!isCurrentTaskSession(session)) return;

		showChatModal = true;
	}

	function handleChatClose() {
		showChatModal = false;
	}
</script>

{#snippet headerIcon()}
	<ListChecks class="w-5 h-5" />
{/snippet}

{#snippet headerActions()}
	<OrganizeEntryButton
		projectId={task?.project_id ?? projectId}
		itemId={taskId}
		kind="task"
		disabled={isLoading ||
			isSaving ||
			isDeleting ||
			!task ||
			!initialForm ||
			Object.keys(changedFormFields(initialForm, formSnapshot())).length > 0}
		onNavigate={handleClose}
	/>
	<!-- Chat about this task button -->
	<button
		type="button"
		onclick={openChatAbout}
		disabled={isLoading || isSaving || !task}
		class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
		title="Chat about this task"
	>
		<img
			src="/brain-bolt.webp"
			alt="Chat about this task"
			class="w-6 h-6 rounded object-cover"
		/>
	</button>
	<!-- Close button -->
	<button
		type="button"
		onclick={handleClose}
		disabled={isSaving || isDeleting}
		class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
		aria-label="Close modal"
	>
		<X class="w-5 h-5" />
	</button>
{/snippet}

<Modal
	bind:isOpen={modalOpen}
	size="xl"
	onClose={handleClose}
	closeOnEscape={!isSaving && !isDeleting}
	showCloseButton={false}
	ariaLabel={title || task?.title || 'Task'}
	customClasses="wt-plate lg:!max-w-7xl sm:!max-h-[92dvh]"
>
	{#snippet header()}
		<EntityModalHeader
			title={title || task?.title || 'Task'}
			icon={headerIcon}
			actions={headerActions}
		/>
	{/snippet}

	<!-- Main content -->
	<div class="px-2 py-2 sm:px-4 sm:py-4">
		{#if isLoading}
			<div class="flex items-center justify-center py-12">
				<Loader class="w-8 h-8 animate-spin text-muted-foreground" />
			</div>
		{:else if !task}
			<div class="text-center py-8">
				<p class="text-destructive">Task not found</p>
			</div>
		{:else}
			<div
				class="relative grid grid-cols-1 gap-y-3 sm:gap-y-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:overflow-x-clip"
			>
				<!-- Main Form (Left 2 columns) -->
				<div class="min-w-0 lg:col-start-1 lg:row-start-1">
					<form
						id={detailsFormId}
						onsubmit={(e) => {
							e.preventDefault();
							handleSave();
						}}
						class="space-y-3 sm:space-y-4"
					>
						<Card variant="elevated" class="wt-paper">
							<CardBody class="space-y-4">
								<div class="space-y-2">
									<div class="flex items-end justify-between gap-2 mb-2">
										<label
											for={titleInputId}
											class="block text-sm font-medium text-foreground"
										>
											Title
											<span class="text-destructive ml-0.5">*</span>
										</label>
										<button
											type="button"
											onclick={generateTitle}
											disabled={isSaving ||
												isGeneratingTitle ||
												!description.trim()}
											class="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-muted-foreground tx tx-grain tx-weak"
											aria-label="Auto-generate title from description"
										>
											{#if isGeneratingTitle}
												<LoaderCircle class="w-3 h-3 animate-spin" />
												<span>Generating…</span>
											{:else}
												<Sparkles class="w-3 h-3" />
												<span>Auto-generate</span>
											{/if}
										</button>
									</div>
									<TextInput
										id={titleInputId}
										bind:value={title}
										inputmode="text"
										enterkeyhint="next"
										placeholder="Task title"
										required={true}
										disabled={isSaving || isGeneratingTitle}
										error={!title.trim() && error ? true : false}
									/>
									<div class="min-h-0 sm:min-h-5 flex items-start">
										{#if !title.trim() && error}
											<p class="text-sm text-destructive mt-2">Required</p>
										{:else if titleGenerationError}
											<p class="text-sm text-destructive mt-2">
												{titleGenerationError}
											</p>
										{/if}
									</div>
								</div>

								{#if task}
									<TaskKeyDetails
										chips={taskEntities.keyChips}
										entities={taskEntities}
									/>
									<TaskEntityPopover
										entities={taskEntities}
										{taskId}
										canEdit={true}
									/>
								{/if}

								<div class="space-y-2">
									<div class="flex items-center justify-between gap-2">
										{#if descriptionEditing}
											<label
												for={descriptionInputId}
												class="block text-sm font-medium text-foreground"
											>
												Description
											</label>
										{:else}
											<h3 class="text-sm font-medium text-foreground">
												Description
											</h3>
										{/if}
										{#if !descriptionEditing || description.trim()}
											<button
												type="button"
												onclick={toggleDescriptionEditing}
												disabled={isSaving}
												class="inline-flex min-h-9 items-center gap-1 rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 [@media(pointer:fine)]:min-h-7"
												aria-pressed={!descriptionEditing}
											>
												{#if descriptionEditing}
													<Eye class="h-3.5 w-3.5" />
													Preview
												{:else}
													<Pencil class="h-3.5 w-3.5" />
													Edit
												{/if}
											</button>
										{/if}
									</div>
									{#if descriptionEditing}
										<Textarea
											id={descriptionInputId}
											bind:value={description}
											enterkeyhint="next"
											placeholder="Context, expected outcome, or handoff notes"
											rows={4}
											autoResize={true}
											maxRows={16}
											class="min-h-28"
											disabled={isSaving}
											size="md"
										/>
									{:else}
										{@const descriptionHtml = renderTaskMarkdown(description)}
										<div
											class="{getProseClasses(
												'sm'
											)} max-w-none rounded-lg border border-border/70 bg-card px-3 py-2 text-foreground [overflow-wrap:anywhere]"
											{@attach entityMentions({
												html: descriptionHtml,
												targets: taskEntities.targets,
												onOpen: (id, trigger) =>
													taskEntities.openCardFor(id, trigger)
											})}
										>
											<!-- eslint-disable-next-line svelte/no-at-html-tags -- renderTaskMarkdown sanitizes the task description. -->
											{@html descriptionHtml}
										</div>
									{/if}
								</div>
							</CardBody>
						</Card>

						{#if error}
							<div
								class="rounded-lg border border-destructive/30 bg-destructive/10 p-3"
							>
								<p class="text-sm text-destructive">{error}</p>
							</div>
						{/if}
					</form>
				</div>

				<!-- Sidebar (right column, row 1) -->
				<EntityModalDetailsDrawer
					panelLabel="Task details"
					showDesktopHeader={true}
					mobileCollapsible={true}
				>
					{#snippet mobileSummary()}
						{stateMeta.label} · {priorityMeta.label}{dueMeta
							? ` · ${dueMeta.note}`
							: ''}
					{/snippet}
					<Card variant="elevated" class="wt-card">
						<CardBody padding="none">
							<div class="divide-y divide-border/70">
								<EntityCollaborationAction
									{projectId}
									entityType="task"
									entityId={taskId}
									entityTitle={title || task?.title || 'Task'}
									disabled={isSaving || isLoading}
								/>

								<section
									class="px-3 py-3 sm:px-4"
									aria-label="Workflow: {stateMeta.label}, {priorityMeta.label}, {assigneeSummary}"
								>
									<div class="flex items-center gap-2">
										<SlidersHorizontal class="h-4 w-4 text-muted-foreground" />
										<p class="text-xs font-medium text-muted-foreground">
											Workflow
										</p>
									</div>

									<div class="mt-2 space-y-2">
										<div
											class="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-2"
										>
											<label
												for="state"
												class="text-xs font-medium text-muted-foreground"
											>
												State
											</label>
											<Select
												id="state"
												bind:value={stateKey}
												disabled={isSaving}
												size="sm"
												placeholder="State"
											>
												{#each TASK_STATES as state (state)}
													<option value={state}>
														{TASK_STATE_META[state]?.label ?? state}
													</option>
												{/each}
											</Select>
										</div>

										<div
											class="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-2"
										>
											<label
												for="priority"
												class="text-xs font-medium text-muted-foreground"
											>
												Priority
											</label>
											<Select
												id="priority"
												value={priority}
												disabled={isSaving}
												size="sm"
												placeholder="Priority"
												onchange={(val) => (priority = Number(val))}
											>
												<option value={1}>P1 - Critical</option>
												<option value={2}>P2 - High</option>
												<option value={3}>P3 - Medium</option>
												<option value={4}>P4 - Low</option>
												<option value={5}>P5 - Nice to have</option>
											</Select>
										</div>

										<div
											class="grid grid-cols-[4.5rem_minmax(0,1fr)] items-start gap-2"
											aria-label="Assignees: {assigneeSummary}"
										>
											<label
												for={assigneesGroupId}
												class="pt-3 text-xs font-medium text-muted-foreground"
											>
												Assignees
											</label>
											<div class="min-w-0" id={assigneesGroupId}>
												<TaskAssigneeSelector
													{projectId}
													bind:selectedActorIds={assigneeActorIds}
													fallbackAssignees={Array.isArray(
														task?.assignees
													)
														? task.assignees
														: []}
													disabled={isSaving || isLoading}
													maxAssignees={10}
												/>
											</div>
										</div>

										{#if stateKey === 'done' && completedAt}
											<div
												class="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success"
											>
												Completed {format(new Date(completedAt), 'PPpp')}
											</div>
										{/if}
									</div>
								</section>

								<section
									class={dueMeta?.variant === 'error'
										? 'px-3 py-3 sm:px-4 tx tx-static tx-weak'
										: 'px-3 py-3 sm:px-4'}
									aria-label="Timeline: {scheduleSummary}"
								>
									<div class="flex items-center justify-between gap-2">
										<div class="flex items-center gap-2">
											<CalendarRange class="h-4 w-4 text-muted-foreground" />
											<p class="text-xs font-medium text-muted-foreground">
												Timeline
											</p>
										</div>
										{#if dueMeta}
											<span
												class="inline-flex items-center gap-2 text-xs {dueMeta.variant ===
												'error'
													? 'text-destructive'
													: 'text-muted-foreground'}"
											>
												<span
													class="h-1.5 w-1.5 rounded-full {dueMeta.variant ===
													'error'
														? 'bg-destructive'
														: dueMeta.variant === 'success'
															? 'bg-success'
															: 'bg-muted-foreground/60'}"
													aria-hidden="true"
												></span>
												{dueMeta.label}
											</span>
										{/if}
									</div>

									{#if dueMeta?.variant === 'error'}
										<div
											class="mt-2 flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2"
										>
											<CircleAlert
												class="h-3.5 w-3.5 shrink-0 text-destructive"
											/>
											<p class="text-xs font-medium text-destructive">
												{dueMeta.note}
											</p>
										</div>
									{/if}

									<div class="mt-2 grid grid-cols-1 gap-2">
										<div
											class="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-2"
										>
											<label
												for={startDateInputId}
												class="text-xs font-medium text-muted-foreground"
											>
												Start
											</label>
											<TextInput
												id={startDateInputId}
												type="datetime-local"
												enterkeyhint="next"
												bind:value={startAt}
												disabled={isSaving}
												size="sm"
											/>
										</div>

										<div
											class="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-2"
										>
											<label
												for={dueDateInputId}
												class="text-xs font-medium text-muted-foreground"
											>
												Due
											</label>
											<TextInput
												id={dueDateInputId}
												type="datetime-local"
												enterkeyhint="done"
												bind:value={dueAt}
												disabled={isSaving}
												size="sm"
											/>
										</div>
									</div>

									<div
										class="mt-2 flex items-center justify-between gap-2 border-t border-border/60 pt-2"
									>
										<div class="flex min-w-0 items-center gap-2">
											<Repeat
												class="h-3.5 w-3.5 shrink-0 text-muted-foreground"
											/>
											<div class="min-w-0">
												<p
													class="text-xs font-medium text-muted-foreground"
												>
													Repeat
												</p>
												<p
													class="truncate text-sm font-medium text-foreground"
												>
													{recurrenceSummary}
												</p>
											</div>
										</div>

										{#if !isSeriesMaster && !isSeriesInstance}
											<Button
												size="sm"
												variant="ghost"
												class="shrink-0 text-xs"
												onclick={openSeriesModal}
											>
												Set up
											</Button>
										{:else}
											<span class="shrink-0 text-xs text-muted-foreground"
												>Recurring</span
											>
										{/if}
									</div>

									{#if isSeriesMaster && seriesMeta}
										<div class="mt-2 space-y-2">
											{#if seriesActionError}
												<p class="text-xs text-destructive">
													{seriesActionError}
												</p>
											{/if}

											{#if !showSeriesDeleteConfirm}
												<Button
													size="sm"
													variant="danger"
													class="w-full"
													onclick={() => (showSeriesDeleteConfirm = true)}
												>
													Delete series
												</Button>
											{:else}
												<p class="text-xs text-muted-foreground">
													Delete this series? Completed instances remain
													unless you force delete.
												</p>
												<div class="mt-2 flex flex-wrap gap-2">
													<Button
														variant="danger"
														size="sm"
														disabled={isDeletingSeries}
														onclick={() => handleDeleteSeries(false)}
													>
														{#if isDeletingSeries}
															<Loader
																class="w-3.5 h-3.5 animate-spin"
															/>
															Removing…
														{:else}
															Delete upcoming
														{/if}
													</Button>
													<Button
														variant="danger"
														size="sm"
														disabled={isDeletingSeries}
														onclick={() => handleDeleteSeries(true)}
													>
														{#if isDeletingSeries}
															<Loader
																class="w-3.5 h-3.5 animate-spin"
															/>
															Removing…
														{:else}
															Force delete all
														{/if}
													</Button>
													<Button
														variant="ghost"
														size="sm"
														onclick={() => {
															showSeriesDeleteConfirm = false;
															seriesActionError = '';
														}}
														disabled={isDeletingSeries}
													>
														Cancel
													</Button>
												</div>
											{/if}
										</div>
									{:else if isSeriesInstance}
										<p class="mt-2 text-xs text-muted-foreground">
											Cadence inherited from parent series
										</p>
									{/if}
								</section>

								<!-- Tags -->
								{#if task?.props?.tags?.length}
									<section class="px-3 py-3 sm:px-4">
										<div class="flex items-center gap-2 mb-2">
											<TagIcon class="h-4 w-4 text-muted-foreground" />
											<p class="text-xs font-medium text-muted-foreground">
												Tags
											</p>
										</div>
										<TagsDisplay props={task.props} size="sm" compact={true} />
									</section>
								{/if}

								<div class="px-3 sm:px-4">
									<TaskAffectedWork {taskId} />
								</div>

								<!-- Linked Entities (collapsible, default closed for density) -->
								<section class="px-3 sm:px-4">
									<button
										type="button"
										onclick={() => (showLinkedEntities = !showLinkedEntities)}
										class="w-full py-2 flex items-center justify-between gap-2 text-left hover:opacity-80 transition-opacity"
										aria-expanded={showLinkedEntities}
									>
										<div class="flex items-center gap-2">
											<LinkIcon class="h-4 w-4 text-muted-foreground" />
											<p class="text-xs font-medium text-muted-foreground">
												Linked
											</p>
										</div>
										<ChevronDown
											class="w-3.5 h-3.5 text-muted-foreground transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] {showLinkedEntities
												? 'rotate-180'
												: ''}"
										/>
									</button>
									{#if showLinkedEntities}
										<div class="pb-3" transition:slide={slideMotion()}>
											<LinkedEntities
												sourceId={taskId}
												sourceKind="task"
												projectId={task.project_id}
												onEntityClick={handleLinkedEntityClick}
												onLinksChanged={handleLinksChanged}
											/>
										</div>
									{/if}
								</section>

								<!-- Images (collapsible) -->
								<section class="px-3 sm:px-4">
									<button
										type="button"
										onclick={() => (showImages = !showImages)}
										class="w-full py-2 flex items-center justify-between gap-2 text-left hover:opacity-80 transition-opacity"
										aria-expanded={showImages}
									>
										<div class="flex items-center gap-2">
											<ImageIcon class="h-4 w-4 text-muted-foreground" />
											<p class="text-xs font-medium text-muted-foreground">
												Images
											</p>
										</div>
										<ChevronDown
											class="w-3.5 h-3.5 text-muted-foreground transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] {showImages
												? 'rotate-180'
												: ''}"
										/>
									</button>
									{#if showImages}
										<div class="pb-3" transition:slide={slideMotion()}>
											<ImageAssetsPanel
												{projectId}
												entityKind="task"
												entityId={taskId}
												showTitle={false}
												compact={true}
												onChanged={() => {
													void loadTask();
													onUpdated?.();
												}}
											/>
										</div>
									{/if}
								</section>

								<!-- Activity (collapsible) -->
								<section class="px-3 sm:px-4">
									<button
										type="button"
										onclick={() => (showActivityLog = !showActivityLog)}
										class="w-full py-2 flex items-center justify-between gap-2 text-left hover:opacity-80 transition-opacity"
										aria-expanded={showActivityLog}
									>
										<div class="flex items-center gap-2">
											<Activity class="h-4 w-4 text-muted-foreground" />
											<p class="text-xs font-medium text-muted-foreground">
												Activity
											</p>
										</div>
										<ChevronDown
											class="w-3.5 h-3.5 text-muted-foreground transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] {showActivityLog
												? 'rotate-180'
												: ''}"
										/>
									</button>
									{#if showActivityLog}
										<div class="pb-3" transition:slide={slideMotion()}>
											<EntityActivityLog
												entityType="task"
												entityId={taskId}
												autoLoad={true}
												embedded={true}
											/>
										</div>
									{/if}
								</section>
								<!-- Details (read-only metadata, demoted to subtext) -->
								<section class="px-3 py-3 sm:px-4">
									<dl class="space-y-1 text-xs text-muted-foreground">
										<div class="flex items-center justify-between gap-3">
											<dt>Type</dt>
											<dd class="text-right text-foreground/80">
												{taskTypeLabel}
											</dd>
										</div>
										<div class="flex items-center justify-between gap-3">
											<dt>Created</dt>
											<dd class="text-right text-foreground/80">
												{formatSurfaceDate(task?.created_at, 'MMM d, yyyy')}
											</dd>
										</div>
										<div class="flex items-center justify-between gap-3">
											<dt>Updated</dt>
											<dd class="text-right text-foreground/80">
												{formatSurfaceDate(task?.updated_at, 'MMM d, yyyy')}
											</dd>
										</div>
									</dl>
								</section>
							</div>
						</CardBody>
					</Card>
				</EntityModalDetailsDrawer>
				<!-- Comments (left column, row 2) -->
				<div class="lg:col-start-1 lg:row-start-2">
					<EntityCommentsSection {projectId} entityType="task" entityId={taskId} />
				</div>
			</div>
		{/if}
	</div>

	<!-- Footer Actions - delete on left, cancel/save on right -->
	{#snippet footer()}
		{#if !isLoading && task}
			<div
				class="flex items-center justify-between gap-2 px-3 sm:px-4 py-3 border-t border-border bg-muted/50"
			>
				<div class="flex items-center gap-1">
					<Button
						type="button"
						variant="ghost"
						size="sm"
						onclick={() => (showDeleteConfirm = true)}
						disabled={isDeleting || isSaving}
						class="text-destructive hover:text-destructive hover:bg-destructive/10 text-xs px-2 h-8"
					>
						<Trash2 class="w-3.5 h-3.5" />
						<span class="hidden sm:inline ml-1">Delete</span>
					</Button>
				</div>
				<div class="flex items-center gap-2">
					<Button
						type="button"
						variant="outline"
						size="sm"
						onclick={toggleDone}
						disabled={isSaving || isDeleting || !title.trim()}
						class="text-xs h-8"
					>
						{#if stateKey === 'done'}
							<RotateCcw class="w-3.5 h-3.5" />
							<span class="ml-1">Reopen</span>
						{:else}
							<CircleCheck class="w-3.5 h-3.5" />
							<span class="ml-1">Mark done</span>
						{/if}
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						onclick={handleClose}
						disabled={isSaving || isDeleting}
						class="text-xs h-8"
					>
						Cancel
					</Button>
					<Button
						type="submit"
						form={detailsFormId}
						variant="primary"
						size="sm"
						loading={isSaving}
						disabled={isSaving || isDeleting || !title.trim()}
						class="text-xs h-8"
					>
						<Save class="w-3.5 h-3.5" />
						<span class="ml-1">Save</span>
					</Button>
				</div>
			</div>
		{/if}
	{/snippet}
</Modal>

{#if task && showSeriesModal && TaskSeriesModalComponent}
	{@const SeriesModal = TaskSeriesModalComponent}
	<SeriesModal
		{task}
		bind:isOpen={showSeriesModal}
		onClose={closeSeriesModal}
		onSuccess={handleSeriesCreated}
	/>
{/if}

{#if showDeleteConfirm}
	<ConfirmationModal
		isOpen={showDeleteConfirm}
		title="Delete task"
		confirmText={hasCalendarLink
			? deleteFromCalendar
				? 'Delete + calendar'
				: 'Delete only here'
			: 'Delete task'}
		confirmVariant="danger"
		loading={isDeleting}
		loadingText="Deleting…"
		icon="danger"
		onconfirm={handleDelete}
		oncancel={() => (showDeleteConfirm = false)}
	>
		{#snippet content()}
			<div class="space-y-3">
				<p class="text-sm text-muted-foreground">
					The task will be deleted from BuildOS and erased for good after 30 days.
				</p>
				{#if hasCalendarLink}
					<label
						class="flex items-center gap-2 text-sm text-muted-foreground cursor-pointer group"
					>
						<input
							type="checkbox"
							bind:checked={deleteFromCalendar}
							class="h-4 w-4 rounded border-border text-accent focus:ring-accent/50 focus:ring-offset-0 cursor-pointer"
						/>
						<span class="group-hover:text-foreground transition-colors">
							Also delete linked calendar events
						</span>
					</label>
				{:else}
					<p class="text-xs text-muted-foreground italic">No linked calendar events</p>
				{/if}
			</div>
		{/snippet}
	</ConfirmationModal>
{/if}

<!-- Linked Entity Modals (Lazy Loaded) -->
{#if showGoalModal && selectedGoalIdForModal && GoalEditModalComponent}
	{@const GoalModal = GoalEditModalComponent}
	<GoalModal
		goalId={selectedGoalIdForModal}
		{projectId}
		onClose={() => closeLinkedEntityModals(false)}
		onUpdated={closeLinkedEntityModals}
		onDeleted={closeLinkedEntityModals}
	/>
{/if}

{#if showPlanModal && selectedPlanIdForModal && PlanEditModalComponent}
	{@const PlanModal = PlanEditModalComponent}
	<PlanModal
		planId={selectedPlanIdForModal}
		{projectId}
		onClose={() => closeLinkedEntityModals(false)}
		onUpdated={closeLinkedEntityModals}
		onDeleted={closeLinkedEntityModals}
	/>
{/if}

{#if showLinkedTaskModal && selectedLinkedTaskId}
	<TaskEditModal
		taskId={selectedLinkedTaskId}
		{projectId}
		onClose={() => closeLinkedEntityModals(false)}
		onUpdated={closeLinkedEntityModals}
		onDeleted={closeLinkedEntityModals}
	/>
{/if}

{#if documentModalOpen && DocumentModalComponent}
	{@const DocModal = DocumentModalComponent}
	<DocModal
		{projectId}
		documentId={documentIdForModal}
		bind:isOpen={documentModalOpen}
		onClose={() => closeLinkedEntityModals(false)}
		onSaved={closeLinkedEntityModals}
		onDeleted={closeLinkedEntityModals}
	/>
{/if}

<!-- Chat About Modal (Lazy Loaded) -->
{#if showChatModal && AgentChatModalComponent && entityFocus}
	{@const ChatModal = AgentChatModalComponent}
	<ChatModal isOpen={showChatModal} initialProjectFocus={entityFocus} onClose={handleChatClose} />
{/if}
