// apps/web/src/lib/services/agentic-chat-v2/saved-texts/saved-text-store.server.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	LABEL_CHAT_SAVED_TEXT_JOB_TYPE,
	chatSavedTextLabelDedupKey,
	type ChatSavedTextRowV1
} from '@buildos/shared-types';

const mocks = vi.hoisted(() => ({ addQueueJobWithPublicId: vi.fn() }));
vi.mock('$lib/server/queue-job-id', () => ({
	addQueueJobWithPublicId: mocks.addQueueJobWithPublicId
}));

import {
	loadChatSavedTexts,
	saveChatSavedText,
	scheduleMissingSavedTexts,
	scheduleSavedTextForAdmittedTurn
} from './saved-text-store.server';

const USER_ID = 'c1000000-0000-4000-8000-000000000001';
const SESSION_ID = 'c2000000-0000-4000-8000-000000000001';
const MESSAGE_ID = 'c3000000-0000-4000-8000-000000000001';
const PDF_ID = 'c5000000-0000-4000-8000-000000000001';
const OTHER_PDF_ID = 'c5000000-0000-4000-8000-000000000002';
const LONG = `Fictional notes on the Quillmere breakwater. ${'Block counts and tide tables. '.repeat(60)}`;

function row(overrides: Partial<ChatSavedTextRowV1> = {}): ChatSavedTextRowV1 {
	return {
		id: 'c4000000-0000-4000-8000-000000000001',
		created_at: '2026-12-15T12:00:00.000Z',
		session_id: SESSION_ID,
		user_id: USER_ID,
		message_id: MESSAGE_ID,
		ordinal: 1,
		source_kind: 'pasted_text',
		file_names: [],
		asset_id: null,
		char_count: LONG.length,
		content_sha256: 'f'.repeat(64),
		parts: [{ n: 1, start: 0, end: LONG.length, title: 'Fictional notes' }],
		label: null,
		contains: null,
		label_kind: null,
		label_status: 'pending',
		labelled_at: null,
		...overrides
	};
}

function client(rpcResult: { data: unknown; error: unknown } | Error) {
	return {
		rpc: vi.fn(async () => {
			if (rpcResult instanceof Error) throw rpcResult;
			return rpcResult;
		})
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.addQueueJobWithPublicId.mockResolvedValue({ queueJobId: 'job-1' });
});

describe('saveChatSavedText', () => {
	it('saves with parts cut from the stored text and queues the label while pending', async () => {
		const admin = client({ data: row(), error: null });
		const saved = await saveChatSavedText({
			adminClient: admin as never,
			userId: USER_ID,
			messageId: MESSAGE_ID,
			content: LONG
		});
		expect(saved?.id).toBe(row().id);
		expect(admin.rpc).toHaveBeenCalledWith('save_chat_saved_text_v1', {
			p_message_id: MESSAGE_ID,
			p_user_id: USER_ID,
			p_char_count: LONG.length,
			p_parts: [expect.objectContaining({ n: 1, start: 0, end: LONG.length })],
			p_source_kind: 'pasted_text',
			p_file_names: [],
			p_asset_id: null
		});
		expect(mocks.addQueueJobWithPublicId).toHaveBeenCalledWith(admin, {
			p_user_id: USER_ID,
			p_job_type: LABEL_CHAT_SAVED_TEXT_JOB_TYPE,
			p_metadata: { savedTextId: row().id, sessionId: SESSION_ID },
			p_priority: expect.any(Number),
			p_scheduled_for: expect.any(String),
			p_dedup_key: chatSavedTextLabelDedupKey(row().id)
		});
	});

	it('passes an attached file source, its names, and the PDF file id to the database', async () => {
		const admin = client({ data: row(), error: null });
		await saveChatSavedText({
			adminClient: admin as never,
			userId: USER_ID,
			messageId: MESSAGE_ID,
			content: LONG,
			sourceKind: 'attached_file',
			fileNames: ['breakwater-survey.pdf'],
			assetId: PDF_ID
		});
		expect(admin.rpc).toHaveBeenCalledWith(
			'save_chat_saved_text_v1',
			expect.objectContaining({
				p_source_kind: 'attached_file',
				p_file_names: ['breakwater-survey.pdf'],
				p_asset_id: PDF_ID
			})
		);
	});

	it('does not queue a label for a row that already has one', async () => {
		const admin = client({
			data: row({ label_status: 'labelled', label: 'Field notes' }),
			error: null
		});
		await saveChatSavedText({
			adminClient: admin as never,
			userId: USER_ID,
			messageId: MESSAGE_ID,
			content: LONG
		});
		expect(mocks.addQueueJobWithPublicId).not.toHaveBeenCalled();
	});

	it('does nothing under 1,500 characters', async () => {
		const admin = client({ data: row(), error: null });
		await expect(
			saveChatSavedText({
				adminClient: admin as never,
				userId: USER_ID,
				messageId: MESSAGE_ID,
				content: 'a'.repeat(1_499)
			})
		).resolves.toBeNull();
		expect(admin.rpc).not.toHaveBeenCalled();
	});

	it.each([
		['returns an error', { data: null, error: { message: 'message belongs to another user' } }],
		['throws', new Error('network down')],
		['returns no row', { data: null, error: null }]
	] as const)('never throws when the save %s', async (_name, result) => {
		const admin = client(result);
		await expect(
			saveChatSavedText({
				adminClient: admin as never,
				userId: USER_ID,
				messageId: MESSAGE_ID,
				content: LONG
			})
		).resolves.toBeNull();
		expect(mocks.addQueueJobWithPublicId).not.toHaveBeenCalled();
	});

	it('keeps the saved row when queueing the label fails', async () => {
		mocks.addQueueJobWithPublicId.mockRejectedValueOnce(new Error('queue down'));
		await expect(
			saveChatSavedText({
				adminClient: client({ data: row(), error: null }) as never,
				userId: USER_ID,
				messageId: MESSAGE_ID,
				content: LONG
			})
		).resolves.toMatchObject({ id: row().id });
	});
});

