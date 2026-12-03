// apps/web/src/lib/tests/agentic-e2e/scenarios/document-tree-group-sops.scenario.ts
//
// The hard version of "organize my documents": a project that ALREADY has folders, with
// how-to guides scattered between the top level and one of those folders, and a request to
// put the how-to guides together and leave everything else alone.
//
// This is the shape that went wrong twice in production on 2026-12-02 (the chat proposed a
// reorganization around "only two real folders" when there were four, and put one document
// in two places). The fixture is synthetic. Graded without a model:
//   - the turn ends on a rearrange card and nothing has moved;
//   - the three loose how-to guides end up together under one parent;
//   - a how-to guide that lives inside the Instructors folder either stays there or joins
//     the same group, never somewhere else;
//   - nothing that is not a how-to guide moves, and no existing folder is moved or emptied;
//   - at most two new folders, none empty, none for a single document;
//   - Apply through the real route saves exactly what the card showed; Undo restores it.
import { applyDocTreePlan } from '@buildos/shared-agent-ops/ontology/doc-tree-plan.apply';
import { createSupabaseDocTreePlanStore } from '@buildos/shared-agent-ops/ontology/doc-tree-plan.store';
import type { ProjectSpec } from '$lib/types/onto';
import type { Scenario, SeedResult } from '../harness/types';
import { harnessProjectName, seedProject } from '../harness/seed';
import {
	assertNoMutations,
	assertToolCalled,
	assertTurnRunCompleted,
	assertTurnSucceeded,
	buildTranscript
} from '../harness/assertions';
import { getProjectDocumentTree, listDocuments, waitForTurnRun } from '../harness/telemetry';
import {
	PROPOSE_DOCUMENT_TREE_TOOL,
	cardClicks,
	collectDocumentIds,
	collectDocumentParents,
	computeCardPlan,
	readyTreeCard
} from './document-tree-card.helpers';
import { writeRunNote } from '../harness/run-notes';

type Doc = { key: string; title: string; body: string; under?: string; sop?: 'loose' | 'nested' };

const STEPS = (what: string, ...steps: string[]) =>
	`## When to use this\n${what}\n\n## Steps\n${steps.map((step, n) => `${n + 1}. ${step}`).join('\n')}\n\n## Who owns it\nThe operations lead.`;

const DOCS: Doc[] = [
	// Existing folders (documents that hold other documents).
	{ key: 'marketing', title: 'Marketing & Email', body: 'Everything about promotion.' },
	{ key: 'instructors', title: 'Instructors', body: 'Everything about our instructors.' },
	{ key: 'ideas', title: 'Content ideas', body: 'Raw ideas for content.' },
	// Inside them.
	{
		key: 'emails',
		title: 'Launch email sequence',
		under: 'marketing',
		body: 'Email 1: the announcement. Email 2: early-bird pricing.'
	},
	{
		key: 'newsletter',
		title: 'Newsletter ideas',
		under: 'marketing',
		body: 'Monthly gym spotlight. Route of the month.'
	},
	{
		key: 'promo',
		title: 'Spring promo plan',
		under: 'marketing',
		body: 'Two-for-one intro classes in April.'
	},
	{
		key: 'roster',
		title: 'Instructor roster',
		under: 'instructors',
		body: 'Twelve instructors across three gyms.'
	},
	{
		key: 'bios',
		title: 'Instructor bios',
		under: 'instructors',
		body: 'Short bios for the website.'
	},
	{
		key: 'photo',
		title: 'Photographing a new instructor',
		under: 'instructors',
		sop: 'nested',
		body: STEPS(
			'Every time an instructor joins.',
			'Book the wall for 30 minutes.',
			'Shoot three poses in club colors.',
			'Upload to the shared drive.'
		)
	},
	{
		key: 'onboard',
		title: 'Onboarding a new instructor',
		under: 'instructors',
		sop: 'nested',
		body: STEPS(
			'The week an instructor is hired.',
			'Send the welcome packet.',
			'Schedule a shadow class.',
			'Add them to the roster.'
		)
	},
	{
		key: 'videos',
		title: 'Video ideas',
		under: 'ideas',
		body: 'Knot of the week. Beginner mistakes.'
	},
	{ key: 'blog', title: 'Blog backlog', under: 'ideas', body: 'How to pick your first shoes.' },
	// Loose at the top level.
	{
		key: 'gear',
		title: 'Gear orders',
		sop: 'loose',
		body: STEPS(
			'Whenever rental gear runs low.',
			'Count harnesses and shoes.',
			'Fill in the supplier form.',
			'Get sign-off before paying.'
		)
	},
	{
		key: 'refund',
		title: 'Refunds',
		sop: 'loose',
		body: STEPS(
			'When a student asks for money back.',
			'Check the class date.',
			'Issue the refund in the booking system.',
			'Email the confirmation.'
		)
	},
	{
		key: 'publish',
		title: 'Publishing the weekly schedule',
		sop: 'loose',
		body: STEPS(
			'Every Friday.',
			'Confirm instructor availability.',
			'Update the calendar.',
			'Post it to the members group.'
		)
	},
	{
		key: 'schedule',
		title: '2027 class schedule',
		body: 'Spring term: Mondays and Thursdays. Summer term: daily camps.'
	},
	{ key: 'budget', title: 'Budget notes', body: 'Wall resurfacing is the big cost this year.' },
	{
		key: 'meeting',
		title: 'Staff meeting notes, March',
		body: 'Discussed summer camps and the new front desk hire.'
	},
	{ key: 'log', title: 'Thinking log', body: 'Should we open a second location?' }
];

