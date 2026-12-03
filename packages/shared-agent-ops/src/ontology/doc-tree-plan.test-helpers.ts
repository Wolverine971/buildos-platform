// packages/shared-agent-ops/src/ontology/doc-tree-plan.test-helpers.ts
//
// Test-only helpers for the document-tree plan tests: a readable outline notation for trees,
// a seeded random generator, and an in-memory store with a real compare-and-swap.
import type { DocTreeNode } from './onto-api';
import type { DocTreePlan, DocTreePlanPlacement } from './doc-tree-plan';
import {
	DocTreeVersionConflictError,
	type DocTreeCommit,
	type DocTreePlanStore,
	type DocTreeSnapshot
} from './doc-tree-plan.apply';

/**
 * Build a tree from an indented outline, one id per line, two spaces per level:
 *
 *   outline(`
 *     start
 *     marketing
 *       emails
 *   `)
 */
export function outline(text: string): DocTreeNode[] {
	const lines = text.split('\n').filter((line) => line.trim().length > 0);
	const indent = Math.min(...lines.map((line) => line.length - line.trimStart().length));
	const root: DocTreeNode[] = [];
	const stack: Array<{ depth: number; children: DocTreeNode[] }> = [
		{ depth: -1, children: root }
	];
	for (const line of lines) {
		const depth = (line.length - line.trimStart().length - indent) / 2;
		if (!Number.isInteger(depth)) throw new Error(`Bad indentation: "${line}"`);
		while (stack.length > 1 && (stack[stack.length - 1]?.depth ?? -1) >= depth) stack.pop();
		const siblings = stack[stack.length - 1]?.children ?? root;
		const id = line.trim();
		const node: DocTreeNode = {
			id,
			order: siblings.length,
			title: `Title of ${id}`,
			description: `About ${id}`,
			is_public: false,
			public_slug: null,
			public_url_path: null,
			public_status: 'not_public',
			children: []
		};
		siblings.push(node);
		stack.push({ depth, children: node.children as DocTreeNode[] });
	}
	const prune = (nodes: DocTreeNode[]) => {
		for (const node of nodes) {
			if (node.children && node.children.length > 0) prune(node.children);
			else delete node.children;
		}
	};
	prune(root);
	return root;
}

/** The outline of a tree, for assertions that read like the tree. */
export function render(root: readonly DocTreeNode[]): string {
	const lines: string[] = [];
	const walk = (nodes: readonly DocTreeNode[], depth: number) => {
		for (const node of nodes) {
			lines.push(`${'  '.repeat(depth)}${node.id}`);
			walk(node.children ?? [], depth + 1);
		}
	};
	walk(root, 0);
	return lines.join('\n');
}

/** Normalizes an expected outline literal to the form render() produces. */
export function expected(text: string): string {
	return render(outline(text));
}

export function allIds(root: readonly DocTreeNode[]): string[] {
	const ids: string[] = [];
	const walk = (nodes: readonly DocTreeNode[]) => {
		for (const node of nodes) {
			ids.push(node.id);
			walk(node.children ?? []);
		}
	};
	walk(root);
	return ids;
}

export function parentMap(root: readonly DocTreeNode[]): Map<string, string | null> {
	const parents = new Map<string, string | null>();
	const walk = (nodes: readonly DocTreeNode[], parent: string | null) => {
		for (const node of nodes) {
			parents.set(node.id, parent);
			walk(node.children ?? [], node.id);
		}
	};
	walk(root, null);
	return parents;
}

/** Trees are plain JSON, so a JSON round trip is a full copy. */
export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export function deepFreeze<T>(value: T): T {
	if (value && typeof value === 'object' && !Object.isFrozen(value)) {
		Object.freeze(value);
		for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
	}
	return value;
}

export const folderId = (ref: string) => `new-${ref}`;

// ---- Seeded randomness (no dependency; the seed is printed by failing tests) -------------

export type Rng = () => number;

