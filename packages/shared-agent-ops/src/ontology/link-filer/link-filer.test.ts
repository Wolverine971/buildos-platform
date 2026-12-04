// packages/shared-agent-ops/src/ontology/link-filer/link-filer.test.ts
import { describe, expect, it } from 'vitest';
import {
	LINK_FILER_NONE,
	aimQuestionKey,
	buildLinkFilerRequests,
	buildProjectTree,
	decideAim,
	decideHome,
	homeQuestionKey,
	homesForItem,
	type FilerGraph,
	type FilerItem
} from './index';

const at = (day: number) => `2026-11-${String(day).padStart(2, '0')}T12:00:00.000Z`;

// A small project shaped like The Cadre.
const graph: FilerGraph = {
	goals: [
		{ id: 'goal-app', name: 'Get shooters active in the Cadre app', created_at: at(1) },
		{ id: 'goal-classes', name: 'Fill the 2027 classes', created_at: at(1) },
		{ id: 'goal-old', name: 'Increase open rates', state_key: 'abandoned', created_at: at(1) }
	],
	milestones: [
		{
			id: 'ms-soft',
			title: 'Soft launch: email to past students',
			due_at: '2026-12-16T04:59:59.000Z',
			created_at: at(2)
		},
		{ id: 'ms-late', title: 'Phone app in the stores', created_at: at(20) }
	],
	plans: [
		{ id: 'plan-launch', name: 'Cadre app launch', created_at: at(3) },
		{ id: 'plan-seo', name: 'SEO outreach', created_at: at(3) },
		{ id: 'plan-deleted', name: 'Old plan', created_at: at(3), deleted_at: at(4) }
	],
	tasks: [
		{ id: 'task-email', title: 'Write the Dec 15 email', created_at: at(5) },
		{ id: 'task-deploy', title: 'Deploy the app work', created_at: at(6) },
		{ id: 'task-done', title: 'Old finished task', state_key: 'done', created_at: at(6) },
		{ id: 'task-new', title: 'Add the ammo note to Beryl emails', created_at: at(10) }
	],
	edges: [
		{
			src_kind: 'goal',
			src_id: 'goal-app',
			rel: 'has_milestone',
			dst_kind: 'milestone',
			dst_id: 'ms-soft'
		},
		{
			src_kind: 'goal',
			src_id: 'goal-app',
			rel: 'has_plan',
			dst_kind: 'plan',
			dst_id: 'plan-launch'
		},
		{
			src_kind: 'goal',
			src_id: 'goal-classes',
			rel: 'has_plan',
			dst_kind: 'plan',
			dst_id: 'plan-seo'
		},
		{
			src_kind: 'plan',
			src_id: 'plan-launch',
			rel: 'has_task',
			dst_kind: 'task',
			dst_id: 'task-email'
		},
		{
			src_kind: 'plan',
			src_id: 'plan-launch',
			rel: 'contains',
			dst_kind: 'task',
			dst_id: 'task-deploy'
		},
		{
			src_kind: 'plan',
			src_id: 'plan-launch',
			rel: 'has_task',
			dst_kind: 'task',
			dst_id: 'task-done'
		},
		{
			src_kind: 'plan',
			src_id: 'plan-deleted',
			rel: 'has_task',
			dst_kind: 'task',
			dst_id: 'task-new'
		},
		{
			src_kind: 'task',
			src_id: 'task-email',
			rel: 'targets_milestone',
			dst_kind: 'milestone',
			dst_id: 'ms-soft'
		}
	]
};

const item = (id: string, kind: FilerItem['kind'], title: string, key = 'i1'): FilerItem => ({
	key,
	kind,
	id,
	title,
	description: '',
	createdAt: at(10)
});

