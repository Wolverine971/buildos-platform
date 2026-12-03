<!-- apps/web/src/lib/components/chat/ContextSelectionScreen.svelte -->
<!--
  What the chat is about, picked on one screen: Everything (Workspace chat), a person or
  company, a new project, or one project drawn as the Workspace's own tile (same emoji,
  activity color, task bar and order). A tap on a project goes straight to that project;
  a folder (a project with projects inside) opens to its projects, like on the Workspace.
-->

<script lang="ts">
	import { onDestroy, onMount, untrack } from 'svelte';
	import {
		MessagesSquare,
		FolderPlus,
		FolderOpen,
		ChevronRight,
		LoaderCircle,
		Search,
		Users,
		X
	} from '$lib/icons/lucide';
	import type { KnowledgeFocusRef } from '@buildos/shared-agent-ops/knowledge';
	import {
		KIND_ICON,
		KIND_LABEL,
		knowledgeApi
	} from '$lib/components/knowledge/knowledge-client';
	import type { ChatContextType } from '@buildos/shared-types';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import {
		matchesProjectListScope,
		type ProjectListSummary
	} from '$lib/components/projects/project-list';
	import DesktopTile from '$lib/components/projects/desktop/DesktopTile.svelte';
	import DesktopKey from '$lib/components/projects/desktop/DesktopKey.svelte';
	import { setDesktopLooks } from '$lib/components/projects/desktop/desktop-context';
	import {
		folderFace,
		groupDesktop,
		indexProjects,
		isOnDesktop,
		shortName,
		sortRecent,
		type DesktopSort
	} from '$lib/components/projects/desktop/desktop-model';
	import {
		PULSE_META,
		buildLooks,
		type Pulse
	} from '$lib/components/projects/desktop/desktop-signals';
	import { fetchChatProjectTiles, rememberPickedProject } from './project-selector-browser';

	export interface ContextSelection {
		contextType: ChatContextType;
		entityId?: string;
		label?: string;
		/** Workspace chat about one person, organization or other knowledge entry. */
		knowledgeFocus?: KnowledgeFocusRef | null;
	}

	/** 'project-selection' is an opened folder: the projects inside one project. */
	type SelectionView = 'primary' | 'project-selection' | 'knowledge-selection';

	interface Props {
		/**
		 * Whether the screen is actually on screen. Hosts that keep it mounted
		 * while hidden pass false so the project list is fetched only once it
		 * is shown (default true).
		 */
		active?: boolean;
		onNavigationChange?: (view: SelectionView) => void;
		onSelect?: (selection: ContextSelection) => void;
	}

	let { active = true, onNavigationChange, onSelect }: Props = $props();

	let selectedView: SelectionView = $state('primary');

	// ---------- A person or organization: pick an entry from the knowledge graph ----------

	type KnowledgeChoice = {
		id: string;
		name: string;
		kind: KnowledgeFocusRef['kind'];
		summary: string | null;
	};
	let knowledgeQuery = $state('');
	let knowledgeChoices = $state<KnowledgeChoice[]>([]);
	let knowledgeLoading = $state(false);
	let knowledgeError = $state<string | null>(null);
	let knowledgeRequestId = 0;
	let knowledgeSearchTimer: ReturnType<typeof setTimeout> | undefined;

	async function loadKnowledgeChoices(query: string) {
		const requestId = ++knowledgeRequestId;
		knowledgeLoading = true;
		knowledgeError = null;
		try {
			// No search: the entries from your world you touched last. Searching looks everywhere.
			const result = await knowledgeApi.list({
				q: query.trim() || undefined,
				view: query.trim() ? 'all' : 'world',
				limit: 30
			});
			if (requestId !== knowledgeRequestId) return;
			knowledgeChoices = result.entities
				.filter((entity) => !entity.is_self)
				.map((entity) => ({
					id: entity.id,
					name: entity.name,
					kind: entity.kind,
					summary: entity.summary ?? null
				}));
		} catch (error) {
			if (requestId !== knowledgeRequestId) return;
			knowledgeError =
				error instanceof Error ? error.message : 'Could not load your knowledge';
		} finally {
			if (requestId === knowledgeRequestId) knowledgeLoading = false;
		}
	}

	function goToKnowledgeSelection() {
		selectedView = 'knowledge-selection';
		void loadKnowledgeChoices(knowledgeQuery);
	}

	/** Focus a search box on mouse/trackpad devices only: on a phone it would pop the
	 *  keyboard over the list before anyone asked to type. */
	function focusIfFinePointer(node: HTMLInputElement) {
		if (typeof window.matchMedia !== 'function') return;
		if (window.matchMedia('(pointer: fine)').matches) node.focus({ preventScroll: true });
	}

	function onKnowledgeSearchInput() {
		clearTimeout(knowledgeSearchTimer);
		knowledgeSearchTimer = setTimeout(() => void loadKnowledgeChoices(knowledgeQuery), 200);
	}

	function selectKnowledgeEntry(choice: KnowledgeChoice) {
		onSelect?.({
			contextType: 'global',
			label: choice.name,
			knowledgeFocus: { entity_id: choice.id, name: choice.name, kind: choice.kind }
		});
	}

	// ---------- Projects: the Workspace's tiles ----------

	let allProjects = $state<ProjectListSummary[]>([]);
	let isLoadingProjects = $state(false);
	let projectsError = $state<string | null>(null);
	let hasLoadedProjects = $state(false);
	let projectSearchTerm = $state('');
	let openFolderId = $state<string | null>(null);
	/** The Workspace's own Recent / By activity choice, so tiles sit in the same order. */
	let sort = $state<DesktopSort>('recent');
	let projectListController: AbortController | null = null;
	let projectListRequestId = 0;
	// Non-reactive bookkeeping for the re-activation refresh below.
	let hasBeenActive = false;
	let lastProjectsLoadedAt = 0;
	const PROJECT_REACTIVATION_REFRESH_MS = 15_000;

	onMount(() => {
		try {
			const saved = localStorage.getItem('projects-desktop-sort');
			if (saved === 'activity' || saved === 'state') sort = 'activity';
		} catch {
			// Storage can be unavailable (private mode); Recent stays.
		}
	});

	async function loadProjects(options: { force?: boolean; silent?: boolean } = {}) {
		// `silent`: background refresh. Keep the current tiles on screen (no
		// skeleton) and keep them on failure instead of swapping in an error.
		const { force = false, silent = false } = options;
		if (!force && hasLoadedProjects && !projectsError) return;

		const requestId = ++projectListRequestId;
		projectListController?.abort();
		projectListController = new AbortController();
		if (!silent) {
			isLoadingProjects = true;
			projectsError = null;
		}
		try {
			const fetched = await fetchChatProjectTiles({
				signal: projectListController.signal,
				force
			});
			if (requestId !== projectListRequestId) return;
			allProjects = fetched;
			projectsError = null;
			hasLoadedProjects = true;
			lastProjectsLoadedAt = Date.now();
		} catch (err) {
			if ((err as Error)?.name === 'AbortError' || requestId !== projectListRequestId) return;
			console.error('Failed to load projects for chat:', err);
			if (silent) return;
			projectsError = 'Could not load your projects';
			hasLoadedProjects = true;
		} finally {
			if (requestId === projectListRequestId) {
				isLoadingProjects = false;
				projectListController = null;
			}
		}
	}

	// Load only while the screen is showing (hosts keep it mounted behind `hidden`).
	$effect(() => {
		if (!active) return;
		untrack(() => void loadProjects());
	});

	// Coming back to an already-loaded screen: quietly refresh a stale list
	// (e.g. a project was created in chat meanwhile).
	$effect(() => {
		if (!active) return;
		untrack(() => {
			const isStale = Date.now() - lastProjectsLoadedAt > PROJECT_REACTIVATION_REFRESH_MS;
			if (hasBeenActive && hasLoadedProjects && !isLoadingProjects && isStale) {
				void loadProjects({ force: true, silent: true });
			}
			hasBeenActive = true;
		});
	});

	// Tell the host which step is showing, for its back arrow.
	$effect(() => {
		onNavigationChange?.(selectedView);
	});

	onDestroy(() => {
		projectListController?.abort();
		projectListController = null;
		clearTimeout(knowledgeSearchTimer);
	});

	// The Workspace isn't a project here: it has its own chat (Everything), so it is
	// never a tile, never counted, and never decides whether someone is new.
	const projects = $derived(allProjects.filter((project) => project.kind !== 'workspace'));
	const index = $derived(indexProjects(projects));
	const looks = $derived(buildLooks(projects, Date.now()));
	setDesktopLooks((id) => looks.get(id));

	const current = $derived(
		projects.filter((project) => matchesProjectListScope(project.state_key, 'current'))
	);
	const currentIds = $derived(new Set(current.map((project) => project.id)));
	const childrenOf = (id: string) => index.children.get(id) ?? [];
	const currentChildrenOf = (id: string) =>
		childrenOf(id).filter((child) => currentIds.has(child.id));

	// Same rule as the Workspace: a folder stays when it or anything inside is current.
	const tiles = $derived(
		projects.filter(
			(project) =>
				isOnDesktop(project, index) &&
				(currentIds.has(project.id) || currentChildrenOf(project.id).length > 0)
		)
	);
	const groups = $derived(
		groupDesktop(tiles, index, sort, (project) => looks.get(project.id)?.pulse ?? null)
	);

	const searchQuery = $derived(projectSearchTerm.trim().toLowerCase());
	const isSearching = $derived(searchQuery.length > 0);
	// A search lays matches out flat, projects inside folders included.
	const searchMatches = $derived(
		isSearching
			? sortRecent(
					current.filter((project) => project.name.toLowerCase().includes(searchQuery)),
					index
				)
			: []
	);

	const openFolder = $derived(openFolderId ? (index.byId.get(openFolderId) ?? null) : null);
	const openFolderInside = $derived(openFolder ? currentChildrenOf(openFolder.id) : []);

	const isNewUser = $derived(hasLoadedProjects && !projectsError && projects.length === 0);
	// Until the first list arrives we can't tell a new user (one "first project" card)
	// from a returning one, so hold a skeleton of the common layout.
	const showPrimarySkeleton = $derived(!hasLoadedProjects);

	function selectGlobal() {
		onSelect?.({ contextType: 'global', label: 'Workspace chat' });
	}

	function selectProjectCreate() {
		onSelect?.({ contextType: 'project_create', label: 'Create a project' });
	}

	function selectProject(project: ProjectListSummary) {
		rememberPickedProject(project);
		onSelect?.({ contextType: 'project', entityId: project.id, label: project.name });
	}

	function openFolderView(project: ProjectListSummary) {
		openFolderId = project.id;
		selectedView = 'project-selection';
	}

	/** Called by the host's back arrow. */
	export function handleBackNavigation() {
		if (selectedView === 'project-selection') openFolderId = null;
		selectedView = 'primary';
	}

	function parentName(project: ProjectListSummary): string {
		const parent = project.parent_project_id ? index.byId.get(project.parent_project_id) : null;
		return parent ? `in ${shortName(parent.name, 24)}` : '';
	}

	const actionCardClasses =
		'group flex min-w-0 flex-col items-start gap-2 rounded-xl border bg-card p-3 text-left shadow-ink pressable transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:flex-row sm:items-center sm:gap-3 sm:p-3.5';
	const actionIconClasses =
		'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border shadow-ink-inner sm:h-10 sm:w-10';
