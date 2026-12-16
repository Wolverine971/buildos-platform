// apps/web/src/routes/api/agent/v2/prewarm/server.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
	resolveSessionMock,
	loadPromptContextMock,
	loadRecentMessagesMock,
	mergeRpcMock,
	composeHistoryMock
} = vi.hoisted(() => ({
	resolveSessionMock: vi.fn(),
	loadPromptContextMock: vi.fn(),
	loadRecentMessagesMock: vi.fn(),
	mergeRpcMock: vi.fn(),
	composeHistoryMock: vi.fn(() => ({
		historyForModel: [],
		compressed: false,
		strategy: 'raw_history',
		rawHistoryCount: 0,
		tailMessagesKept: 0,
		continuityHintUsed: false
	}))
}));

const { preparedPromptStoreState, runAfterResponseMock } = vi.hoisted(() => ({
	preparedPromptStoreState: { current: null as any },
	runAfterResponseMock: vi.fn()
}));

vi.mock('$lib/server/background', () => ({ runAfterResponse: runAfterResponseMock }));

vi.mock('$lib/supabase/admin', () => ({
	createAdminSupabaseClient: () => preparedPromptStoreState.current
}));

vi.mock('$lib/services/agentic-chat-v2', () => ({
	normalizeFastContextType: (value?: string) => value ?? 'global',
	createFastChatSessionService: () => ({
		resolveSession: resolveSessionMock,
		loadRecentMessages: loadRecentMessagesMock
	}),
	loadFastChatPromptContext: loadPromptContextMock,
	composeFastChatHistory: composeHistoryMock
}));

vi.mock('$lib/services/agentic-chat-v2/context-cache', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/services/agentic-chat-v2/context-cache')>()),
	FASTCHAT_CONTEXT_CACHE_VERSION: 1,
	buildFastChatContextCacheKey: ({
		contextType,
		entityId
	}: {
		contextType: string;
		entityId?: string | null;
	}) => `${contextType}:${entityId ?? 'none'}`,
	buildFastChatContextCacheEntry: ({
		cacheKey,
		context
	}: {
		cacheKey: string;
		context: Record<string, unknown>;
	}) => ({
		version: 1,
		key: cacheKey,
		created_at: '2026-03-12T00:00:00.000Z',
		context
	}),
	isFastChatContextCacheFresh: () => true
}));

import { config, POST } from './+server';

/** The chat has no saved texts: the read the route always makes answers empty. */
function noSavedTexts() {
	const builder: Record<string, unknown> = {
		select: () => builder,
		eq: () => builder,
		order: async () => ({ data: [], error: null })
	};
	return builder;
}

