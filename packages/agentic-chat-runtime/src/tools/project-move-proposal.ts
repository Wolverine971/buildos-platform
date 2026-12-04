// packages/agentic-chat-runtime/src/tools/project-move-proposal.ts
//
// `propose_move_to_project` (2026-12-03): move docs and tasks from one project into
// another. A chat turn can only write inside the project it is opened on, so this is a
// card, like the combine and filing cards: nothing here writes, and only the user's click
// moves anything (the web runs the Organize mover, the same one the reader's "Move" button
// uses, under the user's own session; apps/web/src/lib/server/proposal-cards).
//
// The worker reads with a service-role client, so the access checks and the
// every-row-belongs-to-source filter here are the only barrier: keep them.
import {
	buildProposalCardEnvelopeV1,
	buildProposalCardNonCardResultV1,
	cleanWorkspaceCardText,
	PROJECT_MOVE_REASON_MAX,
	PROJECT_MOVE_TOOL_NAME,
	projectMoveItemsLabel,
	projectMoveNestedLabel,
	WORKSPACE_CARD_ITEM_LIMIT,
	workspaceItemKey,
	type ProjectMoveProposalPayloadV1,
	type ProposalCardNonCardResultV1,
	type WorkspaceItemEntity,
	type WorkspaceItemKeyV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import { AgenticChatToolAccessDeniedError } from './access-port';
import type { AgenticChatSharedReadContextV1 } from './ontology-reads';
import type { ProposalToolResultV1 } from './proposal-reads';
import { loadWorkspaceItemsV1 } from './workspace-reads';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SharedProposeMoveToProjectArgs {
	items: Array<{ entity: WorkspaceItemEntity; id: string }>;
	destination_project_id: string;
	source_project_id?: string;
	reason?: string;
}

type ProjectRow = {
	id: string;
	name: string;
	archived_at: string | null;
	deleted_at: string | null;
	merged_into_project_id: string | null;
	shared_folder_document_id?: string | null;
	doc_structure?: unknown;
};

function requiredUuid(value: unknown, field: string): string {
	if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
		throw new Error(`${field} must be a UUID from a read.`);
	}
	return value.toLowerCase();
}

function requiredItems(value: unknown): WorkspaceItemKeyV1[] {
	if (!Array.isArray(value)) throw new Error('items must be a list of {entity, id}.');
	const keys: WorkspaceItemKeyV1[] = [];
	const seen = new Set<string>();
	for (const entry of value) {
		const record = entry as { entity?: unknown; id?: unknown } | null;
		const entity = record?.entity;
		if (entity !== 'document' && entity !== 'task') {
			throw new Error("Each item's entity must be 'document' or 'task'.");
		}
		const key: WorkspaceItemKeyV1 = { entity, id: requiredUuid(record?.id, 'Each item id') };
		if (seen.has(workspaceItemKey(key))) continue;
		seen.add(workspaceItemKey(key));
		keys.push(key);
	}
	if (keys.length < 1 || keys.length > WORKSPACE_CARD_ITEM_LIMIT) {
		throw new Error(`items must name 1 to ${WORKSPACE_CARD_ITEM_LIMIT} different items.`);
	}
	return keys;
}

function blocked(reasonCode: string, message: string): ProposalCardNonCardResultV1 {
	return buildProposalCardNonCardResultV1({
		kind: 'project_move',
		status: 'blocked',
		reasonCode,
		message
	});
}

async function canWrite(
	context: AgenticChatSharedReadContextV1,
	projectId: string
): Promise<boolean> {
	try {
		await context.access.assertProjectAccess(projectId, 'write');
		return true;
	} catch (error) {
		if (error instanceof AgenticChatToolAccessDeniedError) return false;
		throw error;
	}
}

async function loadProject(
	context: AgenticChatSharedReadContextV1,
	id: string
): Promise<ProjectRow | null> {
	let query = context.client
		.from('onto_projects')
		.select(
			'id, name, archived_at, deleted_at, merged_into_project_id, shared_folder_document_id, doc_structure'
		)
		.eq('id', id)
		.limit(1);
	if (context.signal) query = query.abortSignal(context.signal);
	const { data, error } = await query;
	if (error) throw new Error(`Could not load the project: ${error.message}`);
	return ((data ?? []) as ProjectRow[])[0] ?? null;
}

/** Docs that never leave their project (the Organize planner's pinnedDocumentReason). */
const PINNED_TYPE_KEYS = new Set(['document.context.project', 'document.context.thinking_log']);

type TreeNode = { id?: unknown; children?: unknown };

/** The moving docs and every doc nested under them in the project's tree, lowercased. */
function movingSubtreeIds(structure: unknown, moving: ReadonlySet<string>): string[] {
	const found = new Set<string>(moving);
	const walk = (nodes: unknown, inside: boolean) => {
		if (!Array.isArray(nodes)) return;
		for (const node of nodes as TreeNode[]) {
			const id = typeof node?.id === 'string' ? node.id.toLowerCase() : null;
			if (!id) continue;
			const here = inside || moving.has(id);
			if (here) found.add(id);
			walk(node.children, here);
		}
	};
	walk((structure as { root?: unknown } | null)?.root, false);
	return [...found];
}

/**
 * The Organize mover refuses any move whose subtree holds the shared folder, START HERE or
 * the thinking log, so a card for it could never succeed. Returns the blocking doc's title.
 */