describe('scheduleSavedTextForAdmittedTurn', () => {
	function run(overrides: Partial<Parameters<typeof scheduleSavedTextForAdmittedTurn>[0]> = {}) {
		const schedule = vi.fn();
		const save = vi.fn(async () => null);
		const scheduled = scheduleSavedTextForAdmittedTurn({
			outcome: 'newly_admitted',
			adminClient: {} as never,
			userId: USER_ID,
			userMessageId: MESSAGE_ID,
			storedContent: LONG,
			schedule,
			save,
			...overrides
		});
		return { scheduled, schedule, save };
	}

	it('schedules a save after the response for a long message on a newly admitted turn', () => {
		const { scheduled, schedule, save } = run();
		expect(scheduled).toBe(true);
		expect(schedule).toHaveBeenCalledOnce();
		expect(schedule).toHaveBeenCalledWith(expect.any(Promise), 'agentic chat saved text save');
		expect(save).toHaveBeenCalledWith({
			adminClient: {},
			userId: USER_ID,
			messageId: MESSAGE_ID,
			content: LONG,
			sourceKind: 'pasted_text',
			fileNames: [],
			assetId: null
		});
	});

	it('records attached files, in order, with the first PDF file id', () => {
		const { save } = run({
			storedMetadata: {
				client_turn_id: 'turn-1',
				attached_files: [
					{ name: 'crew-roster.csv', kind: 'document' },
					{ name: 'breakwater-survey.pdf', kind: 'pdf', asset_id: PDF_ID },
					{ name: 'tide-tables.pdf', kind: 'pdf', asset_id: OTHER_PDF_ID }
				]
			}
		});
		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				sourceKind: 'attached_file',
				fileNames: ['crew-roster.csv', 'breakwater-survey.pdf', 'tide-tables.pdf'],
				assetId: PDF_ID
			})
		);
	});

	it('records pasted text when the message has no attached files', () => {
		const { save } = run({ storedMetadata: { client_turn_id: 'turn-1' } });
		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({ sourceKind: 'pasted_text', fileNames: [], assetId: null })
		);
	});

	it.each([
		['the turn was a duplicate', { outcome: 'matching_duplicate' }],
		['the turn was refused', { outcome: 'rate_limited' }],
		['the message is under 1,500 characters', { storedContent: 'a'.repeat(1_499) }],
		['there is no message id', { userMessageId: null }]
	] as const)('does nothing when %s', (_name, overrides) => {
		const { scheduled, schedule, save } = run(overrides);
		expect(scheduled).toBe(false);
		expect(schedule).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
	});
});

