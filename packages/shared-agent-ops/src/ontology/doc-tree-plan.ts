// packages/shared-agent-ops/src/ontology/doc-tree-plan.ts
//
// Rearranging a project's document tree in one step.
//
// A plan carries intent, not state: "create these folders, put these documents here".
// The new tree is always computed from the tree as it is at save time, so anything the plan
// does not mention stays exactly where it is, including entries the planner never saw
// (hidden archived nodes) and changes other people made after the plan was drawn up.
// A whole-tree hand-back would overwrite those: last writer wins.
//
// Everything here is pure. Saving, retrying and conflict policy live in doc-tree-plan.apply.ts.
import type { DocTreeNode } from './onto-api';

export const DOC_TREE_PLAN_LIMITS = {
	maxFolders: 40,
	maxPlacements: 400,
	maxRemovals: 40,
	/** Deepest level a node may sit at (top level is 1). The family shelf walk stops at 24. */
	maxDepth: 12,
	maxTitleLength: 120
} as const;

/** Where a folder or document goes. Exactly one of the three must be given. */
export interface DocTreePlanTarget {
	/** An existing document's id. */
	parent_id?: string | null;
	/** The `ref` of a folder created by this same plan. */
	parent_ref?: string | null;
	/** True for the top level. Explicit, so a forgotten parent is an error and not a move to the top. */
	top_level?: boolean;
	/** 0-based slot among the new siblings. Omitted: after everything already there. */
	position?: number;
}

export interface DocTreePlanFolder extends DocTreePlanTarget {
	/** Short label other entries in this plan use to point at the folder. */
	ref: string;
	title: string;
	description?: string | null;
}

export interface DocTreePlanPlacement extends DocTreePlanTarget {
	document_id: string;
}

export interface DocTreePlan {
	folders?: DocTreePlanFolder[];
	placements?: DocTreePlanPlacement[];
	/**
	 * Undo only: folders this plan's forward run created. Each is removed when it is empty at
	 * the time, and skipped with a warning when someone has put something in it since.
	 */
	removals?: Array<{ document_id: string }>;
}

export type DocTreePlanIssueCode =
	| 'plan_empty'
	| 'too_many_changes'
	| 'folder_ref_invalid'
	| 'folder_ref_duplicate'
	| 'folder_title_invalid'
	| 'folder_parent_loop'
	| 'target_unclear'
	| 'parent_not_found'
	| 'document_not_found'
	| 'document_placed_twice'
	| 'document_pinned'
	| 'inside_itself'
	| 'position_invalid'
	| 'too_deep'
	| 'folder_empty'
	| 'folder_single_item'
	| 'folder_title_taken'
	| 'becomes_shared'
	| 'removal_skipped';

export interface DocTreePlanIssue {
	code: DocTreePlanIssueCode;
	/** Plain words, written so the model or a person can fix the plan. */
	message: string;
	document_id?: string;
	ref?: string;
}

export interface DocTreeSlot {
	parent_id: string | null;
	index: number;
}

export interface DocTreePlanResult {
	ok: boolean;
	/** The new tree when ok; the untouched input tree otherwise. */
	root: DocTreeNode[];
	errors: DocTreePlanIssue[];
	warnings: DocTreePlanIssue[];
	created: Array<{
		ref: string;
		id: string;
		title: string;
		description: string | null;
		parent_id: string | null;
		index: number;
	}>;
	moved: Array<{ document_id: string; from: DocTreeSlot; to: DocTreeSlot }>;
	/** Placements that named the slot the document was already in. */
	unchanged: string[];
	removed: string[];
}

export interface DocTreePlanOptions {
	/** Id for a folder this plan creates. Deterministic per proposal, so preview and save agree. */
	folderId: (ref: string) => string;
	/**
	 * Documents a person can currently see. Tree entries outside this set are hidden (archived
	 * rows the stored tree still holds): they keep their place and can be neither moved nor
	 * used as a parent. Omitted: every entry is live.
	 */
	liveDocumentIds?: ReadonlySet<string>;
	/** Documents that must not move, nor any folder that contains one. */
	pinnedDocumentIds?: ReadonlySet<string>;
	/** The "Shared with sub-projects" folder, to warn when documents become shared. */
	sharedFolderId?: string | null;
}

type Mutable = {
	id: string;
	source: DocTreeNode | null;
	title: string | null;
	description: string | null;
	children: Mutable[];
	parent: Mutable | null;
	isNew: boolean;
};

const FOLDER_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;

