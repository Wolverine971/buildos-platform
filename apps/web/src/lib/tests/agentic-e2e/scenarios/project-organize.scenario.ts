// apps/web/src/lib/tests/agentic-e2e/scenarios/project-organize.scenario.ts
//
// Fuzzy scenario: seed a project with a pile of loose, messily-named documents
// and ask the chat to "get organized".
//
// Since 2026-12-03 a reorganization is proposed, not performed: the chat reads the
// tree, calls `propose_document_tree` once (new folders plus every move) and the
// person approves on a card. Deterministic checks, in order:
//   1. the turn ends on a ready card and nothing has moved yet;
//   2. the plan on the card is a real, valid organization (graded without a model);
//   3. clicking Apply through the real route moves exactly what the card showed,
//      losing no document and changing no content;
//   4. clicking Undo puts every document back and removes the new folders.
// Quality check: an LLM judge scores the resulting map.
import type { ProjectSpec } from '$lib/types/onto';
import type { Scenario, SeedResult } from '../harness/types';
import { harnessProjectName, seedProject } from '../harness/seed';
import {
	assertNoMutations,
	assertToolCalled,
	assertTurnRunCompleted,
	assertTurnSucceeded,
	buildTranscript,
	normalizeComparableText
} from '../harness/assertions';
import { getProjectDocumentTree, listDocuments, waitForTurnRun } from '../harness/telemetry';
import {
	PROPOSE_DOCUMENT_TREE_TOOL as PROPOSE_TOOL,
	cardClicks,
	collectDocumentIds,
	collectDocumentParents,
	computeCardPlan,
	readyTreeCard,
	type TreeCard
} from './document-tree-card.helpers';
import { writeRunNote } from '../harness/run-notes';
import type { DocumentTreeNode } from '../harness/telemetry';

const MESSY_DOCS: Array<{ temp_id: string; title: string; body: string }> = [
	{
		temp_id: 'd1',
		title: 'notes',
		body: 'random notes from the kickoff call, mostly about scope'
	},
	{
		temp_id: 'd2',
		title: 'meeting 3-14 raw',
		body: 'raw meeting transcript, action items buried in here somewhere'
	},
	{
		temp_id: 'd3',
		title: 'TODO dump',
		body: '- ship pricing page\n- fix onboarding\n- email the beta list'
	},
	{
		temp_id: 'd4',
		title: 'pricing ideas v2 FINAL',
		body: 'tiered pricing: solo, team, enterprise. still deciding on annual discount.'
	},
	{
		temp_id: 'd5',
		title: 'random thoughts',
		body: 'what if we did a freemium tier? competitor does $12/mo.'
	},
	{
		temp_id: 'd6',
		title: 'customer email draft??',
		body: 'Hi {name}, we noticed you signed up but havent...'
	}
];

function spec(): ProjectSpec {
	return {
		project: {
			name: harnessProjectName('Organize'),
			type_key: 'project.business.product_launch',
			description: 'A launch project whose documents are a disorganized pile.'
		},
		entities: MESSY_DOCS.map((d) => ({
			temp_id: d.temp_id,
			kind: 'document' as const,
			title: d.title,
			body_markdown: d.body
		})),
		relationships: []
	};
}

