// packages/shared-agent-ops/src/chat-cards/document-changes-card.ts
//
// The document changes card: `propose_document_changes` proposes rewriting, creating or
// archiving several documents of one project in one go. The chat model only lists the
// documents and what each should be checked against; the host drafts every document on its
// own (one small model call that sees that document and its sources, nothing else) and the
// card carries the finished drafts. Nothing is saved until the person clicks.
//
// The click saves each selected draft only if its document is still exactly the version the
// draft was made from. A document that changed in between is left alone and reported. Undo
// puts back the earlier text of every document nobody has edited since.
//
// The card itself stays small: per document it says what happens, a one-line summary, what the
// draft was not sure about, and fingerprints of the text. The text (before, after, and the
// comparison the drafter wrote down first: what it kept and what it removed) travels beside
// the card as its "details", stored with the tool result and fetched by the browser when a
// row is opened. It is never streamed: the live stream clips large events, and a clipped
// draft would be shown cut off and then refused at Save as "changed".
//
// Client-safe: no Node imports. Structured fields only.
import type {
	ProposalCardEnvelopeV1,
	ProposalCardKindSpecV1,
	ProposalCardResolutionV1,
	ProposalCardState,
	ProposalCardUndoV1
} from './proposal-card';
import {
	code,
	digestOf,
	isRecord,
	parseProjectRef,
	PROPOSAL_CARD_TTL_MS,
	PROPOSAL_CARD_UNDO_TTL_MS,
	text,
	timestamp,
	uuid,
	type ProjectRefV1
} from './card-fields';

export const DOCUMENT_CHANGES_TOOL_NAME = 'propose_document_changes' as const;
export const DOCUMENT_CHANGES_CHOICES = ['apply', 'cancel'] as const;
export type DocumentChangesChoice = (typeof DOCUMENT_CHANGES_CHOICES)[number];

export const DOCUMENT_CHANGE_ACTIONS = ['rewrite', 'create', 'archive'] as const;
export type DocumentChangeAction = (typeof DOCUMENT_CHANGE_ACTIONS)[number];

/** A card stays small enough to store and stream: bigger jobs are proposed in parts. */
export const DOCUMENT_CHANGES_CARD_LIMITS = {
	/** Fewer than this is an ordinary edit, not a card. */
	min_rows: 2,
	rows: 20,
	sources_per_row: 6,
	goal: 600,
	instruction: 500,
	title: 200,
	/** One document body, before or after. */
	body_chars: 40_000,
	/** Everything one draft is checked against. */
	source_chars_per_row: 60_000,
	summary: 200,
	ledger_lines: 12,
	ledger_line: 240,
	/** "Not sure" lines shown on the card itself; the full list is in the details. */
	card_unsure_lines: 5,
	reason: 240,
	note: 280,
	/** The card as stored and streamed (UTF-8 JSON). Under the stream's 64 KiB entry budget. */
	card_bytes: 56_000,
	/** The details beside it (UTF-8 JSON). The host's tool result limit is 480 KiB. */
	details_bytes: 400_000,
	/** Lines of proof, and lines put back, kept per document. */
	check_lines: 40,
	check_line: 240,
	check_quote: 280
} as const;

/**
 * Where a card's details ride on the stored tool result, next to the envelope. Hosts strip
 * this field from anything streamed to a browser.
 */
export const DOCUMENT_CHANGES_DETAILS_FIELD = 'card_details' as const;

export type DocumentChangeSourceV1 = { id: string; title: string };

export type DocumentChangeRowV1 = {
	/** The document id for rewrite and archive rows; `new-<n>` for a document that does not exist yet. */
	key: string;
	action: DocumentChangeAction;
	/** Null for a create row: the document gets its id when it is saved. */
	document_id: string | null;
	/** The title it has now, or the title the new document gets. */
	title: string;
	/** A rewrite that also corrects the title; null when the title stays. */
	new_title: string | null;
	/** Create: the folder (a document) it is filed in; null for the top level. */
	parent_id: string | null;
	/** Rewrite and archive: the exact version the draft was made from. */
	base_updated_at: string | null;
	/**
	 * Rewrite and archive: fingerprint of the body as it was when the card was made (for a
	 * rewrite, the text is in the details). The click leaves the document alone if it differs.
	 */
	before_hash: string | null;
	/** Rewrite and create: fingerprint of the drafted body. */
	after_hash: string | null;
	/** One line: what this row does. */
	summary: string;
	/** What it could not settle from the sources. Shown as flags on the card. */
	unsure: string[];
	sources: DocumentChangeSourceV1[];
	/** How the draft was checked before it reached the card; absent or null when it was not. */
	check?: DocumentChangeCheckV1 | null;
};

