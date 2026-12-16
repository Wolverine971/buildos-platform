// apps/web/src/lib/components/agent/agent-chat-saved-texts.svelte.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_SAVED_TEXT_MIN_CHARS } from '@buildos/shared-types';
import {
	ChatSavedTexts,
	SAVED_TEXT_POLL_CAP_MS,
	resetSavedTextsPageForTests
} from './agent-chat-saved-texts.svelte';
import type { UIMessage } from './agent-chat.types';
import type { ChatSavedTextEntry, ChatSavedTextsResponse } from './chat-saved-texts';

const SESSION = 'c1000000-0000-4000-8000-000000000001';
const at = new Date('2026-12-15T12:00:00Z');
const longText = 'Orchard planting notes: rows, spacing and soil tests. '.repeat(40);

function entry(overrides: Partial<ChatSavedTextEntry> = {}): ChatSavedTextEntry {
	return {
		id: 'st-1',
		message_id: 'db-1',
		client_turn_id: 'turn-1',
		ordinal: 1,
		label: null,
		label_status: 'pending',
		source_kind: 'pasted_text',
		file_names: [],
		saved_document_id: null,
		...overrides
	};
}

function sent(content: string, turn = 'turn-1'): UIMessage {
	return {
		id: `client-${turn}`,
		type: 'user',
		content,
		timestamp: at,
		delivery: 'sent',
		metadata: { client_turn_id: turn }
	};
}

function ok(data: ChatSavedTextsResponse | Record<string, unknown>): Response {
	return new Response(JSON.stringify({ success: true, data }), { status: 200 });
}

/** A hand-driven clock and timer queue, so each ask is counted. */
function harness(responses: Array<() => Response>) {
	let now = 0;
	const timers: Array<{ at: number; fn: () => void; id: number }> = [];
	let nextId = 1;
	const fetch = vi.fn(async (_url: string, _init?: RequestInit) => {
		const next = responses.length > 1 ? responses.shift()! : responses[0]!;
		return next();
	});
	const page = { disabled: false };
	const store = new ChatSavedTexts({
		fetch,
		now: () => now,
		page,
		setTimeout: (fn, ms) => {
			const id = nextId++;
			timers.push({ at: now + ms, fn, id });
			return id;
		},
		clearTimeout: (id) => {
			const index = timers.findIndex((timer) => timer.id === id);
			if (index >= 0) timers.splice(index, 1);
		}
	});
	const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
	/** Runs the next waiting timer (moving the clock to it) and lets its ask finish. */
	async function tick(): Promise<boolean> {
		timers.sort((a, b) => a.at - b.at);
		const timer = timers.shift();
		if (!timer) return false;
		now = timer.at;
		timer.fn();
		await flush();
		await flush();
		return true;
	}
	return { store, fetch, page, tick, flush, pending: () => timers.length };
}

