<!-- apps/web/src/lib/components/project/structure/StructureTimeline.svelte -->
<!--
	The Structure tab's timeline: goals as lanes, milestones as diamonds, plans as bars from
	their first to their last dated task, tasks as dots, a Today line. Undated work is counted
	at the end of each row instead of drawn (much real work has no date, so the outline stays
	the main view).
-->
<script lang="ts">
	import { ListTree, Target } from '$lib/icons/lucide';
	import {
		isClosed,
		localDay,
		shortDay,
		taskBucket,
		type Structure,
		type StructureItem
	} from './structure-model';

	let {
		structure,
		today,
		showDone,
		selectedId,
		onPick
	}: {
		structure: Structure;
		today: string;
		showDone: boolean;
		selectedId: string | null;
		onPick: (item: StructureItem) => void;
	} = $props();

	const DAY = 86_400_000;
	const toMs = (day: string) => Date.parse(`${day}T12:00:00`);

	type Lane = {
		key: string;
		kind: 'goal' | 'plan' | 'group';
		item: StructureItem | null;
		title: string;
		depth: number;
		tasks: StructureItem[];
		milestones: StructureItem[];
		undated: number;
	};

	const lanes = $derived.by(() => {
		const out: Lane[] = [];
		const keep = (task: StructureItem) => showDone || !isClosed(task);
		const undated = (tasks: StructureItem[]) =>
			tasks.filter((task) => !isClosed(task) && !task.due).length;
		const planLane = (plan: StructureItem, depth: number): Lane => {
			const tasks = structure.tasksOf(plan.id).filter(keep);
			return {
				key: plan.id,
				kind: 'plan',
				item: plan,
				title: plan.title,
				depth,
				tasks,
				milestones: [],
				undated: undated(tasks)
			};
		};
		for (const goal of structure.goals) {
			if (!showDone && isClosed(goal) && structure.rollup(goal.id).open === 0) continue;
			out.push({
				key: goal.id,
				kind: 'goal',
				item: goal,
				title: goal.title,
				depth: 0,
				tasks: [],
				milestones: structure.milestonesOf(goal.id),
				undated: 0
			});
			for (const plan of structure.plansOf(goal.id)) {
				if (!showDone && isClosed(plan) && structure.rollup(plan.id).open === 0) continue;
				out.push(planLane(plan, 1));
			}
			const direct = structure.directTasksOf(goal.id).filter(keep);
			if (direct.length > 0) {
				out.push({
					key: `${goal.id}:direct`,
					kind: 'group',
					item: null,
					title: 'Right under this goal',
					depth: 1,
					tasks: direct,
					milestones: [],
					undated: undated(direct)
				});
			}
		}
		const loosePlans = structure.loosePlans.filter(
			(plan) => showDone || !isClosed(plan) || structure.rollup(plan.id).open > 0
		);
		if (structure.looseMilestones.length > 0) {
			out.push({
				key: 'loose-milestones',
				kind: 'group',
				item: null,
				title: 'Milestones not under a goal',
				depth: 0,
				tasks: [],
				milestones: structure.looseMilestones.filter((m) => showDone || !isClosed(m)),
				undated: 0
			});
			// A milestone with no goal is the only home of what it holds: draw that under it.
			for (const milestone of structure.looseMilestones) {
				for (const plan of structure.plansInMilestone(milestone.id)) {
					if (!showDone && isClosed(plan) && structure.rollup(plan.id).open === 0) continue;
					out.push(planLane(plan, 1));
				}
				const held = structure.tasksInMilestone(milestone.id).filter(keep);
				if (held.length > 0) {
					out.push({
						key: `${milestone.id}:direct`,
						kind: 'group',
						item: null,
						title: `In “${milestone.title}”`,
						depth: 1,
						tasks: held,
						milestones: [],
						undated: undated(held)
					});
				}
			}
		}
		if (loosePlans.length > 0 && structure.goals.length > 0) {
			out.push({
				key: 'loose-plans',
				kind: 'group',
				item: null,
				title: 'Plans not under a goal',
				depth: 0,
				tasks: [],
				milestones: [],
				undated: 0
			});
		}
		for (const plan of loosePlans) out.push(planLane(plan, structure.goals.length > 0 ? 1 : 0));
		const loose = structure.looseTasks.filter(keep);
		if (loose.length > 0) {
			out.push({
				key: 'loose-tasks',
				kind: 'group',
				item: null,
				title: 'Not filed yet',
				depth: 0,
				tasks: loose,
				milestones: [],
				undated: undated(loose)
			});
		}
		return out;
	});

	// The window: two weeks back from today to the last dated thing (at least ~3 months, at
	// most a year out), so far-off goal dates don't squash everything near.
	const range = $derived.by(() => {
		const days: string[] = [];
		for (const lane of lanes) {
			for (const item of [...lane.tasks, ...lane.milestones]) {
				const day = localDay(item.due);
				if (day) days.push(day);
			}
		}
		const start = toMs(today) - 14 * DAY;
		const last = days.length ? Math.max(...days.map(toMs)) : toMs(today) + 60 * DAY;
		const end = Math.min(Math.max(last + 10 * DAY, start + 90 * DAY), start + 380 * DAY);
		return { start, end };
	});

	function pos(value: string | null | undefined): number | null {
		const day = localDay(value);
		if (!day) return null;
		const ms = toMs(day);
		if (ms < range.start || ms > range.end) return null;
		return ((ms - range.start) / (range.end - range.start)) * 100;
	}

	const months = $derived.by(() => {
		const out: Array<{ key: string; left: number; label: string }> = [];
		const cursor = new Date(range.start);
		cursor.setDate(1);
		cursor.setMonth(cursor.getMonth() + 1);
		while (cursor.getTime() <= range.end) {
			const left = ((cursor.getTime() - range.start) / (range.end - range.start)) * 100;
			out.push({
				key: cursor.toISOString(),
				left,
				label: cursor.toLocaleDateString(undefined, {
					month: 'short',
					...(cursor.getMonth() === 0 ? { year: 'numeric' } : {})
				})
			});
			cursor.setMonth(cursor.getMonth() + 1);
		}
		return out;
	});
	const todayLeft = $derived(pos(today) ?? 0);

	function bar(tasks: StructureItem[]) {
		const points = tasks.map((task) => pos(task.due)).filter((p): p is number => p !== null);
		if (points.length < 2) return null;
		const left = Math.min(...points);
		return { left, width: Math.max(Math.max(...points) - left, 0.6) };
	}
	function outOfRange(item: StructureItem | null) {
		if (!item?.due) return null;
		return pos(item.due) === null ? shortDay(item.due, today) : null;
	}
