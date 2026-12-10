<!-- apps/web/src/lib/components/dashboard/WorkspaceInvites.svelte -->
<!--
  Project invites waiting on you, in the Workspace header: one chip that opens a tray to
  accept or decline them. Nothing shows when there are none.

  This used to be the "Today row" (brief, overdue, invites). The brief and overdue moved into
  the Today section of the sidebar (WorkspaceToday.svelte); their windows live in
  TodayWindows.svelte.

  The root is `display: contents`, so the chip and the tray land directly in the parent's
  grid: the chip takes whatever cell `class` gives it and the tray spans the full row beneath.
-->
<script lang="ts">
	import { appHomeHref } from '$lib/config/app-home';
	import { goto } from '$app/navigation';
	import { invalidateKeepingState } from '$lib/utils/invalidate-keeping-state';
	import { CheckCircle2, UserPlus, XCircle } from '$lib/icons/lucide';
	import TodayChip from './TodayChip.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import { toastService } from '$lib/stores/toast.store';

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

	type Props = {
		pendingInvites?: ProjectInviteRow[];
		/** Placement of the chip inside the parent grid. */
		class?: string;
	};

	let { pendingInvites = [], class: className = '' }: Props = $props();

	let inviteRows = $derived<ProjectInviteRow[]>(
		Array.isArray(pendingInvites) ? [...pendingInvites] : []
	);
	let inviteActionId = $state<string | null>(null);
	let inviteActionError = $state<string | null>(null);
	let invitesOpen = $state(false);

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
				: appHomeHref(`message=${encodeURIComponent('Invite accepted')}`);
			// A separate invalidate races this goto and can leave the person here.
			await goto(targetHref, { invalidateAll: true });
		} catch (error) {
			console.error('[WorkspaceInvites] Failed to accept invite:', error);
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
			console.error('[WorkspaceInvites] Failed to decline invite:', error);
			inviteActionError = error instanceof Error ? error.message : 'Failed to decline invite';
		} finally {
			inviteActionId = null;
		}
	}
</script>

<div class="contents">
	<div class="flex min-w-0 flex-wrap items-center gap-2 {className}">
		{#if actionableInvites.length > 0}
			<TodayChip
				icon={UserPlus}
				label="{actionableInvites.length} {actionableInvites.length === 1
					? 'invite'
					: 'invites'}"
				title="Project invites: {inviteSummary}"
				onclick={() => (invitesOpen = !invitesOpen)}
				expanded={invitesOpen}
				controls="workspace-invites-tray"
			/>
		{/if}
	</div>

	{#if invitesOpen && actionableInvites.length > 0}
		<div id="workspace-invites-tray" class="col-span-full wt-card overflow-hidden">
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
