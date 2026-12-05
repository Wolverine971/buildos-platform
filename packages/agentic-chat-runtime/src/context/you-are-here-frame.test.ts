// packages/agentic-chat-runtime/src/context/you-are-here-frame.test.ts
//
// "You Are Here": what the loader adds so a chat knows where the opened item sits, what is
// next to it, and, in a shared project, which open tasks belong to the signed-in person.
// A solo project with nothing focused must add no reads and no `frame` key.
import type { Database } from '@buildos/shared-types';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { createFastChatContextLoader } from './context-loader';
import type { GlobalContextData, ProjectContextData } from './context-models';
import { loadAssignedOpenTasks, readFocusLinks } from './you-are-here-frame';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ME = '22222222-2222-4222-8222-222222222222';
const JANE = '33333333-3333-4333-8333-333333333333';
const PROJECT = '44444444-4444-4444-8444-444444444444';
const PARENT = '44444444-4444-4444-8444-000000000000';
const GOAL = '55555555-5555-4555-8555-555555555555';
const PLAN = '66666666-6666-4666-8666-666666666666';
const TASK = '77777777-7777-4777-8777-777777777777';
const SIBLING_OPEN = '77777777-7777-4777-8777-000000000001';
const SIBLING_DONE = '77777777-7777-4777-8777-000000000002';
const BLOCKER = '77777777-7777-4777-8777-000000000003';
const NEXT = '77777777-7777-4777-8777-000000000004';
const GONE = '77777777-7777-4777-8777-000000000005';
const DOC = '88888888-8888-4888-8888-888888888888';
const FOLDER = '88888888-8888-4888-8888-000000000001';
const EVENT = '99999999-9999-4999-8999-999999999999';

type Row = Record<string, unknown>;
type Query = {
	table: string;
	/** Every filter call, in order: ['eq', 'project_id', '...']. */
	calls: Array<[string, ...unknown[]]>;
	eq: (column: string) => unknown;
	in: (column: string) => unknown[] | undefined;
	single: boolean;
};

function edge(src_kind: string, src_id: string, rel: string, dst_kind: string, dst_id: string) {
	return { src_kind, src_id, rel, dst_kind, dst_id };
}

/**
 * A client whose tables answer from one function per table. Records every table read so a
 * test can say which reads a chat paid for.
 */
function fakeClient(options: {
	rpc: Record<string, unknown>;
	tables?: Record<string, (query: Query) => Row[] | Row | null>;
}) {
	const reads: Query[] = [];
	const rpc = vi.fn(async (fn: string) =>
		fn in options.rpc
			? { data: options.rpc[fn], error: null }
			: { data: null, error: { message: `no reply for ${fn}` } }
	);
	const from = vi.fn((table: string) => {
		const query: Query = {
			table,
			calls: [],
			single: false,
			eq: (column) => query.calls.find(([op, col]) => op === 'eq' && col === column)?.[2],
			in: (column) =>
				query.calls.find(([op, col]) => op === 'in' && col === column)?.[2] as
					| unknown[]
					| undefined
		};
		reads.push(query);
		const answer = () => {
			const rows = options.tables?.[table]?.(query) ?? [];
			if (query.single) {
				return { data: Array.isArray(rows) ? (rows[0] ?? null) : rows, error: null };
			}
			const list = Array.isArray(rows) ? rows : rows ? [rows] : [];
			return { data: list, error: null, count: list.length };
		};
		const chain: unknown = new Proxy(
			{},
			{
				get(_target, prop) {
					if (prop === 'then') {
						return (resolve: (value: unknown) => unknown) => resolve(answer());
					}
					return (...args: unknown[]) => {
						if (prop === 'maybeSingle' || prop === 'single') query.single = true;
						else query.calls.push([String(prop), ...args]);
						return chain;
					};
				}
			}
		);
		return chain;
	});
	return {
		client: { rpc, from } as unknown as SupabaseClient<Database>,
		reads,
		rpc,
		from,
		tablesRead: () => [...new Set(reads.map((query) => query.table))].sort()
	};
}

