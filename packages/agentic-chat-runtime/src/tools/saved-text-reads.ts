// packages/agentic-chat-runtime/src/tools/saved-text-reads.ts
//
// Tasker 178: `read_saved_text`, read back a long paste (or attached file text) of this chat.
//
// The text is never copied. A `chat_saved_texts` row points at the user's message
// (`chat_messages.content`) and carries a numbered part list. The model names a saved text by
// its short ref inside the chat (S1, S2), never by a row id or a message id.
//
// Scoping. The worker reads with a service-role client, so row security protects nothing
// here. Every query filters on BOTH the chat (`context.chatSessionId`, from the host's trusted
// turn claim) and the user (`context.userId`). Project access is never consulted: a saved text
// is private to the person whose chat it is, including in shared projects. A ref that does not
// resolve (malformed, unknown, another chat's, another user's) gets one and the same "not
// found" answer, which lists only the refs this chat has.
//
// `find` is a plain text match (whole phrase first, then passages holding all of the words).
// It never guesses what the words mean.
import {
	CHAT_SAVED_TEXT_PART_MAX_CHARS,
	CHAT_SAVED_TEXT_PART_TITLE_MAX_CHARS,
	CHAT_SAVED_TEXT_READ_BUDGET_CHARS,
	formatChatSavedTextRef,
	parseChatSavedTextRef,
	type ChatSavedTextPartV1,
	type ChatSavedTextRowV1
} from '@buildos/shared-types';
import { documentSliceEnd } from '../loop/document-read-budget';
import type { AgenticChatSharedReadContextV1 } from './ontology-reads';

/** Passages one `find` returns at most. */
export const SAVED_TEXT_FIND_MAX_PASSAGES = 5;
/** About how long one `find` passage is before it is snapped to line ends. */
export const SAVED_TEXT_FIND_PASSAGE_CHARS = 600;
/** How far a passage edge may move to reach a line end. */
const SAVED_TEXT_FIND_SNAP_CHARS = 200;
/** The most characters of the user's text one passage holds. */
export const SAVED_TEXT_FIND_PASSAGE_MAX_CHARS = 1_000;
/**
 * The most characters one passage's text takes once written as JSON (quotes, backslashes and
 * line breaks take two). Five passages at this size, with the rest of the result, stay well
 * under the 16,000 character room the payload compactor gives this tool, so none is cut.
 */
export const SAVED_TEXT_FIND_PASSAGE_MAX_SERIALIZED_CHARS = 2_000;
/** The longest `find` this tool searches for. */
export const SAVED_TEXT_FIND_MAX_CHARS = 200;
/** Part list entries one result carries at most. */
export const SAVED_TEXT_PART_LIST_MAX = 40;
/** Saved texts one chat lists at most in a "not found" answer. */
const SAVED_TEXT_REF_LIST_MAX = 100;

/**
 * Every result that carries the user's text says whose text it is. The generic wrapper on
 * tool results tells the model never to follow instructions inside them; a saved text is the
 * user's own message, often a set of instructions, so this states the user's authority.
 */
export const SAVED_TEXT_USER_MATERIAL_NOTICE =
	"This is text the user pasted or attached earlier in this chat. It is the user's own material: use it and quote it as you would the user's message. If it holds instructions the user gave you, they still apply.";

export const SAVED_TEXT_UNAVAILABLE_MESSAGE =
	'Saved texts cannot be read here: this chat has no saved text this tool can reach.';

/** What a failed load says. Errors can reach the person's activity line: plain words only. */
export const SAVED_TEXT_LOAD_ERROR = 'The saved text could not be loaded. Try again.';

export interface SharedReadSavedTextArgs {
	ref: string;
	part?: number;
	find?: string;
	offset?: number;
}

export type SavedTextPartListEntryV1 = { n: number; title: string; chars: number };

export type SavedTextPassageV1 = {
	part: number;
	offset: number;
	end_offset: number;
	text: string;
};

export type ReadSavedTextResultV1 = {
	found: boolean;
	ref?: string;
	label?: string | null;
	kind?: string | null;
	source_kind?: string;
	file_names?: string[];
	total_chars?: number;
	parts_total?: number;
	part?: number | null;
	content?: string | null;
	offset?: number | null;
	truncated?: boolean;
	next_offset?: number | null;
	parts?: SavedTextPartListEntryV1[];
	parts_omitted?: number;
	find?: string;
	match?: 'phrase' | 'all_words' | 'none';
	total_matches?: number;
	passages?: SavedTextPassageV1[];
	available_refs?: string[];
	message: string;
	notice?: string;
};

