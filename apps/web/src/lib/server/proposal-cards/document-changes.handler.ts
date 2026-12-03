// apps/web/src/lib/server/proposal-cards/document-changes.handler.ts
//
// The document changes card's click and Undo. The drafts were written when the card was
// proposed and are stored beside it (its details); the click only saves them. Everything
// runs as the signed-in person (document-changes.store.ts).
//
// How a click stays safe with other people and agents working in the same project:
//
// 1. Each document is saved on its own. One that cannot be saved never stops the others, and
//    the card says exactly which were saved.
// 2. A rewrite is saved only if the document still has the text and title its draft was made
//    from. Compared by content, so a background job touching the row does not count as a
//    change, and a person's edit always does. A changed document is left alone and reported.
// 3. The save itself is guarded on the document's version, so an edit landing between the
//    check and the save still wins.
// 4. The person can untick documents: the click names only what to leave out, never what to
//    write. Every word saved comes from the stored drafts, and only after each one matches
//    the fingerprint on the card the person approved.
// 5. Undo puts back the earlier text of every document whose body is still exactly what this
//    card saved. One edited since stays as it is.
import {
	documentChangeBodyHash,
	documentChangesDigest,
	parseDocumentChangeDetails,
	DOCUMENT_CHANGES_DETAILS_FIELD,
	type DocumentChangeDetailsV1,
	type DocumentChangeRowV1,
	type DocumentChangeRowStatus,
	type DocumentChangeUndoStatus,
	type DocumentChangesProposalPayloadV1,
	type DocumentChangesReceiptV1,
	type DocumentChangesUndoReceiptV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import type {
	DocumentChangesStore,
	DocumentWriteOutcome,
	StoredDocument
} from './document-changes.store';
import {
	failure,
	type DecideActionResult,
	type PreparedAction,
	type ProposalCardHandler,
	type ProposalCardHandlerContext,
	type UndoActionResult
} from './types';

type Ctx = ProposalCardHandlerContext<DocumentChangesProposalPayloadV1>;
type ReceiptRow = DocumentChangesReceiptV1['rows'][number];

const ACCESS_MESSAGE =
	'Changing these documents needs edit access to this project. Nothing changed.';
const LOAD_MESSAGE = 'Could not check these documents. Nothing changed.';
const DETAILS_MESSAGE =
	'The drafts for this card could not be read. Nothing changed. Ask for the changes again.';

/** The drafted text stored beside the card, checked against the card's fingerprints. */
function detailsOf(ctx: Ctx): DocumentChangeDetailsV1 | null {
	const stored = ctx.storedResult;
	if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return null;
	return parseDocumentChangeDetails(
		(stored as Record<string, unknown>)[DOCUMENT_CHANGES_DETAILS_FIELD],
		ctx.payload
	);
}
/** Rewrites touch one document each, so a few can run at once. Tree writes go one at a time. */
const REWRITE_CONCURRENCY = 3;

const storeFor = (ctx: Ctx): DocumentChangesStore =>
	ctx.deps.documentChangesStore({
		client: ctx.userClient,
		userId: ctx.userId,
		sessionId: ctx.sessionId
	});

async function inBatches<T>(
	items: readonly T[],
	size: number,
	run: (item: T) => Promise<void>
): Promise<void> {
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const item = items[next]!;
			next += 1;
			await run(item);
		}
	};
	await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}

/** Whether a row can still be saved as drafted, against the document as it is now. */
function standing(
	row: DocumentChangeRowV1,
	current: Map<string, StoredDocument>
): { ready: true; document: StoredDocument | null } | { ready: false } {
	if (row.action === 'create') return { ready: true, document: null };
	const document = row.document_id ? current.get(row.document_id) : undefined;
	if (!document || document.archived) return { ready: false };
	// Only over exactly the text the card was made from: a rewrite replaces the whole body,
	// and an archive puts away what the person was shown, not what someone wrote since.
	if (documentChangeBodyHash(document.body) !== row.before_hash) return { ready: false };
	if (row.action === 'rewrite' && document.title !== row.title) return { ready: false };
	return { ready: true, document };
}

const blankRow = (row: DocumentChangeRowV1, status: DocumentChangeRowStatus): ReceiptRow => ({
	key: row.key,
	action: row.action,
	document_id: row.document_id,
	status,
	updated_at: null,
	body_hash: null,
	restore_state: null,
	restore_parent_id: null,
	restore_position: null
});