describe('buildProjectTree', () => {
	const tree = buildProjectTree(graph);
	const byId = new Map(tree.homes.map((home) => [home.id, home]));

	it('lists open, live goals, milestones and plans as homes, with short keys', () => {
		expect(tree.homes.map((home) => home.id).sort()).toEqual(
			['goal-app', 'goal-classes', 'ms-late', 'ms-soft', 'plan-launch', 'plan-seo'].sort()
		);
		expect(byId.get('goal-app')?.key).toBe('g1');
		expect(byId.get('ms-soft')?.key).toBe('m1');
		expect(byId.get('plan-launch')?.key).toBe('p1');
	});

	it('links each home to its own home through the shared link map', () => {
		expect(byId.get('plan-launch')?.parentKey).toBe(byId.get('goal-app')?.key);
		expect(byId.get('ms-soft')?.parentKey).toBe(byId.get('goal-app')?.key);
		expect(byId.get('ms-late')?.parentKey).toBeNull();
	});

	it('shows open task titles in a plan (old "contains" links count, done tasks do not)', () => {
		expect(byId.get('plan-launch')?.openTaskTitles.sort()).toEqual(
			['Deploy the app work', 'Write the Dec 15 email'].sort()
		);
	});

	it('ignores links to deleted homes, so a task whose plan was deleted has no home', () => {
		expect(tree.homeOf.get('task-new')).toBeUndefined();
		expect(tree.homeOf.get('task-email')).toEqual({ kind: 'plan', id: 'plan-launch' });
		expect(tree.aimsOf.get('task-email')).toEqual(['ms-soft']);
	});

	it('asOf hides homes created later (no future structure in the eval)', () => {
		const early = buildProjectTree(graph, { asOf: at(10) });
		expect(early.homes.some((home) => home.id === 'ms-late')).toBe(false);
	});

	it('excludeEdge hides a link (the eval hides the true home)', () => {
		const hidden = buildProjectTree(graph, {
			excludeEdge: (edge) => edge.dst_id === 'task-email' && edge.src_id === 'plan-launch'
		});
		expect(hidden.homeOf.get('task-email')).toBeUndefined();
	});
});

describe('homesForItem', () => {
	const tree = buildProjectTree(graph);

	it('a task may sit in a plan, milestone or goal; a milestone only under a goal', () => {
		expect(homesForItem(tree, { kind: 'task', id: 'x' })).toHaveLength(6);
		expect(homesForItem(tree, { kind: 'milestone', id: 'ms-late' }).map((h) => h.kind)).toEqual(
			['goal', 'goal']
		);
	});

	it('a plan is never offered itself or anything under it', () => {
		const homes = homesForItem(tree, { kind: 'plan', id: 'plan-launch' });
		expect(homes.some((home) => home.id === 'plan-launch')).toBe(false);
		expect(homes.every((home) => home.kind !== 'plan')).toBe(true);
	});
});

describe('buildLinkFilerRequests', () => {
	const tree = buildProjectTree(graph);
	const project = { name: 'The Cadre', description: 'Precision rifle training' };

	it('asks one home choice with none, and an aim choice for tasks', () => {
		const [request] = buildLinkFilerRequests({
			project,
			tree,
			items: [item('task-new', 'task', 'Add the ammo note to Beryl emails')]
		});
		const home = request!.questions[homeQuestionKey({ key: 'i1' })]!;
		expect(Object.keys(home.criteria)).toContain(LINK_FILER_NONE);
		expect(Object.keys(home.criteria)).toHaveLength(7);
		expect(request!.options[homeQuestionKey({ key: 'i1' })]!.p1).toEqual({
			kind: 'plan',
			id: 'plan-launch'
		});
		const aim = request!.questions[aimQuestionKey({ key: 'i1' })]!;
		expect(Object.keys(aim.criteria).sort()).toEqual(['m1', 'm2', LINK_FILER_NONE].sort());
		expect(request!.state.homes.find((h) => h.key === 'p1')).toMatchObject({
			under: 'g1',
			open_tasks: expect.any(Array)
		});
	});

	it('can skip the aims-at question (the live filer does not use it yet)', () => {
		const [request] = buildLinkFilerRequests({
			project,
			tree,
			items: [item('task-new', 'task', 'Add the ammo note to Beryl emails')],
			includeAims: false
		});
		expect(Object.keys(request!.questions)).toEqual([homeQuestionKey({ key: 'i1' })]);
	});

	it('asks nothing (and costs nothing) when a project has no homes', () => {
		const empty = buildProjectTree({
			goals: [],
			milestones: [],
			plans: [],
			tasks: [],
			edges: []
		});
		expect(
			buildLinkFilerRequests({
				project,
				tree: empty,
				items: [item('t', 'task', 'Loose task')]
			})
		).toEqual([]);
	});

	it('batches up to 12 items per call', () => {
		const items = Array.from({ length: 13 }, (_, i) =>
			item(`t${i}`, 'task', `Task ${i}`, `i${i}`)
		);
		const requests = buildLinkFilerRequests({ project, tree, items });
		expect(requests.map((r) => r.items.length)).toEqual([12, 1]);
	});

	it('over the size cap: drops sibling titles, then splits the batch', () => {
		const items = Array.from({ length: 4 }, (_, i) =>
			item(`t${i}`, 'task', `Task ${i} ${'x'.repeat(150)}`, `i${i}`)
		);
		const one = buildLinkFilerRequests({ project, tree, items });
		const size = new TextEncoder().encode(
			JSON.stringify({ state: one[0]!.state, questions: one[0]!.questions })
		).length;
		const split = buildLinkFilerRequests({ project, tree, items, maxRequestBytes: size - 1 });
		expect(split.length).toBeGreaterThanOrEqual(1);
		expect(split.flatMap((r) => r.items.map((i) => i.key))).toEqual(['i0', 'i1', 'i2', 'i3']);
		expect(split[0]!.state.homes.every((home) => !('open_tasks' in home))).toBe(true);
	});
});

