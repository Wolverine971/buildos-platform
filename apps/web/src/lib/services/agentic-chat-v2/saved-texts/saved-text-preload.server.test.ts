// apps/web/src/lib/services/agentic-chat-v2/saved-texts/saved-text-preload.server.test.ts
import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@buildos/shared-types';
import { SAVED_TEXT_PRELOAD_CANDIDATES, loadSavedTextContents } from './saved-text-preload.server';

const SESSION = 'd1000000-0000-4000-8000-000000000001';
const USER = 'd1000000-0000-4000-8000-0000000000aa';

function fakeClient(rows: Array<{ id: string; content: string }>, error: unknown = null) {
	const calls: Array<{ method: string; args: unknown[] }> = [];
	const chain: Record<string, unknown> = {};
	for (const method of ['select', 'in', 'eq']) {
		chain[method] = (...args: unknown[]) => {
			calls.push({ method, args });
			return chain;
		};
	}
	chain.then = (resolve: (value: unknown) => unknown) =>
		Promise.resolve({ data: error ? null : rows, error }).then(resolve);
	const from = vi.fn((table: string) => {
		calls.push({ method: 'from', args: [table] });
		return chain;
	});
	return { client: { from } as unknown as SupabaseClient<Database>, calls, from };
}

const text = (id: string, ordinal: number, chars: number) => ({
	message_id: id,
	ordinal,
	char_count: chars
});

describe('loadSavedTextContents', () => {
	it('takes a text from the loaded window when it is the exact stored text, with no query', async () => {
		const body = 'n'.repeat(4_700);
		const { client, from } = fakeClient([]);
		const contents = await loadSavedTextContents({
			client,
			sessionId: SESSION,
			userId: USER,
			savedTexts: [text('m1', 1, 4_700)],
			windowMessages: [{ role: 'user', content: body, sourceMessageId: 'm1' }]
		});
		expect(contents.get('m1')).toBe(body);
		expect(from).not.toHaveBeenCalled();
	});

	it('reads older texts in one query filtered on chat, user and role', async () => {
		const { client, calls } = fakeClient([{ id: 'm1', content: 'x'.repeat(2_000) }]);
		const contents = await loadSavedTextContents({
			client,
			sessionId: SESSION,
			userId: USER,
			savedTexts: [text('m1', 1, 2_000)],
			windowMessages: []
		});
		expect(contents.get('m1')).toHaveLength(2_000);
		expect(calls).toContainEqual({ method: 'from', args: ['chat_messages'] });
		expect(calls).toContainEqual({ method: 'in', args: ['id', ['m1']] });
		expect(calls).toContainEqual({ method: 'eq', args: ['session_id', SESSION] });
		expect(calls).toContainEqual({ method: 'eq', args: ['user_id', USER] });
		expect(calls).toContainEqual({ method: 'eq', args: ['role', 'user'] });
	});

	it('never fetches a text over the budget, and fetches at most the newest few', async () => {
		const { client, calls } = fakeClient([]);
		await loadSavedTextContents({
			client,
			sessionId: SESSION,
			userId: USER,
			savedTexts: [
				text('big', 1, 20_000),
				...Array.from({ length: 6 }, (_, i) => text(`s${i + 2}`, i + 2, 1_600))
			],
			windowMessages: []
		});
		const ids = calls.find((call) => call.method === 'in')!.args[1] as string[];
		expect(ids).not.toContain('big');
		expect(ids).toHaveLength(SAVED_TEXT_PRELOAD_CANDIDATES);
		expect(ids).toEqual(['s7', 's6', 's5', 's4']);
	});

	it('reads the stored text when the window copy is not the saved length', async () => {
		const { client, calls } = fakeClient([{ id: 'm1', content: 'y'.repeat(3_000) }]);
		const contents = await loadSavedTextContents({
			client,
			sessionId: SESSION,
			userId: USER,
			savedTexts: [text('m1', 1, 3_000)],
			windowMessages: [{ role: 'user', content: 'cut short...', sourceMessageId: 'm1' }]
		});
		expect(contents.get('m1')).toHaveLength(3_000);
		expect(calls.some((call) => call.method === 'in')).toBe(true);
	});

	it('fails closed: a read error leaves only the window texts', async () => {
		const { client } = fakeClient([], { message: 'boom' });
		const contents = await loadSavedTextContents({
			client,
			sessionId: SESSION,
			userId: USER,
			savedTexts: [text('m1', 1, 1_000), text('m2', 2, 1_500)],
			windowMessages: [{ role: 'user', content: 'z'.repeat(1_500), sourceMessageId: 'm2' }]
		});
		expect([...contents.keys()]).toEqual(['m2']);
	});

	it('reads nothing when no saved text is small enough', async () => {
		const { client, from } = fakeClient([]);
		const contents = await loadSavedTextContents({
			client,
			sessionId: SESSION,
			userId: USER,
			savedTexts: [text('big', 1, 6_001)],
			windowMessages: []
		});
		expect(contents.size).toBe(0);
		expect(from).not.toHaveBeenCalled();
	});
});
