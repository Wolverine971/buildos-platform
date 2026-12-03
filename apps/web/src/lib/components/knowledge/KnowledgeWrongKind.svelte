<!-- apps/web/src/lib/components/knowledge/KnowledgeWrongKind.svelte -->
<!--
	"Saved as the wrong kind?" for one organization that looks like a person you have (tasker 174).
	"Holland" was saved as an organization from a class schedule; it was Steve Holland.

	Two answers. "Make it a person and merge into …" changes the kind and folds the card into
	that person (the same two steps the card offers by hand). "It's an organization" remembers
	the pair as different, so it is never asked again. Found for free (wrong-kind.ts): name fields
	and shared records, no model. `onResolved` runs after either answer so the parent can reload.
-->
<script lang="ts">
	import { User } from '$lib/icons/lucide';
	import { toastService } from '$lib/stores/toast.store';
	import { knowledgeApi, type WrongKindSuspect } from './knowledge-client';
	import { wrongKindReason } from '@buildos/shared-agent-ops/knowledge';

	interface Props {
		suspect: WrongKindSuspect;
		/**
		 * After an answer: 'merged' (the organization is gone, folded into `personId`) or 'kept'.
		 */
		onResolved?: (answer: 'merged' | 'kept', personId: string | null) => void;
		/** Smaller, for a row in a list. */
		compact?: boolean;
	}

	let { suspect, onResolved, compact = false }: Props = $props();

	let busy = $state(false);
	let error = $state<string | null>(null);

	/** Set when the kind changed but the merge did not: only the card can finish it now. */
	let changed = $state(false);

	async function merge(person: WrongKindSuspect['people'][number]) {
		if (busy) return;
		busy = true;
		error = null;
		try {
			await knowledgeApi.update(suspect.org_id, { kind: 'person' });
		} catch (err) {
			error = err instanceof Error && err.message ? err.message : 'Could not change it.';
			busy = false;
			return;
		}
		try {
			await knowledgeApi.merge(person.id, suspect.org_id);
			toastService.success(`${suspect.org_name} is now part of ${person.name}.`);
			onResolved?.('merged', person.id);
		} catch (err) {
			// Stays busy: it is a person now, so neither answer here fits any more.
			changed = true;
			const why = err instanceof Error && err.message ? ` ${err.message}` : '';
			error = `${suspect.org_name} is a person now, but the merge did not go through.${why} Open its card to merge it by hand.`;
		}
	}

	async function keep() {
		if (busy) return;
		busy = true;
		error = null;
		try {
			// One pair per person: the people themselves are not being called different.
			for (const person of suspect.people)
				await knowledgeApi.markDifferent([suspect.org_id, person.id]);
			toastService.success(`Got it: ${suspect.org_name} stays an organization.`);
			onResolved?.('kept', null);
		} catch (err) {
			error = err instanceof Error && err.message ? err.message : 'Could not save that.';
			busy = false;
		}
	}

	const action =
		'inline-flex min-h-9 items-center gap-1.5 rounded-md px-3 text-sm font-medium pressable disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:fine)]:min-h-8';
</script>

<div
	class="flex flex-col gap-2 rounded-lg border border-warning/50 bg-warning/10 {compact
		? 'p-2.5'
		: 'p-3'}"
	role="group"
	aria-label="{suspect.org_name} might be a person"
>
	<p class="text-sm text-foreground">
		<span class="font-medium">{suspect.org_name}</span> might be a person, not an organization.
	</p>
	<ul class="flex flex-col gap-2">
		{#each suspect.people as person (person.id)}
			<li class="flex flex-wrap items-center gap-x-3 gap-y-1.5">
				<span class="flex min-w-0 items-center gap-1.5 text-sm">
					<User class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
					<span class="break-words font-medium text-foreground">{person.name}</span>
					<span class="text-xs text-muted-foreground">{wrongKindReason(person)}</span>
				</span>
				<button
					type="button"
					class="{action} bg-accent text-accent-foreground"
					disabled={busy}
					onclick={() => void merge(person)}
				>
					Make it a person and merge into {person.name}
				</button>
			</li>
		{/each}
	</ul>
	<div class="flex flex-wrap items-center gap-2">
		<button
			type="button"
			class="{action} border border-border bg-card text-foreground hover:bg-muted"
			disabled={busy}
			onclick={() => void keep()}
		>
			It's an organization
		</button>
		{#if error}
			<p class="text-xs {changed ? 'text-foreground' : 'text-destructive'}" role="alert">
				{error}
			</p>
		{/if}
	</div>
</div>
