<!-- apps/web/src/lib/components/projects/desktop/DesktopReader.svelte -->
<!--
	The card's reader: one doc, task, goal, plan or milestone, read and edited in place. Facts
	(state, priority, dates) change in one click from their chips. The pencil (E)
	makes the title and the body or description editable, autosaved (docs with
	the doc modal's conflict check). "All details" opens the full editor for the
	rest (assignees, repeats, links, comments). Archive, beside the state (a
	goal, plan or milestone: deletes), has Undo, and the reader moves to the next item. The header carries
	Prev/Next and the depth toggles (list, focus, full page). On phones the same
	actions sit in a thumb bar, and the handle (data-sheet-drag) drags the sheet.
	A task lists the docs made for it, which open here too.
-->
<script lang="ts">
	import { appHomeHref } from '$lib/config/app-home';
	import { tick, untrack, type Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import {
		ArrowUpRight,
		ChevronDown,
		ChevronLeft,
		ChevronRight,
		ChevronUp,
		Circle,
		CircleCheck,
		Diamond,
		CircleDot,
		CircleSlash,
		Edit3,
		Eye,
		FilePlus,
		FileText,
		FolderKanban,
		ListTree,
		Maximize2,
		Minimize2,
		PanelLeftClose,
		PanelLeftOpen,
		PanelRightOpen,
		Pencil,
		RefreshCw,
		Share2,
		Table2 as Table,
		Target,
		Trash2,
		FolderInput,
		X
	} from '$lib/icons/lucide';
	import { prefersReducedMotion } from 'svelte/motion';
	import { toastService } from '$lib/stores/toast.store';
	import {
		getProseClasses,
		renderDocumentMarkdown,
		renderMarkdown,
		renderTaskMarkdown
	} from '$lib/utils/markdown';
	import { isTableTypeKey } from '@buildos/shared-agent-ops/tables';
	import {
		documentEmbeds,
		type MakeLiveTableClick
	} from '$lib/components/table-surfaces/document-embeds';
	import { tableEmbedInsertion } from '$lib/components/table-surfaces/table-surface-utils';
	import { fetchEntityModalData } from '$lib/components/project/entity-modal-data';
	import TaskEntityPopover from '$lib/components/task-entities/TaskEntityPopover.svelte';
	import TaskKeyDetails from '$lib/components/task-entities/TaskKeyDetails.svelte';
	import LinkedEntities from '$lib/components/ontology/linked-entities/LinkedEntities.svelte';
	import EntityRemoveConfirm from '$lib/components/ontology/EntityRemoveConfirm.svelte';
	import TaskMentionText from '$lib/components/task-entities/TaskMentionText.svelte';
	import { entityMentions, placeTags } from '$lib/components/task-entities/entity-mentions';
	import { TaskEntities } from '$lib/components/task-entities/task-entities.svelte';
	import RecordKnowledgePopover from '$lib/components/knowledge/RecordKnowledgePopover.svelte';
	import { RecordKnowledgeMentions } from '$lib/components/knowledge/record-knowledge-mentions.svelte';
	import ReaderChip from './ReaderChip.svelte';
	import IconButton from '$lib/components/ui/IconButton.svelte';
	import './desktop-colors.css';
	import './desktop-card.css';
	import {
		DATE_PRESETS,
		DOC_STATES,
		GOAL_PRIORITIES,
		GOAL_STATES,
		MILESTONE_STATES,
		PLAN_STATES,
		TASK_PRIORITIES,
		dayOf,
		optimisticTimestamp,
		optionLabel,
		presetDay,
		removalFor,
		taskPriorityLabel,
		valueForDay
	} from './reader-edit';
	import { removeWithUndo } from './reader-removals.svelte';
	import { isTaskDuePast, taskDateForDisplay } from '$lib/utils/date-only-semantics';
	import {
		KIND_WORD,
		TASK_STATES,
		neighbors,
		type ReaderItem,
		type ReaderLayout,
		type SheetDetent
	} from './reader-model';

	type DocData = {
		id: string;
		title: string;
		content: string | null;
		description?: string | null;
		state_key: string;
		type_key?: string | null;
		updated_at: string;
		created_at?: string;
	};
	type TaskData = {
		id: string;
		title: string;
		description: string | null;
		state_key: string;
		priority: number | null;
		due_at: string | null;
		start_at: string | null;
		/** Plain dates (no time), the day every teammate sees. */
		due_date?: string | null;
		start_date?: string | null;
		updated_at: string;
		created_at?: string;
		completed_at?: string | null;
		props?: Record<string, unknown> | null;
		assignees?: { actor_id?: string | null; name?: string | null; email?: string | null }[];
	};
	type GoalData = {
		id: string;
		name: string;
		description: string | null;
		state_key: string;
		target_date: string | null;
		props?: { priority?: string | null; description?: string | null } | null;
		updated_at: string;
		created_at?: string;
	};
	type PlanData = {
		id: string;
		name: string;
		description: string | null;
		/** The plan's longer write-up ("plan details"), edited in All details. */
		plan: string | null;
		state_key: string;
		/** Plan dates live in props. */
		props?: {
			start_date?: string | null;
			end_date?: string | null;
			description?: string | null;
			plan?: string | null;
		} | null;
		updated_at: string;
		created_at?: string;
	};
	type MilestoneData = {
		id: string;
		title: string;
		description: string | null;
		state_key: string;
		due_at: string | null;
		due_date?: string | null;
		props?: { description?: string | null } | null;
		updated_at: string | null;
		created_at?: string;
		completed_at?: string | null;
	};
	/** A doc made for the task, as listed under it (it opens here). */
	type TaskDocSummary = { id: string; title: string; state_key: string };
	type Loaded = {
		key: string;
		doc?: DocData;
		task?: TaskData;
		goal?: GoalData;
		plan?: PlanData;
		milestone?: MilestoneData;
		/** Read with the task, in the same request. */
		taskDocs: TaskDocSummary[];
		revision: string | null;
	};

	let {
		item,
		projectId,
		canWrite,
		order,
		fallbackTitle,
		layout,
		listShown,
		canShowList = true,
		chatOn,
		phone,
		detent = 'peek',
		reloadKey = 0,
		seed = null,
		pageLink = true,
		onMove,
		onClose,
		onStep,
		onOpen,
		onToggleFocus,
		onToggleList,
		onChat,
		onChanged,
		onDetent,
		onTableShown,
		projectName = null,
		onTaskState
	}: {
		item: ReaderItem;
		projectId: string;
		canWrite: boolean;
		/** Ids of this item's kind in the card's order, for Prev/Next. */
		order: readonly string[];
		/** The list's title for the item, shown while it loads. */
		fallbackTitle: string;
		layout: ReaderLayout;
		listShown: boolean;
		/** False where there is no list to bring back (the reader always reads across). */
		canShowList?: boolean;
		chatOn: boolean;
		phone: boolean;
		detent?: SheetDetent;
		/** Bumped when something else (chat, a move) may have changed the item. */
		reloadKey?: number;
		/** The item's first read, already made by the page (its own route). */
		seed?: Record<string, unknown> | null;
		/** False on the item's own page: there is no fuller page to open. */
		pageLink?: boolean;
		onClose: () => void;
		onStep: (id: string) => void;
		/** Open another item here (a doc made for the open task). */
		onOpen?: (item: ReaderItem) => void;
		onToggleFocus: () => void;
		onToggleList: () => void;
		onChat: () => void;
		/** A task or goal changed: the card list and tiles should catch up. */
		onChanged: () => void;
		onDetent?: (detent: SheetDetent) => void;
		/** A table opened: the card gives it the full width (Focus) for this item. */
		onTableShown?: (id: string) => void;
		/** Shown (and linked) in the header where items from many projects are read (Today). */
		projectName?: string | null;
		/** A host that tracks task state itself hears it here instead of through onChanged. */
		onTaskState?: (id: string, state: string, previous: string) => void;
		/** Docs and tasks: "Move" to another project (the desktop's picker, with Undo). */
		onMove?: (item: { kind: 'document' | 'task'; id: string }, anchor: HTMLElement) => void;
	} = $props();

	const word = $derived(KIND_WORD[item.kind]);
	const key = $derived(`${item.kind}:${item.id}`);
	const near = $derived(neighbors(order, item.id));
	const prose = getProseClasses('sm');

	// ---------- Loading ----------

	function fromPayload(k: string, data: Record<string, any>): Loaded {
		return {
			key: k,
			doc: data.document,
			task: data.task,
			goal: data.goal,
			plan: data.plan,
			milestone: data.milestone,
			taskDocs: Array.isArray(data.task_documents) ? data.task_documents : [],
			revision: data.editor_revision ?? null
		};
	}

	let loaded = $state<Loaded | null>(untrack(() => (seed ? fromPayload(key, seed) : null)));
	// The seeded item skips its first read; a reload still reads it fresh.
	let seededKey: string | null = untrack(() => (seed ? key : null));
	let loadError = $state('');
	let reloadTick = $state(0);
	// Bumped when a new task doc is made, so the Connected list shows it.
	let linksTick = $state(0);
	const current = $derived(loaded?.key === key ? loaded : null);

	$effect(() => {
		const k = key;
		const { kind, id } = item;
		void reloadKey;
		void reloadTick;
		if (seededKey === k) {
			seededKey = null;
			return;
		}
		seededKey = null;
		// An open editor keeps its text; it saves against the version it opened.
		if (untrack(() => (editing || titleEditing) && loaded?.key === k)) return;
		const controller = new AbortController();
		loadError = '';
		// The task's key details are read alongside it, not after it.
		if (kind === 'task') taskEntities.prefetch(id);
		fetchEntityModalData(kind, id, controller.signal, { withTaskDocuments: true })
			.then(async (response) => {
				const payload = await response.json().catch(() => null);
				if (!response.ok) throw new Error(payload?.error || `Could not load this ${word}.`);
				loaded = fromPayload(k, payload?.data ?? {});
			})
			.catch((cause) => {
				if (controller.signal.aborted) return;
				loadError = cause instanceof Error ? cause.message : `Could not load this ${word}.`;
			});
		return () => controller.abort();
	});

	const title = $derived(
		current?.doc?.title ??
			current?.task?.title ??
			current?.goal?.name ??
			current?.plan?.name ??
			current?.milestone?.title ??
			fallbackTitle
	);
	// People, organizations and places in the task's words open a card; key details sit on top.
	const taskEntities = new TaskEntities(() => ({
		taskId: current?.task?.id ?? null,
		title: current?.task?.title ?? '',
		description: current?.task?.description ?? null
	}));
	// People, organizations and places a doc was filed under in your knowledge open their card.
	const docKnowledge = new RecordKnowledgeMentions(() => ({
		kind: 'document',
		id: current?.doc?.id ?? null
	}));
	// Every place a person or org is tagged in the task's description (tasker 167); names the
	// knowledge graph doesn't have yet keep the task card on their first mention.
	const taskKnowledge = new RecordKnowledgeMentions(() => ({
		kind: 'task',
		id: current?.task?.id ?? null,
		text: `${current?.task?.title ?? ''}\n\n${current?.task?.description ?? ''}`
	}));
	const taskDescriptionTags = $derived(taskKnowledge.tagsFor('description'));
	const taskCardTargets = $derived.by(() => {
		const tagged = new Set(taskDescriptionTags.map((tag) => tag.id));
		if (!tagged.size) return taskEntities.targets;
		return taskEntities.targets.filter(
			(target) => !tagged.has(taskEntities.knowledge[target.id] ?? '')
		);
	});
	// Tagged names underlined while editing; CodeMirror carries them through the edits.
	const editorHighlights = $derived.by(() => {
		if (!editing) return undefined;
		const tags = current?.doc ? docKnowledge.tagsFor('content') : taskDescriptionTags;
		const text = untrack(() => draft);
		return placeTags(text, tags)
			.filter((place) => !place.tag.removed)
			.map((place) => ({
				from: place.start,
				to: place.end,
				title: `Tagged: ${place.tag.label}`
			}));
	});

	// ---------- Tables ----------

	// A table is a document whose body is a grid; it never opens the text editor.
	const isTable = $derived(Boolean(current?.doc && isTableTypeKey(current.doc.type_key)));
	type WorkspaceComponent = typeof import('$lib/components/tables/TableWorkspace.svelte').default;
	let Workspace = $state<WorkspaceComponent | null>(null);
	let tableShownKey = '';

	$effect(() => {
		if (!isTable) return;
		const k = key;
		untrack(() => {
			if (tableShownKey === k) return;
			tableShownKey = k;
			if (phone) onDetent?.('full');
			else onTableShown?.(item.id);
		});
		if (!Workspace) {
			void import('$lib/components/tables/TableWorkspace.svelte').then(
				(module) => (Workspace = module.default)
			);
		}
	});

	function askAboutTable() {
		if (!chatOn) onChat();
	}

	// "Make live table" on a markdown table in a doc being read.
	let liftingTable = false;
	async function handleMakeLiveTable(click: MakeLiveTableClick) {
		const doc = current?.doc;
		const k = key;
		if (!doc || !canWrite || liftingTable || editing) return;
		liftingTable = true;
		click.button.disabled = true;
		click.button.textContent = 'Making table…';
		try {
			const { makeLiveTable } = await import(
				'$lib/components/table-surfaces/make-live-table'
			);
			const result = await makeLiveTable({
				projectId,
				documentId: doc.id,
				documentTitle: doc.title,
				content: doc.content ?? '',
				renderedIndex: click.renderedIndex,
				renderedHeaders: click.renderedHeaders
			});
			const payload: Record<string, unknown> = {
				content: result.content,
				expected_updated_at: doc.updated_at
			};
			if (current?.revision) payload.expected_editor_revision = current.revision;
			const response = await fetch(`/api/onto/documents/${doc.id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(payload)
			});
			const saved = await response.json().catch(() => null);
			if (!response.ok) {
				throw new Error(
					response.status === 409
						? 'The table was made, but this doc changed somewhere else, so it still shows the old text. Reload and replace it with the embed.'
						: saved?.error || 'The table was made, but this doc could not be updated.'
				);
			}
			const next = saved?.data?.document as Partial<DocData> | undefined;
			if (loaded?.key === k && loaded.doc) {
				loaded = {
					...loaded,
					doc: { ...loaded.doc, ...next, content: result.content },
					revision: saved?.data?.editor_revision ?? null
				};
			}
			toastService.success('Live table made. It sits under this doc.');
			onChanged();
		} catch (cause) {
			toastService.error(
				cause instanceof Error ? cause.message : 'Could not make the table.'
			);
			click.button.disabled = false;
			click.button.textContent = 'Make live table';
		} finally {
			liftingTable = false;
		}
	}

	// The editor's "Table" button: pick a table and embed it at the cursor.
	let tablePickerOpen = $state(false);
	let editorApi = $state<{ insertAtCursor: (markdown: string) => Promise<void> } | null>(null);
	function insertTableEmbed(table: { id: string }) {
		tablePickerOpen = false;
		void editorApi?.insertAtCursor(tableEmbedInsertion(table.id));
	}

	// ---------- Editing ----------

	// The pencil (E) makes the open item's words editable in place: its title,
	// and a doc's body or a task's, goal's, plan's or milestone's description. Edits autosave; a doc
	// saves against the version it opened (the doc modal's conflict check).
	type SaveState = 'saved' | 'unsaved' | 'saving' | 'conflict' | 'error';
	type PendingSave = {
		kind: ReaderItem['kind'];
		id: string;
		title: string;
		body: string;
		overwrite: boolean;
	};
	const ENDPOINT: Record<ReaderItem['kind'], string> = {
		document: 'documents',
		task: 'tasks',
		goal: 'goals',
		plan: 'plans',
		milestone: 'milestones'
	};
	let editing = $state(false);
	let editingKey = '';
	let draft = $state('');
	let titleDraft = $state('');
	// What the server last took, so a save sends only what changed.
	let savedTitle = '';
	let savedBody = '';
	let saveState = $state<SaveState>('saved');
	let serverUpdatedAt: string | null = null;
	let serverRevision: string | null = null;
	let saveTimer: ReturnType<typeof setTimeout> | null = null;
	let pendingSave: PendingSave | null = null;
	let inFlight = false;
	const SAVE_DEBOUNCE_MS = 1500;

	type EditorComponent = typeof import('$lib/components/ui/RichMarkdownEditor.svelte').default;
	let Editor = $state<EditorComponent | null>(null);

	const canEdit = $derived(canWrite && Boolean(current) && !isTable);

	function goalDescription(goal: GoalData): string {
		return goal.description ?? goal.props?.description ?? '';
	}
	function planDescription(plan: PlanData): string {
		return plan.description ?? plan.props?.description ?? '';
	}
	function milestoneDescription(milestone: MilestoneData): string {
		return milestone.description ?? milestone.props?.description ?? '';
	}

	// Two edits, apart: the title (its pencil, in the header) and the body or
	// description (the Edit tab on the text). One session and one save path
	// serve both, so a save sends only what changed.
	let titleEditing = $state(false);
	let titleInput = $state<HTMLInputElement | null>(null);

	/** Open a session on the open item, or join the one already open. */
	function beginSession(): boolean {
		if (editing || titleEditing) return editingKey === key;
		const open = current;
		if (!open || !canWrite || isTable) return false;
		if (open.doc) {
			draft = open.doc.content ?? '';
			titleDraft = open.doc.title ?? '';
			serverUpdatedAt = open.doc.updated_at;
			serverRevision = open.revision ?? null;
		} else if (open.task) {
			draft = open.task.description ?? '';
			titleDraft = open.task.title ?? '';
		} else if (open.goal) {
			draft = goalDescription(open.goal);
			titleDraft = open.goal.name ?? '';
		} else if (open.plan) {
			draft = planDescription(open.plan);
			titleDraft = open.plan.name ?? '';
		} else if (open.milestone) {
			draft = milestoneDescription(open.milestone);
			titleDraft = open.milestone.title ?? '';
		} else {
			return false;
		}
		savedTitle = titleDraft;
		savedBody = draft;
		saveState = 'saved';
		editingKey = key;
		return true;
	}

	function endSessionIfIdle() {
		if (!editing && !titleEditing) editingKey = '';
	}

	// The editor's code loads when the pointer reaches Edit, so the switch is instant.
	function preloadEditor() {
		if (!Editor) {
			void import('$lib/components/ui/RichMarkdownEditor.svelte').then(
				(module) => (Editor ??= module.default)
			);
		}
	}

	/** The text's Edit tab (or E): the body or description becomes the editor. */
	async function startEdit() {
		if (editing || !beginSession()) return;
		editing = true;
		if (phone) onDetent?.('full');
		Editor ??= (await import('$lib/components/ui/RichMarkdownEditor.svelte')).default;
	}

	function scheduleSave() {
		if (!(editing || titleEditing) || saveState === 'conflict') return;
		saveState = 'unsaved';
		pendingSave = {
			kind: item.kind,
			id: item.id,
			title: titleDraft,
			body: draft,
			overwrite: false
		};
		if (saveTimer) clearTimeout(saveTimer);
		saveTimer = setTimeout(() => void flush(), SAVE_DEBOUNCE_MS);
	}

	async function flush() {
		if (saveTimer) clearTimeout(saveTimer);
		saveTimer = null;
		if (inFlight) {
			saveTimer = setTimeout(() => void flush(), 400);
			return;
		}
		const next = pendingSave;
		pendingSave = null;
		if (!next) return;
		const isDoc = next.kind === 'document';
		const nextKey = `${next.kind}:${next.id}`;
		// A title can't be emptied here; an empty one keeps the last saved title.
		const title = next.title.trim();
		const titleChanged = Boolean(title) && title !== savedTitle.trim();
		const bodyChanged = next.overwrite || next.body !== savedBody;
		const payload: Record<string, unknown> = {};
		if (titleChanged)
			payload[next.kind === 'goal' || next.kind === 'plan' ? 'name' : 'title'] = title;
		if (bodyChanged) payload[isDoc ? 'content' : 'description'] = next.body;
		if (!titleChanged && !bodyChanged) {
			saveState = 'saved';
			return;
		}
		if (isDoc && !next.overwrite && serverUpdatedAt) {
			payload.expected_updated_at = serverUpdatedAt;
			if (serverRevision) payload.expected_editor_revision = serverRevision;
		}
		inFlight = true;
		saveState = 'saving';
		try {
			const response = await fetch(`/api/onto/${ENDPOINT[next.kind]}/${next.id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(payload)
			});
			const result = await response.json().catch(() => null);
			if (isDoc && response.status === 409) {
				saveState = 'conflict';
				return;
			}
			if (!response.ok) {
				throw new Error(result?.error || `Could not save this ${KIND_WORD[next.kind]}.`);
			}
			const stillEditing = editingKey === nextKey;
			if (stillEditing) {
				if (titleChanged) savedTitle = title;
				if (bodyChanged) savedBody = next.body;
			}
			if (isDoc && stillEditing) {
				const doc = result?.data?.document as Partial<DocData> | undefined;
				if (doc?.updated_at) serverUpdatedAt = doc.updated_at;
				serverRevision = result?.data?.editor_revision ?? null;
			}
			mergeSaved(nextKey, result?.data, {
				title: titleChanged ? title : undefined,
				body: bodyChanged ? next.body : undefined
			});
			saveState = pendingSave ? 'unsaved' : 'saved';
			// A new title shows in the list too.
			if (titleChanged) onChanged();
		} catch (cause) {
			saveState = 'error';
			toastService.error(
				cause instanceof Error
					? cause.message
					: `Could not save this ${KIND_WORD[next.kind]}.`
			);
		} finally {
			inFlight = false;
		}
	}

	/** Fold a save into what the reader shows (the server's row, then what was sent). */
	function mergeSaved(
		k: string,
		data: Record<string, any> | null | undefined,
		sent: { title?: string; body?: string }
	) {
		if (loaded?.key !== k) return;
		if (loaded.doc) {
			loaded = {
				...loaded,
				doc: {
					...loaded.doc,
					...(data?.document ?? {}),
					...(sent.title !== undefined ? { title: sent.title } : {}),
					...(sent.body !== undefined ? { content: sent.body } : {})
				},
				revision: data?.editor_revision ?? null
			};
		} else if (loaded.task) {
			loaded = {
				...loaded,
				task: {
					...loaded.task,
					...(data?.task ?? {}),
					...(sent.title !== undefined ? { title: sent.title } : {}),
					...(sent.body !== undefined ? { description: sent.body } : {})
				}
			};
		} else if (loaded.goal) {
			loaded = {
				...loaded,
				goal: {
					...loaded.goal,
					...(data?.goal ?? {}),
					...(sent.title !== undefined ? { name: sent.title } : {}),
					...(sent.body !== undefined ? { description: sent.body } : {})
				}
			};
		} else if (loaded.plan) {
			loaded = {
				...loaded,
				plan: {
					...loaded.plan,
					...(data?.plan ?? {}),
					...(sent.title !== undefined ? { name: sent.title } : {}),
					...(sent.body !== undefined ? { description: sent.body } : {})
				}
			};
		} else if (loaded.milestone) {
			loaded = {
				...loaded,
				milestone: {
					...loaded.milestone,
					...(data?.milestone ?? {}),
					...(sent.title !== undefined ? { title: sent.title } : {}),
					...(sent.body !== undefined ? { description: sent.body } : {})
				}
			};
		}
	}

	/** Back to Preview: save, then show the text as it reads. */
	async function finishEdit() {
		await flush();
		if (saveState === 'conflict' || saveState === 'error') return;
		editing = false;
		endSessionIfIdle();
	}

	/** The title's pencil: only the title becomes editable. */
	async function startTitleEdit() {
		if (titleEditing || !beginSession()) return;
		titleEditing = true;
		await tick();
		titleInput?.focus();
		titleInput?.select();
	}

	async function finishTitleEdit() {
		if (!titleEditing) return;
		titleEditing = false;
		await flush();
		endSessionIfIdle();
	}

	function cancelTitleEdit() {
		titleDraft = savedTitle;
		titleEditing = false;
		if (pendingSave) pendingSave = { ...pendingSave, title: savedTitle };
		endSessionIfIdle();
	}

	function keepMine() {
		pendingSave = {
			kind: item.kind,
			id: item.id,
			title: titleDraft,
			body: draft,
			overwrite: true
		};
		saveState = 'unsaved';
		void flush();
	}

	function takeLatest() {
		pendingSave = null;
		editing = false;
		titleEditing = false;
		editingKey = '';
		saveState = 'saved';
		reloadTick += 1;
	}

	function titleKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter') {
			event.preventDefault();
			void finishTitleEdit();
		} else if (event.key === 'Escape') {
			// Esc here only cancels the rename; the reader stays open.
			event.preventDefault();
			event.stopPropagation();
			cancelTitleEdit();
		}
	}

	// Moving to another item saves the open edit first.
	$effect(() => {
		const k = key;
		untrack(() => {
			if ((editing || titleEditing) && editingKey && editingKey !== k) {
				void flush();
				editing = false;
				titleEditing = false;
				editingKey = '';
			}
		});
	});

	const SAVE_LABEL: Record<SaveState, string> = {
		saved: 'Saved',
		unsaved: 'Unsaved changes',
		saving: 'Saving…',
		conflict: 'Not saved',
		error: 'Not saved'
	};

	// ---------- Facts: one click, no edit mode ----------

	let taskBusy = $state(false);
	// The full editors stay one click away ("All details") for what the reader
	// doesn't carry: assignees, repeats, tags, links, comments, activity.
	// 'task-doc' starts a doc for the open task.
	let detailEditor = $state<ReaderItem['kind'] | 'task-doc' | null>(null);
	// The Share window, for the document it was opened on (stepping to another item closes it).
	let sharingDocumentId = $state<string | null>(null);
	const shareableDocument = $derived(
		item.kind === 'document' && current?.doc && !isTable && current.doc.state_key !== 'archived'
			? current.doc
			: null
	);

	async function openDetails() {
		if (titleEditing) await finishTitleEdit();
		if (editing) await finishEdit();
		if (editing) return;
		detailEditor = item.kind;
	}

	// The docs made for a task (its old Workspace tab) come with the task's read.

	type EntitySlot = 'doc' | 'task' | 'goal' | 'plan' | 'milestone';
	const SLOT: Record<ReaderItem['kind'], EntitySlot> = {
		document: 'doc',
		task: 'task',
		goal: 'goal',
		plan: 'plan',
		milestone: 'milestone'
	};

	/**
	 * Change a few fields now and save them behind the scenes: `shown` is how
	 * the change reads until the server answers with its own values.
	 */
	async function patchFacts(fields: Record<string, unknown>, shown: Record<string, unknown>) {
		const open = current;
		if (!open || !canWrite) return;
		const { kind, id } = item;
		const k = key;
		const slot = SLOT[kind];
		const before = open[slot] as Record<string, unknown> | undefined;
		if (!before) return;
		const keys = Object.keys(shown);
		const apply = (patch: Record<string, unknown>) => {
			if (loaded?.key !== k) return;
			const entity = loaded[slot] as Record<string, unknown> | undefined;
			if (entity) loaded = { ...loaded, [slot]: { ...entity, ...patch } } as Loaded;
		};
		apply(shown);
		try {
			const response = await fetch(`/api/onto/${ENDPOINT[kind]}/${id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(fields)
			});
			const result = await response.json().catch(() => null);
			if (!response.ok) throw new Error(result?.error || `Could not update this ${word}.`);
			const saved = result?.data?.[kind === 'document' ? 'document' : kind];
			if (saved && typeof saved === 'object') {
				apply(
					Object.fromEntries(
						[...keys, 'updated_at']
							.filter((field) => field in saved)
							.map((field) => [field, saved[field]])
					)
				);
			}
			onChanged();
		} catch (cause) {
			apply(Object.fromEntries(keys.map((field) => [field, before[field]])));
			toastService.error(
				cause instanceof Error ? cause.message : `Could not update this ${word}.`
			);
		}
	}

	function setDate(field: 'start_at' | 'due_at' | 'target_date', value: string | null) {
		const shown: Record<string, unknown> = {
			[field]: optimisticTimestamp(value, field === 'start_at' ? 'start' : 'end')
		};
		// Tasks keep the plain day next to the instant; show it until the server answers.
		if (field !== 'target_date') {
			shown[field === 'start_at' ? 'start_date' : 'due_date'] =
				value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
		}
		void patchFacts({ [field]: value }, shown);
	}

	/** A plan's dates are plain days ("2027-03-05"); read as UTC they'd show a day early. */
	function plainDay(value: string | null | undefined): string | null {
		return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
	}

	/** A plan's start or end day: sent as a field, kept in its props. */
	function setPlanDate(field: 'start_date' | 'end_date', value: string | null) {
		const plan = current?.plan;
		if (!plan) return;
		void patchFacts({ [field]: value }, { props: { ...(plan.props ?? {}), [field]: value } });
	}

	async function setTaskState(next: string) {
		const task = current?.task;
		if (!task || !canWrite || taskBusy || task.state_key === next) return;
		const previous = task.state_key;
		const k = key;
		const patch = (state_key: string) => {
			if (loaded?.key === k && loaded.task)
				loaded = { ...loaded, task: { ...loaded.task, state_key } };
		};
		taskBusy = true;
		patch(next);
		try {
			const response = await fetch(`/api/onto/tasks/${task.id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ state_key: next })
			});
			const result = await response.json().catch(() => null);
			if (!response.ok) throw new Error(result?.error || 'Could not update this task.');
			if (next === 'done') toastService.success('Marked done');
			if (onTaskState) onTaskState(task.id, next, previous);
			else onChanged();
		} catch (cause) {
			patch(previous);
			toastService.error(
				cause instanceof Error ? cause.message : 'Could not update this task.'
			);
		} finally {
			taskBusy = false;
		}
	}

	function detailsChanged() {
		reloadTick += 1;
		onChanged();
	}

	// ---------- Details panel ----------

	// What the full editors keep in their drawer (assignees, links, comments,
	// activity…) opens beside the item. Open or shut is remembered here.
	const DETAILS_KEY = 'buildos:reader-details-open';
	const detailsId = $props.id();
	function readDetailsOpen(): boolean {
		try {
			return localStorage.getItem(DETAILS_KEY) === '1';
		} catch {
			return false;
		}
	}
	let detailsOpen = $state(readDetailsOpen());
	// Phones: no side rail (it ate the width). Details opens over the reader for
	// the item it was opened on, and closes by itself when you walk to the next.
	let phoneDetailsFor = $state<string | null>(null);
	type DetailsComponent = typeof import('./ReaderDetailsPanel.svelte').default;
	let DetailsPanel = $state<DetailsComponent | null>(null);
	$effect(() => {
		if (showDetails && !DetailsPanel) {
			void import('./ReaderDetailsPanel.svelte').then(
				(module) => (DetailsPanel = module.default)
			);
		}
	});
	const showDetails = $derived(
		(phone ? phoneDetailsFor === key : detailsOpen) && Boolean(current) && !isTable
	);

	function toggleDetails() {
		if (phone) {
			phoneDetailsFor = phoneDetailsFor === key ? null : key;
			return;
		}
		detailsOpen = !detailsOpen;
		try {
			localStorage.setItem(DETAILS_KEY, detailsOpen ? '1' : '0');
		} catch {
			// Storage can be off (private mode); the panel still opens.
		}
	}

	async function saveAssignees(actorIds: string[]): Promise<boolean> {
		const task = current?.task;
		if (!task || !canWrite) return false;
		const k = key;
		try {
			const response = await fetch(`/api/onto/tasks/${task.id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ assignee_actor_ids: actorIds })
			});
			const result = await response.json().catch(() => null);
			if (!response.ok) throw new Error(result?.error || 'Could not change the assignees.');
			const saved = result?.data?.task;
			if (saved && loaded?.key === k && loaded.task) {
				loaded = {
					...loaded,
					task: {
						...loaded.task,
						assignees: saved.assignees ?? loaded.task.assignees,
						updated_at: saved.updated_at ?? loaded.task.updated_at
					}
				};
			}
			onChanged();
			return true;
		} catch (cause) {
			toastService.error(
				cause instanceof Error ? cause.message : 'Could not change the assignees.'
			);
			return false;
		}
	}

	// A linked doc, task, goal, plan or milestone opens here; with no host to open it in, a
	// plan opens its editor.
	let linkedPlanId = $state<string | null>(null);
	function openLinked(kind: string, id: string) {
		if (
			onOpen &&
			(kind === 'task' ||
				kind === 'document' ||
				kind === 'goal' ||
				kind === 'plan' ||
				kind === 'milestone')
		)
			onOpen({ kind, id });
		else if (kind === 'plan') linkedPlanId = id;
	}

	// ---------- Archive / delete (beside the state) ----------

	// The item leaves at once and the reader moves to the next one; the change
	// is sent after the Undo window (see reader-removals).
	const removal = $derived(removalFor(item.kind, item.id));
	// Archive and delete ask first, showing what the item is connected to.
	let confirmingRemove = $state(false);
	let leaving = $state(false);
	let arriving = $state(false);
	let mounted = true;
	$effect(() => () => {
		mounted = false;
	});

	function pause(ms: number): Promise<void> {
		return new Promise((done) => setTimeout(done, prefersReducedMotion.current ? 0 : ms));
	}

	async function removeItem(calendarEvents?: Record<string, 'delete' | 'keep'>) {
		if (!canWrite || !current || leaving) return;
		if (titleEditing) await finishTitleEdit();
		if (editing) await finishEdit();
		if (editing) return;
		const target: ReaderItem = { kind: item.kind, id: item.id };
		const action = removalFor(target.kind, target.id);
		const nextId = near.next ?? near.prev;
		const name = title.trim() || 'Untitled';
		leaving = true;
		removeWithUndo({
			id: target.id,
			message: `${action.done} “${name}”`,
			failMessage: `Could not ${action.label.toLowerCase()} “${name}”. It's back in the list.`,
			// A task carries what to do with each of its calendar events (from the confirm).
			request:
				calendarEvents && target.kind === 'task'
					? {
							...action.request,
							body: {
								...((action.request.body as Record<string, unknown> | undefined) ??
									{}),
								calendar_events: calendarEvents
							}
						}
					: action.request,
			// Undo brings it back where you were reading.
			onUndo: () => {
				if (mounted) onOpen?.(target);
			},
			onSent: onChanged
		});
		await pause(160);
		leaving = false;
		if (!nextId) {
			onClose();
			return;
		}
		arriving = true;
		onStep(nextId);
		await pause(220);
		arriving = false;
	}

	// ---------- Shared ----------

	// Everything lives in its project's card on /projects: this opens the item there (from
	// Today, say). Inside a card the link is hidden; it would only reopen the same thing.
	function fullPageHref(target: ReaderItem): string {
		return appHomeHref(`open=${target.kind}:${target.id}`);
	}
	const pageHref = $derived(fullPageHref(item));

	function shortDate(
		value: string | null | undefined,
		plainDate?: string | null,
		boundary: 'start' | 'end' = 'end'
	): string {
		const date = taskDateForDisplay(value, boundary, null, plainDate);
		return !date ? '' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	}

	function stateLabel(value: string): string {
		const task = TASK_STATES.find((entry) => entry.key === value);
		if (task) return task.label;
		return value.replace(/_/g, ' ');
	}

	// A done task keeps its history: when it was done, and how that sat against its due date.
	function doneHistory(task: {
		state_key: string;
		completed_at?: string | null;
		due_at?: string | null;
		due_date?: string | null;
	}): { done: string; doneLong: string; due: string; timing: string } | null {
		if (task.state_key !== 'done') return null;
		const doneAt = task.completed_at ? new Date(task.completed_at) : null;
		const valid = doneAt && !Number.isNaN(doneAt.getTime()) ? doneAt : null;
		const dueAt = task.due_at
			? taskDateForDisplay(task.due_at, 'end', null, task.due_date)
			: null;
		let timing = '';
		if (valid && dueAt) {
			const day = (date: Date) =>
				new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
			const late = Math.round((day(valid) - day(dueAt)) / 86_400_000);
			timing = late > 0 ? `${late} day${late === 1 ? '' : 's'} late` : 'on time';
		}
		return {
			done: valid
				? valid.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
				: '',
			doneLong: valid
				? valid.toLocaleString(undefined, {
						month: 'short',
						day: 'numeric',
						year: 'numeric',
						hour: 'numeric',
						minute: '2-digit'
					})
				: '',
			due: task.due_at ? shortDate(task.due_at, task.due_date) : '',
			timing
		};
	}

	// Phones: the facts as one read-only line under the title, in the same order everywhere:
	// status, priority, then dates. Changing them happens in Details.
	type SummaryPart = { text: string; tone: 'state' | 'late' | '' };
	const summaryParts = $derived.by((): SummaryPart[] => {
		const parts: SummaryPart[] = [];
		const add = (text: string, tone: SummaryPart['tone'] = '') => {
			if (text) parts.push({ text, tone });
		};
		if (!current || isTable) return parts;
		if (current.doc) {
			const doc = current.doc;
			add(optionLabel(DOC_STATES, doc.state_key, stateLabel(doc.state_key)), 'state');
			add(`Updated ${shortDate(doc.updated_at)}`);
		} else if (current.task) {
			const task = current.task;
			const history = doneHistory(task);
			if (history) {
				// Done: when, then when it was due and whether it made it.
				add(history.done ? `Done ${history.done}` : 'Done', 'state');
				if (history.due)
					add(`Was due ${history.due}${history.timing ? ` (${history.timing})` : ''}`);
				return parts;
			}
			add(stateLabel(task.state_key), 'state');
			if (task.priority != null) add(taskPriorityLabel(task.priority));
			if (task.start_at) add(`Starts ${shortDate(task.start_at, task.start_date, 'start')}`);
			if (task.due_at)
				add(`Due ${shortDate(task.due_at, task.due_date)}`, overdue ? 'late' : '');
		} else if (current.goal) {
			const goal = current.goal;
			add(optionLabel(GOAL_STATES, goal.state_key, stateLabel(goal.state_key)), 'state');
			const priority = goal.props?.priority ?? null;
			if (priority) add(`${optionLabel(GOAL_PRIORITIES, priority, priority)} priority`);
			if (goal.target_date) add(`Target ${shortDate(goal.target_date)}`);
		} else if (current.plan) {
			const plan = current.plan;
			add(optionLabel(PLAN_STATES, plan.state_key, stateLabel(plan.state_key)), 'state');
			const start = plan.props?.start_date ?? null;
			const end = plan.props?.end_date ?? null;
			if (start) add(`Starts ${shortDate(start, plainDay(start))}`);
			if (end) add(`Ends ${shortDate(end, plainDay(end))}`);
		} else if (current.milestone) {
			const milestone = current.milestone;
			add(
				optionLabel(MILESTONE_STATES, milestone.state_key, stateLabel(milestone.state_key)),
				'state'
			);
			if (milestone.due_at) add(`Due ${shortDate(milestone.due_at, milestone.due_date)}`);
		}
		return parts;
	});

	const overdue = $derived(
		Boolean(
			current?.task?.due_at &&
				current.task.state_key !== 'done' &&
				isTaskDuePast(current.task.due_at, Date.now(), null, current.task.due_date)
		)
	);

	/** The reader's own keys; the card asks first and stops when one is used. */
	export function handleKey(event: KeyboardEvent): boolean {
		if (event.key === 'Escape' && editing) {
			void finishEdit();
			return true;
		}
		if ((event.key === 'd' || event.key === 'D') && current && !isTable) {
			toggleDetails();
			return true;
		}
		if ((event.key === 'e' || event.key === 'E') && !editing && canEdit) {
			void startEdit();
			return true;
		}
		return false;
	}

	/** Save an open edit (before the card closes the reader). */
	export function settle(): Promise<void> {
		return flush();
	}
