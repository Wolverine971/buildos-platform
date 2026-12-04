<!-- apps/web/src/lib/components/project/workspace/ProjectWorkspaceOptionsMenu.svelte -->
<!-- Project-level controls restored from the original project workspace. -->
<script lang="ts">
	import { goto, invalidateAll, replaceState } from '$app/navigation';
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { portal } from '$lib/attachments/portal';
	import Button from '$lib/components/ui/Button.svelte';
	import ProjectDeleteConfirmModal from '$lib/components/project/ProjectDeleteConfirmModal.svelte';
	import {
		deleteProject,
		fetchProjectNotificationSettings,
		updateProjectNotificationSettings,
		type ProjectNotificationSettings
	} from '$lib/components/project/project-page-data-controller';
	import { toastService } from '$lib/stores/toast.store';
	import type { Document, Project } from '$lib/types/onto';
	import type { ProjectFamilyV1 } from '@buildos/shared-types';
	import {
		Bell,
		BellOff,
		BookOpen,
		Calendar,
		FolderUp,
		Columns2,
		Layers,
		MoreHorizontal,
		Network,
		Pencil,
		Trash2
	} from '$lib/icons/lucide';

	let {
		project,
		contextDocument,
		canEdit,
		canAdmin,
		canOpenCollaboration,
		canDeleteProject,
		onProjectSaved,
		family = null,
		onFamilyChanged,
		onOpenBrief,
		onOpenGraph,
		onCalendarChanged,
		calendarArrival = null,
		onOpenOrganize,
		onOpenConsolidation
	}: {
		project: Project;
		contextDocument: Document | null;
		canEdit: boolean;
		canAdmin: boolean;
		canOpenCollaboration: boolean;
		canDeleteProject: boolean;
		onProjectSaved: () => void | Promise<void>;
		/** This project's place in the hierarchy; null when the page has none. */
		family?: ProjectFamilyV1 | null;
		onFamilyChanged?: () => void | Promise<void>;
		/** Opens the Brief / Start Here window; the header no longer has its own button. */
		onOpenBrief?: () => void;
		/** Opens the project graph; the header no longer has its own button. */
		onOpenGraph?: () => void;
		/** Called after the project calendar is created, changed or removed. */
		onCalendarChanged?: () => void;
		/**
		 * In a /projects card, Google sign-in's return (`calendar=…`) is handed over by the
		 * card instead of read from the address, which the card keeps clean.
		 */
		calendarArrival?: URLSearchParams | null;
		/** In a card, Organize and Consolidate open inside it instead of as pages. */
		onOpenOrganize?: () => void;
		onOpenConsolidation?: (runId: string) => void;
	} = $props();

	let showMenu = $state(false);
	let menuPosition = $state({ top: 0, right: 8, maxHeight: 0 });
	let menuRef = $state<HTMLDivElement | null>(null);
	let menuTrigger = $state<HTMLButtonElement | null>(null);
	let showProjectEditModal = $state(false);
	let showProjectCalendarModal = $state(false);
	let showCalendarSetup = $state(false);
	let calendarSetupResumed = $state(false);
	let calendarSetupGoogleError = $state<string | null>(null);
	let showCollaborationModal = $state(false);
	let showDeleteProjectModal = $state(false);
	let showParentPickerModal = $state(false);
	// Setting a parent needs admin on this project (the server also checks the parent).
	const canMoveUnder = $derived(canAdmin && canEdit);
	// A parent's admin may take this project out even without admin here.
	const canDetachFromParent = $derived(family?.parent?.can_detach === true);
	// Organize refuses archived projects, so its entry would dead-end.
	const isArchivedProject = $derived(
		Boolean((project as Project & { archived_at?: string | null }).archived_at)
	);
	let isStartingConsolidation = $state(false);

	/** Starts (or reopens) a consolidation of this project and its sub-projects. */
	async function startConsolidation() {
		if (isStartingConsolidation) return;
		isStartingConsolidation = true;
		try {
			const response = await fetch('/api/consolidation/runs', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ project_id: project.id })
			});
			const body = await response.json().catch(() => null);
			const runId = body?.data?.run_id;
			if (!response.ok || typeof runId !== 'string')
				throw new Error(body?.error || 'Could not start consolidating.');
			if (onOpenConsolidation) onOpenConsolidation(runId);
			else await goto(`/projects/${project.id}/consolidate/${runId}`);
		} catch (error) {
			toastService.error(
				error instanceof Error ? error.message : 'Could not start consolidating.'
			);
		} finally {
			isStartingConsolidation = false;
		}
	}
	let isDeletingProject = $state(false);
	let deleteProjectError = $state<string | null>(null);
	let notificationSettings = $state<ProjectNotificationSettings | null>(null);
	let isNotificationSettingsLoading = $state(false);
	let isNotificationSettingsSaving = $state(false);
	let notificationSettingsLoadPromise = $state<Promise<void> | null>(null);

	function menuItems(): HTMLButtonElement[] {
		if (!menuRef) return [];
		return Array.from(menuRef.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).filter(
			(item) => !item.disabled
		);
	}

	function openMenu(event: MouseEvent) {
		const trigger = event.currentTarget as HTMLButtonElement;
		const rect = trigger.getBoundingClientRect();
		// Up to ~10 rows of 44px plus dividers; on short screens the menu scrolls instead.
		const estimatedMenuHeight = 520;
		menuTrigger = trigger;
		const top = Math.max(
			8,
			Math.min(rect.bottom + 4, window.innerHeight - estimatedMenuHeight - 8)
		);
		menuPosition = {
			top,
			right: Math.max(8, window.innerWidth - rect.right),
			maxHeight: Math.max(120, window.innerHeight - top - 8)
		};
		showMenu = true;
		if (canOpenCollaboration) void ensureNotificationSettingsLoaded();
	}

	function closeMenu(restoreFocus = true) {
		if (!showMenu) return;
		showMenu = false;
		if (restoreFocus) menuTrigger?.focus();
	}

	function handleMenuKeydown(event: KeyboardEvent) {
		const items = menuItems();
		if (items.length === 0) return;
		const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
		switch (event.key) {
			case 'ArrowDown':
				event.preventDefault();
				items[(currentIndex + 1 + items.length) % items.length]?.focus();
				break;
			case 'ArrowUp':
				event.preventDefault();
				items[(currentIndex - 1 + items.length) % items.length]?.focus();
				break;
			case 'Home':
				event.preventDefault();
				items[0]?.focus();
				break;
			case 'End':
				event.preventDefault();
				items[items.length - 1]?.focus();
				break;
			case 'Escape':
				event.preventDefault();
				closeMenu();
				break;
		}
	}

	async function loadNotificationSettings() {
		if (!project.id || !canOpenCollaboration) return;
		isNotificationSettingsLoading = true;
		try {
			notificationSettings = await fetchProjectNotificationSettings(project.id);
		} catch (error) {
			console.error('[Project workspace] Failed to load notification settings', error);
		} finally {
			isNotificationSettingsLoading = false;
		}
	}

	async function ensureNotificationSettingsLoaded(force = false) {
		if (!project.id || !canOpenCollaboration) return;
		if (!force && notificationSettings) return;
		if (notificationSettingsLoadPromise) {
			await notificationSettingsLoadPromise;
			return;
		}
		notificationSettingsLoadPromise = (async () => {
			try {
				await loadNotificationSettings();
			} finally {
				notificationSettingsLoadPromise = null;
			}
		})();
		await notificationSettingsLoadPromise;
	}

	async function toggleProjectNotifications() {
		if (!notificationSettings || isNotificationSettingsSaving) return;
		const previous = notificationSettings;
		const nextEnabled = !previous.member_enabled;
		notificationSettings = {
			...previous,
			member_enabled: nextEnabled,
			effective_enabled: nextEnabled,
			member_overridden: nextEnabled !== previous.project_default_enabled
		};
		isNotificationSettingsSaving = true;
		try {
			notificationSettings = await updateProjectNotificationSettings({
				projectId: project.id,
				memberEnabled: nextEnabled
			});
			toastService.success(
				nextEnabled
					? 'Project activity notifications enabled'
					: 'Project activity notifications muted'
			);
		} catch (error) {
			notificationSettings = previous;
			toastService.error(
				error instanceof Error ? error.message : 'Failed to update notification settings'
			);
		} finally {
			isNotificationSettingsSaving = false;
		}
	}

	async function confirmProjectDelete() {
		isDeletingProject = true;
		deleteProjectError = null;
		try {
			await deleteProject(project.id);
			toastService.success('Moved to Trash. Restore it from Projects within 30 days.');
			showDeleteProjectModal = false;
			await goto('/projects');
		} catch (error) {
			deleteProjectError =
				error instanceof Error ? error.message : 'Failed to delete project';
			toastService.error(deleteProjectError);
		} finally {
			isDeletingProject = false;
		}
	}

	/** Opens the share window; the project header's Share button calls this. */
	/** Opens the project calendar (the header's Calendar button). */
	export function openCalendar() {
		closeMenu(false);
		showProjectCalendarModal = true;
	}

	/** Starts "Create project calendar" (the header button when no calendar exists yet). */
	export function openCalendarSetup() {
		if (!canEdit) return;
		closeMenu(false);
		calendarSetupResumed = false;
		calendarSetupGoogleError = null;
		showCalendarSetup = true;
	}

	// Google sign-in returns to ?calendar=setup (mid setup) or ?calendar=open (from the calendar).
	// Pick up where the person left off, then tidy the address bar. replaceState throws until
	// SvelteKit's router has started, which is after this mounts on a first load, so the tidy
	// retries for a moment instead of crashing the page.
	function tidyCalendarParams(attempt = 0) {
		const next = new URL(window.location.href);
		for (const key of ['calendar', 'success', 'connection', 'error']) {
			next.searchParams.delete(key);
		}
		try {
			replaceState(
				resolve(`${next.pathname}${next.search}${next.hash}` as `/projects/${string}`),
				{ ...page.state }
			);
		} catch {
			if (attempt < 40) setTimeout(() => tidyCalendarParams(attempt + 1), 50);
		}
	}

	onMount(() => {
		const params = calendarArrival ?? new URL(window.location.href).searchParams;
		const intent = params.get('calendar');
		if (intent !== 'setup' && intent !== 'open') return;
		const googleError = params.get('error');
		if (intent === 'setup' && canEdit) {
			calendarSetupResumed = true;
			calendarSetupGoogleError = googleError;
			showCalendarSetup = true;
		} else {
			if (googleError) toastService.error('Google sign-in didn’t finish. Try again.');
			showProjectCalendarModal = true;
		}
		if (!calendarArrival) tidyCalendarParams();
	});

	export function openCollaboration() {
		if (!canOpenCollaboration) return;
		closeMenu(false);
		showCollaborationModal = true;
	}

	/** "Hand it off instead": leave the delete flow for collaboration settings. */
	function openHandOff() {
		showDeleteProjectModal = false;
		showProjectEditModal = false;
		deleteProjectError = null;
		showCollaborationModal = true;
	}

	$effect(() => {
		if (showMenu && menuRef) menuItems()[0]?.focus();
	});
