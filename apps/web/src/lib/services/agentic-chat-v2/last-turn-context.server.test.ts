// apps/web/src/lib/services/agentic-chat-v2/last-turn-context.server.test.ts
import { describe, expect, it, vi } from 'vitest';
import { LAST_TURN_CONTEXT_BUDGET_CHARS, buildLastTurnContinuityHint } from './last-turn-context';
import { buildEntityResolutionHint } from './entity-resolution';
import { loadSessionLastTurnContext } from './last-turn-context.server';

const USER_ID = 'd1000000-0000-4000-8000-000000000001';
const SESSION_ID = 'd2000000-0000-4000-8000-000000000001';

/** Records the query and answers maybeSingle with the given result. */
function client(result: { data: unknown; error: unknown } | Error) {
	const calls: Array<[string, ...unknown[]]> = [];
	const builder: Record<string, unknown> = {};
	for (const method of ['select', 'eq', 'order', 'limit']) {
		builder[method] = (...args: unknown[]) => {
			calls.push([method, ...args]);
			return builder;
		};
	}
	builder.maybeSingle = async () => {
		if (result instanceof Error) throw result;
		return result;
	};
	return {
		calls,
		client: {
			from: vi.fn((table: string) => {
				calls.push(['from', table]);
				return builder;
			})
		} as never
	};
}

const load = (fake: ReturnType<typeof client>) =>
	loadSessionLastTurnContext({ client: fake.client, userId: USER_ID, sessionId: SESSION_ID });

describe('loadSessionLastTurnContext', () => {
	it('reads the newest continuity event for this user and session', async () => {
		const context = {
			summary: 'Reviewed the launch plan',
			entities: { projects: [{ id: SESSION_ID, name: 'Launch' }] },
			context_type: 'global',
			data_accessed: ['list_onto_projects'],
			timestamp: '2026-10-17T04:00:00.000Z'
		};
		const fake = client({
			data: { payload: { type: 'last_turn_context', context } },
			error: null
		});
		await expect(load(fake)).resolves.toEqual(context);
		expect(fake.calls).toEqual([
			['from', 'chat_turn_events'],
			['select', 'payload'],
			['eq', 'session_id', SESSION_ID],
			['eq', 'user_id', USER_ID],
			['eq', 'event_type', 'last_turn_context'],
			['order', 'created_at', { ascending: false }],
			['limit', 1]
		]);
	});

	it('bounds an oversized packet written before the per-kind cap', async () => {
		const tasks = Array.from({ length: 200 }, (_, i) => ({
			id: `da000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
			name: `Task ${i}`,
			description: 'D'.repeat(140)
		}));
		const fake = client({
			data: {
				payload: {
					context: {
						summary: 'Big inventory',
						entities: { tasks },
						context_type: 'global',
						data_accessed: []
					}
				}
			},
			error: null
		});
		const result = await load(fake);
		expect(JSON.stringify(result).length).toBeLessThanOrEqual(LAST_TURN_CONTEXT_BUDGET_CHARS);
		expect(result?.summary).toBe('Big inventory');
	});

	// The worker stores what a turn used as `working_set` (pointers) and reads it back itself.
	// Web never parses it: any shape passes through, and the prompt text built from the packet
	// is the same with or without it.
	it('passes a carried working set of any shape through, without it reaching the prompt', async () => {
		const context = {
			summary: 'Opened the landlord task',
			entities: { tasks: [{ id: SESSION_ID, name: 'Call the landlord' }] },
			context_type: 'global',
			data_accessed: ['get_onto_task_details'],
			timestamp: '2026-12-05T04:00:00.000Z'
		};
		const item = {
			id: SESSION_ID,
			kind: 'task',
			title: 'Call the landlord',
			anchors: [],
			headings: [],
			version: null,
			chars: 200,
			idle: 0
		};
		const plain = await load(client({ data: { payload: { context } }, error: null }));
		for (const working_set of [
			// The chat-owned shape (2026-12-05): each item names its own project.
			{
				version: 2,
				carry: [{ ...item, project_id: USER_ID }],
				scanned: [{ id: USER_ID, kind: 'document', title: 'Seen', project_id: SESSION_ID }],
				scanned_count: 1
			},
			// The older one-project shape, and things that are not a set at all.
			{ version: 1, project_id: USER_ID, carry: [item], scanned: [], scanned_count: 0 },
			{ version: 99, anything: ['goes'] },
			'not a set',
			null
		]) {
			const result = await load(
				client({ data: { payload: { context: { ...context, working_set } } }, error: null })
			);
			expect(result).toEqual({ ...context, working_set });
			expect(buildLastTurnContinuityHint(result)).toBe(buildLastTurnContinuityHint(plain));
			expect(buildEntityResolutionHint(result)).toBe(buildEntityResolutionHint(plain));
		}
	});

	it('returns null when the session has no continuity or the payload is malformed', async () => {
		await expect(load(client({ data: null, error: null }))).resolves.toBeNull();
		await expect(
			load(client({ data: { payload: { context: 'not an object' } }, error: null }))
		).resolves.toBeNull();
		await expect(load(client({ data: { payload: null }, error: null }))).resolves.toBeNull();
	});

	it('never blocks a turn: read errors and throws return null', async () => {
		await expect(
			load(client({ data: null, error: { message: 'timeout' } }))
		).resolves.toBeNull();
		await expect(load(client(new Error('network down')))).resolves.toBeNull();
	});
});