function label(node: Mutable): string {
	return node.title?.trim() ? `"${node.title.trim()}"` : `document ${node.id}`;
}

function toMutable(
	nodes: readonly DocTreeNode[],
	parent: Mutable | null,
	index: Map<string, Mutable>
): Mutable[] {
	return nodes.map((source) => {
		const node: Mutable = {
			id: source.id,
			source,
			title: typeof source.title === 'string' ? source.title : null,
			description: typeof source.description === 'string' ? source.description : null,
			children: [],
			parent,
			isNew: false
		};
		// A stored tree should never repeat an id. If it does, the first one wins the index and
		// verifyDocTreeIntegrity reports the repeat; the plan is still computed safely.
		if (!index.has(source.id)) index.set(source.id, node);
		node.children = toMutable(source.children ?? [], node, index);
		return node;
	});
}

function siblingsOf(node: Mutable, top: Mutable[]): Mutable[] {
	return node.parent ? node.parent.children : top;
}

/**
 * Parent chains are walked with a hop limit. A loop in the chain would be a bug in this file;
 * if it ever happens the request must fail loudly, not spin forever.
 */
const MAX_PARENT_HOPS = 10_000;
function assertNoLoop(hops: number): void {
	if (hops > MAX_PARENT_HOPS) throw new Error('Document tree plan produced a parent loop.');
}

function isInside(node: Mutable, ancestorId: string): boolean {
	let hops = 0;
	for (let current = node.parent; current; current = current.parent) {
		if (current.id === ancestorId) return true;
		assertNoLoop((hops += 1));
	}
	return false;
}

function subtreeHas(node: Mutable, ids: ReadonlySet<string>): boolean {
	if (ids.has(node.id)) return true;
	return node.children.some((child) => subtreeHas(child, ids));
}

function depthOf(node: Mutable): number {
	let depth = 1;
	for (let current = node.parent; current; current = current.parent) assertNoLoop((depth += 1));
	return depth;
}

function heightOf(node: Mutable): number {
	return 1 + node.children.reduce((max, child) => Math.max(max, heightOf(child)), 0);
}

function toStored(nodes: Mutable[], touched: ReadonlySet<Mutable | null>, parent: Mutable | null) {
	const renumber = touched.has(parent);
	return nodes.map((node, index): DocTreeNode => {
		const children = toStored(node.children, touched, node);
		const base: DocTreeNode = node.source
			? { ...node.source }
			: {
					id: node.id,
					order: index,
					title: node.title,
					description: node.description,
					is_public: false,
					public_slug: null,
					public_url_path: null,
					public_status: 'not_public'
				};
		if (renumber) base.order = index;
		if (children.length > 0) base.children = children;
		else delete base.children;
		return base;
	});
}

function readPosition(value: unknown): { position: number | null; valid: boolean } {
	if (value === undefined || value === null) return { position: null, valid: true };
	if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
		return { position: null, valid: false };
	}
	return { position: value, valid: true };
}