export function seeded(seed: number): Rng {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

export const pick = <T>(rng: Rng, items: readonly T[]): T =>
	items[Math.floor(rng() * items.length)] as T;

/** A random tree of `size` documents, at most `maxDepth` levels deep. */
export function randomTree(rng: Rng, size: number, maxDepth = 6, prefix = 'd'): DocTreeNode[] {
	const root: DocTreeNode[] = [];
	const slots: Array<{ children: DocTreeNode[]; depth: number }> = [{ children: root, depth: 0 }];
	for (let i = 0; i < size; i += 1) {
		const slot = pick(rng, slots);
		const node: DocTreeNode = {
			id: `${prefix}${i}`,
			order: slot.children.length,
			title: `Doc ${i}`,
			description: i % 3 === 0 ? null : `About ${i}`,
			is_public: i % 11 === 0,
			public_slug: i % 11 === 0 ? `slug-${i}` : null,
			public_url_path: i % 11 === 0 ? `/p/someone/slug-${i}` : null,
			public_status: i % 11 === 0 ? 'live' : 'not_public',
			children: []
		};
		slot.children.push(node);
		if (slot.depth + 1 < maxDepth) {
			slots.push({ children: node.children as DocTreeNode[], depth: slot.depth + 1 });
		}
	}
	const prune = (nodes: DocTreeNode[]) => {
		for (const node of nodes) {
			if (node.children && node.children.length > 0) prune(node.children);
			else delete node.children;
		}
	};
	prune(root);
	return root;
}

/**
 * A random plan that is valid against `root`: some new folders (possibly nested) and some
 * placements into new folders, existing documents, or the top level. It never asks for a
 * cycle, so a failure in the property tests is a bug in the engine, not in the plan.
 */
export function randomValidPlan(rng: Rng, root: readonly DocTreeNode[], tag = 'f'): DocTreePlan {
	const ids = allIds(root);
	const parents = parentMap(root);
	const isUnder = (id: string, ancestor: string) => {
		for (let cur = parents.get(id) ?? null; cur; cur = parents.get(cur) ?? null) {
			if (cur === ancestor) return true;
		}
		return false;
	};
	const folderCount = Math.floor(rng() * 4);
	const folders: NonNullable<DocTreePlan['folders']> = [];
	for (let i = 0; i < folderCount; i += 1) {
		const ref = `${tag}${i}`;
		const roll = rng();
		if (i > 0 && roll < 0.35) {
			folders.push({
				ref,
				title: `Folder ${ref}`,
				parent_ref: `${tag}${Math.floor(rng() * i)}`
			});
		} else if (ids.length > 0 && roll < 0.6) {
			folders.push({ ref, title: `Folder ${ref}`, parent_id: pick(rng, ids) });
		} else {
			folders.push({ ref, title: `Folder ${ref}`, top_level: true });
		}
	}
	// Documents the plan moves. A new folder may hang off any existing document, so to stay
	// cycle-free a moved document is only sent to targets that are not below a moved document.
	const movers = ids.filter(() => rng() < 0.3).slice(0, 30);
	const moving = new Set(movers);
	const stable = (id: string) => !moving.has(id) && ![...moving].some((m) => isUnder(id, m));
	const stableIds = ids.filter(stable);
	const stableFolders = folders.filter((folder) => {
		// Follow parent_ref up to the existing anchor (or the top level).
		let current: (typeof folders)[number] | undefined = folder;
		while (current?.parent_ref) current = folders.find((f) => f.ref === current?.parent_ref);
		return !current?.parent_id || stable(current.parent_id);
	});
	const placements: DocTreePlanPlacement[] = movers.map((document_id) => {
		const roll = rng();
		const withPosition = rng() < 0.3 ? { position: Math.floor(rng() * 4) } : {};
		if (stableFolders.length > 0 && roll < 0.55) {
			return { document_id, parent_ref: pick(rng, stableFolders).ref, ...withPosition };
		}
		if (stableIds.length > 0 && roll < 0.85) {
			return { document_id, parent_id: pick(rng, stableIds), ...withPosition };
		}
		return { document_id, top_level: true, ...withPosition };
	});
	if (folders.length === 0 && placements.length === 0 && ids.length > 0) {
		return { placements: [{ document_id: pick(rng, ids), top_level: true, position: 0 }] };
	}
	return { folders, placements };
}

// ---- In-memory store with a real compare-and-swap ----------------------------------------

export class MemoryDocTreeStore implements DocTreePlanStore {
	version = 1;
	root: DocTreeNode[];
	/** Rows of the documents table that exist and are visible. */
	live: Set<string>;
	pinned = new Set<string>();
	sharedFolderId: string | null = null;
	loads = 0;
	commits = 0;
	rejectedCommits = 0;
	/** Runs just before a commit is checked: the place to slip another writer in. */
	beforeCommit: ((commit: DocTreeCommit, attempt: number) => void | Promise<void>) | null = null;

	constructor(root: DocTreeNode[]) {
		this.root = clone(root);
		this.live = new Set(allIds(root));
	}

	async load(): Promise<DocTreeSnapshot> {
		this.loads += 1;
		return {
			version: this.version,
			root: clone(this.root),
			liveDocumentIds: new Set(this.live),
			pinnedDocumentIds: new Set(this.pinned),
			sharedFolderId: this.sharedFolderId
		};
	}

	async commit(commit: DocTreeCommit): Promise<{ version: number }> {
		const hook = this.beforeCommit;
		if (hook) await hook(commit, this.commits + this.rejectedCommits + 1);
		if (commit.expectedVersion !== this.version) {
			this.rejectedCommits += 1;
			throw new DocTreeVersionConflictError();
		}
		this.root = clone(commit.nextRoot);
		for (const folder of commit.createFolders) this.live.add(folder.id);
		for (const id of commit.removeFolderIds) this.live.delete(id);
		this.version += 1;
		this.commits += 1;
		return { version: this.version };
	}

	/** Another person or agent changing the tree directly, with a correct version bump. */
	otherWriter(change: (root: DocTreeNode[]) => DocTreeNode[] | void): void {
		const next = clone(this.root);
		this.root = change(next) ?? next;
		const renumber = (nodes: DocTreeNode[]) =>
			nodes.forEach((node, index) => {
				node.order = index;
				if (node.children?.length) renumber(node.children);
				else delete node.children;
			});
		renumber(this.root);
		for (const id of allIds(this.root)) this.live.add(id);
		this.version += 1;
	}
}

/** Detach a node by id from a mutable tree and return it (test "other writer" helper). */
export function take(root: DocTreeNode[], id: string): DocTreeNode {
	const visit = (nodes: DocTreeNode[]): DocTreeNode | null => {
		const at = nodes.findIndex((node) => node.id === id);
		if (at >= 0) return nodes.splice(at, 1)[0] as DocTreeNode;
		for (const node of nodes) {
			const found = node.children ? visit(node.children) : null;
			if (found) return found;
		}
		return null;
	};
	const found = visit(root);
	if (!found) throw new Error(`No node ${id}`);
	return found;
}

export function find(root: DocTreeNode[], id: string): DocTreeNode {
	const stack = [...root];
	while (stack.length) {
		const node = stack.pop() as DocTreeNode;
		if (node.id === id) return node;
		stack.push(...(node.children ?? []));
	}
	throw new Error(`No node ${id}`);
}

export function put(root: DocTreeNode[], node: DocTreeNode, parentId: string | null): void {
	if (parentId === null) {
		root.push(node);
		return;
	}
	const parent = find(root, parentId);
	parent.children = [...(parent.children ?? []), node];
}
