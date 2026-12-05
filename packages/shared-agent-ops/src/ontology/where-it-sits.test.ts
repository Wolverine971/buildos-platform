// packages/shared-agent-ops/src/ontology/where-it-sits.test.ts
import { describe, expect, it, vi } from 'vitest';
import type { LinkInput } from './link-meaning';
import {
	folderChainFrom,
	homeChainFrom,
	resolveWhereItSits,
	whereLine,
	type PlaceStep,
	type SupabaseLike
} from './where-it-sits';

type Row = Record<string, unknown>;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// Projects
const PARENT = id(1);
const SUB = id(2);
const SOLO = id(3);
const WORKSPACE = id(4);
const GONE_PROJECT = id(5);
// Work in SUB
const GOAL = id(10);
const MILESTONE = id(11);
const LONE_MILESTONE = id(12);
const PLAN = id(13);
const PLAN_B = id(14);
const TASK = id(20);
const TASK_TWO_HOMES = id(21);
const TASK_IN_LONE_MILESTONE = id(22);
const TASK_LOOSE = id(23);
const TASK_DELETED = id(24);
const TASK_IN_GONE_PROJECT = id(25);
const TASK_TANGLED = id(26);
const RISK = id(30);
const REQUIREMENT = id(31);
// Work in SOLO
const SOLO_GOAL = id(40);
const SOLO_TASK = id(41);
// Documents in SUB
const FOLDER_OUTER = id(50);
const FOLDER_INNER = id(51);
const DOC_DEEP = id(52);
const DOC_ROOT = id(53);
const DOC_UNFILED = id(54);
// Events
const EVENT_WITH_TASK = id(60);
const EVENT_PERSONAL = id(61);
// People
const USER = id(70);
const OTHER_USER = id(71);
const ACTOR = id(72);
// Knowledge and briefs
const ENTRY_MINE = id(80);
const ENTRY_THEIRS = id(81);
const ENTRY_PUBLIC = id(82);
const ENTRY_MERGED = id(83);
const BRIEF_MINE = id(90);
const BRIEF_THEIRS = id(91);
const UNKNOWN = id(999);

let edgeCount = 0;
const edge = (
	src_kind: string,
	src_id: string,
	rel: string,
	dst_kind: string,
	dst_id: string,
	project_id = SUB
): Row => ({
	id: id(1000 + edgeCount++),
	project_id,
	src_kind,
	src_id,
	rel,
	dst_kind,
	dst_id
});

