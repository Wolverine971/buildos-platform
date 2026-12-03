<!-- apps/web/src/lib/components/ontology/EntityActivityLog.svelte -->
<!--
	Entity Activity Log Component

	A compact activity log display for entity modals (tasks, goals, plans, etc.).
	Shows recent changes to the specific entity in a terminal-style format.
	Designed to fit in modal sidebars.

	Props:
	- entityType: The type of entity ('task', 'goal', 'plan', etc.)
	- entityId: The ID of the entity
	- autoLoad: Whether to load immediately on mount (default: true)

	Usage:
	<EntityActivityLog entityType="task" entityId={taskId} />
-->
<script lang="ts">
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { untrack } from 'svelte';
	import {
		Plus,
		Pencil,
		Trash2,
		Archive,
		RotateCcw,
		LoaderCircle,
		History,
		Clock,
		ChevronDown
	} from 'lucide-svelte';
	import Card from '$lib/components/ui/Card.svelte';
	import CardHeader from '$lib/components/ui/CardHeader.svelte';
	import CardBody from '$lib/components/ui/CardBody.svelte';
	import { logOntologyClientError } from '$lib/utils/ontology-client-logger';
	import { buildActivityLogSummary } from '$lib/utils/activity-log-summary';
	import { projectLogChange, type ProjectLogEntityType } from '@buildos/shared-types';

	// ============================================================
	// TYPES
	// ============================================================
	interface LogEntry {
		id: string;
		entity_type: string;
		entity_id: string;
		action: string;
		before_data: any;
		after_data: any;
		changed_by: string | null;
		changed_by_name: string | null;
		created_at: string;
		change_source: string | null;
		actor_display_name?: string | null;
		external_agent_caller_name?: string | null;
		external_agent_provider?: string | null;
		actor_type?: 'user' | 'external_agent';
		source_label?: string | null;
	}

	interface LogsResponse {
		logs: LogEntry[];
		total: number;
		hasMore: boolean;
	}

	// ============================================================
	// PROPS
	// ============================================================
	interface Props {
		entityType: ProjectLogEntityType;
		entityId: string;
		autoLoad?: boolean;
		embedded?: boolean;
	}

	let { entityType, entityId, autoLoad = true, embedded = false }: Props = $props();

	// ============================================================
	// STATE
	// ============================================================
	let isLoading = $state(false);
	let isLoadingMore = $state(false);
	let logs = $state<LogEntry[]>([]);
	let total = $state(0);
	let hasMore = $state(false);
	let hasLoaded = $state(false);
	let error = $state<string | null>(null);
	let expandedLogId = $state<string | null>(null);
	// Latest-wins: a response for a previous entity must not land on this one.
	let loadRequestId = 0;

	const INITIAL_LIMIT = 5; // Smaller limit for sidebar

	// ============================================================
	// EFFECTS
	// ============================================================
	// One effect owns the entity lifecycle: reset, then load. A separate
	// "load if not loaded" effect fetched the same logs a second time on mount.
	$effect(() => {
		if (!entityType || !entityId) return;
		const shouldLoad = autoLoad;
		untrack(() => {
			hasLoaded = false;
			logs = [];
			total = 0;
			hasMore = false;
			error = null;
			expandedLogId = null;
			if (shouldLoad) {
				void loadLogs();
			}
		});
	});

	// ============================================================
	// FUNCTIONS
	// ============================================================
	async function loadLogs(offset = 0, append = false) {
		if (!entityType || !entityId) return;
		const requestId = ++loadRequestId;

		if (!append) {
			isLoading = true;
		} else {
			isLoadingMore = true;
		}
		error = null;

		try {
			const response = await fetch(
				`/api/onto/entities/${entityType}/${entityId}/logs?limit=${INITIAL_LIMIT}&offset=${offset}`
			);
			const payload = await response.json();
			if (requestId !== loadRequestId) return;

			if (!response.ok) {
				throw new Error(payload?.error || 'Failed to fetch logs');
			}

			const data = payload.data as LogsResponse;

			if (append) {
				logs = [...logs, ...data.logs];
			} else {
				logs = data.logs;
			}
			total = data.total;
			hasMore = data.hasMore;
			hasLoaded = true;
		} catch (err) {
			if (requestId !== loadRequestId) return;
			console.error('[EntityActivityLog] Failed to load:', err);
			void logOntologyClientError(err, {
				endpoint: `/api/onto/entities/${entityType}/${entityId}/logs`,
				method: 'GET',
				entityType,
				entityId,
				operation: 'entity_activity_log_load',
				metadata: { offset, limit: INITIAL_LIMIT }
			});
			error = err instanceof Error ? err.message : 'Failed to load activity';
		} finally {
			if (requestId === loadRequestId) {
				isLoading = false;
				isLoadingMore = false;
			}
		}
	}

	function handleLoadMore() {
		if (!isLoadingMore && hasMore) {
			loadLogs(logs.length, true);
		}
	}

	function toggleLogDetails(logId: string) {
		expandedLogId = expandedLogId === logId ? null : logId;
	}

	export function refresh() {
		hasLoaded = false;
		loadLogs();
	}

	function getActionIcon(action: string) {
		switch (action) {
			case 'created':
				return Plus;
			case 'updated':
				return Pencil;
			case 'deleted':
				return Trash2;
			case 'archived':
				return Archive;
			case 'restored':
				return RotateCcw;
			default:
				return Pencil;
		}
	}

	function getActionColor(action: string): string {
		switch (action) {
			case 'created':
				return 'text-success';
			case 'updated':
				return 'text-info';
			case 'deleted':
				return 'text-destructive';
			case 'archived':
			case 'restored':
				return 'text-muted-foreground';
			default:
				return 'text-muted-foreground';
		}
	}

	function formatExactLocalTimestamp(dateString: string): string | null {
		const date = new Date(dateString);
		if (Number.isNaN(date.getTime())) {
			return null;
		}

		return new Intl.DateTimeFormat(undefined, {
			month: 'short',
			day: 'numeric',
			year: 'numeric',
			hour: 'numeric',
			minute: '2-digit',
			second: '2-digit',
			timeZoneName: 'short'
		}).format(date);
	}

	function getSourceBadge(log: LogEntry): string {
		// An outside agent is named in the actor ("Your Codex"), so it needs no badge.
		if (log.actor_type === 'external_agent') return '';
		if (log.source_label) return log.source_label;
		switch (log.change_source) {
			case 'chat':
				return 'BuildOS chat';
			case 'form':
				return 'form';
			case 'brain_dump':
				return 'captured context';
			case 'api':
				return 'API';
			default:
				return '';
		}
	}

	function actorLabel(log: LogEntry): string | null {
		return log.actor_display_name || log.changed_by_name || null;
	}
