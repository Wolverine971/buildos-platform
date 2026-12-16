// apps/worker/src/workers/chat/saved-text-label/savedTextLabelWorker.test.ts
// Every model call here is a stub. Fixtures are fictional.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../lib/supabase', () => ({ supabase: {} }));
vi.mock('../../../lib/services/smart-llm-service', () => ({ SmartLLMService: vi.fn() }));

import { processLabelChatSavedTextJob } from './savedTextLabelWorker';
import { cutAtWordEnd, normalizeSavedTextLabel } from './savedTextLabel';

const SAVED_TEXT_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const MESSAGE_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_USER_ID = '55555555-5555-4555-8555-555555555555';

const NOTES =
	'Saltmere breakwater, storm of 1987. Ada Pell kept the tide log. 412 blocks moved. ' +
	'Repair estimate 38,000 pounds, signed 14 March.';

type Row = Record<string, unknown>;
type Call = { table: string; op: 'select' | 'update'; values?: Row; filters: [string, string][] };

function fakeDb(opts: { row?: Row | null; content?: string | null; written?: boolean } = {}) {
	const row: Row | null =
		opts.row === null
			? null
			: {
					id: SAVED_TEXT_ID,
					session_id: SESSION_ID,
					user_id: USER_ID,
					message_id: MESSAGE_ID,
					source_kind: 'pasted_text',
					file_names: [],
					parts: [{ n: 1, start: 0, end: NOTES.length, title: 'Saltmere breakwater' }],
					label_status: 'pending',
					...opts.row
				};
	const calls: Call[] = [];
	const db = {
		from(table: string) {
			const filters: [string, string][] = [];
			return {
				select() {
					const call: Call = { table, op: 'select', filters };
					calls.push(call);
					const node = {
						eq(column: string, value: string) {
							filters.push([column, value]);
							return node;
						},
						maybeSingle() {
							if (table === 'chat_saved_texts')
								return Promise.resolve({ data: row, error: null });
							const content = opts.content === undefined ? NOTES : opts.content;
							return Promise.resolve({
								data: content === null ? null : { content },
								error: null
							});
						}
					};
					return node;
				},
				update(values: Row) {
					calls.push({ table, op: 'update', values, filters });
					const node = {
						eq(column: string, value: string) {
							filters.push([column, value]);
							return node;
						},
						select() {
							return Promise.resolve({
								data: opts.written === false ? [] : [{ id: SAVED_TEXT_ID }],
								error: null
							});
						}
					};
					return node;
				}
			};
		}
	};
	const updates = () => calls.filter((call) => call.op === 'update');
	return { db: db as never, calls, updates };
}

const job = (userId = USER_ID) =>
	({
		id: 'job-1',
		userId,
		data: { savedTextId: SAVED_TEXT_ID, sessionId: SESSION_ID },
		attempts: 0,
		signal: new AbortController().signal,
		log: vi.fn(),
		updateProgress: vi.fn()
	}) as never;

const llm = (answer: unknown) => ({ getJSONResponse: vi.fn().mockResolvedValue(answer) });
const good = {
	label: 'Field notes for episode 3',
	contains:
		'Archive notes on the 1987 storm: who kept the log, block counts, dates, the repair estimate.',
	label_kind: 'notes'
};

