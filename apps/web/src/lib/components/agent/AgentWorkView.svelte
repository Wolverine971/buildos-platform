<!-- apps/web/src/lib/components/agent/AgentWorkView.svelte -->
<svelte:options runes={true} />

<script lang="ts" module>
	export type AgentWorkTab = 'runs' | 'operatives';
</script>

<script lang="ts">
	/**
	 * AI work + Automations, shown as tabs inside the AI Inbox. "AI work" lists the
	 * user's agent runs (Active + History) and opens the rich run modal for detail;
	 * "Automations" lists saved agent operatives (scheduled or manual). The parent
	 * owns the tab switch and header actions (startNew / refresh).
	 */
	import { LoaderCircle, Pencil, Play, Trash2 } from '$lib/icons/lucide';
	import { formatDistanceToNow } from 'date-fns';
	import { toastService } from '$lib/stores/toast.store';
	import {
		agentRunsStore,
		isActiveAgentRunStatus,
		type AgentRunRow
	} from '$lib/services/agentRunsRealtime.service';
	import {
		workRunsStore,
		workRunsLoading,
		loadWorkRuns,
		mergeWorkRuns
	} from '$lib/stores/workRunsStore';
	import {
		agentOperativesLoading,
		agentOperativesStore,
		loadAgentOperatives,
		mergeAgentOperatives,
		removeAgentOperative,
		type AgentOperativeRow
	} from '$lib/stores/agentOperativesStore';
	import {
		agentRunAccessLabel,
		agentRunDisplayTitle,
		agentRunStatusLabel,
		agentRunTriggerLabel,
		buildAgentRunCardPreview,
		synthesizeAgentRunNotification,
		toUiAgentRunStatus
	} from '$lib/services/agent-run-notification-data';
	import AgentRunModalContent from '$lib/components/notifications/types/agent-run/AgentRunModalContent.svelte';
	import AgentRunDispatchModal from '$lib/components/agent/AgentRunDispatchModal.svelte';
	import AgentOperativeEditorModal from '$lib/components/agent/AgentOperativeEditorModal.svelte';
	import type { AgentRunStatus } from '@buildos/shared-types';

	let {
		active,
		tab,
		onTabChange,
		focusOperativeId = null,
		loading = $bindable(false)
	}: {
		/** True while this view is on screen; loads fresh data each time it turns on. */
		active: boolean;
		tab: AgentWorkTab;
		/** A saved job to open in its editor as soon as it has loaded, once. */
		focusOperativeId?: string | null;
		onTabChange?: (tab: AgentWorkTab) => void;
		loading?: boolean;
	} = $props();

	const activeTab = $derived(tab);
	let selectedRunId = $state<string | null>(null);
	let dispatchOpen = $state(false);
	let operativeEditorOpen = $state(false);
	let editingOperative = $state<AgentOperativeRow | null>(null);
	let runningOperativeId = $state<string | null>(null);
	let deletingOperativeId = $state<string | null>(null);
	let loadedForOpen = false;

	// Load on open; keep merging live updates from the realtime store.
	$effect(() => {
		if (active && !loadedForOpen) {
			loadedForOpen = true;
			void loadWorkRuns();
			void loadAgentOperatives();
		}
		if (!active) loadedForOpen = false;
	});
	$effect(() => {
		loading = $workRunsLoading || $agentOperativesLoading;
	});
	$effect(() => {
		const live = $agentRunsStore;
		if (live.size) mergeWorkRuns(live.values());
	});

	let runs = $derived(
		Array.from($workRunsStore.values()).sort((a, b) =>
			(a.created_at ?? '') < (b.created_at ?? '') ? 1 : -1
		)
	);
	let activeRuns = $derived(runs.filter((r) => isActiveAgentRunStatus(r.status)));
	let historyRuns = $derived(runs.filter((r) => !isActiveAgentRunStatus(r.status)));
	let operatives = $derived(
		Array.from($agentOperativesStore.values()).sort((a, b) =>
			(a.updated_at ?? '') < (b.updated_at ?? '') ? 1 : -1
		)
	);

	// Opened from a "Coming up" row: open that job's editor once it is in the list.
	let focusedOperativeId: string | null = null;
	$effect(() => {
		if (!focusOperativeId || focusedOperativeId === focusOperativeId) return;
		const operative = $agentOperativesStore.get(focusOperativeId);
		if (!operative) return;
		focusedOperativeId = focusOperativeId;
		openEditOperative(operative);
	});

	let selectedRun = $derived(selectedRunId ? ($workRunsStore.get(selectedRunId) ?? null) : null);
	let selectedNotification = $derived(
		selectedRun ? synthesizeAgentRunNotification(selectedRun) : null
	);

	function closeRunDetail(runId: string) {
		if (selectedRunId === runId) selectedRunId = null;
	}

	const DOT: Record<string, string> = {
		success: 'bg-success',
		warning: 'bg-warning',
		error: 'bg-destructive',
		cancelled: 'bg-muted-foreground',
		processing: 'bg-info'
	};
	function dotClass(status: AgentRunStatus): string {
		return DOT[toUiAgentRunStatus(status)] ?? 'bg-muted-foreground';
	}
	function needsYou(status: AgentRunStatus): boolean {
		return status === 'needs_input' || status === 'proposal_ready';
	}
	function entityCount(run: AgentRunRow): number {
		const r = run.result as { entities_touched?: unknown[] } | null;
		return Array.isArray(r?.entities_touched) ? r.entities_touched.length : 0;
	}
	function relTime(run: AgentRunRow): string {
		const t = run.completed_at ?? run.started_at ?? run.created_at;
		try {
			return t ? formatDistanceToNow(new Date(t), { addSuffix: true }) : '';
		} catch {
			return '';
		}
	}
	function formatOperativeSchedule(operative: AgentOperativeRow): string {
		if (!operative.schedule_enabled) return 'Manual';
		const time = (operative.schedule_time_of_day ?? '').slice(0, 5);
		const base =
			operative.schedule_frequency === 'once'
				? `Once at ${time}`
				: operative.schedule_frequency === 'weekly'
					? `Weekly ${dayLabel(operative.schedule_day_of_week)} ${time}`
					: `Daily ${time}`;
		if (!operative.next_run_at) return base;
		try {
			return `${base} · ${formatDistanceToNow(new Date(operative.next_run_at), {
				addSuffix: true
			})}`;
		} catch {
			return base;
		}
	}
	function dayLabel(value: number | null): string {
		return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][value ?? 1] ?? 'Mon';
	}
	/** Header "Refresh" for whichever tab is showing. */
	export function refresh() {
		if (activeTab === 'operatives') void loadAgentOperatives();
		else void loadWorkRuns();
	}
	/** Header "+": start a one-off piece of work, or create an automation. */
	export function startNew() {
		if (activeTab === 'operatives') openNewOperative();
		else dispatchOpen = true;
	}
	function openNewOperative() {
		editingOperative = null;
		operativeEditorOpen = true;
	}
	function openEditOperative(operative: AgentOperativeRow) {
		editingOperative = operative;
		operativeEditorOpen = true;
	}
	function handleRunDispatched(run: AgentRunRow) {
		mergeWorkRuns([run]);
		agentRunsStore.update((current) => {
			const next = new Map(current);
			next.set(run.id, run);
			return next;
		});
		selectedRunId = run.id;
		dispatchOpen = false;
		void loadWorkRuns();
	}
	function handleOperativeSaved(operative: AgentOperativeRow) {
		mergeAgentOperatives([operative]);
		operativeEditorOpen = false;
		editingOperative = null;
	}
	async function runOperative(operative: AgentOperativeRow) {
		if (runningOperativeId) return;
		runningOperativeId = operative.id;
		try {
			const response = await fetch(`/api/agent-operatives/${operative.id}/run`, {
				method: 'POST',
				headers: { accept: 'application/json' }
			});
			const body = await response.json().catch(() => null);
			if (!response.ok) {
				toastService.error(
					body?.message || body?.error || 'Could not start this automation'
				);
				return;
			}
			const run = body?.data?.run as AgentRunRow | undefined;
			if (run) {
				handleRunDispatched(run);
				onTabChange?.('runs');
				toastService.success('Work is ready to start');
			}
			void loadAgentOperatives();
		} catch (error) {
			console.warn('[AgentWorkView] Failed to run operative', error);
			toastService.error('Could not start this automation');
		} finally {
			runningOperativeId = null;
		}
	}
	async function deleteOperative(operative: AgentOperativeRow) {
		if (deletingOperativeId) return;
		if (!window.confirm(`Delete the automation “${operative.label}”?`)) return;
		deletingOperativeId = operative.id;
		try {
			const response = await fetch(`/api/agent-operatives/${operative.id}`, {
				method: 'DELETE',
				headers: { accept: 'application/json' }
			});
			const body = await response.json().catch(() => null);
			if (!response.ok) {
				toastService.error(
					body?.message || body?.error || 'Could not delete this automation'
				);
				return;
			}
			removeAgentOperative(operative.id);
			toastService.success('Automation deleted');
		} catch (error) {
			console.warn('[AgentWorkView] Failed to delete operative', error);
			toastService.error('Could not delete this automation');
		} finally {
			deletingOperativeId = null;
		}
	}