async function pinnedInsideMove(
	context: AgenticChatSharedReadContextV1,
	source: ProjectRow,
	movingDocIds: ReadonlySet<string>
): Promise<string | null> {
	if (!movingDocIds.size) return null;
	const ids = movingSubtreeIds(source.doc_structure, movingDocIds);
	const sharedFolder = source.shared_folder_document_id?.toLowerCase() ?? null;
	let query = context.client
		.from('onto_documents')
		.select('id, title, type_key, project_id, deleted_at')
		.in('id', ids);
	if (context.signal) query = query.abortSignal(context.signal);
	const { data, error } = await query;
	if (error) throw new Error(`Could not check the documents: ${error.message}`);
	for (const row of (data ?? []) as Array<{
		id: string;
		title: string | null;
		type_key: string | null;
		project_id: string | null;
		deleted_at: string | null;
	}>) {
		if (row.deleted_at || row.project_id?.toLowerCase() !== source.id.toLowerCase()) continue;
		if (row.id.toLowerCase() === sharedFolder || PINNED_TYPE_KEYS.has(row.type_key ?? ''))
			return row.title?.trim() || 'a pinned document';
	}
	return null;
}

const isOpen = (row: ProjectRow): boolean =>
	!row.deleted_at && !row.archived_at && !row.merged_into_project_id;

/**
 * Blocked (no card) when the source or destination is the same, missing, closed or not
 * writable for the user, or when an item is not live in the source project. Otherwise a
 * card naming exactly what moves, including how many nested docs come along.
 */
export async function proposeMoveToProject(
	context: AgenticChatSharedReadContextV1,
	args: SharedProposeMoveToProjectArgs
): Promise<ProposalToolResultV1<ProjectMoveProposalPayloadV1>> {
	const proposal = context.proposal;
	if (!proposal || !UUID_PATTERN.test(proposal.toolExecutionId)) {
		throw new Error(
			`${PROJECT_MOVE_TOOL_NAME} is only available where chat can show its card.`
		);
	}
	const keys = requiredItems(args?.items);
	const targetId = requiredUuid(args?.destination_project_id, 'destination_project_id');
	const sourceArg = args?.source_project_id ?? context.focusProjectId ?? null;
	if (!sourceArg) {
		throw new Error('source_project_id is required here: the project the items are in now.');
	}
	const sourceId = requiredUuid(sourceArg, 'source_project_id');
	const reason = cleanWorkspaceCardText(args?.reason, PROJECT_MOVE_REASON_MAX);

	if (sourceId === targetId) {
		return blocked(
			'same_project',
			'Those items are already in that project. To rearrange them inside it, use propose_document_tree or move_document_in_tree. Nothing changed.'
		);
	}
	const [sourceWritable, targetWritable] = await Promise.all([
		canWrite(context, sourceId),
		canWrite(context, targetId)
	]);
	const [source, target] = await Promise.all([
		sourceWritable ? loadProject(context, sourceId) : Promise.resolve(null),
		targetWritable ? loadProject(context, targetId) : Promise.resolve(null)
	]);
	if (!targetWritable || !target || target.deleted_at) {
		return blocked(
			'target_not_found',
			'That destination project doesn’t exist or the user can’t edit it. Tell the user in plain words; do not try another tool. Nothing changed.'
		);
	}
	if (!isOpen(target)) {
		return blocked(
			'target_archived',
			`${target.name} is archived or was combined into another project, so nothing can move into it. Nothing changed.`
		);
	}
	if (!sourceWritable || !source || !isOpen(source)) {
		return blocked(
			'source_not_writable',
			'The user can’t edit the project these items are in, so they can’t be moved out of it. Nothing changed.'
		);
	}

	const view = await loadWorkspaceItemsV1(context.client, {
		workspaceProjectId: sourceId,
		items: keys,
		signal: context.signal
	});
	if (view.missing.length) {
		const ids = view.missing.map((item) => `${item.entity} ${item.id}`).join(', ');
		return blocked(
			'items_not_in_source',
			`${view.missing.length === 1 ? 'This item is' : 'These items are'} not in ${source.name} (moved, archived, pinned, or never there): ${ids}. Read the project again. Nothing changed.`
		);
	}
	const pinned = await pinnedInsideMove(
		context,
		source,
		new Set(view.items.filter((item) => item.entity === 'document').map((item) => item.id))
	);
	if (pinned) {
		return blocked(
			'pinned_document_inside',
			`“${pinned}” has to stay in ${source.name} (the shared folder, START HERE and the thinking log never leave their project), and it is in what would move. Tell the user, and offer to move the other documents one by one instead. Nothing changed.`
		);
	}

	const checkedAt = proposal.now?.() ?? new Date();
	const payload: ProjectMoveProposalPayloadV1 = {
		version: 1,
		source: { id: sourceId, name: source.name },
		target: { id: targetId, name: target.name },
		items: view.items,
		nested_documents: view.nested_documents,
		reason,
		checked_at: checkedAt.toISOString()
	};
	return buildProposalCardEnvelopeV1({
		kind: 'project_move',
		cardId: proposal.toolExecutionId,
		sessionId: proposal.sessionId,
		proposedAt: checkedAt,
		payload,
		message: `Needs your choice: move ${projectMoveItemsLabel(view.items)}${projectMoveNestedLabel(view.nested_documents, view.items.length)} from ${source.name} to ${target.name}. Nothing has moved yet; only the user's click on the card moves them, and they can undo it. Do not also call move_document_in_tree or move_onto_task for these items.`
	});
}