/**
 * The result of checking a draft against its sources (document-draft-checker.ts).
 * checked: the text on the card is the original with only the lines taken out that two
 * independent checks could back up with words from the sources. Nothing was added.
 * unchecked: the check ran and could not vouch for this draft (it adds or rewrites text, or
 * the check did not finish). The text on the card is the draft as it was written.
 */
export type DocumentChangeCheckV1 = {
	status: 'checked' | 'unchecked';
	/** Lines taken out, each backed by the sources. */
	removed: number;
	/** Lines the draft wanted to take out that were kept because nothing backed them up. */
	kept_back: number;
};

/** One line taken out, with the words from a source that justify it. */
export type DocumentChangeProofV1 = { line: string; quote: string; source: string };
/** One line the draft wanted out that was kept, and why. */
export type DocumentChangePutBackV1 = { line: string; why: string };

/** One row's text, kept beside the card and read only when the row is opened or saved. */
export type DocumentChangeDetailV1 = {
	/** Rewrite: the body the draft was made from. */
	before: string | null;
	/** Rewrite and create: the drafted body. */
	after: string | null;
	/** What the drafter kept or asks, as it wrote it down before writing the document. */
	kept: string[];
	/** What it removed, in groups. */
	removed: string[];
	/** Everything it could not settle, including lines that did not fit on the card. */
	unsure: string[];
	/** Checked rows: the lines taken out, each with its proof. */
	proof?: DocumentChangeProofV1[];
	/** Checked rows: the lines the draft wanted out that were kept. */
	put_back?: DocumentChangePutBackV1[];
};

/** Details by row key, for every rewrite and create row. */
export type DocumentChangeDetailsV1 = Record<string, DocumentChangeDetailV1>;

/** A requested change that produced no draft. It is shown, never saved. */
export type DocumentChangeFailedRowV1 = { key: string; title: string; reason: string };

export type DocumentChangesProposalPayloadV1 = {
	version: 1;
	project: ProjectRefV1;
	/** What every draft was written to do, in the chat's words. */
	goal: string;
	rows: DocumentChangeRowV1[];
	failed: DocumentChangeFailedRowV1[];
	note: string | null;
};

export type DocumentChangeRowStatus =
	/** Written. */
	| 'saved'
	/** The person unticked it. */
	| 'skipped'
	/** The document changed after the draft was made, so it was left alone. */
	| 'changed'
	| 'failed';

export type DocumentChangesReceiptV1 = {
	rows: Array<{
		key: string;
		action: DocumentChangeAction;
		/** For a created document: its new id. */
		document_id: string | null;
		status: DocumentChangeRowStatus;
		/** When this row was saved. */
		updated_at: string | null;
		/**
		 * Fingerprint of the body as stored right after the save. Undo only touches a document
		 * whose body is still exactly this, so anything a person edited since stays.
		 */
		body_hash: string | null;
		/** Archive rows: the state the document had, which Undo gives back. */
		restore_state: string | null;
		/** Archive rows: the folder it sat in (null: top level, or not known). */
		restore_parent_id?: string | null;
		/** Archive rows: its place in that folder; null when not known. */
		restore_position?: number | null;
	}>;
	saved: number;
};

export type DocumentChangeUndoStatus =
	/** The earlier text is back, the archived document is back, or the new document is archived. */
	| 'restored'
	/** Someone edited it since, so it stays as it is. */
	| 'kept'
	| 'failed';

export type DocumentChangesUndoReceiptV1 = {
	rows: Array<{ key: string; status: DocumentChangeUndoStatus }>;
	restored: number;
	kept: number;
};

// ---- Row keys ------------------------------------------------------------------------------

const NEW_KEY_PATTERN = /^new-([1-9]\d?)$/;

/** The key of the n-th requested change (1-based) when it creates a document. */
export function documentChangeNewKey(position: number): string {
	return `new-${position}`;
}

export function isDocumentChangeKey(value: unknown): value is string {
	return typeof value === 'string' && (uuid(value) !== null || NEW_KEY_PATTERN.test(value));
}

