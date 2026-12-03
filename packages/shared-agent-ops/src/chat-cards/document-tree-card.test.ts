// packages/shared-agent-ops/src/chat-cards/document-tree-card.test.ts
//
// The rearrange card's contract: what it stores, what it draws, and what counts as "the person
// has seen this". What these catch: a card that cannot be read back after a reload, a click
// interrupted by changes that do not matter, a click NOT interrupted by one that does, and a
// preview that hides a change or lists documents that are not changing.
import { describe, expect, it } from 'vitest';
import {
	captureDocTreePlanBasis,
	computeDocTreePlan,
	detectDocTreePlanConflicts,
	planWithoutConflicts,
	type DocTreePlan
} from '../ontology/doc-tree-plan';
import type { DocTreeNode } from '../ontology/onto-api';
import {
	DOCUMENT_TREE_CARD_LIMITS,
	DOCUMENT_TREE_CARD_SPEC,
	buildDocumentTreeCardView,
	documentTreeDigest,
	documentTreeFolderId,
	documentTreeSummary,
	parseDocumentTreePayload,
	readDocTreePlan,
	type DocumentTreeProposalPayloadV1,
	type DocumentTreeReceiptV1
} from './document-tree-card';
import {
	buildProposalCardEnvelopeV1,
	parseProposalCardEnvelope,
	parseProposalCardResolution,
	proposalCardSpec
} from './proposal-card';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CARD = id(1);
const SESSION = id(2);
const PROJECT = id(3);
const MARKETING = id(10);
const EMAILS = id(11);
const INSTRUCTORS = id(12);
const PORTRAITS = id(13);
const BIOS = id(14);
const GEAR = id(15);
const CHECKLIST = id(16);
const SCHEDULE = id(17);

const TITLES: Record<string, string> = {
	[MARKETING]: 'Marketing',
	[EMAILS]: 'Launch emails',
	[INSTRUCTORS]: 'Instructors',
	[PORTRAITS]: 'Portraits guide',
	[BIOS]: 'Instructor bios',
	[GEAR]: 'Gear order forms',
	[CHECKLIST]: 'Shoot day checklist',
	[SCHEDULE]: 'Class schedule'
};
const node = (docId: string, order: number, children: DocTreeNode[] = []): DocTreeNode =>
	({
		id: docId,
		order,
		title: TITLES[docId],
		...(children.length ? { children } : {})
	}) as DocTreeNode;
const tree = (): DocTreeNode[] => [
	node(MARKETING, 0, [node(EMAILS, 0)]),
	node(INSTRUCTORS, 1, [node(PORTRAITS, 0), node(BIOS, 1)]),
	node(GEAR, 2),
	node(CHECKLIST, 3),
	node(SCHEDULE, 4)
];
const folderId = (ref: string) => documentTreeFolderId(CARD, ref);
const HOW = folderId('how');

const PLAN: DocTreePlan = {
	folders: [{ ref: 'how', title: 'How we do things', top_level: true }],
	placements: [
		{ document_id: GEAR, parent_ref: 'how' },
		{ document_id: CHECKLIST, parent_ref: 'how' },
		{ document_id: PORTRAITS, parent_ref: 'how' }
	]
};

function payloadFor(plan: DocTreePlan, root = tree()): DocumentTreeProposalPayloadV1 {
	const result = computeDocTreePlan(root, plan, { folderId });
	return {
		version: 1,
		project: { id: PROJECT, name: 'Photo School' },
		plan,
		basis: captureDocTreePlanBasis(root, 4, plan),
		view: buildDocumentTreeCardView({ currentRoot: root, result, conflicts: [] }),
		note: 'Groups the how-to documents.'
	};
}

describe('folder ids', () => {
	it('are the same for the same card and ref every time, and differ across cards and refs', () => {
		expect(documentTreeFolderId(CARD, 'how')).toBe(
			documentTreeFolderId(CARD.toUpperCase(), 'how')
		);
		expect(documentTreeFolderId(CARD, 'how')).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
		);
		expect(documentTreeFolderId(CARD, 'how')).not.toBe(documentTreeFolderId(CARD, 'gear'));
		expect(documentTreeFolderId(CARD, 'how')).not.toBe(documentTreeFolderId(id(99), 'how'));
	});
});

