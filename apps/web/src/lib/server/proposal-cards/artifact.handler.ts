// apps/web/src/lib/server/proposal-cards/artifact.handler.ts
//
// The artifact card's Save, Discard and Undo (2026-12-16). Chat drafted an interactive page
// (`draft_artifact`); it lives on the card until the person clicks. The click is the only
// thing that puts it in the project, and it runs under the person's own session through
// public.onto_artifact_save_version, which checks they may write to the project.
//
// Order:
// 1. "Discard": settle as cancelled.
// 2. Read the page text stored beside the card and check it is the text the card was made
//    from (both fingerprints) and still passes the page checks. If not, refuse: the card
//    stays usable and nothing is saved.
// 3. Read the project as the person. Gone or archived settles the card as stale; no access
//    (or read-only access) is refused before anything is claimed.
// 4. Work out where it goes. A change to a saved artifact adds a version. A draft built on an
//    earlier draft that was saved in the meantime ALSO adds a version to that artifact, so
//    "draft, save, ask for a change, save" never makes a second copy.
// 5. Claim (the resolver), then save. The save is safe to repeat: one version per card.
//
// Undo takes that one save back while it is still the newest version.
import {
	ARTIFACT_CARD_DETAILS_FIELD,
	ARTIFACT_TOOL_NAME,
	parseArtifactCardDetails,
	parseProposalCardEnvelope,
	type ArtifactCardDetailsV1,
	type ArtifactProposalPayloadV1,
	type ArtifactReceiptV1,
	type ArtifactUndoReceiptV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import { ARTIFACT_SHELL_VERSION, lintArtifactBody } from '@buildos/shared-agent-ops/artifacts';
import type { Json } from '@buildos/shared-types';
import {
	failure,
	type DecideActionResult,
	type PreparedAction,
	type ProposalCardHandler,
	type ProposalCardHandlerContext,
	type UndoActionResult
} from './types';

type Ctx = ProposalCardHandlerContext<ArtifactProposalPayloadV1>;

const DETAILS_MESSAGE =
	'The page for this card could not be read. Nothing was saved. Ask for the page again.';
const ACCESS_MESSAGE = 'Saving a page needs edit access to this project. Nothing was saved.';
/** How far back a chain of drafts is followed to find the one that was saved. */
const MAX_DRAFT_CHAIN = 12;

const settled = <A extends DecideActionResult | UndoActionResult>(
	outcome: Extract<A, { kind: 'resolved' }>['outcome'],
	reasonCode: string | null,
	receipt: Record<string, unknown> | null = null
) => ({ kind: 'resolved', outcome, reasonCode, receipt }) as Extract<A, { kind: 'resolved' }>;

/** The page text stored beside the card, checked against the card's fingerprints. */
export function artifactDetailsOf(
	storedResult: unknown,
	payload: ArtifactProposalPayloadV1
): ArtifactCardDetailsV1 | null {
	if (!storedResult || typeof storedResult !== 'object' || Array.isArray(storedResult))
		return null;
	return parseArtifactCardDetails(
		(storedResult as Record<string, unknown>)[ARTIFACT_CARD_DETAILS_FIELD],
		payload
	);
}

type Target = { artifactId: string | null; baseVersion: number | null };

/**
 * Step 4. Versions are read as the person, so an artifact they can no longer see (deleted,
 * or the project closed to them) reads as "not saved" and the page is saved as a new one.
 */
async function targetOf(ctx: Ctx): Promise<Target | { failed: true }> {
	const { payload } = ctx;
	if (payload.mode === 'revision') {
		return { artifactId: payload.artifact_id, baseVersion: payload.base_version };
	}
	let baseCardId = payload.base_card_id;
	for (let hop = 0; baseCardId && hop < MAX_DRAFT_CHAIN; hop++) {
		const saved = await ctx.userClient
			.from('onto_artifact_versions')
			.select('artifact_id, number')
			.eq('source_card_id', baseCardId)
			.maybeSingle();
		if (saved.error) return { failed: true };
		if (saved.data)
			return { artifactId: saved.data.artifact_id, baseVersion: saved.data.number };
		// Not saved: look at the draft it was built on. Same chat only.
		const row = await ctx.admin
			.from('chat_tool_executions')
			.select('result')
			.eq('id', baseCardId)
			.eq('session_id', ctx.sessionId)
			.eq('tool_name', ARTIFACT_TOOL_NAME)
			.maybeSingle();
		if (row.error) return { failed: true };
		const card = row.data ? parseProposalCardEnvelope(row.data.result) : null;
		baseCardId =
			card?.kind === 'artifact'
				? (card.client_action.payload as ArtifactProposalPayloadV1).base_card_id
				: null;
	}
	return { artifactId: null, baseVersion: null };
}

type SaveResult = { status?: string; artifact_id?: string; version?: number; removed?: string };

export const artifactHandler: ProposalCardHandler<ArtifactProposalPayloadV1> = {
	async prepareDecide(ctx, { choice }): Promise<PreparedAction<DecideActionResult>> {
		if (choice === 'cancel')
			return { kind: 'settle', result: settled<DecideActionResult>('cancelled', null) };

		const details = artifactDetailsOf(ctx.storedResult, ctx.payload);
		if (!details || lintArtifactBody(details.body).blocking.length > 0)
			return { kind: 'fail', failure: failure(409, 'CARD_INCOMPLETE', DETAILS_MESSAGE) };
		let data: Json;
		try {
			data = JSON.parse(details.data_json) as Json;
		} catch {
			return { kind: 'fail', failure: failure(409, 'CARD_INCOMPLETE', DETAILS_MESSAGE) };
		}

		const project = await ctx.userClient
			.from('onto_projects')
			.select('id, archived_at, deleted_at, merged_into_project_id')
			.eq('id', ctx.payload.project.id)
			.maybeSingle();
		if (project.error)
			return {
				kind: 'fail',
				failure: failure(500, 'INTERNAL', 'Could not check the project. Nothing was saved.')
			};
		// RLS hides a project the person can no longer open.
		if (!project.data)
			return { kind: 'fail', failure: failure(403, 'ACCESS_REQUIRED', ACCESS_MESSAGE) };
		if (
			project.data.deleted_at ||
			project.data.archived_at ||
			project.data.merged_into_project_id
		)
			return {
				kind: 'settle',
				result: settled<DecideActionResult>('stale', 'project_unavailable')
			};

		// Edit access is checked here, before the card is claimed, so someone who can only
		// read the project is told so and the card stays as it was. The save checks it again.
		const mayEdit = await ctx.userClient.rpc('current_actor_has_project_access', {
			p_project_id: ctx.payload.project.id,
			p_required_access: 'write'
		});
		if (mayEdit.error)
			return {
				kind: 'fail',
				failure: failure(500, 'INTERNAL', 'Could not check the project. Nothing was saved.')
			};
		if (mayEdit.data !== true)
			return { kind: 'fail', failure: failure(403, 'ACCESS_REQUIRED', ACCESS_MESSAGE) };

		const target = await targetOf(ctx);
		if ('failed' in target)
			return {
				kind: 'fail',
				failure: failure(
					500,
					'INTERNAL',
					'Could not check earlier versions. Nothing was saved.'
				)
			};

		return {
			kind: 'run',
			run: async (): Promise<DecideActionResult> => {
				const saved = await ctx.userClient.rpc('onto_artifact_save_version', {
					p_card_id: ctx.cardId,
					p_project_id: ctx.payload.project.id,
					// The generated types mark these as required; null means "a new artifact".
					p_artifact_id: target.artifactId as string,
					p_base_version: target.baseVersion as number,
					p_title: details.title,
					p_body: details.body,
					p_body_hash: ctx.payload.body_hash,
					p_data: data,
					p_data_source: ctx.payload.data_source,
					p_request: ctx.payload.request,
					p_shell_version: ARTIFACT_SHELL_VERSION
				});
				if (saved.error) {
					// A database error rolled the save back. Anything else (the reply was lost)
					// may have saved; the save is repeatable, but this click cannot know.
					return saved.error.code
						? {
								kind: 'released',
								failure: failure(
									500,
									'INTERNAL',
									'The page could not be saved. Nothing changed.'
								)
							}
						: settled<DecideActionResult>('unknown', 'artifact_save_outcome_unknown');
				}
				const result = (saved.data ?? {}) as SaveResult;
				if (
					(result.status === 'saved' || result.status === 'already_saved') &&
					result.artifact_id &&
					result.version
				) {
					const receipt: ArtifactReceiptV1 = {
						project_id: ctx.payload.project.id,
						artifact_id: result.artifact_id,
						version: result.version
					};
					return settled<DecideActionResult>('applied', null, receipt);
				}
				if (result.status === 'artifact_gone')
					return settled<DecideActionResult>('stale', 'artifact_gone');
				if (result.status === 'project_unavailable')
					return {
						kind: 'released',
						failure: failure(403, 'ACCESS_REQUIRED', ACCESS_MESSAGE)
					};
				return settled<DecideActionResult>('unknown', 'artifact_save_outcome_unknown');
			}
		};
	},

	async prepareUndo(ctx, { resolution }): Promise<PreparedAction<UndoActionResult>> {
		const receipt = resolution.receipt as ArtifactReceiptV1 | null;
		if (!receipt?.artifact_id)
			return {
				kind: 'fail',
				failure: failure(409, 'NOT_UNDOABLE', 'This card can’t be undone. Nothing changed.')
			};
		return {
			kind: 'run',
			run: async (): Promise<UndoActionResult> => {
				const undone = await ctx.userClient.rpc('onto_artifact_undo_save', {
					p_card_id: ctx.cardId
				});
				if (undone.error) {
					return undone.error.code
						? {
								kind: 'released',
								failure: failure(
									500,
									'INTERNAL',
									'Could not undo. Nothing changed.'
								)
							}
						: settled<UndoActionResult>('unknown', 'artifact_undo_outcome_unknown');
				}
				const result = (undone.data ?? {}) as SaveResult;
				if (result.status === 'undone' && result.artifact_id && result.version) {
					const undoReceipt: ArtifactUndoReceiptV1 = {
						artifact_id: result.artifact_id,
						version: result.version,
						removed: result.removed === 'version' ? 'version' : 'artifact'
					};
					return settled<UndoActionResult>('undone', null, undoReceipt);
				}
				if (result.status === 'not_newest')
					return settled<UndoActionResult>('stale', 'newer_version_saved');
				if (result.status === 'not_found')
					return settled<UndoActionResult>('stale', 'nothing_to_undo');
				if (result.status === 'project_unavailable')
					return {
						kind: 'released',
						failure: failure(
							403,
							'ACCESS_REQUIRED',
							'Undoing this needs edit access to the project. Nothing changed.'
						)
					};
				return settled<UndoActionResult>('unknown', 'artifact_undo_outcome_unknown');
			}
		};
	}
};
