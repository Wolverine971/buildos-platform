<!-- apps/web/src/lib/components/ontology/linked-entities/LinkedEntities.svelte -->
<!--
	Self-contained component for displaying and managing entity relationships.

	Performance optimizations:
	- Accepts optional initialLinkedEntities prop from parent /full endpoint
	- Defers available entities fetching until user clicks "Add"
	- Caches loaded available entities per kind

	Documentation: /apps/web/docs/features/ontology/LINKED_ENTITIES_COMPONENT.md

	Usage:
	<LinkedEntities
		sourceId={task.id}
		sourceKind="task"
		projectId={projectId}
		initialLinkedEntities={dataFromFullEndpoint?.linkedEntities}
		onEntityClick={(kind, id) => openModal(kind, id)}
		onLinksChanged={() => refreshParent()}
	/>

	Shows what is linked first (clickable rows). "Edit" adds remove buttons and, above them,
	one add row per linkable kind laid out as the work's ladder (goal › milestone › plan › task,
	then risks and documents apart). With nothing linked, the add rows show right away.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { toastService } from '$lib/stores/toast.store';
	import type {
		EntityKind,
		LinkedEntitiesResult,
		LinkedEntity,
		AvailableEntity
	} from './linked-entities.types';
	import { ENTITY_SECTIONS, ALLOWED_LINKS } from './linked-entities.types';
	import {
		fetchLinkedEntities,
		fetchAvailableEntities,
		linkEntities,
		unlinkEntity
	} from './linked-entities.service';
	import { Check, ChevronDown, Loader, Pencil, Plus } from 'lucide-svelte';
	import LinkedEntitiesItem from './LinkedEntitiesItem.svelte';
	import LinkPickerModal from './LinkPickerModal.svelte';
	import { ENTITY_KIND_ICONS } from './linked-entities-icons';

	interface Props {
		sourceId: string;
		sourceKind: EntityKind;
		projectId: string;
		/** Pre-loaded linked entities from parent /full endpoint - skips initial fetch */
		initialLinkedEntities?: LinkedEntitiesResult;
		onLoaded?: (linkedEntities: LinkedEntitiesResult) => void;
		onEntityClick?: (kind: EntityKind, id: string) => void;
		onLinksChanged?: () => void;
		allowedEntityTypes?: EntityKind[];
		readOnly?: boolean;
		collapsible?: boolean;
		defaultExpanded?: boolean;
	}

	let {
		sourceId,
		sourceKind,
		projectId,
		initialLinkedEntities,
		onLoaded,
		onEntityClick,
		onLinksChanged,
		allowedEntityTypes,
		readOnly = false,
		collapsible = false,
		defaultExpanded = true
	}: Props = $props();

	interface SourceSession {
		sourceId: string;
		sourceKind: EntityKind;
		projectId: string;
		epoch: number;
	}

	function emptyLinkedEntities(): LinkedEntitiesResult {
		return {
			tasks: [],
			plans: [],
			goals: [],
			milestones: [],
			documents: [],
			risks: [],
			events: [],
			requirements: []
		};
	}

	function emptyAvailableEntitiesCache(): Record<EntityKind, AvailableEntity[]> {
		return {
			task: [],
			plan: [],
			goal: [],
			milestone: [],
			document: [],
			risk: [],
			event: [],
			requirement: []
		};
	}

	function normalizeLinkedEntities(value: LinkedEntitiesResult): LinkedEntitiesResult {
		return {
			tasks: value.tasks ?? [],
			plans: value.plans ?? [],
			goals: value.goals ?? [],
			milestones: value.milestones ?? [],
			documents: value.documents ?? [],
			risks: value.risks ?? [],
			events: value.events ?? [],
			requirements: value.requirements ?? []
		};
	}

	// State
	let isLoading = $state(true);
	let error = $state<string | null>(null);
	let linkedEntities = $state<LinkedEntitiesResult>(emptyLinkedEntities());

	// Track which kinds have been loaded for available entities
	let loadedAvailableKinds = $state<Set<EntityKind>>(new Set());
	let availableEntitiesCache = $state<Record<EntityKind, AvailableEntity[]>>(
		emptyAvailableEntitiesCache()
	);
	let loadingAvailableKind = $state<EntityKind | null>(null);
	let linksEditMode = $state(false);
	let linkExpansionOverride = $state<boolean | null>(null);
	let showAllLinks = $state(false);

	// Link picker modal state
	let showLinkPicker = $state(false);
	let linkPickerKind = $state<EntityKind>('task');

	// Plain request ownership state: these values coordinate async work but are not rendered.
	let sourceSessionEpoch = 0;
	let linkedEntitiesLoadRequestId = 0;
	let linkedEntitiesLoadController: AbortController | null = null;
	let availableLoadRequestId = 0;
	let availableLoadController: AbortController | null = null;
	let linkPickerOpenRequestId = 0;

	// Filter sections based on ALLOWED_LINKS rules and optional allowedEntityTypes prop
	const visibleSections = $derived.by(() => {
		// Start with sections that are allowed by the ALLOWED_LINKS rules for this source kind
		const allowedByRules = ALLOWED_LINKS[sourceKind] || [];
		let sections = ENTITY_SECTIONS.filter((s) => allowedByRules.includes(s.kind));

		// Further filter by allowedEntityTypes prop if specified (intersection)
		if (allowedEntityTypes && allowedEntityTypes.length > 0) {
			sections = sections.filter((s) => allowedEntityTypes.includes(s.kind));
		}

		return sections;
	});

	// Reactive mapping of entities by kind - fixes Svelte 5 reactivity with function calls
	const entitiesByKind = $derived.by(() => ({
		task: linkedEntities.tasks,
		plan: linkedEntities.plans,
		goal: linkedEntities.goals,
		milestone: linkedEntities.milestones,
		document: linkedEntities.documents,
		risk: linkedEntities.risks,
		event: linkedEntities.events,
		requirement: linkedEntities.requirements
	}));

	// Reactive mapping of available counts by kind
	const availableCountByKind = $derived.by(() => {
		const counts: Record<EntityKind, number> = {
			task: -1,
			plan: -1,
			goal: -1,
			milestone: -1,
			document: -1,
			risk: -1,
			event: -1,
			requirement: -1
		};
		for (const kind of [
			'task',
			'plan',
			'goal',
			'milestone',
			'document',
			'risk',
			'event',
			'requirement'
		] as EntityKind[]) {
			if (!loadedAvailableKinds.has(kind)) {
				counts[kind] = -1;
			} else {
				const available = availableEntitiesCache[kind] || [];
				counts[kind] = available.filter((e) => !e.isLinked).length;
			}
		}
		return counts;
	});

	function captureSourceSession(): SourceSession {
		return { sourceId, sourceKind, projectId, epoch: sourceSessionEpoch };
	}

	function hasValidSource(session: SourceSession): boolean {
		return Boolean(session.sourceId && session.sourceKind && session.projectId);
	}

	function isCurrentSourceSession(session: SourceSession): boolean {
		return (
			session.epoch === sourceSessionEpoch &&
			session.sourceId === sourceId &&
			session.sourceKind === sourceKind &&
			session.projectId === projectId &&
			hasValidSource(session)
		);
	}

	function isAbortError(value: unknown): boolean {
		return value instanceof DOMException
			? value.name === 'AbortError'
			: value instanceof Error && value.name === 'AbortError';
	}

	function cancelLinkedEntitiesLoad() {
		linkedEntitiesLoadRequestId += 1;
		linkedEntitiesLoadController?.abort();
		linkedEntitiesLoadController = null;
	}

	function cancelAvailableLoad() {
		availableLoadRequestId += 1;
		availableLoadController?.abort();
		availableLoadController = null;
	}

	function invalidateSourceSession(session: SourceSession) {
		if (session.epoch !== sourceSessionEpoch) return;
		sourceSessionEpoch += 1;
		cancelLinkedEntitiesLoad();
		cancelAvailableLoad();
		linkPickerOpenRequestId += 1;
	}

	function resetSourceView() {
		isLoading = false;
		error = null;
		linkedEntities = emptyLinkedEntities();
		loadedAvailableKinds = new Set();
		availableEntitiesCache = emptyAvailableEntitiesCache();
		loadingAvailableKind = null;
		linksEditMode = false;
		linkExpansionOverride = null;
		showAllLinks = false;
		showLinkPicker = false;
	}

	function isCurrentLinkedEntitiesLoad(
		session: SourceSession,
		requestId: number,
		controller: AbortController
	): boolean {
		return (
			isCurrentSourceSession(session) &&
			requestId === linkedEntitiesLoadRequestId &&
			controller === linkedEntitiesLoadController &&
			!controller.signal.aborted
		);
	}

	// Source props own the full view lifecycle. Cleanup invalidates work before the replacement
	// effect runs, so even transports that ignore abort cannot write across source identities.
	$effect(() => {
		const requestedSourceId = sourceId;
		const requestedSourceKind = sourceKind;
		const requestedProjectId = projectId;
		const requestedInitialLinkedEntities = initialLinkedEntities;

		cancelLinkedEntitiesLoad();
		cancelAvailableLoad();
		linkPickerOpenRequestId += 1;
		sourceSessionEpoch += 1;
		const session: SourceSession = {
			sourceId: requestedSourceId,
			sourceKind: requestedSourceKind,
			projectId: requestedProjectId,
			epoch: sourceSessionEpoch
		};

		resetSourceView();

		if (hasValidSource(session)) {
			if (requestedInitialLinkedEntities) {
				linkedEntities = normalizeLinkedEntities(requestedInitialLinkedEntities);
			} else {
				untrack(() => void loadData(session));
			}
		}

		return () => invalidateSourceSession(session);
	});

	async function loadData(session = captureSourceSession()): Promise<boolean> {
		if (!isCurrentSourceSession(session)) return false;

		cancelLinkedEntitiesLoad();
		const requestId = linkedEntitiesLoadRequestId;
		const controller = new AbortController();
		linkedEntitiesLoadController = controller;
		const onLoadedForRequest = onLoaded;
		isLoading = true;
		error = null;

		try {
			// Performance: skip fetching available entities on initial load.
			const result = await fetchLinkedEntities(
				session.sourceId,
				session.sourceKind,
				session.projectId,
				{ includeAvailable: false, signal: controller.signal }
			);

			if (!isCurrentLinkedEntitiesLoad(session, requestId, controller)) return false;
			linkedEntities = normalizeLinkedEntities(result.linkedEntities);
			onLoadedForRequest?.(result.linkedEntities);
			return true;
		} catch (err) {
			if (!isCurrentLinkedEntitiesLoad(session, requestId, controller)) return false;
			if (isAbortError(err)) return false;

			const message = err instanceof Error ? err.message : 'Failed to load linked entities';
			error = message;
			console.error('[LinkedEntities] Load error:', err);
			return false;
		} finally {
			if (isCurrentLinkedEntitiesLoad(session, requestId, controller)) {
				linkedEntitiesLoadController = null;
				isLoading = false;
			}
		}
	}

	/**
	 * Lazy-load available entities for a specific kind when user clicks "Add"
	 */
	async function loadAvailableForKind(
		kind: EntityKind,
		session = captureSourceSession()
	): Promise<AvailableEntity[] | null> {
		if (!isCurrentSourceSession(session)) return null;

		// Return cached if already loaded
		if (loadedAvailableKinds.has(kind)) {
			return availableEntitiesCache[kind];
		}

		cancelAvailableLoad();
		const requestId = availableLoadRequestId;
		const controller = new AbortController();
		availableLoadController = controller;
		loadingAvailableKind = kind;

		try {
			// Get IDs of already-linked entities of this kind
			const linkedIds = entitiesByKind[kind].map((e) => e.id);

			const entities = await fetchAvailableEntities(
				session.sourceId,
				session.sourceKind,
				session.projectId,
				kind,
				linkedIds,
				{ signal: controller.signal }
			);

			if (
				!isCurrentSourceSession(session) ||
				requestId !== availableLoadRequestId ||
				controller !== availableLoadController ||
				controller.signal.aborted
			) {
				return null;
			}

			// Cache the results
			availableEntitiesCache[kind] = entities;
			loadedAvailableKinds = new Set([...loadedAvailableKinds, kind]);

			return entities;
		} catch (err) {
			if (
				!isCurrentSourceSession(session) ||
				requestId !== availableLoadRequestId ||
				controller !== availableLoadController ||
				controller.signal.aborted
			) {
				return null;
			}
			if (isAbortError(err)) return null;

			const message =
				err instanceof Error ? err.message : 'Failed to load available entities';
			toastService.error(message);
			console.error('[LinkedEntities] Load available error:', err);
			return [];
		} finally {
			if (
				isCurrentSourceSession(session) &&
				requestId === availableLoadRequestId &&
				controller === availableLoadController
			) {
				availableLoadController = null;
				if (loadingAvailableKind === kind) loadingAvailableKind = null;
			}
		}
	}

	async function handleAddClick(kind: EntityKind) {
		const session = captureSourceSession();
		if (!isCurrentSourceSession(session)) return;
		const openRequestId = ++linkPickerOpenRequestId;

		// Load available entities for this kind if not already loaded
		if (!loadedAvailableKinds.has(kind)) {
			const result = await loadAvailableForKind(kind, session);
			if (result === null) return;
		}

		if (!isCurrentSourceSession(session) || openRequestId !== linkPickerOpenRequestId) return;
		linkPickerKind = kind;
		showLinkPicker = true;
	}

	async function handleRemoveLink(entity: LinkedEntity, kind: EntityKind) {
		const session = captureSourceSession();
		if (!isCurrentSourceSession(session)) return;
		const onLinksChangedForRequest = onLinksChanged;

		// Optimistic update: remove the entity, remembering where it was
		const removedFrom: Array<[keyof LinkedEntitiesResult, number]> = [];
		for (const key of Object.keys(linkedEntities) as (keyof LinkedEntitiesResult)[]) {
			const index = linkedEntities[key].findIndex((e) => e.edge_id === entity.edge_id);
			if (index === -1) continue;
			removedFrom.push([key, index]);
			linkedEntities[key] = linkedEntities[key].filter((e) => e.edge_id !== entity.edge_id);
		}

		try {
			await unlinkEntity({
				sourceId: session.sourceId,
				sourceKind: session.sourceKind,
				projectId: session.projectId,
				linkedEntity: entity,
				linkedKind: kind
			});
			if (!isCurrentSourceSession(session)) return;

			toastService.success('Link removed');
			// Invalidate available cache since something was unlinked
			loadedAvailableKinds = new Set();
			onLinksChangedForRequest?.();
		} catch (err) {
			if (!isCurrentSourceSession(session)) return;

			// Revert only this link. Restoring a whole snapshot would resurrect other
			// links removed successfully while this request was in flight.
			for (const [key, index] of removedFrom) {
				if (linkedEntities[key].some((e) => e.edge_id === entity.edge_id)) continue;
				const restored = [...linkedEntities[key]];
				restored.splice(Math.min(index, restored.length), 0, entity);
				linkedEntities[key] = restored;
			}
			const message = err instanceof Error ? err.message : 'Failed to remove link';
			toastService.error(message);
		}
	}

	async function handleLinksAdded(targetIds: string[]) {
		if (targetIds.length === 0) return;
		const session = captureSourceSession();
		if (!isCurrentSourceSession(session)) return;
		const targetKind = linkPickerKind;
		const onLinksChangedForRequest = onLinksChanged;

		try {
			await linkEntities({
				sourceId: session.sourceId,
				sourceKind: session.sourceKind,
				targetIds,
				targetKind,
				projectId: session.projectId
			});
			if (!isCurrentSourceSession(session)) return;

			toastService.success(
				`Linked ${targetIds.length} ${targetIds.length === 1 ? 'item' : 'items'}`
			);

			// Reload linked entities to get fresh data with edge IDs
			await loadData(session);
			if (!isCurrentSourceSession(session)) return;

			// Invalidate available cache since something was linked
			loadedAvailableKinds = new Set();
			onLinksChangedForRequest?.();
		} catch (err) {
			if (!isCurrentSourceSession(session)) return;

			const message = err instanceof Error ? err.message : 'Failed to create links';
			toastService.error(message);
		} finally {
			if (isCurrentSourceSession(session) && linkPickerKind === targetKind) {
				showLinkPicker = false;
			}
		}
	}

	// Reactive getter for available entities (used by modal)
	const availableForSelectedKind = $derived(availableEntitiesCache[linkPickerKind] || []);
	const contentVisible = $derived(!collapsible || (linkExpansionOverride ?? defaultExpanded));
	const linkedTotal = $derived.by(() => {
		return visibleSections.reduce((total, section) => {
			return total + (entitiesByKind[section.kind]?.length ?? 0);
		}, 0);
	});
	// With nothing linked there is nothing to look at, so go straight to the add buttons.
	const editing = $derived(!readOnly && (linksEditMode || linkedTotal === 0));

	// Read top-down: what this serves (goals, milestones), how (plans, tasks), then references.
	const VIEW_ORDER: EntityKind[] = [
		'goal',
		'milestone',
		'plan',
		'task',
		'document',
		'requirement',
		'risk',
		'event'
	];
	const COLLAPSED_LIMIT = 6;

	// The add list reads as the work's ladder: goal › milestone › plan › task, each a step
	// in from the one above. Risks and documents sit apart, since they hang off any level.
	const LADDER: EntityKind[] = ['goal', 'milestone', 'plan', 'task'];
	const APART: EntityKind[] = ['risk', 'document', 'requirement', 'event'];
	const ladderSections = $derived(
		LADDER.flatMap((kind) => visibleSections.filter((section) => section.kind === kind))
	);
	const apartSections = $derived(
		APART.flatMap((kind) => visibleSections.filter((section) => section.kind === kind))
	);

	// What is linked reads as the same ladder: each kind present steps in from the one above
	// (a goal, then its milestone, plan, task), and risks and documents sit apart below.
	const linkedRows = $derived.by(() => {
		const rows: Array<{
			entity: LinkedEntity;
			config: (typeof visibleSections)[number];
			depth: number;
			divider: boolean;
		}> = [];
		let step = 0;
		for (const kind of LADDER) {
			const config = visibleSections.find((section) => section.kind === kind);
			const entities = config ? (entitiesByKind[kind] ?? []) : [];
			if (!config || entities.length === 0) continue;
			for (const entity of entities) rows.push({ entity, config, depth: step, divider: false });
			step += 1;
		}
		const ladderCount = rows.length;
		for (const kind of APART) {
			const config = visibleSections.find((section) => section.kind === kind);
			if (!config) continue;
			for (const entity of entitiesByKind[kind] ?? [])
				rows.push({
					entity,
					config,
					depth: 0,
					divider: ladderCount > 0 && rows.length === ladderCount
				});
		}
		return rows;
	});
	const shownRows = $derived(
		showAllLinks || editing ? linkedRows : linkedRows.slice(0, COLLAPSED_LIMIT)
	);
	const hiddenRowCount = $derived(linkedRows.length - shownRows.length);

	const linkedTypeSummary = $derived.by(() => {
		if (error) return 'Links unavailable';

		const summaries: string[] = [];

		for (const kind of VIEW_ORDER) {
			const section = visibleSections.find((s) => s.kind === kind);
			if (!section) continue;
			const count = entitiesByKind[section.kind]?.length ?? 0;
			if (count === 0) continue;
			summaries.push(
				`${count} ${(count === 1 ? section.label : section.labelPlural).toLowerCase()}`
			);
		}

		if (summaries.length === 0) return 'Nothing linked yet';

		const visibleSummaries = summaries.slice(0, 3);
		const extraCount = summaries.length - visibleSummaries.length;
		return `${visibleSummaries.join(', ')}${extraCount > 0 ? ` +${extraCount} more` : ''}`;
	});

	function toggleContent() {
		if (!collapsible) return;
		const nextExpanded = !contentVisible;
		linkExpansionOverride = nextExpanded;
		if (!nextExpanded) {
			linksEditMode = false;
		}
	}
