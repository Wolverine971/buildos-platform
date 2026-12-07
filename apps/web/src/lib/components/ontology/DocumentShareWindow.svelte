<!-- apps/web/src/lib/components/ontology/DocumentShareWindow.svelte -->
<!--
	The Share window for one document. Two tabs:
	  - Share: invite a person by email (view only), see who can open it, and the
	    "Anyone with the link" switch.
	  - Put it on the web: the public page (clean address, on your profile, findable on
	    Google). The publish form itself still lives in the document; this tab opens it.
	Only the project owner changes sharing; everyone else in the project sees it read only.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { Check, Copy, Globe, LoaderCircle, Lock, Users, X } from '$lib/icons/lucide';
	import Modal from '$lib/components/ui/Modal.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { toastService } from '$lib/stores/toast.store';
	import { captureEvent } from '$lib/services/posthog';
	import { copyTextToClipboard } from '$lib/utils/public-page-url';
	import type {
		DocumentShareInviteResult,
		DocumentShareLinkAccess,
		DocumentShareState
	} from '$lib/types/document-share';

	let {
		documentId,
		documentTitle,
		publicPage = null,
		webActionLabel = 'Set up the public page',
		onClose,
		onChanged,
		onSetUpPublicPage
	}: {
		documentId: string;
		documentTitle: string;
		/** The document's public page, when it has one. */
		publicPage?: { live: boolean; url: string | null } | null;
		/** The button on the "Put it on the web" tab, when the publish form is a step away. */
		webActionLabel?: string;
		onClose: () => void;
		/** After any change, so the document can show who it's open to. */
		onChanged?: (share: DocumentShareState) => void;
		/** Opens the document's own publish form. */
		onSetUpPublicPage?: () => void;
	} = $props();

	type ApiResult<T> = { success: boolean; data?: T; error?: string };

	let tab = $state<'share' | 'web'>('share');
	let share = $state.raw<DocumentShareState | null>(null);
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	/** What is being saved right now: the link switch, an invite, or one person's removal. */
	let busy = $state<string | null>(null);
	let email = $state('');
	let inviteError = $state<string | null>(null);
	let notice = $state<string | null>(null);
	let copied = $state(false);
	let copiedTimer: ReturnType<typeof setTimeout> | undefined;

	const endpoint = $derived(`/api/onto/documents/${encodeURIComponent(documentId)}/share`);
	const canManage = $derived(share?.can_manage === true);
	const linkOn = $derived(share?.link_access === 'view');
	const linkNote = $derived(
		linkOn
			? 'Anyone who has the link can read it. No sign-in needed. It stays off Google and off your profile.'
			: 'Only the people listed above can open it.'
	);
	const projectLine = $derived.by(() => {
		if (!share) return '';
		if (share.project.is_workspace) return 'Private to you, in your Workspace';
		const count = share.project.member_count;
		if (count === null) return 'From the project';
		return `${count} ${count === 1 ? 'person' : 'people'}, from the project`;
	});

	function apply(next: DocumentShareState) {
		share = next;
		onChanged?.(next);
	}

	async function call<T>(url: string, init?: RequestInit): Promise<ApiResult<T>> {
		try {
			const response = await fetch(url, {
				...init,
				headers: init?.body ? { 'Content-Type': 'application/json' } : undefined
			});
			const payload = (await response.json().catch(() => null)) as ApiResult<T> | null;
			if (!response.ok || !payload?.success) {
				return {
					success: false,
					error: payload?.error || 'Something went wrong. Try again.'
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
		const result = await call<DocumentShareState>(endpoint);
		if (result.success && result.data) apply(result.data);
		else loadError = result.error ?? 'Couldn’t load sharing.';
		loading = false;
	}

	// One window per open document (the parent remounts it), so it loads once.
	onMount(() => {
		void load();
		return () => clearTimeout(copiedTimer);
	});

	async function setLink(next: DocumentShareLinkAccess) {
		if (!share || busy || share.link_access === next) return;
		busy = 'link';
		notice = null;
		const result = await call<DocumentShareState>(endpoint, {
			method: 'PATCH',
			body: JSON.stringify({ link_access: next })
		});
		busy = null;
		if (!result.success || !result.data) {
			toastService.error(result.error ?? 'Couldn’t change the link.');
			return;
		}
		apply(result.data);
		captureEvent('document_share_link_changed', { link_access: next });
		notice =
			next === 'view'
				? 'The link is on. Copy it and send it to anyone.'
				: 'The link is off. Only invited people and the project can open it.';
	}

	async function invite(event: SubmitEvent) {
		event.preventDefault();
		const address = email.trim();
		if (!address || busy) return;
		busy = 'invite';
		inviteError = null;
		notice = null;
		const result = await call<DocumentShareInviteResult>(`${endpoint}/people`, {
			method: 'POST',
			body: JSON.stringify({ email: address })
		});
		busy = null;
		if (!result.success || !result.data) {
			inviteError = result.error ?? 'Couldn’t invite that person.';
			return;
		}
		apply(result.data.share);
		email = '';
		captureEvent('document_share_person_invited', { email_sent: result.data.email_sent });
		const who = address.toLowerCase();
		notice = result.data.email_sent
			? `Invited ${who}. They got an email with the link.`
			: result.data.email_skipped === 'recently_sent'
				? `Added ${who}. They were emailed about this in the last day, so no new email went out. Copy the link to send it yourself.`
				: result.data.email_skipped === 'undeliverable'
					? `Added ${who}, but email to that address bounces. Copy the link and send it yourself.`
					: `Added ${who}, but the email didn’t go out. Copy the link and send it yourself.`;
	}

	async function remove(personId: string, address: string) {
		if (busy) return;
		busy = `remove:${personId}`;
		notice = null;
		const result = await call<DocumentShareState>(
			`${endpoint}/people/${encodeURIComponent(personId)}`,
			{ method: 'DELETE' }
		);
		busy = null;
		if (!result.success || !result.data) {
			toastService.error(result.error ?? 'Couldn’t remove that person.');
			return;
		}
		apply(result.data);
		notice = `${address} can no longer open this document.`;
	}

	async function copyLink() {
		if (!share?.url) return;
		const ok = await copyTextToClipboard(share.url);
		if (!ok) {
			toastService.error('Couldn’t copy. Select the link and copy it yourself.');
			return;
		}
		copied = true;
		clearTimeout(copiedTimer);
		copiedTimer = setTimeout(() => (copied = false), 1800);
	}

	function openedLabel(lastOpenedAt: string | null): string {
		if (!lastOpenedAt) return 'Hasn’t opened it yet';
		const date = new Date(lastOpenedAt);
		if (Number.isNaN(date.getTime())) return 'Opened';
		return `Opened ${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
	}

	function setUpPublicPage() {
		onClose();
		onSetUpPublicPage?.();
	}
</script>

<Modal isOpen title={`Share “${documentTitle || 'Untitled document'}”`} size="md" {onClose}>
	<ErrorBoundary area="document-share-window">
		<div class="px-4 pt-3 sm:px-6">
			<div
				class="flex gap-1 border-b border-border"
				role="tablist"
				aria-label="Ways to share"
			>
				<button
					type="button"
					role="tab"
					id="share-tab-share"
					aria-selected={tab === 'share'}
					aria-controls="share-panel-share"
					class={['tab', { on: tab === 'share' }]}
					onclick={() => (tab = 'share')}>Share</button
				>
				<button
					type="button"
					role="tab"
					id="share-tab-web"
					aria-selected={tab === 'web'}
					aria-controls="share-panel-web"
					class={['tab', { on: tab === 'web' }]}
					onclick={() => (tab = 'web')}>Put it on the web</button
				>
			</div>
		</div>

		{#if tab === 'share'}
			<div
				id="share-panel-share"
				role="tabpanel"
				aria-labelledby="share-tab-share"
				class="space-y-5 p-4 sm:p-6"
			>
				{#if loading}
					<div
						class="flex min-h-40 items-center justify-center gap-2 text-sm text-muted-foreground"
						role="status"
					>
						<LoaderCircle class="h-4 w-4 animate-spin motion-reduce:animate-none" />
						Loading…
					</div>
				{:else if loadError || !share}
					<div
						class="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-foreground"
						role="alert"
					>
						{loadError ?? 'Couldn’t load sharing.'}
					</div>
					<Button variant="outline" size="sm" onclick={load}>Try again</Button>
				{:else}
					{#if canManage}
						<form class="space-y-2" onsubmit={invite}>
							<label
								for="document-share-email"
								class="micro-label text-muted-foreground">Add a person</label
							>
							<div class="flex flex-wrap gap-2">
								<input
									id="document-share-email"
									type="email"
									inputmode="email"
									autocomplete="off"
									autocapitalize="off"
									spellcheck="false"
									placeholder="Their email address"
									bind:value={email}
									disabled={busy === 'invite'}
									aria-invalid={inviteError ? 'true' : undefined}
									aria-describedby="document-share-email-help"
									class="min-h-11 min-w-0 flex-[1_1_12rem] rounded-lg border border-border-strong bg-background px-3 text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-sm"
								/>
								<Button
									type="submit"
									variant="secondary"
									size="sm"
									loading={busy === 'invite'}
									disabled={!email.trim() || busy !== null}>Invite</Button
								>
							</div>
							{#if inviteError}
								<p class="text-sm text-destructive" role="alert">{inviteError}</p>
							{/if}
							<p id="document-share-email-help" class="text-xs text-muted-foreground">
								They get an email with a link. Only that address can open it, and
								they can read but not change it.
							</p>
						</form>
					{:else}
						<p
							class="flex items-start gap-2 rounded-lg border border-border bg-muted/40 p-3 text-sm text-foreground"
						>
							<Lock
								class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
								aria-hidden="true"
							/>
							Only the project owner can change who this document is shared with.
						</p>
					{/if}

					<section aria-labelledby="document-share-who">
						<h3 id="document-share-who" class="micro-label text-muted-foreground">
							Who can open this
						</h3>
						<ul class="mt-1 divide-y divide-border/60">
							<li class="flex min-h-12 items-center gap-3 py-2">
								<span
									class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
								>
									{#if share.project.is_workspace}
										<Lock class="h-4 w-4" aria-hidden="true" />
									{:else}
										<Users class="h-4 w-4" aria-hidden="true" />
									{/if}
								</span>
								<span class="min-w-0 flex-1">
									<span
										class="block truncate text-sm font-medium text-foreground"
									>
										{share.project.is_workspace
											? 'Only you'
											: `Everyone in ${share.project.name}`}
									</span>
									<span class="block text-xs text-muted-foreground"
										>{projectLine}</span
									>
								</span>
								{#if !share.project.is_workspace}
									<span class="shrink-0 text-xs text-muted-foreground"
										>Project</span
									>
								{/if}
							</li>
							{#each share.people as person (person.id)}
								<li
									class="flex min-h-12 items-center gap-3 py-2"
									{@attach staggerIn()}
								>
									<span
										class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent/15 text-xs font-semibold uppercase text-accent"
										aria-hidden="true">{person.email.charAt(0)}</span
									>
									<span class="min-w-0 flex-1">
										<span
											class="block truncate text-sm font-medium text-foreground"
											>{person.email}</span
										>
										<span class="block text-xs text-muted-foreground"
											>{openedLabel(person.last_opened_at)}</span
										>
									</span>
									<span class="shrink-0 text-xs text-muted-foreground"
										>Can view</span
									>
									<button
										type="button"
										class="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
										aria-label={`Remove ${person.email}`}
										title="Remove"
										disabled={busy !== null}
										onclick={() => remove(person.id, person.email)}
									>
										{#if busy === `remove:${person.id}`}
											<LoaderCircle
												class="h-4 w-4 animate-spin motion-reduce:animate-none"
											/>
										{:else}
											<X class="h-4 w-4" />
										{/if}
									</button>
								</li>
							{/each}
							{#if !canManage && share.people_count > 0}
								<li class="py-2 text-sm text-muted-foreground">
									Plus {share.people_count}
									{share.people_count === 1 ? 'guest' : 'guests'} the owner invited
								</li>
							{/if}
						</ul>
					</section>

					<section
						class="space-y-2 rounded-lg border border-border bg-muted/40 p-3"
						aria-labelledby="document-share-link"
					>
						<h3 id="document-share-link" class="text-sm font-semibold text-foreground">
							Anyone with the link
						</h3>
						{#if canManage}
							<div
								class="segmented"
								role="group"
								aria-labelledby="document-share-link"
							>
								<button
									type="button"
									class={['seg', { on: !linkOn }]}
									aria-pressed={!linkOn}
									disabled={busy !== null}
									onclick={() => setLink('off')}>Off</button
								>
								<button
									type="button"
									class={['seg', { on: linkOn }]}
									aria-pressed={linkOn}
									disabled={busy !== null}
									onclick={() => setLink('view')}>Can view</button
								>
							</div>
						{:else}
							<p class="text-sm font-medium text-foreground">
								{linkOn ? 'On' : 'Off'}
							</p>
						{/if}
						<p class="text-sm leading-relaxed text-muted-foreground">{linkNote}</p>
					</section>

					{#if notice}
						<p
							class="rounded-lg border border-border bg-card p-3 text-sm text-foreground"
							role="status"
						>
							{notice}
						</p>
					{/if}

					<div
						class="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4"
					>
						{#if share.url}
							<p
								class="min-w-0 flex-[1_1_10rem] truncate font-mono text-xs text-muted-foreground"
							>
								{share.url.replace(/^https?:\/\//, '')}
							</p>
							<Button variant="outline" size="sm" onclick={copyLink}>
								{#if copied}
									<Check class="mr-2 h-4 w-4 text-success" /> Copied
								{:else}
									<Copy class="mr-2 h-4 w-4" /> Copy link
								{/if}
							</Button>
						{:else}
							<p class="text-xs text-muted-foreground">
								{canManage
									? 'Invite someone or turn the link on, and the link to send shows up here.'
									: 'This document isn’t shared by link.'}
							</p>
						{/if}
					</div>
				{/if}
			</div>
		{:else}
			<div
				id="share-panel-web"
				role="tabpanel"
				aria-labelledby="share-tab-web"
				class="space-y-4 p-4 sm:p-6"
			>
				<p class="text-sm leading-relaxed text-foreground">
					A public page is different from a link. It gets its own clean address, shows on
					your profile, and Google can find it.
				</p>
				<ul
					class="space-y-2 rounded-lg border border-border bg-muted/40 p-3 text-sm text-muted-foreground"
				>
					<li>
						<strong class="font-medium text-foreground">Checked first:</strong> the page
						is reviewed before it goes live.
					</li>
					<li>
						<strong class="font-medium text-foreground">Updates:</strong> your saves go live
						after the same check.
					</li>
				</ul>
				{#if publicPage?.live && publicPage.url}
					<p class="flex items-center gap-2 text-sm text-foreground">
						<span
							class="h-1.5 w-1.5 shrink-0 rounded-full bg-success"
							aria-hidden="true"
						></span>
						<span class="shrink-0">Live at</span>
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the document's own public page address, opened in a new tab -->
						<a
							class="min-w-0 truncate font-mono text-xs underline underline-offset-2"
							href={publicPage.url}
							target="_blank"
							rel="noopener">{publicPage.url}</a
						>
					</p>
				{/if}
				{#if onSetUpPublicPage}
					<Button variant="primary" size="sm" onclick={setUpPublicPage}>
						<Globe class="mr-2 h-4 w-4" />
						{publicPage?.live ? 'Change the public page' : webActionLabel}
					</Button>
				{/if}
			</div>
		{/if}
	</ErrorBoundary>
</Modal>

<style>
	.tab {
		min-height: 44px;
		padding: 0 12px;
		margin-bottom: -1px;
		border-bottom: 2px solid transparent;
		font-size: 14px;
		font-weight: 600;
		color: hsl(var(--muted-foreground));
		transition: color var(--motion-hover) var(--ease-out);
	}
	.tab:hover {
		color: hsl(var(--foreground));
	}
	.tab.on {
		color: hsl(var(--foreground));
		border-bottom-color: hsl(var(--accent));
	}
	.tab:focus-visible,
	.seg:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}
	.segmented {
		display: flex;
		gap: 4px;
		padding: 3px;
		border-radius: 10px;
		background: hsl(var(--muted));
	}
	.seg {
		flex: 1;
		min-height: 44px;
		border-radius: 8px;
		font-size: 14px;
		font-weight: 600;
		color: hsl(var(--muted-foreground));
		transition:
			color var(--motion-hover) var(--ease-out),
			background-color var(--motion-hover) var(--ease-out);
	}
	.seg.on {
		background: hsl(var(--background));
		color: hsl(var(--foreground));
		box-shadow: var(--shadow-ink);
	}
	.seg:disabled {
		cursor: not-allowed;
		opacity: 0.7;
	}
	@media (pointer: fine) {
		.tab,
		.seg {
			min-height: 36px;
		}
	}
</style>
