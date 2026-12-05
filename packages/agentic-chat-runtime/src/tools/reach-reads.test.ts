// packages/agentic-chat-runtime/src/tools/reach-reads.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REACH_TOOL_DEFINITIONS, REACH_TOOL_NAMES } from '../catalog/definitions/reach';
import { AgenticChatToolAccessDeniedError } from './access-port';
import type { AgenticChatSharedReadContextV1 } from './ontology-reads';
import {
	LIST_ITEMS_MAX_LIMIT,
	LIST_ITEMS_NO_PLACE_REASON,
	LIST_ITEMS_TOOL_NAME,
	LIST_ITEMS_UNDER_ERROR,
	OPEN_ITEM_DETAIL_TOOL_BY_KIND,
	OPEN_ITEM_ID_ERROR,
	OPEN_ITEM_INSIDE_CAP,
	OPEN_ITEM_TOOL_NAME,
	REACH_LIST_KINDS,
	REACH_TASK_STATES,
	listItems,
	openItem
} from './reach-reads';
import { executeAgenticChatSharedReadToolV1 } from './shared-read-dispatch';

// The knowledge graph has its own store with many reads; open_item only hands the id to it.
vi.mock('./knowledge-reads', async (importOriginal) => ({
	...(await importOriginal<typeof import('./knowledge-reads')>()),
	getKnowledgeEntity: vi.fn(async (_context: unknown, args: { entity_id: string }) => ({
		entity: { id: args.entity_id, kind: 'person', name: 'Ada' },
		facts: []
	}))
}));

type Row = Record<string, any>;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// Projects
const PARENT = id(1);
const SUB = id(2);
const SUB_HIDDEN = id(3);
const SOLO = id(4);
const HIDDEN = id(5);
// Work in SUB
const GOAL = id(10);
const MILESTONE = id(11);
const PLAN = id(12);
const TASK_IN_PLAN = id(20);
const TASK_IN_MILESTONE = id(21);
const TASK_IN_GOAL_DONE = id(22);
const TASK_LOOSE = id(23);
const TASK_ARCHIVED = id(24);
const RISK = id(30);
const REQUIREMENT = id(31);
// Work elsewhere
const PARENT_TASK = id(40);
const SOLO_TASK = id(41);
const HIDDEN_TASK = id(42);
const HIDDEN_SUB_TASK = id(43);
// Documents in SUB
const FOLDER = id(50);
const FOLDER_INNER = id(51);
const DOC_DEEP = id(52);
const DOC_IN_FOLDER = id(53);
const DOC_ROOT = id(54);
const DOC_ARCHIVED = id(55);
// Calendar, knowledge, briefs
const EVENT = id(60);
const ENTRY = id(80);
const BRIEF = id(90);
// People
const USER = id(70);
const ME = id(71);
const OTHER = id(72);
const UNKNOWN = id(999);

