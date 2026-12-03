<!-- apps/web/src/lib/components/agent/AgentComposer.svelte -->
<!-- INKPRINT Design System: Composer input with inner shadow styling -->
<script lang="ts">
	import {
		AlertTriangle,
		CheckCircle2,
		FileImage,
		Images,
		LoaderCircle,
		Send,
		Square,
		X
	} from 'lucide-svelte';
	import { Clock, FolderTree, ListChecks, Paperclip } from '$lib/icons/lucide';
	import { CHAT_DOCUMENT_ACCEPT } from '$lib/utils/chat-document-text';
	import TextareaWithVoice from '$lib/components/ui/TextareaWithVoice.svelte';
	import type TextareaWithVoiceComponent from '$lib/components/ui/TextareaWithVoice.svelte';
	import type { AgentChatImageAttachment } from './agent-chat.types';
	import type { VoiceNote } from '$lib/types/voice-notes';
	import type { ChatContextType } from '@buildos/shared-types';

	interface Props {
		inputValue: string;
		isStreaming: boolean;
		isStartingStream?: boolean;
		/** Stop was pressed; the button waits for the response to end. */
		isStopRequested?: boolean;
		contextType?: ChatContextType | null;
		reviewAvailable?: boolean;
		reviewSelected?: boolean;
		documentOrganizationAvailable?: boolean;
		documentOrganizationSelected?: boolean;
		reviewDisabled?: boolean;
		onToggleReview?: () => void;
		onToggleDocumentOrganization?: () => void;
		isSendDisabled: boolean;
		/** A follow-up typed mid-response; it sends when the response finishes. */
		queuedMessage?: string | null;
		/** Pull the queued follow-up back into the composer (cancels the queue). */
		onEditQueued?: () => void;
		/** Focus the textarea when the chat opens (desktop only; never pops a mobile keyboard). */
		autofocus?: boolean;
		displayContextLabel: string;
		placeholderOverride?: string;
		disabled?: boolean;
		/** Optional human-readable reason the composer is disabled (e.g. "Loading session"). */
		disabledReason?: string | null;
		vocabularyTerms?: string;
		voiceInputRef: TextareaWithVoiceComponent | null;
		isVoiceRecording: boolean;
		isVoiceInitializing: boolean;
		isVoiceStopping: boolean;
		isVoiceTranscribing: boolean;
		voiceErrorMessage: string;
		voiceRecordingDuration: number;
		voiceSupportsLiveTranscript: boolean;
		voiceNoteGroupId?: string | null;
		onVoiceNoteSegmentSaved?: (voiceNote: VoiceNote) => void;
		onVoiceNoteSegmentError?: (error: string) => void;
		onVoiceStopRequested?: () => void;
		onKeyDownHandler?: (event: KeyboardEvent) => void;
		/** Refresh speculative preparation only when the user engages with the composer. */
		onActivity?: () => void;
		onSend?: () => void;
		onStop?: () => void;
		imageAttachments?: AgentChatImageAttachment[];
		attachmentLimit?: number;
		onAttachmentFiles?: (files: File[]) => void;
		onAttachExistingImages?: () => void;
		canAttachExistingImages?: boolean;
		onRemoveAttachment?: (attachmentId: string) => void;
	}

	let {
		inputValue = $bindable(),
		isStreaming,
		isStartingStream = false,
		isStopRequested = false,
		contextType = null,
		reviewAvailable = false,
		reviewSelected = false,
		documentOrganizationAvailable = false,
		documentOrganizationSelected = false,
		reviewDisabled = false,
		onToggleReview,
		onToggleDocumentOrganization,
		isSendDisabled,
		queuedMessage = null,
		onEditQueued,
		autofocus = false,
		displayContextLabel,
		placeholderOverride,
		disabled = false,
		disabledReason = null,
		vocabularyTerms = '',
		voiceInputRef = $bindable(),
		isVoiceRecording = $bindable(),
		isVoiceInitializing = $bindable(),
		isVoiceStopping = $bindable(),
		isVoiceTranscribing = $bindable(),
		voiceErrorMessage = $bindable(),
		voiceRecordingDuration = $bindable(),
		voiceSupportsLiveTranscript = $bindable(),
		voiceNoteGroupId = $bindable(null),
		onVoiceNoteSegmentSaved,
		onVoiceNoteSegmentError,
		onVoiceStopRequested,
		onKeyDownHandler,
		onActivity,
		onSend,
		onStop,
		imageAttachments = [],
		attachmentLimit = 4,
		onAttachmentFiles,
		onAttachExistingImages,
		canAttachExistingImages = false,
		onRemoveAttachment
	}: Props = $props();

	let dragDepth = $state(0);
	let fileInput: HTMLInputElement | null = $state(null);
	const workflowSelected = $derived(reviewSelected || documentOrganizationSelected);
	const sendLabel = $derived(
		documentOrganizationSelected
			? 'Send document organization review'
			: reviewSelected
				? 'Send project review'
				: 'Send message'
	);
	const isDropActive = $derived(dragDepth > 0 && !disabled && !isStreaming && !workflowSelected);

	// Generic labels like "workspace chat" / "project chat" / "open-ended chat" /
	// the unconfigured placeholder don't read naturally with "Ask about ...".
	// Fall through to the catch-all in those cases. "general chat" and "global
	// conversation" are older names for Workspace chat that resumed chats may carry.
	const GENERIC_CONTEXT_LABELS = new Set([
		'',
		'workspace chat',
		'general chat',
		'global conversation',
		'project chat',
		'open-ended chat',
		'select a focus to begin'
	]);

	// Context-specific relief prompts. We lead with "brain-dump", not "chat with AI" —
	// the input is a place to offload messy thinking, not another assistant to manage.
	const CONTEXT_PLACEHOLDERS: Record<string, string> = {
		'new project flow':
			"Dump everything you're thinking about — messy is fine. BuildOS turns it into a structured project."
	};

	const placeholder = $derived.by(() => {
		if (documentOrganizationSelected)
			return 'What should we improve about this project’s documents?';
		if (reviewSelected) return 'What should we review across this project?';
		if (placeholderOverride?.trim()) return placeholderOverride.trim();
		if (contextType === 'project_create') return CONTEXT_PLACEHOLDERS['new project flow'];
		const label = displayContextLabel.trim().toLowerCase();
		if (CONTEXT_PLACEHOLDERS[label]) {
			return CONTEXT_PLACEHOLDERS[label];
		}
		if (!label || GENERIC_CONTEXT_LABELS.has(label)) {
			return 'Brain-dump anything — messy is fine.';
		}
		return `Ask about ${label}...`;
	});

	const initialRows = 1;
	const maxRows = 6;
	// Talking mid-response works like typing: the transcript queues and sends
	// when the response finishes.
	const isVoiceBlocked = $derived(disabled || workflowSelected);
	const composerHint = $derived.by(() => {
		if (disabled) {
			// Prefer the parent-supplied reason (e.g. "Loading session") over a
			// generic "Loading..." placeholder.
			return disabledReason ? `${disabledReason}...` : 'Preparing chat...';
		}
		if ((isStreaming || isStartingStream) && !queuedMessage) {
			return 'Keep typing or talking — your next message sends when this one finishes';
		}
		return undefined;
	});
	// Mid-response, Send queues the follow-up instead of being blocked.
	const canQueueWhileBusy = $derived(
		(isStreaming || isStartingStream) && inputValue.trim().length > 0
	);

	/** Opens the device's file and photo picker (used by "Upload new" in the project photos panel). */
	export function openFilePicker() {
		if (disabled || isStreaming || workflowSelected) return;
		fileInput?.click();
	}

	const failedAttachmentCount = $derived(
		imageAttachments.filter((attachment) => attachment.status === 'error').length
	);

	function handleSubmit(event: Event) {
		event.preventDefault();
		if (disabled || isSendDisabled) return;
		onSend?.();
	}

	function filesFromList(fileList: FileList | null | undefined): File[] {
		return Array.from(fileList ?? []);
	}

	// Any dragged file is claimed, not only images: spreadsheets, CSVs and documents are
	// read as text by the host, and an unclaimed file drop makes the browser navigate away.
	function hasImageDrag(event: DragEvent): boolean {
		const items = Array.from(event.dataTransfer?.items ?? []);
		return items.some((item) => item.kind === 'file');
	}

	function handleDragEnter(event: DragEvent) {
		if (disabled || isStreaming || workflowSelected || !hasImageDrag(event)) return;
		event.preventDefault();
		dragDepth += 1;
	}

	function handleDragOver(event: DragEvent) {
		if (!hasImageDrag(event)) return;
		// Always claim file drags, even while disabled/streaming — without
		// preventDefault the browser's default drop handler NAVIGATES to the
		// dropped file, blowing away the in-flight conversation view.
		event.preventDefault();
		if (event.dataTransfer) {
			event.dataTransfer.dropEffect =
				disabled || isStreaming || workflowSelected ? 'none' : 'copy';
		}
	}

	function handleDragLeave(event: DragEvent) {
		if (dragDepth === 0) return;
		event.preventDefault();
		dragDepth = Math.max(0, dragDepth - 1);
	}

	function handleDrop(event: DragEvent) {
		// Always clear the drag overlay, even on the early-return paths below.
		dragDepth = 0;
		if (!hasImageDrag(event) && !event.dataTransfer?.files?.length) return;
		// Swallow the drop unconditionally (see handleDragOver — the default
		// action is a page navigation), then decide whether to attach.
		event.preventDefault();
		if (disabled || isStreaming || workflowSelected) return;
		const files = filesFromList(event.dataTransfer?.files);
		if (!files.length || workflowSelected) return;
		onAttachmentFiles?.(files);
	}

	function handlePaste(event: ClipboardEvent) {
		if (disabled || isStreaming || workflowSelected) return;
		const files = filesFromList(event.clipboardData?.files);
		if (!files.length || workflowSelected) return;
		event.preventDefault();
		onAttachmentFiles?.(files);
	}

	function handleFileInputChange(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const files = filesFromList(input.files);
		input.value = '';
		if (!files.length || workflowSelected) return;
		onAttachmentFiles?.(files);
	}

	function attachmentStatusIcon(attachment: AgentChatImageAttachment) {
		if (attachment.status === 'error') return AlertTriangle;
		if (attachment.status === 'ready' || attachment.status === 'deduped') return CheckCircle2;
		return LoaderCircle;
	}

	function attachmentStatusClass(attachment: AgentChatImageAttachment): string {
		if (attachment.status === 'error')
			return 'border-destructive/30 bg-destructive/10 text-destructive';
		if (attachment.status === 'ready' || attachment.status === 'deduped') {
			return 'border-success/30 bg-success/10 text-success';
		}
		return 'border-accent/30 bg-accent/10 text-accent';
	}
