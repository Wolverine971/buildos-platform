<!-- apps/web/src/lib/components/project/workspace/ProjectWorkspaceOptionsMenu.svelte -->
<!-- Project-level controls restored from the original project workspace. -->
<script lang="ts">
	import { APP_HOME_PATH } from '$lib/config/app-home';
	import { goto, invalidateAll, replaceState } from '$app/navigation';
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import IconButton from '$lib/components/ui/IconButton.svelte';
	import Menu from '$lib/components/ui/Menu.svelte';
	import MenuItem from '$lib/components/ui/MenuItem.svelte';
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
		Activity,
		Bell,
		BellOff,
		BookOpen,
		Calendar,
		CalendarPlus,
		Compass,
		FolderUp,
		Columns2,
		Layers,
		MoreHorizontal,
		Network,
		Pencil,
		Trash2,
		UserPlus,
		Users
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
		onStartTour,
		calendarInMenu = null,
		shareInMenu = null,
		onOpenLiveWork,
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
		/**
		 * Phones keep the header to ⋯ and Chat, so the project calendar opens from here:
		 * `open` when it exists, `create` for someone who can set it up.
		 */
		calendarInMenu?: 'open' | 'create' | null;
		/** Phones, off Overview: the header's Share (or People) button lives here instead. */
		shareInMenu?: 'Share' | 'People' | null;
		/** Starts the "Show me around" pointers over this project. */
		onStartTour?: () => void;
		/** Opens the "right now" list; given only while the header's pill is not showing. */
		onOpenLiveWork?: () => void;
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

	/** Opening the menu fetches the notification toggle's state. */
	function handleMenuOpenChange(isOpen: boolean) {
		if (isOpen && canOpenCollaboration) void ensureNotificationSettingsLoaded();
	}

	/** Closes the menu when a header button opens one of its windows directly. */
	function closeMenu() {
		showMenu = false;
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
			await goto(APP_HOME_PATH);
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
		closeMenu();
		showProjectCalendarModal = true;
	}

	/** Starts "Create project calendar" (the header button when no calendar exists yet). */
	export function openCalendarSetup() {
		if (!canEdit) return;
		closeMenu();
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
		closeMenu();
		showCollaborationModal = true;
	}

	/** "Hand it off instead": leave the delete flow for collaboration settings. */
	function openHandOff() {
		showDeleteProjectModal = false;
		showProjectEditModal = false;
		deleteProjectError = null;
		showCollaborationModal = true;
	}
</script>

<Menu
	label="Project options"
	width="15rem"
	class="overscroll-contain"
	bind:open={showMenu}
	onOpenChange={handleMenuOpenChange}
>
	{#snippet trigger(props)}
		<IconButton {...props} label="Project options" icon={MoreHorizontal} size="lg" />
	{/snippet}
	<!-- Grouped: look at it · change it · where it lives · delete. Share lives on the page
	     (header, or the Team section on Overview); the AI summary refresh lives on the
	     Start Here card. -->
	{#if shareInMenu}
		<MenuItem icon={shareInMenu === 'Share' ? UserPlus : Users} onSelect={openCollaboration}>
			{shareInMenu}
		</MenuItem>
	{/if}
	{#if calendarInMenu === 'open'}
		<MenuItem icon={Calendar} onSelect={openCalendar}>Calendar</MenuItem>
	{:else if calendarInMenu === 'create'}
		<MenuItem icon={CalendarPlus} onSelect={openCalendarSetup}>Create project calendar</MenuItem
		>
	{/if}
	{#if onOpenBrief}
		<MenuItem icon={BookOpen} onSelect={onOpenBrief}>Brief / Start Here</MenuItem>
	{/if}
	{#if onOpenGraph}
		<MenuItem icon={Network} onSelect={onOpenGraph}>Project graph</MenuItem>
	{/if}
	{#if onStartTour}
		<MenuItem icon={Compass} onSelect={onStartTour}>Show me around</MenuItem>
	{/if}
	{#if onOpenLiveWork}
		<!-- The header's pill only shows while something is running; the quiet list
		     (the last hour, who can see you) opens from here. -->
		<MenuItem icon={Activity} onSelect={onOpenLiveWork}>Who's here now</MenuItem>
	{/if}
	{#if (onOpenBrief || onOpenGraph || onStartTour || onOpenLiveWork) && (canEdit || canOpenCollaboration)}
		<div class="ink-menu-sep" role="separator"></div>
	{/if}
	{#if canEdit}
		<MenuItem icon={Pencil} onSelect={() => (showProjectEditModal = true)}>
			Edit project
		</MenuItem>
		<MenuItem icon={Calendar} onSelect={() => (showProjectCalendarModal = true)}>
			Calendar settings
		</MenuItem>
	{/if}
	{#if canOpenCollaboration}
		<MenuItem
			icon={notificationSettings?.member_enabled ? Bell : BellOff}
			disabled={isNotificationSettingsSaving ||
				isNotificationSettingsLoading ||
				!notificationSettings}
			onSelect={() => void toggleProjectNotifications()}
		>
			{isNotificationSettingsSaving
				? 'Saving notifications…'
				: notificationSettings?.member_enabled
					? 'Turn notifications off'
					: 'Turn notifications on'}
		</MenuItem>
	{/if}
	{#if (canEdit && !isArchivedProject) || canMoveUnder || canDetachFromParent}
		<div class="ink-menu-sep" role="separator"></div>
	{/if}
	{#if canMoveUnder || canDetachFromParent}
		<MenuItem icon={FolderUp} onSelect={() => (showParentPickerModal = true)}>
			{canMoveUnder
				? 'Move under…'
				: `Remove from ${family?.parent?.name || 'parent project'}…`}
		</MenuItem>
	{/if}
	{#if canEdit && !isArchivedProject}
		<MenuItem
			icon={Columns2}
			onSelect={() => {
				if (onOpenOrganize) onOpenOrganize();
				else void goto(`/projects/${project.id}/organize`);
			}}
		>
			Organize…
		</MenuItem>
		<MenuItem
			icon={Layers}
			disabled={isStartingConsolidation}
			onSelect={() => void startConsolidation()}
		>
			Consolidate docs…
		</MenuItem>
	{/if}
	{#if canDeleteProject}
		<div class="ink-menu-sep" role="separator"></div>
		<MenuItem icon={Trash2} tone="danger" onSelect={() => (showDeleteProjectModal = true)}>
			Delete project
		</MenuItem>
	{/if}
</Menu>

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
				void goto(APP_HOME_PATH);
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
			onLeftProject={() => void goto(APP_HOME_PATH)}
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
