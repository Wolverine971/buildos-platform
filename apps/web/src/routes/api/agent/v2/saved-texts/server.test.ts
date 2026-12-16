// apps/web/src/routes/api/agent/v2/saved-texts/server.test.ts
//
// Tasker 178: the "Saved for this chat" endpoints. GET lists one chat's saved texts for its
// owner; POST .../save-to-project copies one into a normal document, once.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	ensureWorkspaceProjectId: vi.fn(),
	createOrMergeDocumentVersion: vi.fn(),
	addDocumentToTree: vi.fn(),
	deleteDocumentInTree: vi.fn(),
	logOntologyApiError: vi.fn(),
	logCreateAsync: vi.fn(),
	queueProjectLoopBurstAsync: vi.fn(),
	admin: null as unknown
}));

vi.mock('@buildos/shared-agent-ops/ontology/ontology-projects.service', () => ({
	ensureWorkspaceProjectId: mocks.ensureWorkspaceProjectId
}));
vi.mock('$lib/services/ontology/versioning.service', () => ({
	createOrMergeDocumentVersion: mocks.createOrMergeDocumentVersion,
	toDocumentSnapshot: (document: Record<string, unknown>) => ({ title: document.title })
}));
vi.mock('$lib/services/ontology/doc-structure.service', () => ({
	addDocumentToTree: mocks.addDocumentToTree,
	deleteDocumentInTree: mocks.deleteDocumentInTree
}));
vi.mock('$lib/server/ontology-api-error-logging', () => ({
	logOntologyApiError: mocks.logOntologyApiError
}));
vi.mock('$lib/services/async-activity-logger', () => ({ logCreateAsync: mocks.logCreateAsync }));
vi.mock('$lib/server/project-loop-burst.service', () => ({
	queueProjectLoopBurstAsync: mocks.queueProjectLoopBurstAsync,
	shouldSkipProjectLoopBurst: (request: Request) =>
		request.headers.get('X-Skip-Project-Loop-Burst') === 'true'
}));
vi.mock('$lib/supabase/admin', () => ({ createAdminSupabaseClient: () => mocks.admin }));
vi.mock('$lib/utils/api-response', async (importOriginal) => {
	const original = await importOriginal<typeof import('$lib/utils/api-response')>();
	class QuietApiResponse extends original.ApiResponse {
		static override internalError(_error: unknown, message?: string) {
			return original.ApiResponse.error(message ?? 'Internal server error', 500);
		}
	}
	return { ...original, ApiResponse: QuietApiResponse };
});

import { GET } from './+server';
import { POST } from './[id]/save-to-project/+server';

const ME = 'a1000000-0000-4000-8000-000000000001';
const SOMEONE_ELSE = 'a2000000-0000-4000-8000-000000000002';
const CHAT = 'c1000000-0000-4000-8000-000000000001';
const THEIR_CHAT = 'c2000000-0000-4000-8000-000000000002';
const PROJECT = 'b1000000-0000-4000-8000-000000000001';
const WORKSPACE = 'b9000000-0000-4000-8000-000000000009';
const SAVED = 'd1000000-0000-4000-8000-000000000001';
const THEIR_SAVED = 'd2000000-0000-4000-8000-000000000002';
const MESSAGE = 'e1000000-0000-4000-8000-000000000001';

// Fictional, with trailing spaces and odd line ends that a copy must keep exactly.
const STORED_TEXT = `# Dune survey, week 2  \r\n\nPlot A: 14 nests.\n\tPlot B: 9 nests, one flooded.  \n${'Wind from the west, steady. '.repeat(60)}`;

type Row = Record<string, unknown>;
type Tables = Record<string, Row[] | 'missing'>;
type Filter = { kind: 'eq' | 'is' | 'in' | 'contains'; column: string; value: unknown };
type Query = {
	table: string;
	op: 'select' | 'insert' | 'update';
	filters: Filter[];
	payload?: Row;
	head?: boolean;
};

function contains(actual: unknown, expected: unknown): boolean {
	if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
		if (!actual || typeof actual !== 'object') return false;
		return Object.entries(expected).every(([key, value]) =>
			contains((actual as Row)[key], value)
		);
	}
	return actual === expected;
}