function seed(): Record<string, Row[]> {
	edgeCount = 0;
	const live = { deleted_at: null };
	return {
		onto_projects: [
			{ id: PARENT, name: 'The Cadre', kind: 'project', parent_project_id: null, ...live },
			{
				id: SUB,
				name: 'Courses',
				kind: 'project',
				parent_project_id: PARENT,
				doc_structure: {
					version: 1,
					root: [
						{ id: DOC_ROOT, order: 0 },
						{
							id: FOLDER_OUTER,
							order: 1,
							children: [
								{
									id: FOLDER_INNER,
									order: 0,
									children: [{ id: DOC_DEEP, order: 0 }]
								}
							]
						}
					]
				},
				...live
			},
			{ id: SOLO, name: 'Solo', kind: 'project', parent_project_id: null, ...live },
			{
				id: WORKSPACE,
				name: 'Workspace',
				kind: 'workspace',
				parent_project_id: null,
				...live
			},
			{
				id: GONE_PROJECT,
				name: 'Deleted project',
				kind: 'project',
				parent_project_id: null,
				deleted_at: '2026-01-01T00:00:00Z'
			}
		],
		onto_goals: [
			{ id: GOAL, name: 'Launch the course', project_id: SUB, ...live },
			{ id: SOLO_GOAL, name: 'Goal in another project', project_id: SOLO, ...live }
		],
		onto_milestones: [
			{ id: MILESTONE, title: 'Beta by March', project_id: SUB, ...live },
			{ id: LONE_MILESTONE, title: 'Someday', project_id: SUB, ...live }
		],
		onto_plans: [
			{ id: PLAN, name: 'Record lessons', project_id: SUB, ...live },
			{ id: PLAN_B, name: 'Another plan', project_id: SUB, ...live }
		],
		onto_tasks: [
			{ id: TASK, title: 'Record lesson 1', project_id: SUB, ...live },
			{ id: TASK_TWO_HOMES, title: 'Two homes', project_id: SUB, ...live },
			{ id: TASK_IN_LONE_MILESTONE, title: 'In a lone milestone', project_id: SUB, ...live },
			{ id: TASK_LOOSE, title: 'Loose', project_id: SUB, ...live },
			{
				id: TASK_DELETED,
				title: 'Deleted',
				project_id: SUB,
				deleted_at: '2026-01-01T00:00:00Z'
			},
			{ id: TASK_IN_GONE_PROJECT, title: 'Orphan', project_id: GONE_PROJECT, ...live },
			{ id: TASK_TANGLED, title: 'Tangled', project_id: SUB, ...live },
			{ id: SOLO_TASK, title: 'Solo task', project_id: SOLO, ...live }
		],
		onto_documents: [
			{ id: FOLDER_OUTER, title: 'SOPs', project_id: SUB, ...live },
			{ id: FOLDER_INNER, title: 'Onboarding', project_id: SUB, ...live },
			{ id: DOC_DEEP, title: 'Welcome checklist', project_id: SUB, ...live },
			{ id: DOC_ROOT, title: 'Readme', project_id: SUB, ...live },
			{ id: DOC_UNFILED, title: 'Not in the tree', project_id: SUB, ...live }
		],
		onto_risks: [{ id: RISK, title: 'Mic breaks', project_id: SUB, ...live }],
		onto_requirements: [
			{ id: REQUIREMENT, text: 'Must be captioned\nSecond line', project_id: SOLO, ...live }
		],
		onto_events: [
			{
				id: EVENT_WITH_TASK,
				title: 'Recording session',
				project_id: SUB,
				owner_entity_type: 'task',
				owner_entity_id: TASK,
				created_by: ACTOR,
				...live
			},
			{
				id: EVENT_PERSONAL,
				title: 'Dentist',
				project_id: null,
				owner_entity_type: 'standalone',
				owner_entity_id: null,
				created_by: ACTOR,
				...live
			}
		],
		onto_edges: [
			// Old and new link names on purpose: only interpretLink can read all of these.
			edge('goal', GOAL, 'has', 'milestone', MILESTONE),
			edge('milestone', MILESTONE, 'has_plan', 'plan', PLAN),
			edge('task', TASK, 'belongs_to_plan', 'plan', PLAN),
			// Two homes: a goal and two plans. The plan with the lowest id must win every time.
			edge('goal', GOAL, 'has_task', 'task', TASK_TWO_HOMES),
			edge('plan', PLAN_B, 'has_task', 'task', TASK_TWO_HOMES),
			edge('plan', PLAN, 'has_task', 'task', TASK_TWO_HOMES),
			edge('milestone', LONE_MILESTONE, 'has_task', 'task', TASK_IN_LONE_MILESTONE),
			edge('task', TASK, 'has_risk', 'risk', RISK),
			// Links pointing both ways between the same two records.
			edge('plan', PLAN_B, 'has_task', 'task', TASK_TANGLED),
			edge('task', TASK_TANGLED, 'has_plan', 'plan', PLAN_B),
			edge('plan', PLAN_B, 'part_of', 'task', TASK_TANGLED),
			// A link that reaches into another project must not lend its title.
			edge('goal', SOLO_GOAL, 'has_task', 'task', TASK_LOOSE),
			// Not a home link at all.
			edge('task', TASK_LOOSE, 'depends_on', 'task', TASK)
		],
		knowledge_entities: [
			{
				id: ENTRY_MINE,
				name: 'Ada',
				scope: 'private',
				status: 'active',
				owner_user_id: USER
			},
			{
				id: ENTRY_THEIRS,
				name: 'Secret',
				scope: 'private',
				status: 'active',
				owner_user_id: OTHER_USER
			},
			{
				id: ENTRY_PUBLIC,
				name: 'Acme',
				scope: 'public',
				status: 'active',
				owner_user_id: null
			},
			{
				id: ENTRY_MERGED,
				name: 'Old Ada',
				scope: 'private',
				status: 'merged',
				owner_user_id: USER
			}
		],
		ontology_daily_briefs: [
			{ id: BRIEF_MINE, brief_date: '2026-12-05', user_id: USER },
			{ id: BRIEF_THEIRS, brief_date: '2026-12-04', user_id: OTHER_USER }
		]
	};
}

