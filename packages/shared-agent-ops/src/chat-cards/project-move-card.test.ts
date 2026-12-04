// packages/shared-agent-ops/src/chat-cards/project-move-card.test.ts
import { describe, expect, it } from 'vitest';
import {
	describeProposalCardResolution,
	describeProposalCardUndo,
	parseProposalCardEnvelope,
	proposalCardKindForTool,
	buildProposalCardEnvelopeV1,
	type ProjectMoveProposalPayloadV1,
	type ProposalCardResolutionV1,
	type ProposalCardUndoV1
} from './proposal-card';
import {
	parseProjectMovePayload,
	projectMoveDigest,
	PROJECT_MOVE_CARD_SPEC
} from './project-move-card';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const payload = (
	extra: Partial<ProjectMoveProposalPayloadV1> = {}
): ProjectMoveProposalPayloadV1 => ({
	version: 1,
	source: { id: id(1), name: 'The Cadre' },
	target: { id: id(2), name: 'Wayne Strategies' },
	items: [
		{ entity: 'document', id: id(3), kind: 'doc', title: 'DJ Pew Pew content (Instagram)' }
	],
	nested_documents: 7,
	reason: null,
	checked_at: '2026-12-03T22:00:00.000Z',
	...extra
});

const card = () =>
	buildProposalCardEnvelopeV1({
		kind: 'project_move',
		cardId: id(9),
		sessionId: id(8),
		proposedAt: '2026-12-03T22:00:00.000Z',
		payload: payload(),
		message: 'Needs your choice.'
	});

const resolution = (
	outcome: ProposalCardResolutionV1['outcome'],
	reason_code: string | null = null
): ProposalCardResolutionV1 => ({
	version: 1,
	card_id: id(9),
	kind: 'project_move',
	choice: outcome === 'cancelled' ? 'cancel' : 'apply',
	outcome,
	resolved_at: '2026-12-03T22:01:00.000Z',
	reason_code,
	receipt:
		outcome === 'applied'
			? { source_project_id: id(1), target_project_id: id(2), batch_id: id(7), moved: 1 }
			: null
});

describe('project_move card', () => {
	it('is the card of propose_move_to_project and round-trips as an envelope', () => {
		expect(proposalCardKindForTool('propose_move_to_project')).toBe('project_move');
		const parsed = parseProposalCardEnvelope(JSON.parse(JSON.stringify(card())));
		expect(parsed?.client_action.payload).toEqual(payload());
	});

	it('rejects a payload that moves a project into itself or has no items', () => {
		expect(parseProjectMovePayload({ ...payload(), target: payload().source })).toBeNull();
		expect(parseProjectMovePayload({ ...payload(), items: [] })).toBeNull();
	});

	it('digests ids and counts only', () => {
		const renamed = payload({ target: { id: id(2), name: 'Renamed' } });
		expect(projectMoveDigest(renamed)).toBe(projectMoveDigest(payload()));
		expect(projectMoveDigest(payload({ nested_documents: 6 }))).not.toBe(
			projectMoveDigest(payload())
		);
	});

	it('describes each outcome in plain words with the folder and its docs', () => {
		const envelope = card();
		expect(describeProposalCardResolution(envelope, resolution('applied'))).toEqual({
			text: 'Moved “DJ Pew Pew content (Instagram)” and the 7 docs inside it to Wayne Strategies',
			href: `/projects/${id(2)}`
		});
		expect(
			describeProposalCardResolution(envelope, resolution('stale', 'items_moved')).text
		).toBe('These items already left The Cadre, so nothing moved.');
		const undo: ProposalCardUndoV1 = {
			version: 1,
			card_id: id(9),
			kind: 'project_move',
			outcome: 'undone',
			undone_at: '2026-12-03T22:02:00.000Z',
			reason_code: null,
			receipt: { batch_id: id(7) }
		};
		expect(describeProposalCardUndo(envelope, undo).text).toBe(
			'Undone. The items are back in The Cadre.'
		);
		expect(PROJECT_MOVE_CARD_SPEC.parseReceipt(resolution('applied').receipt)).toEqual({
			source_project_id: id(1),
			target_project_id: id(2),
			batch_id: id(7),
			moved: 1
		});
	});
});
