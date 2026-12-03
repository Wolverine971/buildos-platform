// apps/web/src/routes/api/knowledge/tidy/apply/server.test.ts
//
// POST /api/knowledge/tidy/apply and POST /api/knowledge/tidy/:batch/undo (tasker 174).
//   failure                                              trigger
//   someone signed out changes a graph                   no session
//   a malformed batch reaches the database               bad ids, nothing to apply
//   a stale screen applies to entries that moved on      the store refuses: 400 with its words
//   a merged card keeps tags on half its name            tags are widened for every kept card
//   undo of someone else's or a finished batch           404 / 400
import { beforeEach, describe, expect, it, vi } from 'vitest';

const applyTidy = vi.fn();
const undoTidy = vi.fn();
const widenTagsToName = vi.fn();
vi.mock('@buildos/shared-agent-ops/knowledge', async () => {
	const tidy = await vi.importActual<
		typeof import('../../../../../../../../packages/shared-agent-ops/src/knowledge/tidy')
	>('../../../../../../../../packages/shared-agent-ops/src/knowledge/tidy');
	const store = await vi.importActual<
		typeof import('../../../../../../../../packages/shared-agent-ops/src/knowledge/tidy-store')
	>('../../../../../../../../packages/shared-agent-ops/src/knowledge/tidy-store');
	return {
		TidyInputError: tidy.TidyInputError,
		parseTidyApplyInput: tidy.parseTidyApplyInput,
		TidyStoreError: store.TidyStoreError,
		applyTidy: (...args: unknown[]) => applyTidy(...args),
		undoTidy: (...args: unknown[]) => undoTidy(...args)
	};
});
vi.mock('$lib/server/knowledge/knowledge.server', () => ({
	knowledgeDb: () => ({ db: true }),
	knowledgeStoreFor: () => ({ store: true }),
	knowledgeErrorResponse: (_error: unknown, fallback: string) =>
		new Response(JSON.stringify({ error: fallback }), { status: 500 }),
	UUID_PATTERN: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
}));
vi.mock('$lib/server/knowledge/tag-widening.server', () => ({
	widenTagsToName: (...args: unknown[]) => widenTagsToName(...args)
}));

import { TidyStoreError } from '@buildos/shared-agent-ops/knowledge';
import { POST as apply } from './+server';
import { POST as undo } from '../[batch]/undo/+server';

const USER = '11111111-1111-4111-8111-111111111111';
const A = '44444444-4444-4444-8444-444444444444';
const B = '55555555-5555-4555-8555-555555555555';
const BATCH = '66666666-6666-4666-8666-666666666666';
const session = (user: { id: string } | null) => ({
	safeGetSession: async () => ({ user }),
	supabase: {}
});

async function post(body: unknown, user: { id: string } | null = { id: USER }) {
	const request = new Request('https://build-os.com/api/knowledge/tidy/apply', {
		method: 'POST',
		body: typeof body === 'string' ? body : JSON.stringify(body)
	});
	const response = await apply({ request, locals: session(user) } as any);
	return { status: response.status, body: await response.json() };
}

beforeEach(() => {
	applyTidy.mockReset();
	undoTidy.mockReset();
	widenTagsToName.mockReset();
	widenTagsToName.mockResolvedValue({ widened: 0, records: 0 });
});

describe('POST /api/knowledge/tidy/apply', () => {
	it('needs a session', async () => {
		expect((await post({}, null)).status).toBe(401);
		expect(applyTidy).not.toHaveBeenCalled();
	});

	it('refuses a malformed batch before the database sees it', async () => {
		expect((await post('{not json')).status).toBe(400);
		expect((await post({ entity_id: A })).status).toBe(400);
		expect((await post({ entity_id: A, hide: ['nope'] })).status).toBe(400);
		expect(applyTidy).not.toHaveBeenCalled();
	});

	it('applies as the signed-in person and widens tags on every card that took others in', async () => {
		applyTidy.mockResolvedValue({
			batch_id: BATCH,
			undoable: true,
			merged: 1,
			kept_ids: [A],
			problems: []
		});
		const { status, body } = await post({
			entity_id: A,
			merges: [{ keep_id: A, ids: [B], name: 'Marine Corps' }]
		});
		expect(status).toBe(200);
		expect(body.data.batch_id).toBe(BATCH);
		expect(applyTidy).toHaveBeenCalledWith(expect.objectContaining({ userId: USER }), {
			entity_id: A,
			merges: [{ keep_id: A, ids: [B], name: 'Marine Corps' }],
			file: [],
			rename: [],
			hide: []
		});
		expect(widenTagsToName).toHaveBeenCalledWith({ db: true }, USER, A);
	});

	it('a failed tag widening never fails the batch', async () => {
		applyTidy.mockResolvedValue({
			batch_id: BATCH,
			undoable: true,
			merged: 1,
			kept_ids: [A],
			problems: []
		});
		widenTagsToName.mockRejectedValue(new Error('boom'));
		expect((await post({ entity_id: A, hide: [B] })).status).toBe(200);
	});

	it('tells a stale screen why in plain words', async () => {
		applyTidy.mockRejectedValue(new TidyStoreError('Run Tidy up again.', 'INVALID'));
		const { status, body } = await post({ entity_id: A, hide: [B] });
		expect(status).toBe(400);
		expect(JSON.stringify(body)).toContain('Run Tidy up again.');
	});
});

describe('POST /api/knowledge/tidy/:batch/undo', () => {
	const send = async (batch: string, user: { id: string } | null = { id: USER }) => {
		const response = await undo({ params: { batch }, locals: session(user) } as any);
		return { status: response.status, body: await response.json() };
	};

	it('needs a session and a real id', async () => {
		expect((await send(BATCH, null)).status).toBe(401);
		expect((await send('last')).status).toBe(400);
		expect(undoTidy).not.toHaveBeenCalled();
	});

	it('undoes the batch as the signed-in person', async () => {
		undoTidy.mockResolvedValue({ undone: true, unmerged: 1, problems: [] });
		const { status, body } = await send(BATCH);
		expect(status).toBe(200);
		expect(body.data.unmerged).toBe(1);
		expect(undoTidy).toHaveBeenCalledWith(expect.objectContaining({ userId: USER }), BATCH);
	});

	it('answers 404 for a batch that is not theirs and 400 for one already undone', async () => {
		undoTidy.mockRejectedValueOnce(new TidyStoreError('not found', 'NOT_FOUND'));
		expect((await send(BATCH)).status).toBe(404);
		undoTidy.mockRejectedValueOnce(
			new TidyStoreError('That tidy-up was already undone.', 'INVALID')
		);
		const { status, body } = await send(BATCH);
		expect(status).toBe(400);
		expect(JSON.stringify(body)).toContain('already undone');
	});
});
