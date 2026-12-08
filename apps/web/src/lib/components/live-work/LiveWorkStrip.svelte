<!-- apps/web/src/lib/components/live-work/LiveWorkStrip.svelte -->
<!--
	The "right now" line above the project tiles: how many agents are working, how
	many need you, and who else is around. It names things only while there are few
	of them (one agent, one person, one project that needs you); on a busy day it is
	counts only, and on a quiet one it is not there at all.

	The agents part is a button: it opens a list of every agent working right now,
	each once however many projects it is in ("Phil's Claude in 2 projects"), with
	what it is doing and a button that opens what it did: the first zoom step down
	from the Projects page. The tiles' dots are the same list for one project.
-->
<script lang="ts">
	import './live-work.css';
	import { resolve } from '$app/paths';
	import { slide } from 'svelte/transition';
	import { ChevronDown } from '$lib/icons/lucide';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { agoShort, type LiveAgent, type LiveWork } from './live-work.svelte';
	import { openLiveWorkCard } from './open-live-work';

	let {
		live,
		projectName
	}: {
		live: LiveWork;
		projectName: (projectId: string) => string | null;
	} = $props();

	let open = $state(false);

	const totals = $derived(live.totals);
	const agents = $derived(live.agents);
	const projects = $derived(Object.entries(live.payload?.projects ?? {}));
	const needs = $derived(projects.filter(([, project]) => project.needsYou > 0));
	const withPeople = $derived(projects.filter(([, project]) => project.people.length > 0));
	// Your own work that belongs to no project: "Writing your daily brief".
	const personal = $derived(live.payload?.personal ?? []);
	const visible = $derived(agents.length + totals.needsYou + totals.people + personal.length > 0);
	// Nothing to list once the last agent stops: fold the list away.
	$effect(() => {
		if (agents.length === 0) open = false;
	});

	function firstName(name: string): string {
		return name.trim().split(/\s+/)[0] || 'Someone';
	}

	/** "in The Cadre", "in The Cadre and Radar", "in 3 projects". */
	function where(agent: LiveAgent): string {
		const names = agent.projectIds.map((id) => projectName(id)).filter(Boolean) as string[];
		if (names.length === 0) return '';
		if (names.length === 1) return `in ${names[0]}`;
		if (names.length === 2) return `in ${names[0]} and ${names[1]}`;
		return `in ${names.length} projects`;
	}

	/** "in 2 projects" on the closed line, where there is less room. */
	function whereShort(agent: LiveAgent): string {
		if (agent.projectIds.length > 1) return `in ${agent.projectIds.length} projects`;
		return where(agent);
	}

	function openAgent(agent: LiveAgent) {
		openLiveWorkCard(
			agent.card,
			agent.projectIds.map((id) => ({ id, name: projectName(id) ?? 'Project' }))
		);
	}

	const peopleLine = $derived.by(() => {
		if (totals.people === 0) return null;
		if (totals.people === 1 && withPeople.length === 1) {
			const [projectId, project] = withPeople[0]!;
			const name = projectName(projectId);
			const who = firstName(project.people[0]!.name);
			return name ? `${who} is in ${name}` : `${who} is here`;
		}
		return `${totals.people} people here`;
	});
</script>