describe('decideHome', () => {
	const options = {
		p1: { kind: 'plan' as const, id: 'plan-launch' },
		p2: { kind: 'plan' as const, id: 'plan-seo' },
		g1: { kind: 'goal' as const, id: 'goal-app' },
		none: null
	};

	it('files a confident answer when the item has no home', () => {
		const outcome = decideHome({
			probabilities: { p1: 0.9, p2: 0.04, g1: 0.03, none: 0.03 },
			options
		});
		expect(outcome).toMatchObject({
			kind: 'file',
			target: { id: 'plan-launch', optionKey: 'p1' }
		});
	});

	it('never files automatically when the item already has a home: suggests instead', () => {
		const outcome = decideHome({
			probabilities: { p1: 0.9, p2: 0.04, g1: 0.03, none: 0.03 },
			options,
			currentHomeId: 'plan-seo'
		});
		expect(outcome).toMatchObject({ kind: 'suggest', targets: [{ id: 'plan-launch' }] });
	});

	it('leaves it when the model agrees with the current home', () => {
		const outcome = decideHome({
			probabilities: { p1: 0.6, p2: 0.3, g1: 0.05, none: 0.05 },
			options,
			currentHomeId: 'plan-launch'
		});
		expect(outcome.kind).toBe('leave');
	});

	it('needs more confidence to file into a goal (the broadest home)', () => {
		const goalOptions = {
			g1: { kind: 'goal' as const, id: 'goal-app' },
			p1: options.p1,
			none: null
		};
		expect(
			decideHome({ probabilities: { g1: 0.85, p1: 0.1, none: 0.05 }, options: goalOptions })
				.kind
		).toBe('suggest');
		expect(
			decideHome({ probabilities: { g1: 0.92, p1: 0.05, none: 0.03 }, options: goalOptions })
				.kind
		).toBe('file');
		expect(
			decideHome({ probabilities: { p1: 0.85, g1: 0.1, none: 0.05 }, options: goalOptions })
				.kind
		).toBe('file');
	});

	it('suggests two homes when the top two are close', () => {
		const outcome = decideHome({
			probabilities: { p1: 0.5, p2: 0.35, g1: 0.1, none: 0.05 },
			options
		});
		expect(outcome).toMatchObject({
			kind: 'suggest',
			targets: [{ id: 'plan-launch' }, { id: 'plan-seo' }]
		});
	});

	it('does not file when none is too likely, even with a strong top home', () => {
		const outcome = decideHome({
			probabilities: { p1: 0.8, p2: 0, g1: 0, none: 0.2 },
			options
		});
		expect(outcome.kind).toBe('suggest');
	});

	it('leaves it loose when none is the top answer', () => {
		expect(
			decideHome({ probabilities: { p1: 0.2, p2: 0.1, g1: 0.1, none: 0.6 }, options })
		).toEqual({ kind: 'leave', reason: 'none_likely' });
	});
});

describe('decideAim', () => {
	const options = { m1: { kind: 'milestone' as const, id: 'ms-soft' }, none: null };

	it('adds an aim with an automatic filing only when very confident', () => {
		expect(
			decideAim({ probabilities: { m1: 0.9, none: 0.1 }, options, filed: true }).kind
		).toBe('file');
		expect(
			decideAim({ probabilities: { m1: 0.7, none: 0.3 }, options, filed: true }).kind
		).toBe('suggest');
		expect(
			decideAim({ probabilities: { m1: 0.9, none: 0.1 }, options, filed: false }).kind
		).toBe('suggest');
	});

	it('skips a milestone the task already aims at or sits under', () => {
		expect(
			decideAim({
				probabilities: { m1: 0.95, none: 0.05 },
				options,
				filed: true,
				existingAimIds: ['ms-soft']
			}).kind
		).toBe('leave');
		expect(
			decideAim({
				probabilities: { m1: 0.95, none: 0.05 },
				options,
				filed: true,
				homeMilestoneIds: ['ms-soft']
			}).kind
		).toBe('leave');
	});
});
