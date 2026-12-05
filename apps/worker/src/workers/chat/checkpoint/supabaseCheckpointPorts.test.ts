// apps/worker/src/workers/chat/checkpoint/supabaseCheckpointPorts.test.ts
//
// Checkpoint capture writes a project's thinking log and START HERE (paid model calls). A
// session scoped to a project its owner can only read must not be captured into it.
//
// Chats are private per person; a shared project's documents are not. loadProject decides who
// else can read them: with teammates on the project the thinking log is never written, and
// START HERE only from the owner's chat.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const accessible = vi.hoisted(() => vi.fn());
const session = vi.hoisted(() => ({
	id: 'session-1',
	user_id: 'user-1',
	context_type: 'project',
	entity_id: 'project-1',
	title: 'Plan',
	auto_title: null,
	capture_watermark_at: null
}));
/**
 * What each table's query resolves to (`rows` for a list read, `single` for maybeSingle), and
 * which tables were read.
 */
const db = vi.hoisted(() => ({
	rows: {} as Record<string, { data: unknown; error: unknown } | Error>,
	single: {} as Record<string, { data: unknown; error: unknown }>,
	tables: [] as string[]
}));
const ensureStartHere = vi.hoisted(() => vi.fn());
const gatewayWrite = vi.hoisted(() => vi.fn());
const gatewayStage = vi.hoisted(() => vi.fn());