</script>

<div class="flex h-full min-h-0 flex-col overflow-hidden bg-muted">
	{#if selectedView === 'primary'}
		<div class="min-h-0 flex-1 overflow-y-auto">
			<div class="mx-auto w-full max-w-5xl px-3 py-3 sm:px-5 sm:py-5">
				{#if showPrimarySkeleton}
					<div
						class="space-y-5 animate-pulse motion-reduce:animate-none"
						role="status"
						aria-label="Loading your projects"
					>
						<div class="h-6 w-56 rounded bg-card" aria-hidden="true"></div>
						<div class="grid grid-cols-3 gap-2 sm:gap-3" aria-hidden="true">
							{#each [0, 1, 2] as card (card)}
								<div
									class="h-[92px] rounded-xl border border-border bg-card sm:h-[68px]"
								></div>
							{/each}
						</div>
						<div class="grid-tiles" aria-hidden="true">
							{#each Array(12) as _, cell (cell)}
								<div class="tile-link pointer-events-none">
									<span
										class="size-[62px] rounded-[14px] border border-border bg-card"
									></span>
									<span class="my-0.5 h-3 w-2/3 rounded bg-card"></span>
								</div>
							{/each}
						</div>
					</div>
				{:else if isNewUser}
					<!-- No projects yet: the first one is the way in -->
					<div class="mx-auto flex max-w-xl flex-col gap-4 py-2 sm:py-6">
						<div>
							<h2 class="text-lg font-semibold text-foreground sm:text-xl">
								Start with your first project
							</h2>
							<p class="mt-1 text-sm text-muted-foreground">
								Set it up once, then come back here to chat about one project or
								everything at once.
							</p>
						</div>
						<button
							type="button"
							onclick={selectProjectCreate}
							class="{actionCardClasses} border-accent/50 tx tx-bloom tx-weak hover:border-accent sm:!flex-row"
						>
							<span
								class="{actionIconClasses} border-accent/30 bg-accent/10 text-accent"
							>
								<FolderPlus class="h-5 w-5" />
							</span>
							<span class="min-w-0 flex-1">
								<span class="block text-base font-semibold text-foreground"
									>Start your first project</span
								>
								<span class="mt-0.5 block text-sm text-muted-foreground"
									>Talk it through and BuildOS sets up the goals, tasks and docs.</span
								>
							</span>
							<ChevronRight class="h-4 w-4 shrink-0 text-muted-foreground" />
						</button>
						<button
							type="button"
							onclick={selectGlobal}
							class="{actionCardClasses} border-border hover:border-accent/50 sm:!flex-row"
						>
							<span
								class="{actionIconClasses} border-border bg-muted text-foreground"
							>
								<MessagesSquare class="h-5 w-5" />
							</span>
							<span class="min-w-0 flex-1">
								<span class="block text-base font-semibold text-foreground"
									>Just chat</span
								>
								<span class="mt-0.5 block text-sm text-muted-foreground"
									>Ask anything, or dump what's on your mind.</span
								>
							</span>
							<ChevronRight class="h-4 w-4 shrink-0 text-muted-foreground" />
						</button>
					</div>
				{:else}
					<h2 class="text-base font-semibold text-foreground sm:text-lg">
						What do you want to talk about?
					</h2>

					<!-- The three ways in that aren't one project -->
					<div class="mt-3 grid grid-cols-3 gap-2 sm:gap-3">
						<button
							type="button"
							onclick={selectGlobal}
							class="{actionCardClasses} border-accent/50 bg-accent/5 tx tx-frame tx-weak hover:border-accent hover:bg-accent/10"
							aria-label="Everything: chat across all your projects, notes and what's coming up"
						>
							<span
								class="{actionIconClasses} border-accent/30 bg-accent/15 text-accent"
							>
								<MessagesSquare class="h-4 w-4 sm:h-5 sm:w-5" />
							</span>
							<span class="min-w-0">
								<span
									class="block text-sm font-semibold leading-tight text-foreground"
									>Everything</span
								>
								<span
									class="mt-0.5 hidden text-xs leading-snug text-muted-foreground sm:block"
									>All projects, notes and what's coming up</span
								>
							</span>
						</button>
						<button
							type="button"
							onclick={goToKnowledgeSelection}
							class="{actionCardClasses} border-border tx tx-frame tx-weak hover:border-accent/50"
							aria-label="A person or company: chat with everything you have on them"
						>
							<span
								class="{actionIconClasses} border-border bg-muted text-foreground"
							>
								<Users class="h-4 w-4 sm:h-5 sm:w-5" />
							</span>
							<span class="min-w-0">
								<span
									class="block text-sm font-semibold leading-tight text-foreground"
									>A person</span
								>
								<span
									class="mt-0.5 hidden text-xs leading-snug text-muted-foreground sm:block"
									>Or a company, across all projects</span
								>
							</span>
						</button>
						<button
							type="button"
							onclick={selectProjectCreate}
							class="{actionCardClasses} border-dashed border-border tx tx-bloom tx-weak hover:border-accent/50"
							aria-label="New project: set one up by talking it through"
						>
							<span
								class="{actionIconClasses} border-dashed border-border bg-muted text-foreground"
							>
								<FolderPlus class="h-4 w-4 sm:h-5 sm:w-5" />
							</span>
							<span class="min-w-0">
								<span
									class="block text-sm font-semibold leading-tight text-foreground"
									>New project</span
								>
								<span
									class="mt-0.5 hidden text-xs leading-snug text-muted-foreground sm:block"
									>Set one up by talking it through</span
								>
							</span>
						</button>
					</div>

					<!-- Or one project, as the Workspace draws them -->
					<section class="mt-5 grid gap-2 sm:mt-6" aria-label="Projects">
						<div class="flex flex-wrap items-center justify-between gap-2">
							<h3 class="section-title">
								Or one project
								<span class="section-count">{tiles.length}</span>
							</h3>
							<label class="relative w-full sm:w-64">
								<span class="sr-only">Find a project</span>
								<Search
									class="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
								/>
								<input
									type="text"
									inputmode="search"
									enterkeyhint="search"
									placeholder="Find a project"
									class="w-full rounded-lg border border-border bg-background py-1.5 pl-8 pr-8 text-sm text-foreground shadow-ink-inner transition-colors placeholder:text-muted-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-ring"
									bind:value={projectSearchTerm}
								/>
								{#if isSearching}
									<button
										type="button"
										class="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
										onclick={() => (projectSearchTerm = '')}
										aria-label="Clear project search"
									>
										<X class="h-3.5 w-3.5" />
									</button>
								{/if}
							</label>
						</div>

						{#if projectsError}
							<div class="flex flex-col items-center py-10 text-center">
								<p class="mb-2 text-sm text-destructive">{projectsError}</p>
								<button
									type="button"
									onclick={() => loadProjects({ force: true })}
									class="text-sm font-medium text-accent hover:underline"
								>
									Try again
								</button>
							</div>
						{:else if isSearching}
							{#if searchMatches.length}
								<div class="grid-tiles">
									{#each searchMatches as project (project.id)}
										{@render tile(project, false, parentName(project))}
									{/each}
								</div>
							{:else}
								<p class="py-8 text-center text-sm text-muted-foreground">
									No project called “{projectSearchTerm.trim()}”.
									<button
										type="button"
										class="ml-1 font-medium text-accent hover:underline"
										onclick={() => (projectSearchTerm = '')}>Clear</button
									>
								</p>
							{/if}
						{:else if tiles.length === 0}
							<p class="py-8 text-center text-sm text-muted-foreground">
								No active projects. Start one above, or chat about everything.
							</p>
						{:else}
							{#each groups as group (group.key)}
								{#if sort === 'activity'}
									{@const rule =
										group.key in PULSE_META
											? PULSE_META[group.key as Pulse].rule
											: ''}
									<div class="mt-2 flex min-w-0 flex-wrap items-baseline gap-x-2">
										<h4 class="section-title">
											{group.label}
											<span class="section-count"
												>{group.projects.length}</span
											>
										</h4>
										{#if rule}
											<p class="text-xs text-muted-foreground">{rule}</p>
										{/if}
									</div>
								{/if}
								<div class="grid-tiles">
									{#each group.projects as project (project.id)}
										{@render tile(project, true, '')}
									{/each}
								</div>
							{/each}
							<footer class="desk-key">
								<DesktopKey />
							</footer>
						{/if}
					</section>
				{/if}
			</div>
		</div>
	{/if}

	<!-- An opened folder: its main project and the projects inside -->
	{#if selectedView === 'project-selection' && openFolder}
		<div class="min-h-0 flex-1 overflow-y-auto">
			<div class="mx-auto w-full max-w-5xl px-3 py-3 sm:px-5 sm:py-5">
				<h2 class="text-base font-semibold text-foreground sm:text-lg">
					{openFolder.name}
				</h2>
				<p class="mt-0.5 text-xs text-muted-foreground sm:text-sm">
					Pick the main project or one of the {openFolderInside.length} inside it.
				</p>
				<div class="grid-tiles mt-3">
					{@render tile(openFolder, false, 'Main project')}
					{#each openFolderInside as project (project.id)}
						{@render tile(project, false, '')}
					{/each}
				</div>
			</div>
		</div>
	{/if}

	<!-- A person or organization -->
	{#if selectedView === 'knowledge-selection'}
		<div class="border-b border-border bg-card px-3 py-2.5 tx tx-strip tx-weak sm:p-4">
			<h2 class="text-sm font-semibold text-foreground sm:text-base">Who is this about?</h2>
			<p class="mt-0.5 text-xs text-muted-foreground sm:text-sm">
				The chat opens with everything you have on them, across projects.
			</p>
			<label class="relative mt-3 block">
				<span class="sr-only">Search people and organizations</span>
				<Search
					class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
				/>
				<input
					type="search"
					class="w-full rounded-md border border-border bg-background py-2 pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
					placeholder="Search names and companies"
					bind:value={knowledgeQuery}
					oninput={onKnowledgeSearchInput}
					{@attach focusIfFinePointer}
				/>
			</label>
		</div>
		<div class="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
			{#if knowledgeError}
				<p class="text-sm text-destructive" role="alert">{knowledgeError}</p>
			{:else if knowledgeLoading && !knowledgeChoices.length}
				<p class="flex items-center gap-2 text-sm text-muted-foreground">
					<LoaderCircle class="h-4 w-4 animate-spin motion-reduce:animate-none" /> Loading…
				</p>
			{:else if !knowledgeChoices.length}
				<p class="text-sm text-muted-foreground">
					{knowledgeQuery.trim()
						? `Nobody called “${knowledgeQuery.trim()}” in your knowledge yet.`
						: 'No people or organizations saved yet.'}
				</p>
			{:else}
				<ul class="flex flex-col gap-1.5">
					{#each knowledgeChoices as choice (choice.id)}
						{@const ChoiceIcon = KIND_ICON[choice.kind]}
						<li>
							<button
								type="button"
								class="flex w-full min-w-0 items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-left shadow-ink pressable hover:border-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
								onclick={() => selectKnowledgeEntry(choice)}
							>
								<span
									class="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-foreground"
								>
									<ChoiceIcon class="h-4 w-4" aria-hidden="true" />
								</span>
								<span class="min-w-0 flex-1">
									<span class="block truncate text-sm font-medium text-foreground"
										>{choice.name}</span
									>
									<span class="block truncate text-xs text-muted-foreground"
										>{KIND_LABEL[choice.kind].one}{choice.summary
											? ` · ${choice.summary}`
											: ''}</span
									>
								</span>
								<ChevronRight class="h-4 w-4 shrink-0 text-muted-foreground" />
							</button>
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	{/if}
</div>

<!-- One project as a Workspace tile. On the main grid a project with projects inside is a
     folder: its icon large in the corner, the projects inside small around it; a tap opens it. -->
{#snippet tile(project: ProjectListSummary, asFolder: boolean, meta: string)}
	{@const inside = asFolder ? currentChildrenOf(project.id) : []}
	{#if inside.length}
		<button
			type="button"
			{@attach staggerIn()}
			class="tile-link"
			aria-label={`${project.name}: folder with ${inside.length} project${inside.length === 1 ? '' : 's'} inside`}
			onclick={() => openFolderView(project)}
		>
			<DesktopTile {project} face={folderFace(inside, () => true)} badge />
			<span class="label">{project.name}</span>
			<span class="meta"><FolderOpen class="h-3 w-3" />{inside.length + 1} projects</span>
		</button>
	{:else}
		<button
			type="button"
			{@attach staggerIn()}
			class="tile-link"
			aria-label={`Chat about ${project.name}`}
			onclick={() => selectProject(project)}
		>
			<DesktopTile {project} badge />
			<span class="label">{project.name}</span>
			{#if meta}
				<span class="meta">{meta}</span>
			{/if}
		</button>
	{/if}
{/snippet}

<style>
	.overflow-y-auto {
		scrollbar-width: thin;
		scrollbar-color: hsl(var(--border)) transparent;
	}

	/* Tiles, labels and the key: the Workspace's (ProjectDesktop.svelte), so both read alike. */
	.section-title {
		font-size: 14px;
		font-weight: 500;
		line-height: 20px;
		color: hsl(var(--foreground));
	}
	.section-count {
		margin-left: 4px;
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 12px;
		font-weight: 400;
		font-variant-numeric: tabular-nums;
		color: hsl(var(--muted-foreground));
	}
	.grid-tiles {
		--cell-min: 100px;
		--cell-gap: 8px;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(var(--cell-min), 1fr));
		gap: var(--cell-gap);
	}
	/* Phones: four across, like a home screen. */
	@media (max-width: 639px) {
		.grid-tiles {
			--cell-min: 74px;
			--cell-gap: 4px;
			row-gap: 10px;
		}
	}
	.tile-link {
		display: flex;
		min-width: 0;
		flex-direction: column;
		align-items: center;
		gap: 8px;
		padding: 12px 4px 8px;
		border-radius: 12px;
		border: 1px solid transparent;
		color: hsl(var(--foreground));
		-webkit-user-select: none;
		user-select: none;
		-webkit-touch-callout: none;
		transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.tile-link:hover {
		background: hsl(var(--foreground) / 0.05);
	}
	.tile-link:active :global(.tile) {
		transform: scale(0.96);
	}
	.tile-link:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 1px;
	}
	.label {
		max-width: 100%;
		font-size: 12px;
		line-height: 16px;
		text-align: center;
		overflow-wrap: anywhere;
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}
	@media (max-width: 639px) {
		.tile-link {
			gap: 6px;
			padding: 8px 2px 4px;
		}
		.label {
			font-size: 11.5px;
			line-height: 14px;
		}
	}
	.meta {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		margin-top: -4px;
		font-size: 11px;
		line-height: 16px;
		font-variant-numeric: tabular-nums;
		color: hsl(var(--muted-foreground));
	}
	.desk-key {
		margin-top: 8px;
		padding-top: 12px;
		border-top: 1px solid hsl(var(--border));
	}
	@media (prefers-reduced-motion: reduce) {
		.tile-link,
		.tile-link:active :global(.tile) {
			transition: none;
			transform: none;
		}
	}
</style>
