// packages/agentic-chat-runtime/src/context/context-loader.viewer-scope.test.ts
//
// What the loader adds so a chat knows who it is working for and what else exists
// (review 2026-12-04): the person's role in a shared project, their other projects by
// name, the projects someone else owns, and a calendar chat's events.
import type { Database } from '@buildos/shared-types';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { createFastChatContextLoader } from './context-loader';
import type { GlobalContextData, ProjectContextData } from './context-models';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ME = '22222222-2222-4222-8222-222222222222';
const JANE = '33333333-3333-4333-8333-333333333333';
const PROJECT_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_ID = '55555555-5555-4555-8555-555555555555';
const WORKSPACE_ID = '66666666-6666-4666-8666-666666666666';
const EVENT_ID = '77777777-7777-4777-8777-777777777777';

type Reply = { data: unknown; error: { code?: string; message: string } | null };

/** Any table read resolves empty; `maybeSingle` resolves to the given row or null. */
function emptyTables(singles: Record<string, unknown> = {}) {
	return vi.fn((table: string) => {
		const result = { data: [], error: null };
		const query: Record<string, unknown> = {};
		const chain = new Proxy(query, {
			get(_target, prop) {
				if (prop === 'then') {
					return (resolve: (value: unknown) => unknown) => resolve(result);
				}
				if (prop === 'maybeSingle' || prop === 'single') {
					return async () => ({ data: singles[table] ?? null, error: null });
				}
				return () => chain;
			}
		});
		return chain;
	});
}

function client(rpcReplies: Record<string, Reply | (() => Reply)>, singles = {}) {
	const rpc = vi.fn(async (fn: string) => {
		const reply = rpcReplies[fn];
		if (!reply) return { data: null, error: { message: `no reply for ${fn}` } };
		return typeof reply === 'function' ? reply() : reply;
	});
	return {
		client: { rpc, from: emptyTables(singles) } as unknown as SupabaseClient<Database>,
		rpc
	};
}

function summary(overrides: Record<string, unknown>) {
	return {
		id: PROJECT_ID,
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

const projectPayload = {
	project: {
		id: PROJECT_ID,
		name: 'Launch Alpha',
		state_key: 'active',
		description: null,
		updated_at: '2026-12-01T00:00:00Z'
	},
	tasks: [],
	documents: [],
	members: [
		{ id: 'm-1', actor_id: JANE, actor_name: 'Jane', role_key: 'owner', access: 'admin' },
		{ id: 'm-2', actor_id: ME, actor_name: 'DJ', role_key: 'editor', access: 'write' }
	]
};

async function loadProject(replies: Record<string, Reply>) {
	const { client: supabase } = client(replies);
	const loader = createFastChatContextLoader({ logger: { warn: vi.fn() } });
	const onError = vi.fn();
	const context = await loader.loadFastChatPromptContext({
		supabase,
		userId: USER_ID,
		contextType: 'project',
		entityId: PROJECT_ID,
		onError
	});
	return { data: context.data as ProjectContextData, onError };
}

describe('who the chat is working for, in a project', () => {
	it('carries the member role and the other projects by name', async () => {
		const { data } = await loadProject({
			load_fastchat_context: { data: projectPayload, error: null },
			ensure_actor_for_user: { data: ME, error: null },
			onto_project_family_v1: { data: null, error: null },
			get_onto_project_summaries_v1: {
				data: [
					summary({ access_role: 'editor', access_level: 'write', is_shared: true }),
					summary({ id: OTHER_ID, name: 'Book' }),
					summary({ id: WORKSPACE_ID, name: 'Workspace', kind: 'workspace' })
				],
				error: null
			}
		});
		expect(data.viewer).toEqual({
			actor_id: ME,
			role_key: 'editor',
			access: 'write',
			is_owner: false
		});
		// Not this project and never the Workspace.
		expect(data.other_projects).toEqual({
			total: 1,
			items: [
				{
					id: OTHER_ID,
					name: 'Book',
					state_key: 'active',
					shared_with_me: false,
					my_role: 'owner',
					my_access: 'admin'
				}
			]
		});
	});

	it('still loads the project when the role lookup fails', async () => {
		const { data, onError } = await loadProject({
			load_fastchat_context: { data: projectPayload, error: null },
			ensure_actor_for_user: { data: null, error: { message: 'boom' } },
			onto_project_family_v1: { data: null, error: null }
		});
		expect(data.project.id).toBe(PROJECT_ID);
		expect(data.viewer).toBeUndefined();
		expect(data.other_projects).toBeUndefined();
		expect(onError).toHaveBeenCalledWith(
			expect.objectContaining({ stage: 'query.viewer_projects' })
		);
	});
});

describe('a calendar chat', () => {
	const event = {
		calendar_item_id: 'item-1',
		event_id: EVENT_ID,
		title: 'Design review',
		start_at: '2026-12-05T19:00:00Z',
		end_at: '2026-12-05T20:00:00Z',
		all_day: false,
		project_id: PROJECT_ID,
		state_key: 'scheduled'
	};

	async function loadCalendar(entityId: string | undefined, singles = {}) {
		const { client: supabase, rpc } = client(
			{
				// An unusable Everything payload sends the loader down its plain-query path,
				// which the empty tables answer.
				load_fastchat_context: { data: null, error: null },
				ensure_actor_for_user: { data: ME, error: null },
				ensure_workspace_project: { data: WORKSPACE_ID, error: null },
				get_onto_project_summaries_v1: {
					data: [
						summary({
							id: OTHER_ID,
							name: 'The Cadre',
							access_role: 'viewer',
							access_level: 'read',
							is_shared: true
						})
					],
					error: null
				},
				list_calendar_items: { data: [event], error: null }
			},
			singles
		);
		const loader = createFastChatContextLoader({ logger: { warn: vi.fn() } });
		const context = await loader.loadFastChatPromptContext({
			supabase,
			userId: USER_ID,
			contextType: 'calendar',
			entityId
		});
		return { context, data: context.data as GlobalContextData, rpc };
	}

	it('loads the Everything context plus the next two weeks of events', async () => {
		const { context, data, rpc } = await loadCalendar(undefined);
		expect(context.contextType).toBe('calendar');
		expect(Array.isArray(data.project_index)).toBe(true);
		expect(data.shared_projects).toEqual([
			expect.objectContaining({ id: OTHER_ID, shared_with_me: true, my_role: 'viewer' })
		]);
		expect(data.calendar_view?.events).toEqual([
			{
				id: EVENT_ID,
				title: 'Design review',
				start_at: '2026-12-05T19:00:00Z',
				end_at: '2026-12-05T20:00:00Z',
				all_day: false,
				project_id: PROJECT_ID,
				state_key: 'scheduled'
			}
		]);
		expect(data.calendar_view?.opened_event).toBeNull();
		const call = rpc.mock.calls.find(([fn]) => fn === 'list_calendar_items') as unknown[];
		expect(call[1]).toMatchObject({ p_include_events: true, p_include_task_due: false });
	});

	it('reads the event the chat was opened from as a record', async () => {
		const { data } = await loadCalendar(EVENT_ID, {
			onto_events: {
				id: EVENT_ID,
				title: 'Design review',
				start_at: '2026-12-05T19:00:00Z',
				end_at: '2026-12-05T20:00:00Z',
				all_day: false,
				project_id: PROJECT_ID,
				state_key: 'scheduled',
				location: 'Room 4',
				description: 'Bring the mockups'
			}
		});
		expect(data.calendar_view?.opened_event).toMatchObject({
			id: EVENT_ID,
			location: 'Room 4',
			description: 'Bring the mockups'
		});
	});
});
