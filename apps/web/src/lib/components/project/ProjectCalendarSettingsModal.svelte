<!-- apps/web/src/lib/components/project/ProjectCalendarSettingsModal.svelte -->
<!--
	A project's calendar window. Calendar tab: the zoomable calendar with your own events
	behind it. Settings tab: the linked Google calendar in plain words (name, color, who gets
	it, anything that failed to copy, unlink). With no calendar yet, both tabs offer
	"Create project calendar", which runs the setup flow.
-->
<script lang="ts">
	import Modal from '$lib/components/ui/Modal.svelte';
	import TabNav from '$lib/components/ui/TabNav.svelte';
	import type { Tab } from '$lib/components/ui/TabNav.svelte';
	import FormField from '$lib/components/ui/FormField.svelte';
	import TextInput from '$lib/components/ui/TextInput.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import ProjectCalendarPanel from '$lib/components/project/ProjectCalendarPanel.svelte';
	import ProjectCalendarSetup from '$lib/components/project/ProjectCalendarSetup.svelte';
	import { toastService } from '$lib/stores/toast.store';
	import { notifyDataMutation } from '$lib/stores/projectDataMutations';
	import type { CalendarItem } from '$lib/types/calendar-items';
	import {
		Calendar,
		CalendarPlus,
		Check,
		AlertCircle,
		LoaderCircle,
		Trash2,
		Settings
	} from '$lib/icons/lucide';
	import type { Database } from '@buildos/shared-types';
	import type { Component } from 'svelte';
	import { format } from 'date-fns';
	import {
		GOOGLE_CALENDAR_COLORS,
		type GoogleColorId,
		DEFAULT_CALENDAR_COLOR
	} from '$lib/config/calendar-colors';
	import type { Project } from '$lib/types/onto';
	import { fetchGoogleCalendarConnections } from '$lib/services/google-calendar-connect';
	import type { GoogleCalendarConnectionsPayload } from '$lib/types/google-calendar-integration';

	type ProjectCalendar = Database['public']['Tables']['project_calendars']['Row'];
	type CalendarModalTab = 'calendar' | 'settings';
	type LazyComponent = Component<any, any, any> | null;
	type ProjectCalendarSyncMode = 'actor_projection' | 'member_fanout';

	interface CollaborationMember {
		actor_id: string;
		user_id: string | null;
		display_name: string;
		email: string | null;
		role_key: string;
		access: string;
		has_calendar: boolean;
		sync_enabled: boolean;
		calendar_name: string | null;
		sync_status: string | null;
		is_current_user: boolean;
	}

	interface CollaborationSummary {
		sync_mode: ProjectCalendarSyncMode;
		total_members: number;
		mapped_members: number;
		active_sync_members: number;
		pending_invite_count: number;
		pending_invites: Array<{
			invitee_email: string;
			role_key: string;
			access: string;
			expires_at: string;
		}>;
		members: CollaborationMember[];
	}

	interface EventSyncHealthTarget {
		user_id: string | null;
		display_name: string;
		email: string | null;
		sync_status: string | null;
		sync_error: string | null;
		last_synced_at: string | null;
		queue_status: string | null;
		queue_attempts: number | null;
		queue_max_attempts: number | null;
		queue_error: string | null;
		retry_action: 'upsert' | 'delete';
		can_retry: boolean;
	}

	interface EventSyncHealthEvent {
		event_id: string;
		title: string;
		start_at: string;
		end_at: string | null;
		updated_at: string | null;
		deleted_at: string | null;
		targets: EventSyncHealthTarget[];
	}

	interface EventSyncHealthPayload {
		events: EventSyncHealthEvent[];
		summary: {
			total_events: number;
			total_targets: number;
			failed_targets: number;
			active_queue_targets: number;
		};
	}

	interface Props {
		isOpen: boolean;
		project: Project | null;
		onClose?: () => void;
		onCalendarCreated?: () => void;
		onCalendarUpdated?: (calendar: ProjectCalendar) => void;
		onCalendarDeleted?: () => void;
	}

	let {
		isOpen = $bindable(false),
		project,
		onClose,
		onCalendarCreated,
		onCalendarUpdated,
		onCalendarDeleted
	}: Props = $props();

	const SWATCHES: GoogleColorId[] = [
		'4',
		'8',
		'16',
		'23',
		'6',
		'2',
		'7',
		'19',
		'1',
		'11',
		'14',
		'22'
	];
	const ACTIVE_QUEUE = new Set(['pending', 'processing', 'retrying']);

	let loading = $state(false);
	let saving = $state(false);
	let deleting = $state(false);
	let confirmingDelete = $state(false);
	let errors = $state<string[]>([]);

	let calendarExists = $state(false);
	let providerResourceManaged = $state(false);
	let currentCalendarSourceId = $state<string | null>(null);
	let calendarConnections = $state.raw<GoogleCalendarConnectionsPayload | null>(null);
	let collaborationSummary = $state<CollaborationSummary | null>(null);
	let collaborationError = $state<string | null>(null);
	let syncHealthPayload = $state<EventSyncHealthPayload | null>(null);
	let retryingTargetKeys = $state<string[]>([]);
	let showSetup = $state(false);

	let activeTab = $state<CalendarModalTab>('calendar');

	const tabs: Tab[] = [
		{ id: 'calendar', label: 'Calendar', icon: Calendar },
		{ id: 'settings', label: 'Settings', icon: Settings }
	];

	let calendarRefreshKey = $state(0);
	let editingTaskId = $state<string | null>(null);
	let editingEventId = $state<string | null>(null);
	let TaskEditModalComponent = $state<LazyComponent>(null);
	let EventEditModalComponent = $state<LazyComponent>(null);

	let formData = $state({
		calendarName: '',
		selectedColorId: DEFAULT_CALENDAR_COLOR as GoogleColorId,
		syncEnabled: true,
		syncMode: 'actor_projection' as ProjectCalendarSyncMode
	});

	let currentSource = $derived.by(() => {
		if (!calendarConnections || !currentCalendarSourceId) return null;
		for (const connection of calendarConnections.connections) {
			const source = connection.sources.find((item) => item.id === currentCalendarSourceId);
			if (source) return { source, emailAddress: connection.emailAddress };
		}
		return null;
	});

	let colorHex = $derived(GOOGLE_CALENDAR_COLORS[formData.selectedColorId]?.hex ?? '#888888');

	/** Targets that failed or are still being retried: the only sync detail worth showing. */
	let problems = $derived(
		(syncHealthPayload?.events ?? []).flatMap((event) =>
			event.targets
				.filter(
					(target) =>
						target.sync_status === 'failed' ||
						target.queue_status === 'failed' ||
						ACTIVE_QUEUE.has(target.queue_status ?? '')
				)
				.map((target) => ({ event, target }))
		)
	);
	let failedCount = $derived(
		problems.filter(({ target }) => !ACTIVE_QUEUE.has(target.queue_status ?? '')).length
	);

	let statusLine = $derived.by(() => {
		const account = currentSource?.emailAddress;
		const sync = !formData.syncEnabled
			? 'copying to Google is paused'
			: failedCount > 0
				? `${failedCount} ${failedCount === 1 ? 'date' : 'dates'} didn’t copy`
				: problems.length > 0
					? 'catching up'
					: 'all copied';
		return account ? `${account} · ${sync}` : `Google Calendar · ${sync}`;
	});

	$effect(() => {
		if (!isOpen) {
			activeTab = 'calendar';
			calendarConnections = null;
			currentCalendarSourceId = null;
			providerResourceManaged = false;
			collaborationSummary = null;
			collaborationError = null;
			syncHealthPayload = null;
			retryingTargetKeys = [];
			confirmingDelete = false;
			return;
		}
		if (project) {
			void loadCalendarConnections();
			void loadCalendarSettings();
			void loadCollaborationSummary();
			void loadSyncHealth();
		}
	});

	function handleTabChange(tabId: string) {
		activeTab = tabId as CalendarModalTab;
	}

	async function loadTaskEditModal() {
		if (!TaskEditModalComponent) {
			const mod = await import('$lib/components/ontology/TaskEditModal.svelte');
			TaskEditModalComponent = mod.default;
		}
		return TaskEditModalComponent;
	}

	async function loadEventEditModal() {
		if (!EventEditModalComponent) {
			const mod = await import('$lib/components/ontology/EventEditModal.svelte');
			EventEditModalComponent = mod.default;
		}
		return EventEditModalComponent;
	}

	async function handleCalendarItemSelect(item: CalendarItem) {
		if (item.item_type === 'task' && item.task_id) {
			await loadTaskEditModal();
			editingTaskId = item.task_id;
			editingEventId = null;
			return;
		}
		if (item.event_id) {
			await loadEventEditModal();
			editingEventId = item.event_id;
			editingTaskId = null;
			return;
		}
		toastService.warning('This calendar item cannot be edited');
	}

	function handleEditorUpdated(
		entityKind: 'task' | 'event',
		entityId: string | null,
		operation: 'update' | 'delete'
	) {
		calendarRefreshKey += 1;
		if (!project?.id) return;
		// The project surface behind this modal keeps its own lists; tell it too.
		notifyDataMutation({
			hasChanges: true,
			totalMutations: 1,
			affectedProjectIds: [project.id],
			hasMessagesSent: false,
			mutations: [{ entityKind, entityId, operation, projectIds: [project.id] }]
		});
	}

	async function loadCalendarConnections() {
		try {
			const result = await fetchGoogleCalendarConnections();
			calendarConnections = result.kind === 'multi' ? result.payload : null;
		} catch {
			// Only used to name the linked account; the rest of the window works without it.
			calendarConnections = null;
		}
	}

	async function loadCalendarSettings() {
		if (!project?.id) return;
		loading = true;
		errors = [];
		try {
			const response = await fetch(`/api/onto/projects/${project.id}/calendar`);
			const result = await response.json();
			if (result.success && result.data) {
				const calendar = result.data;
				calendarExists = true;
				providerResourceManaged = calendar.provider_resource_managed === true;
				currentCalendarSourceId = calendar.calendar_source_id ?? null;
				formData = {
					calendarName: calendar.calendar_name,
					selectedColorId: (calendar.color_id || DEFAULT_CALENDAR_COLOR) as GoogleColorId,
					syncEnabled: calendar.sync_enabled ?? true,
					syncMode: (calendar.sync_mode || 'actor_projection') as ProjectCalendarSyncMode
				};
			} else {
				calendarExists = false;
				providerResourceManaged = false;
				currentCalendarSourceId = null;
			}
		} catch (error) {
			console.error('Error loading calendar settings:', error);
			errors = ['Could not load this calendar’s settings'];
			calendarExists = false;
		} finally {
			loading = false;
		}
	}

	async function loadCollaborationSummary() {
		if (!project?.id) return;
		collaborationError = null;
		try {
			const response = await fetch(`/api/onto/projects/${project.id}/calendar/collaboration`);
			const result = await response.json();
			if (result.success && result.data) {
				collaborationSummary = result.data as CollaborationSummary;
				formData.syncMode = collaborationSummary.sync_mode;
			} else {
				collaborationSummary = null;
				collaborationError = result.error || 'Could not load who has this calendar';
			}
		} catch (error) {
			console.error('Error loading collaboration sync status:', error);
			collaborationSummary = null;
			collaborationError = 'Could not load who has this calendar';
		}
	}

	async function loadSyncHealth() {
		if (!project?.id) return;
		try {
			const response = await fetch(
				`/api/onto/projects/${project.id}/calendar/sync-health?limit=12`
			);
			const result = await response.json();
			syncHealthPayload =
				result.success && result.data ? (result.data as EventSyncHealthPayload) : null;
		} catch (error) {
			console.error('Error loading event sync health:', error);
			syncHealthPayload = null;
		}
	}

	function retryKey(eventId: string, userId: string | null): string {
		return `${eventId}:${userId || 'legacy'}`;
	}

	async function retrySyncTarget(eventId: string, target: EventSyncHealthTarget) {
		if (!project?.id || !target.user_id) return;
		const key = retryKey(eventId, target.user_id);
		if (retryingTargetKeys.includes(key)) return;
		retryingTargetKeys = [...retryingTargetKeys, key];
		try {
			const response = await fetch(`/api/onto/projects/${project.id}/calendar/sync-health`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ eventId, targetUserId: target.user_id })
			});
			const result = await response.json();
			if (!result.success) throw new Error(result.error || 'Could not try again');
			toastService.success(`Trying again for ${target.display_name}`);
			await Promise.all([loadSyncHealth(), loadCollaborationSummary()]);
		} catch (error) {
			console.error('Failed to retry sync target:', error);
			toastService.error(error instanceof Error ? error.message : 'Could not try again');
		} finally {
			retryingTargetKeys = retryingTargetKeys.filter((item) => item !== key);
		}
	}

	function memberStatus(member: CollaborationMember): { label: string; tone: string } {
		if (!member.has_calendar)
			return { label: 'Hasn’t linked a calendar', tone: 'text-muted-foreground' };
		if (!member.sync_enabled) return { label: 'Copying paused', tone: 'text-warning' };
		return {
			label: member.is_current_user ? 'On your calendar' : 'On their calendar',
			tone: 'text-success'
		};
	}

	function problemText(event: EventSyncHealthEvent, target: EventSyncHealthTarget): string {
		const when = event.start_at ? ` (${format(new Date(event.start_at), 'MMM d')})` : '';
		const whose = target.display_name === 'You' ? 'your' : `${target.display_name}’s`;
		if (ACTIVE_QUEUE.has(target.queue_status ?? '')) {
			return `“${event.title}”${when} is still being copied to ${whose} calendar.`;
		}
		return `“${event.title}”${when} isn’t on ${whose} calendar yet.`;
	}

	async function handleSubmit(e?: Event) {
		e?.preventDefault();
		// In-flight guard: a second Enter must not save twice.
		if (!project?.id || saving || !calendarExists) return;
		saving = true;
		errors = [];
		try {
			const response = await fetch(`/api/onto/projects/${project.id}/calendar`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					name: formData.calendarName,
					colorId: formData.selectedColorId,
					syncEnabled: formData.syncEnabled,
					syncMode: formData.syncMode
				})
			});
			const result = await response.json();
			if (!result.success) throw new Error(result.error || 'Could not save');
			toastService.success('Calendar saved');
			onCalendarUpdated?.(result.data);
			void loadCollaborationSummary();
			void loadSyncHealth();
		} catch (error: unknown) {
			console.error('Error saving calendar:', error);
			errors = [error instanceof Error ? error.message : 'Could not save'];
		} finally {
			saving = false;
		}
	}

	async function deleteCalendar() {
		if (!project?.id || deleting) return;
		deleting = true;
		try {
			const response = await fetch(`/api/onto/projects/${project.id}/calendar`, {
				method: 'DELETE'
			});
			const result = await response.json();
			if (!result.success) throw new Error(result.error || 'Could not remove the calendar');
			calendarExists = false;
			toastService.success(
				providerResourceManaged
					? 'Calendar deleted from Google'
					: 'Calendar unlinked. It’s still in Google.'
			);
			onCalendarDeleted?.();
			handleClose();
		} catch (error) {
			console.error('Error deleting calendar:', error);
			toastService.error(
				error instanceof Error ? error.message : 'Could not remove the calendar'
			);
		} finally {
			deleting = false;
			confirmingDelete = false;
		}
	}

	function handleSetupCreated() {
		void loadCalendarSettings();
		void loadCollaborationSummary();
		void loadSyncHealth();
		calendarRefreshKey += 1;
		onCalendarCreated?.();
	}

	function handleClose() {
		isOpen = false;
		onClose?.();
	}