describe('the preview', () => {
	it('draws only what changes, under the folders it lands in, and counts the rest', () => {
		const view = payloadFor(PLAN).view;
		expect(
			view.lines.map((line) => `${'  '.repeat(line.depth)}${line.mark}: ${line.title}`)
		).toEqual([
			'new: How we do things',
			'  moved: Gear order forms',
			'  moved: Shoot day checklist',
			'  moved: Portraits guide'
		]);
		expect(view.lines.find((line) => line.id === PORTRAITS)!.from).toBe('Instructors');
		expect(view.lines.find((line) => line.id === GEAR)!.from).toBeNull();
		// 8 documents, 3 move, 5 stay. Nothing that stays is listed.
		expect(view.counts).toEqual({ folders: 1, moves: 3, unchanged: 0, stays: 5 });
		expect(view.lines.map((line) => line.id)).not.toContain(SCHEDULE);
		expect(view.rest).toBeNull();
	});

	it('shows the existing folders above a change for orientation, and a moved folder with what travels inside', () => {
		const plan: DocTreePlan = {
			placements: [
				{ document_id: GEAR, parent_id: INSTRUCTORS },
				{ document_id: MARKETING, parent_id: INSTRUCTORS }
			]
		};
		const view = payloadFor(plan).view;
		expect(view.lines.map((line) => [line.depth, line.mark, line.title, line.inside])).toEqual([
			[0, 'context', 'Instructors', 0],
			[1, 'moved', 'Gear order forms', 0],
			[1, 'moved', 'Marketing', 1]
		]);
		// Launch emails travels inside Marketing: it is neither listed nor counted as staying.
		expect(view.counts).toMatchObject({ moves: 2, stays: 5 });
	});

	it('does not count archived entries that are still in the tree as documents that stay', () => {
		const root = tree();
		const live = new Set([MARKETING, EMAILS, INSTRUCTORS, PORTRAITS, BIOS, GEAR, CHECKLIST]); // Class schedule is archived
		const view = buildDocumentTreeCardView({
			currentRoot: root,
			result: computeDocTreePlan(root, PLAN, { folderId, liveDocumentIds: live }),
			conflicts: [],
			liveDocumentIds: live
		});
		expect(view.counts).toMatchObject({ moves: 3, stays: 4 });
	});

	it('caps a very large change and says how many lines there really are', () => {
		const many = Array.from({ length: 120 }, (_, n) => id(1000 + n));
		const root: DocTreeNode[] = many.map(
			(docId, order) => ({ id: docId, order, title: `Doc ${order}` }) as DocTreeNode
		);
		const plan: DocTreePlan = {
			folders: [{ ref: 'all', title: 'Everything', top_level: true }],
			placements: many.map((docId) => ({ document_id: docId, parent_ref: 'all' }))
		};
		const payload = payloadFor(plan, root);
		expect(payload.view.lines).toHaveLength(DOCUMENT_TREE_CARD_LIMITS.lines);
		expect(payload.view.lines_total).toBe(121);
		expect(payload.view.counts.moves).toBe(120);
		expect(parseDocumentTreePayload(JSON.parse(JSON.stringify(payload)))).not.toBeNull();
	});

	it('carries what "Apply the rest" would do when a teammate moved a planned document', () => {
		const before = tree();
		const basis = captureDocTreePlanBasis(before, 4, PLAN);
		const after = tree();
		const instructors = after[1]!;
		after[0]!.children!.push(instructors.children!.shift()!); // Portraits guide -> Marketing
		const conflicts = detectDocTreePlanConflicts(basis, after, PLAN);
		const view = buildDocumentTreeCardView({
			currentRoot: after,
			result: computeDocTreePlan(after, PLAN, { folderId }),
			conflicts,
			rest: computeDocTreePlan(after, planWithoutConflicts(PLAN, conflicts), { folderId })
		});
		expect(view.conflicts).toEqual([
			{
				code: 'document_moved',
				document_id: PORTRAITS,
				message: '"Portraits guide" was moved to "Marketing" after this plan was drawn up.'
			}
		]);
		expect(view.rest).toEqual({ folders: 1, moves: 2 });
	});
});