function summary(overrides: Row = {}) {
	return {
		id: PROJECT,
		name: 'Launch Alpha',
		kind: 'project',
		state_key: 'active',
		type_key: 'project.base',
		created_at: '2026-11-01T00:00:00Z',
		updated_at: '2026-12-01T00:00:00Z',
		access_role: 'owner',
		access_level: 'admin',
		is_shared: false,
		...overrides
	};
}

const SOLO_MEMBERS = [
	{ id: 'm-1', actor_id: ME, actor_name: 'DJ', role_key: 'owner', access: 'admin' }
];
const SHARED_MEMBERS = [
	{ id: 'm-1', actor_id: JANE, actor_name: 'Jane', role_key: 'owner', access: 'admin' },
	{ id: 'm-2', actor_id: ME, actor_name: 'DJ', role_key: 'editor', access: 'write' }
];

function projectPayload(overrides: Row = {}) {
	return {
		project: {
			id: PROJECT,
			name: 'Launch Alpha',
			state_key: 'active',
			description: null,
			updated_at: '2026-12-01T00:00:00Z'
		},
		tasks: [],
		documents: [],
		members: SOLO_MEMBERS,
		...overrides
	};
}

/** What the hierarchy read returns for a sub-project whose parent the person can open. */
const FAMILY_WITH_PARENT = {
	project_id: PROJECT,
	parent: { id: PARENT, name: 'Wayne Strategies', state_key: 'active', child_count: 1 },
	shelf: [],
	children: []
};

function rpcReplies(payload: Row, summaries: Row[] = [summary()], family: Row | null = null) {
	return {
		load_fastchat_context: payload,
		ensure_actor_for_user: ME,
		onto_project_family_v1: family,
		get_onto_project_summaries_v1: summaries
	};
}

async function loadProject(
	fake: ReturnType<typeof fakeClient>,
	focus?: { type: 'task' | 'goal' | 'document'; id: string }
) {
	const loader = createFastChatContextLoader({ logger: { warn: vi.fn() } });
	const onError = vi.fn();
	const context = await loader.loadFastChatPromptContext({
		supabase: fake.client,
		userId: USER_ID,
		contextType: 'project',
		entityId: PROJECT,
		projectFocus: focus
			? {
					focusType: focus.type,
					focusEntityId: focus.id,
					focusEntityName: null,
					projectId: PROJECT,
					projectName: 'Launch Alpha'
				}
			: null,
		onError
	});
	return { data: context.data as ProjectContextData, onError };
}

/** Every table a frame read can touch. A chat with nothing to add reads none of them. */
const FRAME_TABLES = [
	'onto_edges',
	'onto_events',
	'onto_goals',
	'onto_milestones',
	'onto_plans',
	'onto_projects',
	'onto_task_assignees',
	'onto_tasks'
];
const frameTablesRead = (fake: ReturnType<typeof fakeClient>) =>
	fake.tablesRead().filter((table) => FRAME_TABLES.includes(table));

