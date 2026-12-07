<!-- apps/web/src/lib/components/share/SharedDocumentComments.svelte -->
<!--
	Comments on a shared document, on its reader page (/d/<token>), for a signed-in visitor
	allowed to comment (invited to comment or edit, or "Anyone with the link can comment").
	The project's people see the same comments in the app. A visitor can reply and can take
	back their own comments. Replies show one level deep.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { MessageSquare, Send, Trash2 } from '$lib/icons/lucide';
	import Button from '$lib/components/ui/Button.svelte';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { toastService } from '$lib/stores/toast.store';
	import { captureEvent } from '$lib/services/posthog';
	import type { SharedDocumentComment } from '$lib/types/document-share';

	let { token }: { token: string } = $props();

	let comments = $state.raw<SharedDocumentComment[]>([]);
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	let body = $state('');
	let replyTo = $state<SharedDocumentComment | null>(null);
	let sending = $state(false);
	let removing = $state<string | null>(null);
	let composer = $state<HTMLTextAreaElement | null>(null);

	const endpoint = $derived(`/api/share/documents/${encodeURIComponent(token)}/comments`);
	const threads = $derived.by(() => {
		const roots = comments.filter((comment) => comment.id === comment.root_id);
		return roots.map((root) => ({
			root,
			replies: comments.filter(
				(comment) => comment.root_id === root.id && comment.id !== root.id
			)
		}));
	});

	type Payload = {
		success?: boolean;
		data?: { comments?: SharedDocumentComment[] };
		error?: string;
	};

	async function call(url: string, init?: RequestInit): Promise<Payload | null> {
		try {
			const response = await fetch(url, {
				...init,
				headers: init?.body ? { 'Content-Type': 'application/json' } : undefined
			});
			const payload = (await response.json().catch(() => null)) as Payload | null;
			if (!response.ok || !payload?.success) {
				return {
					success: false,
					error: payload?.error ?? 'Something went wrong. Try again.'
				};
			}
			return payload;
		} catch {
			return { success: false, error: 'Couldn’t reach BuildOS. Check your connection.' };
		}
	}

	async function load() {
		loading = true;
		loadError = null;
		const payload = await call(endpoint);
		if (payload?.success) comments = payload.data?.comments ?? [];
		else loadError = payload?.error ?? 'Couldn’t load comments.';
		loading = false;
	}

	onMount(() => void load());

	async function send(event: SubmitEvent) {
		event.preventDefault();
		const text = body.trim();
		if (!text || sending) return;
		sending = true;
		const payload = await call(endpoint, {
			method: 'POST',
			body: JSON.stringify({ body: text, parent_id: replyTo?.id ?? null })
		});
		sending = false;
		if (!payload?.success) {
			toastService.error(payload?.error ?? 'Couldn’t save your comment.');
			return;
		}
		comments = payload.data?.comments ?? comments;
		captureEvent('shared_document_commented', { reply: Boolean(replyTo) });
		body = '';
		replyTo = null;
	}

	async function remove(comment: SharedDocumentComment) {
		if (removing) return;
		removing = comment.id;
		const payload = await call(`${endpoint}/${encodeURIComponent(comment.id)}`, {
			method: 'DELETE'
		});
		removing = null;
		if (!payload?.success) {
			toastService.error(payload?.error ?? 'Couldn’t delete that comment.');
			return;
		}
		comments = payload.data?.comments ?? comments.filter((c) => c.id !== comment.id);
	}

	function startReply(comment: SharedDocumentComment) {
		replyTo = comment;
		composer?.focus();
	}

	function when(value: string): string {
		const date = new Date(value);
		if (Number.isNaN(date.getTime())) return '';
		return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	}
</script>

