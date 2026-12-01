<!-- apps/web/src/lib/components/agent/ThinkingBlock.svelte -->
<!-- INKPRINT Design System: Thinking block with terminal-like activity log -->
<script lang="ts">
	import { chatRecordLink } from './chat-record-link';
	import { readAgentChatWorkflowProgress } from './agent-chat-workflow';
	import WorkflowProgressCard from './WorkflowProgressCard.svelte';
	import {
		ChevronDown,
		ChevronRight,
		Loader,
		Check,
		X,
		CircleDot,
		RefreshCw,
		Globe,
		Sparkles,
		Ban,
		CornerUpLeft,
		ArrowUpRight,
		TriangleAlert
	} from '$lib/icons/lucide';
	import type { ActivityEntry, ThinkingBlockMessage } from './agent-chat.types';
	import type { ToolActivityLine } from './agent-chat-tool-presenter';
	import { WORKER_STOPPING_STATUS } from './agent-chat-worker-status';
	import AgentClientActionCard from './AgentClientActionCard.svelte';
	import RecordChip from '$lib/components/ui/RecordChip.svelte';
	import RecordList, { type RecordListRow } from './RecordList.svelte';
	import { readToolProgressSteps, type ToolProgressStep } from './agent-chat-tool-progress';
	import {
		collectGmailConnectionClientActions,
		type AgentClientActionCompletion
	} from './agent-chat-client-actions';
	import {
		deriveTurnCards,
		describeLedger,
		type LedgerGroupView,
		type StepSettlement,
		type TurnCard,
		type TurnCardProject
	} from './agent-chat-turn-cards';
	import {
		buildStepDetails,
		buildTurnReceipt,
		type StepAction,
		type StepDetails
	} from './agent-chat-step-details';

	const recordLink = chatRecordLink();

	interface Props {
		block: ThinkingBlockMessage;
		onToggleCollapse: (blockId: string) => void;
		onClientActionComplete?: (completion: AgentClientActionCompletion) => void | Promise<void>;
		/**
		 * Turn cards (tasker 153): group the steps into one card per project. Null keeps the
		 * single step log. `sessionProject` is the chat's own project (null in global chat).
		 */
		turnCards?: { sessionProject: TurnCardProject | null } | null;
		/**
		 * What became of a change after its step ran, by step activity id: the person undid it,
		 * approved a held change, or turned it down (agent-chat-step-outcomes.ts).
		 */
		settled?: Readonly<Record<string, StepSettlement>>;
	}

	let {
		block,
		onToggleCollapse,
		onClientActionComplete,
		turnCards = null,
		settled = undefined
	}: Props = $props();

	// 'undone' and 'declined' are changes that are not in effect: quiet rows, never a badge.
	type StepTone = 'pending' | 'done' | 'failed' | 'awaiting' | 'stopped' | 'undone' | 'declined';

	interface StepRow {
		activity: ActivityEntry;
		tone: StepTone;
		verb: string;
		target?: string;
		quoted: boolean;
		outcome?: string;
		error?: string;
		/** What it read or changed, as links (tasker 155). */
		details: StepDetails;
		/** Undone, approved or declined after the step ran; replaces the row's claim. */
		settlement: StepSettlement | null;
	}

	const ACTION_LABELS: Record<StepAction, string> = {
		created: 'New',
		updated: 'Updated',
		archived: 'Archived',
		deleted: 'Deleted',
		moved: 'Moved',
		linked: 'Linked'
	};

	// Screen-reader prefix for each row's status icon. Awaiting rows already
	// start with "Needs your choice", so they get none.
	const STEP_TONE_LABELS: Record<StepTone, string> = {
		pending: 'In progress',
		done: 'Done',
		failed: 'Failed',
		awaiting: '',
		stopped: 'Stopped',
		undone: 'Undone',
		declined: 'Not saved'
	};

	// Notes `finalizeThinkingBlock` writes when it has nothing more specific.
	// The headline already says them, so they are never repeated as a detail.
	const GENERIC_FINAL_NOTES = new Set(['Complete', 'Error', 'Interrupted', 'Cancelled']);

	const workflow = $derived.by(() => {
		for (let i = block.activities.length - 1; i >= 0; i--) {
			const value = readAgentChatWorkflowProgress(block.activities[i]?.metadata?.workflow);
			if (value) return value;
		}
		return null;
	});

	// Expanded state: false = compact (half height), true = full height
	let isExpanded = $state(false);

	function toggleExpand() {
		isExpanded = !isExpanded;
	}

	// Status copy arrives from several sources ("Working...", "Thinking…").
	// Print one ellipsis style, and drop it once a step is no longer running.
	function withEllipsis(text: string): string {
		return text.replace(/\s*(?:\.\.\.|…)\s*$/, '…');
	}

	function withoutEllipsis(text: string): string {
		return text.replace(/\s*(?:\.\.\.|…)\s*$/, '');
	}

	// Driven by the explicit loop signals only — never by sniffing copy in
	// `block.content`.
	const isRunning = $derived(block.status === 'active' && block.agentState !== 'waiting_on_user');

	// Stop pressed and the turn has not ended yet: say so wherever the status shows.
	const isStopping = $derived(block.status === 'active' && block.stopRequested === true);

	// A live turn folds itself the moment the reply starts (and at the end, if it had not
	// already): a slow settle of half a second, so the reply glides up under the header
	// instead of jumping. If the model goes back to work, the log opens again. The chat
	// window decides when (`block.isCollapsed`); this only picks the pace. A click on the
	// header folds at tap speed, and so does every fold after it.
	// Plain closure flag: it only records that this view saw the turn running.
	let sawRunning = false;
	let headerClicked = $state(false);
	const settleFold = $derived.by(() => {
		if (isRunning) sawRunning = true;
		return sawRunning && !headerClicked;
	});
	// Once the reply has folded the log, opening it again for more work pushes the words
	// the person is reading back down the page, so that open runs at the same slow pace.
	// The first open of a turn has nothing below it and stays quick.
	let sawReplyFold = false;
	const settleReopen = $derived.by(() => {
		if (isRunning && block.foldSetBy === 'reply') sawReplyFold = true;
		return sawReplyFold && !headerClicked;
	});

	const displayedActivities = $derived(
		block.activities.filter(
			(activity) =>
				activity.activityType === 'tool_call' ||
				activity.metadata?.skillActivity ||
				activity.metadata?.activityVisibility === 'activity_log'
		)
	);

	function readLine(activity: ActivityEntry): Partial<ToolActivityLine> | null {
		const line = activity.metadata?.line;
		return line && typeof line === 'object' && typeof line.verb === 'string' ? line : null;
	}

	function stepTone(
		activity: ActivityEntry,
		line: Partial<ToolActivityLine> | null,
		isLatest: boolean,
		settlement: StepSettlement | null
	): StepTone {
		if (activity.status === 'failed') return 'failed';
		// The person's later click outranks what the step said when it ran.
		if (settlement?.state === 'undone') return 'undone';
		if (settlement?.state === 'declined') return 'declined';
		if (settlement?.state === 'approved') return 'done';
		if (line?.tone === 'awaiting') return 'awaiting';
		if (activity.status === 'completed') return 'done';
		if (activity.status === 'pending') return block.status === 'active' ? 'pending' : 'stopped';
		// Status rows (a review step) carry no status of their own: the newest one
		// is what is running now; anything after it means it finished.
		return isLatest && isRunning ? 'pending' : 'done';
	}

	// A running turn replaces its block on every step event. Rows are remembered per activity
	// object (activities are replaced, never edited in place), so only the step that changed
	// gets a new row: the rest keep theirs and their markup is left alone.
	const rowMemory = new WeakMap<ActivityEntry, StepRow>();
	const detailsMemory = new WeakMap<
		ActivityEntry,
		{ projectId: string | null; details: StepDetails }
	>();

	function stepDetailsFor(activity: ActivityEntry, projectId: string | null): StepDetails {
		const known = detailsMemory.get(activity);
		if (known && known.projectId === projectId) return known.details;
		const details = buildStepDetails(activity, { projectId });
		detailsMemory.set(activity, { projectId, details });
		return details;
	}

	function sameRow(before: StepRow, after: StepRow): boolean {
		return (
			before.tone === after.tone &&
			before.verb === after.verb &&
			before.target === after.target &&
			before.quoted === after.quoted &&
			before.outcome === after.outcome &&
			before.error === after.error &&
			before.details === after.details &&
			before.settlement?.state === after.settlement?.state &&
			before.settlement?.label === after.settlement?.label
		);
	}

	const steps = $derived.by((): StepRow[] => {
		const lastIndex = displayedActivities.length - 1;
		const projectId = turnCards?.sessionProject?.id ?? null;
		return displayedActivities.map((activity, index) => {
			const line = readLine(activity);
			const settlement = settled?.[activity.id] ?? null;
			const tone = stepTone(activity, line, index === lastIndex, settlement);
			const fallback = activity.content ?? '';
			const verb =
				line?.verb ??
				(tone === 'pending' ? withEllipsis(fallback) : withoutEllipsis(fallback));
			const outcome =
				tone === 'done' && typeof activity.metadata?.outcome === 'string'
					? activity.metadata.outcome
					: tone === 'stopped' && activity.activityType === 'tool_call'
						? // The turn was stopped before this step reported back. A write may or
							// may not have been saved, so the row claims neither.
							'no result before the stop'
						: undefined;
			const row: StepRow = {
				activity,
				tone,
				verb,
				...(line?.target ? { target: line.target } : {}),
				quoted: line?.quoted === true,
				...(outcome ? { outcome } : {}),
				...(tone === 'failed' && line?.error ? { error: line.error } : {}),
				details: stepDetailsFor(activity, projectId),
				settlement
			};
			const before = rowMemory.get(activity);
			if (before && sameRow(before, row)) return before;
			rowMemory.set(activity, row);
			return row;
		});
	});
	// "2 updated · 1 created · 6 opened" once the turn has changed something. Only changes
	// that are in effect count: held, declined and undone ones are left out. "Opened" counts
	// records a step actually read, never the rows of a list.
	const receipt = $derived.by(() => {
		const counts = buildTurnReceipt(
			steps.filter((step) => step.tone === 'done').map((step) => step.details)
		);
		const archived = counts.archived - counts.deleted;
		const parts = [
			counts.updated ? `${counts.updated} updated` : '',
			counts.created ? `${counts.created} created` : '',
			archived ? `${archived} archived` : '',
			counts.deleted ? `${counts.deleted} deleted` : ''
		].filter(Boolean);
		if (!parts.length) return null;
		if (counts.read) parts.push(`${counts.read} opened`);
		return parts.join(' · ');
	});
	const stepCount = $derived(steps.length);
	const hasSteps = $derived(stepCount > 0);

	// Turn cards: the same rows, one card per project, plus the ledger of what the model was
	// handed, what it opened and what it changed.
	const cards = $derived(
		turnCards
			? deriveTurnCards({
					activities: block.activities,
					sessionProject: turnCards.sessionProject,
					...(settled ? { settled } : {})
				})
			: null
	);
	const showCards = $derived(
		cards !== null &&
			(cards.cards.length > 0 || cards.picked !== null || cards.contextLines.length > 0)
	);
	const stepById = $derived(new Map(steps.map((step) => [step.activity.id, step])));
	// A card with only its context list still has something to open.
	const hasBody = $derived(hasSteps || showCards);
	// The log's rows are built the first time it is open or its turn is running in this view,
	// and stay built after that (so it can fold and reopen smoothly). An earlier chat arrives
	// with every log folded; building none of them is what keeps a long history quick to open.
	// Plain closure flag: it only records that this view has shown the log.
	let bodyBuilt = false;
	const buildBody = $derived.by(() => {
		if (isRunning || (hasBody && !block.isCollapsed)) bodyBuilt = true;
		return bodyBuilt;
	});

	// Records are listed one per row (RecordList): the first two show, the rest open on request.
	function ledgerRows(group: LedgerGroupView): RecordListRow[] {
		return group.records.map((record) => {
			const sections =
				group.group === 'opened' && record.sections.length
					? `› ${record.sections.slice(0, 3).join(', ')}`
					: '';
			const aside = [record.carried ? '↻ carried from last turn' : '', sections]
				.filter(Boolean)
				.join(' ');
			return {
				key: record.key,
				kind: record.kind,
				title: record.title,
				href: record.href,
				note: record.note,
				...(aside ? { aside } : {})
			};
		});
	}

	function entityRows(entities: StepDetails['entities']): RecordListRow[] {
		return entities.map((entity) => ({
			key: `${entity.kind}:${entity.id}`,
			kind: entity.kind,
			title: entity.title,
			href: entity.href
		}));
	}
	const projectCount = $derived(
		showCards ? cards!.cards.filter((card) => card.projectId !== null).length : 0
	);
	const stepSummary = $derived(
		(projectCount > 1 ? `${projectCount} projects · ` : '') +
			`${stepCount} ${stepCount === 1 ? 'step' : 'steps'}`
	);

	// Long cards show 6 rows: the newest while the turn runs, the first once it ends.
	const CARD_ROWS = 6;
	let openCards = $state<Record<string, boolean>>({});
	function cardRows(card: TurnCard): { rows: StepRow[]; hidden: number } {
		const rows = card.stepIds
			.map((id) => stepById.get(id))
			.filter((step): step is StepRow => step !== undefined);
		if (openCards[card.key] || rows.length <= CARD_ROWS) return { rows, hidden: 0 };
		const hidden = rows.length - CARD_ROWS;
		return { rows: isRunning ? rows.slice(-CARD_ROWS) : rows.slice(0, CARD_ROWS), hidden };
	}
	const clientActions = $derived(collectGmailConnectionClientActions(block.activities));

	// ---------------------------------------------------------------------
	// Time: a ticking counter while the turn runs, the total once it ends.
	// ---------------------------------------------------------------------
	function toMs(value: unknown): number | null {
		if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
		if (typeof value === 'string' || typeof value === 'number') {
			const ms = new Date(value).getTime();
			return Number.isFinite(ms) ? ms : null;
		}
		return null;
	}

	function formatSeconds(ms: number): string {
		const total = Math.max(0, Math.round(ms / 1000));
		if (total < 60) return `${total}s`;
		return `${Math.floor(total / 60)}m ${total % 60}s`;
	}

	let now = $state(Date.now());
	$effect(() => {
		if (!isRunning) return;
		now = Date.now();
		const timer = setInterval(() => {
			now = Date.now();
		}, 1000);
		return () => clearInterval(timer);
	});

	const startedAtMs = $derived(toMs(block.timestamp));
	// Hidden for the first two seconds so quick replies never flash a "0s".
	const elapsedLabel = $derived(
		isRunning && startedAtMs !== null && now - startedAtMs >= 2000
			? formatSeconds(now - startedAtMs)
			: null
	);
	const durationLabel = $derived.by(() => {
		const endedAtMs = toMs(block.completedAt);
		if (startedAtMs === null || endedAtMs === null || endedAtMs < startedAtMs) return null;
		return formatSeconds(endedAtMs - startedAtMs);
	});

	// ---------------------------------------------------------------------
	// Header copy. While running, the header IS the live status ("Thinking…",
	// "Listing goals…", "Wrapping up…") — one line, no second "thinking".
	// ---------------------------------------------------------------------
	const liveDetail = $derived.by(() => {
		if (isStopping) return WORKER_STOPPING_STATUS;
		for (let i = steps.length - 1; i >= 0; i--) {
			const step = steps[i]!;
			if (step.tone === 'pending') return `${withoutEllipsis(step.verb)}…`;
		}
		const content = (block.content ?? '').trim();
		// A status row ("Checking the requested change…") writes the same text
		// into `block.content`; once a later step finished it, the header must not
		// keep saying it while the model works on the next move.
		const finishedRow = steps.some(
			(step) =>
				step.tone === 'done' &&
				step.activity.activityType !== 'tool_call' &&
				step.activity.content === content
		);
		if (finishedRow) return 'Working…';
		return withEllipsis(content) || 'Thinking…';
	});

	const headline = $derived.by(() => {
		if (block.status === 'error') return 'Hit an issue';
		if (block.status === 'interrupted' || block.status === 'cancelled') return 'Stopped';
		if (block.agentState === 'waiting_on_user') return 'Waiting on your direction';
		if (hasSteps) return durationLabel ? `Worked for ${durationLabel}` : 'Work log';
		return durationLabel ? `Thought for ${durationLabel}` : 'Done';
	});

	const headlineDetail = $derived.by(() => {
		if (block.status === 'completed' && block.agentState !== 'waiting_on_user') return null;
		const content = withoutEllipsis((block.content ?? '').trim());
		if (!content || GENERIC_FINAL_NOTES.has(content)) {
			return block.status === 'error' ? 'Try again when you are ready' : null;
		}
		if (content === headline) return null;
		return content;
	});

	// Live status crossfade: the outgoing line stays stacked under the incoming
	// one just long enough to fade out, so the swap reads as one soft change.
	// Plain closure state: it only records the value this derived already saw.
	let statusHistory: { current: string; previous: string | null } = {
		current: '',
		previous: null
	};
	const liveStatus = $derived.by(() => {
		const next = liveDetail;
		if (next !== statusHistory.current) {
			statusHistory = { current: next, previous: statusHistory.current || null };
		}
		return statusHistory;
	});

	// Sub-steps inside a running tool (web_navigate's live trail): one quiet
	// line per page opened, decision, retry, or backtrack.
	const TRAIL_STYLES: Record<string, { icon: typeof Check; color: string }> = {
		opened: { icon: Globe, color: 'text-muted-foreground' },
		decided: { icon: Sparkles, color: 'text-info' },
		escalating: { icon: RefreshCw, color: 'text-warning' },
		backtracking: { icon: CornerUpLeft, color: 'text-warning' },
		load_failed: { icon: Ban, color: 'text-destructive' },
		decision_failed: { icon: X, color: 'text-destructive' },
		// Guided search (find_in_knowledge, explore_knowledge): what it looked at, each
		// decision, each web search and site read, what it saved, and where it stopped.
		lookup: { icon: CircleDot, color: 'text-muted-foreground' },
		decide: { icon: Sparkles, color: 'text-info' },
		search: { icon: Globe, color: 'text-muted-foreground' },
		follow: { icon: Globe, color: 'text-muted-foreground' },
		// Any web tool: a page it read has text written to steer an AI (still read, marked).
		flag: { icon: TriangleAlert, color: 'text-warning' },
		read: { icon: Globe, color: 'text-muted-foreground' },
		extract: { icon: Sparkles, color: 'text-info' },
		save: { icon: Check, color: 'text-success' },
		stop: { icon: Ban, color: 'text-warning' }
	};

	function getTrailStyle(step: ToolProgressStep) {
		if (step.kind === 'finished') {
			return step.data?.outcome === 'found'
				? { icon: Check, color: 'text-success' }
				: { icon: CircleDot, color: 'text-muted-foreground' };
		}
		return TRAIL_STYLES[step.kind] ?? { icon: CircleDot, color: 'text-muted-foreground' };
	}

	// Auto-follow: keep the newest log entry in view while the turn is active —
	// the log is a short scroll box and step #5 onward otherwise appends below
	// the fold. Manual scrolling up pauses following (same rule as the message
	// list); scrolling back to the bottom resumes it.
	let logContainer = $state<HTMLElement | undefined>(undefined);
	let logUserScrolled = $state(false);

	function handleLogScroll() {
		if (!logContainer) return;
		const distanceFromBottom =
			logContainer.scrollHeight - (logContainer.scrollTop + logContainer.clientHeight);
		logUserScrolled = distanceFromBottom > 16;
	}

	$effect(() => {
		if (stepCount === 0) return;
		if (block.status !== 'active') return;
		if (logUserScrolled || !logContainer) return;
		logContainer.scrollTop = logContainer.scrollHeight;
	});

	/**
	 * The one record this step itself opened or changed, so the row's target can link to it.
	 * A list or a search that happens to return one record has none: its target is the
	 * project or the query, and must not open that record under another name.
	 */
	function ownRecord(step: StepRow): StepDetails['entities'][number] | null {
		const own = step.details.action ? step.details.entities : step.details.opened;
		return own.length === 1 ? own[0]! : null;
	}

	/** The row's badge: what the change is now, never what it was before the person's click. */
	function stepBadge(step: StepRow): { label: string; tone: string } | null {
		if (step.settlement && step.tone !== 'failed') {
			return {
				label: step.settlement.label,
				tone: step.settlement.state === 'approved' ? 'updated' : 'settled'
			};
		}
		if (step.details.action && step.tone === 'done')
			return {
				label: step.details.actionLabel ?? ACTION_LABELS[step.details.action],
				tone: step.details.action
			};
		return null;
	}

	// Svelte trims the spaces around a literal separator in its own span.
	const stepSeparator = ' · ';
