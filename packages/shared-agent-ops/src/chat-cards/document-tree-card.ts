// packages/shared-agent-ops/src/chat-cards/document-tree-card.ts
//
// The rearrange card: `propose_document_tree` proposes new folders and document moves for one
// project. Nothing changes until the person clicks. The click replays the plan on the tree as
// it is at that moment (ontology/doc-tree-plan.apply.ts), so a teammate's changes made while
// the card waited are kept; if they touched a document the plan also moves, the click stops
// and the card shows what changed. Undo runs the inverse plan the same way.
//
// Client-safe: no Node imports. Structured fields only.
import type {
	DocTreePlan,
	DocTreePlanBasis,
	DocTreePlanConflict,
	DocTreePlanIssue,
	DocTreePlanPlacement,
	DocTreePlanFolder,
	DocTreePlanResult
} from '../ontology/doc-tree-plan';
import type { DocTreeNode } from '../ontology/onto-api';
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
	text,
	uuid,
	type ProjectRefV1
} from './card-fields';

export const DOCUMENT_TREE_TOOL_NAME = 'propose_document_tree' as const;
/** apply: the whole plan. apply_rest: the plan minus what a teammate has since touched. */
export const DOCUMENT_TREE_CHOICES = ['apply', 'apply_rest', 'cancel'] as const;
export type DocumentTreeChoice = (typeof DOCUMENT_TREE_CHOICES)[number];

/** A card stays small enough to store and stream: bigger jobs are proposed in parts. */
export const DOCUMENT_TREE_CARD_LIMITS = {
	folders: 30,
	placements: 150,
	lines: 80,
	note: 280
} as const;

export type DocumentTreeCardLineV1 = {
	depth: number;
	id: string;
	title: string;
	/** new: a folder this plan creates. moved: a document it moves. context: an existing folder shown for orientation. */
	mark: 'new' | 'moved' | 'context';
	/** For moved lines: the title of the folder it comes from; null for the top level. */
	from: string | null;
	/** For a moved folder: how many documents travel inside it. */
	inside: number;
};

/** What the card draws. Rebuilt from the live tree on every preview. */
export type DocumentTreeCardViewV1 = {
	lines: DocumentTreeCardLineV1[];
	lines_total: number;
	counts: {
		folders: number;
		moves: number;
		/** Documents the plan named that are already in place. */
		unchanged: number;
		/** Documents the plan does not touch. */
		stays: number;
	};
	flags: Array<{ code: string; message: string }>;
	conflicts: Array<{ code: string; document_id: string; message: string }>;
	/** Set when the plan can no longer be applied as written. */
	errors: Array<{ code: string; message: string }>;
	/**
	 * With conflicts: what "Apply the rest" would still do (the plan minus everything a
	 * teammate touched). Null without conflicts, or when nothing usable is left.
	 */
	rest: { folders: number; moves: number } | null;
};

export type DocumentTreeProposalPayloadV1 = {
	version: 1;
	project: ProjectRefV1;
	plan: DocTreePlan;
	basis: DocTreePlanBasis;
	view: DocumentTreeCardViewV1;
	note: string | null;
};

export type DocumentTreeReceiptV1 = {
	tree_version: number;
	mode: 'all' | 'rest';
	created_folder_ids: string[];
	moved: number;
	/** Placements left out because a teammate had touched those documents (apply_rest). */
	skipped: number;
	/** The plan that puts this back. Undo runs it through the same save path. */
	inverse: DocTreePlan;
	/**
	 * Where each moved document sat right after this save. Undo only moves back documents that
	 * are still there: one a teammate moved since stays where they put it.
	 */
	placed: DocTreePlanBasis;
};

export type DocumentTreeUndoReceiptV1 = {
	tree_version: number;
	restored: number;
	removed_folder_ids: string[];
	/** Created folders that stayed because someone has put something in them. */
	kept_folder_ids: string[];
	/** Documents left where they are because they or their old folder are gone. */
	skipped: number;
};

// ---- Folder ids -------------------------------------------------------------------------

/**
 * The id a plan's folder gets. Derived from the card and the ref, so the preview, the click and
 * a repeated click all name the same row.
 */