/** Old tree plus plan gives new tree. Never throws on a bad plan; it reports every problem. */
export function computeDocTreePlan(
	currentRoot: readonly DocTreeNode[],
	plan: DocTreePlan,
	options: DocTreePlanOptions
): DocTreePlanResult {
	const errors: DocTreePlanIssue[] = [];
	const warnings: DocTreePlanIssue[] = [];
	const result = (ok: boolean, root: DocTreeNode[]): DocTreePlanResult => ({
		ok,
		root,
		errors,
		warnings,
		created: ok ? created : [],
		moved: ok ? moved : [],
		unchanged: ok ? unchanged : [],
		removed: ok ? removed : []
	});
	const created: DocTreePlanResult['created'] = [];
	const moved: DocTreePlanResult['moved'] = [];
	const unchanged: string[] = [];
	const removed: string[] = [];
	const untouched = currentRoot as DocTreeNode[];

	const folders = Array.isArray(plan.folders) ? plan.folders : [];
	const placements = Array.isArray(plan.placements) ? plan.placements : [];
	const removals = Array.isArray(plan.removals) ? plan.removals : [];

	if (folders.length === 0 && placements.length === 0 && removals.length === 0) {
		errors.push({ code: 'plan_empty', message: 'The plan changes nothing.' });
		return result(false, untouched);
	}
	if (
		folders.length > DOC_TREE_PLAN_LIMITS.maxFolders ||
		placements.length > DOC_TREE_PLAN_LIMITS.maxPlacements ||
		removals.length > DOC_TREE_PLAN_LIMITS.maxRemovals
	) {
		errors.push({
			code: 'too_many_changes',
			message: `A plan can create at most ${DOC_TREE_PLAN_LIMITS.maxFolders} folders and place at most ${DOC_TREE_PLAN_LIMITS.maxPlacements} documents.`
		});
		return result(false, untouched);
	}

	const index = new Map<string, Mutable>();
	const top = toMutable(currentRoot, null, index);
	const live = options.liveDocumentIds;
	const isLive = (id: string) => !live || live.has(id);
	const pinned = options.pinnedDocumentIds ?? new Set<string>();
	const touched = new Set<Mutable | null>();
	const sharedBefore = new Set<string>();
	const sharedFolder = options.sharedFolderId ? index.get(options.sharedFolderId) : undefined;
	if (sharedFolder) {
		for (const [id, node] of index) if (isInside(node, sharedFolder.id)) sharedBefore.add(id);
	}

	// ---- New folders -------------------------------------------------------------------
	const byRef = new Map<string, { spec: DocTreePlanFolder; node: Mutable; existing?: boolean }>();
	for (const spec of folders) {
		const ref = typeof spec?.ref === 'string' ? spec.ref : '';
		if (!FOLDER_REF_PATTERN.test(ref)) {
			errors.push({
				code: 'folder_ref_invalid',
				message: `A new folder needs a short ref made of letters, digits, "-" or "_" (got ${JSON.stringify(spec?.ref ?? null)}).`
			});
			continue;
		}
		if (byRef.has(ref)) {
			errors.push({
				code: 'folder_ref_duplicate',
				ref,
				message: `Two new folders use the ref "${ref}". Each needs its own.`
			});
			continue;
		}
		const title = typeof spec.title === 'string' ? spec.title.trim() : '';
		if (!title || title.length > DOC_TREE_PLAN_LIMITS.maxTitleLength) {
			errors.push({
				code: 'folder_title_invalid',
				ref,
				message: `New folder "${ref}" needs a title of 1 to ${DOC_TREE_PLAN_LIMITS.maxTitleLength} characters.`
			});
			continue;
		}
		const description =
			typeof spec.description === 'string' && spec.description.trim()
				? spec.description.trim()
				: null;
		// Replaying a plan that already ran (a double click, a retried request) must not create
		// the folder a second time: its id is deterministic, so it is found and reused.
		const already = index.get(options.folderId(ref));
		if (already) {
			byRef.set(ref, { spec, node: already, existing: true });
			continue;
		}
		const node: Mutable = {
			id: options.folderId(ref),
			source: null,
			title,
			description,
			children: [],
			parent: null,
			isNew: true
		};
		byRef.set(ref, { spec, node });
	}

	type Resolved = { ok: true; parent: Mutable | null } | { ok: false };
	const resolveTarget = (
		target: DocTreePlanTarget,
		subject: string,
		issue: Partial<DocTreePlanIssue>
	): Resolved => {
		const hasId = typeof target.parent_id === 'string' && target.parent_id.length > 0;
		const hasRef = typeof target.parent_ref === 'string' && target.parent_ref.length > 0;
		const hasTop = target.top_level === true;
		if (Number(hasId) + Number(hasRef) + Number(hasTop) !== 1) {
			errors.push({
				...issue,
				code: 'target_unclear',
				message: `${subject} must say where it goes with exactly one of parent_id, parent_ref or top_level: true.`
			});
			return { ok: false };
		}
		if (hasTop) return { ok: true, parent: null };
		if (hasRef) {
			const folder = byRef.get(target.parent_ref as string);
			if (!folder) {
				errors.push({
					...issue,
					code: 'parent_not_found',
					message: `${subject} points at parent_ref "${target.parent_ref}", which is not a folder in this plan.`
				});
				return { ok: false };
			}
			return { ok: true, parent: folder.node };
		}
		const parent = index.get(target.parent_id as string);
		if (!parent || !isLive(parent.id)) {
			errors.push({
				...issue,
				code: 'parent_not_found',
				message: `${subject} points at parent_id ${target.parent_id}, which is not a document in this project's tree.`
			});
			return { ok: false };
		}
		return { ok: true, parent };
	};

	const insert = (node: Mutable, parent: Mutable | null, position: number | null): number => {
		const list = parent ? parent.children : top;
		const at = position === null ? list.length : Math.min(position, list.length);
		list.splice(at, 0, node);
		node.parent = parent;
		touched.add(parent);
		return at;
	};

	// Attach folders parents-first, whatever order they were listed in.
	const attached = new Set<string>();
	const attaching = new Set<string>();
	const failed = new Set<string>();
	const attachFolder = (ref: string): boolean => {
		if (attached.has(ref)) return true;
		const entry = byRef.get(ref);
		if (!entry || failed.has(ref)) return false;
		if (attaching.has(ref)) {
			errors.push({
				code: 'folder_parent_loop',
				ref,
				message: `New folder "${ref}" ends up inside itself through parent_ref.`
			});
			return false;
		}
		if (entry.existing) {
			attached.add(ref);
			return true;
		}
		attaching.add(ref);
		const { spec, node } = entry;
		const subject = `New folder "${node.title}"`;
		const { position, valid } = readPosition(spec.position);
		let ok = true;
		if (!valid) {
			errors.push({
				code: 'position_invalid',
				ref,
				message: `${subject} has a position that is not a whole number of 0 or more.`
			});
			ok = false;
		}
		const target = resolveTarget(spec, subject, { ref });
		if (!target.ok) ok = false;
		else if (target.parent?.isNew) {
			const parentRef = spec.parent_ref as string;
			if (!attachFolder(parentRef)) ok = false;
		}
		attaching.delete(ref);
		if (!ok || !target.ok) {
			failed.add(ref);
			return false;
		}
		const at = insert(node, target.parent, position);
		index.set(node.id, node);
		attached.add(ref);
		created.push({
			ref,
			id: node.id,
			title: node.title as string,
			description: node.description,
			parent_id: target.parent ? target.parent.id : null,
			index: at
		});
		return true;
	};
	for (const ref of byRef.keys()) attachFolder(ref);

	// ---- Placements, in the order written ----------------------------------------------
	const placed = new Set<string>();
	for (const placement of placements) {
		const id = typeof placement?.document_id === 'string' ? placement.document_id : '';
		const node = id ? index.get(id) : undefined;
		if (!node || node.isNew || !isLive(id)) {
			// Say which of the three it is, so the plan can be fixed in one try.
			const unlinked = Boolean(id) && !node && options.liveDocumentIds?.has(id) === true;
			const archived = Boolean(node) && !node!.isNew && !isLive(id);
			errors.push({
				code: 'document_not_found',
				document_id: id || undefined,
				message: unlinked
					? `Document ${id} exists but is not placed in the tree yet (it is listed as unlinked). Place it with move_document_in_tree first, or leave it out of this plan.`
					: archived
						? `${label(node!)} is archived, so it cannot be moved. Leave it out of this plan.`
						: `${id ? `Document ${id}` : 'A placement'} is not a document in this project's tree. Use an id from a tree or document read.`
			});
			continue;
		}
		const subject = label(node);
		if (placed.has(id)) {
			errors.push({
				code: 'document_placed_twice',
				document_id: id,
				message: `${subject} is placed twice. A document lives in one spot.`
			});
			continue;
		}
		placed.add(id);
		if (subtreeHas(node, pinned)) {
			errors.push({
				code: 'document_pinned',
				document_id: id,
				message: pinned.has(id)
					? `${subject} is pinned and cannot be moved.`
					: `${subject} contains a pinned document and cannot be moved.`
			});
			continue;
		}
		const { position, valid } = readPosition(placement.position);
		if (!valid) {
			errors.push({
				code: 'position_invalid',
				document_id: id,
				message: `${subject} has a position that is not a whole number of 0 or more.`
			});
			continue;
		}
		const target = resolveTarget(placement, subject, { document_id: id });
		if (!target.ok) continue;
		const parent = target.parent;
		if (parent && parent.parent === null && !top.includes(parent)) {
			// The target is a new folder that failed to attach; its own error is already listed.
			continue;
		}
		if (parent && (parent.id === id || isInside(parent, id))) {
			errors.push({
				code: 'inside_itself',
				document_id: id,
				message: `${subject} cannot go inside itself or inside something it contains.`
			});
			continue;
		}
		const fromList = siblingsOf(node, top);
		const fromIndex = fromList.indexOf(node);
		const fromParent = node.parent;
		if (
			fromParent === parent &&
			(position === null || Math.min(position, fromList.length - 1) === fromIndex)
		) {
			unchanged.push(id);
			continue;
		}
		fromList.splice(fromIndex, 1);
		touched.add(fromParent);
		const at = insert(node, parent, position);
		moved.push({
			document_id: id,
			from: { parent_id: fromParent ? fromParent.id : null, index: fromIndex },
			to: { parent_id: parent ? parent.id : null, index: at }
		});
	}

	// ---- Removals (undo of created folders) ---------------------------------------------
	for (const removal of removals) {
		const id = typeof removal?.document_id === 'string' ? removal.document_id : '';
		const node = id ? index.get(id) : undefined;
		if (!node) {
			warnings.push({
				code: 'removal_skipped',
				document_id: id || undefined,
				message: `A folder to remove is no longer in the tree, so it was skipped.`
			});
			continue;
		}
		if (node.children.length > 0) {
			warnings.push({
				code: 'removal_skipped',
				document_id: id,
				message: `${label(node)} was kept because it now holds ${node.children.length} item${node.children.length === 1 ? '' : 's'}.`
			});
			continue;
		}
		const list = siblingsOf(node, top);
		list.splice(list.indexOf(node), 1);
		touched.add(node.parent);
		index.delete(id);
		removed.push(id);
	}

	// ---- Whole-result checks --------------------------------------------------------------
	const changedNodes = [
		...created.map((entry) => index.get(entry.id)),
		...moved.map((entry) => index.get(entry.document_id))
	].filter((node): node is Mutable => Boolean(node));
	// One message for the whole plan: the first changed item whose branch runs too deep.
	const tooDeep = changedNodes.find(
		(node) => depthOf(node) + heightOf(node) - 1 > DOC_TREE_PLAN_LIMITS.maxDepth
	);
	if (tooDeep) {
		errors.push({
			code: 'too_deep',
			document_id: tooDeep.id,
			message: `${label(tooDeep)} would end up in a branch more than ${DOC_TREE_PLAN_LIMITS.maxDepth} levels deep. Flatten the plan.`
		});
	}

	if (errors.length > 0) return result(false, untouched);

	// The final slot is what a person sees, not the slot at the moment each step ran.
	for (const entry of created) {
		const node = index.get(entry.id) as Mutable;
		entry.parent_id = node.parent ? node.parent.id : null;
		entry.index = siblingsOf(node, top).indexOf(node);
	}
	for (const entry of moved) {
		const node = index.get(entry.document_id) as Mutable;
		entry.to = {
			parent_id: node.parent ? node.parent.id : null,
			index: siblingsOf(node, top).indexOf(node)
		};
	}

	const liveTitles = new Map<string, string>();
	for (const node of index.values()) {
		if (!node.isNew && isLive(node.id) && node.title) {
			liveTitles.set(node.title.trim().toLowerCase(), node.id);
		}
	}
	for (const entry of created) {
		const node = index.get(entry.id) as Mutable;
		if (node.children.length === 0) {
			warnings.push({
				code: 'folder_empty',
				ref: entry.ref,
				message: `New folder "${entry.title}" ends up empty.`
			});
		} else if (node.children.length === 1) {
			warnings.push({
				code: 'folder_single_item',
				ref: entry.ref,
				message: `New folder "${entry.title}" holds a single item.`
			});
		}
		const twin = liveTitles.get(entry.title.trim().toLowerCase());
		if (twin) {
			warnings.push({
				code: 'folder_title_taken',
				ref: entry.ref,
				document_id: twin,
				message: `A document named "${entry.title}" already exists (${twin}). Use it as the parent instead of creating a second one, unless two are intended.`
			});
		}
	}
	if (sharedFolder) {
		const nowShared = [...index.values()].filter(
			(node) => !node.isNew && isInside(node, sharedFolder.id) && !sharedBefore.has(node.id)
		);
		if (nowShared.length > 0) {
			warnings.push({
				code: 'becomes_shared',
				document_id: sharedFolder.id,
				message: `${nowShared.length} document${nowShared.length === 1 ? '' : 's'} would start showing in every sub-project: ${nowShared
					.slice(0, 6)
					.map(label)
					.join(', ')}${nowShared.length > 6 ? ', and more' : ''}.`
			});
		}
	}

	return result(true, toStored(top, touched, null));
}

