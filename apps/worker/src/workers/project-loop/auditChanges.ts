// apps/worker/src/workers/project-loop/auditChanges.ts
//
// What a Complete Project Audit recommendation changes. The audit model names one change from
// a fixed list and the record it applies to; this file builds the operation with the nightly
// review's own builders. An audit change is then stored, checked, rated, applied and undone
// exactly like a review change. Nothing here reads the recommendation's wording.
import type {
	LoopOperation,
	ProjectAuditRecommendation,
	ProjectSuggestionPreview
} from '@buildos/shared-types';
import {
	type LoopContext,
	buildArchiveOperation,
	buildDocumentMoveArgs,
	docMoveUndoOperations,
	protectedDocumentIds
} from './generators';

/** A change ready to store on a suggestion row, in the shape the nightly review's rows use. */
export type AuditChange = {
	operations: LoopOperation[];
	undoOperations: LoopOperation[];
	reversible: true;
	preview: ProjectSuggestionPreview;
	/** The nightly review's tiers: 1 for an archive, 2 for a move. */
	riskTier: 1 | 2;
	/** Code can see the change is not a plain tidy-up, whatever the model answered. */
	ownerMustDecide: boolean;
};

export type AuditChangeResult =
	/** The recommendation carries no change: advice that stays in the audit report. */
	| { kind: 'none' }
	| { kind: 'built'; change: AuditChange }
	/** It names a change that cannot be made as named; `reason` is a fixed word for the log. */
	| { kind: 'rejected'; reason: string };

function contextDocuments(ctx: LoopContext): LoopContext['documents'] {
	return [...ctx.documents, ...(ctx.moreDocuments ?? [])];
}

/**
 * Build a recommendation's change from its `change` field and target record. The record must
 * be one the audit was shown, of the type the change applies to, and not protected (the live
 * START HERE and thinking logs are never archived or moved).
 */