{#if visible}
	<div class="strip">
		<p class="line" aria-live="polite">
			{#if totals.working > 0}
				<button
					type="button"
					class="part toggle"
					aria-expanded={open}
					aria-controls="live-agents"
					onclick={() => (open = !open)}
				>
					<i class="live-dot"></i>
					<strong
						>{totals.working}
						{totals.working === 1 ? 'agent' : 'agents'} working</strong
					>
					{#if agents.length === 1}
						<span class="name"
							>{agents[0]!.card.who}{#if whereShort(agents[0]!)}<span
									class="muted">{` ${whereShort(agents[0]!)}`}</span
								>{/if}</span
						>
					{/if}
					<span class="hint">{open ? 'Hide' : 'See who and what'}</span>
					<ChevronDown class="chev h-4 w-4" aria-hidden="true" />
				</button>
			{/if}
			{#if personal.length > 0}
				<span class="part">
					<i class="live-dot"></i>
					{personal.length === 1
						? personal[0]!.who
						: `${personal.length} of your own jobs running`}
				</span>
			{/if}
			{#if totals.needsYou > 0}
				<span class="part">
					{#if needs.length === 1}
						<a class="need" href={resolve('/projects/[id]', { id: needs[0]![0] })}>
							{totals.needsYou}
							{totals.needsYou === 1 ? 'needs' : 'need'} you{#if projectName(needs[0]![0])}<span
									class="font-normal">{` in ${projectName(needs[0]![0])}`}</span
								>{/if}
						</a>
					{:else if agents.length > 0}
						<button
							type="button"
							class="need"
							aria-controls="live-agents"
							onclick={() => (open = true)}>{totals.needsYou} need you</button
						>
					{:else}
						<strong>{totals.needsYou} need you</strong>
					{/if}
				</span>
			{/if}
			{#if peopleLine}
				<span class="part">{peopleLine}</span>
			{/if}
		</p>
		{#if open && agents.length > 0}
			<ul id="live-agents" class="agents" transition:slide={{ duration: 180 }}>
				{#each agents as agent (agent.key)}
					<li class="agent" {@attach staggerIn()}>
						<span
							class="bot"
							class:need={agent.needsYou}
							class:wait={agent.card.state !== 'working' && !agent.needsYou}
							aria-hidden="true"
							><i class="live-dot" class:still={agent.card.state !== 'working'}
							></i></span
						>
						<div class="min-w-0">
							<p class="who">{agent.card.who}</p>
							{#if agent.card.said}
								<p class="said" title={agent.card.said}>“{agent.card.said}”</p>
							{/if}
							<p class="doing">
								{agent.card.doing}{#if where(agent)}{` · ${where(agent)}`}{/if}
							</p>
						</div>
						<span class="when">{agoShort(agent.card.lastSeenAt, live.now)}</span>
						{#if agent.card.open}
							<button
								type="button"
								class="open pressable"
								class:go={agent.needsYou}
								onclick={() => openAgent(agent)}
							>
								{agent.needsYou ? 'Review' : 'See what it did'}
								<span class="sr-only">: {agent.card.who}</span>
							</button>
						{:else}
							<span></span>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</div>
{/if}

<style>
	.strip {
		border-radius: 10px;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
		font-size: 13px;
		color: hsl(var(--foreground));
	}
	.line {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 0;
		min-height: 36px;
		padding: 6px 12px;
	}
	.part {
		display: inline-flex;
		align-items: center;
		gap: 8px;
	}
	.part + .part::before {
		content: '·';
		margin: 0 10px;
		color: hsl(var(--border-strong));
	}
	.toggle {
		min-height: 32px;
		padding: 0 6px;
		margin: 0 -6px;
		border-radius: 8px;
		color: hsl(var(--foreground));
		text-align: left;
	}
	.toggle:hover {
		background: hsl(var(--muted) / 0.6);
	}
	.toggle :global(.chev) {
		color: hsl(var(--muted-foreground));
		transition: transform 160ms ease;
	}
	.toggle[aria-expanded='true'] :global(.chev) {
		transform: rotate(180deg);
	}
	.name {
		font-weight: 500;
	}
	.muted,
	.hint {
		color: hsl(var(--muted-foreground));
	}
	.hint {
		font-size: 12px;
	}
	strong {
		font-weight: 600;
	}
	.need {
		font-weight: 600;
		color: hsl(var(--accent));
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.agents {
		display: grid;
		margin: 0;
		padding: 0 12px 6px;
		list-style: none;
		border-top: 1px solid hsl(var(--border));
	}
	.agent {
		display: grid;
		grid-template-columns: 24px minmax(0, 1fr) auto auto;
		align-items: center;
		gap: 12px;
		padding: 9px 0;
	}
	.agent + .agent {
		border-top: 1px solid hsl(var(--border));
	}
	.who {
		font-size: 14px;
		font-weight: 600;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.said,
	.doing {
		font-size: 12.5px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.doing {
		color: hsl(var(--muted-foreground));
	}
	.bot {
		display: grid;
		place-items: center;
		width: 24px;
		height: 24px;
		border-radius: 7px;
		border: 1.5px solid hsl(var(--accent));
	}
	.bot.need {
		background: hsl(var(--accent));
	}
	.bot.need .live-dot {
		background: hsl(var(--accent-foreground));
	}
	.bot.wait {
		border-color: hsl(var(--border-strong));
	}
	.bot.wait .live-dot {
		background: hsl(var(--border-strong));
	}
	.when {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 11px;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		color: hsl(var(--muted-foreground));
	}
	.open {
		min-height: 32px;
		padding: 0 12px;
		border-radius: 8px;
		border: 1px solid hsl(var(--border-strong) / 0.7);
		background: hsl(var(--background));
		color: hsl(var(--foreground));
		font-size: 12.5px;
		font-weight: 500;
		white-space: nowrap;
	}
	.open.go {
		border-color: transparent;
		background: hsl(var(--accent));
		color: hsl(var(--accent-foreground));
	}
	.toggle:focus-visible,
	.open:focus-visible,
	.need:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
	}
	@media (max-width: 560px) {
		.hint {
			display: none;
		}
		.agent {
			grid-template-columns: 24px minmax(0, 1fr) auto;
		}
		.agent .when {
			display: none;
		}
	}
	@media (pointer: coarse) {
		.toggle,
		.open {
			min-height: 40px;
		}
	}
</style>
