<!-- apps/web/src/lib/components/ontology/DocumentShareWindow.svelte -->
<!--
	The Share window for one document. Two tabs:
	  - Share: invite a person by email (can view, comment, or edit), see who can open it and
	    change or remove them, answer people who asked to open it, the "Anyone with the link"
	    switch (off, can view, can comment), whether the pages inside come along, and Stop
	    sharing.
	  - Put it on the web: the public page (clean address, on your profile, findable on
	    Google). The publish form itself still lives in the document; this tab opens it.
	Only the project owner changes sharing; everyone else in the project sees it read only.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { Check, Copy, Globe, LoaderCircle, Lock, Users } from '$lib/icons/lucide';
	import Modal from '$lib/components/ui/Modal.svelte';
	import Button from '$lib/components/ui/Button.svelte';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { toastService } from '$lib/stores/toast.store';
	import { captureEvent } from '$lib/services/posthog';
	import { copyTextToClipboard } from '$lib/utils/public-page-url';
	import { announceDocumentShareChange } from '$lib/stores/document-share-events';
	import type {
		DocumentShareEmailSkip,
		DocumentShareInviteResult,
		DocumentShareLevel,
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

	const LEVELS: Array<{ value: DocumentShareLevel; label: string }> = [
		{ value: 'view', label: 'Can view' },
		{ value: 'comment', label: 'Can comment' },
		{ value: 'edit', label: 'Can edit' }
	];
	const LINK_OPTIONS: Array<{ value: DocumentShareLinkAccess; label: string }> = [
		{ value: 'off', label: 'Off' },
		{ value: 'view', label: 'Can view' },
		{ value: 'comment', label: 'Can comment' }
	];
	const LINK_NOTES: Record<DocumentShareLinkAccess, string> = {
		off: 'Only the people listed above can open it.',
		view: 'Anyone who has the link can read it. No sign-in needed. It stays off Google and off your profile.',
		comment:
			'Anyone who has the link can read it. To leave a comment they sign in first (free). It stays off Google.'
	};

	let tab = $state<'share' | 'web'>('share');
	let share = $state.raw<DocumentShareState | null>(null);
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	/** What is being saved right now, so only that control shows it. */
	let busy = $state<string | null>(null);
	let email = $state('');
	let inviteLevel = $state<DocumentShareLevel>('view');
	let inviteError = $state<string | null>(null);
	let notice = $state<string | null>(null);
	let copied = $state(false);
	let confirmingStop = $state(false);
	let copiedTimer: ReturnType<typeof setTimeout> | undefined;
	const tabs = { share: null as HTMLButtonElement | null, web: null as HTMLButtonElement | null };

	const endpoint = $derived(`/api/onto/documents/${encodeURIComponent(documentId)}/share`);
	const canManage = $derived(share?.can_manage === true);
	const linkAccess = $derived(share?.link_access ?? 'off');
	const sharedAtAll = $derived(
		Boolean(share && (share.link_access !== 'off' || share.people_count > 0))
	);
	const projectLine = $derived.by(() => {
		if (!share) return '';
		if (share.project.is_workspace) return 'Private to you, in your Workspace';
		const count = share.project.member_count;
		if (count === null) return 'From the project';
		return `${count} ${count === 1 ? 'person' : 'people'}, from the project`;
	});

	let loadedOnce = false;
	function apply(next: DocumentShareState) {
		share = next;
		onChanged?.(next);
		// The first load changes nothing; every later answer follows a change.
		if (loadedOnce) announceDocumentShareChange(documentId);
		loadedOnce = true;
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

	/** One change, then the window shows what the server now says. */
	async function change(
		key: string,
		url: string,
		init: RequestInit,
		done?: (state: DocumentShareState) => string | null
	) {
		if (busy) return;
		busy = key;
		notice = null;
		const result = await call<DocumentShareState>(url, init);
		busy = null;
		if (!result.success || !result.data) {
			toastService.error(result.error ?? 'Couldn’t change sharing.');
			return;
		}
		apply(result.data);
		notice = done?.(result.data) ?? null;
	}

	function setLink(next: DocumentShareLinkAccess) {
		if (!share || share.link_access === next) return;
		void change(
			'link',
			endpoint,
			{ method: 'PATCH', body: JSON.stringify({ link_access: next }) },
			() => {
				captureEvent('document_share_link_changed', { link_access: next });
				return next === 'off'
					? 'The link is off. Only the people listed and the project can open it.'
					: 'The link is on. Copy it and send it to anyone.';
			}
		);
	}

	function setIncludeChildren(next: boolean) {
		void change('children', endpoint, {
			method: 'PATCH',
			body: JSON.stringify({ include_children: next })
		});
	}

	function setPersonLevel(personId: string, address: string, level: DocumentShareLevel) {
		void change(
			`level:${personId}`,
			`${endpoint}/people/${encodeURIComponent(personId)}`,
			{ method: 'PATCH', body: JSON.stringify({ access: level }) },
			() =>
				`${address} ${LEVELS.find((option) => option.value === level)!.label.toLowerCase()} now.`
		);
	}

	function remove(personId: string, address: string) {
		void change(
			`remove:${personId}`,
			`${endpoint}/people/${encodeURIComponent(personId)}`,
			{ method: 'DELETE' },
			() => `${address} can no longer open this document.`
		);
	}

	function stopSharing() {
		confirmingStop = false;
		void change('stop', `${endpoint}/stop`, { method: 'POST' }, () => {
			captureEvent('document_share_stopped');
			return 'Stopped sharing. Only the project can open it now.';
		});
	}

	function emailLine(who: string, skipped: DocumentShareEmailSkip | null, verb: string) {
		if (!skipped) return `${verb} ${who}. They got an email with the link.`;
		if (skipped === 'recently_sent') {
			return `${verb} ${who}. They were emailed about this in the last day, so no new email went out. Copy the link to send it yourself.`;
		}
		if (skipped === 'undeliverable') {
			return `${verb} ${who}, but email to that address bounces. Copy the link and send it yourself.`;
		}
		if (skipped === 'daily_limit') {
			return `${verb} ${who}. You've sent a lot of invites today, so no email went out. Copy the link and send it yourself.`;
		}
		return `${verb} ${who}, but the email didn’t go out. Copy the link and send it yourself.`;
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
			body: JSON.stringify({ email: address, access: inviteLevel })
		});
		busy = null;
		if (!result.success || !result.data) {
			inviteError = result.error ?? 'Couldn’t invite that person.';
			return;
		}
		apply(result.data.share);
		email = '';
		captureEvent('document_share_person_invited', {
			access: inviteLevel,
			email_sent: result.data.email_sent
		});
		notice = emailLine(address.toLowerCase(), result.data.email_skipped, 'Invited');
	}

	async function answer(
		requestId: string,
		who: string,
		decision: DocumentShareLevel | 'decline'
	) {
		if (busy) return;
		busy = `request:${requestId}`;
		notice = null;
		const result = await call<DocumentShareInviteResult | DocumentShareState>(
			`${endpoint}/requests/${encodeURIComponent(requestId)}`,
			{ method: 'POST', body: JSON.stringify({ decision }) }
		);
		busy = null;
		if (!result.success || !result.data) {
			toastService.error(result.error ?? 'Couldn’t answer that request.');
			return;
		}
		captureEvent('document_share_request_answered', { decision });
		if ('share' in result.data) {
			apply(result.data.share);
			notice = emailLine(who, result.data.email_skipped, 'Let in');
		} else {
			apply(result.data);
			notice = `Said no to ${who}. They aren't told anything beyond "not shared with you".`;
		}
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

	/** Left and right arrows move between the two tabs (the standard tab keys). */
	function tabKeys(event: KeyboardEvent) {
		if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
		event.preventDefault();
		tab = tab === 'share' ? 'web' : 'share';
		tabs[tab]?.focus();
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
					bind:this={tabs.share}
					type="button"
					role="tab"
					id="share-tab-share"
					aria-selected={tab === 'share'}
					aria-controls="share-panel-share"
					tabindex={tab === 'share' ? 0 : -1}
					class={['tab', { on: tab === 'share' }]}
					onkeydown={tabKeys}
					onclick={() => (tab = 'share')}>Share</button
				>
				<button
					bind:this={tabs.web}
					type="button"
					role="tab"
					id="share-tab-web"
					aria-selected={tab === 'web'}
					aria-controls="share-panel-web"
					tabindex={tab === 'web' ? 0 : -1}
					class={['tab', { on: tab === 'web' }]}
					onkeydown={tabKeys}
					onclick={() => (tab = 'web')}>Put it on the web</button
				>
			</div>
		</div>

		<div
			id="share-panel-share"
			role="tabpanel"
			aria-labelledby="share-tab-share"
			hidden={tab !== 'share'}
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
				{#if canManage && share.requests.length > 0}
					<section
						class="space-y-2 rounded-lg border border-accent/40 bg-accent/5 p-3"
						aria-labelledby="document-share-requests"
					>
						<h3
							id="document-share-requests"
							class="text-sm font-semibold text-foreground"
						>
							{share.requests.length === 1
								? '1 person asked to open this'
								: `${share.requests.length} people asked to open this`}
						</h3>
						<ul class="space-y-3">
							{#each share.requests as request (request.id)}
								<li class="space-y-2" {@attach staggerIn()}>
									<p class="min-w-0 text-sm text-foreground">
										<span class="font-medium">{request.name}</span>
										{#if request.email}<span class="text-muted-foreground">
												· {request.email}</span
											>{/if}
									</p>
									<div class="flex flex-wrap gap-2">
										<Button
											variant="secondary"
											size="sm"
											disabled={busy !== null || share.archived}
											loading={busy === `request:${request.id}`}
											onclick={() => answer(request.id, request.name, 'view')}
											>Let them view</Button
										>
										<Button
											variant="outline"
											size="sm"
											disabled={busy !== null || share.archived}
											onclick={() =>
												answer(request.id, request.name, 'comment')}
											>Let them comment</Button
										>
										<Button
											variant="ghost"
											size="sm"
											disabled={busy !== null}
											onclick={() =>
												answer(request.id, request.name, 'decline')}
											>No thanks</Button
										>
									</div>
								</li>
							{/each}
						</ul>
					</section>
				{/if}

				{#if share.archived}
					<p
						class="flex items-start gap-2 rounded-lg border border-border bg-muted/40 p-3 text-sm text-foreground"
					>
						<Lock
							class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
							aria-hidden="true"
						/>
						This document is archived, so its link doesn’t open. Restore it to share it again.
						You can still take people off.
					</p>
				{:else if canManage}
					<form class="space-y-2" onsubmit={invite}>
						<label for="document-share-email" class="micro-label text-muted-foreground"
							>Add a person</label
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
							<select
								aria-label="What they can do"
								bind:value={inviteLevel}
								disabled={busy === 'invite'}
								class="level-select"
							>
								{#each LEVELS as option (option.value)}
									<option value={option.value}>{option.label}</option>
								{/each}
							</select>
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
							They get an email with a link. Only that address can open it, and they
							see nothing else in the project.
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
								<span class="block truncate text-sm font-medium text-foreground">
									{share.project.is_workspace
										? 'Only you'
										: `Everyone in ${share.project.name}`}
								</span>
								<span class="block text-xs text-muted-foreground"
									>{projectLine}</span
								>
							</span>
							{#if !share.project.is_workspace}
								<span class="shrink-0 text-xs text-muted-foreground">Project</span>
							{/if}
						</li>
						{#each share.people as person (person.id)}
							<li
								class="flex min-h-12 flex-wrap items-center gap-3 py-2"
								{@attach staggerIn()}
							>
								<span
									class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent/15 text-xs font-semibold uppercase text-accent"
									aria-hidden="true">{person.email.charAt(0)}</span
								>
								<span class="min-w-0 flex-[1_1_9rem]">
									<span class="block truncate text-sm font-medium text-foreground"
										>{person.email}</span
									>
									<span class="block text-xs text-muted-foreground"
										>{openedLabel(person.last_opened_at)}</span
									>
								</span>
								<select
									aria-label={`What ${person.email} can do`}
									value={person.access}
									disabled={busy !== null}
									class="level-select"
									onchange={(event) => {
										const next = (event.currentTarget as HTMLSelectElement)
											.value;
										if (next === 'remove') remove(person.id, person.email);
										else
											setPersonLevel(
												person.id,
												person.email,
												next as DocumentShareLevel
											);
									}}
								>
									{#each LEVELS as option (option.value)}
										<option value={option.value}>{option.label}</option>
									{/each}
									<option value="remove">Remove</option>
								</select>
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
						<div class="segmented" role="group" aria-labelledby="document-share-link">
							{#each LINK_OPTIONS as option (option.value)}
								<button
									type="button"
									class={['seg', { on: linkAccess === option.value }]}
									aria-pressed={linkAccess === option.value}
									disabled={busy !== null ||
										(share.archived && option.value !== 'off')}
									onclick={() => setLink(option.value)}>{option.label}</button
								>
							{/each}
						</div>
					{:else}
						<p class="text-sm font-medium text-foreground">
							{LINK_OPTIONS.find((option) => option.value === linkAccess)?.label}
						</p>
					{/if}
					<p class="text-sm leading-relaxed text-muted-foreground">
						{LINK_NOTES[linkAccess]}
					</p>
				</section>

				{#if share.child_count > 0}
					<label
						class="flex min-h-11 items-start gap-3 text-sm leading-relaxed text-foreground"
					>
						<input
							type="checkbox"
							class="mt-0.5 h-[18px] w-[18px] shrink-0 rounded border-border-strong text-accent focus:ring-ring"
							checked={share.include_children}
							disabled={!canManage || busy !== null}
							onchange={(event) =>
								setIncludeChildren(
									(event.currentTarget as HTMLInputElement).checked
								)}
						/>
						<span>
							Also share the {share.child_count}
							{share.child_count === 1 ? 'page' : 'pages'} inside this one
							<span class="block text-xs text-muted-foreground"
								>People can read them. Comments and edits stay on this document.</span
							>
						</span>
					</label>
				{/if}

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

				{#if canManage && sharedAtAll}
					<div class="flex flex-wrap items-center justify-end gap-2">
						{#if confirmingStop}
							<span class="text-sm text-foreground"
								>Turn the link off and take everyone off?</span
							>
							<Button
								variant="ghost"
								size="sm"
								onclick={() => (confirmingStop = false)}>Keep sharing</Button
							>
							<Button
								variant="danger"
								size="sm"
								loading={busy === 'stop'}
								disabled={busy !== null}
								onclick={stopSharing}>Stop sharing</Button
							>
						{:else}
							<Button
								variant="ghost"
								size="sm"
								class="text-destructive hover:text-destructive"
								disabled={busy !== null}
								onclick={() => (confirmingStop = true)}>Stop sharing</Button
							>
						{/if}
					</div>
				{/if}
			{/if}
		</div>

		<div
			id="share-panel-web"
			role="tabpanel"
			aria-labelledby="share-tab-web"
			hidden={tab !== 'web'}
			class="space-y-4 p-4 sm:p-6"
		>
			<p class="text-sm leading-relaxed text-foreground">
				A public page is different from a link. It gets its own clean address, shows on your
				profile, and Google can find it.
			</p>
			<ul
				class="space-y-2 rounded-lg border border-border bg-muted/40 p-3 text-sm text-muted-foreground"
			>
				<li>
					<strong class="font-medium text-foreground">Checked first:</strong> the page is reviewed
					before it goes live.
				</li>
				<li>
					<strong class="font-medium text-foreground">Updates:</strong> your saves go live
					after the same check.
				</li>
			</ul>
			{#if publicPage?.live && publicPage.url}
				<p class="flex items-center gap-2 text-sm text-foreground">
					<span class="h-1.5 w-1.5 shrink-0 rounded-full bg-success" aria-hidden="true"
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
	.level-select {
		min-height: 44px;
		padding: 0 8px;
		border: 1px solid hsl(var(--border-strong));
		border-radius: 8px;
		background: hsl(var(--background));
		color: hsl(var(--foreground));
		font-size: 14px;
	}
	.level-select:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 1px;
	}
	.level-select:disabled {
		opacity: 0.6;
	}
	@media (pointer: fine) {
		.tab,
		.seg {
			min-height: 36px;
		}
		.level-select {
			min-height: 36px;
		}
	}
</style>