describe('"has the person seen this?" (the digest)', () => {
	const payload = payloadFor(PLAN);
	const seen = DOCUMENT_TREE_CARD_SPEC.digest(payload);

	it('does not change when unrelated documents move or the tree version moves', () => {
		const later = tree();
		later.push(later.splice(0, 1)[0]!); // Marketing reordered to the end
		later.forEach((entry, order) => (entry.order = order));
		const view = buildDocumentTreeCardView({
			currentRoot: later,
			result: computeDocTreePlan(later, PLAN, { folderId }),
			conflicts: detectDocTreePlanConflicts(payload.basis, later, PLAN)
		});
		expect(documentTreeDigest(PROJECT, PLAN, view)).toBe(seen);
	});

	it('changes when a conflict appears, and again when a different one does', () => {
		const one = {
			...payload.view,
			conflicts: [{ code: 'document_moved', document_id: GEAR, message: 'x' }]
		};
		const two = {
			...payload.view,
			conflicts: [{ code: 'document_moved', document_id: CHECKLIST, message: 'x' }]
		};
		expect(documentTreeDigest(PROJECT, PLAN, one)).not.toBe(seen);
		expect(documentTreeDigest(PROJECT, PLAN, one)).not.toBe(
			documentTreeDigest(PROJECT, PLAN, two)
		);
	});

	it('changes when the plan stops being valid, and for a different plan', () => {
		const broken = { ...payload.view, errors: [{ code: 'inside_itself', message: 'x' }] };
		expect(documentTreeDigest(PROJECT, PLAN, broken)).not.toBe(seen);
		const other: DocTreePlan = { ...PLAN, placements: PLAN.placements!.slice(0, 2) };
		expect(documentTreeDigest(PROJECT, other, payload.view)).not.toBe(seen);
	});

	it('does not depend on the wording of a message', () => {
		const reworded = {
			...payload.view,
			conflicts: [{ code: 'document_moved', document_id: GEAR, message: 'first wording' }]
		};
		const again = {
			...payload.view,
			conflicts: [{ code: 'document_moved', document_id: GEAR, message: 'second wording' }]
		};
		expect(documentTreeDigest(PROJECT, PLAN, reworded)).toBe(
			documentTreeDigest(PROJECT, PLAN, again)
		);
	});
});

describe('storing and reading the card back', () => {
	it('survives the round trip through the stored tool result', () => {
		const payload = payloadFor(PLAN);
		const envelope = buildProposalCardEnvelopeV1({
			kind: 'document_tree',
			cardId: CARD,
			sessionId: SESSION,
			proposedAt: '2026-12-03T12:00:00.000Z',
			payload,
			message: 'Needs your choice.'
		});
		const stored = JSON.parse(JSON.stringify(envelope));
		const card = parseProposalCardEnvelope(stored);
		expect(card?.kind).toBe('document_tree');
		expect(card!.client_action.payload).toEqual(payload);
		// The model is told counts and folder names, never the whole plan.
		expect(stored.model_view).toEqual({
			project: { id: PROJECT, name: 'Photo School' },
			summary: '3 documents into 1 new folder',
			new_folders: ['How we do things'],
			documents_moved: 3,
			documents_untouched: 5,
			flags: []
		});
	});

	it('matches the card to the arguments the tool was called with, and to nothing else', () => {
		const spec = proposalCardSpec('document_tree');
		const payload = payloadFor(PLAN);
		expect(spec.argumentsMatch({ project_id: PROJECT, ...PLAN }, payload)).toBe(true);
		expect(spec.argumentsMatch({ project_id: id(77), ...PLAN }, payload)).toBe(false);
		expect(
			spec.argumentsMatch(
				{
					project_id: PROJECT,
					...PLAN,
					placements: [{ document_id: SCHEDULE, parent_ref: 'how' }]
				},
				payload
			)
		).toBe(false);
	});

	it('refuses a payload that has been tampered with', () => {
		const good = JSON.parse(JSON.stringify(payloadFor(PLAN)));
		expect(parseDocumentTreePayload(good)).not.toBeNull();
		const cases: Array<(p: any) => void> = [
			(p) => (p.plan.placements[0].document_id = 'not-a-uuid'),
			(p) => (p.plan.removals = [{ document_id: GEAR }]), // a card can never delete
			(p) => (p.plan = {}),
			(p) => (p.basis.parents['nope'] = null),
			(p) => (p.view.lines[0].mark = 'deleted'),
			(p) => delete p.view.counts.moves,
			(p) => (p.project = { id: 'x', name: 'y' })
		];
		for (const tamper of cases) {
			const copy = JSON.parse(JSON.stringify(good));
			tamper(copy);
			expect(parseDocumentTreePayload(copy), tamper.toString()).toBeNull();
		}
	});

	it('keeps the receipt that Undo needs', () => {
		const result = computeDocTreePlan(tree(), PLAN, { folderId });
		const receipt: DocumentTreeReceiptV1 = {
			tree_version: 5,
			mode: 'all',
			created_folder_ids: [HOW],
			moved: 3,
			skipped: 0,
			inverse: {
				placements: [
					{ document_id: PORTRAITS, parent_id: INSTRUCTORS, position: 0 },
					{ document_id: GEAR, top_level: true, position: 2 }
				],
				removals: [{ document_id: HOW }]
			},
			placed: captureDocTreePlanBasis(result.root, 5, {
				placements: [
					{ document_id: PORTRAITS, parent_id: INSTRUCTORS },
					{ document_id: GEAR, top_level: true }
				]
			})
		};
		const resolution = parseProposalCardResolution(
			JSON.parse(
				JSON.stringify({
					version: 1,
					card_id: CARD,
					kind: 'document_tree',
					choice: 'apply',
					outcome: 'applied',
					resolved_at: '2026-12-03T12:01:00.000Z',
					reason_code: null,
					receipt
				})
			),
			{ cardId: CARD, kind: 'document_tree' }
		);
		expect(resolution?.receipt).toEqual(receipt);
		expect((resolution!.receipt as DocumentTreeReceiptV1).placed.parents[PORTRAITS]).toBe(HOW);
	});
});

