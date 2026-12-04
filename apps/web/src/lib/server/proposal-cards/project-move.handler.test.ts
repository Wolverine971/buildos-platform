// apps/web/src/lib/server/proposal-cards/project-move.handler.test.ts
//
// The move card through the resolver (2026-12-03, session 73d19f44): the click re-reads
// both projects and the items as the user, moves them once through the Organize mover
// (the reader's Move button), answers 409 with the fresh view when something changed,
// leaves the card usable when the mover refuses, and Undo runs the mover's own undo.
import { describe, expect, it, vi } from 'vitest';
import {
	projectMoveDigest,
	type ProjectMoveProposalPayloadV1,
	type WorkspaceItemV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import { WorkspaceError } from '$lib/server/workspace/workspace.service';
import {
	resolveProposalCard,
	undoProposalCard,
	type ProposalCardDeps
} from './proposal-card.service';
import { proposalCardClaimId } from './claim';
import { IDS, NOW, cardRow, fakeDb, id, turnRow } from './proposal-card.test-helpers';

const CADRE = id(50);
const WAYNE = id(51);
const FOLDER = id(52);
const TASK = id(53);
const BATCH = id(54);

const ITEMS: WorkspaceItemV1[] = [
	{ entity: 'document', id: FOLDER, kind: 'doc', title: 'DJ Pew Pew content (Instagram)' },
	{ entity: 'task', id: TASK, kind: 'task', title: 'Post reel' }
];

function payload(
	overrides: Partial<ProjectMoveProposalPayloadV1> = {}
): ProjectMoveProposalPayloadV1 {
	return {
		version: 1,
		source: { id: CADRE, name: 'The Cadre' },
		target: { id: WAYNE, name: 'Wayne Strategies' },
		items: ITEMS,
		nested_documents: 7,
		reason: null,
		checked_at: '2026-12-03T21:59:00.000Z',
		...overrides
	};
}

const itemArgs = ITEMS.map((item) => ({ entity: item.entity, id: item.id }));
const project = (projectId: string, name: string, extra: Record<string, unknown> = {}) => ({
	id: projectId,
	name,
	archived_at: null,
	deleted_at: null,
	merged_into_project_id: null,
	...extra
});

function fixture(
	options: {
		live?: WorkspaceItemV1[];
		nested?: number;
		target?: Record<string, unknown> | null;
		move?: ProposalCardDeps['moveWorkspaceItems'];
	} = {}
) {
	const admin = fakeDb({
		chat_tool_executions: [
			cardRow({
				kind: 'project_move',
				toolName: 'propose_move_to_project',
				payload: payload(),
				arguments: { items: itemArgs, destination_project_id: WAYNE }
			})
		],
		chat_turn_runs: [turnRow()],
		chat_turn_effects: []
	});
	const userDb = fakeDb({
		onto_projects: [
			project(CADRE, 'The Cadre'),
			...(options.target === null ? [] : [project(WAYNE, 'Wayne Strategies', options.target)])
		]
	});
	const deps: Partial<ProposalCardDeps> = {
		loadWorkspaceItems: vi.fn(async () => ({
			items: options.live ?? ITEMS,
			missing: [],
			nested_documents: options.nested ?? 7
		})),
		moveWorkspaceItems:
			options.move ??
			vi.fn(async (input) => ({ batch_id: BATCH, moved: input.items.length, blocked: [] })),
		undoWorkspaceMove: vi.fn(async () => true),
		sleep: vi.fn(async () => {}),
		now: () => NOW
	};
	return {
		deps,
		base: {
			cardId: IDS.CARD,
			sessionId: IDS.SESSION,
			userId: IDS.USER,
			userClient: userDb.client,
			admin: admin.client,
			deps
		},
		effects: () => admin.tables.chat_turn_effects!
	};
}

const SEEN = projectMoveDigest(payload());

describe('Move card: Choose', () => {
	it('moves the folder and task as the user, once', async () => {
		const f = fixture();
		const result = await resolveProposalCard({ ...f.base, choice: 'apply', seenDigest: SEEN });
		expect(result).toMatchObject({
			ok: true,
			resolution: {
				outcome: 'applied',
				receipt: {
					source_project_id: CADRE,
					target_project_id: WAYNE,
					batch_id: BATCH,
					moved: 2
				}
			},
			description: {
				text: 'Moved 2 items and the 7 docs inside them to Wayne Strategies',
				href: `/projects/${WAYNE}`
			}
		});
		expect(f.deps.loadWorkspaceItems).toHaveBeenCalledWith(
			f.base.userClient,
			expect.objectContaining({ workspaceProjectId: CADRE })
		);
		expect(f.deps.moveWorkspaceItems).toHaveBeenCalledWith(
			expect.objectContaining({
				session: f.base.userClient,
				userId: IDS.USER,
				sourceId: CADRE,
				destinationId: WAYNE,
				items: itemArgs
			})
		);
		expect(f.effects()[0]).toMatchObject({
			id: proposalCardClaimId(IDS.CARD, 'decide'),
			operation_name: 'proposal.project_move.apply',
			state: 'succeeded'
		});
		const again = await resolveProposalCard({ ...f.base, choice: 'apply', seenDigest: SEEN });
		expect(again).toMatchObject({ ok: true, alreadyResolved: true });
		expect(f.deps.moveWorkspaceItems).toHaveBeenCalledTimes(1);
	});

	it('answers 409 with the fresh view when the folder changed, then moves and reports what moved', async () => {
		const f = fixture({ nested: 6, live: [ITEMS[0]!] });
		const result = await resolveProposalCard({ ...f.base, choice: 'apply', seenDigest: SEEN });
		expect(result).toMatchObject({ ok: false, status: 409, code: 'PREVIEW_CHANGED' });
		const details = (result as { details?: any }).details;
		expect(details.view.nested_documents).toBe(6);
		expect(f.effects()).toHaveLength(0);
		expect(f.deps.moveWorkspaceItems).not.toHaveBeenCalled();

		const second = await resolveProposalCard({
			...f.base,
			choice: 'apply',
			seenDigest: details.digest
		});
		// The card first showed 2 items and 7 nested docs; say what actually moved.
		expect(second).toMatchObject({
			ok: true,
			resolution: { outcome: 'applied', receipt: { items: 1, nested_documents: 6 } },
			description: {
				text: 'Moved 1 item and the 6 docs inside it to Wayne Strategies'
			}
		});
	});

	it('settles as stale when the destination is gone or the items already left', async () => {
		const gone = fixture({ target: { archived_at: '2026-12-03T00:00:00Z' } });
		expect(
			await resolveProposalCard({ ...gone.base, choice: 'apply', seenDigest: SEEN })
		).toMatchObject({
			ok: true,
			resolution: { outcome: 'stale', reason_code: 'target_unavailable' }
		});
		const left = fixture({ live: [] });
		expect(
			await resolveProposalCard({ ...left.base, choice: 'apply', seenDigest: SEEN })
		).toMatchObject({
			ok: true,
			resolution: { outcome: 'stale', reason_code: 'items_moved' },
			description: { text: 'These items already left The Cadre, so nothing moved.' }
		});
		expect(left.deps.moveWorkspaceItems).not.toHaveBeenCalled();
	});

	it('keeps the card usable when the mover refuses before writing', async () => {
		const f = fixture({
			move: vi.fn(async () => {
				throw new WorkspaceError('You need edit access to both places to move these.', 403);
			})
		});
		expect(
			await resolveProposalCard({ ...f.base, choice: 'apply', seenDigest: SEEN })
		).toMatchObject({ ok: false, code: 'ACCESS_REQUIRED' });
		expect(f.effects().every((row: any) => row.state !== 'succeeded')).toBe(true);
	});

	it('Not now moves nothing', async () => {
		const f = fixture();
		expect(await resolveProposalCard({ ...f.base, choice: 'cancel' })).toMatchObject({
			ok: true,
			resolution: { outcome: 'cancelled' }
		});
		expect(f.deps.moveWorkspaceItems).not.toHaveBeenCalled();
	});
});

describe('Move card: Undo', () => {
	it('runs the mover undo on the saved batch', async () => {
		const f = fixture();
		await resolveProposalCard({ ...f.base, choice: 'apply', seenDigest: SEEN });
		expect(await undoProposalCard({ ...f.base })).toMatchObject({
			ok: true,
			undo: { outcome: 'undone', receipt: { batch_id: BATCH } },
			description: { text: 'Undone. The items are back in The Cadre.' }
		});
		expect(f.deps.undoWorkspaceMove).toHaveBeenCalledWith(
			expect.objectContaining({ session: f.base.userClient, batchId: BATCH })
		);
	});

	it('refuses to undo a card that never moved anything', async () => {
		const f = fixture();
		await resolveProposalCard({ ...f.base, choice: 'cancel' });
		expect(await undoProposalCard({ ...f.base })).toMatchObject({
			ok: false,
			code: 'NOT_UNDOABLE'
		});
	});
});
