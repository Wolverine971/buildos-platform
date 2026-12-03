<!-- apps/web/src/lib/components/dashboard/DashboardInboxModal.svelte -->
<script lang="ts" module>
	/** The three tabs of the AI Inbox: what to review, what AI did, what AI repeats. */
	export type InboxSection = 'suggestions' | 'work' | 'automations';
</script>

<script lang="ts">
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { onMount, tick } from 'svelte';
	import { resolve } from '$app/paths';
	import {
		Bot,
		CalendarClock,
		History,
		Inbox,
		Plus,
		RefreshCw,
		Settings,
		Sparkles,
		X,
		Zap
	} from '$lib/icons/lucide';
	import Modal from '$lib/components/ui/Modal.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import ChangeSetFailureSummary from '$lib/components/notifications/types/agent-run/ChangeSetFailureSummary.svelte';
	import ChangeSetReview from '$lib/components/notifications/types/agent-run/ChangeSetReview.svelte';
	import InboxChangeDetails from '$lib/components/inbox/InboxChangeDetails.svelte';
	import InboxCheckIns from '$lib/components/inbox/InboxCheckIns.svelte';
	import {
		browserTimeZone,
		checkInTaskCount,
		fetchCheckIns,
		requestCheckInChat,
		type CheckInChangeSummary
	} from '$lib/components/inbox/check-ins';
	import type { CheckInProject } from '$lib/types/inbox-check-ins';
	import InboxCleanupTriage from '$lib/components/inbox/InboxCleanupTriage.svelte';
	import { withoutAnsweredItems } from '$lib/components/inbox/cleanup-outbox';
	import { clearedPile } from '$lib/stores/inbox-cleared-pile.svelte';
	import type {
		TriageNoteResult,
		TriageProject,
		TriageSummary
	} from '$lib/components/inbox/cleanup-triage';
	import { sendCleanupNote } from '$lib/components/inbox/cleanup-note.client';
	import InboxDecisionControls from '$lib/components/inbox/InboxDecisionControls.svelte';
	import InboxFindingControls from '$lib/components/inbox/InboxFindingControls.svelte';
	import InboxManagerBriefControls from '$lib/components/inbox/InboxManagerBriefControls.svelte';
	import InboxProjectBadge from '$lib/components/inbox/InboxProjectBadge.svelte';
	import InboxProjectCleanup from '$lib/components/inbox/InboxProjectCleanup.svelte';
	import InboxActivity from '$lib/components/inbox/InboxActivity.svelte';
	import AgentWorkView from '$lib/components/agent/AgentWorkView.svelte';
	import { workingAgentRunCount } from '$lib/services/agentRunsRealtime.service';
	import InboxEmailUpdatesStrip, {
		type EmailUpdateEntry
	} from '$lib/components/inbox/InboxEmailUpdatesStrip.svelte';
	import InboxDoneForYouStrip, {
		type DoneForYouEntry
	} from '$lib/components/inbox/InboxDoneForYouStrip.svelte';
	import InboxProjectManagerBrief from '$lib/components/inbox/InboxProjectManagerBrief.svelte';
	import InboxReviewDetails from '$lib/components/inbox/InboxReviewDetails.svelte';
	import InboxFreshnessReviewItems from '$lib/components/inbox/InboxFreshnessReviewItems.svelte';
	import {
		formatInboxAttentionSummary,
		formatInboxGroupWorkload,
		formatInboxSourceLabel,
		isDormantProjectState,
		orderInboxGroups
	} from '$lib/components/inbox/inbox-presentation';
	import type { VerifiedProjectSuggestionChangeSummary } from '@buildos/shared-agent-ops/proposal-context';
	import type {
		AgentChatResolutionAction,
		DataMutationSummary
	} from '$lib/components/agent/agent-chat.types';
	import {
		completeInboxDecisionNotification,
		failInboxDecisionNotification,
		startInboxDecisionNotification
	} from '$lib/services/inbox-decision-notification.service';
	import { startGmailOAuth } from '$lib/services/gmail-oauth.client';
	import { setAiInboxRemainingCount } from '$lib/stores/aiInboxCount.store';
	import { toastService } from '$lib/stores/toast.store';
	import { aiInboxPerformance } from '$lib/utils/ai-inbox-performance';
	import { parseLocalDate } from '$lib/utils/schedulingUtils';
	import type {
		ChatContextType,
		ChangeSet,
		ProjectCleanupItem,
		ProjectCleanupView,
		ProjectSuggestion,
		ProjectSuggestionEvidenceRef,
		ProjectSuggestionResult,
		ProjectSuggestionReviewItem
	} from '@buildos/shared-types';

	type InboxSourceType =
		| 'agent_run'
		| 'project_suggestion'
		| 'project_review'
		| 'project_audit'
		| 'project_cleanup'
		| 'calendar_suggestion'
		| 'integration_attention';
	type InboxItemStatus = 'pending' | 'deciding' | 'decided' | 'blocked' | 'expired' | 'snoozed';
	type CloseSummary = { hasChanges: boolean; changedCount: number; remainingCount: number };
	type AgentChatModalLazy =
		| typeof import('$lib/components/agent/AgentChatModal.svelte').default
		| null;
	type ChatResolutionAction = 'handled' | 'dismissed';

	type InboxItem = {
		id: string;
		source_type: InboxSourceType;
		source_ref_id: string;
		source_status: string | null;
		project_id: string | null;
		status: InboxItemStatus;
		title: string;
		summary: string | null;
		risk_tier: number | null;
		created_at: string;
		project?: InboxProject | null;
		can_decide?: boolean;
		decision_disabled_reason?: string | null;
		/** Freshness radar (Tasker 88): newer information may have made this item obsolete. */
		freshness_state?: 'fresh' | 'possibly_stale' | null;
		freshness_note?: string | null;
		source_payload?: Record<string, unknown> | null;
		source_context?: {
			project_loop_run?: ProjectLoopRunContext | null;
			project_audit?: ProjectAuditContext | null;
		} | null;
	};

	type InboxProject = {
		id: string;
		name: string | null;
		state_key?: string | null;
		updated_at?: string | null;
	};

	type AgentRunPayload = {
		goal?: string | null;
		label?: string | null;
		change_set?: ChangeSet | null;
	};
	type ProjectSuggestionInboxPayload = ProjectSuggestion & {
		verified_change_summary?: VerifiedProjectSuggestionChangeSummary;
	};

	type CalendarSuggestionPayload = {
		ai_reasoning?: string | null;
		confidence_score?: number | null;
		detected_keywords?: string[] | null;
		event_count?: number | null;
		event_patterns?: unknown;
		suggested_context?: string | null;
		suggested_description?: string | null;
		suggested_name?: string | null;
		suggested_tasks?: unknown;
	};

	type IntegrationAttentionPayload = {
		id?: string;
		email_address?: string | null;
		account_label?: string | null;
		status?: string | null;
		read_enabled?: boolean | null;
	};

	type CalendarTaskPreview = {
		title: string;
		description?: string;
		start_date?: string;
		priority?: string | number;
		task_type?: string;
		recurrence_pattern?: string;
	};

	type CalendarEventPattern = {
		start_date?: string;
		end_date?: string;
		tags?: string[];
	};

	type ProjectLoopRunContext = {
		id: string;
		project_id: string | null;
		trigger_reason: string | null;
		status: string | null;
		summary: string | null;
		brief: Record<string, unknown> | null;
		suggestion_count: number | null;
		created_at: string | null;
		finished_at: string | null;
	};

	type ProjectAuditContext = {
		id: string;
		project_id: string | null;
		status: string | null;
		trigger_reason: string | null;
		delivery_confidence: string | null;
		summary: string | null;
		role: string | null;
		generated_suggestion_count: number | null;
		unresolved_suggestion_count: number | null;
		created_at: string | null;
		finished_at: string | null;
	};

	let {
		isOpen,
		onClose,
		initialSection = 'suggestions',
		initialOperativeId = null
	}: {
		isOpen: boolean;
		onClose: (summary?: CloseSummary) => void;
		initialSection?: InboxSection;
		/** Open this scheduled job's editor once Automations loads (a "Coming up" row). */
		initialOperativeId?: string | null;
	} = $props();

	let section = $state<InboxSection>('suggestions');
	// Mount the AI work view on first visit, then keep it so its state survives tab switches.
	let workVisited = $state(false);
	let workView = $state<ReturnType<typeof AgentWorkView> | null>(null);
	let workLoading = $state(false);
	const sectionTabs: { key: InboxSection; label: string }[] = [
		{ key: 'suggestions', label: 'Suggestions' },
		{ key: 'work', label: 'AI work' },
		{ key: 'automations', label: 'Automations' }
	];

	function selectSection(next: InboxSection) {
		section = next;
		if (next !== 'suggestions') {
			workVisited = true;
			showActivity = false;
		}
	}

	function handleSectionKeydown(event: KeyboardEvent, key: InboxSection) {
		const index = sectionTabs.findIndex((tab) => tab.key === key);
		let nextIndex = -1;
		if (event.key === 'ArrowRight') nextIndex = (index + 1) % sectionTabs.length;
		else if (event.key === 'ArrowLeft')
			nextIndex = (index - 1 + sectionTabs.length) % sectionTabs.length;
		else if (event.key === 'Home') nextIndex = 0;
		else if (event.key === 'End') nextIndex = sectionTabs.length - 1;
		if (nextIndex < 0) return;
		event.preventDefault();
		const nextKey = sectionTabs[nextIndex]!.key;
		selectSection(nextKey);
		queueMicrotask(() => document.getElementById(`ai-inbox-section-${nextKey}`)?.focus());
	}

	let items = $state<InboxItem[]>([]);
	let loading = $state(false);
	let loadingMore = $state(false);
	let error = $state<string | null>(null);
	let loadedLimit = $state(25);
	let totalAvailable = $state(0);
	let heldTotal = $state(0);
	let pendingIds = $state<Set<string>>(new Set());
	let changedCount = $state(0);
	let wasOpen = $state(false);
	let initialDataReadyPending = false;
	let activeGroupKey = $state<string | null>(null);
	let AgentChatModalComponent = $state<AgentChatModalLazy>(null);
	let chatSessionId = $state<string | null>(null);
	let chatItemId = $state<string | null>(null);
	let chatContext = $state<{ contextType: ChatContextType; entityId?: string } | null>(null);
	let resolvingChatAction = $state<ChatResolutionAction | null>(null);
	let explicitlyResolvedChatItemId = $state<string | null>(null);
	let openingChatIds = $state<Set<string>>(new Set());
	let decisionNoteById = $state<Record<string, string>>({});
	let triageProjects = $state.raw<TriageProject[] | null>(null);
	// "Did this happen?" check-ins: computed from overdue tasks, not inbox rows.
	let checkIns = $state.raw<CheckInProject[]>([]);
	// Tasker 149: changes applied without asking this week, across projects.
	let doneForYou = $state.raw<DoneForYouEntry[]>([]);
	/** Tasker 154: project updates proposed from the owner's email. */
	let emailUpdates = $state.raw<EmailUpdateEntry[]>([]);
	/** The "What happened / what's suggested" view, laid over the cards (tasker 156). */
	let showActivity = $state(false);
	let emailUpdatesDecided = $state(0);
	const openEmailUpdates = $derived(Math.max(0, emailUpdates.length - emailUpdatesDecided));
	// A project whose cleanup card is open shows its own "Done for you"; list the rest here.
	// Google Calendar changes (undo_url) are never on a cleanup card, so they always list here.
	const doneForYouElsewhere = $derived(
		doneForYou.filter(
			(entry) =>
				Boolean(entry.undo_url) ||
				!items.some(
					(item) =>
						item.source_type === 'project_cleanup' &&
						item.project_id === entry.project_id
				)
		)
	);
	let checkInsToday = $state<string | undefined>(undefined);
	let checkInsLoading = $state(false);
	/** Tasks still unanswered per project, as each check-in card reports it. */
	let checkInRemaining = $state<Record<string, number>>({});
	let openingCheckInChatId = $state<string | null>(null);
	let chatCheckInProjectId = $state<string | null>(null);
	let checkInsDirty = false;
	let checkInsRequest = 0;
	const openCheckInCards = $derived(
		checkIns.filter((project) => (checkInRemaining[project.project_id] ?? 1) > 0).length
	);
	const activeChatItem = $derived(
		chatItemId ? (items.find((item) => item.id === chatItemId) ?? null) : null
	);

	const inboxResolutionActions = $derived.by<AgentChatResolutionAction[]>(() => {
		if (!chatItemId || !chatSessionId) return [];
		// The cleanup card lives on; its items are decided on the card, not by closing a chat.
		if (activeChatItem?.source_type === 'project_cleanup') return [];
		return [
			{
				id: 'mark-handled-from-chat',
				label: 'Mark handled',
				title:
					activeChatItem && isFinding(activeChatItem)
						? 'Mark this finding handled after the discussion'
						: 'Remove this inbox item after this chat',
				intent: 'primary',
				disabled: Boolean(resolvingChatAction),
				loading: resolvingChatAction === 'handled',
				onResolve: (summary) => resolveOpenChatItem('handled', summary)
			},
			{
				id: 'dismiss-from-chat',
				label: 'Dismiss',
				title: 'Dismiss this inbox item after this chat',
				intent: 'danger',
				disabled: Boolean(resolvingChatAction),
				loading: resolvingChatAction === 'dismissed',
				onResolve: (summary) => resolveOpenChatItem('dismissed', summary)
			}
		];
	});

	const accountGroupKey = 'account';
	const INBOX_PAGE_SIZE = 25;
	const MAX_INBOX_LIMIT = 200;
	const SNOOZE_MS = 24 * 60 * 60 * 1000;

	const kindLabel: Record<string, string> = {
		doc_org: 'Organize',
		doc_outdated: 'Outdated',
		drift: 'Drift',
		task_conflict: 'Conflict',
		audit_recommendation: 'Audit',
		freshness_update: 'Out of date'
	};

	const evidenceTypeLabel: Record<string, string> = {
		project: 'Project',
		goal: 'Goal',
		document: 'Doc',
		task: 'Task',
		calendar_event: 'Event',
		external: 'Source',
		unknown: 'Source'
	};

	const groupedItems = $derived.by(() => {
		const groups = new Map<string, InboxItem[]>();
		for (const item of items) {
			const audit = projectAuditContext(item);
			const project = itemProject(item);
			const key = audit ? `audit:${audit.id}` : (project?.id ?? accountGroupKey);
			groups.set(key, [...(groups.get(key) ?? []), item]);
		}
		// Check-ins join their project's group (above its cleanup card), or get their own.
		const checkInByProject = new Map(checkIns.map((project) => [project.project_id, project]));
		const buildGroup = (
			key: string,
			groupItems: InboxItem[],
			checkIn: CheckInProject | null
		) => {
			const project = groupItems.map(itemProject).find(Boolean) ?? null;
			const audit = groupItems.map(projectAuditContext).find(Boolean) ?? null;
			const cleanupCounts =
				groupItems.map((item) => projectCleanupView(item)?.counts).find(Boolean) ?? null;
			const projectState = project?.state_key ?? checkIn?.project_state ?? null;
			return {
				key,
				label: audit
					? auditGroupLabel(audit, project?.name ?? 'Project')
					: key === accountGroupKey
						? 'Account'
						: (project?.name ?? checkIn?.project_name ?? 'Project'),
				projectId:
					key === accountGroupKey
						? null
						: (project?.id ?? groupItems[0]?.project_id ?? checkIn?.project_id ?? null),
				projectState,
				projectUpdatedAt: project?.updated_at ?? checkIn?.last_touched_at ?? null,
				dormant: key !== accountGroupKey && isDormantProjectState(projectState),
				quiet: Boolean(checkIn?.quiet),
				checkIn,
				workload: formatInboxGroupWorkload({
					itemCount: groupItems.length,
					cleanupCounts,
					checkIns: checkIn
						? { toConfirm: checkInTaskCount(checkIn), quiet: checkIn.quiet }
						: null
				}),
				// A cleanup card is one row holding many items; count the items.
				openCount:
					(cleanupCounts
						? cleanupCounts.safe_cleanup +
							cleanupCounts.needs_call +
							cleanupCounts.note +
							Math.max(0, groupItems.length - 1)
						: groupItems.length) +
					(checkIn ? (checkIn.quiet ? 1 : checkInTaskCount(checkIn)) : 0),
				items: groupItems
			};
		};
		const built = [...groups.entries()].map(([key, groupItems]) =>
			buildGroup(
				key,
				groupItems,
				key === accountGroupKey ? null : (checkInByProject.get(key) ?? null)
			)
		);
		for (const checkIn of checkIns) {
			if (!groups.has(checkIn.project_id)) {
				built.push(buildGroup(checkIn.project_id, [], checkIn));
			}
		}
		return orderInboxGroups(built);
	});
	const firstDormantGroupKey = $derived(groupedItems.find((group) => group.dormant)?.key ?? null);
	const firstQuietGroupKey = $derived(
		groupedItems.find((group) => group.quiet && !group.dormant)?.key ?? null
	);
	const activeGroup = $derived(
		groupedItems.find((group) => group.key === activeGroupKey) ?? groupedItems[0] ?? null
	);
	// Open cleanup items across every project card, for "Triage all".
	const triageableCount = $derived(
		items.reduce((total, item) => {
			if (item.source_type !== 'project_cleanup' || !canDecide(item)) return total;
			const project = itemProject(item);
			const view = project
				? withoutAnsweredItems(projectCleanupView(item), project.id)
				: projectCleanupView(item);
			return total + (view?.items.length ?? 0);
		}, 0)
	);
	const pendingProjectCount = $derived(
		new Set([
			...items.map((item) => itemProject(item)?.id ?? item.project_id).filter(Boolean),
			...checkIns.map((project) => project.project_id)
		]).size
	);
	const hasMoreItems = $derived(items.length < totalAvailable && loadedLimit < MAX_INBOX_LIMIT);
	const nextPageCount = $derived(
		Math.min(
			INBOX_PAGE_SIZE,
			Math.max(0, totalAvailable - items.length),
			Math.max(0, MAX_INBOX_LIMIT - loadedLimit)
		)
	);

	function safeDomId(value: string): string {
		return value.replace(/[^a-zA-Z0-9_-]/g, '-') || 'group';
	}

	function groupTabId(key: string): string {
		return `dashboard-inbox-group-tab-${safeDomId(key)}`;
	}

	function groupPanelId(key: string): string {
		return `dashboard-inbox-group-panel-${safeDomId(key)}`;
	}

	function selectGroup(key: string, options: { focus?: boolean } = {}) {
		// Leaving a card with answers: refresh so answered tasks (and cleared cards) drop off.
		if (key !== activeGroupKey && checkInsDirty) void loadCheckIns();
		if (key !== activeGroupKey && typeof document !== 'undefined') {
			// Each project opens at its top, not wherever the last one was scrolled to.
			void tick().then(() =>
				document.querySelector('.inbox-spotlight-group')?.scrollTo(0, 0)
			);
		}
		activeGroupKey = key;
		if (options.focus && typeof document !== 'undefined') {
			queueMicrotask(() => document.getElementById(groupTabId(key))?.focus());
		}
	}

	function handleGroupKeydown(event: KeyboardEvent, key: string) {
		const currentIndex = groupedItems.findIndex((group) => group.key === key);
		if (currentIndex < 0 || groupedItems.length <= 1) return;

		let nextIndex = currentIndex;
		if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
			nextIndex = (currentIndex + 1) % groupedItems.length;
		} else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
			nextIndex = (currentIndex - 1 + groupedItems.length) % groupedItems.length;
		} else if (event.key === 'Home') {
			nextIndex = 0;
		} else if (event.key === 'End') {
			nextIndex = groupedItems.length - 1;
		} else {
			return;
		}

		event.preventDefault();
		const nextGroup = groupedItems[nextIndex];
		if (!nextGroup) return;
		selectGroup(nextGroup.key, { focus: true });
	}

	function asRecord(value: unknown): Record<string, unknown> | null {
		return value && typeof value === 'object' && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: null;
	}

	function sourcePayload<T extends Record<string, unknown>>(item: InboxItem): T | null {
		return asRecord(item.source_payload) as T | null;
	}

	function projectSuggestion(item: InboxItem): ProjectSuggestionInboxPayload | null {
		return sourcePayload<ProjectSuggestionInboxPayload & Record<string, unknown>>(item);
	}

	function projectReviewPayload(item: InboxItem): Record<string, unknown> | null {
		return item.source_type === 'project_review' ? sourcePayload(item) : null;
	}

	function projectAuditPayload(item: InboxItem): Record<string, unknown> | null {
		return item.source_type === 'project_audit' ? sourcePayload(item) : null;
	}

	function agentRun(item: InboxItem): AgentRunPayload | null {
		return sourcePayload<AgentRunPayload & Record<string, unknown>>(item);
	}

	function calendarSuggestion(item: InboxItem): CalendarSuggestionPayload | null {
		return sourcePayload<CalendarSuggestionPayload & Record<string, unknown>>(item);
	}

	function integrationAttention(item: InboxItem): IntegrationAttentionPayload | null {
		if (item.source_type !== 'integration_attention') return null;
		return sourcePayload<IntegrationAttentionPayload & Record<string, unknown>>(item);
	}

	function projectLoopRunContext(item: InboxItem): ProjectLoopRunContext | null {
		return item.source_context?.project_loop_run ?? null;
	}

	function projectAuditContext(item: InboxItem): ProjectAuditContext | null {
		return item.source_context?.project_audit ?? null;
	}

	function itemProject(item: InboxItem): InboxProject | null {
		return item.project ?? (item.project_id ? { id: item.project_id, name: null } : null);
	}

	function agentChangeSet(item: InboxItem): ChangeSet | null {
		if (item.source_type !== 'agent_run') return null;
		const changeSet = agentRun(item)?.change_set;
		if (!changeSet || !Array.isArray(changeSet.changes) || changeSet.changes.length === 0) {
			return null;
		}
		return changeSet;
	}

	function hasFailedChanges(changeSet: ChangeSet | null): boolean {
		return Boolean(
			changeSet?.changes.some(
				(change) => typeof change.error === 'string' && change.error.trim()
			)
		);
	}

	function agentFailedChangeSet(item: InboxItem): ChangeSet | null {
		const changeSet = agentChangeSet(item);
		return hasFailedChanges(changeSet) ? changeSet : null;
	}

	function arrayValue<T>(value: unknown): T[] {
		return Array.isArray(value) ? (value as T[]) : [];
	}

	function calendarTasks(item: InboxItem): CalendarTaskPreview[] {
		const tasks = calendarSuggestion(item)?.suggested_tasks;
		if (!Array.isArray(tasks)) return [];
		return tasks
			.filter(
				(task): task is Record<string, unknown> => typeof task === 'object' && task !== null
			)
			.map((task) => ({
				title:
					typeof task.title === 'string' && task.title.trim()
						? task.title.trim()
						: 'Untitled task',
				description:
					typeof task.description === 'string' && task.description.trim()
						? task.description.trim()
						: undefined,
				start_date: typeof task.start_date === 'string' ? task.start_date : undefined,
				priority:
					typeof task.priority === 'string' || typeof task.priority === 'number'
						? task.priority
						: undefined,
				task_type: typeof task.task_type === 'string' ? task.task_type : undefined,
				recurrence_pattern:
					typeof task.recurrence_pattern === 'string'
						? task.recurrence_pattern
						: undefined
			}));
	}

	function calendarEventPattern(item: InboxItem): CalendarEventPattern | null {
		const pattern = calendarSuggestion(item)?.event_patterns;
		if (!pattern || typeof pattern !== 'object' || Array.isArray(pattern)) return null;
		const record = pattern as Record<string, unknown>;
		return {
			start_date: typeof record.start_date === 'string' ? record.start_date : undefined,
			end_date: typeof record.end_date === 'string' ? record.end_date : undefined,
			tags: Array.isArray(record.tags)
				? record.tags.filter((tag): tag is string => typeof tag === 'string')
				: undefined
		};
	}

	function formatShortDate(value: string | undefined): string | null {
		if (!value) return null;
		// Calendar patterns carry bare YYYY-MM-DD dates; new Date() reads those as
		// UTC midnight and showed them a day early west of UTC.
		const date = parseLocalDate(value);
		if (Number.isNaN(date.getTime())) return null;
		return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	}

	function formatCalendarDateRange(pattern: CalendarEventPattern | null): string | null {
		const start = formatShortDate(pattern?.start_date);
		const end = formatShortDate(pattern?.end_date);
		if (start && end && start !== end) return `${start} - ${end}`;
		return start ?? end;
	}

	function formatConfidence(value: number | null | undefined): string | null {
		if (typeof value !== 'number' || !Number.isFinite(value)) return null;
		return `${Math.round(value * 100)}% confidence`;
	}

	function reviewRunLabel(run: ProjectLoopRunContext | null): string | null {
		if (!run) return null;
		const date = formatShortDate(run.finished_at ?? run.created_at ?? undefined);
		return date ? `Reviewed ${date}` : null;
	}

	function auditGroupLabel(audit: ProjectAuditContext, projectName: string): string {
		const date = formatShortDate(audit.finished_at ?? audit.created_at ?? undefined);
		return date ? `${projectName} · Audit ${date}` : `${projectName} · Audit`;
	}

	function auditRecommendationLabel(audit: ProjectAuditContext | null): string | null {
		if (!audit) return null;
		const count = audit.unresolved_suggestion_count ?? audit.generated_suggestion_count;
		if (count === null) return null;
		return `${count} recommendation${count === 1 ? '' : 's'}`;
	}

	function riskDetail(value: number | null | undefined): string | null {
		if (value === 1) return 'Low risk';
		if (value === 3) return 'High risk';
		return null;
	}

	function sourceLabel(item: InboxItem): string {
		return formatInboxSourceLabel(item.source_type);
	}

	function projectCleanupView(item: InboxItem): ProjectCleanupView | null {
		if (item.source_type !== 'project_cleanup') return null;
		return sourcePayload(item) as unknown as ProjectCleanupView | null;
	}

	function isManagerBriefItem(item: InboxItem): boolean {
		return item.source_type === 'project_review' || item.source_type === 'project_audit';
	}

	function managerBriefHasDirectRecommendation(item: InboxItem): boolean {
		const run = projectReviewPayload(item);
		const brief = asRecord(run?.brief);
		const decision = asRecord(brief?.decision);
		return Boolean(readString(decision?.recommended_suggestion_id));
	}

	function reviewMetadata(
		item: InboxItem,
		payload: ProjectSuggestion | null,
		run: ProjectLoopRunContext | null,
		audit: ProjectAuditContext | null
	): string[] {
		return [
			sourceLabel(item),
			payload?.kind ? (kindLabel[payload.kind] ?? payload.kind) : null,
			reviewRunLabel(run),
			riskDetail(item.risk_tier ?? payload?.risk_tier),
			auditRecommendationLabel(audit),
			audit?.delivery_confidence ? `${audit.delivery_confidence} confidence` : null
		].filter((value): value is string => Boolean(value));
	}

	function changeCount(item: InboxItem): number {
		if (item.source_type === 'project_suggestion') {
			return arrayValue(projectSuggestion(item)?.operations).length;
		}
		if (item.source_type === 'agent_run') {
			return arrayValue(agentRun(item)?.change_set?.changes).length;
		}
		return 0;
	}

	function isFinding(item: InboxItem): boolean {
		if (item.source_type !== 'project_suggestion') return false;
		const payload = projectSuggestion(item);
		return (
			payload?.kind === 'drift' ||
			payload?.kind === 'audit_recommendation' ||
			arrayValue(payload?.operations).length === 0
		);
	}

	function evidenceLabel(ref: ProjectSuggestionEvidenceRef): string {
		return `${evidenceTypeLabel[ref.entity_type] ?? 'Source'}: ${ref.title}`;
	}

	function removeItemFromInbox(item: InboxItem): boolean {
		return removeItemById(item.id);
	}

	/** The nav badge counts inbox rows plus one per open check-in card. */
	function syncRemainingCount() {
		setAiInboxRemainingCount(totalAvailable + openCheckInCards + openEmailUpdates);
	}

	async function loadCheckIns(): Promise<void> {
		const request = ++checkInsRequest;
		checkInsDirty = false;
		checkInsLoading = true;
		try {
			const payload = await fetchCheckIns(browserTimeZone());
			if (request !== checkInsRequest) return;
			checkIns = payload.projects;
			checkInsToday = payload.today;
			checkInRemaining = {};
			syncRemainingCount();
		} catch (err) {
			// Check-ins are additive; the rest of the inbox still works without them.
			if (request === checkInsRequest) {
				console.warn('[AI Inbox] Failed to load check-ins:', err);
			}
		} finally {
			if (request === checkInsRequest) checkInsLoading = false;
		}
	}

	function handleCheckInsChanged(summary: CheckInChangeSummary) {
		changedCount = Math.max(0, changedCount + summary.handled);
		checkInRemaining = { ...checkInRemaining, [summary.projectId]: summary.remaining };
		checkInsDirty = true;
		syncRemainingCount();
	}

	async function openCheckInChat(projectId: string, taskIds: string[]) {
		if (openingCheckInChatId || !taskIds.length) return;
		openingCheckInChatId = projectId;
		try {
			await loadAgentChatModal();
			const result = await requestCheckInChat({
				projectId,
				taskIds,
				timeZone: browserTimeZone()
			});
			chatContext = { contextType: 'project', entityId: result.entity_id };
			chatItemId = null;
			chatCheckInProjectId = projectId;
			chatSessionId = result.chat_session_id;
		} catch (err) {
			toastService.error(err instanceof Error ? err.message : 'Failed to open chat');
		} finally {
			openingCheckInChatId = null;
		}
	}

	function removeItemById(itemId: string): boolean {
		const before = items.length;
		items = items.filter((candidate) => candidate.id !== itemId);
		if (items.length !== before) {
			totalAvailable = Math.max(items.length, totalAvailable - 1);
			syncRemainingCount();
			decisionNoteById = Object.fromEntries(
				Object.entries(decisionNoteById).filter(([id]) => id !== itemId)
			);
		}
		return items.length !== before;
	}

	function updateDecisionNote(item: InboxItem, note: string) {
		decisionNoteById = { ...decisionNoteById, [item.id]: note };
	}

	function canDecide(item: InboxItem): boolean {
		return item.status === 'pending' && item.can_decide === true;
	}

	function canChat(item: InboxItem): boolean {
		if (item.source_type === 'integration_attention') return false;
		return (
			canDecide(item) ||
			Boolean(agentFailedChangeSet(item)) ||
			(item.source_type === 'project_audit' &&
				(item.status === 'pending' || item.status === 'blocked'))
		);
	}

	function isOpeningChat(item: InboxItem): boolean {
		return openingChatIds.has(item.id);
	}

	async function loadAgentChatModal(): Promise<NonNullable<AgentChatModalLazy>> {
		if (AgentChatModalComponent) return AgentChatModalComponent;
		const module = await import('$lib/components/agent/AgentChatModal.svelte');
		AgentChatModalComponent = module.default;
		return module.default;
	}

	function contextTypeForChat(
		item: InboxItem,
		result: Record<string, unknown> | null,
		session: Record<string, unknown> | null
	): ChatContextType {
		const contextType = result?.context_type ?? session?.context_type;
		if (
			contextType === 'project' ||
			contextType === 'calendar' ||
			contextType === 'global' ||
			contextType === 'daily_brief' ||
			contextType === 'general' ||
			contextType === 'project_create' ||
			contextType === 'daily_brief_update' ||
			contextType === 'ontology'
		) {
			return contextType;
		}
		if (item.project_id) return 'project';
		if (item.source_type === 'calendar_suggestion') return 'calendar';
		return 'global';
	}

	function readString(value: unknown): string | null {
		return typeof value === 'string' && value.trim() ? value.trim() : null;
	}

	async function openChat(
		item: InboxItem,
		options: { cleanupItemId?: string | null; cleanupRecordId?: string | null } = {}
	) {
		if (!canChat(item) || isOpeningChat(item)) return;
		openingChatIds = new Set(openingChatIds).add(item.id);
		try {
			await loadAgentChatModal();
			const res = await fetch(
				`/api/inbox/${item.id}/chat-session`,
				options.cleanupItemId
					? {
							method: 'POST',
							headers: { 'Content-Type': 'application/json' },
							body: JSON.stringify({
								cleanup_item_id: options.cleanupItemId,
								...(options.cleanupRecordId
									? { cleanup_record_id: options.cleanupRecordId }
									: {})
							})
						}
					: { method: 'POST' }
			);
			const json = await res.json();
			if (!res.ok) throw new Error(json?.error ?? 'Failed to open chat');
			const nextChatSessionId = json.data?.chat_session_id ?? json.data?.session?.id;
			if (typeof nextChatSessionId !== 'string' || !nextChatSessionId) {
				throw new Error('Chat session was not returned');
			}
			const result = (json.data ?? null) as Record<string, unknown> | null;
			const session = (json.data?.session ?? null) as Record<string, unknown> | null;
			const entityId =
				readString(result?.entity_id) ??
				readString(session?.entity_id) ??
				readString(result?.project_id) ??
				item.project_id ??
				undefined;
			chatContext = {
				contextType: contextTypeForChat(item, result, session),
				entityId: entityId ?? undefined
			};
			chatSessionId = nextChatSessionId;
			chatItemId = item.id;
		} catch (err) {
			toastService.error(err instanceof Error ? err.message : 'Failed to open chat');
		} finally {
			const next = new Set(openingChatIds);
			next.delete(item.id);
			openingChatIds = next;
		}
	}

	/**
	 * Radar "Fix in chat": a chat on that one record where the assistant speaks first (what
	 * looks out of date, what it would do, one question), instead of a pre-filled request
	 * the user had to send themselves.
	 */
	function openFixInChat(
		item: InboxItem,
		reviewItem: ProjectSuggestionReviewItem,
		cleanupItem: ProjectCleanupItem
	) {
		void openChat(item, {
			cleanupItemId: cleanupItem.id,
			cleanupRecordId: reviewItem.concern_id
		});
	}

	function discussCleanup(item: InboxItem, cleanupItem: ProjectCleanupItem | null) {
		void openChat(item, { cleanupItemId: cleanupItem?.id ?? null });
	}

	/** Every decidable project cleanup card, the one the user started from first. */
	function startTriage(startItem: InboxItem | null = null) {
		const projects: TriageProject[] = [];
		for (const group of groupedItems) {
			for (const item of group.items) {
				const project = itemProject(item);
				// Answers still in the Cleared pile stay out of the walk.
				const view = project
					? withoutAnsweredItems(projectCleanupView(item), project.id)
					: null;
				if (!project || !view?.items.length || !canDecide(item)) continue;
				projects.push({
					projectId: project.id,
					projectName: project.name ?? group.label,
					inboxItemId: item.id,
					view
				});
			}
		}
		if (startItem) {
			const first = projects.findIndex((project) => project.inboxItemId === startItem.id);
			if (first > 0) projects.unshift(...projects.splice(first, 1));
		}
		if (projects.length) triageProjects = projects;
	}

	function exitTriage(summary: TriageSummary) {
		triageProjects = null;
		if (summary.handled > 0) changedCount += summary.handled;
		// Fresh cards: what was handled drops off, revised items come back verified.
		if (summary.projectIds.length) void loadInbox({ silent: true, showErrorToast: true });
	}

	async function triageSendNote(
		project: TriageProject,
		cleanupItem: ProjectCleanupItem,
		note: string
	): Promise<TriageNoteResult> {
		const result = await sendCleanupNote({
			projectId: project.projectId,
			item: cleanupItem,
			note
		});
		return result.ok
			? { ok: true, message: result.reply }
			: { ok: false, message: result.message };
	}

	function triageOpenChat(project: TriageProject, cleanupItem: ProjectCleanupItem) {
		const item = items.find((candidate) => candidate.id === project.inboxItemId);
		if (item) discussCleanup(item, cleanupItem);
	}

	/**
	 * A background save landed (it can land after the user moved on, or after the walk-through
	 * closed): keep the card's fresh view so a remounted card starts from it.
	 */
	function handleCleanupDecided(
		itemId: string,
		summary: { handled: number; view: ProjectCleanupView | null }
	) {
		if (summary.handled > 0) changedCount += summary.handled;
		const view = summary.view;
		if (!view) return;
		// With nothing left that needs a decision the server retires the card; follow suit.
		if (view.counts.safe_cleanup + view.counts.needs_call === 0) {
			removeItemById(itemId);
			return;
		}
		items = items.map((candidate) =>
			candidate.id === itemId
				? { ...candidate, source_payload: view as unknown as InboxItem['source_payload'] }
				: candidate
		);
	}

	async function resolveChatItem(
		itemId: string,
		options: {
			summary?: DataMutationSummary;
			resolution?: ChatResolutionAction;
			sessionId?: string | null;
			showErrors?: boolean;
		}
	): Promise<boolean> {
		const summary = options.summary;
		const sessionId = summary?.sessionId ?? options.sessionId;
		const hasChanges = summary?.hasChanges === true;
		if (!sessionId || (!hasChanges && !options.resolution)) return false;
		try {
			const response = await fetch(`/api/inbox/${itemId}/resolve-from-chat`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					session_id: sessionId,
					has_changes: hasChanges,
					total_mutations: summary?.totalMutations ?? 0,
					affected_project_ids: summary?.affectedProjectIds ?? [],
					...(options.resolution ? { resolution: options.resolution } : {})
				})
			});
			const json = await response.json().catch(() => null);
			if (!response.ok) throw new Error(json?.error ?? 'Failed to resolve inbox item');
			if (json?.data?.resolved) {
				const removed = removeItemById(itemId);
				if (removed) changedCount += 1;
				toastService.success(
					options.resolution === 'dismissed'
						? 'Inbox item dismissed.'
						: options.resolution === 'handled'
							? 'Inbox item marked handled.'
							: 'Inbox item handled from chat.'
				);
				return true;
			}
		} catch (error) {
			if (options.showErrors) {
				toastService.error(
					error instanceof Error ? error.message : 'Failed to resolve inbox item'
				);
			}
			console.warn('[AI Inbox] Failed to resolve inbox item from chat:', error);
		}
		return false;
	}

	async function resolveOpenChatItem(
		resolution: ChatResolutionAction,
		summary: DataMutationSummary
	): Promise<boolean> {
		const itemId = chatItemId;
		const sessionId = chatSessionId;
		if (!itemId || !sessionId || resolvingChatAction) return false;
		resolvingChatAction = resolution;
		try {
			const resolved = await resolveChatItem(itemId, {
				summary,
				resolution,
				sessionId,
				showErrors: true
			});
			if (resolved) explicitlyResolvedChatItemId = itemId;
			return resolved;
		} finally {
			resolvingChatAction = null;
		}
	}

	function closeChat(summary?: DataMutationSummary) {
		const itemId = chatItemId;
		const wasExplicitlyResolved = !!itemId && explicitlyResolvedChatItemId === itemId;
		const wasCleanupChat = activeChatItem?.source_type === 'project_cleanup';
		const wasCheckInChat = chatCheckInProjectId !== null;
		chatSessionId = null;
		chatItemId = null;
		chatContext = null;
		chatCheckInProjectId = null;
		resolvingChatAction = null;
		if (wasCheckInChat) {
			// The chat marks, moves and archives tasks; reload so the cards match.
			if (summary?.hasChanges) {
				changedCount += Math.max(1, summary.totalMutations);
				void loadCheckIns();
			}
			return;
		}
		if (wasCleanupChat) {
			// Chat edits can close cleanup items; reload so the card shows what is still open.
			if (summary?.hasChanges) void loadInbox({ silent: true });
			return;
		}
		if (wasExplicitlyResolved) {
			explicitlyResolvedChatItemId = null;
			return;
		}
		if (itemId && summary?.hasChanges) {
			void resolveChatItem(itemId, { summary });
		}
	}

	async function loadInbox(
		options: {
			silent?: boolean;
			limit?: number;
			repair?: boolean;
			showErrorToast?: boolean;
		} = {}
	): Promise<boolean> {
		if (!options.silent) loading = true;
		if (!options.silent) error = null;
		const requestedLimit = Math.min(
			MAX_INBOX_LIMIT,
			Math.max(INBOX_PAGE_SIZE, options.limit ?? loadedLimit)
		);
		try {
			const url = new URL('/api/inbox', window.location.origin);
			url.searchParams.set('status', 'pending');
			url.searchParams.set('include_payload', '1');
			url.searchParams.set('limit', String(requestedLimit));
			url.searchParams.set('repair', options.repair ? 'full' : 'none');
			const res = await fetch(url);
			const json = await res.json();
			if (!res.ok) throw new Error(json?.error ?? 'Failed to load inbox');
			items = json.data?.items ?? [];
			loadedLimit = requestedLimit;
			const responseTotal = Number(json.data?.total);
			totalAvailable = Number.isFinite(responseTotal)
				? Math.max(items.length, responseTotal)
				: items.length;
			const responseHeldTotal = Number(json.data?.heldTotal);
			heldTotal = Number.isFinite(responseHeldTotal) ? Math.max(0, responseHeldTotal) : 0;
			syncRemainingCount();
			if (initialDataReadyPending) {
				initialDataReadyPending = false;
				await tick();
				aiInboxPerformance.complete();
			}
			return true;
		} catch (err) {
			if (initialDataReadyPending) {
				initialDataReadyPending = false;
				aiInboxPerformance.cancel();
			}
			const message = err instanceof Error ? err.message : 'Failed to load inbox';
			if (!options.silent) {
				error = message;
			} else if (options.showErrorToast) {
				toastService.error(message);
			}
			return false;
		} finally {
			if (!options.silent) loading = false;
		}
	}

	async function loadMore() {
		if (loadingMore || !hasMoreItems) return;
		loadingMore = true;
		try {
			await loadInbox({
				silent: true,
				limit: Math.min(MAX_INBOX_LIMIT, loadedLimit + INBOX_PAGE_SIZE),
				showErrorToast: true
			});
		} finally {
			loadingMore = false;
		}
	}

	async function decide(
		item: InboxItem,
		action: 'approve' | 'address' | 'reject',
		decisionNote?: string
	) {
		if (pendingIds.has(item.id)) return;
		const note = decisionNote?.trim() ?? '';
		pendingIds = new Set(pendingIds).add(item.id);
		const notificationId = startInboxDecisionNotification(item, action);
		const removed = removeItemFromInbox(item);
		if (removed) changedCount += 1;
		try {
			const res = await fetch('/api/inbox/decide', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					item_id: item.id,
					action,
					...(action === 'address' && note ? { resolution_text: note } : {}),
					...(action === 'reject' && item.source_type === 'project_suggestion' && note
						? { note }
						: {})
				})
			});
			const json = await res.json();
			if (!res.ok) throw new Error(json?.error ?? 'Action failed');

			const result = json.data?.result as
				| (ProjectSuggestionResult & { inProgress?: boolean })
				| undefined;
			let message =
				action === 'approve'
					? 'Review item applied.'
					: action === 'address'
						? 'Finding marked handled.'
						: 'Review item dismissed.';
			let title =
				action === 'approve'
					? 'Review item applied'
					: action === 'address'
						? 'Finding marked handled'
						: 'Review item dismissed';
			let toastKind: 'success' | 'info' | 'error' = 'success';
			if (json.data?.superseded) {
				message = 'Review item changed. Rerun Project Review.';
				title = 'Review item changed';
				toastKind = 'error';
			} else if (json.data?.delegated) {
				message = 'Clarified decision started.';
				title = 'Clarified decision started';
			} else if (result?.inProgress) {
				message = 'Review item is already processing.';
				title = 'Review item processing';
				toastKind = 'info';
			} else if (action === 'approve' && result && result.ok === false) {
				message = 'Some changes could not be applied.';
				title = 'Review item failed';
				toastKind = 'error';
			} else if (json.data?.degraded) {
				message = 'Agent queue is full; handled directly.';
				title = 'Handled directly';
				toastKind = 'info';
			} else if (action === 'approve') {
				message = changeCount(item) ? 'Review item applied.' : 'Review item acknowledged.';
				title = changeCount(item) ? 'Review item applied' : 'Review item acknowledged';
			}
			completeInboxDecisionNotification(notificationId, message, { toastKind, title });
		} catch (err) {
			if (removed) changedCount = Math.max(0, changedCount - 1);
			if (note) {
				decisionNoteById = { ...decisionNoteById, [item.id]: note };
			}
			failInboxDecisionNotification(
				notificationId,
				err instanceof Error ? err.message : 'Action failed'
			);
			void loadInbox({ silent: true });
		} finally {
			const next = new Set(pendingIds);
			next.delete(item.id);
			pendingIds = next;
		}
	}

	async function snooze(item: InboxItem) {
		if (pendingIds.has(item.id)) return;
		pendingIds = new Set(pendingIds).add(item.id);
		const notificationId = startInboxDecisionNotification(item, 'snooze');
		const removed = removeItemFromInbox(item);
		if (removed) changedCount += 1;
		try {
			const snoozeUntil = new Date(Date.now() + SNOOZE_MS).toISOString();
			const res = await fetch('/api/inbox/decide', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					item_id: item.id,
					action: 'snooze',
					snooze_until: snoozeUntil
				})
			});
			const json = await res.json();
			if (!res.ok) throw new Error(json?.error ?? 'Snooze failed');

			completeInboxDecisionNotification(
				notificationId,
				'Review item snoozed until tomorrow.',
				{
					toastKind: 'info',
					title: 'Review item snoozed'
				}
			);
		} catch (err) {
			if (removed) changedCount = Math.max(0, changedCount - 1);
			failInboxDecisionNotification(
				notificationId,
				err instanceof Error ? err.message : 'Snooze failed'
			);
			void loadInbox({ silent: true });
		} finally {
			const next = new Set(pendingIds);
			next.delete(item.id);
			pendingIds = next;
		}
	}

	async function reconnectIntegration(item: InboxItem) {
		if (item.source_type !== 'integration_attention' || pendingIds.has(item.id)) return;
		pendingIds = new Set(pendingIds).add(item.id);
		try {
			const connection = await startGmailOAuth({
				connectionId: item.source_ref_id,
				fallbackRedirectPath: '/profile?tab=email&gmail=1'
			});
			if (removeItemFromInbox(item)) changedCount += 1;
			toastService.success(`${connection.accountLabel} reconnected with read-only access`);
			void loadInbox({ silent: true });
		} catch (err) {
			toastService.error(err instanceof Error ? err.message : 'Gmail reconnect failed');
			void loadInbox({ silent: true });
		} finally {
			const next = new Set(pendingIds);
			next.delete(item.id);
			pendingIds = next;
		}
	}

	function handleAgentRunApplied(item: InboxItem) {
		if (removeItemFromInbox(item)) changedCount += 1;
	}

	function handleInboxChanged() {
		if (!isOpen) return;
		void loadInbox({ silent: true });
		void loadCheckIns();
	}

	function refreshAll() {
		void loadInbox({ repair: true });
		void loadCheckIns();
		void loadDoneForYou();
		void loadEmailUpdates();
	}

	async function loadEmailUpdates(): Promise<void> {
		try {
			const res = await fetch('/api/inbox/email-updates');
			const json = await res.json().catch(() => null);
			if (!res.ok) throw new Error(json?.error ?? 'Failed to load email updates');
			emailUpdates = (json?.data?.items ?? []) as EmailUpdateEntry[];
			emailUpdatesDecided = 0;
			syncRemainingCount();
		} catch (err) {
			// Additive: the inbox works without it.
			console.warn('[AI Inbox] Failed to load email updates:', err);
			emailUpdates = [];
		}
	}

	function handleEmailUpdateDecided() {
		changedCount += 1;
		emailUpdatesDecided += 1;
		syncRemainingCount();
	}

	async function loadDoneForYou(): Promise<void> {
		try {
			const res = await fetch('/api/inbox/done-for-you');
			const json = await res.json().catch(() => null);
			if (!res.ok) throw new Error(json?.error ?? 'Failed to load Done for you');
			doneForYou = (json?.data?.items ?? []) as DoneForYouEntry[];
		} catch (err) {
			// Decoration only: the inbox works without it.
			console.warn('[AI Inbox] Failed to load Done for you:', err);
			doneForYou = [];
		}
	}

	function handleCleanupUndone() {
		changedCount += 1;
		void loadDoneForYou();
	}

	function close() {
		initialDataReadyPending = false;
		aiInboxPerformance.cancel();
		closeChat();
		onClose({
			hasChanges: changedCount > 0,
			changedCount,
			remainingCount: totalAvailable + openCheckInCards + openEmailUpdates
		});
	}

	// The Cleared pile stays put while the inbox is open, and fades after it closes.
	$effect(() => {
		clearedPile.setPinned(isOpen);
		return () => clearedPile.setPinned(false);
	});

	$effect(() => {
		if (isOpen && !wasOpen) {
			wasOpen = true;
			selectSection(initialSection);
			changedCount = 0;
			initialDataReadyPending = true;
			loadedLimit = INBOX_PAGE_SIZE;
			totalAvailable = 0;
			heldTotal = 0;
			checkIns = [];
			checkInRemaining = {};
			doneForYou = [];
			emailUpdates = [];
			emailUpdatesDecided = 0;
			void loadInbox({ limit: INBOX_PAGE_SIZE });
			void loadCheckIns();
			void loadDoneForYou();
			void loadEmailUpdates();
		} else if (!isOpen && wasOpen) {
			wasOpen = false;
		}
	});

	$effect(() => {
		if (!groupedItems.length) {
			activeGroupKey = null;
			return;
		}

		if (!activeGroupKey || !groupedItems.some((group) => group.key === activeGroupKey)) {
			activeGroupKey = groupedItems[0]?.key ?? null;
		}
	});

	onMount(() => {
		window.addEventListener('buildosaiinboxchanged', handleInboxChanged);
		return () => window.removeEventListener('buildosaiinboxchanged', handleInboxChanged);
	});