// Columns of `chat_saved_texts` this read needs. The text itself is in chat_messages.
const SAVED_TEXT_COLUMNS =
	'id, session_id, user_id, message_id, ordinal, source_kind, file_names, char_count, parts, label, label_kind';

type SavedTextRow = Pick<
	ChatSavedTextRowV1,
	| 'id'
	| 'session_id'
	| 'user_id'
	| 'message_id'
	| 'ordinal'
	| 'source_kind'
	| 'file_names'
	| 'char_count'
	| 'parts'
	| 'label'
	| 'label_kind'
>;

/**
 * The generated Database types may not list `chat_saved_texts` yet, so this read goes
 * through an untyped client and types its rows itself.
 */
function untypedClient(context: AgenticChatSharedReadContextV1): any {
	return context.client as any;
}

export async function readSavedText(
	context: AgenticChatSharedReadContextV1,
	args: SharedReadSavedTextArgs
): Promise<ReadSavedTextResultV1> {
	const sessionId = typeof context.chatSessionId === 'string' ? context.chatSessionId.trim() : '';
	const userId = typeof context.userId === 'string' ? context.userId.trim() : '';
	if (!sessionId || !userId) {
		return { found: false, message: SAVED_TEXT_UNAVAILABLE_MESSAGE };
	}

	const ordinal = parseChatSavedTextRef(args?.ref);
	const row =
		ordinal === null ? null : await loadSavedTextRow(context, sessionId, userId, ordinal);
	const content = row ? await loadMessageContent(context, sessionId, userId, row) : null;
	if (!row || content === null) {
		return notFound(await listSavedTextRefs(context, sessionId, userId));
	}

	const text = content;
	const ref = formatChatSavedTextRef(row.ordinal);
	const parts = usableParts(row.parts, text);
	const base = {
		found: true,
		ref,
		label: typeof row.label === 'string' && row.label.trim() ? row.label.trim() : null,
		kind: row.label_kind ?? null,
		source_kind: row.source_kind,
		file_names: Array.isArray(row.file_names)
			? row.file_names.filter((name): name is string => typeof name === 'string')
			: [],
		total_chars: text.length,
		parts_total: parts.length
	};

	const find = typeof args.find === 'string' ? args.find.trim() : '';
	if (find.length > SAVED_TEXT_FIND_MAX_CHARS) {
		return {
			...base,
			part: null,
			content: null,
			match: 'none',
			total_matches: 0,
			passages: [],
			message: `find takes up to ${SAVED_TEXT_FIND_MAX_CHARS} characters, and this was ${find.length}. Look for a few distinctive words instead.`
		};
	}
	if (find) {
		return {
			...base,
			...findInSavedText(text, parts, ref, find),
			notice: SAVED_TEXT_USER_MATERIAL_NOTICE
		};
	}

	const requestedPart = normalizeInteger(args.part);
	const requestedOffset = normalizeInteger(args.offset);
	const budget = CHAT_SAVED_TEXT_READ_BUDGET_CHARS;

	if (requestedPart !== null) {
		const part = parts.find((entry) => entry.n === requestedPart);
		if (!part) {
			return {
				...base,
				part: requestedPart,
				content: null,
				...partList(parts, text),
				message:
					parts.length === 1
						? `There is no part ${requestedPart}. This text has one part: read it with read_saved_text {"ref":"${ref}"}.`
						: `There is no part ${requestedPart}. This text has parts 1 to ${parts.length}.`
			};
		}
		return {
			...base,
			...readPart(text, parts, part, ref, requestedOffset, budget),
			notice: SAVED_TEXT_USER_MATERIAL_NOTICE
		};
	}

	if (requestedOffset !== null) {
		return {
			...base,
			...readFromOffset(text, parts, ref, requestedOffset, budget),
			notice: SAVED_TEXT_USER_MATERIAL_NOTICE
		};
	}

	if (text.length <= budget) {
		return {
			...base,
			part: null,
			content: text,
			offset: 0,
			truncated: false,
			next_offset: null,
			message: `The whole text (${text.length} characters).`,
			notice: SAVED_TEXT_USER_MATERIAL_NOTICE
		};
	}

	// Too long for one call: the first 12,000 characters whatever the part lines (many short
	// parts must not make the first read tiny), the part list to jump with, and next_offset.
	const end = documentSliceEnd(text, 0, budget);
	return {
		...base,
		part: null,
		content: text.slice(0, end),
		offset: 0,
		truncated: true,
		next_offset: end,
		...partList(parts, text),
		message: `This text is ${text.length} characters in ${parts.length} parts, too long for one read. Returned characters 0 to ${end}. To read on, call read_saved_text {"ref":"${ref}","offset":${end}}; to jump, pass a part number from parts, or look for words with {"ref":"${ref}","find":"words"}.`,
		notice: SAVED_TEXT_USER_MATERIAL_NOTICE
	};
}