</script>

<div class="flex h-full min-h-0 flex-col">
	<div class="mx-auto w-full max-w-3xl flex-1 overflow-y-auto px-3 py-3">
		{#if activeTab === 'runs' && runs.length === 0}
			<div class="px-2 py-10 text-center text-sm text-muted-foreground">
				{$workRunsLoading
					? 'Loading…'
					: 'Nothing yet. Work the AI does for you will show up here.'}
			</div>
		{:else if activeTab === 'runs'}
			{#snippet runRow(run: AgentRunRow)}
				{@const display = buildAgentRunCardPreview(run)}
				{@const title = agentRunDisplayTitle(
					display.activityLabel,
					display.targetLabel,
					run.label
				)}
				{@const projectName =
					display.projectName ??
					(run.context_type === 'global' ? 'Workspace' : 'Project')}
				<button
					type="button"
					class="min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2.5 text-left transition-shadow hover:shadow-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
					aria-label={`Open ${projectName}: ${title}. ${agentRunStatusLabel(run.status)}`}
					onclick={() => (selectedRunId = run.id)}
				>
					<div class="flex items-center gap-2">
						<span
							class="h-2 w-2 flex-shrink-0 rounded-full {dotClass(run.status)}"
							aria-hidden="true"
						></span>
						<span class="flex-1 min-w-0 truncate text-sm font-medium text-foreground"
							>{projectName}</span
						>
						<span
							class="flex-shrink-0 rounded-full px-1.5 py-0.5 text-2xs font-medium {needsYou(
								run.status
							)
								? 'bg-warning/15 text-warning'
								: 'bg-muted text-muted-foreground'}"
							>{agentRunStatusLabel(run.status)}</span
						>
					</div>
					<div class="mt-1 truncate text-xs font-medium text-foreground">
						{title}
					</div>
					<div class="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
						{display.preview}
					</div>
					<div class="mt-1 flex items-center gap-2 text-2xs text-muted-foreground">
						<span>{agentRunTriggerLabel(run.trigger)}</span>
						<span>·</span>
						<span>{relTime(run)}</span>
						{#if entityCount(run) > 0}
							<span>·</span>
							<span>{entityCount(run)} change{entityCount(run) === 1 ? '' : 's'}</span
							>
						{/if}
					</div>
				</button>
			{/snippet}

			{#if activeRuns.length}
				<div class="mb-1 px-1 micro-label font-semibold text-muted-foreground">Active</div>
				<div class="mb-4 space-y-1.5">
					{#each activeRuns as run (run.id)}
						{@render runRow(run)}
					{/each}
				</div>
			{/if}

			{#if historyRuns.length}
				<div class="mb-1 px-1 micro-label font-semibold text-muted-foreground">History</div>
				<div class="space-y-1.5">
					{#each historyRuns as run (run.id)}
						{@render runRow(run)}
					{/each}
				</div>
			{/if}
		{:else if operatives.length === 0}
			<div class="px-2 py-10 text-center text-sm text-muted-foreground">
				{$agentOperativesLoading
					? 'Loading…'
					: 'No automations yet. Set up work the AI repeats on a schedule.'}
			</div>
		{:else}
			<div class="space-y-1.5">
				{#each operatives as operative (operative.id)}
					<div
						class="rounded-lg border border-border bg-background px-3 py-2 transition-shadow hover:shadow-ink motion-reduce:transition-none"
					>
						<div class="flex items-start gap-2">
							<button
								type="button"
								class="min-w-0 flex-1 rounded-md text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
								onclick={() => openEditOperative(operative)}
							>
								<div class="flex min-w-0 items-center gap-2">
									<span
										class="h-2 w-2 flex-shrink-0 rounded-full {operative.schedule_enabled
											? 'bg-info'
											: 'bg-muted-foreground'}"
									></span>
									<span
										class="min-w-0 flex-1 truncate text-sm font-medium text-foreground"
									>
										{operative.label}
									</span>
								</div>
								<div class="mt-0.5 truncate text-xs text-muted-foreground">
									{operative.goal}
								</div>
								<div
									class="mt-1 flex min-w-0 items-center gap-2 text-2xs text-muted-foreground"
								>
									<span
										>{agentRunAccessLabel(
											operative.scope_mode,
											operative.review_required
										)}</span
									>
									<span>·</span>
									<span class="truncate"
										>{formatOperativeSchedule(operative)}</span
									>
								</div>
								{#if operative.schedule_error}
									<div class="mt-1 truncate text-2xs text-destructive">
										Schedule needs attention
									</div>
								{/if}
							</button>
							<div class="flex flex-shrink-0 items-center gap-0.5">
								<button
									type="button"
									class="inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
									title="Start"
									aria-label={`Start ${operative.label}`}
									disabled={Boolean(runningOperativeId || deletingOperativeId)}
									onclick={() => runOperative(operative)}
								>
									{#if runningOperativeId === operative.id}
										<LoaderCircle
											class="h-4 w-4 animate-spin motion-reduce:animate-none"
										/>
									{:else}
										<Play class="h-4 w-4" />
									{/if}
								</button>
								<button
									type="button"
									class="inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
									title="Edit"
									aria-label={`Edit ${operative.label}`}
									onclick={() => openEditOperative(operative)}
								>
									<Pencil class="h-4 w-4" />
								</button>
								<button
									type="button"
									class="inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
									title="Delete"
									aria-label={`Delete ${operative.label}`}
									disabled={Boolean(runningOperativeId || deletingOperativeId)}
									onclick={() => deleteOperative(operative)}
								>
									{#if deletingOperativeId === operative.id}
										<LoaderCircle
											class="h-4 w-4 animate-spin motion-reduce:animate-none"
										/>
									{:else}
										<Trash2 class="h-4 w-4" />
									{/if}
								</button>
							</div>
						</div>
					</div>
				{/each}
			</div>
		{/if}
	</div>
</div>

<!-- Detail (reuses the rich run modal, rendered above the panel) -->
{#if active && selectedNotification}
	{#key selectedNotification.data.runId}
		<AgentRunModalContent
			notification={selectedNotification}
			onMinimize={closeRunDetail.bind(null, selectedNotification.data.runId)}
			onClose={closeRunDetail.bind(null, selectedNotification.data.runId)}
			onCancel={closeRunDetail.bind(null, selectedNotification.data.runId)}
		/>
	{/key}
{/if}

<AgentRunDispatchModal
	isOpen={active && dispatchOpen}
	onClose={() => (dispatchOpen = false)}
	onDispatched={handleRunDispatched}
/>

<AgentOperativeEditorModal
	isOpen={active && operativeEditorOpen}
	operative={editingOperative}
	onClose={() => {
		operativeEditorOpen = false;
		editingOperative = null;
	}}
	onSaved={handleOperativeSaved}
/>
