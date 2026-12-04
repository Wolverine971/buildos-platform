<!-- apps/web/src/lib/components/project/structure/ProjectStructure.svelte -->
<!--
	The project's Structure tab: goals › milestones › plans › tasks as one outline, with filters
	that isolate one kind (Goals, Milestones, Plans, Tasks) and a timeline. Clicking anything
	opens it in the reader beside the outline and shows where it sits: its goal and plan open,
	the trail to it marked, and the path spelled out on top. Tasks and plans drag onto a goal or plan to file them; "Not filed yet" holds the
	loose ones, with BuildOS's suggestions and "Sort these for me".
-->
<script lang="ts">
	import ArchivedItems from './ArchivedItems.svelte';
	import { onMount, tick, untrack, type Snippet } from 'svelte';
	import {
		Check,
		ChevronRight,
		Circle,
		CircleCheck,
		CircleDot,
		CircleSlash,
		ListTree,
		Search,
		Sparkles,
		Target,
		X
	} from '$lib/icons/lucide';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { toastService } from '$lib/stores/toast.store';
	import { dataMutationEvents, mutationAffectsProject } from '$lib/stores/projectDataMutations';
	import StructureTimeline from './StructureTimeline.svelte';
	import {
		buildRows,
		buildStructure,
		canMove,
		idsToReveal,
		isClosed,
		localDay,
		moveTargets,
		shortDay,
		taskBucket,
		withHome,
		type StructureItem,
		type StructureKind,
		type StructureLens,
		type StructurePayload,
		type StructureRef,
		type StructureRow
	} from './structure-model';

	export type StructureView = 'outline' | 'board' | 'timeline';

	let {
		projectId,
		projectName,
		canEdit,
		view,
		compact = false,
		selectedId = null,
		refreshKey = 0,
		viewSwitch,
		createAction,
		onOpen,
		onChanged
	}: {
		projectId: string;
		projectName: string;
		canEdit: boolean;
		/** Outline or Timeline (the Board is drawn by the workspace). */
		view: StructureView;
		/** Narrow column beside the reader: no timeline, tighter rows. */
		compact?: boolean;
		/** The item open in the reader. */
		selectedId?: string | null;
		/** Changes when the workspace's own records change: read again. */
		refreshKey?: unknown;
		viewSwitch?: Snippet;
		createAction?: Snippet;
		onOpen: (kind: StructureKind, id: string) => void;
		onChanged?: (kind: StructureKind, id: string) => void;
	} = $props();

	const LENSES: Array<{ key: StructureLens; label: string }> = [
		{ key: 'all', label: 'Everything' },
		{ key: 'goal', label: 'Goals' },
		{ key: 'milestone', label: 'Milestones' },
		{ key: 'plan', label: 'Plans' },
		{ key: 'task', label: 'Tasks' }
	];
	const KIND_LABEL: Record<StructureKind, string> = {
		goal: 'Goal',
		milestone: 'Milestone',
		plan: 'Plan',
		task: 'Task'
	};

	let payload = $state.raw<StructurePayload | null>(null);
	let loadError = $state<string | null>(null);
	let lens = $state<StructureLens>('all');
	let query = $state('');
	let showDone = $state(false);
	let openIds = $state.raw<Set<string>>(new Set());
	let closedIds = $state.raw<Set<string>>(new Set());
	let picked = $state<string | null>(null);
	let movingId = $state<string | null>(null);
	let dragId = $state<string | null>(null);
	let dropKey = $state<string | null>(null);
	let sortBusy = $state(false);
	let listEl = $state<HTMLElement | null>(null);

	const today = localDay(new Date().toISOString()) ?? '';
	const storageKey = $derived(`buildos:structure:${projectId}`);

	const structure = $derived(payload ? buildStructure(payload) : null);
	const rows = $derived(
		structure
			? buildRows(structure, {
					lens,
					open: openIds,
					closed: closedIds,
					showDone,
					query: query.trim().toLowerCase()
				})
			: []
	);
	const focusId = $derived(picked ?? selectedId);
	const focusItem = $derived(focusId ? (structure?.byId.get(focusId) ?? null) : null);
	const trail = $derived(
		structure && focusItem ? structure.path(focusItem.id).map((item) => item.id) : []
	);
	const trailSet = $derived(new Set(trail));
	const openLooseCount = $derived(
		structure ? structure.looseTasks.filter((task) => !isClosed(task)).length : 0
	);
	const suggestedCount = $derived(
		structure
			? structure.looseTasks.filter(
					(task) =>
						!isClosed(task) &&
						(structure.filingOf(task.id)?.suggestions.length ?? 0) > 0
				).length
			: 0
	);
	const counts = $derived.by(() => {
		const out: Record<StructureLens, number> = {
			all: 0,
			goal: 0,
			milestone: 0,
			plan: 0,
			task: 0
		};
		for (const item of structure?.byId.values() ?? []) {
			if (!isClosed(item)) out[item.kind] += 1;
		}
		return out;
	});
	const effectiveView = $derived(compact && view === 'timeline' ? 'outline' : view);

	// ---------- Remembered open/closed (per project, this device) ----------

	function loadRemembered() {
		try {
			const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as {
				open?: string[];
				closed?: string[];
				showDone?: boolean;
			} | null;
			if (saved) {
				openIds = new Set(saved.open ?? []);
				closedIds = new Set(saved.closed ?? []);
				showDone = Boolean(saved.showDone);
			}
		} catch {
			// Nothing remembered: defaults.
		}
	}
	function remember() {
		try {
			localStorage.setItem(
				storageKey,
				JSON.stringify({ open: [...openIds], closed: [...closedIds], showDone })
			);
		} catch {
			// Not remembered; still works.
		}
	}

	function setOpen(id: string, open: boolean) {
		const nextOpen = new Set(openIds);
		const nextClosed = new Set(closedIds);
		if (open) {
			nextOpen.add(id);
			nextClosed.delete(id);
		} else {
			nextOpen.delete(id);
			nextClosed.add(id);
		}
		openIds = nextOpen;
		closedIds = nextClosed;
		remember();
	}
	function openAll(ids: string[]) {
		if (ids.length === 0) return;
		const nextOpen = new Set(openIds);
		const nextClosed = new Set(closedIds);
		for (const id of ids) {
			nextOpen.add(id);
			nextClosed.delete(id);
		}
		openIds = nextOpen;
		closedIds = nextClosed;
		remember();
	}
	function expandEverything() {
		if (!structure) return;
		const ids = [
			...structure.goals.map((goal) => goal.id),
			...[...structure.byId.values()].filter((item) => item.kind === 'plan').map((p) => p.id),
			'section:loose-plans',
			'section:loose-tasks'
		];
		openIds = new Set(ids);
		closedIds = new Set();
		remember();
	}
	function collapseEverything() {
		if (!structure) return;
		openIds = new Set();
		closedIds = new Set([
			...structure.goals.map((goal) => goal.id),
			...[...structure.byId.values()].filter((item) => item.kind === 'plan').map((p) => p.id),
			'section:loose-plans',
			'section:loose-tasks'
		]);
		remember();
	}

	// ---------- Loading ----------

	let loadSeq = 0;
	async function load() {
		const seq = ++loadSeq;
		try {
			const response = await fetch(`/api/onto/projects/${projectId}/structure`);
			const body = (await response.json().catch(() => null)) as {
				data?: StructurePayload;
				error?: string;
			} | null;
			if (seq !== loadSeq) return;
			if (!response.ok || !body?.data) {
				loadError = body?.error ?? 'Could not load the project structure.';
				return;
			}
			loadError = null;
			payload = body.data;
			// A sort started elsewhere (another tab, a teammate): follow it until it's done.
			if (body.data.sorter.running && !sortPoll && !destroyed) {
				sortPolls = 0;
				pollSort();
			}
		} catch {
			if (seq === loadSeq) loadError = 'Could not load the project structure.';
		}
	}

	let refreshTimer: ReturnType<typeof setTimeout> | null = null;
	function refreshSoon(delay = 400) {
		if (refreshTimer) clearTimeout(refreshTimer);
		refreshTimer = setTimeout(() => void load(), delay);
	}

	onMount(() => {
		loadRemembered();
		void load();
		let initial = true;
		const stop = dataMutationEvents.subscribe((event) => {
			if (initial) {
				initial = false;
				return;
			}
			if (event && mutationAffectsProject(event.summary, projectId)) refreshSoon();
		});
		return () => {
			destroyed = true;
			stop();
			if (refreshTimer) clearTimeout(refreshTimer);
			if (sortPoll) clearTimeout(sortPoll);
		};
	});

	// The workspace's own edits (reader saves, board moves) come through refreshKey.
	let seenRefreshKey: unknown = undefined;
	$effect(() => {
		const key = refreshKey;
		untrack(() => {
			if (seenRefreshKey !== undefined && key !== seenRefreshKey) refreshSoon();
			seenRefreshKey = key;
		});
	});

	// Something opened from elsewhere (search, the reader's next/previous) shows in the tree.
	// Runs again when the outline arrives, so an item opened before it loaded still shows.
	let revealedFor: string | null = null;
	$effect(() => {
		const id = selectedId;
		const current = structure;
		untrack(() => {
			if (!id || !current || !current.byId.has(id) || revealedFor === id) return;
			revealedFor = id;
			if (lens === 'all') openAll(idsToReveal(current, id).filter((x) => x !== id));
		});
	});

	// ---------- Showing where something sits ----------

	async function reveal(id: string, scroll = true) {
		if (!structure) return;
		picked = id;
		if (lens !== 'all') lens = 'all';
		if (query) query = '';
		openAll(idsToReveal(structure, id));
		if (!scroll) return;
		await tick();
		listEl
			?.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(id)}"]`)
			?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
	}

	// Every kind opens in the reader beside the outline, the way tasks always have.
	function clickItem(row: Extract<StructureRow, { type: 'item' }>) {
		const item = row.item;
		if (lens !== 'all') {
			void reveal(item.id);
			onOpen(item.kind, item.id);
			return;
		}
		// A goal or plan also unfolds in the outline; clicking the open one again folds it.
		if (row.expandable && row.open && picked === item.id) setOpen(item.id, false);
		else if (row.expandable) setOpen(item.id, true);
		picked = item.id;
		onOpen(item.kind, item.id);
	}

	function toggle(row: Extract<StructureRow, { type: 'item' | 'section' }>) {
		setOpen(row.key, !row.open);
	}

	// ---------- Moving (drag, or the Move menu) ----------

	function titleOf(ref: StructureRef | null) {
		if (!ref) return 'Not filed yet';
		return structure?.byId.get(ref.id)?.title ?? 'that';
	}

	async function move(id: string, target: StructureRef | null, opts: { undo?: boolean } = {}) {
		if (!payload || !structure) return;
		const item = structure.byId.get(id);
		if (!item || (item.kind !== 'task' && item.kind !== 'plan')) return;
		// Undo goes back to the exact old home, which may be one a person can't pick (a milestone).
		if (!opts.undo && !canMove(structure, id, target)) return;
		const beforeFiling = payload.filings?.[id];
		const previous = structure.homeOf(id);
		const previousRef = previous ? { kind: previous.kind, id: previous.id } : null;
		payload = withHome(payload, id, target);
		movingId = null;
		if (target) openAll([target.id]);
		try {
			const response = await fetch(`/api/onto/${item.kind}s/${id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ parent: target ?? { kind: 'project', id: projectId } })
			});
			if (!response.ok) {
				const body = (await response.json().catch(() => null)) as { error?: string } | null;
				throw new Error(body?.error ?? 'Could not move it');
			}
			onChanged?.(item.kind, id);
			if (!opts.undo) {
				toastService.success(
					target ? `Moved under “${titleOf(target)}”` : 'Moved to Not filed yet',
					{
						action: {
							label: 'Undo',
							onClick: () => void move(id, previousRef, { undo: true })
						}
					}
				);
			}
			refreshSoon(1200);
		} catch (error) {
			// Put back only this item, so a refresh that landed meanwhile is kept.
			if (payload) {
				const reverted = withHome(payload, id, previousRef);
				payload = beforeFiling
					? { ...reverted, filings: { ...reverted.filings, [id]: beforeFiling } }
					: reverted;
			}
			toastService.error(error instanceof Error ? error.message : 'Could not move it');
		}
	}

	function dropTargetFor(row: StructureRow): StructureRef | null | undefined {
		if (row.type === 'item' && (row.item.kind === 'goal' || row.item.kind === 'plan'))
			return { kind: row.item.kind, id: row.item.id };
		if (row.type === 'section') return null;
		return undefined;
	}

	function canDropOn(row: StructureRow): boolean {
		if (!dragId || !structure) return false;
		const target = dropTargetFor(row);
		if (target === undefined) return false;
		if (row.type === 'section') {
			const item = structure.byId.get(dragId);
			const fits =
				(row.section === 'loose-tasks' && item?.kind === 'task') ||
				(row.section === 'loose-plans' && item?.kind === 'plan');
			return fits && canMove(structure, dragId, null);
		}
		return canMove(structure, dragId, target);
	}

	function onDragStart(event: DragEvent, item: StructureItem) {
		if (!canEdit || (item.kind !== 'task' && item.kind !== 'plan')) return;
		dragId = item.id;
		event.dataTransfer?.setData('text/plain', item.title);
		if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
	}
	function onDragOver(event: DragEvent, row: StructureRow) {
		if (!canDropOn(row)) return;
		event.preventDefault();
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
		dropKey = row.key;
	}
	function onDrop(event: DragEvent, row: StructureRow) {
		if (!dragId || !canDropOn(row)) return;
		event.preventDefault();
		const target = dropTargetFor(row);
		const id = dragId;
		dragId = null;
		dropKey = null;
		void move(id, target ?? null);
	}
	function onDragEnd() {
		dragId = null;
		dropKey = null;
	}

	// ---------- BuildOS suggestions and "Sort these for me" ----------

	async function settleSuggestion(task: StructureItem, target: StructureRef | null) {
		if (!payload) return;
		const beforeHome = payload.homes[task.id] ?? null;
		const beforeFiling = payload.filings?.[task.id];
		payload = target
			? withHome(payload, task.id, target)
			: {
					...payload,
					filings: {
						...payload.filings,
						[task.id]: { outcome: 'left', target: null, suggestions: [] }
					}
				};
		try {
			const response = await fetch('/api/onto/link-filings', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					projectId,
					kind: task.kind,
					id: task.id,
					action: target ? 'accept' : 'dismiss',
					...(target ? { target } : {})
				})
			});
			if (!response.ok) {
				const body = (await response.json().catch(() => null)) as { error?: string } | null;
				throw new Error(body?.error ?? 'Could not save that');
			}
			if (target) {
				onChanged?.(task.kind, task.id);
				toastService.success(`Filed under “${titleOf(target)}”`);
			}
		} catch (error) {
			// Put back only this item, so a refresh that landed meanwhile is kept.
			if (payload) {
				const reverted = withHome(payload, task.id, beforeHome);
				payload = beforeFiling
					? { ...reverted, filings: { ...reverted.filings, [task.id]: beforeFiling } }
					: reverted;
			}
			toastService.error(error instanceof Error ? error.message : 'Could not save that');
		}
	}

	let sortPoll: ReturnType<typeof setTimeout> | null = null;
	let sortPolls = 0;
	let destroyed = false;
	async function sortForMe() {
		if (sortBusy) return;
		sortBusy = true;
		try {
			const response = await fetch(`/api/onto/projects/${projectId}/structure`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'sort' })
			});
			if (!response.ok) {
				const body = (await response.json().catch(() => null)) as { error?: string } | null;
				throw new Error(body?.error ?? 'Could not start sorting');
			}
			toastService.info(
				'BuildOS is sorting your loose tasks. Ones it is sure about get filed; the rest show a suggestion here.'
			);
			sortPolls = 0;
			pollSort();
		} catch (error) {
			sortBusy = false;
			toastService.error(error instanceof Error ? error.message : 'Could not start sorting');
		}
	}
	function pollSort() {
		if (destroyed) return;
		if (sortPoll) clearTimeout(sortPoll);
		sortPoll = setTimeout(async () => {
			sortPolls += 1;
			await load();
			if (destroyed) return;
			if (payload?.sorter.running && sortPolls < 40) pollSort();
			else {
				sortPoll = null;
				sortBusy = false;
			}
		}, 4000);
	}
	const sorting = $derived(sortBusy || Boolean(payload?.sorter.running));

	// ---------- Display helpers ----------

	function rollText(id: string) {
		const roll = structure?.rollup(id);
		if (!roll || roll.total === 0) return 'No tasks yet';
		return `${roll.done} of ${roll.total} done`;
	}
	function rollShort(id: string) {
		const roll = structure?.rollup(id);
		return roll && roll.total > 0 ? `${roll.done}/${roll.total}` : '';
	}
	function rollPct(id: string) {
		const roll = structure?.rollup(id);
		return roll && roll.total > 0 ? Math.round((100 * roll.done) / roll.total) : 0;
	}
	function nextDue(planId: string) {
		const next = structure
			?.tasksOf(planId)
			.filter((task) => !isClosed(task) && task.due)
			.sort((a, b) => (localDay(a.due) ?? '').localeCompare(localDay(b.due) ?? ''))[0];
		return next ? `next ${shortDay(next.due, today)}` : '';
	}
	function overdue(item: StructureItem) {
		const day = localDay(item.due);
		return Boolean(day && day < today && !isClosed(item));
	}
	function crumb(id: string) {
		if (!structure) return '';
		const path = structure.path(id);
		return path.length ? path.map((up) => up.title).join('  ›  ') : '';
	}
	function oldHomeText(old: { kind: StructureKind; title: string } | null) {
		return old
			? `Was in “${old.title}” (that ${KIND_LABEL[old.kind].toLowerCase()} is archived)`
			: '';
	}
	function suggestionFor(task: StructureItem): StructureItem | null {
		if (!structure || task.kind === 'goal' || structure.homeOf(task.id) || isClosed(task))
			return null;
		const filing = structure.filingOf(task.id);
		if (filing?.outcome !== 'suggested') return null;
		for (const ref of filing.suggestions) {
			const target = structure.byId.get(ref.id);
			if (target) return target;
		}
		return null;
	}
	function filedByBuildOS(item: StructureItem) {
		const filing = structure?.filingOf(item.id);
		return Boolean(
			filing?.outcome === 'filed' &&
				filing.target &&
				structure?.homeOf(item.id)?.id === filing.target.id
		);
	}
	function milestoneChips(goalId: string) {
		if (!structure) return [];
		const next = structure.nextMilestone(goalId, today);
		return structure.milestonesOf(goalId).map((milestone) => ({
			milestone,
			next: next?.id === milestone.id,
			done: isClosed(milestone),
			date: milestone.due ? shortDay(milestone.due, today) : 'No date'
		}));
	}
	const moveOptions = $derived(
		structure && movingId ? moveTargets(structure, movingId) : ([] as StructureItem[])
	);
</script>

<div class="structure" class:compact>
	<!-- Toolbar: filters that isolate one kind, search, the view switch. -->
	<div class="toolbar">
		<div class="lenses" role="group" aria-label="Show">
			{#each LENSES as option (option.key)}
				<button
					type="button"
					class="lens"
					aria-pressed={lens === option.key}
					onclick={() => (lens = option.key)}
				>
					{option.label}
					{#if option.key !== 'all' && structure}
						<span class="lens-count">{counts[option.key]}</span>
					{/if}
				</button>
			{/each}
		</div>
		<div class="toolbar-right">
			<label class="search">
				<Search class="h-4 w-4 shrink-0 text-muted-foreground" />
				<span class="sr-only">Search the structure</span>
				<input type="search" placeholder="Find…" bind:value={query} autocomplete="off" />
			</label>
			{#if viewSwitch}{@render viewSwitch()}{/if}
			{#if createAction}{@render createAction()}{/if}
		</div>
	</div>

	{#if loadError && !payload}
		<div class="notice error" role="alert">
			<p>{loadError}</p>
			<button type="button" class="link-btn" onclick={() => void load()}>Try again</button>
		</div>
	{:else if !payload || !structure}
		<div class="skeleton" aria-label="Loading the project structure" aria-busy="true">
			{#each [0, 1, 2, 3, 4, 5] as i (i)}
				<div class="skeleton-row" style:width="{90 - i * 9}%"></div>
			{/each}
		</div>
	{:else}
		<!-- Where the picked item sits, spelled out: every step opens it in the tree. -->
		{#if focusItem}
			<nav class="trail-bar" aria-label="Where it sits">
				<span class="trail-label">Where it sits</span>
				<span class="trail-step">{projectName}</span>
				{#each structure.path(focusItem.id) as step (step.id)}
					<ChevronRight class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
					<button
						type="button"
						class="trail-step link"
						onclick={() => void reveal(step.id)}
					>
						{step.title}
					</button>
				{/each}
				{#if !structure.homeOf(focusItem.id) && focusItem.kind !== 'goal'}
					<ChevronRight class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
					<span class="trail-step loose">Not filed yet</span>
				{/if}
				<ChevronRight class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
				<button
					type="button"
					class="trail-step current"
					onclick={() => void reveal(focusItem.id)}
				>
					{focusItem.title}
				</button>
				<button
					type="button"
					class="icon-btn ml-auto"
					aria-label="Clear"
					onclick={() => (picked = null)}
				>
					<X class="h-3.5 w-3.5" />
				</button>
			</nav>
		{/if}

		{#if effectiveView === 'timeline'}
			<StructureTimeline
				{structure}
				{today}
				{showDone}
				selectedId={focusId}
				onPick={(item) => {
					picked = item.id;
					onOpen(item.kind, item.id);
				}}
			/>
		{:else}
			<div class="list-actions">
				{#if lens === 'all'}
					<button type="button" class="link-btn" onclick={expandEverything}
						>Open all</button
					>
					<button type="button" class="link-btn" onclick={collapseEverything}
						>Close all</button
					>
				{/if}
				<button
					type="button"
					class="link-btn"
					aria-pressed={showDone}
					onclick={() => {
						showDone = !showDone;
						remember();
					}}>{showDone ? 'Hide done' : 'Show done'}</button
				>
				{#if canEdit && lens === 'all' && !compact}
					<span class="hint">Drag a task or plan onto a goal or plan to move it.</span>
				{/if}
			</div>

			<div class="rows" bind:this={listEl} role="tree" aria-label="Project structure">
				{#each rows as row (row.key)}
					{#if row.type === 'item'}
						{@const item = row.item}
						{@const selected = focusId === item.id}
						{@const onTrail = trailSet.has(item.id)}
						{@const dropping = dropKey === row.key}
						<div
							class="row-wrap depth-{Math.min(row.depth, 3)}"
							class:goal={item.kind === 'goal'}
							data-row-key={item.id}
							role="treeitem"
							tabindex="-1"
							aria-level={row.depth + 1}
							aria-selected={selected}
							aria-expanded={row.expandable ? row.open : undefined}
							draggable={canEdit &&
								lens === 'all' &&
								(item.kind === 'task' || item.kind === 'plan')}
							ondragstart={(event) => onDragStart(event, item)}
							ondragend={onDragEnd}
							ondragover={(event) => onDragOver(event, row)}
							ondragleave={() => {
								if (dropKey === row.key) dropKey = null;
							}}
							ondrop={(event) => onDrop(event, row)}
							{@attach staggerIn()}
						>
							<div
								class="row kind-{item.kind}"
								class:sel={selected}
								class:trail={onTrail}
								class:dropping
								class:dragging={dragId === item.id}
								class:closed={isClosed(item)}
							>
								{#if row.expandable}
									<button
										type="button"
										class="caret"
										aria-label={row.open
											? `Collapse ${item.title}`
											: `Expand ${item.title}`}
										onclick={() => toggle(row)}
									>
										<ChevronRight
											class="h-4 w-4 transition-transform motion-reduce:transition-none {row.open
												? 'rotate-90'
												: ''}"
										/>
									</button>
								{:else}
									<span class="caret-space" aria-hidden="true"></span>
								{/if}

								<button type="button" class="main" onclick={() => clickItem(row)}>
									<span class="glyph" aria-hidden="true">
										{#if item.kind === 'goal'}
											<Target class="h-4 w-4" />
										{:else if item.kind === 'plan'}
											<ListTree class="h-4 w-4" />
										{:else if item.kind === 'milestone'}
											<span class="diamond" class:filled={isClosed(item)}
											></span>
										{:else if taskBucket(item) === 'done'}
											<CircleCheck class="h-4 w-4" />
										{:else if taskBucket(item) === 'doing'}
											<CircleDot class="h-4 w-4" />
										{:else if taskBucket(item) === 'blocked'}
											<CircleSlash class="h-4 w-4" />
										{:else}
											<Circle class="h-4 w-4" />
										{/if}
									</span>
									<span class="text">
										<span class="title">{item.title}</span>
										{#if lens === 'all' && structure.oldHomeOf(item.id)}
											{@const old = structure.oldHomeOf(item.id)}
											<span class="crumb loose">{oldHomeText(old)}</span>
										{/if}
										{#if lens !== 'all'}
											{@const where = crumb(item.id)}
											<span
												class="crumb"
												class:loose={!where && item.kind !== 'goal'}
											>
												{where ||
													oldHomeText(structure.oldHomeOf(item.id)) ||
													(item.kind === 'goal'
														? rollText(item.id)
														: item.kind === 'milestone'
															? 'Not under a goal'
															: 'Not filed yet')}
											</span>
										{/if}
									</span>
									<span class="meta">
										{#if item.kind === 'task'}
											{@const aim = structure.aimOf(item.id)}
											{#if aim && !compact}
												<span
													class="aim"
													title="Also works toward this {KIND_LABEL[
														aim.kind
													].toLowerCase()}"
												>
													<span class="diamond small"></span>{aim.title}
												</span>
											{/if}
											{#if filedByBuildOS(item) && !compact}
												<span
													class="by-buildos"
													title="BuildOS filed this here"
												>
													<Sparkles class="h-3 w-3" />
												</span>
											{/if}
											{#if taskBucket(item) === 'blocked'}
												<span class="pill blocked">Blocked</span>
											{/if}
											{#if item.due && !isClosed(item)}
												<span class="date" class:overdue={overdue(item)}>
													{shortDay(item.due, today)}
												</span>
											{/if}
										{:else if item.kind === 'milestone'}
											<span class="date" class:overdue={overdue(item)}>
												{item.due ? shortDay(item.due, today) : 'No date'}
											</span>
										{:else}
											{#if item.kind === 'plan' && !compact}
												<span class="date holder-date"
													>{nextDue(item.id)}</span
												>
											{/if}
											{#if item.kind === 'goal' && item.due && !compact}
												<span class="date holder-date"
													>by {shortDay(item.due, today)}</span
												>
											{/if}
											<span class="bar" aria-hidden="true">
												<span style:width="{rollPct(item.id)}%"></span>
											</span>
											<span class="roll">{rollText(item.id)}</span>
											<span class="roll-short" aria-hidden="true"
												>{rollShort(item.id)}</span
											>
										{/if}
									</span>
								</button>

								<span class="row-tools">
									{#if canEdit && (item.kind === 'task' || item.kind === 'plan')}
										<button
											type="button"
											class="tool"
											aria-label="Move {item.title}"
											aria-expanded={movingId === item.id}
											onclick={() =>
												(movingId = movingId === item.id ? null : item.id)}
										>
											Move
										</button>
									{/if}
								</span>
							</div>

							{#if item.kind === 'goal' && row.open && lens === 'all'}
								{@const chips = milestoneChips(item.id)}
								{#if chips.length > 0}
									<div
										class="milestones"
										role="group"
										aria-label="Milestones of {item.title}"
									>
										{#each chips as chip (chip.milestone.id)}
											<button
												type="button"
												class="ms-chip"
												class:next={chip.next}
												class:done={chip.done}
												class:sel={focusId === chip.milestone.id}
												onclick={() => {
													picked = chip.milestone.id;
													onOpen('milestone', chip.milestone.id);
												}}
											>
												<span
													class="diamond"
													class:filled={chip.done || chip.next}
												></span>
												<span class="ms-date">{chip.date}</span>
												<span class="ms-title">{chip.milestone.title}</span>
											</button>
										{/each}
									</div>
								{/if}
							{/if}

							{#if item.kind !== 'goal' && canEdit}
								{@const suggestion = suggestionFor(item)}
								{#if suggestion}
									<div class="suggest">
										<Sparkles class="h-3.5 w-3.5 shrink-0" />
										<span
											>BuildOS suggests <strong>{suggestion.title}</strong
											></span
										>
										<button
											type="button"
											class="chip-btn yes"
											onclick={() =>
												void settleSuggestion(item, {
													kind: suggestion.kind,
													id: suggestion.id
												})}
											><Check class="h-3.5 w-3.5" /> Put it there</button
										>
										<button
											type="button"
											class="chip-btn"
											onclick={() => void settleSuggestion(item, null)}
											>No</button
										>
									</div>
								{/if}
							{/if}

							{#if movingId === item.id}
								<div
									class="move-menu"
									role="menu"
									aria-label="Move {item.title} under"
								>
									<div class="move-head">Move “{item.title}” under…</div>
									{#each moveOptions as target (target.id)}
										<button
											type="button"
											role="menuitem"
											class="move-option"
											onclick={() =>
												void move(item.id, {
													kind: target.kind,
													id: target.id
												})}
										>
											{#if target.kind === 'goal'}<Target
													class="h-4 w-4 text-accent"
												/>{:else}<ListTree class="h-4 w-4" />{/if}
											<span class="move-title">{target.title}</span>
											<span class="move-kind">{KIND_LABEL[target.kind]}</span>
										</button>
									{/each}
									{#if structure.homeOf(item.id)}
										<button
											type="button"
											role="menuitem"
											class="move-option"
											onclick={() => void move(item.id, null)}
										>
											<span class="move-title">Not filed yet</span>
										</button>
									{/if}
									{#if moveOptions.length === 0 && !structure.homeOf(item.id)}
										<p class="move-empty">
											Add a goal or plan first, then move things under it.
										</p>
									{/if}
								</div>
							{/if}
						</div>
					{:else if row.type === 'section'}
						<div
							class="section"
							class:loose={row.section === 'loose-tasks' && !row.plain}
							class:dropping={dropKey === row.key}
							data-row-key={row.key}
							role="treeitem"
							tabindex="-1"
							aria-level={1}
							aria-selected={false}
							aria-expanded={row.open}
							ondragover={(event) => onDragOver(event, row)}
							ondragleave={() => {
								if (dropKey === row.key) dropKey = null;
							}}
							ondrop={(event) => onDrop(event, row)}
						>
							<button type="button" class="section-head" onclick={() => toggle(row)}>
								<ChevronRight
									class="h-4 w-4 transition-transform motion-reduce:transition-none {row.open
										? 'rotate-90'
										: ''}"
								/>
								<span class="section-title">{row.title}</span>
								<span class="section-count">
									{row.section !== 'loose-tasks'
										? row.count
										: row.plain
											? `${row.count} open`
											: `${row.count} open ${row.count === 1 ? 'task' : 'tasks'} with no goal or plan`}
								</span>
							</button>
							{#if row.section === 'loose-tasks' && row.plain && row.open && canEdit}
								<p class="hint loose-actions">
									Add a goal or plan (+ New) to give these a home; they show here
									as one tree.
								</p>
							{:else if row.section === 'loose-tasks' && canEdit && openLooseCount > 0}
								<div class="loose-actions">
									{#if payload.sorter.available}
										<button
											type="button"
											class="sort-btn"
											disabled={sorting}
											onclick={() => void sortForMe()}
										>
											<Sparkles class="h-4 w-4" />
											{sorting ? 'Sorting…' : 'Sort these for me'}
										</button>
									{/if}
									<span class="hint">
										{#if suggestedCount > 0}
											{suggestedCount} with a suggestion below.
										{/if}
										{compact
											? 'Use Move to file one.'
											: payload.sorter.available
												? 'Or drag them onto a goal or plan.'
												: 'Drag them onto a goal or plan, or use Move.'}
									</span>
								</div>
							{/if}
						</div>
					{:else if row.type === 'heading'}
						<div class="heading depth-{Math.min(row.depth, 3)}">
							{row.title} <span class="section-count">{row.count}</span>
						</div>
					{:else}
						<div class="empty depth-{Math.min(row.depth, 3)}">{row.text}</div>
					{/if}
				{/each}
				{#if lens === 'all' && structure.goals.length === 0 && structure.loosePlans.length === 0 && openLooseCount === 0}
					<div class="empty-state">
						<p class="font-medium text-foreground">Nothing here yet</p>
						<p>Goals, plans and tasks you add show up here as one tree.</p>
					</div>
				{/if}
			</div>
			{#if payload.truncated}
				<p class="hint px-3 py-2">Showing the first 2,000 tasks.</p>
			{/if}
		{/if}
	{/if}
	<!-- Archived goals, plans, milestones and tasks, each with Restore. -->
	<ArchivedItems {projectId} {canEdit} onRestored={() => refreshSoon(0)} />
</div>

<style>
	.structure {
		display: grid;
		/* One column that never grows past the card: a wide toolbar must wrap, not widen rows. */
		grid-template-columns: minmax(0, 1fr);
		gap: 10px;
	}
	.toolbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		border-bottom: 1px solid hsl(var(--border) / 0.6);
		padding-bottom: 12px;
	}
	.toolbar-right {
		display: flex;
		flex: 1 1 260px;
		flex-wrap: wrap;
		align-items: center;
		justify-content: flex-end;
		gap: 8px;
		min-width: 0;
	}
	.lenses {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}
	.lens {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 36px;
		border-radius: 999px;
		border: 1px solid hsl(var(--border));
		padding: 0 12px;
		font-size: 0.8125rem;
		font-weight: 500;
		color: hsl(var(--muted-foreground));
		transition:
			background-color var(--motion-hover) var(--ease-out),
			color var(--motion-hover) var(--ease-out);
	}
	.lens:hover {
		color: hsl(var(--foreground));
		background: hsl(var(--muted));
	}
	.lens[aria-pressed='true'] {
		border-color: hsl(var(--foreground));
		background: hsl(var(--foreground));
		color: hsl(var(--background));
	}
	.lens-count {
		font-size: 0.6875rem;
		opacity: 0.75;
	}
	.search {
		display: flex;
		flex: 1 1 140px;
		max-width: 240px;
		min-height: 36px;
		align-items: center;
		gap: 6px;
		border-radius: 8px;
		border: 1px solid hsl(var(--border-strong));
		padding: 0 10px;
		background: hsl(var(--background));
	}
	.search input {
		width: 100%;
		min-width: 0;
		border: 0;
		background: transparent;
		font-size: 0.875rem;
		color: hsl(var(--foreground));
		outline: none;
	}
	.search:focus-within {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 1px;
	}
	.trail-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 6px;
		border-radius: 10px;
		background: hsl(var(--accent) / 0.08);
		padding: 6px 8px 6px 12px;
		font-size: 0.8125rem;
	}
	.trail-label {
		margin-right: 4px;
		font-size: 0.6875rem;
		font-weight: 600;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: hsl(var(--muted-foreground));
	}
	.trail-step {
		max-width: 260px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: hsl(var(--muted-foreground));
	}
	.trail-step.link:hover {
		color: hsl(var(--foreground));
		text-decoration: underline;
	}
	.trail-step.loose {
		color: hsl(var(--accent));
	}
	.trail-step.current {
		font-weight: 600;
		color: hsl(var(--foreground));
	}
	.icon-btn {
		display: grid;
		place-items: center;
		width: 28px;
		height: 28px;
		border-radius: 6px;
		color: hsl(var(--muted-foreground));
	}
	.icon-btn:hover {
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
	}
	.list-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 12px;
		padding: 0 4px;
	}
	.link-btn {
		min-height: 32px;
		font-size: 0.8125rem;
		font-weight: 500;
		color: hsl(var(--muted-foreground));
	}
	.link-btn:hover,
	.link-btn[aria-pressed='true'] {
		color: hsl(var(--foreground));
	}
	.hint {
		font-size: 0.75rem;
		color: hsl(var(--muted-foreground));
	}
	.rows {
		display: grid;
		align-content: start;
		gap: 1px;
		padding-bottom: 16px;
	}
	.row-wrap.goal:not(:first-child) {
		margin-top: 10px;
		border-top: 1px solid hsl(var(--border) / 0.6);
		padding-top: 8px;
	}
	.depth-1 {
		--indent: 28px;
	}
	.depth-2 {
		--indent: 56px;
	}
	.depth-3 {
		--indent: 84px;
	}
	.compact .depth-1 {
		--indent: 16px;
	}
	.compact .depth-2 {
		--indent: 32px;
	}
	@media (max-width: 639px) {
		.depth-1 {
			--indent: 14px;
		}
		.depth-2 {
			--indent: 28px;
		}
	}
	.row {
		position: relative;
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		align-items: center;
		gap: 2px;
		margin-left: var(--indent, 0);
		min-height: 44px;
		border-radius: 8px;
		transition: background-color var(--motion-hover) var(--ease-out);
	}
	.row:hover {
		background: hsl(var(--muted));
	}
	.row.trail::before,
	.row.sel::before {
		content: '';
		position: absolute;
		left: -6px;
		top: 8px;
		bottom: 8px;
		width: 3px;
		border-radius: 2px;
		background: hsl(var(--accent) / 0.5);
	}
	.row.sel {
		background: hsl(var(--accent) / 0.12);
	}
	.row.sel::before {
		background: hsl(var(--accent));
	}
	.row.sel .title {
		color: hsl(var(--accent));
	}
	.row.dropping {
		background: hsl(var(--accent) / 0.16);
		outline: 2px dashed hsl(var(--accent));
		outline-offset: -2px;
	}
	.row.dragging {
		opacity: 0.45;
	}
	[draggable='true'] > .row {
		cursor: grab;
	}
	.caret,
	.caret-space {
		display: grid;
		place-items: center;
		width: 28px;
		height: 36px;
		color: hsl(var(--muted-foreground));
	}
	.caret {
		border-radius: 6px;
	}
	.caret:hover {
		color: hsl(var(--foreground));
	}
	.main {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		min-width: 0;
		padding: 4px 6px 4px 0;
		text-align: left;
	}
	.main:focus-visible,
	.caret:focus-visible,
	.tool:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
		border-radius: 8px;
	}
	.glyph {
		display: grid;
		place-items: center;
		width: 22px;
		color: hsl(var(--muted-foreground));
	}
	.kind-goal .glyph {
		color: hsl(var(--accent));
	}
	.kind-plan .glyph {
		color: hsl(var(--foreground));
	}
	.text {
		display: grid;
		min-width: 0;
	}
	.title {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.875rem;
		color: hsl(var(--foreground));
	}
	.kind-goal .title {
		font-size: 1rem;
		font-weight: 650;
	}
	.kind-plan .title {
		font-weight: 600;
	}
	.closed .title {
		color: hsl(var(--muted-foreground));
	}
	.kind-task.closed .title {
		text-decoration: line-through;
	}
	.crumb {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.75rem;
		color: hsl(var(--muted-foreground));
	}
	.crumb.loose {
		color: hsl(var(--accent));
	}
	.meta {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}
	.date,
	.roll {
		font-size: 0.75rem;
		white-space: nowrap;
		color: hsl(var(--muted-foreground));
	}
	.date.overdue {
		color: hsl(var(--destructive));
	}
	.roll {
		min-width: 76px;
		text-align: right;
		color: hsl(var(--foreground) / 0.8);
	}
	.bar {
		display: block;
		width: 72px;
		height: 5px;
		overflow: hidden;
		border-radius: 3px;
		background: hsl(var(--muted));
	}
	.roll-short {
		display: none;
		font-size: 0.75rem;
		white-space: nowrap;
		color: hsl(var(--muted-foreground));
	}
	.compact .bar,
	.compact .roll {
		display: none;
	}
	.compact .roll-short {
		display: inline;
	}
	.bar > span {
		display: block;
		height: 100%;
		background: hsl(var(--success));
	}
	.pill {
		border-radius: 999px;
		padding: 2px 8px;
		font-size: 0.6875rem;
		font-weight: 600;
	}
	.pill.blocked {
		background: hsl(var(--destructive) / 0.12);
		color: hsl(var(--destructive));
	}
	.aim {
		display: inline-flex;
		max-width: 200px;
		align-items: center;
		gap: 6px;
		overflow: hidden;
		border-radius: 999px;
		background: hsl(var(--info) / 0.1);
		padding: 2px 9px;
		font-size: 0.6875rem;
		white-space: nowrap;
		text-overflow: ellipsis;
		color: hsl(var(--info));
	}
	.by-buildos {
		color: hsl(var(--accent));
	}
	.diamond {
		display: inline-block;
		flex: none;
		width: 10px;
		height: 10px;
		transform: rotate(45deg);
		border: 2px solid hsl(var(--info));
		background: hsl(var(--background));
	}
	.diamond.filled {
		background: hsl(var(--info));
	}
	.diamond.small {
		width: 7px;
		height: 7px;
		border-width: 0;
		background: hsl(var(--info));
	}
	.row-tools {
		display: flex;
		align-items: center;
		gap: 2px;
		padding-right: 4px;
		opacity: 0;
		transition: opacity var(--motion-hover) var(--ease-out);
	}
	.row:hover .row-tools,
	.row.sel .row-tools,
	.row-tools:focus-within {
		opacity: 1;
	}
	@media (pointer: coarse) {
		.row-tools {
			opacity: 1;
		}
	}
	.tool {
		min-height: 32px;
		border-radius: 6px;
		padding: 0 8px;
		font-size: 0.75rem;
		font-weight: 500;
		color: hsl(var(--muted-foreground));
	}
	.tool:hover,
	.tool[aria-expanded='true'] {
		background: hsl(var(--background));
		color: hsl(var(--foreground));
	}
	.milestones {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		margin: 2px 0 6px 58px;
	}
	.ms-chip {
		display: inline-flex;
		max-width: 280px;
		min-height: 32px;
		align-items: center;
		gap: 7px;
		border-radius: 8px;
		border: 1px solid hsl(var(--border));
		padding: 0 10px;
		font-size: 0.75rem;
		color: hsl(var(--foreground) / 0.85);
	}
	.ms-chip:hover {
		background: hsl(var(--muted));
	}
	.ms-chip.done {
		color: hsl(var(--muted-foreground));
	}
	.ms-chip.next {
		border-color: hsl(var(--accent));
		background: hsl(var(--accent) / 0.08);
	}
	.ms-chip.next .diamond {
		border-color: hsl(var(--accent));
		background: hsl(var(--accent));
	}
	.ms-chip.sel {
		outline: 2px solid hsl(var(--accent));
		outline-offset: -1px;
	}
	.ms-date {
		font-weight: 600;
		white-space: nowrap;
	}
	.ms-chip.next .ms-date {
		color: hsl(var(--accent));
	}
	.ms-title {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.compact .milestones {
		margin-left: 30px;
	}
	.suggest {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 8px;
		margin: 0 0 4px calc(var(--indent, 0px) + 58px);
		font-size: 0.75rem;
		color: hsl(var(--muted-foreground));
	}
	.suggest strong {
		font-weight: 600;
		color: hsl(var(--foreground));
	}
	.chip-btn {
		display: inline-flex;
		min-height: 28px;
		align-items: center;
		gap: 4px;
		border-radius: 999px;
		border: 1px solid hsl(var(--border-strong));
		padding: 0 10px;
		font-size: 0.75rem;
		font-weight: 500;
		color: hsl(var(--foreground));
	}
	.chip-btn.yes {
		border-color: hsl(var(--accent));
		color: hsl(var(--accent));
	}
	.chip-btn:hover {
		background: hsl(var(--muted));
	}
	.move-menu {
		display: grid;
		gap: 1px;
		max-height: 320px;
		margin: 2px 0 8px calc(var(--indent, 0px) + 30px);
		overflow: auto;
		border-radius: 10px;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
		padding: 6px;
		box-shadow: 0 10px 28px -16px hsl(var(--foreground) / 0.4);
	}
	.move-head {
		padding: 4px 8px 6px;
		font-size: 0.75rem;
		font-weight: 600;
		color: hsl(var(--muted-foreground));
	}
	.move-option {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		align-items: center;
		gap: 8px;
		min-height: 40px;
		border-radius: 8px;
		padding: 0 8px;
		text-align: left;
		font-size: 0.8125rem;
	}
	.move-option:hover,
	.move-option:focus-visible {
		background: hsl(var(--muted));
		outline: none;
	}
	.move-title {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.move-kind {
		font-size: 0.6875rem;
		color: hsl(var(--muted-foreground));
	}
	.move-empty {
		padding: 8px;
		font-size: 0.75rem;
		color: hsl(var(--muted-foreground));
	}
	.section {
		margin-top: 14px;
		border-radius: 10px;
		border-top: 1px solid hsl(var(--border) / 0.6);
		padding-top: 6px;
	}
	.section.loose {
		border: 1px dashed hsl(var(--accent) / 0.6);
		background: hsl(var(--accent) / 0.04);
		padding: 4px 6px 8px;
	}
	.section.dropping {
		outline: 2px dashed hsl(var(--accent));
		background: hsl(var(--accent) / 0.12);
	}
	.section-head {
		display: flex;
		width: 100%;
		min-height: 40px;
		align-items: center;
		gap: 8px;
		border-radius: 8px;
		padding: 0 6px;
		text-align: left;
		color: hsl(var(--muted-foreground));
	}
	.section-head:hover {
		color: hsl(var(--foreground));
	}
	.section-title {
		font-size: 0.75rem;
		font-weight: 700;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: hsl(var(--foreground));
	}
	.section.loose .section-title {
		color: hsl(var(--accent));
	}
	.section-count {
		font-size: 0.75rem;
		font-weight: 400;
		letter-spacing: 0;
		text-transform: none;
		color: hsl(var(--muted-foreground));
	}
	.loose-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 12px;
		padding: 2px 8px 4px 34px;
	}
	.sort-btn {
		display: inline-flex;
		min-height: 36px;
		align-items: center;
		gap: 6px;
		border-radius: 8px;
		background: hsl(var(--accent));
		padding: 0 14px;
		font-size: 0.8125rem;
		font-weight: 600;
		color: hsl(var(--accent-foreground));
	}
	.sort-btn:disabled {
		opacity: 0.7;
	}
	.heading {
		margin-left: calc(var(--indent, 0px) + 6px);
		padding: 10px 6px 2px;
		font-size: 0.6875rem;
		font-weight: 600;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: hsl(var(--muted-foreground));
	}
	.empty {
		margin-left: calc(var(--indent, 0px) + 34px);
		padding: 6px 0;
		font-size: 0.8125rem;
		color: hsl(var(--muted-foreground));
	}
	.empty-state {
		display: grid;
		gap: 4px;
		padding: 32px 12px;
		text-align: center;
		font-size: 0.875rem;
		color: hsl(var(--muted-foreground));
	}
	.notice.error {
		display: flex;
		align-items: center;
		gap: 12px;
		border-radius: 8px;
		border: 1px solid hsl(var(--destructive) / 0.3);
		background: hsl(var(--destructive) / 0.08);
		padding: 12px;
		font-size: 0.875rem;
	}
	.skeleton {
		display: grid;
		gap: 10px;
		padding: 8px 4px;
	}
	.skeleton-row {
		height: 36px;
		border-radius: 8px;
		background: hsl(var(--muted));
		animation: pulse 1.6s ease-in-out infinite;
	}
	@media (prefers-reduced-motion: reduce) {
		.skeleton-row {
			animation: none;
		}
	}
	@keyframes pulse {
		50% {
			opacity: 0.55;
		}
	}
	@media (max-width: 639px) {
		.bar,
		.roll,
		.aim,
		.hint,
		.holder-date {
			display: none;
		}
		.roll-short {
			display: inline;
		}
		.milestones {
			margin-left: 30px;
		}
		.suggest {
			margin-left: 30px;
		}
		.toolbar-right {
			flex-basis: 100%;
			justify-content: flex-start;
		}
		.search {
			flex: 1 1 120px;
			max-width: none;
		}
		/* Phones: the Outline / Board / Timeline switch shows icons only (each keeps its name). */
		.toolbar-right :global(.view-switch span) {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
			white-space: nowrap;
		}
		/* The filters stay one row you can swipe. */
		.lenses {
			flex-wrap: nowrap;
			max-width: 100%;
			overflow-x: auto;
			scrollbar-width: none;
		}
		.lens {
			flex: none;
		}
	}
</style>