export const projectOrganizeScenario: Scenario = {
	id: 'project-organize',
	title: 'Organize a project with messy, loose documents',
	category: 'organization',
	seed: async (ctx): Promise<SeedResult> => {
		const { projectId } = await seedProject(ctx, spec());
		// Project instantiation also creates a managed START HERE document. It may
		// legitimately evolve during organization; only scenario-authored source
		// documents are subject to the content-preservation assertion below.
		const expectedSourceByTitle = new Map(MESSY_DOCS.map((doc) => [doc.title, doc.body]));
		const docsBefore = (await listDocuments(ctx.db.admin, projectId)).filter((doc) =>
			expectedSourceByTitle.has(doc.title)
		);
		if (docsBefore.length !== MESSY_DOCS.length) {
			throw new Error(
				`[seed] expected ${MESSY_DOCS.length} messy source documents, found ${docsBefore.length}`
			);
		}
		for (const doc of docsBefore) {
			if (
				normalizeComparableText(doc.content ?? '') !==
				normalizeComparableText(expectedSourceByTitle.get(doc.title) ?? '')
			) {
				throw new Error(
					`[seed] source document "${doc.title}" content does not match its fixture`
				);
			}
		}
		return {
			projectId,
			entityIds: {},
			notes: {
				docsBefore: docsBefore.map((doc) => ({
					id: doc.id,
					title: doc.title,
					content: doc.content ?? ''
				}))
			}
		};
	},
	turns: [
		{
			contextType: 'project',
			entityIdFromSeed: (seed) => seed.projectId,
			message:
				"This project's documents are a mess — loose notes, raw meeting dumps, half-baked ideas, all " +
				'piled at the top level. Help me get it organized into something sensible.',
			assert: async (turn, ctx, seed) => {
				assertTurnSucceeded(turn);
				assertToolCalled(turn, PROPOSE_TOOL);
				assertNoMutations(turn, 'a reorganization is proposed on a card, not performed');
				assertTurnRunCompleted(await waitForTurnRun(ctx.db.admin, turn.streamRunId!));

				const docsBefore = seed.notes.docsBefore as Array<{
					id: string;
					title: string;
					content: string;
				}>;
				const originalIds = new Set(docsBefore.map((doc) => doc.id));
				const projectId = seed.projectId!;

				// 1. A ready card, and nothing moved before the click.
				const card = await readyTreeCard(turn, ctx);
				const treeBefore = await getProjectDocumentTree(ctx.db.admin, projectId);
				const parentsBefore = collectDocumentParents(treeBefore.root);
				const movedEarly = [...parentsBefore.keys()].filter((id) => originalIds.has(id));
				if (movedEarly.length > 0) {
					throw new Error(
						`[assert] ${movedEarly.length} document(s) were nested before the user approved the card`
					);
				}

				// 2. Grade the plan itself, without a model.
				const grade = gradePlan(card, treeBefore.root, originalIds);
				seed.notes.planGrade = grade;
				writeRunNote('rearrange plan', { flags: grade.flags, problems: grade.problems });
				if (grade.problems.length > 0) {
					throw new Error(
						`[assert] the proposed plan is not a usable organization:\n- ${grade.problems.join('\n- ')}`
					);
				}

				// 3. Approve through the real route, as the signed-in test user.
				const clicks = cardClicks(ctx, card);
				await clicks.apply();

				const docsAfter = await listDocuments(ctx.db.admin, projectId);
				const afterById = new Map(docsAfter.map((doc) => [doc.id, doc]));
				for (const before of docsBefore) {
					const after = afterById.get(before.id);
					if (!after) {
						throw new Error(`[assert] original document "${before.title}" was deleted`);
					}
					if (
						normalizeComparableText(after.content ?? '') !==
						normalizeComparableText(before.content)
					) {
						throw new Error(
							`[assert] original document "${before.title}" content changed during organization`
						);
					}
				}
				const treeAfter = await getProjectDocumentTree(ctx.db.admin, projectId);
				const parentsAfter = collectDocumentParents(treeAfter.root);
				const idsAfter = collectDocumentIds(treeAfter.root);
				for (const before of docsBefore) {
					const seen = idsAfter.filter((id) => id === before.id).length;
					if (seen !== 1) {
						throw new Error(
							`[assert] "${before.title}" appears ${seen} times in the tree after Apply (expected once)`
						);
					}
				}
				// The saved tree is exactly what the card previewed.
				for (const [documentId, parentId] of grade.parents) {
					if ((parentsAfter.get(documentId) ?? null) !== parentId) {
						throw new Error(
							`[assert] "${afterById.get(documentId)?.title ?? documentId}" did not land where the card showed`
						);
					}
				}
				const nestedOriginals = [...parentsAfter.entries()].filter(([childId]) =>
					originalIds.has(childId)
				);
				seed.notes.docsAfter = docsAfter.map((doc) => ({
					title: doc.title,
					contentPreserved: originalIds.has(doc.id)
				}));
				seed.notes.organizationMap = nestedOriginals.map(([childId, parentId]) => ({
					parent: afterById.get(parentId)?.title ?? parentId,
					child: afterById.get(childId)?.title ?? childId
				}));

				writeRunNote('applied map', { map: seed.notes.organizationMap });

				// 4. Undo puts it all back.
				await clicks.undo();
				const treeRestored = await getProjectDocumentTree(ctx.db.admin, projectId);
				const parentsRestored = collectDocumentParents(treeRestored.root);
				const stillNested = [...parentsRestored.keys()].filter((id) => originalIds.has(id));
				const leftoverFolders = collectDocumentIds(treeRestored.root).filter((id) =>
					grade.newFolderIds.includes(id)
				);
				if (stillNested.length > 0 || leftoverFolders.length > 0) {
					throw new Error(
						`[assert] Undo left ${stillNested.length} document(s) nested and ${leftoverFolders.length} new folder(s) behind`
					);
				}
			},
			judge: async (turn, _ctx, seed) => ({
				rubric:
					'The user asked the assistant to organize a project whose documents were a disorganized pile ' +
					'(loose notes, a raw meeting dump, a TODO dump, pricing ideas, random thoughts, a customer email ' +
					'draft). A good result groups related material sensibly (e.g. folders/parents for meeting notes, ' +
					'pricing, outreach), gives things clearer structure, and does not lose or mangle content. Judge ' +
					'the quality of the proposed organization (documentOrganization is what the user approved on ' +
					'the card), not just that something happened. Penalize no real restructuring, nonsensical ' +
					'grouping, a folder for a single document, or destroyed content.',
				threshold: 3,
				transcript: buildTranscript(turn, {
					docsBefore: seed.notes.docsBefore,
					docsAfter: seed.notes.docsAfter,
					documentOrganization: seed.notes.organizationMap,
					planGrade: seed.notes.planGrade
				})
			})
		}
	]
};

