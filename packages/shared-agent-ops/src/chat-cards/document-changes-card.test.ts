// packages/shared-agent-ops/src/chat-cards/document-changes-card.test.ts
//
// The document changes card's contract. What these catch: a card the web would refuse to
// resolve (payload that does not parse back, arguments that do not match), a row whose shape
// could save the wrong thing (a create with a document id, a rewrite with nothing to compare
// against), document text riding on the card where the live stream would clip it, stored
// text that is not the text the person approved, a digest that does not notice a different
// draft, and wording that misreports what was saved.
import { describe, expect, it } from 'vitest';
import {
	DOCUMENT_CHANGES_CARD_SPEC,
	buildProposalCardEnvelopeV1,
	documentChangeBodyHash,
	documentChangeRequestKey,
	documentChangesDigest,
	documentChangesSummary,
	isDocumentChangeKey,
	parseDocumentChangeDetails,
	parseDocumentChangesPayload,
	parseProposalCardEnvelope,
	parseProposalCardResolution,
	proposalCardKindForTool,
	readDocumentChangeRequests,
	withoutDocumentChangeDetails,
	type DocumentChangeDetailsV1,
	type DocumentChangeRowV1,
	type DocumentChangesProposalPayloadV1
} from './proposal-card';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PROJECT = id(10);
const SHEET = id(100);
const OLD = id(101);
const FOLDER = id(102);
const RESEARCH = id(200);
const AT = '2026-12-03T06:00:00.000Z';

const SAM_BEFORE = '# Sam\n\n1. Where did you grow up?\n2. What is your award called?';
const SAM_AFTER = '# Sam\n\n1. What is your award called?';
const KIM_AFTER = '# Kim\n\n1. Exact service dates?';
const hash = documentChangeBodyHash;

const rewrite = (over: Partial<DocumentChangeRowV1> = {}): DocumentChangeRowV1 => ({
	key: SHEET,
	action: 'rewrite',
	document_id: SHEET,
	title: 'Sam sheet',
	new_title: null,
	parent_id: null,
	base_updated_at: AT,
	before_hash: hash(SAM_BEFORE),
	after_hash: hash(SAM_AFTER),
	summary: '2 questions down to 1',
	unsure: [],
	sources: [{ id: RESEARCH, title: 'Sam research' }],
	...over
});
const create = (): DocumentChangeRowV1 => ({
	key: 'new-2',
	action: 'create',
	document_id: null,
	title: 'Kim sheet',
	new_title: null,
	parent_id: FOLDER,
	base_updated_at: null,
	before_hash: null,
	after_hash: hash(KIM_AFTER),
	summary: 'New sheet, 1 question',
	unsure: ['The research gives two different retirement months.'],
	sources: [{ id: RESEARCH, title: 'Kim research' }]
});
const archive = (): DocumentChangeRowV1 => ({
	key: OLD,
	action: 'archive',
	document_id: OLD,
	title: 'Lee sheet',
	new_title: null,
	parent_id: null,
	base_updated_at: AT,
	before_hash: hash('# Lee'),
	after_hash: null,
	summary: 'Moved to the archive. It can be brought back.',
	unsure: [],
	sources: []
});
const details = (): DocumentChangeDetailsV1 => ({
	[SHEET]: {
		before: SAM_BEFORE,
		after: SAM_AFTER,
		kept: ['Award name'],
		removed: ['1 question the research answers'],
		unsure: []
	},
	'new-2': { before: null, after: KIM_AFTER, kept: ['Service dates'], removed: [], unsure: [] }
});
const payload = (
	rows: DocumentChangeRowV1[] = [rewrite(), create(), archive()]
): DocumentChangesProposalPayloadV1 => ({
	version: 1,
	project: { id: PROJECT, name: 'Climbing school' },
	goal: 'Keep only the questions the research has not answered.',
	rows,
	failed: [],
	note: null
});
const args = () => ({
	project_id: PROJECT,
	goal: 'Keep only the questions the research has not answered.',
	changes: [
		{ action: 'rewrite', document_id: SHEET, source_document_ids: [RESEARCH] },
		{
			action: 'create',
			title: 'Kim sheet',
			parent_id: FOLDER,
			source_document_ids: [RESEARCH]
		},
		{ action: 'archive', document_id: OLD }
	]
});
const envelope = () =>
	buildProposalCardEnvelopeV1({
		kind: 'document_changes',
		cardId: id(3),
		sessionId: id(4),
		proposedAt: new Date(AT),
		payload: payload(),
		message: 'Needs your choice'
	});

