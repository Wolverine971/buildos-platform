<!-- apps/web/src/lib/components/organize/OrganizeView.svelte -->
<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';
	import { beforeNavigate, goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import Modal from '$lib/components/ui/Modal.svelte';
	import ConfirmationModal from '$lib/components/ui/ConfirmationModal.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import OrganizePane from './OrganizePane.svelte';
	import OrganizeProjectPicker from './OrganizeProjectPicker.svelte';
	import PendingChangesTray from './PendingChangesTray.svelte';
	import OrganizeDialogs from './OrganizeDialogs.svelte';
	import { createOrganizePersistence } from './useOrganizePersistence.svelte';
	import { receiptMessage, type OrganizeReceipt } from './organize-api';
	import { toastService } from '$lib/stores/toast.store';
	import { ArrowLeft, CheckSquare, FileText, RefreshCw } from '$lib/icons/lucide';
	import { createOrganizeDrag } from './useOrganizeDrag.svelte';
	import {
		flattenDocumentTree,
		pinnedDocumentReason,
		previewOrganizePlan,
		visibleDocumentTree,
		type OrganizeMove,
		type OrganizeProject,
		type OrganizeRef
	} from './organize-plan';

	let {
		project,
		secondaryProject = null,
		relatedProjects = [],
		initialRef = null,
		initialHistory = false,
		onClose
	}: {
		project: OrganizeProject;
		secondaryProject?: OrganizeProject | null;
		relatedProjects?: { id: string; name: string }[];
		initialRef?: OrganizeRef | null;
		/** Open History on arrival (a saved-move toast's Undo used after leaving Organize). */
		initialHistory?: boolean;
		/**
		 * Inside a project's card: "← project" closes Organize instead of navigating, after
		 * the same "discard planned moves?" check a navigation gets.
		 */
		onClose?: () => void;
	} = $props();
	/** leaveUrl's stand-in when the card closes Organize (no address to go to). */
	const CLOSE = 'organize:close';

	/** Planned moves (or a request in flight) that closing would drop. */
	export function hasPendingWork(): boolean {
		return moves.length > 0 || persistence.busy || persistence.uncertain;
	}

	/** Closes Organize in a card, asking first when moves are planned. */
	export function requestClose() {
		if (persistence.busy || persistence.uncertain) {
			message = 'Finish checking the current request before leaving.';
			return;
		}
		if (moves.length) leaveUrl = CLOSE;
		else onClose?.();
	}
	let refreshedProject = $state.raw<OrganizeProject | null>(null);
	let chosenProject = $state.raw<OrganizeProject | null>(null);
	let moves = $state<OrganizeMove[]>([]);
	let selected = $state<OrganizeRef | null>(null);
	let picked = $state<OrganizeRef | null>(null);
	let mobilePane = $state(0);
	let keyboardPane = $state(0);
	let targetIndex = $state(0);
	let moveRef = $state<OrganizeRef | null>(null);
	let moveDestination = $state('');
	let moveParent = $state('');
	let message = $state('');
	let loading = $state(false);
	let needsRefresh = $state(false);
	let leaveUrl = $state<string | null>(null);
	let controller: AbortController | null = null;
	let refreshing: Promise<boolean> | null = null;
	let root: HTMLElement | undefined = $state();
	// Plain flags: read by navigation guards and toast callbacks, never rendered.
	let leaving = false;
	let destroyed = false;
	let reviewReturn: Element | null = null;
	let reviewWasOpen = false;
	const baseline = $derived([
		refreshedProject ?? project,
		...((chosenProject ?? secondaryProject) ? [chosenProject ?? secondaryProject!] : [])
	]);
	const preview = $derived(previewOrganizePlan(baseline, moves));
	const pendingIds = $derived(new Set(preview.changes.flatMap((change) => change.moved_ids)));
	const destination = $derived(
		preview.projects.find((project) => project.id === moveDestination)
	);
	const folders = $derived(destination ? flattenDocumentTree(destination) : []);
	/** The item the "Move to…" sheet is moving, so the sheet can say what it is. */
	const moving = $derived.by(() => {
		if (!moveRef) return null;
		const source = preview.projects.find((p) => p.id === moveRef!.project_id);
		const items: { id: string; title: string }[] =
			moveRef.kind === 'task' ? (source?.tasks ?? []) : (source?.documents ?? []);
		return items.find((item) => item.id === moveRef!.id)?.title ?? null;
	});
	/** The "Applied N moves" toast; History has the same Undo, so opening it clears the toast. */
	let receiptToast: string | null = null;
	function openHistory() {
		if (receiptToast) toastService.remove(receiptToast);
		receiptToast = null;
		void persistence.openHistory();
	}
	const keyboardProject = $derived(preview.projects[keyboardPane] ?? preview.projects[0]!);
	const keyboardTargets = $derived(
		picked?.kind === 'task'
			? [null]
			: [null, ...flattenDocumentTree(keyboardProject).map((row) => row.node.id)]
	);
	const keyboardParent = $derived(
		keyboardTargets[Math.min(targetIndex, keyboardTargets.length - 1)] ?? null
	);
	const drag = createOrganizeDrag({
		getProjects: () => preview.projects,
		onDrop: (move) => stage(move)
	});
	const persistence = createOrganizePersistence({
		getProjectId: () => project.id,
		onapplied: afterApply
	});
	const locked = $derived(
		loading || persistence.busy || !!persistence.review || persistence.uncertain
	);
	// Undo is rebuilt by the server from fresh snapshots, so a pending pane refresh never blocks it.
	const canUndo = $derived(!moves.length && !locked);
	const activeTarget = $derived(
		drag.target ??
			(picked
				? { destination_project_id: keyboardProject.id, parent_id: keyboardParent }
				: null)
	);

	function stage(move: OrganizeMove, focusMoved = false) {
		if (locked || needsRefresh) return;
		try {
			previewOrganizePlan(baseline, [...moves, move]);
			moves = [...moves, move];
			persistence.clearError();
			const moved = { kind: move.kind, id: move.id, project_id: move.destination_project_id };
			selected = moved;
			picked = null;
			moveRef = null;
			message = 'Move added to the plan. Nothing has been saved.';
			// The row is recreated in its new pane; keep keyboard focus on it.
			if (focusMoved) focusSoon(() => [rowElement(moved), trayHeading()]);
		} catch (error) {
			message = error instanceof Error ? error.message : 'Cannot plan this move.';
		}
	}

	function rowElement(ref: OrganizeRef | null): HTMLElement | null {
		if (!ref || !root) return null;
		return (
			Array.from(root.querySelectorAll<HTMLElement>('[data-organize-row]')).find(
				(row) =>
					row.dataset.organizeId === ref.id && row.dataset.projectId === ref.project_id
			) ?? null
		);
	}
	function trayHeading(): HTMLElement | null {
		return root?.querySelector<HTMLElement>('[data-organize-tray-heading]') ?? null;
	}
	/** Focus the first live candidate after the DOM settles and any closing dialog
	 * has restored focus to its (possibly removed) opener. */
	function focusSoon(candidates: () => (Element | null | undefined)[]) {
		void tick().then(() =>
			requestAnimationFrame(() => {
				// A dialog opened meanwhile owns focus.
				if (destroyed || moveRef || persistence.review || persistence.historyOpen) return;
				for (const element of candidates()) {
					if (!(element instanceof HTMLElement) || !element.isConnected) continue;
					if (element.closest('[inert]')) continue;
					element.focus();
					if (document.activeElement === element) return;
				}
			})
		);
	}
	function returnFocusAfterReview() {
		const origin = reviewReturn;
		reviewReturn = null;
		focusSoon(() => [origin, rowElement(selected), trayHeading()]);
	}
	// DOM side effect only: when a review closes, focus a live element instead of
	// the <body> the inert grid and removed dialog would leave behind.
	$effect(() => {
		if (persistence.review) {
			reviewWasOpen = true;
			return;
		}
		if (!reviewWasOpen) return;
		reviewWasOpen = false;
		returnFocusAfterReview();
	});

	function movable(ref: OrganizeRef): boolean {
		if (locked || needsRefresh) return false;
		const source = preview.projects.find((project) => project.id === ref.project_id);
		const reason = !source?.can_write
			? 'This project is read only.'
			: ref.kind === 'document'
				? pinnedDocumentReason(source, ref.id)
				: null;
		if (reason) {
			message = reason;
			return false;
		}
		return true;
	}

	function closeMoveSheet() {
		const ref = moveRef;
		moveRef = null;
		// An entry from an editor has no opener on this page to return to.
		focusSoon(() => [document.activeElement === document.body ? rowElement(ref) : null]);
	}

	function openMove(ref: OrganizeRef) {
		if (!movable(ref)) return;
		picked = null;
		selected = ref;
		moveRef = ref;
		moveDestination = (preview.projects.find(
			(project) => project.id !== ref.project_id && project.can_write
		) ?? preview.projects.find((project) => project.id === ref.project_id))!.id;
		moveParent = '';
		message = '';
	}

	function appendMove(
		ref: OrganizeRef,
		target: OrganizeProject,
		parentId: string | null
	): OrganizeMove {
		const folder = parentId
			? flattenDocumentTree(target).find((row) => row.node.id === parentId)
			: null;
		return {
			...ref,
			destination_project_id: target.id,
			parent_id: parentId,
			position:
				ref.kind === 'task'
					? 0
					: folder
						? (folder.node.children?.length ?? 0)
						: visibleDocumentTree(target).length
		};
	}

	function rowKey(event: KeyboardEvent, ref: OrganizeRef) {
		if (picked) return; // window handler owns the carry interaction
		if (event.key.toLowerCase() === 'm' && !event.metaKey && !event.ctrlKey) {
			event.preventDefault();
			openMove(ref);
			return;
		}
		if (event.key === ' ') {
			event.preventDefault();
			event.stopPropagation();
			if (!movable(ref)) return;
			picked = ref;
			selected = ref;
			keyboardPane = Math.max(
				0,
				preview.projects.findIndex((project) => project.id === ref.project_id)
			);
			targetIndex = 0;
			message =
				'Picked up. Left and right choose a project; up and down choose a folder. Enter drops; Escape cancels.';
			return;
		}
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			const row = event.currentTarget as HTMLElement;
			const rows = Array.from(
				row
					.closest('[data-organize-pane]')
					?.querySelectorAll<HTMLElement>('[data-organize-row]') ?? []
			);
			rows[rows.indexOf(row) + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
		}
	}

	function cancelCarry() {
		if (picked || drag.active) message = 'Move cancelled.';
		picked = null;
		drag.cancel();
	}

	/** A carry only answers keys pressed on the picked-up row or the page itself,
	 * so typing in a field or pressing another button keeps its normal meaning. */
	function carriesKey(event: KeyboardEvent): boolean {
		const target = event.target;
		if (!(target instanceof HTMLElement)) return true;
		if (target.isContentEditable || target.closest('input, textarea, select')) return false;
		const control = target.closest<HTMLElement>(
			'button, a[href], summary, [role="button"], [role="menuitem"], [role="option"]'
		);
		if (!control) return true;
		return (
			control.hasAttribute('data-organize-row') &&
			control.dataset.organizeId === picked?.id &&
			control.dataset.projectId === picked?.project_id
		);
	}

	function windowKey(event: KeyboardEvent) {
		if (locked || persistence.historyOpen || moveRef) return;
		if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
			event.preventDefault();
			void reviewChanges();
			return;
		}
		if (event.key === 'Escape') cancelCarry();
		if (!picked || moveRef || !carriesKey(event)) return;
		if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
			event.preventDefault();
			keyboardPane = event.key === 'ArrowLeft' ? 0 : Math.min(1, preview.projects.length - 1);
			mobilePane = keyboardPane;
			targetIndex = 0;
		} else if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
			event.preventDefault();
			targetIndex = Math.max(
				0,
				Math.min(
					keyboardTargets.length - 1,
					targetIndex + (event.key === 'ArrowDown' ? 1 : -1)
				)
			);
		} else if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			stage(appendMove(picked, keyboardProject, keyboardParent), true);
		}
	}

	async function chooseProject(id: string) {
		if (moves.length || locked || needsRefresh || id === project.id) return;
		controller?.abort();
		const request = new AbortController();
		controller = request;
		loading = true;
		message = '';
		picked = null;
		selected = null;
		drag.cancel();
		try {
			const response = await fetch(
				`/api/onto/organize/snapshot?project_id=${encodeURIComponent(id)}`,
				{ signal: request.signal }
			);
			const body = await response.json();
			if (!response.ok)
				throw new Error(body.error?.message ?? body.error ?? 'Could not open project.');
			if (request.signal.aborted) return;
			chosenProject = body.data.project;
			if (moveRef) moveDestination = id;
			moveParent = '';
			mobilePane = 1;
		} catch (error) {
			if (!request.signal.aborted)
				message = error instanceof Error ? error.message : 'Could not open project.';
		} finally {
			if (!request.signal.aborted) loading = false;
		}
	}

	function resetPlan(undo = false) {
		if (locked) return;
		moves = undo ? moves.slice(0, -1) : [];
		persistence.clearError();
		selected = null;
		picked = null;
		drag.cancel();
		message = undo ? 'Last staged move removed.' : 'Plan discarded.';
		if (needsRefresh && !moves.length) void refreshProjects();
	}

	async function reviewChanges() {
		if (!moves.length || locked || needsRefresh) return;
		picked = null;
		drag.cancel();
		reviewReturn = document.activeElement;
		await persistence.prepare(
			{
				moves: moves.map((move) => ({ ...move })),
				project_versions: Object.fromEntries(
					baseline.map((p) => [p.id, String(p.structure.version)])
				)
			},
			'apply'
		);
		if (!persistence.review) returnFocusAfterReview();
	}
	async function reviewUndo(id: string) {
		if (moves.length) {
			message = 'Apply or discard the pending plan before undoing a saved batch.';
			return;
		}
		// A post-save refresh may still be loading; let it land so panes show the undo.
		if (refreshing) await refreshing;
		if (destroyed) return;
		if (moves.length || persistence.busy || persistence.uncertain || persistence.review) {
			message = 'Finish the current review before undoing a saved batch.';
			return;
		}
		picked = null;
		drag.cancel();
		reviewReturn = document.activeElement;
		await persistence.prepare({ source_batch_id: id }, 'undo');
		if (!persistence.review) returnFocusAfterReview();
	}
	function refreshProjects(): Promise<boolean> {
		const run = loadFreshProjects();
		refreshing = run;
		void run.finally(() => {
			if (refreshing === run) refreshing = null;
		});
		return run;
	}
	async function loadFreshProjects(): Promise<boolean> {
		if (loading || persistence.busy || persistence.uncertain) return false;
		loading = true;
		message = '';
		picked = null;
		drag.cancel();
		controller?.abort();
		const request = new AbortController();
		controller = request;
		try {
			const fresh = await Promise.all(
				baseline.map(async (p) => {
					const response = await fetch(
						`/api/onto/organize/snapshot?project_id=${encodeURIComponent(p.id)}`,
						{ signal: request.signal }
					);
					const body = await response.json();
					if (!response.ok)
						throw new Error(
							body.error?.message ?? body.error ?? 'Could not refresh the projects.'
						);
					return body.data.project as OrganizeProject;
				})
			);
			if (request.signal.aborted) return false;
			// Keep the old plan intact if newer content makes its replay impossible.
			previewOrganizePlan(fresh, moves);
			refreshedProject = fresh[0]!;
			chosenProject = fresh[1] ?? null;
			needsRefresh = false;
			persistence.clearError();
			message = moves.length
				? 'Projects refreshed. Review the updated plan before applying.'
				: 'Projects refreshed.';
			return true;
		} catch (error) {
			if (!request.signal.aborted) {
				needsRefresh = true;
				message = `${error instanceof Error ? error.message : 'Could not refresh projects.'}${moves.length ? ' Discard the plan if it no longer fits the current projects.' : ' Retry refreshing before planning more moves.'}`;
			}
			return false;
		} finally {
			if (!request.signal.aborted) loading = false;
		}
	}
	async function refreshAndReview() {
		const current = persistence.review;
		persistence.closeReview();
		if (current?.mode === 'undo') {
			await persistence.prepare(current.request, 'undo');
		} else if (await refreshProjects()) await reviewChanges();
	}
	async function afterApply(receipt: OrganizeReceipt) {
		moves = [];
		selected = null;
		picked = null;
		moveRef = null;
		drag.cancel();
		needsRefresh = true;
		const historyUrl = `${resolve('/projects/[id]/organize', { id: project.id })}?history=1`;
		receiptToast = toastService.add({
			type: 'success',
			message: receiptMessage(receipt),
			duration: 10000,
			action: {
				label: 'Undo',
				onClick: () => {
					// After leaving Organize this view is gone; reopen it on History.
					// On /projects the desktop opens this link in the project's card.
					if (destroyed) void goto(historyUrl);
					else void reviewUndo(receipt.batch_id);
				}
			}
		});
		await refreshProjects();
	}

	async function discardAndLeave() {
		const target = leaveUrl;
		leaveUrl = null;
		if (!target) return;
		if (persistence.busy || persistence.uncertain) {
			message = 'Finish checking the current request before leaving.';
			return;
		}
		// Not resetPlan(): it refuses while a review is open or a refresh is loading.
		persistence.closeReview();
		moves = [];
		selected = null;
		picked = null;
		moveRef = null;
		drag.cancel();
		if (target === CLOSE) {
			onClose?.();
			return;
		}
		leaving = true;
		try {
			await goto(target);
		} finally {
			leaving = false;
		}
	}

	beforeNavigate((navigation) => {
		if (leaving) return;
		if (!moves.length && !persistence.busy && !persistence.uncertain) return;
		navigation.cancel();
		if (persistence.busy || persistence.uncertain) {
			message = 'Finish checking the current request before leaving.';
			return;
		}
		if (!navigation.willUnload) leaveUrl = navigation.to?.url.href ?? null;
	});
	onDestroy(() => {
		destroyed = true;
		controller?.abort();
		persistence.destroy();
		drag.cancel();
	});
	onMount(() => {
		if (initialRef) openMove(initialRef);
		else if (initialHistory) void persistence.openHistory();
	});