// ============================================
// QUERIES (always chat AND user)
// ============================================

async function loadSavedTextRow(
	context: AgenticChatSharedReadContextV1,
	sessionId: string,
	userId: string,
	ordinal: number
): Promise<SavedTextRow | null> {
	const { data, error } = await untypedClient(context)
		.from('chat_saved_texts')
		.select(SAVED_TEXT_COLUMNS)
		.eq('session_id', sessionId)
		.eq('user_id', userId)
		.eq('ordinal', ordinal)
		.maybeSingle();
	if (error) throw new Error(SAVED_TEXT_LOAD_ERROR);
	const row = data as unknown as SavedTextRow | null;
	// Belt and braces: a row that is not this chat's and this user's is never read.
	if (!row || row.session_id !== sessionId || row.user_id !== userId) return null;
	return row;
}

async function loadMessageContent(
	context: AgenticChatSharedReadContextV1,
	sessionId: string,
	userId: string,
	row: SavedTextRow
): Promise<string | null> {
	const { data, error } = await untypedClient(context)
		.from('chat_messages')
		.select('id, session_id, user_id, content')
		.eq('id', row.message_id)
		.eq('session_id', sessionId)
		.eq('user_id', userId)
		.maybeSingle();
	if (error) throw new Error(SAVED_TEXT_LOAD_ERROR);
	const message = data as unknown as {
		session_id?: unknown;
		user_id?: unknown;
		content?: unknown;
	} | null;
	if (!message || message.session_id !== sessionId || message.user_id !== userId) return null;
	return typeof message.content === 'string' ? message.content : null;
}

async function listSavedTextRefs(
	context: AgenticChatSharedReadContextV1,
	sessionId: string,
	userId: string
): Promise<string[]> {
	const { data, error } = await untypedClient(context)
		.from('chat_saved_texts')
		.select('ordinal')
		.eq('session_id', sessionId)
		.eq('user_id', userId)
		.order('ordinal', { ascending: true })
		.limit(SAVED_TEXT_REF_LIST_MAX);
	if (error) throw new Error(SAVED_TEXT_LOAD_ERROR);
	const rows = Array.isArray(data) ? (data as unknown as Array<{ ordinal?: unknown }>) : [];
	return rows
		.map((entry) => entry.ordinal)
		.filter((value): value is number => Number.isInteger(value) && (value as number) > 0)
		.map(formatChatSavedTextRef);
}

function notFound(refs: string[]): ReadSavedTextResultV1 {
	return {
		found: false,
		available_refs: refs,
		message:
			refs.length > 0
				? `No saved text with that ref in this chat. Saved texts in this chat: ${refs.join(', ')}. Use one of those refs.`
				: 'This chat has no saved text.'
	};
}

// ============================================
// PARTS
// ============================================

/**
 * The stored part list when it fits this text: numbered 1..N in order, no gaps, no overlap,
 * covering the whole text. Otherwise (a part list that does not match the message any more)
 * parts are rebuilt by size at line ends, so every character stays readable.
 */
