<!-- apps/web/src/lib/components/project/ProjectCalendarSetup.svelte -->
<!--
	"Create project calendar": connect Google if needed, pick where the project's dates go,
	pick which of your own calendars show behind it, and (on shared projects) who gets it.
	Google sign-in leaves the page; it comes back to /projects/<id>?calendar=setup and the
	flow picks up at the next step.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import Modal from '$lib/components/ui/Modal.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import TextInput from '$lib/components/ui/TextInput.svelte';
	import { CalendarPlus, Check, LoaderCircle } from '$lib/icons/lucide';
	import { toastService } from '$lib/stores/toast.store';
	import {
		DEFAULT_CALENDAR_COLOR,
		GOOGLE_CALENDAR_COLORS,
		type GoogleColorId
	} from '$lib/config/calendar-colors';
	import {
		fetchGoogleCalendarConnections,
		hasActiveGoogleConnection,
		startGoogleCalendarConnect,
		type GoogleCalendarConnectionsResult
	} from '$lib/services/google-calendar-connect';
	import { getOverlaySourceName, getOverlaySources } from './project-calendar-overlay';
	import {
		loadProjectCalendarViewPrefs,
		saveProjectCalendarViewPrefs
	} from './project-calendar-view-prefs';
	import type { Project } from '$lib/types/onto';

	type Step = 'connect' | 'where' | 'mine' | 'team' | 'done';
	type Target = 'new' | 'existing';
	type SyncMode = 'actor_projection' | 'member_fanout';

	interface Props {
		isOpen: boolean;
		project: Pick<Project, 'id' | 'name' | 'description' | 'props'>;
		/** True when Google sign-in just sent the person back here. */
		resumedFromGoogle?: boolean;
		/** Google's error code when sign-in failed or was cancelled. */
		googleError?: string | null;
		onCreated?: () => void;
		onOpenCalendar?: () => void;
		onClose?: () => void;
	}

	let {
		isOpen = $bindable(false),
		project,
		resumedFromGoogle = false,
		googleError = null,
		onCreated,
		onOpenCalendar,
		onClose
	}: Props = $props();

	const SWATCHES: GoogleColorId[] = ['4', '8', '16', '23', '6', '2', '7', '19'];
	const WRITABLE_ROLES = new Set(['writerWithoutPrivateAccess', 'writer', 'owner']);
	const STEP_LABELS: Record<Step, string> = {
		connect: 'Connect',
		where: 'Where',
		mine: 'Your calendars',
		team: 'Who gets it',
		done: 'Done'
	};

	let loading = $state(true);
	let loadError = $state<string | null>(null);
	let connections = $state.raw<GoogleCalendarConnectionsResult | null>(null);
	let memberCount = $state(1);
	let step = $state<Step>('connect');
	let target = $state<Target>('new');
	let connectionId = $state('');
	let sourceId = $state('');
	let name = $state('');
	let colorId = $state<GoogleColorId>(DEFAULT_CALENDAR_COLOR as GoogleColorId);
	let hiddenSourceIds = $state<string[]>([]);
	let syncMode = $state<SyncMode>('actor_projection');
	let connecting = $state(false);
	let creating = $state(false);
	let createError = $state<string | null>(null);

	let payload = $derived(connections?.kind === 'multi' ? connections.payload : null);
	let isLegacy = $derived(connections?.kind === 'legacy');
	let hasGoogle = $derived(hasActiveGoogleConnection(connections));

	let writableSources = $derived(
		(payload?.connections ?? [])
			.filter((connection) => connection.status === 'active')
			.flatMap((connection) =>
				connection.sources
					.filter(
						(source) =>
							WRITABLE_ROLES.has(source.accessRole) && !source.providerDeletedAt
					)
					.map((source) => ({
						id: source.id,
						connectionId: connection.id,
						label: `${source.summaryOverride || source.summary} · ${connection.emailAddress}`
					}))
			)
	);
	let writableConnections = $derived(
		(payload?.connections ?? []).filter(
			(connection) =>
				connection.status === 'active' &&
				writableSources.some((source) => source.connectionId === connection.id)
		)
	);
	let ownSources = $derived(
		getOverlaySources(payload, {
			projectId: project.id,
			projectCalendarSourceId: target === 'existing' ? sourceId || null : null
		}).filter((source) => !source.isProjectCalendar)
	);

	let steps = $derived.by((): Step[] => {
		const list: Step[] = [];
		if (!hasGoogle || step === 'connect') list.push('connect');
		list.push('where');
		if (ownSources.length > 0) list.push('mine');
		if (memberCount > 1) list.push('team');
		list.push('done');
		return list;
	});
	let stepIndex = $derived(Math.max(0, steps.indexOf(step)));
	let lastConfigStep = $derived(steps[steps.length - 2] ?? 'where');

	let canContinue = $derived.by(() => {
		if (step !== 'where') return true;
		if (!name.trim()) return false;
		if (isLegacy) return true;
		return target === 'existing' ? Boolean(sourceId) : Boolean(connectionId);
	});

	let googleErrorText = $derived(
		googleError === 'access_denied'
			? 'Google sign-in was cancelled. Try again when you’re ready.'
			: googleError
				? 'Google sign-in didn’t finish. Try again.'
				: null
	);

	function defaultColor(): GoogleColorId {
		const props = (project.props as Record<string, unknown> | null) ?? {};
		const calendar = (props.calendar as Record<string, unknown> | null) ?? {};
		const id = calendar.color_id;
		return typeof id === 'string' && id in GOOGLE_CALENDAR_COLORS
			? (id as GoogleColorId)
			: (DEFAULT_CALENDAR_COLOR as GoogleColorId);
	}

	async function load() {
		loading = true;
		loadError = null;
		createError = null;
		name = project.name;
		colorId = defaultColor();
		hiddenSourceIds = loadProjectCalendarViewPrefs().hiddenSourceIds;
		try {
			const [result, collaboration] = await Promise.all([
				fetchGoogleCalendarConnections(),
				fetch(`/api/onto/projects/${project.id}/calendar/collaboration`)
					.then((response) => response.json())
					.catch(() => null)
			]);
			connections = result;
			memberCount = collaboration?.data?.total_members ?? 1;
			if (result.kind === 'multi') {
				const preferred =
					writableSources.find(
						(source) => source.id === result.payload.defaultWriteCalendarSourceId
					) ?? writableSources[0];
				connectionId = preferred?.connectionId ?? '';
				sourceId = preferred?.id ?? '';
			}
			step = hasActiveGoogleConnection(result) && !googleError ? 'where' : 'connect';
		} catch (error) {
			loadError =
				error instanceof Error ? error.message : 'Could not load your Google calendars';
			step = 'connect';
		} finally {
			loading = false;
		}
	}

	// Load once per open; a project refresh behind the window must not restart the flow.
	$effect(() => {
		if (isOpen) untrack(() => void load());
	});

	async function connectGoogle() {
		if (connecting) return;
		connecting = true;
		try {
			await startGoogleCalendarConnect(`/projects/${project.id}?calendar=setup`);
		} catch (error) {
			toastService.error(
				error instanceof Error ? error.message : 'Could not start Google sign-in'
			);
			connecting = false;
		}
	}

	function toggleOwn(id: string) {
		hiddenSourceIds = hiddenSourceIds.includes(id)
			? hiddenSourceIds.filter((hidden) => hidden !== id)
			: [...hiddenSourceIds, id];
	}

	async function createCalendar(): Promise<boolean> {
		creating = true;
		createError = null;
		try {
			const response = await fetch(`/api/onto/projects/${project.id}/calendar`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					name: name.trim(),
					description: project.description || `Tasks and events for ${project.name}`,
					colorId,
					...(isLegacy
						? {}
						: target === 'existing'
							? { calendarSourceId: sourceId }
							: { connectionId })
				})
			});
			const result = await response.json().catch(() => null);
			if (!response.ok || !result?.success) {
				throw new Error(result?.error || 'Could not create the calendar');
			}
			if (syncMode === 'member_fanout') {
				await fetch(`/api/onto/projects/${project.id}/calendar`, {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ syncMode })
				}).catch(() => {
					toastService.warning(
						'Calendar created, but teammates were not added. Try in Settings.'
					);
				});
			}
			const prefs = loadProjectCalendarViewPrefs();
			saveProjectCalendarViewPrefs({ ...prefs, showOwnCalendars: true, hiddenSourceIds });
			onCreated?.();
			return true;
		} catch (error) {
			createError = error instanceof Error ? error.message : 'Could not create the calendar';
			return false;
		} finally {
			creating = false;
		}
	}

	async function next() {
		if (!canContinue || creating) return;
		if (step === lastConfigStep) {
			if (await createCalendar()) step = 'done';
			return;
		}
		const following = steps[stepIndex + 1];
		if (following) step = following;
	}

	function back() {
		const previous = steps[stepIndex - 1];
		if (previous && previous !== 'connect') step = previous;
	}

	function close() {
		isOpen = false;
		onClose?.();
	}

	let doneText = $derived.by(() => {
		const where = isLegacy
			? 'It’s in your Google Calendar now.'
			: target === 'new'
				? `It’s in Google as “${name.trim()}”, so it’s on your phone too.`
				: 'Its dates now go to the Google calendar you picked.';
		return `${where} Every task with a date is being added, and new ones show up on their own.`;
	});

	const radioCard =
		'flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none';
	function radioCardClass(on: boolean): string {
		return on
			? `${radioCard} border-accent bg-accent/5`
			: `${radioCard} border-border bg-card hover:border-border-strong`;
	}
	function radioDotClass(on: boolean): string {
		return `mt-0.5 h-4 w-4 shrink-0 rounded-full border-2 ${on ? 'border-[5px] border-accent' : 'border-border-strong'}`;
	}
	const selectClass =
		'w-full rounded-lg border border-border-strong bg-background px-3 py-2 text-base text-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20 sm:text-sm';
