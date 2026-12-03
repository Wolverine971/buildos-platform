// packages/shared-agent-ops/src/ontology/doc-tree-plan.test.ts
//
// What a person would notice if this broke: a document vanishes or shows up twice after a
// rearrange, a folder swallows itself, a pinned folder moves, public links change, undo puts
// things back in the wrong place, or a bad plan half-applies.
import { describe, expect, it } from 'vitest';
import type { DocTreeNode } from './onto-api';
import {
	DOC_TREE_PLAN_LIMITS,
	buildInverseDocTreePlan,
	captureDocTreePlanBasis,
	computeDocTreePlan,
	detectDocTreePlanConflicts,
	planForCurrentTree,
	planWithoutConflicts,
	verifyDocTreeIntegrity,
	type DocTreePlan,
	type DocTreePlanOptions
} from './doc-tree-plan';
import {
	allIds,
	clone,
	deepFreeze,
	expected,
	find,
	folderId,
	outline,
	parentMap,
	put,
	render,
	take
} from './doc-tree-plan.test-helpers';

const run = (root: DocTreeNode[], plan: DocTreePlan, options: Partial<DocTreePlanOptions> = {}) =>
	computeDocTreePlan(deepFreeze(root), plan, { folderId, ...options });

const codes = (issues: Array<{ code: string }>) => issues.map((issue) => issue.code);

// A synthetic project shaped like a real one: a shared folder, a start doc, three folders
// (one nested), a doc that has a child, loose docs at the top, and one hidden archived entry
// the planner never sees.
const project = () =>
	outline(`
		shared
		start
		marketing
		  launch-emails
		  content-strategy
		  seo-tracker
		instructors
		  questionnaire
		  long-form-template
		  dossier-phil
		  dossier-jon
		  dossier-matt
		  portraits-guide
		  bio-followups
		ideas
		  page-outline
		  webinars
		  instagram
		    archived-index
		    idea-1
		    idea-2
		course-schedule
		  closing-notes
		thinking-log
		gear-forms
		app-features
		work-update
		class-schedule-2027
	`);
const projectOptions = (root: DocTreeNode[]): Partial<DocTreePlanOptions> => ({
	liveDocumentIds: new Set(allIds(root).filter((id) => id !== 'archived-index')),
	pinnedDocumentIds: new Set(['shared']),
	sharedFolderId: 'shared'
});

