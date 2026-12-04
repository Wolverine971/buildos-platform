// packages/shared-agent-ops/src/chat-cards/project-move-card.ts
//
// The move card (2026-12-03). Chat proposes moving docs and tasks from one project into
// another (`propose_move_to_project`); only the user's click moves anything. The web runs
// it through the same Organize mover as the project reader's "Move" button (moveItems:
// edit access to both projects, a moving doc brings the docs nested inside it, one
// undoable batch), under the user's own session.
//
// Why a card and not a reviewed write: a chat turn may only write inside the project it is
// opened on (the worker's project fence), and this change leaves it. The click is the
// consent for touching a second project, the same rule the combine and filing cards follow.
//
// The worker builds the payload from a live read of the items; the web re-reads them at
// click time and compares `visibleDigest`s (ids and counts only), so an item that moved in
// between shows up as a changed card, never as a silent partial move.
// Client-safe: no Node imports. Structured fields only.
import type {
	ProposalCardEnvelopeV1,
	ProposalCardKindSpecV1,
	ProposalCardResolutionV1,
	ProposalCardState,
	ProposalCardUndoV1
} from './proposal-card';
import {
	count,
	digestOf,
	isRecord,
	parseProjectRef,
	PROPOSAL_CARD_TTL_MS,
	PROPOSAL_CARD_UNDO_TTL_MS,
	sortedStrings,
	text,
	timestamp,
	uuid,
	type ProjectRefV1
} from './card-fields';
import {
	parseWorkspaceItemKeys,
	parseWorkspaceItems,
	workspaceItemKey,
	workspaceItemsForModel,
	type WorkspaceItemV1
} from './workspace-card';

export const PROJECT_MOVE_TOOL_NAME = 'propose_move_to_project' as const;
export const PROJECT_MOVE_CHOICES = ['apply', 'cancel'] as const;
export type ProjectMoveChoice = (typeof PROJECT_MOVE_CHOICES)[number];
export const PROJECT_MOVE_REASON_MAX = 200;

export type ProjectMoveProposalPayloadV1 = {
	version: 1;
	/** Where the items are now. */
	source: ProjectRefV1;
	/** Where they go. */
	target: ProjectRefV1;
	/** Live items in the source, in the order asked for. */
	items: WorkspaceItemV1[];
	/** Docs nested inside a moving doc that come along with it. */
	nested_documents: number;
	reason: string | null;
	checked_at: string;
};

export type ProjectMoveReceiptV1 = {
	source_project_id: string;
	target_project_id: string;
	/** The Organize batch Undo reverses (null when nothing moved). */
	batch_id: string | null;
	moved: number;
	/** What the click actually moved (the fresh view), when it differs from the card. */
	items?: number;
	nested_documents?: number;
};

export type ProjectMoveUndoReceiptV1 = { batch_id: string };

/** “Title” for one item, "3 items" for more. */
export function projectMoveItemsLabel(items: readonly WorkspaceItemV1[]): string {
	if (items.length === 1) return `“${items[0]!.title}”`;
	return `${items.length} items`;
}

/** " and the 7 docs inside it", or "" when nothing is nested. */
export function projectMoveNestedLabel(nested: number, itemCount: number): string {
	if (!nested) return '';
	return ` and the ${nested} ${nested === 1 ? 'doc' : 'docs'} inside ${itemCount === 1 ? 'it' : 'them'}`;
}

export function parseProjectMovePayload(value: unknown): ProjectMoveProposalPayloadV1 | null {
	if (!isRecord(value) || value.version !== 1) return null;
	const source = parseProjectRef(value.source);
	const target = parseProjectRef(value.target);
	const items = parseWorkspaceItems(value.items);
	const nested = count(value.nested_documents);
	const checkedAt = timestamp(value.checked_at);
	if (!source || !target || source.id === target.id || !items || nested === null || !checkedAt)
		return null;
	return {
		version: 1,
		source,
		target,
		items,
		nested_documents: nested,
		reason: text(value.reason),
		checked_at: checkedAt
	};
}

/** visibleDigest: what the click moves, by id and count (never titles or names). */
export function projectMoveDigest(payload: ProjectMoveProposalPayloadV1): string {
	return digestOf({
		kind: 'project_move',
		source: payload.source.id,
		target: payload.target.id,
		items: sortedStrings(payload.items.map(workspaceItemKey)),
		nested_documents: payload.nested_documents
	});
}

/** The tool's own arguments name exactly the payload's items and target (and source, when given). */
function argumentsMatch(args: unknown, payload: ProjectMoveProposalPayloadV1): boolean {
	if (!isRecord(args)) return false;
	if (uuid(args.destination_project_id) !== payload.target.id) return false;
	if (
		args.source_project_id !== undefined &&
		args.source_project_id !== null &&
		uuid(args.source_project_id) !== payload.source.id
	)
		return false;
	const keys = parseWorkspaceItemKeys(args.items);
	if (!keys || keys.length !== payload.items.length) return false;
	const asked = sortedStrings(keys.map(workspaceItemKey));
	const shown = sortedStrings(payload.items.map(workspaceItemKey));
	return asked.every((key, index) => key === shown[index]);
}

