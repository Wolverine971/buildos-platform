<!-- apps/web/src/lib/components/live-work/AgentSessionView.svelte -->
<!--
	One outside agent (Claude Code, Codex, ...) in one project: the zoom level under its
	line on the live panel. A plain summary and a timeline of reading vs changing, what
	it says it is doing (your own agents only), then what it read and changed, in order,
	each item a link into the project. A teammate's agent shows the same minus what it
	said. Earlier sessions from the last day fold below. Reads
	/api/live-work/agent-session and keeps reading while the agent is working.
-->
<script lang="ts">
	import './live-work.css';
	import { resolve } from '$app/paths';
	import type { AgentSession, AgentSessionPayload } from '$lib/types/agent-session';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { agoShort } from './live-work.svelte';

	let {
		projectId,
		agentId,
		onNavigate
	}: {
		projectId: string;
		agentId: string;
		/** A link inside the view was followed (the dialog closes). */
		onNavigate?: () => void;
	} = $props();

	/** Item kinds the project page opens in place. */
	const OPENABLE = new Set([
		'task',
		'plan',
		'goal',
		'note',
		'document',
		'milestone',
		'risk',
		'event'
	]);
	const LIVE_POLL_MS = 10_000;

	let session = $state.raw<AgentSessionPayload | null>(null);
	let failed = $state(false);
	let now = $state(Date.now());
	let showEarlier = $state(false);

	$effect(() => {
		const url = `/api/live-work/agent-session?project=${encodeURIComponent(projectId)}&agent=${encodeURIComponent(agentId)}`;
		let stopped = false;
		let timer: ReturnType<typeof setTimeout> | null = null;
		const controller = new AbortController();
		async function read() {
			try {
				const response = await fetch(url, { signal: controller.signal });
				const body = await response.json().catch(() => null);
				if (stopped) return;
				if (response.ok && body?.success) {
					session = body.data.session as AgentSessionPayload;
					failed = false;
				} else if (!session) {
					failed = true;
				}
				now = Date.now();
			} catch {
				if (!stopped && !session) failed = true;
			}
			if (!stopped && session?.live) timer = setTimeout(read, LIVE_POLL_MS);
		}
		void read();
		return () => {
			stopped = true;
			controller.abort();
			if (timer) clearTimeout(timer);
		};
	});

	const newest = $derived(session?.sessions[0] ?? null);
	const earlier = $derived(session?.sessions.slice(1) ?? []);
	/** "Your Claude" stays "Claude"; a teammate's reads "Phil’s Claude". */
	const who = $derived.by(() => {
		if (!session) return '';
		if (session.owner.mine) return session.agent.name;
		const first = session.owner.name.split(/\s+/)[0] || session.owner.name;
		return `${first}’s ${session.agent.name}`;
	});
	const ownerFirst = $derived(
		session ? session.owner.name.split(/\s+/)[0] || session.owner.name : ''
	);
	const tallest = $derived(Math.max(1, ...(newest?.beats ?? []).map((beat) => beat.reads)));

	function plural(count: number, one: string, many: string): string {
		return `${count} ${count === 1 ? one : many}`;
	}

	/** "Mostly reading: 116 reads and 2 changes." */
	function summary(item: AgentSession): string {
		const reads = plural(item.reads, 'read', 'reads');
		if (item.changes === 0) return `Only reading so far: ${reads}, nothing changed.`;
		const changes = plural(item.changes, 'change', 'changes');
		if (item.reads >= item.changes * 5) return `Mostly reading: ${reads} and ${changes}.`;
		return `${changes} and ${reads}.`;
	}

	const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
	const day = new Intl.DateTimeFormat(undefined, { weekday: 'short' });

	function time(at: string): string {
		return clock.format(new Date(at));
	}

	function span(item: AgentSession): string {
		const start = new Date(item.startedAt);
		const sameDay = start.toDateString() === new Date(now).toDateString();
		const from = `${sameDay ? '' : `${day.format(start)} `}${time(item.startedAt)}`;
		const minutes = Math.max(
			1,
			Math.round((Date.parse(item.endedAt) - start.getTime()) / 60_000)
		);
		return item.calls <= 1 ? from : `${from} to ${time(item.endedAt)} · ${minutes} min`;
	}

	function callCount(item: AgentSession): string {
		if (item.calls === 0) return 'status only';
		return `${item.calls} ${item.calls === 1 ? 'call' : 'calls'}`;
	}

	function itemHref(type: string, id: string): string {
		return `${resolve('/projects/[id]', { id: projectId })}?entity=${encodeURIComponent(type)}&entity_id=${encodeURIComponent(id)}`;
	}
</script>

