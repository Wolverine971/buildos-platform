// packages/agentic-chat-runtime/src/tools/ontology-structure-reads.ts
// Phase 4 Slice 18 S3-T9: project graph and document-structure reads.

import { getDocTree } from '@buildos/shared-agent-ops/ontology/doc-structure.service';
import type { GetDocTreeResponse } from '@buildos/shared-agent-ops/ontology/onto-api';
import { loadProjectGraphData } from '@buildos/shared-agent-ops/ontology/project-graph-loader';
import type { AgenticChatSharedReadContextV1 } from './ontology-reads';
import { stripInternalPayloadFields } from './ontology-reads';
import { loadReadableOntologyDetailRow } from './ontology-detail-reads';
import { isArchivedOrDeletedRecord, type RecordScopeEntity } from './record-scope';

export interface SharedGetOntoProjectGraphArgs {
	project_id: string;
}

export interface SharedGetDocumentTreeArgs {
	project_id: string;
	include_documents?: boolean;
	include_content?: boolean;
	/** 'skeleton' adds each document's headings (from the saved outline, no body read). */
	detail?: 'titles' | 'skeleton';
	/** With detail 'skeleton': only these documents get headings. The tree still lists all. */
	document_ids?: string[];
	/** Read one folder's branch instead of the whole tree. */
	root_document_id?: string;
}

export interface SharedGetDocumentPathArgs {
	document_id: string;
	project_id?: string;
}

export type OntoProjectGraphPayload = {
	graph: Record<string, any>;
	metadata: {
		projectId: string;
		queryPattern: 'project-graph-loader';
		generatedAt: string;
	};
};

/** One heading of a document skeleton: [level 1-6, text, words in the section]. */
export type DocumentSkeletonHeading = [number, string, number];

export type AgentDocumentTreePayload = {
	structure: GetDocTreeResponse['structure'];
	documents: Record<string, any>;
	unlinked: any[];
	message: string;
	detail?: 'titles' | 'skeleton';
	/** Headings per document id, present for detail 'skeleton'. */
	skeletons?: Record<string, DocumentSkeletonHeading[]>;
};

const MAX_SKELETON_HEADINGS_PER_DOCUMENT = 40;

const HEADING_ENTITIES: Record<string, string> = {
	'&amp;': '&',
	'&lt;': '<',
	'&gt;': '>',
	'&quot;': '"',
	'&#39;': "'"
};