const READABLE = new Set([PARENT, SUB, SOLO]);
const NOW = '2026-12-05T15:00:00.000Z';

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
	const live = { deleted_at: null, archived_at: null };
	const project = (projectId: string, name: string, parent: string | null, extra: Row = {}) => ({
		id: projectId,
		name,
		kind: 'project',
		parent_project_id: parent,
		state_key: 'active',
		deleted_at: null,
		...extra
	});
	const task = (taskId: string, title: string, projectId: string, extra: Row = {}) => ({
		id: taskId,
		title,
		project_id: projectId,
		state_key: 'todo',
		due_at: null,
		updated_at: '2026-12-01T00:00:00Z',
		...live,
		...extra
	});
	return {
		onto_projects: [
			project(PARENT, 'The Cadre', null),
			project(SUB, 'Courses', PARENT, {
				doc_structure: {
					version: 1,
					root: [
						{ id: DOC_ROOT, order: 0 },
						{
							id: FOLDER,
							order: 1,
							children: [
								{
									id: FOLDER_INNER,
									order: 0,
									children: [{ id: DOC_DEEP, order: 0 }]
								},
								{ id: DOC_IN_FOLDER, order: 1 },
								{ id: DOC_ARCHIVED, order: 2 }
							]
						}
					]
				}
			}),
			project(SUB_HIDDEN, 'Private sub-project', PARENT),
			project(SOLO, 'Solo', null),
			project(HIDDEN, 'Hidden', null)
		],
		onto_goals: [
			{
				id: GOAL,
				name: 'Launch the course',
				project_id: SUB,
				state_key: 'active',
				target_date: '2027-03-01T04:59:59Z',
				updated_at: '2026-12-01T00:00:00Z',
				...live
			}
		],
		onto_milestones: [
			{
				id: MILESTONE,
				title: 'Beta by March',
				project_id: SUB,
				state_key: 'pending',
				due_at: '2027-03-01T04:59:59Z',
				updated_at: '2026-12-01T00:00:00Z',
				...live
			}
		],
		onto_plans: [
			{
				id: PLAN,
				name: 'Record lessons',
				project_id: SUB,
				state_key: 'active',
				updated_at: '2026-12-02T00:00:00Z',
				...live
			}
		],
		onto_tasks: [
			task(TASK_IN_PLAN, 'Record lesson 1', SUB, { due_at: '2026-12-02T04:59:59Z' }),
			task(TASK_IN_MILESTONE, 'Edit lesson 1', SUB, { due_at: '2026-12-11T04:59:59Z' }),
			task(TASK_IN_GOAL_DONE, 'Outline the course', SUB, {
				state_key: 'done',
				due_at: '2026-11-21T04:59:59Z'
			}),
			task(TASK_LOOSE, 'Loose task', SUB),
			task(TASK_ARCHIVED, 'Archived task', SUB, {
				due_at: '2026-12-01T04:59:59Z',
				archived_at: '2026-12-01T00:00:00Z',
				deleted_at: '2026-12-01T00:00:00Z'
			}),
			task(PARENT_TASK, 'Parent task', PARENT, {
				state_key: 'in_progress',
				due_at: '2026-12-04T04:59:59Z'
			}),
			task(SOLO_TASK, 'Solo task', SOLO, { due_at: '2026-12-21T04:59:59Z' }),
			task(HIDDEN_TASK, 'Hidden task', HIDDEN, { due_at: '2026-12-01T04:59:59Z' }),
			task(HIDDEN_SUB_TASK, 'Hidden sub-project task', SUB_HIDDEN, {
				due_at: '2026-12-01T04:59:59Z'
			})
		],
		onto_documents: [
			{ id: FOLDER, title: 'SOPs', project_id: SUB, state_key: 'draft', ...live },
			{ id: FOLDER_INNER, title: 'Onboarding', project_id: SUB, state_key: 'draft', ...live },
			{
				id: DOC_DEEP,
				title: 'Welcome checklist',
				project_id: SUB,
				state_key: 'draft',
				content: 'Say hello.',
				updated_at: '2026-12-03T00:00:00Z',
				...live
			},
			{
				id: DOC_IN_FOLDER,
				title: 'Refund SOP',
				project_id: SUB,
				state_key: 'draft',
				content: 'Refund within 30 days.',
				updated_at: '2026-12-04T00:00:00Z',
				...live
			},
			{
				id: DOC_ROOT,
				title: 'Readme',
				project_id: SUB,
				state_key: 'draft',
				content: 'Start here.',
				updated_at: '2026-12-02T00:00:00Z',
				...live
			},
			{
				id: DOC_ARCHIVED,
				title: 'Old SOP',
				project_id: SUB,
				state_key: 'archived',
				updated_at: '2026-12-01T00:00:00Z',
				...live
			}
		].map((doc) => ({ updated_at: '2026-11-01T00:00:00Z', ...doc })),
		onto_risks: [
			{
				id: RISK,
				title: 'Mic breaks',
				project_id: SUB,
				state_key: 'identified',
				...live
			}
		],
		onto_requirements: [
			{ id: REQUIREMENT, text: 'Must be captioned', project_id: SUB, deleted_at: null }
		],
		onto_events: [
			{
				id: EVENT,
				title: 'Recording session',
				project_id: SUB,
				owner_entity_type: 'task',
				owner_entity_id: TASK_IN_PLAN,
				created_by: ME,
				start_at: '2026-12-08T15:00:00Z',
				deleted_at: null
			}
		],
		onto_edges: [
			// Old and new link names on purpose: only interpretLink reads all of these.
			edge('goal', GOAL, 'has', 'milestone', MILESTONE),
			edge('milestone', MILESTONE, 'has_plan', 'plan', PLAN),
			edge('task', TASK_IN_PLAN, 'belongs_to_plan', 'plan', PLAN),
			edge('plan', PLAN, 'has_task', 'task', TASK_ARCHIVED),
			edge('milestone', MILESTONE, 'has_task', 'task', TASK_IN_MILESTONE),
			edge('goal', GOAL, 'has_task', 'task', TASK_IN_GOAL_DONE),
			edge('task', TASK_IN_PLAN, 'has_risk', 'risk', RISK),
			// Not a home link: the loose task only works toward the goal.
			edge('task', TASK_LOOSE, 'supports_goal', 'goal', GOAL)
		],
		onto_task_assignees: [
			{
				task_id: TASK_IN_MILESTONE,
				assignee_actor_id: ME,
				project_id: SUB,
				created_at: '2026-12-01T00:00:00Z'
			},
			{
				task_id: TASK_IN_MILESTONE,
				assignee_actor_id: OTHER,
				project_id: SUB,
				created_at: '2026-12-02T00:00:00Z'
			},
			{
				task_id: PARENT_TASK,
				assignee_actor_id: OTHER,
				project_id: PARENT,
				created_at: '2026-12-01T00:00:00Z'
			},
			{
				task_id: SOLO_TASK,
				assignee_actor_id: ME,
				project_id: SOLO,
				created_at: '2026-12-01T00:00:00Z'
			}
		],
		onto_actors: [
			{ id: ME, user_id: USER, name: 'DJ' },
			{ id: OTHER, user_id: null, name: 'Sam' }
		],
		knowledge_entities: [
			{ id: ENTRY, name: 'Ada', scope: 'private', status: 'active', owner_user_id: USER }
		],
		ontology_daily_briefs: [{ id: BRIEF, brief_date: '2026-12-05', user_id: USER }]
	};
}