</script>

<div class="overflow-hidden rounded-xl border border-border bg-card tx tx-frame tx-weak">
	<!-- Header: what is linked, plus Edit/Done -->
	<div class="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-1.5">
		{#if collapsible}
			<button
				type="button"
				class="flex min-w-0 flex-1 items-center gap-1.5 rounded py-1 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-ring pressable"
				onclick={toggleContent}
				aria-expanded={contentVisible}
			>
				<ChevronDown
					class="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform {contentVisible
						? ''
						: '-rotate-90'}"
				/>
				<span class="shrink-0 text-xs font-medium text-foreground">Linked</span>
				<span class="truncate text-xs text-muted-foreground">
					· {isLoading ? 'Loading' : linkedTypeSummary}
				</span>
			</button>
		{:else}
			<p class="min-w-0 truncate py-1 text-xs text-muted-foreground">
				{#if isLoading}
					Loading links
				{:else if error || linkedTotal === 0}
					{linkedTypeSummary}
				{:else}
					{linkedTotal} linked
				{/if}
			</p>
		{/if}

		{#if !readOnly && contentVisible && !isLoading && !error && (linkedTotal > 0 || linksEditMode)}
			<button
				type="button"
				class="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring pressable {linksEditMode
					? 'bg-foreground text-background hover:bg-foreground/90'
					: 'text-muted-foreground hover:bg-muted hover:text-foreground'}"
				onclick={() => (linksEditMode = !linksEditMode)}
				aria-pressed={linksEditMode}
			>
				{#if linksEditMode}
					<Check class="h-3 w-3" />
					Done
				{:else}
					<Pencil class="h-3 w-3" />
					Edit
				{/if}
			</button>
		{/if}
	</div>

	{#if contentVisible}
		{#if isLoading}
			<div class="space-y-1 p-1.5" aria-hidden="true">
				{#each [0, 1, 2] as i (i)}
					<div class="flex items-center gap-2.5 px-2.5 py-2">
						<div class="h-4 w-4 shrink-0 animate-pulse rounded bg-muted"></div>
						<div
							class="h-3.5 animate-pulse rounded bg-muted"
							style="width: {[62, 48, 70][i]}%"
						></div>
					</div>
				{/each}
			</div>
		{:else if error}
			<div class="px-3 py-5 text-center">
				<p class="text-sm text-destructive">{error}</p>
				<button
					type="button"
					class="mt-2 text-xs text-accent hover:underline pressable"
					onclick={() => loadData()}
				>
					Try again
				</button>
			</div>
		{:else}
			{#if editing}
				<div class="add-ladder p-1.5" role="group" aria-label="Link this to">
					{#each ladderSections as section, depth (section.kind)}
						{@render addRow(section, depth)}
					{/each}
					{#if ladderSections.length > 0 && apartSections.length > 0}
						<div class="my-1 border-t border-border/60" aria-hidden="true"></div>
					{/if}
					{#each apartSections as section (section.kind)}
						{@render addRow(section, 0)}
					{/each}
				</div>
			{/if}
			{#if linkedRows.length > 0}
				<ul class="space-y-0.5 p-1.5 {editing ? 'border-t border-border/60' : ''}">
					{#each shownRows as row (row.entity.edge_id ?? row.entity.id)}
						<LinkedEntitiesItem
							entity={row.entity}
							config={row.config}
							depth={row.depth}
							divider={row.divider}
							{editing}
							onRemove={handleRemoveLink}
							onClick={onEntityClick}
						/>
					{/each}
				</ul>
				{#if hiddenRowCount > 0}
					<button
						type="button"
						class="w-full border-t border-border/60 px-3 py-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground pressable"
						onclick={() => (showAllLinks = true)}
					>
						Show {hiddenRowCount} more
					</button>
				{/if}
			{/if}
		{/if}
	{/if}
</div>

{#snippet addRow(section: (typeof visibleSections)[number], depth: number)}
	{@const KindIcon = ENTITY_KIND_ICONS[section.kind]}
	{@const nothingLeft = availableCountByKind[section.kind] === 0}
	<button
		type="button"
		class="add-row group flex w-full items-center gap-2 rounded-lg py-2 pr-2.5 text-left text-sm text-foreground transition-colors hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40 pressable"
		style:padding-left="{10 + depth * 18}px"
		onclick={() => handleAddClick(section.kind)}
		disabled={nothingLeft || loadingAvailableKind !== null}
		aria-label="Add {section.label.toLowerCase()}"
		title={nothingLeft
			? `No ${section.labelPlural.toLowerCase()} left to link`
			: `Link ${section.labelPlural.toLowerCase()}`}
	>
		{#if depth > 0}
			<span class="ladder-elbow" aria-hidden="true"></span>
		{/if}
		<KindIcon class="h-4 w-4 shrink-0 {section.iconColor}" />
		<span class="min-w-0 flex-1 truncate">{section.label}</span>
		{#if loadingAvailableKind === section.kind}
			<Loader class="h-3.5 w-3.5 animate-spin text-muted-foreground" />
		{:else}
			<Plus
				class="h-3.5 w-3.5 text-muted-foreground transition-colors group-hover:text-foreground"
			/>
		{/if}
	</button>
{/snippet}

<!-- Link Picker Modal -->
{#if showLinkPicker}
	<LinkPickerModal
		kind={linkPickerKind}
		availableEntities={availableForSelectedKind}
		onClose={() => (showLinkPicker = false)}
		onConfirm={handleLinksAdded}
	/>
{/if}

<style>
	/* A small elbow from the row above, so each step reads as sitting under it. */
	.ladder-elbow {
		width: 8px;
		height: 12px;
		margin-top: -10px;
		margin-left: -12px;
		margin-right: 2px;
		flex: none;
		border-left: 1px solid hsl(var(--border-strong));
		border-bottom: 1px solid hsl(var(--border-strong));
		border-bottom-left-radius: 4px;
	}
	@media (pointer: coarse) {
		.add-row {
			min-height: 44px;
		}
	}
</style>
