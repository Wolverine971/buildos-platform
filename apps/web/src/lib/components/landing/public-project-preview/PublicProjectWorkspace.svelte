<!-- apps/web/src/lib/components/landing/public-project-preview/PublicProjectWorkspace.svelte -->
<script lang="ts">
	import { START_HERE_DOCUMENT_TYPE_KEY } from '@buildos/shared-agent-ops/ontology/start-here';
	import { normalizeTaskStateInput } from '@buildos/shared-agent-ops/ontology/task-state';
	import {
		Activity,
		AlertTriangle,
		BookOpen,
		Calendar,
		ChevronRight,
		Compass,
		FileText,
		Flag,
		LayoutDashboard,
		ListChecks,
		Network,
		Target,
		Users,
		Workflow
	} from '$lib/icons/lucide';
	import { handleRovingTabKeydown } from '$lib/components/project/v2/board-a11y';
	import TaskKanbanBoard from '$lib/components/project/v2/TaskKanbanBoard.svelte';
	import Modal from '$lib/components/ui/Modal.svelte';
	import ProjectProgressOverview from '$lib/components/project/ProjectProgressOverview.svelte';
	import { createCompleteProjectTasksCoverage } from '$lib/utils/project-task-board';
	import PublicDocsTree from './PublicDocsTree.svelte';
	import PublicProjectGraphPanel from './PublicProjectGraphPanel.svelte';
	import PublicProjectHeader from './PublicProjectHeader.svelte';
	import PublicPulseStrip from './PublicPulseStrip.svelte';
	import {
		getCommander,
		type PublicProjectInfo,
		type PublicProjectSource,
		type ViewportMode
	} from './lib/public-project-types';

	let {
		project,
		source,
		viewport
	}: {
		project: PublicProjectInfo;
		source: PublicProjectSource;
		viewport: ViewportMode;
	} = $props();

	const tabs = [
		{ label: 'Overview', icon: LayoutDashboard },
		{ label: 'Tasks', icon: ListChecks },
		{ label: 'Docs', icon: FileText },
		{ label: 'Activity', icon: Activity },
		{ label: 'People', icon: Users }
	] as const;
	type Tab = (typeof tabs)[number]['label'];
	let activeTab = $state<Tab>('Overview');
	const id = $props.id();

	type RecordSummary = {
		id: string;
		title: string;
		kind: string;
		description?: string | null;
		state?: string | null;
		date?: string | null;
	};
	let detail = $state.raw<RecordSummary | null>(null);
	let showGraph = $state(false);
	const tasks = $derived(
		(source.tasks ?? []).map((task) => ({
			...task,
			state_key: normalizeTaskStateInput(task.state_key) ?? 'todo'
		}))
	);
	const coverage = $derived(createCompleteProjectTasksCoverage(tasks));
	const startHere = $derived(
		source.documents?.find((doc) => doc.type_key === START_HERE_DOCUMENT_TYPE_KEY)
	);
	const lead = $derived(getCommander(project.id, project.props));

	const goals = $derived(
		(source.goals ?? []).map((goal) => ({
			id: goal.id,
			kind: 'Goal',
			title: goal.name,
			description: goal.description,
			state: goal.state_key,
			date: goal.target_date
		}))
	);
	const plans = $derived(
		(source.plans ?? []).map((plan) => ({
			id: plan.id,
			kind: 'Plan',
			title: plan.name,
			description: plan.description,
			state: plan.state_key
		}))
	);
	const milestones = $derived(
		(source.milestones ?? []).map((milestone) => ({
			id: milestone.id,
			kind: 'Milestone',
			title: milestone.title,
			description: milestone.description,
			state: milestone.state_key,
			date: milestone.due_at
		}))
	);
	const risks = $derived(
		(source.risks ?? []).map((risk) => ({
			id: risk.id,
			kind: 'Risk',
			title: risk.title,
			description: risk.content,
			state: risk.state_key
		}))
	);
	const events = $derived(
		(source.events ?? []).map((event) => ({
			id: event.id,
			kind: 'Event',
			title: event.title,
			description: event.description,
			state: event.state_key,
			date: event.start_at
		}))
	);

	function focusTab(tab: Tab) {
		document.getElementById(`${id}-tab-${tab}`)?.focus();
	}

	function openTask(taskId: string) {
		const task = tasks.find((item) => item.id === taskId);
		if (task)
			detail = {
				id: task.id,
				kind: 'Task',
				title: task.title,
				description: task.description,
				state: task.state_key,
				date: task.due_at
			};
	}

	function openBrief() {
		if (startHere)
			detail = {
				id: startHere.id,
				title: startHere.title,
				kind: 'Start here',
				description: startHere.description || project.description
			};
	}

	function dateLabel(date: string) {
		return new Date(date).toLocaleDateString(undefined, {
			month: 'short',
			day: 'numeric',
			year: 'numeric'
		});
	}
