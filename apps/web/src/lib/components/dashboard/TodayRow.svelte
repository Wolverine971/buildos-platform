<!-- apps/web/src/lib/components/dashboard/TodayRow.svelte -->
<!--
  The Today row: one line of chips for what needs you today (brief, overdue,
  invites). Each chip opens its modal in place; chips with nothing to show stay
  hidden. Moved off the old dashboard onto the top of Projects. Pending reviews
  and "connect other AI surfaces" aren't here: the top bar's AI Inbox button
  carries that count and opens the same window, and the account menu has the
  connect link.

  The root is `display: contents`, so the chips and the invites tray land
  directly in the parent's grid: the chips take whatever cell `class` gives
  them and the tray spans the full row beneath.
-->
<script lang="ts">
	import { browser } from '$app/environment';
	import { goto, invalidate, preloadCode } from '$app/navigation';
	import { invalidateKeepingState } from '$lib/utils/invalidate-keeping-state';
	import { onMount } from 'svelte';
	import { CheckCircle2, ChevronDown, Clock, Sun, UserPlus, XCircle } from '$lib/icons/lucide';
	import DashboardBriefWidget from './DashboardBriefWidget.svelte';
	import TodayChip from './TodayChip.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import type { DailyBrief } from '$lib/types/daily-brief';
	import type { DataMutationSummary } from '$lib/components/agent/agent-chat.types';
	import { briefChatSessionStore } from '$lib/stores/briefChatSession.store';
	import { toastService } from '$lib/stores/toast.store';
	import { createDashboardPerformanceTracker } from '$lib/utils/dashboard-performance';

	type ProjectInviteRow = {
		invite_id: string;
		project_id: string | null;
		project_name: string;
		role_key: string | null;
		access: string | null;
		status: string;
		expires_at: string | null;
		created_at: string | null;
		declined_at?: string | null;
		recoverable_until?: string | null;
		can_accept?: boolean | null;
		invited_by_name?: string | null;
		invited_by_email?: string | null;
	};

	type IdleWindow = Window & {
		requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number;
		cancelIdleCallback?: (handle: number) => void;
	};

	type Props = {
		user: { id: string; email?: string; is_admin?: boolean; timezone?: string | null };
		/** Null while the page's analytics are still streaming in. */
		overdueTasks: number | null;
		pendingInvites?: ProjectInviteRow[];
		/** Reload page data after a modal changed something. */
		onrefresh?: () => Promise<void> | void;
		/** True while any of the row's modals is open (the page pauses pull-to-refresh). */
		modalOpen?: boolean;
		/** Placement of the chip line inside the parent grid. */
		class?: string;
		/**
		 * Below lg, fold the chips behind one "Today" button (placed by `toggleClass`) that
		 * sums them up; tapping it shows the chips where `class` puts them.
		 */
		compact?: boolean;
		toggleClass?: string;
	};

	let {
		user,
		overdueTasks,
		pendingInvites = [],
		onrefresh,
		modalOpen = $bindable(false),
		class: className = '',
		compact = false,
		toggleClass = ''
	}: Props = $props();

	/** Folded Today button: the chips are showing. */
	let todayOpen = $state(false);
	/** From the brief chip, for the folded button's summary. */
	let briefPriorities = $state<number | null>(null);

	const performance = createDashboardPerformanceTracker({ enabled: browser });

	let inviteRows = $derived<ProjectInviteRow[]>(
		Array.isArray(pendingInvites) ? [...pendingInvites] : []
	);
	let inviteActionId = $state<string | null>(null);
	let inviteActionError = $state<string | null>(null);
	let invitesOpen = $state(false);

	let DailyBriefModal = $state<any>(null);
	let BriefChatModal = $state<any>(null);
	let OverdueTaskTriageModal = $state<any>(null);
	let showBriefModal = $state(false);
	let selectedBrief = $state<DailyBrief | null>(null);
	let showBriefChatModal = $state(false);
	let briefChatBrief = $state<DailyBrief | null>(null);
	let briefChatSessionId = $state<string | null>(null);
	let showOverdueModal = $state(false);
	let isOpeningOverdue = $state(false);
	let modalPreloadStarted = false;

	$effect(() => {
		modalOpen = showBriefModal || showBriefChatModal || showOverdueModal;
	});

	const actionableInvites = $derived(
		inviteRows.filter(
			(invite) =>
				invite.status === 'pending' ||
				(invite.status === 'declined' && invite.can_accept === true)
		)
	);
	const inviteSummary = $derived.by(() => {
		const pending = actionableInvites.filter((invite) => invite.status === 'pending').length;
		const declined = actionableInvites.length - pending;
		const pendingLabel = `${pending} ${pending === 1 ? 'pending invite' : 'pending invites'}`;
		if (pending > 0 && declined > 0) return `${pendingLabel} · ${declined} recoverable`;
		if (pending > 0) return pendingLabel;
		return `${declined} recoverable`;
	});

	onMount(() => {
		performance.mark('mounted');
		return scheduleIdleModalPreload();
	});

	// ---------- Lazy modals ----------

	async function loadDailyBriefModal() {
		if (!DailyBriefModal) {
			DailyBriefModal = (await import('$lib/components/briefs/DailyBriefModal.svelte'))
				.default;
		}
		return DailyBriefModal;
	}

	async function loadBriefChatModal() {
		if (!BriefChatModal) {
			BriefChatModal = (await import('$lib/components/briefs/BriefChatModal.svelte')).default;
		}
		return BriefChatModal;
	}

	async function loadOverdueModal() {
		if (!OverdueTaskTriageModal) {
			OverdueTaskTriageModal = (await import('./OverdueTaskTriageModal.svelte')).default;
		}
		return OverdueTaskTriageModal;
	}

	function preloadBriefModals() {
		void Promise.allSettled([loadDailyBriefModal(), loadBriefChatModal()]);
	}

	function preloadOverdueModal() {
		void loadOverdueModal().catch((error) => {
			console.warn('[TodayRow] Failed to preload overdue triage modal:', error);
		});
	}

	function preloadAllModals() {
		if (modalPreloadStarted) return;
		modalPreloadStarted = true;
		preloadBriefModals();
		preloadOverdueModal();
		void preloadCode('/dashboard/calendar').catch(() => undefined);
	}

	function scheduleIdleModalPreload(): () => void {
		if (!browser) return () => {};
		const idleWindow = window as IdleWindow;
		if (typeof idleWindow.requestIdleCallback === 'function') {
			const handle = idleWindow.requestIdleCallback(preloadAllModals, { timeout: 3500 });
			return () => idleWindow.cancelIdleCallback?.(handle);
		}
		const timeout = window.setTimeout(preloadAllModals, 2500);
		return () => window.clearTimeout(timeout);
	}

	function refresh() {
		return Promise.resolve(onrefresh?.());
	}

	// ---------- Brief ----------

	async function handleViewBrief(brief: DailyBrief) {
		await performance.trackAction('modal.daily_brief.open', async () => {
			try {
				await loadDailyBriefModal();
			} catch (err) {
				console.error('Failed to load DailyBriefModal:', err);
				return;
			}
			selectedBrief = brief;
			showBriefModal = true;
		});
	}

	function handleBriefModalClose() {
		showBriefModal = false;
		selectedBrief = null;
	}

	async function handleBriefChat(brief: DailyBrief) {
		// Close the brief modal first to avoid stacking
		showBriefModal = false;

		await performance.trackAction('modal.brief_chat.open', async () => {
			try {
				await loadBriefChatModal();
			} catch (err) {
				console.error('Failed to load BriefChatModal:', err);
				return;
			}
			briefChatSessionId = briefChatSessionStore.get(brief.id);
			briefChatBrief = brief;
			showBriefChatModal = true;
		});
	}

	function handleBriefChatClose(summary?: DataMutationSummary) {
		if (briefChatBrief && summary?.sessionId) {
			briefChatSessionStore.set(briefChatBrief.id, summary.sessionId);
		}
		showBriefChatModal = false;
		if (summary?.hasChanges) void refresh();
		briefChatBrief = null;
		briefChatSessionId = null;
	}

	// ---------- Overdue ----------

	async function openOverdueTriage() {
		if (isOpeningOverdue) return;
		isOpeningOverdue = true;
		try {
			await performance.trackAction('modal.overdue_triage.open', async () => {
				await loadOverdueModal();
				showOverdueModal = true;
			});
		} catch (err) {
			console.error('Failed to load OverdueTaskTriageModal:', err);
			toastService.error('Failed to open overdue tasks');
		} finally {
			isOpeningOverdue = false;
		}
	}

	function handleOverdueClose(summary?: { hasChanges: boolean; changedCount: number }) {
		showOverdueModal = false;
		if (summary?.hasChanges) void refresh();
	}

	// ---------- Invites ----------

	function formatInviteRole(roleKey: string | null | undefined): string {
		return roleKey === 'viewer' ? 'Viewer' : 'Editor';
	}

	function formatInviteDate(value: string | null | undefined): string {
		if (!value) return 'soon';
		const date = new Date(value);
		if (Number.isNaN(date.getTime())) return 'soon';
		return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	}

	async function acceptInvite(invite: ProjectInviteRow) {
		if (!invite.invite_id || inviteActionId) return;
		inviteActionId = invite.invite_id;
		inviteActionError = null;

		try {
			const response = await fetch(`/api/onto/invites/${invite.invite_id}/accept`, {
				method: 'POST'
			});
			const payload = await response.json();
			if (!response.ok || !payload?.success) {
				throw new Error(payload?.error || 'Failed to accept invite');
			}

			toastService.success('Invite accepted');
			const projectId =
				payload?.data?.projectId ?? payload?.data?.project_id ?? invite.project_id;
			const targetHref = projectId
				? `/projects/${projectId}?message=${encodeURIComponent('Invite accepted')}`
				: `/projects?message=${encodeURIComponent('Invite accepted')}`;
			void invalidate('app:invites');
			await goto(targetHref);
		} catch (error) {
			console.error('[TodayRow] Failed to accept invite:', error);
			inviteActionError = error instanceof Error ? error.message : 'Failed to accept invite';
		} finally {
			inviteActionId = null;
		}
	}

	async function declineInvite(invite: ProjectInviteRow) {
		if (!invite.invite_id || inviteActionId || invite.status !== 'pending') return;
		inviteActionId = invite.invite_id;
		inviteActionError = null;

		try {
			const response = await fetch(`/api/onto/invites/${invite.invite_id}/decline`, {
				method: 'POST'
			});
			const payload = await response.json();
			if (!response.ok || !payload?.success) {
				throw new Error(payload?.error || 'Failed to decline invite');
			}

			const declinedAt = payload?.data?.declinedAt ?? new Date().toISOString();
			const recoverableUntil = payload?.data?.recoverableUntil ?? null;
			inviteRows = inviteRows.map((row) =>
				row.invite_id === invite.invite_id
					? {
							...row,
							status: 'declined',
							declined_at: declinedAt,
							recoverable_until: recoverableUntil,
							can_accept: true
						}
					: row
			);
			toastService.success('Invite declined. You can still accept it for 48 hours.');
			// Not a bare invalidate: a project card can be open under this row.
			void invalidateKeepingState('app:invites');
		} catch (error) {
			console.error('[TodayRow] Failed to decline invite:', error);
			inviteActionError = error instanceof Error ? error.message : 'Failed to decline invite';
		} finally {
			inviteActionId = null;
		}
	}