function rowKey(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	return uuid(value) ?? (NEW_KEY_PATTERN.test(value) ? value : null);
}

// ---- Reading the request from tool arguments ------------------------------------------------

export type DocumentChangeRequestV1 = {
	/** 1-based position in the tool call, which names a new document's row. */
	position: number;
	action: DocumentChangeAction;
	document_id: string | null;
	title: string | null;
	parent_id: string | null;
	source_document_ids: string[];
	instruction: string | null;
};

const cleanLine = (value: unknown, max: number): string | null => {
	if (typeof value !== 'string') return null;
	const trimmed = value.replace(/\s+/g, ' ').trim();
	return trimmed ? trimmed.slice(0, max) : null;
};

/**
 * The requested changes exactly as the tool was called, cleaned. Entries the tool itself must
 * refuse (no action, a rewrite without a document) come back with nulls so the tool can say
 * which entry is wrong; nothing is dropped silently.
 */
export function readDocumentChangeRequests(args: unknown): DocumentChangeRequestV1[] {
	const list = isRecord(args) && Array.isArray(args.changes) ? args.changes : [];
	return list.map((entry, index) => {
		const record = isRecord(entry) ? entry : {};
		const action = (DOCUMENT_CHANGE_ACTIONS as readonly string[]).includes(
			String(record.action)
		)
			? (record.action as DocumentChangeAction)
			: 'rewrite';
		const sources = Array.isArray(record.source_document_ids)
			? record.source_document_ids
					.map((id) => uuid(id))
					.filter((id): id is string => Boolean(id))
			: [];
		return {
			position: index + 1,
			action,
			document_id: uuid(record.document_id),
			title: cleanLine(record.title, DOCUMENT_CHANGES_CARD_LIMITS.title),
			parent_id: uuid(record.parent_id),
			source_document_ids: [...new Set(sources)],
			instruction: cleanLine(record.instruction, DOCUMENT_CHANGES_CARD_LIMITS.instruction)
		};
	});
}

/** The row a request becomes: the document it names, or a new-document key. */
export function documentChangeRequestKey(request: DocumentChangeRequestV1): string | null {
	if (request.action === 'create') return documentChangeNewKey(request.position);
	return request.document_id;
}

// ---- Parsing --------------------------------------------------------------------------------

function parseLines(
	value: unknown,
	max: number = DOCUMENT_CHANGES_CARD_LIMITS.ledger_lines
): string[] | null {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value) || value.length > max) return null;
	const lines: string[] = [];
	for (const entry of value) {
		if (typeof entry !== 'string') return null;
		lines.push(entry);
	}
	return lines;
}

function parseSources(value: unknown): DocumentChangeSourceV1[] | null {
	if (!Array.isArray(value) || value.length > DOCUMENT_CHANGES_CARD_LIMITS.sources_per_row)
		return null;
	const sources: DocumentChangeSourceV1[] = [];
	for (const entry of value) {
		const id = isRecord(entry) ? uuid(entry.id) : null;
		const title = isRecord(entry) ? text(entry.title) : null;
		if (!id || title === null) return null;
		sources.push({ id, title });
	}
	return sources;
}

const nullableText = (value: unknown): string | null | undefined =>
	value === null ? null : typeof value === 'string' ? value : undefined;

const HASH_PATTERN = /^[0-9a-f]{64}$/;
const nullableHash = (value: unknown): string | null | undefined =>
	value === null
		? null
		: typeof value === 'string' && HASH_PATTERN.test(value)
			? value
			: undefined;

const count = (value: unknown): number | null =>
	typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100_000
		? value
		: null;

/** Null for a row that was not checked (and for cards made before the check existed). */
function parseCheck(value: unknown): DocumentChangeCheckV1 | null | undefined {
	if (value === undefined || value === null) return null;
	if (!isRecord(value)) return undefined;
	const removed = count(value.removed);
	const keptBack = count(value.kept_back);
	if (value.status !== 'checked' && value.status !== 'unchecked') return undefined;
	if (removed === null || keptBack === null) return undefined;
	return { status: value.status, removed, kept_back: keptBack };
}

function parseCheckLines<T>(
	value: unknown,
	read: (entry: Record<string, unknown>) => T | null
): T[] | null {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value) || value.length > DOCUMENT_CHANGES_CARD_LIMITS.check_lines)
		return null;
	const out: T[] = [];
	for (const entry of value) {
		const line = isRecord(entry) ? read(entry) : null;
		if (!line) return null;
		out.push(line);
	}
	return out;
}

