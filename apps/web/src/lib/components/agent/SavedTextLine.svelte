<!-- apps/web/src/lib/components/agent/SavedTextLine.svelte -->
<!--
	Tasker 178: the quiet "Saved for this chat" line under a long message. Tapping it opens a
	short note in place: the text is kept for this chat only, plus one save button that copies
	it into a normal document. The button says where the copy goes (the chat's project or the
	Workspace), from what the server reports. Size and tone follow CaptureReceiptChip.
-->
<script lang="ts">
	import { LoaderCircle } from '$lib/icons/lucide';
	import { openHref } from '$lib/components/workspace/find-model';
	import {
		SAVED_TEXT_NOTE,
		SAVED_TEXT_SAVE_FAILED,
		SAVED_TEXT_SHARED_NOTE,
		savedTextLineText,
		savedTextSaveLabel,
		savedTextSavedLabel,
		type ChatSavedTextDestination,
		type ChatSavedTextEntry,
		type ChatSavedTextSaveState
	} from './chat-saved-texts';

	let {
		entry,
		destination = null,
		saveState = { status: 'idle' },
		onSave
	}: {
		entry: ChatSavedTextEntry;
		destination?: ChatSavedTextDestination | null;
		saveState?: ChatSavedTextSaveState;
		onSave?: (savedTextId: string) => void | Promise<void>;
	} = $props();

	let open = $state(false);
	const noteId = $props.id();

	const savedDocumentId = $derived(
		saveState.status === 'saved' ? saveState.documentId : entry.saved_document_id
	);
	const warning = $derived(saveState.status === 'saved' ? (saveState.warning ?? null) : null);
	const saving = $derived(saveState.status === 'saving');
	const failed = $derived(saveState.status === 'failed');
	const showSharedNote = $derived(
		!savedDocumentId && destination?.kind === 'project' && destination.shared
	);
</script>

<div class="flex max-w-[88%] flex-col items-end gap-1 sm:max-w-[85%]" data-testid="saved-text-line">
	<button
		type="button"
		class="max-w-full truncate rounded px-1 text-2xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
		aria-expanded={open}
		aria-controls={open ? noteId : undefined}
		onclick={() => (open = !open)}
	>
		{savedTextLineText(entry)}
	</button>
	{#if open}
		<div
			id={noteId}
			class="w-full rounded-lg border border-border bg-muted/40 px-3 py-2 text-2xs text-muted-foreground"
		>
			<p>{SAVED_TEXT_NOTE}</p>
			{#if destination}
				<div class="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
					{#if savedDocumentId}
						<span class="font-medium text-foreground"
							>{savedTextSavedLabel(destination)}</span
						>
						<span aria-hidden="true">·</span>
						<a
							class="font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							href={openHref({ kind: 'document', id: savedDocumentId })}>Open</a
						>
					{:else}
						<button
							type="button"
							class="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-0.5 font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
							disabled={saving || !onSave}
							aria-busy={saving}
							onclick={() => onSave?.(entry.id)}
						>
							{#if saving}
								<LoaderCircle class="h-3 w-3 animate-spin" aria-hidden="true" />
							{/if}
							{savedTextSaveLabel(destination)}
						</button>
					{/if}
				</div>
			{/if}
			{#if showSharedNote}
				<p class="mt-1">{SAVED_TEXT_SHARED_NOTE}</p>
			{/if}
			{#if warning}
				<p class="mt-1" role="status">{warning}</p>
			{/if}
			{#if failed && !savedDocumentId}
				<p class="mt-1" role="alert">{SAVED_TEXT_SAVE_FAILED}</p>
			{/if}
		</div>
	{/if}
</div>