describe('readFocusLinks', () => {
	const linkedEntities = {
		plan: [{ id: PLAN, name: 'Beta rollout', state_key: 'active' }],
		goal: [{ id: GOAL, name: '100 beta users', state_key: 'active' }],
		task: [
			{ id: BLOCKER, title: 'Pick the invite list', state_key: 'done' },
			{ id: NEXT, title: 'Announce the beta', state_key: 'todo', due_at: '2026-12-10' }
		]
	};

	it('reads the home, what it waits on and what waits on it, whatever the link is called', () => {
		const links = readFocusLinks({
			focusKind: 'task',
			focusId: TASK,
			linkedEntities,
			edges: [
				// The same meaning under a current name, an old name and an old direction.
				edge('goal', GOAL, 'has_task', 'task', TASK),
				edge('task', TASK, 'belongs_to_plan', 'plan', PLAN),
				edge('task', TASK, 'depends_on', 'task', BLOCKER),
				edge('task', TASK, 'blocks', 'task', NEXT),
				// The other end was deleted or archived, so the context read returned no record.
				edge('task', TASK, 'depends_on', 'task', GONE)
			]
		});
		// A task's plan wins over its goal: the nearest home.
		expect(links.container).toEqual({ kind: 'plan', id: PLAN, title: 'Beta rollout' });
		expect(links.waitsOn.map((item) => item.id)).toEqual([BLOCKER]);
		expect(links.comesBefore).toEqual([
			{
				kind: 'task',
				id: NEXT,
				title: 'Announce the beta',
				state_key: 'todo',
				date: '2026-12-10'
			}
		]);
		expect(links.inside).toEqual([]);
	});

	it('lists what sits directly under a goal, open first, and a document’s linked tasks', () => {
		const under = readFocusLinks({
			focusKind: 'goal',
			focusId: GOAL,
			linkedEntities: {
				plan: [{ id: PLAN, name: 'Beta rollout', state_key: 'active' }],
				task: [
					{ id: SIBLING_DONE, title: 'Draft the pitch', state_key: 'done' },
					{ id: SIBLING_OPEN, title: 'Line up partners', state_key: 'todo' }
				]
			},
			edges: [
				edge('goal', GOAL, 'has_task', 'task', SIBLING_DONE),
				edge('goal', GOAL, 'has_task', 'task', SIBLING_OPEN),
				edge('goal', GOAL, 'has_plan', 'plan', PLAN),
				// Not a home: a plan that supports the goal is not filed under it.
				edge('task', BLOCKER, 'supports_goal', 'goal', GOAL)
			]
		});
		expect(under.inside.map((item) => item.id)).toEqual([PLAN, SIBLING_OPEN, SIBLING_DONE]);
		expect(under.container).toBeNull();

		const doc = readFocusLinks({
			focusKind: 'document',
			focusId: DOC,
			linkedEntities: { task: [{ id: TASK, title: 'Send beta invites', state_key: 'todo' }] },
			edges: [edge('task', TASK, 'task_has_document', 'document', DOC)]
		});
		expect(doc.linkedTasks.map((item) => item.id)).toEqual([TASK]);
	});
});

describe('a project chat with nothing to add', () => {
	it('pays no extra read and carries no frame in a solo project', async () => {
		const fake = fakeClient({ rpc: rpcReplies(projectPayload()) });
		const { data, onError } = await loadProject(fake);
		expect('frame' in data).toBe(false);
		expect(frameTablesRead(fake)).toEqual([]);
		expect(onError).not.toHaveBeenCalled();
	});
});

describe('a project chat in a shared project', () => {
	it('lists the signed-in person’s open tasks, from one read filtered to their actor', async () => {
		const fake = fakeClient({
			rpc: rpcReplies(projectPayload({ members: SHARED_MEMBERS }), [
				summary({ access_role: 'editor', access_level: 'write', is_shared: true })
			]),
			tables: {
				onto_tasks: () => [
					{
						id: TASK,
						title: 'Send beta invites',
						state_key: 'todo',
						due_at: '2026-12-04T17:00:00Z',
						onto_task_assignees: [{ assignee_actor_id: ME }]
					}
				]
			}
		});
		const { data, onError } = await loadProject(fake);
		expect(data.frame).toEqual({
			assigned_to_viewer: {
				items: [
					{
						kind: 'task',
						id: TASK,
						title: 'Send beta invites',
						state_key: 'todo',
						date: '2026-12-04T17:00:00Z'
					}
				],
				total: 1
			}
		});
		// The only read added: the person's own open tasks in this project.
		expect(frameTablesRead(fake)).toEqual(['onto_tasks']);
		const read = fake.reads.find((query) => query.table === 'onto_tasks')!;
		expect(read.eq('project_id')).toBe(PROJECT);
		expect(read.eq('onto_task_assignees.assignee_actor_id')).toBe(ME);
		expect(read.in('state_key')).toEqual(['todo', 'in_progress', 'blocked']);
		// One actor lookup, shared with the role read.
		expect(fake.rpc.mock.calls.filter(([fn]) => fn === 'ensure_actor_for_user')).toHaveLength(
			1
		);
		expect(onError).not.toHaveBeenCalled();
	});

	it('says the person has none when the read comes back empty', async () => {
		const fake = fakeClient({ rpc: rpcReplies(projectPayload({ members: SHARED_MEMBERS })) });
		const { data } = await loadProject(fake);
		expect(data.frame).toEqual({ assigned_to_viewer: { items: [], total: 0 } });
	});

	it('leaves the list out when the read fails, and still loads the project', async () => {
		const fake = fakeClient({
			rpc: rpcReplies(projectPayload({ members: SHARED_MEMBERS })),
			tables: {
				onto_tasks: () => {
					throw new Error('boom');
				}
			}
		});
		const { data, onError } = await loadProject(fake);
		expect(data.project.id).toBe(PROJECT);
		expect('frame' in data).toBe(false);
		expect(onError).toHaveBeenCalledWith(
			expect.objectContaining({ stage: 'query.frame.assigned_to_viewer' })
		);
	});
});