</script>

<Modal
	{isOpen}
	onClose={close}
	ariaLabel="AI Inbox"
	size="xl"
	variant="bottom-sheet"
	enableGestures={false}
	showDragHandle={false}
	contentScrollable={false}
>
	{#snippet header()}
		<!-- One header bar: title, live summary, and actions (no second bar under it). -->
		<div
			class="flex min-h-14 shrink-0 items-center justify-between gap-3 border-b border-border bg-muted px-4 py-2"
		>
			<div class="min-w-0 flex-1">
				<div class="flex min-w-0 items-center gap-3">
					<h2
						class="sr-only shrink-0 text-base font-medium leading-tight text-foreground sm:not-sr-only"
					>
						AI Inbox
					</h2>
					<div
						role="tablist"
						aria-label="AI Inbox sections"
						class="flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-lg border border-border bg-background p-0.5"
					>
						{#each sectionTabs as tab (tab.key)}
							{@const selected = section === tab.key}
							<button
								type="button"
								role="tab"
								id={`ai-inbox-section-${tab.key}`}
								aria-selected={selected}
								aria-controls={`ai-inbox-panel-${tab.key === 'suggestions' ? 'suggestions' : 'work'}`}
								tabindex={selected ? 0 : -1}
								onclick={() => selectSection(tab.key)}
								onkeydown={(event) => handleSectionKeydown(event, tab.key)}
								class="relative inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none {selected
									? 'bg-card text-foreground shadow-ink'
									: 'text-muted-foreground hover:bg-muted hover:text-foreground'}"
							>
								{#if tab.key === 'suggestions'}
									<Inbox class="hidden h-3.5 w-3.5 sm:block" aria-hidden="true" />
								{:else if tab.key === 'work'}
									<Bot class="hidden h-3.5 w-3.5 sm:block" aria-hidden="true" />
								{:else}
									<CalendarClock
										class="hidden h-3.5 w-3.5 sm:block"
										aria-hidden="true"
									/>
								{/if}
								<span>{tab.label}</span>
								{#if tab.key === 'suggestions' && !loading && totalAvailable + openCheckInCards + openEmailUpdates > 0}
									<span
										class="font-mono text-2xs tabular-nums text-muted-foreground"
									>
										{totalAvailable + openCheckInCards + openEmailUpdates}
									</span>
								{:else if tab.key === 'work' && $workingAgentRunCount > 0}
									<span
										class="h-1.5 w-1.5 rounded-full bg-accent"
										aria-hidden="true"
									></span>
									<span class="sr-only">({$workingAgentRunCount} working)</span>
								{/if}
							</button>
						{/each}
					</div>
				</div>
				<p class="mt-1 truncate text-xs text-muted-foreground" aria-live="polite">
					{#if section === 'work'}
						Everything the AI has done for you, newest first
					{:else if section === 'automations'}
						Work the AI repeats for you on a schedule
					{:else if loading}
						Loading inbox
					{:else}
						<span
							>{formatInboxAttentionSummary({
								loaded: items.length + openCheckInCards + openEmailUpdates,
								total: totalAvailable + openCheckInCards + openEmailUpdates,
								held: heldTotal
							})}</span
						>
						{#if changedCount > 0}
							<span>· {changedCount} handled this session</span>
						{:else if (items.length || checkIns.length) && pendingProjectCount > 0}
							<span>
								· {pendingProjectCount} project{pendingProjectCount === 1
									? ''
									: 's'}
							</span>
						{/if}
					{/if}
				</p>
			</div>
			<div class="flex shrink-0 items-center gap-2">
				{#if section !== 'suggestions'}
					<Button
						variant="outline"
						size="sm"
						icon={Plus}
						onclick={() => workView?.startNew()}
						class="text-xs"
						aria-label={section === 'work' ? 'Start work' : 'New automation'}
					>
						<span class="hidden sm:inline"
							>{section === 'work' ? 'Start work' : 'New automation'}</span
						>
					</Button>
					<button
						type="button"
						onclick={() => workView?.refresh()}
						disabled={workLoading}
						class="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
						title="Refresh"
						aria-label={section === 'work' ? 'Refresh AI work' : 'Refresh automations'}
					>
						<RefreshCw
							class="h-4 w-4 {workLoading
								? 'animate-spin motion-reduce:animate-none'
								: ''}"
							aria-hidden="true"
						/>
					</button>
				{:else}
					{#if !triageProjects && triageableCount > 1}
						<Button
							variant="primary"
							size="sm"
							icon={Zap}
							onclick={() => startTriage(activeGroup?.items[0] ?? null)}
							disabled={loading}
							class="text-xs"
							aria-label={`Triage ${triageableCount} items`}
						>
							Triage {triageableCount}<span class="hidden sm:inline">&nbsp;items</span
							>
						</Button>
					{/if}
					<button
						type="button"
						onclick={() => (showActivity = !showActivity)}
						aria-pressed={showActivity}
						class="relative flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring {showActivity
							? 'text-accent'
							: 'text-muted-foreground hover:text-foreground'}"
						title="What happened and what's suggested"
					>
						<History class="h-4 w-4" aria-hidden="true" />
						<span class="hidden sm:inline">What happened</span>
						<span class="sr-only sm:hidden">What happened</span>
					</button>
					<button
						type="button"
						onclick={refreshAll}
						disabled={loading || loadingMore}
						class="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
						title="Refresh inbox"
						aria-label="Refresh inbox"
					>
						<RefreshCw
							class="h-4 w-4 {loading
								? 'animate-spin motion-reduce:animate-none'
								: ''}"
							aria-hidden="true"
						/>
					</button>
				{/if}
				<button
					type="button"
					onclick={close}
					class="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					aria-label="Close AI Inbox"
				>
					<X class="h-4 w-4" aria-hidden="true" />
				</button>
			</div>
		</div>
	{/snippet}

	<!-- Only the rail and the item pane scroll; the body itself never does.
	     `relative` keeps absolutely positioned children (sr-only text) inside
	     this box instead of stretching the dialog and opening a gap below. -->
	<div
		class="relative flex h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom)-4.75rem-var(--keyboard-height,0px))] min-h-0 flex-col overflow-hidden sm:h-[min(calc(85dvh-3.5rem),56rem)]"
	>
		{#if workVisited}
			<!-- AI work + Automations: kept mounted once visited; hidden on Suggestions. -->
			<div
				id="ai-inbox-panel-work"
				role="tabpanel"
				aria-labelledby={`ai-inbox-section-${section === 'automations' ? 'automations' : 'work'}`}
				class="min-h-0 flex-1 flex-col {section === 'suggestions' ? 'hidden' : 'flex'}"
			>
				<AgentWorkView
					bind:this={workView}
					bind:loading={workLoading}
					active={isOpen && section !== 'suggestions'}
					tab={section === 'automations' ? 'operatives' : 'runs'}
					focusOperativeId={initialOperativeId}
					onTabChange={(tab) =>
						selectSection(tab === 'operatives' ? 'automations' : 'work')}
				/>
			</div>
		{/if}
		<div
			id="ai-inbox-panel-suggestions"
			role="tabpanel"
			aria-labelledby="ai-inbox-section-suggestions"
			class="relative min-h-0 flex-1 flex-col overflow-hidden {section === 'suggestions'
				? 'flex'
				: 'hidden'}"
		>
			{#if showActivity}
				<!-- Over the inbox, not instead of it: the cards keep their state underneath. -->
				<div class="absolute inset-0 z-10">
					<InboxActivity onClose={() => (showActivity = false)} />
				</div>
			{/if}
			{#if !triageProjects}
				<InboxEmailUpdatesStrip
					entries={emailUpdates}
					onDecided={handleEmailUpdateDecided}
				/>
				<InboxDoneForYouStrip
					entries={doneForYouElsewhere}
					onUndone={() => {
						changedCount += 1;
					}}
				/>
			{/if}

			{#if triageProjects}
				<div class="flex min-h-0 flex-1 flex-col">
					<InboxCleanupTriage
						projects={triageProjects}
						onSendNote={triageSendNote}
						onOpenChat={triageOpenChat}
						onSaved={({ project, view }) =>
							// The walk counts its own answers on exit.
							handleCleanupDecided(project.inboxItemId, { handled: 0, view })}
						onExit={exitTriage}
					/>
				</div>
			{:else if loading || (checkInsLoading && items.length === 0 && checkIns.length === 0)}
				<div class="space-y-2 p-3">
					{#each Array(4) as _, index (index)}
						<div
							class="h-24 rounded-xl border border-border bg-muted/30 animate-pulse motion-reduce:animate-none"
						></div>
					{/each}
				</div>
			{:else if error}
				<div class="p-4">
					<p class="text-sm text-destructive">{error}</p>
					<Button variant="outline" size="sm" onclick={refreshAll} class="mt-3"
						>Retry</Button
					>
				</div>
			{:else if items.length === 0 && checkIns.length === 0}
				<div
					class="flex flex-1 flex-col items-center justify-center px-4 py-12 text-center"
				>
					<Inbox class="h-6 w-6 text-muted-foreground" />
					<p class="mt-2 text-sm font-medium text-foreground">Nothing needs attention</p>
					<p class="mt-1 max-w-sm text-xs text-muted-foreground">
						Agent proposals and source-specific suggestions will appear here when they
						need a decision.
					</p>
				</div>
			{:else}
				<div
					class="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-0 overflow-hidden lg:grid-cols-[240px_minmax(0,1fr)]"
				>
					<div
						class="relative min-w-0 shrink-0 border-b border-border p-2 lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:border-b-0 lg:border-r"
					>
						<div
							role="tablist"
							aria-label="Inbox groups"
							class="flex min-w-0 snap-x scroll-px-2 gap-2 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible"
						>
							{#each groupedItems as group (group.key)}
								{#if group.key === firstQuietGroupKey && groupedItems[0]?.key !== group.key}
									<p
										class="hidden px-1 pt-2 text-xs font-medium text-muted-foreground lg:block"
										aria-hidden="true"
									>
										Gone quiet
									</p>
								{/if}
								{#if group.key === firstDormantGroupKey && groupedItems[0]?.key !== group.key}
									<p
										class="hidden px-1 pt-2 text-xs font-medium text-muted-foreground lg:block"
										aria-hidden="true"
									>
										Paused or finished
									</p>
								{/if}
								<button
									type="button"
									id={groupTabId(group.key)}
									data-inbox-project-tab={group.projectId ?? undefined}
									role="tab"
									aria-selected={activeGroup?.key === group.key}
									aria-controls={groupPanelId(group.key)}
									tabindex={activeGroup?.key === group.key ? 0 : -1}
									onclick={() => selectGroup(group.key)}
									onkeydown={(event) => handleGroupKeydown(event, group.key)}
									class="inline-flex min-h-[44px] min-w-32 max-w-[44vw] shrink-0 snap-start items-center gap-2 rounded-lg border px-3 py-2 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background motion-reduce:transition-none lg:block lg:w-full lg:max-w-none lg:min-w-0 {activeGroup?.key ===
									group.key
										? 'border-accent/40 bg-accent/5'
										: 'border-border bg-card hover:bg-muted/50'} {group.dormant &&
									activeGroup?.key !== group.key
										? 'opacity-70'
										: ''}"
								>
									<p
										class="min-w-0 flex-1 truncate text-xs font-medium text-foreground"
									>
										{group.label}
									</p>
									<span
										class="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground lg:hidden"
									>
										{group.openCount}
									</span>
									<p class="mt-1 hidden text-2xs text-muted-foreground lg:block">
										{group.dormant && group.projectState
											? `${group.projectState === 'paused' ? 'Paused' : 'Finished'} · `
											: ''}{group.workload}
									</p>
								</button>
							{/each}
						</div>
					</div>

					{#if activeGroup}
						<div
							id={groupPanelId(activeGroup.key)}
							role="tabpanel"
							aria-labelledby={groupTabId(activeGroup.key)}
							class="flex min-h-0 min-w-0 flex-col overflow-hidden"
						>
							<div
								class="flex min-h-11 items-center justify-between gap-3 border-b border-border bg-muted/30 px-3 py-2"
							>
								<div class="min-w-0">
									<p class="text-xs font-medium text-foreground lg:hidden">
										{activeGroup.workload}
									</p>
									<p
										class="hidden truncate text-xs font-medium text-foreground lg:block"
									>
										{activeGroup.label}
										<span class="font-normal text-muted-foreground">
											· {activeGroup.workload}
										</span>
									</p>
								</div>
								{#if activeGroup.projectId}
									<a
										href={resolve('/projects/[id]', {
											id: activeGroup.projectId
										})}
										class="inline-flex min-h-11 shrink-0 items-center rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
									>
										Open project
									</a>
								{/if}
							</div>

							<div
								class="inbox-spotlight-group relative min-h-0 min-w-0 flex-1 space-y-2 overflow-x-hidden overflow-y-auto overscroll-contain p-2 lg:space-y-0 lg:divide-y lg:divide-border lg:p-0"
							>
								{#if activeGroup.checkIn}
									<!-- Keyed so another project's card starts fresh (no carried-over answers). -->
									{#key activeGroup.checkIn.project_id}
										<div class="inbox-spotlight-item min-w-0 p-1 lg:p-3">
											<InboxCheckIns
												project={activeGroup.checkIn}
												today={checkInsToday}
												openingChat={openingCheckInChatId ===
													activeGroup.checkIn.project_id}
												onChanged={handleCheckInsChanged}
												onTalk={openCheckInChat}
											/>
										</div>
									{/key}
								{/if}
								{#each activeGroup.items as item (item.id)}
									{@const payload = projectSuggestion(item)}
									{@const agent = agentRun(item)}
									{@const changeSet = agentChangeSet(item)}
									{@const failedChangeSet = agentFailedChangeSet(item)}
									{@const calendar = calendarSuggestion(item)}
									{@const integration = integrationAttention(item)}
									{@const reviewRun = projectLoopRunContext(item)}
									{@const audit = projectAuditContext(item)}
									{@const project = itemProject(item)}
									{@const taskPreview = calendarTasks(item)}
									{@const eventPattern = calendarEventPattern(item)}
									{@const dateRange = formatCalendarDateRange(eventPattern)}
									{@const confidence = formatConfidence(
										calendar?.confidence_score
									)}
									{@const metadata = reviewMetadata(
										item,
										payload,
										reviewRun,
										audit
									)}
									{@const evidence = arrayValue<ProjectSuggestionEvidenceRef>(
										payload?.evidence_refs
									).slice(0, 2)}
									{@const changes = changeCount(item)}
									<div
										{@attach staggerIn()}
										class="inbox-spotlight-item min-w-0 rounded-xl border border-border bg-card p-3 lg:rounded-none lg:border-0 lg:bg-transparent"
									>
										{#if item.source_type === 'project_cleanup' && project}
											<InboxProjectCleanup
												view={projectCleanupView(item)}
												projectId={project.id}
												projectName={project.name ?? activeGroup.label}
												canDecide={canDecide(item)}
												decisionDisabledReason={item.decision_disabled_reason ??
													null}
												snoozing={pendingIds.has(item.id)}
												openingChat={isOpeningChat(item)}
												onSnooze={() => snooze(item)}
												onDiscuss={(cleanupItem) =>
													discussCleanup(item, cleanupItem)}
												onFixInChat={(reviewItem, cleanupItem) =>
													openFixInChat(item, reviewItem, cleanupItem)}
												onTriage={() => startTriage(item)}
												onDecided={(summary) =>
													handleCleanupDecided(item.id, summary)}
												onUndone={handleCleanupUndone}
											/>
										{:else}
											<div
												class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"
											>
												<div class="min-w-0 flex-1">
													{#if isManagerBriefItem(item) && project}
														<InboxProjectManagerBrief
															brief={asRecord(
																projectReviewPayload(item)?.brief
															)}
															audit={projectAuditPayload(item)}
															projectId={project.id}
														/>
													{:else}
														<InboxProjectBadge
															{project}
															variant="compact"
														/>
														<p
															class="break-words text-sm font-medium text-foreground"
														>
															{item.title ||
																payload?.title ||
																agent?.label ||
																'Review item'}
														</p>
														{#if item.freshness_state === 'possibly_stale'}
															<span
																class="mt-1 inline-flex items-center gap-1 text-2xs text-muted-foreground"
																title={item.freshness_note ||
																	'Newer information may have made this outdated.'}
															>
																<span
																	class="h-1.5 w-1.5 rounded-full bg-warning"
																	aria-hidden="true"
																></span>
																May be outdated
															</span>
														{/if}
														{#if payload?.why_now}
															<p
																class="mt-1 break-words text-xs text-foreground/80"
															>
																<span class="font-medium"
																	>Why now:</span
																>
																{payload.why_now}
															</p>
														{:else if item.summary || payload?.rationale || agent?.goal}
															<p
																class="mt-1 break-words text-xs text-muted-foreground"
															>
																{item.summary ??
																	payload?.rationale ??
																	agent?.goal}
															</p>
														{/if}
														{#if payload?.kind === 'freshness_update' && payload.preview?.review_items?.length}
															<InboxFreshnessReviewItems
																items={payload.preview.review_items}
															/>
														{/if}
														{#if item.source_type === 'calendar_suggestion' && calendar}
															<div class="mt-2 space-y-2">
																<div class="flex flex-wrap gap-2">
																	{#if calendar.event_count}
																		<span
																			class="rounded-lg border border-border px-2 py-1 text-2xs text-muted-foreground"
																		>
																			{calendar.event_count} event{calendar.event_count ===
																			1
																				? ''
																				: 's'}
																		</span>
																	{/if}
																	{#if taskPreview.length}
																		<span
																			class="rounded-lg border border-border px-2 py-1 text-2xs text-muted-foreground"
																		>
																			{taskPreview.length} task{taskPreview.length ===
																			1
																				? ''
																				: 's'}
																		</span>
																	{/if}
																	{#if dateRange}
																		<span
																			class="rounded-lg border border-border px-2 py-1 text-2xs text-muted-foreground"
																		>
																			{dateRange}
																		</span>
																	{/if}
																	{#if confidence}
																		<span
																			class="rounded-lg border border-border px-2 py-1 text-2xs text-muted-foreground"
																		>
																			{confidence}
																		</span>
																	{/if}
																</div>
																{#if calendar.suggested_description || calendar.suggested_context}
																	<p
																		class="line-clamp-3 break-words text-xs text-muted-foreground"
																	>
																		{calendar.suggested_description ??
																			calendar.suggested_context}
																	</p>
																{/if}
																{#if taskPreview.length}
																	<div
																		class="rounded-lg border border-border bg-muted/20 p-2"
																	>
																		<p
																			class="text-xs font-medium text-muted-foreground"
																		>
																			Suggested tasks
																		</p>
																		<div class="mt-2 space-y-1">
																			{#each taskPreview.slice(0, 3) as task, index (`${task.title}-${task.start_date ?? index}`)}
																				<div
																					class="flex items-start justify-between gap-2 text-2xs"
																				>
																					<div
																						class="min-w-0"
																					>
																						<p
																							class="truncate font-medium text-foreground"
																						>
																							{task.title}
																						</p>
																						{#if task.start_date || task.recurrence_pattern}
																							<p
																								class="mt-1 text-muted-foreground"
																							>
																								{formatShortDate(
																									task.start_date
																								) ??
																									task.recurrence_pattern}
																							</p>
																						{/if}
																					</div>
																					{#if task.priority}
																						<span
																							class="shrink-0 text-2xs text-muted-foreground"
																						>
																							{task.priority}
																						</span>
																					{/if}
																				</div>
																			{/each}
																		</div>
																		{#if taskPreview.length > 3}
																			<p
																				class="mt-2 text-2xs text-muted-foreground"
																			>
																				+{taskPreview.length -
																					3} more
																			</p>
																		{/if}
																	</div>
																{/if}
															</div>
														{/if}
														<InboxReviewDetails
															{metadata}
															summary={changes > 0
																? null
																: (payload?.preview?.summary ??
																	null)}
															evidence={evidence.map(evidenceLabel)}
														/>
														{#if item.source_type === 'project_suggestion' && changes > 0}
															<InboxChangeDetails
																verifiedChangeSummary={payload?.verified_change_summary ??
																	null}
															/>
														{:else if changes}
															<p
																class="mt-2 text-2xs text-muted-foreground"
															>
																{changes} proposed change{changes ===
																1
																	? ''
																	: 's'}
															</p>
														{/if}
														{#if changeSet && canDecide(item)}
															<div class="mt-3">
																<ChangeSetReview
																	runId={item.source_ref_id}
																	{changeSet}
																	acceptLabel="Approve"
																	dismissLabel="Dismiss"
																	approveAllLabel="Approve"
																	rejectAllLabel="Dismiss"
																	chatLabel="Discuss"
																	openingChat={isOpeningChat(
																		item
																	)}
																	snoozing={pendingIds.has(
																		item.id
																	)}
																	onApplied={() =>
																		handleAgentRunApplied(item)}
																	onSnooze={() => snooze(item)}
																	onChat={canChat(item)
																		? () => openChat(item)
																		: undefined}
																/>
															</div>
														{:else if failedChangeSet}
															<div class="mt-3">
																<ChangeSetFailureSummary
																	changeSet={failedChangeSet}
																	openingChat={isOpeningChat(
																		item
																	)}
																	onChat={canChat(item)
																		? () => openChat(item)
																		: undefined}
																/>
															</div>
														{/if}
													{/if}
												</div>

												{#if isManagerBriefItem(item)}
													<InboxManagerBriefControls
														pending={pendingIds.has(item.id)}
														canApprove={canDecide(item) &&
															managerBriefHasDirectRecommendation(
																item
															)}
														canDismiss={item.source_type ===
															'project_review' && canDecide(item)}
														canChat={canChat(item)}
														openingChat={isOpeningChat(item)}
														onApprove={() => decide(item, 'approve')}
														onDismiss={() => decide(item, 'reject')}
														onSnooze={() => snooze(item)}
														onChat={() => openChat(item)}
													/>
												{:else if item.source_type === 'integration_attention'}
													<div
														class="flex w-full shrink-0 flex-col gap-2 sm:w-auto"
													>
														<Button
															variant="primary"
															size="sm"
															loading={pendingIds.has(item.id)}
															disabled={pendingIds.has(item.id)}
															onclick={() =>
																reconnectIntegration(item)}
															class="min-h-11"
														>
															<RefreshCw class="mr-2 h-4 w-4" />
															Reconnect
														</Button>
														<Button
															variant="outline"
															size="sm"
															disabled={pendingIds.has(item.id)}
															onclick={() => snooze(item)}
															class="min-h-11"
														>
															Snooze 1 day
														</Button>
														<a
															href={resolve('/profile?tab=email')}
															class="inline-flex min-h-11 items-center justify-center rounded-lg px-3 text-xs font-medium text-muted-foreground hover:bg-muted/50 hover:text-foreground"
															title={integration?.email_address
																? `Manage ${integration.email_address}`
																: 'Manage Gmail accounts'}
														>
															<Settings class="mr-2 h-4 w-4" />
															Manage accounts
														</a>
													</div>
												{:else if canDecide(item) && !changeSet}
													{#if isFinding(item)}
														<InboxFindingControls
															idPrefix={`dashboard-inbox-${item.id}`}
															note={decisionNoteById[item.id] ?? ''}
															pending={pendingIds.has(item.id)}
															canChat={canChat(item)}
															openingChat={isOpeningChat(item)}
															layout="dashboard"
															onNoteChange={(note) =>
																updateDecisionNote(item, note)}
															onAddress={(note) =>
																decide(item, 'address', note)}
															onReject={(note) =>
																decide(item, 'reject', note)}
															onSnooze={() => snooze(item)}
															onChat={() => openChat(item)}
														/>
													{:else}
														<InboxDecisionControls
															pending={pendingIds.has(item.id)}
															canChat={canChat(item)}
															openingChat={isOpeningChat(item)}
															layout="dashboard"
															onApprove={() =>
																decide(item, 'approve')}
															onReject={() => decide(item, 'reject')}
															onSnooze={() => snooze(item)}
															onChat={() => openChat(item)}
														/>
													{/if}
												{:else if canChat(item)}
													<Button
														variant="outline"
														size="sm"
														loading={isOpeningChat(item)}
														disabled={isOpeningChat(item)}
														onclick={() => openChat(item)}
														class="w-full shrink-0 sm:w-auto"
													>
														<Sparkles class="mr-2 h-4 w-4" />
														Open chat
													</Button>
												{:else if !canDecide(item)}
													<div
														class="w-full max-w-full shrink-0 break-words rounded-lg border border-border bg-muted/30 px-3 py-2 text-2xs font-medium text-muted-foreground sm:w-auto sm:max-w-56"
													>
														{item.decision_disabled_reason ??
															'View only'}
													</div>
												{/if}
											</div>
										{/if}
									</div>
								{/each}
								<!-- Room to scroll the last card clear of the Cleared pile. -->
								<div
									aria-hidden="true"
									class="shrink-0"
									style="height: var(--cleared-pile-offset, 0px)"
								></div>
							</div>
						</div>
					{/if}
				</div>
				{#if hasMoreItems}
					<div class="flex shrink-0 justify-center border-t border-border px-3 py-2">
						<Button
							variant="outline"
							size="sm"
							onclick={loadMore}
							loading={loadingMore}
							disabled={loadingMore}
							class="min-h-11"
						>
							Load {nextPageCount} more
						</Button>
					</div>
				{/if}
			{/if}
		</div>
	</div>
</Modal>

{#if AgentChatModalComponent && chatSessionId}
	<AgentChatModalComponent
		isOpen={Boolean(chatSessionId)}
		contextType={chatContext?.contextType ?? 'global'}
		entityId={chatContext?.entityId}
		initialChatSessionId={chatSessionId}
		{inboxResolutionActions}
		onClose={closeChat}
	/>
{/if}

<style>
	.inbox-spotlight-item {
		transition:
			opacity 180ms ease,
			background-color 180ms ease;
	}

	.inbox-spotlight-item:hover,
	.inbox-spotlight-item:focus-within {
		background-color: hsl(var(--muted) / 0.18);
	}

	.inbox-spotlight-group:has(.inbox-spotlight-item:hover)
		.inbox-spotlight-item:not(:hover):not(:focus-within),
	.inbox-spotlight-group:has(.inbox-spotlight-item:focus-within)
		.inbox-spotlight-item:not(:hover):not(:focus-within) {
		opacity: 0.55;
	}

	@media (prefers-reduced-motion: reduce) {
		.inbox-spotlight-item {
			transition: none;
		}
	}
</style>