function parseRow(value: unknown): DocumentChangeRowV1 | null {
	if (!isRecord(value)) return null;
	const key = rowKey(value.key);
	const action = (DOCUMENT_CHANGE_ACTIONS as readonly string[]).includes(String(value.action))
		? (value.action as DocumentChangeAction)
		: null;
	const title = text(value.title);
	const summary = text(value.summary);
	const newTitle = nullableText(value.new_title);
	const before = nullableHash(value.before_hash);
	const after = nullableHash(value.after_hash);
	const unsure = parseLines(value.unsure, DOCUMENT_CHANGES_CARD_LIMITS.card_unsure_lines);
	const sources = parseSources(value.sources);
	const check = parseCheck(value.check);
	if (check === undefined) return null;
	if (!key || !action || title === null || summary === null) return null;
	if (newTitle === undefined || before === undefined || after === undefined) return null;
	if (!unsure || !sources) return null;

	const documentId = value.document_id === null ? null : uuid(value.document_id);
	const parentId = value.parent_id === null ? null : uuid(value.parent_id);
	const baseUpdatedAt = value.base_updated_at === null ? null : timestamp(value.base_updated_at);
	if (value.document_id !== null && !documentId) return null;
	if (value.parent_id !== null && value.parent_id !== undefined && !parentId) return null;
	if (value.base_updated_at !== null && !baseUpdatedAt) return null;

	// Each action has one shape; a row that does not fit it can never be applied.
	if (action === 'create') {
		if (documentId || !NEW_KEY_PATTERN.test(key) || after === null || before !== null)
			return null;
	} else {
		if (!documentId || documentId !== key || !baseUpdatedAt) return null;
		if (action === 'rewrite' && (before === null || after === null)) return null;
		// An archive carries the fingerprint of what is being archived, and nothing to write.
		if (action === 'archive' && (before === null || after !== null || newTitle !== null))
			return null;
	}
	return {
		key,
		action,
		document_id: documentId,
		title,
		new_title: newTitle,
		parent_id: parentId ?? null,
		base_updated_at: baseUpdatedAt,
		before_hash: before,
		after_hash: after,
		summary,
		unsure,
		sources,
		...(check ? { check } : {})
	};
}

function parseFailed(value: unknown): DocumentChangeFailedRowV1[] | null {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value) || value.length > DOCUMENT_CHANGES_CARD_LIMITS.rows) return null;
	const failed: DocumentChangeFailedRowV1[] = [];
	for (const entry of value) {
		const key = isRecord(entry) ? rowKey(entry.key) : null;
		const title = isRecord(entry) ? text(entry.title) : null;
		const reason = isRecord(entry) ? text(entry.reason) : null;
		if (!key || title === null || reason === null) return null;
		failed.push({ key, title, reason });
	}
	return failed;
}

export function parseDocumentChangesPayload(
	value: unknown
): DocumentChangesProposalPayloadV1 | null {
	if (!isRecord(value) || value.version !== 1) return null;
	const project = parseProjectRef(value.project);
	const goal = text(value.goal);
	const failed = parseFailed(value.failed);
	if (!project || goal === null || !failed) return null;
	if (
		!Array.isArray(value.rows) ||
		value.rows.length === 0 ||
		value.rows.length > DOCUMENT_CHANGES_CARD_LIMITS.rows
	)
		return null;
	const rows: DocumentChangeRowV1[] = [];
	const seen = new Set<string>();
	for (const entry of value.rows) {
		const row = parseRow(entry);
		if (!row || seen.has(row.key)) return null;
		seen.add(row.key);
		rows.push(row);
	}
	if (failed.some((row) => seen.has(row.key))) return null;
	if (value.note !== null && value.note !== undefined && typeof value.note !== 'string')
		return null;
	return { version: 1, project, goal, rows, failed, note: text(value.note) };
}

/**
 * The text that belongs to a card, or null when it is missing or is not the text this card
 * was built from. Every rewrite and create row must have its details, and each body must
 * match the fingerprint on the card: the card is what the person approved, so text that does
 * not match it is never shown as theirs and never saved.
 */