describe('computeDocTreePlan: a realistic reorganization', () => {
	const plan: DocTreePlan = {
		folders: [
			{ ref: 'sops', title: 'Playbooks & SOPs', parent_id: 'shared' },
			{ ref: 'class', title: 'Class delivery', parent_ref: 'sops' },
			{ ref: 'onboard', title: 'Instructor onboarding', parent_ref: 'sops' },
			{ ref: 'gear', title: 'Gear & partner orders', parent_ref: 'sops' },
			{ ref: 'sched', title: 'Class schedules & events', top_level: true },
			{ ref: 'app', title: 'Product & app', top_level: true }
		],
		placements: [
			{ document_id: 'course-schedule', parent_ref: 'class' },
			{ document_id: 'closing-notes', parent_ref: 'class' },
			{ document_id: 'questionnaire', parent_ref: 'onboard' },
			{ document_id: 'long-form-template', parent_ref: 'onboard' },
			{ document_id: 'portraits-guide', parent_ref: 'onboard' },
			{ document_id: 'gear-forms', parent_ref: 'gear' },
			{ document_id: 'class-schedule-2027', parent_ref: 'sched' },
			{ document_id: 'app-features', parent_ref: 'app' }
		]
	};

	it('builds six folders (three nested) and moves eight documents in one step', () => {
		const root = project();
		const result = run(root, plan, projectOptions(root));

		expect(result.errors).toEqual([]);
		expect(result.ok).toBe(true);
		expect(render(result.root)).toBe(
			expected(`
				shared
				  new-sops
				    new-class
				      course-schedule
				      closing-notes
				    new-onboard
				      questionnaire
				      long-form-template
				      portraits-guide
				    new-gear
				      gear-forms
				start
				marketing
				  launch-emails
				  content-strategy
				  seo-tracker
				instructors
				  dossier-phil
				  dossier-jon
				  dossier-matt
				  bio-followups
				ideas
				  page-outline
				  webinars
				  instagram
				    archived-index
				    idea-1
				    idea-2
				thinking-log
				work-update
				new-sched
				  class-schedule-2027
				new-app
				  app-features
			`)
		);
		expect(result.created.map((entry) => entry.ref)).toEqual([
			'sops',
			'class',
			'onboard',
			'gear',
			'sched',
			'app'
		]);
		expect(result.moved).toHaveLength(8);
	});

	it('keeps documents in the order the plan lists them, not reversed', () => {
		const root = project();
		const result = run(root, plan, projectOptions(root));
		expect(find(result.root, 'new-onboard').children?.map((node) => node.id)).toEqual([
			'questionnaire',
			'long-form-template',
			'portraits-guide'
		]);
	});

	it('keeps the hidden archived entry exactly where it was', () => {
		const root = project();
		const result = run(root, plan, projectOptions(root));
		expect(parentMap(result.root).get('archived-index')).toBe('instagram');
		expect(find(result.root, 'instagram').children?.[0]?.id).toBe('archived-index');
	});

	it('flags single-item folders and documents that become shared with sub-projects', () => {
		const root = project();
		const result = run(root, plan, projectOptions(root));
		expect(codes(result.warnings)).toEqual([
			'folder_single_item',
			'folder_single_item',
			'folder_single_item',
			'becomes_shared'
		]);
		expect(
			result.warnings.filter((w) => w.code === 'folder_single_item').map((w) => w.ref)
		).toEqual(['gear', 'sched', 'app']);
		expect(result.warnings.at(-1)?.message).toContain(
			'6 documents would start showing in every sub-project'
		);
	});

	it('passes the independent integrity check', () => {
		const root = project();
		const result = run(root, plan, projectOptions(root));
		expect(
			verifyDocTreeIntegrity(root, result.root, {
				createdIds: result.created.map((entry) => entry.id)
			})
		).toEqual([]);
	});

	it('undo puts every document back in its original slot and removes the folders', () => {
		const root = project();
		const options = projectOptions(root);
		const forward = run(root, plan, options);
		const back = run(forward.root, buildInverseDocTreePlan(forward), options);
		expect(back.errors).toEqual([]);
		expect(render(back.root)).toBe(render(root));
		expect(back.root).toEqual(root);
		expect(back.removed).toHaveLength(6);
	});

	it('replaying the same plan on its own result changes nothing (double click, retry)', () => {
		const root = project();
		const options = projectOptions(root);
		const first = run(root, plan, options);
		const second = run(first.root, plan, {
			...options,
			liveDocumentIds: new Set(allIds(first.root).filter((id) => id !== 'archived-index'))
		});
		expect(second.ok).toBe(true);
		expect(second.created).toEqual([]);
		expect(second.moved).toEqual([]);
		expect(render(second.root)).toBe(render(first.root));
	});
});

