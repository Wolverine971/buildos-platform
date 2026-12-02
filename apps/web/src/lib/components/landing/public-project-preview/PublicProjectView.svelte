<!-- apps/web/src/lib/components/landing/public-project-preview/PublicProjectView.svelte -->
<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { ArrowLeft, LoaderCircle, Monitor, Search, Smartphone } from '$lib/icons/lucide';
	import DesktopTile from '$lib/components/projects/desktop/DesktopTile.svelte';
	import ErrorBoundary from '$lib/components/ui/ErrorBoundary.svelte';
	import BuildOSLogo from '$lib/components/layout/BuildOSLogo.svelte';
	import PublicProjectWorkspace from './PublicProjectWorkspace.svelte';
	import {
		EXAMPLE_TILE_EMOJI,
		HAIL_MARY_PROJECT_ID,
		type PublicProjectFullData,
		type PublicProjectSummary,
		type ViewportMode
	} from './lib/public-project-types';

	let { initialProjectId, embedded = false }: { initialProjectId?: string; embedded?: boolean } =
		$props();

	const id = $props.id();
	let projects = $state.raw<PublicProjectSummary[]>([]);
	const hailMary = $derived(projects.find((project) => project.id === HAIL_MARY_PROJECT_ID));
	let selected = $state.raw<PublicProjectSummary | null>(null);
	let fullData = $state.raw<PublicProjectFullData | null>(null);
	let loadingList = $state(true);
	let listError = $state(false);
	let projectError = $state(false);
	let listRequest: AbortController;
	let detailRequest: AbortController | undefined;
	let search = $state('');
	const query = $derived(search.trim().toLowerCase());
	const matches = $derived(
		projects.filter((project) => project.name.toLowerCase().includes(query))
	);

	let replayOpen = $state(false);
	const replayProject = $derived(selected ?? hailMary);
	let viewport = $state<ViewportMode>('desktop');
	const narrowScreen = new MediaQuery('(max-width: 639px)');
	const effectiveViewport = $derived(narrowScreen.current ? 'mobile' : viewport);
	const viewportOptions = [
		{ value: 'desktop', label: 'Desktop', icon: Monitor },
		{ value: 'mobile', label: 'Mobile', icon: Smartphone }
	] as const;

	onMount(() => {
		void loadProjectList();
		return () => {
			listRequest.abort();
			detailRequest?.abort();
		};
	});

	async function loadProjectList() {
		listRequest = new AbortController();
		loadingList = true;
		listError = false;
		try {
			const response = await fetch('/api/public/projects', { signal: listRequest.signal });
			const payload = await response.json();
			if (!response.ok || !payload.success)
				throw new Error('Failed to load example workspace');
			projects = payload.data.projects.map((project: PublicProjectSummary) => {
				const fallback = EXAMPLE_TILE_EMOJI[project.id];
				if (!fallback || project.emoji?.length === 2) return project;
				return {
					...project,
					emoji: [...new Set([...(project.emoji ?? []), ...fallback])].slice(0, 2)
				};
			});
			const initial = projects.find((project) => project.id === initialProjectId);
			if (initial) void openProject(initial, false);
		} catch (error) {
			if (listRequest.signal.aborted) return;
			console.error('[PublicProjectView] Failed to load workspace:', error);
			listError = true;
		} finally {
			loadingList = false;
		}
	}

	async function openProject(project: PublicProjectSummary, playOnOpen = true) {
		detailRequest?.abort();
		const request = new AbortController();
		detailRequest = request;
		replayOpen = false;
		selected = project;
		fullData = null;
		projectError = false;
		if (playOnOpen) {
			await tick();
			document.getElementById(id + '-back')?.focus();
		}
		try {
			const response = await fetch(
				'/api/public/projects/' + encodeURIComponent(project.id) + '/graph?viewMode=full',
				{ signal: request.signal }
			);
			const payload = await response.json();
			if (!response.ok || !payload.success) throw new Error('Failed to load example project');
			if (request.signal.aborted) return;
			fullData = {
				project: { ...payload.data.project, emoji: project.emoji },
				source: payload.data.source
			};
			if (playOnOpen) {
				await tick();
				if (request.signal.aborted) return;
				document.getElementById(id + '-chat')?.focus({ preventScroll: true });
				replayOpen = true;
			}
		} catch (error) {
			if (request.signal.aborted) return;
			console.error('[PublicProjectView] Failed to load project:', error);
			projectError = true;
		}
	}

	async function backToWorkspace() {
		const previous = selected;
		detailRequest?.abort();
		replayOpen = false;
		selected = null;
		fullData = null;
		projectError = false;
		await tick();
		if (previous) document.getElementById(id + '-tile-' + previous.id)?.focus();
	}
</script>