vi.mock('../../../lib/supabase', () => {
	const from = (table: string) => {
		db.tables.push(table);
		const rows = () => {
			const canned = db.rows[table] ?? { data: null, error: null };
			return canned instanceof Error ? Promise.reject(canned) : Promise.resolve(canned);
		};
		const query: Record<string, unknown> = {};
		for (const method of ['select', 'eq', 'neq', 'is', 'in', 'order', 'limit']) {
			query[method] = () => query;
		}
		query.maybeSingle = () => Promise.resolve(db.single[table] ?? { data: null, error: null });
		query.then = (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
			rows().then(resolve, reject);
		return query;
	};
	return { supabase: { from, rpc: vi.fn() } };
});

vi.mock('../../../lib/projectAccess', () => ({ accessibleSessionProjectId: accessible }));

vi.mock('@buildos/shared-agent-ops/ontology/ontology-projects.service', async (original) => ({
	...(await original<Record<string, unknown>>()),
	ensureActorId: () => Promise.resolve('actor-me')
}));
vi.mock('@buildos/shared-agent-ops/ontology/start-here.service', async (original) => ({
	...(await original<Record<string, unknown>>()),
	ensureProjectStartHereDocument: ensureStartHere
}));
vi.mock('@buildos/shared-agent-ops/dates/civil-date', async (original) => ({
	...(await original<Record<string, unknown>>()),
	resolveUserCivilTimezone: () => Promise.resolve('America/New_York')
}));
vi.mock('@buildos/shared-agent-ops/gateway/op-execution-gateway', async (original) => ({
	...(await original<Record<string, unknown>>()),
	runGatewayWriteOp: gatewayWrite,
	stageGatewayWriteOp: gatewayStage
}));

import {
	type CheckpointToolCallRow,
	checkpointAudience,
	createSupabaseCheckpointPorts,
	turnTouchedProjectIds
} from './supabaseCheckpointPorts';

const PROJECT_SESSION = {
	id: 'session-1',
	userId: 'user-1',
	projectId: 'project-1',
	title: 'Plan'
};
const START_HERE = { id: 'start-here-1', content: '# START HERE', updatedAt: null };
const projectRow = (createdBy: string) => ({
	id: 'project-1',
	name: 'Book',
	description: null,
	created_at: '2026-01-01T00:00:00.000Z',
	created_by: createdBy
});

beforeEach(() => {
	accessible.mockReset();
	ensureStartHere.mockReset();
	ensureStartHere.mockResolvedValue({
		ok: true,
		document: { id: 'start-here-1', content: '# START HERE', updated_at: null }
	});
	gatewayWrite.mockReset();
	gatewayStage.mockReset();
	db.tables.length = 0;
	db.single = {
		chat_sessions: { data: session, error: null },
		onto_projects: { data: projectRow('actor-me'), error: null },
		// The thinking log read, and the "unchanged since capture read it" check before a save.
		onto_documents: {
			data: { id: 'log-1', content: '# Thinking log', updated_at: null },
			error: null
		}
	};
	db.rows = {
		onto_project_members: {
			data: [{ actor_id: 'actor-me', role_key: 'owner' }],
			error: null
		}
	};
});

describe('loadSession', () => {
	it('follows the session project only with write access', async () => {
		accessible.mockImplementation(async (_c, _u, _s, level?: string) =>
			level === 'write' ? null : 'project-1'
		);
		const ports = createSupabaseCheckpointPorts({ completeJson: vi.fn() });
		const loaded = await ports.loadSession({ sessionId: 'session-1', userId: 'user-1' });
		expect(accessible).toHaveBeenCalledWith(expect.anything(), 'user-1', session, 'write');
		expect(loaded).toMatchObject({ id: 'session-1', projectId: null });
		// The chat's kind rides along: capture attributes only Everything chats from receipts.
		expect(loaded).toMatchObject({ contextType: 'project' });
	});
});

describe('checkpointAudience', () => {
	const me = 'actor-me';
	const audience = (
		createdBy: string | null,
		members: Array<{ actor_id: string; role_key: string; kind?: string | null }>
	) => checkpointAudience({ actorId: me, createdBy, members });

	it('is solo when nobody else is on the project', () => {
		expect(audience(me, [])).toBe('solo');
		expect(audience(me, [{ actor_id: me, role_key: 'owner' }])).toBe('solo');
	});

	it('is the owner of a shared project for its creator, or a member with the owner role', () => {
		expect(audience(me, [{ actor_id: 'actor-teammate', role_key: 'editor' }])).toBe(
			'shared_owner'
		);
		expect(
			audience('actor-creator', [
				{ actor_id: 'actor-creator', role_key: 'owner' },
				{ actor_id: me, role_key: 'owner' }
			])
		).toBe('shared_owner');
	});

	it("is a teammate for an editor or viewer on someone else's project", () => {
		for (const role_key of ['editor', 'viewer']) {
			expect(
				audience('actor-creator', [
					{ actor_id: 'actor-creator', role_key: 'owner' },
					{ actor_id: me, role_key }
				])
			).toBe('shared_teammate');
		}
	});

	it('counts the creator as someone else even without a member row of their own', () => {
		expect(audience('actor-creator', [{ actor_id: me, role_key: 'editor' }])).toBe(
			'shared_teammate'
		);
		expect(audience('actor-creator', [])).toBe('shared_teammate');
		expect(audience(null, [])).toBe('shared_teammate');
	});

	// A member row can belong to an agent actor. An agent is not a teammate who reads the
	// documents, so it does not make a project shared.
	it('does not count an agent member as someone else', () => {
		expect(
			audience(me, [
				{ actor_id: me, role_key: 'owner', kind: 'human' },
				{ actor_id: 'actor-agent', role_key: 'editor', kind: 'agent' }
			])
		).toBe('solo');
		// A project an agent created, with one person on it: nobody else reads it.
		expect(
			audience('actor-agent', [
				{ actor_id: 'actor-agent', role_key: 'owner', kind: 'agent' },
				{ actor_id: me, role_key: 'editor', kind: 'human' }
			])
		).toBe('solo');
	});

	it('still counts a person next to an agent, and an actor of unknown kind', () => {
		expect(
			audience(me, [
				{ actor_id: 'actor-agent', role_key: 'editor', kind: 'agent' },
				{ actor_id: 'actor-teammate', role_key: 'viewer', kind: 'human' }
			])
		).toBe('shared_owner');
		expect(audience(me, [{ actor_id: 'actor-unknown', role_key: 'editor', kind: null }])).toBe(
			'shared_owner'
		);
		// An agent creator with no member row cannot be told apart from a person.
		expect(audience('actor-agent', [{ actor_id: me, role_key: 'editor', kind: 'human' }])).toBe(
			'shared_teammate'
		);
	});
});

describe('loadProject decides who can read the documents', () => {
	const load = async () => {
		const ports = createSupabaseCheckpointPorts({ completeJson: vi.fn() });
		return { ports, project: await ports.loadProject(PROJECT_SESSION) };
	};
	const documentWrite = { ok: true, data: { document: { id: 'doc', updated_at: null } } };

	it('solo project: loads the thinking log and allows both document writes', async () => {
		const { ports, project } = await load();

		expect(project).toMatchObject({
			audience: 'solo',
			startHere: { id: 'start-here-1' },
			thinkingLog: { id: 'log-1' }
		});
		// One read for the entity list, one for the thinking log.
		expect(db.tables.filter((table) => table === 'onto_documents')).toHaveLength(2);
		gatewayWrite.mockResolvedValue(documentWrite);
		await ports.saveThinkingLog({ session: PROJECT_SESSION, document: null, content: 'log' });
		expect(gatewayWrite).toHaveBeenCalledTimes(1);
	});

	it('shared project, owner chat: START HERE only, the thinking log is not read or written', async () => {
		db.rows.onto_project_members = {
			data: [
				{ actor_id: 'actor-me', role_key: 'owner' },
				{ actor_id: 'actor-teammate', role_key: 'editor' }
			],
			error: null
		};
		const { ports, project } = await load();

		expect(project).toMatchObject({
			audience: 'shared_owner',
			startHere: { id: 'start-here-1' },
			thinkingLog: null
		});
		// The only onto_documents read left is the entity list's, never the thinking log's.
		expect(db.tables.filter((table) => table === 'onto_documents')).toHaveLength(1);
		await expect(
			ports.saveThinkingLog({ session: PROJECT_SESSION, document: null, content: 'log' })
		).rejects.toThrow('may not write the thinking log');
		expect(gatewayWrite).not.toHaveBeenCalled();

		// START HERE still saves for the owner.
		gatewayWrite.mockResolvedValue(documentWrite);
		await ports.saveStartHere({
			session: PROJECT_SESSION,
			document: START_HERE,
			content: 'next'
		});
		expect(gatewayWrite).toHaveBeenCalledTimes(1);
		expect(gatewayWrite.mock.calls[0]![0]).toMatchObject({
			op: 'onto.document.update',
			args: { document_id: 'start-here-1' }
		});
	});

	it('shared project, teammate chat: no document is read, created or written', async () => {
		db.single.onto_projects = { data: projectRow('actor-owner'), error: null };
		db.rows.onto_project_members = {
			data: [
				{ actor_id: 'actor-owner', role_key: 'owner' },
				{ actor_id: 'actor-me', role_key: 'editor' }
			],
			error: null
		};
		const { ports, project } = await load();

		expect(project).toEqual({ audience: 'shared_teammate' });
		expect(ensureStartHere).not.toHaveBeenCalled();
		expect(db.tables).not.toContain('onto_documents');
		await expect(
			ports.saveThinkingLog({ session: PROJECT_SESSION, document: null, content: 'log' })
		).rejects.toThrow('may not write the thinking log');
		await expect(
			ports.saveStartHere({ session: PROJECT_SESSION, document: START_HERE, content: 'next' })
		).rejects.toThrow('may not write the START HERE');
		await expect(
			ports.stageStartHereReview({
				session: PROJECT_SESSION,
				document: START_HERE,
				content: 'next',
				rationale: 'why',
				supersedeRunIds: []
			})
		).rejects.toThrow('may not write the START HERE');
		expect(gatewayWrite).not.toHaveBeenCalled();
		expect(gatewayStage).not.toHaveBeenCalled();
	});

	it("reads each member's kind, so an agent member leaves the project solo", async () => {
		db.rows.onto_project_members = {
			data: [
				{ actor_id: 'actor-me', role_key: 'owner', actor: { kind: 'human' } },
				{ actor_id: 'actor-agent', role_key: 'editor', actor: { kind: 'agent' } }
			],
			error: null
		};
		expect((await load()).project).toMatchObject({ audience: 'solo' });

		db.rows.onto_project_members = {
			data: [
				{ actor_id: 'actor-me', role_key: 'owner', actor: { kind: 'human' } },
				{ actor_id: 'actor-agent', role_key: 'editor', actor: { kind: 'agent' } },
				{ actor_id: 'actor-teammate', role_key: 'editor', actor: { kind: 'human' } }
			],
			error: null
		};
		expect((await load()).project).toMatchObject({ audience: 'shared_owner' });
	});

	it.each([
		['the query returns an error', { data: null, error: { message: 'permission denied' } }],
		['the query throws', new Error('network down')]
	])(
		'writes nothing and leaves the chat for the next sweep when the member list cannot be read (%s)',
		async (_name, result) => {
			// The chatter created this project, so a readable member list would say solo.
			db.rows.onto_project_members = result;
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			try {
				const { ports, project } = await load();

				expect(project).toEqual({ audience: 'unknown' });
				expect(ensureStartHere).not.toHaveBeenCalled();
				expect(db.tables).not.toContain('onto_documents');
				expect(warn).toHaveBeenCalledTimes(1);
				expect(String(warn.mock.calls[0]![0])).toContain('could not read the members');
				// The write-time checks still fail closed.
				await expect(
					ports.saveThinkingLog({
						session: PROJECT_SESSION,
						document: null,
						content: 'log'
					})
				).rejects.toThrow('audience: not loaded');
				await expect(
					ports.saveStartHere({
						session: PROJECT_SESSION,
						document: START_HERE,
						content: 'next'
					})
				).rejects.toThrow('audience: not loaded');
				expect(gatewayWrite).not.toHaveBeenCalled();
			} finally {
				warn.mockRestore();
			}
		}
	);

	it('forgets an earlier answer when a later member read fails', async () => {
		const ports = createSupabaseCheckpointPorts({ completeJson: vi.fn() });
		expect(await ports.loadProject(PROJECT_SESSION)).toMatchObject({ audience: 'solo' });
		db.rows.onto_project_members = { data: null, error: { message: 'timeout' } };
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			expect(await ports.loadProject(PROJECT_SESSION)).toEqual({ audience: 'unknown' });
			await expect(
				ports.saveThinkingLog({ session: PROJECT_SESSION, document: null, content: 'log' })
			).rejects.toThrow('audience: not loaded');
		} finally {
			warn.mockRestore();
		}
	});

	it('refuses a document write when no project was loaded for the chat', async () => {
		const ports = createSupabaseCheckpointPorts({ completeJson: vi.fn() });
		await expect(
			ports.saveThinkingLog({ session: PROJECT_SESSION, document: null, content: 'log' })
		).rejects.toThrow('audience: not loaded');
		expect(gatewayWrite).not.toHaveBeenCalled();
	});
});