describe('computeDocTreePlan: rules a person relies on', () => {
	it('does not modify the tree it was given', () => {
		const root = project();
		const snapshot = clone(root);
		run(root, { placements: [{ document_id: 'gear-forms', parent_id: 'marketing' }] });
		expect(root).toEqual(snapshot);
	});

	it('moves a folder with everything inside it', () => {
		const result = run(project(), {
			placements: [{ document_id: 'ideas', parent_id: 'marketing' }]
		});
		expect(render(find(result.root, 'ideas').children ?? [])).toBe(
			expected(`
				page-outline
				webinars
				instagram
				  archived-index
				  idea-1
				  idea-2
			`)
		);
		expect(parentMap(result.root).get('ideas')).toBe('marketing');
	});

	it('honors an explicit position and clamps one past the end', () => {
		const result = run(project(), {
			placements: [
				{ document_id: 'gear-forms', parent_id: 'marketing', position: 0 },
				{ document_id: 'app-features', parent_id: 'marketing', position: 99 }
			]
		});
		expect(find(result.root, 'marketing').children?.map((node) => node.id)).toEqual([
			'gear-forms',
			'launch-emails',
			'content-strategy',
			'seo-tracker',
			'app-features'
		]);
	});

	it('reorders within one folder', () => {
		const result = run(project(), {
			placements: [{ document_id: 'seo-tracker', parent_id: 'marketing', position: 0 }]
		});
		expect(find(result.root, 'marketing').children?.map((node) => node.id)).toEqual([
			'seo-tracker',
			'launch-emails',
			'content-strategy'
		]);
		expect(find(result.root, 'marketing').children?.map((node) => node.order)).toEqual([
			0, 1, 2
		]);
	});

	it('treats "put it where it already is" as no change, without shuffling it to the end', () => {
		const result = run(project(), {
			placements: [
				{ document_id: 'launch-emails', parent_id: 'marketing' },
				{ document_id: 'gear-forms', parent_id: 'marketing' }
			]
		});
		expect(result.unchanged).toEqual(['launch-emails']);
		expect(find(result.root, 'marketing').children?.map((node) => node.id)).toEqual([
			'launch-emails',
			'content-strategy',
			'seo-tracker',
			'gear-forms'
		]);
	});

	it('applies placements in order, so "lift the child out, then put the parent under it" works', () => {
		const result = run(project(), {
			placements: [
				{ document_id: 'closing-notes', top_level: true },
				{ document_id: 'course-schedule', parent_id: 'closing-notes' }
			]
		});
		expect(result.ok).toBe(true);
		expect(parentMap(result.root).get('course-schedule')).toBe('closing-notes');
		expect(parentMap(result.root).get('closing-notes')).toBe(null);
	});

	it('swaps the contents of two folders', () => {
		const root = outline(`
			a
			  a1
			  a2
			b
			  b1
			  b2
		`);
		const result = run(root, {
			placements: [
				{ document_id: 'a1', parent_id: 'b' },
				{ document_id: 'a2', parent_id: 'b' },
				{ document_id: 'b1', parent_id: 'a' },
				{ document_id: 'b2', parent_id: 'a' }
			]
		});
		expect(render(result.root)).toBe(
			expected(`
				a
				  b1
				  b2
				b
				  a1
				  a2
			`)
		);
	});

	it('accepts folders listed child-first', () => {
		const result = run(project(), {
			folders: [
				{ ref: 'inner', title: 'Inner', parent_ref: 'outer' },
				{ ref: 'outer', title: 'Outer', top_level: true }
			],
			placements: [{ document_id: 'gear-forms', parent_ref: 'inner' }]
		});
		expect(result.ok).toBe(true);
		expect(parentMap(result.root).get('new-inner')).toBe('new-outer');
		expect(parentMap(result.root).get('gear-forms')).toBe('new-inner');
	});

	it('leaves stored titles, descriptions and public-page fields of moved documents untouched', () => {
		const root = project();
		const gear = find(root, 'gear-forms');
		gear.is_public = true;
		gear.public_slug = 'gear';
		gear.public_url_path = '/p/someone/gear';
		gear.public_status = 'live';
		const result = run(root, {
			placements: [{ document_id: 'gear-forms', parent_id: 'marketing' }]
		});
		const { order: _o, ...moved } = find(result.root, 'gear-forms');
		const { order: _p, ...original } = gear;
		expect(moved).toEqual(original);
	});

	it('does not renumber sibling lists the plan never touched', () => {
		const root = project();
		// Older trees can carry gaps in `order`. A plan that does not touch the list keeps them.
		find(root, 'instructors').children?.forEach((node, index) => (node.order = index * 10));
		const result = run(root, {
			placements: [{ document_id: 'gear-forms', parent_id: 'marketing' }]
		});
		expect(find(result.root, 'instructors').children?.map((node) => node.order)).toEqual([
			0, 10, 20, 30, 40, 50, 60
		]);
		expect(result.root.map((node) => node.order)).toEqual(result.root.map((_, index) => index));
	});
});

