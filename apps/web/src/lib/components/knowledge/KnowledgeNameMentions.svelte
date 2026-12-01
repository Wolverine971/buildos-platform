<script lang="ts">
	import { onMount } from 'svelte';
	import Modal from '$lib/components/ui/Modal.svelte';
	import { knowledgeApi, type KnowledgeNameMention } from './knowledge-client';

	let { onClose, onLinked }: { onClose: () => void; onLinked: (id: string) => void } = $props();
	let mentions = $state.raw<KnowledgeNameMention[]>([]);
	let next = $state<string | null>(null);
	let loading = $state(true);
	let saving = $state<string | null>(null);
	let error = $state('');
	let notice = $state('');

	async function load(after?: string) {
		loading = true;
		error = '';
		try {
			const page = await knowledgeApi.nameMentions(after);
			mentions = after ? [...mentions, ...page.mentions] : page.mentions;
			next = page.next;
		} catch (err) {
			error = err instanceof Error ? err.message : 'Could not load names to review.';
		} finally {
			loading = false;
		}
	}

	async function answer(mention: KnowledgeNameMention, id: string | null) {
		if (saving || loading) return;
		saving = mention.id;
		error = '';
		notice = '';
		try {
			await knowledgeApi.answerNameMention(mention.id, id);
			mentions = mentions.filter((item) => item.id !== mention.id);
			if (id) onLinked(id);
			notice = id
				? `Linked “${mention.name}” in ${mention.record_title}.`
				: `Dismissed “${mention.name}” in ${mention.record_title}.`;
		} catch (err) {
			error = err instanceof Error ? err.message : 'Could not save this answer.';
		} finally {
			saving = null;
		}
	}

	onMount(() => {
		void load();
	});
</script>

<Modal isOpen={true} {onClose} title="Names in tasks and documents" size="lg">
	<div class="flex flex-col gap-4">
		{#if mentions.length}
			<p class="text-sm text-muted-foreground">
				Choose the person or organization each passage refers to. You can leave any name for
				later.
			</p>
		{/if}
		{#each mentions as mention (mention.id)}
			<section
				class="rounded-md border border-border p-3"
				aria-labelledby={'mention-' + mention.id}
			>
				<h3 id={'mention-' + mention.id} class="font-semibold text-foreground">
					{mention.name}
				</h3>
				<a
					href={mention.record_href}
					class="text-sm text-accent underline underline-offset-2"
				>
					{mention.record_kind === 'task' ? 'Task' : 'Document'} · {mention.record_title}
				</a>
				{#if mention.quote}
					<blockquote
						class="my-3 whitespace-pre-wrap break-words border-l-2 border-border pl-3 text-sm text-foreground"
					>
						{mention.quote}
					</blockquote>
				{/if}
				{#if mention.candidates.length}
					<ul class="mt-3 space-y-1.5" aria-label="Possible matches for {mention.name}">
						{#each mention.candidates as entry (entry.id)}
							<li>
								<button
									type="button"
									class="flex w-full items-center gap-3 rounded-md border border-border px-3 py-2 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
									disabled={!!saving || loading}
									onclick={() => void answer(mention, entry.id)}
								>
									<span class="min-w-0 flex-1 space-y-0.5">
										<span
											class="block break-words text-sm font-medium text-foreground"
											>{entry.name}</span
										>
										{#if entry.summary}<span
												class="block text-sm text-muted-foreground"
												>{entry.summary}</span
											>{/if}
										{#if entry.details.length}<span
												class="block text-xs text-muted-foreground"
												>{entry.details.join(' · ')}</span
											>{/if}
									</span>
									<span class="text-sm font-medium text-accent">Link</span>
								</button>
							</li>
						{/each}
					</ul>
				{:else}
					<p class="my-3 text-sm text-muted-foreground">
						The suggested entries are no longer available.
					</p>
				{/if}
				<button
					type="button"
					class="mt-2 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
					disabled={!!saving || loading}
					onclick={() => void answer(mention, null)}>Dismiss this mention</button
				>
			</section>
		{/each}
		{#if error}
			<div class="space-y-1">
				<p role="alert" class="text-sm text-destructive">{error}</p>
				<button
					type="button"
					class="rounded-md px-2 py-1 text-sm font-medium text-accent hover:bg-muted"
					disabled={loading || !!saving}
					onclick={() => void load()}>Reload names</button
				>
			</div>
		{/if}
		<div aria-live="polite" class="space-y-1 text-sm text-muted-foreground">
			{#if saving}<p>Saving answer…</p>
			{:else if notice}<p>{notice}</p>{/if}
			{#if loading}<p>Loading names…</p>
			{:else if !error && !mentions.length && !next}<p>No names left to review.</p>{/if}
		</div>
		<div class="flex flex-wrap justify-end gap-2">
			{#if next}
				<button
					type="button"
					class="mr-auto rounded-md border border-border px-3 py-2 text-sm font-medium hover:bg-muted"
					disabled={loading || !!saving}
					onclick={() => next && void load(next)}>Load more names</button
				>
			{/if}
			<button
				type="button"
				class="rounded-md border border-border px-3 py-2 text-sm font-medium hover:bg-muted"
				onclick={onClose}>Done for now</button
			>
		</div>
	</div>
</Modal>
