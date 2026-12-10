<!-- apps/web/src/routes/projects/[id]/+error.svelte -->
<!--
	The project route's error screen. For a 403 on a nested project whose parent the
	viewer is in, it says so and offers "Ask <owner> to join" (tasker 177); "Switch
	account" stays as a small link, since they're not signed in wrong.
-->
<script lang="ts">
	import { APP_HOME_PATH } from '$lib/config/app-home';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import Button from '$lib/components/ui/Button.svelte';
	import Card from '$lib/components/ui/Card.svelte';
	import CardBody from '$lib/components/ui/CardBody.svelte';
	import Textarea from '$lib/components/ui/Textarea.svelte';
	import {
		AlertCircle,
		ArrowLeft,
		FileX,
		LockKeyhole,
		LogOut,
		RefreshCw
	} from '$lib/icons/lucide';
	import {
		askToJoin,
		cancelJoinRequest,
		fetchNestedJoinState,
		ownerLabel,
		type JoinOutcome,
		type NestedJoinState
	} from '$lib/components/project/nested-join';

	const status = $derived(page.status);
	const message = $derived(page.error?.message || 'An unexpected error occurred');
	const projectId = $derived(page.params.id);
	const userEmail = $derived(
		typeof page.data?.user?.email === 'string' ? page.data.user.email : ''
	);

	const errorTitle = $derived.by(() => {
		switch (status) {
			case 404:
				return 'Project Not Found';
			case 403:
				return 'You do not have access to this project';
			case 500:
				return 'Failed to Load Project';
			default:
				return 'Project Error';
		}
	});

	const errorDescription = $derived.by(() => {
		switch (status) {
			case 404:
				return `The project with ID "${projectId}" could not be found. It may have been deleted or you may not have permission to view it.`;
			case 403:
				return userEmail
					? 'This email does not have access to this project.'
					: 'Your current account does not have access to this project.';
			case 500:
				return 'There was a problem loading this project. Please try again in a few moments.';
			default:
				return 'An unexpected error occurred while loading this project.';
		}
	});

	// A nested project whose parent they're in: explain, and let them ask.
	let joinState = $state<NestedJoinState | null>(null);
	let joinNote = $state('');
	let joinBusy = $state(false);
	let joinOutcome = $state<JoinOutcome | null>(null);
	let joinFailure = $state<string | null>(null);
	const locked = $derived(joinState?.status === 'locked' ? joinState : null);

	$effect(() => {
		const id = projectId;
		if (status !== 403 || !id) return;
		let live = true;
		void fetchNestedJoinState(id).then((state) => {
			if (live) joinState = state;
		});
		return () => {
			live = false;
		};
	});

	async function sendJoinRequest(event: Event) {
		event.preventDefault();
		const current = locked;
		if (!current || joinBusy) return;
		joinBusy = true;
		joinFailure = null;
		try {
			const outcome = await askToJoin(current.project_id, joinNote);
			joinOutcome = outcome;
			joinState = { ...current, request: outcome.request };
			joinNote = '';
		} catch (error) {
			joinFailure =
				error instanceof Error && error.message
					? error.message
					: 'Your request didn’t go through. Try again.';
		} finally {
			joinBusy = false;
		}
	}

	async function cancelJoin() {
		const current = locked;
		if (!current || joinBusy) return;
		joinBusy = true;
		joinFailure = null;
		try {
			await cancelJoinRequest(current.project_id);
			joinState = { ...current, request: null };
			joinOutcome = null;
		} catch (error) {
			joinFailure =
				error instanceof Error && error.message
					? error.message
					: 'Could not cancel your request. Try again.';
		} finally {
			joinBusy = false;
		}
	}

	function handleRetry() {
		window.location.reload();
	}

	function handleGoBack() {
		goto(APP_HOME_PATH);
	}

	function handleSwitchAccount() {
		const destination = `${page.url.pathname}${page.url.search}`;
		const loginUrl = `/auth/login?redirect=${encodeURIComponent(destination)}`;
		window.location.href = `/auth/logout?redirect=${encodeURIComponent(loginUrl)}`;
	}