describe('a project chat opened on one task', () => {
	const focusedPayload = projectPayload({
		focus_entity_type: 'task',
		focus_entity_id: TASK,
		focus_entity_full: { id: TASK, title: 'Send beta invites', state_key: 'todo' },
		linked_edges: [
			edge('plan', PLAN, 'has_task', 'task', TASK),
			edge('task', TASK, 'depends_on', 'task', BLOCKER)
		],
		linked_entities: {
			plan: [{ id: PLAN, name: 'Beta rollout', state_key: 'active' }],
			task: [{ id: BLOCKER, title: 'Pick the invite list', state_key: 'done' }]
		}
	});
	const projectEdges = [
		edge('goal', GOAL, 'has_plan', 'plan', PLAN),
		edge('plan', PLAN, 'has_task', 'task', TASK),
		edge('plan', PLAN, 'has_task', 'task', SIBLING_OPEN),
		edge('plan', PLAN, 'has_task', 'task', SIBLING_DONE)
	];
	const tables: Record<string, (query: Query) => Row[] | Row | null> = {
		onto_tasks: (query) => {
			const ids = (query.in('id') ?? []) as string[];
			const all: Row[] = [
				{ id: TASK, title: 'Send beta invites', project_id: PROJECT, state_key: 'todo' },
				{
					id: SIBLING_DONE,
					title: 'Draft the invite email',
					state_key: 'done',
					completed_at: '2026-12-01T00:00:00Z'
				},
				{
					id: SIBLING_OPEN,
					title: 'Write the launch post',
					state_key: 'in_progress',
					due_at: '2026-12-08T17:00:00Z'
				}
			];
			return all.filter((row) => ids.includes(String(row.id)));
		},
		onto_projects: (query) =>
			[
				{ id: PROJECT, name: 'Launch Alpha', kind: 'project', parent_project_id: PARENT },
				{ id: PARENT, name: 'Wayne Strategies', kind: 'project', parent_project_id: null }
			].filter((row) => ((query.in('id') ?? []) as string[]).includes(row.id)),
		onto_edges: () => projectEdges,
		onto_goals: () => [{ id: GOAL, name: '100 beta users', project_id: PROJECT }],
		onto_plans: () => [{ id: PLAN, name: 'Beta rollout', project_id: PROJECT }],
		onto_task_assignees: () => [
			{ task_id: TASK, assignee_actor_id: ME, assignee: { id: ME, name: null } },
			{ task_id: TASK, assignee_actor_id: JANE, assignee: { id: JANE, name: 'Jane' } }
		]
	};

	it('says where it sits, who has it, what it waits on and what is beside it', async () => {
		const fake = fakeClient({
			rpc: rpcReplies(focusedPayload, [summary()], FAMILY_WITH_PARENT),
			tables
		});
		const { data, onError } = await loadProject(fake, { type: 'task', id: TASK });
		expect(data.frame).toEqual({
			path: [
				{ kind: 'project', id: PARENT, title: 'Wayne Strategies' },
				{ kind: 'project', id: PROJECT, title: 'Launch Alpha' },
				{ kind: 'goal', id: GOAL, title: '100 beta users' },
				{ kind: 'plan', id: PLAN, title: 'Beta rollout' }
			],
			task: {
				// An actor row with no name falls back to the member list.
				assignees: ['DJ', 'Jane'],
				waits_on: {
					items: [
						{
							kind: 'task',
							id: BLOCKER,
							title: 'Pick the invite list',
							state_key: 'done',
							date: null
						}
					],
					total: 1
				},
				beside: {
					container: { kind: 'plan', id: PLAN, title: 'Beta rollout' },
					// Open first, and never the focused task itself.
					items: [
						{
							kind: 'task',
							id: SIBLING_OPEN,
							title: 'Write the launch post',
							state_key: 'in_progress',
							date: '2026-12-08T17:00:00Z'
						},
						{
							kind: 'task',
							id: SIBLING_DONE,
							title: 'Draft the invite email',
							state_key: 'done',
							date: null
						}
					],
					total: 2
				}
			}
		});
		// A solo project: nobody else to tell apart, so no "assigned to you" list.
		expect(data.frame?.assigned_to_viewer).toBeUndefined();
		expect(onError).not.toHaveBeenCalled();
	});

	it('names the parent project only when the hierarchy read returned it', async () => {
		const fake = fakeClient({ rpc: rpcReplies(focusedPayload), tables });
		const { data } = await loadProject(fake, { type: 'task', id: TASK });
		expect(data.frame?.path?.map((step) => step.title)).toEqual([
			'Launch Alpha',
			'100 beta users',
			'Beta rollout'
		]);
	});

	it('uses nothing about the focus when the project read did not return it', async () => {
		const fake = fakeClient({
			rpc: rpcReplies(projectPayload({ focus_entity_full: null })),
			tables
		});
		const { data } = await loadProject(fake, { type: 'task', id: TASK });
		expect('frame' in data).toBe(false);
		// The project read is what authorizes the focus: without it, no query about the item.
		expect(frameTablesRead(fake)).toEqual([]);
	});

	it('drops a place that is in another project', async () => {
		const fake = fakeClient({
			rpc: rpcReplies(focusedPayload),
			tables: {
				...tables,
				onto_tasks: (query) =>
					(tables.onto_tasks!(query) as Row[]).map((row) =>
						row.id === TASK ? { ...row, project_id: PARENT } : row
					)
			}
		});
		const { data } = await loadProject(fake, { type: 'task', id: TASK });
		expect(data.frame?.path).toBeUndefined();
		expect(data.frame?.task?.assignees).toEqual(['DJ', 'Jane']);
	});
});

