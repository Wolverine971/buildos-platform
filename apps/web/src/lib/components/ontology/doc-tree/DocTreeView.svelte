<!-- apps/web/src/lib/components/ontology/doc-tree/DocTreeView.svelte -->
<!--
	DocTreeView - Main document tree container

	Features:
	- Fetches tree data from API
	- Manages expanded/collapsed state
	- Persists expansion to localStorage
	- Polls for real-time updates (30s)
	- Shows loading skeleton
	- Shows unlinked documents section
	- Shows project images: an Images shelf on top, filed images under their document
	- Shows archived documents section
	- Context menu support

	Inkprint Design:
	- Card container with frame texture
	- Semantic color tokens
-->
<script lang="ts">
	import { browser } from '$app/environment';
	import { onMount, onDestroy } from 'svelte';
	import {
		Archive,
		ChevronDown,
		FileText,
		ImagePlus,
		Plus,
		RefreshCw,
		Table2 as Table,
		X
	} from '$lib/icons/lucide';
	import type { LoadedTable } from '@buildos/shared-agent-ops/tables';
	import { tableRowCountOf } from '$lib/components/table-surfaces/table-surface-utils';
	import { toastService } from '$lib/stores/toast.store';
	import {
		buildAbsolutePublicPageUrl,
		buildPublicPageUrlPath,
		copyTextToClipboard
	} from '$lib/utils/public-page-url';
	import DocTreeNode from './DocTreeNode.svelte';
	import { treeWithoutRemoved } from '$lib/components/projects/desktop/reader-removals.svelte';
	import DocTreeSkeleton from './DocTreeSkeleton.svelte';
	import DocTreeContextMenu from './DocTreeContextMenu.svelte';
	import UnlinkedDocuments from './UnlinkedDocuments.svelte';
	import DocTreeUpdateNotification from './DocTreeUpdateNotification.svelte';
	import DocTreeDragLayer from './DocTreeDragLayer.svelte';
	import DocTreeImageShelf from './DocTreeImageShelf.svelte';
	import DocTreeFileShelf from './DocTreeFileShelf.svelte';
	import DocTreeArtifactShelf from './DocTreeArtifactShelf.svelte';
	import AssetDetailModal from '$lib/components/ontology/AssetDetailModal.svelte';
	import ImageUploadModal from '$lib/components/ontology/ImageUploadModal.svelte';
	import {
		groupTreeImages,
		treeImageViewerOrder,
		type DocTreeImage,
		type DocTreeImageLink
	} from './tree-images';
	import { projectImageEvents } from '$lib/stores/projectImageEvents';
	import { documentShareEvents } from '$lib/stores/document-share-events';
	import type { DocumentShareMark } from '$lib/types/document-share';
	import { dataMutationEvents, mutationAffectsProject } from '$lib/stores/projectDataMutations';
	import { createDragDropState } from './useDragDrop.svelte';
	import { containsPinnedNode } from './drop-geometry';
	import { enrichTreeNodes, collectDocIds } from '$lib/services/ontology/doc-structure.service';
	import type {
		DocStructure,
		OntoDocument,
		EnrichedDocTreeNode,
		GetDocTreeResponse
	} from '$lib/types/onto-api';

	interface Props {
		projectId: string;
		canEdit?: boolean;
		onOpenDocument: (id: string) => void;
		onCreateDocument: (parentId?: string | null) => void;
		onMoveDocument?: (id: string) => void;
		onDeleteDocument?: (id: string, hasChildren: boolean) => void;
		onDataLoaded?: (data: {
			structure: DocStructure;
			documents: Record<string, OntoDocument>;
			unlinked: OntoDocument[];
			archived: OntoDocument[];
		}) => void;
		selectedDocumentId?: string | null;
		maxInitialDepth?: number;
		pollInterval?: number;
		enableDragDrop?: boolean;
		initialStructure?: DocStructure | null;
		initialDocuments?: Record<string, OntoDocument>;
		initialUnlinked?: OntoDocument[];
		initialArchived?: OntoDocument[];
		/** This project's "Shared with sub-projects" folder, badged in the tree. */
		sharedFolderId?: string | null;
		/** Sub-projects that see the shared folder. */
		sharedCount?: number;
	}

	let {
		projectId,
		canEdit = true,
		onOpenDocument,
		onCreateDocument,
		onMoveDocument,
		onDeleteDocument,
		onDataLoaded,
		selectedDocumentId = null,
		maxInitialDepth = 3,
		pollInterval = 30000,
		enableDragDrop = true,
		initialStructure = null,
		initialDocuments = {},
		initialUnlinked = [],
		initialArchived = [],
		sharedFolderId = null,
		sharedCount = 0
	}: Props = $props();

	function getInitialStructure() {
		return initialStructure;
	}

	function getInitialDocuments() {
		return initialDocuments;
	}

	function getInitialUnlinked() {
		return initialUnlinked;
	}

	function getInitialArchived() {
		return initialArchived;
	}

	// State
	let loading = $state(getInitialStructure() === null);
	let error = $state<string | null>(null);
	// Replaced whole on every load, never edited in place: no deep tracking needed.
	let structure = $state.raw<DocStructure | null>(getInitialStructure());
	let documents = $state.raw<Record<string, OntoDocument>>(getInitialDocuments());
	let unlinked = $state.raw<OntoDocument[]>(getInitialUnlinked());
	let archived = $state.raw<OntoDocument[]>(getInitialArchived());
	let archivedExpanded = $state(false);
	let expandedIds = $state<Set<string>>(new Set());
	let currentVersion = $state(getInitialStructure()?.version ?? 0);
	let hasUpdate = $state(false);
	let treeRequest = 0;

	// Project images (placement lives in onto_asset_links, never in doc_structure)
	let treeImages = $state<DocTreeImage[]>([]);
	let treeImageLinks = $state<DocTreeImageLink[]>([]);
	let imagesLoaded = $state(false);
	let imagesRequest = 0;
	let lastImagesFetchAt = 0;
	let viewerImageId = $state<string | null>(null);
	let viewerOpen = $state(false);
	let uploadOpen = $state(false);

	// New table (a document.table placed in this tree)
	let newTableOpen = $state(false);
	let newTableParentId = $state<string | null>(null);

	// Parent snapshots arrive after chat/editor writes. Preserve disclosure and
	// selection state while replacing the data, without a second tree request.
	$effect(() => {
		if (!initialStructure) return;
		void fetchImages({ skipIfRecent: true });
		treeRequest += 1;
		structure = initialStructure;
		documents = initialDocuments;
		unlinked = initialUnlinked;
		archived = initialArchived;
		currentVersion = initialStructure.version;
		hasUpdate = false;
		loading = false;
		error = null;
	});

	// Context menu state
	let contextMenuOpen = $state(false);
	let contextMenuPosition = $state({ x: 0, y: 0 });
	let contextMenuNode = $state<EnrichedDocTreeNode | null>(null);

	// Tree container ref
	let treeContainerRef: HTMLElement | null = $state(null);

	// Build node lookup maps for drag-drop
	const nodeMap = $derived.by(() => {
		const map = new Map<string, EnrichedDocTreeNode>();
		function traverse(nodes: EnrichedDocTreeNode[]) {
			for (const node of nodes) {
				map.set(node.id, node);
				if (node.children) traverse(node.children);
			}
		}
		traverse(enrichedTree);
		return map;
	});

	const parentMap = $derived.by(() => {
		const map = new Map<string, string | null>();
		function traverse(nodes: EnrichedDocTreeNode[], parentId: string | null) {
			for (const node of nodes) {
				map.set(node.id, parentId);
				if (node.children) traverse(node.children, node.id);
			}
		}
		traverse(enrichedTree, null);
		return map;
	});

	const indexMap = $derived.by(() => {
		const map = new Map<string, number>();
		function traverse(nodes: EnrichedDocTreeNode[]) {
			nodes.forEach((node, index) => {
				map.set(node.id, index);
				if (node.children) traverse(node.children);
			});
		}
		traverse(enrichedTree);
		return map;
	});

	// Undo notification state
	let showUndoHint = $state(false);
	let undoHintTimeout: ReturnType<typeof setTimeout> | null = null;

	function showUndoNotification() {
		showUndoHint = true;
		if (undoHintTimeout) clearTimeout(undoHintTimeout);
		undoHintTimeout = setTimeout(() => {
			showUndoHint = false;
		}, 3000);
	}

	// Drag-drop state
	const dragDrop = $derived.by(() => {
		if (!enableDragDrop) return null;

		return createDragDropState({
			onMove: handleDragMove,
			getNodeElement: (nodeId) => {
				if (!treeContainerRef) return null;
				return treeContainerRef.querySelector(
					`[data-node-id="${nodeId}"]`
				) as HTMLElement | null;
			},
			getNodeById: (nodeId) => nodeMap.get(nodeId) ?? null,
			getParentId: (nodeId) => parentMap.get(nodeId) ?? null,
			getNodeIndex: (nodeId) => indexMap.get(nodeId) ?? 0,
			getDescendantIds: (nodeId) => {
				const node = nodeMap.get(nodeId);
				if (!node?.children) return new Set<string>();
				return collectDocIds(node.children);
			},
			getTreeContainer: () => treeContainerRef,
			isPinned: (nodeId) => nodeId === sharedFolderId,
			onUndo: () => {
				// Refresh after undo
				fetchTree(false);
			}
		});
	});

	// Handle drag move - calls API and refreshes tree
	async function handleDragMove(
		documentId: string,
		newParentId: string | null,
		position: number
	): Promise<{ success: boolean; error?: string }> {
		try {
			const res = await fetch(`/api/onto/projects/${projectId}/doc-tree/move`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					document_id: documentId,
					new_parent_id: newParentId,
					new_position: position
				})
			});

			if (!res.ok) {
				const data = await res.json().catch(() => ({}));
				if (res.status === 409) {
					// Conflict - tree was modified
					hasUpdate = true;
					return { success: false, error: 'Tree was modified. Please refresh.' };
				}
				return { success: false, error: data.error || 'Failed to move document' };
			}

			const data = await res.json();
			// Update local state with new structure
			structure = data.data.structure;
			currentVersion = data.data.structure.version;
			unlinked = unlinked.filter((doc) => doc.id !== documentId);
			publishDataLoaded(data.data.structure, documents, unlinked, archived);

			// Ensure parent is expanded so moved item is visible
			if (newParentId) {
				const newSet = new Set(expandedIds);
				newSet.add(newParentId);
				expandedIds = newSet;
				saveExpandedState();
			}

			// Show undo hint
			showUndoNotification();

			return { success: true };
		} catch (err) {
			const message = err instanceof Error ? err.message : 'Failed to move document';
			return { success: false, error: message };
		}
	}

	// Drag event handlers
	function handleDragStart(e: MouseEvent, node: EnrichedDocTreeNode, element: HTMLElement) {
		dragDrop?.handleMouseDown(e, node, element);
	}

	function handleDragOver(e: MouseEvent, node: EnrichedDocTreeNode, element: HTMLElement) {
		if (!dragDrop?.state.isDragging) return;
		const rect = element.getBoundingClientRect();
		dragDrop.updateDropZone(node, e.clientY, rect);
	}

	function handleTouchStart(e: TouchEvent, node: EnrichedDocTreeNode, element: HTMLElement) {
		dragDrop?.handleTouchStart(e, node, element);
	}

	function handleDropInside(node: EnrichedDocTreeNode) {
		dragDrop?.setDropInside(node);
	}

	// Global mouse/touch handlers for drag
	function handleGlobalMouseMove(e: MouseEvent) {
		dragDrop?.handleMouseMove(e);
	}

	function handleGlobalMouseUp(e: MouseEvent) {
		dragDrop?.handleMouseUp(e);
	}

	function handleGlobalTouchMove(e: TouchEvent) {
		dragDrop?.handleTouchMove(e);
	}

	function handleGlobalTouchEnd(e: TouchEvent) {
		dragDrop?.handleTouchEnd(e);
	}

	function handleGlobalTouchCancel() {
		dragDrop?.handleTouchCancel();
	}

	const EDITABLE_SELECTOR =
		'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

	function isEditableTarget(target: Element): boolean {
		return (
			(target instanceof HTMLElement && target.isContentEditable) ||
			target.closest(EDITABLE_SELECTOR) !== null
		);
	}

	// The listener is on document so Escape can cancel a drag from anywhere, but
	// Cmd/Ctrl+X/V/Z only belong to the tree: outside it (or in a text field) they
	// must keep their native cut/paste/undo meaning.
	function handleKeyDown(e: KeyboardEvent) {
		if (!dragDrop) return;
		const cancelsDrag = e.key === 'Escape' && dragDrop.state.isDragging;
		if (!cancelsDrag) {
			const target = e.target;
			if (!(target instanceof Element) || !treeContainerRef?.contains(target)) return;
			if (isEditableTarget(target)) return;
		}
		dragDrop.handleKeyDown(e);
	}

	/**
	 * An archived document can still sit in the stored tree. It belongs to the
	 * Archived section below, so it leaves the tree here and its live children
	 * move up to its place (the same rule chat reads and the project reader use).
	 * Left in, it rendered as a live row "updated just now".
	 */
	function withoutArchivedNodes(
		nodes: DocStructure['root'],
		archivedIds: ReadonlySet<string>
	): DocStructure['root'] {
		return nodes.flatMap((node) => {
			const children = node.children
				? withoutArchivedNodes(node.children, archivedIds)
				: undefined;
			if (archivedIds.has(node.id)) return children ?? [];
			return [children === undefined ? node : { ...node, children }];
		});
	}

	// Derived enriched tree
	const enrichedTree = $derived.by(() => {
		if (!structure || !structure.root) return [];
		const root =
			archived.length > 0
				? withoutArchivedNodes(structure.root, new Set(archived.map((doc) => doc.id)))
				: structure.root;
		// Docs archived from the reader leave at once (their children move up).
		return enrichTreeNodes(treeWithoutRemoved(root), documents, 0, []);
	});

	/** Row-count pills for table nodes, read from props.table.row_count (no rows loaded). */
	const tableRowCounts = $derived.by(() => {
		const counts = new Map<string, number>();
		for (const doc of [...Object.values(documents), ...unlinked]) {
			const count = tableRowCountOf(doc as { props?: unknown });
			if (count !== null) counts.set(doc.id, count);
		}
		return counts;
	});

	function openNewTable(parentId: string | null) {
		newTableParentId = parentId;
		newTableOpen = true;
	}

	function closeNewTable() {
		newTableOpen = false;
		newTableParentId = null;
	}

	function handleTableCreated(table: LoadedTable) {
		const parentId = newTableParentId;
		closeNewTable();
		if (parentId && !expandedIds.has(parentId)) {
			expandedIds = new Set([...expandedIds, parentId]);
			saveExpandedState();
		}
		void fetchTree(false);
		onOpenDocument(table.document.id);
	}

	const groupedImages = $derived(
		groupTreeImages(treeImages, treeImageLinks, new Set(nodeMap.keys()))
	);
	const filedImageCount = $derived(treeImages.length - groupedImages.shelf.length);

	/** Every tree document, in tree order, for the image viewer's "In document" picker. */
	const documentOptions = $derived.by(() => {
		const options: Array<{ id: string; title: string; depth: number }> = [];
		function traverse(nodes: EnrichedDocTreeNode[]) {
			for (const node of nodes) {
				options.push({ id: node.id, title: node.title, depth: node.depth });
				if (node.children) traverse(node.children);
			}
		}
		traverse(enrichedTree);
		return options;
	});

	/** The image viewer's arrows walk the tree's images top to bottom. */
	const viewerImageIds = $derived(
		treeImageViewerOrder(
			groupedImages,
			documentOptions.map((option) => option.id)
		)
	);

	/**
	 * Load project images and their document links. Parent snapshots and tree loads
	 * can land back to back, so `skipIfRecent` collapses a burst into one request.
	 */
	async function fetchImages(options: { skipIfRecent?: boolean } = {}) {
		if (!browser) return;
		const now = Date.now();
		if (options.skipIfRecent && now - lastImagesFetchAt < 1500) return;
		lastImagesFetchAt = now;
		const request = ++imagesRequest;
		try {
			const res = await fetch(`/api/onto/projects/${projectId}/doc-tree/images`);
			if (!res.ok) return;
			const payload: { data?: { images?: DocTreeImage[]; links?: DocTreeImageLink[] } } =
				await res.json();
			if (request !== imagesRequest) return;
			treeImages = payload.data?.images ?? [];
			treeImageLinks = payload.data?.links ?? [];
			imagesLoaded = true;
		} catch {
			// Images are additive to the tree; a failed load keeps the last good state.
		}
	}

	// Which documents are open to someone outside the project (a mark on their rows).
	let shareMarks = $state.raw<Record<string, DocumentShareMark>>({});
	let shareMarksRequest = 0;
	async function fetchShareMarks() {
		if (!browser) return;
		const request = ++shareMarksRequest;
		try {
			const res = await fetch(`/api/onto/projects/${projectId}/document-shares`);
			if (!res.ok) return;
			const payload: { data?: { marks?: Record<string, DocumentShareMark> } } =
				await res.json();
			if (request !== shareMarksRequest) return;
			shareMarks = payload.data?.marks ?? {};
		} catch {
			// Marks are additive; a failed load keeps the last good state.
		}
	}
	$effect(() => {
		let first = true;
		const unsubscribe = documentShareEvents.subscribe(() => {
			if (first) return;
			void fetchShareMarks();
		});
		first = false;
		return unsubscribe;
	});

	function openImage(imageId: string) {
		viewerImageId = imageId;
		viewerOpen = true;
	}

	// A finished chat upload or an agent write can change this project's images.
	$effect(() => {
		let first = true;
		const unsubscribeImages = projectImageEvents.subscribe((event) => {
			if (first || !event || event.projectId !== projectId) return;
			void fetchImages();
		});
		const unsubscribeMutations = dataMutationEvents.subscribe((event) => {
			if (first || !event || !mutationAffectsProject(event.summary, projectId)) return;
			// Images only move with documents. A receipt that lists nothing but task, goal,
			// plan, milestone, risk or event writes cannot have changed them.
			const mutations = event.summary.mutations;
			if (
				mutations?.length &&
				mutations.every(
					(mutation) =>
						mutation.entityKind !== null &&
						mutation.entityKind !== 'document' &&
						mutation.entityKind !== 'project'
				)
			)
				return;
			void fetchImages();
		});
		first = false;
		return () => {
			unsubscribeImages();
			unsubscribeMutations();
		};
	});

	// LocalStorage key for expanded state
	const storageKey = $derived(`doc-tree-expanded-${projectId}`);

	// Load expanded state from localStorage
	function loadExpandedState() {
		if (!browser) return;
		try {
			const stored = localStorage.getItem(storageKey);
			if (stored) {
				expandedIds = new Set(JSON.parse(stored));
			}
		} catch {
			// Ignore parse errors
		}
	}

	// Save expanded state to localStorage
	function saveExpandedState() {
		if (!browser) return;
		try {
			localStorage.setItem(storageKey, JSON.stringify([...expandedIds]));
		} catch {
			// Ignore storage errors
		}
	}

	// Auto-expand first N levels on initial load
	function autoExpandInitialLevels(nodes: EnrichedDocTreeNode[], maxDepth: number) {
		const toExpand = new Set<string>();

		function traverse(nodeList: EnrichedDocTreeNode[]) {
			for (const node of nodeList) {
				if (node.depth < maxDepth && node.type === 'folder' && node.children?.length) {
					toExpand.add(node.id);
					traverse(node.children);
				}
			}
		}

		traverse(nodes);
		return toExpand;
	}

	function publishDataLoaded(
		nextStructure: DocStructure | null = structure,
		nextDocuments: Record<string, OntoDocument> = documents,
		nextUnlinked: OntoDocument[] = unlinked,
		nextArchived: OntoDocument[] = archived
	) {
		if (!nextStructure) return;
		onDataLoaded?.({
			structure: nextStructure,
			documents: nextDocuments,
			unlinked: nextUnlinked,
			archived: nextArchived
		});
	}

	function initializeExpandedState() {
		if (!structure || expandedIds.size > 0) return;

		loadExpandedState();
		if (expandedIds.size === 0) {
			const enriched = enrichTreeNodes(structure.root, documents, 0, []);
			expandedIds = autoExpandInitialLevels(enriched, maxInitialDepth);
		}
	}

	// Fetch tree data
	async function fetchTree(isPolling = false) {
		const request = isPolling ? treeRequest : ++treeRequest;
		if (!isPolling) {
			loading = true;
			error = null;
		}

		try {
			const query = isPolling
				? '?include_documents=false&include_content=false'
				: '?include_content=false';
			const res = await fetch(`/api/onto/projects/${projectId}/doc-tree${query}`);
			if (!res.ok) {
				const data = await res.json().catch(() => ({}));
				throw new Error(data.error || `Failed to load document tree`);
			}

			const data: { data: GetDocTreeResponse } = await res.json();
			if (request !== treeRequest) return;
			const newVersion = data.data.structure.version;

			if (isPolling) {
				if (currentVersion > 0 && newVersion !== currentVersion) {
					hasUpdate = true;
				}
				return;
			}

			structure = data.data.structure;
			documents = data.data.documents;
			unlinked = data.data.unlinked;
			archived = data.data.archived ?? [];
			currentVersion = newVersion;
			void fetchImages({ skipIfRecent: true });

			publishDataLoaded(structure, documents, unlinked, archived);
			initializeExpandedState();
		} catch (err) {
			if (!isPolling && request === treeRequest) {
				error = err instanceof Error ? err.message : 'Failed to load document tree';
			}
		} finally {
			if (!isPolling && request === treeRequest) {
				loading = false;
			}
		}
	}

	// Toggle expand/collapse
	function toggleExpand(id: string) {
		const newSet = new Set(expandedIds);
		if (newSet.has(id)) {
			newSet.delete(id);
		} else {
			newSet.add(id);
		}
		expandedIds = newSet;
		saveExpandedState();
	}

	// Handle context menu
	function handleContextMenu(e: MouseEvent, node: EnrichedDocTreeNode) {
		contextMenuPosition = { x: e.clientX, y: e.clientY };
		contextMenuNode = node;
		contextMenuOpen = true;
	}

	function closeContextMenu() {
		contextMenuOpen = false;
		contextMenuNode = null;
	}

	function movePinned(nodeId: string): boolean {
		return containsPinnedNode(nodeId, {
			getParentId: (id) => parentMap.get(id) ?? null,
			getNodeIndex: (id) => indexMap.get(id) ?? 0,
			getDescendantIds: (id) => {
				const node = nodeMap.get(id);
				return node?.children ? collectDocIds(node.children) : new Set<string>();
			},
			isPinned: (id) => id === sharedFolderId
		});
	}

	// Context menu actions
	function handleContextAction(action: string) {
		if (!contextMenuNode) return;

		switch (action) {
			case 'open':
				onOpenDocument(contextMenuNode.id);
				break;
			case 'create-child':
				onCreateDocument(contextMenuNode.id);
				break;
			case 'create-table':
				openNewTable(contextMenuNode.id);
				break;
			case 'move':
				// Same pin as drag and cut/paste: the shared folder (or a folder holding it) stays put.
				if (movePinned(contextMenuNode.id)) {
					toastService.info('This folder is pinned to the project');
					break;
				}
				onMoveDocument?.(contextMenuNode.id);
				break;
			case 'archive':
				onDeleteDocument?.(
					contextMenuNode.id,
					contextMenuNode.type === 'folder' && !!contextMenuNode.children?.length
				);
				break;
			case 'copy-public-link':
				void handleCopyPublicLink(contextMenuNode);
				break;
			case 'open-public-page':
				handleOpenPublicPage(contextMenuNode);
				break;
			case 'manage-public-page':
			case 'publish-public-page':
				// Both open the DocumentModal; it already has publish controls in the sidebar.
				onOpenDocument(contextMenuNode.id);
				break;
		}

		closeContextMenu();
	}

	async function handleCopyPublicLink(node: EnrichedDocTreeNode) {
		if (!node.public_slug) {
			toastService.error('This document is not public yet.');
			return;
		}
		const url = buildAbsolutePublicPageUrl({
			url_path: node.public_url_path,
			slug: node.public_slug
		});
		if (!url) return;
		const ok = await copyTextToClipboard(url);
		if (ok) {
			toastService.success('Link copied');
		} else {
			toastService.error('Failed to copy link');
		}
	}

	function handleOpenPublicPage(node: EnrichedDocTreeNode) {
		if (!node.public_slug || !browser) return;
		const path = buildPublicPageUrlPath({
			url_path: node.public_url_path,
			slug: node.public_slug
		});
		if (!path) return;
		window.open(path, '_blank', 'noopener,noreferrer');
	}

	// Refresh after update notification
	function handleRefresh() {
		hasUpdate = false;
		fetchTree(false);
	}

	function dismissUpdate() {
		hasUpdate = false;
	}

	// Polling
	let pollTimer: ReturnType<typeof setInterval> | null = null;

	function startPolling() {
		if (pollTimer || pollInterval <= 0 || !browser || document.visibilityState !== 'visible')
			return;
		pollTimer = setInterval(() => {
			void fetchTree(true);
		}, pollInterval);
	}

	function stopPolling() {
		if (pollTimer) {
			clearInterval(pollTimer);
			pollTimer = null;
		}
	}

	function handleVisibilityChange() {
		if (document.visibilityState === 'visible') {
			if (currentVersion > 0) {
				void fetchTree(true);
			}
			void fetchImages({ skipIfRecent: true });
			startPolling();
			return;
		}

		stopPolling();
	}

	$effect(() => {
		if (pollInterval <= 0) {
			stopPolling();
			return;
		}
		startPolling();
		return stopPolling;
	});

	// Lifecycle
	onMount(() => {
		void fetchImages({ skipIfRecent: true });
		void fetchShareMarks();
		if (structure) {
			loading = false;
			publishDataLoaded();
			initializeExpandedState();
		} else {
			void fetchTree();
		}
		startPolling();

		// Add global event listeners for drag
		document.addEventListener('visibilitychange', handleVisibilityChange);

		if (enableDragDrop) {
			document.addEventListener('mousemove', handleGlobalMouseMove);
			document.addEventListener('mouseup', handleGlobalMouseUp);
			document.addEventListener('touchmove', handleGlobalTouchMove, { passive: false });
			document.addEventListener('touchend', handleGlobalTouchEnd);
			document.addEventListener('touchcancel', handleGlobalTouchCancel);
			document.addEventListener('keydown', handleKeyDown);
		}
	});

	onDestroy(() => {
		stopPolling();
		dragDrop?.cleanup();

		// Remove global event listeners
		if (browser) {
			document.removeEventListener('visibilitychange', handleVisibilityChange);
		}

		if (browser && enableDragDrop) {
			document.removeEventListener('mousemove', handleGlobalMouseMove);
			document.removeEventListener('mouseup', handleGlobalMouseUp);
			document.removeEventListener('touchmove', handleGlobalTouchMove);
			document.removeEventListener('touchend', handleGlobalTouchEnd);
			document.removeEventListener('touchcancel', handleGlobalTouchCancel);
			document.removeEventListener('keydown', handleKeyDown);
		}
	});

	// Expose refresh for parent components
	export function refresh() {
		hasUpdate = false;
		fetchTree(false);
		void fetchImages();
	}