</script>

<!-- INKPRINT composer: Grid texture marks this surface as editable/writable (§3.4). -->
<form
	class="relative"
	class:rounded-lg={isDropActive}
	class:ring-2={isDropActive}
	class:ring-accent={isDropActive}
	class:ring-offset-2={isDropActive}
	class:ring-offset-background={isDropActive}
	onsubmit={handleSubmit}
	ondragenter={handleDragEnter}
	ondragover={handleDragOver}
	ondragleave={handleDragLeave}
	ondrop={handleDrop}
	onpaste={handlePaste}
>
	{#if isDropActive}
		<div
			class="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-lg border-2 border-dashed border-accent bg-background/85 shadow-ink backdrop-blur-sm"
		>
			<div
				class="flex items-center gap-3 rounded-full border border-accent/40 bg-card px-4 py-2 text-sm font-semibold text-accent shadow-ink tx tx-grid tx-weak"
			>
				<FileImage class="h-4 w-4" />
				Drop to attach
			</div>
		</div>
	{/if}

	{#if reviewAvailable || reviewSelected || documentOrganizationAvailable}
		<div
			class="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5"
			role="group"
			aria-label="Project workflows"
		>
			{#if reviewAvailable || reviewSelected}
				<button
					type="button"
					aria-pressed={reviewSelected}
					class="inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-8 {reviewSelected
						? 'border-accent bg-accent/10 text-accent'
						: 'border-border bg-card text-muted-foreground hover:border-accent hover:text-accent'}"
					disabled={disabled || isStartingStream || isStreaming || reviewDisabled}
					onclick={onToggleReview}
				>
					<ListChecks class="h-3.5 w-3.5" aria-hidden="true" />
					Review project
				</button>
			{/if}
			{#if documentOrganizationAvailable}
				<button
					type="button"
					aria-pressed={documentOrganizationSelected}
					class="inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-8 {documentOrganizationSelected
						? 'border-accent bg-accent/10 text-accent'
						: 'border-border bg-card text-muted-foreground hover:border-accent hover:text-accent'}"
					disabled={disabled || isStartingStream || isStreaming || reviewDisabled}
					onclick={onToggleDocumentOrganization}
				>
					<FolderTree class="h-3.5 w-3.5" aria-hidden="true" />
					Organize documents
				</button>
			{/if}
			{#if documentOrganizationSelected}
				<p class="text-xs text-muted-foreground">
					A specialist suggests a document structure. Read-only; no project changes.
				</p>
			{:else if reviewSelected}
				<p class="text-xs text-muted-foreground">
					Specialists review this message. Read-only; no project changes.
				</p>
			{:else if reviewDisabled && (imageAttachments.length > 0 || voiceNoteGroupId || isVoiceRecording || isVoiceTranscribing)}
				<p class="text-xs text-muted-foreground">
					Use a text-only message for a specialist review.
				</p>
			{/if}
		</div>
	{/if}

	{#if queuedMessage}
		<div
			class="mb-2 flex items-center gap-2 rounded-lg border border-accent/30 bg-accent/5 px-3 py-2 text-xs shadow-ink"
			title="Sends when BuildOS finishes this response"
		>
			<Clock class="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
			<span class="shrink-0 font-semibold text-foreground">Queued</span>
			<span class="min-w-0 flex-1 truncate text-muted-foreground">{queuedMessage}</span>
			{#if onEditQueued}
				<button
					type="button"
					class="inline-flex min-h-11 shrink-0 items-center rounded-full px-2 font-semibold text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-6"
					onclick={onEditQueued}
				>
					Edit
				</button>
			{/if}
		</div>
	{/if}

	{#if imageAttachments.length > 0}
		<div
			class="mb-2 overflow-hidden rounded-lg border border-border bg-card/95 shadow-ink tx tx-grid tx-weak"
			aria-label="Attached images"
		>
			<div class="flex items-center justify-between border-b border-border/70 px-3 py-2">
				<div
					class="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.15em] text-muted-foreground"
				>
					<FileImage class="h-3.5 w-3.5" />
					Photos {imageAttachments.length}/{attachmentLimit}
				</div>
				{#if failedAttachmentCount > 0}
					<span class="text-2xs font-semibold text-destructive" role="status">
						Remove the {failedAttachmentCount === 1 ? 'photo' : 'photos'} that failed to
						send
					</span>
				{/if}
			</div>
			<div class="grid grid-cols-1 gap-2 p-2 sm:grid-cols-2">
				{#each imageAttachments as attachment (attachment.id)}
					{@const StatusIcon = attachmentStatusIcon(attachment)}
					<div
						class="group flex min-w-0 gap-2 rounded-lg border border-border bg-background/80 p-2 shadow-sm"
					>
						<img
							src={attachment.previewUrl}
							alt={attachment.fileName}
							class="h-14 w-14 shrink-0 rounded-md border border-border object-cover bg-muted"
							loading="lazy"
							decoding="async"
						/>
						<div class="min-w-0 flex-1">
							<div class="flex items-start justify-between gap-2">
								<div class="min-w-0">
									<p class="truncate text-xs font-semibold text-foreground">
										{attachment.fileName}
									</p>
									<p class="mt-0.5 text-2xs text-muted-foreground">
										{Math.max(1, Math.round(attachment.fileSizeBytes / 1024))} KB
									</p>
								</div>
								<!-- Big enough to tap on a phone, and always visible where there is no hover. -->
								<button
									type="button"
									class="-mr-1 -mt-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted-foreground transition hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8 sm:w-8 [@media(hover:hover)]:opacity-60 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100"
									aria-label={`Remove ${attachment.fileName}`}
									title="Remove"
									onclick={() => onRemoveAttachment?.(attachment.id)}
								>
									<span
										class="flex h-6 w-6 items-center justify-center rounded-full border border-border bg-card"
									>
										<X class="h-3.5 w-3.5" />
									</span>
								</button>
							</div>
							<div
								class={`mt-2 inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 text-2xs font-semibold ${attachmentStatusClass(attachment)}`}
							>
								<StatusIcon
									class={`h-3 w-3 ${attachment.status === 'hashing' || attachment.status === 'uploading' || attachment.status === 'processing' ? 'animate-spin motion-reduce:animate-none' : ''}`}
								/>
								<span class="truncate">{attachment.statusLabel}</span>
							</div>
							{#if attachment.status === 'error' && attachment.error}
								<p class="mt-1 text-2xs leading-snug text-destructive">
									{attachment.error}
								</p>
							{/if}
						</div>
					</div>
				{/each}
			</div>
		</div>
	{/if}

	<TextareaWithVoice
		bind:this={voiceInputRef}
		bind:value={inputValue}
		bind:isRecording={isVoiceRecording}
		bind:isInitializing={isVoiceInitializing}
		bind:isStopping={isVoiceStopping}
		bind:isTranscribing={isVoiceTranscribing}
		bind:voiceError={voiceErrorMessage}
		bind:recordingDuration={voiceRecordingDuration}
		bind:canUseLiveTranscript={voiceSupportsLiveTranscript}
		bind:voiceNoteGroupId
		voiceNoteSource="agent_chat"
		{onVoiceNoteSegmentSaved}
		{onVoiceNoteSegmentError}
		{onVoiceStopRequested}
		class="w-full"
		containerClass="rounded-lg border border-border bg-card shadow-ink tx tx-grid tx-weak focus-within:border-accent/70 focus-within:ring-1 focus-within:ring-accent/30 transition-all"
		textareaClass="border-none bg-transparent px-3 py-2 text-base font-medium leading-snug text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-0 sm:px-4 sm:py-3"
		{placeholder}
		{autofocus}
		autoResize
		rows={initialRows}
		{maxRows}
		{disabled}
		voiceBlocked={isVoiceBlocked}
		hintText={composerHint}
		voiceButtonLabel="Record voice note"
		listeningLabel="Listening"
		transcribingLabel="Transcribing..."
		preparingLabel="Preparing mic…"
		liveTranscriptLabel="Live"
		showStatusRow={true}
		showLiveTranscriptPreview={true}
		{vocabularyTerms}
		onkeydown={onKeyDownHandler}
		onfocus={onActivity}
		oninput={onActivity}
	>
		{#snippet actions()}
			<!-- INKPRINT action buttons: inline with status row hints -->
			<input
				bind:this={fileInput}
				type="file"
				accept={`image/*,${CHAT_DOCUMENT_ACCEPT}`}
				multiple
				class="sr-only"
				tabindex="-1"
				onchange={handleFileInputChange}
			/>
			{#if !isStreaming && !workflowSelected}
				<button
					type="button"
					class="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border bg-card text-muted-foreground shadow-ink touch-manipulation pressable hover:border-accent hover:text-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 sm:h-8 sm:w-8 dark:focus-visible:ring-offset-background"
					aria-label="Attach a file"
					title="Attach a photo, PDF, spreadsheet, CSV, Word or text file"
					{disabled}
					onclick={() => fileInput?.click()}
				>
					<Paperclip class="h-4 w-4 sm:h-3.5 sm:w-3.5" />
				</button>
				{#if canAttachExistingImages}
					<button
						type="button"
						class="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border bg-card text-muted-foreground shadow-ink touch-manipulation pressable hover:border-accent hover:text-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 sm:h-8 sm:w-8 dark:focus-visible:ring-offset-background"
						aria-label="Photos in this project"
						title="Photos already in this project"
						{disabled}
						onclick={() => onAttachExistingImages?.()}
					>
						<Images class="h-4 w-4 sm:h-3.5 sm:w-3.5" />
					</button>
				{/if}
			{/if}
			{#if isStreaming}
				<!-- Stop button: destructive semantic for urgency; waits once pressed -->
				<button
					type="button"
					class="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-2 border-destructive bg-destructive text-destructive-foreground shadow-ink touch-manipulation pressable hover:bg-destructive/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-destructive focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-destructive sm:h-8 sm:w-8 dark:focus-visible:ring-offset-background"
					aria-label={isStopRequested ? 'Stopping response' : 'Stop response'}
					title={isStopRequested ? 'Stopping…' : undefined}
					disabled={isStopRequested}
					onclick={onStop}
				>
					{#if isStopRequested}
						<LoaderCircle
							class="h-4 w-4 animate-spin motion-reduce:animate-none sm:h-3.5 sm:w-3.5"
						/>
					{:else}
						<Square class="h-4 w-4 sm:h-3.5 sm:w-3.5" />
					{/if}
				</button>
			{/if}
			{#if !isStreaming || canQueueWhileBusy}
				<!-- Send button: accent color for primary action, clear disabled state.
				     Mid-response it queues the follow-up. -->
				<button
					type="submit"
					class="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-accent bg-accent text-accent-foreground shadow-ink touch-manipulation pressable hover:bg-accent/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:border-border disabled:bg-muted disabled:text-muted-foreground/50 disabled:cursor-not-allowed disabled:shadow-none sm:h-8 sm:w-8 dark:focus-visible:ring-offset-background"
					aria-label={canQueueWhileBusy ? 'Send when BuildOS finishes' : sendLabel}
					title={canQueueWhileBusy ? 'Send when BuildOS finishes' : undefined}
					disabled={disabled || isSendDisabled}
				>
					<Send class="h-4 w-4 sm:h-3.5 sm:w-3.5" />
				</button>
			{/if}
		{/snippet}
	</TextareaWithVoice>
	<div class="sr-only" role="status">
		{isStopRequested
			? 'Stopping the response.'
			: queuedMessage
				? 'Message queued. It sends when BuildOS finishes.'
				: ''}
	</div>
</form>
