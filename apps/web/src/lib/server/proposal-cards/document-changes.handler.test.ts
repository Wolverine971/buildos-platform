// apps/web/src/lib/server/proposal-cards/document-changes.handler.test.ts
//
// The document changes card's click and Undo, run through the real card service over an
// in-memory set of documents.
//
// What these catch: a person's edit being overwritten by a draft made before it, one failed
// document sinking the rest, an unticked document being saved anyway, a click naming a
// document that is not on the card, a read-only member changing text, a double click saving
// twice, and Undo throwing away something written after the save.
import { describe, expect, it, vi } from 'vitest';
import {
	documentChangeBodyHash,
	documentChangesDigest,
	type DocumentChangeDetailsV1,
	type DocumentChangeRowV1,
	type DocumentChangesProposalPayloadV1,
	type DocumentChangesReceiptV1,
	type DocumentChangesUndoReceiptV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import type {
	DocumentChangesStore,
	DocumentWriteOutcome,
	StoredDocument
} from './document-changes.store';
import {
	resolveProposalCard,
	undoProposalCard,
	type ProposalCardDeps
} from './proposal-card.service';
import { IDS, NOW, cardRow, fakeDb, id, turnRow } from './proposal-card.test-helpers';

const PROJECT = id(50);
const FOLDER = id(100);
const SAM = id(101);
const JO = id(102);
const LEE = id(103);
const RESEARCH = id(200);
const AT = '2026-10-17T11:00:00.000Z';

const SAM_BEFORE = '# Sam\n\n1. Where did you grow up?\n2. Award name?';
const SAM_AFTER = '# Sam\n\n1. Award name?';
const JO_BEFORE = '# Jo\n\n1. Hometown?';
const JO_AFTER = '# Jo\n\nNothing open.';
const KIM_AFTER = '# Kim\n\n1. Exact service dates?';

const LEE_BODY = '# Lee';
const hash = documentChangeBodyHash;

const row = (
	over: Partial<DocumentChangeRowV1> & Pick<DocumentChangeRowV1, 'key' | 'action'>
): DocumentChangeRowV1 => ({
	document_id: over.action === 'create' ? null : over.key,
	title: 'Untitled',
	new_title: null,
	parent_id: null,
	base_updated_at: over.action === 'create' ? null : AT,
	before_hash: null,
	after_hash: null,
	summary: 'changed',
	unsure: [],
	sources: [{ id: RESEARCH, title: 'Research' }],
	...over
});
const payload = (): DocumentChangesProposalPayloadV1 => ({
	version: 1,
	project: { id: PROJECT, name: 'Content ops' },
	goal: 'Keep only what the research has not answered.',
	rows: [
		row({
			key: SAM,
			action: 'rewrite',
			title: 'Sam sheet',
			before_hash: hash(SAM_BEFORE),
			after_hash: hash(SAM_AFTER)
		}),
		row({
			key: JO,
			action: 'rewrite',
			title: 'Jo sheet',
			new_title: 'Jo Park sheet',
			before_hash: hash(JO_BEFORE),
			after_hash: hash(JO_AFTER)
		}),
		row({
			key: 'new-3',
			action: 'create',
			title: 'Kim sheet',
			parent_id: FOLDER,
			after_hash: hash(KIM_AFTER)
		}),
		row({
			key: LEE,
			action: 'archive',
			title: 'Lee sheet',
			before_hash: hash(LEE_BODY),
			sources: []
		})
	],
	failed: [],
	note: null
});
/** The text stored beside the card. */
const details = (): DocumentChangeDetailsV1 => ({
	[SAM]: { before: SAM_BEFORE, after: SAM_AFTER, kept: [], removed: [], unsure: [] },
	[JO]: { before: JO_BEFORE, after: JO_AFTER, kept: [], removed: [], unsure: [] },
	'new-3': { before: null, after: KIM_AFTER, kept: [], removed: [], unsure: [] }
});
const toolArgs = () => ({
	project_id: PROJECT,
	goal: 'Keep only what the research has not answered.',
	changes: [
		{ action: 'rewrite', document_id: SAM, source_document_ids: [RESEARCH] },
		{
			action: 'rewrite',
			document_id: JO,
			title: 'Jo Park sheet',
			source_document_ids: [RESEARCH]
		},
		{
			action: 'create',
			title: 'Kim sheet',
			parent_id: FOLDER,
			source_document_ids: [RESEARCH]
		},
		{ action: 'archive', document_id: LEE }
	]
});

/** Documents in memory with a version that moves on every write, like the real table. */
class MemoryDocuments implements DocumentChangesStore {
	docs = new Map<string, StoredDocument>();
	parents = new Map<string, string | null>();
	/** Where a document sits in the tree (only tracked for the one this card archives). */
	places = new Map<string, { parentId: string | null; position: number }>();
	calls: string[] = [];
	refuse: 'forbidden' | null = null;
	failOn = new Set<string>();
	private tick = 0;
	private created = 0;

	constructor() {
		this.put(FOLDER, 'Question sheets', '');
		this.put(SAM, 'Sam sheet', SAM_BEFORE);
		this.put(JO, 'Jo sheet', JO_BEFORE);
		this.put(LEE, 'Lee sheet', LEE_BODY, 'ready');
		this.places.set(LEE, { parentId: FOLDER, position: 2 });
	}

	private stamp() {
		this.tick += 1;
		return new Date(Date.parse(AT) + this.tick * 1000).toISOString();
	}
	put(docId: string, title: string, body: string, state = 'draft') {
		this.docs.set(docId, {
			id: docId,
			title,
			body,
			updated_at: this.stamp(),
			archived: false,
			state_key: state
		});
	}
	/** Someone else edits the document. */
	edit(docId: string, patch: Partial<StoredDocument>) {
		this.docs.set(docId, { ...this.docs.get(docId)!, ...patch, updated_at: this.stamp() });
	}
	/** A background job touches the row without changing its text. */
	touch(docId: string) {
		this.edit(docId, {});
	}
	private gate(docId: string, expectedUpdatedAt: string): DocumentWriteOutcome | StoredDocument {
		if (this.refuse) return { status: this.refuse };
		if (this.failOn.has(docId)) return { status: 'failed' };
		const doc = this.docs.get(docId);
		if (!doc || doc.updated_at !== expectedUpdatedAt) return { status: 'changed' };
		return doc;
	}

	async load(_projectId: string, ids: readonly string[]) {
		this.calls.push('load');
		return new Map(
			[...this.docs].filter(([docId]) => ids.includes(docId)).map(([k, v]) => [k, { ...v }])
		);
	}
	async rewrite(
		input: Parameters<DocumentChangesStore['rewrite']>[0]
	): Promise<DocumentWriteOutcome> {
		this.calls.push(`rewrite:${input.documentId}`);
		const doc = this.gate(input.documentId, input.expectedUpdatedAt);
		if ('status' in doc) return doc;
		this.edit(doc.id, {
			...(input.content !== null ? { body: input.content } : {}),
			...(input.title !== null ? { title: input.title } : {})
		});
		return { status: 'ok', documentId: doc.id };
	}
	async create(
		input: Parameters<DocumentChangesStore['create']>[0]
	): Promise<DocumentWriteOutcome> {
		this.calls.push(`create:${input.title}`);
		if (this.refuse) return { status: this.refuse };
		if (this.failOn.has(input.title)) return { status: 'failed' };
		this.created += 1;
		const docId = id(900 + this.created);
		this.put(docId, input.title, input.content);
		this.parents.set(docId, input.parentId);
		return { status: 'ok', documentId: docId };
	}
	async archive(
		input: Parameters<DocumentChangesStore['archive']>[0]
	): Promise<DocumentWriteOutcome> {
		this.calls.push(`archive:${input.documentId}`);
		const doc = this.gate(input.documentId, input.expectedUpdatedAt);
		if ('status' in doc) return doc;
		this.edit(doc.id, { archived: true, state_key: 'archived' });
		// Archiving takes a document out of its folder; the store reports where it sat.
		const placement = this.places.get(doc.id) ?? null;
		this.places.delete(doc.id);
		return { status: 'ok', documentId: doc.id, placement };
	}
	async restore(
		input: Parameters<DocumentChangesStore['restore']>[0]
	): Promise<DocumentWriteOutcome> {
		this.calls.push(`restore:${input.documentId}`);
		const doc = this.gate(input.documentId, input.expectedUpdatedAt);
		if ('status' in doc) return doc;
		this.edit(doc.id, { archived: false, state_key: input.restoreState });
		if (input.placement) this.places.set(doc.id, input.placement);
		return { status: 'ok', documentId: doc.id };
	}
}

function fixture(options: { details?: unknown } = {}) {
	const store = new MemoryDocuments();
	const card = payload();
	const admin = fakeDb({
		chat_tool_executions: [
			cardRow({
				kind: 'document_changes',
				toolName: 'propose_document_changes',
				payload: card,
				arguments: toolArgs(),
				// The text rides beside the card on the stored row, as the worker stores it.
				extra: { card_details: 'details' in options ? options.details : details() }
			})
		],
		chat_turn_runs: [turnRow()],
		chat_turn_effects: []
	});
	const deps: Partial<ProposalCardDeps> = {
		documentChangesStore: () => store,
		sleep: vi.fn(async () => {}),
		now: () => NOW
	};
	const base = {
		cardId: IDS.CARD,
		sessionId: IDS.SESSION,
		userId: IDS.USER,
		userClient: fakeDb({}).client,
		admin: admin.client,
		deps
	};
	const seen = documentChangesDigest(card);
	return {
		store,
		card,
		base,
		seen,
		effects: () => admin.tables.chat_turn_effects!,
		apply: (skipKeys: string[] = [], seenDigest: string | null = seen) =>
			resolveProposalCard({ ...base, choice: 'apply', seenDigest, skipKeys }),
		undo: () => undoProposalCard({ ...base })
	};
}

const statuses = (receipt: unknown) =>
	Object.fromEntries(
		(receipt as DocumentChangesReceiptV1).rows.map((entry) => [entry.key, entry.status])
	);
const undoStatuses = (receipt: unknown) =>
	Object.fromEntries(
		(receipt as DocumentChangesUndoReceiptV1).rows.map((entry) => [entry.key, entry.status])
	);

describe('document changes card: saving', () => {
	it('saves every draft, each on its own document', async () => {
		const f = fixture();
		const result = await f.apply();
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.resolution.outcome).toBe('applied');
		expect(statuses(result.resolution.receipt)).toEqual({
			[SAM]: 'saved',
			[JO]: 'saved',
			'new-3': 'saved',
			[LEE]: 'saved'
		});
		expect(f.store.docs.get(SAM)!.body).toBe(SAM_AFTER);
		expect(f.store.docs.get(JO)).toMatchObject({ body: JO_AFTER, title: 'Jo Park sheet' });
		expect(f.store.docs.get(LEE)!.archived).toBe(true);
		const kim = [...f.store.docs.values()].find((doc) => doc.title === 'Kim sheet')!;
		expect(kim.body).toBe(KIM_AFTER);
		expect(f.store.parents.get(kim.id)).toBe(FOLDER);
		expect(result.description.text).toBe('Saved 4 documents.');

		const receipt = result.resolution.receipt as DocumentChangesReceiptV1;
		const sam = receipt.rows.find((entry) => entry.key === SAM)!;
		expect(sam.body_hash).toBe(documentChangeBodyHash(SAM_AFTER));
		expect(receipt.rows.find((entry) => entry.key === 'new-3')!.document_id).toBe(kim.id);
		expect(receipt.rows.find((entry) => entry.key === LEE)).toMatchObject({
			restore_state: 'ready',
			restore_parent_id: FOLDER,
			restore_position: 2
		});
	});

	it('leaves alone a document someone edited after the draft was made, and saves the rest', async () => {
		const f = fixture();
		f.store.edit(SAM, { body: `${SAM_BEFORE}\n3. A question Sam added himself?` });
		const result = await f.apply();
		expect(result.ok && result.resolution.outcome).toBe('applied');
		if (!result.ok) return;
		expect(statuses(result.resolution.receipt)[SAM]).toBe('changed');
		expect(f.store.docs.get(SAM)!.body).toContain('A question Sam added himself');
		expect(f.store.calls).not.toContain(`rewrite:${SAM}`);
		expect(f.store.docs.get(JO)!.body).toBe(JO_AFTER);
		expect(result.description.text).toBe(
			'Saved 3 documents. 1 document was left alone because it changed after the drafts were made.'
		);
	});

	it('does not treat a background touch of the row as a change', async () => {
		const f = fixture();
		f.store.touch(SAM);
		const result = await f.apply();
		expect(result.ok && statuses(result.resolution.receipt)[SAM]).toBe('saved');
		expect(f.store.docs.get(SAM)!.body).toBe(SAM_AFTER);
	});

	it('leaves alone a rewrite whose document was renamed in the meantime', async () => {
		const f = fixture();
		f.store.edit(JO, { title: 'Jo (do not touch)' });
		const result = await f.apply();
		expect(result.ok && statuses(result.resolution.receipt)[JO]).toBe('changed');
		expect(f.store.docs.get(JO)!.body).toBe(JO_BEFORE);
	});

	it('leaves alone a document to archive that someone edited after the card was made', async () => {
		const f = fixture();
		f.store.edit(LEE, { body: `${LEE_BODY}\n\nActually, keep this one.` });
		const result = await f.apply();
		expect(result.ok && statuses(result.resolution.receipt)[LEE]).toBe('changed');
		expect(f.store.docs.get(LEE)!.archived).toBe(false);
		expect(f.store.calls).not.toContain(`archive:${LEE}`);
	});

	it.each([
		['is missing', undefined],
		[
			'was cut short',
			{ ...details(), [SAM]: { ...details()[SAM]!, after: SAM_AFTER.slice(0, 8) } }
		],
		[
			'is not the text the card shows',
			{
				...details(),
				[JO]: { ...details()[JO]!, after: `${JO_AFTER}\n\nAnd one more line.` }
			}
		]
	])('saves nothing when the stored text %s', async (_label, stored) => {
		const f = fixture({ details: stored });
		const result = await f.apply();
		expect(result).toMatchObject({ ok: false, status: 409, code: 'CARD_INCOMPLETE' });
		expect(f.store.calls.filter((call) => call !== 'load')).toEqual([]);
		expect(f.effects()).toHaveLength(0);
		expect(f.store.docs.get(SAM)!.body).toBe(SAM_BEFORE);
	});

	it('saves only what is ticked', async () => {
		const f = fixture();
		const result = await f.apply([JO, 'new-3']);
		expect(result.ok && statuses(result.resolution.receipt)).toEqual({
			[SAM]: 'saved',
			[JO]: 'skipped',
			'new-3': 'skipped',
			[LEE]: 'saved'
		});
		expect(f.store.docs.get(JO)!.body).toBe(JO_BEFORE);
		expect([...f.store.docs.values()].some((doc) => doc.title === 'Kim sheet')).toBe(false);
	});

	it('refuses a click that names a document not on the card, or leaves nothing ticked', async () => {
		const f = fixture();
		const stranger = await f.apply([id(777)]);
		expect(stranger).toMatchObject({ ok: false, code: 'INVALID_CHOICE' });
		const nothing = await f.apply([SAM, JO, 'new-3', LEE]);
		expect(nothing).toMatchObject({ ok: false, code: 'INVALID_CHOICE' });
		expect(f.store.calls.filter((call) => call !== 'load')).toEqual([]);
		expect(f.effects()).toHaveLength(0);
	});

	it('needs the digest of exactly this card', async () => {
		const f = fixture();
		expect(await f.apply([], null)).toMatchObject({ ok: false, code: 'SEEN_DIGEST_REQUIRED' });
		expect(await f.apply([], 'a'.repeat(64))).toMatchObject({
			ok: false,
			code: 'PREVIEW_CHANGED'
		});
		expect(f.store.docs.get(SAM)!.body).toBe(SAM_BEFORE);
	});

	it('keeps going when one document cannot be saved', async () => {
		const f = fixture();
		f.store.failOn.add(JO);
		const result = await f.apply();
		expect(result.ok && result.resolution.outcome).toBe('applied');
		if (!result.ok) return;
		expect(statuses(result.resolution.receipt)).toEqual({
			[SAM]: 'saved',
			[JO]: 'failed',
			'new-3': 'saved',
			[LEE]: 'saved'
		});
		expect(result.description.text).toContain(
			'1 document could not be saved and is unchanged.'
		);
	});

	it('leaves the card open when the person may not edit the project', async () => {
		const f = fixture();
		f.store.refuse = 'forbidden';
		const result = await f.apply();
		expect(result).toMatchObject({ ok: false, status: 403, code: 'ACCESS_REQUIRED' });
		expect(f.effects()).toHaveLength(0);
		expect(f.store.docs.get(SAM)!.body).toBe(SAM_BEFORE);
	});

	it('settles as not applied when every document changed', async () => {
		const f = fixture();
		f.store.edit(SAM, { body: 'x' });
		f.store.edit(JO, { body: 'y' });
		f.store.edit(LEE, { archived: true, state_key: 'archived' });
		const result = await f.apply(['new-3']);
		expect(result.ok && result.resolution.outcome).toBe('stale');
		expect(result.ok && result.resolution.reason_code).toBe('all_changed');
		expect(f.store.calls.filter((call) => call !== 'load')).toEqual([]);
	});

	it('files a new document at the top level when its folder is gone', async () => {
		const f = fixture();
		f.store.edit(FOLDER, { archived: true, state_key: 'archived' });
		await f.apply();
		const kim = [...f.store.docs.values()].find((doc) => doc.title === 'Kim sheet')!;
		expect(f.store.parents.get(kim.id)).toBeNull();
	});

	it('saves once on a double click', async () => {
		const f = fixture();
		const [first, second] = await Promise.all([f.apply(), f.apply()]);
		expect(first.ok && second.ok).toBe(true);
		expect(f.store.calls.filter((call) => call === `rewrite:${SAM}`)).toHaveLength(1);
		expect(f.store.calls.filter((call) => call.startsWith('create:'))).toHaveLength(1);
	});

	it('cancels without touching anything', async () => {
		const f = fixture();
		const result = await resolveProposalCard({ ...f.base, choice: 'cancel' });
		expect(result.ok && result.resolution.outcome).toBe('cancelled');
		expect(f.store.calls).toEqual([]);
	});
});

