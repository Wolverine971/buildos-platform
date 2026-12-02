<!-- apps/web/src/lib/components/project/ProjectEmptyStart.svelte -->
<!--
	First screen of a project with nothing to track yet. Instead of a dashboard of
	zeros it shows what BuildOS caught (the user's own words and the docs it made)
	and asks one question: the first thing to do. The answer becomes a real task.
-->
<script lang="ts">
	import Button from '$lib/components/ui/Button.svelte';
	import { FileText, MessageSquare, Plus } from '$lib/icons/lucide';

	let {
		quote = null,
		quoteLoading = false,
		documents = [],
		canEdit = false,
		viewerIsOwner = false,
		onOpenDocument,
		onOpenAllDocuments,
		onCreateTask,
		onAddOther,
		onTalk
	}: {
		/** The user's own words that started the project, when a real source has them. */
		quote?: string | null;
		quoteLoading?: boolean;
		documents?: Array<{ id: string; title: string | null }>;
		canEdit?: boolean;
		/** The thinking log holds whoever chatted first, so only the owner reads "You said". */
		viewerIsOwner?: boolean;
		onOpenDocument: (documentId: string) => void;
		/** Shows every doc (the Docs tab) when the list is longer than it shows. */
		onOpenAllDocuments?: () => void;
		/** Creates the task; rejects with an Error whose message is shown inline. */
		onCreateTask: (title: string) => Promise<void>;
		/** Opens the regular add form for something other than a task. */
		onAddOther?: (kind: 'goal' | 'milestone' | 'plan' | 'risk') => void;
		/** Opens this project's chat. Left out when the page has no chat to open. */
		onTalk?: () => void;
	} = $props();

	const inputId = $props.id();
	let firstTask = $state('');
	let submitting = $state(false);
	let error = $state<string | null>(null);

	const hasCaught = $derived(Boolean(quote) || quoteLoading || documents.length > 0);
	const DOC_LIMIT = 5;
	const shownDocuments = $derived(documents.slice(0, DOC_LIMIT));
	const moreDocuments = $derived(Math.max(0, documents.length - DOC_LIMIT));
	const OTHER_KINDS = ['goal', 'milestone', 'plan', 'risk'] as const;

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		const title = firstTask.trim();
		if (!title || submitting) return;
		submitting = true;
		error = null;
		try {
			await onCreateTask(title);
			firstTask = '';
		} catch (cause) {
			error =
				cause instanceof Error && cause.message
					? cause.message
					: 'That did not save. Try again.';
		} finally {
			submitting = false;
		}
	}
</script>