export function parseDocumentChangeDetails(
	value: unknown,
	payload: DocumentChangesProposalPayloadV1
): DocumentChangeDetailsV1 | null {
	if (!isRecord(value)) return null;
	const details: DocumentChangeDetailsV1 = {};
	for (const row of payload.rows) {
		if (row.action === 'archive') continue;
		const entry = value[row.key];
		if (!isRecord(entry)) return null;
		const before = nullableText(entry.before);
		const after = nullableText(entry.after);
		const kept = parseLines(entry.kept);
		const removed = parseLines(entry.removed);
		const unsure = parseLines(entry.unsure);
		if (before === undefined || typeof after !== 'string') return null;
		const proof = parseCheckLines<DocumentChangeProofV1>(entry.proof, (line) =>
			typeof line.line === 'string' &&
			typeof line.quote === 'string' &&
			typeof line.source === 'string'
				? { line: line.line, quote: line.quote, source: line.source }
				: null
		);
		const putBack = parseCheckLines<DocumentChangePutBackV1>(entry.put_back, (line) =>
			typeof line.line === 'string' && typeof line.why === 'string'
				? { line: line.line, why: line.why }
				: null
		);
		if (!kept || !removed || !unsure || !proof || !putBack) return null;
		if (documentChangeBodyHash(after) !== row.after_hash) return null;
		if (row.action === 'rewrite') {
			if (before === null || documentChangeBodyHash(before) !== row.before_hash) return null;
		} else if (before !== null) return null;
		details[row.key] = {
			before,
			after,
			kept,
			removed,
			unsure,
			...(proof.length > 0 ? { proof } : {}),
			...(putBack.length > 0 ? { put_back: putBack } : {})
		};
	}
	return details;
}

/** A stored card result without its details: what a host may stream to a browser. */
export function withoutDocumentChangeDetails<T>(result: T): T {
	if (!isRecord(result) || !(DOCUMENT_CHANGES_DETAILS_FIELD in result)) return result;
	const { [DOCUMENT_CHANGES_DETAILS_FIELD]: _details, ...rest } = result;
	return rest as T;
}

const ROW_STATUSES = new Set<DocumentChangeRowStatus>(['saved', 'skipped', 'changed', 'failed']);
const UNDO_STATUSES = new Set<DocumentChangeUndoStatus>(['restored', 'kept', 'failed']);

function parseReceipt(value: unknown): DocumentChangesReceiptV1 | null {
	if (!isRecord(value) || !Array.isArray(value.rows)) return null;
	if (value.rows.length > DOCUMENT_CHANGES_CARD_LIMITS.rows) return null;
	const rows: DocumentChangesReceiptV1['rows'] = [];
	for (const entry of value.rows) {
		if (!isRecord(entry)) return null;
		const key = rowKey(entry.key);
		const action = (DOCUMENT_CHANGE_ACTIONS as readonly string[]).includes(String(entry.action))
			? (entry.action as DocumentChangeAction)
			: null;
		const status = entry.status as DocumentChangeRowStatus;
		const documentId = entry.document_id === null ? null : uuid(entry.document_id);
		const updatedAt = entry.updated_at === null ? null : timestamp(entry.updated_at);
		const bodyHash =
			typeof entry.body_hash === 'string' && HASH_PATTERN.test(entry.body_hash)
				? entry.body_hash
				: null;
		const restoreState = code(entry.restore_state);
		const restoreParentId = uuid(entry.restore_parent_id);
		const restorePosition =
			typeof entry.restore_position === 'number' &&
			Number.isInteger(entry.restore_position) &&
			entry.restore_position >= 0
				? entry.restore_position
				: null;
		if (!key || !action || !ROW_STATUSES.has(status)) return null;
		if (entry.document_id !== null && !documentId) return null;
		if (entry.updated_at !== null && !updatedAt) return null;
		if (entry.body_hash !== null && entry.body_hash !== undefined && !bodyHash) return null;
		rows.push({
			key,
			action,
			document_id: documentId,
			status,
			updated_at: updatedAt,
			body_hash: bodyHash,
			restore_state: restoreState,
			restore_parent_id: restoreParentId,
			restore_position: restorePosition
		});
	}
	return { rows, saved: rows.filter((row) => row.status === 'saved').length };
}

