<!-- apps/web/src/lib/components/landing/HomeTeamStage.svelte -->
<!-- The homepage's shared-project picture, drawn one layer at a time. Your projects sit in the
     middle as a small stack, the shared one on top with the Brainbolt. Level 0 is just you; 1 adds
     your friends; 2 adds your AI apps; 3 adds your friends' AI apps. People are drawn on solid
     lines into the project, AI apps on moving dashed ones. Empty slots show what an invite adds.
     Lines are measured from the boxes, so the same picture works side by side on a laptop and
     stacked on a phone (a container query, so it also fits a half-width column). -->
<script lang="ts">
	import AppIcon from '$lib/components/agent-setup/connect/AppIcon.svelte';
	import BrainboltAnimation from '$lib/components/layout/BrainboltAnimation.svelte';
	import {
		memberLevels,
		SHARED_PROJECT,
		TEAM,
		TEAM_PROJECTS,
		type TeamLevel
	} from './home-team-story';

	let { level = 3 }: { level?: TeamLevel } = $props();

	type Kind = 'person' | 'agents';
	type Line = { key: string; d: string; kind: Kind; shown: boolean };

	let root = $state<HTMLDivElement>();
	let hub = $state<HTMLDivElement>();
	let hubWrap = $state<HTMLDivElement>();
	const cards: Record<string, HTMLDivElement | undefined> = $state({});
	const anchors: Record<string, HTMLElement | undefined> = $state({});
	let geometry = $state<{ key: string; d: string; kind: Kind; member: string }[]>([]);
	let box = $state({ w: 0, h: 0 });

	const lines = $derived<Line[]>(
		geometry.map((line) => {
			const member = TEAM.find((m) => m.id === line.member)!;
			const at = memberLevels(member);
			return { ...line, shown: level >= (line.kind === 'person' ? at.person : at.agents) };
		})
	);

	const people = $derived(TEAM.filter((m) => level >= memberLevels(m).person).length);
	const agents = $derived(
		TEAM.filter((m) => level >= memberLevels(m).agents).reduce((n, m) => n + m.agents.length, 0)
	);
	const summary = $derived(
		[
			people === 1 ? 'Just you' : `${people} people`,
			agents ? `${agents} AI ${agents === 1 ? 'app' : 'apps'}` : null
		]
			.filter(Boolean)
			.join(' · ')
	);

	function measure() {
		if (!root || !hub) return;
		const r = root.getBoundingClientRect();
		const h = hub.getBoundingClientRect();
		// Lines from above stop over the "Your projects" label, not through it.
		const top = (hubWrap ?? hub).getBoundingClientRect().top;
		box = { w: r.width, h: r.height };
		const hx = h.left + h.width / 2;
		const hy = h.top + h.height / 2;
		type Raw = {
			key: string;
			kind: Kind;
			member: string;
			side: 'left' | 'right' | 'above' | 'below';
			sx: number;
			sy: number;
		};
		const raw: Raw[] = [];
		for (const member of TEAM) {
			const card = cards[member.id]?.getBoundingClientRect();
			if (!card) continue;
			for (const kind of ['person', 'agents'] as const) {
				const a = anchors[`${member.id}:${kind}`]?.getBoundingClientRect();
				if (!a) continue;
				const ay = a.top + a.height / 2;
				const ax = a.left + a.width / 2;
				let side: Raw['side'];
				if (card.right <= h.left + 2) side = 'left';
				else if (card.left >= h.right - 2) side = 'right';
				else side = card.top >= hy ? 'below' : 'above';
				const sx = side === 'left' ? card.right : side === 'right' ? card.left : ax;
				const sy = side === 'above' ? card.bottom : side === 'below' ? card.top : ay;
				raw.push({ key: `${member.id}:${kind}`, kind, member: member.id, side, sx, sy });
			}
		}
		// Fan the lines into the project card instead of piling them on one point.
		const next: typeof geometry = [];
		for (const side of ['left', 'right', 'above', 'below'] as const) {
			const group = raw
				.filter((line) => line.side === side)
				.sort((a, b) => (side === 'left' || side === 'right' ? a.sy - b.sy : a.sx - b.sx));
			group.forEach((line, i) => {
				const off = (i - (group.length - 1) / 2) * 16;
				const x1 = line.sx - r.left;
				const y1 = line.sy - r.top;
				let d: string;
				if (side === 'left' || side === 'right') {
					const x2 = (side === 'left' ? h.left : h.right) - r.left;
					const y2 = hy + off - r.top;
					const mx = (x1 + x2) / 2;
					d = `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
				} else {
					const x2 = hx + off - r.left;
					const y2 = (side === 'above' ? top - 4 : h.bottom) - r.top;
					const my = (y1 + y2) / 2;
					d = `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`;
				}
				next.push({ key: line.key, d, kind: line.kind, member: line.member });
			});
		}
		geometry = next;
	}

	$effect(() => {
		if (!root) return;
		measure();
		// Old browsers (and test pages) without a resize watcher keep the first measurement.
		if (typeof ResizeObserver === 'undefined') return;
		const observer = new ResizeObserver(() => measure());
		observer.observe(root);
		return () => observer.disconnect();
	});
</script>

<div class="stage" bind:this={root}>
	<p class="sr-only">
		{summary} in {SHARED_PROJECT.name}.
		{#each TEAM.filter((m) => level >= memberLevels(m).person) as member (member.id)}
			{member.name}{level >= memberLevels(member).agents
				? ' with ' + member.agents.map((a) => a.label).join(' and ')
				: ''}.
		{/each}
	</p>
	<svg class="wires" width={box.w} height={box.h} aria-hidden="true">
		{#each lines as line (line.key)}
			<path
				d={line.d}
				pathLength="1"
				class="wire {line.kind}"
				class:shown={line.shown}
			/>
			{#if line.kind === 'agents'}
				<path d={line.d} class="flow" class:shown={line.shown} />
			{/if}
		{/each}
	</svg>

	<div class="layout" aria-hidden="true">
		{#each TEAM as member, i (member.id)}
			{@const at = memberLevels(member)}
			{@const here = level >= at.person}
			{@const withAgents = level >= at.agents}
			<div
				class="member"
				class:you={member.id === 'you'}
				class:friend={member.id !== 'you'}
				class:f2={i === 2}
				class:off={!here}
				bind:this={cards[member.id]}
			>
				<div class="who">
					<span class="avatar" bind:this={anchors[`${member.id}:person`]}>
						{here ? member.name[0] : '+'}
					</span>
					<span class="min-w-0">
						<b>{here ? member.name : 'Invite a friend'}</b>
						<small>{here ? member.role : 'They join your project'}</small>
					</span>
				</div>
				<ul class="agents" bind:this={anchors[`${member.id}:agents`]}>
					{#if withAgents}
						{#each member.agents as agent, j (agent.label)}
							<li class="chip" style:--delay={`${j * 120}ms`}>
								<AppIcon app={agent.app} size="sm" /><span>{agent.label}</span>
							</li>
						{/each}
					{:else}
						<li class="chip empty">
							+ {member.id === 'you' ? 'Your AI' : here ? 'Their AI' : 'Their AI later'}
						</li>
					{/if}
				</ul>
			</div>
		{/each}

		<div class="hub-wrap" bind:this={hubWrap}>
			<p class="micro-label deck-label">Your projects</p>
			<div class="deck">
				{#each TEAM_PROJECTS.slice(1) as project, i (project.name)}
					<div class="behind b{i + 1}"><span>{project.name}</span></div>
				{/each}
				<div class="hub" bind:this={hub}>
					<BrainboltAnimation size="4.5rem" />
					<b class="project">{SHARED_PROJECT.name}</b>
					<small class="note">{SHARED_PROJECT.note}</small>
					<span class="count">{summary}</span>
				</div>
			</div>
		</div>
	</div>
</div>

<style>
	.stage {
		position: relative;
		container-type: inline-size;
	}
	.wires {
		position: absolute;
		inset: 0;
		pointer-events: none;
		overflow: visible;
	}
	.wire {
		fill: none;
		stroke-width: 2.5;
		stroke-linecap: round;
		stroke-dasharray: 1;
		stroke-dashoffset: 1;
		transition: stroke-dashoffset 0.7s ease;
	}
	.wire.person {
		stroke: hsl(var(--foreground) / 0.55);
	}
	.wire.agents {
		stroke: hsl(var(--accent) / 0.35);
	}
	.wire.shown {
		stroke-dashoffset: 0;
	}
	.flow {
		fill: none;
		stroke: hsl(var(--accent));
		stroke-width: 3;
		stroke-linecap: round;
		stroke-dasharray: 2 12;
		opacity: 0;
		transition: opacity 0.4s ease 0.5s;
	}
	.flow.shown {
		opacity: 1;
		animation: flow 1.2s linear infinite;
	}
	@keyframes flow {
		to {
			stroke-dashoffset: -28;
		}
	}

	/* Phones and narrow columns: you on top, the project, then friends side by side. */
	.layout {
		position: relative;
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		grid-template-areas:
			'you you'
			'hub hub'
			'f1 f2';
		gap: 2.25rem 0.75rem;
	}
	.you {
		grid-area: you;
	}
	.friend {
		grid-area: f1;
	}
	.friend.f2 {
		grid-area: f2;
	}
	.hub-wrap {
		grid-area: hub;
		justify-self: center;
	}
	/* Wide: you on the left, the project in the middle, friends stacked on the right. */
	@container (min-width: 640px) {
		.layout {
			grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
			grid-template-areas:
				'you hub f1'
				'you hub f2';
			column-gap: clamp(2.5rem, 7cqi, 5rem);
			row-gap: 1rem;
			align-items: center;
		}
	}

	.member {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		padding: 0.8rem;
		border-radius: 0.75rem;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
		box-shadow: var(--shadow-ink);
		transition:
			opacity 0.4s ease,
			border-color 0.4s ease,
			background-color 0.4s ease;
	}
	.member.off {
		border-style: dashed;
		background: transparent;
		box-shadow: none;
		opacity: 0.65;
	}
	.who {
		display: flex;
		align-items: center;
		gap: 0.55rem;
		min-width: 0;
	}
	.who b {
		display: block;
		font-size: 0.92rem;
		line-height: 1.2;
	}
	.who small {
		display: block;
		font-size: 0.75rem;
		color: hsl(var(--muted-foreground));
	}
	.avatar {
		display: grid;
		flex: none;
		place-items: center;
		width: 2rem;
		height: 2rem;
		border-radius: 50%;
		background: hsl(var(--foreground));
		color: hsl(var(--background));
		font-weight: 700;
		font-size: 0.9rem;
	}
	.off .avatar {
		background: transparent;
		color: hsl(var(--muted-foreground));
		border: 1.5px dashed hsl(var(--muted-foreground));
	}
	.agents {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.chip {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		min-height: 2.25rem;
		padding: 0.15rem 0.55rem 0.15rem 0.2rem;
		border-radius: 0.6rem;
		background: hsl(var(--muted));
		font-size: 0.78rem;
		font-weight: 600;
		animation: pop 0.35s ease both;
		animation-delay: var(--delay, 0ms);
	}
	.chip.empty {
		padding: 0 0.6rem;
		background: transparent;
		border: 1px dashed hsl(var(--border));
		color: hsl(var(--muted-foreground));
		font-weight: 500;
		animation: none;
	}
	@keyframes pop {
		from {
			opacity: 0;
			transform: scale(0.85);
		}
	}

	.deck-label {
		text-align: center;
		color: hsl(var(--muted-foreground));
		margin-bottom: 0.4rem;
	}
	.deck {
		position: relative;
		padding: 1.9rem 1.5rem 0 0;
	}
	.behind {
		position: absolute;
		inset: 1.9rem 1.5rem 0 0;
		border-radius: 0.9rem;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
		box-shadow: var(--shadow-ink);
	}
	.behind span {
		position: absolute;
		top: 0.15rem;
		left: 0.7rem;
		font-size: 0.62rem;
		font-weight: 600;
		color: hsl(var(--muted-foreground));
		white-space: nowrap;
	}
	/* The nearer card sits over the farther one, and the shared project over both. */
	.behind.b1 {
		z-index: 1;
		transform: translate(0.75rem, -0.95rem);
	}
	.behind.b2 {
		z-index: 0;
		transform: translate(1.5rem, -1.9rem);
		opacity: 0.75;
	}
	.hub {
		position: relative;
		z-index: 2;
		display: grid;
		justify-items: center;
		gap: 0.15rem;
		width: 12.5rem;
		padding: 0.75rem 0.9rem 0.9rem;
		border-radius: 0.9rem;
		border: 2px solid hsl(var(--accent));
		background: hsl(var(--card));
		box-shadow: var(--shadow-ink);
		text-align: center;
	}
	.project {
		margin-top: -0.2rem;
		font-size: 1.05rem;
		letter-spacing: -0.01em;
	}
	.note {
		font-size: 0.75rem;
		color: hsl(var(--muted-foreground));
	}
	.count {
		margin-top: 0.45rem;
		padding: 0.15rem 0.6rem;
		border-radius: 999px;
		background: hsl(var(--accent) / 0.12);
		color: hsl(var(--accent));
		font-size: 0.75rem;
		font-weight: 600;
	}

	@media (prefers-reduced-motion: reduce) {
		.wire,
		.flow,
		.member {
			transition: none;
		}
		.flow.shown,
		.chip {
			animation: none;
		}
	}
</style>
