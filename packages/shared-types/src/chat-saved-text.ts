// packages/shared-types/src/chat-saved-text.ts
//
// Tasker 178: a long chat message stays readable for the whole chat.
//
// A "saved text" is one long user message (typed, pasted, dictated, or attached file text).
// The text itself stays in `chat_messages.content`. The `chat_saved_texts` row is a pointer,
// a short label, and a part list. Later messages see a short card and read the text back with
// the `read_saved_text` tool.
//
// This file is the one place for the names and limits the web, the worker, and the runtime
// package share. Deciding that a message becomes a saved text is a size rule only. Code never
// decides what the text means: the label comes from a model through checked fields.

/** A user message this long (JavaScript string length) becomes a saved text. */
export const CHAT_SAVED_TEXT_MIN_CHARS = 1500;

/** The most text one `read_saved_text` call returns. Same bound as `read_document_section`. */
export const CHAT_SAVED_TEXT_READ_BUDGET_CHARS = 12_000;

/** The most text one numbered part holds. */
export const CHAT_SAVED_TEXT_PART_MAX_CHARS = 8_000;

export const CHAT_SAVED_TEXT_PART_TITLE_MAX_CHARS = 60;
export const CHAT_SAVED_TEXT_LABEL_MAX_CHARS = 80;
export const CHAT_SAVED_TEXT_CONTAINS_MAX_CHARS = 240;

export const READ_SAVED_TEXT_TOOL_NAME = 'read_saved_text';
export const LABEL_CHAT_SAVED_TEXT_JOB_TYPE = 'label_chat_saved_text';

export const CHAT_SAVED_TEXT_SOURCE_KINDS = ['pasted_text', 'attached_file'] as const;
export type ChatSavedTextSourceKind = (typeof CHAT_SAVED_TEXT_SOURCE_KINDS)[number];

export const CHAT_SAVED_TEXT_LABEL_KINDS = [
	'notes',
	'draft',
	'instructions',
	'reference',
	'data',
	'transcript',
	'other'
] as const;
export type ChatSavedTextLabelKind = (typeof CHAT_SAVED_TEXT_LABEL_KINDS)[number];

export const CHAT_SAVED_TEXT_LABEL_STATUSES = ['pending', 'labelled', 'failed'] as const;
export type ChatSavedTextLabelStatus = (typeof CHAT_SAVED_TEXT_LABEL_STATUSES)[number];

/**
 * One numbered part of a saved text, stored in `chat_saved_texts.parts`.
 * `start` and `end` are JavaScript string offsets into `chat_messages.content` (`end` is
 * exclusive). Parts are in order, do not overlap, and together cover the whole text.
 * `title` is a heading, a file name, a page mark, or the first words of the part.
 */
export interface ChatSavedTextPartV1 {
	n: number;
	start: number;
	end: number;
	title: string;
}

/** The `chat_saved_texts` row, as the database returns it. */
export interface ChatSavedTextRowV1 {
	id: string;
	created_at: string;
	session_id: string;
	user_id: string;
	message_id: string;
	/** 1, 2, 3 within one chat. The model sees it as S1, S2, S3. People never see it. */
	ordinal: number;
	source_kind: ChatSavedTextSourceKind;
	file_names: string[];
	asset_id: string | null;
	char_count: number;
	content_sha256: string;
	parts: ChatSavedTextPartV1[];
	label: string | null;
	contains: string | null;
	label_kind: ChatSavedTextLabelKind | null;
	label_status: ChatSavedTextLabelStatus;
	labelled_at: string | null;
	/** Set when the person taps "Save to project": the normal document that got a copy. */
	saved_document_id: string | null;
}

/** Metadata of the `label_chat_saved_text` queue job. */
export interface LabelChatSavedTextJobMetadata {
	savedTextId: string;
	sessionId: string;
}

export function isChatSavedTextCandidate(content: string | null | undefined): boolean {
	return typeof content === 'string' && content.length >= CHAT_SAVED_TEXT_MIN_CHARS;
}

/** 1 becomes "S1". The short name the model uses for a saved text inside one chat. */
export function formatChatSavedTextRef(ordinal: number): string {
	return `S${ordinal}`;
}

/** "S1" or "s1" becomes 1. Anything else, including a long id, is null. */
export function parseChatSavedTextRef(ref: unknown): number | null {
	if (typeof ref !== 'string') return null;
	const match = /^s([1-9]\d{0,3})$/i.exec(ref.trim());
	return match ? Number(match[1]) : null;
}

export function chatSavedTextLabelDedupKey(savedTextId: string): string {
	return `chat-saved-text-label:${savedTextId}`;
}