</script>

<svelte:window onresize={() => closeMenu(false)} onscroll={() => closeMenu(false)} />

<Button
	variant="ghost"
	size="sm"
	icon={MoreHorizontal}
	class="rounded-md px-2"
	aria-label="Project options"
	aria-haspopup="menu"
	aria-expanded={showMenu}
	title="Project options"
	onclick={openMenu}
>
	<span class="sr-only">Project options</span>
</Button>

{#if showMenu}
	<button
		{@attach portal()}
		type="button"
		tabindex="-1"
		aria-hidden="true"
		data-project-options-dismiss-layer
		class="fixed inset-0 z-[9998] bg-transparent"
		onclick={() => closeMenu()}
	></button>
	<div
		{@attach portal()}
		bind:this={menuRef}
		role="menu"
		aria-label="Project options"
		tabindex="-1"
		onkeydown={handleMenuKeydown}
		class="fixed z-[9999] w-60 overflow-y-auto overscroll-contain rounded-lg border border-border bg-card py-1 shadow-ink-strong"
		style="top: {menuPosition.top}px; right: {menuPosition.right}px; max-height: {menuPosition.maxHeight}px;"
	>
		<!-- Grouped: look at it · change it · where it lives · delete. Share lives on the page
		     (header, or the Team section on Overview); the AI summary refresh lives on the
		     Start Here card. -->
		{#if onOpenBrief}
			<button
				type="button"
				role="menuitem"
				tabindex="-1"
				onclick={() => {
					closeMenu(false);
					onOpenBrief();
				}}
				class="menu-item"
			>
				<BookOpen class="h-4 w-4 text-muted-foreground" />
				Brief / Start Here
			</button>
		{/if}
		{#if onOpenGraph}
			<button
				type="button"
				role="menuitem"
				tabindex="-1"
				onclick={() => {
					closeMenu(false);
					onOpenGraph();
				}}
				class="menu-item"
			>
				<Network class="h-4 w-4 text-muted-foreground" />
				Project graph
			</button>
		{/if}
		{#if (onOpenBrief || onOpenGraph) && (canEdit || canOpenCollaboration)}
			<hr class="my-1 border-border" />
		{/if}
		{#if canEdit}
			<button
				type="button"
				role="menuitem"
				tabindex="-1"
				onclick={() => {
					closeMenu(false);
					showProjectEditModal = true;
				}}
				class="menu-item"
			>
				<Pencil class="h-4 w-4 text-muted-foreground" />
				Edit project
			</button>
			<button
				type="button"
				role="menuitem"
				tabindex="-1"
				onclick={() => {
					closeMenu(false);
					showProjectCalendarModal = true;
				}}
				class="menu-item"
			>
				<Calendar class="h-4 w-4 text-muted-foreground" />
				Calendar settings
			</button>
		{/if}
		{#if canOpenCollaboration}
			<button
				type="button"
				role="menuitem"
				tabindex="-1"
				disabled={isNotificationSettingsSaving ||
					isNotificationSettingsLoading ||
					!notificationSettings}
				onclick={() => {
					closeMenu(false);
					void toggleProjectNotifications();
				}}
				class="menu-item"
			>
				{#if notificationSettings?.member_enabled}
					<Bell class="h-4 w-4 text-muted-foreground" />
				{:else}
					<BellOff class="h-4 w-4 text-muted-foreground" />
				{/if}
				{isNotificationSettingsSaving
					? 'Saving notifications…'
					: notificationSettings?.member_enabled
						? 'Turn notifications off'
						: 'Turn notifications on'}
			</button>
		{/if}
		{#if (canEdit && !isArchivedProject) || canMoveUnder || canDetachFromParent}
			<hr class="my-1 border-border" />
		{/if}
		{#if canMoveUnder || canDetachFromParent}
			<button
				type="button"
				role="menuitem"
				tabindex="-1"
				onclick={() => {
					closeMenu(false);
					showParentPickerModal = true;
				}}
				class="menu-item"
			>
				<FolderUp class="h-4 w-4 text-muted-foreground" />
				{canMoveUnder
					? 'Move under…'
					: `Remove from ${family?.parent?.name || 'parent project'}…`}
			</button>
		{/if}
		{#if canEdit && !isArchivedProject}
			<button
				type="button"
				role="menuitem"
				tabindex="-1"
				class="menu-item"
				onclick={() => {
					closeMenu(false);
					if (onOpenOrganize) onOpenOrganize();
					else void goto(`/projects/${project.id}/organize`);
				}}
			>
				<Columns2 class="h-4 w-4 text-muted-foreground" />
				Organize…
			</button>
			<button
				type="button"
				role="menuitem"
				tabindex="-1"
				class="menu-item"
				disabled={isStartingConsolidation}
				onclick={() => {
					closeMenu(false);
					void startConsolidation();
				}}
			>
				<Layers class="h-4 w-4 text-muted-foreground" />
				Consolidate docs…
			</button>
		{/if}
		{#if canDeleteProject}
			<hr class="my-1 border-border" />
			<button
				type="button"
				role="menuitem"
				tabindex="-1"
				onclick={() => {
					closeMenu(false);
					showDeleteProjectModal = true;
				}}
				class="menu-item menu-item-danger"
			>
				<Trash2 class="h-4 w-4" />
				Delete project
			</button>
		{/if}
	</div>
{/if}

{#if showProjectCalendarModal}
	{#await import('$lib/components/project/ProjectCalendarSettingsModal.svelte') then { default: ProjectCalendarSettingsModal }}
		<ProjectCalendarSettingsModal
			isOpen={showProjectCalendarModal}
			{project}
			onClose={() => (showProjectCalendarModal = false)}
			onCalendarCreated={() => onCalendarChanged?.()}
			onCalendarUpdated={() => onCalendarChanged?.()}
			onCalendarDeleted={() => onCalendarChanged?.()}
		/>
	{/await}
{/if}

{#if showCalendarSetup}
	{#await import('$lib/components/project/ProjectCalendarSetup.svelte') then { default: ProjectCalendarSetup }}
		<ProjectCalendarSetup
			bind:isOpen={showCalendarSetup}
			{project}
			resumedFromGoogle={calendarSetupResumed}
			googleError={calendarSetupGoogleError}
			onCreated={() => onCalendarChanged?.()}
			onOpenCalendar={() => (showProjectCalendarModal = true)}
		/>
	{/await}
{/if}

{#if showProjectEditModal}
	{#await import('$lib/components/ontology/OntologyProjectEditModal.svelte') then { default: OntologyProjectEditModal }}
		<OntologyProjectEditModal
			isOpen={showProjectEditModal}
			{project}
			{contextDocument}
			{canDeleteProject}
			onClose={() => (showProjectEditModal = false)}
			onSaved={async () => {
				await onProjectSaved();
				showProjectEditModal = false;
			}}
			onDeleted={() => {
				showProjectEditModal = false;
				void goto('/projects');
			}}
			onHandOff={canOpenCollaboration ? openHandOff : undefined}
		/>
	{/await}
{/if}

{#if showParentPickerModal && (canMoveUnder || canDetachFromParent)}
	{#await import('$lib/components/project/ProjectParentPickerModal.svelte') then { default: ProjectParentPickerModal }}
		<ProjectParentPickerModal
			isOpen={showParentPickerModal}
			projectId={project.id}
			projectName={project.name || 'Untitled project'}
			{family}
			canMove={canMoveUnder}
			onClose={() => (showParentPickerModal = false)}
			onChanged={() => onFamilyChanged?.()}
		/>
	{/await}
{/if}

{#if showCollaborationModal && canOpenCollaboration}
	{#await import('$lib/components/project/ProjectCollaborationModal.svelte') then { default: ProjectCollaborationModal }}
		<ProjectCollaborationModal
			isOpen={showCollaborationModal}
			projectId={project.id}
			projectName={project.name || 'Project'}
			canManageMembers={canAdmin}
			onLeftProject={() => void goto('/projects')}
			onMembersChanged={() => void ensureNotificationSettingsLoaded(true)}
			onOwnershipChanged={() => void invalidateAll()}
			onClose={() => (showCollaborationModal = false)}
		/>
	{/await}
{/if}

{#if showDeleteProjectModal}
	<ProjectDeleteConfirmModal
		isOpen={showDeleteProjectModal}
		projectId={project.id}
		projectName={project.name || 'This project'}
		loading={isDeletingProject}
		error={deleteProjectError}
		onconfirm={confirmProjectDelete}
		oncancel={() => (showDeleteProjectModal = false)}
		onHandOff={canOpenCollaboration ? openHandOff : undefined}
	/>
{/if}

<style>
	.menu-item {
		display: flex;
		min-height: 44px;
		width: 100%;
		align-items: center;
		gap: 0.75rem;
		padding: 0.5rem 0.75rem;
		text-align: left;
		font-size: 0.875rem;
		color: hsl(var(--foreground));
		transition: background-color 120ms ease;
	}

	.menu-item:hover {
		background: hsl(var(--muted));
	}

	.menu-item:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}

	.menu-item:disabled {
		cursor: not-allowed;
		opacity: 0.6;
	}

	.menu-item-danger {
		color: hsl(var(--destructive));
	}

	.menu-item-danger:hover {
		background: hsl(var(--destructive) / 0.1);
	}

	@media (prefers-reduced-motion: reduce) {
		.menu-item {
			transition: none;
		}
	}
</style>