// ---------------------------------------------------------------------------------------
// Undo
// ---------------------------------------------------------------------------------------

/**
 * The plan that puts back what a successful plan changed. It is intent too: it moves each
 * document back to the folder and slot it came from and removes the folders it created (when
 * still empty). It never restores an old snapshot, so changes made by others since stay.
 */
export function buildInverseDocTreePlan(result: DocTreePlanResult): DocTreePlan {
	const createdIds = new Set(result.created.map((entry) => entry.id));
	const placements: DocTreePlanPlacement[] = [...result.moved]
		.reverse()
		.map((entry): DocTreePlanPlacement => {
			// A document that came out of a folder this plan created has nowhere to go back to;
			// that cannot happen (new folders start empty), but stay safe.
			const parent = entry.from.parent_id;
			return parent === null || createdIds.has(parent)
				? { document_id: entry.document_id, top_level: true, position: entry.from.index }
				: { document_id: entry.document_id, parent_id: parent, position: entry.from.index };
		});
	// Deepest created folders first, so a parent is empty by the time it is removed.
	const removals = [...result.created].reverse().map((entry) => ({ document_id: entry.id }));
	return {
		...(placements.length ? { placements } : {}),
		...(removals.length ? { removals } : {})
	};
}

// ---------------------------------------------------------------------------------------
// Drift: what changed between drawing up a plan and saving it
// ---------------------------------------------------------------------------------------