describe('computeDocTreePlan: bad plans are refused whole', () => {
	const refuse = (plan: DocTreePlan, options?: Partial<DocTreePlanOptions>) => {
		const root = project();
		const result = run(root, plan, options ?? projectOptions(root));
		expect(result.ok).toBe(false);
		expect(result.root).toBe(root); // the very same object: nothing was built
		expect(result.created).toEqual([]);
		expect(result.moved).toEqual([]);
		return result;
	};

	it('a document placed in two folders (the mistake in the reviewed chat plan)', () => {
		const result = refuse({
			folders: [
				{ ref: 'class', title: 'Class delivery', top_level: true },
				{ ref: 'sched', title: 'Class schedules', top_level: true }
			],
			placements: [
				{ document_id: 'course-schedule', parent_ref: 'class' },
				{ document_id: 'course-schedule', parent_ref: 'sched' }
			]
		});
		expect(codes(result.errors)).toEqual(['document_placed_twice']);
		expect(result.errors[0]?.message).toContain('"Title of course-schedule" is placed twice');
	});

	it('a folder moved inside itself or its own contents', () => {
		expect(
			codes(refuse({ placements: [{ document_id: 'ideas', parent_id: 'instagram' }] }).errors)
		).toEqual(['inside_itself']);
		expect(
			codes(refuse({ placements: [{ document_id: 'ideas', parent_id: 'ideas' }] }).errors)
		).toEqual(['inside_itself']);
	});

	it('a folder moved inside itself by way of a new folder', () => {
		const result = refuse({
			folders: [{ ref: 'sub', title: 'Sub', parent_id: 'instagram' }],
			placements: [{ document_id: 'ideas', parent_ref: 'sub' }]
		});
		expect(codes(result.errors)).toEqual(['inside_itself']);
	});

	it('the pinned shared folder, or anything that contains it', () => {
		const root = project();
		put(root, take(root, 'shared'), 'marketing');
		const options = projectOptions(root);
		const direct = run(
			root,
			{ placements: [{ document_id: 'shared', top_level: true }] },
			options
		);
		const viaParent = run(
			root,
			{ placements: [{ document_id: 'marketing', parent_id: 'ideas' }] },
			options
		);
		expect(codes(direct.errors)).toEqual(['document_pinned']);
		expect(codes(viaParent.errors)).toEqual(['document_pinned']);
		expect(viaParent.errors[0]?.message).toContain('contains a pinned document');
	});

	it('an id that is not in this project, and the hidden archived entry', () => {
		const result = refuse({
			placements: [
				{ document_id: 'no-such-doc', parent_id: 'marketing' },
				{ document_id: 'archived-index', parent_id: 'marketing' },
				{ document_id: 'gear-forms', parent_id: 'archived-index' },
				{ document_id: 'app-features', parent_id: 'also-missing' }
			]
		});
		expect(codes(result.errors)).toEqual([
			'document_not_found',
			'document_not_found',
			'parent_not_found',
			'parent_not_found'
		]);
	});

	it('a placement that does not say where it goes, or says two places', () => {
		const result = refuse({
			placements: [
				{ document_id: 'gear-forms' },
				{ document_id: 'app-features', parent_id: 'marketing', top_level: true },
				{ document_id: 'work-update', parent_id: 'marketing', parent_ref: 'x' }
			]
		});
		expect(codes(result.errors)).toEqual([
			'target_unclear',
			'target_unclear',
			'target_unclear'
		]);
	});

	it('folder problems: bad ref, repeated ref, blank title, unknown parent, loops', () => {
		const result = refuse({
			folders: [
				{ ref: 'has space', title: 'A', top_level: true },
				{ ref: 'dup', title: 'B', top_level: true },
				{ ref: 'dup', title: 'C', top_level: true },
				{ ref: 'blank', title: '   ', top_level: true },
				{ ref: 'lost', title: 'D', parent_ref: 'nowhere' },
				{ ref: 'self', title: 'E', parent_ref: 'self' },
				{ ref: 'x', title: 'F', parent_ref: 'y' },
				{ ref: 'y', title: 'G', parent_ref: 'x' }
			]
		});
		expect(codes(result.errors).sort()).toEqual(
			[
				'folder_ref_invalid',
				'folder_ref_duplicate',
				'folder_title_invalid',
				'parent_not_found',
				'folder_parent_loop',
				'folder_parent_loop'
			].sort()
		);
	});

	it('positions that are not whole numbers of zero or more', () => {
		const result = refuse({
			placements: [
				{ document_id: 'gear-forms', parent_id: 'marketing', position: -1 },
				{ document_id: 'app-features', parent_id: 'marketing', position: 1.5 }
			]
		});
		expect(codes(result.errors)).toEqual(['position_invalid', 'position_invalid']);
	});

	it('an empty plan and a plan over the size limit', () => {
		expect(codes(refuse({}).errors)).toEqual(['plan_empty']);
		const folders = Array.from({ length: DOC_TREE_PLAN_LIMITS.maxFolders + 1 }, (_, i) => ({
			ref: `f${i}`,
			title: `F${i}`,
			top_level: true as const
		}));
		expect(codes(refuse({ folders }).errors)).toEqual(['too_many_changes']);
	});

	it('a plan that would nest deeper than the limit', () => {
		const chain = Array.from({ length: DOC_TREE_PLAN_LIMITS.maxDepth }, (_, i) => ({
			ref: `level${i}`,
			title: `Level ${i}`,
			...(i === 0 ? { top_level: true as const } : { parent_ref: `level${i - 1}` })
		}));
		const result = refuse({
			folders: chain,
			placements: [
				{
					document_id: 'gear-forms',
					parent_ref: `level${DOC_TREE_PLAN_LIMITS.maxDepth - 1}`
				}
			]
		});
		expect(codes(result.errors)).toEqual(['too_deep']);
	});

	it('reports every problem at once, so one round of fixes is enough', () => {
		const result = refuse({
			folders: [{ ref: 'ok', title: 'Fine', top_level: true }],
			placements: [
				{ document_id: 'gear-forms', parent_ref: 'ok' },
				{ document_id: 'gear-forms', parent_ref: 'ok' },
				{ document_id: 'shared', parent_ref: 'ok' },
				{ document_id: 'ghost', parent_ref: 'ok' }
			]
		});
		expect(codes(result.errors)).toEqual([
			'document_placed_twice',
			'document_pinned',
			'document_not_found'
		]);
	});

	it('never throws on malformed input from a model', () => {
		const junk = [
			{ folders: 'nope', placements: 7 },
			{ folders: [null, 3, {}], placements: [null, 'x', {}, { document_id: 9 }] },
			{ placements: [{ document_id: 'gear-forms', parent_id: 12, position: 'first' }] },
			{ removals: [null, {}, { document_id: 4 }] }
		] as unknown as DocTreePlan[];
		for (const plan of junk) {
			const root = project();
			expect(() => run(root, plan)).not.toThrow();
		}
	});
});