// A project chat can read and act in other projects. Capture leaves a turn out of this
// project's documents when its tool calls touched only other projects' records, so it needs to
// know which projects each turn touched. That is read off the stored tool calls: ids in
// structured fields, never words.
const HOME = '11111111-1111-4111-8111-111111111111';
const KITCHEN = '22222222-2222-4222-8222-222222222222';
const GARDEN = '33333333-3333-4333-8333-333333333333';

const call = (
	tool_name: string,
	parts: Partial<Omit<CheckpointToolCallRow, 'tool_name'>> = {}
): CheckpointToolCallRow => ({
	tool_name,
	arguments: {},
	result: null,
	affected_entities: [],
	...parts
});

describe('turnTouchedProjectIds', () => {
	const touched = (...calls: CheckpointToolCallRow[]) =>
		turnTouchedProjectIds(calls, HOME).sort();

	it('reads the project off a record the turn opened', () => {
		expect(
			touched(
				call('get_onto_task_details', {
					arguments: { task_id: 'task-1' },
					result: {
						task: { id: 'task-1', title: 'Cabinet install', project_id: KITCHEN }
					}
				})
			)
		).toEqual([KITCHEN]);
		expect(
			touched(
				call('read_document_section', {
					result: { document_id: 'doc-1', project_id: KITCHEN, content: 'Body' }
				})
			)
		).toEqual([KITCHEN]);
	});

	it('reads list, search and open-by-id results too', () => {
		expect(
			touched(
				call('list_items', {
					arguments: { under: KITCHEN, kind: 'task' },
					result: {
						total: 2,
						items: [
							{ kind: 'task', id: 'task-1', project_id: KITCHEN },
							{ kind: 'task', id: 'task-2', project_id: GARDEN }
						]
					}
				})
			)
		).toEqual([KITCHEN, GARDEN]);
		expect(
			touched(
				call('open_item', {
					arguments: { id: 'task-1' },
					result: {
						task: { id: 'task-1', project_id: KITCHEN.toUpperCase() },
						kind: 'task',
						where_it_sits: { line: 'Kitchen', chain: [] }
					}
				})
			)
		).toEqual([KITCHEN]);
		// A project opened by id: the row is the project itself.
		expect(
			touched(
				call('open_item', {
					arguments: { id: KITCHEN },
					result: { project: { id: KITCHEN, name: 'Kitchen' }, kind: 'project' }
				})
			)
		).toEqual([KITCHEN]);
	});

	it('reads the project a call was aimed at, as an object or as stored text', () => {
		expect(
			touched(call('list_onto_tasks', { arguments: { project_id: KITCHEN }, result: {} }))
		).toEqual([KITCHEN]);
		expect(
			touched(
				call('list_onto_tasks', { arguments: JSON.stringify({ project_id: HOME }) }),
				call('list_onto_tasks', { arguments: 'not json' })
			)
		).toEqual([HOME]);
	});

	// Any structured field that holds exactly this project's id means the turn worked here:
	// only ever a reason to keep the turn. Text that merely mentions the id does not count.
	it("finds the chat's own project under any field name, never another project", () => {
		expect(
			touched(
				call('propose_project_parent', {
					arguments: { project_id: KITCHEN, parent_project_id: HOME.toUpperCase() },
					result: { card: { parent: { id: HOME, name: 'Book' } } }
				})
			)
		).toEqual([HOME, KITCHEN]);
		expect(
			touched(
				call('propose_move_to_project', {
					arguments: { document_id: 'doc-1', destination_project_id: GARDEN },
					result: { card: { destination: { id: GARDEN }, note: `See project ${HOME}` } }
				})
			)
		).toEqual([]);
	});

	it('reads the project off each saved-change receipt', () => {
		expect(
			touched(
				call('create_onto_task', {
					arguments: { title: 'Order cabinets' },
					affected_entities: [
						{ kind: 'task', id: 'task-9', projectId: KITCHEN, operation: 'created' }
					]
				}),
				call('update_onto_project', {
					affected_entities: [{ kind: 'project', id: GARDEN, operation: 'updated' }]
				})
			)
		).toEqual([KITCHEN, GARDEN]);
	});

	it("gives a record that names no project to the chat's own project", () => {
		// A saved change whose receipt has no project, and an opened record whose row has none.
		expect(
			touched(
				call('delete_onto_task', {
					affected_entities: [{ kind: 'task', id: 'task-3', operation: 'deleted' }]
				})
			)
		).toEqual([HOME]);
		expect(
			touched(
				call('get_onto_goal_details', {
					result: { goal: { id: 'goal-1', name: 'Finish the draft' } }
				})
			)
		).toEqual([HOME]);
	});

	it('reports both projects for a turn that worked in two', () => {
		expect(
			touched(
				call('get_onto_task_details', {
					result: { task: { id: 'task-1', project_id: KITCHEN } }
				}),
				call('update_onto_task', {
					affected_entities: [{ kind: 'task', id: 'task-2', projectId: HOME }]
				})
			)
		).toEqual([HOME, KITCHEN]);
	});

	it('is empty when no project record was touched', () => {
		expect(touched()).toEqual([]);
		expect(
			touched(
				call('web_search', {
					arguments: { query: 'cabinet install kitchen project' },
					result: { content_redacted: true, results: [{ url: 'https://example.com' }] }
				}),
				call('search_knowledge', { result: { entities: [{ id: 'entity-1' }] } }),
				// A value that is not an id never counts as a project.
				call('list_onto_tasks', {
					arguments: { project_id: 'kitchen' },
					result: { tasks: [{ id: 'task-1', project_id: '' }] }
				})
			)
		).toEqual([]);
	});
});