/** What the plan's author was looking at, for the documents the plan touches. */
export interface DocTreePlanBasis {
	/** Tree version the plan was drawn up against. Informational; drift is judged per document. */
	version: number;
	/** parent id (null = top level) of each document the plan places, at that time. */
	parents: Record<string, string | null>;
}

export type DocTreePlanConflictCode = 'document_gone' | 'document_moved' | 'parent_gone';

export interface DocTreePlanConflict {
	code: DocTreePlanConflictCode;
	document_id: string;
	message: string;
	/** For document_moved: where it sits now. */
	current_parent_id?: string | null;
}

function parentsOf(root: readonly DocTreeNode[]): Map<string, string | null> {
	const parents = new Map<string, string | null>();
	const walk = (nodes: readonly DocTreeNode[], parent: string | null) => {
		for (const node of nodes) {
			if (!parents.has(node.id)) parents.set(node.id, parent);
			walk(node.children ?? [], node.id);
		}
	};
	walk(root, null);
	return parents;
}

function titlesOf(root: readonly DocTreeNode[]): Map<string, string> {
	const titles = new Map<string, string>();
	const walk = (nodes: readonly DocTreeNode[]) => {
		for (const node of nodes) {
			if (typeof node.title === 'string' && node.title.trim())
				titles.set(node.id, node.title.trim());
			walk(node.children ?? []);
		}
	};
	walk(root);
	return titles;
}

