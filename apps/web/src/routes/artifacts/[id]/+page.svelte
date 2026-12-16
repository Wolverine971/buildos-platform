<!-- apps/web/src/routes/artifacts/[id]/+page.svelte -->
<!--
	One saved artifact at full size, with its version history.

	The page itself is shown inside its lock (ArtifactFrame). Around it: which project it is
	in, which version is on screen, every earlier version, "Make this the current version"
	(copies an old version forward, nothing is overwritten) and "Remove from project".
	INKPRINT: page header on the bench, the artifact in a frame card, versions as a quiet list.
-->
<script lang="ts">
	import { goto, invalidateAll } from '$app/navigation';
	import {
		ArrowLeft,
		Check,
		History,
		LayoutDashboard,
		LoaderCircle,
		RotateCcw,
		Trash2
	} from '$lib/icons/lucide';
	import ArtifactFrame from '$lib/components/artifacts/ArtifactFrame.svelte';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const artifact = $derived(data.artifact);
	const shown = $derived(artifact.shown);
	const isCurrent = $derived(shown.number === artifact.head_version);

	let busy = $state<'restore' | 'remove' | 'put_back' | null>(null);
	let error = $state<string | null>(null);
	let confirmingRemove = $state(false);
	let removed = $state(false);
	let announcement = $state('');

	const WHEN = new Intl.DateTimeFormat(undefined, {
		month: 'short',
		day: 'numeric',
		year: 'numeric',
		hour: 'numeric',
		minute: '2-digit'
	});
	function when(iso: string): string {
		const time = Date.parse(iso);
		return Number.isFinite(time) ? WHEN.format(new Date(time)) : '';
	}

	async function send(path: string, method: string, body?: unknown): Promise<string | null> {
		try {
			const response = await fetch(path, {
				method,
				headers: body === undefined ? undefined : { 'content-type': 'application/json' },
				body: body === undefined ? undefined : JSON.stringify(body)
			});
			const payload = (await response.json().catch(() => null)) as {
				success?: boolean;
				error?: string;
			} | null;
			if (response.ok && payload?.success) return null;
			return payload?.error ?? 'That didn’t work. Nothing changed.';
		} catch {
			return 'Couldn’t reach BuildOS. Check your connection and try again.';
		}
	}

	async function makeCurrent() {
		if (busy) return;
		busy = 'restore';
		error = null;
		const failed = await send(`/api/artifacts/${artifact.id}/restore`, 'POST', {
			version: shown.number
		});
		if (failed) {
			busy = null;
			error = failed;
			return;
		}
		announcement = `Version ${shown.number} is the current version again.`;
		await goto(`/artifacts/${artifact.id}`, { invalidateAll: true, noScroll: true });
		busy = null;
	}

	async function remove() {
		if (busy) return;
		busy = 'remove';
		error = null;
		const failed = await send(`/api/artifacts/${artifact.id}`, 'DELETE');
		busy = null;
		if (failed) {
			error = failed;
			return;
		}
		confirmingRemove = false;
		removed = true;
		announcement = `Removed from ${artifact.project.name}.`;
	}

	async function putBack() {
		if (busy) return;
		busy = 'put_back';
		error = null;
		const failed = await send(`/api/artifacts/${artifact.id}`, 'PATCH', { deleted: false });
		if (failed) {
			busy = null;
			error = failed;
			return;
		}
		await invalidateAll();
		removed = false;
		busy = null;
		announcement = `Back in ${artifact.project.name}.`;
	}

	const buttonBase =
		'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md px-3 text-xs font-semibold transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transition-none sm:min-h-9';
	const primaryButton = `${buttonBase} bg-accent text-accent-foreground shadow-ink pressable hover:opacity-90`;
	const outlineButton = `${buttonBase} border border-border-strong bg-card text-foreground shadow-ink pressable hover:border-accent hover:bg-accent/5`;
	const quietButton = `${buttonBase} text-muted-foreground hover:bg-muted/50 hover:text-foreground`;
</script>

