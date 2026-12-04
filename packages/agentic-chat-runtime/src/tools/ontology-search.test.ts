// packages/agentic-chat-runtime/src/tools/ontology-search.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import type { AgenticChatSharedReadContextV1 } from './ontology-reads';
import {
	AgenticChatOntologySearchInputError,
	AgenticChatOntologySearchProjectMergedError,
	AgenticChatOntologySearchQueryError,
	normalizeOptionalOntologySearchProjectId,
	searchAllProjects,
	searchProject,
	searchOntologyEntities
} from './ontology-search';
import {
	dedupeSearchRows,
	normalizeSearchResult,
	rankSearchResult,
	reciprocalRankFuseSearchRows
} from './ontology-search-ranking';

const ACTOR_ID = '90000000-0000-4000-8000-000000000009';
const USER_ID = '91000000-0000-4000-8000-000000000009';
const PROJECT_ID = '40000000-0000-4000-8000-000000000004';
const SHARED_PROJECT_ID = '50000000-0000-4000-8000-000000000005';
const NOW = new Date('2026-08-08T12:00:00.000Z').getTime();

afterEach(() => vi.useRealTimers());

function makeBuilder(rows: unknown[]) {
	const builder: Record<string, any> = {};
	for (const method of ['select', 'eq', 'in', 'is', 'not', 'or', 'order', 'limit']) {
		builder[method] = vi.fn(() => builder);
	}
	builder.maybeSingle = vi.fn(async () => ({ data: rows[0] ?? null, error: null }));
	builder.then = (
		onFulfilled: (value: unknown) => unknown,
		onRejected: (reason: unknown) => unknown
	) => Promise.resolve({ data: rows, error: null }).then(onFulfilled, onRejected);
	return builder;
}

function contextWith(input: {
	rpc?: (...args: any[]) => any;
	tables?: Record<string, unknown[]>;
	projectSummaries?: Array<{ id: string; state_key?: string | null }>;
	embeddings?: { embedQuery: ReturnType<typeof vi.fn> };
}) {
	const builders = new Map<string, ReturnType<typeof makeBuilder>>();
	const client = {
		rpc: vi.fn((...args: unknown[]) => {
			const response = input.rpc?.(...args) ?? Promise.resolve({ data: [], error: null });
			// Match the PostgREST thenable modifier, retaining the caller's spy.
			return Object.assign(response, { abortSignal: vi.fn(() => response) });
		}),
		from: vi.fn((table: string) => {
			const builder = makeBuilder(input.tables?.[table] ?? []);
			builders.set(table, builder);
			return builder;
		})
	};
	const assertProjectAccess = vi.fn(async () => {});
	const getActorId = vi.fn(async () => ACTOR_ID);
	const context: AgenticChatSharedReadContextV1 = {
		client: client as never,
		userId: USER_ID,
		timezone: null,
		access: {
			getActorId,
			resolveProjectSummaries: vi.fn(async () => input.projectSummaries ?? []),
			assertProjectAccess,
			assertEntityAccess: vi.fn(async () => {})
		},
		...(input.embeddings ? { embeddings: input.embeddings as never } : {})
	};
	return { context, client, builders, assertProjectAccess, getActorId };
}

describe('ontology search ranking', () => {
	it('normalizes, deduplicates, and ranks active results deterministically', () => {
		const rows = dedupeSearchRows([
			{
				type: 'task',
				id: 'task-1',
				project_id: PROJECT_ID,
				title: 'Launch',
				score: 0.5
			},
			{
				type: 'task',
				id: 'task-1',
				project_id: PROJECT_ID,
				score: 0.9,
				state_key: 'in_progress'
			}
		]);
		const ranked = rankSearchResult(normalizeSearchResult(rows[0]!), NOW);

		expect(ranked).toMatchObject({
			type: 'task',
			id: 'task-1',
			title: 'Launch',
			score: 0.9,
			rank_score: 1.28,
			path: `project:${PROJECT_ID}/task:task-1`,
			ranking_factors: [
				{ key: 'type_task', weight: 0.16 },
				{ key: 'state_in_progress', weight: 0.22 }
			]
		});
	});

	it('still scores a structured bucket_key a row already carries', () => {
		const ranked = rankSearchResult(
			normalizeSearchResult({
				type: 'task',
				id: 'task-1',
				project_id: PROJECT_ID,
				title: 'File taxes',
				score: 0.5,
				bucket_key: 'overdue'
			}),
			NOW
		);
		expect(ranked.ranking_factors).toContainEqual({ key: 'bucket_overdue', weight: 0.2 });
		expect(ranked.matched_fields).toContain('bucket');
	});

	it('RRF rewards cross-channel agreement without comparing raw score scales', () => {
		const fused = reciprocalRankFuseSearchRows([
			[
				{ type: 'document', id: 'shared', title: 'Shared', score: 0.08 },
				{ type: 'document', id: 'lexical', title: 'Lexical only', score: 0.95 }
			],
			[
				{ type: 'document', id: 'semantic', title: 'Semantic only', score: 0.91 },
				{ type: 'document', id: 'shared', title: 'Shared', score: 0.62 }
			]
		]);

		expect(fused.map((row) => row.id)).toEqual(['shared', 'semantic', 'lexical']);
		expect(fused[0]?.score).toBeCloseTo(0.992, 3);
		expect(fused[1]?.score).toBeCloseTo(0.5, 3);
	});
});