</script>

{#snippet createCallout(compact: boolean)}
	<div
		class="flex flex-col gap-3 rounded-lg border border-accent/30 bg-accent/5 p-4 sm:flex-row sm:items-center"
	>
		<div class="min-w-0 flex-1">
			<p class="text-sm font-semibold text-foreground">
				Put {project?.name || 'this project'} on your Google Calendar
			</p>
			<p class="mt-0.5 text-sm text-muted-foreground">
				{compact
					? 'Its dates show up on your phone, next to your own events.'
					: 'Every task with a date goes on it, new ones show up on their own, and your own events can sit behind it here.'}
			</p>
		</div>
		<Button variant="primary" size="sm" icon={CalendarPlus} onclick={() => (showSetup = true)}>
			Create project calendar
		</Button>
	</div>
{/snippet}

<Modal bind:isOpen onClose={handleClose} size="full">
	{#snippet header()}
		<div
			class="flex-shrink-0 bg-muted border-b border-border px-3 py-2 sm:px-4 sm:py-3 flex items-center justify-between gap-2 tx tx-strip tx-weak"
		>
			<div class="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
				{#if calendarExists}
					<span
						class="h-3 w-3 shrink-0 rounded-full"
						style:background-color={colorHex}
						aria-hidden="true"
					></span>
				{:else}
					<Calendar class="w-5 h-5 shrink-0 text-muted-foreground" />
				{/if}
				<div class="min-w-0 flex-1">
					<h2
						class="text-sm sm:text-base font-medium leading-tight truncate text-foreground"
					>
						Calendar
					</h2>
					<p class="text-2xs sm:text-xs text-muted-foreground truncate">
						{project?.name || 'This project'}
					</p>
				</div>
			</div>
			<button
				type="button"
				onclick={handleClose}
				class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring tx tx-grain tx-weak"
				aria-label="Close modal"
			>
				<svg
					class="w-5 h-5"
					fill="none"
					stroke="currentColor"
					viewBox="0 0 24 24"
					aria-hidden="true"
				>
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						stroke-width="2"
						d="M6 18L18 6M6 6l12 12"
					></path>
				</svg>
			</button>
		</div>
	{/snippet}

	<!-- dvh (not vh) so the fixed pane never exceeds the visible iOS viewport;
	     subtract --keyboard-height so internal scroll stays usable while typing -->
	<div
		class="calendar-settings-body flex h-[calc(80dvh-var(--keyboard-height,0px))] max-h-[calc(80dvh-var(--keyboard-height,0px))] flex-col bg-background tx tx-frame tx-weak"
	>
		<div class="px-3 sm:px-4 pt-2 border-b border-border">
			<TabNav
				{tabs}
				{activeTab}
				onchange={handleTabChange}
				ariaLabel="Project calendar tabs"
			/>
		</div>

		{#if activeTab === 'calendar'}
			<div class="flex-1 overflow-y-auto p-2 sm:p-3 space-y-2">
				{#if !loading && !calendarExists}
					{@render createCallout(true)}
				{/if}
				<ProjectCalendarPanel
					projectId={project?.id ?? null}
					projectCalendarSourceId={currentCalendarSourceId}
					refreshKey={calendarRefreshKey}
					onItemSelect={handleCalendarItemSelect}
				/>
			</div>
		{:else}
			<div class="flex-1 overflow-y-auto bg-background">
				{#if loading}
					<div class="flex items-center justify-center py-12">
						<LoaderCircle class="h-6 w-6 animate-spin text-muted-foreground" />
					</div>
				{:else if !calendarExists}
					<div class="mx-auto max-w-2xl space-y-4 p-4 sm:p-6">
						{#if errors.length > 0}
							<p class="text-sm text-destructive" role="alert">{errors[0]}</p>
						{/if}
						{@render createCallout(false)}
					</div>
				{:else}
					<form
						onsubmit={handleSubmit}
						class="mx-auto grid max-w-5xl gap-4 p-4 sm:p-5 lg:grid-cols-2"
					>
						{#if errors.length > 0}
							<div
								class="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 lg:col-span-2"
								role="alert"
							>
								<AlertCircle class="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
								<p class="text-sm text-destructive">{errors[0]}</p>
							</div>
						{/if}

						<div class="space-y-4">
							<section class="space-y-4 rounded-lg border border-border bg-card p-4">
								<div class="flex items-center gap-3">
									<span
										class="h-10 w-10 shrink-0 rounded-lg"
										style:background-color={colorHex}
										aria-hidden="true"
									></span>
									<div class="min-w-0 flex-1">
										<p class="truncate text-base font-semibold text-foreground">
											“{formData.calendarName}” in Google Calendar
										</p>
										<p class="truncate text-sm text-muted-foreground">
											{statusLine}
										</p>
									</div>
									<a
										href="https://calendar.google.com"
										target="_blank"
										rel="noopener noreferrer"
										class="shrink-0 text-sm font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground"
									>
										Open Google
									</a>
								</div>
								<FormField label="Name" required>
									<TextInput
										bind:value={formData.calendarName}
										required
										class="w-full"
									/>
								</FormField>
								<div class="space-y-1.5">
									<p class="text-sm font-medium text-foreground">Color</p>
									<div
										class="flex flex-wrap gap-2"
										role="radiogroup"
										aria-label="Calendar color"
									>
										{#each SWATCHES as swatch (swatch)}
											{@const info = GOOGLE_CALENDAR_COLORS[swatch]}
											<button
												type="button"
												role="radio"
												aria-checked={formData.selectedColorId === swatch}
												aria-label={info.name}
												title={info.name}
												onclick={() => (formData.selectedColorId = swatch)}
												class="aspect-square h-9 w-9 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-ring {formData.selectedColorId ===
												swatch
													? 'ring-2 ring-foreground ring-offset-2 ring-offset-card'
													: ''}"
												style:background-color={info.hex}
											></button>
										{/each}
									</div>
								</div>
								<label class="flex cursor-pointer items-center gap-2">
									<input
										type="checkbox"
										bind:checked={formData.syncEnabled}
										class="h-4 w-4 rounded border-border-strong text-accent focus:ring-accent/50 focus:ring-offset-0"
									/>
									<span class="text-sm text-foreground"
										>Copy new and changed dates to Google</span
									>
								</label>
							</section>

							<section class="space-y-3 rounded-lg border border-border bg-card p-4">
								<h3 class="text-sm font-semibold text-foreground">
									Who gets it on their calendar
								</h3>
								<div
									class="grid gap-2 sm:grid-cols-2"
									role="radiogroup"
									aria-label="Who gets it"
								>
									{#each [{ id: 'actor_projection', title: 'Just me', body: 'Teammates still see it here.' }, { id: 'member_fanout', title: 'Everyone on the project', body: 'Once each person links Google.' }] as option (option.id)}
										{@const on = formData.syncMode === option.id}
										<button
											type="button"
											role="radio"
											aria-checked={on}
											onclick={() =>
												(formData.syncMode =
													option.id as ProjectCalendarSyncMode)}
											class="flex items-start gap-2.5 rounded-lg border p-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-ring {on
												? 'border-accent bg-accent/5'
												: 'border-border hover:border-border-strong'}"
										>
											<span
												class="mt-0.5 h-4 w-4 shrink-0 rounded-full {on
													? 'border-[5px] border-accent'
													: 'border-2 border-border-strong'}"
												aria-hidden="true"
											></span>
											<span>
												<span
													class="block text-sm font-semibold text-foreground"
													>{option.title}</span
												>
												<span class="block text-xs text-muted-foreground"
													>{option.body}</span
												>
											</span>
										</button>
									{/each}
								</div>
								{#if collaborationError}
									<p class="text-xs text-destructive">{collaborationError}</p>
								{:else if collaborationSummary}
									<ul class="divide-y divide-border">
										{#each collaborationSummary.members as member (member.actor_id)}
											{@const status = memberStatus(member)}
											<li class="flex items-center gap-2 py-2 text-sm">
												<span
													class="min-w-0 flex-1 truncate text-foreground"
												>
													{member.display_name}{member.is_current_user
														? ' (you)'
														: ''}
												</span>
												<span class="shrink-0 text-xs {status.tone}"
													>{status.label}</span
												>
											</li>
										{/each}
										{#each collaborationSummary.pending_invites as invite (invite.invitee_email)}
											<li class="flex items-center gap-2 py-2 text-sm">
												<span
													class="min-w-0 flex-1 truncate text-foreground"
													>{invite.invitee_email}</span
												>
												<span class="shrink-0 text-xs text-muted-foreground"
													>Invited, hasn’t joined yet</span
												>
											</li>
										{/each}
									</ul>
								{/if}
							</section>
						</div>

						<div class="space-y-4">
							{#if problems.length > 0}
								<section
									class="space-y-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4"
								>
									<h3 class="text-sm font-semibold text-foreground">
										{#if failedCount > 0}
											{failedCount}
											{failedCount === 1 ? 'date' : 'dates'} didn’t make it to
											Google
										{:else}
											Still copying {problems.length}
											{problems.length === 1 ? 'date' : 'dates'}
										{/if}
									</h3>
									<ul class="space-y-2">
										{#each problems as { event, target } (retryKey(event.event_id, target.user_id) + target.retry_action)}
											{@const busy = retryingTargetKeys.includes(
												retryKey(event.event_id, target.user_id)
											)}
											<li
												class="flex items-start gap-3 rounded-lg border border-border bg-card p-3"
											>
												<div class="min-w-0 flex-1">
													<p class="text-sm text-foreground">
														{problemText(event, target)}
													</p>
													{#if target.sync_error || target.queue_error}
														<p
															class="mt-0.5 truncate text-xs text-muted-foreground"
														>
															Google said: {target.sync_error ||
																target.queue_error}
														</p>
													{/if}
													{#if target.queue_attempts !== null && target.queue_max_attempts !== null}
														<p class="text-xs text-muted-foreground">
															Tried {target.queue_attempts} of {target.queue_max_attempts}
															times
														</p>
													{/if}
												</div>
												{#if target.can_retry && target.user_id}
													<Button
														variant="outline"
														size="sm"
														loading={busy}
														onclick={() =>
															retrySyncTarget(event.event_id, target)}
													>
														Try again
													</Button>
												{/if}
											</li>
										{/each}
									</ul>
								</section>
							{/if}

							<section class="space-y-3 rounded-lg border border-border bg-card p-4">
								<h3 class="text-sm font-semibold text-foreground">
									Stop using this calendar
								</h3>
								{#if confirmingDelete}
									<p class="text-sm text-foreground">
										{providerResourceManaged
											? `Delete “${formData.calendarName}” from Google? Its events go too. This can’t be undone.`
											: 'Unlink it from this project? The calendar and its events stay in Google.'}
									</p>
									<div class="flex flex-wrap gap-2">
										<Button
											variant="danger"
											size="sm"
											loading={deleting}
											onclick={deleteCalendar}
										>
											{providerResourceManaged
												? 'Delete from Google'
												: 'Unlink'}
										</Button>
										<Button
											variant="outline"
											size="sm"
											onclick={() => (confirmingDelete = false)}
										>
											Keep it
										</Button>
									</div>
								{:else}
									<p class="text-sm text-muted-foreground">
										{providerResourceManaged
											? 'BuildOS made this calendar, so removing it deletes it from Google.'
											: 'You linked a calendar you already had, so unlinking leaves it in Google.'}
									</p>
									<Button
										variant="outline"
										size="sm"
										icon={Trash2}
										onclick={() => (confirmingDelete = true)}
									>
										{providerResourceManaged
											? 'Delete calendar'
											: 'Unlink calendar'}
									</Button>
								{/if}
							</section>
						</div>
					</form>
				{/if}
			</div>
		{/if}
	</div>

	{#snippet footer()}
		<div
			class="calendar-settings-body flex justify-end gap-2 border-t border-border bg-card px-4 py-3 sm:px-5"
		>
			<Button
				type="button"
				onclick={handleClose}
				variant="outline"
				size="sm"
				disabled={saving}
			>
				Close
			</Button>
			{#if activeTab === 'settings' && calendarExists && !loading}
				<Button
					onclick={() => handleSubmit()}
					variant="primary"
					size="sm"
					icon={Check}
					loading={saving}
					disabled={!formData.calendarName.trim()}
				>
					Save
				</Button>
			{/if}
		</div>
	{/snippet}
</Modal>

{#if showSetup && project}
	<ProjectCalendarSetup
		bind:isOpen={showSetup}
		{project}
		onCreated={handleSetupCreated}
		onOpenCalendar={() => (activeTab = 'calendar')}
	/>
{/if}

{#if editingTaskId && project?.id}
	{#await loadTaskEditModal() then TaskEditModal}
		<TaskEditModal
			taskId={editingTaskId}
			projectId={project.id}
			onClose={() => (editingTaskId = null)}
			onUpdated={() => handleEditorUpdated('task', editingTaskId, 'update')}
			onDeleted={() => handleEditorUpdated('task', editingTaskId, 'delete')}
		/>
	{/await}
{/if}

{#if editingEventId && project?.id}
	{#await loadEventEditModal() then EventEditModal}
		<EventEditModal
			eventId={editingEventId}
			projectId={project.id}
			onClose={() => (editingEventId = null)}
			onUpdated={() => handleEditorUpdated('event', editingEventId, 'update')}
			onDeleted={() => handleEditorUpdated('event', editingEventId, 'delete')}
		/>
	{/await}
{/if}

<style>
	/* Scoped to this window: as bare `.modal-content` rules these restyled every modal in the
	   app once this component's CSS had loaded. */
	.calendar-settings-body :global(button),
	.calendar-settings-body :global(input),
	.calendar-settings-body :global(textarea),
	.calendar-settings-body :global(select) {
		transition: all 0.15s cubic-bezier(0.22, 1, 0.36, 1);
	}

	@media (max-width: 640px) {
		.calendar-settings-body :global(button:not(.aspect-square)) {
			min-height: 44px;
		}
	}
</style>