type Call = { table: string; columns: string; filters: string[] };

/**
 * In-memory stand-in for the Supabase query builder. It returns only the columns that were
 * selected, so a column the module forgets to ask for shows up as a failing test.
 */
function fakeDb(tables: Record<string, Row[]> = seed(), failTable?: string) {
	const calls: Call[] = [];
	const client: SupabaseLike = {
		from(table: string) {
			const call: Call = { table, columns: '', filters: [] };
			calls.push(call);
			const tests: Array<(row: Row) => boolean> = [];
			let window: [number, number] | null = null;
			let sortBy: string | null = null;
			const builder = {
				select(columns: string) {
					call.columns = columns;
					return builder;
				},
				in(column: string, values: unknown[]) {
					call.filters.push(`${column} in`);
					tests.push((row) => values.includes(row[column]));
					return builder;
				},
				eq(column: string, value: unknown) {
					call.filters.push(`${column} eq`);
					tests.push((row) => row[column] === value);
					return builder;
				},
				is(column: string, value: unknown) {
					call.filters.push(`${column} is ${String(value)}`);
					tests.push((row) => (row[column] ?? null) === value);
					return builder;
				},
				order(column: string) {
					sortBy = column;
					return builder;
				},
				range(from: number, to: number) {
					window = [from, to];
					return builder;
				},
				abortSignal() {
					return builder;
				},
				then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
					if (table === failTable) {
						return Promise.resolve({ data: null, error: { message: 'boom' } }).then(
							resolve,
							reject
						);
					}
					let rows = (tables[table] ?? []).filter((row) =>
						tests.every((test) => test(row))
					);
					if (sortBy) {
						const column = sortBy;
						rows = [...rows].sort((a, b) =>
							String(a[column]).localeCompare(String(b[column]))
						);
					}
					if (window) rows = rows.slice(window[0], window[1] + 1);
					const columns = call.columns.split(',').map((column) => column.trim());
					const data = rows.map((row) =>
						Object.fromEntries(columns.map((column) => [column, row[column] ?? null]))
					);
					return Promise.resolve({ data, error: null }).then(resolve, reject);
				}
			};
			return builder;
		}
	};
	return { client, calls };
}

const titles = (chain: PlaceStep[]) => chain.map((step) => `${step.kind}:${step.title}`);

describe('whereLine', () => {
	it('joins the chain titles with a single right-pointing mark', () => {
		expect(
			whereLine({
				chain: [
					{ kind: 'project', id: PARENT, title: 'The Cadre' },
					{ kind: 'project', id: SUB, title: 'Courses' },
					{ kind: 'goal', id: GOAL, title: 'Launch the course' }
				]
			})
		).toBe('The Cadre › Courses › Launch the course');
	});

	it('gives an empty string for an empty chain', () => {
		expect(whereLine({ chain: [] })).toBe('');
	});
});