<section class="empty-start" aria-label="Getting started">
	{#if hasCaught}
		<div class="caught">
			<h2 class="text-base font-medium text-foreground">Here's what BuildOS caught</h2>

			{#if quote}
				<figure class="quote">
					<blockquote class="text-sm leading-relaxed text-foreground">
						“{quote}”
					</blockquote>
					<figcaption class="mt-1 text-xs text-muted-foreground">
						{viewerIsOwner ? 'You said' : 'Where this started'}
					</figcaption>
				</figure>
			{:else if quoteLoading}
				<div
					class="quote h-10 animate-status-pulse rounded bg-muted/40 motion-reduce:animate-none"
					aria-hidden="true"
				></div>
			{/if}

			{#if documents.length > 0}
				<div>
					<p class="text-xs text-muted-foreground">
						BuildOS made {documents.length === 1 ? 'a doc' : `${documents.length} docs`}
					</p>
					<ul class="mt-1">
						{#each shownDocuments as document (document.id)}
							<li>
								<button
									type="button"
									class="doc-row"
									onclick={() => onOpenDocument(document.id)}
								>
									<FileText class="h-4 w-4 shrink-0 text-muted-foreground" />
									<span class="truncate">{document.title || 'Untitled doc'}</span>
								</button>
							</li>
						{/each}
					</ul>
					{#if moreDocuments > 0}
						{#if onOpenAllDocuments}
							<button type="button" class="more-docs" onclick={onOpenAllDocuments}>
								+{moreDocuments} more
							</button>
						{:else}
							<p class="mt-1 text-xs text-muted-foreground">+{moreDocuments} more</p>
						{/if}
					{/if}
				</div>
			{/if}
		</div>
	{/if}

	{#if canEdit}
		<form class="question-card shadow-ink tx tx-frame tx-weak" onsubmit={submit}>
			<label for={inputId} class="block text-base font-medium text-foreground">
				What's the first thing you need to do?
			</label>
			<div class="mt-3 flex flex-col gap-2 sm:flex-row">
				<input
					id={inputId}
					type="text"
					bind:value={firstTask}
					autocomplete="off"
					maxlength="300"
					placeholder="One small, concrete step"
					disabled={submitting}
					aria-invalid={error ? 'true' : undefined}
					aria-describedby={error ? `${inputId}-error` : undefined}
					class="first-task-input"
				/>
				<Button
					type="submit"
					variant="primary"
					size="md"
					icon={Plus}
					loading={submitting}
					disabled={!firstTask.trim() || submitting}
				>
					Add task
				</Button>
			</div>
			{#if error}
				<p id={`${inputId}-error`} class="mt-2 text-sm text-destructive" role="alert">
					{error}
				</p>
			{/if}
			{#if onAddOther}
				<p class="add-other">
					Or add a
					{#each OTHER_KINDS as kind, index (kind)}
						{index === OTHER_KINDS.length - 1 ? 'or ' : ''}<button
							type="button"
							class="add-other-link"
							onclick={() => onAddOther(kind)}>{kind}</button
						>{index < OTHER_KINDS.length - 1 ? ', ' : ''}
					{/each}
				</p>
			{/if}
			{#if onTalk}
				<button type="button" class="talk-link" onclick={onTalk}>
					<MessageSquare class="h-3.5 w-3.5" />
					Talk it through instead
				</button>
			{/if}
		</form>
	{:else if !hasCaught}
		<p class="px-1 text-sm text-muted-foreground">Nothing to track here yet.</p>
	{/if}
</section>

<style>
	.empty-start {
		display: grid;
		min-width: 0;
		max-width: 44rem;
		gap: 1.25rem;
		padding: 0.5rem 0 1rem;
	}

	.caught {
		display: grid;
		min-width: 0;
		gap: 0.75rem;
		padding: 0 0.25rem;
	}

	.quote {
		border-left: 2px solid hsl(var(--border-strong));
		padding-left: 0.75rem;
	}

	.doc-row {
		display: flex;
		width: 100%;
		min-width: 0;
		min-height: 44px;
		align-items: center;
		gap: 0.75rem;
		border-radius: 0.5rem;
		/* No negative margin: the hover fill stays inside the column on narrow phones. */
		padding: 0.5rem;
		text-align: left;
		font-size: 0.875rem;
		color: hsl(var(--foreground));
		transition: background-color 120ms cubic-bezier(0.22, 1, 0.36, 1);
	}

	.doc-row:hover {
		background: hsl(var(--muted) / 0.5);
	}

	.question-card {
		min-width: 0;
		border: 1px solid hsl(var(--border));
		border-radius: 0.75rem;
		background: hsl(var(--card));
		padding: 1rem;
	}

	.first-task-input {
		min-height: 44px;
		min-width: 0;
		flex: 1;
		border: 1px solid hsl(var(--border));
		border-radius: 0.5rem;
		background: hsl(var(--background));
		padding: 0 0.75rem;
		font-size: 1rem;
		color: hsl(var(--foreground));
	}

	.first-task-input::placeholder {
		color: hsl(var(--muted-foreground));
	}

	.first-task-input:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 1px;
	}

	.first-task-input:disabled {
		opacity: 0.7;
	}

	.talk-link {
		display: inline-flex;
		min-height: 44px;
		align-items: center;
		gap: 0.5rem;
		margin-top: 0.25rem;
		border-radius: 0.5rem;
		font-size: 0.8125rem;
		color: hsl(var(--muted-foreground));
		transition: color 120ms cubic-bezier(0.22, 1, 0.36, 1);
	}

	.talk-link:hover {
		color: hsl(var(--foreground));
	}

	.more-docs {
		display: inline-flex;
		min-height: 44px;
		align-items: center;
		border-radius: 0.5rem;
		padding: 0 0.5rem;
		font-size: 0.75rem;
		color: hsl(var(--muted-foreground));
		text-decoration: underline;
		text-underline-offset: 2px;
	}

	.more-docs:hover {
		color: hsl(var(--foreground));
	}

	.add-other {
		margin-top: 0.5rem;
		font-size: 0.8125rem;
		color: hsl(var(--muted-foreground));
	}

	.add-other-link {
		display: inline-flex;
		min-height: 1.75rem;
		align-items: center;
		border-radius: 0.25rem;
		color: hsl(var(--foreground));
		text-decoration: underline;
		text-decoration-color: hsl(var(--border-strong));
		text-underline-offset: 2px;
	}

	.add-other-link:hover {
		text-decoration-color: currentColor;
	}

	@media (pointer: coarse) {
		.add-other-link {
			min-height: 44px;
			padding: 0 0.125rem;
		}
	}

	.doc-row:focus-visible,
	.more-docs:focus-visible,
	.add-other-link:focus-visible,
	.talk-link:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
	}

	@media (prefers-reduced-motion: reduce) {
		.doc-row,
		.talk-link {
			transition: none;
		}
	}
</style>
