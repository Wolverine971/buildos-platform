<!-- apps/web/src/lib/components/artifacts/ArtifactView.svelte -->
<!--
	One saved artifact with its versions. Used by the full-size page (/artifacts/[id]) and by
	ArtifactViewerModal, the window that opens over the chat or the project so nobody loses
	their place.

	The page itself is shown inside its lock (ArtifactFrame). Around it: which version is on
	screen, every earlier version, "Make this the current version" (copies an old version
	forward, nothing is overwritten) and "Remove from project". The parent loads the data; this
	asks it for another version (onShowVersion) or a fresh copy after a change (onReload).
	INKPRINT: the artifact in a frame card, versions as a quiet list (a chip row on phones).
-->
<script lang="ts">
	import {
		ArrowLeft,
		Check,
		ExternalLink,
		History,
		LayoutDashboard,
		LoaderCircle,
		RotateCcw,
		Trash2
	} from '$lib/icons/lucide';
	import ArtifactFrame from './ArtifactFrame.svelte';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import { notifyArtifactChanged } from '$lib/stores/artifactEvents';
	import { artifactPageHref, artifactWhen, type ArtifactView } from './artifact-view';

	let {
		artifact,
		variant = 'page',
		switching = false,
		onShowVersion,
		onReload
	}: {
		artifact: ArtifactView;
		/** 'page': the full-size page. 'window': inside ArtifactViewerModal, which shows the title. */
		variant?: 'page' | 'window';
		/** Another version is on its way. */
		switching?: boolean;
		/** Show this version, loaded fresh; null is the current one. */
		onShowVersion: (version: number | null) => Promise<void> | void;
		/** Load the artifact again after a change made here. */
		onReload: () => Promise<void>;
	} = $props();

	const shown = $derived(artifact.shown);
	const isCurrent = $derived(shown.number === artifact.head_version);
	const inWindow = $derived(variant === 'window');

	let busy = $state<'restore' | 'remove' | 'put_back' | null>(null);
	let error = $state<string | null>(null);
	let confirmingRemove = $state(false);
	let removed = $state(false);
	let announcement = $state('');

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
		notifyArtifactChanged(artifact.project.id);
		await onShowVersion(null);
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
		notifyArtifactChanged(artifact.project.id);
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
		await onReload();
		removed = false;
		busy = null;
		announcement = `Back in ${artifact.project.name}.`;
		notifyArtifactChanged(artifact.project.id);
	}

	function versionLine(version: ArtifactView['versions'][number]): string {
		if (version.change_source === 'restore')
			return `Version ${version.restore_of_version} brought back.`;
		if (version.number === 1)
			return version.request ? `First version: ${version.request}` : 'First version.';
		return version.request ?? 'Changed in chat.';
	}

	const buttonBase =
		'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md px-3 text-xs font-semibold transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transition-none sm:min-h-9';
	const primaryButton = `${buttonBase} bg-accent text-accent-foreground shadow-ink pressable hover:opacity-90`;
	const outlineButton = `${buttonBase} border border-border-strong bg-card text-foreground shadow-ink pressable hover:border-accent hover:bg-accent/5`;
	const quietButton = `${buttonBase} text-muted-foreground hover:bg-muted/50 hover:text-foreground`;
</script>