describe('ChatSavedTexts (the browser side of "Saved for this chat")', () => {
	beforeEach(() => resetSavedTextsPageForTests());

	it('loads once when a chat opens, and matches by turn id', async () => {
		const h = harness([() => ok({ enabled: true, savedTexts: [entry({ label: 'Orchard' })] })]);
		h.store.sync(SESSION, []);
		await h.flush();
		h.store.sync(SESSION, []);
		await h.flush();
		expect(h.fetch).toHaveBeenCalledTimes(1);
		expect(h.fetch.mock.calls[0]![0]).toContain(`session_id=${SESSION}`);
		expect(h.store.forMessage(sent(longText))?.label).toBe('Orchard');
		expect(h.store.byOrdinal(1)).toEqual({
			label: 'Orchard',
			source_kind: 'pasted_text',
			file_names: []
		});
		expect(h.store.byOrdinal(2)).toBeNull();
	});

	it('stops for the whole page once the server says the feature is off', async () => {
		const h = harness([() => ok({ enabled: false, savedTexts: [] })]);
		h.store.sync(SESSION, [sent(longText)]);
		await h.flush();
		await h.flush();
		expect(h.page.disabled).toBe(true);
		expect(h.pending()).toBe(0);
		h.store.sync('c1000000-0000-4000-8000-000000000002', [sent(longText, 'turn-2')]);
		await h.flush();
		expect(h.fetch).toHaveBeenCalledTimes(1);
		expect(h.store.entries).toEqual([]);
	});

	it('after a long send, asks until the row appears, then until the label lands', async () => {
		const h = harness([
			() => ok({ enabled: true, savedTexts: [] }),
			() => ok({ enabled: true, savedTexts: [] }),
			() => ok({ enabled: true, savedTexts: [entry()] }),
			() => ok({ enabled: true, savedTexts: [entry()] }),
			() =>
				ok({
					enabled: true,
					savedTexts: [entry({ label: 'Orchard notes', label_status: 'labelled' })]
				})
		]);
		h.store.sync(SESSION, []);
		await h.flush();
		h.store.sync(SESSION, [sent(longText)]);
		expect(await h.tick()).toBe(true); // no row yet
		expect(h.store.entries).toEqual([]);
		expect(await h.tick()).toBe(true); // row, label pending
		expect(h.store.forMessage(sent(longText))?.label_status).toBe('pending');
		expect(await h.tick()).toBe(true); // still pending
		expect(await h.tick()).toBe(true); // labelled
		expect(h.store.forMessage(sent(longText))?.label).toBe('Orchard notes');
		expect(h.pending()).toBe(0);
		expect(h.fetch).toHaveBeenCalledTimes(5);
	});

	it('gives up after about 45 seconds when the row never comes', async () => {
		const h = harness([() => ok({ enabled: true, savedTexts: [] })]);
		h.store.sync(SESSION, []);
		await h.flush();
		h.store.sync(SESSION, [sent(longText)]);
		let asks = 0;
		while (await h.tick()) asks += 1;
		expect(asks).toBeGreaterThan(2);
		expect(asks).toBeLessThan(12);
		expect(h.pending()).toBe(0);
		expect(h.store.polling).toBe(false);
		// Total waiting stayed under the cap.
		expect(h.fetch).toHaveBeenCalledTimes(asks + 1);
		expect(SAVED_TEXT_POLL_CAP_MS).toBe(45_000);
	});

	it('stops asking about a message whose send was refused (its bubble is removed)', async () => {
		const h = harness([() => ok({ enabled: true, savedTexts: [] })]);
		h.store.sync(SESSION, []);
		await h.flush();
		h.store.sync(SESSION, [sent(longText)]);
		expect(h.pending()).toBe(1);
		h.store.sync(SESSION, []);
		expect(h.pending()).toBe(0);
		expect(await h.tick()).toBe(false);
		expect(h.fetch).toHaveBeenCalledTimes(1);
	});

	it('keeps asking when the live bubble is swapped for the stored message', async () => {
		const h = harness([() => ok({ enabled: true, savedTexts: [] })]);
		h.store.sync(SESSION, []);
		await h.flush();
		h.store.sync(SESSION, [sent(longText)]);
		const stored: UIMessage = {
			id: 'db-1',
			type: 'user',
			content: longText,
			timestamp: at,
			metadata: { client_turn_id: 'turn-1' }
		};
		h.store.sync(SESSION, [stored]);
		expect(h.pending()).toBe(1);
	});

	it('never asks again for a short message, or for one restored from before', async () => {
		const h = harness([() => ok({ enabled: true, savedTexts: [] })]);
		h.store.sync(SESSION, []);
		await h.flush();
		const short = sent('x'.repeat(CHAT_SAVED_TEXT_MIN_CHARS - 1));
		const restored: UIMessage = { id: 'db-9', type: 'user', content: longText, timestamp: at };
		h.store.sync(SESSION, [short, restored]);
		expect(h.pending()).toBe(0);
		expect(h.fetch).toHaveBeenCalledTimes(1);
	});

	it('copies to the project once, and reports a failure', async () => {
		const h = harness([
			() => ok({ enabled: true, savedTexts: [entry()] }),
			() =>
				ok({
					document: { id: 'doc-1', project_id: 'p-1', title: 'Orchard' },
					destination: {
						kind: 'workspace',
						project_id: 'p-1',
						name: 'Workspace',
						shared: false
					},
					already_saved: false
				})
		]);
		h.store.sync(SESSION, []);
		await h.flush();
		await h.store.saveToProject('st-1');
		expect(h.store.saveState('st-1')).toEqual({
			status: 'saved',
			documentId: 'doc-1',
			warning: null
		});
		expect(h.store.entries[0]!.saved_document_id).toBe('doc-1');
		await h.store.saveToProject('st-1');
		expect(h.fetch).toHaveBeenCalledTimes(2);
		expect(h.fetch.mock.calls[1]![0]).toBe('/api/agent/v2/saved-texts/st-1/save-to-project');

		const failing = harness([
			() => ok({ enabled: true, savedTexts: [entry()] }),
			() => new Response(JSON.stringify({ success: false }), { status: 500 })
		]);
		failing.store.sync(SESSION, []);
		await failing.flush();
		await failing.store.saveToProject('st-1');
		expect(failing.store.saveState('st-1')).toEqual({ status: 'failed' });
	});
});