</script>

<svelte:head>
	<title>{errorTitle} | Ontology | BuildOS</title>
</svelte:head>

<div class="min-h-screen bg-background flex items-center justify-center px-4">
	<div class="max-w-lg w-full">
		{#if locked}
			{@const owner = ownerLabel(locked.owner_name)}
			<Card variant="elevated" class="tx tx-static tx-weak">
				<CardBody padding="lg">
					<div
						class="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-full border border-dashed border-border text-muted-foreground"
						aria-hidden="true"
					>
						<LockKeyhole class="h-6 w-6" />
					</div>
					<h1
						class="text-center text-xl font-semibold text-foreground [overflow-wrap:anywhere]"
					>
						You’re not in {locked.project_name} yet
					</h1>
					<p class="mt-2 text-center text-sm text-muted-foreground">
						It’s a nested project in {locked.parent_name}. You’re in {locked.parent_name},
						but each nested project is shared on its own.
					</p>

					{#if locked.request === 'pending'}
						<p
							class="mt-5 rounded-lg border border-border bg-muted px-4 py-3 text-center text-sm text-foreground"
							role="status"
						>
							{joinOutcome?.message ??
								`You asked ${owner}. It’s waiting for their answer.`}
						</p>
						<div class="mt-3 text-center">
							<button
								type="button"
								class="inline-flex min-h-11 items-center px-2 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:opacity-50"
								disabled={joinBusy}
								onclick={cancelJoin}
							>
								{joinBusy ? 'Canceling…' : 'Cancel my request'}
							</button>
						</div>
					{:else if locked.request === 'declined'}
						<p
							class="mt-5 rounded-lg border border-border bg-muted px-4 py-3 text-center text-sm text-foreground"
							role="status"
						>
							{owner.charAt(0).toUpperCase()}{owner.slice(1)} said no for now. You can
							ask again in a week.
						</p>
					{:else}
						<form class="mt-5 grid gap-2" onsubmit={sendJoinRequest}>
							<label for="join-note" class="text-xs text-muted-foreground">
								Add a note for {owner} (optional)
							</label>
							<Textarea
								id="join-note"
								bind:value={joinNote}
								rows={2}
								maxlength={500}
								size="sm"
								disabled={joinBusy}
								placeholder="What you'd help with"
							/>
							<Button
								type="submit"
								variant="primary"
								size="md"
								loading={joinBusy}
								disabled={joinBusy}
								fullWidth
							>
								Ask {owner} to join
							</Button>
						</form>
						{#if joinOutcome && joinOutcome.tone !== 'success'}
							<p class="mt-2 text-center text-sm text-muted-foreground" role="status">
								{joinOutcome.message}
							</p>
						{/if}
					{/if}
					{#if joinFailure}
						<p class="mt-2 text-center text-sm text-destructive" role="alert">
							{joinFailure}
						</p>
					{/if}

					<div class="mt-4 flex justify-center">
						<a
							href={`/projects/${locked.parent_id}`}
							class="inline-flex min-h-11 max-w-full items-center gap-2 rounded-md border border-border bg-card px-4 text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
						>
							<ArrowLeft class="h-4 w-4 shrink-0" />
							<span class="truncate">Back to {locked.parent_name}</span>
						</a>
					</div>
					<p class="mt-6 text-center text-xs text-muted-foreground">
						{#if userEmail}<span>Signed in as {userEmail}.</span>{' '}{/if}<button
							type="button"
							class="underline underline-offset-2 hover:text-foreground"
							onclick={handleSwitchAccount}>Switch account</button
						>
					</p>
				</CardBody>
			</Card>
		{:else}
			<Card variant="elevated" class="tx tx-static tx-weak">
				<CardBody padding="lg" class="text-center">
					<!-- Error Icon -->
					<div
						class="w-20 h-20 mx-auto mb-6 rounded-full {status === 404
							? 'bg-warning/15'
							: 'bg-destructive/15'} flex items-center justify-center"
					>
						{#if status === 404}
							<FileX class="w-10 h-10 text-warning" />
						{:else}
							<AlertCircle class="w-10 h-10 text-destructive" />
						{/if}
					</div>

					<!-- Error Status -->
					<div class="text-6xl font-bold text-foreground mb-2">
						{status}
					</div>

					<!-- Error Title -->
					<h1 class="text-2xl font-semibold text-foreground mb-3">
						{errorTitle}
					</h1>

					<!-- Error Description -->
					<p class="text-muted-foreground mb-6">
						{errorDescription}
					</p>

					{#if status === 403 && userEmail}
						<div
							class="mb-6 min-w-0 rounded-lg border border-border bg-muted px-4 py-3 text-left"
						>
							<p class="micro-label mb-1 text-muted-foreground">Signed in as</p>
							<p
								class="truncate text-sm font-medium text-foreground"
								title={userEmail}
							>
								{userEmail}
							</p>
						</div>
					{/if}

					<!-- Project ID Display -->
					{#if projectId && status === 404}
						<div
							class="bg-muted rounded-lg px-4 py-3 mb-6 text-sm font-mono text-muted-foreground border border-border"
						>
							Project ID: {projectId}
						</div>
					{/if}

					<!-- Error Details (if available and different from description) -->
					{#if status !== 403 && message && message !== errorDescription && !message.includes('not found')}
						<div
							class="bg-muted rounded-lg px-4 py-3 mb-6 text-sm text-muted-foreground text-left border border-border"
						>
							<strong class="text-foreground">Details:</strong>
							{message}
						</div>
					{/if}

					<!-- Action Buttons -->
					<div class="flex flex-col sm:flex-row gap-3 justify-center">
						{#if status === 404}
							<Button variant="primary" size="md" onclick={handleGoBack}>
								<ArrowLeft class="w-4 h-4" />
								View All Projects
							</Button>
							<Button
								variant="outline"
								size="md"
								onclick={() => goto('/projects/create')}
							>
								Create New Project
							</Button>
						{:else if status === 403}
							<Button variant="primary" size="md" onclick={handleSwitchAccount}>
								<LogOut class="h-4 w-4 shrink-0" />
								Switch account
							</Button>
							<Button variant="outline" size="md" onclick={handleGoBack}>
								<ArrowLeft class="h-4 w-4 shrink-0" />
								Back to home
							</Button>
						{:else}
							<Button variant="primary" size="md" onclick={handleRetry}>
								<RefreshCw class="w-4 h-4" />
								Try Again
							</Button>
							<Button variant="outline" size="md" onclick={handleGoBack}>
								<ArrowLeft class="w-4 h-4" />
								Back to home
							</Button>
						{/if}
					</div>

					<!-- Help Text -->
					<div class="text-sm text-muted-foreground mt-6 space-y-2">
						<p>
							{#if status === 404}
								If you believe this project should exist, try:
							{:else if status === 403}
								Ask the project owner to invite this email, or switch to the invited
								account.
							{:else}
								If this problem persists:
							{/if}
						</p>
						{#if status !== 403}
							<ul class="list-disc list-inside text-left max-w-sm mx-auto">
								{#if status === 404}
									<li>Checking the project ID is correct</li>
									<li>Verifying you have the right permissions</li>
									<li>Contacting the project owner</li>
								{:else}
									<li>Refreshing the page</li>
									<li>Clearing your browser cache</li>
									<li>Checking your internet connection</li>
								{/if}
							</ul>
						{/if}
					</div>
				</CardBody>
			</Card>
		{/if}
	</div>
</div>