describe('loadTurnProjects', () => {
	const SESSION = { id: 'session-1', userId: 'user-1', projectId: HOME, title: 'Plan' };
	const message = (id: string, role: string) => ({
		id,
		role,
		content: 'When is the cabinet install?',
		created_at: '2026-12-05T10:00:00.000Z'
	});
	const chat = [
		message('u1', 'user'),
		message('a1', 'assistant'),
		message('u2', 'user'),
		message('a2', 'assistant'),
		message('u3', 'user')
	];
	const turnRows = [
		{ id: 'turn-1', status: 'completed', user_message_id: 'u1', assistant_message_id: 'a1' },
		{ id: 'turn-2', status: 'failed', user_message_id: 'u2', assistant_message_id: null },
		{ id: 'turn-3', status: 'cancelled', user_message_id: 'u3', assistant_message_id: null }
	];
	const stored = (turn_run_id: string, row: CheckpointToolCallRow) => ({ turn_run_id, ...row });
	const load = () =>
		createSupabaseCheckpointPorts({ completeJson: vi.fn() }).loadTurnProjects!(SESSION, chat);

	it('says what each turn touched, in two reads for the whole batch', async () => {
		db.rows.chat_turn_runs = { data: turnRows, error: null };
		db.rows.chat_tool_executions = {
			data: [
				stored(
					'turn-1',
					call('open_item', { result: { task: { id: 'task-1', project_id: KITCHEN } } })
				),
				stored(
					'turn-2',
					call('get_onto_task_details', {
						result: { task: { id: 'task-1', project_id: KITCHEN } }
					})
				),
				stored(
					'turn-2',
					call('update_onto_task', {
						affected_entities: [{ kind: 'task', id: 'task-2', projectId: HOME }]
					})
				)
			],
			error: null
		};

		const turns = await load();

		expect(db.tables).toEqual(['chat_turn_runs', 'chat_tool_executions']);
		expect(turns.map((turn) => ({ ...turn, projectIds: [...turn.projectIds].sort() }))).toEqual(
			[
				{ userMessageId: 'u1', assistantMessageId: 'a1', projectIds: [KITCHEN] },
				{ userMessageId: 'u2', assistantMessageId: null, projectIds: [HOME, KITCHEN] },
				// A turn with no tool calls touched nothing.
				{ userMessageId: 'u3', assistantMessageId: null, projectIds: [] }
			]
		);
	});

	it('says nothing about a turn that is still running, so capture keeps it', async () => {
		db.rows.chat_turn_runs = {
			data: [turnRows[0], { ...turnRows[1], status: 'running' }],
			error: null
		};
		db.rows.chat_tool_executions = {
			data: [
				stored(
					'turn-2',
					call('open_item', { result: { task: { id: 'task-1', project_id: KITCHEN } } })
				)
			],
			error: null
		};

		expect(await load()).toEqual([
			{ userMessageId: 'u1', assistantMessageId: 'a1', projectIds: [] }
		]);
	});

	it('reads nothing when the batch has no user message or no turn', async () => {
		const ports = createSupabaseCheckpointPorts({ completeJson: vi.fn() });
		expect(await ports.loadTurnProjects!(SESSION, [message('a1', 'assistant')])).toEqual([]);
		expect(db.tables).toEqual([]);

		db.rows.chat_turn_runs = { data: [], error: null };
		expect(await load()).toEqual([]);
		expect(db.tables).toEqual(['chat_turn_runs']);
	});

	it.each([
		['the turns', 'chat_turn_runs'],
		['the tool calls', 'chat_tool_executions']
	])('throws when %s cannot be read, so capture keeps every message', async (_name, table) => {
		db.rows.chat_turn_runs = { data: turnRows, error: null };
		db.rows.chat_tool_executions = { data: [], error: null };
		db.rows[table] = { data: null, error: { message: 'statement timeout' } };

		await expect(load()).rejects.toMatchObject({ message: 'statement timeout' });
	});

	it('says nothing about any turn when the page of tool calls is full', async () => {
		db.rows.chat_turn_runs = { data: turnRows, error: null };
		db.rows.chat_tool_executions = {
			data: Array.from({ length: 300 }, () =>
				stored(
					'turn-1',
					call('open_item', { result: { task: { id: 'task-1', project_id: KITCHEN } } })
				)
			),
			error: null
		};
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			expect(await load()).toEqual([]);
			expect(String(warn.mock.calls[0]![0])).toContain('keeping every turn');
		} finally {
			warn.mockRestore();
		}
	});
});