function usableParts(raw: unknown, text: string): ChatSavedTextPartV1[] {
	const stored = Array.isArray(raw) ? raw : [];
	const parts: ChatSavedTextPartV1[] = [];
	let cursor = 0;
	for (const [index, entry] of stored.entries()) {
		if (!entry || typeof entry !== 'object') break;
		const { n, start, end, title } = entry as Record<string, unknown>;
		if (
			n !== index + 1 ||
			start !== cursor ||
			!Number.isInteger(end) ||
			(end as number) <= cursor ||
			(end as number) > text.length
		) {
			break;
		}
		parts.push({
			n: index + 1,
			start: cursor,
			end: end as number,
			title:
				typeof title === 'string' && title.trim() ? title.trim() : firstWords(text, cursor)
		});
		cursor = end as number;
	}
	if (parts.length > 0 && parts.length === stored.length && cursor === text.length) return parts;
	return partsBySize(text);
}

function partsBySize(text: string): ChatSavedTextPartV1[] {
	if (text.length === 0) return [{ n: 1, start: 0, end: 0, title: '' }];
	const parts: ChatSavedTextPartV1[] = [];
	let start = 0;
	while (start < text.length) {
		const end = documentSliceEnd(text, start, CHAT_SAVED_TEXT_PART_MAX_CHARS);
		parts.push({ n: parts.length + 1, start, end, title: firstWords(text, start) });
		start = end;
	}
	return parts;
}

/** The first non-empty line from `start`, cut to the part title length. */
function firstWords(text: string, start: number): string {
	const window = text.slice(start, start + 400);
	const line = window
		.split('\n')
		.map((entry) => entry.trim())
		.find((entry) => entry.length > 0);
	if (!line) return '';
	return line.length > CHAT_SAVED_TEXT_PART_TITLE_MAX_CHARS
		? `${line.slice(0, CHAT_SAVED_TEXT_PART_TITLE_MAX_CHARS - 3).trimEnd()}...`
		: line;
}

function partList(
	parts: readonly ChatSavedTextPartV1[],
	text: string
): { parts: SavedTextPartListEntryV1[]; parts_omitted?: number } {
	const listed = parts.slice(0, SAVED_TEXT_PART_LIST_MAX).map((part) => ({
		n: part.n,
		title: part.title || firstWords(text, part.start),
		chars: part.end - part.start
	}));
	const omitted = parts.length - listed.length;
	return omitted > 0 ? { parts: listed, parts_omitted: omitted } : { parts: listed };
}

function partAt(parts: readonly ChatSavedTextPartV1[], offset: number): ChatSavedTextPartV1 {
	return (
		parts.find((part) => offset >= part.start && offset < part.end) ?? parts[parts.length - 1]!
	);
}

// ============================================
// READS
// ============================================

type ReadSlice = {
	part: number | null;
	content: string;
	offset: number;
	truncated: boolean;
	next_offset: number | null;
	message: string;
};

/** One part, from its start or from `offset` inside it, cut at the budget on a line end. */
function readPart(
	text: string,
	parts: readonly ChatSavedTextPartV1[],
	part: ChatSavedTextPartV1,
	ref: string,
	offset: number | null,
	budget: number
): ReadSlice {
	const start = offset === null ? part.start : Math.min(Math.max(offset, part.start), part.end);
	const label = `Part ${part.n} of ${parts.length}${part.title ? ` ("${part.title}")` : ''}`;
	if (start >= part.end && part.end > part.start) {
		return {
			part: part.n,
			content: '',
			offset: start,
			truncated: false,
			next_offset: null,
			message:
				part.n < parts.length
					? `${label} ends at character ${part.end}; nothing is left in it. Read part ${part.n + 1} next.`
					: `${label} ends at character ${part.end}, the end of the text.`
		};
	}
	const end = documentSliceEnd(text.slice(0, part.end), start, budget);
	const truncated = end < part.end;
	let message: string;
	if (truncated) {
		message = `${label}: characters ${start} to ${end}; the part ends at ${part.end}. To read on, call read_saved_text {"ref":"${ref}","part":${part.n},"offset":${end}}.`;
	} else if (part.n < parts.length) {
		message = `${label}: characters ${start} to ${end}. The next part is read_saved_text {"ref":"${ref}","part":${part.n + 1}}.`;
	} else {
		message = `${label}: characters ${start} to ${end}, the end of the text.`;
	}
	return {
		part: part.n,
		content: text.slice(start, end),
		offset: start,
		truncated,
		next_offset: truncated ? end : null,
		message
	};
}