{#snippet spin()}
	<LoaderCircle class="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
{/snippet}

{#snippet actions()}
	<div class="flex shrink-0 flex-wrap items-center gap-2">
		{#if artifact.can_edit && !removed}
			{#if confirmingRemove}
				<span class="text-xs text-foreground">Remove it from the project?</span>
				<button
					type="button"
					class={primaryButton}
					disabled={busy !== null}
					onclick={remove}
				>
					{#if busy === 'remove'}
						{@render spin()}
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
		{/if}
		{#if inWindow && !removed}
			<a
				href={artifactPageHref(artifact.id, isCurrent ? null : shown.number)}
				target="_blank"
				rel="noopener"
				class={outlineButton}
				data-testid="artifact-open-page"
			>
				<ExternalLink class="h-3.5 w-3.5" aria-hidden="true" />
				Open as a page
			</a>
		{/if}
	</div>
{/snippet}

{#snippet versionButton(version: ArtifactView['versions'][number], chip: boolean)}
	{@const active = version.number === shown.number}
	<button
		type="button"
		onclick={() => {
			if (!active)
				void onShowVersion(
					version.number === artifact.head_version ? null : version.number
				);
		}}
		aria-current={active ? 'true' : undefined}
		disabled={busy !== null}
		class="block w-full rounded-md border px-2.5 py-2 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed motion-reduce:transition-none {active
			? 'border-accent bg-accent/5'
			: 'border-border bg-card hover:border-border-strong'} {chip
			? 'min-h-11 w-auto whitespace-nowrap'
			: ''}"
	>
		<span class="flex items-center justify-between gap-2">
			<span class="font-semibold text-foreground">Version {version.number}</span>
			{#if version.number === artifact.head_version}
				<span class="inline-flex items-center gap-1 text-2xs font-semibold text-success">
					<Check class="h-3 w-3" aria-hidden="true" />
					Current
				</span>
			{/if}
		</span>
		{#if !chip}
			<span class="mt-0.5 block text-2xs text-muted-foreground">
				{artifactWhen(version.created_at)}
			</span>
			<span class="mt-1 line-clamp-3 block text-muted-foreground [overflow-wrap:anywhere]">
				{versionLine(version)}
			</span>
		{/if}
	</button>
{/snippet}

<div
	class={inWindow
		? 'flex h-full min-h-0 flex-col'
		: 'mx-auto w-full max-w-6xl px-3 pb-16 pt-4 sm:px-5'}
	data-testid={inWindow ? 'artifact-window' : 'artifact-page'}
>
	{#if !inWindow}
		<a
			href="/projects/{artifact.project.id}"
			class="inline-flex min-h-11 items-center gap-1.5 rounded-sm text-xs font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0"
		>
			<ArrowLeft class="h-3.5 w-3.5" aria-hidden="true" />
			{artifact.project.name}
		</a>
	{/if}

	<header
		class="flex flex-wrap justify-between gap-x-4 gap-y-2 {inWindow
			? 'items-center px-4 pt-1 sm:px-5'
			: 'mt-2 items-start'}"
	>
		<!-- Wide enough to read before the buttons wrap below it (phones). -->
		<div class="flex min-w-0 flex-[1_1_18rem] items-start gap-2.5">
			{#if !inWindow}
				<LayoutDashboard class="mt-1 h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
			{/if}
			<div class="min-w-0">
				{#if !inWindow}
					<p class="micro-label text-muted-foreground">Artifact</p>
					<h1
						class="text-xl font-semibold leading-tight text-foreground [overflow-wrap:anywhere]"
					>
						{shown.title}
					</h1>
				{/if}
				<p
					class="text-xs text-muted-foreground {inWindow ? '' : 'mt-1'}"
					data-testid="artifact-version-line"
				>
					{#if inWindow}In {artifact.project.name}.{/if}
					Version {shown.number} of {artifact.head_version}, saved {artifactWhen(
						shown.created_at
					)}.
					{shown.data_source === 'project'
						? 'Its numbers are from when this version was made.'
						: ''}
				</p>
			</div>
		</div>
		{@render actions()}
	</header>

	{#if error}
		<p
			class="mt-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-foreground {inWindow
				? 'mx-4 sm:mx-5'
				: ''}"
			role="alert"
		>
			{error}
		</p>
	{/if}

	{#if removed}
		<div
			class="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-4 py-4 shadow-ink {inWindow
				? 'mx-4 sm:mx-5'
				: ''}"
			data-testid="artifact-removed"
		>
			<p class="min-w-0 flex-1 text-sm text-foreground">
				Removed from {artifact.project.name}. Its versions are kept, so you can put it back.
			</p>
			<button type="button" class={outlineButton} disabled={busy !== null} onclick={putBack}>
				{#if busy === 'put_back'}
					{@render spin()}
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
				class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-card px-3 py-2.5 shadow-ink {inWindow
					? 'mx-4 sm:mx-5'
					: ''}"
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
						disabled={busy !== null || switching}
						onclick={makeCurrent}
						data-testid="artifact-make-current"
					>
						{#if busy === 'restore'}
							{@render spin()}
							Bringing it back…
						{:else}
							<RotateCcw class="h-3.5 w-3.5" aria-hidden="true" />
							Make this the current version
						{/if}
					</button>
				{/if}
				<button
					type="button"
					class={outlineButton}
					disabled={busy !== null}
					onclick={() => onShowVersion(null)}
				>
					Back to current
				</button>
			</div>
		{/if}

		{#if artifact.versions.length > 1}
			<!-- Phones and narrow windows: the versions as one row of chips above the page. -->
			<div
				class="mt-3 flex gap-1.5 overflow-x-auto pb-1 lg:hidden {inWindow
					? 'px-4 sm:px-5'
					: ''}"
				role="group"
				aria-label="Versions"
			>
				{#each artifact.versions as version (version.number)}
					{@render versionButton(version, true)}
				{/each}
			</div>
		{/if}

		<div
			class="mt-3 grid min-h-0 gap-4 lg:grid-cols-[minmax(0,1fr)_16rem] {inWindow
				? 'flex-1 px-4 pb-4 sm:px-5'
				: ''}"
		>
			<div
				class="relative min-w-0 overflow-hidden rounded-lg border border-border bg-background shadow-ink {inWindow
					? 'h-full min-h-[420px]'
					: ''}"
			>
				<ErrorBoundary
					area={inWindow ? 'artifact-window' : 'artifact-page'}
					variant="page"
					context={{ artifactId: artifact.id }}
				>
					{#key `${artifact.id}:${shown.number}`}
						<ArtifactFrame
							title={shown.title}
							body={shown.body}
							dataJson={shown.data_json}
							maxHeight={6000}
							fill={inWindow}
						/>
					{/key}
				</ErrorBoundary>
				{#if switching}
					<div
						class="absolute inset-0 flex items-center justify-center gap-2 bg-background/70 text-xs text-muted-foreground"
						role="status"
					>
						{@render spin()}
						Opening that version…
					</div>
				{/if}
			</div>

			<aside
				aria-labelledby="artifact-versions-title-{artifact.id}"
				class="hidden min-h-0 min-w-0 overflow-y-auto lg:block"
			>
				<h2
					id="artifact-versions-title-{artifact.id}"
					class="micro-label flex items-center gap-1.5 text-muted-foreground"
				>
					<History class="h-3.5 w-3.5" aria-hidden="true" />
					Versions
				</h2>
				<ol class="mt-2 space-y-1.5" data-testid="artifact-versions">
					{#each artifact.versions as version (version.number)}
						<li>{@render versionButton(version, false)}</li>
					{/each}
				</ol>
				<p class="mt-3 text-2xs leading-snug text-muted-foreground">
					To change it, ask in the project’s chat. Each change you save becomes a new
					version here.
				</p>
			</aside>
		</div>
	{/if}
	<p class="sr-only" role="status" aria-live="polite">{announcement}</p>
</div>