</script>

<Modal bind:isOpen onClose={close} size="md" ariaLabel="Create project calendar">
	{#snippet header()}
		<div
			class="flex flex-shrink-0 items-center gap-2 border-b border-border bg-muted px-4 py-3 tx tx-strip tx-weak"
		>
			<ol
				class="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1"
				aria-label="Steps"
			>
				{#each steps as item, index (item)}
					{@const isCurrent = item === step}
					{@const isDone = index < stepIndex}
					<li
						class="inline-flex items-center gap-1.5 text-xs {isCurrent
							? 'font-semibold text-foreground'
							: 'text-muted-foreground'}"
						aria-current={isCurrent ? 'step' : undefined}
					>
						<span
							class="inline-flex h-5 w-5 items-center justify-center rounded-full text-2xs font-semibold {isCurrent
								? 'bg-accent text-accent-foreground'
								: isDone
									? 'bg-foreground text-background'
									: 'bg-border text-foreground'}"
						>
							{#if isDone}<Check class="h-3 w-3" />{:else}{index + 1}{/if}
						</span>
						{STEP_LABELS[item]}
					</li>
				{/each}
			</ol>
			<button
				type="button"
				onclick={close}
				class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				aria-label="Close"
			>
				<svg
					class="h-5 w-5"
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

	<div class="space-y-4 bg-background p-4 sm:p-6">
		{#if loading}
			<div class="flex items-center justify-center py-16">
				<LoaderCircle class="h-6 w-6 animate-spin text-muted-foreground" />
			</div>
		{:else if step === 'connect'}
			<h2 class="text-xl font-semibold leading-tight text-foreground sm:text-2xl">
				See {project.name} next to your real day
			</h2>
			<p class="text-sm leading-relaxed text-muted-foreground sm:text-base">
				Connect Google Calendar. BuildOS lays your own events behind this project’s dates,
				and puts the project’s dates on your phone.
			</p>
			<div class="grid gap-2 sm:grid-cols-3">
				<div class="rounded-lg border border-border bg-card p-3">
					<p class="text-sm font-semibold text-foreground">Reads</p>
					<p class="mt-0.5 text-sm text-muted-foreground">
						Your events, so you can spot clashes. Only you see them.
					</p>
				</div>
				<div class="rounded-lg border border-border bg-card p-3">
					<p class="text-sm font-semibold text-foreground">Writes</p>
					<p class="mt-0.5 text-sm text-muted-foreground">
						Only to the project calendar you pick next.
					</p>
				</div>
				<div class="rounded-lg border border-border bg-card p-3">
					<p class="text-sm font-semibold text-foreground">Never</p>
					<p class="mt-0.5 text-sm text-muted-foreground">Changes your own events.</p>
				</div>
			</div>
			{#if googleErrorText || loadError}
				<p class="text-sm text-destructive" role="alert">{googleErrorText ?? loadError}</p>
			{/if}
			<Button
				variant="primary"
				size="lg"
				class="w-full"
				loading={connecting}
				onclick={connectGoogle}
			>
				Continue with Google
			</Button>
			<button
				type="button"
				onclick={() => {
					close();
					onOpenCalendar?.();
				}}
				class="mx-auto block rounded-md px-2 py-2 text-sm text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground"
			>
				Not now, just show the calendar
			</button>
		{:else if step === 'where'}
			{#if resumedFromGoogle && !googleError}
				<p
					class="inline-flex rounded-full bg-success/10 px-2.5 py-1 text-xs font-medium text-success"
				>
					Google Calendar connected
				</p>
			{/if}
			<h2 class="text-xl font-semibold leading-tight text-foreground sm:text-2xl">
				Where should {project.name}’s dates go?
			</h2>
			{#if !isLegacy && writableSources.length === 0}
				<p
					class="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-foreground"
				>
					Your connected Google account doesn’t let BuildOS add calendars yet.
					<a
						href="/profile?tab=calendar"
						class="font-medium underline decoration-border underline-offset-4 hover:decoration-foreground"
						>Reconnect it in Calendar settings</a
					>, then come back.
				</p>
			{/if}
			{#if !isLegacy}
				<div class="space-y-2" role="radiogroup" aria-label="Calendar to use">
					<button
						type="button"
						role="radio"
						aria-checked={target === 'new'}
						class={radioCardClass(target === 'new')}
						onclick={() => (target = 'new')}
					>
						<span class={radioDotClass(target === 'new')} aria-hidden="true"></span>
						<span class="min-w-0 flex-1">
							<span class="flex flex-wrap items-center gap-2">
								<span class="text-sm font-semibold text-foreground"
									>A new Google calendar</span
								>
								<span
									class="rounded-full bg-accent/10 px-2 py-0.5 text-2xs font-semibold text-accent"
									>Best for most</span
								>
							</span>
							<span class="mt-0.5 block text-sm text-muted-foreground">
								Keeps project dates apart from your own. Hide it or share it in
								Google any time.
							</span>
						</span>
					</button>
					<button
						type="button"
						role="radio"
						aria-checked={target === 'existing'}
						class={radioCardClass(target === 'existing')}
						onclick={() => (target = 'existing')}
						disabled={writableSources.length === 0}
					>
						<span class={radioDotClass(target === 'existing')} aria-hidden="true"
						></span>
						<span class="min-w-0 flex-1">
							<span class="text-sm font-semibold text-foreground"
								>A Google calendar you already use</span
							>
							<span class="mt-0.5 block text-sm text-muted-foreground">
								Unlinking later leaves that calendar alone.
							</span>
						</span>
					</button>
				</div>
				{#if target === 'new' && writableConnections.length > 1}
					<label class="block space-y-1.5 text-sm text-foreground">
						<span class="font-medium">Google account</span>
						<select bind:value={connectionId} class={selectClass}>
							{#each writableConnections as connection (connection.id)}
								<option value={connection.id}>{connection.emailAddress}</option>
							{/each}
						</select>
					</label>
				{:else if target === 'existing'}
					<label class="block space-y-1.5 text-sm text-foreground">
						<span class="font-medium">Calendar</span>
						<select bind:value={sourceId} class={selectClass}>
							{#each writableSources as source (source.id)}
								<option value={source.id}>{source.label}</option>
							{/each}
						</select>
					</label>
				{/if}
			{/if}
			{#if target === 'new' || isLegacy}
				<label class="block space-y-1.5 text-sm text-foreground">
					<span class="font-medium">Calendar name</span>
					<TextInput bind:value={name} size="md" maxlength={100} />
				</label>
			{/if}
			<div class="space-y-1.5">
				<p class="text-sm font-medium text-foreground">Color</p>
				<div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Calendar color">
					{#each SWATCHES as swatch (swatch)}
						{@const info = GOOGLE_CALENDAR_COLORS[swatch]}
						<button
							type="button"
							role="radio"
							aria-checked={colorId === swatch}
							aria-label={info.name}
							title={info.name}
							onclick={() => (colorId = swatch)}
							class="h-9 w-9 rounded-full transition-shadow focus:outline-none focus-visible:ring-2 focus-visible:ring-ring {colorId ===
							swatch
								? 'ring-2 ring-foreground ring-offset-2 ring-offset-background'
								: ''}"
							style:background-color={info.hex}
						></button>
					{/each}
				</div>
			</div>
		{:else if step === 'mine'}
			<h2 class="text-xl font-semibold leading-tight text-foreground sm:text-2xl">
				Which of your calendars should show behind it?
			</h2>
			<p class="text-sm text-muted-foreground">
				Drawn faint and striped so the project stays in front. Only you see these.
			</p>
			<div class="space-y-2">
				{#each ownSources as source (source.id)}
					{@const on = !hiddenSourceIds.includes(source.id)}
					<button
						type="button"
						role="checkbox"
						aria-checked={on}
						onclick={() => toggleOwn(source.id)}
						class="flex min-h-12 w-full items-center gap-3 rounded-lg border border-border bg-card px-3 text-left hover:border-border-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					>
						<span
							class="flex h-5 w-5 shrink-0 items-center justify-center rounded {on
								? 'bg-foreground text-background'
								: 'border-2 border-border-strong'}"
							aria-hidden="true"
						>
							{#if on}<Check class="h-3.5 w-3.5" />{/if}
						</span>
						<span
							class="h-2.5 w-2.5 shrink-0 rounded-full bg-muted-foreground"
							style:background-color={source.backgroundColor ?? undefined}
							aria-hidden="true"
						></span>
						<span class="min-w-0 flex-1 truncate text-sm text-foreground">
							{getOverlaySourceName(source)}
						</span>
					</button>
				{/each}
			</div>
		{:else if step === 'team'}
			<h2 class="text-xl font-semibold leading-tight text-foreground sm:text-2xl">
				Who gets it on their calendar?
			</h2>
			<div class="space-y-2" role="radiogroup" aria-label="Who gets it">
				<button
					type="button"
					role="radio"
					aria-checked={syncMode === 'actor_projection'}
					class={radioCardClass(syncMode === 'actor_projection')}
					onclick={() => (syncMode = 'actor_projection')}
				>
					<span class={radioDotClass(syncMode === 'actor_projection')} aria-hidden="true"
					></span>
					<span>
						<span class="block text-sm font-semibold text-foreground">Just me</span>
						<span class="block text-sm text-muted-foreground">
							Teammates can still open the calendar here in BuildOS.
						</span>
					</span>
				</button>
				<button
					type="button"
					role="radio"
					aria-checked={syncMode === 'member_fanout'}
					class={radioCardClass(syncMode === 'member_fanout')}
					onclick={() => (syncMode = 'member_fanout')}
				>
					<span class={radioDotClass(syncMode === 'member_fanout')} aria-hidden="true"
					></span>
					<span>
						<span class="block text-sm font-semibold text-foreground"
							>Everyone on the project</span
						>
						<span class="block text-sm text-muted-foreground">
							Each person’s dates land on their own Google Calendar once they connect
							it.
						</span>
					</span>
				</button>
			</div>
		{:else if step === 'done'}
			<div
				class="flex h-12 w-12 items-center justify-center rounded-xl text-white"
				style:background-color={GOOGLE_CALENDAR_COLORS[colorId]?.hex}
			>
				<CalendarPlus class="h-6 w-6" />
			</div>
			<h2 class="text-xl font-semibold leading-tight text-foreground sm:text-2xl">
				{project.name} has a calendar
			</h2>
			<p class="text-sm leading-relaxed text-muted-foreground sm:text-base">{doneText}</p>
		{/if}

		{#if createError}
			<p class="text-sm text-destructive" role="alert">{createError}</p>
		{/if}
	</div>

	{#snippet footer()}
		{#if !loading && step !== 'connect'}
			<div class="flex items-center gap-2 border-t border-border bg-muted px-4 py-3">
				{#if step !== 'done' && stepIndex > 0 && steps[stepIndex - 1] !== 'connect'}
					<Button variant="outline" onclick={back} disabled={creating}>Back</Button>
				{/if}
				<div class="flex-1"></div>
				{#if step === 'done'}
					<Button variant="outline" onclick={close}>Close</Button>
					<Button
						variant="primary"
						onclick={() => {
							close();
							onOpenCalendar?.();
						}}
					>
						Open calendar
					</Button>
				{:else}
					<Button
						variant="primary"
						onclick={next}
						disabled={!canContinue}
						loading={creating}
					>
						{step === lastConfigStep ? 'Create calendar' : 'Continue'}
					</Button>
				{/if}
			</div>
		{/if}
	{/snippet}
</Modal>