</script>

<div class="doc-tree-container" bind:this={treeContainerRef}>
	<!-- Drag layer (ghost element, insertion lines) -->
	{#if enableDragDrop && dragDrop}
		<DocTreeDragLayer state={dragDrop.state} />
	{/if}

	<!-- Update notification -->
	{#if hasUpdate}
		<DocTreeUpdateNotification onRefresh={handleRefresh} onDismiss={dismissUpdate} />
	{/if}

	<!-- Images shelf: unfiled project images, front and center above the documents -->
	{#if imagesLoaded && groupedImages.shelf.length > 0}
		<DocTreeImageShelf
			images={groupedImages.shelf}
			filedCount={filedImageCount}
			{canEdit}
			onOpenImage={openImage}
			onAddImage={() => (uploadOpen = true)}
		/>
	{/if}

	<!-- Files shelf: the project's PDFs, under the images. It loads its own list. -->
	<DocTreeFileShelf {projectId} {canEdit} />

	<!-- Artifacts shelf: interactive pages saved from the project's chat. Hidden while there are none. -->
	<DocTreeArtifactShelf {projectId} />

	{#if imagesLoaded && canEdit}
		<div class="flex min-h-11 items-center justify-between gap-2 px-3">
			<div class="flex items-center gap-1">
				{#if groupedImages.shelf.length === 0}
					<button
						type="button"
						onclick={() => (uploadOpen = true)}
						class="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pressable"
					>
						<ImagePlus class="h-3.5 w-3.5" />Add image
					</button>
				{/if}
				<button
					type="button"
					onclick={() => openNewTable(null)}
					class="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pressable"
				>
					<Table class="h-3.5 w-3.5" />New table
				</button>
			</div>
			{#if !loading && !error && enrichedTree.length > 0}<span
					class="doc-tree-updated-head hidden text-xs text-muted-foreground sm:inline {enableDragDrop
						? 'mr-10'
						: ''}">Updated</span
				>{/if}
		</div>
	{/if}

	<!-- Loading state -->
	{#if loading}
		<DocTreeSkeleton count={5} />
	{:else if error}
		<!-- Error state -->
		<div class="flex flex-col items-center gap-3 px-4 py-6 text-center">
			<FileText class="h-5 w-5 text-muted-foreground" aria-hidden="true" />
			<p class="text-sm text-destructive">{error}</p>
			<button
				type="button"
				onclick={() => fetchTree()}
				class="inline-flex min-h-[44px] items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-foreground transition-colors hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none pressable"
			>
				<RefreshCw class="w-3.5 h-3.5" />
				Retry
			</button>
		</div>
	{:else if enrichedTree.length === 0 && unlinked.length === 0 && archived.length === 0}
		<!-- Empty state -->
		<div class="flex flex-col items-center gap-3 px-4 py-6 bg-muted/30 tx tx-bloom tx-weak">
			<FileText class="h-5 w-5 text-muted-foreground" aria-hidden="true" />
			<div class="text-center">
				<p class="text-sm text-foreground">No documents yet</p>
				<p class="text-xs text-muted-foreground">Add notes, research, or drafts</p>
			</div>
			{#if canEdit}
				<div class="flex flex-wrap items-center justify-center gap-2">
					<button
						type="button"
						onclick={() => onCreateDocument(null)}
						class="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-accent px-3 py-2 text-xs font-medium text-accent-foreground transition-colors hover:bg-accent/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card motion-reduce:transition-none pressable"
					>
						<Plus class="w-3.5 h-3.5" />
						Create document
					</button>
					<button
						type="button"
						onclick={() => openNewTable(null)}
						class="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs font-medium text-foreground transition-colors hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card motion-reduce:transition-none pressable"
					>
						<Table class="w-3.5 h-3.5" />
						New table
					</button>
				</div>
			{/if}
		</div>
	{:else}
		{#if !(imagesLoaded && canEdit)}
			<div
				class="doc-tree-updated-head hidden justify-end px-4 pt-1 text-xs text-muted-foreground sm:flex {enableDragDrop
					? 'pr-16'
					: ''}"
			>
				Updated
			</div>
		{/if}
		<!-- Tree view -->
		<div class="doc-tree py-1">
			{#each enrichedTree as node (node.id)}
				<DocTreeNode
					{node}
					{expandedIds}
					onToggleExpand={toggleExpand}
					{onOpenDocument}
					onContextMenu={handleContextMenu}
					selectedId={selectedDocumentId}
					dragState={dragDrop?.state ?? null}
					onDragStart={enableDragDrop ? handleDragStart : undefined}
					onDragOver={enableDragDrop ? handleDragOver : undefined}
					onTouchStart={enableDragDrop ? handleTouchStart : undefined}
					onDropInside={enableDragDrop ? handleDropInside : undefined}
					canDrag={enableDragDrop}
					cutNodeId={dragDrop?.state.cutNode?.id ?? null}
					onFocus={(nodeId) => dragDrop?.setFocusedNode(nodeId)}
					imagesByDocumentId={groupedImages.byDocumentId}
					onOpenImage={(imageId) => openImage(imageId)}
					{sharedFolderId}
					{sharedCount}
					{tableRowCounts}
					{shareMarks}
				/>
			{/each}
		</div>

		<!-- Unlinked documents -->
		{#if unlinked.length > 0}
			<UnlinkedDocuments
				documents={unlinked}
				{onOpenDocument}
				enableDrag={enableDragDrop}
				onDragStart={enableDragDrop ? handleDragStart : undefined}
				onTouchStart={enableDragDrop ? handleTouchStart : undefined}
				dragState={dragDrop?.state ?? null}
			/>
		{/if}

		<!-- Archived documents -->
		{#if archived.length > 0}
			<div class="mt-3 border-t border-border pt-3">
				<button
					type="button"
					onclick={() => (archivedExpanded = !archivedExpanded)}
					class="flex min-h-[44px] w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none pressable"
					aria-expanded={archivedExpanded}
					aria-controls="archived-document-list"
				>
					<Archive class="w-3.5 h-3.5" />
					<span>Archived documents</span>
					<span class="font-mono text-xs tabular-nums">{archived.length}</span>
					<ChevronDown
						class="ml-auto h-3.5 w-3.5 shrink-0 transition-transform motion-reduce:transition-none {archivedExpanded
							? 'rotate-180'
							: ''}"
					/>
				</button>

				{#if archivedExpanded}
					<div id="archived-document-list" class="mt-1 space-y-1 pl-2">
						{#each archived as doc (doc.id)}
							<button
								type="button"
								onclick={() => onOpenDocument(doc.id)}
								class="flex min-h-[44px] w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none pressable"
							>
								<Archive class="w-3.5 h-3.5 text-muted-foreground" />
								<span class="truncate">{doc.title}</span>
							</button>
						{/each}
					</div>
				{/if}
			</div>
		{/if}

		<!-- Cut indicator -->
		{#if dragDrop?.state.cutNode}
			<div
				class="fixed bottom-20 left-1/2 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm shadow-ink-strong"
				role="status"
				aria-live="polite"
			>
				<span class="text-muted-foreground">Cut:</span>
				<span class="min-w-0 truncate font-medium text-foreground">
					{dragDrop.state.cutNode.title}
				</span>
				<span class="ml-2 hidden shrink-0 text-xs text-muted-foreground sm:inline">
					{navigator.platform.toUpperCase().indexOf('MAC') >= 0 ? '⌘V' : 'Ctrl+V'} to paste
				</span>
				<button
					type="button"
					onclick={() => dragDrop?.clearCut()}
					class="ml-1 inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none pressable"
					aria-label="Cancel cut"
				>
					<X class="h-4 w-4" />
				</button>
			</div>
		{/if}

		<!-- Undo hint -->
		{#if showUndoHint}
			<div
				class="undo-hint fixed bottom-4 left-1/2 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2 rounded-lg border border-accent/30 bg-accent/10 px-3 py-2 text-sm text-foreground shadow-ink"
				role="status"
				aria-live="polite"
			>
				<span>Document moved</span>
				<button
					type="button"
					onclick={() => dragDrop?.undo()}
					class="inline-flex min-h-[44px] shrink-0 items-center rounded-md px-2 font-medium text-accent underline underline-offset-2 transition-colors hover:bg-accent/10 hover:text-accent/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none pressable"
				>
					Undo ({navigator.platform.toUpperCase().indexOf('MAC') >= 0 ? '⌘Z' : 'Ctrl+Z'})
				</button>
			</div>
		{/if}
	{/if}

	<AssetDetailModal
		bind:isOpen={viewerOpen}
		{projectId}
		assetId={viewerImageId}
		assetIds={viewerImageIds}
		{canEdit}
		{documentOptions}
		onUpdated={() => void fetchImages()}
		onDeleted={() => void fetchImages()}
		onClose={() => (viewerImageId = null)}
	/>

	{#if canEdit}
		<ImageUploadModal
			bind:isOpen={uploadOpen}
			{projectId}
			onUploaded={() => {
				void fetchImages();
			}}
		/>
	{/if}

	{#if canEdit && newTableOpen}
		{#await import('$lib/components/tables/NewTableDialog.svelte') then { default: NewTableDialog }}
			<NewTableDialog
				{projectId}
				parentId={newTableParentId}
				onCreated={handleTableCreated}
				onClose={closeNewTable}
			/>
		{/await}
	{/if}

	<!-- Context menu -->
	{#if contextMenuOpen && contextMenuNode}
		<DocTreeContextMenu
			position={contextMenuPosition}
			node={contextMenuNode}
			{canEdit}
			pinned={contextMenuNode.id === sharedFolderId}
			onAction={handleContextAction}
			onClose={closeContextMenu}
		/>
	{/if}
</div>

<style>
	.doc-tree-container {
		position: relative;
	}

	@keyframes fade-in {
		from {
			opacity: 0;
			transform: translateX(-50%) translateY(8px);
		}
		to {
			opacity: 1;
			transform: translateX(-50%) translateY(0);
		}
	}

	@media (prefers-reduced-motion: no-preference) {
		.undo-hint {
			animation: fade-in 180ms ease-out;
		}
	}
</style>