type Call = { table: string; columns: string; filters: string[] };

const asTime = (value: unknown): number =>
	typeof value === 'string' ? Date.parse(value) : Number.NaN;

/**
 * In-memory stand-in for the Supabase query builder: filters, sorting, limits, exact counts and
 * the few embedded reads these tools use. A plain column list returns only those columns, so a
 * column a read forgets to ask for shows up as a failing test.
 */
function fakeDb(tables: Record<string, Row[]> = seed()) {
	const calls: Call[] = [];
	const client = {
		rpc: vi.fn(async () => ({ data: null, error: null })),
		from(table: string) {
			const call: Call = { table, columns: '', filters: [] };
			calls.push(call);
			const tests: Array<(row: Row) => boolean> = [];
			const sorts: Array<{ column: string; ascending: boolean }> = [];
			let window: [number, number] | null = null;
			let wantCount = false;
			const note = (text: string) => call.filters.push(text);
			const resolve = () => {
				let rows = (tables[table] ?? []).filter((row) => tests.every((test) => test(row)));
				for (const { column, ascending } of [...sorts].reverse()) {
					rows = [...rows].sort((a, b) => {
						const left = a[column] ?? null;
						const right = b[column] ?? null;
						// Undated rows last, as `nullsFirst: false` asks.
						if (left === null || right === null) {
							return left === right ? 0 : left === null ? 1 : -1;
						}
						const order = String(left).localeCompare(String(right));
						return ascending ? order : -order;
					});
				}
				const count = rows.length;
				if (window) rows = rows.slice(window[0], window[1] + 1);
				const embedded = call.columns.includes('(') || call.columns.trim() === '*';
				const columns = call.columns.split(',').map((column) => column.trim());
				const data = rows.map((row) => {
					if (!embedded) {
						return Object.fromEntries(
							columns.map((column) => [column, row[column] ?? null])
						);
					}
					const out: Row = { ...row };
					if (call.columns.includes('project:onto_projects')) {
						const project = tables.onto_projects?.find(
							(candidate) => candidate.id === row.project_id
						);
						out.project = project
							? { id: project.id, name: project.name, created_by: ME }
							: null;
					}
					if (call.columns.includes('assignee:onto_actors')) {
						out.assignee =
							tables.onto_actors?.find(
								(actor) => actor.id === row.assignee_actor_id
							) ?? null;
					}
					return out;
				});
				return { data, error: null, ...(wantCount ? { count } : {}) };
			};
			const builder: Row = {
				select(columns: string, options?: { count?: string }) {
					call.columns = columns;
					wantCount = options?.count === 'exact';
					return builder;
				},
				in(column: string, values: unknown[]) {
					note(`${column} in`);
					tests.push((row) => values.includes(row[column]));
					return builder;
				},
				eq(column: string, value: unknown) {
					note(`${column} eq`);
					if (column === 'onto_task_assignees.assignee_actor_id') {
						tests.push((row) =>
							(tables.onto_task_assignees ?? []).some(
								(link) =>
									link.task_id === row.id && link.assignee_actor_id === value
							)
						);
					} else {
						tests.push((row) => row[column] === value);
					}
					return builder;
				},
				neq(column: string, value: unknown) {
					note(`${column} neq ${String(value)}`);
					tests.push((row) => row[column] !== value);
					return builder;
				},
				is(column: string, value: unknown) {
					note(`${column} is ${String(value)}`);
					tests.push((row) => (row[column] ?? null) === value);
					return builder;
				},
				lt(column: string, value: string) {
					note(`${column} lt`);
					tests.push((row) => asTime(row[column]) < asTime(value));
					return builder;
				},
				gte(column: string, value: string) {
					note(`${column} gte ${value}`);
					tests.push((row) => asTime(row[column]) >= asTime(value));
					return builder;
				},
				lte(column: string, value: string) {
					note(`${column} lte ${value}`);
					tests.push((row) => asTime(row[column]) <= asTime(value));
					return builder;
				},
				or(expression: string) {
					note('or');
					const parts = expression.split(',').map((part) => part.split('.eq.'));
					tests.push((row) => parts.some(([column, value]) => row[column!] === value));
					return builder;
				},
				order(column: string, options?: { ascending?: boolean }) {
					sorts.push({ column, ascending: options?.ascending !== false });
					return builder;
				},
				limit(count: number) {
					window = [0, count - 1];
					return builder;
				},
				range(from: number, to: number) {
					window = [from, to];
					return builder;
				},
				abortSignal() {
					return builder;
				},
				maybeSingle() {
					const { data, error } = resolve();
					return Promise.resolve({ data: data[0] ?? null, error });
				},
				then(
					onFulfilled: (value: unknown) => unknown,
					onRejected?: (r: unknown) => unknown
				) {
					return Promise.resolve(resolve()).then(onFulfilled, onRejected);
				}
			};
			return builder;
		}
	};
	return { client, calls };
}