describe('a project chat opened on one document', () => {
	it('gives the folders it sits in and each linked task’s own path', async () => {
		const fake = fakeClient({
			rpc: rpcReplies(
				projectPayload({
					focus_entity_type: 'document',
					focus_entity_id: DOC,
					focus_entity_full: {
						id: DOC,
						title: 'Launch plan',
						type_key: 'document.default'
					},
					linked_edges: [edge('task', TASK, 'references', 'document', DOC)],
					linked_entities: {
						task: [{ id: TASK, title: 'Send beta invites', state_key: 'todo' }]
					}
				})
			),
			tables: {
				onto_documents: (query) => {
					const ids = (query.in('id') ?? []) as string[];
					return [
						{ id: DOC, title: 'Launch plan', project_id: PROJECT },
						{ id: FOLDER, title: 'Marketing', project_id: PROJECT }
					].filter((row) => ids.includes(row.id));
				},
				onto_tasks: () => [{ id: TASK, title: 'Send beta invites', project_id: PROJECT }],
				onto_projects: () => [
					{
						id: PROJECT,
						name: 'Launch Alpha',
						kind: 'project',
						parent_project_id: null,
						doc_structure: {
							version: 1,
							root: [{ id: FOLDER, order: 0, children: [{ id: DOC, order: 0 }] }]
						}
					}
				],
				onto_edges: () => [edge('plan', PLAN, 'has_task', 'task', TASK)],
				onto_plans: () => [{ id: PLAN, name: 'Beta rollout', project_id: PROJECT }]
			}
		});
		const { data } = await loadProject(fake, { type: 'document', id: DOC });
		expect(data.frame).toEqual({
			path: [
				{ kind: 'project', id: PROJECT, title: 'Launch Alpha' },
				{ kind: 'folder', id: FOLDER, title: 'Marketing' }
			],
			linked_tasks: {
				items: [
					{
						kind: 'task',
						id: TASK,
						title: 'Send beta invites',
						state_key: 'todo',
						date: null,
						path: [
							{ kind: 'project', id: PROJECT, title: 'Launch Alpha' },
							{ kind: 'plan', id: PLAN, title: 'Beta rollout' }
						]
					}
				],
				total: 1
			}
		});
	});
});