describe('homeChainFrom (pure)', () => {
	const link = (
		src_kind: string,
		src_id: string,
		rel: string,
		dst_kind: string,
		dst_id: string
	): LinkInput => ({ src_kind, src_id, rel, dst_kind, dst_id });
	const names = new Map([
		[GOAL, 'Goal'],
		[MILESTONE, 'Milestone'],
		[PLAN, 'Plan'],
		[PLAN_B, 'Plan B'],
		[TASK, 'Task']
	]);

	it('returns the homes outermost first, and leaves out a milestone that sits under a goal', () => {
		const edges = [
			link('goal', GOAL, 'has_milestone', 'milestone', MILESTONE),
			link('milestone', MILESTONE, 'has_plan', 'plan', PLAN),
			link('plan', PLAN, 'has_task', 'task', TASK)
		];
		const chain = homeChainFrom({ edges, titles: names, item: { kind: 'task', id: TASK } });
		expect(titles(chain)).toEqual(['goal:Goal', 'plan:Plan']);
	});

	it('keeps a milestone that has no goal: it is the only home there is', () => {
		const edges = [
			link('milestone', MILESTONE, 'has_plan', 'plan', PLAN),
			link('plan', PLAN, 'has_task', 'task', TASK)
		];
		const chain = homeChainFrom({ edges, titles: names, item: { kind: 'task', id: TASK } });
		expect(titles(chain)).toEqual(['milestone:Milestone', 'plan:Plan']);
	});

	it('shows the goal above a milestone when the item is the milestone', () => {
		const edges = [link('goal', GOAL, 'has', 'milestone', MILESTONE)];
		const chain = homeChainFrom({
			edges,
			titles: names,
			item: { kind: 'milestone', id: MILESTONE }
		});
		expect(titles(chain)).toEqual(['goal:Goal']);
	});

	it('picks one home the same way whatever order the links arrive in', () => {
		const edges = [
			link('goal', GOAL, 'has_task', 'task', TASK),
			link('plan', PLAN_B, 'has_task', 'task', TASK),
			link('plan', PLAN, 'has_task', 'task', TASK)
		];
		const forward = homeChainFrom({ edges, titles: names, item: { kind: 'task', id: TASK } });
		const backward = homeChainFrom({
			edges: [...edges].reverse(),
			titles: names,
			item: { kind: 'task', id: TASK }
		});
		expect(titles(forward)).toEqual(['plan:Plan']);
		expect(backward).toEqual(forward);
	});

	it('skips a home that is gone (no title) and uses the next live one', () => {
		const edges = [
			link('plan', PLAN, 'has_task', 'task', TASK),
			link('goal', GOAL, 'has_task', 'task', TASK)
		];
		const chain = homeChainFrom({
			edges,
			titles: new Map([[GOAL, 'Goal']]),
			item: { kind: 'task', id: TASK }
		});
		expect(titles(chain)).toEqual(['goal:Goal']);
	});

	it('ends on links that point both ways, and ignores links that are not homes', () => {
		const edges = [
			link('plan', PLAN, 'has_task', 'task', TASK),
			link('task', TASK, 'has_plan', 'plan', PLAN),
			link('plan', PLAN, 'part_of', 'task', TASK),
			link('task', TASK, 'has_task', 'task', TASK),
			link('task', TASK, 'depends_on', 'task', id(500))
		];
		const chain = homeChainFrom({ edges, titles: names, item: { kind: 'task', id: TASK } });
		expect(titles(chain)).toEqual(['plan:Plan']);
	});

	it('gives an empty chain for an item with no home', () => {
		expect(
			homeChainFrom({ edges: [], titles: names, item: { kind: 'task', id: TASK } })
		).toEqual([]);
	});
});

describe('folderChainFrom (pure)', () => {
	const docStructure = {
		version: 1,
		root: [
			{ id: DOC_ROOT, order: 0 },
			{
				id: FOLDER_OUTER,
				order: 1,
				children: [{ id: FOLDER_INNER, order: 0, children: [{ id: DOC_DEEP, order: 0 }] }]
			}
		]
	};
	const names = new Map([
		[FOLDER_OUTER, 'SOPs'],
		[FOLDER_INNER, 'Onboarding']
	]);

	it('lists the folders that hold a document, outermost first', () => {
		expect(folderChainFrom({ docStructure, titles: names, documentId: DOC_DEEP })).toEqual([
			{ kind: 'folder', id: FOLDER_OUTER, title: 'SOPs' },
			{ kind: 'folder', id: FOLDER_INNER, title: 'Onboarding' }
		]);
	});

	it('gives nothing for a root document, a document not in the tree, or a broken tree', () => {
		expect(folderChainFrom({ docStructure, titles: names, documentId: DOC_ROOT })).toEqual([]);
		expect(folderChainFrom({ docStructure, titles: names, documentId: DOC_UNFILED })).toEqual(
			[]
		);
		expect(
			folderChainFrom({ docStructure: null, titles: names, documentId: DOC_DEEP })
		).toEqual([]);
		expect(
			folderChainFrom({ docStructure: { root: 'nope' }, titles: names, documentId: DOC_DEEP })
		).toEqual([]);
	});

	it('leaves out a folder whose document is gone', () => {
		const chain = folderChainFrom({
			docStructure,
			titles: new Map([[FOLDER_INNER, 'Onboarding']]),
			documentId: DOC_DEEP
		});
		expect(titles(chain)).toEqual(['folder:Onboarding']);
	});
});