describe('scheduleMissingSavedTexts', () => {
	it('saves only long user messages that have no row yet', () => {
		const schedule = vi.fn();
		const save = vi.fn(async () => null);
		const ids = scheduleMissingSavedTexts({
			adminClient: {} as never,
			userId: USER_ID,
			messages: [
				{ id: 'm1', role: 'user', content: LONG },
				{ id: 'm2', role: 'assistant', content: LONG },
				{ id: 'm3', role: 'user', content: 'short' },
				{ id: MESSAGE_ID, role: 'user', content: LONG }
			],
			savedTexts: [row({ label_status: 'labelled' })],
			schedule,
			save
		});
		expect(ids).toEqual(['m1']);
		expect(schedule).toHaveBeenCalledWith(
			expect.any(Promise),
			'agentic chat saved text self-heal'
		);
		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({ messageId: 'm1', content: LONG, userId: USER_ID })
		);
	});

	function heal(metadata: unknown) {
		const save = vi.fn(async () => null);
		scheduleMissingSavedTexts({
			adminClient: {} as never,
			userId: USER_ID,
			messages: [{ id: 'm1', role: 'user', content: LONG, metadata }],
			savedTexts: [],
			schedule: vi.fn(),
			save
		});
		return save;
	}

	describe('a label that stayed pending', () => {
		const SAVED_AT = Date.parse('2026-12-15T12:00:00.000Z');

		function retry(rows: ChatSavedTextRowV1[], nowMs: number) {
			const schedule = vi.fn();
			const enqueueLabel = vi.fn(async () => undefined);
			const save = vi.fn(async () => null);
			scheduleMissingSavedTexts({
				adminClient: {} as never,
				userId: USER_ID,
				messages: [{ id: MESSAGE_ID, role: 'user', content: LONG }],
				savedTexts: rows,
				schedule,
				save,
				enqueueLabel,
				nowMs
			});
			return { schedule, enqueueLabel, save };
		}

		it('queues the label job again once the row is three minutes old', () => {
			const { schedule, enqueueLabel, save } = retry([row()], SAVED_AT + 3 * 60_000);
			expect(enqueueLabel).toHaveBeenCalledOnce();
			expect(enqueueLabel).toHaveBeenCalledWith({
				adminClient: {},
				userId: USER_ID,
				row: expect.objectContaining({ id: row().id, session_id: SESSION_ID })
			});
			expect(schedule).toHaveBeenCalledWith(
				expect.any(Promise),
				'agentic chat saved text label retry'
			);
			// The row exists, so the message is not saved again.
			expect(save).not.toHaveBeenCalled();
		});

		it.each([
			['pending and fresh', row(), SAVED_AT + 3 * 60_000 - 1],
			['failed', row({ label_status: 'failed' }), SAVED_AT + 60 * 60_000],
			['labelled', row({ label_status: 'labelled', label: 'Notes' }), SAVED_AT + 60 * 60_000]
		] as const)('does not queue it when %s', (_name, savedRow, nowMs) => {
			const { schedule, enqueueLabel } = retry([savedRow], nowMs);
			expect(enqueueLabel).not.toHaveBeenCalled();
			expect(schedule).not.toHaveBeenCalled();
		});

		it('never throws when queueing again fails', async () => {
			const schedule = vi.fn();
			scheduleMissingSavedTexts({
				adminClient: {} as never,
				userId: USER_ID,
				messages: [],
				savedTexts: [row()],
				schedule,
				enqueueLabel: vi.fn(async () => {
					throw new Error('queue down');
				}),
				nowMs: SAVED_AT + 10 * 60_000
			});
			await expect(schedule.mock.calls[0]![0]).resolves.toBeUndefined();
		});
	});

	it('reads the attached files back from the stored message metadata', () => {
		const save = heal({
			attached_files: [{ name: 'breakwater-survey.pdf', kind: 'pdf', asset_id: PDF_ID }]
		});
		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				messageId: 'm1',
				sourceKind: 'attached_file',
				fileNames: ['breakwater-survey.pdf'],
				assetId: PDF_ID
			})
		);
	});

	it.each([
		['no metadata', null],
		['a list that is not a list', { attached_files: 'crew-roster.csv' }],
		['an empty list', { attached_files: [] }],
		['an unknown kind', { attached_files: [{ name: 'map.png', kind: 'image' }] }],
		['an empty name', { attached_files: [{ name: '', kind: 'document' }] }],
		[
			'a file id that is not an id',
			{ attached_files: [{ name: 'survey.pdf', kind: 'pdf', asset_id: 'not-an-id' }] }
		],
		[
			'eleven entries',
			{
				attached_files: Array.from({ length: 11 }, (_, i) => ({
					name: `file-${i}.csv`,
					kind: 'document'
				}))
			}
		]
	] as const)('falls back to pasted text for %s', (_name, metadata) => {
		expect(heal(metadata)).toHaveBeenCalledWith(
			expect.objectContaining({ sourceKind: 'pasted_text', fileNames: [], assetId: null })
		);
	});
});

describe('loadChatSavedTexts', () => {
	function readClient(result: { data: unknown; error: unknown }) {
		const calls: unknown[][] = [];
		const builder: Record<string, unknown> = {
			select: (...args: unknown[]) => (calls.push(['select', ...args]), builder),
			eq: (...args: unknown[]) => (calls.push(['eq', ...args]), builder),
			order: async (...args: unknown[]) => (calls.push(['order', ...args]), result)
		};
		return { client: { from: vi.fn(() => builder) }, calls };
	}

	it('reads one chat for one user, oldest first', async () => {
		const read = readClient({ data: [row()], error: null });
		await expect(
			loadChatSavedTexts(read.client as never, SESSION_ID, USER_ID)
		).resolves.toEqual([row()]);
		expect(read.client.from).toHaveBeenCalledWith('chat_saved_texts');
		expect(read.calls).toEqual([
			['select', '*'],
			['eq', 'session_id', SESSION_ID],
			['eq', 'user_id', USER_ID],
			['order', 'ordinal', { ascending: true }]
		]);
	});

	it('fails closed to an empty list', async () => {
		const read = readClient({ data: null, error: { message: 'relation does not exist' } });
		await expect(
			loadChatSavedTexts(read.client as never, SESSION_ID, USER_ID)
		).resolves.toEqual([]);
	});
});