export function captureDocTreePlanBasis(
	root: readonly DocTreeNode[],
	version: number,
	plan: DocTreePlan
): DocTreePlanBasis {
	const parents = parentsOf(root);
	const basis: DocTreePlanBasis = { version, parents: {} };
	for (const placement of plan.placements ?? []) {
		if (parents.has(placement.document_id)) {
			basis.parents[placement.document_id] = parents.get(placement.document_id) ?? null;
		}
	}
	return basis;
}

/**
 * Did anyone else touch what this plan touches since it was drawn up?
 *
 * Unrelated changes (new documents, other documents moved, reordering) are not conflicts: the
 * plan replays cleanly on top of them. A conflict is only: a document the plan moves was moved
 * by someone else or is gone, or a folder the plan fills is gone. Those need a person to look
 * again, never a silent overwrite.
 */
export function detectDocTreePlanConflicts(
	basis: DocTreePlanBasis,
	currentRoot: readonly DocTreeNode[],
	plan: DocTreePlan,
	liveDocumentIds?: ReadonlySet<string>,
	/** Current titles by id. The tree's cached titles can lag a rename and miss deleted rows. */
	knownTitles?: ReadonlyMap<string, string>
): DocTreePlanConflict[] {
	const parents = parentsOf(currentRoot);
	const titles = titlesOf(currentRoot);
	const present = (id: string) =>
		parents.has(id) && (!liveDocumentIds || liveDocumentIds.has(id));
	// These messages are read by people on the card: a title, never a raw id.
	const titleOf = (id: string) => knownTitles?.get(id) ?? titles.get(id) ?? null;
	const name = (id: string, fallback: string) => {
		const title = titleOf(id);
		return title ? `"${title}"` : fallback;
	};
	const conflicts: DocTreePlanConflict[] = [];
	const goneParents = new Set<string>();

	for (const placement of plan.placements ?? []) {
		const id = placement.document_id;
		if (!(id in basis.parents)) continue; // never valid; the plan check reports it
		if (!present(id)) {
			conflicts.push({
				code: 'document_gone',
				document_id: id,
				message: `${name(id, 'One document')} was archived or deleted after this plan was drawn up.`
			});
			continue;
		}
		const now = parents.get(id) ?? null;
		const then = basis.parents[id] ?? null;
		const wanted =
			typeof placement.parent_id === 'string' && placement.parent_id
				? placement.parent_id
				: placement.top_level === true
					? null
					: undefined; // a new folder: cannot already be there
		if (now !== then && now !== wanted) {
			conflicts.push({
				code: 'document_moved',
				document_id: id,
				current_parent_id: now,
				message: `${name(id, 'One document')} was moved to ${now ? name(now, 'another folder') : 'the top level'} after this plan was drawn up.`
			});
		}
	}
	for (const target of [...(plan.folders ?? []), ...(plan.placements ?? [])]) {
		const parent = target.parent_id;
		if (typeof parent !== 'string' || !parent || present(parent) || goneParents.has(parent))
			continue;
		goneParents.add(parent);
		conflicts.push({
			code: 'parent_gone',
			document_id: parent,
			message: `${name(parent, 'A folder this plan fills')} was archived or deleted after this plan was drawn up, so nothing can go into it.`
		});
	}
	return conflicts;
}