</script>

<div class="contents">
	{#if compact}
		<!-- One button that sums up the day; the chips show under it when tapped. -->
		<button
			type="button"
			class="today-toggle lg:hidden {toggleClass}"
			aria-expanded={todayOpen}
			aria-controls="today-chips"
			onclick={() => (todayOpen = !todayOpen)}
		>
			<Sun class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
			<span class="shrink-0 font-medium text-foreground">Today</span>
			{#if briefPriorities}
				<span class="truncate text-muted-foreground"
					>{briefPriorities} {briefPriorities === 1 ? 'priority' : 'priorities'}</span
				>
			{/if}
			{#if overdueTasks && overdueTasks > 0}
				<!-- Gray like the overdue chip: a count, not an alarm. -->
				<span class="today-pill late text-2xs">{overdueTasks} late</span>
			{/if}
			{#if actionableInvites.length > 0}
				<span class="today-pill text-2xs"
					>{actionableInvites.length}
					{actionableInvites.length === 1 ? 'invite' : 'invites'}</span
				>
			{/if}
			<ChevronDown
				class="ml-auto h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none {todayOpen
					? 'rotate-180'
					: ''}"
				aria-hidden="true"
			/>
		</button>
	{/if}
	<div
		id="today-chips"
		class="flex min-w-0 flex-wrap items-center gap-2 {className} {compact && !todayOpen
			? 'max-lg:hidden'
			: ''}"
		role="group"
		aria-label="Today"
	>
		<DashboardBriefWidget
			{user}
			bind:priorityCount={briefPriorities}
			onviewbrief={handleViewBrief}
			onpreloadbrief={preloadBriefModals}
		/>

		{#if overdueTasks && overdueTasks > 0}
			<!-- A plain count, not an alarm: the red icon made it the loudest thing on the page. -->
			<TodayChip
				icon={Clock}
				label="{overdueTasks} overdue"
				title="{overdueTasks} overdue {overdueTasks === 1 ? 'task' : 'tasks'}"
				onclick={openOverdueTriage}
				onpreload={preloadOverdueModal}
				loading={isOpeningOverdue}
			/>
		{/if}

		{#if actionableInvites.length > 0}
			<TodayChip
				icon={UserPlus}
				label="{actionableInvites.length} {actionableInvites.length === 1
					? 'invite'
					: 'invites'}"
				title="Project invites: {inviteSummary}"
				onclick={() => (invitesOpen = !invitesOpen)}
				expanded={invitesOpen}
				controls="today-invites-tray"
			/>
		{/if}
	</div>

	{#if invitesOpen && actionableInvites.length > 0}
		<div id="today-invites-tray" class="col-span-full wt-card overflow-hidden">
			<div
				class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2"
			>
				<p class="min-w-0 text-xs text-muted-foreground">
					<span class="font-semibold text-foreground">Project invites</span>
					· {inviteSummary}
				</p>
				<a
					href="/invites"
					class="-my-2 inline-flex min-h-11 shrink-0 items-center rounded-sm text-xs font-semibold text-accent underline-offset-2 hover:underline [@media(pointer:fine)]:my-0 [@media(pointer:fine)]:min-h-0"
				>
					Review all &rarr;
				</a>
			</div>

			{#if inviteActionError}
				<p class="border-b border-border px-3 py-2 text-xs text-destructive">
					{inviteActionError}
				</p>
			{/if}

			<div class="grid gap-2 p-3 lg:grid-cols-2">
				{#each actionableInvites.slice(0, 4) as invite (invite.invite_id)}
					<div class="wt-paper px-3 py-2.5">
						<div class="flex items-start justify-between gap-2">
							<div class="min-w-0">
								<p class="truncate text-sm font-semibold text-foreground">
									{invite.project_name}
								</p>
								<p class="mt-0.5 truncate text-2xs text-muted-foreground">
									Invited by {invite.invited_by_name ||
										invite.invited_by_email ||
										'a teammate'}
								</p>
							</div>
							<span
								class="shrink-0 rounded-full border border-border bg-muted px-2 py-0.5 text-2xs font-semibold text-foreground"
							>
								{formatInviteRole(invite.role_key)}
							</span>
						</div>

						<div class="mt-2 flex flex-wrap items-center justify-between gap-2">
							<p class="text-2xs text-muted-foreground">
								{#if invite.status === 'declined'}
									Declined · recoverable until {formatInviteDate(
										invite.recoverable_until
									)}
								{:else}
									Expires {formatInviteDate(invite.expires_at)}
								{/if}
							</p>
							<div class="flex items-center gap-1.5">
								<!-- 44px for fingers, compact for a mouse. -->
								<Button
									variant="primary"
									size="sm"
									icon={CheckCircle2}
									onclick={() => acceptInvite(invite)}
									disabled={inviteActionId === invite.invite_id}
									class="px-2.5 text-xs [@media(pointer:fine)]:min-h-8 [@media(pointer:fine)]:py-1"
								>
									{invite.status === 'declined' ? 'Accept anyway' : 'Accept'}
								</Button>
								{#if invite.status === 'pending'}
									<Button
										variant="outline"
										size="sm"
										icon={XCircle}
										onclick={() => declineInvite(invite)}
										disabled={inviteActionId === invite.invite_id}
										class="px-2.5 text-xs [@media(pointer:fine)]:min-h-8 [@media(pointer:fine)]:py-1"
									>
										Decline
									</Button>
								{/if}
							</div>
						</div>
					</div>
				{/each}
			</div>
		</div>
	{/if}
</div>

{#if DailyBriefModal && showBriefModal}
	<DailyBriefModal
		isOpen={showBriefModal}
		brief={selectedBrief}
		briefDate={selectedBrief?.brief_date}
		onClose={handleBriefModalClose}
		onchat={handleBriefChat}
	/>
{/if}

{#if BriefChatModal && showBriefChatModal && briefChatBrief}
	<BriefChatModal
		isOpen={showBriefChatModal}
		brief={briefChatBrief}
		initialChatSessionId={briefChatSessionId}
		onClose={handleBriefChatClose}
	/>
{/if}

{#if OverdueTaskTriageModal && showOverdueModal}
	<OverdueTaskTriageModal
		isOpen={showOverdueModal}
		initialProjectId={null}
		onClose={handleOverdueClose}
	/>
{/if}

<style>
	.today-toggle {
		display: flex;
		min-height: 2.75rem;
		min-width: 0;
		align-items: center;
		gap: 0.5rem;
		border: 1px solid hsl(var(--border));
		/* Same corner as the Today chips it folds. */
		border-radius: 0.75rem;
		background: hsl(var(--card));
		padding: 0 0.75rem;
		font-size: 0.75rem;
		text-align: left;
		transition: background-color var(--motion-hover) var(--ease-out);
	}

	.today-toggle:hover {
		background: hsl(var(--muted));
	}

	.today-pill {
		flex-shrink: 0;
		border-radius: 9999px;
		background: hsl(var(--accent) / 0.12);
		padding: 0.0625rem 0.4375rem;
		font-weight: 600;
		color: hsl(var(--accent));
	}

	/* The overdue chip's look (card, hairline border, plain text), so it stays visible on hover. */
	.today-pill.late {
		background: hsl(var(--card));
		box-shadow: inset 0 0 0 1px hsl(var(--border));
		color: hsl(var(--foreground));
	}
</style>
