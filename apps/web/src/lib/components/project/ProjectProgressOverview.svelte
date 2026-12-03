<!-- apps/web/src/lib/components/project/ProjectProgressOverview.svelte -->
<script lang="ts">
	import { CalendarRange, CheckCircle2, CircleAlert, Flag, TrendingUp } from '$lib/icons/lucide';
	import type { OntoMilestone, OntoProject, OntoRisk } from '$lib/types/onto-api';
	import OnTrackGauge from '$lib/components/project/freshness/OnTrackGauge.svelte';
	import { getProjectFreshnessContext } from '$lib/components/project/freshness/freshness-context.svelte';
	import type { ProjectTasksCoverage } from '$lib/types/project-full-data';
	import { taskDateForDisplay } from '$lib/utils/date-only-semantics';

	type TaskSegment = {
		key: 'not_started' | 'in_progress' | 'attention' | 'done';
		label: string;
		count: number;
		colorClass: string;
	};

	type TimelinePoint = {
		key: string;
		kind: 'project-start' | 'today' | 'project-target' | 'milestone';
		label: string;
		date: Date;
		state: string | null;
		milestoneId?: string;
	};

	type ProgressMilestone = Pick<
		OntoMilestone,
		'id' | 'title' | 'state_key' | 'due_at' | 'deleted_at'
	> & {
		due_date?: string | null;
		effective_state_key?: string | null;
	};

	interface Props {
		project: Pick<OntoProject, 'state_key' | 'start_at' | 'end_at'> & { updated_at?: string };
		tasksCoverage: ProjectTasksCoverage;
		milestones: ProgressMilestone[];
		risks: Pick<OntoRisk, 'state_key' | 'deleted_at' | 'impact'>[];
		onOpenTasks: () => void;
		onOpenMilestone: (milestoneId: string) => void;
	}

	let { project, tasksCoverage, milestones, risks, onOpenTasks, onOpenMilestone }: Props =
		$props();

	/** The full timeline earns its space only with this many milestones; fewer fold into the line. */
	const TIMELINE_MIN_MILESTONES = 3;

	// Freshness radar (Tasker 88): on-track gauge per milestone, when one was scored.
	const freshness = getProjectFreshnessContext();
	const GAUGE_WORDS = {
		on_track: 'on track',
		at_risk: 'at risk',
		off_track: 'off track',
		unknown: 'on-track unknown'
	} as const;

	const snapshotMs = $derived.by(() => {
		const coverageTime = Date.parse(tasksCoverage.as_of);
		if (Number.isFinite(coverageTime)) return coverageTime;
		const projectTime = Date.parse(project.updated_at ?? '');
		return Number.isFinite(projectTime) ? projectTime : 0;
	});

	const taskTotal = $derived(tasksCoverage.total);
	const doneCount = $derived(tasksCoverage.buckets.done.total);
	const overdueCount = $derived(tasksCoverage.buckets.overdue.total);
	const blockedCount = $derived(tasksCoverage.buckets.blocked.total);

	// Done first, so the bar fills from the left like any progress bar.
	const taskSegments = $derived.by<TaskSegment[]>(() => [
		{
			key: 'done',
			label: 'Done',
			count: doneCount,
			colorClass: 'bg-success'
		},
		{
			key: 'in_progress',
			label: 'In progress',
			count: tasksCoverage.buckets.in_progress.total,
			colorClass: 'bg-info'
		},
		{
			key: 'attention',
			label: 'Needs attention',
			count: overdueCount + blockedCount,
			colorClass: 'bg-warning'
		},
		{
			key: 'not_started',
			label: 'Not started',
			count: tasksCoverage.buckets.backlog.total + tasksCoverage.buckets.scheduled.total,
			colorClass: 'bg-muted-foreground/35'
		}
	]);
	const visibleTaskSegments = $derived(taskSegments.filter((segment) => segment.count > 0));

	const openRisks = $derived(
		risks.filter(
			(risk) => !risk.deleted_at && !['mitigated', 'closed'].includes(risk.state_key ?? '')
		)
	);
	const highRiskCount = $derived(
		openRisks.filter((risk) => ['high', 'critical'].includes(risk.impact ?? '')).length
	);

	const liveMilestones = $derived(milestones.filter((milestone) => !milestone.deleted_at));
	// The timeline can only draw milestones with a date, so only those count toward it;
	// otherwise it would be a line with just "Today" on it and no "Next:" either.
	const datedMilestoneCount = $derived(
		liveMilestones.filter((milestone) => Number.isFinite(milestoneDueMs(milestone))).length
	);
	const milestoneMode = $derived<'timeline' | 'inline' | 'none'>(
		datedMilestoneCount >= TIMELINE_MIN_MILESTONES
			? 'timeline'
			: liveMilestones.length > 0
				? 'inline'
				: 'none'
	);

	function milestoneState(milestone: ProgressMilestone): string | null {
		return milestone.effective_state_key ?? milestone.state_key ?? null;
	}

	function milestoneDueMs(milestone: ProgressMilestone): number {
		const dueMs = milestone.due_at ? Date.parse(milestone.due_at) : Number.NaN;
		return Number.isFinite(dueMs) ? dueMs : Number.POSITIVE_INFINITY;
	}

	const missedMilestoneCount = $derived(
		liveMilestones.filter((milestone) => {
			const state = milestoneState(milestone);
			if (state === 'missed') return true;
			if (state === 'completed') return false;
			const dueMs = milestoneDueMs(milestone);
			return Number.isFinite(dueMs) && dueMs < snapshotMs;
		}).length
	);

	/** The soonest milestone still open: what the line points at when there is no timeline. */
	const nextMilestone = $derived.by(() => {
		const open = liveMilestones.filter(
			(milestone) => milestoneState(milestone) !== 'completed'
		);
		if (open.length === 0) return null;
		return open.slice().sort((a, b) => milestoneDueMs(a) - milestoneDueMs(b))[0] ?? null;
	});
	const nextMilestoneLate = $derived(
		nextMilestone
			? milestoneState(nextMilestone) === 'missed' ||
					milestoneDueMs(nextMilestone) < snapshotMs
			: false
	);

	const tone = $derived.by<'success' | 'attention' | 'neutral'>(() => {
		if (project.state_key === 'completed' || (taskTotal > 0 && doneCount === taskTotal)) {
			return 'success';
		}
		if (overdueCount + blockedCount + highRiskCount + missedMilestoneCount > 0) {
			return 'attention';
		}
		return 'neutral';
	});

	/** One line instead of a ring, a mix chart and a legend that all said the same thing. */
	const summaryParts = $derived.by(() => {
		const parts: string[] = [];
		if (taskTotal === 0) parts.push('No tasks yet');
		else if (doneCount === taskTotal) parts.push(`All ${taskTotal} done`);
		else parts.push(`${doneCount} of ${taskTotal} done`);
		if (overdueCount > 0) parts.push(`${overdueCount} overdue`);
		if (blockedCount > 0) parts.push(`${blockedCount} blocked`);
		if (highRiskCount > 0) {
			parts.push(`${highRiskCount} high-impact ${highRiskCount === 1 ? 'risk' : 'risks'}`);
		}
		// With the timeline hidden, the "Next" milestone below says whether it is late.
		if (milestoneMode === 'timeline' && missedMilestoneCount > 0) {
			parts.push(
				`${missedMilestoneCount} late ${missedMilestoneCount === 1 ? 'milestone' : 'milestones'}`
			);
		}
		if (milestoneMode !== 'timeline' && project.end_at) {
			const target = formatDate(project.end_at);
			if (target !== 'Not set') parts.push(`Target ${target}`);
		}
		return parts;
	});
	const summaryText = $derived(summaryParts.join(' · '));

	const timelinePoints = $derived.by<TimelinePoint[]>(() => {
		const points: TimelinePoint[] = [];

		function addProjectPoint(
			value: string | null | undefined,
			kind: 'project-start' | 'project-target',
			label: string
		) {
			if (!value) return;
			const date = new Date(value);
			if (!Number.isFinite(date.getTime())) return;
			points.push({ key: kind, kind, label, date, state: null });
		}

		addProjectPoint(project.start_at, 'project-start', 'Project start');
		points.push({
			key: 'today',
			kind: 'today',
			label: 'Today',
			date: new Date(snapshotMs),
			state: null
		});
		addProjectPoint(project.end_at, 'project-target', 'Project target');

		for (const milestone of liveMilestones) {
			if (!milestone.due_at) continue;
			const date = taskDateForDisplay(milestone.due_at, 'end', null, milestone.due_date);
			if (!date) continue;
			points.push({
				key: `milestone-${milestone.id}`,
				kind: 'milestone',
				label: milestone.title,
				date,
				state: milestoneState(milestone),
				milestoneId: milestone.id
			});
		}

		points.sort((a, b) => a.date.getTime() - b.date.getTime());
		if (points.length <= 7) return points;

		const todayIndex = points.findIndex((point) => point.kind === 'today');
		const start = Math.max(0, Math.min(todayIndex - 2, points.length - 7));
		return points.slice(start, start + 7);
	});

	function formatDate(value: string | Date | null | undefined): string {
		if (!value) return 'Not set';
		const date = value instanceof Date ? value : taskDateForDisplay(value);
		if (!date || !Number.isFinite(date.getTime())) return 'Not set';
		return date.toLocaleDateString(undefined, {
			month: 'short',
			day: 'numeric',
			year: date.getFullYear() === new Date(snapshotMs).getFullYear() ? undefined : 'numeric'
		});
	}

	function isLate(point: TimelinePoint): boolean {
		if (point.kind !== 'milestone' || point.state === 'completed') return false;
		return point.state === 'missed' || point.date.getTime() < snapshotMs;
	}

	function timelineDotClass(point: TimelinePoint): string {
		if (point.kind === 'today') return 'timeline-dot-today';
		if (point.kind === 'project-start' || point.kind === 'project-target') {
			return 'timeline-dot-project';
		}
		if (point.state === 'completed') return 'timeline-dot-complete';
		if (point.state === 'missed' || point.date.getTime() < snapshotMs) {
			return 'timeline-dot-attention';
		}
		if (point.state === 'in_progress') return 'timeline-dot-active';
		return 'timeline-dot-upcoming';
	}

	function timelineState(point: TimelinePoint): string {
		if (point.kind === 'today') return 'Current position';
		if (point.kind === 'project-start') return 'Start';
		if (point.kind === 'project-target') return 'Target';
		if (point.state === 'completed') return 'Completed';
		if (point.state === 'missed' || point.date.getTime() < snapshotMs) return 'Late';
		if (point.state === 'in_progress') return 'In progress';
		return 'Upcoming';
	}

	function milestoneStateLabel(milestone: ProgressMilestone): string {
		const state = milestoneState(milestone);
		if (state === 'missed' || milestoneDueMs(milestone) < snapshotMs) return 'Late';
		if (state === 'in_progress') return 'In progress';
		return 'Upcoming';
	}