function createContext(tables: Record<string, Row[]> = seed(), readable = READABLE) {
	const db = fakeDb(tables);
	const access = {
		getActorId: vi.fn(async () => ME),
		resolveProjectSummaries: vi.fn(async () =>
			(tables.onto_projects ?? [])
				.filter((project) => readable.has(project.id))
				.map((project) => ({
					id: project.id,
					name: project.name,
					state_key: project.state_key
				}))
		),
		assertProjectAccess: vi.fn(async (projectId: string) => {
			if (!readable.has(projectId)) throw new AgenticChatToolAccessDeniedError();
		}),
		assertEntityAccess: vi.fn(async () => {})
	};
	const context = {
		client: db.client,
		access,
		userId: USER,
		timezone: 'America/New_York'
	} as unknown as AgenticChatSharedReadContextV1;
	return { context, access, calls: db.calls };
}

const itemIds = (result: Record<string, any>): string[] =>
	(result.items as Row[]).map((item) => item.id);

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(NOW));
});

afterEach(() => {
	vi.useRealTimers();
});

describe('reach tool vocabulary', () => {
	it('keeps the catalog literals in step with the executors', () => {
		expect([...REACH_TOOL_NAMES]).toEqual([OPEN_ITEM_TOOL_NAME, LIST_ITEMS_TOOL_NAME]);
		const list = REACH_TOOL_DEFINITIONS.find(
			(tool) => tool.function.name === LIST_ITEMS_TOOL_NAME
		)!;
		const properties = list.function.parameters.properties as Record<string, any>;
		expect(properties.kind.enum).toEqual([...REACH_LIST_KINDS]);
		expect(properties.state.enum).toEqual([...REACH_TASK_STATES]);
		expect(properties.limit.maximum).toBe(LIST_ITEMS_MAX_LIMIT);
		expect(list.function.parameters.required).toEqual(['under', 'kind']);
	});

	it('says what each tool returns in a short schema', () => {
		for (const tool of REACH_TOOL_DEFINITIONS) {
			expect(JSON.stringify(tool).length, tool.function.name).toBeLessThanOrEqual(700);
			expect(tool.function.description).not.toContain(String.fromCharCode(0x2014));
		}
		const open = REACH_TOOL_DEFINITIONS[0]!.function.description;
		expect(open).toContain('where it sits');
		expect(open).toContain('what is inside it');
	});
});