</script>

{#snippet recordRows(records: RecordSummary[])}
	<ul class="divide-y divide-border/60">
		{#each records as record (record.id)}
			<li>
				<button
					type="button"
					class="flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-muted/50 focus-visible:outline-ring"
					onclick={() => (detail = record)}
				>
					<span class="min-w-0 flex-1 text-sm">{record.title}</span>
					{#if record.state}<span class="text-xs capitalize text-muted-foreground"
							>{record.state.replaceAll('_', ' ')}</span
						>{/if}
					<ChevronRight class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
				</button>
			</li>
		{/each}
	</ul>
{/snippet}

{#snippet recordGroup(label: string, icon: typeof Target, records: RecordSummary[], empty: string)}
	{@const Icon = icon}
	<section class="min-w-0">
		<h4 class="flex items-center gap-2 border-b border-border pb-2 text-sm font-medium">
			<Icon class="h-4 w-4 text-muted-foreground" />{label}
			<span class="ml-auto font-mono text-xs text-muted-foreground">{records.length}</span>
		</h4>
		{#if records.length}
			{@render recordRows(records.slice(0, 5))}
			{#if records.length > 5}
				<details>
					<summary class="cursor-pointer px-2 py-2 text-xs font-medium"
						>Show {records.length - 5} more</summary
					>{@render recordRows(records.slice(5))}
				</details>
			{/if}
		{:else}
			<p class="py-3 text-sm text-muted-foreground">{empty}</p>
		{/if}
	</section>
{/snippet}

<PublicProjectHeader {project} {viewport}>
	{#snippet actions()}
		<div class="flex shrink-0 items-center">
			{#if startHere}
				<button
					type="button"
					class="header-action"
					aria-label="Open project brief"
					title="Open project brief"
					onclick={openBrief}
				>
					<BookOpen class="h-4 w-4" /><span class={{ hidden: viewport === 'mobile' }}
						>Brief</span
					>
				</button>
			{/if}
			<button
				type="button"
				class="header-action"
				aria-label="Open project graph"
				title="Open project graph"
				onclick={() => (showGraph = true)}
			>
				<Network class="h-4 w-4" /><span class={{ hidden: viewport === 'mobile' }}
					>Graph</span
				>
			</button>
		</div>
	{/snippet}
</PublicProjectHeader>

<div
	class="flex overflow-x-auto border-y border-border bg-card px-1"
	role="tablist"
	aria-label="Project workspace views"
>
	{#each tabs as tab, index (tab.label)}
		<button
			type="button"
			role="tab"
			id="{id}-tab-{tab.label}"
			aria-controls="{id}-panel"
			aria-selected={activeTab === tab.label}
			tabindex={activeTab === tab.label ? 0 : -1}
			onclick={() => (activeTab = tab.label)}
			onkeydown={(e) =>
				handleRovingTabKeydown(
					e,
					index,
					tabs.length,
					(i) => (activeTab = tabs[i]!.label),
					(i) => focusTab(tabs[i]!.label)
				)}
			class={[
				'inline-flex min-h-11 shrink-0 items-center gap-2 border-b-2 px-2 text-sm font-medium focus-visible:outline-ring',
				viewport === 'desktop' && 'sm:px-3',
				activeTab === tab.label
					? 'border-accent text-foreground'
					: 'border-transparent text-muted-foreground hover:text-foreground'
			]}
		>
			{#if viewport === 'desktop'}<tab.icon class="h-4 w-4" />{/if}
			{tab.label}
		</button>
	{/each}
</div>

<div
	id="{id}-panel"
	role="tabpanel"
	aria-labelledby="{id}-tab-{activeTab}"
	tabindex="0"
	class="min-w-0 space-y-5 p-3 sm:p-4"
>
	{#if activeTab === 'Overview'}
		{#if startHere || project.next_step_short}
			<section class="space-y-2 rounded-xl border border-border bg-card px-3 py-3 shadow-ink">
				<h4 class="flex items-center gap-2 text-sm font-medium">
					<Compass class="h-4 w-4 text-muted-foreground" />Start here
				</h4>
				{#if startHere}<button
						type="button"
						class="block text-left text-sm font-medium underline-offset-2 hover:underline"
						onclick={openBrief}>{startHere.title}</button
					>{/if}
				{#if project.next_step_short}<p class="text-sm">
						<span class="mr-1 text-muted-foreground">Next step</span>
						{project.next_step_short}
					</p>{/if}
			</section>
		{/if}
		<ProjectProgressOverview
			{project}
			tasksCoverage={coverage}
			milestones={source.milestones ?? []}
			risks={source.risks ?? []}
			onOpenTasks={() => {
				activeTab = 'Tasks';
				focusTab('Tasks');
			}}
			onOpenMilestone={(milestoneId) =>
				(detail = milestones.find((milestone) => milestone.id === milestoneId) ?? null)}
		/>
		<div
			class={[
				'grid gap-5',
				viewport === 'desktop' && 'md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]'
			]}
		>
			<section class="min-w-0 space-y-4">
				<h4 class="text-base font-medium">Direction</h4>
				{@render recordGroup('Goals', Target, goals, 'No goals yet.')}
				{@render recordGroup('Plans', Workflow, plans, 'No plans yet.')}
			</section>
			<div class="min-w-0 space-y-4">
				{@render recordGroup('Milestones', Flag, milestones, 'No milestones yet.')}
				{@render recordGroup('Risks', AlertTriangle, risks, 'No risks listed.')}
			</div>
		</div>
	{:else if activeTab === 'Tasks'}
		<TaskKanbanBoard
			projectId={project.id}
			{tasks}
			tasksCoverage={coverage}
			canEdit={false}
			publicPreview
			onEditTask={openTask}
		/>
	{:else if activeTab === 'Docs'}
		<PublicDocsTree documents={source.documents ?? []} docStructure={project.doc_structure} />
	{:else if activeTab === 'Activity'}
		<PublicPulseStrip {source} {viewport} />
		{#if events.length}{@render recordGroup('Events', Calendar, events, '')}{/if}
	{:else}
		<h4 class="flex items-center gap-2 border-b border-border pb-2 text-sm font-medium">
			<Users class="h-4 w-4 text-muted-foreground" />People
		</h4>
		{#if lead}
			<div>
				<p class="text-sm font-medium">{lead}</p>
				<p class="text-xs text-muted-foreground">Project lead</p>
			</div>
		{:else}
			<p class="text-sm text-muted-foreground">
				No people are listed in this public example.
			</p>
		{/if}
	{/if}
</div>

{#if showGraph}
	<Modal isOpen title="Project graph" size="xl" onClose={() => (showGraph = false)}>
		<PublicProjectGraphPanel {source} />
	</Modal>
{/if}

{#if detail}
	<Modal isOpen title={detail.title} onClose={() => (detail = null)}>
		<div class="space-y-3 px-4 py-4">
			<p class="text-xs text-muted-foreground">
				{detail.kind}{#if detail.state}
					· <span class="capitalize">{detail.state.replaceAll('_', ' ')}</span>{/if}
			</p>
			{#if detail.description}<p class="whitespace-pre-line text-sm">
					{detail.description}
				</p>{/if}
			{#if detail.kind === 'Start here' && project.next_step_short}
				<p class="text-sm">
					<span class="mr-1 text-muted-foreground">Next step</span
					>{project.next_step_short}
				</p>
			{/if}
			{#if detail.date}<p class="text-sm text-muted-foreground">
					{detail.kind === 'Event' ? 'Starts' : 'Due'}
					{dateLabel(detail.date)}
				</p>{/if}
		</div>
	</Modal>
{/if}

<style lang="postcss">
	.header-action {
		@apply inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg px-2 text-sm font-medium text-muted-foreground hover:bg-muted/50 hover:text-foreground focus-visible:outline-ring;
	}
</style>