</script>

{#snippet sep()}<span class="thinking-step-sep" aria-hidden="true">{stepSeparator}</span>{/snippet}

{#snippet stepDetails(step: StepRow)}
	{@const details = step.details}
	{@const linkTarget = ownRecord(step) && step.target ? null : details.entities}
	{#if step.tone === 'done' && (linkTarget?.length || details.others.length || details.changes.length || details.docChange || details.rowsChanged !== null || details.quote)}
		<div class="step-details">
			{#if details.quote}
				<p class="step-quote" data-action={details.action ?? 'read'}>“{details.quote}”</p>
			{/if}
			{#if linkTarget?.length}
				<RecordList
					rows={entityRows([...linkTarget, ...details.rest])}
					uncounted={details.more - details.rest.length}
				/>
			{/if}
			{#if details.others.length}
				<div class="step-entities">
					<!-- eslint-disable-next-line svelte/require-each-key -- page-less records (calendar events, table rows) can arrive without an id -->
					{#each details.others as other}
						<RecordChip kind={other.kind.replace(/_/g, ' ')} title={other.title} />
					{/each}
				</div>
			{/if}
			{#each details.changes as change (change.field)}
				<p class="step-change">
					<span class="step-change-label">{change.label}</span>
					{#if change.before !== null}<s class="step-change-before">{change.before}</s
						><span class="step-change-arrow" aria-hidden="true">→</span>{/if}<span
						class="step-change-after">{change.after ?? 'cleared'}</span
					>
				</p>
			{/each}
			{#if details.rowsChanged !== null}
				<p class="step-change">
					<span class="step-change-label">Rows</span>
					<span class="step-change-after"
						>{details.rowsChanged}
						{details.rowsChanged === 1 ? 'row' : 'rows'} changed</span
					>
				</p>
			{/if}
			{#if details.docChange}
				<p class="step-change">
					<span class="step-change-label">Body</span>
					<span class="step-doc-added">+{details.docChange.added}</span>
					<span class="step-doc-removed">−{details.docChange.removed}</span>
					<span class="text-muted-foreground"
						>{details.docChange.added + details.docChange.removed === 1
							? 'line'
							: 'lines'}</span
					>
				</p>
			{/if}
		</div>
	{/if}
{/snippet}

<!--
	The ledger: every record this card's turn touched, grouped by how far it got. The group
	title and the dot say the state without hovering; the tooltip says exactly what the model
	had. A record the model only had a summary of is never shown as read.
-->
{#snippet ledgerView(card: TurnCard)}
	{@const view = describeLedger(card.ledger!)}
	<div class="ledger" data-testid="turn-ledger">
		<p class="ledger-head">
			<Sparkles class="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
			<span>{view.label}</span>
		</p>
		<ul class="ledger-groups">
			{#each view.groups as group (group.group)}
				<li class="ledger-group" data-state={group.state} data-group={group.group}>
					<p class="ledger-group-title">
						<span class="ledger-dot" aria-hidden="true"></span>{group.title}
						<span class="ledger-group-count">{group.records.length}</span>
					</p>
					<div class="ledger-list">
						<RecordList rows={ledgerRows(group)} tone={group.state} />
					</div>
				</li>
			{/each}
		</ul>
	</div>
{/snippet}

{#snippet stepRow(step: StepRow)}
	{@const trail = readToolProgressSteps(step.activity.metadata?.progressSteps)}
	{@const badge = stepBadge(step)}
	{@const kind =
		step.details.entities[0]?.kind ?? step.details.others[0]?.kind.replace(/_/g, ' ')}
	{@const single = step.target ? ownRecord(step) : null}
	<div
		class="py-0.5"
		data-step-tone={step.tone}
		data-step-slot={step.activity.toolCallId ?? step.activity.id}
	>
		<div class="flex items-start gap-1.5 leading-snug">
			<span class="thinking-step-icon" aria-hidden="true">
				{#if step.tone === 'pending'}
					<Loader class="h-3 w-3 animate-spin text-muted-foreground" />
				{:else if step.tone === 'failed'}
					<X class="h-3 w-3 text-destructive" />
				{:else if step.tone === 'awaiting'}
					<CircleDot class="h-3 w-3 text-accent" />
				{:else if step.tone === 'stopped'}
					<CircleDot class="h-3 w-3 text-muted-foreground" />
				{:else if step.tone === 'undone'}
					<CornerUpLeft class="h-3 w-3 text-muted-foreground" />
				{:else if step.tone === 'declined'}
					<Ban class="h-3 w-3 text-muted-foreground" />
				{:else}
					<Check class="h-3 w-3 text-success" />
				{/if}
			</span>
			{#if STEP_TONE_LABELS[step.tone] && !badge}
				<span class="sr-only">{STEP_TONE_LABELS[step.tone]}:</span>
			{/if}

			<span class="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">
				{#if badge}<span class="step-action" data-action={badge.tone}>{badge.label}</span
					>{/if}<span
					class={step.tone === 'failed'
						? 'text-destructive'
						: step.tone === 'stopped' ||
							  step.tone === 'undone' ||
							  step.tone === 'declined'
							? 'text-muted-foreground'
							: 'text-foreground'}
					>{badge
						? kind
							? kind.charAt(0).toUpperCase() + kind.slice(1)
							: 'Change'
						: step.verb}</span
				>{#if step.target}{@render sep()}{#if single?.href}<svelte:element
							this={recordLink.tag}
							class="thinking-step-target step-target-link"
							{...recordLink.attrs(single.href)}
							title={recordLink.inline
								? single.title
								: `Open ${single.title} in a new tab`}
							>{step.target}<ArrowUpRight
								class="step-entity-icon"
								aria-hidden="true"
							/></svelte:element
						>{:else}<span class="thinking-step-target"
							>{step.quoted ? `“${step.target}”` : step.target}</span
						>{/if}{/if}
			</span>

			{#if step.outcome}
				<span class="thinking-step-outcome">{step.outcome}</span>
			{/if}
		</div>
		{@render stepDetails(step)}
		{#if step.error}
			<p class="thinking-step-error">{step.error}</p>
		{/if}
		{#if trail.length > 0}
			<ol class="tool-trail" aria-label="Steps for this action">
				{#each trail as trailStep, trailIndex (trailStep.index)}
					{@const trailStyle = getTrailStyle(trailStep)}
					{@const TrailIcon = trailStyle.icon}
					{@const live = step.tone === 'pending' && trailIndex === trail.length - 1}
					<li class="tool-trail-step" class:tool-trail-step-live={live}>
						<TrailIcon
							class="mt-px h-2.5 w-2.5 shrink-0 {trailStyle.color}"
							aria-hidden="true"
						/>
						<span class="min-w-0 flex-1 break-words [overflow-wrap:anywhere]"
							>{trailStep.message}</span
						>
						{#if live}
							<Loader
								class="h-2.5 w-2.5 shrink-0 animate-spin text-muted-foreground"
								aria-hidden="true"
							/>
						{/if}
					</li>
				{/each}
			</ol>
		{/if}
	</div>
{/snippet}

<!-- INKPRINT thinking block card with Thread texture -->
<div class="thinking-block-wrap">
	{#if workflow}
		<WorkflowProgressCard progress={workflow} status={block.status} />
	{:else}
		<div
			class="thinking-block overflow-hidden border border-border bg-card shadow-ink tx tx-thread tx-weak"
			class:thinking-block-compact={!hasBody}
			class:thinking-block-with-activity={hasBody}
			class:thinking-block-active={isRunning}
			class:thinking-block-complete={block.status === 'completed' && !hasBody}
			class:thinking-block-error={block.status === 'error'}
		>
			<!-- No live region on the container: role="status" is implicitly atomic,
		     so every appended activity re-announced the whole block. The activity
		     list below is a role="log", which announces only new entries. -->
			<button
				type="button"
				onclick={() => {
					if (!hasBody) return;
					headerClicked = true;
					onToggleCollapse(block.id);
				}}
				disabled={!hasBody}
				class="thinking-header"
				aria-expanded={hasBody ? !block.isCollapsed : undefined}
			>
				<div class="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
					{#if hasBody}
						{#if block.isCollapsed}
							<ChevronRight
								class="h-3 w-3 shrink-0 text-muted-foreground"
								aria-hidden="true"
							/>
						{:else}
							<ChevronDown
								class="h-3 w-3 shrink-0 text-muted-foreground"
								aria-hidden="true"
							/>
						{/if}
						{#if isRunning}
							<span class="thinking-hammer shrink-0" aria-hidden="true">⚒</span>
						{/if}
					{:else}
						<span class="thinking-compact-icon" aria-hidden="true">
							{#if isRunning}
								<span class="thinking-hammer">⚒</span>
							{:else if block.status === 'completed' && block.agentState !== 'waiting_on_user'}
								<Check class="h-3.5 w-3.5 text-success" />
							{:else if block.status === 'error'}
								<X class="h-3.5 w-3.5 text-destructive" />
							{:else if block.agentState === 'waiting_on_user'}
								<CircleDot class="h-3.5 w-3.5 text-accent" />
							{:else}
								<CircleDot class="h-3.5 w-3.5 text-muted-foreground" />
							{/if}
						</span>
					{/if}

					{#if isRunning}
						<span class="thinking-status" data-testid="thinking-live-status">
							{#key liveStatus.current}
								<span class="thinking-status-text thinking-status-in"
									>{liveStatus.current}</span
								>
							{/key}
							{#if liveStatus.previous !== null}
								{#key liveStatus.previous}
									<span
										class="thinking-status-text thinking-status-out"
										aria-hidden="true">{liveStatus.previous}</span
									>
								{/key}
							{/if}
						</span>
					{:else}
						<span class="thinking-headline">{headline}</span>
						{#if headlineDetail}
							<span class="thinking-compact-detail truncate">{headlineDetail}</span>
						{/if}
					{/if}
				</div>
				{#if elapsedLabel || hasBody}
					<div class="flex shrink-0 items-center gap-1.5">
						{#if elapsedLabel}
							<span class="thinking-elapsed" aria-hidden="true">{elapsedLabel}</span>
						{/if}
						{#if hasSteps}
							<span class="activity-count-badge"
								>{!isRunning && receipt ? receipt : stepSummary}</span
							>
						{/if}
					</div>
				{/if}
				{#if hasBody}
					<span class="sr-only"
						>{block.isCollapsed ? 'Show the work log' : 'Hide the work log'}</span
					>
				{/if}
			</button>

			<!-- INKPRINT activity log panel -->
			<div
				class="thinking-body"
				class:thinking-body-open={hasBody && !block.isCollapsed}
				class:thinking-body-settle={settleFold}
				class:thinking-body-settle-reopen={settleReopen}
			>
				<div class="thinking-body-inner">
					{#if !buildBody}
						<!-- Folded and never opened in this view: nothing is built yet. -->
					{:else if showCards && cards}
						<div class="turn-cards p-2 sm:p-2.5" data-testid="turn-cards">
							{#if cards.picked}
								<p class="turn-cards-note" data-testid="turn-picked">
									{#if cards.picked.capture}
										<!-- A brain dump: the picks are where its pieces go. -->
										Filing into: {cards.picked.names.join(' · ')}
									{:else}
										Checked {cards.picked.checked}
										{cards.picked.checked === 1 ? 'project' : 'projects'},
										picked
										{cards.picked.picked}{cards.picked.names.length
											? `: ${cards.picked.names.join(', ')}`
											: ''}
									{/if}
								</p>
							{/if}
							{#each cards.contextLines as line (line)}
								<p class="turn-cards-note" data-testid="turn-context-line">
									{line}
								</p>
							{/each}
							{#each cards.cards as card (card.key)}
								{@const view = cardRows(card)}
								<section class="turn-card" aria-label={card.name}>
									<header class="turn-card-header">
										<span
											class="turn-card-dot"
											class:turn-card-dot-across={card.projectId === null}
											aria-hidden="true"
										></span>
										<h4 class="turn-card-name">{card.name}</h4>
										{#if card.stepIds.length}
											<span class="turn-card-count"
												>{card.stepIds.length}
												{card.stepIds.length === 1 ? 'step' : 'steps'}</span
											>
										{/if}
									</header>
									{#if card.ledger}
										{@render ledgerView(card)}
									{/if}
									<div
										class="turn-card-rows space-y-0.5 font-mono text-2xs"
										role="log"
										aria-label="Steps for {card.name}"
									>
										{#each view.rows as step (step.activity.id)}
											{@render stepRow(step)}
										{/each}
									</div>
									{#if view.hidden > 0}
										<button
											type="button"
											class="turn-card-more"
											onclick={() =>
												(openCards = { ...openCards, [card.key]: true })}
										>
											Show {view.hidden} more
										</button>
									{/if}
								</section>
							{/each}
						</div>
					{:else}
						<div class="p-2 sm:p-2.5">
							<div
								bind:this={logContainer}
								onscroll={handleLogScroll}
								class="thinking-log thinking-log-height space-y-0.5 overflow-y-auto rounded-md bg-background/55 p-1.5 font-mono text-2xs shadow-ink-inner sm:text-2xs"
								class:thinking-log-expanded={isExpanded}
								role="log"
								aria-label="BuildOS thinking log"
							>
								{#each steps as step (step.activity.id)}
									{@render stepRow(step)}
								{/each}
							</div>
							<!-- Expand/collapse toggle for the log height -->
							{#if stepCount > 3}
								<button
									type="button"
									onclick={toggleExpand}
									class="mt-1 flex w-full items-center justify-center gap-1 text-center micro-label font-semibold text-muted-foreground transition-colors hover:text-foreground"
									aria-label={isExpanded
										? 'Show less activity'
										: 'Show more activity'}
									aria-expanded={isExpanded}
								>
									<!-- Scoped styles can't reach inside the icon component, so the
								     rotating chevron sits in a span this file can style. -->
									<span
										class="thinking-log-chevron"
										class:thinking-log-chevron-expanded={isExpanded}
										aria-hidden="true"
									>
										<ChevronDown class="h-3 w-3" />
									</span>
									{isExpanded ? 'Show less' : 'Show more'}
								</button>
							{/if}
						</div>
					{/if}
				</div>
			</div>
		</div>
	{/if}
</div>

{#each clientActions as action (action.actionId)}
	<AgentClientActionCard {action} onComplete={onClientActionComplete} />
{/each}

<style>
	.turn-cards {
		display: flex;
		flex-direction: column;
		gap: 0.375rem;
	}

	.turn-cards-note {
		color: hsl(var(--muted-foreground));
		font-size: 0.68rem;
	}

	.turn-card {
		border: 1px solid hsl(var(--border));
		border-radius: 0.375rem;
		background: hsl(var(--background) / 0.55);
		padding: 0.375rem 0.5rem;
	}

	.turn-card-header {
		display: flex;
		align-items: center;
		gap: 0.375rem;
	}

	.turn-card-dot {
		height: 0.45rem;
		width: 0.45rem;
		flex: 0 0 auto;
		border-radius: 999px;
		background: hsl(var(--accent));
	}

	.turn-card-dot-across {
		background: hsl(var(--muted-foreground) / 0.6);
	}

	.turn-card-name {
		min-width: 0;
		flex: 1 1 auto;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: hsl(var(--foreground));
		font-size: 0.72rem;
		font-weight: 600;
	}

	.turn-card-count {
		flex: 0 0 auto;
		font-family:
			ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New',
			monospace;
		font-size: 0.62rem;
		font-variant-numeric: tabular-nums;
		color: hsl(var(--muted-foreground));
	}

	.turn-card-rows {
		margin-top: 0.25rem;
		border-left: 1px solid hsl(var(--border));
		padding-left: 0.5rem;
	}

	.turn-card-more {
		margin-top: 0.25rem;
		color: hsl(var(--muted-foreground));
		font-size: 0.62rem;
		font-weight: 600;
	}

	.turn-card-more:hover {
		color: hsl(var(--foreground));
	}

	.tool-trail {
		margin: 0.125rem 0 0.25rem 0.3rem;
		padding-left: 0.6rem;
		border-left: 1px solid hsl(var(--border));
		list-style: none;
	}

	.tool-trail-step {
		display: flex;
		align-items: flex-start;
		gap: 0.375rem;
		padding: 0.0625rem 0;
		line-height: 1.35;
		color: hsl(var(--muted-foreground));
		animation: tool-trail-in 180ms ease-out both;
	}

	.tool-trail-step-live {
		color: hsl(var(--foreground));
	}

	@keyframes tool-trail-in {
		from {
			opacity: 0;
			transform: translateY(-2px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.tool-trail-step {
			animation: none;
		}
	}

	.thinking-block-wrap {
		display: flex;
		width: 100%;
	}

	.thinking-block {
		width: 100%;
		max-width: 100%;
		border-radius: 0.5rem;
		transition:
			border-color 180ms ease,
			box-shadow 220ms ease,
			background 220ms ease;
	}

	.thinking-block-compact {
		max-width: min(100%, 28rem);
		border-radius: 0.5rem;
	}

	.thinking-block-with-activity {
		max-width: 100%;
	}

	.thinking-block-active {
		border-color: hsl(var(--accent) / 0.28);
		box-shadow:
			var(--shadow-ink, 0 1px 2px hsl(var(--foreground) / 0.08)),
			0 0 0 3px hsl(var(--accent) / 0.06);
	}

	.thinking-block-complete {
		color: hsl(var(--muted-foreground));
	}

	.thinking-block-error {
		border-color: hsl(var(--destructive) / 0.28);
	}

	.thinking-header {
		display: flex;
		width: 100%;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		border-bottom: 1px solid hsl(var(--border) / 0);
		background: hsl(var(--card));
		padding: 0.45rem 0.65rem 0.45rem 0.5rem;
		text-align: left;
		transition:
			background 180ms ease,
			border-color 180ms ease;
	}

	.thinking-header:hover:not(:disabled) {
		background: hsl(var(--muted) / 0.8);
	}

	.thinking-header:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}

	.thinking-header:disabled {
		cursor: default;
		opacity: 1;
	}

	.thinking-block-with-activity .thinking-header {
		border-bottom-color: hsl(var(--border));
		border-radius: 0.5rem 0.5rem 0 0;
		background: hsl(var(--muted));
		padding: 0.375rem 0.625rem;
	}

	@media (min-width: 640px) {
		.thinking-block-with-activity .thinking-header {
			padding: 0.5rem 0.75rem;
		}
	}

	.activity-count-badge {
		flex: 0 0 auto;
		white-space: nowrap;
		border: 1px solid hsl(var(--border));
		border-radius: 999px;
		background: hsl(var(--background) / 0.7);
		padding: 0.125rem 0.375rem;
		font-family:
			ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New',
			monospace;
		font-size: 0.62rem;
		font-weight: 600;
		color: hsl(var(--muted-foreground));
		animation: activity-count-enter 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
	}

	@keyframes activity-count-enter {
		from {
			transform: translateX(0.2rem) scale(0.96);
			opacity: 0;
		}
	}

	.thinking-compact-icon {
		display: inline-flex;
		height: 1.25rem;
		width: 1.25rem;
		flex: 0 0 auto;
		align-items: center;
		justify-content: center;
		border-radius: 999px;
		background: hsl(var(--muted) / 0.78);
	}

	.thinking-block-active .thinking-compact-icon {
		background: hsl(var(--accent) / 0.1);
	}

	.thinking-compact-detail {
		min-width: 0;
		color: hsl(var(--muted-foreground));
		font-size: 0.68rem;
	}

	/* Incoming and outgoing status lines share one grid cell (no layout shift);
	   only opacity animates, so the crossfade stays on the compositor. */
	.thinking-status {
		display: inline-grid;
		grid-template-columns: minmax(0, 1fr);
		flex: 0 1 auto;
		min-width: 0;
	}

	.thinking-status-text,
	.thinking-headline {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: hsl(var(--foreground));
		font-family:
			ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New',
			monospace;
		font-size: 0.68rem;
		font-weight: 600;
	}

	.thinking-status-text {
		grid-area: 1 / 1;
	}

	.thinking-headline {
		flex: 0 1 auto;
	}

	.thinking-elapsed {
		font-family:
			ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New',
			monospace;
		font-size: 0.62rem;
		font-variant-numeric: tabular-nums;
		color: hsl(var(--muted-foreground));
	}

	.thinking-step-icon {
		display: inline-flex;
		flex: 0 0 auto;
		height: 1.1em;
		align-items: center;
	}

	.thinking-step-sep,
	.thinking-step-target {
		color: hsl(var(--muted-foreground));
	}

	.thinking-step-outcome {
		flex: 0 0 auto;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
		color: hsl(var(--muted-foreground));
	}

	/* Where it went (tasker 155): action badge, record links, before → after, source words. */
	.step-action {
		display: inline-block;
		margin-right: 0.1rem;
		padding: 0 0.3rem;
		border-radius: 0.25rem;
		font-size: 0.58rem;
		font-weight: 700;
		letter-spacing: 0.02em;
		text-transform: uppercase;
		vertical-align: 0.05em;
		background: hsl(var(--accent) / 0.18);
		color: hsl(var(--foreground));
	}

	.step-action[data-action='created'] {
		background: hsl(var(--info) / 0.22);
	}

	.step-action[data-action='archived'],
	.step-action[data-action='deleted'],
	.step-action[data-action='settled'] {
		background: hsl(var(--muted));
		color: hsl(var(--muted-foreground));
	}

	/* The ledger: what the model was handed, what it opened, what it changed. */
	.ledger {
		margin-top: 0.3rem;
		font-size: 0.68rem;
		line-height: 1.35;
	}

	.ledger-head {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		color: hsl(var(--foreground));
		font-variant-numeric: tabular-nums;
	}

	.ledger-groups {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		margin: 0.3rem 0 0.2rem;
		padding: 0 0 0 0.5rem;
		border-left: 1px solid hsl(var(--border));
		list-style: none;
	}

	.ledger-group {
		min-width: 0;
	}

	.ledger-group-title {
		display: flex;
		align-items: center;
		gap: 0.3rem;
		color: hsl(var(--muted-foreground));
		font-size: 0.62rem;
		font-weight: 600;
	}

	.ledger-group-count {
		font-weight: 500;
		font-variant-numeric: tabular-nums;
		color: hsl(var(--muted-foreground));
	}

	/* Rows sit under the group's words, clear of its dot. */
	.ledger-list {
		margin-top: 0.1rem;
		padding-left: 0.7rem;
	}

	/* Handed: an empty ring. Opened: filled. Changed: filled in the accent. */
	.ledger-dot {
		height: 0.4rem;
		width: 0.4rem;
		flex: 0 0 auto;
		border: 1px solid hsl(var(--muted-foreground) / 0.8);
		border-radius: 999px;
	}

	.ledger-group[data-state='opened'] .ledger-dot {
		border-color: hsl(var(--foreground) / 0.75);
		background: hsl(var(--foreground) / 0.75);
	}

	.ledger-group[data-state='changed'] .ledger-dot {
		border-color: hsl(var(--accent));
		background: hsl(var(--accent));
	}

	.ledger-group[data-state='opened'] .ledger-group-title,
	.ledger-group[data-state='changed'] .ledger-group-title {
		color: hsl(var(--foreground));
	}

	.step-target-link {
		text-decoration: underline;
		text-decoration-color: hsl(var(--muted-foreground) / 0.35);
		text-underline-offset: 2px;
	}

	.step-target-link:hover {
		color: hsl(var(--foreground));
		text-decoration-color: hsl(var(--accent));
	}

	.step-target-link :global(.step-entity-icon) {
		display: inline;
		width: 0.7rem;
		height: 0.7rem;
		margin-left: 0.1rem;
		vertical-align: -0.1em;
		opacity: 0.6;
	}

	.step-details {
		margin: 0.125rem 0 0.25rem 1.125rem;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.2rem;
		min-width: 0;
	}

	.step-quote {
		justify-self: start;
		max-width: 100%;
		padding: 0.05rem 0.35rem;
		border-radius: 0.25rem;
		font-family: var(--font-sans, inherit);
		font-size: 0.68rem;
		color: hsl(var(--foreground));
		background: hsl(var(--accent) / 0.14);
		overflow-wrap: anywhere;
	}

	.step-quote[data-action='created'] {
		background: hsl(var(--info) / 0.16);
	}

	.step-entities {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem;
	}

	.step-change {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.3rem;
		overflow-wrap: anywhere;
	}

	.step-change-label {
		min-width: 3.5rem;
		color: hsl(var(--muted-foreground));
	}

	.step-change-before {
		color: hsl(var(--muted-foreground));
		text-decoration-color: hsl(var(--muted-foreground) / 0.7);
	}

	.step-change-arrow {
		color: hsl(var(--muted-foreground));
	}

	.step-change-after {
		padding: 0 0.25rem;
		border-radius: 0.2rem;
		background: hsl(var(--accent) / 0.15);
		color: hsl(var(--foreground));
	}

	.step-doc-added {
		color: hsl(var(--success));
	}

	.step-doc-removed {
		color: hsl(var(--destructive));
	}

	.thinking-step-error {
		margin: 0.0625rem 0 0.125rem 1.125rem;
		color: hsl(var(--destructive) / 0.85);
		overflow-wrap: anywhere;
	}

	.thinking-status-in {
		animation: thinking-status-in 180ms ease-out both;
	}

	.thinking-status-out {
		pointer-events: none;
		animation: thinking-status-out 180ms ease-in both;
	}

	@keyframes thinking-status-in {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}

	@keyframes thinking-status-out {
		from {
			opacity: 1;
		}
		to {
			opacity: 0;
		}
	}

	/*
	   The fold. Rows go 1fr to 0fr, so the panel closes to its real height with nothing to
	   measure, and the reply below glides up instead of jumping. `visibility` waits for the
	   close to end (and flips at once on open), so folded steps stay out of the tab order.
	   This is the one place the work log animates layout: it runs when the reply starts and
	   when the model goes back to work, a few times a turn at most, on a panel whose width
	   never changes. An interrupted fold turns around from where it is, so it never jumps.
	*/
	.thinking-body {
		--fold-ms: 240ms;
		--fold-ease: cubic-bezier(0.32, 0.72, 0, 1);
		display: grid;
		grid-template-rows: 0fr;
		visibility: hidden;
		transition:
			grid-template-rows var(--fold-ms) var(--fold-ease),
			visibility 0s linear var(--fold-ms);
	}

	/* A live turn settles shut over half a second, at an even pace: the eye is on the reply
	   below, which rides this curve up the page. Opening again mid-reply rides it back down. */
	.thinking-body-settle:not(.thinking-body-open),
	.thinking-body-settle-reopen.thinking-body-open {
		--fold-ms: 500ms;
		--fold-ease: cubic-bezier(0.45, 0, 0.2, 1);
	}

	.thinking-body-open {
		grid-template-rows: 1fr;
		visibility: visible;
		transition:
			grid-template-rows var(--fold-ms) var(--fold-ease),
			visibility 0s;
	}

	.thinking-body-inner {
		min-height: 0;
		overflow: hidden;
		opacity: 0;
		transition: opacity var(--fold-ms) ease;
	}

	.thinking-body-open .thinking-body-inner {
		opacity: 1;
	}

	/* The scroll clamp changes immediately; motion lives on the disclosure affordance below. */
	.thinking-log-height {
		max-height: 5.25rem; /* compact default, enough for a few tool calls */
	}

	.thinking-log-expanded {
		max-height: 15rem;
	}

	@media (min-width: 640px) {
		.thinking-log-height {
			max-height: 6.5rem;
		}

		.thinking-log-expanded {
			max-height: 18rem;
		}
	}

	.thinking-log-chevron {
		display: inline-flex;
		transition: transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
	}

	.thinking-log-chevron-expanded {
		transform: rotate(180deg);
	}

	/* INKPRINT Scrollbar Styling - Terminal aesthetic */
	.thinking-log {
		/* Keeps the right-aligned counts ("7 tasks") clear of the scrollbar. */
		scrollbar-gutter: stable;
		scrollbar-width: thin;
		scrollbar-color: hsl(var(--muted-foreground) / 0.3) transparent;
	}

	.thinking-log::-webkit-scrollbar {
		width: 4px;
	}

	.thinking-log::-webkit-scrollbar-track {
		background: transparent;
	}

	.thinking-log::-webkit-scrollbar-thumb {
		background: hsl(var(--muted-foreground) / 0.3);
		border-radius: 2px;
	}

	.thinking-log::-webkit-scrollbar-thumb:hover {
		background: hsl(var(--muted-foreground) / 0.5);
	}

	:global(.dark) .thinking-log {
		scrollbar-color: hsl(var(--muted-foreground) / 0.4) transparent;
	}

	:global(.dark) .thinking-log::-webkit-scrollbar-thumb {
		background: hsl(var(--muted-foreground) / 0.4);
	}

	:global(.dark) .thinking-log::-webkit-scrollbar-thumb:hover {
		background: hsl(var(--accent));
	}

	/* Active-thinking hammer: one opacity + rotate pulse. Both properties are
	   compositor-only; the old infinite shadow glow repainted the glyph every
	   frame for the whole turn. */
	@keyframes thinking-hammer-pulse {
		0%,
		100% {
			opacity: 1;
			transform: rotate(-8deg);
		}
		50% {
			opacity: 0.55;
			transform: rotate(8deg);
		}
	}

	.thinking-hammer {
		animation: thinking-hammer-pulse 2.4s ease-in-out infinite;
		display: inline-block;
		/* Use symbol fonts for bare/terminal-style emoji rendering */
		font-family: 'Segoe UI Symbol', 'Noto Sans Symbols', 'Symbola', monospace, sans-serif;
		font-size: 0.8rem;
		line-height: 1;
		color: hsl(var(--accent));
	}

	@media (prefers-reduced-motion: reduce) {
		.activity-count-badge {
			animation: none;
		}

		.thinking-hammer,
		.thinking-status-in {
			animation: none;
		}

		.thinking-status-out {
			display: none;
		}

		.thinking-log-chevron,
		.thinking-body,
		.thinking-body-inner {
			transition: none;
		}
	}
</style>