describe('open_item', () => {
	it('opens each kind from a bare id through the detail read for that kind', async () => {
		const { context } = createContext();
		const cases: Array<[string, string, string]> = [
			[TASK_IN_PLAN, 'task', 'task'],
			[GOAL, 'goal', 'goal'],
			[PLAN, 'plan', 'plan'],
			[MILESTONE, 'milestone', 'milestone'],
			[RISK, 'risk', 'risk'],
			[DOC_ROOT, 'document', 'document'],
			[SUB, 'project', 'project'],
			[EVENT, 'event', 'event'],
			[ENTRY, 'knowledge_entry', 'entity'],
			[REQUIREMENT, 'requirement', 'requirement'],
			[BRIEF, 'daily_brief', 'daily_brief']
		];
		for (const [itemId, kind, key] of cases) {
			const result = await openItem(context, { id: itemId });
			expect(result.kind, kind).toBe(kind);
			expect(result[key]?.id, `${kind} payload`).toBe(itemId);
			expect(result.where_it_sits, kind).toEqual({
				line: expect.any(String),
				chain: expect.any(Array)
			});
		}
		// Every kind with a detail read is covered above, and only those.
		expect(Object.keys(OPEN_ITEM_DETAIL_TOOL_BY_KIND).sort()).toEqual(
			cases
				.map(([, kind]) => kind)
				.filter((kind) => kind !== 'requirement' && kind !== 'daily_brief')
				.sort()
		);
	});

	it('returns exactly what the per-kind read returns, plus where it sits', async () => {
		const { context } = createContext();
		const viaOpen = await executeAgenticChatSharedReadToolV1({
			toolName: 'open_item',
			context,
			arguments: { id: TASK_IN_PLAN }
		});
		const direct = await executeAgenticChatSharedReadToolV1({
			toolName: 'get_onto_task_details',
			context,
			arguments: { task_id: TASK_IN_PLAN }
		});
		const { kind, where_it_sits, ...details } = viaOpen;
		const where = where_it_sits as { line: string; chain: Row[] };
		expect(details).toEqual(direct);
		expect(kind).toBe('task');
		expect(where.line).toBe('The Cadre › Courses › Launch the course › Record lessons');
		expect(where.chain.map((step: Row) => `${step.kind}:${step.id}`)).toEqual([
			`project:${PARENT}`,
			`project:${SUB}`,
			`goal:${GOAL}`,
			`plan:${PLAN}`
		]);
		// Tasks carry their assignees, as the task detail read does.
		const assigned = await openItem(context, { id: TASK_IN_MILESTONE });
		expect(assigned.task.assignees.map((person: Row) => person.name)).toEqual(['DJ', 'Sam']);
	});

	it('opens a project with its counts and first rows, and a document with its body', async () => {
		const { context } = createContext();
		const project = await openItem(context, { id: SUB });
		expect(project.project).toMatchObject({ id: SUB, name: 'Courses' });
		expect(project.counts).toMatchObject({ tasks: 4, goals: 1, plans: 1, milestones: 1 });
		expect(project.where_it_sits.line).toBe('The Cadre');

		const document = await openItem(context, { id: DOC_DEEP });
		expect(document.document.content).toBe('Say hello.');
		expect(document.where_it_sits.line).toBe('The Cadre › Courses › SOPs › Onboarding');
		expect(document.where_it_sits.chain.at(-1)).toEqual({
			kind: 'folder',
			id: FOLDER_INNER,
			title: 'Onboarding'
		});
		expect(document.inside).toBeUndefined();
	});

	it('lists what is directly inside a goal, read through link meaning', async () => {
		const { context } = createContext();
		const goal = await openItem(context, { id: GOAL });
		expect(goal.inside).toEqual({
			total: 2,
			counts: { milestones: 1, plans: 0, tasks: 1 },
			// goal "has" milestone is an old link name; a task that only supports the goal
			// is not inside it, and the plan sits under the milestone, not the goal.
			milestones: [
				{
					id: MILESTONE,
					title: 'Beta by March',
					state_key: 'pending',
					due_at: '2027-03-01T04:59:59Z'
				}
			],
			plans: [],
			tasks: [
				{
					id: TASK_IN_GOAL_DONE,
					title: 'Outline the course',
					state_key: 'done',
					due_at: '2026-11-21T04:59:59Z'
				}
			]
		});

		const plan = await openItem(context, { id: PLAN });
		// "task belongs_to_plan plan" is stored child to parent; the archived task is left out.
		expect(plan.inside.tasks.map((task: Row) => task.id)).toEqual([TASK_IN_PLAN]);
		expect(plan.inside.total).toBe(1);

		const milestone = await openItem(context, { id: MILESTONE });
		expect(milestone.inside.plans).toEqual([
			{ id: PLAN, title: 'Record lessons', state_key: 'active' }
		]);
		expect(milestone.inside.tasks.map((task: Row) => task.id)).toEqual([TASK_IN_MILESTONE]);
	});

	it('caps inside at 40 rows and still reports the exact total', async () => {
		const tables = seed();
		for (let n = 0; n < 45; n += 1) {
			const taskId = id(2000 + n);
			tables.onto_tasks!.push({
				id: taskId,
				title: `Bulk ${n}`,
				project_id: SUB,
				state_key: 'todo',
				due_at: null,
				deleted_at: null,
				archived_at: null
			});
			tables.onto_edges!.push(edge('plan', PLAN, 'has_task', 'task', taskId));
		}
		const { context } = createContext(tables);
		const plan = await openItem(context, { id: PLAN });
		expect(plan.inside.total).toBe(46);
		expect(plan.inside.tasks).toHaveLength(OPEN_ITEM_INSIDE_CAP);
		// The dated task sorts first; undated ones follow.
		expect(plan.inside.tasks[0].id).toBe(TASK_IN_PLAN);
		expect(plan.inside.notice).toContain('Showing 40 of 46');
	});

	it('hides an item in a project the reader cannot open, the same as an unknown id', async () => {
		const { context, calls } = createContext();
		const hidden = await openItem(context, { id: HIDDEN_TASK });
		const unknown = await openItem(context, { id: UNKNOWN });
		for (const [result, askedId] of [
			[hidden, HIDDEN_TASK],
			[unknown, UNKNOWN]
		] as const) {
			expect(result).toEqual({
				status: 'not_found',
				found: false,
				id: askedId,
				item: null,
				message: expect.stringContaining('Nothing you can open has this id')
			});
		}
		// The hidden project itself is hidden too, and nothing but the lookups ran for it.
		expect((await openItem(context, { id: HIDDEN })).found).toBe(false);
		expect(JSON.stringify(hidden)).not.toContain('Hidden task');
		expect(calls.some((call) => call.table === 'onto_task_assignees')).toBe(false);
	});

	it('does not name a parent project the reader cannot open', async () => {
		const { context } = createContext(seed(), new Set([SUB]));
		const result = await openItem(context, { id: TASK_LOOSE });
		expect(result.where_it_sits.line).toBe('Courses');
		expect(JSON.stringify(result.where_it_sits)).not.toContain('The Cadre');
	});

	it('refuses anything that is not an id, and says where an id comes from', async () => {
		const { context, calls } = createContext();
		for (const bad of ['Launch the course', 'everything', '', '1234', undefined]) {
			await expect(openItem(context, { id: bad as string })).rejects.toThrow(
				OPEN_ITEM_ID_ERROR
			);
		}
		expect(OPEN_ITEM_ID_ERROR).toContain('from the context or from a tool result');
		expect(calls).toHaveLength(0);
	});

	it('runs through the shared dispatch and renders dates in the timezone of the reader', async () => {
		const { context } = createContext();
		const result = await executeAgenticChatSharedReadToolV1({
			toolName: 'open_item',
			context,
			arguments: { id: TASK_IN_PLAN }
		});
		expect(result.kind).toBe('task');
		expect((result.task as Row).due_at).toBe('2026-12-01T23:59:59-05:00');
	});
});

