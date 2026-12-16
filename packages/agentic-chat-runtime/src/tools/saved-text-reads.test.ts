// packages/agentic-chat-runtime/src/tools/saved-text-reads.test.ts
import { describe, expect, it } from 'vitest';
import { READ_SAVED_TEXT_TOOL_NAME } from '@buildos/shared-types';
import {
	SAVED_TEXT_TOOL_DEFINITIONS,
	SAVED_TEXT_TOOL_NAMES
} from '../catalog/definitions/saved-text';
import type { AgenticChatSharedReadContextV1 } from './ontology-reads';
import { buildToolPayloadForModel } from '../loop/tool-payload-compaction';
import {
	SAVED_TEXT_FIND_MAX_PASSAGES,
	SAVED_TEXT_FIND_PASSAGE_MAX_CHARS,
	SAVED_TEXT_FIND_PASSAGE_MAX_SERIALIZED_CHARS,
	SAVED_TEXT_LOAD_ERROR,
	SAVED_TEXT_UNAVAILABLE_MESSAGE,
	SAVED_TEXT_USER_MATERIAL_NOTICE,
	readSavedText,
	type ReadSavedTextResultV1
} from './saved-text-reads';
import { executeAgenticChatSharedReadToolV1 } from './shared-read-dispatch';

// All fixtures are fictional.
const USER = '10000000-0000-4000-8000-000000000001';
const OTHER_USER = '10000000-0000-4000-8000-000000000002';
const CHAT = '20000000-0000-4000-8000-000000000001';
const OTHER_CHAT = '20000000-0000-4000-8000-000000000002';
const msgId = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const rowId = (n: number) => `40000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

type Row = Record<string, any>;

// ---------------------------------------------------------------------------
// Texts
// ---------------------------------------------------------------------------

const FILLER = 'The survey crew logged weather, wind and swell at each station.\n';
const GULL_LINES = new Set([20, 70, 120, 170, 220, 270, 320, 370]);

function longText(): string {
	const lines: string[] = [];
	for (let index = 0; lines.join('').length < 31_000; index += 1) {
		if (GULL_LINES.has(index)) lines.push('A gull landed on the rail.\n');
		else if (index === 150)
			lines.push('Mira kept the ledger by the lantern in the boathouse.\n');
		else if (index === 300)
			lines.push('The breakwater repair estimate came to 41,000 crowns.\n');
		else lines.push(FILLER);
	}
	return lines.join('').slice(0, 30_000);
}

const SHORT = `Field notes for episode 3\n\n${'Saltmere harbor, second visit. The tide was low at dawn.\n'.repeat(35)}`;
const LONG = longText();
const CUT = FILLER.repeat(Math.ceil(20_000 / FILLER.length)).slice(0, 20_000);
const OTHER_USER_TEXT = 'Private plan of another person: the orchard budget.\n'.repeat(40);
const OTHER_CHAT_TEXT = 'Notes from a different chat about the lighthouse keeper.\n'.repeat(40);

function savedRow(fields: {
	n: number;
	session: string;
	user: string;
	ordinal: number;
	text: string;
	parts: Array<{ n: number; start: number; end: number; title: string }>;
	label?: string | null;
}): Row {
	return {
		id: rowId(fields.n),
		created_at: '2026-12-15T10:00:00Z',
		session_id: fields.session,
		user_id: fields.user,
		message_id: msgId(fields.n),
		ordinal: fields.ordinal,
		source_kind: 'pasted_text',
		file_names: [],
		asset_id: null,
		char_count: fields.text.length,
		content_sha256: 'not-checked',
		parts: fields.parts,
		label: fields.label ?? null,
		contains: null,
		label_kind: fields.label ? 'notes' : null,
		label_status: fields.label ? 'labelled' : 'pending',
		labelled_at: null
	};
}

function store(): { chat_saved_texts: Row[]; chat_messages: Row[] } {
	const rows = [
		savedRow({
			n: 1,
			session: CHAT,
			user: USER,
			ordinal: 1,
			text: SHORT,
			parts: [{ n: 1, start: 0, end: SHORT.length, title: 'Field notes for episode 3' }],
			label: 'Field notes for episode 3'
		}),
		savedRow({
			n: 2,
			session: CHAT,
			user: USER,
			ordinal: 2,
			text: LONG,
			parts: [
				{ n: 1, start: 0, end: 8_000, title: 'Arrival' },
				{ n: 2, start: 8_000, end: 16_000, title: 'Tide records' },
				{ n: 3, start: 16_000, end: 24_000, title: 'Interviews' },
				{ n: 4, start: 24_000, end: 30_000, title: 'Open questions' }
			]
		}),
		savedRow({
			n: 3,
			session: CHAT,
			user: USER,
			ordinal: 3,
			text: CUT,
			parts: [
				{ n: 1, start: 0, end: 15_000, title: 'Station log' },
				{ n: 2, start: 15_000, end: 20_000, title: 'Station log, end' }
			]
		}),
		// Another person's row in the same chat id, and this person's row in another chat.
		savedRow({
			n: 4,
			session: CHAT,
			user: OTHER_USER,
			ordinal: 4,
			text: OTHER_USER_TEXT,
			parts: [{ n: 1, start: 0, end: OTHER_USER_TEXT.length, title: 'Orchard' }]
		}),
		savedRow({
			n: 5,
			session: OTHER_CHAT,
			user: USER,
			ordinal: 5,
			text: OTHER_CHAT_TEXT,
			parts: [{ n: 1, start: 0, end: OTHER_CHAT_TEXT.length, title: 'Lighthouse' }]
		})
	];
	const texts = [SHORT, LONG, CUT, OTHER_USER_TEXT, OTHER_CHAT_TEXT];
	return {
		chat_saved_texts: rows,
		chat_messages: rows.map((row, index) => ({
			id: row.message_id,
			session_id: row.session_id,
			user_id: row.user_id,
			role: 'user',
			content: texts[index]
		}))
	};
}

// ---------------------------------------------------------------------------
// Fake client: applies eq filters, records every query
// ---------------------------------------------------------------------------

type RecordedQuery = {
	table: string;
	columns: string;
	eq: Record<string, unknown>;
	ordered?: string;
	limit?: number;
	single: boolean;
};

function fakeClient(data: Record<string, Row[]>) {
	const queries: RecordedQuery[] = [];
	const client = {
		from(table: string) {
			const query: RecordedQuery = { table, columns: '', eq: {}, single: false };
			queries.push(query);
			const run = () => {
				let rows = (data[table] ?? []).filter((row) =>
					Object.entries(query.eq).every(([key, value]) => row[key] === value)
				);
				if (query.ordered) {
					const key = query.ordered;
					rows = [...rows].sort((a, b) => a[key] - b[key]);
				}
				if (query.limit !== undefined) rows = rows.slice(0, query.limit);
				return rows;
			};
			const builder: any = {
				select(columns: string) {
					query.columns = columns;
					return builder;
				},
				eq(key: string, value: unknown) {
					query.eq[key] = value;
					return builder;
				},
				order(key: string) {
					query.ordered = key;
					return builder;
				},
				limit(count: number) {
					query.limit = count;
					return builder;
				},
				async maybeSingle() {
					query.single = true;
					return { data: run()[0] ?? null, error: null };
				},
				then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
					return Promise.resolve({ data: run(), error: null }).then(resolve, reject);
				}
			};
			return builder;
		}
	};
	return { client, queries };
}

function context(
	overrides: Partial<AgenticChatSharedReadContextV1> = {},
	data: Record<string, Row[]> = store()
) {
	const fake = fakeClient(data);
	const ctx = {
		client: fake.client,
		access: {},
		userId: USER,
		timezone: null,
		chatSessionId: CHAT,
		...overrides
	} as unknown as AgenticChatSharedReadContextV1;
	return { ctx, queries: fake.queries };
}

async function read(
	args: Record<string, unknown>,
	overrides: Partial<AgenticChatSharedReadContextV1> = {}
) {
	const { ctx, queries } = context(overrides);
	const result = await readSavedText(ctx, args as never);
	return { result, queries };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('read_saved_text definition', () => {
	it('uses the shared tool name and takes a short ref, a part, words or an offset', () => {
		expect(SAVED_TEXT_TOOL_NAMES).toEqual([READ_SAVED_TEXT_TOOL_NAME]);
		const definition = SAVED_TEXT_TOOL_DEFINITIONS[0]!;
		expect(definition.function.name).toBe(READ_SAVED_TEXT_TOOL_NAME);
		expect(definition.function.parameters.required).toEqual(['ref']);
		expect(Object.keys(definition.function.parameters.properties ?? {}).sort()).toEqual([
			'find',
			'offset',
			'part',
			'ref'
		]);
		expect(definition.function.description).not.toContain(String.fromCharCode(0x2014));
	});
});

describe('readSavedText reads', () => {
	it('returns a text under 12,000 characters whole, with the notice', async () => {
		const { result } = await read({ ref: 'S1' });
		expect(result).toMatchObject({
			found: true,
			ref: 'S1',
			label: 'Field notes for episode 3',
			kind: 'notes',
			source_kind: 'pasted_text',
			file_names: [],
			total_chars: SHORT.length,
			parts_total: 1,
			part: null,
			content: SHORT,
			offset: 0,
			truncated: false,
			next_offset: null,
			notice: SAVED_TEXT_USER_MATERIAL_NOTICE
		});
		expect(result.notice).toContain('they still apply');
	});

	it('reads a 30,000 character text from the start to the budget, then by part', async () => {
		const { result } = await read({ ref: 'S2' });
		const first = result.content as string;
		expect(result).toMatchObject({
			found: true,
			ref: 'S2',
			label: null,
			total_chars: 30_000,
			parts_total: 4,
			part: null,
			offset: 0,
			truncated: true,
			next_offset: first.length,
			notice: SAVED_TEXT_USER_MATERIAL_NOTICE
		});
		// Past the end of part 1: the first read ignores part lines.
		expect(first.length).toBeGreaterThan(11_000);
		expect(first.length).toBeLessThanOrEqual(12_000);
		expect(first).toBe(LONG.slice(0, first.length));
		expect(first.endsWith('\n')).toBe(true);
		expect(result.parts).toEqual([
			{ n: 1, title: 'Arrival', chars: 8_000 },
			{ n: 2, title: 'Tide records', chars: 8_000 },
			{ n: 3, title: 'Interviews', chars: 8_000 },
			{ n: 4, title: 'Open questions', chars: 6_000 }
		]);
		expect(result.message).toContain(`read_saved_text {"ref":"S2","offset":${first.length}}`);
		const next = (await read({ ref: 'S2', offset: result.next_offset })).result;
		expect(next.content).toBe(
			LONG.slice(first.length, first.length + (next.content as string).length)
		);
		expect(next.offset).toBe(first.length);

		const third = (await read({ ref: 'S2', part: 3 })).result;
		expect(third).toMatchObject({
			part: 3,
			content: LONG.slice(16_000, 24_000),
			offset: 16_000,
			truncated: false,
			notice: SAVED_TEXT_USER_MATERIAL_NOTICE
		});
		expect(third.message).toContain('"part":4');
		const last = (await read({ ref: 'S2', part: 4 })).result;
		expect(last.content).toBe(LONG.slice(24_000));
		expect(last.message).toContain('the end of the text');
	});

	it('cuts a part longer than the budget at a line end and continues from next_offset', async () => {
		const first = (await read({ ref: 'S3', part: 1 })).result;
		const content = first.content as string;
		expect(content.length).toBeLessThanOrEqual(12_000);
		expect(content.length).toBeGreaterThan(9_000);
		expect(content.endsWith('\n')).toBe(true);
		expect(first).toMatchObject({
			part: 1,
			offset: 0,
			truncated: true,
			next_offset: content.length
		});
		expect(first.message).toContain(`{"ref":"S3","part":1,"offset":${content.length}}`);

		const rest = (await read({ ref: 'S3', part: 1, offset: first.next_offset })).result;
		expect(rest).toMatchObject({
			part: 1,
			offset: content.length,
			content: CUT.slice(content.length, 15_000),
			truncated: false,
			next_offset: null
		});
		expect(rest.message).toContain('"part":2');
		expect(`${content}${rest.content}`).toBe(CUT.slice(0, 15_000));
	});

	it('continues from an offset alone, across parts', async () => {
		const { result } = await read({ ref: 'S2', offset: 25_000 });
		expect(result).toMatchObject({
			part: 4,
			offset: 25_000,
			content: LONG.slice(25_000),
			truncated: false,
			next_offset: null
		});
		const past = (await read({ ref: 'S2', offset: 90_000 })).result;
		expect(past.content).toBe('');
		expect(past.message).toContain('nothing is left');
	});

	it('names the parts that exist for an out-of-range part, and returns no text', async () => {
		const { result } = await read({ ref: 'S2', part: 7 });
		expect(result).toMatchObject({ found: true, ref: 'S2', part: 7, content: null });
		expect(result.message).toBe('There is no part 7. This text has parts 1 to 4.');
		expect(result.parts?.map((entry) => entry.n)).toEqual([1, 2, 3, 4]);
	});

	it('gives a first read the full budget when the text has many short parts', async () => {
		const data = store();
		data.chat_saved_texts[1]!.parts = Array.from({ length: 100 }, (_, index) => ({
			n: index + 1,
			start: index * 300,
			end: (index + 1) * 300,
			title: `Heading ${index + 1}`
		}));
		const { ctx } = context({}, data);
		const result = await readSavedText(ctx, { ref: 'S2' });
		expect((result.content as string).length).toBeGreaterThan(11_000);
		expect(result.parts_total).toBe(100);
		expect(result.parts).toHaveLength(40);
		expect(result.parts_omitted).toBe(60);
		expect(result.parts![0]).toEqual({ n: 1, title: 'Heading 1', chars: 300 });
		const jump = await readSavedText(ctx, { ref: 'S2', part: 50 });
		expect(jump.content).toBe(LONG.slice(14_700, 15_000));
	});

	it('rebuilds parts by size when the stored part list does not fit the message', async () => {
		const data = store();
		data.chat_saved_texts[1]!.parts = [{ n: 1, start: 0, end: 99_999, title: 'Broken' }];
		const { ctx } = context({}, data);
		const result = await readSavedText(ctx, { ref: 'S2', part: 1 });
		expect(result.parts_total).toBe(4);
		expect((result.content as string).length).toBeLessThanOrEqual(8_000);
		expect(LONG.startsWith(result.content as string)).toBe(true);
	});
});

describe('readSavedText find', () => {
	it('finds a phrase in any case and spacing, with its part and offset', async () => {
		const { result } = await read({ ref: 'S2', find: 'Breakwater   REPAIR estimate' });
		expect(result).toMatchObject({
			found: true,
			ref: 'S2',
			match: 'phrase',
			total_matches: 1,
			content: null,
			notice: SAVED_TEXT_USER_MATERIAL_NOTICE
		});
		const [passage] = result.passages!;
		expect(passage!.part).toBe(3);
		expect(passage!.text).toContain('The breakwater repair estimate came to 41,000 crowns.');
		expect(LONG.slice(passage!.offset, passage!.end_offset)).toBe(passage!.text);
		// Snapped to line ends.
		expect(LONG[passage!.offset - 1]).toBe('\n');
		expect(LONG[passage!.end_offset]).toBe('\n');
		expect(passage!.text.length).toBeGreaterThan(400);
		expect(passage!.text.length).toBeLessThan(1_100);
	});

	it('falls back to passages that hold all of the words', async () => {
		const { result } = await read({ ref: 'S2', find: 'lantern ledger' });
		expect(result).toMatchObject({ match: 'all_words', total_matches: 1 });
		expect(result.passages).toHaveLength(1);
		expect(result.passages![0]!.part).toBe(2);
		expect(result.passages![0]!.text).toContain('Mira kept the ledger by the lantern');
		expect(result.message).toContain('not in the text');
	});

	it('says so when nothing matches and points at reading by part', async () => {
		const { result } = await read({ ref: 'S2', find: 'submarine periscope' });
		expect(result).toMatchObject({ match: 'none', total_matches: 0, passages: [] });
		expect(result.message).toContain('plain text match');
		expect(result.message).toContain('read_saved_text {"ref":"S2","part":1}');
		expect(result.parts).toHaveLength(4);
	});

	it('refuses a find over 200 characters with a plain message and searches nothing', async () => {
		const { result } = await read({ ref: 'S2', find: 'gull '.repeat(41) });
		expect(result).toMatchObject({
			found: true,
			match: 'none',
			total_matches: 0,
			passages: []
		});
		expect(result.message).toContain('up to 200 characters');
		expect(result).not.toHaveProperty('notice');
	});

	it('keeps five passages inside the payload budget on a 100,000 character text', async () => {
		// A hard case for JSON size: two control characters (six JSON characters each), a
		// quote and a line break in every four characters, so passages snap and still must shrink.
		const dense = '\u0001\u0002"\n'.repeat(25_000);
		const hostile = Array.from({ length: 40 }, (_, index) => {
			const at = index * 2_500;
			return `${dense.slice(at, at + 2_493)}needle `;
		}).join('');
		const data = store();
		data.chat_messages[1]!.content = hostile;
		data.chat_saved_texts[1]!.parts = [{ n: 1, start: 0, end: hostile.length, title: 'Dense' }];
		const { ctx } = context({}, data);
		const result = await readSavedText(ctx, { ref: 'S2', find: 'needle' });
		expect(hostile.length).toBe(100_000);
		expect(result.total_matches).toBe(40);
		expect(result.passages).toHaveLength(5);
		for (const passage of result.passages!) {
			expect(passage.text.length).toBeLessThanOrEqual(SAVED_TEXT_FIND_PASSAGE_MAX_CHARS);
			expect(JSON.stringify(passage.text).length).toBeLessThanOrEqual(
				SAVED_TEXT_FIND_PASSAGE_MAX_SERIALIZED_CHARS
			);
			expect(passage.text).toContain('needle');
			expect(hostile.slice(passage.offset, passage.end_offset)).toBe(passage.text);
		}
		// The bound is what held them: unbounded, these passages would be about 2,400.
		expect(
			Math.max(...result.passages!.map((entry) => JSON.stringify(entry.text).length))
		).toBeGreaterThan(1_800);
		const payload = buildToolPayloadForModel(
			{
				id: 'call:read_saved_text',
				type: 'function',
				function: { name: 'read_saved_text', arguments: '{"ref":"S2","find":"needle"}' }
			},
			{ tool_call_id: 'call:read_saved_text', success: true, result },
			() => ({ args: {} })
		) as Record<string, any>;
		expect(JSON.stringify(payload).length).toBeLessThanOrEqual(16_000);
		expect(payload).not.toHaveProperty('payload_truncated');
		expect(payload.passages.map((entry: { text: string }) => entry.text)).toEqual(
			result.passages!.map((entry) => entry.text)
		);
	});

	it('returns at most 5 passages and counts every match', async () => {
		const { result } = await read({ ref: 'S2', find: 'gull' });
		expect(result.match).toBe('phrase');
		expect(result.total_matches).toBe(GULL_LINES.size);
		expect(result.passages).toHaveLength(SAVED_TEXT_FIND_MAX_PASSAGES);
		for (const passage of result.passages!) {
			expect(passage.text).toContain('A gull landed on the rail.');
			expect(LONG.slice(passage.offset, passage.end_offset)).toBe(passage.text);
		}
		expect(result.message).toContain('More passages exist');
	});
});

describe('readSavedText scoping', () => {
	const notFoundFor = async (ref: unknown) => (await read({ ref })).result;

	it('gives a malformed ref the same not-found answer as an unknown one', async () => {
		const unknown = await notFoundFor('S9');
		expect(unknown).toEqual({
			found: false,
			available_refs: ['S1', 'S2', 'S3'],
			message:
				'No saved text with that ref in this chat. Saved texts in this chat: S1, S2, S3. Use one of those refs.'
		});
		for (const ref of ['1', msgId(1), rowId(1), 'S0', '', 42]) {
			expect(await notFoundFor(ref), String(ref)).toEqual(unknown);
		}
	});

	it("never returns another person's or another chat's text", async () => {
		const unknown = await notFoundFor('S9');
		const otherUser = await notFoundFor('S4');
		const otherChat = await notFoundFor('S5');
		expect(otherUser).toEqual(unknown);
		expect(otherChat).toEqual(unknown);
		for (const result of [otherUser, otherChat]) {
			const serialized = JSON.stringify(result);
			expect(serialized).not.toContain('orchard');
			expect(serialized).not.toContain('lighthouse');
			expect(result).not.toHaveProperty('content');
		}
		// And from inside the other chat, this chat's texts are not there.
		const fromOtherChat = (await read({ ref: 'S1' }, { chatSessionId: OTHER_CHAT })).result;
		expect(fromOtherChat).toEqual({
			found: false,
			available_refs: ['S5'],
			message:
				'No saved text with that ref in this chat. Saved texts in this chat: S5. Use one of those refs.'
		});
	});

	it('filters every query on both this chat and this user', async () => {
		const all: Array<{ result: ReadSavedTextResultV1; queries: unknown[] }> = [];
		for (const args of [
			{ ref: 'S1' },
			{ ref: 'S2', part: 2 },
			{ ref: 'S2', find: 'gull' },
			{ ref: 'S4' },
			{ ref: 'S5' },
			{ ref: 'not a ref' }
		]) {
			all.push(await read(args));
		}
		const queries = all.flatMap((entry) => entry.queries) as Array<{
			table: string;
			eq: Record<string, unknown>;
		}>;
		expect(queries.length).toBeGreaterThan(6);
		for (const query of queries) {
			expect(['chat_saved_texts', 'chat_messages']).toContain(query.table);
			expect(query.eq.session_id, query.table).toBe(CHAT);
			expect(query.eq.user_id, query.table).toBe(USER);
		}
		const messageQueries = queries.filter((query) => query.table === 'chat_messages');
		expect(messageQueries.length).toBeGreaterThan(0);
		for (const query of messageQueries) expect(query.eq.id).toMatch(/^30000000-/);
	});

	it('says the tool is not available when the host gives no chat, and reads nothing', async () => {
		for (const overrides of [{ chatSessionId: undefined }, { chatSessionId: '  ' }]) {
			const { result, queries } = await read({ ref: 'S1' }, overrides);
			expect(result).toEqual({ found: false, message: SAVED_TEXT_UNAVAILABLE_MESSAGE });
			expect(queries).toEqual([]);
		}
	});

	it('fails in plain words, with no tool name or ref, when a load fails', async () => {
		const broken = {
			from() {
				const builder: any = {
					select: () => builder,
					eq: () => builder,
					order: () => builder,
					limit: () => builder,
					maybeSingle: async () => ({
						data: null,
						error: { message: 'connection reset' }
					}),
					then: (resolve: (value: unknown) => unknown) =>
						Promise.resolve({
							data: null,
							error: { message: 'connection reset' }
						}).then(resolve)
				};
				return builder;
			}
		};
		const ctx = {
			client: broken,
			access: {},
			userId: USER,
			timezone: null,
			chatSessionId: CHAT
		} as unknown as AgenticChatSharedReadContextV1;
		for (const ref of ['S1', 'not a ref']) {
			const failure = await readSavedText(ctx, { ref }).catch((error: Error) => error);
			expect(failure).toBeInstanceOf(Error);
			expect((failure as Error).message).toBe(SAVED_TEXT_LOAD_ERROR);
			expect(SAVED_TEXT_LOAD_ERROR).toBe('The saved text could not be loaded. Try again.');
		}
	});

	it('runs through the shared read dispatch', async () => {
		const { ctx } = context();
		const result = await executeAgenticChatSharedReadToolV1({
			toolName: 'read_saved_text',
			context: ctx,
			arguments: { ref: 'S1' }
		});
		expect(result).toMatchObject({ found: true, ref: 'S1', content: SHORT });
	});
});