describe('computeDocTreePlan: quality flags', () => {
	it('warns about an empty new folder and a title that already exists', () => {
		const result = run(project(), {
			folders: [
				{ ref: 'empty', title: 'Nothing here', top_level: true },
				{ ref: 'twin', title: 'title of marketing', top_level: true }
			],
			placements: [
				{ document_id: 'gear-forms', parent_ref: 'twin' },
				{ document_id: 'app-features', parent_ref: 'twin' }
			]
		});
		expect(result.ok).toBe(true);
		expect(codes(result.warnings)).toEqual(['folder_empty', 'folder_title_taken']);
		expect(result.warnings[1]?.document_id).toBe('marketing');
	});
});

describe('complex structures', () => {
	it('sorts 300 loose documents into 12 folders, two levels deep, losing none', () => {
		const lines = Array.from({ length: 300 }, (_, i) => `doc-${i}`);
		const root = outline(lines.join('\n'));
		const groups = Array.from({ length: 12 }, (_, g) => `g${g}`);
		const plan: DocTreePlan = {
			folders: [
				{ ref: 'left', title: 'Left half', top_level: true },
				{ ref: 'right', title: 'Right half', top_level: true },
				...groups.map((ref, g) => ({
					ref,
					title: `Group ${g}`,
					parent_ref: g < 6 ? 'left' : 'right'
				}))
			],
			placements: lines.map((id, i) => ({ document_id: id, parent_ref: `g${i % 12}` }))
		};
		const result = run(root, plan);
		expect(result.ok).toBe(true);
		expect(result.root.map((node) => node.id)).toEqual(['new-left', 'new-right']);
		expect(new Set(allIds(result.root)).size).toBe(300 + 14);
		expect(
			find(result.root, 'new-g5')
				.children?.map((node) => node.id)
				.slice(0, 3)
		).toEqual(['doc-5', 'doc-17', 'doc-29']);
		expect(
			verifyDocTreeIntegrity(root, result.root, {
				createdIds: result.created.map((e) => e.id)
			})
		).toEqual([]);
		const back = run(result.root, buildInverseDocTreePlan(result));
		expect(back.root).toEqual(root);
	});

	it('flattens a ten-level chain to the top level and can undo it', () => {
		const depth = 10;
		const root = outline(
			Array.from({ length: depth }, (_, i) => `${'  '.repeat(i)}level-${i}`).join('\n')
		);
		// Deepest first, so each parent is a leaf by the time it is lifted.
		const plan: DocTreePlan = {
			placements: Array.from({ length: depth - 1 }, (_, i) => ({
				document_id: `level-${depth - 1 - i}`,
				top_level: true as const
			}))
		};
		const result = run(root, plan);
		expect(result.ok).toBe(true);
		expect(result.root).toHaveLength(depth);
		expect(result.root.every((node) => !node.children)).toBe(true);
		expect(run(result.root, buildInverseDocTreePlan(result)).root).toEqual(root);
	});

	it('moves a mid-level branch sideways and rebuilds the folders above it', () => {
		const root = outline(`
			company
			  engineering
			    backend
			      api-spec
			      db-notes
			    frontend
			      design-tokens
			  sales
			    pricing
			    decks
			      q3-deck
			archive
		`);
		const result = run(root, {
			folders: [
				{ ref: 'product', title: 'Product', parent_id: 'company', position: 0 },
				{ ref: 'specs', title: 'Specs', parent_ref: 'product' }
			],
			placements: [
				{ document_id: 'backend', parent_ref: 'product' },
				{ document_id: 'api-spec', parent_ref: 'specs' },
				{ document_id: 'design-tokens', parent_ref: 'specs' },
				{ document_id: 'frontend', parent_id: 'archive' },
				{ document_id: 'decks', parent_id: 'company' },
				{ document_id: 'engineering', parent_id: 'archive' }
			]
		});
		expect(result.errors).toEqual([]);
		expect(render(result.root)).toBe(
			expected(`
				company
				  new-product
				    new-specs
				      api-spec
				      design-tokens
				    backend
				      db-notes
				  sales
				    pricing
				  decks
				    q3-deck
				archive
				  frontend
				  engineering
			`)
		);
		expect(run(result.root, buildInverseDocTreePlan(result)).root).toEqual(root);
	});
});

