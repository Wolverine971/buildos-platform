<!-- apps/web/src/routes/(public)/d/[token]/+page.svelte -->
<!--
	The reader page behind a document's share link: the live document, read only. When the
	visitor may not read it, the page asks them to sign in or says this address wasn't invited,
	and shows nothing about the document.
-->
<script lang="ts">
	import SEOHead from '$lib/components/SEOHead.svelte';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import { ArrowUpRight, Lock } from '$lib/icons/lucide';
	import { captureEvent } from '$lib/services/posthog';
	import { getProseClasses, renderMarkdown } from '$lib/utils/markdown';
	import type { SharedDocumentView } from '$lib/types/document-share';

	let {
		data
	}: {
		data: { view: Exclude<SharedDocumentView, { status: 'not_found' }>; path: string };
	} = $props();

	const view = $derived(data.view);
	const loginUrl = $derived(`/auth/login?redirect=${encodeURIComponent(data.path)}`);
	const registerUrl = $derived(`/auth/register?redirect=${encodeURIComponent(data.path)}`);
	const switchAccountUrl = $derived(`/auth/logout?redirect=${encodeURIComponent(loginUrl)}`);
	const signupHref =
		'/signup?utm_source=shared-document&utm_medium=share&utm_campaign=document-share';
	const title = $derived(view.status === 'ok' ? view.title : 'Shared document');
	const updated = $derived(
		view.status === 'ok'
			? new Date(view.updated_at).toLocaleDateString('en-US', {
					month: 'short',
					day: 'numeric',
					year: 'numeric'
				})
			: ''
	);
	const accessLabel = $derived(
		view.status !== 'ok'
			? ''
			: view.via === 'link'
				? 'Anyone with the link can view'
				: view.via === 'invited'
					? 'Shared with you · View only'
					: 'You have this in a project'
	);

	let reported = false;
	$effect(() => {
		if (reported || view.status !== 'ok') return;
		reported = true;
		if (navigator.doNotTrack === '1') return;
		captureEvent('shared_document_viewed', {
			via: view.via,
			viewer_signed_in: view.viewer_signed_in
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

{#if view.status === 'ok'}
	<div class="min-h-screen bg-background px-4 py-8 sm:px-6 sm:py-12">
		<div class="mx-auto max-w-3xl">
			<header class="mb-8 border-b border-border pb-6 sm:mb-10 sm:pb-8">
				<div class="mb-4 flex flex-wrap items-center justify-between gap-3">
					<p class="micro-label text-muted-foreground">{accessLabel}</p>
					{#if view.app_href}
						<a
							href={view.app_href}
							class="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-border-strong bg-card px-3 text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							>Open in BuildOS <ArrowUpRight class="h-4 w-4" aria-hidden="true" /></a
						>
					{/if}
				</div>
				<h1
					class="text-2xl font-bold leading-tight tracking-tight text-foreground sm:text-3xl"
				>
					{view.title}
				</h1>
				<p class="mt-3 text-sm text-muted-foreground">
					{view.shared_by ? `Shared by ${view.shared_by} · ` : ''}Updated
					<time datetime={view.updated_at}>{updated}</time>
				</p>
			</header>

			<ErrorBoundary area="shared-document">
				{#if view.content.trim()}
					<div
						class="shared-document-content {getProseClasses('base')}
						prose-p:text-sm prose-p:leading-relaxed sm:prose-p:text-base sm:prose-p:leading-[1.75]
						prose-li:text-sm prose-li:leading-relaxed sm:prose-li:text-base sm:prose-li:leading-[1.75]
						prose-blockquote:border-l-2 prose-blockquote:pl-4
						prose-img:rounded-lg prose-img:border prose-img:border-border"
					>
						<!-- eslint-disable-next-line svelte/no-at-html-tags -- renderMarkdown sanitizes the document with the shared HTML policy. -->
						{@html renderMarkdown(view.content)}
					</div>
				{:else}
					<p class="py-10 text-center text-sm text-muted-foreground">
						This document is empty so far.
					</p>
				{/if}
			</ErrorBoundary>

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
{:else}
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
				Ask the person who sent the link to share it with you, or use the account they invited.
			</p>
			<p class="mt-2 max-w-md text-xs leading-relaxed text-muted-foreground">
				Just made this account? Confirm your email address first, then reload this page.
			</p>
			<a
				href={switchAccountUrl}
				class="mt-6 inline-flex min-h-11 items-center justify-center rounded-lg border border-border-strong bg-card px-5 text-sm font-semibold text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				>Use a different account</a
			>
		{/if}
	</div>
{/if}