</script>

<section class="trajectory-surface" aria-labelledby="project-progress-title">
	<header class="trajectory-header">
		<div class="trajectory-status">
			<span
				class={[
					'trajectory-icon',
					tone === 'attention' && 'tone-attention',
					tone === 'success' && 'tone-success'
				]}
				aria-hidden="true"
			>
				{#if tone === 'success'}
					<CheckCircle2 class="h-4 w-4" />
				{:else if tone === 'attention'}
					<CircleAlert class="h-4 w-4" />
				{:else}
					<TrendingUp class="h-4 w-4" />
				{/if}
			</span>
			<h2 id="project-progress-title" class="text-base font-medium">Progress</h2>
			<!-- The counts sit beside the title so the whole status reads as one line. -->
			<span class="progress-summary">{summaryText}</span>
		</div>
		<button
			type="button"
			class="open-tasks pressable"
			aria-label={`Open tasks. ${summaryText}`}
			onclick={onOpenTasks}
		>
			Open tasks
		</button>
	</header>

	<div
		class="progress-bar"
		role="img"
		aria-label={taskTotal === 0
			? 'No tasks yet'
			: visibleTaskSegments.map((segment) => `${segment.label}: ${segment.count}`).join(', ')}
	>
		{#each visibleTaskSegments as segment (segment.key)}
			<div
				class={['progress-segment', segment.colorClass]}
				style:flex-grow={segment.count}
				title={`${segment.label}: ${segment.count}`}
			></div>
		{/each}
	</div>

	{#if milestoneMode === 'inline' && nextMilestone}
		{@const gauge = freshness?.gaugeFor('milestone', nextMilestone.id) ?? null}
		<p class="progress-line">
			<button
				type="button"
				class={['next-milestone', nextMilestoneLate && 'text-destructive']}
				aria-label={`Open milestone ${nextMilestone.title}, ${milestoneStateLabel(nextMilestone)}${nextMilestone.due_at ? `, ${formatDate(taskDateForDisplay(nextMilestone.due_at, 'end', null, nextMilestone.due_date))}` : ''}${gauge ? `, ${GAUGE_WORDS[gauge.gauge]} (model estimate)` : ''}`}
				onclick={() => onOpenMilestone(nextMilestone.id)}
			>
				{nextMilestoneLate ? 'Late' : 'Next'}: {nextMilestone.title}{nextMilestone.due_at
					? ` · ${formatDate(taskDateForDisplay(nextMilestone.due_at, 'end', null, nextMilestone.due_date))}`
					: ''}
			</button>
		</p>
	{/if}

	{#if milestoneMode === 'timeline'}
		<div class="timeline-section">
			<div class="flex flex-wrap items-end justify-between gap-2 px-1">
				<div class="flex min-w-0 items-center gap-2">
					<CalendarRange class="h-4 w-4 shrink-0 text-muted-foreground" />
					<h3 class="text-sm font-medium">Milestone timeline</h3>
				</div>
				{#if project.start_at || project.end_at}
					<p class="text-xs tabular-nums text-muted-foreground">
						{#if project.start_at && project.end_at}
							{formatDate(project.start_at)} → {formatDate(project.end_at)}
						{:else if project.start_at}
							Starts {formatDate(project.start_at)}
						{:else}
							Target {formatDate(project.end_at)}
						{/if}
					</p>
				{/if}
			</div>

			<div class="timeline-scroller" aria-label="Project milestone timeline">
				<div class="timeline-track">
					<div class="timeline-line" aria-hidden="true"></div>
					{#each timelinePoints as point (point.key)}
						{#if point.kind === 'milestone' && point.milestoneId}
							{@const gauge =
								freshness?.gaugeFor('milestone', point.milestoneId) ?? null}
							<button
								type="button"
								class="timeline-point timeline-button pressable"
								aria-label={`Open milestone ${point.label}, ${timelineState(point)}, ${formatDate(point.date)}${gauge ? `, ${GAUGE_WORDS[gauge.gauge]} (model estimate)` : ''}`}
								onclick={() => onOpenMilestone(point.milestoneId!)}
							>
								<span class={['timeline-dot', timelineDotClass(point)]}>
									<Flag class="h-3 w-3" />
								</span>
								<span class="line-clamp-2 text-xs font-medium text-foreground">
									{point.label}
								</span>
								<span
									class={[
										'text-2xs tabular-nums',
										isLate(point) ? 'text-destructive' : 'text-muted-foreground'
									]}
								>
									{timelineState(point)} · {formatDate(point.date)}
								</span>
								{#if gauge}
									<OnTrackGauge
										gauge={gauge.gauge}
										size="xs"
										subject={point.label}
									/>
								{/if}
							</button>
						{:else}
							<div class="timeline-point">
								<span class={['timeline-dot', timelineDotClass(point)]}></span>
								<span class="line-clamp-2 text-xs font-medium text-foreground">
									{point.label}
								</span>
								<span class="text-2xs tabular-nums text-muted-foreground">
									{timelineState(point)} · {formatDate(point.date)}
								</span>
							</div>
						{/if}
					{/each}
				</div>
			</div>
		</div>
	{/if}
</section>

<style>
	.trajectory-icon {
		display: flex;
		flex-shrink: 0;
		color: hsl(var(--muted-foreground));
	}

	.trajectory-icon.tone-attention {
		color: hsl(var(--warning));
	}

	.trajectory-icon.tone-success {
		color: hsl(var(--success));
	}

	.trajectory-surface {
		container-type: inline-size;
		min-width: 0;
		border-bottom: 1px solid hsl(var(--border));
		padding: 0.25rem 0 1rem;
	}

	.trajectory-header {
		display: flex;
		min-width: 0;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		padding: 0 0.25rem 0.5rem;
	}

	.trajectory-status {
		display: flex;
		min-width: 0;
		flex-wrap: wrap;
		align-items: center;
		column-gap: 0.5rem;
		row-gap: 0.125rem;
	}

	.progress-summary {
		min-width: 0;
		font-size: 0.8125rem;
		line-height: 1.5;
		color: hsl(var(--muted-foreground));
		font-variant-numeric: tabular-nums;
		overflow-wrap: anywhere;
	}

	.open-tasks {
		display: inline-flex;
		min-height: 44px;
		flex-shrink: 0;
		align-items: center;
		border-radius: 0.5rem;
		padding: 0 0.75rem;
		font-size: 0.75rem;
		font-weight: 500;
		color: hsl(var(--foreground));
		transition: background-color 120ms cubic-bezier(0.22, 1, 0.36, 1);
	}

	.open-tasks:hover {
		background: hsl(var(--muted) / 0.5);
	}

	.progress-bar {
		display: flex;
		height: 0.375rem;
		overflow: hidden;
		border-radius: 9999px;
		background: hsl(var(--muted));
		margin: 0 0.25rem;
	}

	.progress-segment {
		min-width: 4px;
		flex-basis: 0;
		border-right: 1px solid hsl(var(--background) / 0.75);
	}

	.progress-segment:last-child {
		border-right: 0;
	}

	.progress-line {
		margin-top: 0.5rem;
		padding: 0 0.25rem;
		font-size: 0.8125rem;
		line-height: 1.5;
		color: hsl(var(--muted-foreground));
		font-variant-numeric: tabular-nums;
		overflow-wrap: anywhere;
	}

	.next-milestone {
		display: inline;
		border-radius: 0.25rem;
		font: inherit;
		color: hsl(var(--foreground));
		text-align: left;
		text-decoration: underline;
		text-decoration-color: hsl(var(--border-strong));
		text-underline-offset: 3px;
	}

	.next-milestone.text-destructive {
		color: hsl(var(--destructive));
	}

	.next-milestone:hover {
		text-decoration-color: currentColor;
	}

	.open-tasks:focus-visible,
	.next-milestone:focus-visible,
	.timeline-button:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
	}

	.timeline-section {
		min-width: 0;
		border-top: 1px solid hsl(var(--border));
		margin-top: 1rem;
		padding-top: 1rem;
	}

	.timeline-scroller {
		overflow-x: auto;
		scroll-snap-type: x mandatory;
		overscroll-behavior-inline: contain;
		padding: 0.75rem 0.25rem 0.25rem;
	}

	.timeline-track {
		position: relative;
		display: grid;
		min-width: 100%;
		grid-auto-flow: column;
		grid-auto-columns: minmax(9rem, 1fr);
	}

	.timeline-line {
		position: absolute;
		top: 1rem;
		left: 4.25rem;
		right: 4.25rem;
		height: 1px;
		background: hsl(var(--border-strong));
	}

	.timeline-point {
		position: relative;
		z-index: 1;
		display: flex;
		min-width: 0;
		min-height: 6rem;
		scroll-snap-align: start;
		flex-direction: column;
		align-items: center;
		gap: 0.25rem;
		border-radius: 0.5rem;
		padding: 0.25rem 0.5rem;
		text-align: center;
	}

	.timeline-button:hover {
		background: hsl(var(--muted) / 0.5);
	}

	.timeline-dot {
		display: flex;
		height: 1.5rem;
		width: 1.5rem;
		align-items: center;
		justify-content: center;
		border: 1px solid hsl(var(--border-strong));
		border-radius: 9999px;
		background: hsl(var(--card));
		color: hsl(var(--muted-foreground));
	}

	/* "You are here": the one accent on this surface. Flat, no glow ring. */
	.timeline-dot-today {
		border-color: hsl(var(--accent));
		background: hsl(var(--accent));
	}

	.timeline-dot-project {
		border-color: hsl(var(--muted-foreground));
		background: hsl(var(--muted-foreground));
	}

	.timeline-dot-complete {
		background: hsl(var(--muted));
	}

	.timeline-dot-active {
		color: hsl(var(--foreground));
	}

	/* Late: a quiet destructive outline, not a filled warning node. */
	.timeline-dot-attention {
		border-color: hsl(var(--destructive) / 0.6);
		color: hsl(var(--destructive));
	}

	@media (prefers-reduced-motion: reduce) {
		.open-tasks,
		.timeline-button {
			transition: none;
		}
	}
</style>