function parseUndoReceipt(value: unknown): DocumentChangesUndoReceiptV1 | null {
	if (!isRecord(value) || !Array.isArray(value.rows)) return null;
	if (value.rows.length > DOCUMENT_CHANGES_CARD_LIMITS.rows) return null;
	const rows: DocumentChangesUndoReceiptV1['rows'] = [];
	for (const entry of value.rows) {
		if (!isRecord(entry)) return null;
		const key = rowKey(entry.key);
		const status = entry.status as DocumentChangeUndoStatus;
		if (!key || !UNDO_STATUSES.has(status)) return null;
		rows.push({ key, status });
	}
	return {
		rows,
		restored: rows.filter((row) => row.status === 'restored').length,
		kept: rows.filter((row) => row.status !== 'restored').length
	};
}

// ---- Identity and digest --------------------------------------------------------------------

/** The tool was called for exactly these documents, in this project. */
function argumentsMatch(args: unknown, payload: DocumentChangesProposalPayloadV1): boolean {
	if (!isRecord(args) || uuid(args.project_id) !== payload.project.id) return false;
	const requested = readDocumentChangeRequests(args).map(
		(request) => `${request.action}:${documentChangeRequestKey(request) ?? ''}`
	);
	const carried = new Map<string, string>();
	for (const row of payload.rows) carried.set(row.key, `${row.action}:${row.key}`);
	const failedKeys = new Set(payload.failed.map((row) => row.key));
	if (requested.length !== carried.size + failedKeys.size) return false;
	return requested.every((entry) => {
		const key = entry.slice(entry.indexOf(':') + 1);
		return carried.get(key) === entry || failedKeys.has(key);
	});
}

/**
 * What the person saw: which documents, which versions, and the exact text, by fingerprint.
 * The text itself is checked against these fingerprints wherever it is read.
 */
export function documentChangesDigest(payload: DocumentChangesProposalPayloadV1): string {
	return digestOf({
		kind: 'document_changes_v1',
		project: payload.project.id,
		rows: [...payload.rows]
			.sort((a, b) => a.key.localeCompare(b.key))
			.map((row) => ({
				key: row.key,
				action: row.action,
				base: row.base_updated_at,
				parent: row.parent_id,
				title: digestOf({ t: row.new_title ?? row.title }),
				before: row.before_hash,
				after: row.after_hash
			}))
	});
}

/** A short fingerprint of one document body, for "is this still the text we wrote?". */
export function documentChangeBodyHash(body: string): string {
	return digestOf({ body });
}

// ---- Wording --------------------------------------------------------------------------------

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function documentChangesCounts(rows: ReadonlyArray<{ action: DocumentChangeAction }>): {
	rewrite: number;
	create: number;
	archive: number;
} {
	const counts = { rewrite: 0, create: 0, archive: 0 };
	for (const row of rows) counts[row.action] += 1;
	return counts;
}

/** "8 rewritten, 3 new, 1 archived". */
export function documentChangesSummary(
	rows: ReadonlyArray<{ action: DocumentChangeAction }>
): string {
	const counts = documentChangesCounts(rows);
	const parts = [
		counts.rewrite > 0 ? `${counts.rewrite} rewritten` : '',
		counts.create > 0 ? `${counts.create} new` : '',
		counts.archive > 0 ? `${counts.archive} archived` : ''
	].filter(Boolean);
	return parts.join(', ') || 'nothing';
}

function documentsHref(projectId: string): string {
	return `/projects/${projectId}?tab=documents`;
}

function describeResolution(
	resolution: ProposalCardResolutionV1<DocumentChangesReceiptV1>,
	payload: DocumentChangesProposalPayloadV1
) {
	const href = documentsHref(payload.project.id);
	switch (resolution.outcome) {
		case 'applied': {
			const receipt = resolution.receipt;
			if (!receipt) return { text: 'Saved.', href };
			const changed = receipt.rows.filter((row) => row.status === 'changed').length;
			const failed = receipt.rows.filter((row) => row.status === 'failed').length;
			const parts = [`Saved ${plural(receipt.saved, 'document')}.`];
			if (changed > 0)
				parts.push(
					`${plural(changed, 'document')} ${changed === 1 ? 'was' : 'were'} left alone because ${changed === 1 ? 'it' : 'they'} changed after the drafts were made.`
				);
			if (failed > 0)
				parts.push(
					`${plural(failed, 'document')} could not be saved and ${failed === 1 ? 'is' : 'are'} unchanged.`
				);
			return { text: parts.join(' '), href };
		}
		case 'cancelled':
			return { text: 'Cancelled. Nothing changed.', href: null };
		case 'stale':
			return { text: staleText(resolution.reason_code), href };
		case 'unknown':
			return {
				text: 'BuildOS couldn’t confirm whether these saved. Open the documents to check.',
				href
			};
	}
}