describe('document changes card contract', () => {
	it('is the card of propose_document_changes', () => {
		expect(proposalCardKindForTool('propose_document_changes')).toBe('document_changes');
	});

	it('round-trips a payload through the envelope the worker stores', () => {
		const parsed = parseProposalCardEnvelope(JSON.parse(JSON.stringify(envelope())));
		expect(parsed?.kind).toBe('document_changes');
		expect(parsed?.client_action.payload).toEqual(payload());
	});

	it('keeps the text beside the card, never on it, and out of anything streamed', () => {
		const stored = { ...envelope(), card_details: details() };
		// The card holds fingerprints only, so it stays small however long the documents are.
		expect(JSON.stringify(envelope())).not.toContain('Where did you grow up');
		// What a browser parses, and what a host streams, never carries the text.
		expect(JSON.stringify(parseProposalCardEnvelope(stored))).not.toContain(
			'Where did you grow up'
		);
		const streamed = withoutDocumentChangeDetails(stored);
		expect(streamed).not.toHaveProperty('card_details');
		expect(parseProposalCardEnvelope(streamed)?.client_action.payload).toEqual(payload());
		const plain = envelope();
		expect(withoutDocumentChangeDetails(plain)).toBe(plain);
		expect(withoutDocumentChangeDetails(null)).toBeNull();
	});

	it('accepts the stored text only when it is the text the card was made from', () => {
		expect(parseDocumentChangeDetails(details(), payload())).toEqual(details());
		// A draft that is not the one the person approved.
		const swapped = details();
		swapped[SHEET]!.after = `${SAM_AFTER}\n2. An extra question?`;
		expect(parseDocumentChangeDetails(swapped, payload())).toBeNull();
		const wrongBefore = details();
		wrongBefore[SHEET]!.before = 'something else';
		expect(parseDocumentChangeDetails(wrongBefore, payload())).toBeNull();
		// Text cut short in transit.
		const clipped = details();
		clipped['new-2']!.after = KIM_AFTER.slice(0, 10);
		expect(parseDocumentChangeDetails(clipped, payload())).toBeNull();
		// A row with no text at all, and nothing where the text should be.
		const { [SHEET]: _gone, ...missing } = details();
		expect(parseDocumentChangeDetails(missing, payload())).toBeNull();
		expect(parseDocumentChangeDetails(undefined, payload())).toBeNull();
		// An archive needs no text.
		expect(parseDocumentChangeDetails({}, payload([archive()]))).toEqual({});
	});

	it('carries how a draft was checked, and the proof beside the card', () => {
		const checked = rewrite({ check: { status: 'checked', removed: 1, kept_back: 1 } });
		const parsed = parseDocumentChangesPayload(JSON.parse(JSON.stringify(payload([checked]))));
		expect(parsed?.rows[0]?.check).toEqual({ status: 'checked', removed: 1, kept_back: 1 });
		// A card made before the check existed still reads, as a row that was not checked.
		expect(parseDocumentChangesPayload(payload([rewrite()]))?.rows[0]?.check).toBeUndefined();
		expect(JSON.stringify(DOCUMENT_CHANGES_CARD_SPEC.modelView(payload([checked])))).toContain(
			'"check":"checked"'
		);

		const text = details();
		text[SHEET] = {
			...text[SHEET]!,
			proof: [
				{
					line: 'Where did you grow up?',
					quote: 'Grew up in Ohio.',
					source: 'Sam research'
				}
			],
			put_back: [
				{ line: 'What is your award called?', why: 'Nothing in the research settles it.' }
			]
		};
		expect(parseDocumentChangeDetails(JSON.parse(JSON.stringify(text)), payload())).toEqual(
			text
		);
		// The check never changes what is approved: the digest is of the documents alone.
		expect(documentChangesDigest(payload([checked]))).toBe(
			documentChangesDigest(payload([rewrite()]))
		);
	});

	it.each([
		['a check with no status', { removed: 1, kept_back: 0 }],
		['a check status that does not exist', { status: 'verified', removed: 1, kept_back: 0 }],
		['a check with a count that is not one', { status: 'checked', removed: -1, kept_back: 0 }]
	])('refuses %s', (_label, check) => {
		expect(
			parseDocumentChangesPayload(payload([rewrite({ check: check as never })]))
		).toBeNull();
	});

	it('refuses proof that is not in its shape, and more of it than a card keeps', () => {
		const bad = details() as Record<string, any>;
		bad[SHEET].proof = [{ line: 'x' }];
		expect(parseDocumentChangeDetails(bad, payload())).toBeNull();
		const many = details() as Record<string, any>;
		many[SHEET].put_back = Array.from({ length: 41 }, () => ({ line: 'x', why: 'y' }));
		expect(parseDocumentChangeDetails(many, payload())).toBeNull();
	});

	it('keeps document bodies out of what the chat model sees', () => {
		const view = JSON.stringify(DOCUMENT_CHANGES_CARD_SPEC.modelView(payload()));
		expect(view).not.toContain('Where did you grow up');
		expect(view).toContain('2 questions down to 1');
		expect(view).toContain('two different retirement months');
	});

	it.each([
		['a create row that names a document', { ...create(), document_id: SHEET }],
		['a create row with a before', { ...create(), before_hash: hash('old') }],
		['a rewrite with no before', rewrite({ before_hash: null })],
		['a rewrite with no draft', rewrite({ after_hash: null })],
		['a fingerprint that is not one', rewrite({ after_hash: 'abc' })],
		['a rewrite with no version to check against', rewrite({ base_updated_at: null })],
		['a rewrite whose key is another document', rewrite({ key: OLD })],
		['an archive with something to write', { ...archive(), after_hash: hash('x') }],
		['an archive with nothing to compare against', { ...archive(), before_hash: null }],
		['more "not sure" lines than fit on a card', rewrite({ unsure: Array(6).fill('x') })]
	])('refuses %s', (_label, row) => {
		expect(parseDocumentChangesPayload(payload([row as DocumentChangeRowV1]))).toBeNull();
	});

	it('refuses the same document twice and an empty card', () => {
		expect(parseDocumentChangesPayload(payload([rewrite(), rewrite()]))).toBeNull();
		expect(parseDocumentChangesPayload(payload([]))).toBeNull();
	});

	it('matches the tool arguments by document, action and position of new documents', () => {
		const spec = DOCUMENT_CHANGES_CARD_SPEC;
		expect(spec.argumentsMatch(args(), payload())).toBe(true);
		// A request that could not be drafted is still accounted for.
		const partly: DocumentChangesProposalPayloadV1 = {
			...payload([rewrite(), archive()]),
			failed: [{ key: 'new-2', title: 'Kim sheet', reason: 'The draft came back empty.' }]
		};
		expect(spec.argumentsMatch(args(), partly)).toBe(true);
		// A card that claims a document the tool was never asked about.
		expect(
			spec.argumentsMatch(
				args(),
				payload([rewrite(), create(), { ...archive(), key: id(999), document_id: id(999) }])
			)
		).toBe(false);
		// The same documents with a different action.
		expect(
			spec.argumentsMatch(
				{
					...args(),
					changes: [
						{ action: 'archive', document_id: SHEET },
						args().changes[1],
						args().changes[2]
					]
				},
				payload()
			)
		).toBe(false);
		expect(spec.argumentsMatch({ ...args(), project_id: id(11) }, payload())).toBe(false);
		expect(spec.argumentsMatch(args(), payload([rewrite(), create()]))).toBe(false);
	});

	it('names a new document by its place in the call', () => {
		const requests = readDocumentChangeRequests(args());
		expect(requests.map(documentChangeRequestKey)).toEqual([SHEET, 'new-2', OLD]);
		expect(isDocumentChangeKey('new-2')).toBe(true);
		expect(isDocumentChangeKey('new-0')).toBe(false);
		expect(isDocumentChangeKey('drop table')).toBe(false);
	});

	it('changes its digest when a draft, a starting text, a title or a version changes, and only then', () => {
		const base = documentChangesDigest(payload());
		const withSam = (over: Partial<DocumentChangeRowV1>) =>
			documentChangesDigest(payload([rewrite(over), create(), archive()]));
		expect(documentChangesDigest(payload([archive(), create(), rewrite()]))).toBe(base);
		expect(withSam({ summary: 'said differently' })).toBe(base);
		expect(withSam({ after_hash: hash('# Sam\n\nSomething else') })).not.toBe(base);
		expect(withSam({ before_hash: hash('another starting text') })).not.toBe(base);
		expect(withSam({ new_title: 'Sam Smith sheet' })).not.toBe(base);
		expect(withSam({ base_updated_at: '2026-12-03T07:00:00.000Z' })).not.toBe(base);
	});

	it('fingerprints a body exactly', () => {
		expect(hash('a')).toBe(hash('a'));
		expect(hash('a')).not.toBe(hash('a '));
	});

	it('says what was saved, what was left alone and why', () => {
		expect(documentChangesSummary(payload().rows)).toBe('1 rewritten, 1 new, 1 archived');
		const receiptRow = (key: string, action: string, status: string, extra = {}) => ({
			key,
			action,
			document_id: key.startsWith('new-') ? null : key,
			status,
			updated_at: status === 'saved' ? AT : null,
			body_hash: null,
			restore_state: null,
			...extra
		});
		const resolution = parseProposalCardResolution(
			{
				version: 1,
				card_id: id(3),
				kind: 'document_changes',
				choice: 'apply',
				outcome: 'applied',
				resolved_at: AT,
				reason_code: null,
				receipt: {
					rows: [
						receiptRow(SHEET, 'rewrite', 'saved', { body_hash: hash('x') }),
						receiptRow('new-2', 'create', 'failed'),
						receiptRow(OLD, 'archive', 'changed', {
							restore_parent_id: FOLDER,
							restore_position: 2
						})
					],
					saved: 99
				}
			},
			{ cardId: id(3), kind: 'document_changes' }
		);
		expect(resolution).not.toBeNull();
		const receipt = resolution!.receipt as {
			saved: number;
			rows: Array<Record<string, unknown>>;
		};
		// The count comes from the rows, never from a number someone wrote next to them.
		expect(receipt.saved).toBe(1);
		// Where an archived document sat survives the round trip, for Undo.
		expect(receipt.rows[2]).toMatchObject({ restore_parent_id: FOLDER, restore_position: 2 });
		const line = DOCUMENT_CHANGES_CARD_SPEC.describeResolution(resolution as never, payload());
		expect(line.text).toBe(
			'Saved 1 document. 1 document was left alone because it changed after the drafts were made. 1 document could not be saved and is unchanged.'
		);
		expect(line.href).toBe(`/projects/${PROJECT}?tab=documents`);
	});
});