describe('resolveWhereItSits', () => {
	it('resolves a task under plan, milestone and goal in a sub-project', async () => {
		const { client } = fakeDb();
		const place = (await resolveWhereItSits(client, [{ id: TASK, kind: 'task' }])).get(TASK);
		expect(place).toMatchObject({
			kind: 'task',
			id: TASK,
			title: 'Record lesson 1',
			homeProject: { id: SUB, name: 'Courses', parent: { id: PARENT, name: 'The Cadre' } }
		});
		// The milestone sits under a goal, so it reads as a date and is left out (see path()).
		expect(titles(place!.chain)).toEqual([
			'project:The Cadre',
			'project:Courses',
			'goal:Launch the course',
			'plan:Record lessons'
		]);
		expect(whereLine(place!)).toBe('The Cadre › Courses › Launch the course › Record lessons');
	});

	it('resolves a plan and a milestone to their own homes', async () => {
		const { client } = fakeDb();
		const places = await resolveWhereItSits(client, [
			{ id: PLAN, kind: 'plan' },
			{ id: MILESTONE, kind: 'milestone' }
		]);
		// The plan's only home above the milestone is the goal, so the milestone drops out.
		expect(titles(places.get(PLAN)!.chain)).toEqual([
			'project:The Cadre',
			'project:Courses',
			'goal:Launch the course'
		]);
		expect(titles(places.get(MILESTONE)!.chain)).toEqual([
			'project:The Cadre',
			'project:Courses',
			'goal:Launch the course'
		]);
	});

	it('keeps a milestone with no goal in the chain', async () => {
		const { client } = fakeDb();
		const place = (await resolveWhereItSits(client, [{ id: TASK_IN_LONE_MILESTONE }])).get(
			TASK_IN_LONE_MILESTONE
		);
		expect(titles(place!.chain)).toEqual([
			'project:The Cadre',
			'project:Courses',
			'milestone:Someday'
		]);
	});

	it('gives a task with several homes one chain, the same every time', async () => {
		const first = fakeDb();
		const shuffled = seed();
		shuffled.onto_edges = [...shuffled.onto_edges!].reverse().map((row, index) => ({
			...row,
			id: id(2000 + index)
		}));
		const second = fakeDb(shuffled);
		const a = (await resolveWhereItSits(first.client, [{ id: TASK_TWO_HOMES }])).get(
			TASK_TWO_HOMES
		);
		const b = (await resolveWhereItSits(second.client, [{ id: TASK_TWO_HOMES }])).get(
			TASK_TWO_HOMES
		);
		expect(titles(a!.chain)).toEqual([
			'project:The Cadre',
			'project:Courses',
			'goal:Launch the course',
			'plan:Record lessons'
		]);
		expect(b).toEqual(a);
	});

	it('ends on links that point both ways', async () => {
		const { client } = fakeDb();
		const place = (await resolveWhereItSits(client, [{ id: TASK_TANGLED }])).get(TASK_TANGLED);
		expect(titles(place!.chain)).toEqual([
			'project:The Cadre',
			'project:Courses',
			'plan:Another plan'
		]);
	});

	it('never borrows a title through a link into another project', async () => {
		const { client } = fakeDb();
		const place = (await resolveWhereItSits(client, [{ id: TASK_LOOSE }])).get(TASK_LOOSE);
		expect(titles(place!.chain)).toEqual(['project:The Cadre', 'project:Courses']);
	});

	it('resolves a document two folders deep, a root document and one outside the tree', async () => {
		const { client } = fakeDb();
		const places = await resolveWhereItSits(client, [
			{ id: DOC_DEEP, kind: 'document' },
			{ id: DOC_ROOT, kind: 'document' },
			{ id: DOC_UNFILED, kind: 'document' }
		]);
		expect(places.get(DOC_DEEP)!.chain).toEqual([
			{ kind: 'project', id: PARENT, title: 'The Cadre' },
			{ kind: 'project', id: SUB, title: 'Courses' },
			{ kind: 'folder', id: FOLDER_OUTER, title: 'SOPs' },
			{ kind: 'folder', id: FOLDER_INNER, title: 'Onboarding' }
		]);
		expect(titles(places.get(DOC_ROOT)!.chain)).toEqual([
			'project:The Cadre',
			'project:Courses'
		]);
		expect(titles(places.get(DOC_UNFILED)!.chain)).toEqual([
			'project:The Cadre',
			'project:Courses'
		]);
	});

	it('leaves a deleted folder out of a document chain', async () => {
		const tables = seed();
		tables.onto_documents = tables.onto_documents!.map((row) =>
			row.id === FOLDER_OUTER ? { ...row, deleted_at: '2026-01-01T00:00:00Z' } : row
		);
		const { client } = fakeDb(tables);
		const place = (await resolveWhereItSits(client, [{ id: DOC_DEEP }])).get(DOC_DEEP);
		expect(titles(place!.chain)).toEqual([
			'project:The Cadre',
			'project:Courses',
			'folder:Onboarding'
		]);
	});

	it('resolves an event with an owner task and an event with no project', async () => {
		const { client } = fakeDb();
		const places = await resolveWhereItSits(client, [
			{ id: EVENT_WITH_TASK, kind: 'event' },
			{ id: EVENT_PERSONAL, kind: 'event' }
		]);
		expect(places.get(EVENT_WITH_TASK)).toMatchObject({
			kind: 'event',
			title: 'Recording session',
			homeProject: { id: SUB, parent: { id: PARENT } }
		});
		expect(places.get(EVENT_WITH_TASK)!.chain).toEqual([
			{ kind: 'project', id: PARENT, title: 'The Cadre' },
			{ kind: 'project', id: SUB, title: 'Courses' },
			{ kind: 'task', id: TASK, title: 'Record lesson 1' }
		]);
		expect(places.get(EVENT_PERSONAL)).toEqual({
			kind: 'event',
			id: EVENT_PERSONAL,
			title: 'Dentist',
			homeProject: null,
			chain: []
		});
	});

	it('drops the owner task of an event when that task is deleted', async () => {
		const tables = seed();
		tables.onto_tasks = tables.onto_tasks!.map((row) =>
			row.id === TASK ? { ...row, deleted_at: '2026-01-01T00:00:00Z' } : row
		);
		const { client } = fakeDb(tables);
		const place = (await resolveWhereItSits(client, [{ id: EVENT_WITH_TASK }])).get(
			EVENT_WITH_TASK
		);
		expect(titles(place!.chain)).toEqual(['project:The Cadre', 'project:Courses']);
	});

	it('resolves a project, a sub-project and the Workspace', async () => {
		const { client } = fakeDb();
		const places = await resolveWhereItSits(client, [
			{ id: PARENT, kind: 'project' },
			{ id: SUB },
			{ id: WORKSPACE }
		]);
		expect(places.get(PARENT)).toEqual({
			kind: 'project',
			id: PARENT,
			title: 'The Cadre',
			homeProject: { id: PARENT, name: 'The Cadre', parent: null },
			chain: []
		});
		expect(places.get(SUB)).toEqual({
			kind: 'project',
			id: SUB,
			title: 'Courses',
			homeProject: { id: SUB, name: 'Courses', parent: { id: PARENT, name: 'The Cadre' } },
			chain: [{ kind: 'project', id: PARENT, title: 'The Cadre' }]
		});
		expect(places.get(WORKSPACE)).toMatchObject({
			kind: 'project',
			title: 'Workspace',
			homeProject: { id: WORKSPACE, name: 'Workspace', parent: null },
			chain: []
		});
	});

	it('finds the kind of an id given without one', async () => {
		const { client, calls } = fakeDb();
		const place = (await resolveWhereItSits(client, [{ id: GOAL }])).get(GOAL);
		expect(place).toMatchObject({ kind: 'goal', id: GOAL, title: 'Launch the course' });
		expect(titles(place!.chain)).toEqual(['project:The Cadre', 'project:Courses']);
		// Every table is asked once to find it; a goal needs no link read.
		const firstLayer = calls.slice(0, 11).map((call) => call.table);
		expect(new Set(firstLayer).size).toBe(11);
		expect(calls.some((call) => call.table === 'onto_edges')).toBe(false);
	});

	it('asks only the table for the kind it was given', async () => {
		const { client, calls } = fakeDb();
		await resolveWhereItSits(client, [{ id: SOLO_TASK, kind: 'task' }]);
		expect(calls.map((call) => call.table)).toEqual([
			'onto_tasks',
			'onto_projects',
			'onto_edges'
		]);
		expect(calls[0]!.filters).toEqual(['id in', 'deleted_at is null']);
	});

	it('resolves a risk through its home link and a requirement by its first line', async () => {
		const { client } = fakeDb();
		const places = await resolveWhereItSits(client, [{ id: RISK }, { id: REQUIREMENT }]);
		expect(titles(places.get(RISK)!.chain)).toEqual([
			'project:The Cadre',
			'project:Courses',
			'goal:Launch the course',
			'plan:Record lessons',
			'task:Record lesson 1'
		]);
		expect(places.get(REQUIREMENT)).toMatchObject({
			kind: 'requirement',
			title: 'Must be captioned',
			homeProject: { id: SOLO, name: 'Solo', parent: null }
		});
		expect(titles(places.get(REQUIREMENT)!.chain)).toEqual(['project:Solo']);
	});

	it('leaves out unknown ids, deleted rows, rows in a deleted project and bad ids', async () => {
		const { client } = fakeDb();
		const places = await resolveWhereItSits(client, [
			{ id: UNKNOWN },
			{ id: TASK_DELETED, kind: 'task' },
			{ id: TASK_IN_GONE_PROJECT },
			{ id: GONE_PROJECT },
			{ id: 'not-an-id' },
			{ id: `${TASK}' or 1=1` },
			{ id: SOLO_TASK }
		]);
		expect([...places.keys()]).toEqual([SOLO_TASK]);
	});

	it('makes no query when no id is usable', async () => {
		const { client, calls } = fakeDb();
		const places = await resolveWhereItSits(client, [{ id: 'nope' }, { id: '' }]);
		expect(places.size).toBe(0);
		expect(calls).toHaveLength(0);
	});

	it('does not find a record under the wrong kind', async () => {
		const { client } = fakeDb();
		const places = await resolveWhereItSits(client, [{ id: GOAL, kind: 'task' }]);
		expect(places.size).toBe(0);
	});

	it('treats an unknown kind as no kind, and reads ids in any letter case', async () => {
		const { client } = fakeDb();
		const places = await resolveWhereItSits(client, [
			{ id: GOAL, kind: 'constructor' as never },
			{ id: SOLO_TASK.toUpperCase() }
		]);
		expect(places.get(GOAL)?.kind).toBe('goal');
		expect(places.get(SOLO_TASK)?.kind).toBe('task');
	});

	it('dedupes ids and ignores refs past the cap of 200', async () => {
		const { client, calls } = fakeDb();
		const filler = Array.from({ length: 200 }, (_, n) => ({
			id: id(5000 + n),
			kind: 'task' as const
		}));
		const places = await resolveWhereItSits(client, [
			{ id: SOLO_TASK, kind: 'task' },
			{ id: SOLO_TASK, kind: 'task' },
			...filler,
			{ id: TASK, kind: 'task' }
		]);
		// SOLO_TASK plus the first 199 filler ids fill the cap; the last two refs are ignored.
		expect([...places.keys()]).toEqual([SOLO_TASK]);
		const taskCalls = calls.filter((call) => call.table === 'onto_tasks');
		expect(taskCalls).toHaveLength(2);
	});

	it('hides everything in a project the caller may not read, asking once per project', async () => {
		const { client } = fakeDb();
		const canReadProject = vi.fn((projectId: string) => projectId !== SUB);
		const places = await resolveWhereItSits(
			client,
			[
				{ id: TASK },
				{ id: PLAN },
				{ id: DOC_DEEP },
				{ id: EVENT_WITH_TASK },
				{ id: SUB },
				{ id: SOLO_TASK }
			],
			{ canReadProject, userId: USER }
		);
		expect([...places.keys()]).toEqual([SOLO_TASK]);
		expect(canReadProject.mock.calls.map(([projectId]) => projectId).sort()).toEqual([
			SUB,
			SOLO
		]);
	});

	it('does not name a parent project the caller may not read', async () => {
		const { client } = fakeDb();
		const canReadProject = vi.fn(async (projectId: string) => projectId !== PARENT);
		const place = (
			await resolveWhereItSits(client, [{ id: TASK }], { canReadProject, userId: USER })
		).get(TASK);
		expect(place!.homeProject).toEqual({ id: SUB, name: 'Courses', parent: null });
		expect(titles(place!.chain)).toEqual([
			'project:Courses',
			'goal:Launch the course',
			'plan:Record lessons'
		]);
		expect(canReadProject).toHaveBeenCalledTimes(2);
	});

	it('does not name a parent project that is deleted', async () => {
		const tables = seed();
		tables.onto_projects = tables.onto_projects!.map((row) =>
			row.id === PARENT ? { ...row, deleted_at: '2026-01-01T00:00:00Z' } : row
		);
		const { client } = fakeDb(tables);
		const place = (await resolveWhereItSits(client, [{ id: SUB }])).get(SUB);
		expect(place).toMatchObject({ homeProject: { id: SUB, parent: null }, chain: [] });
	});

	it('drops knowledge entries and daily briefs that belong to someone else', async () => {
		const { client } = fakeDb();
		const refs = [
			{ id: ENTRY_MINE },
			{ id: ENTRY_THEIRS },
			{ id: ENTRY_PUBLIC, kind: 'knowledge_entry' as const },
			{ id: ENTRY_MERGED },
			{ id: BRIEF_MINE },
			{ id: BRIEF_THEIRS, kind: 'daily_brief' as const }
		];
		const places = await resolveWhereItSits(client, refs, { userId: USER });
		expect([...places.keys()]).toEqual([ENTRY_MINE, ENTRY_PUBLIC, BRIEF_MINE]);
		expect(places.get(ENTRY_MINE)).toEqual({
			kind: 'knowledge_entry',
			id: ENTRY_MINE,
			title: 'Ada',
			homeProject: null,
			chain: []
		});
		expect(places.get(BRIEF_MINE)).toEqual({
			kind: 'daily_brief',
			id: BRIEF_MINE,
			title: 'Daily brief for 2026-12-05',
			homeProject: null,
			chain: []
		});

		// A service-role caller that gives no user id gets none of them.
		const blind = await resolveWhereItSits(client, refs, { canReadProject: () => true });
		expect(blind.size).toBe(0);

		// The person's own client: the database already filtered the rows, so all live ones show.
		const trusted = await resolveWhereItSits(client, refs);
		expect([...trusted.keys()]).toEqual([
			ENTRY_MINE,
			ENTRY_THEIRS,
			ENTRY_PUBLIC,
			BRIEF_MINE,
			BRIEF_THEIRS
		]);
	});

	it('shows a personal event to a service-role caller only for the actor who owns it', async () => {
		const { client } = fakeDb();
		const refs = [{ id: EVENT_PERSONAL }];
		const canReadProject = () => true;
		expect((await resolveWhereItSits(client, refs, { canReadProject })).size).toBe(0);
		expect(
			(await resolveWhereItSits(client, refs, { canReadProject, actorId: id(73) })).size
		).toBe(0);
		expect(
			(await resolveWhereItSits(client, refs, { canReadProject, actorId: ACTOR })).get(
				EVENT_PERSONAL
			)
		).toMatchObject({ kind: 'event', homeProject: null, chain: [] });
	});

	it('reads the links of a big project in pages', async () => {
		const tables = seed();
		// These ids sort before every real link, so the home links land on the second page.
		const noise = Array.from({ length: 1000 }, (_, n) => ({
			id: `00000000-0000-4000-7000-${String(n).padStart(12, '0')}`,
			project_id: SUB,
			src_kind: 'task',
			src_id: id(7000 + n),
			rel: 'depends_on',
			dst_kind: 'task',
			dst_id: id(8000 + n)
		}));
		tables.onto_edges = [...noise, ...tables.onto_edges!];
		const { client, calls } = fakeDb(tables);
		const place = (await resolveWhereItSits(client, [{ id: TASK, kind: 'task' }])).get(TASK);
		expect(titles(place!.chain).slice(2)).toEqual([
			'goal:Launch the course',
			'plan:Record lessons'
		]);
		expect(calls.filter((call) => call.table === 'onto_edges')).toHaveLength(2);
	});

	it('throws when a read fails, and when the signal is already aborted', async () => {
		const broken = fakeDb(seed(), 'onto_tasks');
		await expect(resolveWhereItSits(broken.client, [{ id: TASK }])).rejects.toThrow(
			'Could not read onto_tasks: boom'
		);

		const { client, calls } = fakeDb();
		const controller = new AbortController();
		controller.abort();
		await expect(
			resolveWhereItSits(client, [{ id: TASK }], { signal: controller.signal })
		).rejects.toBeDefined();
		expect(calls).toHaveLength(0);
	});
});