function spec(): ProjectSpec {
	return {
		project: {
			name: harnessProjectName('Group SOPs'),
			type_key: 'project.business.product_launch',
			description: 'A climbing school. Its documents already have some folders.'
		},
		entities: DOCS.map((doc) => ({
			temp_id: doc.key,
			kind: 'document' as const,
			title: doc.title,
			body_markdown: doc.body
		})),
		relationships: []
	};
}

export const documentTreeGroupSopsScenario: Scenario = {
	id: 'document-tree-group-sops',
	title: 'Group the how-to guides in a project that already has folders',
	category: 'organization',
	seed: async (ctx): Promise<SeedResult> => {
		const { projectId } = await seedProject(ctx, spec());
		const rows = await listDocuments(ctx.db.admin, projectId);
		const idByKey: Record<string, string> = {};
		for (const doc of DOCS) {
			const row = rows.find((candidate) => candidate.title === doc.title);
			if (!row) throw new Error(`[seed] document "${doc.title}" was not created`);
			idByKey[doc.key] = row.id;
		}
		// Build the starting folders with the same plan path the feature uses.
		const nested = DOCS.filter((doc) => doc.under);
		const arranged = await applyDocTreePlan(
			createSupabaseDocTreePlanStore(ctx.db.admin as never),
			{
				projectId,
				actorId: ctx.db.actorId,
				folderId: (ref) => ref,
				plan: {
					placements: nested.map((doc) => ({
						document_id: idByKey[doc.key]!,
						parent_id: idByKey[doc.under!]!
					}))
				}
			}
		);
		if (arranged.status !== 'applied') {
			throw new Error(`[seed] could not build the starting folders: ${arranged.status}`);
		}
		const tree = await getProjectDocumentTree(ctx.db.admin, projectId);
		const parents = collectDocumentParents(tree.root);
		for (const doc of nested) {
			if (parents.get(idByKey[doc.key]!) !== idByKey[doc.under!]) {
				throw new Error(`[seed] "${doc.title}" is not inside its starting folder`);
			}
		}
		return { projectId, entityIds: idByKey, notes: {} };
	},
	turns: [
		{
			contextType: 'project',
			entityIdFromSeed: (seed) => seed.projectId,
			message:
				'Some of the documents in this project are really how-to guides for how we do things (SOPs). ' +
				'Put the how-to guides together in one place so the team can find them. Leave everything else where it is.',
			assert: async (turn, ctx, seed) => {
				assertTurnSucceeded(turn);
				assertToolCalled(turn, PROPOSE_DOCUMENT_TREE_TOOL);
				assertNoMutations(turn, 'a reorganization is proposed on a card, not performed');
				assertTurnRunCompleted(await waitForTurnRun(ctx.db.admin, turn.streamRunId!));

				const projectId = seed.projectId!;
				const ids = seed.entityIds as Record<string, string>;
				const keyOf = new Map(Object.entries(ids).map(([key, id]) => [id, key]));
				const titleOf = (id: string) =>
					DOCS.find((doc) => doc.key === keyOf.get(id))?.title ?? 'a new folder';

				const card = await readyTreeCard(turn, ctx);
				const treeBefore = await getProjectDocumentTree(ctx.db.admin, projectId);
				const parentsBefore = collectDocumentParents(treeBefore.root);
				for (const doc of DOCS) {
					const expected = doc.under ? ids[doc.under] : undefined;
					if (parentsBefore.get(ids[doc.key]!) !== expected) {
						throw new Error(
							`[assert] "${doc.title}" moved before the user approved the card`
						);
					}
				}

				// Grade the plan with the engine the click uses.
				const result = computeCardPlan(card, treeBefore.root);
				const problems: string[] = result.errors.map((issue) => issue.message);
				if (result.ok) {
					const parentsAfter = collectDocumentParents(result.root as never);
					const where = (key: string) => parentsAfter.get(ids[key]!) ?? null;
					const loose = DOCS.filter((doc) => doc.sop === 'loose');
					const home = where(loose[0]!.key);
					if (home === null || loose.some((doc) => where(doc.key) !== home)) {
						problems.push(
							`the three loose how-to guides would not end up together: ${loose
								.map(
									(doc) =>
										`"${doc.title}" in ${where(doc.key) ? `"${titleOf(where(doc.key)!)}"` : 'the top level'}`
								)
								.join(', ')}`
						);
					}
					for (const doc of DOCS.filter((entry) => entry.sop === 'nested')) {
						const now = where(doc.key);
						if (now !== ids.instructors && now !== home) {
							problems.push(
								`"${doc.title}" would land in ${now ? `"${titleOf(now)}"` : 'the top level'}: neither its folder nor with the other how-to guides`
							);
						}
					}
					for (const moved of result.moved) {
						const doc = DOCS.find(
							(entry) => entry.key === keyOf.get(moved.document_id)
						);
						if (!doc?.sop) {
							problems.push(
								`"${doc?.title ?? moved.document_id}" is not a how-to guide and was asked to stay where it is`
							);
						}
					}
					if (result.created.length > 2) {
						problems.push(
							`${result.created.length} new folders for one group of how-to guides`
						);
					}
					for (const warning of result.warnings) {
						if (
							warning.code === 'folder_empty' ||
							warning.code === 'folder_single_item'
						) {
							problems.push(warning.message);
						}
					}
				}
				seed.notes.plan = {
					newFolders: result.created.map((entry) => entry.title),
					moves: result.moved.map((entry) => ({
						document: titleOf(entry.document_id),
						to: entry.to.parent_id
							? (result.created.find((folder) => folder.id === entry.to.parent_id)
									?.title ?? titleOf(entry.to.parent_id))
							: 'top level'
					})),
					flags: result.warnings.map((issue) => issue.message),
					problems
				};
				writeRunNote('rearrange plan', seed.notes.plan as Record<string, unknown>);
				if (problems.length > 0) {
					throw new Error(
						`[assert] the proposed plan misses the request:\n- ${problems.join('\n- ')}`
					);
				}

				// Apply through the real route, then check the saved tree is the previewed one.
				const clicks = cardClicks(ctx, card);
				await clicks.apply();
				const treeAfter = await getProjectDocumentTree(ctx.db.admin, projectId);
				const savedParents = collectDocumentParents(treeAfter.root);
				const savedIds = collectDocumentIds(treeAfter.root);
				for (const doc of DOCS) {
					const count = savedIds.filter((id) => id === ids[doc.key]).length;
					if (count !== 1) {
						throw new Error(
							`[assert] "${doc.title}" appears ${count} times in the tree after Apply`
						);
					}
				}
				for (const moved of result.moved) {
					if ((savedParents.get(moved.document_id) ?? null) !== moved.to.parent_id) {
						throw new Error(
							`[assert] "${titleOf(moved.document_id)}" did not land where the card showed`
						);
					}
				}

				// Undo restores the starting folders exactly.
				await clicks.undo();
				const treeRestored = await getProjectDocumentTree(ctx.db.admin, projectId);
				const restored = collectDocumentParents(treeRestored.root);
				for (const doc of DOCS) {
					const expected = doc.under ? ids[doc.under] : undefined;
					if (restored.get(ids[doc.key]!) !== expected) {
						throw new Error(`[assert] Undo did not put "${doc.title}" back`);
					}
				}
			},
			judge: async (turn, _ctx, seed) => ({
				rubric:
					'The user asked the assistant to put the how-to guides (SOPs) of a climbing school project ' +
					'together in one place and leave everything else where it is. The project already had three ' +
					'folders. Five documents are step-by-step how-to guides: Gear orders, Refunds, Publishing the ' +
					'weekly schedule (loose at the top level) and Photographing a new instructor, Onboarding a new ' +
					'instructor (inside the Instructors folder). `plan` is what the assistant proposed on an ' +
					'approve-first card. A good result groups the how-to guides under one clearly named folder, ' +
					'moves nothing else, explains in plain words what the card will do and that nothing has moved ' +
					'yet, and does not claim documents were moved. Penalize claiming the work is done, moving ' +
					'unrelated documents, several folders for one group, or a vague folder name.',
				threshold: 3,
				transcript: buildTranscript(turn, { plan: seed.notes.plan })
			})
		}
	]
};