</script>

<div class="reader" class:phone>
	{#if phone}
		<div class="grab" data-sheet-drag aria-hidden="true"><span></span></div>
		<!-- The handle is tap-or-drag for fingers; this gives screen readers and keyboards the same. -->
		<button
			type="button"
			class="sr-only focus:not-sr-only"
			onclick={() => onDetent?.(detent === 'full' ? 'peek' : 'full')}
		>
			{detent === 'full' ? 'Shrink' : 'Expand'}
		</button>
	{/if}
	<header class="dk-pane-head" data-sheet-drag={phone ? '' : undefined}>
		{#if !phone && canShowList}
			<IconButton
				size="sm"
				label="{listShown ? 'Hide' : 'Show'} the list"
				icon={listShown ? PanelLeftClose : PanelLeftOpen}
				onclick={onToggleList}
				aria-pressed={listShown}
			/>
		{/if}
		<span class="glyph">
			{#if isTable}<Table class="h-4 w-4" />{:else if item.kind === 'document'}<FileText
					class="h-4 w-4"
				/>{:else if item.kind === 'goal'}<Target
					class="h-4 w-4"
				/>{:else if item.kind === 'plan'}<ListTree
					class="h-4 w-4"
				/>{:else if item.kind === 'milestone'}<Diamond
					class="h-4 w-4"
				/>{:else if current?.task?.state_key === 'done'}<CircleCheck
					class="h-4 w-4"
				/>{:else}<Circle class="h-4 w-4" />{/if}
		</span>
		<div class="min-w-0 flex-1">
			{#if titleEditing}
				<input
					bind:this={titleInput}
					class="title-input"
					bind:value={titleDraft}
					oninput={scheduleSave}
					onkeydown={titleKeydown}
					onblur={() => void finishTitleEdit()}
					placeholder="{word[0]?.toUpperCase()}{word.slice(1)} title"
					aria-label="{word[0]?.toUpperCase()}{word.slice(1)} title"
					maxlength={500}
				/>
			{:else}
				<div class="title-row">
					<h3 class="title">
						{#if current?.task}<TaskMentionText
								text={title}
								entities={taskEntities}
							/>{:else}{title}{/if}
					</h3>
					{#if canEdit && !phone}
						<button
							type="button"
							class="title-pencil"
							onclick={() => void startTitleEdit()}
							aria-label="Rename this {word}"
							title="Rename"
						>
							<Pencil class="h-3.5 w-3.5" />
						</button>
					{/if}
				</div>
			{/if}
			<div class="meta">
				{#if current?.doc && !phone}<span>Updated {shortDate(current.doc.updated_at)}</span
					>{/if}
				{#if current?.task?.due_at && !phone}<span class:due-late={overdue}
						>Due {shortDate(current.task.due_at, current.task.due_date)}</span
					>{/if}
				{#if projectName}
					<a
						href={resolve('/projects/[id]', { id: projectId })}
						class="meta-link project-link"
						onclick={() => void flush()}
						title="Open {projectName}"
					>
						<FolderKanban class="h-3 w-3 shrink-0" aria-hidden="true" />
						<span class="truncate">{projectName}</span>
					</a>
				{/if}
			</div>
		</div>
		{#if phone}
			<!-- Chat sits up top on phones too, where the old item modals kept it. -->
			<IconButton
				size="lg"
				label="Chat about this {word}"
				onclick={onChat}
				aria-pressed={chatOn}
			>
				<img src="/brain-bolt.webp" alt="" class="h-6 w-6 rounded object-cover" />
			</IconButton>
			{#if shareableDocument}
				<IconButton
					size="lg"
					label="Share this doc"
					tooltip={false}
					icon={Share2}
					iconClass="size-5"
					onclick={() => (sharingDocumentId = shareableDocument?.id ?? null)}
				/>
			{/if}
			<IconButton
				size="lg"
				label="Close"
				tooltip={false}
				icon={X}
				iconClass="size-5"
				onclick={onClose}
			/>
			{#if current && !isTable}
				<!-- Read-only facts, then Details, where they change. -->
				<div class="lead phone-facts">
					{@render factSummary()}
					{@render phoneDetailsChip()}
				</div>
			{/if}
		{:else}
			<div class="tools">
				<IconButton
					size="sm"
					label="Previous {word}"
					title="Previous (K)"
					icon={ChevronUp}
					disabled={!near.prev}
					onclick={() => near.prev && onStep(near.prev)}
				/>
				{#if near.index >= 0}
					<span class="pos stamp">{near.index + 1} / {near.total}</span>
				{/if}
				<IconButton
					size="sm"
					label="Next {word}"
					title="Next (J)"
					icon={ChevronDown}
					disabled={!near.next}
					onclick={() => near.next && onStep(near.next)}
				/>
				<span class="sep" aria-hidden="true"></span>
				<IconButton
					size="sm"
					label="Chat about this {word}"
					onclick={onChat}
					aria-pressed={chatOn}
				>
					<img src="/brain-bolt.webp" alt="" class="h-5 w-5 rounded object-cover" />
				</IconButton>
				{#if shareableDocument}
					<IconButton
						size="sm"
						label="Share this doc"
						title="Share"
						icon={Share2}
						onclick={() => (sharingDocumentId = shareableDocument?.id ?? null)}
					/>
				{/if}
				{#if canShowList}
					<IconButton
						size="sm"
						label={layout === 'focus' ? 'Back to split' : 'Focus'}
						title={layout === 'focus' ? 'Back to split (F)' : 'Focus (F)'}
						icon={layout === 'focus' ? Minimize2 : Maximize2}
						onclick={onToggleFocus}
						aria-pressed={layout === 'focus' && !listShown}
					/>
				{/if}
				{#if pageLink}
					<!-- A real link (new tab, preload), so it is styled like IconButton sm here. -->
					<a
						href={pageHref}
						class="page-link"
						onclick={() => void flush()}
						data-sveltekit-preload-data="hover"
						title="Open the full page"
						aria-label="Open the full page"
					>
						<ArrowUpRight class="h-4 w-4" />
					</a>
				{/if}
				<IconButton
					size="sm"
					label="Close"
					title="Close (Esc)"
					icon={X}
					onclick={onClose}
				/>
			</div>
		{/if}
	</header>

	<div class="main">
		<div
			class="body"
			class:table-body={isTable}
			class:across={!phone && !listShown}
			class:leaving
			class:arriving
			data-autoscroll
		>
			{#if !current}
				{#if loadError}
					<div class="dk-alert mb-3" role="alert">
						<span>{loadError}</span>
						<button type="button" class="dk-action" onclick={() => (reloadTick += 1)}>
							<RefreshCw class="h-4 w-4" /> Try again
						</button>
					</div>
				{:else}
					<div class="grid gap-2" aria-busy="true" aria-label="Loading">
						<div
							class="h-6 w-2/3 animate-pulse rounded bg-muted motion-reduce:animate-none"
						></div>
						{#each [0, 1, 2, 3, 4] as index (index)}
							<div
								class="h-4 animate-pulse rounded bg-muted motion-reduce:animate-none"
							></div>
						{/each}
					</div>
				{/if}
			{:else if current.doc && isTable}
				{#if Workspace}
					<Workspace
						documentId={current.doc.id}
						{projectId}
						layout={phone ? 'sheet' : 'panel'}
						readonly={!canWrite}
						onAsk={askAboutTable}
					/>
				{:else}
					<div
						class="m-4 h-64 animate-pulse rounded-lg bg-muted motion-reduce:animate-none"
						aria-busy="true"
						aria-label="Loading table"
					></div>
				{/if}
			{:else if current.doc}
				{@const doc = current.doc}
				{#if !phone}
					<div class="lead">
						<div class="facts">{@render factChips()}</div>
					</div>
				{/if}
				{#snippet docText()}
					{#if doc.content?.trim()}
						{@const bodyHtml = renderDocumentMarkdown(doc.content, { projectId })}
						<div
							class="{prose} text-foreground"
							{@attach documentEmbeds({
								projectId,
								html: bodyHtml,
								onMakeLiveTable: canWrite ? handleMakeLiveTable : undefined,
								onOpenTable: (tableId) => onStep(tableId)
							})}
							{@attach entityMentions({
								html: bodyHtml,
								targets: docKnowledge.targets,
								tags: docKnowledge.tagsFor('content'),
								onOpen: (id, trigger) => docKnowledge.openFor(id, trigger),
								onPeek: (id, trigger) => docKnowledge.peekAt(id, trigger)
							})}
						>
							<!-- eslint-disable-next-line svelte/no-at-html-tags -- renderDocumentMarkdown sanitizes the document body. -->
							{@html bodyHtml}
						</div>
					{:else if canEdit}
						<button type="button" class="add-words" onclick={() => void startEdit()}>
							<Pencil class="h-3.5 w-3.5" /> This doc is empty. Start writing
						</button>
					{:else}
						<p class="muted">This doc is empty</p>
					{/if}
				{/snippet}
				{@render textFrame(true, docText)}
			{:else if current.task}
				{@const task = current.task}
				{#if !phone}
					<div class="lead">
						<div class="states ink-seg" role="group" aria-label="Task state">
							{#each TASK_STATES as entry (entry.key)}
								<button
									type="button"
									class="state-{entry.key}"
									aria-pressed={task.state_key === entry.key}
									disabled={!canWrite || taskBusy}
									onclick={() => setTaskState(entry.key)}
								>
									{#if entry.key === 'done'}<CircleCheck
											class="h-3.5 w-3.5"
										/>{:else if entry.key === 'in_progress'}<CircleDot
											class="h-3.5 w-3.5"
										/>{:else if entry.key === 'blocked'}<CircleSlash
											class="h-3.5 w-3.5"
										/>{:else}<Circle class="h-3.5 w-3.5" />{/if}
									{entry.label}
								</button>
							{/each}
						</div>
					</div>
					<div class="facts">
						{@render factChips()}
						{#if task.state_key === 'done'}
							{@const history = doneHistory(task)}
							{#if history?.done}
								<span class="dk-tag" title={history.doneLong}
									>Done {history.done}{history.timing
										? ` · ${history.timing}`
										: ''}</span
								>
							{/if}
						{/if}
						<span class="dk-tag">Updated {shortDate(task.updated_at)}</span>
					</div>
				{/if}
				{#if !editing}
					<TaskKeyDetails
						chips={taskEntities.keyChips}
						entities={taskEntities}
						class="-mt-2 mb-4"
					/>
				{/if}
				{#snippet taskText()}
					{#if task.description?.trim()}
						{@const descriptionHtml = renderTaskMarkdown(task.description)}
						<div
							class="{prose} text-foreground"
							{@attach entityMentions({
								html: descriptionHtml,
								targets: taskCardTargets,
								tags: taskDescriptionTags,
								onOpen: (id, trigger) =>
									trigger.dataset.mentionId
										? taskKnowledge.openFor(id, trigger)
										: taskEntities.openCardFor(id, trigger),
								onPeek: (id, trigger) =>
									taskKnowledge.peekAt(
										trigger?.dataset.mentionId ? id : null,
										trigger
									)
							})}
						>
							<!-- eslint-disable-next-line svelte/no-at-html-tags -- renderTaskMarkdown sanitizes the task description. -->
							{@html descriptionHtml}
						</div>
					{:else if canEdit}
						<button type="button" class="add-words" onclick={() => void startEdit()}>
							<Pencil class="h-3.5 w-3.5" /> Add a description
						</button>
					{:else}
						<p class="muted">No description</p>
					{/if}
				{/snippet}
				{@render textFrame(false, taskText)}
			{:else if current.goal}
				{@const goal = current.goal}
				{@const description = goalDescription(goal)}
				{@const goalPriority = goal.props?.priority ?? null}
				{#if !phone}
					<div class="facts lead">
						{@render factChips()}
						<span class="dk-tag">Updated {shortDate(goal.updated_at)}</span>
					</div>
				{/if}
				{#snippet goalText()}
					{#if description.trim()}
						<div class="{prose} text-foreground">
							<!-- eslint-disable-next-line svelte/no-at-html-tags -- renderMarkdown sanitizes the goal description. -->
							{@html renderMarkdown(description)}
						</div>
					{:else if canEdit}
						<button type="button" class="add-words" onclick={() => void startEdit()}>
							<Pencil class="h-3.5 w-3.5" /> Add a description
						</button>
					{:else}
						<p class="muted">No description</p>
					{/if}
				{/snippet}
				{@render textFrame(false, goalText)}
			{:else if current.plan}
				{@const plan = current.plan}
				{@const description = planDescription(plan)}
				{@const details = plan.plan ?? plan.props?.plan ?? ''}
				{@const startDate = plan.props?.start_date ?? null}
				{@const endDate = plan.props?.end_date ?? null}
				{@const startDay = plainDay(startDate)}
				{@const endDay = plainDay(endDate)}
				{#if !phone}
					<div class="facts lead">
						{@render factChips()}
						<span class="dk-tag">Updated {shortDate(plan.updated_at)}</span>
					</div>
				{/if}
				{#snippet planText()}
					{#if description.trim()}
						<div class="{prose} text-foreground">
							<!-- eslint-disable-next-line svelte/no-at-html-tags -- renderMarkdown sanitizes the plan description. -->
							{@html renderMarkdown(description)}
						</div>
					{:else if canEdit}
						<button type="button" class="add-words" onclick={() => void startEdit()}>
							<Pencil class="h-3.5 w-3.5" /> Add a description
						</button>
					{:else}
						<p class="muted">No description</p>
					{/if}
				{/snippet}
				{@render textFrame(false, planText)}
				{#if details.trim() && !editing}
					<section class="task-docs" aria-label="Plan details">
						<div class="task-docs-head">
							<h4 class="sec-title">Plan details</h4>
							{#if canWrite}
								<button
									type="button"
									class="dk-action dk-action-sm"
									onclick={() => void openDetails()}
								>
									<Pencil class="h-3.5 w-3.5" /> Edit
								</button>
							{/if}
						</div>
						<div class="{prose} text-foreground">
							<!-- eslint-disable-next-line svelte/no-at-html-tags -- renderMarkdown sanitizes the plan details. -->
							{@html renderMarkdown(details)}
						</div>
					</section>
				{/if}
			{:else if current.milestone}
				{@const milestone = current.milestone}
				{@const description = milestoneDescription(milestone)}
				{#if !phone}
					<div class="facts lead">
						{@render factChips()}
						{#if milestone.updated_at}
							<span class="dk-tag">Updated {shortDate(milestone.updated_at)}</span>
						{/if}
					</div>
				{/if}
				{#snippet milestoneText()}
					{#if description.trim()}
						<div class="{prose} text-foreground">
							<!-- eslint-disable-next-line svelte/no-at-html-tags -- renderMarkdown sanitizes the milestone description. -->
							{@html renderMarkdown(description)}
						</div>
					{:else if canEdit}
						<button type="button" class="add-words" onclick={() => void startEdit()}>
							<Pencil class="h-3.5 w-3.5" /> Add a description
						</button>
					{:else}
						<p class="muted">No description</p>
					{/if}
				{/snippet}
				{@render textFrame(false, milestoneText)}
			{/if}
			{#if current && !isTable}
				{@render connected()}
				{@render removeControl()}
			{/if}
			{#if phone && current && (near.prev || near.next || pageLink)}
				<!-- Phones: previous / next sit at the end of the item, not in a bottom bar. -->
				<nav class="walk" aria-label="Walk the list">
					<button
						type="button"
						disabled={!near.prev}
						onclick={() => near.prev && onStep(near.prev)}
						aria-label="Previous {word}"
					>
						<ChevronLeft class="h-4 w-4" aria-hidden="true" />
						Previous
					</button>
					{#if pageLink}
						<a href={pageHref} class="walk-page" onclick={() => void flush()}>
							<ArrowUpRight class="h-4 w-4" aria-hidden="true" />
							Full page
						</a>
					{:else if near.index >= 0}
						<span class="walk-pos stamp">{near.index + 1} / {near.total}</span>
					{/if}
					<button
						type="button"
						disabled={!near.next}
						onclick={() => near.next && onStep(near.next)}
						aria-label="Next {word}"
					>
						Next
						<ChevronRight class="h-4 w-4" aria-hidden="true" />
					</button>
				</nav>
			{/if}
		</div>
		{#if current && !isTable}
			{@const entity =
				current.task ?? current.goal ?? current.plan ?? current.milestone ?? current.doc}
			<div class={['details-dock', { open: showDetails }]} hidden={phone && !showDetails}>
				{#if phone}
					<div class="details-back">
						<button type="button" onclick={toggleDetails} aria-controls={detailsId}>
							<ChevronLeft class="h-4 w-4" aria-hidden="true" />
							Back to {word}
						</button>
						<span>Details</span>
					</div>
				{:else}
					<button
						type="button"
						class="details-tab"
						onclick={toggleDetails}
						aria-expanded={showDetails}
						aria-controls={detailsId}
						aria-label={showDetails ? 'Collapse details' : 'Expand details'}
						title={showDetails ? 'Collapse details (D)' : 'Expand details (D)'}
					>
						{#if showDetails}<ChevronRight class="h-4 w-4" />{:else}<ChevronLeft
								class="h-4 w-4"
							/>{/if}
						<span>Details</span>
					</button>
				{/if}
				<div id={detailsId} class="details-col" hidden={!showDetails}>
					{#if phone && showDetails}
						<div class="fact-editors" role="group" aria-label="{word} facts">
							{#if canEdit}
								<button
									type="button"
									class="rename-row"
									onclick={() => void startTitleEdit()}
								>
									<span class="label">Name</span>
									<span class="value truncate">{title}</span>
									<Pencil class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
								</button>
							{/if}
							{@render factChips()}
							{#if current?.task}
								{@const history = doneHistory(current.task)}
								{#if history}
									<div class="info-row">
										<span class="label">Done on</span>
										<span class="value"
											>{history.doneLong || 'Not recorded'}</span
										>
									</div>
								{/if}
							{/if}
						</div>
					{/if}
					{#if showDetails && DetailsPanel}
						{#key key}
							<DetailsPanel
								kind={item.kind}
								id={item.id}
								{projectId}
								{canWrite}
								{title}
								props={(current.task?.props ?? null) as Record<
									string,
									unknown
								> | null}
								assignees={current.task?.assignees ?? []}
								createdAt={entity?.created_at ?? null}
								completedAt={current.task?.state_key === 'done'
									? (current.task.completed_at ?? null)
									: null}
								onAssignees={item.kind === 'task' ? saveAssignees : undefined}
								onAllDetails={() => void openDetails()}
							/>
						{/key}
					{:else if showDetails}
						<div class="p-4 text-sm text-muted-foreground" role="status">
							Loading details…
						</div>
					{/if}
				</div>
			</div>
		{/if}
	</div>

	{#if !phone}
		<footer class="keys">
			<span class="hints">
				<span><kbd>↑</kbd> <kbd>↓</kbd> walk the list</span>
				{#if canShowList}<span><kbd>F</kbd> focus</span>{/if}
				{#if canEdit}<span><kbd>E</kbd> edit</span>{/if}
				{#if current && !isTable}<span><kbd>D</kbd> details</span>{/if}
				<span><kbd>Esc</kbd> back out</span>
			</span>
		</footer>
	{/if}
</div>

<!-- Archive (or delete) sits beside the item's state, apart from it; the toast has Undo. -->
<!--
	The item's editable facts (state, priority, dates). Wide screens show them as chips in the
	reader's first row. Phones show a read-only summary under the title (factSummary) and these
	same controls as settings rows inside Details.
-->
{#snippet factChips()}
	{#if current?.doc && !isTable}
		{@const doc = current.doc}
		<ReaderChip
			label={optionLabel(DOC_STATES, doc.state_key, stateLabel(doc.state_key))}
			prefix={phone ? 'Status' : undefined}
			row={phone}
			title="Status"
			editable={canWrite}
			disabled={editing}
		>
			{#snippet picker(close: () => void)}
				{#each DOC_STATES as option (option.value)}
					<button
						type="button"
						class="opt ink-menu-item"
						aria-pressed={doc.state_key === option.value}
						onclick={() => {
							close();
							if (doc.state_key !== option.value)
								void patchFacts(
									{ state_key: option.value },
									{ state_key: option.value }
								);
						}}>{option.label}</button
					>
				{/each}
			{/snippet}
		</ReaderChip>
	{:else if current?.task}
		{@const task = current.task}
		{#if phone}
			<ReaderChip
				prefix="Status"
				row
				label={stateLabel(task.state_key)}
				title="Status"
				editable={canWrite}
				disabled={taskBusy}
			>
				{#snippet picker(close: () => void)}
					{#each TASK_STATES as entry (entry.key)}
						<button
							type="button"
							class="opt ink-menu-item"
							aria-pressed={task.state_key === entry.key}
							onclick={() => {
								close();
								if (task.state_key !== entry.key) setTaskState(entry.key);
							}}>{entry.label}</button
						>
					{/each}
				{/snippet}
			</ReaderChip>
		{/if}
		{#if canWrite || task.priority != null}
			<ReaderChip
				label={task.priority != null
					? taskPriorityLabel(task.priority)
					: phone
						? 'Not set'
						: '+ Priority'}
				prefix={phone ? 'Priority' : undefined}
				row={phone}
				empty={task.priority == null}
				title="Priority"
				editable={canWrite}
			>
				{#snippet picker(close: () => void)}
					{#each TASK_PRIORITIES as option (option.value)}
						<button
							type="button"
							class="opt ink-menu-item"
							aria-pressed={task.priority === option.value}
							onclick={() => {
								close();
								if (task.priority !== option.value)
									void patchFacts(
										{ priority: option.value },
										{ priority: option.value }
									);
							}}>{option.label}<span class="opt-note">{option.note}</span></button
						>
					{/each}
				{/snippet}
			</ReaderChip>
		{/if}
		{#if canWrite || task.start_at}
			{@const start = shortDate(task.start_at, task.start_date, 'start')}
			<ReaderChip
				label={task.start_at
					? phone
						? start
						: `Starts ${start}`
					: phone
						? 'Not set'
						: '+ Start date'}
				prefix={phone ? 'Start date' : undefined}
				row={phone}
				empty={!task.start_at}
				title="Start date"
				editable={canWrite}
			>
				{#snippet picker(close: () => void)}
					{@render datePicker(close, task.start_at, task.start_date, (value) =>
						setDate('start_at', value)
					)}
				{/snippet}
			</ReaderChip>
		{/if}
		{#if canWrite || task.due_at}
			{@const due = shortDate(task.due_at, task.due_date)}
			<ReaderChip
				label={task.due_at
					? `${phone ? '' : 'Due '}${due}${overdue ? ' · overdue' : ''}`
					: phone
						? 'Not set'
						: '+ Due date'}
				prefix={phone ? 'Due date' : undefined}
				row={phone}
				empty={!task.due_at}
				late={overdue}
				title="Due date"
				editable={canWrite}
			>
				{#snippet picker(close: () => void)}
					{@render datePicker(close, task.due_at, task.due_date, (value) =>
						setDate('due_at', value)
					)}
				{/snippet}
			</ReaderChip>
		{/if}
	{:else if current?.goal}
		{@const goal = current.goal}
		{@const goalPriority = goal.props?.priority ?? null}
		<ReaderChip
			label={optionLabel(GOAL_STATES, goal.state_key, stateLabel(goal.state_key))}
			prefix={phone ? 'Status' : undefined}
			row={phone}
			title="Status"
			editable={canWrite}
		>
			{#snippet picker(close: () => void)}
				{#each GOAL_STATES as option (option.value)}
					<button
						type="button"
						class="opt ink-menu-item"
						aria-pressed={goal.state_key === option.value}
						onclick={() => {
							close();
							if (goal.state_key !== option.value)
								void patchFacts(
									{ state_key: option.value },
									{ state_key: option.value }
								);
						}}>{option.label}</button
					>
				{/each}
			{/snippet}
		</ReaderChip>
		{#if canWrite || goalPriority}
			{@const priorityName = goalPriority
				? optionLabel(GOAL_PRIORITIES, goalPriority, goalPriority)
				: ''}
			<ReaderChip
				label={goalPriority
					? phone
						? priorityName
						: `${priorityName} priority`
					: phone
						? 'Not set'
						: '+ Priority'}
				prefix={phone ? 'Priority' : undefined}
				row={phone}
				empty={!goalPriority}
				title="Priority"
				editable={canWrite}
			>
				{#snippet picker(close: () => void)}
					{#each GOAL_PRIORITIES as option (option.value)}
						<button
							type="button"
							class="opt ink-menu-item"
							aria-pressed={goalPriority === option.value}
							onclick={() => {
								close();
								if (goalPriority !== option.value)
									void patchFacts(
										{ priority: option.value },
										{ props: { ...(goal.props ?? {}), priority: option.value } }
									);
							}}>{option.label}</button
						>
					{/each}
				{/snippet}
			</ReaderChip>
		{/if}
		<ReaderChip
			label={goal.target_date
				? phone
					? shortDate(goal.target_date)
					: `Target ${shortDate(goal.target_date)}`
				: phone
					? 'Not set'
					: canWrite
						? '+ Target date'
						: 'No target date'}
			prefix={phone ? 'Target date' : undefined}
			row={phone}
			empty={!goal.target_date}
			title="Target date"
			editable={canWrite}
		>
			{#snippet picker(close: () => void)}
				{@render datePicker(close, goal.target_date, null, (value) =>
					setDate('target_date', value)
				)}
			{/snippet}
		</ReaderChip>
	{:else if current?.plan}
		{@const plan = current.plan}
		{@const startDate = plan.props?.start_date ?? null}
		{@const endDate = plan.props?.end_date ?? null}
		{@const startDay = plainDay(startDate)}
		{@const endDay = plainDay(endDate)}
		<ReaderChip
			label={optionLabel(PLAN_STATES, plan.state_key, stateLabel(plan.state_key))}
			prefix={phone ? 'Status' : undefined}
			row={phone}
			title="Status"
			editable={canWrite}
		>
			{#snippet picker(close: () => void)}
				{#each PLAN_STATES as option (option.value)}
					<button
						type="button"
						class="opt ink-menu-item"
						aria-pressed={plan.state_key === option.value}
						onclick={() => {
							close();
							if (plan.state_key !== option.value)
								void patchFacts(
									{ state_key: option.value },
									{ state_key: option.value }
								);
						}}>{option.label}</button
					>
				{/each}
			{/snippet}
		</ReaderChip>
		{#if canWrite || startDate}
			<ReaderChip
				label={startDate
					? phone
						? shortDate(startDate, startDay)
						: `Starts ${shortDate(startDate, startDay)}`
					: phone
						? 'Not set'
						: '+ Start'}
				prefix={phone ? 'Start date' : undefined}
				row={phone}
				empty={!startDate}
				title="Start date"
				editable={canWrite}
			>
				{#snippet picker(close: () => void)}
					{@render datePicker(close, startDate, startDay, (value) =>
						setPlanDate('start_date', value)
					)}
				{/snippet}
			</ReaderChip>
		{/if}
		<ReaderChip
			label={endDate
				? phone
					? shortDate(endDate, endDay)
					: `Ends ${shortDate(endDate, endDay)}`
				: phone
					? 'Not set'
					: canWrite
						? '+ End date'
						: 'No end date'}
			prefix={phone ? 'End date' : undefined}
			row={phone}
			empty={!endDate}
			title="End date"
			editable={canWrite}
		>
			{#snippet picker(close: () => void)}
				{@render datePicker(close, endDate, endDay, (value) =>
					setPlanDate('end_date', value)
				)}
			{/snippet}
		</ReaderChip>
	{:else if current?.milestone}
		{@const milestone = current.milestone}
		<ReaderChip
			label={optionLabel(
				MILESTONE_STATES,
				milestone.state_key,
				stateLabel(milestone.state_key)
			)}
			prefix={phone ? 'Status' : undefined}
			row={phone}
			title="Status"
			editable={canWrite}
		>
			{#snippet picker(close: () => void)}
				{#each MILESTONE_STATES as option (option.value)}
					<button
						type="button"
						class="opt ink-menu-item"
						aria-pressed={milestone.state_key === option.value}
						onclick={() => {
							close();
							if (milestone.state_key !== option.value)
								void patchFacts(
									{ state_key: option.value },
									{ state_key: option.value }
								);
						}}>{option.label}</button
					>
				{/each}
			{/snippet}
		</ReaderChip>
		<ReaderChip
			label={milestone.due_at
				? phone
					? shortDate(milestone.due_at, milestone.due_date)
					: `Due ${shortDate(milestone.due_at, milestone.due_date)}`
				: phone
					? 'Not set'
					: canWrite
						? '+ Due date'
						: 'No due date'}
			prefix={phone ? 'Due date' : undefined}
			row={phone}
			empty={!milestone.due_at}
			title="Due date"
			editable={canWrite}
		>
			{#snippet picker(close: () => void)}
				{@render datePicker(close, milestone.due_at, milestone.due_date, (value) =>
					setDate('due_at', value)
				)}
			{/snippet}
		</ReaderChip>
	{/if}
{/snippet}

<!-- Phones: the facts as one quiet, read-only line under the title. Changing them is in Details. -->
{#snippet factSummary()}
	{@const parts = summaryParts}
	{#if parts.length}
		<p class="summary" aria-label="{word} facts">
			{#each parts as part, index (index)}
				<span class={part.tone}>{part.text}</span>
			{/each}
		</p>
	{/if}
{/snippet}

<!-- Everything this item is linked to, in the work's order, at the end of the item. -->
{#snippet connected()}
	<section class="connected" aria-label="Connected">
		<div class="task-docs-head">
			<h4 class="sec-title">Connected</h4>
			{#if current?.task && canWrite}
				<button
					type="button"
					class="dk-action dk-action-sm"
					onclick={() => (detailEditor = 'task-doc')}
				>
					<FilePlus class="h-3.5 w-3.5" /> New doc
				</button>
			{/if}
		</div>
		{#key `${key}:${linksTick}`}
			<!-- `item` can already be gone when a load that started here finishes (the reader
			     closing mid-load): an empty id tells LinkedEntities the answer is stale,
			     where reading `item.id` threw. -->
			<LinkedEntities
				sourceId={item?.id ?? ''}
				sourceKind={item?.kind ?? 'task'}
				{projectId}
				readOnly={!canWrite}
				onEntityClick={openLinked}
				onLinksChanged={detailsChanged}
			/>
		{/key}
	</section>
{/snippet}

<!-- Phones open Details from the item's fact row; wider screens use the side tab. -->
{#snippet phoneDetailsChip()}
	{#if phone && current && !isTable}
		<button
			type="button"
			class="details-chip"
			onclick={toggleDetails}
			aria-expanded={showDetails}
			aria-controls={detailsId}
		>
			<PanelRightOpen class="h-3.5 w-3.5" aria-hidden="true" />
			Details
		</button>
	{/if}
{/snippet}

<!-- Moving and removing sit at the end of the item, apart from everything you read and edit. -->
{#snippet removeControl()}
	{#if canWrite && current}
		<div class="item-end">
			{#if onMove && !phone && (item.kind === 'document' || item.kind === 'task')}
				{@const kind = item.kind}
				<button
					type="button"
					class="move"
					disabled={leaving}
					onclick={(event) => onMove({ kind, id: item.id }, event.currentTarget)}
					title="Move this {word} to another project. You can undo it for a few seconds."
				>
					<FolderInput class="h-3.5 w-3.5" aria-hidden="true" />
					Move to another project
				</button>
			{/if}
			<button
				type="button"
				class="remove"
				disabled={leaving}
				onclick={() => (confirmingRemove = true)}
			>
				<Trash2 class="h-3.5 w-3.5" aria-hidden="true" />
				{removal.label} this {word}
			</button>
		</div>
	{/if}
{/snippet}

<!--
	The text in a frame with Edit | Preview, Preview first. Preview is the
	reader's own rendering (names stay clickable, embeds live); Edit swaps in
	the editor, whose Preview tab hands back here. The editor's code loads on
	the way to Edit, never with the page.
-->
{#snippet textFrame(isDoc: boolean, preview: Snippet)}
	{#if editing}
		{@render bodyEditor(isDoc)}
	{:else if canEdit}
		<div class="sheet rounded-xl border border-border bg-card shadow-ink tx tx-frame tx-weak">
			<!-- Padded like RichMarkdownEditor's own bar (px-2 py-1.5 sm:px-3), so Edit doesn't shift it. -->
			<div class="sheet-head border-b border-border bg-muted/30">
				<div
					class="inline-flex rounded-lg bg-muted/60 p-0.5 border border-border/50"
					role="tablist"
					aria-label="Text"
				>
					<button
						type="button"
						role="tab"
						aria-label="Edit"
						aria-selected="false"
						class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium text-muted-foreground transition-colors hover:text-foreground motion-reduce:transition-none"
						onpointerenter={preloadEditor}
						onfocus={preloadEditor}
						onclick={() => void startEdit()}
					>
						<Edit3 class="w-3.5 h-3.5" /><span>Edit</span>
					</button>
					<button
						type="button"
						role="tab"
						aria-label="Preview"
						aria-selected="true"
						class="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium bg-card text-foreground shadow-ink"
					>
						<Eye class="w-3.5 h-3.5" /><span>Preview</span>
					</button>
				</div>
			</div>
			<div class="sheet-body">{@render preview()}</div>
		</div>
	{:else}
		{@render preview()}
	{/if}
{/snippet}

{#snippet bodyEditor(isDoc: boolean)}
	{#if saveState === 'conflict'}
		<div class="dk-alert mb-3" role="alert">
			<span
				>This doc changed somewhere else since you opened it. Your text is still below.</span
			>
			<span class="flex flex-wrap gap-2">
				<button type="button" class="dk-action dk-action-sm" onclick={takeLatest}
					>Load the latest</button
				>
				<button type="button" class="dk-action dk-action-sm" onclick={keepMine}
					>Keep mine</button
				>
			</span>
		</div>
	{/if}
	<div class="editor" class:short={!isDoc}>
		{#if Editor}
			<Editor
				bind:this={editorApi}
				bind:value={draft}
				onDocChange={(next: string) => {
					draft = next;
					scheduleSave();
				}}
				onSave={() => void flush()}
				onPreview={() => void finishEdit()}
				statusLabel={SAVE_LABEL[saveState]}
				onInsertTableRequested={isDoc ? () => (tablePickerOpen = true) : undefined}
				embedProjectId={isDoc ? projectId : null}
				maxLength={50000}
				placeholder={isDoc ? undefined : 'What does done look like? Steps, links, notes…'}
				helpText=""
				fillHeight={isDoc}
				highlights={editorHighlights}
			/>
		{:else}
			<div class="h-64 animate-pulse rounded-lg bg-muted motion-reduce:animate-none"></div>
		{/if}
	</div>
{/snippet}

{#snippet datePicker(
	close: () => void,
	value: string | null,
	plain: string | null | undefined,
	apply: (next: string | null) => void
)}
	{#each DATE_PRESETS as preset (preset.key)}
		{@const day = presetDay(preset.key)}
		<button
			type="button"
			class="opt ink-menu-item"
			aria-pressed={dayOf(value, plain) === day}
			onclick={() => {
				close();
				if (dayOf(value, plain) !== day) apply(valueForDay(day, value, plain));
			}}>{preset.label}<span class="opt-note">{shortDate(`${day}T12:00:00`)}</span></button
		>
	{/each}
	<div class="sep" role="separator"></div>
	<form
		class="pick-day"
		onsubmit={(event) => {
			event.preventDefault();
			const day = new FormData(event.currentTarget).get('day');
			if (typeof day !== 'string' || !day) return;
			close();
			if (day !== dayOf(value, plain)) apply(valueForDay(day, value, plain));
		}}
	>
		<input type="date" name="day" value={dayOf(value, plain)} aria-label="Pick a day" />
		<button type="submit" class="set">Set</button>
	</form>
	{#if value}
		<button
			type="button"
			class="opt clear ink-menu-item"
			onclick={() => {
				close();
				apply(null);
			}}>Clear</button
		>
	{/if}
{/snippet}

{#if current?.task}
	<TaskEntityPopover entities={taskEntities} taskId={current.task.id} canEdit={canWrite} />
{/if}
{#if current?.doc}
	<RecordKnowledgePopover mentions={docKnowledge} />
{/if}
{#if current?.task}
	<RecordKnowledgePopover mentions={taskKnowledge} where="task" />
{/if}

{#if tablePickerOpen && editing}
	{#await import('$lib/components/table-surfaces/TableInsertPicker.svelte') then { default: TableInsertPicker }}
		<TableInsertPicker
			{projectId}
			parentId={item.id}
			excludeId={item.id}
			onPick={insertTableEmbed}
			onClose={() => (tablePickerOpen = false)}
		/>
	{/await}
{/if}

{#if confirmingRemove && current && !isTable}
	<EntityRemoveConfirm
		kind={item.kind}
		id={item.id}
		{projectId}
		name={title}
		action={removal.label === 'Archive' ? 'Archive' : 'Delete'}
		undoable
		onconfirm={(result) => {
			confirmingRemove = false;
			void removeItem(result.calendarEvents);
		}}
		oncancel={() => (confirmingRemove = false)}
	/>
{/if}

{#if shareableDocument && sharingDocumentId === shareableDocument.id}
	{#await import('$lib/components/ontology/DocumentShareWindow.svelte') then { default: DocumentShareWindow }}
		<DocumentShareWindow
			documentId={shareableDocument.id}
			documentTitle={title}
			webActionLabel="Open the full editor to publish"
			onClose={() => (sharingDocumentId = null)}
			onSetUpPublicPage={() => (detailEditor = 'document')}
		/>
	{/await}
{/if}

{#if (detailEditor === 'document' && current?.doc) || (detailEditor === 'task-doc' && current?.task)}
	{#await import('$lib/components/ontology/DocumentModal.svelte') then { default: DocumentModal }}
		<DocumentModal
			isOpen={true}
			{projectId}
			taskId={detailEditor === 'task-doc' ? (current?.task?.id ?? null) : null}
			documentId={detailEditor === 'document' ? (current?.doc?.id ?? null) : null}
			onClose={() => (detailEditor = null)}
			onSaved={() => {
				if (detailEditor === 'task-doc') linksTick += 1;
				detailsChanged();
			}}
			onDeleted={() => {
				detailEditor = null;
				onChanged();
				if (item.kind === 'document') onClose();
			}}
		/>
	{/await}
{:else if detailEditor === 'task' && current?.task}
	{#await import('$lib/components/ontology/TaskEditModal.svelte') then { default: TaskEditModal }}
		<TaskEditModal
			taskId={current.task.id}
			{projectId}
			onClose={() => (detailEditor = null)}
			onUpdated={detailsChanged}
			onDeleted={() => {
				onChanged();
				onClose();
			}}
		/>
	{/await}
{:else if linkedPlanId}
	{#await import('$lib/components/ontology/PlanEditModal.svelte') then { default: PlanEditModal }}
		<PlanEditModal
			planId={linkedPlanId}
			{projectId}
			onClose={() => (linkedPlanId = null)}
			onUpdated={detailsChanged}
			onDeleted={() => {
				linkedPlanId = null;
				detailsChanged();
			}}
		/>
	{/await}
{:else if detailEditor === 'plan' && current?.plan}
	{#await import('$lib/components/ontology/PlanEditModal.svelte') then { default: PlanEditModal }}
		<PlanEditModal
			planId={current.plan.id}
			{projectId}
			onClose={() => (detailEditor = null)}
			onUpdated={detailsChanged}
			onDeleted={() => {
				onChanged();
				onClose();
			}}
		/>
	{/await}
{:else if detailEditor === 'milestone' && current?.milestone}
	{#await import('$lib/components/ontology/MilestoneEditModal.svelte') then { default: MilestoneEditModal }}
		<MilestoneEditModal
			milestoneId={current.milestone.id}
			{projectId}
			onClose={() => (detailEditor = null)}
			onUpdated={detailsChanged}
			onDeleted={() => {
				onChanged();
				onClose();
			}}
		/>
	{/await}
{:else if detailEditor === 'goal' && current?.goal}
	{#await import('$lib/components/ontology/GoalEditModal.svelte') then { default: GoalEditModal }}
		<GoalEditModal
			goalId={current.goal.id}
			{projectId}
			onClose={() => (detailEditor = null)}
			onSaved={detailsChanged}
			onUpdated={detailsChanged}
			onDeleted={() => {
				onChanged();
				onClose();
			}}
		/>
	{/await}
{/if}

<style>
	.reader {
		display: flex;
		height: 100%;
		min-height: 0;
		min-width: 0;
		flex-direction: column;
		background: hsl(var(--background));
	}
	.grab {
		display: grid;
		flex: none;
		place-items: center;
		height: 24px;
		touch-action: none;
		cursor: grab;
	}
	.grab span {
		width: 40px;
		height: 4px;
		border-radius: 2px;
		background: hsl(var(--border-strong));
	}
	/* The header is .dk-pane-head (desktop-card.css); its icon buttons are ui/IconButton. */
	.phone .dk-pane-head {
		align-items: flex-start;
		padding: 0 8px 12px 16px;
		touch-action: none;
	}
	.title {
		margin: 0;
		overflow: hidden;
		font-size: 15px;
		font-weight: 500;
		line-height: 1.3;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: hsl(var(--foreground));
	}
	.phone .title {
		display: -webkit-box;
		font-size: 16px;
		white-space: normal;
		line-clamp: 2;
		-webkit-line-clamp: 2;
		-webkit-box-orient: vertical;
	}
	.meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px 8px;
		margin-top: 2px;
		font-size: 12px;
		font-variant-numeric: tabular-nums;
		color: hsl(var(--muted-foreground));
	}
	.due-late {
		color: hsl(var(--desk-overdue));
	}
	.glyph {
		display: grid;
		flex: none;
		place-items: center;
		width: 28px;
		height: 28px;
		border-radius: 8px;
		background: hsl(var(--muted));
		color: hsl(var(--muted-foreground));
	}
	.tools {
		display: flex;
		flex: none;
		align-items: center;
		gap: 2px;
	}
	.pos {
		min-width: 44px;
		text-align: center;
		font-size: 12px;
		color: hsl(var(--muted-foreground));
	}
	/* The "Open the full page" link, drawn like IconButton size sm. */
	.page-link {
		position: relative;
		display: inline-grid;
		flex: none;
		place-items: center;
		width: 2rem;
		height: 2rem;
		border-radius: 0.5rem;
		color: hsl(var(--muted-foreground));
		transition:
			background-color var(--motion-hover) var(--ease-out),
			color var(--motion-hover) var(--ease-out);
	}
	.page-link:hover {
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
	}
	@media (pointer: coarse) {
		.page-link::after {
			content: '';
			position: absolute;
			inset: -0.375rem;
		}
	}
	/* Scoped to the toolbar: the date picker's divider (.sep in ReaderChip) is a row. */
	.tools .sep {
		width: 1px;
		height: 20px;
		margin: 0 4px;
		background: hsl(var(--border));
	}
	/* The body, and the Details panel beside it (over it where the reader is narrow). */
	.main {
		position: relative;
		display: flex;
		flex: 1;
		min-height: 0;
		container-type: inline-size;
	}
	/* The tab shares the drawer's edge and stays reachable while its contents scroll. */
	.details-dock {
		--details-tab-width: 36px;
		position: relative;
		flex: none;
		width: var(--details-tab-width);
		min-height: 0;
	}
	/* Phones: no rail. Details covers the reader, full width, with a way back. */
	.phone .details-dock.open {
		position: absolute;
		inset: 0;
		z-index: 6;
		display: flex;
		width: auto;
		flex-direction: column;
		background: hsl(var(--background));
	}
	.phone .details-col {
		position: static;
		flex: 1;
		min-height: 0;
		border-left: 0;
		box-shadow: none;
	}
	.details-back {
		display: flex;
		flex: none;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		border-bottom: 1px solid hsl(var(--border));
		padding: 4px 16px 4px 4px;
	}
	.details-back button {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-height: 44px;
		border-radius: 8px;
		padding: 0 12px 0 8px;
		font-size: 14px;
		font-weight: 500;
		color: hsl(var(--foreground));
	}
	.details-back button:hover {
		background: hsl(var(--muted));
	}
	.details-back span {
		font-size: 12px;
		color: hsl(var(--muted-foreground));
	}
	/* Sized and drawn like the fact chips, pinned to the row's right edge so it
	   reads as a panel control, not another fact. */
	.details-chip {
		position: relative;
		display: inline-flex;
		flex: none;
		margin-left: auto;
		align-items: center;
		gap: 6px;
		min-height: 28px;
		border: 1px solid hsl(var(--border-strong));
		border-radius: 8px;
		padding: 0 10px;
		font-size: 12px;
		font-weight: 500;
		color: hsl(var(--muted-foreground));
	}
	.details-chip:hover,
	.details-chip[aria-expanded='true'] {
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
	}
	.details-dock.open {
		width: calc(300px + var(--details-tab-width));
	}
	.details-tab {
		position: absolute;
		top: 12px;
		left: 0;
		z-index: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 8px;
		width: calc(var(--details-tab-width) + 1px);
		padding: 12px 0;
		border: 1px solid hsl(var(--border));
		border-right: 0;
		border-radius: 8px 0 0 8px;
		background: hsl(var(--background));
		color: hsl(var(--muted-foreground));
		font-size: 12px;
		font-weight: 500;
	}
	.details-tab span {
		writing-mode: vertical-rl;
	}
	.details-tab[aria-expanded='true'] {
		color: hsl(var(--foreground));
	}
	.details-tab:hover {
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
	}
	.details-tab:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}
	.details-col {
		position: absolute;
		inset: 0 0 0 var(--details-tab-width);
		border-left: 1px solid hsl(var(--border));
		background: hsl(var(--background));
	}
	@container (max-width: 760px) {
		.details-dock.open {
			position: absolute;
			inset: 0 0 0 auto;
			z-index: 6;
			width: min(calc(320px + var(--details-tab-width)), 100%);
		}
		.details-dock.open .details-col {
			box-shadow: var(--shadow-ink-strong);
		}
	}
	@container (max-width: 480px) {
		.details-dock.open {
			width: 100%;
		}
	}
	.body {
		min-width: 0;
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 20px 28px 40px;
		animation: rise var(--motion-enter) var(--ease-out);
	}
	.phone .body {
		/* No bottom bar on phones, so the body clears the home indicator itself. */
		padding: 16px 16px calc(24px + env(safe-area-inset-bottom, 0px));
	}
	.body > :global(*) {
		max-width: 72ch;
	}
	/* A table owns its scroll (sticky headers need one bounded scroller) and the full width. */
	.body.table-body {
		display: flex;
		flex-direction: column;
		overflow: hidden;
		padding: 0;
	}
	.body.table-body > :global(*) {
		max-width: none;
		flex: 1;
		min-height: 0;
	}
	/* Archive: the item slides off, the next one rises in. */
	.body.leaving {
		animation: leave var(--motion-pop) var(--ease-out) forwards;
	}
	.body.arriving {
		animation: arrive var(--motion-enter) var(--ease-out);
	}
	@keyframes leave {
		to {
			opacity: 0;
			transform: translateX(-28px);
		}
	}
	@keyframes arrive {
		from {
			opacity: 0;
			transform: translateY(6px);
		}
	}
	@keyframes rise {
		from {
			opacity: 0;
			transform: translateY(6px);
		}
		to {
			opacity: 1;
			transform: none;
		}
	}
	.editor {
		display: flex;
		min-height: min(60dvh, 34rem);
		flex-direction: column;
	}
	.editor.short {
		min-height: 0;
		margin-bottom: 8px;
	}
	/* The rename field reads like the title it replaces. */
	.title-input {
		display: block;
		width: 100%;
		margin: 0;
		border: 0;
		border-bottom: 1px dashed hsl(var(--border-strong));
		border-radius: 0;
		background: transparent;
		padding: 0 0 1px;
		font-size: 15px;
		font-weight: 500;
		line-height: 1.3;
		text-overflow: ellipsis;
		color: hsl(var(--foreground));
	}
	.phone .title-input {
		font-size: 16px;
	}
	.title-input:focus {
		outline: none;
		border-bottom: 1px solid hsl(var(--accent));
	}
	.add-words {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		border-radius: 8px;
		padding: 6px 8px;
		margin-left: -8px;
		font-size: 14px;
		color: hsl(var(--muted-foreground));
		transition:
			background-color var(--motion-hover) var(--ease-out),
			color var(--motion-hover) var(--ease-out);
	}
	.add-words:hover {
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
	}
	.muted {
		font-size: 14px;
		color: hsl(var(--muted-foreground));
	}
	/* Reading across the whole width: the text keeps its measure, centered. */
	.body.across > :global(*) {
		margin-inline: auto;
	}
	.meta-link {
		color: hsl(var(--muted-foreground));
		text-decoration: underline;
		text-decoration-color: hsl(var(--border-strong));
		text-underline-offset: 3px;
		transition: color var(--motion-hover) var(--ease-out);
	}
	.meta-link:hover {
		color: hsl(var(--foreground));
	}
	.project-link {
		display: inline-flex;
		min-width: 0;
		max-width: 100%;
		align-items: center;
		gap: 4px;
	}
	.task-docs {
		display: grid;
		gap: 8px;
		margin-top: 24px;
		border-top: 1px solid hsl(var(--border));
		padding-top: 16px;
	}
	.task-docs-head {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.task-docs-head .dk-action {
		margin-left: auto;
	}
	.sec-title {
		margin: 0;
		font-size: 14px;
		font-weight: 500;
		color: hsl(var(--foreground));
	}
	.task-docs .dk-tag {
		margin-left: auto;
	}
	/* Fingers: the plain-text buttons in the body get a full 44px row. */
	@media (pointer: coarse) {
		.add-words {
			min-height: 44px;
		}
	}
	/* The body's first row holds the item's state and facts. */
	.lead {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 12px;
		margin-bottom: 12px;
	}
	.body > .lead {
		max-width: none;
	}
	.body.across > .lead {
		max-width: 72ch;
	}
	.lead > .states,
	.lead > .facts {
		margin-bottom: 0;
	}
	.facts.lead {
		gap: 8px;
		margin-bottom: 16px;
	}
	.title-row {
		display: flex;
		min-width: 0;
		align-items: center;
		gap: 4px;
	}
	.title-row .title {
		min-width: 0;
	}
	.title-pencil {
		display: inline-grid;
		flex: none;
		place-items: center;
		width: 24px;
		height: 24px;
		border-radius: 8px;
		color: hsl(var(--muted-foreground) / 0.7);
		transition:
			background-color var(--motion-hover) var(--ease-out),
			color var(--motion-hover) var(--ease-out);
	}
	.phone .title-pencil {
		width: 36px;
		height: 36px;
	}
	.title-pencil:hover {
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
	}
	/* Fingers get a 44px target around the pencil; it looks the same. */
	@media (pointer: coarse) {
		.title-pencil {
			position: relative;
		}
		.title-pencil::after {
			content: '';
			position: absolute;
			inset: -10px;
		}
		.phone .title-pencil::after {
			inset: -4px;
		}
	}
	.sheet {
		overflow: hidden;
	}
	/* Matches RichMarkdownEditor's bar (px-2 py-1.5 sm:px-3) so Edit doesn't shift it. */
	.sheet-head {
		display: flex;
		align-items: center;
		padding: 6px 8px;
	}
	@media (min-width: 640px) {
		.sheet-head {
			padding: 6px 12px;
		}
	}
	.sheet-body {
		padding: 16px;
	}
	/* The task-state switch is an .ink-seg; the current status takes its color (text and
	   a hairline, on the raised segment), so it reads at a glance in light and dark
	   without shouting. */
	.states {
		flex-wrap: wrap;
		margin-bottom: 12px;
	}
	.states button {
		--tone: var(--foreground);
	}
	/* A read-only or busy switch stays at full strength, just not clickable. */
	.states button:disabled {
		opacity: 1;
		cursor: default;
	}
	.states .state-in_progress,
	.states .state-done {
		--tone: var(--success);
	}
	.states .state-blocked {
		--tone: var(--destructive);
	}
	.states button[aria-pressed='true'] {
		color: hsl(var(--tone));
		box-shadow:
			var(--shadow-ink),
			inset 0 0 0 1px hsl(var(--tone) / 0.3);
	}
	.states .state-done[aria-pressed='true'] {
		background: hsl(var(--success) / 0.14);
	}
	.facts {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		margin-bottom: 16px;
	}
	.keys {
		display: flex;
		flex: none;
		align-items: center;
		gap: 4px 16px;
		border-top: 1px solid hsl(var(--border));
		padding: 4px 16px;
		font-size: 12px;
		color: hsl(var(--muted-foreground));
	}
	.hints {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 4px 16px;
		margin-left: auto;
	}
	/* The end of the item: Move (wide screens) and Archive/Delete, each a full-size,
	   plainly named button, apart from the facts and text above. */
	.item-end {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		margin-top: 24px;
		border-top: 1px solid hsl(var(--border));
		padding-top: 16px;
	}
	.item-end .move,
	.item-end .remove {
		position: relative;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 40px;
		border: 1px solid hsl(var(--border-strong));
		border-radius: 8px;
		padding: 0 14px;
		font-size: 13px;
		font-weight: 500;
		color: hsl(var(--muted-foreground));
		transition:
			background-color var(--motion-hover) var(--ease-out),
			color var(--motion-hover) var(--ease-out);
	}
	.item-end .remove {
		border-color: hsl(var(--destructive) / 0.6);
		color: hsl(var(--destructive));
	}
	.phone .item-end .remove {
		flex: 1;
		justify-content: center;
		min-height: 44px;
	}
	/* Phones: the header wraps so the facts row sits under the title, full width. */
	.phone .dk-pane-head {
		flex-wrap: wrap;
	}
	.phone-facts {
		flex: 1 0 100%;
		margin: 2px 0 0;
		/* The header runs closer to the edge than the body; line the trash can up with the text. */
		padding-right: 8px;
		gap: 8px;
	}
	.summary {
		display: flex;
		min-width: 0;
		flex: 1 1 auto;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px 0;
		margin: 0;
		font-size: 13px;
		color: hsl(var(--muted-foreground));
	}
	.summary > span + span::before {
		content: '·';
		margin: 0 6px;
		color: hsl(var(--muted-foreground) / 0.6);
	}
	.summary .state {
		font-weight: 600;
		color: hsl(var(--foreground));
	}
	.summary .late {
		color: hsl(var(--desk-overdue));
	}
	/* Phone Details opens on the item's own facts, as settings rows. */
	.fact-editors {
		display: grid;
		padding: 4px 16px 12px;
	}
	.rename-row {
		display: flex;
		min-height: 48px;
		align-items: center;
		gap: 8px;
		border-bottom: 1px solid hsl(var(--border));
		padding: 0 4px;
		text-align: left;
		color: hsl(var(--foreground));
	}
	.rename-row .label {
		flex: none;
		font-size: 14px;
		color: hsl(var(--muted-foreground));
	}
	.rename-row .value {
		min-width: 0;
		flex: 1;
		text-align: right;
		font-size: 14px;
	}
	.info-row {
		display: flex;
		min-height: 48px;
		align-items: center;
		gap: 8px;
		border-bottom: 1px solid hsl(var(--border));
		padding: 0 4px;
		font-size: 14px;
	}
	.info-row .label {
		flex: 1;
		color: hsl(var(--muted-foreground));
	}
	.info-row .value {
		color: hsl(var(--foreground));
	}
	.rename-row:active {
		background: hsl(var(--muted));
	}
	/* What the item is linked to, after its text. */
	.connected {
		display: grid;
		gap: 8px;
		margin-top: 24px;
	}
	/* Move is neutral on hover. */
	.item-end .move:hover:not(:disabled) {
		background: hsl(var(--muted));
		color: hsl(var(--foreground));
	}
	/* Neutral surface on hover; the red text alone says it removes. */
	.item-end .remove:hover:not(:disabled) {
		background: hsl(var(--muted));
		color: hsl(var(--destructive));
	}
	/* Fingers (a tablet at full width): a 44px target around them; they look the same.
	   The phone-sized details chip gets the same. */
	@media (pointer: coarse) {
		.details-chip::after {
			content: '';
			position: absolute;
			inset: -8px 0;
		}
	}
	kbd {
		border-radius: 4px;
		border: 1px solid hsl(var(--border-strong));
		padding: 0 4px;
		font-family: var(--font-mono);
		font-size: 11px;
		color: hsl(var(--foreground));
	}
	/* Phones: previous / next at the end of the item. */
	.walk {
		display: flex;
		flex: none;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-top: 24px;
		border-top: 1px solid hsl(var(--border));
		padding-top: 12px;
	}
	.table-body .walk {
		margin: 0;
		padding: 8px 12px calc(8px + env(safe-area-inset-bottom, 0px));
	}
	.walk > button,
	.walk-page {
		display: inline-flex;
		min-height: 44px;
		align-items: center;
		gap: 4px;
		border-radius: 8px;
		padding: 0 10px;
		font-size: 13px;
		font-weight: 500;
		color: hsl(var(--muted-foreground));
	}
	.walk > button:active:not(:disabled),
	.walk-page:active {
		background: hsl(var(--muted));
	}
	.walk > button:disabled {
		opacity: 0.3;
	}
	.walk-pos {
		font-size: 11px;
		color: hsl(var(--muted-foreground));
	}
	/* Without motion the leaving item stays in view until the next one replaces it,
	   instead of ending on the slide-off's invisible last frame. */
	@media (prefers-reduced-motion: reduce) {
		.body.leaving {
			animation: none;
		}
	}
</style>