describe('shared ontology search', () => {
	it('preserves the route UUID validator used by legacy search callers', () => {
		expect(
			normalizeOptionalOntologySearchProjectId('00000000-0000-0000-0000-000000000000')
		).toBe('invalid');
	});

	it('keeps workspace RPC search actor-scoped through the hardened actor argument', async () => {
		const rpc = vi.fn(async (fn: string) => {
			if (fn !== 'onto_search_entities') throw new Error(`Unexpected rpc: ${fn}`);
			return {
				data: [
					{
						type: 'task',
						id: 'task-1',
						project_id: PROJECT_ID,
						project_name: 'Launch',
						title: 'Ship launch',
						score: 0.9,
						state_key: 'in_progress'
					}
				],
				error: null
			};
		});
		const { context } = contextWith({ rpc });

		await expect(
			searchOntologyEntities(
				context,
				{ query: 'launch', types: ['task'], limit: 10 },
				{ now: () => NOW }
			)
		).resolves.toMatchObject({
			search_scope: 'all_projects',
			project_id: null,
			total_returned: 1,
			results: [{ type: 'task', id: 'task-1', rank_score: 1.28 }]
		});
		expect(rpc).toHaveBeenCalledWith(
			'onto_search_entities',
			expect.objectContaining({
				p_actor_id: ACTOR_ID,
				p_project_id: undefined,
				p_types: ['task'],
				p_limit: 30
			})
		);
	});

	it('drops weak workspace trigram tails without weakening project-scoped recall', async () => {
		const weakTrigramRow = {
			type: 'risk',
			id: 'risk-1',
			project_id: PROJECT_ID,
			title: 'Unrelated risk',
			score: 0.046
		};
		const rpc = vi.fn(async () => ({ data: [weakTrigramRow], error: null }));
		const { context: workspaceContext } = contextWith({ rpc });
		const { context: projectContext } = contextWith({
			rpc,
			tables: { onto_projects: [{ id: PROJECT_ID }] }
		});

		await expect(
			searchOntologyEntities(workspaceContext, {
				query: 'quantum entanglement',
				types: ['risk']
			})
		).resolves.toMatchObject({ total_returned: 0, results: [] });
		await expect(
			searchOntologyEntities(projectContext, {
				query: 'quantum entanglement',
				project_id: PROJECT_ID,
				types: ['risk']
			})
		).resolves.toMatchObject({ total_returned: 1, results: [{ id: 'risk-1' }] });
	});

	it('hybrid-RRF merges lexical and semantic RPC ranks when embeddings are available', async () => {
		const rpc = vi.fn(async (fn: string) => {
			if (fn === 'onto_search_entities') {
				return {
					data: [
						{ type: 'document', id: 'shared', title: 'Shared', score: 0.08 },
						{ type: 'document', id: 'lexical', title: 'Lexical only', score: 0.95 }
					],
					error: null
				};
			}
			if (fn === 'onto_search_semantic') {
				return {
					data: [
						{ type: 'document', id: 'semantic', title: 'Semantic only', score: 0.91 },
						{ type: 'document', id: 'shared', title: 'Shared', score: 0.62 }
					],
					error: null
				};
			}
			throw new Error(`Unexpected rpc: ${fn}`);
		});
		const embedQuery = vi.fn(async () => [0.1, 0.2, 0.3]);
		const { context } = contextWith({ rpc, embeddings: { embedQuery } });

		const payload = await searchOntologyEntities(
			context,
			{ query: 'vocabulary mismatch', types: ['document'], limit: 10 },
			{ now: () => NOW }
		);

		expect(payload.results.map((row) => row.id)).toEqual(['shared', 'semantic', 'lexical']);
		expect(embedQuery).toHaveBeenCalledWith('vocabulary mismatch', {
			signal: expect.any(AbortSignal)
		});
		expect(payload.search_coverage).toEqual({ lexical: 'complete', semantic: 'complete' });
		expect(rpc).toHaveBeenCalledWith(
			'onto_search_semantic',
			expect.objectContaining({
				p_actor_id: ACTOR_ID,
				p_query_embedding: '[0.1,0.2,0.3]',
				p_types: ['document'],
				p_limit: 30,
				p_min_similarity: 0.3
			})
		);
	});

	it('uses the lower semantic floor for an explicitly scoped project', async () => {
		const rpc = vi.fn(async () => ({ data: [], error: null }));
		const { context } = contextWith({
			rpc,
			tables: { onto_projects: [{ id: PROJECT_ID }] },
			embeddings: { embedQuery: vi.fn(async () => [0.1, 0.2, 0.3]) }
		});

		await searchOntologyEntities(context, {
			query: 'vocabulary mismatch',
			project_id: PROJECT_ID,
			types: ['document'],
			limit: 10
		});

		expect(rpc).toHaveBeenCalledWith(
			'onto_search_semantic',
			expect.objectContaining({
				p_project_id: PROJECT_ID,
				p_min_similarity: 0.2
			})
		);
	});

	it('falls back to lexical results when the optional embedding channel fails', async () => {
		const rpc = vi.fn(async (fn: string) => {
			if (fn !== 'onto_search_entities') throw new Error(`Unexpected rpc: ${fn}`);
			return {
				data: [{ type: 'document', id: 'lexical', title: 'Lexical', score: 0.9 }],
				error: null
			};
		});
		const { context } = contextWith({
			rpc,
			embeddings: { embedQuery: vi.fn(async () => Promise.reject(new Error('offline'))) }
		});

		await expect(
			searchOntologyEntities(
				context,
				{ query: 'launch', types: ['document'], limit: 10 },
				{ now: () => NOW }
			)
		).resolves.toMatchObject({ results: [{ id: 'lexical', score: 0.9 }] });
	});

	it('bounds a hung embedding, reports partial coverage, and never dispatches a late vector read', async () => {
		vi.useFakeTimers();
		let finishEmbedding!: (value: number[]) => void;
		let embeddingSignal: AbortSignal | undefined;
		const rpc = vi.fn(async (_name: string) => ({
			data: [{ type: 'document', id: 'lexical', score: 0.9 }],
			error: null
		}));
		const { context } = contextWith({
			rpc,
			tables: { onto_projects: [{ id: PROJECT_ID }] },
			embeddings: {
				embedQuery: vi.fn((_text, options) => {
					embeddingSignal = options.signal;
					return new Promise<number[]>((resolve) => {
						finishEmbedding = resolve;
					});
				})
			}
		});
		const result = searchProject(context, {
			project_id: PROJECT_ID,
			query: 'construction inspection',
			types: ['document']
		});
		// Project scope: 2.5 s budget (workspace keeps 5 s; see the PostgREST test).
		await vi.advanceTimersByTimeAsync(2_499);
		expect(embeddingSignal?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await expect(result).resolves.toMatchObject({
			results: [{ id: 'lexical' }],
			search_coverage: { lexical: 'complete', semantic: 'timed_out' },
			message: expect.stringContaining('No matches does not establish absence')
		});
		expect(embeddingSignal?.aborted).toBe(true);
		finishEmbedding([0.1]);
		await vi.advanceTimersByTimeAsync(30_000);
		// The parent lookup (parent-project-search.ts) comes after the search; no vector read
		// is ever dispatched late.
		expect(rpc.mock.calls.map(([name]) => name)).toEqual([
			'onto_search_entities',
			'onto_project_family_v1'
		]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('passes the remaining semantic budget to the actual PostgREST fetch and aborts it', async () => {
		vi.useFakeTimers();
		let rpcSignal: AbortSignal | undefined;
		const { context } = contextWith({
			embeddings: {
				embedQuery: vi.fn(
					() =>
						new Promise<number[]>((resolve) => setTimeout(() => resolve([0.1]), 4_000))
				)
			}
		});
		context.client = createClient('https://example.supabase.co', 'test-key', {
			auth: { persistSession: false, autoRefreshToken: false },
			global: {
				fetch: vi.fn(async (url, init) => {
					if (String(url).includes('onto_search_semantic')) {
						rpcSignal = init?.signal as AbortSignal;
						return new Promise<Response>((_resolve, reject) => {
							rpcSignal!.addEventListener('abort', () => reject(rpcSignal!.reason), {
								once: true
							});
						});
					}
					return new Response('[]', { headers: { 'Content-Type': 'application/json' } });
				})
			}
		}) as never;
		const result = searchAllProjects(context, { query: 'inspection', types: ['document'] });
		await vi.advanceTimersByTimeAsync(4_000);
		expect(rpcSignal?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1_000);
		await expect(result).resolves.toMatchObject({
			results: [],
			search_coverage: { semantic: 'timed_out' }
		});
		expect(rpcSignal?.aborted).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('propagates turn cancellation instead of returning a fallback', async () => {
		vi.useFakeTimers();
		const controller = new AbortController();
		const reason = new Error('Turn ownership lost');
		let finishEmbedding!: (value: number[]) => void;
		const { context, client } = contextWith({
			embeddings: {
				embedQuery: vi.fn(
					() =>
						new Promise<number[]>((resolve) => {
							finishEmbedding = resolve;
						})
				)
			}
		});
		context.signal = controller.signal;
		const result = searchAllProjects(context, { query: 'inspection', types: ['document'] });
		const rejected = expect(result).rejects.toBe(reason);
		await vi.advanceTimersByTimeAsync(1);
		controller.abort(reason);
		await rejected;
		finishEmbedding([0.1]);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(client.rpc).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('does not start access or search for an already cancelled turn', async () => {
		const { context, getActorId, client } = contextWith({});
		const reason = new Error('Cancelled');
		context.signal = AbortSignal.abort(reason);
		await expect(searchAllProjects(context, { query: 'inspection' })).rejects.toBe(reason);
		expect(getActorId).not.toHaveBeenCalled();
		expect(client.rpc).not.toHaveBeenCalled();
	});

	it('keeps lexical failures fatal and cancels a concurrent semantic lookup', async () => {
		let signal: AbortSignal | undefined;
		const { context } = contextWith({
			rpc: vi.fn(async () => ({
				data: null,
				error: { code: '42501', message: 'permission denied' }
			})),
			embeddings: {
				embedQuery: vi.fn((_text, options) => {
					signal = options.signal;
					return new Promise(() => {});
				})
			}
		});
		await expect(
			searchAllProjects(context, { query: 'inspection', types: ['document'] })
		).rejects.toBeInstanceOf(AgenticChatOntologySearchQueryError);
		expect(signal?.aborted).toBe(true);
	});

	it('starts the query embedding while access checks run, but reads nothing until they pass', async () => {
		let grantAccess!: () => void;
		const embedQuery = vi.fn(async () => [0.1, 0.2]);
		const { context, client, assertProjectAccess } = contextWith({
			rpc: vi.fn(async () => ({ data: [], error: null })),
			tables: { onto_projects: [{ id: PROJECT_ID }] },
			embeddings: { embedQuery }
		});
		assertProjectAccess.mockImplementation(
			() => new Promise<void>((resolve) => (grantAccess = resolve))
		);
		const result = searchProject(context, {
			project_id: PROJECT_ID,
			query: 'inspection',
			types: ['document']
		});
		await vi.waitFor(() => expect(assertProjectAccess).toHaveBeenCalled());
		expect(embedQuery).toHaveBeenCalledWith('inspection', {
			signal: expect.any(AbortSignal)
		});
		expect(client.rpc).not.toHaveBeenCalled();
		expect(client.from).not.toHaveBeenCalled();

		grantAccess();
		await expect(result).resolves.toMatchObject({
			search_coverage: { lexical: 'complete', semantic: 'complete' }
		});
		expect(client.rpc).toHaveBeenCalledWith(
			'onto_search_semantic',
			expect.objectContaining({ p_actor_id: ACTOR_ID, p_project_id: PROJECT_ID })
		);
	});

	it('never dispatches a vector read before project authorization and cancels the overlapping embedding', async () => {
		let embeddingSignal: AbortSignal | undefined;
		const embedQuery = vi.fn((_text: string, options: { signal: AbortSignal }) => {
			embeddingSignal = options.signal;
			return new Promise<number[]>(() => {});
		});
		const { context, client, assertProjectAccess } = contextWith({
			embeddings: { embedQuery }
		});
		assertProjectAccess.mockRejectedValue(new Error('Access denied'));
		await expect(
			searchProject(context, { project_id: PROJECT_ID, query: 'inspection' })
		).rejects.toThrow('Access denied');
		expect(embeddingSignal?.aborted).toBe(true);
		expect(client.rpc).not.toHaveBeenCalled();
	});

	it('rejects with the turn cancellation, not an unhandled rejection, when cancelled during access checks', async () => {
		const unhandled = vi.fn();
		process.on('unhandledRejection', unhandled);
		try {
			const controller = new AbortController();
			const reason = new Error('Turn ownership lost');
			const { context, client, getActorId } = contextWith({
				embeddings: { embedQuery: vi.fn(() => new Promise<number[]>(() => {})) }
			});
			let finishActor!: (actorId: string) => void;
			getActorId.mockImplementation(
				() => new Promise<string>((resolve) => (finishActor = resolve))
			);
			context.signal = controller.signal;
			const result = searchAllProjects(context, { query: 'inspection', types: ['document'] });
			const rejected = expect(result).rejects.toBe(reason);
			await vi.waitFor(() => expect(getActorId).toHaveBeenCalled());
			controller.abort(reason);
			// Let the semantic channel settle before the access check returns.
			await new Promise((resolve) => setTimeout(resolve, 0));
			finishActor(ACTOR_ID);
			await rejected;
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(unhandled).not.toHaveBeenCalled();
			expect(client.rpc).not.toHaveBeenCalled();
		} finally {
			process.off('unhandledRejection', unhandled);
		}
	});

	it('reports a failed semantic RPC as unavailable instead of complete empty coverage', async () => {
		const { context } = contextWith({
			rpc: vi.fn(async (name) =>
				name === 'onto_search_semantic'
					? { data: null, error: { message: 'offline' } }
					: { data: [], error: null }
			),
			embeddings: { embedQuery: vi.fn(async () => [0.1]) }
		});
		await expect(
			searchAllProjects(context, { query: 'inspection', types: ['document'] })
		).resolves.toMatchObject({
			results: [],
			search_coverage: { lexical: 'complete', semantic: 'unavailable' },
			message: expect.stringContaining('No matches does not establish absence')
		});
	});

	it('scopes workspace event reads to owner/member project summaries', async () => {
		const { context, builders } = contextWith({
			projectSummaries: [{ id: PROJECT_ID }, { id: SHARED_PROJECT_ID }],
			tables: {
				onto_events: [
					{
						id: 'event-1',
						project_id: SHARED_PROJECT_ID,
						title: 'Launch review',
						description: null,
						location: null,
						start_at: '2026-08-09T12:00:00.000Z',
						state_key: 'scheduled',
						type_key: 'event.meeting'
					}
				]
			}
		});

		await searchOntologyEntities(
			context,
			{ query: 'launch', types: ['event'], limit: 10 },
			{ now: () => NOW }
		);

		expect(builders.get('onto_events')?.in).toHaveBeenCalledWith('project_id', [
			PROJECT_ID,
			SHARED_PROJECT_ID
		]);
		expect(builders.get('onto_events')?.eq).not.toHaveBeenCalledWith('created_by', ACTOR_ID);
	});

	// Q2: query words used to pick task buckets ("late", "planned", "todo") and
	// inject whole buckets at a fixed score, so "late-night ideas" flooded overdue
	// tasks. Meaning must arrive through a structured argument; none exists yet.
	it('never turns query words into task buckets: tasks come only from the search RPCs', async () => {
		const overdueTask = {
			id: 'overdue-task',
			project_id: PROJECT_ID,
			title: 'Pay invoice',
			description: null,
			state_key: 'todo',
			type_key: 'task.execution',
			start_at: null,
			due_at: '2026-08-01T00:00:00.000Z',
			completed_at: null,
			updated_at: '2026-08-08T00:00:00.000Z',
			deleted_at: null,
			archived_at: null,
			priority: 4
		};
		for (const query of [
			'late-night ideas',
			'planned features',
			'todo list',
			'working notes',
			'waiting room',
			'done deal',
			'archived overdue tasks'
		]) {
			const rpc = vi.fn(async () => ({
				data: [
					{
						type: 'document',
						id: 'doc-1',
						project_id: PROJECT_ID,
						title: query,
						score: 0.4
					}
				],
				error: null
			}));
			const { context, builders, assertProjectAccess } = contextWith({
				rpc,
				tables: { onto_projects: [{ id: PROJECT_ID }], onto_tasks: [overdueTask] }
			});

			const payload = await searchOntologyEntities(
				context,
				{ query, project_id: PROJECT_ID, limit: 10 },
				{ now: () => NOW }
			);

			expect(assertProjectAccess, query).toHaveBeenCalledWith(PROJECT_ID, 'read');
			expect(builders.has('onto_tasks'), query).toBe(false);
			expect(
				payload.results.map((result) => result.id),
				query
			).toEqual(['doc-1']);
			expect(payload.results[0]?.bucket_key, query).toBeNull();
		}
	});

	it('rejects malformed project ids before actor or database access', async () => {
		const { context, getActorId, client } = contextWith({});
		await expect(
			searchOntologyEntities(context, { query: 'launch', project_id: 'not-a-uuid' })
		).rejects.toBeInstanceOf(AgenticChatOntologySearchInputError);
		expect(getActorId).not.toHaveBeenCalled();
		expect(client.from).not.toHaveBeenCalled();
	});

	it('preserves agent query cleanup, limits, and materialized tool hints', async () => {
		const rpc = vi.fn(async () => ({
			data: [{ type: 'document', id: 'doc-1', project_id: PROJECT_ID, score: 1 }],
			error: null
		}));
		const { context } = contextWith({ rpc });

		await expect(
			searchAllProjects(context, {
				query: '%launch, brief',
				types: ['DOCUMENT', 'event'],
				limit: 100
			})
		).resolves.toMatchObject({
			query: 'launch  brief',
			materialized_tools: [
				'get_document_outline',
				'read_document_section',
				'get_onto_document_details'
			]
		});
		expect(rpc).toHaveBeenCalledWith(
			'onto_search_entities',
			expect.objectContaining({
				p_query: 'launch  brief',
				p_types: ['document'],
				p_limit: 50
			})
		);
	});
});

describe('scoped search on a combined project (tasker 122)', () => {
	const DESTINATION_ID = '60000000-0000-4000-8000-000000000006';

	it('refuses with where the project went instead of serving its leftovers', async () => {
		const rpc = vi.fn(async (fn: string) => {
			if (fn === 'get_project_route_redirect') {
				return {
					data: { status: 'merged', destination_project_id: DESTINATION_ID },
					error: null
				};
			}
			throw new Error(`Unexpected rpc: ${fn}`);
		});
		const { context, client } = contextWith({
			rpc,
			tables: {
				onto_projects: [
					{ id: PROJECT_ID, merged_into_project_id: DESTINATION_ID, name: 'Cadre' }
				]
			}
		});

		const search = searchProject(context, { query: 'roadmap', project_id: PROJECT_ID });
		await expect(search).rejects.toBeInstanceOf(AgenticChatOntologySearchProjectMergedError);
		await expect(search).rejects.toThrow(
			`This project was combined into "Cadre" and is archived. Use project_id ${DESTINATION_ID} instead.`
		);
		expect(rpc).toHaveBeenCalledWith('get_project_route_redirect', {
			p_project_id: PROJECT_ID,
			p_actor_id: ACTOR_ID
		});
		expect(rpc).not.toHaveBeenCalledWith('onto_search_entities', expect.anything());
		expect(client.from).not.toHaveBeenCalledWith('onto_events');
	});

	it('still refuses when the destination cannot be resolved', async () => {
		const rpc = vi.fn(async () => ({ data: null, error: { message: 'denied' } }));
		const { context } = contextWith({
			rpc,
			tables: { onto_projects: [{ id: PROJECT_ID, merged_into_project_id: DESTINATION_ID }] }
		});

		await expect(
			searchProject(context, { query: 'roadmap', project_id: PROJECT_ID })
		).rejects.toThrow('This project was combined into another project and is archived.');
	});
});
