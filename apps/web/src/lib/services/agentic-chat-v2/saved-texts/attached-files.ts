// apps/web/src/lib/services/agentic-chat-v2/saved-texts/attached-files.ts
//
// Tasker 178, section 7: the files a person attached to one chat message.
//
// The composer knows when it put a file's text into the message box (and, for a PDF, which
// saved file it is). It sends that list with the message. The server stores it in the user
// message's metadata as `attached_files`, and a saved text made from that message is recorded
// as an attached file with its names and the PDF's file id.
//
// The list always comes from what the composer did. Nothing here reads the "Attached file:"
// line back out of the message text: the person may have edited it. The one text check is an
// exact match on the first line the composer itself inserted, so a block the person deleted
// before sending does not send a stale entry.
//
// Safe in the browser and on the server: no server-only imports.
import type { ChatSavedTextSourceKind } from '@buildos/shared-types';

export const CHAT_ATTACHED_FILES_MAX = 10;
export const CHAT_ATTACHED_FILE_NAME_MAX_CHARS = 255;
export const CHAT_ATTACHED_FILE_KINDS = ['document', 'pdf'] as const;
export type ChatAttachedFileKind = (typeof CHAT_ATTACHED_FILE_KINDS)[number];

/** The user message metadata key that holds the list. */
export const ATTACHED_FILES_METADATA_KEY = 'attached_files';

/** One attached file, as the browser sends it with a message. */
export type ChatAttachedFileV1 = {
	name: string;
	kind: ChatAttachedFileKind;
	/** The saved file's id, for a PDF. */
	assetId?: string;
};

/** One attached file, as the user message metadata stores it. */
export type ChatAttachedFileMetadataV1 = {
	name: string;
	kind: ChatAttachedFileKind;
	asset_id?: string;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isKind(value: unknown): value is ChatAttachedFileKind {
	return (CHAT_ATTACHED_FILE_KINDS as readonly unknown[]).includes(value);
}

function cleanName(name: string): string {
	return name.trim().slice(0, CHAT_ATTACHED_FILE_NAME_MAX_CHARS).trim();
}

/** The list the server stores in the user message metadata. */
export function attachedFilesToMetadata(
	files: readonly ChatAttachedFileV1[]
): ChatAttachedFileMetadataV1[] {
	return files.slice(0, CHAT_ATTACHED_FILES_MAX).map((file) => ({
		name: file.name,
		kind: file.kind,
		...(file.assetId ? { asset_id: file.assetId.toLowerCase() } : {})
	}));
}

/**
 * The list stored in a user message's metadata, or null when there is none or it is not the
 * shape this module writes. A malformed list is treated as no list at all.
 */
export function readAttachedFilesFromMetadata(
	metadata: unknown
): ChatAttachedFileMetadataV1[] | null {
	if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
	const list = (metadata as Record<string, unknown>)[ATTACHED_FILES_METADATA_KEY];
	if (!Array.isArray(list) || list.length === 0 || list.length > CHAT_ATTACHED_FILES_MAX) {
		return null;
	}
	const files: ChatAttachedFileMetadataV1[] = [];
	for (const entry of list) {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
		const { name, kind, asset_id: assetId } = entry as Record<string, unknown>;
		if (
			typeof name !== 'string' ||
			name.length === 0 ||
			name.length > CHAT_ATTACHED_FILE_NAME_MAX_CHARS
		) {
			return null;
		}
		if (!isKind(kind)) return null;
		if (assetId !== undefined && (typeof assetId !== 'string' || !UUID_PATTERN.test(assetId))) {
			return null;
		}
		files.push({ name, kind, ...(assetId ? { asset_id: assetId.toLowerCase() } : {}) });
	}
	return files;
}

export type SavedTextSource = {
	sourceKind: ChatSavedTextSourceKind;
	fileNames: string[];
	assetId: string | null;
};

/**
 * What a saved text made from this message records about where it came from. Both writers
 * (the save after admission and the self-heal) call this with the stored message metadata.
 */
export function savedTextSourceFromMessageMetadata(metadata: unknown): SavedTextSource {
	const files = readAttachedFilesFromMetadata(metadata);
	if (!files) return { sourceKind: 'pasted_text', fileNames: [], assetId: null };
	return {
		sourceKind: 'attached_file',
		fileNames: files.map((file) => file.name),
		assetId: files.find((file) => file.kind === 'pdf' && file.asset_id)?.asset_id ?? null
	};
}

/** One attach the composer did, with the exact first line of the block it inserted. */
export type ComposerAttachedFile = ChatAttachedFileV1 & { insertedFirstLine: string };

/** Turn the composer's entries into the list the browser sends. */
export function toSentAttachedFiles(
	entries: readonly ComposerAttachedFile[]
): ChatAttachedFileV1[] {
	return entries.map((entry) => ({
		name: entry.name,
		kind: entry.kind,
		...(entry.assetId ? { assetId: entry.assetId } : {})
	}));
}

function countOccurrences(text: string, needle: string): number {
	if (!needle) return 0;
	let count = 0;
	let from = 0;
	for (;;) {
		const at = text.indexOf(needle, from);
		if (at < 0) return count;
		count += 1;
		from = at + needle.length;
	}
}

/**
 * The entries whose inserted first line is still in the message, oldest first, at most ten.
 * The same file attached twice needs its line twice, so deleting one copy drops one entry.
 */
export function attachedFilesStillInMessage(
	entries: readonly ComposerAttachedFile[],
	message: string
): ComposerAttachedFile[] {
	const remaining = new Map<string, number>();
	const kept: ComposerAttachedFile[] = [];
	for (const entry of entries) {
		const line = entry.insertedFirstLine;
		if (!remaining.has(line)) remaining.set(line, countOccurrences(message, line));
		const left = remaining.get(line)!;
		if (left <= 0) continue;
		remaining.set(line, left - 1);
		kept.push(entry);
		if (kept.length >= CHAT_ATTACHED_FILES_MAX) break;
	}
	return kept;
}

export type ComposerAttachedFiles = {
	/** Record one attach right after its block went into the message box. */
	add(file: ChatAttachedFileV1, insertedBlock: string): void;
	/** The entries still present in this message (what a send carries). */
	forMessage(message: string): ComposerAttachedFile[];
	/** The draft was cleared or replaced: forget every attach. */
	clear(): void;
	/** A draft came back to the box with its attaches (a send that never landed). */
	restore(entries: readonly ComposerAttachedFile[]): void;
};

/** The small list the composer keeps beside its draft. Not reactive: nothing renders it. */
export function createComposerAttachedFiles(): ComposerAttachedFiles {
	let entries: ComposerAttachedFile[] = [];
	return {
		add(file, insertedBlock) {
			const name = cleanName(file.name);
			const insertedFirstLine = insertedBlock.split('\n')[0] ?? '';
			if (!name || !isKind(file.kind) || !insertedFirstLine.trim()) return;
			const assetId =
				file.kind === 'pdf' && file.assetId && UUID_PATTERN.test(file.assetId)
					? file.assetId
					: undefined;
			entries = [
				...entries,
				{ name, kind: file.kind, ...(assetId ? { assetId } : {}), insertedFirstLine }
			];
		},
		forMessage(message) {
			return attachedFilesStillInMessage(entries, message);
		},
		clear() {
			entries = [];
		},
		restore(restored) {
			entries = [...restored, ...entries];
		}
	};
}