describe('a calendar chat opened from an event', () => {
	const globalPayload = {
		projects: [],
		project_intelligence: {
			generated_at: '2026-12-05T00:00:00Z',
			scope: 'global',
			overdue_or_due_soon: [],
			upcoming_work: [],
			recent_changes: [],
			project_summaries: []
		}
	};
	const eventRow = (owner: Row) => ({
		id: EVENT,
		title: 'Work block: beta invites',
		start_at: '2026-12-07T14:30:00Z',
		end_at: '2026-12-07T15:30:00Z',
		all_day: false,
		project_id: PROJECT,
		state_key: 'scheduled',
		location: null,
		description: null,
		...owner
	});
	const calendarClient = (owner: Row) =>
		fakeClient({
			rpc: {
				load_fastchat_context: globalPayload,
				ensure_actor_for_user: ME,
				ensure_workspace_project: null,
				get_onto_project_summaries_v1: [],
				list_calendar_items: []
			},
			tables: {
				onto_events: () => [eventRow(owner)],
				onto_tasks: () => [
					{
						id: TASK,
						title: 'Send beta invites',
						project_id: PROJECT,
						state_key: 'in_progress',
						due_at: '2026-12-08T17:00:00Z'
					}
				],
				onto_projects: () => [
					{ id: PROJECT, name: 'Launch Alpha', kind: 'project', parent_project_id: null }
				],
				onto_task_assignees: () => [
					{ task_id: TASK, assignee_actor_id: JANE, assignee: { id: JANE, name: 'Jane' } }
				]
			}
		});
	const loadCalendar = async (fake: ReturnType<typeof fakeClient>) => {
		const loader = createFastChatContextLoader({ logger: { warn: vi.fn() } });
		const context = await loader.loadFastChatPromptContext({
			supabase: fake.client,
			userId: USER_ID,
			contextType: 'calendar',
			entityId: EVENT
		});
		return context.data as GlobalContextData;
	};

	it('says which project and task the event belongs to, and one line on that task', async () => {
		const data = await loadCalendar(
			calendarClient({ owner_entity_type: 'task', owner_entity_id: TASK })
		);
		expect(data.calendar_view?.opened_event?.id).toBe(EVENT);
		expect(data.frame).toEqual({
			path: [
				{ kind: 'project', id: PROJECT, title: 'Launch Alpha' },
				{ kind: 'task', id: TASK, title: 'Send beta invites' }
			],
			owner_task: {
				kind: 'task',
				id: TASK,
				title: 'Send beta invites',
				state_key: 'in_progress',
				date: '2026-12-08T17:00:00Z',
				assignees: ['Jane']
			}
		});
		// The event row keeps its shape: nothing new rides on the calendar view itself.
		expect(data.calendar_view?.opened_event).not.toHaveProperty('owner_entity_id');
	});

	it('adds nothing for an event that belongs to no task', async () => {
		const fake = calendarClient({ owner_entity_type: 'standalone', owner_entity_id: null });
		const data = await loadCalendar(fake);
		expect(data.calendar_view?.opened_event?.id).toBe(EVENT);
		expect('frame' in data).toBe(false);
		expect(fake.tablesRead()).not.toContain('onto_task_assignees');
	});
});

describe('loadAssignedOpenTasks', () => {
	it('keeps the full count when more tasks match than are returned', async () => {
		const fake = fakeClient({ rpc: {} });
		// The database answers with the first page and the exact count.
		fake.from.mockImplementationOnce((() => {
			const chain: unknown = new Proxy(
				{},
				{
					get(_target, prop) {
						if (prop === 'then') {
							return (resolve: (value: unknown) => unknown) =>
								resolve({
									data: [
										{ id: TASK, title: 'Send beta invites', state_key: 'todo' }
									],
									error: null,
									count: 23
								});
						}
						return () => chain;
					}
				}
			);
			return chain;
		}) as never);
		const list = await loadAssignedOpenTasks(
			fake.client,
			{ projectId: PROJECT, actorId: ME, openTaskStates: ['todo'] },
			vi.fn()
		);
		expect(list).toMatchObject({ total: 23 });
		expect(list?.items).toHaveLength(1);
	});
});