export function buildAuditChange(
	recommendation: Pick<
		ProjectAuditRecommendation,
		'change' | 'move_to_document_id' | 'owner_must_decide' | 'target_entity_id'
	>,
	ctx: LoopContext
): AuditChangeResult {
	const change = recommendation.change;
	if (!change) return { kind: 'none' };
	const targetId = recommendation.target_entity_id;
	if (!targetId) return { kind: 'rejected', reason: 'no_target' };
	const protectedIds = protectedDocumentIds(ctx);
	// A flag that is missing counts as the owner's call; only an explicit false clears it.
	const flagged = recommendation.owner_must_decide !== false;

	if (change === 'archive_task') {
		const archive = buildArchiveOperation(
			{ tool: 'archive_onto_task', args: { task_id: targetId } },
			ctx,
			protectedIds
		);
		if ('rejected' in archive) return { kind: 'rejected', reason: archive.rejected };
		return {
			kind: 'built',
			change: {
				operations: [archive.operation],
				// Archived records are restored from the archive; there is no replayable unarchive.
				undoOperations: [],
				reversible: true,
				preview: {
					kind: 'outdated_flag',
					summary: archive.operation.label ?? 'Archive this task',
					impact: archive.impact
				},
				riskTier: 1,
				ownerMustDecide: flagged
			}
		};
	}

	const documents = contextDocuments(ctx);
	const target = documents.find((doc) => doc.id === targetId);
	if (!target) return { kind: 'rejected', reason: 'unknown_record' };

	if (change === 'archive_document') {
		// The audit judged this one document and never saw what sits under it. So an audit
		// archive never takes other documents with it: anything under the target moves up a
		// level and stays, and when there is something under it the owner decides.
		const hasChildren = documents.some((doc) => doc.parent_id === targetId);
		const archive = buildArchiveOperation(
			{
				tool: 'archive_onto_document',
				args: { document_id: targetId, children: 'promote_children' }
			},
			ctx,
			protectedIds
		);
		if ('rejected' in archive) return { kind: 'rejected', reason: archive.rejected };
		return {
			kind: 'built',
			change: {
				operations: [archive.operation],
				undoOperations: [],
				reversible: true,
				preview: {
					kind: 'outdated_flag',
					summary: archive.operation.label ?? `Archive "${target.title}"`,
					...(archive.after.length ? { after: archive.after } : {}),
					impact: archive.impact
				},
				riskTier: 1,
				ownerMustDecide: flagged || hasChildren
			}
		};
	}

	// move_document
	const destinationId = recommendation.move_to_document_id;
	const destination = destinationId
		? documents.find((doc) => doc.id === destinationId)
		: undefined;
	if (!destinationId || !destination) return { kind: 'rejected', reason: 'unknown_destination' };
	if (protectedIds.has(targetId)) return { kind: 'rejected', reason: 'protected' };
	// Into itself, or into something that already sits under it.
	const parentOf = new Map(documents.map((doc) => [doc.id, doc.parent_id]));
	const destinationChain = new Set<string>();
	let current: string | null = destinationId;
	while (current && !destinationChain.has(current)) {
		destinationChain.add(current);
		current = parentOf.get(current) ?? null;
	}
	if (destinationChain.has(targetId)) return { kind: 'rejected', reason: 'moves_into_itself' };
	if (target.parent_id === destinationId) return { kind: 'rejected', reason: 'already_there' };
	const args = buildDocumentMoveArgs(
		{ document_id: targetId, new_parent_id: destinationId },
		{
			projectId: ctx.projectId,
			allowedTools: new Set(['move_document_in_tree']),
			knownDocIds: new Set(documents.map((doc) => doc.id))
		}
	);
	if (!args) return { kind: 'rejected', reason: 'unknown_record' };
	const label = `Move "${target.title}" under "${destination.title}"`;
	const operations: LoopOperation[] = [{ tool: 'move_document_in_tree', args, label }];
	const parent = target.parent_id
		? documents.find((doc) => doc.id === target.parent_id)
		: undefined;
	return {
		kind: 'built',
		change: {
			operations,
			undoOperations: docMoveUndoOperations(operations, ctx),
			reversible: true,
			preview: {
				kind: 'doc_tree',
				summary: label,
				before: [
					parent
						? `"${target.title}" is under "${parent.title}"`
						: `"${target.title}" is at the top level`
				],
				after: [`"${target.title}" is under "${destination.title}"`],
				impact: 'Only its place in the document tree changes. It can be moved back.'
			},
			riskTier: 2,
			ownerMustDecide: flagged
		}
	};
}

/**
 * What a set of operations does to which record, one key per operation: the tool and the
 * document or task it moves or archives. Two rows that share a key ask for the same change,
 * whatever their kind or wording. A move to a different place is still the same key: one open
 * proposal to move a document is enough.
 */
export function auditChangeKeys(operations: readonly LoopOperation[] | null | undefined): string[] {
	const keys: string[] = [];
	for (const operation of Array.isArray(operations) ? operations : []) {
		const args = operation?.args as Record<string, unknown> | undefined;
		const recordId =
			typeof args?.document_id === 'string'
				? args.document_id
				: typeof args?.task_id === 'string'
					? args.task_id
					: null;
		if (!operation?.tool || !recordId) continue;
		const key = `${operation.tool}>${recordId}`;
		if (!keys.includes(key)) keys.push(key);
	}
	return keys;
}

/** Whether two operation sets ask for exactly the same change (tool, record and arguments). */
export function sameAuditChange(
	a: readonly LoopOperation[] | null | undefined,
	b: readonly LoopOperation[] | null | undefined
): boolean {
	const shape = (operations: readonly LoopOperation[] | null | undefined) =>
		JSON.stringify(
			(Array.isArray(operations) ? operations : []).map((operation) => {
				const args = (operation?.args ?? {}) as Record<string, unknown>;
				return [
					operation?.tool,
					Object.keys(args)
						.sort()
						.map((key) => [key, args[key] ?? null])
				];
			})
		);
	return Array.isArray(a) && a.length > 0 && shape(a) === shape(b);
}
