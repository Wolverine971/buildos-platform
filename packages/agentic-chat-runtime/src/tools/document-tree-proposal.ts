// packages/agentic-chat-runtime/src/tools/document-tree-proposal.ts
//
// propose_document_tree: chat proposes rearranging one project's documents (new folders and
// moves) and the person approves on a card. Nothing here writes: it checks the plan against
// the tree as it is now and returns either a card or a plain-words list of what is wrong with
// the plan, so the model can fix it in the same turn.
//
// The plan carries intent, never a whole tree (see shared-agent-ops ontology/doc-tree-plan.ts).
// The click runs it in the web app under the person's own session.
import {
	buildDocumentTreeCardView,
	buildProposalCardEnvelopeV1,
	buildProposalCardNonCardResultV1,
	documentTreeFolderId,
	documentTreeSummary,
	readDocTreePlan,
	DOCUMENT_TREE_CARD_LIMITS,
	DOCUMENT_TREE_TOOL_NAME,
	type DocumentTreeProposalPayloadV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import { captureDocTreePlanBasis } from '@buildos/shared-agent-ops/ontology/doc-tree-plan';
import {
	docTreeErrorCode,
	previewDocTreePlan
} from '@buildos/shared-agent-ops/ontology/doc-tree-plan.apply';
import { createSupabaseDocTreePlanStore } from '@buildos/shared-agent-ops/ontology/doc-tree-plan.store';
import { AgenticChatToolAccessDeniedError } from './access-port';
import type { AgenticChatSharedReadContextV1 } from './ontology-reads';
import {
	cleanProposalNote,
	requireProposalContext,
	type ProposalToolResultV1
} from './proposal-reads';

export interface SharedProposeDocumentTreeArgs {
	project_id: string;
	folders?: unknown;
	placements?: unknown;
	note?: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KIND = 'document_tree' as const;
/** How many problems are spelled out to the model at once. */
const MAX_LISTED_PROBLEMS = 12;

const blocked = (reasonCode: string, message: string) =>
	buildProposalCardNonCardResultV1({ kind: KIND, status: 'blocked', reasonCode, message });

export async function proposeDocumentTree(
	context: AgenticChatSharedReadContextV1,
	args: SharedProposeDocumentTreeArgs
): Promise<ProposalToolResultV1<DocumentTreeProposalPayloadV1>> {
	const proposal = requireProposalContext(context, DOCUMENT_TREE_TOOL_NAME);
	if (typeof args?.project_id !== 'string' || !UUID_PATTERN.test(args.project_id)) {
		throw new Error('project_id must be a project UUID.');
	}
	const projectId = args.project_id.toLowerCase();
	const plan = readDocTreePlan(args);
	const folderCount = plan.folders?.length ?? 0;
	const placementCount = plan.placements?.length ?? 0;

	if (folderCount === 0 && placementCount === 0) {
		return blocked(
			'plan_empty',
			'The plan is empty. List the new folders and where each document goes.'
		);
	}
	if (
		folderCount > DOCUMENT_TREE_CARD_LIMITS.folders ||
		placementCount > DOCUMENT_TREE_CARD_LIMITS.placements
	) {
		return blocked(
			'too_large',
			`One proposal can create up to ${DOCUMENT_TREE_CARD_LIMITS.folders} folders and move up to ${DOCUMENT_TREE_CARD_LIMITS.placements} documents. Propose this in parts, one area of the tree at a time.`
		);
	}

	try {
		await context.access.assertProjectAccess(projectId, 'write');
	} catch (error) {
		if (!(error instanceof AgenticChatToolAccessDeniedError)) throw error;
		// Read-only members can still ask; say why there is no card instead of failing.
		await context.access.assertProjectAccess(projectId, 'read');
		return blocked(
			'edit_access_required',
			'Rearranging documents needs edit access to this project, which this person does not have. Nothing changed.'
		);
	}

	const store = createSupabaseDocTreePlanStore(context.client as never);
	let snapshot;
	try {
		snapshot = await store.load(projectId);
	} catch (error) {
		if (docTreeErrorCode(error) === 'doc_tree_project_unavailable')
			throw new AgenticChatToolAccessDeniedError();
		throw error;
	}
	const { data: projectRow, error: projectError } = await (context.client as any)
		.from('onto_projects')
		.select('id, name')
		.eq('id', projectId)
		.maybeSingle();
	if (projectError) throw new Error(`Could not load the project: ${projectError.message}`);
	if (!projectRow) throw new AgenticChatToolAccessDeniedError();

	const folderId = (ref: string) => documentTreeFolderId(proposal.toolExecutionId, ref);
	const result = previewDocTreePlan(snapshot, plan, folderId);

	if (!result.ok) {
		const listed = result.errors
			.slice(0, MAX_LISTED_PROBLEMS)
			.map((issue, index) => `${index + 1}. ${issue.message}`);
		const more =
			result.errors.length > listed.length
				? ` (and ${result.errors.length - listed.length} more)`
				: '';
		return blocked(
			'plan_invalid',
			`Nothing changed. The plan cannot be applied as written${more}:\n${listed.join('\n')}\nFix these and call ${DOCUMENT_TREE_TOOL_NAME} again with the corrected plan.`
		);
	}
	if (result.created.length === 0 && result.moved.length === 0) {
		return buildProposalCardNonCardResultV1({
			kind: KIND,
			status: 'no_change',
			reasonCode: 'already_in_place',
			message: 'Every document in this plan is already where the plan puts it. Nothing to do.'
		});
	}
	// An empty new folder is always a slip in the plan, never something to ask a person about.
	const empty = result.warnings.filter((warning) => warning.code === 'folder_empty');
	if (empty.length > 0) {
		return blocked(
			'empty_folder',
			`Nothing changed. ${empty.map((warning) => warning.message).join(' ')} Put documents in every new folder, or leave the folder out, and call ${DOCUMENT_TREE_TOOL_NAME} again.`
		);
	}

	const payload: DocumentTreeProposalPayloadV1 = {
		version: 1,
		project: { id: projectId, name: String(projectRow.name ?? 'This project') },
		plan,
		basis: captureDocTreePlanBasis(snapshot.root, snapshot.version, plan),
		view: buildDocumentTreeCardView({
			currentRoot: snapshot.root,
			result,
			conflicts: [],
			titles: snapshot.titles,
			liveDocumentIds: snapshot.liveDocumentIds
		}),
		note: cleanProposalNote(args?.note)
	};
	const flags =
		payload.view.flags.length > 0
			? ` Flags shown on the card: ${payload.view.flags.map((flag) => flag.message).join(' ')}`
			: '';
	return buildProposalCardEnvelopeV1({
		kind: KIND,
		cardId: proposal.toolExecutionId,
		sessionId: proposal.sessionId,
		proposedAt: proposal.now?.() ?? new Date(),
		payload,
		message: `Needs your choice: rearrange ${documentTreeSummary(payload.view.counts)} in ${payload.project.name}. Nothing has moved yet; the user's click on the card does it, and they can undo it. ${payload.view.counts.stays} other documents stay where they are.${flags} Say what the card will do in one or two sentences and stop; do not move documents another way.`
	});
}
