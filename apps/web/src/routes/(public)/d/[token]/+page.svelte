<!-- apps/web/src/routes/(public)/d/[token]/+page.svelte -->
<!--
	The reader page behind a document's share link: the live document, plus whatever the
	visitor may do with it. Pages nested under it (when shared too) are listed beside it. An
	invited editor can edit the text in place; people who may comment see the comments. When
	the visitor may not read it, the page asks them to sign in, or lets a signed-in visitor ask
	the owner for access, and shows nothing about the document.
-->
<script lang="ts">
	import SEOHead from '$lib/components/SEOHead.svelte';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import SharedDocumentComments from '$lib/components/share/SharedDocumentComments.svelte';
	import { ArrowUpRight, Check, Lock, Pencil } from '$lib/icons/lucide';
	import { captureEvent } from '$lib/services/posthog';
	import { toastService } from '$lib/stores/toast.store';
	import { getProseClasses, renderMarkdown } from '$lib/utils/markdown';
	import type { SharedDocumentView } from '$lib/types/document-share';

	type OkView = Extract<SharedDocumentView, { status: 'ok' }>;
	let {
		data
	}: {
		data: {
			view: Exclude<SharedDocumentView, { status: 'not_found' }>;
			token: string;
			path: string;
		};
	} = $props();

	const view = $derived(data.view);
	const here = $derived(
		view.status === 'ok' && view.page_id ? `${data.path}?page=${view.page_id}` : data.path
	);
	const loginUrl = $derived(`/auth/login?redirect=${encodeURIComponent(here)}`);
	const registerUrl = $derived(`/auth/register?redirect=${encodeURIComponent(here)}`);
	const switchAccountUrl = $derived(`/auth/logout?redirect=${encodeURIComponent(loginUrl)}`);
	const signupHref =
		'/signup?utm_source=shared-document&utm_medium=share&utm_campaign=document-share';

	// What is on screen. A save replaces it without a reload.
	type Saved = { key: string; content: string; editable: string | null; updatedAt: string };
	let saved = $state<Saved | null>(null);
	const viewKey = $derived(view.status === 'ok' ? `${data.token}:${view.page_id ?? ''}` : '');
	const shown = $derived.by(() => {
		if (view.status !== 'ok') return null;
		if (saved && saved.key === viewKey) {
			return { content: saved.content, editable: saved.editable, updatedAt: saved.updatedAt };
		}
		return {
			content: view.content,
			editable: view.editable_content,
			updatedAt: view.updated_at
		};
	});

	const title = $derived(view.status === 'ok' ? view.title : 'Shared document');
	const updated = $derived(
		shown
			? new Date(shown.updatedAt).toLocaleDateString('en-US', {
					month: 'short',
					day: 'numeric',
					year: 'numeric'
				})
			: ''
	);
	function accessLabel(ok: OkView): string {
		if (ok.via === 'member') return 'You have this in a project';
		const what = ok.can_edit ? 'Can edit' : ok.can_comment ? 'Can comment' : 'View only';
		return ok.via === 'invited'
			? `Shared with you · ${what}`
			: `Anyone with the link · ${what}`;
	}
	const pageHref = (pageId: string, mainId: string) =>
		pageId === mainId ? data.path : `${data.path}?page=${encodeURIComponent(pageId)}`;

	// Editing (invited editors, on the shared document itself).
	let editing = $state(false);
	let draft = $state('');
	let saving = $state(false);
	let editError = $state<string | null>(null);

	function startEditing() {
		if (!shown || shown.editable === null) return;
		draft = shown.editable;
		editError = null;
		editing = true;
	}

	async function save() {
		if (!shown || saving) return;
		saving = true;
		editError = null;
		try {
			const response = await fetch(`/api/share/documents/${encodeURIComponent(data.token)}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ content: draft, expected_updated_at: shown.updatedAt })
			});
			const payload = await response.json().catch(() => null);
			if (!response.ok || !payload?.success) {
				editError = payload?.error ?? 'Couldn’t save your changes. Try again.';
				return;
			}
			saved = {
				key: viewKey,
				content: payload.data.content,
				editable: payload.data.editable_content,
				updatedAt: payload.data.updated_at
			};
			editing = false;
			captureEvent('shared_document_edited');
			toastService.success(payload.data.warning ?? 'Saved');
		} catch {
			editError = 'Couldn’t reach BuildOS. Your text is still here; try again.';
		} finally {
			saving = false;
		}
	}

	// Asking for access.
	let asking = $state(false);
	let askedNow = $state(false);
	const asked = $derived(askedNow || (view.status === 'no_access' && view.asked));
	async function askForAccess() {
		if (asking) return;
		asking = true;
		try {
			const response = await fetch(
				`/api/share/documents/${encodeURIComponent(data.token)}/request`,
				{ method: 'POST' }
			);
			const payload = await response.json().catch(() => null);
			if (!response.ok || !payload?.success) {
				toastService.error(payload?.error ?? 'Couldn’t send your request. Try again.');
				return;
			}
			if (payload.data?.open) {
				window.location.reload();
				return;
			}
			askedNow = true;
			captureEvent('shared_document_access_requested');
		} catch {
			toastService.error('Couldn’t reach BuildOS. Try again.');
		} finally {
			asking = false;
		}
	}

	let reported = '';
	$effect(() => {
		if (view.status !== 'ok' || reported === viewKey) return;
		reported = viewKey;
		if (navigator.doNotTrack === '1') return;
		captureEvent('shared_document_viewed', {
			via: view.via,
			viewer_signed_in: view.viewer_signed_in,
			nested_page: Boolean(view.page_id)
		});
	});
</script>

<SEOHead
	{title}
	description="A document shared from BuildOS"
	canonical="https://build-os.com{data.path}"
	author="BuildOS"
	noindex
/>

{#if view.status === 'ok' && shown}
	<div class="min-h-screen bg-background px-4 py-8 sm:px-6 sm:py-12">
		<div class={['mx-auto', view.pages.length > 0 ? 'max-w-5xl' : 'max-w-3xl']}>
			<div class="flex flex-wrap gap-8">
				{#if view.pages.length > 0}
					{@const mainId = view.pages[0]!.id}
					{@const currentId = view.page_id ?? mainId}
					<nav class="pages" aria-label="Pages in this document">
						<p class="micro-label mb-2 px-2 text-muted-foreground">Pages</p>
						<ul class="space-y-0.5">
							{#each view.pages as page (page.id)}
								<li>
									<a
										href={pageHref(page.id, mainId)}
										class={['page-link', { current: currentId === page.id }]}
										style="padding-left: {8 + page.depth * 14}px"
										aria-current={currentId === page.id ? 'page' : undefined}
										>{page.title}</a
									>
								</li>
							{/each}
						</ul>
					</nav>
				{/if}

				<article class="min-w-0 flex-[999_1_32rem]">
					<header class="mb-8 border-b border-border pb-6 sm:mb-10 sm:pb-8">
						<div class="mb-4 flex flex-wrap items-center justify-between gap-3">
							<p class="micro-label text-muted-foreground">{accessLabel(view)}</p>
							<div class="flex flex-wrap items-center gap-2">
								{#if view.can_edit && !editing}
									<Button variant="outline" size="sm" onclick={startEditing}>
										<Pencil class="mr-2 h-4 w-4" aria-hidden="true" /> Edit
									</Button>
								{/if}
								{#if view.app_href}
									<a
										href={view.app_href}
										class="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-border-strong bg-card px-3 text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
										>Open in BuildOS <ArrowUpRight
											class="h-4 w-4"
											aria-hidden="true"
										/></a
									>
								{/if}
							</div>
						</div>
						<h1
							class="text-2xl font-bold leading-tight tracking-tight text-foreground sm:text-3xl"
						>
							{view.title}
						</h1>
						<p class="mt-3 text-sm text-muted-foreground">
							{view.shared_by ? `Shared by ${view.shared_by} · ` : ''}Updated
							<time datetime={shown.updatedAt}>{updated}</time>
						</p>
					</header>

					{#if editing && view.can_edit}
						<div class="space-y-3">
							<label
								for="shared-document-text"
								class="micro-label text-muted-foreground"
								>Document text (Markdown)</label
							>
							<textarea
								id="shared-document-text"
								bind:value={draft}
								rows="22"
								disabled={saving}
								class="w-full rounded-lg border border-border-strong bg-background px-3 py-3 font-mono text-sm leading-relaxed text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							></textarea>
							{#if editError}
								<p class="text-sm text-destructive" role="alert">{editError}</p>
							{/if}
							<div class="flex flex-wrap justify-end gap-2">
								<Button
									variant="ghost"
									size="sm"
									disabled={saving}
									onclick={() => (editing = false)}>Cancel</Button
								>
								<Button variant="primary" size="sm" loading={saving} onclick={save}>
									<Check class="mr-2 h-4 w-4" aria-hidden="true" /> Save
								</Button>
							</div>
							<p class="text-xs text-muted-foreground">
								Your change goes into the document's history with your name on it.
							</p>
						</div>
					{:else}
						<ErrorBoundary area="shared-document">
							{#if shown.content.trim()}
								<div
									class="shared-document-content {getProseClasses('base')}
									prose-p:text-sm prose-p:leading-relaxed sm:prose-p:text-base sm:prose-p:leading-[1.75]
									prose-li:text-sm prose-li:leading-relaxed sm:prose-li:text-base sm:prose-li:leading-[1.75]
									prose-blockquote:border-l-2 prose-blockquote:pl-4
									prose-img:rounded-lg prose-img:border prose-img:border-border"
								>
									<!-- eslint-disable-next-line svelte/no-at-html-tags -- renderMarkdown sanitizes the document with the shared HTML policy. -->
									{@html renderMarkdown(shown.content)}
								</div>
							{:else}
								<p class="py-10 text-center text-sm text-muted-foreground">
									This document is empty so far.
								</p>
							{/if}
						</ErrorBoundary>
					{/if}

					{#if view.can_comment}
						<ErrorBoundary area="shared-document-comments">
							<SharedDocumentComments token={data.token} />
						</ErrorBoundary>
					{:else if view.comment_needs_sign_in}
						<section class="mt-10 border-t border-border pt-7">
							<p class="text-sm text-foreground">
								<a
									href={loginUrl}
									class="font-medium text-accent underline underline-offset-2"
									>Sign in</a
								>
								to read and leave comments. It's free.
							</p>
						</section>
					{/if}
				</article>
			</div>

			{#if !view.viewer_signed_in}
				<footer class="mt-10 border-t border-border pb-6 pt-7 sm:mt-14 sm:pt-9">
					<p class="micro-label text-muted-foreground">Made with BuildOS</p>
					<div
						class="mt-4 flex flex-col items-start justify-between gap-5 sm:flex-row sm:items-center"
					>
						<p
							class="max-w-md text-xl font-semibold leading-snug tracking-tight text-foreground sm:text-2xl"
						>
							Turn messy thinking into structured work.
						</p>
						<a
							href={signupHref}
							onclick={() =>
								captureEvent('shared_document_cta_clicked', { via: view.via })}
							class="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg border border-accent bg-accent px-5 py-3 text-sm font-semibold text-accent-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							>Try BuildOS <ArrowUpRight class="h-4 w-4" aria-hidden="true" /></a
						>
					</div>
				</footer>
			{/if}
		</div>
	</div>
{:else if view.status !== 'ok'}
	<div
		class="mx-auto flex min-h-[70vh] max-w-xl flex-col items-center justify-center px-5 py-12 text-center"
	>
		<Lock class="mb-5 h-9 w-9 text-muted-foreground" aria-hidden="true" />
		<h1 class="text-2xl font-semibold tracking-tight text-foreground">
			This document is private
		</h1>
		{#if view.status === 'sign_in'}
			<p class="mt-3 max-w-md text-sm leading-relaxed text-muted-foreground">
				Sign in with the email address it was shared with to open it. New to BuildOS? A free
				account with that address works too.
			</p>
			<div class="mt-6 flex flex-wrap items-center justify-center gap-3">
				<a
					href={loginUrl}
					class="inline-flex min-h-11 items-center justify-center rounded-lg border border-accent bg-accent px-5 text-sm font-semibold text-accent-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					>Sign in</a
				>
				<a
					href={registerUrl}
					class="inline-flex min-h-11 items-center justify-center rounded-lg border border-border-strong bg-card px-5 text-sm font-semibold text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					>Make a free account</a
				>
			</div>
		{:else}
			<p class="mt-3 max-w-md text-sm leading-relaxed text-muted-foreground">
				{#if view.viewer_email}You're signed in as <strong class="text-foreground"
						>{view.viewer_email}</strong
					>, and it hasn't been shared with this address.{:else}It hasn't been shared with
					the account you're signed in to.{/if}
			</p>
			{#if asked}
				<p class="mt-5 max-w-md text-sm font-medium text-foreground" role="status">
					You asked the owner to let you in. If they do, you'll get an email.
				</p>
			{:else}
				<Button variant="primary" class="mt-6" loading={asking} onclick={askForAccess}
					>Ask the owner for access</Button
				>
			{/if}
			<p class="mt-4 max-w-md text-xs leading-relaxed text-muted-foreground">
				Just made this account? Confirm your email address first, then reload this page.
			</p>
			<a
				href={switchAccountUrl}
				class="mt-4 inline-flex min-h-11 items-center justify-center rounded-lg px-4 text-sm font-medium text-foreground underline underline-offset-2 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				>Use a different account</a
			>
		{/if}
	</div>
{/if}

<style>
	.pages {
		flex: 1 1 13rem;
		max-width: 16rem;
		min-width: 0;
	}
	.page-link {
		display: block;
		min-height: 36px;
		padding: 8px;
		border-radius: 8px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 14px;
		color: hsl(var(--muted-foreground));
		transition: background-color var(--motion-hover) var(--ease-out);
	}
	.page-link:hover {
		background: hsl(var(--muted) / 0.6);
		color: hsl(var(--foreground));
	}
	.page-link.current {
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
		font-weight: 600;
	}
	.page-link:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}
	@media (pointer: coarse) {
		.page-link {
			min-height: 44px;
		}
	}
</style>