describe('processLabelChatSavedTextJob', () => {
	it('writes a good answer while the row is still pending', async () => {
		const { db, calls, updates } = fakeDb();
		const model = llm(good);
		const result = await processLabelChatSavedTextJob(job(), { supabase: db, llm: model });

		expect(result).toMatchObject({ outcome: 'labelled', label: 'Field notes for episode 3' });
		const options = model.getJSONResponse.mock.calls[0]![0];
		expect(options).toMatchObject({
			profile: 'fast',
			operationType: 'chat_saved_text_label',
			chatSessionId: SESSION_ID,
			userId: USER_ID,
			reasoning: { enabled: false }
		});
		expect(options.spendLimit.maxCostUsd).toBeLessThanOrEqual(0.005);
		expect(options.userPrompt).toContain(NOTES);

		const [write] = updates();
		expect(write!.values).toMatchObject({
			label: good.label,
			contains: good.contains,
			label_kind: 'notes',
			label_status: 'labelled'
		});
		expect(typeof write!.values!.labelled_at).toBe('string');
		expect(write!.filters).toEqual([
			['id', SAVED_TEXT_ID],
			['label_status', 'pending']
		]);
		// The message is read only inside this chat and for this person.
		const messageRead = calls.find((call) => call.table === 'chat_messages')!;
		expect(messageRead.filters).toEqual([
			['id', MESSAGE_ID],
			['session_id', SESSION_ID],
			['user_id', USER_ID]
		]);
	});

	it('cuts a long label to 80 and contains to 240 at a word end, one line each', async () => {
		const longLabel = `${'harbour '.repeat(25)}end`; // over 200 characters
		const longContains = `Names and dates\n\n${'tide figures '.repeat(30)}`;
		const { db, updates } = fakeDb();
		await processLabelChatSavedTextJob(job(), {
			supabase: db,
			llm: llm({ label: longLabel, contains: longContains, label_kind: 'data' })
		});
		const values = updates()[0]!.values!;
		const label = values.label as string;
		const contains = values.contains as string;
		expect(label.length).toBeLessThanOrEqual(80);
		expect(label.endsWith('harbour')).toBe(true);
		expect(contains.length).toBeLessThanOrEqual(240);
		expect(contains).not.toContain('\n');
		expect(contains.startsWith('Names and dates tide figures')).toBe(true);
		expect(contains.endsWith('figures')).toBe(true);
	});

	it('turns a kind that is not on the list into other', async () => {
		const { db, updates } = fakeDb();
		await processLabelChatSavedTextJob(job(), {
			supabase: db,
			llm: llm({ ...good, label_kind: 'poem' })
		});
		expect(updates()[0]!.values).toMatchObject({ label_kind: 'other' });
	});

	it('marks the row failed and nothing else when the answer is unusable or the call throws', async () => {
		const answers = [
			{ getJSONResponse: vi.fn().mockResolvedValue('Field notes') },
			{ getJSONResponse: vi.fn().mockResolvedValue({ label: '   ', label_kind: 'notes' }) },
			{ getJSONResponse: vi.fn().mockRejectedValue(new Error('provider down')) }
		];
		for (const model of answers) {
			const { db, updates } = fakeDb();
			const result = await processLabelChatSavedTextJob(job(), { supabase: db, llm: model });
			expect(result.outcome).toBe('failed');
			// One retry, then it settles: no throw, so the queue does not run it again.
			expect(model.getJSONResponse).toHaveBeenCalledTimes(2);
			expect(updates()).toHaveLength(1);
			expect(updates()[0]!.values).toEqual({ label_status: 'failed' });
			expect(updates()[0]!.filters).toContainEqual(['label_status', 'pending']);
		}
	});

	it('makes no model call for a row that is no longer pending', async () => {
		for (const status of ['labelled', 'failed']) {
			const { db, updates } = fakeDb({ row: { label_status: status } });
			const model = llm(good);
			const result = await processLabelChatSavedTextJob(job(), { supabase: db, llm: model });
			expect(result.outcome).toBe('skipped');
			expect(model.getJSONResponse).not.toHaveBeenCalled();
			expect(updates()).toEqual([]);
		}
	});

	it('makes no model call and no write for a row someone else owns', async () => {
		for (const [queueUser, rowUser] of [
			[OTHER_USER_ID, USER_ID],
			[USER_ID, OTHER_USER_ID]
		]) {
			const { db, calls, updates } = fakeDb({ row: { user_id: rowUser } });
			const model = llm(good);
			const result = await processLabelChatSavedTextJob(job(queueUser), {
				supabase: db,
				llm: model
			});
			expect(result).toMatchObject({ outcome: 'skipped', reason: 'not the owner' });
			expect(model.getJSONResponse).not.toHaveBeenCalled();
			expect(updates()).toEqual([]);
			expect(calls.some((call) => call.table === 'chat_messages')).toBe(false);
		}
	});

	it('sends the start, the part list and the end of a very long text, not the middle', async () => {
		const head = 'H'.repeat(6_000);
		const middle = 'MIDDLE-MARKER '.repeat(1_700).slice(0, 23_000);
		const tail = 'T'.repeat(1_000);
		const text = head + middle + tail;
		expect(text.length).toBe(30_000);
		const { db } = fakeDb({
			content: text,
			row: {
				source_kind: 'attached_file',
				file_names: ['harbour-log.txt'],
				parts: [
					{ n: 1, start: 0, end: 8_000, title: 'Tide log, March' },
					{ n: 2, start: 8_000, end: 30_000, title: 'Repair estimate' }
				]
			}
		});
		const model = llm(good);
		await processLabelChatSavedTextJob(job(), { supabase: db, llm: model });
		const prompt: string = model.getJSONResponse.mock.calls[0]![0].userPrompt;
		expect(prompt).toContain(head);
		expect(prompt).toContain(tail);
		expect(prompt).not.toContain('MIDDLE-MARKER');
		expect(prompt).toContain('1. Tide log, March');
		expect(prompt).toContain('2. Repair estimate');
		expect(prompt).toContain('"harbour-log.txt"');
		expect(prompt).toContain('30,000 characters');
	});

	it('throws when the job is aborted, so the queue runs it again and the label is not left pending', async () => {
		// Aborted before the model call.
		const early = new AbortController();
		early.abort();
		const first = fakeDb();
		const idle = llm(good);
		await expect(
			processLabelChatSavedTextJob({ ...(job() as object), signal: early.signal } as never, {
				supabase: first.db,
				llm: idle
			})
		).rejects.toThrow(/aborted/);
		expect(idle.getJSONResponse).not.toHaveBeenCalled();
		expect(first.updates()).toEqual([]);

		// Aborted while the model was answering: the answer is not written.
		const late = new AbortController();
		const second = fakeDb();
		const answering = {
			getJSONResponse: vi.fn().mockImplementation(async () => {
				late.abort();
				return good;
			})
		};
		await expect(
			processLabelChatSavedTextJob({ ...(job() as object), signal: late.signal } as never, {
				supabase: second.db,
				llm: answering
			})
		).rejects.toThrow(/aborted/);
		expect(second.updates()).toEqual([]);
	});

	it('does not count a row labelled meanwhile as its own write', async () => {
		const { db } = fakeDb({ written: false });
		const result = await processLabelChatSavedTextJob(job(), { supabase: db, llm: llm(good) });
		expect(result).toMatchObject({ outcome: 'skipped', reason: 'labelled meanwhile' });
	});
});

describe('cutAtWordEnd', () => {
	it('keeps short text and never cuts inside a word when a space is near', () => {
		expect(cutAtWordEnd('Field notes', 80)).toBe('Field notes');
		expect(cutAtWordEnd('alpha beta gamma', 12)).toBe('alpha beta');
		expect(cutAtWordEnd('alpha beta gamma', 10)).toBe('alpha beta');
	});
});

describe('normalizeSavedTextLabel', () => {
	it('writes one plain line with no em dash and keeps an empty contains as null', () => {
		expect(
			normalizeSavedTextLabel({
				label: 'Tide log \u2014 March',
				contains: ' ',
				label_kind: 'DATA'
			})
		).toEqual({
			ok: true,
			value: { label: 'Tide log, March', contains: null, labelKind: 'data' }
		});
	});
});
