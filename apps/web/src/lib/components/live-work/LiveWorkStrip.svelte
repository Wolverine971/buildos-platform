<!-- apps/web/src/lib/components/live-work/LiveWorkStrip.svelte -->
<!--
	The "right now" line above the project tiles: how many agents are working, how
	many need you, and who else is around. It names things only while there are few
	of them (one person, one project that needs you); on a busy day it is counts
	only, and on a quiet one it is not there at all. The tiles carry the detail.
	Your own outside agents (Claude Code, Codex) are named while there are one or two,
	and open their session right here: the first zoom step down from the Projects page.
-->
<script lang="ts">
	import './live-work.css';
	import { resolve } from '$app/paths';
	import { isLiveCard, type LiveWork } from './live-work.svelte';
	import { openLiveWorkCard } from './open-live-work';

	let {
		live,
		projectName
	}: {
		live: LiveWork;
		projectName: (projectId: string) => string | null;
	} = $props();

	const totals = $derived(live.totals);
	const projects = $derived(Object.entries(live.payload?.projects ?? {}));
	const needs = $derived(projects.filter(([, project]) => project.needsYou > 0));
	const withPeople = $derived(projects.filter(([, project]) => project.people.length > 0));
	// Your own work that belongs to no project: "Writing your daily brief".
	const personal = $derived(live.payload?.personal ?? []);
	// Your own outside agents working right now, by project.
	const myAgents = $derived(
		projects.flatMap(([, project]) =>
			project.cards.filter(
				(card) =>
					card.kind === 'connected_agent' && card.mine && card.open && isLiveCard(card)
			)
		)
	);
	const visible = $derived(
		totals.working + totals.needsYou + totals.people + personal.length > 0
	);

	function firstName(name: string): string {
		return name.trim().split(/\s+/)[0] || 'Someone';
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
	<p class="strip" aria-live="polite">
		{#if totals.working > 0}
			<span class="part">
				<i class="live-dot"></i>
				<strong>{totals.working} {totals.working === 1 ? 'agent' : 'agents'} working</strong
				>
			</span>
		{/if}
		{#if myAgents.length > 0 && myAgents.length <= 2}
			<span class="part">
				{#each myAgents as card, index (card.id)}{#if index > 0}<span class="and">and</span
						>{/if}<button
						type="button"
						class="agent"
						onclick={() => openLiveWorkCard(card)}
						>{card.runsOn}{#if projectName(card.projectId)}<span
								class="font-normal">{` in ${projectName(card.projectId)}`}</span
							>{/if}</button
					>{/each}
			</span>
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
				{:else}
					<strong>{totals.needsYou} need you</strong>
				{/if}
			</span>
		{/if}
		{#if peopleLine}
			<span class="part">{peopleLine}</span>
		{/if}
	</p>
{/if}

<style>
	.strip {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 0;
		min-height: 36px;
		padding: 6px 12px;
		border-radius: 10px;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
		font-size: 13px;
		color: hsl(var(--foreground));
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
	strong {
		font-weight: 600;
	}
	.need {
		font-weight: 600;
		color: hsl(var(--accent));
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.agent {
		min-height: 28px;
		padding: 0;
		font-weight: 600;
		color: hsl(var(--foreground));
		text-decoration: underline;
		text-decoration-color: hsl(var(--border-strong));
		text-underline-offset: 3px;
	}
	.and {
		margin: 0 6px;
		color: hsl(var(--muted-foreground));
	}
	.agent:focus-visible,
	.need:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
		border-radius: 4px;
	}
</style>