describe('undo when the tree changed in between', () => {
	it('keeps a created folder someone has since put a document in, and says so', () => {
		const root = project();
		const forward = run(root, {
			folders: [{ ref: 'how', title: 'How we do things', top_level: true }],
			placements: [
				{ document_id: 'gear-forms', parent_ref: 'how' },
				{ document_id: 'portraits-guide', parent_ref: 'how' }
			]
		});
		const later = clone(forward.root);
		put(later, { id: 'phils-new-doc', order: 0, title: 'Phil wrote this' }, 'new-how');
		put(later, take(later, 'work-update'), 'marketing');

		const back = run(later, buildInverseDocTreePlan(forward));
		expect(back.ok).toBe(true);
		expect(parentMap(back.root).get('gear-forms')).toBe(null);
		expect(parentMap(back.root).get('portraits-guide')).toBe('instructors');
		// Phil's two changes survive the undo.
		expect(parentMap(back.root).get('phils-new-doc')).toBe('new-how');
		expect(parentMap(back.root).get('work-update')).toBe('marketing');
		expect(back.removed).toEqual([]);
		expect(codes(back.warnings)).toEqual(['removal_skipped']);
		expect(back.warnings[0]?.message).toContain('was kept because it now holds 1 item');
	});
});

describe('detectDocTreePlanConflicts', () => {
	const plan: DocTreePlan = {
		folders: [{ ref: 'how', title: 'How we do things', top_level: true }],
		placements: [
			{ document_id: 'gear-forms', parent_ref: 'how' },
			{ document_id: 'portraits-guide', parent_ref: 'how' },
			{ document_id: 'webinars', parent_id: 'marketing' }
		]
	};
	const setup = () => {
		const root = project();
		return { root, basis: captureDocTreePlanBasis(root, 7, plan) };
	};

	it('records where each planned document sat', () => {
		expect(setup().basis).toEqual({
			version: 7,
			parents: { 'gear-forms': null, 'portraits-guide': 'instructors', webinars: 'ideas' }
		});
	});

	it('is quiet when nothing changed', () => {
		const { root, basis } = setup();
		expect(detectDocTreePlanConflicts(basis, root, plan)).toEqual([]);
	});

	it('is quiet for unrelated changes: new documents, other moves, reordering', () => {
		const { root, basis } = setup();
		put(root, { id: 'brand-new', order: 0 }, 'marketing');
		put(root, take(root, 'work-update'), 'ideas');
		find(root, 'instructors').children?.reverse();
		expect(detectDocTreePlanConflicts(basis, root, plan)).toEqual([]);
	});

	it('is quiet when a destination folder itself was moved: the document still goes into it', () => {
		const { root, basis } = setup();
		put(root, take(root, 'marketing'), 'ideas');
		expect(detectDocTreePlanConflicts(basis, root, plan)).toEqual([]);
	});

	it('is quiet when someone already moved the document to where the plan wants it', () => {
		const { root, basis } = setup();
		put(root, take(root, 'webinars'), 'marketing');
		expect(detectDocTreePlanConflicts(basis, root, plan)).toEqual([]);
	});

	it('flags a planned document someone else moved', () => {
		const { root, basis } = setup();
		put(root, take(root, 'portraits-guide'), 'marketing');
		const conflicts = detectDocTreePlanConflicts(basis, root, plan);
		expect(conflicts).toEqual([
			{
				code: 'document_moved',
				document_id: 'portraits-guide',
				current_parent_id: 'marketing',
				message:
					'"Title of portraits-guide" was moved to "Title of marketing" after this plan was drawn up.'
			}
		]);
	});

	it('flags a planned document that was archived (still in the stored tree, no longer live)', () => {
		const { root, basis } = setup();
		const live = new Set(allIds(root).filter((id) => id !== 'gear-forms'));
		expect(codes(detectDocTreePlanConflicts(basis, root, plan, live))).toEqual([
			'document_gone'
		]);
	});

	it('flags a planned document that was deleted, and a destination folder that is gone', () => {
		const { root, basis } = setup();
		take(root, 'gear-forms');
		take(root, 'marketing');
		expect(codes(detectDocTreePlanConflicts(basis, root, plan))).toEqual([
			'document_gone',
			'parent_gone'
		]);
	});
});

