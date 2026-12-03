// apps/web/src/lib/server/proposal-cards/document-tree.handler.ts
//
// The rearrange card's click, "Check again" and Undo. Everything runs as the signed-in
// person: the tree is read under their row-level security and saved through
// onto_project_doc_tree_plan_apply_atomic, which decides write access from auth.uid(). A forged
// card can only do what that person could already do by dragging documents around.
//
// How a click stays safe with other people and agents working in the same project:
//
// 1. The plan says what to change (new folders, where documents go), never what the whole
//    tree should look like. Every click replays it on the tree as it is at that moment, so
//    changes made by others while the card waited are kept.
// 2. If someone touched a document this plan also moves, the click stops (409 PREVIEW_CHANGED)
//    and the card shows what is different. The person then chooses: apply everything anyway,
//    or apply the rest and leave those documents where their teammate put them.
// 3. The save is conditional on the tree's version. Losing a race means reading again and
//    replaying, never overwriting.
// 4. Before every save an independent check confirms no document was lost, duplicated or
//    invented. A failed check saves nothing and is reported.
// 5. Undo is the inverse plan through the same path. A document a teammate moved after the
//    click stays where they put it; a new folder someone has started using stays too.
import {
	buildDocumentTreeCardView,
	documentTreeDigest,
	documentTreeFolderId,
	type DocumentTreeProposalPayloadV1,
	type DocumentTreeReceiptV1,
	type DocumentTreeUndoReceiptV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import {
	captureDocTreePlanBasis,
	detectDocTreePlanConflicts,
	planForCurrentTree,
	planWithoutConflicts,
	type DocTreePlan,
	type DocTreePlanConflict,
	type DocTreePlanResult
} from '@buildos/shared-agent-ops/ontology/doc-tree-plan';
import {
	applyDocTreePlan,
	docTreeErrorCode,
	previewDocTreePlan,
	type DocTreePlanStore,
	type DocTreeSnapshot
} from '@buildos/shared-agent-ops/ontology/doc-tree-plan.apply';
import {
	failure,
	type Client,
	type DecideActionResult,
	type PreparedAction,
	type ProposalCardFailure,
	type ProposalCardHandler,
	type ProposalCardHandlerContext,
	type UndoActionResult
} from './types';

type Ctx = ProposalCardHandlerContext<DocumentTreeProposalPayloadV1>;

const CHANGED_MESSAGE =
	'Someone changed these documents since you looked. The card now shows what is different. Nothing changed.';
const BUSY_MESSAGE =
	'Other people are changing these documents right now. Nothing changed. Try again in a moment.';
const ACCESS_MESSAGE = 'Rearranging documents needs edit access to this project. Nothing changed.';

const conflictKey = (conflict: Pick<DocTreePlanConflict, 'code' | 'document_id'>) =>
	`${conflict.code}:${conflict.document_id}`;

const hasChanges = (plan: DocTreePlan) =>
	(plan.folders?.length ?? 0) + (plan.placements?.length ?? 0) + (plan.removals?.length ?? 0) > 0;

function loadFailure(error: unknown): ProposalCardFailure {
	return docTreeErrorCode(error) === 'doc_tree_project_unavailable'
		? failure(403, 'ACCESS_REQUIRED', 'This project is no longer available to you.')
		: failure(500, 'INTERNAL', 'Could not check these documents. Nothing changed.');
}

/** The default for `deps.docTreeRemovableFolderIds`. */
export async function loadRemovableDocTreeFolderIds(
	client: Client,
	projectId: string,
	folderIds: readonly string[]
): Promise<Set<string>> {
	if (folderIds.length === 0) return new Set();
	const { data, error } = await client
		.from('onto_documents')
		.select('id, content, props, deleted_at')
		.eq('project_id', projectId)
		.in('id', [...folderIds]);
	if (error) throw new Error(error.message);
	const removable = new Set<string>();
	for (const row of data ?? []) {
		const props = row.props as { origin?: unknown } | null;
		const untouched = !row.deleted_at && String(row.content ?? '').trim() === '';
		// Only an empty shell this feature created. Anything a person wrote into stays.
		if (untouched && props?.origin === 'doc_tree_plan') removable.add(row.id);
	}
	return removable;
}

/** Where the plan stands against the tree as it is right now. Read-only. */
type Standing = {
	snapshot: DocTreeSnapshot;
	conflicts: DocTreePlanConflict[];
	result: DocTreePlanResult;
	/** The plan minus what a teammate touched, and how it computes; null without conflicts. */
	restPlan: DocTreePlan | null;
	rest: DocTreePlanResult | null;
	/** The card's payload with a fresh view: what "Check again" shows. */
	payload: DocumentTreeProposalPayloadV1;
	digest: string;
};

async function standing(
	ctx: Ctx,
	store: DocTreePlanStore
): Promise<Standing | { failure: ProposalCardFailure }> {
	let snapshot: DocTreeSnapshot;
	try {
		snapshot = await store.load(ctx.payload.project.id);
	} catch (error) {
		return { failure: loadFailure(error) };
	}
	const { plan, basis } = ctx.payload;
	const folderId = (ref: string) => documentTreeFolderId(ctx.cardId, ref);
	const conflicts = detectDocTreePlanConflicts(
		basis,
		snapshot.root,
		plan,
		snapshot.liveDocumentIds,
		snapshot.titles
	);
	const result = previewDocTreePlan(snapshot, plan, folderId);
	const restPlan = conflicts.length > 0 ? planWithoutConflicts(plan, conflicts) : null;
	const rest =
		restPlan && hasChanges(restPlan) ? previewDocTreePlan(snapshot, restPlan, folderId) : null;
	const view = buildDocumentTreeCardView({
		currentRoot: snapshot.root,
		// When the whole plan no longer computes, draw what "Apply the rest" would do.
		result: !result.ok && rest?.ok ? rest : result,
		conflicts,
		titles: snapshot.titles,
		rest,
		liveDocumentIds: snapshot.liveDocumentIds
	});
	// The errors always describe the whole plan, whichever tree is drawn.
	view.errors = result.ok
		? []
		: result.errors.map((issue) => ({ code: issue.code, message: issue.message }));
	const payload: DocumentTreeProposalPayloadV1 = { ...ctx.payload, view };
	return {
		snapshot,
		conflicts,
		result,
		restPlan,
		rest,
		payload,
		digest: documentTreeDigest(payload.project.id, plan, view)
	};
}

function changedFailure(fresh: Standing | null): ProposalCardFailure {
	return failure(
		409,
		'PREVIEW_CHANGED',
		CHANGED_MESSAGE,
		fresh ? { view: fresh.payload, digest: fresh.digest } : undefined
	);
}

const staleDecide = (reasonCode: string): Extract<DecideActionResult, { kind: 'resolved' }> => ({
	kind: 'resolved',
	outcome: 'stale',
	reasonCode,
	receipt: null
});
const staleUndo = (reasonCode: string): Extract<UndoActionResult, { kind: 'resolved' }> => ({
	kind: 'resolved',
	outcome: 'stale',
	reasonCode,
	receipt: null
});

/** A save that threw: refused by the database (nothing changed) or no answer (not known). */
function thrownSave<A extends DecideActionResult | UndoActionResult>(
	error: unknown,
	refusedCode: 'MOVE_BLOCKED' | 'UNDO_BLOCKED'
): A {
	const code = docTreeErrorCode(error);
	if (code === 'doc_tree_write_access' || code === 'doc_tree_project_unavailable')
		return { kind: 'released', failure: failure(403, 'ACCESS_REQUIRED', ACCESS_MESSAGE) } as A;
	if (code === 'doc_tree_save_rejected') {
		const folderInUse = String((error as { reason?: unknown }).reason ?? '').includes(
			'doc_tree_plan_folder_not_removable'
		);
		return {
			kind: 'released',
			failure: failure(
				409,
				refusedCode,
				folderInUse
					? 'Someone just started using one of the new folders. Nothing changed. Try again.'
					: 'BuildOS could not save this. Nothing changed. Try again.'
			)
		} as A;
	}
	return {
		kind: 'resolved',
		outcome: 'unknown',
		reasonCode: 'document_tree_outcome_unknown',
		receipt: null
	} as A;
}

export const documentTreeHandler: ProposalCardHandler<DocumentTreeProposalPayloadV1> = {
	async prepareDecide(ctx, { choice, seenDigest }): Promise<PreparedAction<DecideActionResult>> {
		if (choice === 'cancel')
			return {
				kind: 'settle',
				result: { kind: 'resolved', outcome: 'cancelled', reasonCode: null, receipt: null }
			};
		if (!seenDigest)
			return {
				kind: 'fail',
				failure: failure(400, 'SEEN_DIGEST_REQUIRED', 'seen_digest is required to apply.')
			};

		const store = ctx.deps.docTreePlanStore(ctx.userClient);
		const now = await standing(ctx, store);
		if ('failure' in now) return { kind: 'fail', failure: now.failure };
		// The person must have seen exactly this state: the same conflicts, the same problems.
		if (now.digest !== seenDigest) return { kind: 'fail', failure: changedFailure(now) };

		const mode: DocumentTreeReceiptV1['mode'] = choice === 'apply_rest' ? 'rest' : 'all';
		let plan: DocTreePlan;
		if (mode === 'all') {
			if (!now.result.ok) {
				// With conflicts there is still a way forward (the rest); without, there is none.
				if (now.conflicts.length === 0)
					return { kind: 'settle', result: staleDecide('plan_no_longer_fits') };
				return {
					kind: 'fail',
					failure: failure(
						409,
						'MOVE_BLOCKED',
						'Part of this plan can no longer be done as written. Apply the rest, or ask again. Nothing changed.'
					)
				};
			}
			plan = ctx.payload.plan;
		} else {
			const restPlan = now.restPlan ?? ctx.payload.plan;
			const rest = now.restPlan ? now.rest : now.result;
			if (!rest || rest.created.length + rest.moved.length === 0)
				return { kind: 'settle', result: staleDecide('nothing_left') };
			if (!rest.ok) return { kind: 'settle', result: staleDecide('plan_no_longer_fits') };
			plan = restPlan;
		}

		const seen = new Set(now.conflicts.map(conflictKey));
		const skipped = (ctx.payload.plan.placements?.length ?? 0) - (plan.placements?.length ?? 0);
		const projectId = ctx.payload.project.id;

		return {
			kind: 'run',
			run: async (): Promise<DecideActionResult> => {
				try {
					const outcome = await applyDocTreePlan(store, {
						projectId,
						plan,
						folderId: (ref) => documentTreeFolderId(ctx.cardId, ref),
						basis: ctx.payload.basis,
						// "Apply anyway" covers the conflicts the person saw. A newer one stops
						// the save again. "Apply the rest" accepts none: it left those out.
						...(mode === 'all'
							? {
									acceptConflicts: (conflicts: DocTreePlanConflict[]) =>
										conflicts.every((conflict) =>
											seen.has(conflictKey(conflict))
										)
								}
							: {}),
						onIntegrityViolation: (violations) =>
							ctx.deps.reportDocTreeIntegrity({
								admin: ctx.admin,
								phase: 'apply',
								cardId: ctx.cardId,
								projectId,
								userId: ctx.userId,
								violations
							})
					});
					switch (outcome.status) {
						case 'applied': {
							const receipt: DocumentTreeReceiptV1 = {
								tree_version: outcome.version,
								mode,
								created_folder_ids: outcome.result.created.map((entry) => entry.id),
								moved: outcome.result.moved.length,
								skipped: Math.max(0, skipped),
								inverse: outcome.inverse,
								placed: captureDocTreePlanBasis(
									outcome.result.root,
									outcome.version,
									outcome.inverse
								)
							};
							return {
								kind: 'resolved',
								outcome: 'applied',
								reasonCode: null,
								receipt
							};
						}
						case 'conflict': {
							const fresh = await standing(ctx, store);
							return {
								kind: 'released',
								failure: changedFailure('failure' in fresh ? null : fresh)
							};
						}
						case 'invalid':
							return staleDecide('plan_no_longer_fits');
						case 'integrity_violation':
							return staleDecide('integrity_check_failed');
						case 'busy':
							return {
								kind: 'released',
								failure: failure(409, 'MOVE_BLOCKED', BUSY_MESSAGE)
							};
					}
				} catch (error) {
					return thrownSave<DecideActionResult>(error, 'MOVE_BLOCKED');
				}
			}
		};
	},

	async prepareUndo(ctx, { resolution }): Promise<PreparedAction<UndoActionResult>> {
		const receipt = resolution.receipt as DocumentTreeReceiptV1 | null;
		if (!receipt?.inverse || !receipt.placed || !hasChanges(receipt.inverse))
			return {
				kind: 'fail',
				failure: failure(
					409,
					'NOT_UNDOABLE',
					'Nothing was moved, so there is nothing to undo.'
				)
			};
		const projectId = ctx.payload.project.id;
		const store = ctx.deps.docTreePlanStore(ctx.userClient);

		/** The inverse plan narrowed to what can still be put back, on the tree as it is now. */
		const narrowed = async (): Promise<
			{ plan: DocTreePlan; snapshot: DocTreeSnapshot } | { failure: ProposalCardFailure }
		> => {
			let snapshot: DocTreeSnapshot;
			let removable: Set<string>;
			try {
				snapshot = await store.load(projectId);
				removable = await ctx.deps.docTreeRemovableFolderIds(
					ctx.userClient,
					projectId,
					(receipt.inverse.removals ?? []).map((removal) => removal.document_id)
				);
			} catch (error) {
				return { failure: loadFailure(error) };
			}
			// A document someone moved after the click stays where they put it.
			const movedSince = detectDocTreePlanConflicts(
				receipt.placed,
				snapshot.root,
				receipt.inverse,
				snapshot.liveDocumentIds,
				snapshot.titles
			);
			const current = planForCurrentTree(
				planWithoutConflicts(receipt.inverse, movedSince),
				snapshot.root,
				snapshot.liveDocumentIds
			).plan;
			const removals = (current.removals ?? []).filter((removal) =>
				removable.has(removal.document_id)
			);
			const { removals: _dropped, ...withoutRemovals } = current;
			return {
				plan: { ...withoutRemovals, ...(removals.length ? { removals } : {}) },
				snapshot
			};
		};

		const first = await narrowed();
		if ('failure' in first) return { kind: 'fail', failure: first.failure };
		const folderId = (ref: string) => documentTreeFolderId(ctx.cardId, ref);
		const preview = hasChanges(first.plan)
			? previewDocTreePlan(first.snapshot, first.plan, folderId)
			: null;
		if (!preview || preview.moved.length + preview.removed.length === 0)
			return { kind: 'settle', result: staleUndo('nothing_to_undo') };
		if (!preview.ok) return { kind: 'settle', result: staleUndo('undo_no_longer_fits') };

		return {
			kind: 'run',
			run: async (): Promise<UndoActionResult> => {
				try {
					// Narrow again at the moment of the save: the confirm dialog may have sat open.
					const again = await narrowed();
					if ('failure' in again) return { kind: 'released', failure: again.failure };
					if (!hasChanges(again.plan)) return staleUndo('nothing_to_undo');
					const outcome = await applyDocTreePlan(store, {
						projectId,
						plan: again.plan,
						folderId,
						basis: receipt.placed,
						onIntegrityViolation: (violations) =>
							ctx.deps.reportDocTreeIntegrity({
								admin: ctx.admin,
								phase: 'undo',
								cardId: ctx.cardId,
								projectId,
								userId: ctx.userId,
								violations
							})
					});
					switch (outcome.status) {
						case 'applied': {
							if (!outcome.changed) return staleUndo('nothing_to_undo');
							const removed = outcome.result.removed;
							const undoReceipt: DocumentTreeUndoReceiptV1 = {
								tree_version: outcome.version,
								restored: outcome.result.moved.length,
								removed_folder_ids: removed,
								kept_folder_ids: receipt.created_folder_ids.filter(
									(id) => !removed.includes(id)
								),
								skipped: Math.max(
									0,
									(receipt.inverse.placements?.length ?? 0) -
										(again.plan.placements?.length ?? 0)
								)
							};
							return {
								kind: 'resolved',
								outcome: 'undone',
								reasonCode: null,
								receipt: undoReceipt
							};
						}
						case 'invalid':
							return staleUndo('undo_no_longer_fits');
						case 'integrity_violation':
							return staleUndo('integrity_check_failed');
						case 'conflict':
						case 'busy':
							return {
								kind: 'released',
								failure: failure(409, 'UNDO_BLOCKED', BUSY_MESSAGE)
							};
					}
				} catch (error) {
					return thrownSave<UndoActionResult>(error, 'UNDO_BLOCKED');
				}
			}
		};
	},

	async preview(ctx) {
		const now = await standing(ctx, ctx.deps.docTreePlanStore(ctx.userClient));
		if ('failure' in now) return now.failure;
		return { ok: true, view: now.payload, digest: now.digest };
	}
};
