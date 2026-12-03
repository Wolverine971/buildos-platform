// packages/agentic-chat-runtime/src/tools/document-tree-proposal.test.ts
//
// propose_document_tree, the tool chat calls to rearrange a project's documents.
// What these catch: a card the web cannot resolve, a plan with mistakes turning into a card
// instead of an explanation, a read-only member getting a card, and anything being written
// before the person clicks.
import { describe, expect, it, vi } from 'vitest';
import {
	documentTreeFolderId,
	parseProposalCardEnvelope,
	parseProposalCardNonCardResult,
	proposalCardSpec,
	type DocumentTreeProposalPayloadV1,
	type ProposalCardEnvelopeV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import { AgenticChatToolAccessDeniedError, type AgenticChatToolAccessLevelV1 } from './access-port';
import type { AgenticChatSharedReadContextV1 } from './ontology-reads';
import { proposeDocumentTree } from './document-tree-proposal';
import { executeAgenticChatSharedReadToolV1 } from './shared-read-dispatch';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USER = id(1);
const ACTOR = id(2);
const CARD = id(3);
const SESSION = id(4);
const TURN = id(5);
const PROJECT = id(10);
const NOW = new Date('2026-12-03T15:00:00.000Z');

// A small messy project: two folders, loose how-to documents at the top level.
const SHARED = id(100);
const MARKETING = id(101);
const EMAILS = id(102);
const SEO = id(103);
const INSTRUCTORS = id(104);
const PORTRAITS = id(105);
const GEAR = id(106);
const CHECKLIST = id(107);
const SCHEDULE = id(108);
const ARCHIVED = id(109);

const TITLES: Record<string, string> = {
	[SHARED]: 'Shared with sub-projects',
	[MARKETING]: 'Marketing',
	[EMAILS]: 'Launch emails',
	[SEO]: 'SEO tracker',
	[INSTRUCTORS]: 'Instructors',
	[PORTRAITS]: 'Portraits guide',
	[GEAR]: 'Gear order forms',
	[CHECKLIST]: 'Shoot day checklist',
	[SCHEDULE]: 'Class schedule',
	[ARCHIVED]: 'Old plan'
};
const node = (docId: string, order: number, children?: unknown[]) => ({
	id: docId,
	order,
	title: TITLES[docId],
	...(children ? { children } : {})
});
const structure = () => ({
	version: 12,
	root: [
		node(SHARED, 0),
		node(MARKETING, 1, [node(EMAILS, 0), node(SEO, 1)]),
		node(INSTRUCTORS, 2, [node(PORTRAITS, 0)]),
		node(GEAR, 3),
		node(CHECKLIST, 4),
		node(SCHEDULE, 5),
		node(ARCHIVED, 6)
	]
});

type Level = AgenticChatToolAccessLevelV1;
const RANK: Record<Level, number> = { read: 1, write: 2, admin: 3 };

function context(options: { access?: Level | null; withoutProposal?: boolean } = {}) {
	const rpc = vi.fn(async () => {
		throw new Error('the proposal tool must never call a database function');
	});
	const writes = vi.fn();
	const from = vi.fn((table: string) => {
		const query: any = {
			select: () => query,
			eq: () => query,
			is: () => query,
			insert: (...args: unknown[]) => (writes('insert', table, args), query),
			update: (...args: unknown[]) => (writes('update', table, args), query),
			delete: (...args: unknown[]) => (writes('delete', table, args), query),
			maybeSingle: async () => ({
				data: {
					id: PROJECT,
					name: 'Photo School',
					doc_structure: structure(),
					shared_folder_document_id: SHARED
				},
				error: null
			}),
			then: (resolve: (value: unknown) => void, reject: (error: unknown) => void) =>
				Promise.resolve({
					data:
						table === 'onto_documents'
							? Object.keys(TITLES).map((docId) => ({
									id: docId,
									title: TITLES[docId],
									state_key: docId === ARCHIVED ? 'archived' : 'ready',
									deleted_at: null,
									archived_at: null
								}))
							: [],
					error: null
				}).then(resolve, reject)
		};
		return query;
	});
	const have = options.access === undefined ? 'write' : options.access;
	const ctx = {
		client: { from, rpc },
		userId: USER,
		timezone: null,
		access: {
			getActorId: async () => ACTOR,
			resolveProjectSummaries: async () => [],
			assertProjectAccess: async (_projectId: string, level: Level) => {
				if (!have || RANK[have] < RANK[level]) throw new AgenticChatToolAccessDeniedError();
			},
			assertEntityAccess: async () => undefined
		},
		...(options.withoutProposal
			? {}
			: {
					proposal: {
						toolExecutionId: CARD,
						sessionId: SESSION,
						turnRunId: TURN,
						startDuplicateCheck: async () => null,
						now: () => NOW
					}
				})
	} as unknown as AgenticChatSharedReadContextV1;
	return { ctx, rpc, writes };
}

const goodPlan = () => ({
	project_id: PROJECT,
	folders: [{ ref: 'how', title: 'How we do things', top_level: true }],
	placements: [
		{ document_id: GEAR, parent_ref: 'how' },
		{ document_id: CHECKLIST, parent_ref: 'how' },
		{ document_id: PORTRAITS, parent_ref: 'how' }
	],
	note: 'Groups the how-to documents.'
});

function expectCard(result: unknown, args: Record<string, unknown>) {
	const stored = JSON.parse(JSON.stringify(result));
	const card = parseProposalCardEnvelope(
		stored
	) as ProposalCardEnvelopeV1<DocumentTreeProposalPayloadV1> | null;
	expect(card, 'the stored card must parse the way the web reads it').not.toBeNull();
	expect(card!.kind).toBe('document_tree');
	expect(card!.card_id).toBe(CARD);
	expect(
		proposalCardSpec('document_tree').argumentsMatch(args, card!.client_action.payload)
	).toBe(true);
	return card!;
}

function expectBlocked(result: unknown, reasonCode: string) {
	const stored = parseProposalCardNonCardResult(JSON.parse(JSON.stringify(result)));
	expect(stored, 'expected a plain result, not a card').not.toBeNull();
	expect(stored!.reason_code).toBe(reasonCode);
	return stored!;
}

describe('propose_document_tree', () => {
	it('returns a card the web can resolve, showing the new folder and what moves into it', async () => {
		const { ctx, rpc, writes } = context();
		const args = goodPlan();
		const card = expectCard(await proposeDocumentTree(ctx, args), args);
		const payload = card.client_action.payload;
		const folderId = documentTreeFolderId(CARD, 'how');

		expect(payload.project).toEqual({ id: PROJECT, name: 'Photo School' });
		expect(payload.note).toBe('Groups the how-to documents.');
		expect(payload.basis.version).toBe(12);
		expect(payload.basis.parents[PORTRAITS]).toBe(INSTRUCTORS);
		expect(payload.basis.parents[GEAR]).toBeNull();
		expect(payload.view.counts).toMatchObject({ folders: 1, moves: 3, unchanged: 0 });
		expect(
			payload.view.lines.map((line) => [line.depth, line.title, line.mark, line.from])
		).toEqual([
			[0, 'How we do things', 'new', null],
			[1, 'Gear order forms', 'moved', null],
			[1, 'Shoot day checklist', 'moved', null],
			[1, 'Portraits guide', 'moved', 'Instructors']
		]);
		expect(payload.view.lines[0]!.id).toBe(folderId);
		expect(payload.view.conflicts).toEqual([]);
		// Nothing is written and no database function runs before the click.
		expect(rpc).not.toHaveBeenCalled();
		expect(writes).not.toHaveBeenCalled();
		// The model is told nothing has moved yet.
		expect(String((card as any).message)).toContain('Nothing has moved yet');
	});

	it('is reachable through the shared tool dispatcher under its tool name', async () => {
		const { ctx } = context();
		const args = goodPlan();
		expectCard(
			await executeAgenticChatSharedReadToolV1({
				toolName: 'propose_document_tree',
				context: ctx,
				arguments: args as never
			}),
			args
		);
	});

	it('explains every problem in a bad plan at once instead of making a card', async () => {
		const { ctx } = context();
		const result = await proposeDocumentTree(ctx, {
			project_id: PROJECT,
			folders: [{ ref: 'how', title: 'How we do things', top_level: true }],
			placements: [
				{ document_id: GEAR, parent_ref: 'how' },
				{ document_id: GEAR, parent_id: MARKETING }, // listed twice
				{ document_id: id(999), parent_ref: 'how' }, // not in this project
				{ document_id: MARKETING, parent_id: EMAILS }, // inside itself
				{ document_id: SHARED, parent_ref: 'how' }, // the pinned shared folder
				{ document_id: ARCHIVED, parent_ref: 'how' } // archived
			]
		});
		const blocked = expectBlocked(result, 'plan_invalid');
		expect(blocked.message).toContain('Nothing changed');
		expect(
			blocked.message.split('\n').filter((line) => /^\d+\. /.test(line)).length
		).toBeGreaterThanOrEqual(5);
		expect(blocked.message).toContain('propose_document_tree again');
	});

	it('refuses a new folder with nothing in it', async () => {
		const { ctx } = context();
		const result = await proposeDocumentTree(ctx, {
			project_id: PROJECT,
			folders: [
				{ ref: 'how', title: 'How we do things', top_level: true },
				{ ref: 'spare', title: 'Misc', top_level: true }
			],
			placements: [
				{ document_id: GEAR, parent_ref: 'how' },
				{ document_id: CHECKLIST, parent_ref: 'how' }
			]
		});
		expectBlocked(result, 'empty_folder');
	});

	it('says there is nothing to do when everything is already in place', async () => {
		const { ctx } = context();
		const result = await proposeDocumentTree(ctx, {
			project_id: PROJECT,
			placements: [{ document_id: EMAILS, parent_id: MARKETING }]
		});
		expect(expectBlocked(result, 'already_in_place').status).toBe('no_change');
	});

	it('an empty plan and an oversized plan are explained, not carded', async () => {
		const { ctx } = context();
		expectBlocked(await proposeDocumentTree(ctx, { project_id: PROJECT }), 'plan_empty');
		const huge = Array.from({ length: 151 }, (_, n) => ({
			document_id: id(2000 + n),
			top_level: true
		}));
		expectBlocked(
			await proposeDocumentTree(ctx, { project_id: PROJECT, placements: huge }),
			'too_large'
		);
	});

	it('a read-only member gets an explanation, and a stranger gets access denied', async () => {
		const readOnly = context({ access: 'read' });
		expectBlocked(await proposeDocumentTree(readOnly.ctx, goodPlan()), 'edit_access_required');

		const stranger = context({ access: null });
		await expect(proposeDocumentTree(stranger.ctx, goodPlan())).rejects.toBeInstanceOf(
			AgenticChatToolAccessDeniedError
		);
	});

	it('cannot make a card where chat cannot show one', async () => {
		const { ctx } = context({ withoutProposal: true });
		await expect(proposeDocumentTree(ctx, goodPlan())).rejects.toThrow(
			'only available where chat can show its card'
		);
	});

	it('carries flags to the card: a folder for a single document', async () => {
		const { ctx } = context();
		const args = {
			project_id: PROJECT,
			folders: [{ ref: 'gear', title: 'Gear', top_level: true }],
			placements: [{ document_id: GEAR, parent_ref: 'gear' }]
		};
		const card = expectCard(await proposeDocumentTree(ctx, args), args);
		expect(card.client_action.payload.view.flags.map((flag) => flag.code)).toContain(
			'folder_single_item'
		);
	});
});