/** Flattens a saved `onto_documents.outline` into [level, text, words] rows, in reading order. */
export function skeletonFromOutline(outline: unknown): DocumentSkeletonHeading[] {
	const nodes =
		outline && typeof outline === 'object' && Array.isArray((outline as any).nodes)
			? ((outline as any).nodes as unknown[])
			: [];
	const rows: DocumentSkeletonHeading[] = [];
	const walk = (list: unknown[]) => {
		for (const raw of list) {
			if (rows.length >= MAX_SKELETON_HEADINGS_PER_DOCUMENT) return;
			if (!raw || typeof raw !== 'object') continue;
			const node = raw as Record<string, unknown>;
			const text =
				typeof node.text === 'string'
					? node.text
							.replace(
								/&(?:amp|lt|gt|quot|#39);/g,
								(entity) => HEADING_ENTITIES[entity] ?? entity
							)
							.trim()
					: '';
			if (text) {
				rows.push([
					typeof node.level === 'number' ? node.level : 1,
					text.length > 140 ? `${text.slice(0, 137)}...` : text,
					typeof node.word_count === 'number' ? node.word_count : 0
				]);
			}
			if (Array.isArray(node.children)) walk(node.children);
		}
	};
	walk(nodes);
	return rows;
}

function findTreeNode(nodes: unknown, id: string): Record<string, unknown> | null {
	if (!Array.isArray(nodes)) return null;
	for (const node of nodes) {
		if (!node || typeof node !== 'object') continue;
		const record = node as Record<string, unknown>;
		if (record.id === id) return record;
		const found = findTreeNode(record.children, id);
		if (found) return found;
	}
	return null;
}

function collectTreeNodeIds(nodes: unknown, into: Set<string>): Set<string> {
	if (!Array.isArray(nodes)) return into;
	for (const node of nodes) {
		if (!node || typeof node !== 'object') continue;
		const record = node as Record<string, unknown>;
		if (typeof record.id === 'string') into.add(record.id);
		collectTreeNodeIds(record.children, into);
	}
	return into;
}

function countDocumentTreeNodes(nodes: unknown): number {
	if (!Array.isArray(nodes)) return 0;

	let count = 0;
	for (const node of nodes) {
		if (!node || typeof node !== 'object') continue;
		const record = node as Record<string, unknown>;
		if (typeof record.id !== 'string') continue;
		count += 1;
		count += countDocumentTreeNodes(record.children);
	}
	return count;
}

const GRAPH_RECORD_KINDS: ReadonlyArray<[string, RecordScopeEntity]> = [
	['tasks', 'task'],
	['goals', 'goal'],
	['plans', 'plan'],
	['milestones', 'milestone'],
	['risks', 'risk'],
	['documents', 'document']
];

/**
 * Chat's graph reads the present (tasker 113): archived records and the edges
 * that reach them stay out. The web graph route keeps its own full view.
 */
export function currentGraphOnly(graph: Record<string, any>): Record<string, any> {
	const dropped = new Set<string>();
	const scoped: Record<string, any> = { ...graph };
	for (const [key, entity] of GRAPH_RECORD_KINDS) {
		if (!Array.isArray(graph[key])) continue;
		scoped[key] = graph[key].filter((row: Record<string, any>) => {
			if (!isArchivedOrDeletedRecord(row, entity)) return true;
			dropped.add(row.id);
			return false;
		});
	}
	if (dropped.size > 0 && Array.isArray(graph.edges)) {
		scoped.edges = graph.edges.filter(
			(edge: Record<string, any>) => !dropped.has(edge.src_id) && !dropped.has(edge.dst_id)
		);
	}
	return scoped;
}

// An archived document can still sit in doc_structure (the connector's archive
// never touched the tree). Its live children move up to its place.
function withoutArchivedNodes(nodes: unknown, archivedIds: ReadonlySet<string>): unknown {
	if (!Array.isArray(nodes)) return nodes;
	return nodes.flatMap((node) => {
		if (!node || typeof node !== 'object') return [node];
		const record = node as Record<string, unknown>;
		const children = withoutArchivedNodes(record.children, archivedIds);
		if (typeof record.id === 'string' && archivedIds.has(record.id)) {
			return Array.isArray(children) ? children : [];
		}
		return [record.children === undefined ? record : { ...record, children }];
	});
}

/** Route-compatible graph payload after project access has already been established. */
export async function loadOntoProjectGraphPayload(
	client: AgenticChatSharedReadContextV1['client'],
	projectId: string,
	now: () => Date = () => new Date()
): Promise<OntoProjectGraphPayload> {
	const graph = await loadProjectGraphData(client, projectId, {
		excludeCompletedTasks: true
	});

	return {
		graph: stripInternalPayloadFields(graph) as unknown as Record<string, any>,
		metadata: {
			projectId,
			queryPattern: 'project-graph-loader',
			generatedAt: now().toISOString()
		}
	};
}

export async function getOntoProjectGraph(
	context: AgenticChatSharedReadContextV1,
	args: SharedGetOntoProjectGraphArgs,
	now?: () => Date
): Promise<OntoProjectGraphPayload & { message: string }> {
	if (!args.project_id) throw new Error('project_id is required for get_onto_project_graph');

	await context.access.assertProjectAccess(args.project_id, 'read');
	const payload = await loadOntoProjectGraphPayload(context.client, args.project_id, now);
	return {
		...payload,
		graph: currentGraphOnly(payload.graph),
		message: 'Complete ontology project graph loaded.'
	};
}

/** Route-compatible tree payload after project access has already been established. */
export async function loadDocumentTreePayload(
	client: AgenticChatSharedReadContextV1['client'],
	projectId: string,
	options: { includeDocuments: boolean; includeContent: boolean }
): Promise<GetDocTreeResponse> {
	return getDocTree(client, projectId, options);
}

export async function getDocumentTree(
	context: AgenticChatSharedReadContextV1,
	args: SharedGetDocumentTreeArgs
): Promise<AgentDocumentTreePayload> {
	if (!args.project_id) throw new Error('project_id is required for get_document_tree');

	await context.access.assertProjectAccess(args.project_id, 'read');
	const includeDocuments = args.include_documents === true;
	const includeContent = includeDocuments && args.include_content === true;
	// Document metadata is always read: it is how archived nodes are recognized.
	// Unlike detail reads, this tool forwards the route payload without the
	// internal-field sanitizer.
	const tree = await loadDocumentTreePayload(context.client, args.project_id, {
		includeDocuments: true,
		includeContent
	});

	// Chat reads the present (tasker 113): archived documents leave the tree, the
	// document map and the unlinked list.
	const archivedIds = new Set<string>([
		...(tree.archived ?? []).map((doc: any) => String(doc?.id)),
		...Object.values(tree.documents ?? {})
			.filter((doc: any) => isArchivedOrDeletedRecord(doc ?? {}, 'document'))
			.map((doc: any) => String(doc.id))
	]);
	let structure =
		archivedIds.size > 0 && tree.structure
			? {
					...tree.structure,
					root: withoutArchivedNodes(
						tree.structure.root,
						archivedIds
					) as typeof tree.structure.root
				}
			: tree.structure;
	const branchId = typeof args.root_document_id === 'string' ? args.root_document_id.trim() : '';
	if (branchId) {
		const branch = findTreeNode(structure?.root, branchId);
		if (!branch) {
			throw new Error(
				"root_document_id is not a document in this project's tree. Use an id from a tree read."
			);
		}
		structure = { ...structure, root: [branch] as unknown as typeof tree.structure.root };
	}
	const documents = includeDocuments
		? Object.fromEntries(
				Object.entries(tree.documents ?? {}).filter(([id]) => !archivedIds.has(id))
			)
		: {};
	const unlinked = includeDocuments
		? (tree.unlinked ?? []).filter((doc: any) => !archivedIds.has(String(doc?.id)))
		: [];

	const documentCount = countDocumentTreeNodes(structure?.root);
	const unlinkedCount = unlinked.length;
	const unlinkedMessage = includeDocuments
		? unlinkedCount > 0
			? `${unlinkedCount} documents are not in the tree structure.`
			: 'All documents are organized in the tree.'
		: 'Unlinked documents not included (set include_documents=true to list them).';
	const archivedMessage =
		archivedIds.size > 0 ? ` ${archivedIds.size} archived documents are hidden.` : '';

	const payload: AgentDocumentTreePayload = {
		structure,
		documents,
		unlinked,
		message: `Document tree loaded with ${documentCount} nodes. ${unlinkedMessage}${archivedMessage}`
	};
	if (args.detail !== 'skeleton') return payload;

	// Skeletons come from the saved outline column: no document body is read.
	const shownIds = collectTreeNodeIds(structure?.root, new Set<string>());
	const wanted = Array.isArray(args.document_ids)
		? new Set(args.document_ids.filter((id): id is string => typeof id === 'string'))
		: null;
	const { data: outlineRows, error: outlineError } = await (context.client as any)
		.from('onto_documents')
		.select('id, outline')
		.eq('project_id', args.project_id)
		.is('deleted_at', null);
	if (outlineError) throw outlineError;
	const skeletons: Record<string, DocumentSkeletonHeading[]> = {};
	for (const row of (outlineRows ?? []) as Array<{ id: string; outline: unknown }>) {
		if (!shownIds.has(row.id) || (wanted && !wanted.has(row.id))) continue;
		const headings = skeletonFromOutline(row.outline);
		if (headings.length > 0) skeletons[row.id] = headings;
	}
	return { ...payload, detail: 'skeleton', skeletons };
}

export async function getDocumentPath(
	context: AgenticChatSharedReadContextV1,
	args: SharedGetDocumentPathArgs
): Promise<{
	path: Array<{ id: string; title: string }>;
	document_id: string;
	project_id: string;
	message: string;
}> {
	if (!args.document_id) throw new Error('document_id is required for get_document_path');

	let projectId = args.project_id;
	let fallbackTitle: string | undefined;

	if (!projectId) {
		const document = await loadReadableOntologyDetailRow(context, {
			table: 'onto_documents',
			id: args.document_id,
			selection: 'id, project_id, title'
		});
		if (!document) throw new Error('Document not found');
		projectId = typeof document.project_id === 'string' ? document.project_id : undefined;
		fallbackTitle = typeof document.title === 'string' ? document.title : undefined;
	} else {
		await context.access.assertProjectAccess(projectId, 'read');
	}

	if (!projectId) throw new Error('Document has no project association');

	const tree = await loadDocumentTreePayload(context.client, projectId, {
		includeDocuments: false,
		includeContent: false
	});
	const path: Array<{ id: string; title: string }> = [];
	const resolvedTitle = fallbackTitle || 'Untitled';

	function findPath(
		nodes: unknown,
		targetId: string,
		currentPath: Array<{ id: string; title: string }>
	): boolean {
		if (!Array.isArray(nodes)) return false;
		for (const node of nodes) {
			if (!node || typeof node !== 'object') continue;
			const record = node as Record<string, unknown>;
			if (typeof record.id !== 'string') continue;
			const nodeTitle =
				typeof record.title === 'string' && record.title.trim().length > 0
					? record.title
					: 'Untitled';
			const nodeInfo = { id: record.id, title: nodeTitle };

			if (record.id === targetId) {
				path.push(...currentPath, nodeInfo);
				return true;
			}

			if (findPath(record.children, targetId, [...currentPath, nodeInfo])) return true;
		}
		return false;
	}

	const found = findPath(tree.structure?.root, args.document_id, []);
	const pathText = path.length > 0 ? path.map((item) => item.title).join(' > ') : 'Root level';
	let message = `Document path: ${pathText}`;
	if (!found && fallbackTitle) {
		message = `Document "${resolvedTitle}" is not placed in the tree (unlinked).`;
	} else if (!found) {
		message = `Document "${resolvedTitle}" not found in project ${projectId}.`;
	}

	return {
		path,
		document_id: args.document_id,
		project_id: projectId,
		message
	};
}