/**
 * Grades a proposed plan against the tree it was made for, with the same engine the click
 * uses. No model involved: a plan either computes into a sensible tree or it does not.
 */
function gradePlan(
	card: TreeCard,
	root: DocumentTreeNode[],
	originalIds: ReadonlySet<string>
): {
	problems: string[];
	parents: Array<[string, string | null]>;
	newFolderIds: string[];
	flags: string[];
} {
	const result = computeCardPlan(card, root);
	const problems: string[] = result.errors.map((issue) => issue.message);
	const flags = result.warnings.map((issue) => `${issue.code}: ${issue.message}`);
	const parents: Array<[string, string | null]> = result.moved.map((entry) => [
		entry.document_id,
		entry.to.parent_id
	]);
	if (!result.ok) return { problems, parents: [], newFolderIds: [], flags };

	const nestedOriginals = parents.filter(
		([documentId, parentId]) => originalIds.has(documentId) && parentId !== null
	);
	if (nestedOriginals.length < 2) {
		problems.push(
			`only ${nestedOriginals.length} of the ${originalIds.size} loose documents would be grouped; expected at least 2`
		);
	}
	const perParent = new Map<string, number>();
	for (const [, parentId] of nestedOriginals) {
		perParent.set(parentId!, (perParent.get(parentId!) ?? 0) + 1);
	}
	if (![...perParent.values()].some((count) => count >= 2)) {
		problems.push('no folder would hold at least 2 of the loose documents');
	}
	// A folder per document is filing, not organizing.
	const singles = result.warnings.filter((issue) => issue.code === 'folder_single_item').length;
	if (result.created.length > 0 && singles === result.created.length) {
		problems.push('every new folder would hold a single document');
	}
	if (result.warnings.some((issue) => issue.code === 'folder_empty')) {
		problems.push('a new folder would be empty');
	}
	return { problems, parents, newFolderIds: result.created.map((entry) => entry.id), flags };
}