function matches(row: Row, filters: Filter[]): boolean {
	return filters.every((filter) => {
		const value = row[filter.column];
		if (filter.kind === 'eq') return value === filter.value;
		if (filter.kind === 'is') return (value ?? null) === filter.value;
		if (filter.kind === 'in') return (filter.value as unknown[]).includes(value);
		return contains(value, filter.value);
	});
}

/** A tiny in-memory Supabase: enough of the query builder for these routes. */
function fakeClient(
	tables: Tables,
	rpc: Record<string, (args: Row) => unknown> = {}
): { client: any; queries: Query[] } {
	const queries: Query[] = [];
	let nextId = 1;
	function run(query: Query, mode: 'many' | 'maybeSingle' | 'single') {
		queries.push(query);
		const table = tables[query.table];
		if (table === 'missing') {
			return { data: null, error: { code: 'PGRST205', message: 'table not found' } };
		}
		const rows = table ?? (tables[query.table] = []);
		if (query.op === 'insert') {
			const row = { id: `f0000000-0000-4000-8000-00000000000${nextId++}`, ...query.payload };
			(rows as Row[]).push(row);
			return { data: row, error: null };
		}
		const found = (rows as Row[]).filter((row) => matches(row, query.filters));
		if (query.op === 'update') {
			for (const row of found) Object.assign(row, query.payload);
			return { data: found.map((row) => ({ id: row.id })), error: null };
		}
		if (query.head) return { data: null, count: found.length, error: null };
		if (mode === 'many') return { data: found, error: null };
		return { data: found[0] ?? null, error: null };
	}
	const client = {
		rpc: vi.fn(async (fn: string, args: Row) => ({
			data: rpc[fn] ? rpc[fn](args) : null,
			error: null
		})),
		from(table: string) {
			const query: Query = { table, op: 'select', filters: [] };
			const api: any = {
				select(_columns?: string, options?: { head?: boolean }) {
					if (query.op === 'select') query.head = options?.head;
					return api;
				},
				insert(payload: Row) {
					query.op = 'insert';
					query.payload = payload;
					return api;
				},
				update(payload: Row) {
					query.op = 'update';
					query.payload = payload;
					return api;
				},
				eq: (column: string, value: unknown) => (
					query.filters.push({ kind: 'eq', column, value }),
					api
				),
				is: (column: string, value: unknown) => (
					query.filters.push({ kind: 'is', column, value }),
					api
				),
				in: (column: string, value: unknown) => (
					query.filters.push({ kind: 'in', column, value }),
					api
				),
				contains: (column: string, value: unknown) => (
					query.filters.push({ kind: 'contains', column, value }),
					api
				),
				order: () => api,
				limit: () => api,
				maybeSingle: async () => run(query, 'maybeSingle'),
				single: async () => run(query, 'single'),
				then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
					Promise.resolve(run(query, 'many')).then(resolve, reject)
			};
			return api;
		}
	};
	return { client, queries };
}

function world(overrides: Partial<Tables> = {}): Tables {
	return {
		chat_sessions: [
			{
				id: CHAT,
				user_id: ME,
				context_type: 'project',
				entity_id: PROJECT,
				agent_metadata: null
			},
			{
				id: THEIR_CHAT,
				user_id: SOMEONE_ELSE,
				context_type: 'global',
				entity_id: null,
				agent_metadata: null
			}
		],
		chat_saved_texts: [
			{
				id: SAVED,
				session_id: CHAT,
				user_id: ME,
				message_id: MESSAGE,
				ordinal: 1,
				label: 'Dune survey notes',
				label_status: 'labelled',
				source_kind: 'pasted_text',
				file_names: [],
				saved_document_id: null,
				created_at: '2026-12-15T10:00:00Z'
			},
			{
				id: THEIR_SAVED,
				session_id: THEIR_CHAT,
				user_id: SOMEONE_ELSE,
				message_id: 'e2000000-0000-4000-8000-000000000002',
				ordinal: 1,
				label: 'Not yours',
				label_status: 'labelled',
				source_kind: 'pasted_text',
				file_names: [],
				saved_document_id: null,
				created_at: '2026-12-15T10:00:00Z'
			}
		],
		chat_messages: [
			{
				id: MESSAGE,
				session_id: CHAT,
				content: STORED_TEXT,
				metadata: { client_turn_id: 'turn-1' }
			}
		],
		onto_projects: [{ id: PROJECT, name: 'Dune study', kind: 'project', deleted_at: null }],
		onto_project_members: [{ id: 'm1', project_id: PROJECT, removed_at: null }],
		onto_documents: [],
		...overrides
	};
}