// ---------------------------------------------------------------------------------------
// Integrity: the alarm for "something got messed up"
// ---------------------------------------------------------------------------------------

export type DocTreeIntegrityCode =
	| 'document_lost'
	| 'document_duplicated'
	| 'document_unexpected'
	| 'cached_fields_changed'
	| 'order_not_sequential'
	| 'too_deep';

export interface DocTreeIntegrityViolation {
	code: DocTreeIntegrityCode;
	document_id: string;
	message: string;
}

/**
 * Independent check of a before/after pair. It shares no code with computeDocTreePlan on
 * purpose: it is what catches a bug in it. Run it before every save.
 */
export function verifyDocTreeIntegrity(
	before: readonly DocTreeNode[],
	after: readonly DocTreeNode[],
	expected: { createdIds?: readonly string[]; removedIds?: readonly string[] } = {}
): DocTreeIntegrityViolation[] {
	const violations: DocTreeIntegrityViolation[] = [];
	const created = new Set(expected.createdIds ?? []);
	const removedIds = new Set(expected.removedIds ?? []);
	const flatten = (root: readonly DocTreeNode[]) => {
		const seen = new Map<string, { node: DocTreeNode; count: number; depth: number }>();
		const walk = (nodes: readonly DocTreeNode[], depth: number) => {
			for (const node of nodes) {
				const entry = seen.get(node.id);
				if (entry) entry.count += 1;
				else seen.set(node.id, { node, count: 1, depth });
				walk(node.children ?? [], depth + 1);
			}
		};
		walk(root, 1);
		return seen;
	};
	const was = flatten(before);
	const now = flatten(after);

	for (const [id, entry] of was) {
		if (removedIds.has(id)) continue;
		const next = now.get(id);
		if (!next) {
			violations.push({
				code: 'document_lost',
				document_id: id,
				message: `Document ${id} is missing from the new tree.`
			});
			continue;
		}
		const strip = ({ order: _order, children: _children, ...rest }: DocTreeNode) => rest;
		if (JSON.stringify(strip(entry.node)) !== JSON.stringify(strip(next.node))) {
			violations.push({
				code: 'cached_fields_changed',
				document_id: id,
				message: `Document ${id} had its stored title, description or public-page fields altered by a move.`
			});
		}
	}
	for (const [id, entry] of now) {
		if (entry.count > 1 && (was.get(id)?.count ?? 1) < entry.count) {
			violations.push({
				code: 'document_duplicated',
				document_id: id,
				message: `Document ${id} appears ${entry.count} times in the new tree.`
			});
		}
		if (!was.has(id) && !created.has(id)) {
			violations.push({
				code: 'document_unexpected',
				document_id: id,
				message: `Document ${id} appeared in the new tree without being created by the plan.`
			});
		}
		if (removedIds.has(id)) {
			violations.push({
				code: 'document_unexpected',
				document_id: id,
				message: `Document ${id} was to be removed but is still in the new tree.`
			});
		}
		if (
			entry.depth > DOC_TREE_PLAN_LIMITS.maxDepth &&
			(was.get(id)?.depth ?? 0) < entry.depth
		) {
			violations.push({
				code: 'too_deep',
				document_id: id,
				message: `Document ${id} sits ${entry.depth} levels deep.`
			});
		}
	}
	for (const id of created) {
		if (!now.has(id)) {
			violations.push({
				code: 'document_lost',
				document_id: id,
				message: `New folder ${id} is missing from the new tree.`
			});
		}
	}

	// Sibling lists the plan changed must be numbered 0..n-1 in display order.
	const listKey = (nodes: readonly DocTreeNode[]) => nodes.map((node) => node.id).join('|');
	const beforeLists = new Map<string, string>();
	const collect = (nodes: readonly DocTreeNode[], parent: string, into: Map<string, string>) => {
		into.set(parent, listKey(nodes));
		for (const node of nodes) collect(node.children ?? [], node.id, into);
	};
	collect(before, '', beforeLists);
	const checkOrder = (nodes: readonly DocTreeNode[], parent: string) => {
		if (beforeLists.get(parent) !== listKey(nodes)) {
			nodes.forEach((node, index) => {
				if (node.order !== index) {
					violations.push({
						code: 'order_not_sequential',
						document_id: node.id,
						message: `Document ${node.id} has order ${node.order} in slot ${index}.`
					});
				}
			});
		}
		for (const node of nodes) checkOrder(node.children ?? [], node.id);
	};
	checkOrder(after, '');

	return violations;
}