</script>

<Card
	variant={embedded ? 'ghost' : 'elevated'}
	texture={embedded ? 'none' : undefined}
	weight={embedded ? 'ghost' : undefined}
>
	{#if !embedded}
		<CardHeader variant="default">
			<h3 class="text-xs font-medium text-muted-foreground flex items-center gap-2">
				<History class="w-3.5 h-3.5" />
				Activity
				{#if hasLoaded && total > 0}
					<span class="font-mono font-normal tabular-nums text-muted-foreground/70">
						({total})
					</span>
				{/if}
			</h3>
		</CardHeader>
	{/if}
	<CardBody padding="none">
		{#if isLoading}
			<div class="flex items-center justify-center py-6">
				<LoaderCircle class="w-4 h-4 text-muted-foreground animate-spin" />
			</div>
		{:else if error}
			<div class="px-3 py-2 text-xs text-destructive">
				{error}
			</div>
		{:else if logs.length === 0}
			<div class="px-3 py-4 text-center">
				<Clock class="w-5 h-5 text-muted-foreground/50 mx-auto mb-1.5" />
				<p class="text-xs text-muted-foreground">No activity yet</p>
			</div>
		{:else}
			<!-- Compact log entries -->
			<div class="divide-y divide-border/50">
				<!-- eslint-disable-next-line svelte/require-each-key -- Offset pages can overlap when a new activity arrives between requests. -->
				{#each logs as log}
					{@const ActionIcon = getActionIcon(projectLogChange(log))}
					{@const sourceBadge = getSourceBadge(log)}
					{@const summary = buildActivityLogSummary(log)}
					{@const actor = actorLabel(log)}
					<div {@attach staggerIn()}>
						<button
							type="button"
							class="w-full px-3 py-2 hover:bg-muted/30 transition-colors text-left pressable"
							onclick={() => toggleLogDetails(log.id)}
							aria-expanded={expandedLogId === log.id}
						>
							<div class="flex items-start gap-2">
								<!-- Action icon -->
								<span
									class="shrink-0 mt-0.5 {getActionColor(projectLogChange(log))}"
								>
									<ActionIcon class="w-3 h-3" />
								</span>

								<!-- Content -->
								<div class="flex-1 min-w-0">
									<div class="min-w-0">
										<span
											class="block text-xs font-medium text-foreground truncate"
										>
											{summary.title}
										</span>
									</div>
									<div class="flex items-center gap-1.5 mt-0.5">
										{#if actor}
											<span class="text-2xs text-muted-foreground truncate">
												{actor}
											</span>
										{/if}
										{#if sourceBadge}
											<span
												class="text-2xs px-1 py-0.5 rounded bg-muted/50 text-muted-foreground/70"
											>
												{sourceBadge}
											</span>
										{/if}
									</div>
								</div>
								<ChevronDown
									class="w-3 h-3 text-muted-foreground/60 shrink-0 mt-0.5 transition-transform {expandedLogId ===
									log.id
										? 'rotate-180'
										: ''}"
								/>
							</div>
						</button>
						{#if expandedLogId === log.id}
							{@const exactTimestamp = formatExactLocalTimestamp(log.created_at)}
							<div class="px-8 pb-2 pr-3 text-2xs text-muted-foreground">
								{#if exactTimestamp}
									<div
										class="mb-2 flex max-w-full flex-wrap items-center gap-1.5 rounded-md border border-border/60 bg-muted/30 px-2 py-1 shadow-sm"
									>
										<Clock class="h-3 w-3 shrink-0 text-muted-foreground/70" />
										<span class="shrink-0 font-medium text-muted-foreground/80">
											Local time
										</span>
										<span class="tabular-nums text-foreground/80">
											{exactTimestamp}
										</span>
									</div>
								{/if}
								<p class="leading-relaxed">{summary.description}</p>
								{#if summary.changes.length > 0}
									<div class="mt-2 space-y-1">
										{#each summary.changes.slice(0, 4) as change (change.path)}
											<div
												class="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2"
											>
												<span class="text-muted-foreground/70"
													>{change.label}</span
												>
												<span class="min-w-0 truncate">
													{change.beforeValue} to {change.afterValue}
												</span>
											</div>
										{/each}
									</div>
								{/if}
							</div>
						{/if}
					</div>
				{/each}
			</div>

			<!-- Load More -->
			{#if hasMore}
				<div class="px-3 py-2 border-t border-border/50">
					<button
						onclick={handleLoadMore}
						disabled={isLoadingMore}
						class="w-full text-2xs text-muted-foreground hover:text-foreground py-2 transition-colors disabled:opacity-50 flex items-center justify-center gap-2 rounded-lg hover:bg-muted/50"
					>
						{#if isLoadingMore}
							<LoaderCircle class="w-3 h-3 animate-spin" />
							Loading...
						{:else}
							Show more ({total - logs.length})
						{/if}
					</button>
				</div>
			{/if}
		{/if}
	</CardBody>
</Card>