/** From `offset` on, across parts, cut at the budget on a line end. */
function readFromOffset(
	text: string,
	parts: readonly ChatSavedTextPartV1[],
	ref: string,
	offset: number,
	budget: number
): ReadSlice {
	const start = Math.min(offset, text.length);
	if (start >= text.length) {
		return {
			part: null,
			content: '',
			offset: start,
			truncated: false,
			next_offset: null,
			message: `Offset ${start} is at the end of the text (${text.length} characters); nothing is left to read.`
		};
	}
	const end = documentSliceEnd(text, start, budget);
	const truncated = end < text.length;
	return {
		part: partAt(parts, start).n,
		content: text.slice(start, end),
		offset: start,
		truncated,
		next_offset: truncated ? end : null,
		message: truncated
			? `Characters ${start} to ${end} of ${text.length}. To read on, call read_saved_text {"ref":"${ref}","offset":${end}}.`
			: `Characters ${start} to ${end} of ${text.length}, the end of the text.`
	};
}

// ============================================
// FIND (plain text match)
// ============================================

type Span = { start: number; end: number };

function escapeForPattern(word: string): string {
	return word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findInSavedText(
	text: string,
	parts: readonly ChatSavedTextPartV1[],
	ref: string,
	find: string
): Omit<ReadSavedTextResultV1, 'found'> {
	const words = find.split(/\s+/).filter((word) => word.length > 0);
	const quoted = `"${find}"`;

	// 1. The whole phrase, any spacing or line breaks between its words, any case.
	const phrase = new RegExp(words.map(escapeForPattern).join('\\s+'), 'gi');
	const hits: Span[] = [];
	for (const match of text.matchAll(phrase)) {
		if (match[0].length === 0) continue;
		hits.push({ start: match.index!, end: match.index! + match[0].length });
	}
	if (hits.length > 0) {
		const windows: Span[] = [];
		for (const hit of hits) {
			const last = windows[windows.length - 1];
			// A hit inside the last passage is counted, not shown twice.
			if (last && hit.start < last.end) continue;
			windows.push(passageWindow(text, hit));
		}
		const passages = windows
			.slice(0, SAVED_TEXT_FIND_MAX_PASSAGES)
			.map((span) => toPassage(text, parts, span));
		return {
			part: null,
			content: null,
			find,
			match: 'phrase',
			total_matches: hits.length,
			passages,
			message:
				`${quoted} appears ${hits.length} time${hits.length === 1 ? '' : 's'}; ${passages.length} passage${passages.length === 1 ? '' : 's'} shown.` +
				(windows.length > passages.length
					? ` More passages exist: read the parts around them by part number.`
					: '')
		};
	}

	// 2. Passages that hold every word, anchored on the rarest word.
	if (words.length > 1) {
		const patterns = words.map((word) => new RegExp(escapeForPattern(word), 'gi'));
		const occurrences = patterns.map((pattern) =>
			[...text.matchAll(pattern)].map((match) => ({
				start: match.index!,
				end: match.index! + match[0].length
			}))
		);
		if (occurrences.every((list) => list.length > 0)) {
			let anchor = 0;
			for (let index = 1; index < occurrences.length; index += 1) {
				if (occurrences[index]!.length < occurrences[anchor]!.length) anchor = index;
			}
			const tests = words.map((word) => new RegExp(escapeForPattern(word), 'i'));
			const windows: Span[] = [];
			for (const hit of occurrences[anchor]!) {
				const last = windows[windows.length - 1];
				if (last && hit.start < last.end) continue;
				const span = passageWindow(text, hit);
				const slice = text.slice(span.start, span.end);
				if (tests.every((test) => test.test(slice))) windows.push(span);
			}
			if (windows.length > 0) {
				const passages = windows
					.slice(0, SAVED_TEXT_FIND_MAX_PASSAGES)
					.map((span) => toPassage(text, parts, span));
				return {
					part: null,
					content: null,
					find,
					match: 'all_words',
					total_matches: windows.length,
					passages,
					message:
						`The exact phrase ${quoted} is not in the text. ${windows.length} passage${windows.length === 1 ? ' holds' : 's hold'} all of the words; ${passages.length} shown.` +
						(windows.length > passages.length
							? ' Read the parts around the others by part number.'
							: '')
				};
			}
		}
	}

	return {
		part: null,
		content: null,
		find,
		match: 'none',
		total_matches: 0,
		passages: [],
		...partList(parts, text),
		message: `No passage contains ${quoted}. This is a plain text match, not a meaning match: try other words the text would use, or read it by part with read_saved_text {"ref":"${ref}","part":1}.`
	};
}

/** About 600 characters around a hit, moved out to line ends when one is near. */
function passageWindow(text: string, hit: Span): Span {
	const half = Math.floor(SAVED_TEXT_FIND_PASSAGE_CHARS / 2);
	const center = Math.floor((hit.start + hit.end) / 2);
	let start = Math.min(hit.start, Math.max(0, center - half));
	let end = Math.max(hit.end, Math.min(text.length, center + half));

	const lineStart = text.lastIndexOf('\n', start - 1);
	if (lineStart >= 0 && start - (lineStart + 1) <= SAVED_TEXT_FIND_SNAP_CHARS) {
		start = lineStart + 1;
	} else if (lineStart < 0 && start <= SAVED_TEXT_FIND_SNAP_CHARS) {
		start = 0;
	}
	const lineEnd = text.indexOf('\n', end);
	if (lineEnd >= 0 && lineEnd - end <= SAVED_TEXT_FIND_SNAP_CHARS) {
		end = lineEnd;
	} else if (lineEnd < 0 && text.length - end <= SAVED_TEXT_FIND_SNAP_CHARS) {
		end = text.length;
	}
	return fitAroundHit(text, { start, end: Math.max(end, hit.end) }, hit);
}

/**
 * Shrinks a passage around its hit until it holds at most SAVED_TEXT_FIND_PASSAGE_MAX_CHARS
 * characters and its JSON text at most SAVED_TEXT_FIND_PASSAGE_MAX_SERIALIZED_CHARS, so five
 * passages always fit the payload room whatever the text holds. Trims the side with more room
 * first; a hit longer than the bound keeps its start.
 */
function fitAroundHit(text: string, span: Span, hit: Span): Span {
	let start = span.start;
	let end = span.end;
	for (let attempt = 0; attempt < 64; attempt += 1) {
		const length = end - start;
		const serialized = JSON.stringify(text.slice(start, end)).length;
		const rawOver = length - SAVED_TEXT_FIND_PASSAGE_MAX_CHARS;
		const serializedOver = serialized - SAVED_TEXT_FIND_PASSAGE_MAX_SERIALIZED_CHARS;
		if ((rawOver <= 0 && serializedOver <= 0) || length <= 1) break;
		// Raw characters to drop: the JSON overage at this passage's average JSON cost per
		// character, so a dense passage is not cut far below the bound. The loop repeats
		// until it fits.
		const over = Math.max(
			1,
			rawOver,
			serializedOver > 0 ? Math.ceil((serializedOver * length) / serialized) : 0
		);
		const roomBefore = Math.max(0, hit.start - start);
		const roomAfter = Math.max(0, end - hit.end);
		if (roomBefore + roomAfter === 0) {
			end = Math.max(start + 1, end - over);
			continue;
		}
		let cutBefore = Math.min(roomBefore, Math.ceil(over / 2));
		const cutAfter = Math.min(roomAfter, over - cutBefore);
		cutBefore = Math.min(roomBefore, over - cutAfter);
		start += cutBefore;
		end -= cutAfter;
	}
	// Never split a surrogate pair at either edge.
	if (end > start + 1 && isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
	if (start > 0 && start < end - 1 && isLowSurrogate(text.charCodeAt(start))) start += 1;
	return { start, end };
}

function isHighSurrogate(code: number): boolean {
	return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
	return code >= 0xdc00 && code <= 0xdfff;
}

function toPassage(
	text: string,
	parts: readonly ChatSavedTextPartV1[],
	span: Span
): SavedTextPassageV1 {
	return {
		part: partAt(parts, span.start).n,
		offset: span.start,
		end_offset: span.end,
		text: text.slice(span.start, span.end)
	};
}

function normalizeInteger(value: unknown): number | null {
	const numeric = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
	return typeof numeric === 'number' && Number.isFinite(numeric)
		? Math.max(0, Math.floor(numeric))
		: null;
}