export const documentChangesHandler: ProposalCardHandler<DocumentChangesProposalPayloadV1> = {
	async prepareDecide(
		ctx,
		{ choice, seenDigest, skipKeys }
	): Promise<PreparedAction<DecideActionResult>> {
		if (choice === 'cancel')
			return {
				kind: 'settle',
				result: { kind: 'resolved', outcome: 'cancelled', reasonCode: null, receipt: null }
			};
		if (!seenDigest)
			return {
				kind: 'fail',
				failure: failure(400, 'SEEN_DIGEST_REQUIRED', 'seen_digest is required to save.')
			};
		// The drafts never change after the card is shown, so a different digest is a different card.
		if (seenDigest !== documentChangesDigest(ctx.payload))
			return {
				kind: 'fail',
				failure: failure(
					409,
					'PREVIEW_CHANGED',
					'This card is out of date. Reload the chat and look again. Nothing changed.'
				)
			};

		const details = detailsOf(ctx);
		if (!details)
			return { kind: 'fail', failure: failure(409, 'CARD_INCOMPLETE', DETAILS_MESSAGE) };

		const { rows, project } = ctx.payload;
		const known = new Set(rows.map((row) => row.key));
		const skip = new Set(skipKeys ?? []);
		for (const key of skip)
			if (!known.has(key))
				return {
					kind: 'fail',
					failure: failure(400, 'INVALID_CHOICE', 'That is not a document on this card.')
				};
		const selected = rows.filter((row) => !skip.has(row.key));
		if (selected.length === 0)
			return {
				kind: 'fail',
				failure: failure(
					400,
					'INVALID_CHOICE',
					'Tick at least one document to save, or choose Not now.'
				)
			};

		const store = storeFor(ctx);
		const idsOf = (list: readonly DocumentChangeRowV1[]) =>
			list
				.flatMap((row) => [row.document_id, row.parent_id])
				.filter((id): id is string => !!id);
		let current: Map<string, StoredDocument>;
		try {
			current = await store.load(project.id, idsOf(selected));
		} catch {
			return { kind: 'fail', failure: failure(500, 'INTERNAL', LOAD_MESSAGE) };
		}
		if (!selected.some((row) => standing(row, current).ready))
			return {
				kind: 'settle',
				result: {
					kind: 'resolved',
					outcome: 'stale',
					reasonCode: 'all_changed',
					receipt: null
				}
			};

		return {
			kind: 'run',
			run: async (): Promise<DecideActionResult> => {
				const results = new Map<string, ReceiptRow>();
				for (const row of rows)
					results.set(row.key, blankRow(row, skip.has(row.key) ? 'skipped' : 'failed'));
				let forbidden = 0;
				let attempted = 0;
				// What a saved document holds right after its own save: the version and text
				// Undo will look for. Read at once, so someone else's edit a moment later is
				// never mistaken for this card's text.
				const record = async (
					row: DocumentChangeRowV1,
					outcome: DocumentWriteOutcome,
					restoreState: string | null
				) => {
					attempted += 1;
					if (outcome.status === 'forbidden') forbidden += 1;
					const entry: ReceiptRow = blankRow(
						row,
						outcome.status === 'ok'
							? 'saved'
							: outcome.status === 'changed'
								? 'changed'
								: 'failed'
					);
					if (outcome.status === 'ok') {
						entry.document_id = outcome.documentId;
						entry.restore_state = restoreState;
						entry.restore_parent_id = outcome.placement?.parentId ?? null;
						entry.restore_position = outcome.placement?.position ?? null;
						try {
							const stored = (await store.load(project.id, [outcome.documentId])).get(
								outcome.documentId
							);
							if (stored) {
								entry.updated_at = stored.updated_at;
								entry.body_hash = documentChangeBodyHash(stored.body);
							}
						} catch {
							// The save stands. Without the fingerprint Undo leaves this row alone.
						}
					}
					results.set(row.key, entry);
				};

				// Read again at the moment of the save: the card may have sat open for hours.
				try {
					current = await store.load(project.id, idsOf(selected));
				} catch {
					return { kind: 'released', failure: failure(500, 'INTERNAL', LOAD_MESSAGE) };
				}
				const ready: Array<{ row: DocumentChangeRowV1; document: StoredDocument | null }> =
					[];
				for (const row of selected) {
					const now = standing(row, current);
					if (now.ready) ready.push({ row, document: now.document });
					else results.set(row.key, blankRow(row, 'changed'));
				}

				const rewrites = ready.filter((entry) => entry.row.action === 'rewrite');
				await inBatches(rewrites, REWRITE_CONCURRENCY, async ({ row, document }) => {
					const titleOnly = row.after_hash === row.before_hash;
					await record(
						row,
						await store.rewrite({
							projectId: project.id,
							documentId: document!.id,
							content: titleOnly ? null : details[row.key]!.after,
							title: row.new_title,
							expectedUpdatedAt: document!.updated_at
						}),
						null
					);
				});
				// Creating and archiving both rewrite the project's document tree: one at a time.
				for (const { row, document } of ready) {
					if (row.action === 'create') {
						const parent = row.parent_id ? current.get(row.parent_id) : null;
						await record(
							row,
							await store.create({
								projectId: project.id,
								title: row.title,
								content: details[row.key]!.after ?? '',
								// A folder archived or removed since: file it at the top level.
								parentId: parent && !parent.archived ? parent.id : null
							}),
							null
						);
					} else if (row.action === 'archive') {
						await record(
							row,
							await store.archive({
								projectId: project.id,
								documentId: document!.id,
								expectedUpdatedAt: document!.updated_at
							}),
							document!.state_key ?? 'draft'
						);
					}
				}

				const saved = [...results.values()].filter((row) => row.status === 'saved');
				// Nothing was written and every attempt was refused for access: leave the card open.
				if (saved.length === 0 && attempted > 0 && forbidden === attempted)
					return {
						kind: 'released',
						failure: failure(403, 'ACCESS_REQUIRED', ACCESS_MESSAGE)
					};

				const receipt: DocumentChangesReceiptV1 = {
					rows: rows.map((row) => results.get(row.key)!),
					saved: saved.length
				};
				if (saved.length > 0)
					return { kind: 'resolved', outcome: 'applied', reasonCode: null, receipt };
				const anyFailed = receipt.rows.some((row) => row.status === 'failed');
				return {
					kind: 'resolved',
					outcome: 'stale',
					reasonCode: anyFailed ? 'nothing_saved' : 'all_changed',
					receipt
				};
			}
		};
	},

	async prepareUndo(ctx, { resolution }): Promise<PreparedAction<UndoActionResult>> {
		const receipt = resolution.receipt as DocumentChangesReceiptV1 | null;
		const saved = (receipt?.rows ?? []).filter(
			(row) => row.status === 'saved' && row.document_id
		);
		if (saved.length === 0)
			return {
				kind: 'fail',
				failure: failure(
					409,
					'NOT_UNDOABLE',
					'Nothing was saved, so there is nothing to undo.'
				)
			};
		const details = detailsOf(ctx);
		if (!details)
			return { kind: 'fail', failure: failure(409, 'CARD_INCOMPLETE', DETAILS_MESSAGE) };
		const { rows, project } = ctx.payload;
		const drafts = new Map(rows.map((row) => [row.key, row]));
		const store = storeFor(ctx);

		return {
			kind: 'run',
			run: async (): Promise<UndoActionResult> => {
				let current: Map<string, StoredDocument>;
				try {
					current = await store.load(
						project.id,
						saved.map((row) => row.document_id!)
					);
				} catch {
					return { kind: 'released', failure: failure(500, 'INTERNAL', LOAD_MESSAGE) };
				}
				const undone: DocumentChangesUndoReceiptV1['rows'] = [];
				const settle = (key: string, outcome: DocumentWriteOutcome) => {
					const status: DocumentChangeUndoStatus =
						outcome.status === 'ok'
							? 'restored'
							: outcome.status === 'changed'
								? 'kept'
								: 'failed';
					undone.push({ key, status });
				};
				// One at a time: archive and restore rewrite the project's document tree.
				for (const row of saved) {
					const draft = drafts.get(row.key);
					const document = current.get(row.document_id!);
					if (!draft || !document) {
						undone.push({ key: row.key, status: 'kept' });
						continue;
					}
					if (row.action === 'archive') {
						if (!document.archived) {
							undone.push({ key: row.key, status: 'kept' });
							continue;
						}
						settle(
							row.key,
							await store.restore({
								projectId: project.id,
								documentId: document.id,
								restoreState: row.restore_state ?? 'draft',
								expectedUpdatedAt: document.updated_at,
								placement:
									typeof row.restore_position === 'number'
										? {
												parentId: row.restore_parent_id ?? null,
												position: row.restore_position
											}
										: null
							})
						);
						continue;
					}
					// Rewritten or created: only while it still holds exactly what this card saved.
					const untouched =
						!document.archived &&
						row.body_hash !== null &&
						documentChangeBodyHash(document.body) === row.body_hash;
					if (!untouched) {
						undone.push({ key: row.key, status: 'kept' });
						continue;
					}
					if (row.action === 'create') {
						settle(
							row.key,
							await store.archive({
								projectId: project.id,
								documentId: document.id,
								expectedUpdatedAt: document.updated_at
							})
						);
						continue;
					}
					const titleOnly = draft.after_hash === draft.before_hash;
					const oldTitle =
						draft.new_title && document.title === draft.new_title ? draft.title : null;
					// A title-only change whose title someone has since changed again: leave it.
					if (titleOnly && oldTitle === null) {
						undone.push({ key: row.key, status: 'kept' });
						continue;
					}
					settle(
						row.key,
						await store.rewrite({
							projectId: project.id,
							documentId: document.id,
							content: titleOnly ? null : (details[row.key]?.before ?? null),
							// Put the old title back only if the card changed it and it is still ours.
							title: oldTitle,
							expectedUpdatedAt: document.updated_at
						})
					);
				}

				const restored = undone.filter((row) => row.status === 'restored').length;
				const undoReceipt: DocumentChangesUndoReceiptV1 = {
					rows: undone,
					restored,
					kept: undone.length - restored
				};
				return restored > 0
					? {
							kind: 'resolved',
							outcome: 'undone',
							reasonCode: null,
							receipt: undoReceipt
						}
					: {
							kind: 'resolved',
							outcome: 'stale',
							reasonCode: 'nothing_to_undo',
							receipt: undoReceipt
						};
			}
		};
	}
};
