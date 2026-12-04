<!-- apps/web/src/lib/components/ontology/WhereThisSits.svelte -->
<!--
	"Where this sits" for a task, plan or milestone popup: its path up the project tree
	(goal › milestone › plan), plus what BuildOS did with it: "Filed by BuildOS · Undo" when the
	link filer put it there, or suggested homes to accept or leave. Below it: the goal's milestones
	in date order with this item's spot marked, and the other items in the same home.
	Data: /api/onto/link-filings.
-->
<script lang="ts">
	import { slide } from 'svelte/transition';
	import { ChevronDown, ChevronRight, MapPin, Sparkles, Undo2 } from '$lib/icons/lucide';

	type Ref = { kind: 'goal' | 'milestone' | 'plan'; id: string; title: string };
	type Filing =
		| { decisionId: string; outcome: 'filed'; filedUnder: Ref }
		| { decisionId: string; outcome: 'suggested'; suggestions: Ref[] };
	type Sibling = {
		kind: 'task' | 'plan' | 'milestone';
		id: string;
		title: string;
		done: boolean;
	};
	type Stop = { id: string; title: string; dueAt: string | null; done: boolean; here: boolean };
	type Where = {
		path: Ref[];
		filing: Filing | null;
		siblings: { total: number; items: Sibling[] } | null;
		timeline: { goal: Ref; stops: Stop[] } | null;
	};

	let {
		projectId,
		kind,
		id,
		onChanged,
		onOpen
	}: {
		projectId: string;
		kind: 'task' | 'plan' | 'milestone';
		id: string;
		/** Called after Undo or accepting a home, so the popup can refresh its links. */
		onChanged?: () => void;
		/** Opens a sibling item; without it, siblings are plain text. */
		onOpen?: (kind: Sibling['kind'], id: string) => void;
	} = $props();

	let showSiblings = $state(false);
	const KIND_PLURAL: Record<Sibling['kind'], string> = {
		task: 'tasks',
		plan: 'plans',
		milestone: 'milestones'
	};
	const currentYear = new Date().getFullYear();
	/** due_at is end of day Eastern stored in UTC: show it in the viewer's local calendar. */
	function shortDate(iso: string): string {
		const date = new Date(iso);
		return date.toLocaleDateString(undefined, {
			month: 'short',
			day: 'numeric',
			...(date.getFullYear() !== currentYear ? { year: 'numeric' } : {})
		});
	}
	/** Index where "today" falls among dated stops (stops before it are past). */
	const todayIndex = $derived.by(() => {
		const stops = where?.timeline?.stops ?? [];
		const now = Date.now();
		const index = stops.findIndex((stop) => !stop.dueAt || Date.parse(stop.dueAt) >= now);
		return index === -1 ? stops.length : index;
	});

	let where = $state<Where | null>(null);
	let busy = $state(false);
	let error = $state<string | null>(null);

	const KIND_LABEL: Record<Ref['kind'], string> = {
		goal: 'Goal',
		milestone: 'Milestone',
		plan: 'Plan'
	};

	async function load(signal?: AbortSignal) {
		const params = new URLSearchParams({ projectId, kind, id });
		const response = await fetch(`/api/onto/link-filings?${params}`, { signal });
		const body = await response.json().catch(() => null);
		if (!response.ok || !body?.success) throw new Error(body?.error || 'Could not load');
		where = body.data as Where;
	}

	$effect(() => {
		const controller = new AbortController();
		where = null;
		error = null;
		load(controller.signal).catch((err) => {
			if (!controller.signal.aborted) error = err instanceof Error ? err.message : 'Error';
		});
		return () => controller.abort();
	});

	async function act(action: 'undo' | 'accept' | 'dismiss', target?: Ref) {
		if (busy) return;
		busy = true;
		error = null;
		try {
			const response = await fetch('/api/onto/link-filings', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					projectId,
					kind,
					id,
					action,
					...(target ? { target: { kind: target.kind, id: target.id } } : {})
				})
			});
			const body = await response.json().catch(() => null);
			if (!response.ok || !body?.success) throw new Error(body?.error || 'Could not save');
			where = body.data as Where;
			if (action !== 'dismiss') onChanged?.();
		} catch (err) {
			error = err instanceof Error ? err.message : 'Could not save';
		} finally {
			busy = false;
		}
	}
</script>