{#snippet loading(label: string)}
	<div
		class="flex min-h-36 items-center justify-center gap-2 text-sm text-muted-foreground"
		role="status"
	>
		<LoaderCircle class="h-4 w-4 animate-spin motion-reduce:animate-none" />{label}
	</div>
{/snippet}

{#snippet failed(message: string, retry: () => void)}
	<div class="space-y-2 px-4 py-8 text-center">
		<p role="status" class="text-sm text-muted-foreground">{message}</p>
		<button
			type="button"
			class="min-h-11 rounded-lg px-3 text-sm font-medium text-foreground hover:bg-muted/50"
			onclick={retry}>Try again</button
		>
	</div>
{/snippet}

{#snippet previewSize()}
	<div
		role="group"
		aria-label="Preview size"
		class="hidden shrink-0 gap-0.5 rounded-lg border border-border bg-card p-0.5 sm:inline-flex"
	>
		{#each viewportOptions as option (option.value)}
			<button
				type="button"
				aria-pressed={viewport === option.value}
				title={option.label + ' preview'}
				onclick={() => (viewport = option.value)}
				class={[
					'flex min-h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium focus-visible:outline-ring',
					viewport === option.value
						? 'bg-accent text-accent-foreground'
						: 'text-muted-foreground hover:bg-muted/50'
				]}
			>
				<option.icon class="h-3.5 w-3.5" />{option.label}
			</button>
		{/each}
	</div>
{/snippet}

{#snippet workspace()}
	<div class="space-y-3 p-3 sm:space-y-4 sm:p-5">
		<div class="flex items-center justify-between gap-2">
			{#if selected}
				<button
					type="button"
					id={id + '-back'}
					class="inline-flex min-h-11 items-center gap-2 rounded-md px-2 text-sm font-medium hover:bg-muted/50 focus-visible:outline-ring"
					onclick={backToWorkspace}><ArrowLeft class="h-4 w-4" />Back to workspace</button
				>
			{:else}
				<h3 class="flex items-baseline gap-2 text-xl font-medium">
					Projects
					{#if !loadingList && !listError}<span
							class="font-mono text-sm tabular-nums text-muted-foreground"
							>{projects.length}</span
						>{/if}
				</h3>
			{/if}
			<div class="flex items-center gap-2">
				{#if replayProject}
					<button
						type="button"
						id={id + '-chat'}
						disabled={!!selected && !fullData}
						aria-haspopup="dialog"
						aria-label={(selected ? 'Project chat' : 'Workspace chat') +
							' · Play Brainbolt chat replay'}
						title={'Play the Brainbolt replay for ' + replayProject.name}
						onclick={() => (replayOpen = true)}
						class="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-sm font-medium shadow-ink tx tx-grain tx-weak hover:bg-muted focus-visible:outline-ring"
					>
						<BuildOSLogo class="w-9" />{selected ? 'Project chat' : 'Workspace chat'}
					</button>
				{/if}
				{@render previewSize()}
			</div>
		</div>

		<div
			class={[
				'min-w-0 overflow-clip rounded-lg border border-border bg-background',
				viewport === 'mobile' && 'sm:mx-auto sm:max-w-[390px] sm:rounded-3xl sm:border-4'
			]}
		>
			{#if loadingList}
				{@render loading('Loading example workspace…')}
			{:else if listError}
				{@render failed('The example workspace couldn’t load.', loadProjectList)}
			{:else if selected}
				{#if projectError}
					{@render failed(
						'This project couldn’t load.',
						() => selected && openProject(selected)
					)}
				{:else if !fullData}
					{@render loading('Loading ' + selected.name + '…')}
				{:else}
					<ErrorBoundary area="public-project-preview" resetKey={fullData.project.id}>
						<PublicProjectWorkspace
							project={fullData.project}
							source={fullData.source}
							viewport={effectiveViewport}
						/>
					</ErrorBoundary>
				{/if}
			{:else if projects.length}
				<ErrorBoundary area="public-project-directory">
					<div class="space-y-4 p-3 sm:p-4">
						<label class="relative block">
							<Search
								class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
							/>
							<span class="sr-only">Find a project</span>
							<input
								class="min-h-11 w-full rounded-lg border border-border-strong bg-card py-2 pl-9 pr-3 text-sm shadow-ink-inner focus-visible:outline-ring"
								type="search"
								placeholder="Find a project"
								bind:value={search}
							/>
						</label>
						{#if matches.length}
							<ul aria-label="Example projects" class="project-tiles">
								{#each matches as project (project.id)}
									<li class="min-w-0">
										<button
											type="button"
											id={id + '-tile-' + project.id}
											title={project.name}
											onclick={() => openProject(project)}
											class="flex h-full w-full flex-col items-center gap-2 rounded-xl px-1 py-3 text-center hover:bg-muted/60 focus-visible:outline-ring"
										>
											<DesktopTile {project} />
											<span
												class="max-w-full text-pretty break-words text-xs font-medium leading-4"
												>{project.name}</span
											>
										</button>
									</li>
								{/each}
							</ul>
						{:else}
							<p role="status" class="py-6 text-center text-sm text-muted-foreground">
								No projects match “{search}”.
							</p>
						{/if}
					</div>
				</ErrorBoundary>
			{:else}
				<p role="status" class="px-4 py-8 text-center text-sm text-muted-foreground">
					No examples are available yet.
				</p>
			{/if}
		</div>
	</div>
{/snippet}

{#if embedded}
	{@render workspace()}
{:else}
	<section id="example" class="mx-auto max-w-6xl px-4 py-10">
		<h2 class="mb-4 text-2xl font-semibold">Example workspace in BuildOS</h2>
		{@render workspace()}
	</section>
{/if}

{#if replayOpen && replayProject}
	{#await import('./BrainboltReplay.svelte')}
		<p role="status" class="px-4 pb-3 text-xs text-muted-foreground">Opening chat replay…</p>
	{:then module}
		<ErrorBoundary area="public-chat-replay">
			{#key replayProject.id}
				<module.default
					project={replayProject}
					documents={fullData?.source.documents}
					onClose={() => (replayOpen = false)}
				/>
			{/key}
		</ErrorBoundary>
	{:catch}
		{@render failed('The chat replay couldn’t load.', async () => {
			replayOpen = false;
			await tick();
			replayOpen = true;
		})}
	{/await}
{/if}

<style>
	.project-tiles {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 7.5rem), 1fr));
		gap: 0.5rem 0.25rem;
	}
</style>
