// packages/shared-agent-ops/src/ontology/doc-tree-plan.apply.ts
//
// Saving a document-tree plan when other people and agents are changing the same tree.
//
// The rule (optimistic concurrency with intent replay):
//   1. Read the tree and its version number.
//   2. Compute the new tree from THAT tree plus the plan (doc-tree-plan.ts).
//   3. Save only if the version is still the one read (compare-and-swap, enforced in the
//      database under a row lock). If someone saved in between, go back to 1.
// Nobody waits on a lock while a person looks at a preview, and no save can overwrite a change
// it did not see. Because the plan is intent, replaying it on a newer tree keeps the other
// writer's change and applies ours on top.
//
// A replay is silent only when nobody else touched what the plan touches. If a document the
// plan moves was moved or removed by someone else since the preview, the save stops and
// returns the conflicts with a fresh preview, and a person decides.
import type { DocTreeNode } from './onto-api';
import {
	buildInverseDocTreePlan,
	computeDocTreePlan,
	detectDocTreePlanConflicts,
	verifyDocTreeIntegrity,
	type DocTreeIntegrityViolation,
	type DocTreePlan,
	type DocTreePlanBasis,
	type DocTreePlanConflict,
	type DocTreePlanIssue,
	type DocTreePlanResult
} from './doc-tree-plan';

export interface DocTreeSnapshot {
	version: number;
	root: DocTreeNode[];
	liveDocumentIds: ReadonlySet<string>;
	pinnedDocumentIds: ReadonlySet<string>;
	sharedFolderId: string | null;
	/** Current titles by document id, for previews. The tree's cached titles can lag a rename. */
	titles?: ReadonlyMap<string, string>;
}

export interface DocTreeCommit {
	projectId: string;
	/** The save is refused unless the stored tree still has this version. */
	expectedVersion: number;
	nextRoot: DocTreeNode[];
	/** Folder documents to create in the same transaction as the tree write. */
	createFolders: Array<{ id: string; title: string; description: string | null }>;
	/** Folder documents to remove in the same transaction (undo). */
	removeFolderIds: string[];
	actorId: string | null;
}

/**
 * How the document-tree errors are recognized: by this marker, never by `instanceof`.
 * The package is built one bundle per entry point, so the save loop and the store each carry
 * their own copy of every class, and an `instanceof` across them is always false.
 */
export type DocTreeErrorCode =
	| 'doc_tree_version_conflict'
	| 'doc_tree_project_unavailable'
	| 'doc_tree_write_access'
	| 'doc_tree_save_rejected';

export function docTreeErrorCode(error: unknown): DocTreeErrorCode | null {
	const code = (error as { docTreeCode?: unknown } | null | undefined)?.docTreeCode;
	return code === 'doc_tree_version_conflict' ||
		code === 'doc_tree_project_unavailable' ||
		code === 'doc_tree_write_access' ||
		code === 'doc_tree_save_rejected'
		? code
		: null;
}

/** Thrown by a store when the tree changed between load and commit. */
export class DocTreeVersionConflictError extends Error {
	readonly docTreeCode = 'doc_tree_version_conflict' as const;
	constructor(message = 'The document tree changed before this save.') {
		super(message);
		this.name = 'DocTreeVersionConflictError';
	}
}

export interface DocTreePlanStore {
	load(projectId: string): Promise<DocTreeSnapshot>;
	/** All-or-nothing. Throws DocTreeVersionConflictError when expectedVersion is stale. */
	commit(commit: DocTreeCommit): Promise<{ version: number }>;
}

export interface ApplyDocTreePlanArgs {
	projectId: string;
	plan: DocTreePlan;
	folderId: (ref: string) => string;
	actorId?: string | null;
	/** What the preview was computed against. Omitted: no drift check (direct, unpreviewed use). */
	basis?: DocTreePlanBasis | null;
	/**
	 * True: the person has seen the conflicts in a refreshed preview and said go ahead.
	 * A function: go ahead only if the conflicts are exactly the ones they saw; a conflict that
	 * appeared after their click stops the save again.
	 */
	acceptConflicts?: boolean | ((conflicts: DocTreePlanConflict[]) => boolean);
	maxAttempts?: number;
	/** Called for every integrity violation, so it can be logged where someone will see it. */
	onIntegrityViolation?: (
		violations: DocTreeIntegrityViolation[],
		snapshot: DocTreeSnapshot
	) => void;
}