describe('verifyDocTreeIntegrity: the alarm', () => {
	const before = () => project();
	// These tests damage a tree by hand, which also leaves gaps in sibling numbering. Each one
	// looks at the alarm it is about; numbering has its own test at the end.
	const alarms = (after: DocTreeNode[], expectedIds?: { createdIds?: string[] }) =>
		verifyDocTreeIntegrity(before(), after, expectedIds).filter(
			(v) => v.code !== 'order_not_sequential'
		);

	it('is quiet for a correct result', () => {
		const root = before();
		const result = run(root, {
			placements: [{ document_id: 'gear-forms', parent_id: 'marketing' }]
		});
		expect(verifyDocTreeIntegrity(root, result.root)).toEqual([]);
	});

	it('catches a lost document', () => {
		const after = before();
		take(after, 'dossier-jon');
		expect(alarms(after)).toEqual([
			{
				code: 'document_lost',
				document_id: 'dossier-jon',
				message: 'Document dossier-jon is missing from the new tree.'
			}
		]);
	});

	it('catches a lost branch: every document under it is reported', () => {
		const after = before();
		take(after, 'ideas');
		expect(
			alarms(after)
				.map((v) => v.document_id)
				.sort()
		).toEqual(
			[
				'archived-index',
				'idea-1',
				'idea-2',
				'ideas',
				'instagram',
				'page-outline',
				'webinars'
			].sort()
		);
	});

	it('catches a duplicated document', () => {
		const after = before();
		put(after, clone(find(after, 'gear-forms')), 'marketing');
		expect(codes(alarms(after))).toEqual(['document_duplicated']);
	});

	it('catches a document that appears from nowhere, and a promised folder that is missing', () => {
		const after = before();
		put(after, { id: 'stowaway', order: 99 }, null);
		expect(codes(alarms(after, { createdIds: ['new-how'] })).sort()).toEqual([
			'document_lost',
			'document_unexpected'
		]);
	});

	it('catches altered public-page fields on a moved document', () => {
		const after = before();
		find(after, 'gear-forms').public_status = 'live';
		expect(codes(verifyDocTreeIntegrity(before(), after))).toEqual(['cached_fields_changed']);
	});

	it('catches bad numbering in a list that changed', () => {
		const after = before();
		const marketing = find(after, 'marketing');
		marketing.children = [...(marketing.children ?? []), take(after, 'gear-forms')];
		// gear-forms keeps its old top-level order (9) in slot 3.
		expect(codes(verifyDocTreeIntegrity(before(), after))).toContain('order_not_sequential');
	});
});