<svelte:head>
	<title>{artifact.title} · BuildOS</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<div class="mx-auto w-full max-w-6xl px-3 pb-16 pt-4 sm:px-5" data-testid="artifact-page">
	<a
		href="/projects/{artifact.project.id}"
		class="inline-flex min-h-11 items-center gap-1.5 rounded-sm text-xs font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0"
	>
		<ArrowLeft class="h-3.5 w-3.5" aria-hidden="true" />
		{artifact.project.name}
	</a>

	<header class="mt-2 flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
		<div class="flex min-w-0 items-start gap-2.5">
			<LayoutDashboard class="mt-1 h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
			<div class="min-w-0">
				<p class="micro-label text-muted-foreground">Artifact</p>
				<h1
					class="text-xl font-semibold leading-tight text-foreground [overflow-wrap:anywhere]"
				>
					{shown.title}
				</h1>
				<p class="mt-1 text-xs text-muted-foreground" data-testid="artifact-version-line">
					Version {shown.number} of {artifact.head_version}, saved {when(
						shown.created_at
					)}.
					{shown.data_source === 'project'
						? 'Its numbers are from the project as it was when this version was made.'
						: ''}
				</p>
			</div>
		</div>
		{#if artifact.can_edit && !removed}
			<div class="flex shrink-0 flex-wrap items-center gap-2">
				{#if confirmingRemove}
					<span class="text-xs text-foreground">Remove it from the project?</span>
					<button
						type="button"
						class={primaryButton}
						disabled={busy !== null}
						onclick={remove}
					>
						{#if busy === 'remove'}
							<LoaderCircle
								class="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
								aria-hidden="true"
							/>
							Removing…
						{:else}
							Remove
						{/if}
					</button>
					<button
						type="button"
						class={quietButton}
						disabled={busy !== null}
						onclick={() => (confirmingRemove = false)}
					>
						Keep it
					</button>
				{:else}
					<button
						type="button"
						class={quietButton}
						disabled={busy !== null}
						onclick={() => (confirmingRemove = true)}
						data-testid="artifact-remove"
					>
						<Trash2 class="h-3.5 w-3.5" aria-hidden="true" />
						Remove from project
					</button>
				{/if}
			</div>
		{/if}
	</header>

	{#if error}
		<p
			class="mt-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-foreground"
			role="alert"
		>
			{error}
		</p>
	{/if}

	{#if removed}
		<div
			class="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-4 py-4 shadow-ink"
			data-testid="artifact-removed"
		>
			<p class="min-w-0 flex-1 text-sm text-foreground">
				Removed from {artifact.project.name}. Its versions are kept, so you can put it back.
			</p>
			<button type="button" class={outlineButton} disabled={busy !== null} onclick={putBack}>
				{#if busy === 'put_back'}
					<LoaderCircle
						class="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
						aria-hidden="true"
					/>
					Putting it back…
				{:else}
					<RotateCcw class="h-3.5 w-3.5" aria-hidden="true" />
					Put it back
				{/if}
			</button>
		</div>
	{:else}
		{#if !isCurrent}
			<div
				class="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-card px-3 py-2.5 shadow-ink"
				data-testid="artifact-old-version"
			>
				<p class="flex min-w-0 flex-1 items-start gap-1.5 text-xs text-foreground">
					<History class="mt-px h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
					<span>
						You’re looking at version {shown.number}. The current one is version
						{artifact.head_version}.
					</span>
				</p>
				{#if artifact.can_edit}
					<button
						type="button"
						class={primaryButton}
						disabled={busy !== null}
						onclick={makeCurrent}
						data-testid="artifact-make-current"
					>
						{#if busy === 'restore'}
							<LoaderCircle
								class="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
								aria-hidden="true"
							/>
							Bringing it back…
						{:else}
							<RotateCcw class="h-3.5 w-3.5" aria-hidden="true" />
							Make this the current version
						{/if}
					</button>
				{/if}
				<a href="/artifacts/{artifact.id}" class={outlineButton} data-sveltekit-noscroll>
					Back to current
				</a>
			</div>
		{/if}

		<div class="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_17rem]">
			<div
				class="min-w-0 overflow-hidden rounded-lg border border-border bg-background shadow-ink"
			>
				<ErrorBoundary
					area="artifact-page"
					variant="page"
					context={{ artifactId: artifact.id }}
				>
					{#key `${artifact.id}:${shown.number}`}
						<ArtifactFrame
							title={shown.title}
							body={shown.body}
							dataJson={shown.data_json}
							maxHeight={6000}
						/>
					{/key}
				</ErrorBoundary>
			</div>

			<aside aria-labelledby="artifact-versions-title" class="min-w-0">
				<h2
					id="artifact-versions-title"
					class="micro-label flex items-center gap-1.5 text-muted-foreground"
				>
					<History class="h-3.5 w-3.5" aria-hidden="true" />
					Versions
				</h2>
				<ol class="mt-2 space-y-1.5" data-testid="artifact-versions">
					{#each artifact.versions as version (version.number)}
						{@const active = version.number === shown.number}
						<li>
							<a
								href={version.number === artifact.head_version
									? `/artifacts/${artifact.id}`
									: `/artifacts/${artifact.id}?v=${version.number}`}
								data-sveltekit-noscroll
								aria-current={active ? 'true' : undefined}
								class="block rounded-md border px-2.5 py-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none {active
									? 'border-accent bg-accent/5'
									: 'border-border bg-card hover:border-border-strong'}"
							>
								<span class="flex items-center justify-between gap-2">
									<span class="font-semibold text-foreground">
										Version {version.number}
									</span>
									{#if version.number === artifact.head_version}
										<span
											class="inline-flex items-center gap-1 text-2xs font-semibold text-success"
										>
											<Check class="h-3 w-3" aria-hidden="true" />
											Current
										</span>
									{/if}
								</span>
								<span class="mt-0.5 block text-2xs text-muted-foreground">
									{when(version.created_at)}
								</span>
								<span
									class="mt-1 line-clamp-3 block text-muted-foreground [overflow-wrap:anywhere]"
								>
									{#if version.change_source === 'restore'}
										Version {version.restore_of_version} brought back.
									{:else if version.number === 1}
										First version{version.request
											? `: ${version.request}`
											: '.'}
									{:else}
										{version.request ?? 'Changed in chat.'}
									{/if}
								</span>
							</a>
						</li>
					{/each}
				</ol>
				<p class="mt-3 text-2xs leading-snug text-muted-foreground">
					To change this page, ask in the project’s chat. Each change you save becomes a
					new version here.
				</p>
			</aside>
		</div>
	{/if}
	<p class="sr-only" role="status" aria-live="polite">{announcement}</p>
</div>