function staleText(reason: string | null): string {
	switch (reason) {
		case 'all_changed':
			return 'Every one of these documents changed after the drafts were made, so nothing was saved. Ask again.';
		case 'nothing_saved':
			return 'None of these could be saved. Nothing changed. Ask again.';
		default:
			return 'These documents changed since this card, so the drafts no longer fit. Nothing changed. Ask again.';
	}
}

function describeUndo(
	undo: ProposalCardUndoV1<DocumentChangesUndoReceiptV1>,
	payload: DocumentChangesProposalPayloadV1
) {
	const href = documentsHref(payload.project.id);
	switch (undo.outcome) {
		case 'undone': {
			const receipt = undo.receipt;
			if (!receipt) return { text: 'Undone.', href };
			const parts = [`Undone. ${plural(receipt.restored, 'document')} went back.`];
			if (receipt.kept > 0)
				parts.push(
					`${plural(receipt.kept, 'document')} stayed as ${receipt.kept === 1 ? 'it is' : 'they are'} because ${receipt.kept === 1 ? 'it was' : 'they were'} edited since.`
				);
			return { text: parts.join(' '), href };
		}
		case 'stale':
			return {
				text: 'Couldn’t undo: these documents were edited again since. Nothing changed.',
				href
			};
		case 'unknown':
			return {
				text: 'BuildOS couldn’t confirm whether the undo saved. Open the documents to check.',
				href
			};
	}
}

function noteMeaning(
	state: ProposalCardState,
	_payload: DocumentChangesProposalPayloadV1,
	_card: ProposalCardEnvelopeV1<DocumentChangesProposalPayloadV1>
): string {
	switch (state) {
		case 'pending':
			return 'The user has not chosen yet and no document has changed. The drafts are on the card. If they want this, point them to the card; do not propose it again and do not edit these documents another way. If they ask for the drafts to be different, call the tool again with a changed goal or instruction.';
		case 'applied':
			return 'The user confirmed and the documents were saved as the receipt says. Read a document again before changing it further.';
		case 'cancelled':
			return 'The user cancelled. No document changed.';
		case 'stale':
			return 'The documents changed before the user chose, so nothing was saved. Read them again before proposing new drafts.';
		case 'unknown':
			return 'BuildOS could not confirm whether these saved. Ask the user to check the documents before trying again.';
		case 'undone':
			return 'The user undid this. The documents have their earlier text back, except any that were edited in between.';
	}
}

export const DOCUMENT_CHANGES_CARD_SPEC: ProposalCardKindSpecV1<
	DocumentChangesProposalPayloadV1,
	DocumentChangesReceiptV1,
	DocumentChangesUndoReceiptV1
> = {
	kind: 'document_changes',
	toolName: DOCUMENT_CHANGES_TOOL_NAME,
	ttlMs: PROPOSAL_CARD_TTL_MS,
	undoTtlMs: PROPOSAL_CARD_UNDO_TTL_MS,
	choices: DOCUMENT_CHANGES_CHOICES,
	hasPreview: false,
	hasUndoPreview: false,
	parsePayload: parseDocumentChangesPayload,
	parseReceipt,
	parseUndoReceipt,
	argumentsMatch,
	digest: documentChangesDigest,
	// The model sees what each draft does, never the bodies: the drafts stay off its context.
	modelView: (payload) => ({
		project: payload.project,
		summary: documentChangesSummary(payload.rows),
		drafts: payload.rows.map((row) => ({
			key: row.key,
			action: row.action,
			title: row.new_title ?? row.title,
			summary: row.summary,
			...(row.check ? { check: row.check.status } : {}),
			...(row.unsure.length > 0 ? { unsure: row.unsure } : {})
		})),
		...(payload.failed.length > 0
			? {
					not_drafted: payload.failed.map((row) => ({
						title: row.title,
						reason: row.reason
					}))
				}
			: {})
	}),
	subjects: (payload) => [{ role: 'project', ...payload.project }],
	describeResolution,
	describeUndo,
	noteMeaning
};