describe('planWithoutConflicts ("Apply the rest")', () => {
	const plan: DocTreePlan = {
		folders: [
			{ ref: 'how', title: 'How we do things', top_level: true },
			{ ref: 'gear', title: 'Gear', parent_ref: 'how' }
		],
		placements: [
			{ document_id: 'gear-forms', parent_ref: 'gear' },
			{ document_id: 'portraits-guide', parent_ref: 'how' },
			{ document_id: 'webinars', parent_id: 'marketing' }
		]
	};

	it('leaves a document a teammate moved where they put it and applies everything else', () => {
		const root = project();
		const basis = captureDocTreePlanBasis(root, 1, plan);
		put(root, take(root, 'portraits-guide'), 'ideas');
		const rest = planWithoutConflicts(plan, detectDocTreePlanConflicts(basis, root, plan));
		const result = run(root, rest);

		expect(result.ok).toBe(true);
		expect(parentMap(result.root).get('portraits-guide')).toBe('ideas'); // untouched
		expect(parentMap(result.root).get('gear-forms')).toBe('new-gear');
		expect(parentMap(result.root).get('webinars')).toBe('marketing');
	});

	it('does not create a folder that would end up with nothing in it', () => {
		const root = project();
		const basis = captureDocTreePlanBasis(root, 1, plan);
		take(root, 'gear-forms'); // deleted meanwhile
		const rest = planWithoutConflicts(plan, detectDocTreePlanConflicts(basis, root, plan));

		expect(rest.folders?.map((folder) => folder.ref)).toEqual(['how']);
		expect(run(root, rest).warnings.map((w) => w.code)).not.toContain('folder_empty');
	});

	it('drops everything aimed at a folder that is gone', () => {
		const root = project();
		const basis = captureDocTreePlanBasis(root, 1, plan);
		const marketing = take(root, 'marketing');
		for (const child of marketing.children ?? []) root.push(child);
		const rest = planWithoutConflicts(plan, detectDocTreePlanConflicts(basis, root, plan));

		expect(rest.placements?.map((p) => p.document_id)).toEqual([
			'gear-forms',
			'portraits-guide'
		]);
		expect(run(root, rest).ok).toBe(true);
	});

	it('leaves an empty plan when every placement conflicts', () => {
		const root = project();
		const basis = captureDocTreePlanBasis(root, 1, plan);
		for (const id of ['gear-forms', 'portraits-guide', 'webinars']) take(root, id);
		const rest = planWithoutConflicts(plan, detectDocTreePlanConflicts(basis, root, plan));
		expect(rest).toEqual({});
	});
});

describe('planForCurrentTree (best-effort undo)', () => {
	it('skips documents that are gone or whose old folder is gone, and undoes the rest', () => {
		const root = project();
		const forward = run(root, {
			folders: [{ ref: 'how', title: 'How we do things', top_level: true }],
			placements: [
				{ document_id: 'gear-forms', parent_ref: 'how' },
				{ document_id: 'portraits-guide', parent_ref: 'how' },
				{ document_id: 'webinars', parent_ref: 'how' }
			]
		});
		const later = clone(forward.root);
		take(later, 'gear-forms'); // deleted since
		const ideas = take(later, 'ideas'); // webinars' old folder was dissolved
		for (const child of ideas.children ?? []) later.push(child);

		const { plan: undoPlan, skipped } = planForCurrentTree(
			buildInverseDocTreePlan(forward),
			later
		);
		const back = run(later, undoPlan);

		expect(skipped.sort()).toEqual(['gear-forms', 'webinars']);
		expect(back.ok).toBe(true);
		expect(parentMap(back.root).get('portraits-guide')).toBe('instructors');
		expect(parentMap(back.root).get('webinars')).toBe('new-how'); // left where it is
		expect(back.warnings.map((w) => w.code)).toEqual(['removal_skipped']); // folder still in use
	});
});

describe('a document that cannot be placed says why', () => {
	it('tells an unlinked document apart from an archived one and from an unknown id', () => {
		const root = project();
		const live = new Set(allIds(root));
		live.delete('webinars'); // archived, still in the tree
		live.add('loose-draft'); // live, but not placed in the tree
		const result = computeDocTreePlan(
			root,
			{
				placements: [
					{ document_id: 'loose-draft', parent_id: 'marketing' },
					{ document_id: 'webinars', parent_id: 'marketing' },
					{ document_id: 'no-such-doc', parent_id: 'marketing' }
				]
			},
			{ folderId, liveDocumentIds: live }
		);
		expect(result.ok).toBe(false);
		const [unlinked, archived, unknown] = result.errors.map((issue) => issue.message);
		expect(unlinked).toContain('not placed in the tree yet');
		expect(unlinked).toContain('move_document_in_tree');
		expect(archived).toContain('is archived');
		expect(unknown).toContain("not a document in this project's tree");
	});
});