function getEvent(client: unknown, query: string, signedIn = true) {
	return {
		url: new URL(`http://localhost/api/agent/v2/saved-texts${query}`),
		locals: {
			supabase: client,
			safeGetSession: async () => ({ user: signedIn ? { id: ME } : null })
		}
	} as never;
}

/** The error body without its timestamp. */
async function errorBody(response: Response) {
	const { timestamp: _timestamp, ...rest } = await response.json();
	return rest;
}

function postEvent(client: unknown, id: string, headers: Record<string, string> = {}) {
	return {
		params: { id },
		request: new Request('http://localhost/save', { method: 'POST', headers }),
		locals: { supabase: client, safeGetSession: async () => ({ user: { id: ME } }) }
	} as never;
}

const writeAccess = { current_actor_has_project_member_access: () => true };
const actor = { ensure_actor_for_user: () => 'actor-1' };

describe('saved texts endpoints', () => {
	beforeEach(() => {
		for (const mock of [
			mocks.ensureWorkspaceProjectId,
			mocks.createOrMergeDocumentVersion,
			mocks.addDocumentToTree,
			mocks.deleteDocumentInTree,
			mocks.logOntologyApiError,
			mocks.logCreateAsync,
			mocks.queueProjectLoopBurstAsync
		])
			mock.mockReset();
		mocks.ensureWorkspaceProjectId.mockResolvedValue(WORKSPACE);
		mocks.createOrMergeDocumentVersion.mockResolvedValue({ status: 'created' });
		mocks.addDocumentToTree.mockResolvedValue(null);
		mocks.deleteDocumentInTree.mockResolvedValue({ structure: null, permanent: false });
	});

	describe('GET', () => {
		it("lists the owner's saved texts with the message's turn id, and no text", async () => {
			const { client } = fakeClient(world(), writeAccess);
			const response = await GET(getEvent(client, `?session_id=${CHAT}&include=destination`));
			expect(response.headers.get('cache-control')).toBe('private, no-store');
			const body = await response.json();
			expect(body.data.enabled).toBe(true);
			expect(body.data.savedTexts).toEqual([
				{
					id: SAVED,
					message_id: MESSAGE,
					client_turn_id: 'turn-1',
					ordinal: 1,
					label: 'Dune survey notes',
					label_status: 'labelled',
					source_kind: 'pasted_text',
					file_names: [],
					saved_document_id: null
				}
			]);
			expect(body.data.destination).toEqual({
				kind: 'project',
				project_id: PROJECT,
				name: 'Dune study',
				shared: false
			});
			expect(JSON.stringify(body)).not.toContain('Plot A');
		});

		it("refuses another person's chat exactly like a missing one", async () => {
			const { client } = fakeClient(world());
			const theirs = await GET(getEvent(client, `?session_id=${THEIR_CHAT}`));
			const missing = await GET(
				getEvent(client, '?session_id=c3000000-0000-4000-8000-000000000003')
			);
			expect(theirs.status).toBe(404);
			expect(missing.status).toBe(404);
			expect(await errorBody(theirs)).toEqual(await errorBody(missing));
		});

		it('answers empty and off when the table is not there yet', async () => {
			const { client } = fakeClient(world({ chat_saved_texts: 'missing' }));
			const response = await GET(getEvent(client, `?session_id=${CHAT}`));
			expect(response.status).toBe(200);
			expect((await response.json()).data).toEqual({ enabled: false, savedTexts: [] });
		});

		it('refuses signed-out requests and a chat id that is not an id', async () => {
			const { client } = fakeClient(world());
			expect((await GET(getEvent(client, `?session_id=${CHAT}`, false))).status).toBe(401);
			expect((await GET(getEvent(client, '?session_id=S1'))).status).toBe(400);
		});
	});

	describe('POST save-to-project', () => {
		it('copies the stored text exactly into the chat project, and records it once', async () => {
			const tables = world();
			const { client } = fakeClient(tables, { ...writeAccess, ...actor });
			const admin = fakeClient(tables);
			mocks.admin = admin.client;

			const first = await POST(postEvent(client, SAVED));
			expect(first.status).toBe(200);
			const body = await first.json();
			expect(body.data.already_saved).toBe(false);
			expect(body.data.document.project_id).toBe(PROJECT);
			expect(body.data.document.title).toBe('Dune survey notes');

			const documents = tables.onto_documents as Row[];
			expect(documents).toHaveLength(1);
			expect(documents[0]!.content).toBe(STORED_TEXT);
			expect((documents[0]!.props as Row).body_markdown).toBe(STORED_TEXT);
			expect(documents[0]!.created_by).toBe('actor-1');
			expect(mocks.addDocumentToTree).toHaveBeenCalledOnce();
			expect(mocks.createOrMergeDocumentVersion).toHaveBeenCalledOnce();
			expect(mocks.logCreateAsync).toHaveBeenCalledOnce();
			// The person made it with a button: the log names no chat.
			expect(mocks.logCreateAsync.mock.calls[0]![7]).toBeUndefined();
			expect(mocks.logCreateAsync.mock.calls[0]![6]).toBe('form');
			expect(mocks.queueProjectLoopBurstAsync).toHaveBeenCalledOnce();
			expect(body.data.version_warning).toBeNull();

			// The one admin write: the new document on the saved-text row, only if still empty.
			expect(admin.queries.map((query) => [query.table, query.op])).toEqual([
				['chat_saved_texts', 'update']
			]);
			expect(admin.queries[0]!.filters).toContainEqual({
				kind: 'is',
				column: 'saved_document_id',
				value: null
			});
			const row = (tables.chat_saved_texts as Row[]).find((r) => r.id === SAVED)!;
			expect(row.saved_document_id).toBe(body.data.document.id);

			const again = await POST(postEvent(client, SAVED));
			const againBody = await again.json();
			expect(againBody.data.already_saved).toBe(true);
			expect(againBody.data.document.id).toBe(body.data.document.id);
			expect(documents).toHaveLength(1);
		});

		it('two saves at once end with one live document, and both return it', async () => {
			const tables = world();
			const { client } = fakeClient(tables, { ...writeAccess, ...actor });
			mocks.admin = fakeClient(tables).client;
			mocks.deleteDocumentInTree.mockImplementation(
				async (_supabase: unknown, _project: string, id: string) => {
					const doc = (tables.onto_documents as Row[]).find((d) => d.id === id)!;
					doc.deleted_at = '2026-12-15T12:00:01Z';
					return { structure: null, permanent: false };
				}
			);
			const [a, b] = await Promise.all([
				POST(postEvent(client, SAVED)),
				POST(postEvent(client, SAVED))
			]);
			const [aBody, bBody] = [await a.json(), await b.json()];
			expect(aBody.data.document.id).toBe(bBody.data.document.id);
			const live = (tables.onto_documents as Row[]).filter((d) => !d.deleted_at);
			expect(live).toHaveLength(1);
			expect(live[0]!.id).toBe(aBody.data.document.id);
		});

		it('removes its own copy when another request recorded one first', async () => {
			const tables = world();
			const winner = {
				id: 'f8000000-0000-4000-8000-000000000008',
				project_id: PROJECT,
				title: 'Dune survey notes',
				deleted_at: null,
				updated_at: '2026-12-15T12:00:00Z',
				props: {}
			};
			const { client } = fakeClient(tables, {
				...writeAccess,
				// The other request lands between this one's read and its write.
				ensure_actor_for_user: () => {
					(tables.onto_documents as Row[]).push(winner);
					(tables.chat_saved_texts as Row[]).find(
						(r) => r.id === SAVED
					)!.saved_document_id = winner.id;
					return 'actor-1';
				}
			});
			mocks.admin = fakeClient(tables).client;
			const body = await (await POST(postEvent(client, SAVED))).json();
			expect(body.data.document.id).toBe(winner.id);
			expect(body.data.already_saved).toBe(true);
			expect(mocks.deleteDocumentInTree).toHaveBeenCalledOnce();
			const [, projectId, deletedId, options] = mocks.deleteDocumentInTree.mock.calls[0]!;
			expect(projectId).toBe(PROJECT);
			expect(deletedId).not.toBe(winner.id);
			expect(options).toMatchObject({ mode: 'cascade', permanent: false });
			// No activity or review nudge for a copy that was removed again.
			expect(mocks.logCreateAsync).not.toHaveBeenCalled();
			expect(mocks.queueProjectLoopBurstAsync).not.toHaveBeenCalled();
		});

		it('tells the person when the first version was not recorded, and logs it', async () => {
			const tables = world();
			const { client } = fakeClient(tables, { ...writeAccess, ...actor });
			mocks.admin = fakeClient(tables).client;
			mocks.createOrMergeDocumentVersion.mockRejectedValue(new Error('history is down'));
			const body = await (await POST(postEvent(client, SAVED))).json();
			expect(body.data.version_warning).toBe(
				'The document was created, but its first version could not be recorded in history.'
			);
			expect(mocks.logOntologyApiError).toHaveBeenCalledWith(
				expect.objectContaining({ operation: 'saved_text_document_version_create' })
			);
		});

		it('skips the project review nudge when the request asks, like the create route', async () => {
			const tables = world();
			const { client } = fakeClient(tables, { ...writeAccess, ...actor });
			mocks.admin = fakeClient(tables).client;
			await POST(postEvent(client, SAVED, { 'X-Skip-Project-Loop-Burst': 'true' }));
			expect(mocks.queueProjectLoopBurstAsync).not.toHaveBeenCalled();
			expect(mocks.logCreateAsync).toHaveBeenCalledOnce();
		});

		it('reuses an earlier copy whose row write did not land', async () => {
			const tables = world();
			const { client } = fakeClient(tables, { ...writeAccess, ...actor });
			mocks.admin = fakeClient(tables).client;
			(tables.onto_documents as Row[]).push({
				id: 'f9000000-0000-4000-8000-000000000009',
				project_id: PROJECT,
				title: 'Dune survey notes',
				deleted_at: null,
				props: { saved_from_chat: { session_id: CHAT, saved_text_id: SAVED } }
			});
			const body = await (await POST(postEvent(client, SAVED))).json();
			expect(body.data.already_saved).toBe(true);
			expect(tables.onto_documents).toHaveLength(1);
		});

		it('goes to the Workspace when the person cannot write to the chat project', async () => {
			const tables = world();
			const { client } = fakeClient(tables, {
				current_actor_has_project_member_access: () => false,
				...actor
			});
			mocks.admin = fakeClient(tables).client;
			const body = await (await POST(postEvent(client, SAVED))).json();
			expect(body.data.document.project_id).toBe(WORKSPACE);
			expect(body.data.destination.kind).toBe('workspace');
			expect(mocks.ensureWorkspaceProjectId).toHaveBeenCalledOnce();
		});

		it("refuses another person's saved text like a missing one, and writes nothing", async () => {
			const tables = world();
			const { client } = fakeClient(tables, { ...writeAccess, ...actor });
			const admin = fakeClient(tables);
			mocks.admin = admin.client;
			const theirs = await POST(postEvent(client, THEIR_SAVED));
			const missing = await POST(postEvent(client, 'd3000000-0000-4000-8000-000000000003'));
			expect(theirs.status).toBe(404);
			expect(missing.status).toBe(404);
			expect(await errorBody(theirs)).toEqual(await errorBody(missing));
			expect(tables.onto_documents).toHaveLength(0);
			expect(admin.queries).toEqual([]);
		});

		it('answers not found when the table is missing', async () => {
			const { client } = fakeClient(world({ chat_saved_texts: 'missing' }), actor);
			mocks.admin = fakeClient(world()).client;
			expect((await POST(postEvent(client, SAVED))).status).toBe(404);
		});
	});
});