{#if where}
	<section
		class="space-y-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm tx tx-grain tx-weak"
		aria-label="Where this sits"
		data-testid="where-this-sits"
	>
		<div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
			<MapPin class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
			{#if where.path.length > 0}
				<ol class="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5">
					{#each where.path as step, index (step.id)}
						{#if index > 0}
							<li aria-hidden="true">
								<ChevronRight class="h-3 w-3 text-muted-foreground" />
							</li>
						{/if}
						<li class="min-w-0">
							<span class="text-xs text-muted-foreground"
								>{KIND_LABEL[step.kind]}</span
							>
							<span class="font-medium text-foreground">{step.title}</span>
						</li>
					{/each}
				</ol>
			{:else}
				<span class="text-muted-foreground">No home yet</span>
			{/if}

			{#if where.filing?.outcome === 'filed'}
				<span
					class="ml-auto inline-flex items-center gap-1.5 text-xs text-muted-foreground"
				>
					<Sparkles class="h-3 w-3" aria-hidden="true" />
					Filed by BuildOS
					<button
						type="button"
						class="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
						disabled={busy}
						onclick={() => act('undo')}
					>
						<Undo2 class="h-3 w-3" aria-hidden="true" />
						Undo
					</button>
				</span>
			{:else if where.filing?.outcome === 'suggested'}
				<span class="inline-flex items-center gap-1 text-xs text-muted-foreground">
					<Sparkles class="h-3 w-3" aria-hidden="true" />
					Suggested home:
				</span>
				{#each where.filing.suggestions as home (home.id)}
					<button
						type="button"
						class="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-0.5 text-xs font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
						disabled={busy}
						onclick={() => act('accept', home)}
						title={`Put it under this ${home.kind}`}
					>
						<span class="text-muted-foreground">{KIND_LABEL[home.kind]}</span>
						{home.title}
					</button>
				{/each}
				<button
					type="button"
					class="rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
					disabled={busy}
					onclick={() => act('dismiss')}
				>
					Leave loose
				</button>
			{/if}

			{#if error}
				<span class="w-full text-xs text-destructive" role="alert">{error}</span>
			{/if}
		</div>

		{#if where.timeline}
			<!-- The goal's milestones in date order; this item's spot is filled in. -->
			<div class="border-t border-border/60 pt-2" data-testid="where-this-sits-timeline">
				<p class="mb-1.5 text-xs text-muted-foreground">
					Milestones toward <span class="font-medium text-foreground"
						>{where.timeline.goal.title}</span
					>
				</p>
				<ol
					class="flex items-start gap-0 overflow-x-auto pb-1"
					aria-label="Milestones by date"
				>
					{#each where.timeline.stops as stop, index (stop.id)}
						{#if index === todayIndex && index > 0}
							<li class="flex shrink-0 flex-col items-center px-1" aria-label="Today">
								<span class="h-3 w-px bg-accent"></span>
								<span
									class="text-[10px] font-medium uppercase tracking-wide text-accent"
									>Today</span
								>
							</li>
						{/if}
						<li
							class="flex w-28 shrink-0 flex-col items-center text-center"
							aria-current={stop.here ? 'step' : undefined}
						>
							<span class="flex w-full items-center">
								<span
									class="h-px flex-1 {index === 0
										? 'bg-transparent'
										: 'bg-border'}"
								></span>
								<span
									class="h-2.5 w-2.5 shrink-0 rounded-full border {stop.here
										? 'border-accent bg-accent'
										: stop.done
											? 'border-muted-foreground bg-muted-foreground'
											: 'border-muted-foreground bg-card'}"
								></span>
								<span
									class="h-px flex-1 {index === where.timeline.stops.length - 1
										? 'bg-transparent'
										: 'bg-border'}"
								></span>
							</span>
							<span class="mt-1 text-[11px] text-muted-foreground">
								{stop.dueAt ? shortDate(stop.dueAt) : 'No date'}
							</span>
							<span
								class="line-clamp-2 text-xs {stop.here
									? 'font-semibold text-foreground'
									: stop.done
										? 'text-muted-foreground line-through'
										: 'text-foreground'}"
								title={stop.title}
							>
								{stop.title}
							</span>
							{#if stop.here}
								<span class="text-[10px] font-medium text-accent"
									>{kind === 'milestone' ? 'This one' : 'This is here'}</span
								>
							{/if}
						</li>
					{/each}
				</ol>
			</div>
		{/if}

		{#if where.siblings && where.siblings.total > 0 && where.path[where.path.length - 1]}
			{@const home = where.path[where.path.length - 1]!}
			<div class="border-t border-border/60 pt-2">
				<button
					type="button"
					class="inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					aria-expanded={showSiblings}
					onclick={() => (showSiblings = !showSiblings)}
				>
					{#if showSiblings}
						<ChevronDown class="h-3 w-3" aria-hidden="true" />
					{:else}
						<ChevronRight class="h-3 w-3" aria-hidden="true" />
					{/if}
					{where.siblings.total} other {where.siblings.total === 1
						? kind
						: KIND_PLURAL[kind]} in this {KIND_LABEL[home.kind].toLowerCase()}
				</button>
				{#if showSiblings}
					<ul class="mt-1 space-y-0.5 pl-4" transition:slide={{ duration: 150 }}>
						{#each where.siblings.items as sibling (sibling.id)}
							<li
								class="text-xs {sibling.done
									? 'text-muted-foreground line-through'
									: 'text-foreground'}"
							>
								{#if onOpen}
									<button
										type="button"
										class="rounded px-1 text-left hover:bg-muted hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
										onclick={() => onOpen?.(sibling.kind, sibling.id)}
									>
										{sibling.title}
									</button>
								{:else}
									<span class="px-1">{sibling.title}</span>
								{/if}
							</li>
						{/each}
						{#if where.siblings.total > where.siblings.items.length}
							<li class="px-1 text-xs text-muted-foreground">
								and {where.siblings.total - where.siblings.items.length} more
							</li>
						{/if}
					</ul>
				{/if}
			</div>
		{/if}
	</section>
{/if}
