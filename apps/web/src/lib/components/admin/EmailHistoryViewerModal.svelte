<!-- apps/web/src/lib/components/admin/EmailHistoryViewerModal.svelte -->
<script lang="ts">
	import { Mail, Calendar, User } from 'lucide-svelte';
	import sanitizeHtml from 'sanitize-html';
	import Modal from '$lib/components/ui/Modal.svelte';
	import Button from '$lib/components/ui/Button.svelte';

	type EmailRecord = {
		id?: string;
		to?: string;
		subject?: string;
		body?: string;
		html?: string;
		sent_at?: string;
		created_at?: string;
	} | null;

	let {
		email = null,
		isOpen = $bindable(false),
		onClose
	}: {
		email?: EmailRecord;
		isOpen?: boolean;
		onClose?: () => void;
	} = $props();

	const sanitizeOptions: sanitizeHtml.IOptions = {
		allowedTags: [
			'a',
			'b',
			'blockquote',
			'br',
			'code',
			'div',
			'em',
			'h1',
			'h2',
			'h3',
			'h4',
			'h5',
			'h6',
			'hr',
			'i',
			'img',
			'li',
			'ol',
			'p',
			'pre',
			's',
			'small',
			'span',
			'strong',
			'sub',
			'sup',
			'table',
			'tbody',
			'td',
			'tfoot',
			'th',
			'thead',
			'tr',
			'u',
			'ul'
		],
		allowedAttributes: {
			a: ['href', 'title', 'target', 'rel'],
			img: ['src', 'alt', 'title', 'width', 'height'],
			'*': ['style']
		},
		allowedSchemes: ['http', 'https', 'mailto'],
		allowedSchemesByTag: { img: ['http', 'https', 'data', 'cid'] },
		transformTags: {
			a: sanitizeHtml.simpleTransform('a', { rel: 'noopener noreferrer', target: '_blank' })
		}
	};

	const safeEmailHtml = $derived(email?.html ? sanitizeHtml(email.html, sanitizeOptions) : '');

	function closeViewer() {
		if (onClose) {
			onClose();
		} else {
			isOpen = false;
		}
	}

	function formatDate(dateString: string | undefined): string {
		if (!dateString) return '';
		return new Date(dateString).toLocaleDateString('en-US', {
			year: 'numeric',
			month: 'long',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit'
		});
	}
</script>

{#if email}
	<Modal {isOpen} onClose={closeViewer} size="lg">
		{#snippet header()}
			<div class="px-4 py-2.5 border-b border-border bg-muted">
				<div class="flex items-center gap-3 min-w-0">
					<Mail class="w-5 h-5 text-info flex-shrink-0" />
					<div class="min-w-0">
						<h2 class="text-base font-semibold text-foreground truncate">
							{email.subject || 'Email'}
						</h2>
						{#if email.to}
							<p class="text-sm text-muted-foreground truncate">
								{email.to}
							</p>
						{/if}
					</div>
				</div>
			</div>
		{/snippet}
		<!-- Email Info -->
		<div class="px-4 sm:px-5 md:px-6 py-4 bg-muted/50 border-b border-border">
			<div class="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
				{#if email.to}
					<div class="flex items-center gap-2 text-foreground">
						<User class="w-4 h-4 flex-shrink-0" />
						<span class="truncate"><strong>To:</strong> {email.to}</span>
					</div>
				{/if}
				{#if email.sent_at || email.created_at}
					<div class="flex items-center gap-2 text-foreground">
						<Calendar class="w-4 h-4 flex-shrink-0" />
						<span>
							<strong>Sent:</strong>
							{formatDate(email.sent_at || email.created_at)}
						</span>
					</div>
				{/if}
			</div>
		</div>

		<!-- Email Content (scrollable) -->
		<div class="p-4 sm:p-5 md:p-6">
			<div
				class="bg-muted/50 rounded-lg p-4 sm:p-5 md:p-6 border border-border prose dark:prose-invert max-w-none email-body"
			>
				{#if email.html}
					<div class="break-words">
						<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitize-html filters email.html with the email preview allowlist. -->
						{@html safeEmailHtml}
					</div>
				{:else if email.body}
					<!-- Plain text email content -->
					<div class="whitespace-pre-wrap text-foreground text-sm">
						{email.body}
					</div>
				{:else}
					<div class="text-muted-foreground italic">No email content available</div>
				{/if}
			</div>
		</div>
		{#snippet footer()}
			<div
				class="flex justify-end px-3 sm:px-4 lg:px-6 py-3 sm:py-4 border-t border-border bg-muted/30"
			>
				<Button variant="outline" onclick={closeViewer} class="w-full sm:w-auto"
					>Close</Button
				>
			</div>
		{/snippet}
	</Modal>
{/if}

<style lang="postcss">
	/* Safe HTML email styles */
	.email-body {
		@apply text-foreground;
	}

	.email-body :global(p) {
		@apply mb-4;
	}

	.email-body :global(h1),
	.email-body :global(h2),
	.email-body :global(h3),
	.email-body :global(h4),
	.email-body :global(h5),
	.email-body :global(h6) {
		@apply font-semibold mt-6 mb-3;
	}

	.email-body :global(a) {
		@apply text-info hover:underline;
	}

	.email-body :global(img) {
		@apply max-w-full h-auto rounded;
	}

	.email-body :global(table) {
		@apply w-full border-collapse border border-border mt-4 mb-4;
	}

	.email-body :global(table td),
	.email-body :global(table th) {
		@apply border border-border p-2;
	}

	.email-body :global(blockquote) {
		@apply border-l-4 border-border pl-4 italic text-foreground my-4;
	}

	.email-body :global(code) {
		@apply bg-muted px-2 py-1 rounded text-sm font-mono;
	}

	.email-body :global(pre) {
		@apply bg-muted p-4 rounded overflow-x-auto mb-4;
	}

	.email-body :global(pre code) {
		@apply bg-transparent p-0;
	}
</style>