{#snippet timeline(item: AgentSession)}
	{#if item.counts.length > 0 || item.failed > 0}
		<div class="counts">
			{#each item.counts as line (line)}
				<span class="count">{line}</span>
			{/each}
			{#if item.failed > 0}
				<span class="count warn"
					>{item.failed} {item.failed === 1 ? 'call' : 'calls'} failed</span
				>
			{/if}
		</div>
	{/if}
	<ol class="steps">
		{#each item.steps as step (step.id)}
			<li
				class="step"
				class:said={step.kind === 'status'}
				class:read={step.kind === 'read'}
				{@attach staggerIn()}
			>
				<span class="tm">{time(step.at)}</span>
				<div class="min-w-0">
					{#if step.kind === 'status'}
						<p class="text">Said: “{step.text}”</p>
					{:else}
						<p class="text">{step.text}</p>
						{#if step.items.length + step.more > 1}
							<p class="items">
								{#each step.items as entry, index (`${entry.type}:${entry.id}`)}{index >
									0
										? ', '
										: ''}{#if !step.gone && OPENABLE.has(entry.type)}<a
											href={itemHref(entry.type, entry.id)}
											onclick={() => onNavigate?.()}
											>{entry.title ?? 'Untitled'}</a
										>{:else}<span>{entry.title ?? 'Untitled'}</span
										>{/if}{/each}{step.more > 0 ? ` and ${step.more} more` : ''}
							</p>
						{:else if step.items.length === 1 && !step.gone && OPENABLE.has(step.items[0]!.type)}
							<p class="items">
								<a
									href={itemHref(step.items[0]!.type, step.items[0]!.id)}
									onclick={() => onNavigate?.()}>Open</a
								>
							</p>
						{/if}
					{/if}
				</div>
			</li>
		{/each}
	</ol>
{/snippet}

<div class="view">
	{#if failed}
		<p class="py-6 text-sm text-muted-foreground">
			Couldn’t load this agent’s work. Close this and try again.
		</p>
	{:else if !session}
		<p class="py-6 text-sm text-muted-foreground">Loading…</p>
	{:else}
		<header class="head">
			<span class="mark" aria-hidden="true">{session.agent.name.charAt(0).toUpperCase()}</span
			>
			<div class="min-w-0">
				<p class="name">{who} in {session.project.name}</p>
				<p class="sub">
					{#if session.live}<i class="live-dot"></i>{/if}
					<span
						>{session.agent.where ?? 'Connected agent'} · {session.live
							? 'working'
							: session.lastCallAt
								? `last seen ${agoShort(session.lastCallAt, now)}`
								: 'nothing in the last day'}</span
					>
				</p>
			</div>
			<a
				class="go"
				href={resolve('/projects/[id]', { id: session.project.id })}
				onclick={() => onNavigate?.()}>Go to project</a
			>
		</header>

		{#if session.said && !session.said.done && session.live}
			<div class="now">
				<p class="micro-label text-muted-foreground">Says it’s doing</p>
				<p class="line">“{session.said.text}”</p>
				<p class="hint">{agoShort(session.said.at, now)}</p>
			</div>
		{/if}

		{#if newest && newest.beats.length > 1}
			<section class="glance" aria-label="Reading and changing over this session">
				<p class="sum">{summary(newest)}</p>
				<div class="beats" aria-hidden="true">
					{#each newest.beats as beat, index (index)}
						<span
							class="beat"
							class:change={beat.changes > 0}
							class:empty={beat.reads + beat.changes === 0}
							style:height="{beat.changes > 0
								? 100
								: Math.max(8, (beat.reads / tallest) * 70)}%"
						></span>
					{/each}
				</div>
				<p class="ends">
					<span>{time(newest.startedAt)}</span>
					<span class="key"
						><i class="sw"></i>reading <i class="sw change"></i>changed something</span
					>
					<span>{session.live ? 'now' : time(newest.endedAt)}</span>
				</p>
			</section>
		{/if}

		{#if !newest}
			<p class="py-4 text-sm text-muted-foreground">
				No calls from {who} in this project in the last day.
			</p>
		{:else}
			<section class="block">
				<p class="micro-label text-muted-foreground">
					{session.live ? 'This session' : 'Latest session'} · {span(newest)} · {callCount(
						newest
					)}
				</p>
				{@render timeline(newest)}
			</section>
			{#if earlier.length > 0}
				<section class="block">
					<button
						type="button"
						class="more"
						aria-expanded={showEarlier}
						onclick={() => (showEarlier = !showEarlier)}
					>
						{showEarlier ? 'Hide' : 'Show'}
						{earlier.length} earlier {earlier.length === 1 ? 'session' : 'sessions'} from
						the last day
					</button>
					{#if showEarlier}
						{#each earlier as item (item.id)}
							<p class="micro-label pt-4 text-muted-foreground">
								{span(item)} · {callCount(item)}
							</p>
							{@render timeline(item)}
						{/each}
					{/if}
				</section>
			{/if}
		{/if}

		{#if !session.owner.mine}
			<p class="tip">
				You see what {who} read and changed in this project. What {ownerFirst} asks it to do
				stays private to {ownerFirst}.
			</p>
		{:else if !session.said}
			<p class="tip">
				Only what {session.agent.name} does in BuildOS shows here. Ask it to report its status
				to BuildOS while it works, and you’ll see a line about its work outside BuildOS too.
			</p>
		{/if}
	{/if}
</div>

<style>
	.view {
		display: grid;
		gap: 14px;
		padding: 4px 2px 8px;
	}
	.head {
		display: grid;
		grid-template-columns: 40px minmax(0, 1fr) auto;
		align-items: center;
		gap: 12px;
	}
	.mark {
		display: grid;
		place-items: center;
		width: 40px;
		height: 40px;
		border-radius: 10px;
		border: 2px solid hsl(var(--accent));
		color: hsl(var(--accent));
		font-weight: 700;
	}
	.name {
		font-size: 17px;
		font-weight: 600;
		color: hsl(var(--foreground));
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.sub {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 13px;
		color: hsl(var(--muted-foreground));
	}
	.go,
	.items a {
		color: hsl(var(--foreground));
		text-decoration: underline;
		text-decoration-color: hsl(var(--border-strong));
		text-underline-offset: 3px;
	}
	.go {
		display: inline-flex;
		align-items: center;
		min-height: 36px;
		padding: 0 10px;
		border-radius: 8px;
		border: 1px solid hsl(var(--border));
		font-size: 13px;
		font-weight: 500;
		text-decoration: none;
		white-space: nowrap;
	}
	.go:focus-visible,
	.items a:focus-visible,
	.more:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
		border-radius: 6px;
	}
	.now {
		padding: 10px 12px;
		border-radius: 10px;
		border: 1px solid hsl(var(--accent) / 0.4);
		background: hsl(var(--accent) / 0.06);
	}
	.now .line {
		font-size: 15px;
		color: hsl(var(--foreground));
	}
	.hint {
		font-size: 12px;
		color: hsl(var(--muted-foreground));
	}
	.glance {
		display: grid;
		gap: 8px;
		padding: 12px;
		border-radius: 10px;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--background));
	}
	.sum {
		font-size: 14px;
		color: hsl(var(--foreground));
	}
	.beats {
		display: flex;
		align-items: flex-end;
		gap: 2px;
		height: 40px;
	}
	.beat {
		flex: 1;
		min-width: 2px;
		border-radius: 2px;
		background: hsl(var(--muted-foreground) / 0.45);
	}
	.beat.empty {
		height: 2px !important;
		background: hsl(var(--border));
	}
	.beat.change {
		background: hsl(var(--accent));
	}
	.ends {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 11px;
		color: hsl(var(--muted-foreground));
		font-variant-numeric: tabular-nums;
	}
	.key {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-family: inherit;
	}
	.sw {
		display: inline-block;
		width: 8px;
		height: 8px;
		border-radius: 2px;
		background: hsl(var(--muted-foreground) / 0.45);
	}
	.sw.change {
		margin-left: 8px;
		background: hsl(var(--accent));
	}
	.counts {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin: 6px 0 12px;
	}
	.count {
		padding: 3px 10px;
		border-radius: 99px;
		border: 1px solid hsl(var(--border));
		font-size: 12.5px;
		color: hsl(var(--foreground));
		font-variant-numeric: tabular-nums;
	}
	.count.warn {
		border-color: hsl(var(--warning) / 0.6);
		color: hsl(var(--warning));
	}
	.steps {
		display: grid;
		margin: 0;
		padding: 0 0 0 4px;
		list-style: none;
		border-left: 2px solid hsl(var(--border));
	}
	.step {
		position: relative;
		display: grid;
		grid-template-columns: 64px minmax(0, 1fr);
		gap: 8px;
		padding: 0 0 12px 14px;
	}
	.step::before {
		content: '';
		position: absolute;
		left: -7px;
		top: 5px;
		width: 10px;
		height: 10px;
		border-radius: 99px;
		border: 2px solid hsl(var(--border-strong));
		background: hsl(var(--card));
	}
	.step.said::before {
		border-color: hsl(var(--accent));
	}
	.tm {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 11.5px;
		color: hsl(var(--muted-foreground));
		font-variant-numeric: tabular-nums;
		padding-top: 2px;
	}
	.text {
		font-size: 14px;
		color: hsl(var(--foreground));
	}
	.step.read .text {
		color: hsl(var(--muted-foreground));
		font-size: 13px;
	}
	.step.read::before {
		width: 8px;
		height: 8px;
		left: -6px;
		top: 6px;
	}
	.step.said .text {
		color: hsl(var(--accent));
	}
	.items {
		font-size: 13px;
		color: hsl(var(--muted-foreground));
		overflow-wrap: anywhere;
	}
	.more {
		min-height: 36px;
		padding: 0;
		font-size: 13px;
		font-weight: 500;
		color: hsl(var(--foreground));
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.tip {
		font-size: 12.5px;
		color: hsl(var(--muted-foreground));
		border-top: 1px solid hsl(var(--border));
		padding-top: 10px;
	}
	@media (max-width: 480px) {
		.head {
			grid-template-columns: 40px minmax(0, 1fr);
		}
		.go {
			grid-column: 1 / -1;
			justify-self: start;
		}
	}
</style>
