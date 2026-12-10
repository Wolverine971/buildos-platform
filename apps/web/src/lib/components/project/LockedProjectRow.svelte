<!-- apps/web/src/lib/components/project/LockedProjectRow.svelte -->
<!--
	A nested project the viewer can see but isn't in (tasker 177): its name, a lock,
	and "Ask to join". Nothing inside it shows. Asking opens a small note box; once
	sent the row reads "Requested" with Cancel; a "not now" from the owner holds the
	row quiet for a week.
-->
<script lang="ts">
	import { LockKeyhole } from '$lib/icons/lucide';
	import Button from '$lib/components/ui/Button.svelte';
	import Textarea from '$lib/components/ui/Textarea.svelte';
	import type { ProjectFamilyLockedChildV1 } from '@buildos/shared-types';
	import {
		askToJoin,
		cancelJoinRequest,
		lockedRowStatus,
		ownerLabel,
		type JoinOutcome,
		type NestedJoinRequest
	} from './nested-join';

	let {
		child,
		parentName = 'this project',
		onRequestChange
	}: {
		child: ProjectFamilyLockedChildV1;
		/** For the note box's hint ("You're in The Cadre"). */
		parentName?: string;
		/** The row's request changed (sent, canceled), so the family can follow. */
		onRequestChange?: (projectId: string, request: NestedJoinRequest) => void;
	} = $props();

	// Seeded from the family; the row owns it after an action until the family reloads.
	let request = $derived<NestedJoinRequest>(child.request);
	let asking = $state(false);
	let note = $state('');
	let busy = $state(false);
	let outcome = $state<JoinOutcome | null>(null);
	let failure = $state<string | null>(null);

	const name = $derived(child.name || 'Untitled project');
	const owner = $derived(ownerLabel(child.owner_name));
	const noteId = $derived(`join-note-${child.id}`);

	function openAsk() {
		asking = true;
		outcome = null;
		failure = null;
	}

	function closeAsk() {
		if (busy) return;
		asking = false;
		note = '';
		failure = null;
	}

	async function send(event: Event) {
		event.preventDefault();
		if (busy) return;
		busy = true;
		failure = null;
		try {
			const result = await askToJoin(child.id, note);
			outcome = result;
			if (result.request !== null || result.tone !== 'error') {
				request = result.request;
				onRequestChange?.(child.id, result.request);
			}
			asking = false;
			note = '';
		} catch (error) {
			failure =
				error instanceof Error && error.message
					? error.message
					: 'Your request didn’t go through. Try again.';
		} finally {
			busy = false;
		}
	}

	async function cancel() {
		if (busy) return;
		busy = true;
		failure = null;
		try {
			await cancelJoinRequest(child.id);
			request = null;
			outcome = null;
			onRequestChange?.(child.id, null);
		} catch (error) {
			failure =
				error instanceof Error && error.message
					? error.message
					: 'Could not cancel your request. Try again.';
		} finally {
			busy = false;
		}
	}
</script>

<div class="locked-row min-w-0 rounded-md px-3 py-2" data-locked-project={child.id}>
	<div class="flex min-h-11 min-w-0 items-center gap-3">
		<span
			class="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-dashed border-border text-muted-foreground"
			aria-hidden="true"
		>
			<LockKeyhole class="h-4 w-4" />
		</span>
		<div class="min-w-0 flex-1">
			<p class="truncate text-sm font-medium text-muted-foreground" title={name}>
				<span class="sr-only">Locked: </span>{name}
			</p>
			<p class="truncate text-xs text-muted-foreground">
				{lockedRowStatus(request, child.owner_name)}
			</p>
		</div>
		{#if !asking}
			{#if request === 'pending'}
				<button
					type="button"
					class="inline-flex min-h-11 shrink-0 items-center rounded-md px-2 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 [@media(pointer:fine)]:min-h-9"
					disabled={busy}
					aria-label={`Cancel your request to join ${name}`}
					onclick={cancel}
				>
					{busy ? 'Canceling…' : 'Cancel'}
				</button>
			{:else if request === null}
				<Button
					type="button"
					variant="outline"
					size="sm"
					class="shrink-0"
					aria-label={`Ask to join ${name}`}
					onclick={openAsk}
				>
					Ask to join
				</Button>
			{/if}
		{/if}
	</div>

	{#if asking}
		<form class="mt-2 grid gap-2 pl-11" onsubmit={send}>
			<label for={noteId} class="text-xs text-muted-foreground">
				Add a note for {owner} (optional)
			</label>
			<Textarea
				id={noteId}
				bind:value={note}
				rows={2}
				maxlength={500}
				size="sm"
				disabled={busy}
				placeholder="What you'd help with"
			/>
			<p class="text-xs text-muted-foreground">
				{owner} sees your name and that you're in {parentName}.
			</p>
			<div class="flex flex-wrap items-center gap-2">
				<Button type="submit" variant="primary" size="sm" loading={busy} disabled={busy}>
					Send request
				</Button>
				<Button type="button" variant="ghost" size="sm" disabled={busy} onclick={closeAsk}>
					Not now
				</Button>
			</div>
		</form>
	{/if}

	{#if outcome}
		<p
			class="mt-1 pl-11 text-xs {outcome.tone === 'success'
				? 'text-success'
				: outcome.tone === 'error'
					? 'text-destructive'
					: 'text-muted-foreground'}"
			role="status"
		>
			{outcome.message}
		</p>
	{/if}
	{#if failure}
		<p class="mt-1 pl-11 text-xs text-destructive" role="alert">{failure}</p>
	{/if}
</div>