export type ApplyDocTreePlanOutcome =
	| {
			status: 'applied';
			version: number;
			/** False when the tree already looked like this (a repeat click): nothing was written. */
			changed: boolean;
			result: DocTreePlanResult;
			/** Run this plan through the same path to undo. */
			inverse: DocTreePlan;
			attempts: number;
	  }
	| {
			/** Someone else changed what the plan touches. Nothing was saved. */
			status: 'conflict';
			conflicts: DocTreePlanConflict[];
			/** The plan against the tree as it is now; may itself be invalid. */
			preview: DocTreePlanResult;
			version: number;
	  }
	| { status: 'invalid'; errors: DocTreePlanIssue[]; version: number }
	| { status: 'integrity_violation'; violations: DocTreeIntegrityViolation[]; version: number }
	/** Lost the save race maxAttempts times in a row. Nothing was saved; safe to try again. */
	| { status: 'busy'; attempts: number };

export const DEFAULT_DOC_TREE_PLAN_ATTEMPTS = 4;

export function previewDocTreePlan(
	snapshot: DocTreeSnapshot,
	plan: DocTreePlan,
	folderId: (ref: string) => string
): DocTreePlanResult {
	return computeDocTreePlan(snapshot.root, plan, {
		folderId,
		liveDocumentIds: snapshot.liveDocumentIds,
		pinnedDocumentIds: snapshot.pinnedDocumentIds,
		sharedFolderId: snapshot.sharedFolderId
	});
}

export async function applyDocTreePlan(
	store: DocTreePlanStore,
	args: ApplyDocTreePlanArgs
): Promise<ApplyDocTreePlanOutcome> {
	const maxAttempts = Math.max(1, args.maxAttempts ?? DEFAULT_DOC_TREE_PLAN_ATTEMPTS);

	for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
		// Every attempt starts from a fresh read. Nothing computed from an older tree is reused.
		const snapshot = await store.load(args.projectId);
		const result = previewDocTreePlan(snapshot, args.plan, args.folderId);

		if (args.basis && args.acceptConflicts !== true) {
			const conflicts = detectDocTreePlanConflicts(
				args.basis,
				snapshot.root,
				args.plan,
				snapshot.liveDocumentIds,
				snapshot.titles
			);
			const accepted =
				typeof args.acceptConflicts === 'function' && args.acceptConflicts(conflicts);
			if (conflicts.length > 0 && !accepted) {
				return {
					status: 'conflict',
					conflicts,
					preview: result,
					version: snapshot.version
				};
			}
		}
		if (!result.ok) {
			return { status: 'invalid', errors: result.errors, version: snapshot.version };
		}

		if (result.created.length + result.moved.length + result.removed.length === 0) {
			return {
				status: 'applied',
				version: snapshot.version,
				changed: false,
				result,
				inverse: {},
				attempts: attempt
			};
		}

		const violations = verifyDocTreeIntegrity(snapshot.root, result.root, {
			createdIds: result.created.map((entry) => entry.id),
			removedIds: result.removed
		});
		if (violations.length > 0) {
			args.onIntegrityViolation?.(violations, snapshot);
			return { status: 'integrity_violation', violations, version: snapshot.version };
		}

		try {
			const saved = await store.commit({
				projectId: args.projectId,
				expectedVersion: snapshot.version,
				nextRoot: result.root,
				createFolders: result.created.map((entry) => ({
					id: entry.id,
					title: entry.title,
					description: entry.description
				})),
				removeFolderIds: result.removed,
				actorId: args.actorId ?? null
			});
			return {
				status: 'applied',
				version: saved.version,
				changed: true,
				result,
				inverse: buildInverseDocTreePlan(result),
				attempts: attempt
			};
		} catch (error) {
			if (docTreeErrorCode(error) === 'doc_tree_version_conflict') continue;
			throw error;
		}
	}

	return { status: 'busy', attempts: maxAttempts };
}