function parseReceipt(value: unknown): ProjectMoveReceiptV1 | null {
	if (!isRecord(value)) return null;
	const source = uuid(value.source_project_id);
	const target = uuid(value.target_project_id);
	const batchId =
		value.batch_id === null || value.batch_id === undefined ? null : uuid(value.batch_id);
	if (!source || !target || (value.batch_id && !batchId)) return null;
	const items = count(value.items);
	const nested = count(value.nested_documents);
	return {
		source_project_id: source,
		target_project_id: target,
		batch_id: batchId,
		moved: count(value.moved) ?? 0,
		...(items !== null ? { items } : {}),
		...(nested !== null ? { nested_documents: nested } : {})
	};
}

function parseUndoReceipt(value: unknown): ProjectMoveUndoReceiptV1 | null {
	if (!isRecord(value)) return null;
	const batchId = uuid(value.batch_id);
	return batchId ? { batch_id: batchId } : null;
}

// ---------------------------------------------------------------------------
// Wording. Fixed sentences built from structured fields.

function projectHref(id: string): string {
	return `/projects/${id}`;
}

function staleText(reason: string | null, payload: ProjectMoveProposalPayloadV1): string {
	switch (reason) {
		case 'items_moved':
			return `These items already left ${payload.source.name}, so nothing moved.`;
		case 'target_unavailable':
			return `${payload.target.name} is archived or gone, so nothing moved.`;
		case 'source_unavailable':
			return `${payload.source.name} is archived or gone, so nothing moved.`;
		default:
			return 'Something changed since this card, so nothing moved. Ask again.';
	}
}

function describeResolution(
	resolution: ProposalCardResolutionV1<ProjectMoveReceiptV1>,
	payload: ProjectMoveProposalPayloadV1
) {
	switch (resolution.outcome) {
		case 'applied': {
			// After "something changed" the click moves the fresh view, which can be smaller
			// than the card the user first saw: say what actually moved.
			const receipt = resolution.receipt;
			const itemCount = receipt?.items ?? payload.items.length;
			const nested = receipt?.nested_documents ?? payload.nested_documents;
			const what =
				itemCount === payload.items.length
					? projectMoveItemsLabel(payload.items)
					: `${itemCount} ${itemCount === 1 ? 'item' : 'items'}`;
			return {
				text: `Moved ${what}${projectMoveNestedLabel(nested, itemCount)} to ${payload.target.name}`,
				href: projectHref(payload.target.id)
			};
		}
		case 'cancelled':
			return { text: 'Not now. Nothing moved.', href: null };
		case 'stale':
			return {
				text: staleText(resolution.reason_code, payload),
				href: projectHref(payload.source.id)
			};
		case 'unknown':
			return {
				text: `BuildOS couldn’t confirm whether this saved. Open ${payload.target.name} to check.`,
				href: projectHref(payload.target.id)
			};
	}
}

function describeUndo(
	undo: ProposalCardUndoV1<ProjectMoveUndoReceiptV1>,
	payload: ProjectMoveProposalPayloadV1
) {
	switch (undo.outcome) {
		case 'undone':
			return {
				text: `Undone. The items are back in ${payload.source.name}.`,
				href: projectHref(payload.source.id)
			};
		case 'stale':
			return {
				text: 'Couldn’t undo: those items changed or moved again since. Nothing moved back.',
				href: projectHref(payload.target.id)
			};
		case 'unknown':
			return {
				text: `BuildOS couldn’t confirm whether the undo saved. Open ${payload.source.name} to check.`,
				href: projectHref(payload.source.id)
			};
	}
}

function noteMeaning(
	state: ProposalCardState,
	_payload: ProjectMoveProposalPayloadV1,
	_card: ProposalCardEnvelopeV1<ProjectMoveProposalPayloadV1>
): string {
	switch (state) {
		case 'pending':
			return 'The user has not chosen yet and nothing moved. If they want this, point them to the card; do not propose it again.';
		case 'applied':
			return 'The user confirmed. The listed items moved from source into target (docs nested inside them came along). Use target for any follow-up on them.';
		case 'cancelled':
			return 'The user chose Not now. Nothing moved. Do not bring it up again unless the user asks.';
		case 'stale':
			return 'Nothing moved: the items or a project changed before the user chose. Read them again before proposing again.';
		case 'unknown':
			return 'BuildOS could not confirm whether the move saved. Ask the user to check the target project before trying again.';
		case 'undone':
			return 'The user undid this. The items are back in source.';
	}
}

export const PROJECT_MOVE_CARD_SPEC: ProposalCardKindSpecV1<
	ProjectMoveProposalPayloadV1,
	ProjectMoveReceiptV1,
	ProjectMoveUndoReceiptV1
> = {
	kind: 'project_move',
	toolName: PROJECT_MOVE_TOOL_NAME,
	ttlMs: PROPOSAL_CARD_TTL_MS,
	undoTtlMs: PROPOSAL_CARD_UNDO_TTL_MS,
	choices: PROJECT_MOVE_CHOICES,
	hasPreview: false,
	hasUndoPreview: false,
	parsePayload: parseProjectMovePayload,
	parseReceipt,
	parseUndoReceipt,
	argumentsMatch,
	digest: projectMoveDigest,
	modelView: (payload) => ({
		source: payload.source,
		target: payload.target,
		items: workspaceItemsForModel(payload.items),
		nested_documents: payload.nested_documents
	}),
	subjects: (payload) => [
		{ role: 'source', ...payload.source },
		{ role: 'target', ...payload.target }
	],
	describeResolution,
	describeUndo,
	noteMeaning
};