</script>

<div class="timeline-scroll">
	<div class="timeline" role="group" aria-label="Timeline">
		<div class="axis">
			<div class="label-col"></div>
			<div class="track">
				{#each months as month (month.key)}
					<span class="month" style:left="{month.left}%">{month.label}</span>
				{/each}
				<span class="today-tag" style:left="{todayLeft}%">Today</span>
			</div>
		</div>
		<div class="body">
			<div class="grid-overlay" aria-hidden="true">
				<div class="label-col"></div>
				<div class="track">
					{#each months as month (month.key)}
						<span class="gridline" style:left="{month.left}%"></span>
					{/each}
					<span class="today-line" style:left="{todayLeft}%"></span>
				</div>
			</div>
			{#each lanes as lane (lane.key)}
				{@const span = bar(lane.tasks)}
				{@const far = outOfRange(lane.item)}
				<div class="lane kind-{lane.kind}" class:goal-lane={lane.kind === 'goal'}>
					<div class="label-col" style:padding-left="{lane.depth * 18 + 8}px">
						{#if lane.item}
							<button
								type="button"
								class="lane-title"
								class:sel={selectedId === lane.item.id}
								onclick={() => lane.item && onPick(lane.item)}
							>
								{#if lane.kind === 'goal'}<Target
										class="h-4 w-4 shrink-0 text-accent"
									/>{:else}<ListTree class="h-4 w-4 shrink-0" />{/if}
								<span class="truncate">{lane.title}</span>
							</button>
						{:else}
							<span class="lane-title group">{lane.title}</span>
						{/if}
					</div>
					<div class="track">
						{#if lane.kind === 'goal' && lane.item?.due && pos(lane.item.due) !== null}
							<span
								class="goal-date"
								style:left="{pos(lane.item.due)}%"
								title="Goal date {shortDay(lane.item.due, today)}"
							>
								<span class="goal-date-label">Goal {shortDay(lane.item.due, today)}</span>
							</span>
						{/if}
						{#if span}
							<span class="span-bar" style:left="{span.left}%" style:width="{span.width}%"></span>
						{/if}
						{#each lane.milestones as milestone (milestone.id)}
							{@const left = pos(milestone.due)}
							{#if left !== null}
								<button
									type="button"
									class="ms"
									class:done={isClosed(milestone)}
									class:sel={selectedId === milestone.id}
									style:left="{left}%"
									title="{shortDay(milestone.due, today)} · {milestone.title}"
									aria-label="Milestone {milestone.title}, {shortDay(milestone.due, today)}"
									onclick={() => onPick(milestone)}
								></button>
								<span class="ms-label" style:left="{left}%">{milestone.title}</span>
							{/if}
						{/each}
						{#each lane.tasks as task (task.id)}
							{@const left = pos(task.due)}
							{#if left !== null}
								<button
									type="button"
									class="dot bucket-{taskBucket(task)}"
									class:sel={selectedId === task.id}
									class:late={!isClosed(task) && (localDay(task.due) ?? '') < today}
									style:left="{left}%"
									title="{shortDay(task.due, today)} · {task.title}"
									aria-label="{task.title}, due {shortDay(task.due, today)}"
									onclick={() => onPick(task)}
								></button>
							{/if}
						{/each}
						{#if lane.undated > 0 || far}
							<span class="note">
								{#if far}{lane.kind === 'goal' ? 'Goal date' : 'Due'} {far} →{/if}
								{#if lane.undated > 0}{far ? ' · ' : ''}{lane.undated} with no date{/if}
							</span>
						{/if}
					</div>
				</div>
			{/each}
		</div>
	</div>
</div>

<style>
	.timeline-scroll {
		overflow-x: auto;
		border-radius: 10px;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
	}
	.timeline {
		min-width: 820px;
		padding: 8px 12px 14px;
	}
	.axis,
	.lane,
	.grid-overlay {
		display: grid;
		grid-template-columns: 240px minmax(0, 1fr);
	}
	.axis {
		height: 30px;
	}
	.track {
		position: relative;
	}
	.body {
		position: relative;
	}
	.grid-overlay {
		position: absolute;
		inset: 0;
		pointer-events: none;
	}
	.month {
		position: absolute;
		top: 6px;
		padding-left: 6px;
		font-size: 0.75rem;
		font-weight: 600;
		color: hsl(var(--muted-foreground));
		white-space: nowrap;
	}
	.gridline {
		position: absolute;
		top: 0;
		bottom: 0;
		border-left: 1px solid hsl(var(--border) / 0.6);
	}
	.today-line {
		position: absolute;
		top: -6px;
		bottom: 0;
		border-left: 2px solid hsl(var(--accent));
	}
	.today-tag {
		position: absolute;
		top: 4px;
		transform: translateX(-50%);
		border-radius: 4px;
		background: hsl(var(--accent));
		padding: 1px 6px;
		font-size: 0.6875rem;
		font-weight: 700;
		color: hsl(var(--accent-foreground));
	}
	.lane {
		position: relative;
		min-height: 40px;
		align-items: center;
	}
	.goal-lane {
		min-height: 56px;
		border-top: 1px solid hsl(var(--border));
	}
	.goal-lane:first-child {
		border-top: 0;
	}
	.label-col {
		min-width: 0;
		padding-right: 10px;
	}
	.lane-title {
		display: flex;
		width: 100%;
		min-height: 36px;
		align-items: center;
		gap: 8px;
		border-radius: 6px;
		text-align: left;
		font-size: 0.8125rem;
		font-weight: 600;
		color: hsl(var(--foreground));
	}
	button.lane-title:hover {
		text-decoration: underline;
	}
	.lane-title.sel {
		color: hsl(var(--accent));
	}
	.goal-lane .lane-title {
		font-size: 0.875rem;
		font-weight: 700;
	}
	.lane-title.group {
		font-size: 0.6875rem;
		font-weight: 700;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: hsl(var(--muted-foreground));
	}
	.lane .track {
		height: 100%;
		min-height: 40px;
	}
	.goal-date {
		position: absolute;
		top: 6px;
		bottom: 6px;
		border-left: 2px dashed hsl(var(--accent) / 0.7);
	}
	.goal-date-label {
		position: absolute;
		top: -2px;
		left: 6px;
		font-size: 0.6875rem;
		font-weight: 600;
		white-space: nowrap;
		color: hsl(var(--accent));
	}
	.span-bar {
		position: absolute;
		top: 50%;
		height: 12px;
		margin-top: -6px;
		border-radius: 6px;
		border: 1px solid hsl(var(--border-strong) / 0.6);
		background: hsl(var(--muted));
	}
	.ms {
		position: absolute;
		top: 50%;
		width: 14px;
		height: 14px;
		margin: -7px 0 0 -7px;
		transform: rotate(45deg);
		border: 2px solid hsl(var(--info));
		background: hsl(var(--background));
	}
	.ms.done {
		background: hsl(var(--info));
	}
	.ms.sel {
		outline: 2px solid hsl(var(--accent));
		outline-offset: 2px;
	}
	.ms-label {
		position: absolute;
		top: 50%;
		max-width: 150px;
		margin-top: 9px;
		padding-left: 10px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.6875rem;
		color: hsl(var(--info));
	}
	.dot {
		position: absolute;
		top: 50%;
		width: 11px;
		height: 11px;
		margin: -5.5px 0 0 -5.5px;
		border-radius: 999px;
		border: 2px solid hsl(var(--foreground) / 0.7);
		background: hsl(var(--background));
	}
	.dot.bucket-done {
		border-color: hsl(var(--success));
		background: hsl(var(--success));
	}
	.dot.bucket-doing {
		border-color: hsl(var(--info));
	}
	.dot.bucket-blocked,
	.dot.late {
		border-color: hsl(var(--destructive));
	}
	.dot.sel {
		outline: 2px solid hsl(var(--accent));
		outline-offset: 2px;
	}
	.dot:hover,
	.ms:hover {
		scale: 1.25;
	}
	.note {
		position: absolute;
		right: 0;
		top: 50%;
		transform: translateY(-50%);
		border-radius: 4px;
		background: hsl(var(--card));
		padding-left: 8px;
		font-size: 0.6875rem;
		color: hsl(var(--muted-foreground));
		white-space: nowrap;
	}
</style>