// ---------------------------------------------------------------------------------------
// Narrowing a plan to what can still be done
// ---------------------------------------------------------------------------------------

function pruneUnusedFolders(plan: DocTreePlan): DocTreePlan {
	let folders = plan.folders ?? [];
	const placements = plan.placements ?? [];
	// A new folder is worth creating only while something still goes into it.
	for (;;) {
		const used = new Set<string>();
		for (const placement of placements) {
			if (typeof placement.parent_ref === 'string') used.add(placement.parent_ref);
		}
		for (const folder of folders) {
			if (typeof folder.parent_ref === 'string') used.add(folder.parent_ref);
		}
		const kept = folders.filter((folder) => used.has(folder.ref));
		if (kept.length === folders.length) break;
		folders = kept;
	}
	return {
		...(folders.length ? { folders } : {}),
		...(placements.length ? { placements } : {}),
		...(plan.removals?.length ? { removals: plan.removals } : {})
	};
}

/**
 * "Apply the rest": the plan minus everything a conflict touches. Documents someone else moved
 * or removed are left where that person put them; folders that would end up unused are not
 * created.
 */
export function planWithoutConflicts(
	plan: DocTreePlan,
	conflicts: readonly DocTreePlanConflict[]
): DocTreePlan {
	const skipDocuments = new Set(
		conflicts.filter((c) => c.code !== 'parent_gone').map((c) => c.document_id)
	);
	const goneParents = new Set(
		conflicts.filter((c) => c.code === 'parent_gone').map((c) => c.document_id)
	);
	const targetsGone = (target: DocTreePlanTarget) =>
		typeof target.parent_id === 'string' && goneParents.has(target.parent_id);

	let folders = (plan.folders ?? []).filter((folder) => !targetsGone(folder));
	// A folder whose own parent folder was dropped goes too.
	for (;;) {
		const refs = new Set(folders.map((folder) => folder.ref));
		const kept = folders.filter(
			(folder) => typeof folder.parent_ref !== 'string' || refs.has(folder.parent_ref)
		);
		if (kept.length === folders.length) break;
		folders = kept;
	}
	const refs = new Set(folders.map((folder) => folder.ref));
	const placements = (plan.placements ?? []).filter(
		(placement) =>
			!skipDocuments.has(placement.document_id) &&
			!targetsGone(placement) &&
			(typeof placement.parent_ref !== 'string' || refs.has(placement.parent_ref))
	);
	return pruneUnusedFolders({
		folders,
		placements,
		...(plan.removals?.length ? { removals: plan.removals } : {})
	});
}

/**
 * Undo is best effort by design: a document that has since been archived, or whose original
 * folder is gone, is left where it is instead of failing the whole undo.
 */
export function planForCurrentTree(
	plan: DocTreePlan,
	currentRoot: readonly DocTreeNode[],
	liveDocumentIds?: ReadonlySet<string>
): { plan: DocTreePlan; skipped: string[] } {
	const parents = parentsOf(currentRoot);
	const present = (id: string) =>
		parents.has(id) && (!liveDocumentIds || liveDocumentIds.has(id));
	const skipped: string[] = [];
	const placements = (plan.placements ?? []).filter((placement) => {
		const ok =
			present(placement.document_id) &&
			(typeof placement.parent_id !== 'string' || present(placement.parent_id));
		if (!ok) skipped.push(placement.document_id);
		return ok;
	});
	return {
		plan: {
			...(plan.folders?.length ? { folders: plan.folders } : {}),
			...(placements.length ? { placements } : {}),
			...(plan.removals?.length ? { removals: plan.removals } : {})
		},
		skipped
	};
}