describe('list_items', () => {
	it('lists a project together with its readable sub-projects', async () => {
		const { context } = createContext();
		const result = await listItems(context, { under: PARENT, kind: 'task' });
		expect(result).toMatchObject({ under: 'The Cadre', kind: 'task', state: 'open', total: 4 });
		// Date ascending, undated last. The done task, the archived task and the task in the
		// sub-project the reader cannot open are all absent.
		expect(itemIds(result)).toEqual([TASK_IN_PLAN, PARENT_TASK, TASK_IN_MILESTONE, TASK_LOOSE]);
		expect(result.items[0]).toEqual({
			kind: 'task',
			id: TASK_IN_PLAN,
			title: 'Record lesson 1',
			state_key: 'todo',
			due_at: '2026-12-02T04:59:59Z',
			project_id: SUB,
			project_name: 'Courses',
			where: 'The Cadre › Courses › Launch the course › Record lessons',
			assigned_to: []
		});
		expect(result.items[1]).toMatchObject({
			project_name: 'The Cadre',
			where: 'The Cadre',
			assigned_to: ['Sam']
		});
		expect(JSON.stringify(result)).not.toContain('Hidden');
	});

	it('lists under a goal everything below it, through its milestones and plans', async () => {
		const { context } = createContext();
		const open = await listItems(context, { under: GOAL, kind: 'task' });
		expect(open.under).toBe('Launch the course');
		expect(itemIds(open)).toEqual([TASK_IN_PLAN, TASK_IN_MILESTONE]);
		expect(open.total).toBe(2);

		const any = await listItems(context, { under: GOAL, kind: 'task', state: 'any' });
		expect(itemIds(any)).toEqual([TASK_IN_GOAL_DONE, TASK_IN_PLAN, TASK_IN_MILESTONE]);

		expect(itemIds(await listItems(context, { under: GOAL, kind: 'plan' }))).toEqual([PLAN]);
		expect(itemIds(await listItems(context, { under: GOAL, kind: 'milestone' }))).toEqual([
			MILESTONE
		]);
		expect(itemIds(await listItems(context, { under: PLAN, kind: 'task' }))).toEqual([
			TASK_IN_PLAN
		]);
		expect(itemIds(await listItems(context, { under: MILESTONE, kind: 'task' }))).toEqual([
			TASK_IN_PLAN,
			TASK_IN_MILESTONE
		]);

		const documents = await listItems(context, { under: GOAL, kind: 'document' });
		expect(documents.total).toBe(0);
		expect(documents.notice).toContain('Documents are kept in projects and folders');
	});

	it('lists the documents inside a folder at any depth', async () => {
		const { context } = createContext();
		const result = await listItems(context, { under: FOLDER, kind: 'document' });
		expect(result.under).toBe('SOPs');
		// Most recently changed first; the archived document is left out.
		expect(itemIds(result)).toEqual([DOC_IN_FOLDER, DOC_DEEP, FOLDER_INNER]);
		expect(result.items[1]).toMatchObject({
			title: 'Welcome checklist',
			where: 'The Cadre › Courses › SOPs › Onboarding'
		});
		expect(result.items[0].due_at).toBeUndefined();
		expect(result.items[0].assigned_to).toBeUndefined();

		await expect(listItems(context, { under: FOLDER, kind: 'task' })).rejects.toThrow(
			/A folder holds documents only/
		);
	});

	it('lists across every readable project for "everything"', async () => {
		const { context } = createContext();
		const result = await listItems(context, { under: 'everything', kind: 'task' });
		expect(result.under).toBe('everything');
		expect(itemIds(result)).toEqual([
			TASK_IN_PLAN,
			PARENT_TASK,
			TASK_IN_MILESTONE,
			SOLO_TASK,
			TASK_LOOSE
		]);
		expect(result.total).toBe(5);
		expect(result.items[3]).toMatchObject({ project_name: 'Solo', where: 'Solo' });

		const goals = await listItems(context, { under: 'Everything', kind: 'goal' });
		expect(goals.items).toEqual([
			{
				kind: 'goal',
				id: GOAL,
				title: 'Launch the course',
				state_key: 'active',
				target_date: '2027-03-01T04:59:59Z',
				project_id: SUB,
				project_name: 'Courses',
				where: 'The Cadre › Courses'
			}
		]);
	});

	it('filters to the tasks assigned to the signed-in person', async () => {
		const { context, access } = createContext();
		const result = await listItems(context, {
			under: 'everything',
			kind: 'task',
			assigned_to_me: true
		});
		expect(access.getActorId).toHaveBeenCalled();
		expect(itemIds(result)).toEqual([TASK_IN_MILESTONE, SOLO_TASK]);
		expect(result.total).toBe(2);
		expect(result.items[0].assigned_to).toEqual(['DJ', 'Sam']);
	});

	it('lists overdue as open and due before now', async () => {
		const { context } = createContext();
		const result = await listItems(context, {
			under: 'everything',
			kind: 'task',
			state: 'overdue'
		});
		// Due before 2026-12-05 15:00 UTC and not done. The done task was due earlier still.
		expect(itemIds(result)).toEqual([TASK_IN_PLAN, PARENT_TASK]);
		expect(result.state).toBe('overdue');

		const done = await listItems(context, { under: SUB, kind: 'task', state: 'done' });
		expect(itemIds(done)).toEqual([TASK_IN_GOAL_DONE]);
	});

	it('reads a bare date range as whole days in the timezone of the reader, inclusive', async () => {
		const { context, calls } = createContext();
		const result = await listItems(context, {
			under: 'everything',
			kind: 'task',
			state: 'any',
			due_from: '2026-12-01',
			due_to: '2026-12-10'
		});
		// Due "December 10" in New York is stored as 2026-12-11T04:59:59Z and is included.
		expect(itemIds(result)).toEqual([TASK_IN_PLAN, PARENT_TASK, TASK_IN_MILESTONE]);
		const rows = calls.find(
			(call) => call.table === 'onto_tasks' && call.filters.includes('project_id in')
		)!;
		expect(rows.filters).toEqual(
			expect.arrayContaining([
				'due_at gte 2026-12-01T05:00:00.000Z',
				'due_at lte 2026-12-11T04:59:59.000Z'
			])
		);

		const milestones = await listItems(context, {
			under: SUB,
			kind: 'milestone',
			due_to: '2026-12-31'
		});
		expect(milestones.total).toBe(0);

		const plans = await listItems(context, { under: SUB, kind: 'plan', due_to: '2026-12-31' });
		expect(itemIds(plans)).toEqual([PLAN]);
		expect(plans.notice).toContain('has no due date');

		await expect(
			listItems(context, { under: SUB, kind: 'task', due_from: 'next week' })
		).rejects.toThrow(/due_from must be an ISO date/);
	});

	it('cuts to the limit and still returns the exact total', async () => {
		const { context } = createContext();
		const result = await listItems(context, {
			under: 'everything',
			kind: 'task',
			state: 'any',
			limit: 2
		});
		expect(itemIds(result)).toEqual([TASK_IN_GOAL_DONE, TASK_IN_PLAN]);
		expect(result.total).toBe(6);
		expect(result.notice).toContain('Showing 2 of 6');

		const underGoal = await listItems(context, {
			under: GOAL,
			kind: 'task',
			state: 'any',
			limit: 1
		});
		expect(itemIds(underGoal)).toEqual([TASK_IN_GOAL_DONE]);
		expect(underGoal.total).toBe(3);

		const capped = await listItems(context, { under: SUB, kind: 'task', limit: 500 });
		expect(capped.total).toBe(3);
	});

	it('reads assignee names once for the page, never once per task', async () => {
		const { context, calls } = createContext();
		const result = await listItems(context, { under: 'everything', kind: 'task' });
		expect(result.items).toHaveLength(5);
		const assigneeReads = calls.filter((call) => call.table === 'onto_task_assignees');
		expect(assigneeReads).toHaveLength(1);
		expect(assigneeReads[0]!.filters).toEqual(['project_id in', 'task_id in']);
		// One read of the task rows for the list itself, one by the where-it-sits lookup.
		expect(calls.filter((call) => call.table === 'onto_tasks')).toHaveLength(2);
		// Links are read once per project on the page, not once per row.
		expect(calls.filter((call) => call.table === 'onto_edges')).toHaveLength(3);
	});

	it('asks the host about each project at most once and trusts the scope it built', async () => {
		const { context, access } = createContext();
		await listItems(context, { under: PARENT, kind: 'task' });
		// Only the place itself is checked: its sub-project came from the readable set, and
		// rows are only ever read from those projects.
		expect(access.assertProjectAccess.mock.calls.map(([projectId]) => projectId)).toEqual([
			PARENT
		]);
	});

	it('returns not found for a place the reader cannot open', async () => {
		const { context } = createContext();
		for (const under of [HIDDEN, UNKNOWN, HIDDEN_TASK]) {
			const result = await listItems(context, { under, kind: 'task' });
			expect(result).toMatchObject({
				status: 'not_found',
				found: false,
				id: under,
				under: null,
				total: 0,
				items: []
			});
		}
	});

	it('treats the id of something that holds nothing as not a place, naming what it accepts', async () => {
		const { context, calls } = createContext();
		for (const under of [TASK_IN_PLAN, EVENT, RISK]) {
			const result = await listItems(context, { under, kind: 'task' });
			expect(result).toMatchObject({
				status: 'not_found',
				found: false,
				total: 0,
				items: []
			});
			expect(result.message).toBe(LIST_ITEMS_NO_PLACE_REASON);
		}
		expect(LIST_ITEMS_NO_PLACE_REASON).toContain(
			'project, sub-project, goal, plan, milestone or folder'
		);
		expect(LIST_ITEMS_NO_PLACE_REASON).toContain('"everything"');
		// The place is looked up among the five kinds that can hold things, nowhere else.
		expect([...new Set(calls.map((call) => call.table))].sort()).toEqual([
			'onto_documents',
			'onto_goals',
			'onto_milestones',
			'onto_plans',
			'onto_projects'
		]);
	});

	it('refuses a name where an id belongs, and unknown enum values', async () => {
		const { context, calls } = createContext();
		await expect(listItems(context, { under: 'Courses', kind: 'task' })).rejects.toThrow(
			LIST_ITEMS_UNDER_ERROR
		);
		await expect(listItems(context, { under: SUB, kind: 'event' as never })).rejects.toThrow(
			/kind must be one of: task, document, goal, plan, milestone/
		);
		await expect(
			listItems(context, { under: SUB, kind: 'task', state: 'late' as never })
		).rejects.toThrow(/state must be one of: open, done, overdue, any/);
		expect(calls).toHaveLength(0);
	});

	it('returns nothing, without widening the scope, when no project is readable', async () => {
		const { context } = createContext(seed(), new Set());
		const result = await listItems(context, { under: 'everything', kind: 'task' });
		expect(result).toMatchObject({ under: 'everything', total: 0, items: [] });
	});
});