describe('reading a plan from the model', () => {
	it('keeps the known fields, trims, and drops everything else', () => {
		expect(
			readDocTreePlan({
				project_id: PROJECT,
				folders: [
					{ ref: ' how ', title: ' How we do things ', top_level: true, color: 'red' },
					'junk'
				],
				placements: [
					{
						document_id: ` ${GEAR.toUpperCase()} `,
						parent_ref: 'how',
						reason: 'because'
					},
					{ document_id: CHECKLIST, parent_id: MARKETING, position: 0 }
				],
				removals: [{ document_id: SCHEDULE }]
			})
		).toEqual({
			folders: [{ ref: 'how', title: 'How we do things', top_level: true }],
			placements: [
				{ document_id: GEAR, parent_ref: 'how' },
				{ document_id: CHECKLIST, parent_id: MARKETING, position: 0 }
			]
		});
	});
});

describe('wording', () => {
	const spec = DOCUMENT_TREE_CARD_SPEC;
	const payload = payloadFor(PLAN);
	const resolved = (outcome: string, reason: string | null, receipt: unknown = null) =>
		spec.describeResolution(
			{
				version: 1,
				card_id: CARD,
				kind: 'document_tree',
				choice: 'apply',
				outcome,
				resolved_at: '',
				reason_code: reason,
				receipt
			} as never,
			payload
		).text;

	it('summarizes counts in plain words', () => {
		expect(documentTreeSummary({ folders: 1, moves: 3 })).toBe('3 documents into 1 new folder');
		expect(documentTreeSummary({ folders: 0, moves: 1 })).toBe('1 document');
		expect(documentTreeSummary({ folders: 2, moves: 0 })).toBe('2 new folders');
	});

	it('says what happened for every outcome, and that nothing changed when nothing did', () => {
		expect(resolved('cancelled', null)).toBe('Cancelled. Nothing changed.');
		expect(resolved('stale', 'plan_no_longer_fits')).toContain('Nothing changed');
		expect(resolved('stale', 'integrity_check_failed')).toContain(
			'did not check out. Nothing changed.'
		);
		expect(resolved('stale', 'nothing_left')).toContain('Nothing changed');
		expect(resolved('unknown', 'document_tree_outcome_unknown')).toContain(
			'Open the documents to check'
		);
	});

	it('never uses an em dash', () => {
		const everything = [
			resolved('cancelled', null),
			resolved('stale', 'x'),
			resolved('stale', 'integrity_check_failed'),
			resolved('stale', 'nothing_left'),
			resolved('unknown', null),
			...(['pending', 'applied', 'cancelled', 'stale', 'unknown', 'undone'] as const).map(
				(state) => spec.noteMeaning(state, payload, {} as never)
			),
			...(['undone', 'stale', 'unknown'] as const).map(
				(outcome) =>
					spec.describeUndo(
						{
							version: 1,
							card_id: CARD,
							kind: 'document_tree',
							outcome,
							undone_at: '',
							reason_code: null,
							receipt: {
								tree_version: 6,
								restored: 2,
								removed_folder_ids: [],
								kept_folder_ids: [HOW],
								skipped: 1
							}
						} as never,
						payload
					).text
			)
		].join('\n');
		expect(everything).not.toContain(String.fromCharCode(0x2014));
		expect(everything).toContain('1 new folder stayed because it has been used since.');
	});
});