</script>

<svelte:window
	onkeydown={windowKey}
	onpointermove={drag.move}
	onpointerup={drag.end}
	onpointercancel={() => drag.cancel()}
	onblur={() => drag.cancel()}
/>

<div
	bind:this={root}
	class="mx-auto max-w-7xl px-3 py-4 sm:px-6 sm:py-5"
	class:select-none={!!drag.active}
	style:padding-bottom={moves.length
		? 'calc(var(--app-bottom-dock, 16rem) + 1rem)'
		: undefined}
>
	<header class="mb-4 sm:mb-5">
		{#if onClose}
			<button
				type="button"
				class="inline-flex max-w-full items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
				onclick={requestClose}
				><ArrowLeft class="h-4 w-4 shrink-0" aria-hidden="true" /><span class="truncate"
					>{project.name}</span
				></button
			>
		{:else}
			<a
				href={resolve('/projects/[id]', { id: project.id })}
				class="inline-flex max-w-full items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
				><ArrowLeft class="h-4 w-4 shrink-0" aria-hidden="true" /><span class="truncate"
					>{project.name}</span
				></a
			>
		{/if}
		<!-- Phones: title with History and Refresh beside it, the project picker on its own
		     line. Wider: one row. -->
		<div class="mt-2 flex flex-wrap items-start gap-x-3 gap-y-3">
			<div class="min-w-0 flex-1">
				<h1 class="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
					Organize
				</h1>
				<p class="mt-1 text-sm text-muted-foreground">
					Plan where your docs and tasks belong.
				</p>
			</div>
			<div class="flex shrink-0 items-center gap-2">
				<Button variant="outline" size="sm" disabled={locked} onclick={openHistory}
					>History</Button
				>
				<Button
					variant="ghost"
					size="sm"
					disabled={locked}
					onclick={() => refreshProjects()}
					title="Refresh projects"
					><RefreshCw class="h-4 w-4 sm:hidden" aria-hidden="true" /><span
						class="sr-only sm:not-sr-only">Refresh projects</span
					></Button
				>
			</div>
			<div class="w-full sm:w-auto">
				<OrganizeProjectPicker
					excludeId={project.id}
					disabled={moves.length > 0 || locked || needsRefresh}
					onopen={cancelCarry}
					onchoose={chooseProject}
				/>
			</div>
		</div>
	</header>
	<p
		class="mb-4 hidden rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground md:block"
	>
		Stage moves between projects, review their impact, then apply the plan. Saved moves are
		available in History.
	</p>
	{#if relatedProjects.length && !moves.length}
		<div class="mb-4 flex flex-wrap items-center gap-2">
			<span class="text-xs text-muted-foreground">In this family</span>
			{#each relatedProjects as related (related.id)}<Button
					variant="outline"
					size="sm"
					disabled={locked || needsRefresh}
					onclick={() => chooseProject(related.id)}>{related.name}</Button
				>{/each}
		</div>
	{/if}
	{#if preview.projects.length > 1}<div
		class="mb-3 flex rounded-lg border border-border p-1 md:hidden"
		aria-label="Project panes"
	>
		{#each preview.projects as pane, index (pane.id)}<button
				type="button"
				class="min-h-11 min-w-0 flex-1 truncate rounded-md px-2 text-sm"
				class:bg-muted={mobilePane === index}
				aria-pressed={mobilePane === index}
				onclick={() => (mobilePane = index)}>{pane.name}</button
			>{/each}
	</div>{/if}
	<p class="mb-2 text-sm text-muted-foreground empty:mb-0 md:min-h-5" role="status">
		{loading ? 'Loading projects…' : persistence.busy ? 'Checking changes…' : message}
	</p>
	{#if persistence.error && !persistence.review}<p
			role="alert"
			class="mb-3 text-sm text-destructive"
		>
			{persistence.error}
		</p>{/if}
	{#if persistence.notice && !persistence.historyOpen}<p
			class="mb-3 text-sm text-muted-foreground"
		>
			{persistence.notice}
		</p>{/if}
	{#if !persistence.historyOpen}
		{#each persistence.skipped as item, index (`${index}:${item.id}`)}<p
				class="mb-2 text-sm text-muted-foreground"
			>
				{item.reason}
			</p>{/each}
	{/if}
	{#if persistence.lastReceipt}
		<div
			class="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card p-3"
		>
			<div>
				<p class="text-sm font-medium">{receiptMessage(persistence.lastReceipt)}</p>
				{#if persistence.lastReceipt.calendar_sync === 'queued'}<p
						class="text-xs text-muted-foreground"
					>
						Calendar updates are queued.
					</p>{/if}
				{#if needsRefresh}<p class="text-xs text-muted-foreground">
						Changes are saved. Refresh the projects to see their current contents.
					</p>{/if}
			</div>
			<Button
				variant="outline"
				size="sm"
				disabled={!canUndo ||
					persistence.history.some(
						(b) => b.inverse_of === persistence.lastReceipt?.batch_id
					)}
				onclick={() => reviewUndo(persistence.lastReceipt!.batch_id)}
				>Undo saved moves</Button
			>
		</div>
	{/if}
	{#if picked}<p class="mb-2 text-sm font-medium text-foreground" aria-live="polite">
			Destination: {keyboardProject.name} / {keyboardProject.documents.find(
				(doc) => doc.id === keyboardParent
			)?.title ?? 'Project root'}
		</p>{/if}
	<div class="grid gap-4 md:grid-cols-2" inert={locked || needsRefresh} aria-busy={loading}>
		{#each preview.projects as pane, index (pane.id)}
			<div class={mobilePane === index ? 'min-w-0' : 'hidden min-w-0 md:block'}>
				<OrganizePane
					project={pane}
					{selected}
					{pendingIds}
					isTarget={activeTarget?.destination_project_id === pane.id}
					targetParentId={activeTarget?.parent_id ?? null}
					onselect={(ref) => (selected = ref)}
					onmove={openMove}
					onkeydown={rowKey}
					onpointerdown={(event, ref) => drag.start(event, ref)}
				/>
			</div>
		{/each}
		{#if preview.projects.length === 1}<div
				class="hidden min-h-48 items-center justify-center rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground md:flex"
			>
				Choose another project to plan moves across projects.
			</div>{/if}
	</div>
	<p class="mt-3 hidden text-xs text-muted-foreground md:block">
		Drag a row, or press Space to pick it up. Use arrow keys to choose a destination, Enter to
		drop, or M for “Move to…”. Press ⌘Enter or Ctrl+Enter to review your plan.
	</p>
	<PendingChangesTray
		changes={preview.changes}
		busy={persistence.busy || loading}
		disabled={!!persistence.review || persistence.uncertain}
		reviewDisabled={needsRefresh}
		onreview={reviewChanges}
		onundo={() => resetPlan(true)}
		onclear={() => resetPlan()}
	/>
</div>

{#if moveRef}
	<Modal isOpen={true} title="Move to…" size="sm" variant="bottom-sheet" onClose={closeMoveSheet}>
		<div class="space-y-4 p-4">
			{#if moving}<p
					class="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-foreground"
				>
					{#if moveRef.kind === 'document'}<FileText
							class="h-4 w-4 shrink-0 text-muted-foreground"
							aria-hidden="true"
						/>{:else}<CheckSquare
							class="h-4 w-4 shrink-0 text-muted-foreground"
							aria-hidden="true"
						/>{/if}
					<span class="min-w-0 truncate font-medium">{moving}</span>
				</p>{/if}
			<label class="block text-sm font-medium"
				>Project
				<select
					class="mt-1 min-h-11 w-full truncate rounded-md border border-border bg-background pl-3 pr-10"
					bind:value={moveDestination}
					onchange={() => (moveParent = '')}
				>
					{#each preview.projects.filter((item) => item.can_write) as item (item.id)}<option
							value={item.id}>{item.name}</option
						>{/each}
				</select>
			</label>
			{#if !moves.length && !locked && !needsRefresh}
				<OrganizeProjectPicker
					excludeId={project.id}
					inline
					label="Not listed? Find another project"
					onchoose={chooseProject}
				/>
			{/if}
			{#if moveRef.kind === 'document'}
				<label class="block text-sm font-medium"
					>Place inside
					<select
						class="mt-1 min-h-11 w-full truncate rounded-md border border-border bg-background pl-3 pr-10"
						bind:value={moveParent}
					>
						<option value="">Project root</option>
						{#each folders as folder (folder.node.id)}<option value={folder.node.id}
								>{'— '.repeat(folder.depth)}{destination?.documents.find(
									(doc) => doc.id === folder.node.id
								)?.title}</option
							>{/each}
					</select>
				</label>
			{/if}
			{#if message}<p class="text-sm text-muted-foreground" role="status">{message}</p>{/if}
			<Button
				class="w-full"
				onclick={() => {
					if (moveRef && destination)
						stage(appendMove(moveRef, destination, moveParent || null), true);
				}}>Add to plan</Button
			>
		</div>
	</Modal>
{/if}

<OrganizeDialogs
	{persistence}
	projects={baseline}
	changes={preview.changes}
	{canUndo}
	onundo={reviewUndo}
	onrefresh={refreshAndReview}
/>

{#if leaveUrl}
	<ConfirmationModal
		isOpen
		title="Discard this plan?"
		confirmText="Discard and leave"
		oncancel={() => (leaveUrl = null)}
		onconfirm={discardAndLeave}
	>
		{#snippet content()}<p class="text-sm text-muted-foreground">
				The {moves.length} staged moves on this page have not been saved.
			</p>{/snippet}
	</ConfirmationModal>
{/if}
