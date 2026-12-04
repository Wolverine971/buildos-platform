<!-- apps/web/src/lib/components/projects/desktop/DesktopProjectCard.svelte -->
<!--
	An opened project: it takes the desktop while the rest dock. Tabs show what
	it holds (nested projects, docs, tasks, goals) and the chats had about it.
	Clicking a doc, task or goal opens it in the reader: beside the list (Peek),
	across the card (Focus), or on its own page; on phones the reader is a sheet
	over the list. Chat opens beside the reader, about the item or the whole
	project; a chat picked from the Chats tab opens there too, with its messages,
	ready to continue. The Chats list is read only when its tab is pointed at or
	opened, so it never slows the card. Nested projects, docs and
	undated tasks drag out to the dock; every row also has a Move button for the
	same thing without a drag. The card itself is a drop target, so a project
	dragged in from the dock goes inside.
-->
<script lang="ts" module>
	export type CardTab = 'inside' | 'docs' | 'tasks' | 'goals' | 'chats' | 'people';
</script>

<script lang="ts">
	import { taskDateForDisplay } from '$lib/utils/date-only-semantics';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import ProjectPeopleTab from '$lib/components/knowledge/ProjectPeopleTab.svelte';
	import {
		ArrowUpRight,
		ChevronRight,
		Circle,
		CircleCheck,
		CircleDot,
		CircleSlash,
		FileText,
		FolderOpen,
		GripVertical,
		Lock,
		MessageSquare,
		Minimize2,
		RefreshCw,
		Table2 as Table,
		Target
	} from '$lib/icons/lucide';
	import { isTableTypeKey, type LoadedTable } from '@buildos/shared-agent-ops/tables';
	import { untrack } from 'svelte';
	import { MediaQuery, SvelteMap } from 'svelte/reactivity';
	import { prefersReducedMotion } from 'svelte/motion';
	import { slide } from 'svelte/transition';
	import { resolve } from '$app/paths';
	import { PROJECT_STATE_META, normalizeProjectState } from '$lib/config/project-states';
	import {
		pinnedDocumentReason,
		visibleDocumentTree
	} from '$lib/components/organize/organize-plan';
	import type { DocTreeNode } from '$lib/types/onto-api';
	import { formatProjectResumeCue, type ProjectListSummary } from '../project-list';
	import './desktop-colors.css';
	import DesktopTile from './DesktopTile.svelte';
	import DesktopKey from './DesktopKey.svelte';
	import DesktopTaskMix from './DesktopTaskMix.svelte';
	import { getDesktopLook } from './desktop-context';
	import { relativeDay, shortName } from './desktop-model';
	import { PULSE_META, TASK_BUCKETS, taskBucket, type TaskBucket } from './desktop-signals';
	import { SCHEDULED_TASK_MOVES_ENABLED, isDatedTask, type DesktopCard } from './desktop-moves';
	import type { DesktopItem } from './desktop-rules';
	import ReaderPanes from './ReaderPanes.svelte';
	import { treeWithoutRemoved, withoutRemoved } from './reader-removals.svelte';
	import { createCardChats, type CardChat } from './desktop-chats.svelte';
	import type { ChatScope, ReaderItem, ReaderKind, ResumedChat } from './reader-model';

	let {
		project,
		parent,
		inside,
		canHold,
		updatedAt,
		data,
		error,
		tab,
		over,
		lifted,
		canTakeOut,
		onTab,
		onCollapse,
		onOpenProject,
		onOpenFull,
		onTakeOut,
		onMove,
		onRetry,
		reader,
		reloadKey,
		onOpenItem,
		onCloseItem,
		onChanged
	}: {
		project: ProjectListSummary;
		parent: ProjectListSummary | null;
		inside: readonly ProjectListSummary[];
		/** Only top-level projects hold others. */
		canHold: boolean;
		updatedAt: number;
		data: DesktopCard | null;
		error: string;
		tab: CardTab;
		over: { key: string; ok: boolean } | null;
		lifted: string | null;
		canTakeOut: boolean;
		onTab: (tab: CardTab) => void;
		onCollapse: () => void;
		onOpenProject: (projectId: string) => void;
		onOpenFull: () => void;
		onTakeOut: (anchor: HTMLElement) => void;
		onMove: (item: DesktopItem, anchor: HTMLElement) => void;
		onRetry: () => void;
		/** The doc, task or goal open in the reader (shallow history). */
		reader: ReaderItem | null;
		/** Bumped when the open item may have changed elsewhere (chat, a move). */
		reloadKey: number;
		onOpenItem: (item: ReaderItem) => void;
		onCloseItem: () => void;
		/** A task or goal changed in the reader: the list and tiles catch up. */
		onChanged: () => void;
	} = $props();

	let openDocs = $state<Set<string>>(new Set());
	let showDone = $state(false);

	// The Workspace's own card: its loose notes, docs and tasks, without project chrome
	// (no status, next step, goals or full page).
	const workspace = $derived(project.kind === 'workspace');
	const projectState = $derived(normalizeProjectState(project.state_key));
	const nextStep = $derived(formatProjectResumeCue(project.next_step_short));
	const description = $derived(formatProjectResumeCue(project.description));
	const href = $derived(resolve('/projects/[id]', { id: project.id }));
	const canWrite = $derived(Boolean(data?.project.can_write));

	const lookUp = getDesktopLook();
	const look = $derived(lookUp(project.id));
	const now = Date.now();

	// Archived or deleted items leave every list at once, before the server answers.
	const tree = $derived(data ? treeWithoutRemoved(visibleDocumentTree(data.project)) : []);
	const titles = $derived(new Map(data?.project.documents.map((doc) => [doc.id, doc.title])));
	const tableDocIds = $derived(
		new Set(
			(data?.project.documents ?? [])
				.filter((doc) => isTableTypeKey(doc.type_key))
				.map((doc) => doc.id)
		)
	);
	// A state set in the reader shows in the list at once, before the card's next read.
	const stateSet = new SvelteMap<string, string>();
	// Rows keep the order they first had (most recently touched on top). Changing a
	// task's state touches it, and re-sorting would jump that row to the top under you.
	// Tasks that arrive later go on top. Plain, not state: it only ever grows.
	const rank = new Map<string, number>();
	let topRank = 0;
	const tasks = $derived.by(() => {
		const fresh = [...withoutRemoved(data?.project.tasks ?? [])]
			.map((task) => {
				const state = stateSet.get(task.id);
				return state && state !== task.state_key ? { ...task, state_key: state } : task;
			})
			.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
		const first = rank.size === 0;
		const unseen = fresh.filter((task) => !rank.has(task.id));
		if (first) unseen.forEach((task, index) => rank.set(task.id, index));
		else for (const task of unseen.reverse()) rank.set(task.id, --topRank);
		return fresh.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
	});
	// The card's read caught up with a state set here: the read wins from now on.
	$effect(() => {
		const read = data?.project.tasks ?? [];
		untrack(() => {
			for (const task of read)
				if (stateSet.get(task.id) === task.state_key) stateSet.delete(task.id);
		});
	});
	// A task whose state changes while you read stays in the section it was in (checked
	// off, or back open) until the reader closes; then it slides to where it belongs.
	const heldIn = new SvelteMap<string, 'open' | 'done'>();
	$effect(() => {
		if (reader?.kind !== 'task') untrack(() => heldIn.clear());
	});
	const goals = $derived(withoutRemoved(data?.goals ?? []));
	const sectionOf = (task: { id: string; state_key: string }) =>
		heldIn.get(task.id) ?? (task.state_key === 'done' ? 'done' : 'open');
	const openTasks = $derived(tasks.filter((task) => sectionOf(task) === 'open'));
	const doneTasks = $derived(tasks.filter((task) => sectionOf(task) === 'done'));
	// Counts follow the real states, so Done ticks up the moment one is checked off.
	const openCount = $derived(tasks.filter((task) => task.state_key !== 'done').length);
	const doneCount = $derived(tasks.length - openCount);
	let doneBump = $state(0);

	function taskStateChanged(id: string, state: string, previous: string) {
		if (!heldIn.has(id)) heldIn.set(id, previous === 'done' ? 'done' : 'open');
		stateSet.set(id, state);
		if (state === 'done') doneBump += 1;
		onChanged();
	}
	// The same split as the tile's T bar, from the card's fresher task list.
	const taskMix = $derived.by(() => {
		const mix = Object.fromEntries(TASK_BUCKETS.map((bucket) => [bucket, 0])) as Record<
			TaskBucket,
			number
		>;
		for (const task of tasks) {
			if (task.state_key === 'done') continue;
			const bucket = taskBucket(task, now);
			if (bucket !== 'done') mix[bucket] += 1;
		}
		return mix;
	});

	// Read when the Chats tab is first pointed at or opened, never with the card.
	// The Workspace's chat is Workspace chat, so its tab lists those chats too.
	const chats = createCardChats(
		() => project.id,
		() => workspace
	);
	$effect(() => {
		if (tab === 'chats') untrack(() => chats.load());
	});

	// Nested projects lead when there are some and trail when there are none,
	// so an empty folder doesn't sit in front of the docs. Chats have no count
	// until their list has been read.
	const tabs = $derived.by(() => {
		const list: { key: CardTab; label: string; count: number | string | null }[] = [
			{
				key: 'docs',
				label: workspace ? 'Notes & docs' : 'Docs',
				count: data ? data.project.documents.length : project.document_count
			},
			{ key: 'tasks', label: 'Tasks', count: data ? openCount : project.task_count },
			...(workspace
				? []
				: [
						{
							key: 'goals' as const,
							label: 'Goals',
							count: data ? goals.length : project.goal_count
						}
					]),
			{
				key: 'chats',
				label: 'Chats',
				count:
					chats.status === 'ready'
						? `${chats.rows.length}${chats.hasMore ? '+' : ''}`
						: null
			},
			// People, organizations and places the project's tasks and docs name (tasker 168).
			...(workspace ? [] : [{ key: 'people' as const, label: 'Mentioned', count: null }])
		];
		if (!canHold) return list;
		const nested = { key: 'inside' as const, label: 'Nested projects', count: inside.length };
		return inside.length ? [nested, ...list] : [...list, nested];
	});

	function countNodes(nodes: DocTreeNode[]): number {
		return nodes.reduce((total, node) => total + 1 + countNodes(node.children ?? []), 0);
	}

	function toggleDoc(id: string) {
		const next = new Set(openDocs);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		openDocs = next;
	}

	function move(event: MouseEvent, item: DesktopItem) {
		const button = event.currentTarget as HTMLElement;
		onMove(item, button);
	}

	function dropClass(key: string) {
		if (over?.key !== key) return '';
		return over.ok ? 'drop-ok' : 'drop-no';
	}

	function tabKeydown(event: KeyboardEvent, index: number) {
		if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
		event.preventDefault();
		const next =
			tabs[(index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
		if (!next) return;
		onTab(next.key);
		const list = (event.currentTarget as HTMLElement).parentElement;
		requestAnimationFrame(() =>
			list?.querySelector<HTMLElement>(`[data-tab="${next.key}"]`)?.focus()
		);
	}

	// ---------- Reader and chat ----------

	// Phones get sheets over the card; wider screens get panes inside it.
	const phoneQuery = new MediaQuery('max-width: 767px', false);
	const phone = $derived(phoneQuery.current);

	type PanesApi = {
		open: (item: ReaderItem) => void;
		openChat: (scope: ChatScope) => void;
		resumeChat: (chat: ResumedChat) => void;
		handleKey: (event: KeyboardEvent) => boolean;
	};
	let panes = $state<PanesApi | null>(null);
	let newTableOpen = $state(false);
	let chatOpen = $state(false);
	let chatScope = $state<ChatScope>('project');
	let chatSession = $state<ResumedChat | null>(null);

	// A chat that just closed may be new, or have moved to the top: the list catches up.
	let chatWasOpen = false;
	$effect(() => {
		const open = chatOpen;
		untrack(() => {
			if (!open && chatWasOpen) chats.refresh();
			chatWasOpen = open;
		});
	});

	/** A time for today's chats, the day for older ones (last night reads "yesterday"). */
	function chatWhen(value: string | null): string {
		const then = new Date(value ?? '');
		if (Number.isNaN(then.getTime())) return '';
		if (then.toDateString() === new Date().toDateString())
			return then.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
		then.setHours(0, 0, 0, 0);
		return relativeDay(then.toISOString());
	}

	function chatNote(chat: CardChat): string {
		const count = chat.message_count;
		return [
			count > 0 ? `${count} ${count === 1 ? 'message' : 'messages'}` : '',
			chat.focus_label ? `about ${chat.focus_label}` : ''
		]
			.filter(Boolean)
			.join(' · ');
	}

	const docOrder = $derived.by(() => {
		const ids: string[] = [];
		const walk = (nodes: DocTreeNode[]) => {
			for (const node of nodes) {
				ids.push(node.id);
				walk(node.children ?? []);
			}
		};
		walk(tree);
		return ids;
	});
	const docParents = $derived.by(() => {
		const parents = new Map<string, string>();
		const walk = (nodes: DocTreeNode[], parentId: string | null) => {
			for (const node of nodes) {
				if (parentId) parents.set(node.id, parentId);
				walk(node.children ?? [], node.id);
			}
		};
		walk(tree, null);
		return parents;
	});

	function listOrder(kind: ReaderKind): string[] {
		if (kind === 'document') return docOrder;
		if (kind === 'task')
			return [...openTasks, ...(showDone ? doneTasks : [])].map((task) => task.id);
		return goals.map((goal) => goal.id);
	}

	const knownIds = $derived(
		new Set([...docOrder, ...tasks.map((task) => task.id), ...goals.map((g) => g.id)])
	);

	function titleOf(item: ReaderItem): string {
		if (item.kind === 'document') return titles.get(item.id) ?? '';
		if (item.kind === 'task') return tasks.find((task) => task.id === item.id)?.title ?? '';
		return goals.find((goal) => goal.id === item.id)?.name ?? '';
	}

	// A doc opened from Prev/Next may sit in a collapsed folder: open the way to it.
	$effect(() => {
		if (reader?.kind !== 'document') return;
		const path: string[] = [];
		for (let at = docParents.get(reader.id); at; at = docParents.get(at)) path.push(at);
		untrack(() => {
			if (path.some((id) => !openDocs.has(id))) openDocs = new Set([...openDocs, ...path]);
		});
	});

	function openItem(kind: ReaderKind, id: string) {
		panes?.open({ kind, id });
	}

	/** Keys for the reader and chat; the desktop asks first and stops when one is used. */
	export function handleKey(event: KeyboardEvent): boolean {
		return panes?.handleKey(event) ?? false;
	}

	function shortDate(
		value: string,
		plainDate?: string | null,
		boundary: 'start' | 'end' = 'end'
	): string {
		const date = taskDateForDisplay(value, boundary, null, plainDate);
		return !date ? '' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	}

	/** A goal's stored state (`draft`, `in_progress`) as a label: "Draft", "In progress". */
	function stateWord(value: string | null | undefined): string {
		const word = (value ?? '').replaceAll('_', ' ');
		return word ? word.charAt(0).toUpperCase() + word.slice(1) : '';
	}
</script>

<article
	class="card {dropClass(`project:${project.id}`)}"
	class:reading={Boolean(reader) && !phone}
	data-drop-kind="project"
	data-drop-id={project.id}
	aria-label={project.name}
>
	<header class="grid gap-3 border-b border-border px-4 py-4 sm:px-5">
		<nav
			class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
			aria-label="Where this project lives"
		>
			<button type="button" class="crumb" onclick={onCollapse}>Workspace</button>
			{#if parent}
				<span aria-hidden="true">/</span>
				<button type="button" class="crumb" onclick={() => onOpenProject(parent.id)}>
					{shortName(parent.name)}
				</button>
			{/if}
			<span class="crumb-here min-w-0 gap-2"
				><span aria-hidden="true">/</span><span class="truncate"
					>{workspace ? 'Unsorted' : shortName(project.name)}</span
				></span
			>
		</nav>
		<div class="head">
			<div class="head-tile">
				<DesktopTile {project} inside={canHold ? inside : []} size="md" />
			</div>
			<h2
				tabindex="-1"
				class="head-title text-xl font-medium outline-none leading-tight text-foreground text-balance"
			>
				{workspace ? 'Unsorted' : project.name}
			</h2>
			<div
				class="head-meta flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
			>
				{#if workspace}
					<span
						>Notes, docs and tasks that aren't in a project yet. Drag one onto a project
						in the dock to file it.</span
					>
				{:else if look?.pulse}
					<span class="pulse pulse-{look.pulse}" title={look.reason}>
						<i class="pulse-dot" aria-hidden="true"></i>{PULSE_META[look.pulse].label}
					</span>
					<span>{look.reason}</span>
				{:else}
					<span>Updated {relativeDay(new Date(updatedAt).toISOString())}</span>
				{/if}
				{#if !workspace && projectState !== 'active'}
					<span>· {PROJECT_STATE_META[projectState].label}</span>
				{/if}
				{#if parent}<span class="part-of">· Part of {shortName(parent.name)}</span>{/if}
			</div>
			<div class="head-actions flex shrink-0 flex-wrap justify-end gap-2">
				{#if parent && canTakeOut}
					<button
						type="button"
						class="action take-out-wide"
						onclick={(event) => onTakeOut(event.currentTarget)}
					>
						Take out of {shortName(parent.name, 20)}
					</button>
				{/if}
				<button
					type="button"
					class="action bolt"
					onclick={() => panes?.openChat('project')}
					aria-pressed={chatOpen && chatScope === 'project' && !chatSession}
					title={workspace ? 'Workspace chat' : 'Chat about this project'}
					aria-label={workspace ? 'Open Workspace chat' : `Chat about ${project.name}`}
				>
					<img src="/brain-bolt.webp" alt="" class="h-6 w-6 rounded object-cover" />
				</button>
				{#if !workspace}
					<a
						{href}
						class="action open-full"
						onclick={onOpenFull}
						data-sveltekit-preload-data="hover"
					>
						<ArrowUpRight class="h-4 w-4" />
						<span class="hidden sm:inline">Open project</span>
						<span class="sr-only sm:hidden">Open project</span>
					</a>
				{/if}
				<button
					type="button"
					class="action quiet collapse-wide"
					onclick={onCollapse}
					aria-label="Collapse and go back to your Workspace"
				>
					<Minimize2 class="h-4 w-4" />
					<span class="hidden sm:inline">Collapse</span>
				</button>
			</div>
		</div>
		{#if !workspace}
			<div class="grid gap-0.5">
				<span class="text-xs text-muted-foreground">Next step</span>
				<p class="next max-w-[72ch] text-sm text-foreground">
					{nextStep || 'No next step yet'}
				</p>
			</div>
		{/if}
		{#if description && !workspace}
			<p class="line-clamp-3 max-w-[72ch] text-sm text-muted-foreground">
				{description}
			</p>
		{/if}
		{#if parent && canTakeOut}
			<button
				type="button"
				class="action take-out-narrow justify-self-start"
				onclick={(event) => onTakeOut(event.currentTarget)}
			>
				Take out of {shortName(parent.name, 24)}
			</button>
		{/if}
	</header>

	<div class="tabs" role="tablist" aria-label="What {project.name} holds">
		{#each tabs as item, index (item.key)}
			<button
				type="button"
				role="tab"
				id="desktop-tab-{item.key}"
				data-tab={item.key}
				aria-selected={tab === item.key}
				aria-controls="desktop-tabpanel"
				tabindex={tab === item.key ? 0 : -1}
				onclick={() => onTab(item.key)}
				onkeydown={(event) => tabKeydown(event, index)}
				onpointerenter={item.key === 'chats' ? chats.load : undefined}
			>
				{item.label}{#if item.count !== null}<span class="count">{item.count}</span>{/if}
			</button>
		{/each}
	</div>

	<ReaderPanes
		bind:this={panes}
		pageLink={false}
		bind:chatOpen
		bind:chatScope
		bind:chatSession
		projectId={project.id}
		projectName={project.name}
		{canWrite}
		{reader}
		{reloadKey}
		order={listOrder}
		known={(_, id) => !data || knownIds.has(id)}
		{titleOf}
		listAttrs={{
			id: 'desktop-tabpanel',
			role: 'tabpanel',
			'aria-labelledby': `desktop-tab-${tab}`
		}}
		{onOpenItem}
		{onCloseItem}
		{onChanged}
		onTaskState={taskStateChanged}
		{workspace}
	>
		{#snippet list()}
			<div class="body">
				{#if tab === 'inside'}
					{#if inside.length}
						<p class="hint">Drag one onto the dock to take it out or move it</p>
					{/if}
					{#each inside as child (child.id)}
						{@const cue =
							formatProjectResumeCue(child.next_step_short) ||
							formatProjectResumeCue(child.description)}
						<div
							{@attach staggerIn()}
							class="row {dropClass(`project:${child.id}`)}"
							class:lifted={lifted === `project:${child.id}`}
							data-drag-kind="project"
							data-drag-id={child.id}
							data-drop-kind="project"
							data-drop-id={child.id}
						>
							<GripVertical class="grip h-3.5 w-3.5" />
							<DesktopTile project={child} />
							<button
								type="button"
								class="min-w-0 text-left"
								draggable="false"
								onclick={() => onOpenProject(child.id)}
							>
								<span class="block truncate text-sm text-foreground"
									>{child.name}</span
								>
								<span class="block truncate text-xs text-muted-foreground">
									{cue || 'No next step yet'}
								</span>
							</button>
							<button
								type="button"
								class="mv"
								data-nodrag
								onclick={(event) => move(event, { kind: 'project', id: child.id })}
							>
								Move
							</button>
						</div>
					{/each}
					{#if inside.length}
						<div class="border-t border-border px-2 pt-3"><DesktopKey /></div>
					{/if}
					{#if !inside.length || lifted?.startsWith('project:')}
						<div class="empty-drop">
							Drag a project from the dock here to nest it in {shortName(
								project.name
							)}
						</div>
					{/if}
				{:else if tab === 'people'}
					<ProjectPeopleTab
						projectId={project.id}
						projectName={project.name}
						onOpenRecord={openItem}
					/>
				{:else if tab === 'chats'}
					{#if chats.status === 'error'}
						<div class="empty-drop grid justify-items-center gap-2" role="alert">
							<span>{chats.error}</span>
							<button type="button" class="action" onclick={chats.retry}>
								<RefreshCw class="h-4 w-4" /> Try again
							</button>
						</div>
					{:else if chats.status !== 'ready'}
						<div
							class="grid gap-2 px-2 py-1"
							aria-busy="true"
							aria-label="Loading chats"
						>
							{#each [0, 1, 2, 3] as index (index)}
								<div
									class="h-14 animate-pulse rounded-lg bg-muted motion-reduce:animate-none"
								></div>
							{/each}
						</div>
					{:else if chats.rows.length}
						{#each chats.rows as chat (chat.id)}
							{@render chatRow(chat)}
						{/each}
						{#if chats.hasMore}
							<div class="flex justify-start px-2 pt-2">
								<button
									type="button"
									class="action quiet"
									disabled={chats.loadingMore}
									onclick={chats.more}
								>
									{chats.loadingMore ? 'Loading…' : 'Show earlier chats'}
								</button>
							</div>
						{/if}
					{:else}
						<div class="empty-drop grid justify-items-center gap-2">
							<span
								>{workspace
									? 'No Workspace chats yet'
									: `No chats about ${shortName(project.name)} yet`}</span
							>
							<button
								type="button"
								class="action"
								onclick={() => panes?.openChat('project')}
							>
								Start one
							</button>
						</div>
					{/if}
				{:else if !data}
					{#if error}
						<div class="empty-drop grid justify-items-center gap-2" role="alert">
							<span>{error}</span>
							<button type="button" class="action" onclick={onRetry}>
								<RefreshCw class="h-4 w-4" /> Try again
							</button>
						</div>
					{:else}
						<div class="grid gap-2 px-2 py-1" aria-busy="true" aria-label="Loading">
							{#each [0, 1, 2, 3] as index (index)}
								<div
									class="h-9 animate-pulse rounded-lg bg-muted motion-reduce:animate-none"
								></div>
							{/each}
						</div>
					{/if}
				{:else if tab === 'docs'}
					{#if tree.length}
						{#if canWrite}
							<p class="hint">
								Drag a doc onto a project in the dock to move it with its nested
								docs
							</p>
						{/if}
						{@render docRows(tree, 0)}
						{#if canWrite}
							<div class="flex justify-start px-2 pb-1 pt-2">
								<button
									type="button"
									class="action quiet"
									onclick={() => (newTableOpen = true)}
								>
									<Table class="h-4 w-4" /> New table
								</button>
							</div>
						{/if}
					{:else}
						<div class="empty-drop grid justify-items-center gap-2">
							<span>No docs yet</span>
							{#if canWrite}
								<button
									type="button"
									class="action"
									onclick={() => (newTableOpen = true)}
								>
									<Table class="h-4 w-4" /> New table
								</button>
							{/if}
						</div>
					{/if}
				{:else if tab === 'tasks'}
					{#if tasks.length}
						<div class="px-2 pb-2 pt-1"><DesktopTaskMix mix={taskMix} /></div>
						{#if canWrite}
							<p class="hint">
								Drag a task onto a project in the dock to move it{SCHEDULED_TASK_MOVES_ENABLED
									? ''
									: '. Dated tasks stay put for now'}
							</p>
						{/if}
						{#each openTasks as task (task.id)}
							{@render taskRow(task)}
						{/each}
						{#if doneCount}
							<button
								type="button"
								class="mt-1 flex min-h-9 items-center gap-2 rounded-lg px-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground motion-reduce:transition-none"
								aria-expanded={showDone}
								onclick={() => (showDone = !showDone)}
							>
								<ChevronRight
									class="h-3.5 w-3.5 transition-transform motion-reduce:transition-none {showDone
										? 'rotate-90'
										: ''}"
								/>
								<span
									>Done{#key doneBump}<span
											class="ml-1 font-mono font-normal tabular-nums"
											class:bump={doneBump > 0}>{doneCount}</span
										>{/key}</span
								>
							</button>
							{#if showDone}
								{#each doneTasks as task (task.id)}
									{@render taskRow(task)}
								{/each}
							{/if}
						{/if}
					{:else}
						<div class="empty-drop">No tasks yet</div>
					{/if}
				{:else if goals.length}
					{#each goals as goal (goal.id)}
						{@const selected = reader?.kind === 'goal' && reader.id === goal.id}
						<div
							class="row"
							class:sel={selected}
							data-row-id={goal.id}
							out:slide={{ duration: prefersReducedMotion.current ? 0 : 160 }}
						>
							<span></span>
							<span class="glyph"><Target class="h-4 w-4" /></span>
							<button
								type="button"
								class="open truncate text-sm text-foreground"
								aria-current={selected ? 'true' : undefined}
								onclick={() => openItem('goal', goal.id)}
							>
								{goal.name}
							</button>
							<span class="chip">
								{goal.target_date
									? shortDate(goal.target_date)
									: stateWord(goal.state_key)}
							</span>
						</div>
					{/each}
				{:else}
					<div class="empty-drop">No goals yet</div>
				{/if}
			</div>
		{/snippet}
	</ReaderPanes>
</article>

{#if newTableOpen && canWrite}
	{#await import('$lib/components/tables/NewTableDialog.svelte') then { default: NewTableDialog }}
		<NewTableDialog
			projectId={project.id}
			onCreated={(table: LoadedTable) => {
				newTableOpen = false;
				onChanged();
				openItem('document', table.document.id);
			}}
			onClose={() => (newTableOpen = false)}
		/>
	{/await}
{/if}

{#snippet docRows(nodes: DocTreeNode[], depth: number)}
	{#each nodes as node (node.id)}
		{@const children = node.children ?? []}
		{@const expanded = openDocs.has(node.id)}
		{@const title = node.title || titles.get(node.id) || 'Untitled'}
		{@const pinned = data ? pinnedDocumentReason(data.project, node.id) : null}
		{@const movable = canWrite && !pinned}
		{@const selected = reader?.kind === 'document' && reader.id === node.id}
		<div
			{@attach staggerIn()}
			class="row"
			class:sel={selected}
			data-row-id={node.id}
			class:lifted={lifted === `document:${node.id}`}
			style:--depth={depth}
			data-drag-kind={movable ? 'document' : undefined}
			data-drag-id={movable ? node.id : undefined}
			data-drag-project={movable ? project.id : undefined}
		>
			{#if children.length}
				<button
					type="button"
					class="toggle"
					data-nodrag
					aria-expanded={expanded}
					aria-label="{expanded ? 'Collapse' : 'Expand'} {title}"
					onclick={() => toggleDoc(node.id)}
				>
					<ChevronRight class="h-3.5 w-3.5" />
				</button>
			{:else}
				<span></span>
			{/if}
			<span class="glyph">
				{#if tableDocIds.has(node.id)}<Table
						class="h-4 w-4"
					/>{:else if children.length}<FolderOpen class="h-4 w-4" />{:else}<FileText
						class="h-4 w-4"
					/>{/if}
			</span>
			<span class="min-w-0">
				<button
					type="button"
					class="open block max-w-full truncate text-sm text-foreground"
					draggable="false"
					aria-current={selected ? 'true' : undefined}
					onclick={() => openItem('document', node.id)}
				>
					{title}
				</button>
				{#if children.length}
					<span class="block text-xs text-muted-foreground">
						{countNodes(children)} nested
					</span>
				{/if}
			</span>
			{#if pinned}
				<span class="chip inline-flex items-center gap-1" title={pinned}>
					<Lock class="h-3.5 w-3.5" /> Stays
				</span>
			{:else if movable}
				<button
					type="button"
					class="mv"
					data-nodrag
					onclick={(event) =>
						move(event, { kind: 'document', id: node.id, projectId: project.id })}
				>
					Move
				</button>
			{:else}
				<span></span>
			{/if}
		</div>
		{#if children.length && expanded}
			{@render docRows(children, depth + 1)}
		{/if}
	{/each}
{/snippet}

{#snippet chatRow(chat: CardChat)}
	{@const selected = chatOpen && chatSession?.id === chat.id}
	{@const note = chatNote(chat)}
	<div {@attach staggerIn()} class="row talk" class:sel={selected} data-row-id={chat.id}>
		<span></span>
		<span class="glyph"><MessageSquare class="h-4 w-4" /></span>
		<button
			type="button"
			class="pick"
			aria-current={selected ? 'true' : undefined}
			onclick={() => panes?.resumeChat({ id: chat.id, title: chat.title })}
		>
			<span class="name line-clamp-2 text-sm text-foreground">{chat.title}</span>
			{#if chat.summary}
				<span class="gist line-clamp-2 text-xs text-muted-foreground">{chat.summary}</span>
			{/if}
			{#if note}
				<span class="note block truncate text-muted-foreground">{note}</span>
			{/if}
		</button>
		<span class="chip">{chatWhen(chat.last_activity_at)}</span>
	</div>
{/snippet}

{#snippet taskRow(task: DesktopCard['project']['tasks'][number])}
	{@const dated = isDatedTask(task)}
	{@const locked = dated && !SCHEDULED_TASK_MOVES_ENABLED}
	{@const movable = canWrite && !locked}
	{@const bucket = taskBucket(task, now)}
	{@const selected = reader?.kind === 'task' && reader.id === task.id}
	<div
		{@attach staggerIn()}
		class="row"
		class:sel={selected}
		data-row-id={task.id}
		out:slide={{ duration: prefersReducedMotion.current ? 0 : 160 }}
		class:lifted={lifted === `task:${task.id}`}
		data-drag-kind={movable ? 'task' : undefined}
		data-drag-id={movable ? task.id : undefined}
		data-drag-project={movable ? project.id : undefined}
	>
		<span></span>
		<span
			class="glyph bucket-{bucket}"
			class:checked={heldIn.has(task.id) && task.state_key === 'done'}
		>
			{#if task.state_key === 'done'}<CircleCheck
					class="h-4 w-4"
				/>{:else if task.state_key === 'in_progress'}<CircleDot
					class="h-4 w-4"
				/>{:else if task.state_key === 'blocked'}<CircleSlash
					class="h-4 w-4"
				/>{:else}<Circle class="h-4 w-4" />{/if}
		</span>
		<button
			type="button"
			class="open truncate text-sm {task.state_key === 'done'
				? 'text-muted-foreground line-through'
				: 'text-foreground'}"
			draggable="false"
			aria-current={selected ? 'true' : undefined}
			onclick={() => openItem('task', task.id)}>{task.title}</button
		>
		{#if dated || movable}
			<span class="tail">
				{#if dated}
					<span
						class="chip date-{bucket} inline-flex items-center gap-1"
						title={locked
							? `${bucket === 'overdue' ? 'Overdue. ' : ''}Dated tasks can't move yet: calendar moves are off.`
							: bucket === 'overdue'
								? 'Overdue'
								: undefined}
					>
						{#if locked}<Lock class="h-3.5 w-3.5" />{/if}
						{shortDate(
							task.due_at ?? task.start_at ?? '',
							task.due_at ? task.due_date : task.start_date,
							task.due_at ? 'end' : 'start'
						)}
					</span>
				{/if}
				{#if movable}
					<button
						type="button"
						class="mv"
						data-nodrag
						onclick={(event) =>
							move(event, { kind: 'task', id: task.id, projectId: project.id })}
					>
						Move
					</button>
				{/if}
			</span>
		{:else}
			<span></span>
		{/if}
	</div>
{/snippet}

<style>
	.card {
		display: flex;
		min-width: 0;
		flex-direction: column;
		border-radius: 16px;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
		box-shadow: var(--shadow-ink);
		animation: grow 180ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	/* Arriving in a zoom, the card is already whole in the picture the zoom grows. */
	:global(html[data-zooming]) .card {
		animation: none;
	}
	@media (min-width: 768px) {
		.card {
			max-height: calc(100dvh - 1.5rem);
		}
		/* A reader needs the room even when the list is short. */
		.card.reading {
			height: calc(100dvh - 1.5rem);
		}
		.card.reading .desc {
			display: none;
		}
		.card.reading .next {
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}
	}
	@keyframes grow {
		from {
			opacity: 0;
			transform: scale(0.985);
		}
		to {
			opacity: 1;
			transform: none;
		}
	}
	.card.drop-ok {
		outline: 2px dashed hsl(var(--accent));
		outline-offset: -2px;
		background: color-mix(in srgb, hsl(var(--accent)) 6%, hsl(var(--card)));
	}
	.crumb {
		color: hsl(var(--muted-foreground));
		text-decoration: underline;
		text-decoration-color: hsl(var(--border-strong));
		text-underline-offset: 3px;
	}
	.crumb {
		transition: color 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.crumb-here {
		display: inline-flex;
	}
	.crumb:hover {
		color: hsl(var(--foreground));
	}
	.action {
		display: inline-flex;
		min-height: 2.25rem;
		align-items: center;
		gap: 8px;
		border-radius: 8px;
		border: 1px solid hsl(var(--border-strong));
		background: hsl(var(--card));
		padding: 0 12px;
		font-size: 13px;
		font-weight: 500;
		color: hsl(var(--foreground));
		white-space: nowrap;
		transition:
			background-color 140ms cubic-bezier(0.22, 1, 0.36, 1),
			color 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.action:hover {
		background: hsl(var(--muted));
	}
	.action.bolt {
		width: 2.25rem;
		justify-content: center;
		padding: 0;
	}
	/* Header: tile | title | actions, with the status line under the title.
	   Phones give the status line the full card width so the title isn't
	   squeezed into a sliver beside the buttons. Visibility lives here, not in
	   Tailwind's hidden/sm: utilities — this file's unlayered .action display
	   would beat them. */
	.head {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		grid-template-areas:
			'tile title actions'
			'tile meta actions';
		column-gap: 12px;
		row-gap: 4px;
		align-items: start;
	}
	.head-tile {
		grid-area: tile;
	}
	.head-title {
		grid-area: title;
		min-width: 0;
	}
	.head-meta {
		grid-area: meta;
		min-width: 0;
	}
	.head-actions {
		grid-area: actions;
	}
	.take-out-narrow {
		display: none;
	}
	/* Phones: tile and buttons share the top row and the name gets the card's full width
	   below them, so a long name reads in two or three lines instead of a tall sliver. The
	   breadcrumb drops the name it would repeat. */
	@media (max-width: 639px) {
		.head {
			grid-template-areas:
				'tile . actions'
				'title title title'
				'meta meta meta';
			align-items: center;
			row-gap: 8px;
		}
		.head-title {
			font-size: 1.125rem;
			line-height: 1.4rem;
		}
		.crumb-here,
		.part-of {
			display: none;
		}
		.take-out-wide,
		.collapse-wide {
			display: none;
		}
		.take-out-narrow {
			display: inline-flex;
		}
		.action.open-full {
			width: 2.25rem;
			justify-content: center;
			padding: 0;
		}
	}
	.action.quiet {
		border-color: transparent;
		background: none;
		color: hsl(var(--muted-foreground));
	}
	.action.quiet:hover {
		color: hsl(var(--foreground));
		background: hsl(var(--muted));
	}
	.tabs {
		display: flex;
		flex: none;
		gap: 4px;
		overflow-x: auto;
		border-bottom: 1px solid hsl(var(--border));
		padding: 0 12px;
		scrollbar-width: none;
	}
	.tabs button {
		margin-bottom: -1px;
		border-bottom: 2px solid transparent;
		padding: 10px 8px;
		font-size: 14px;
		font-weight: 500;
		white-space: nowrap;
		color: hsl(var(--muted-foreground));
		transition:
			color 140ms cubic-bezier(0.22, 1, 0.36, 1),
			border-color 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.tabs button:hover {
		color: hsl(var(--foreground));
	}
	.tabs button[aria-selected='true'] {
		border-bottom-color: hsl(var(--accent));
		color: hsl(var(--foreground));
	}
	.tabs button:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}
	.count {
		margin-left: 4px;
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 12px;
		font-weight: 400;
		font-variant-numeric: tabular-nums;
		color: hsl(var(--muted-foreground));
	}
	.body {
		display: grid;
		align-content: start;
		gap: 2px;
		min-height: 12rem;
		padding: 8px 8px 16px;
	}
	.hint {
		padding: 4px 8px 8px;
		font-size: 12px;
		color: hsl(var(--muted-foreground));
	}
	/* Touch screens move things with each row's Move button; the drag tips don't apply. */
	@media (hover: none), (pointer: coarse) {
		.hint {
			display: none;
		}
	}
	.row {
		display: grid;
		grid-template-columns: 24px auto minmax(0, 1fr) auto;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		padding: 4px 8px;
		padding-left: calc(8px + var(--depth, 0) * 20px);
		border-radius: 8px;
		-webkit-user-select: none;
		user-select: none;
		-webkit-touch-callout: none;
		touch-action: pan-y;
		transition:
			background-color 140ms cubic-bezier(0.22, 1, 0.36, 1),
			opacity 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.row:hover {
		background: hsl(var(--muted));
	}
	.row.sel {
		background: hsl(var(--accent) / 0.12);
	}
	.row.sel .open {
		color: hsl(var(--accent));
		font-weight: 500;
	}
	.row[data-drag-kind] {
		cursor: grab;
	}
	.row :global(.grip) {
		color: hsl(var(--border-strong));
		opacity: 0;
		justify-self: center;
		transition: opacity 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.row:hover :global(.grip),
	.row:focus-within :global(.grip) {
		opacity: 1;
	}
	.row.drop-ok {
		background: hsl(var(--accent) / 0.14);
		box-shadow: inset 0 0 0 2px hsl(var(--accent));
	}
	.row.drop-no,
	.lifted {
		opacity: 0.4;
	}
	/* A row's title opens it; the rest of the row is the drag handle. */
	.open {
		cursor: pointer;
		text-align: left;
		text-underline-offset: 3px;
	}
	/* Done tasks keep their strike-through. */
	.open:not(.line-through):hover {
		text-decoration-line: underline;
		text-decoration-color: hsl(var(--border-strong));
	}
	.open:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
		border-radius: 4px;
	}
	/* A chat row runs a few lines and opens from anywhere on it. */
	.row.talk {
		position: relative;
		align-items: start;
		padding-top: 8px;
		padding-bottom: 8px;
	}
	.pick {
		display: grid;
		min-width: 0;
		gap: 2px;
		text-align: left;
	}
	.pick::after {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: 8px;
	}
	.pick:focus-visible {
		outline: none;
	}
	.pick:focus-visible::after {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}
	.row.sel .pick .name {
		color: hsl(var(--accent));
		font-weight: 500;
	}
	.gist,
	.note {
		max-width: 76ch;
	}
	/* Phones give the words the column the other lists keep for a fold arrow. */
	@media (max-width: 767px) {
		.row.talk {
			grid-template-columns: auto minmax(0, 1fr) auto;
		}
		.row.talk > span:first-child {
			display: none;
		}
	}
	.note {
		font-size: 12px;
	}
	.glyph {
		display: grid;
		place-items: center;
		width: 28px;
		height: 28px;
		color: hsl(var(--muted-foreground));
	}
	/* Checked off while reading: the check pops in; the Done count ticks up beside it. */
	.glyph.checked {
		color: hsl(var(--success));
		animation: check-pop 260ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.bump {
		display: inline-block;
		animation: count-bump 420ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	@keyframes check-pop {
		from {
			transform: scale(0.6);
			opacity: 0.4;
		}
	}
	@keyframes count-bump {
		30% {
			transform: translateY(-3px);
			color: hsl(var(--foreground));
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.glyph.checked,
		.bump {
			animation: none;
		}
	}
	/* Task colors match the tile's T bar (desktop-colors.css). */
	.bucket-overdue {
		color: hsl(var(--desk-overdue));
	}
	.bucket-in_progress {
		color: hsl(var(--desk-in-progress));
	}
	.bucket-scheduled {
		color: hsl(var(--desk-scheduled));
	}
	/* Only an overdue date keeps its color; the glyph already says the rest. */
	.chip.date-overdue {
		color: hsl(var(--desk-overdue));
	}
	/* The pulse is quiet text behind a dot in the tile's frame color. */
	.pulse {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		color: hsl(var(--foreground));
	}
	.pulse-dot {
		width: 8px;
		height: 8px;
		border-radius: 99px;
		background: hsl(var(--c));
	}
	.pulse-moving {
		--c: var(--desk-moving);
	}
	.pulse-shaping {
		--c: var(--desk-shaping);
	}
	.pulse-quiet {
		--c: var(--desk-quiet);
	}
	.pulse-parked {
		--c: var(--desk-parked);
	}
	.toggle {
		display: grid;
		place-items: center;
		width: 24px;
		height: 24px;
		border-radius: 6px;
		color: hsl(var(--muted-foreground));
		transition:
			background-color 140ms cubic-bezier(0.22, 1, 0.36, 1),
			color 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.toggle:hover {
		background: hsl(var(--border));
		color: hsl(var(--foreground));
	}
	.toggle :global(svg) {
		transition: transform 160ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.toggle[aria-expanded='true'] :global(svg) {
		transform: rotate(90deg);
	}
	/* Dates and states read as quiet meta, not boxed chips. */
	.tail {
		display: inline-flex;
		align-items: center;
		gap: 8px;
	}
	.chip {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 12px;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		color: hsl(var(--muted-foreground));
	}
	.mv {
		border-radius: 8px;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--card));
		padding: 4px 8px;
		font-size: 12px;
		color: hsl(var(--muted-foreground));
		opacity: 0;
		transition:
			opacity 140ms cubic-bezier(0.22, 1, 0.36, 1),
			border-color 140ms cubic-bezier(0.22, 1, 0.36, 1),
			color 140ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.row:hover .mv,
	.row:focus-within .mv,
	.mv:focus-visible {
		opacity: 1;
	}
	.mv:hover {
		border-color: hsl(var(--border-strong));
		color: hsl(var(--foreground));
	}
	@media (hover: none) {
		.mv,
		.row :global(.grip) {
			opacity: 1;
		}
	}
	.empty-drop {
		margin: 8px 4px;
		padding: 24px 16px;
		border-radius: 8px;
		border: 1px dashed hsl(var(--border-strong));
		text-align: center;
		font-size: 13px;
		color: hsl(var(--muted-foreground));
	}
	@media (prefers-reduced-motion: reduce) {
		.card {
			animation: none;
		}
		.row,
		.action,
		.crumb,
		.tabs button,
		.toggle,
		.mv,
		.toggle :global(svg),
		.row :global(.grip) {
			transition: none;
		}
	}
</style>
