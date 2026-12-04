// apps/web/src/lib/server/proposal-cards/project-move.handler.ts
//
// The move card's click and Undo (2026-12-03). Chat proposed moving docs and tasks from
// one project into another (`project_move`); the user's click is the only consent. The
// move runs through the Organize mover the project reader's "Move" button uses
// (workspace.service.ts: moveItems, one undoable Organize batch) under the user's own
// session, so a forged card can only do what the user could already do with that button.
//
// Order (mirrors the Workspace filing card):
// 1. "Not now": settle as cancelled. Nothing else to answer.
// 2. Re-read both projects and the items (still live in the source); a gone project or
//    nothing left to move settles the card as stale.
// 3. If the fresh view's visibleDigest differs from what the user saw (`seen_digest`),
//    answer 409 PREVIEW_CHANGED with the fresh view. Nothing is claimed or changed.
// 4. Claim (the resolver), then move. Errors the mover raises before writing release the
//    claim (the card stays usable); anything unexpected settles as unknown.
import {
	projectMoveDigest,
	type ProjectMoveProposalPayloadV1,
	type ProjectMoveReceiptV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import { OrganizeError } from '$lib/server/organize/organize-service';
import { OrganizeSnapshotError } from '$lib/server/organize/organize-snapshot';
import { WorkspaceError } from '$lib/server/workspace/workspace.service';
import {
	failure,
	type DecideActionResult,
	type PreparedAction,
	type ProposalCardFailure,
	type ProposalCardHandler,
	type ProposalCardHandlerContext,
	type UndoActionResult
} from './types';

type Ctx = ProposalCardHandlerContext<ProjectMoveProposalPayloadV1>;

const settled = <A extends DecideActionResult | UndoActionResult>(
	outcome: Extract<A, { kind: 'resolved' }>['outcome'],
	reasonCode: string | null,
	receipt: Record<string, unknown> | null = null
) => ({ kind: 'resolved', outcome, reasonCode, receipt }) as Extract<A, { kind: 'resolved' }>;

/**
 * After a mover error: released when nothing was written (the mover's own errors are all
 * raised before its one-RPC apply, which re-reads its batch on a lost response), stale
 * when the items are gone, unknown for anything else.
 */
function afterError<A extends DecideActionResult | UndoActionResult>(
	error: unknown,
	nothingToDo: string,
	unknownCode: string
): A {
	if (
		error instanceof WorkspaceError ||
		error instanceof OrganizeError ||
		error instanceof OrganizeSnapshotError
	) {
		const status = error.status;
		if (status === 404)
			return {
				kind: 'resolved',
				outcome: 'stale',
				reasonCode: nothingToDo,
				receipt: null
			} as A;
		const failed: ProposalCardFailure =
			status === 401 || status === 403
				? failure(403, 'ACCESS_REQUIRED', error.message)
				: status >= 500
					? failure(500, 'INTERNAL', `${error.message} Nothing changed.`)
					: failure(409, 'MOVE_BLOCKED', `${error.message} Nothing changed.`);
		return { kind: 'released', failure: failed } as A;
	}
	return { kind: 'resolved', outcome: 'unknown', reasonCode: unknownCode, receipt: null } as A;
}

type ProjectRow = {
	id: string;
	name: string;
	archived_at: string | null;
	deleted_at: string | null;
	merged_into_project_id: string | null;
};

type View =
	| { view: ProjectMoveProposalPayloadV1; digest: string }
	| { stale: string }
	| { fail: ProposalCardFailure };

const isOpen = (row: ProjectRow | undefined): row is ProjectRow =>
	Boolean(row && !row.deleted_at && !row.archived_at && !row.merged_into_project_id);

/** Steps 2-3: both projects and the items as the user's own session sees them now. */
async function freshView(ctx: Ctx): Promise<View> {
	const { source, target } = ctx.payload;
	const { data, error } = await ctx.userClient
		.from('onto_projects')
		.select('id, name, archived_at, deleted_at, merged_into_project_id')
		.in('id', [source.id, target.id]);
	if (error)
		return { fail: failure(500, 'INTERNAL', 'Could not check the projects. Nothing changed.') };
	// RLS hides a project the user can no longer open: that reads as gone.
	const rows = new Map(((data ?? []) as ProjectRow[]).map((row) => [row.id.toLowerCase(), row]));
	const sourceRow = rows.get(source.id);
	const targetRow = rows.get(target.id);
	if (!isOpen(targetRow)) return { stale: 'target_unavailable' };
	if (!isOpen(sourceRow)) return { stale: 'source_unavailable' };
	let loaded: Awaited<ReturnType<typeof ctx.deps.loadWorkspaceItems>>;
	try {
		loaded = await ctx.deps.loadWorkspaceItems(ctx.userClient, {
			workspaceProjectId: source.id,
			items: ctx.payload.items.map((item) => ({ entity: item.entity, id: item.id }))
		});
	} catch {
		return { fail: failure(500, 'INTERNAL', 'Could not check those items. Nothing changed.') };
	}
	if (!loaded.items.length) return { stale: 'items_moved' };
	const view: ProjectMoveProposalPayloadV1 = {
		...ctx.payload,
		source: { id: source.id, name: sourceRow.name },
		target: { id: target.id, name: targetRow.name },
		items: loaded.items,
		nested_documents: loaded.nested_documents,
		checked_at: ctx.deps.now().toISOString()
	};
	return { view, digest: projectMoveDigest(view) };
}

function receiptOf(ctx: Ctx, fields: Partial<ProjectMoveReceiptV1>): ProjectMoveReceiptV1 {
	return {
		source_project_id: ctx.payload.source.id,
		target_project_id: ctx.payload.target.id,
		batch_id: fields.batch_id ?? null,
		moved: fields.moved ?? 0,
		...(fields.items !== undefined ? { items: fields.items } : {}),
		...(fields.nested_documents !== undefined
			? { nested_documents: fields.nested_documents }
			: {})
	};
}

export const projectMoveHandler: ProposalCardHandler<ProjectMoveProposalPayloadV1> = {
	async prepareDecide(ctx, { choice, seenDigest }): Promise<PreparedAction<DecideActionResult>> {
		if (choice === 'cancel')
			return { kind: 'settle', result: settled<DecideActionResult>('cancelled', null) };
		const fresh = await freshView(ctx);
		if ('fail' in fresh) return { kind: 'fail', failure: fresh.fail };
		if ('stale' in fresh)
			return { kind: 'settle', result: settled<DecideActionResult>('stale', fresh.stale) };
		if (!seenDigest)
			return {
				kind: 'fail',
				failure: failure(400, 'SEEN_DIGEST_REQUIRED', 'seen_digest is required.')
			};
		if (fresh.digest !== seenDigest)
			return {
				kind: 'fail',
				failure: failure(
					409,
					'PREVIEW_CHANGED',
					'Something changed since this card. Here is what would move now. Nothing changed.',
					{ view: fresh.view, digest: fresh.digest }
				)
			};
		const view = fresh.view;
		return {
			kind: 'run',
			run: async (): Promise<DecideActionResult> => {
				let moved: Awaited<ReturnType<typeof ctx.deps.moveWorkspaceItems>>;
				try {
					moved = await ctx.deps.moveWorkspaceItems({
						session: ctx.userClient,
						admin: ctx.admin,
						userId: ctx.userId,
						sourceId: view.source.id,
						destinationId: view.target.id,
						items: view.items.map((item) => ({ entity: item.entity, id: item.id }))
					});
				} catch (error) {
					return afterError<DecideActionResult>(
						error,
						'items_moved',
						'project_move_outcome_unknown'
					);
				}
				return settled<DecideActionResult>(
					'applied',
					null,
					receiptOf(ctx, {
						batch_id: moved.batch_id,
						moved: moved.moved,
						items: view.items.length,
						nested_documents: view.nested_documents
					})
				);
			}
		};
	},

	async prepareUndo(ctx, { resolution }) {
		const receipt = resolution.receipt as ProjectMoveReceiptV1 | null;
		if (!receipt?.batch_id)
			return {
				kind: 'fail',
				failure: failure(409, 'NOT_UNDOABLE', 'This card can’t be undone. Nothing changed.')
			};
		const batchId = receipt.batch_id;
		return {
			kind: 'run',
			run: async (): Promise<UndoActionResult> => {
				try {
					const undone = await ctx.deps.undoWorkspaceMove({
						session: ctx.userClient,
						admin: ctx.admin,
						userId: ctx.userId,
						batchId
					});
					return undone
						? settled<UndoActionResult>('undone', null, { batch_id: batchId })
						: settled<UndoActionResult>('stale', 'nothing_to_undo');
				} catch (error) {
					return afterError<UndoActionResult>(
						error,
						'nothing_to_undo',
						'project_move_undo_outcome_unknown'
					);
				}
			}
		};
	}
};