describe('document changes card: undo', () => {
	it('puts every document back as it was', async () => {
		const f = fixture();
		await f.apply();
		const result = await f.undo();
		expect(result.ok && result.undo.outcome).toBe('undone');
		if (!result.ok) return;
		expect(undoStatuses(result.undo.receipt)).toEqual({
			[SAM]: 'restored',
			[JO]: 'restored',
			'new-3': 'restored',
			[LEE]: 'restored'
		});
		expect(f.store.docs.get(SAM)!.body).toBe(SAM_BEFORE);
		expect(f.store.docs.get(JO)).toMatchObject({ body: JO_BEFORE, title: 'Jo sheet' });
		expect(f.store.docs.get(LEE)).toMatchObject({ archived: false, state_key: 'ready' });
		// Back in the folder it came from, in its old place, not loose at the top level.
		expect(f.store.places.get(LEE)).toEqual({ parentId: FOLDER, position: 2 });
		const kim = [...f.store.docs.values()].find((doc) => doc.title === 'Kim sheet')!;
		expect(kim.archived).toBe(true);
		expect(result.description.text).toBe('Undone. 4 documents went back.');
	});

	it('keeps a document someone edited after the save', async () => {
		const f = fixture();
		await f.apply();
		f.store.edit(SAM, { body: `${SAM_AFTER}\n\nSam answered: the Navy Cross.` });
		const result = await f.undo();
		expect(result.ok && result.undo.outcome).toBe('undone');
		if (!result.ok) return;
		expect(undoStatuses(result.undo.receipt)[SAM]).toBe('kept');
		expect(f.store.docs.get(SAM)!.body).toContain('the Navy Cross');
		expect(f.store.docs.get(JO)!.body).toBe(JO_BEFORE);
		expect(result.description.text).toBe(
			'Undone. 3 documents went back. 1 document stayed as it is because it was edited since.'
		);
	});

	it('does not put back a title someone has changed again', async () => {
		const f = fixture();
		await f.apply();
		f.store.edit(JO, { title: 'Jo P. sheet' });
		await f.undo();
		expect(f.store.docs.get(JO)).toMatchObject({ body: JO_BEFORE, title: 'Jo P. sheet' });
	});

	it('only undoes what was saved', async () => {
		const f = fixture();
		await f.apply([JO, 'new-3', LEE]);
		const result = await f.undo();
		expect(result.ok && undoStatuses(result.undo.receipt)).toEqual({ [SAM]: 'restored' });
		expect(
			f.store.calls.filter(
				(call) => call.startsWith('restore:') || call.startsWith('archive:')
			)
		).toEqual([]);
	});

	it('has nothing to undo after a cancel', async () => {
		const f = fixture();
		await resolveProposalCard({ ...f.base, choice: 'cancel' });
		expect(await f.undo()).toMatchObject({ ok: false, code: 'NOT_UNDOABLE' });
	});
});
