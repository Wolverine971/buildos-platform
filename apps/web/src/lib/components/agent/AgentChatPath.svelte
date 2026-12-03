<!-- apps/web/src/lib/components/agent/AgentChatPath.svelte -->
<!--
  Where this chat is, as a path: Everything › Client Work › Acme Rebrand › Send logo round 2.
  The project's own tile leads it, at every step, so the project you tapped never leaves the
  screen. Tap an earlier step to zoom back out to it; the step you are on opens what is inside
  it (a project's tasks, docs, goals) when there is something to zoom into.
-->
<script lang="ts">
	import { ChevronDown, FolderPlus, MessagesSquare, Users } from '$lib/icons/lucide';
	import DesktopTile from '$lib/components/projects/desktop/DesktopTile.svelte';
	import type { ProjectListSummary } from '$lib/components/projects/project-list';
	import type { TileLook } from '$lib/components/projects/desktop/desktop-signals';

	export interface ChatPathStep {
		key: string;
		label: string;
		/** Zoom to this step. On the current step: open what is inside it. */
		onSelect?: (origin: HTMLElement) => void;
		/** Spoken name of what a tap does, when the label alone doesn't say it. */
		actionLabel?: string;
	}

	export type ChatPathLead =
		| {
				kind: 'project';
				project: Pick<ProjectListSummary, 'id' | 'name' | 'emoji'>;
				look?: TileLook;
		  }
		| { kind: 'everything' | 'person' | 'new' };

	interface Props {
		steps: ChatPathStep[];
		lead: ChatPathLead;
	}

	let { steps, lead }: Props = $props();

	let scroller = $state<HTMLElement | null>(null);
	let overflowing = $state(false);

	// The deepest step is the one that matters: keep the path scrolled to its end.
	function keepEndInView(node: HTMLElement) {
		const update = () => {
			node.scrollLeft = node.scrollWidth;
			overflowing = node.scrollWidth > node.clientWidth + 1;
		};
		update();
		if (typeof ResizeObserver === 'undefined') return;
		const observer = new ResizeObserver(update);
		observer.observe(node);
		return () => observer.disconnect();
	}

	$effect(() => {
		void steps.map((step) => step.label).join('›');
		if (!scroller) return;
		scroller.scrollLeft = scroller.scrollWidth;
		overflowing = scroller.scrollWidth > scroller.clientWidth + 1;
	});

	const LEAD_ICON = { everything: MessagesSquare, person: Users, new: FolderPlus } as const;
	const LEAD_KEY = { everything: '@everything', person: '@person', new: '@new' } as const;
</script>

<nav class="flex min-w-0 flex-1 items-center gap-1.5" aria-label="What this chat is about">
	{#if lead.kind === 'project'}
		<span
			class="inline-flex shrink-0"
			data-zoom-tile={lead.project.id}
			data-zoom-tile-role="path"
		>
			<DesktopTile project={lead.project} size="xs" look={lead.look} />
		</span>
	{:else}
		{@const Icon = LEAD_ICON[lead.kind]}
		<span
			class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border {lead.kind ===
			'everything'
				? 'border-accent/30 bg-accent/15 text-accent'
				: 'border-border bg-muted text-foreground'}"
			data-zoom-tile={LEAD_KEY[lead.kind]}
			data-zoom-tile-role="path"
			aria-hidden="true"
		>
			<Icon class="h-3.5 w-3.5" />
		</span>
	{/if}

	<ol
		bind:this={scroller}
		{@attach keepEndInView}
		class="path flex min-w-0 flex-1 items-center overflow-x-auto whitespace-nowrap"
		class:overflowing
	>
		{#each steps as step, index (step.key)}
			{@const here = index === steps.length - 1}
			<li class="flex shrink-0 items-center">
				{#if index > 0}
					<span class="px-0.5 text-xs text-muted-foreground/70" aria-hidden="true">›</span
					>
				{/if}
				{#if step.onSelect}
					<button
						type="button"
						class="step inline-flex min-h-9 items-center gap-0.5 rounded-md px-1.5 text-sm sm:min-h-7 {here
							? 'font-semibold text-foreground'
							: 'font-medium text-muted-foreground hover:text-foreground'}"
						aria-current={here ? 'page' : undefined}
						aria-label={step.actionLabel}
						onclick={(event) => step.onSelect?.(event.currentTarget)}
					>
						<span class="max-w-[14rem] truncate">{step.label}</span>
						{#if here}
							<ChevronDown class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
						{/if}
					</button>
				{:else}
					<span
						class="inline-flex min-h-9 items-center px-1.5 text-sm sm:min-h-7 {here
							? 'font-semibold text-foreground'
							: 'font-medium text-muted-foreground'}"
						aria-current={here ? 'page' : undefined}
					>
						<span class="max-w-[14rem] truncate">{step.label}</span>
					</span>
				{/if}
			</li>
		{/each}
	</ol>
</nav>

<style>
	.path {
		scrollbar-width: none;
	}
	.path::-webkit-scrollbar {
		display: none;
	}
	/* Cut off at the start: the earlier steps fade out under the lead tile. */
	.path.overflowing {
		mask-image: linear-gradient(90deg, transparent 0, #000 18px);
	}
	.step {
		transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.step:hover {
		background: hsl(var(--foreground) / 0.06);
	}
	.step:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 1px;
	}
	@media (prefers-reduced-motion: reduce) {
		.step {
			transition: none;
		}
	}
</style>