export function documentTreeFolderId(cardId: string, ref: string): string {
	const hex = digestOf({ seed: 'doc_tree_plan_folder_v1', card: cardId.toLowerCase(), ref });
	const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// ---- Reading a plan from tool arguments -------------------------------------------------

function cleanTarget(value: Record<string, unknown>) {
	return {
		...(typeof value.parent_id === 'string' && value.parent_id.trim()
			? { parent_id: value.parent_id.trim() }
			: {}),
		...(typeof value.parent_ref === 'string' && value.parent_ref.trim()
			? { parent_ref: value.parent_ref.trim() }
			: {}),
		...(value.top_level === true ? { top_level: true } : {}),
		...(typeof value.position === 'number' ? { position: value.position } : {})
	};
}

/**
 * Keeps the known fields of a model-written plan and nothing else. It does not judge the plan:
 * computeDocTreePlan reports every problem in plain words, so a sloppy entry survives here and
 * is explained there.
 */
export function readDocTreePlan(value: unknown): DocTreePlan {
	const record = isRecord(value) ? value : {};
	const folders = (Array.isArray(record.folders) ? record.folders : []).filter(isRecord).map(
		(folder): DocTreePlanFolder => ({
			ref: typeof folder.ref === 'string' ? folder.ref.trim() : '',
			title: typeof folder.title === 'string' ? folder.title.trim() : '',
			...(typeof folder.description === 'string' && folder.description.trim()
				? { description: folder.description.trim() }
				: {}),
			...cleanTarget(folder)
		})
	);
	const placements = (Array.isArray(record.placements) ? record.placements : [])
		.filter(isRecord)
		.map(
			(placement): DocTreePlanPlacement => ({
				document_id:
					typeof placement.document_id === 'string'
						? placement.document_id.trim().toLowerCase()
						: '',
				...cleanTarget(placement)
			})
		);
	return {
		...(folders.length ? { folders } : {}),
		...(placements.length ? { placements } : {})
	};
}

/** Ids, refs and slots only: what a click would do, independent of wording. */
export function documentTreePlanFingerprint(plan: DocTreePlan): string {
	const target = (entry: DocTreePlanFolder | DocTreePlanPlacement) =>
		`${entry.parent_id ?? ''}|${entry.parent_ref ?? ''}|${entry.top_level === true ? 'top' : ''}|${entry.position ?? ''}`;
	return digestOf({
		folders: (plan.folders ?? []).map(
			(folder) => `${folder.ref}|${folder.title}|${target(folder)}`
		),
		placements: (plan.placements ?? []).map(
			(placement) => `${placement.document_id}|${target(placement)}`
		),
		removals: (plan.removals ?? []).map((removal) => removal.document_id)
	});
}

/**
 * What "Check again" and seen_digest compare. Unrelated changes to the tree do not change it,
 * so they never interrupt a click; a conflict or a plan that stopped being valid does.
 */
export function documentTreeDigest(
	projectId: string,
	plan: DocTreePlan,
	view: Pick<DocumentTreeCardViewV1, 'conflicts' | 'errors'>
): string {
	return digestOf({
		kind: 'document_tree',
		project: projectId,
		plan: documentTreePlanFingerprint(plan),
		conflicts: view.conflicts.map((c) => `${c.code}:${c.document_id}`).sort(),
		errors: view.errors.map((e) => e.code).sort()
	});
}

// ---- Building the view --------------------------------------------------------------------

function countInside(node: DocTreeNode, counts: (id: string) => boolean): number {
	return (node.children ?? []).reduce(
		(sum, child) => sum + (counts(child.id) ? 1 : 0) + countInside(child, counts),
		0
	);
}

/**
 * The affected branches of the tree after the plan: new folders, moved documents, and the
 * existing folders above them for orientation. Unaffected documents are counted, not listed.
 */
export function buildDocumentTreeCardView(input: {
	/** The tree the plan was computed against. */
	currentRoot: readonly DocTreeNode[];
	result: DocTreePlanResult;
	conflicts: readonly DocTreePlanConflict[];
	titles?: ReadonlyMap<string, string>;
	/** The plan without its conflicts, computed on the same tree, when there are conflicts. */
	rest?: DocTreePlanResult | null;
	/** Documents a person can see. Archived entries still in the tree are not counted. */
	liveDocumentIds?: ReadonlySet<string>;
}): DocumentTreeCardViewV1 {
	const { currentRoot, result, conflicts, titles } = input;
	const rest =
		conflicts.length > 0 &&
		input.rest?.ok &&
		input.rest.created.length + input.rest.moved.length > 0
			? { folders: input.rest.created.length, moves: input.rest.moved.length }
			: null;
	const titleOf = (node: DocTreeNode | undefined, id: string): string =>
		titles?.get(id) ??
		(typeof node?.title === 'string' && node.title.trim() ? node.title.trim() : 'Untitled');
	const visible = (id: string) => !input.liveDocumentIds || input.liveDocumentIds.has(id);
	const before = new Map<string, DocTreeNode>();
	let totalBefore = 0;
	const index = (nodes: readonly DocTreeNode[]) => {
		for (const node of nodes) {
			before.set(node.id, node);
			if (visible(node.id)) totalBefore += 1;
			index(node.children ?? []);
		}
	};
	index(currentRoot);

	const created = new Set(result.created.map((entry) => entry.id));
	const movedFrom = new Map(
		result.moved.map((entry) => [entry.document_id, entry.from.parent_id])
	);
	const lines: DocumentTreeCardLineV1[] = [];
	const touches = (node: DocTreeNode): boolean =>
		created.has(node.id) || movedFrom.has(node.id) || (node.children ?? []).some(touches);
	const walk = (nodes: readonly DocTreeNode[], depth: number) => {
		for (const node of nodes) {
			if (!touches(node)) continue;
			const isNew = created.has(node.id);
			const isMoved = movedFrom.has(node.id);
			const fromId = isMoved ? (movedFrom.get(node.id) ?? null) : null;
			lines.push({
				depth,
				id: node.id,
				title: titleOf(node, node.id),
				mark: isNew ? 'new' : isMoved ? 'moved' : 'context',
				from: isMoved && fromId ? titleOf(before.get(fromId), fromId) : null,
				inside: isMoved ? countInside(node, visible) : 0
			});
			// A moved folder travels whole: what is inside it did not change, so it is not listed
			// unless the plan also changed something in there.
			walk(node.children ?? [], depth + 1);
		}
	};
	if (result.ok) walk(result.root, 0);

	const flag = (issue: DocTreePlanIssue) => ({ code: issue.code, message: issue.message });
	const movedInside = result.moved.reduce((sum, entry) => {
		const node = before.get(entry.document_id);
		return sum + (node ? countInside(node, visible) : 0);
	}, 0);
	return {
		lines: lines.slice(0, DOCUMENT_TREE_CARD_LIMITS.lines),
		lines_total: lines.length,
		counts: {
			folders: result.created.length,
			moves: result.moved.length,
			unchanged: result.unchanged.length,
			stays: Math.max(0, totalBefore - result.moved.length - movedInside)
		},
		flags: result.warnings.map(flag),
		conflicts: conflicts.map((c) => ({
			code: c.code,
			document_id: c.document_id,
			message: c.message
		})),
		errors: result.ok ? [] : result.errors.map(flag),
		rest
	};
}

// ---- Parsing ------------------------------------------------------------------------------

function parseTarget(value: Record<string, unknown>): Record<string, unknown> | null {
	const parentId = value.parent_id === undefined ? undefined : uuid(value.parent_id);
	if (parentId === null) return null;
	if (value.parent_ref !== undefined && typeof value.parent_ref !== 'string') return null;
	if (value.top_level !== undefined && value.top_level !== true) return null;
	if (value.position !== undefined && count(value.position) === null) return null;
	return {
		...(parentId ? { parent_id: parentId } : {}),
		...(typeof value.parent_ref === 'string' ? { parent_ref: value.parent_ref } : {}),
		...(value.top_level === true ? { top_level: true } : {}),
		...(value.position !== undefined ? { position: count(value.position) as number } : {})
	};
}

function parsePlan(value: unknown, allowRemovals: boolean): DocTreePlan | null {
	if (!isRecord(value)) return null;
	const foldersRaw = value.folders === undefined ? [] : value.folders;
	const placementsRaw = value.placements === undefined ? [] : value.placements;
	const removalsRaw = value.removals === undefined ? [] : value.removals;
	if (!Array.isArray(foldersRaw) || !Array.isArray(placementsRaw) || !Array.isArray(removalsRaw))
		return null;
	if (
		foldersRaw.length > DOCUMENT_TREE_CARD_LIMITS.folders ||
		placementsRaw.length >
			DOCUMENT_TREE_CARD_LIMITS.placements + DOCUMENT_TREE_CARD_LIMITS.folders ||
		removalsRaw.length > DOCUMENT_TREE_CARD_LIMITS.folders ||
		(!allowRemovals && removalsRaw.length > 0)
	)
		return null;
	const folders: DocTreePlanFolder[] = [];
	for (const raw of foldersRaw) {
		if (!isRecord(raw)) return null;
		const ref = text(raw.ref);
		const title = text(raw.title);
		const target = parseTarget(raw);
		if (!ref || !title || !target) return null;
		if (
			raw.description !== undefined &&
			raw.description !== null &&
			typeof raw.description !== 'string'
		)
			return null;
		folders.push({
			ref,
			title,
			...(typeof raw.description === 'string' ? { description: raw.description } : {}),
			...target
		});
	}
	const placements: DocTreePlanPlacement[] = [];
	for (const raw of placementsRaw) {
		if (!isRecord(raw)) return null;
		const documentId = uuid(raw.document_id);
		const target = parseTarget(raw);
		if (!documentId || !target) return null;
		placements.push({ document_id: documentId, ...target });
	}
	const removals: Array<{ document_id: string }> = [];
	for (const raw of removalsRaw) {
		const documentId = isRecord(raw) ? uuid(raw.document_id) : null;
		if (!documentId) return null;
		removals.push({ document_id: documentId });
	}
	return {
		...(folders.length ? { folders } : {}),
		...(placements.length ? { placements } : {}),
		...(removals.length ? { removals } : {})
	};
}

function parseIssues<T extends { code: string; message: string }>(
	value: unknown,
	withDocument: boolean
): T[] | null {
	if (!Array.isArray(value)) return null;
	const issues: T[] = [];
	for (const raw of value) {
		if (!isRecord(raw)) return null;
		const issueCode = text(raw.code);
		const message = text(raw.message);
		if (!issueCode || !message) return null;
		if (withDocument) {
			const documentId = text(raw.document_id);
			if (!documentId) return null;
			issues.push({ code: issueCode, message, document_id: documentId } as unknown as T);
		} else {
			issues.push({ code: issueCode, message } as T);
		}
	}
	return issues;
}

export function parseDocumentTreeView(value: unknown): DocumentTreeCardViewV1 | null {
	if (!isRecord(value) || !Array.isArray(value.lines) || !isRecord(value.counts)) return null;
	if (value.lines.length > DOCUMENT_TREE_CARD_LIMITS.lines) return null;
	const lines: DocumentTreeCardLineV1[] = [];
	for (const raw of value.lines) {
		if (!isRecord(raw)) return null;
		const depth = count(raw.depth);
		const id = uuid(raw.id);
		const title = text(raw.title);
		const inside = count(raw.inside);
		const mark = raw.mark;
		if (depth === null || !id || !title || inside === null) return null;
		if (mark !== 'new' && mark !== 'moved' && mark !== 'context') return null;
		if (raw.from !== null && typeof raw.from !== 'string') return null;
		lines.push({ depth, id, title, mark, from: raw.from as string | null, inside });
	}
	const linesTotal = count(value.lines_total);
	const folders = count(value.counts.folders);
	const moves = count(value.counts.moves);
	const unchanged = count(value.counts.unchanged);
	const stays = count(value.counts.stays);
	const flags = parseIssues<{ code: string; message: string }>(value.flags, false);
	const conflicts = parseIssues<{ code: string; document_id: string; message: string }>(
		value.conflicts,
		true
	);
	const errors = parseIssues<{ code: string; message: string }>(value.errors, false);
	let rest: DocumentTreeCardViewV1['rest'] = null;
	if (value.rest !== null && value.rest !== undefined) {
		const restFolders = isRecord(value.rest) ? count(value.rest.folders) : null;
		const restMoves = isRecord(value.rest) ? count(value.rest.moves) : null;
		if (restFolders === null || restMoves === null) return null;
		rest = { folders: restFolders, moves: restMoves };
	}
	if (
		linesTotal === null ||
		linesTotal < lines.length ||
		folders === null ||
		moves === null ||
		unchanged === null ||
		stays === null ||
		!flags ||
		!conflicts ||
		!errors
	)
		return null;
	return {
		lines,
		lines_total: linesTotal,
		counts: { folders, moves, unchanged, stays },
		flags,
		conflicts,
		errors,
		rest
	};
}

function parseBasis(value: unknown): DocTreePlanBasis | null {
	const basis = isRecord(value) ? value : null;
	const version = count(basis?.version);
	const parentsRaw = isRecord(basis?.parents) ? basis.parents : null;
	if (version === null || !parentsRaw) return null;
	const parents: Record<string, string | null> = {};
	for (const [documentId, parent] of Object.entries(parentsRaw)) {
		const id = uuid(documentId);
		const parentId = parent === null ? null : uuid(parent);
		if (!id || (parent !== null && !parentId)) return null;
		parents[id] = parentId;
	}
	return { version, parents };
}

export function parseDocumentTreePayload(value: unknown): DocumentTreeProposalPayloadV1 | null {
	if (!isRecord(value) || value.version !== 1) return null;
	const project = parseProjectRef(value.project);
	const plan = parsePlan(value.plan, false);
	const view = parseDocumentTreeView(value.view);
	const basis = parseBasis(value.basis);
	if (!project || !plan || !view || !basis) return null;
	if (!plan.folders?.length && !plan.placements?.length) return null;
	if (value.note !== null && value.note !== undefined && typeof value.note !== 'string')
		return null;
	return {
		version: 1,
		project,
		plan,
		basis,
		view,
		note: text(value.note)
	};
}

function parseIds(value: unknown): string[] | null {
	if (!Array.isArray(value)) return null;
	const ids = value.map((id) => uuid(id));
	return ids.every((id): id is string => Boolean(id)) ? ids : null;
}

function parseReceipt(value: unknown): DocumentTreeReceiptV1 | null {
	if (!isRecord(value)) return null;
	const treeVersion = count(value.tree_version);
	const moved = count(value.moved);
	const skipped = count(value.skipped);
	const created = parseIds(value.created_folder_ids);
	const inverse = parsePlan(value.inverse, true);
	const placed = parseBasis(value.placed);
	if (
		treeVersion === null ||
		moved === null ||
		skipped === null ||
		!created ||
		!inverse ||
		!placed
	)
		return null;
	if (value.mode !== 'all' && value.mode !== 'rest') return null;
	return {
		tree_version: treeVersion,
		mode: value.mode,
		created_folder_ids: created,
		moved,
		skipped,
		inverse,
		placed
	};
}

function parseUndoReceipt(value: unknown): DocumentTreeUndoReceiptV1 | null {
	if (!isRecord(value)) return null;
	const treeVersion = count(value.tree_version);
	const restored = count(value.restored);
	const skipped = count(value.skipped);
	const removed = parseIds(value.removed_folder_ids);
	const kept = parseIds(value.kept_folder_ids);
	if (treeVersion === null || restored === null || skipped === null || !removed || !kept)
		return null;
	return {
		tree_version: treeVersion,
		restored,
		removed_folder_ids: removed,
		kept_folder_ids: kept,
		skipped
	};
}

function argumentsMatch(args: unknown, payload: DocumentTreeProposalPayloadV1): boolean {
	if (!isRecord(args) || uuid(args.project_id) !== payload.project.id) return false;
	return (
		documentTreePlanFingerprint(readDocTreePlan(args)) ===
		documentTreePlanFingerprint(payload.plan)
	);
}

// ---- Wording ------------------------------------------------------------------------------

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "3 documents into 1 new folder", "5 documents", "2 new folders". */
export function documentTreeSummary(counts: { folders: number; moves: number }): string {
	const moves = counts.moves > 0 ? plural(counts.moves, 'document') : '';
	const folders = counts.folders > 0 ? plural(counts.folders, 'new folder') : '';
	if (moves && folders) return `${moves} into ${folders}`;
	return moves || folders || 'nothing';
}

function documentsHref(projectId: string): string {
	return `/projects/${projectId}?tab=documents`;
}

function describeResolution(
	resolution: ProposalCardResolutionV1<DocumentTreeReceiptV1>,
	payload: DocumentTreeProposalPayloadV1
) {
	const href = documentsHref(payload.project.id);
	switch (resolution.outcome) {
		case 'applied': {
			const receipt = resolution.receipt;
			if (!receipt) return { text: 'Rearranged.', href };
			const summary = documentTreeSummary({
				folders: receipt.created_folder_ids.length,
				moves: receipt.moved
			});
			if (receipt.moved === 0 && receipt.created_folder_ids.length === 0)
				return { text: 'Everything was already in place. Nothing changed.', href };
			return {
				text:
					receipt.skipped > 0
						? `Rearranged ${summary}. ${plural(receipt.skipped, 'document')} a teammate had moved or removed ${receipt.skipped === 1 ? 'was' : 'were'} left alone.`
						: `Rearranged ${summary}.`,
				href
			};
		}
		case 'cancelled':
			return { text: 'Cancelled. Nothing changed.', href: null };
		case 'stale':
			return { text: staleText(resolution.reason_code), href };
		case 'unknown':
			return {
				text: 'BuildOS couldn’t confirm whether this saved. Open the documents to check.',
				href
			};
	}
}

function staleText(reason: string | null): string {
	switch (reason) {
		case 'integrity_check_failed':
			return 'BuildOS stopped this because the result did not check out. Nothing changed.';
		case 'nothing_left':
			return 'Every document in this plan was moved or removed by someone else since. Nothing changed.';
		default:
			return 'The documents changed since this card, so the plan no longer fits. Nothing changed. Ask again.';
	}
}

function describeUndo(
	undo: ProposalCardUndoV1<DocumentTreeUndoReceiptV1>,
	payload: DocumentTreeProposalPayloadV1
) {
	const href = documentsHref(payload.project.id);
	switch (undo.outcome) {
		case 'undone': {
			const receipt = undo.receipt;
			if (!receipt) return { text: 'Undone.', href };
			const parts = [`Undone. ${plural(receipt.restored, 'document')} went back.`];
			if (receipt.kept_folder_ids.length > 0)
				parts.push(
					`${plural(receipt.kept_folder_ids.length, 'new folder')} stayed because ${receipt.kept_folder_ids.length === 1 ? 'it has' : 'they have'} been used since.`
				);
			if (receipt.skipped > 0)
				parts.push(
					`${plural(receipt.skipped, 'document')} stayed put because ${receipt.skipped === 1 ? 'it was' : 'they were'} moved again or the old folder is gone.`
				);
			return { text: parts.join(' '), href };
		}
		case 'stale':
			return {
				text: 'Couldn’t undo: these documents changed again since. Nothing changed.',
				href
			};
		case 'unknown':
			return {
				text: 'BuildOS couldn’t confirm whether the undo saved. Open the documents to check.',
				href
			};
	}
}

function noteMeaning(
	state: ProposalCardState,
	_payload: DocumentTreeProposalPayloadV1,
	_card: ProposalCardEnvelopeV1<DocumentTreeProposalPayloadV1>
): string {
	switch (state) {
		case 'pending':
			return 'The user has not chosen yet and no document has moved. If they want this, point them to the card; do not propose it again and do not move the documents another way.';
		case 'applied':
			return 'The user confirmed and the documents were rearranged as the receipt says. Read the tree before proposing further changes.';
		case 'cancelled':
			return 'The user cancelled. No document moved.';
		case 'stale':
			return 'The documents changed before the user chose, so nothing was saved. Read the tree again before proposing a new plan.';
		case 'unknown':
			return 'BuildOS could not confirm whether this saved. Ask the user to check the documents before trying again.';
		case 'undone':
			return 'The user undid this. The documents are back where they were, except anything a teammate changed in between.';
	}
}

export const DOCUMENT_TREE_CARD_SPEC: ProposalCardKindSpecV1<
	DocumentTreeProposalPayloadV1,
	DocumentTreeReceiptV1,
	DocumentTreeUndoReceiptV1
> = {
	kind: 'document_tree',
	toolName: DOCUMENT_TREE_TOOL_NAME,
	ttlMs: PROPOSAL_CARD_TTL_MS,
	undoTtlMs: PROPOSAL_CARD_UNDO_TTL_MS,
	choices: DOCUMENT_TREE_CHOICES,
	hasPreview: true,
	hasUndoPreview: false,
	parsePayload: parseDocumentTreePayload,
	parseReceipt,
	parseUndoReceipt,
	argumentsMatch,
	digest: (payload) => documentTreeDigest(payload.project.id, payload.plan, payload.view),
	modelView: (payload) => ({
		project: payload.project,
		summary: documentTreeSummary(payload.view.counts),
		new_folders: (payload.plan.folders ?? []).map((folder) => folder.title),
		documents_moved: payload.view.counts.moves,
		documents_untouched: payload.view.counts.stays,
		flags: payload.view.flags.map((flag) => flag.message)
	}),
	subjects: (payload) => [{ role: 'project', ...payload.project }],
	describeResolution,
	describeUndo,
	noteMeaning
};