{#snippet commentRow(comment: SharedDocumentComment, isReply: boolean)}
	<div class={['comment', { reply: isReply }]} {@attach staggerIn()}>
		<div class="flex flex-wrap items-baseline gap-x-2">
			<span class="text-sm font-medium text-foreground">{comment.author_name}</span>
			<time class="text-xs text-muted-foreground" datetime={comment.created_at}
				>{when(comment.created_at)}</time
			>
		</div>
		<p class="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
			{comment.body}
		</p>
		<div class="mt-1 flex gap-1">
			{#if !isReply}
				<button type="button" class="link-button" onclick={() => startReply(comment)}
					>Reply</button
				>
			{/if}
			{#if comment.mine}
				<button
					type="button"
					class="link-button"
					disabled={removing === comment.id}
					onclick={() => remove(comment)}
					aria-label="Delete your comment"
				>
					<Trash2 class="h-3.5 w-3.5" aria-hidden="true" /> Delete
				</button>
			{/if}
		</div>
	</div>
{/snippet}

<section class="mt-10 border-t border-border pt-7" aria-labelledby="shared-comments-heading">
	<h2
		id="shared-comments-heading"
		class="flex items-center gap-2 text-base font-semibold text-foreground"
	>
		<MessageSquare class="h-4 w-4 text-muted-foreground" aria-hidden="true" />
		Comments
		{#if comments.length > 0}<span class="text-sm font-normal text-muted-foreground"
				>{comments.length}</span
			>{/if}
	</h2>

	{#if loading}
		<p class="mt-4 text-sm text-muted-foreground" role="status">Loading comments…</p>
	{:else if loadError}
		<p class="mt-4 text-sm text-destructive" role="alert">{loadError}</p>
		<Button variant="outline" size="sm" class="mt-2" onclick={load}>Try again</Button>
	{:else}
		{#if threads.length === 0}
			<p class="mt-4 text-sm text-muted-foreground">
				No comments yet. Start the conversation.
			</p>
		{:else}
			<ul class="mt-4 space-y-5">
				{#each threads as thread (thread.root.id)}
					<li>
						{@render commentRow(thread.root, false)}
						{#each thread.replies as reply (reply.id)}
							{@render commentRow(reply, true)}
						{/each}
					</li>
				{/each}
			</ul>
		{/if}

		<form class="mt-6 space-y-2" onsubmit={send}>
			{#if replyTo}
				<p class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
					Replying to {replyTo.author_name}
					<button type="button" class="link-button" onclick={() => (replyTo = null)}
						>Cancel</button
					>
				</p>
			{/if}
			<label for="shared-comment-body" class="sr-only">Your comment</label>
			<textarea
				id="shared-comment-body"
				bind:this={composer}
				bind:value={body}
				rows="3"
				maxlength="10000"
				placeholder="Add a comment"
				disabled={sending}
				class="w-full rounded-lg border border-border-strong bg-background px-3 py-2 text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-sm"
			></textarea>
			<div class="flex justify-end">
				<Button
					type="submit"
					variant="secondary"
					size="sm"
					loading={sending}
					disabled={!body.trim() || sending}
				>
					<Send class="mr-2 h-4 w-4" aria-hidden="true" />
					{replyTo ? 'Reply' : 'Comment'}
				</Button>
			</div>
		</form>
	{/if}
</section>

<style>
	.comment {
		min-width: 0;
	}
	.comment.reply {
		margin-top: 12px;
		margin-left: 16px;
		padding-left: 12px;
		border-left: 2px solid hsl(var(--border));
	}
	.link-button {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-height: 32px;
		padding: 0 6px;
		border-radius: 6px;
		font-size: 12px;
		font-weight: 500;
		color: hsl(var(--muted-foreground));
	}
	.link-button:hover {
		color: hsl(var(--foreground));
		background: hsl(var(--muted) / 0.6);
	}
	.link-button:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 1px;
	}
	.link-button:disabled {
		opacity: 0.5;
	}
	@media (pointer: coarse) {
		.link-button {
			min-height: 44px;
		}
	}
</style>