describe('POST /api/agent/v2/prewarm', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		preparedPromptStoreState.current = null;
		resolveSessionMock.mockResolvedValue({
			session: {
				id: 'session-1',
				user_id: 'user-1',
				context_type: 'global',
				agent_metadata: null
			}
		});
		loadPromptContextMock.mockResolvedValue({
			contextType: 'global',
			entityId: null,
			projectId: null,
			projectName: null,
			focusEntityType: null,
			focusEntityId: null,
			focusEntityName: null,
			data: { summary: 'ready' }
		});
		loadRecentMessagesMock.mockResolvedValue([]);
		mergeRpcMock.mockImplementation(async (fn: string) =>
			fn === 'get_agentic_chat_context_invalidation_token'
				? { data: 'global:v1:test', error: null }
				: { error: null }
		);
	});

	it('runs as a dedicated function with room beyond the app-wide ten-second default', () => {
		expect(config).toEqual({
			maxDuration: 60,
			memory: 1024,
			split: true
		});
	});

	it('returns a cold-path fallback before the Vercel function duration is exhausted', async () => {
		vi.useFakeTimers();
		try {
			loadPromptContextMock.mockImplementation(() => new Promise(() => undefined));
			const responsePromise = POST({
				request: new Request('http://localhost/api/agent/v2/prewarm', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						context_type: 'global',
						prepare_prompt: false
					})
				}),
				locals: {
					safeGetSession: async () => ({ user: { id: 'user-1' } }),
					supabase: { rpc: mergeRpcMock }
				}
			} as any);

			await vi.advanceTimersByTimeAsync(20_000);
			const response = await responsePromise;

			expect(response.status).toBe(200);
			expect(await response.json()).toEqual(
				expect.objectContaining({
					data: {
						warmed: false,
						reason: 'time_budget_exceeded'
					}
				})
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it('ensures a session when ensure_session is requested', async () => {
		const response = await POST({
			request: new Request('http://localhost/api/agent/v2/prewarm', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					context_type: 'global',
					ensure_session: true,
					prepare_prompt: false
				})
			}),
			locals: {
				safeGetSession: async () => ({
					user: { id: 'user-1' }
				}),
				supabase: {
					rpc: mergeRpcMock,
					from: vi.fn(() => ({
						select: vi.fn().mockReturnThis(),
						eq: vi.fn().mockReturnThis(),
						maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null })
					}))
				}
			}
		} as any);

		expect(response.status).toBe(200);

		const payload = await response.json();
		expect(resolveSessionMock).toHaveBeenCalledWith(
			expect.objectContaining({
				sessionId: undefined,
				userId: 'user-1',
				contextType: 'global'
			})
		);
		expect(payload.data.session.id).toBe('session-1');
		expect(payload.data.prewarmed_context.key).toBe('global:none');
		expect(mergeRpcMock).not.toHaveBeenCalledWith(
			'merge_chat_session_agent_metadata',
			expect.objectContaining({
				p_session_id: 'session-1'
			})
		);
	});

	it('hands back a chat whose stored scope moved, without rewriting it or warming the stale scope', async () => {
		const storedSession = {
			id: 'session-1',
			user_id: 'user-1',
			context_type: 'project',
			entity_id: 'project-p',
			agent_metadata: null
		};
		resolveSessionMock.mockResolvedValueOnce({
			session: storedSession,
			created: false,
			scopeMismatch: true
		});

		const response = await POST({
			request: new Request('http://localhost/api/agent/v2/prewarm', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ session_id: 'session-1', context_type: 'global' })
			}),
			locals: {
				safeGetSession: async () => ({ user: { id: 'user-1' } }),
				supabase: {
					rpc: mergeRpcMock,
					from: vi.fn(() => ({
						select: vi.fn().mockReturnThis(),
						eq: vi.fn().mockReturnThis(),
						maybeSingle: vi.fn().mockResolvedValue({ data: storedSession, error: null })
					}))
				}
			}
		} as any);

		expect(response.status).toBe(200);
		const payload = await response.json();
		expect(payload.data).toEqual({
			warmed: false,
			reason: 'session_scope_mismatch',
			session: storedSession
		});
		expect(loadPromptContextMock).not.toHaveBeenCalled();
		expect(mergeRpcMock).not.toHaveBeenCalledWith(
			'merge_chat_session_agent_metadata',
			expect.anything()
		);
	});

	it('warms context but never builds a prepared prompt without a session', async () => {
		const insertPreparedPrompt = vi.fn(async () => ({ error: null }));
		const snapshotQuery = {
			select: vi.fn().mockReturnThis(),
			eq: vi.fn().mockReturnThis(),
			maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
			upsert: vi.fn().mockResolvedValue({ error: null })
		};
		preparedPromptStoreState.current = {
			from: vi.fn((table: string) =>
				table === 'agentic_chat_prepared_prompts'
					? { insert: insertPreparedPrompt }
					: snapshotQuery
			)
		};

		const response = await POST({
			request: new Request('http://localhost/api/agent/v2/prewarm', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				// An older client: no session and no prepare_prompt flag.
				body: JSON.stringify({ context_type: 'global', ensure_session: false })
			}),
			locals: {
				safeGetSession: async () => ({ user: { id: 'user-1' } }),
				supabase: { rpc: mergeRpcMock }
			}
		} as any);

		expect(response.status).toBe(200);
		const payload = await response.json();
		expect(payload.data).toEqual(
			expect.objectContaining({
				warmed: true,
				session: null,
				prepared_prompt: null,
				prewarmed_context: expect.objectContaining({ key: 'global:none' })
			})
		);
		expect(loadPromptContextMock).toHaveBeenCalledOnce();
		expect(resolveSessionMock).not.toHaveBeenCalled();
		expect(insertPreparedPrompt).not.toHaveBeenCalled();
	});

	it('reads an existing session once without touching activity, focus, or cache metadata', async () => {
		const projectId = '11111111-1111-4111-8111-111111111111';
		const session = {
			id: 'session-1',
			user_id: 'user-1',
			context_type: 'project',
			entity_id: projectId,
			updated_at: '2026-01-01T00:00:00.000Z',
			agent_metadata: {
				focus: { focusType: 'project-wide' },
				fastchat_context_cache: { data: 'legacy'.repeat(8_000) }
			}
		};
		const original = structuredClone(session);
		const query = {
			select: vi.fn().mockReturnThis(),
			eq: vi.fn().mockReturnThis(),
			maybeSingle: vi.fn().mockResolvedValue({ data: session, error: null })
		};
		const from = vi.fn(() => query);
		const rpc = vi.fn(async (name: string) => ({
			data:
				name === 'ensure_actor_for_user'
					? 'actor-1'
					: name === 'current_actor_has_project_member_access'
						? true
						: null,
			error: null
		}));
		const response = await POST({
			request: new Request('http://localhost/api/agent/v2/prewarm', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					session_id: session.id,
					context_type: 'project',
					entity_id: projectId,
					projectFocus: {
						projectId,
						projectName: 'Project',
						focusType: 'task',
						focusEntityId: '22222222-2222-4222-8222-222222222222',
						focusEntityName: 'Focused task'
					},
					prepare_prompt: false
				})
			}),
			locals: {
				safeGetSession: async () => ({ user: { id: 'user-1' } }),
				supabase: { from, rpc }
			}
		} as any);
		const payload = await response.json();
		expect(response.status).toBe(200);
		expect(payload.data.warmed).toBe(true);
		expect(query.maybeSingle).toHaveBeenCalledOnce();
		expect(query.eq).toHaveBeenCalledWith('user_id', 'user-1');
		expect(resolveSessionMock).not.toHaveBeenCalled();
		expect(rpc).not.toHaveBeenCalledWith(
			'merge_chat_session_agent_metadata',
			expect.anything()
		);
		expect(session).toEqual(original);
		expect(payload.data.session).toBeNull();
		expect(payload.data.prewarmed_context).toEqual({
			version: 1,
			key: `project:${projectId}`,
			created_at: expect.any(String)
		});
		expect(JSON.stringify(payload).length).toBeLessThan(1_000);
	});

	it('denies ontology prewarm before context loading when project membership is missing', async () => {
		const projectId = '11111111-1111-4111-8111-111111111111';
		const rpc = vi.fn(async (fn: string) => {
			if (fn === 'ensure_actor_for_user') return { data: 'actor-1', error: null };
			if (fn === 'current_actor_has_project_member_access') {
				return { data: false, error: null };
			}
			return { data: null, error: null };
		});

		const response = await POST({
			request: new Request('http://localhost/api/agent/v2/prewarm', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					context_type: 'ontology',
					entity_id: projectId,
					projectFocus: {
						focusType: 'project-wide',
						focusEntityId: null,
						focusEntityName: null,
						projectId,
						projectName: 'Private project'
					},
					prepare_prompt: false
				})
			}),
			locals: {
				safeGetSession: async () => ({ user: { id: 'user-1' } }),
				supabase: { rpc }
			}
		} as any);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual(
			expect.objectContaining({
				data: { warmed: false, reason: 'project_not_accessible' }
			})
		);
		expect(rpc).toHaveBeenCalledWith('current_actor_has_project_member_access', {
			p_project_id: projectId,
			p_required_access: 'read'
		});
		expect(loadPromptContextMock).not.toHaveBeenCalled();
	});

	it('builds a missing prepared prompt from fresh session context cache without reloading context', async () => {
		const cachedContext = {
			version: 1,
			key: 'global:none',
			invalidation_token: 'global:v1:test',
			created_at: '2026-03-12T00:00:00.000Z',
			context: {
				contextLoadSource: 'rpc',
				contextType: 'global',
				entityId: null,
				projectId: null,
				projectName: null,
				focusEntityType: null,
				focusEntityId: null,
				focusEntityName: null,
				data: { summary: 'cached' }
			}
		};
		const session = {
			id: 'session-1',
			user_id: 'user-1',
			context_type: 'global',
			summary: 'fresh session summary',
			agent_metadata: {
				fastchat_context_cache: cachedContext
			}
		};
		const insertedRows: Array<Record<string, unknown>> = [];
		const insertPreparedPrompt = vi.fn(async (row: Record<string, unknown>) => {
			insertedRows.push(row);
			return { error: null };
		});
		const preparedPromptFrom = vi.fn((table: string) => {
			if (table === 'chat_saved_texts') return noSavedTexts();
			if (table !== 'agentic_chat_prepared_prompts') {
				throw new Error(`Unexpected prepared-prompt store table: ${table}`);
			}
			return { insert: insertPreparedPrompt };
		});
		preparedPromptStoreState.current = { from: preparedPromptFrom };
		resolveSessionMock.mockResolvedValue({ session });
		loadRecentMessagesMock.mockResolvedValue([
			{
				role: 'user',
				content: 'Previous turn'
			}
		]);

		const response = await POST({
			request: new Request('http://localhost/api/agent/v2/prewarm', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					context_type: 'global',
					session_id: 'session-1',
					prepare_prompt: true
				})
			}),
			locals: {
				safeGetSession: async () => ({
					user: { id: 'user-1' }
				}),
				supabase: {
					rpc: mergeRpcMock,
					from: vi.fn((table: string) => {
						if (table === 'agentic_chat_prepared_prompts') {
							throw new Error('Authenticated client must not write prepared prompts');
						}
						return {
							select: vi.fn().mockReturnThis(),
							eq: vi.fn().mockReturnThis(),
							maybeSingle: vi.fn().mockResolvedValue({
								data: table === 'chat_sessions' ? session : null,
								error: null
							})
						};
					})
				}
			}
		} as any);

		expect(response.status).toBe(200);
		const payload = await response.json();

		expect(loadPromptContextMock).not.toHaveBeenCalled();
		expect(loadRecentMessagesMock).toHaveBeenCalledWith(
			'session-1',
			expect.any(Number),
			expect.objectContaining({ keepMessageIds: true })
		);
		expect(insertPreparedPrompt).toHaveBeenCalledOnce();
		expect(preparedPromptFrom).toHaveBeenCalledWith('agentic_chat_prepared_prompts');
		expect(insertedRows[0]).toEqual(
			expect.objectContaining({
				session_id: 'session-1',
				cache_key: 'global:none',
				context_payload: {
					...cachedContext.context,
					currentSessionId: session.id
				},
				conversation_summary: 'fresh session summary',
				history_for_model_count: expect.any(Number),
				history_cutoff_at: expect.any(String)
			})
		);
		// The cutoff must predate the row itself: guards compare message
		// timestamps against it, and it is captured before the history load.
		expect(Date.parse(insertedRows[0]!.history_cutoff_at as string)).toBeLessThanOrEqual(
			Date.now()
		);
		expect(payload.data).toEqual(
			expect.objectContaining({
				warmed: true,
				cache_source: 'session_cache',
				prewarmed_context: {
					version: cachedContext.version,
					key: cachedContext.key,
					created_at: cachedContext.created_at
				},
				prepared_prompt: expect.objectContaining({
					key: expect.any(String),
					cache_key: 'global:none'
				})
			})
		);
	});

	// 2026-09-08 (F69): preload metadata is no longer rendered as a system
	// ledger. Prepared history retains recent messages and last-turn continuity,
	// read from the session's committed turn events (2026-10-17), not the body.
	it.each([0, 1000])(
		'reads continuity from the session and bounds a %i-entity stored packet',
		async (entityCount) => {
			const cachedContext = {
				version: 1,
				key: 'global:none',
				invalidation_token: 'global:v1:test',
				warmed_at: '2026-03-12T00:00:00.000Z',
				context: {
					contextType: 'global',
					entityId: null,
					projectId: null,
					projectName: null,
					focusEntityType: null,
					focusEntityId: null,
					focusEntityName: null,
					data: { summary: 'cached' }
				}
			};
			const session = {
				id: 'session-1',
				user_id: 'user-1',
				context_type: 'global',
				summary: null,
				agent_metadata: { fastchat_context_cache: cachedContext }
			};
			const storedContext = {
				summary: 'Marked the intro call done',
				context_type: 'global',
				entities: {
					tasks: Array.from({ length: entityCount }, (_, i) => ({
						id: `da000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
						name: `Task ${i} ${'n'.repeat(70)}`,
						description: 'd'.repeat(140)
					}))
				},
				data_accessed: ['update_onto_task']
			};
			const continuityFilters: unknown[][] = [];
			preparedPromptStoreState.current = {
				from: vi.fn((table: string) => {
					if (table === 'chat_saved_texts') return noSavedTexts();
					if (table !== 'chat_turn_events') {
						return { insert: vi.fn(async () => ({ error: null })) };
					}
					const builder: Record<string, unknown> = {};
					for (const method of ['select', 'eq', 'order', 'limit']) {
						builder[method] = vi.fn((...args: unknown[]) => {
							continuityFilters.push([method, ...args]);
							return builder;
						});
					}
					builder.maybeSingle = vi.fn(async () => ({
						data: { payload: { type: 'last_turn_context', context: storedContext } },
						error: null
					}));
					return builder;
				})
			};
			resolveSessionMock.mockResolvedValue({ session });
			loadRecentMessagesMock.mockResolvedValue([
				{ role: 'user', content: 'mark the intro call done' }
			]);
			const chatMessagesQuery = vi.fn((table: string) => {
				const rows =
					table === 'chat_messages'
						? [
								{
									id: 'm1',
									role: 'user',
									metadata: {
										skill_preloaded_id: 'task_management',
										skill_preload_source: 'operational_intent'
									}
								}
							]
						: [];
				const builder: Record<string, unknown> = {};
				for (const method of ['select', 'eq', 'order', 'limit']) {
					builder[method] = vi.fn(() => builder);
				}
				builder.maybeSingle = vi.fn(async () => ({
					data: table === 'chat_sessions' ? session : null,
					error: null
				}));
				builder.then = (
					onFulfilled: (value: { data: unknown[]; error: null }) => unknown
				) => Promise.resolve({ data: rows, error: null }).then(onFulfilled);
				return builder;
			});

			const response = await POST({
				request: new Request('http://localhost/api/agent/v2/prewarm', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						context_type: 'global',
						session_id: 'session-1',
						prepare_prompt: true,
						// An open tab from before the change still sends a copy; ignored.
						lastTurnContext: { summary: 'Client-carried copy', entities: {} }
					})
				}),
				locals: {
					safeGetSession: async () => ({ user: { id: 'user-1' } }),
					supabase: { rpc: mergeRpcMock, from: chatMessagesQuery }
				}
			} as any);

			expect(response.status).toBe(200);
			expect(continuityFilters).toEqual(
				expect.arrayContaining([
					['eq', 'session_id', 'session-1'],
					['eq', 'user_id', 'user-1'],
					['eq', 'event_type', 'last_turn_context']
				])
			);
			expect(JSON.stringify(composeHistoryMock.mock.calls)).not.toContain(
				'Client-carried copy'
			);
			expect(composeHistoryMock).toHaveBeenCalledWith(
				expect.objectContaining({
					continuityHint: expect.stringContaining(
						'Last turn summary: Marked the intro call done'
					),
					history: [
						expect.objectContaining({
							role: 'user',
							content: 'mark the intro call done'
						})
					]
				})
			);
			if (entityCount > 0) {
				expect(composeHistoryMock).toHaveBeenCalledWith(
					expect.objectContaining({
						continuityHint: expect.stringContaining(
							'Some prior entity references were omitted'
						)
					})
				);
			}
		}
	);

	it('stores bounded project prepared prompt rows with compact focus and section metadata', async () => {
		const projectId = '11111111-1111-4111-8111-111111111111';
		const cachedContext = {
			version: 1,
			key: `project:${projectId}`,
			invalidation_token: `project:v1:${projectId}:1`,
			warmed_at: '2026-03-12T00:00:00.000Z',
			context: {
				contextLoadSource: 'rpc',
				contextType: 'project',
				entityId: projectId,
				projectId,
				projectName: 'Launch',
				focusEntityType: 'document',
				focusEntityId: '22222222-2222-4222-8222-222222222222',
				focusEntityName: 'Strategy Doc',
				data: {
					project: { id: projectId, name: 'Launch', state_key: 'active' },
					focus_entity_full: {
						id: '22222222-2222-4222-8222-222222222222',
						project_id: projectId,
						title: 'Strategy Doc',
						description: 'd'.repeat(5_000),
						content: 'full body '.repeat(20_000),
						props: { secret: 'do not persist' },
						content_length: 180_000,
						content_preview: 'A bounded preview'
					}
				}
			}
		};
		const session = {
			id: 'session-1',
			user_id: 'user-1',
			context_type: 'project',
			entity_id: projectId,
			summary: null,
			agent_metadata: {
				fastchat_context_cache: cachedContext
			}
		};
		const insertedRows: Array<Record<string, any>> = [];
		const insertPreparedPrompt = vi.fn(async (row: Record<string, any>) => {
			insertedRows.push(row);
			return { error: null };
		});
		const preparedPromptFrom = vi.fn((table: string) => {
			if (table === 'chat_saved_texts') return noSavedTexts();
			if (table !== 'agentic_chat_prepared_prompts') {
				throw new Error(`Unexpected prepared-prompt store table: ${table}`);
			}
			return { insert: insertPreparedPrompt };
		});
		preparedPromptStoreState.current = { from: preparedPromptFrom };
		const rpc = vi.fn(async (fn: string, args?: Record<string, unknown>) => {
			if (fn === 'ensure_actor_for_user') return { data: 'actor-1', error: null };
			if (fn === 'current_actor_has_project_member_access') {
				return { data: true, error: null };
			}
			if (fn === 'get_agentic_chat_context_invalidation_token') {
				return { data: `project:v1:${projectId}:1`, error: null };
			}
			return mergeRpcMock(fn, args);
		});
		resolveSessionMock.mockResolvedValue({ session });

		const response = await POST({
			request: new Request('http://localhost/api/agent/v2/prewarm', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					context_type: 'project',
					entity_id: projectId,
					session_id: 'session-1',
					prepare_prompt: true
				})
			}),
			locals: {
				safeGetSession: async () => ({
					user: { id: 'user-1' }
				}),
				supabase: {
					rpc,
					from: vi.fn((table: string) => {
						if (table === 'agentic_chat_prepared_prompts') {
							throw new Error('Authenticated client must not write prepared prompts');
						}
						return {
							select: vi.fn().mockReturnThis(),
							eq: vi.fn().mockReturnThis(),
							maybeSingle: vi.fn().mockResolvedValue({
								data: table === 'chat_sessions' ? session : null,
								error: null
							})
						};
					})
				}
			}
		} as any);

		expect(response.status).toBe(200);
		const payload = await response.json();
		expect(insertPreparedPrompt).toHaveBeenCalledOnce();
		expect(preparedPromptFrom).toHaveBeenCalledWith('agentic_chat_prepared_prompts');
		const row = insertedRows[0]!;
		const serializedRow = JSON.stringify(row);
		const focus = row.context_payload.data.focus_entity_full;
		// One execution mode since one-engine stage S8: only the worker surface
		// is prepared, and its key keeps the `worker_realtime:` prefix so rows
		// written before the collapse still resolve.
		expect(Object.keys(row.prepared_surfaces)).toEqual(['worker_realtime:project']);
		expect(payload.data.prepared_prompt.prepared_surface_profiles).toEqual([
			'worker_realtime:project'
		]);
		expect(payload.data.prepared_prompt.default_surface_profile).toBe('project');
		expect(payload.data.prepared_prompt.system_prompt_sha256).toMatch(/^[a-f0-9]{64}$/);
		expect(focus).toMatchObject({
			id: '22222222-2222-4222-8222-222222222222',
			project_id: projectId,
			title: 'Strategy Doc',
			content_length: 180_000,
			content_preview: 'A bounded preview'
		});
		expect(focus.description.length).toBeLessThanOrEqual(1_503);
		expect(focus).not.toHaveProperty('content');
		expect(focus).not.toHaveProperty('props');
		expect(serializedRow).not.toContain('do not persist');
		expect(serializedRow).not.toContain('full body full body');
		expect(serializedRow.length).toBeLessThan(180_000);

		for (const surface of Object.values(row.prepared_surfaces as Record<string, any>)) {
			expect(surface.system_prompt).toEqual(expect.any(String));
			expect(surface.sections.length).toBeGreaterThan(0);
			expect(JSON.stringify(surface.sections)).not.toContain('"content"');
			expect(surface.sections[0]).toEqual(
				expect.objectContaining({
					content_sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
					content_chars: expect.any(Number)
				})
			);
		}
	});

	// Tasker 178: a ready-made prompt carries the same saved-text card and tool list a live
	// turn builds, or admission would adopt a history without the card.
	describe('saved texts', () => {
		const savedTextRow = {
			id: 'c4000000-0000-4000-8000-000000000001',
			session_id: 'session-1',
			user_id: 'user-1',
			message_id: 'c3000000-0000-4000-8000-000000000001',
			ordinal: 1,
			source_kind: 'pasted_text',
			file_names: [],
			asset_id: null,
			char_count: 4_700,
			parts: [{ n: 1, start: 0, end: 4_700, title: 'Field notes for episode 3' }],
			label: null,
			contains: null,
			label_status: 'pending'
		};

		async function prewarmChat(
			savedRows: unknown[],
			storedMessages: Array<Record<string, unknown>> = []
		) {
			const cachedContext = {
				version: 1,
				key: 'global:none',
				invalidation_token: 'global:v1:test',
				created_at: '2026-03-12T00:00:00.000Z',
				context: {
					contextType: 'global',
					entityId: null,
					projectId: null,
					projectName: null,
					focusEntityType: null,
					focusEntityId: null,
					focusEntityName: null,
					data: { summary: 'cached' }
				}
			};
			const session = {
				id: 'session-1',
				user_id: 'user-1',
				context_type: 'global',
				summary: null,
				agent_metadata: { fastchat_context_cache: cachedContext }
			};
			const insertedRows: Array<Record<string, any>> = [];
			const savedTextReads: unknown[][] = [];
			const saveRpc = vi.fn(async () => ({
				data: null,
				error: { message: 'not in this test' }
			}));
			preparedPromptStoreState.current = {
				rpc: saveRpc,
				from: vi.fn((table: string) => {
					if (table === 'agentic_chat_prepared_prompts') {
						return {
							insert: vi.fn(async (row: Record<string, any>) => {
								insertedRows.push(row);
								return { error: null };
							})
						};
					}
					if (table === 'chat_saved_texts') {
						const builder: Record<string, unknown> = {
							select: (...args: unknown[]) => (
								savedTextReads.push(['select', ...args]),
								builder
							),
							eq: (...args: unknown[]) => (
								savedTextReads.push(['eq', ...args]),
								builder
							),
							order: async () => ({ data: savedRows, error: null })
						};
						return builder;
					}
					throw new Error(`No ${table} in this test`);
				})
			};
			resolveSessionMock.mockResolvedValue({ session });
			loadRecentMessagesMock.mockImplementation(
				async (
					_sessionId: string,
					_limit: number,
					options?: { onStoredMessages?: (rows: unknown[]) => void }
				) => {
					options?.onStoredMessages?.(storedMessages);
					return [{ role: 'user', content: 'Earlier', sourceMessageId: 'm-1' }];
				}
			);
			composeHistoryMock.mockImplementationOnce(() => ({
				historyForModel: [
					{ role: 'system', content: 'Conversation memory (compressed):' },
					{ role: 'user', content: 'Earlier', sourceMessageId: 'm-1' } as never
				],
				compressed: true,
				strategy: 'compressed_history',
				rawHistoryCount: 1,
				tailMessagesKept: 1,
				continuityHintUsed: false
			}));
			const response = await POST({
				request: new Request('http://localhost/api/agent/v2/prewarm', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						context_type: 'global',
						session_id: 'session-1',
						prepare_prompt: true
					})
				}),
				locals: {
					safeGetSession: async () => ({ user: { id: 'user-1' } }),
					supabase: {
						rpc: mergeRpcMock,
						from: vi.fn(() => ({
							select: vi.fn().mockReturnThis(),
							eq: vi.fn().mockReturnThis(),
							maybeSingle: vi.fn().mockResolvedValue({ data: session, error: null })
						}))
					}
				}
			} as any);
			expect(response.status).toBe(200);
			const row = insertedRows[0]!;
			const toolNames = Object.values(row.prepared_surfaces as Record<string, any>).flatMap(
				(surface) => surface.tool_names as string[]
			);
			return { row, toolNames, savedTextReads, saveRpc };
		}

		it('carries the cards and the read tool for a chat with a saved text', async () => {
			const { row, toolNames, savedTextReads } = await prewarmChat([savedTextRow]);
			expect(savedTextReads).toEqual([
				['select', '*'],
				['eq', 'session_id', 'session-1'],
				['eq', 'user_id', 'user-1']
			]);
			expect(loadRecentMessagesMock).toHaveBeenCalledWith(
				'session-1',
				expect.any(Number),
				expect.objectContaining({ keepMessageIds: true })
			);
			expect(composeHistoryMock).toHaveBeenCalledWith(
				expect.objectContaining({ savedTexts: [savedTextRow] })
			);
			expect(toolNames).toContain('read_saved_text');
			// Message ids never ride the stored ready-made history.
			expect(JSON.stringify(row.history_for_model)).not.toContain('sourceMessageId');
		});

		// A turn that adopts this ready-made prompt loads no history window, so prewarm is
		// where a long message whose save failed gets its row.
		it('heals a long message with no row, after the response and never awaited', async () => {
			const longMessage = {
				id: 'c6000000-0000-4000-8000-000000000001',
				role: 'user',
				content: `Fictional tide notes. ${'Low water at the north wall. '.repeat(60)}`,
				metadata: null
			};
			const { saveRpc } = await prewarmChat(
				[{ ...savedTextRow, label_status: 'labelled' }],
				[
					longMessage,
					{ id: savedTextRow.message_id, role: 'user', content: 'x'.repeat(2_000) },
					{ id: 'c7000000-0000-4000-8000-000000000001', role: 'user', content: 'short' }
				]
			);
			expect(runAfterResponseMock).toHaveBeenCalledTimes(1);
			expect(runAfterResponseMock).toHaveBeenCalledWith(
				expect.any(Promise),
				'agentic chat saved text self-heal'
			);
			expect(saveRpc).toHaveBeenCalledOnce();
			expect(saveRpc).toHaveBeenCalledWith(
				'save_chat_saved_text_v1',
				expect.objectContaining({
					p_message_id: longMessage.id,
					p_user_id: 'user-1',
					p_char_count: longMessage.content.length
				})
			);
		});

		it('mounts nothing and changes no history for a chat with no saved text', async () => {
			const { toolNames } = await prewarmChat([]);
			expect(toolNames).not.toContain('read_saved_text');
			expect(composeHistoryMock).toHaveBeenCalledWith(
				expect.not.objectContaining({ savedTexts: expect.anything() })
			);
			expect(runAfterResponseMock).not.toHaveBeenCalled();
		});
	});
});
