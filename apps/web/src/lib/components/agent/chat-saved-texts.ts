// apps/web/src/lib/components/agent/chat-saved-texts.ts
//
// Tasker 178: what the person sees of a long message the chat keeps readable ("Saved for this
// chat"). Shapes the browser gets from GET /api/agent/v2/saved-texts, the line and note wording,
// matching a saved text to its message bubble, and the activity line when the chat reads one.
//
// Pure: no Svelte state, no fetch. Shared by the message list, the chat's saved-text client
// (agent-chat-saved-texts.svelte.ts), the tool presenter, the restored timeline, and the server
// routes. People never see the short name the model uses (S1), a tool name, or an id.
import type { ChatSavedTextLabelStatus, ChatSavedTextSourceKind } from '@buildos/shared-types';
import { parseChatSavedTextRef } from '@buildos/shared-types';
import type { UIMessage } from './agent-chat.types';

/** One saved text, as the screen needs it. */
export interface ChatSavedTextEntry {
	id: string;
	message_id: string;
	/** The message's `metadata.client_turn_id`: the live bubble keeps a client-made id. */
	client_turn_id: string | null;
	/** Never shown. Only matches a read ("S1") to its label. */
	ordinal: number;
	label: string | null;
	label_status: ChatSavedTextLabelStatus;
	source_kind: ChatSavedTextSourceKind;
	file_names: string[];
	/** The document a "Save to project" tap made, when it still exists. */
	saved_document_id: string | null;
}

/** Where "Save to project" puts the copy. */
export interface ChatSavedTextDestination {
	kind: 'project' | 'workspace';
	project_id: string | null;
	name: string | null;
	/** More than one person is on the project, so they will see the document. */
	shared: boolean;
}

export interface ChatSavedTextsResponse {
	enabled: boolean;
	savedTexts: ChatSavedTextEntry[];
	destination?: ChatSavedTextDestination | null;
}

export interface ChatSavedTextSaveResponse {
	document: { id: string; project_id: string; title: string };
	destination: ChatSavedTextDestination;
	already_saved: boolean;
	/** Set when the copy exists but its first version was not recorded in history. */
	version_warning?: string | null;
}

export type ChatSavedTextSaveState =
	| { status: 'idle' }
	| { status: 'saving' }
	| { status: 'saved'; documentId: string; warning?: string | null }
	| { status: 'failed' };

/** What the message list needs from the chat's saved-text client. */
export interface ChatSavedTextsView {
	forMessage(message: UIMessage): ChatSavedTextEntry | null;
	readonly destination: ChatSavedTextDestination | null;
	saveState(savedTextId: string): ChatSavedTextSaveState;
	saveToProject(savedTextId: string): Promise<void>;
}

export const SAVED_TEXT_LINE_LEAD = 'Saved for this chat';
export const SAVED_TEXT_NOTE =
	'BuildOS keeps this text so it can look things up later in this chat. It is not in your project, and it goes away when you delete the chat.';
/**
 * The save button says where the copy goes, from what the server reports: the chat's
 * project, or the person's Workspace (an Everything chat, or a project they cannot write to).
 */
export function savedTextSaveLabel(destination: ChatSavedTextDestination): string {
	return destination.kind === 'project' ? 'Save to project' : 'Save to Workspace';
}

/** After the save: "Saved to <project name>" or "Saved to your Workspace". */
export function savedTextSavedLabel(destination: ChatSavedTextDestination): string {
	if (destination.kind !== 'project') return 'Saved to your Workspace';
	const name = cleanText(destination.name);
	return name ? `Saved to ${name}` : 'Saved to the project';
}

export const SAVED_TEXT_SHARED_NOTE = 'People on this project will be able to see it.';
export const SAVED_TEXT_SAVE_FAILED = 'It could not be saved, so please try again.';

function cleanText(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const text = value.replace(/\s+/g, ' ').trim();
	return text ? text : null;
}

function firstFileName(fileNames: unknown): string | null {
	if (!Array.isArray(fileNames)) return null;
	for (const name of fileNames) {
		const clean = cleanText(name);
		if (clean) return clean;
	}
	return null;
}

/** "Saved for this chat", then ": <label>" once it lands, or ": <file name>" before that. */
export function savedTextLineText(
	entry: Pick<ChatSavedTextEntry, 'label' | 'source_kind' | 'file_names'>
): string {
	const label = cleanText(entry.label);
	if (label) return `${SAVED_TEXT_LINE_LEAD}: ${label}`;
	const file = entry.source_kind === 'attached_file' ? firstFileName(entry.file_names) : null;
	return file ? `${SAVED_TEXT_LINE_LEAD}: ${file}` : SAVED_TEXT_LINE_LEAD;
}

function messageClientTurnId(message: UIMessage): string | null {
	const value = (message.metadata as Record<string, unknown> | undefined)?.client_turn_id;
	return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * The saved text of one user bubble. The live bubble keeps a client-made id until the chat is
 * reloaded, so the turn's client id is tried first, then the message id (restored chats).
 */
export function findSavedTextForMessage(
	entries: readonly ChatSavedTextEntry[],
	message: UIMessage
): ChatSavedTextEntry | null {
	if (message.type !== 'user' || entries.length === 0) return null;
	const clientTurnId = messageClientTurnId(message);
	if (clientTurnId) {
		const byTurn = entries.find((entry) => entry.client_turn_id === clientTurnId);
		if (byTurn) return byTurn;
	}
	return entries.find((entry) => entry.message_id === message.id) ?? null;
}

/** The parts of a saved text an activity line may name. Never the text. */
export interface ChatSavedTextActivityInfo {
	label: string | null;
	source_kind: string | null;
	file_names: string[];
}

/** Reads label, source kind and file names from a stored read trace or a live result. */
export function savedTextActivityInfoFromRecord(
	record: Record<string, unknown> | null | undefined
): ChatSavedTextActivityInfo | null {
	if (!record) return null;
	const label = cleanText(record.label);
	const sourceKind = cleanText(record.source_kind);
	const fileNames = Array.isArray(record.file_names)
		? record.file_names.filter((name): name is string => typeof name === 'string')
		: [];
	if (!label && !sourceKind && fileNames.length === 0) {
		// Some stored results keep the tool's answer one level down.
		for (const key of ['result', 'data'] as const) {
			const nested = record[key];
			if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
				const info = savedTextActivityInfoFromRecord(nested as Record<string, unknown>);
				if (info) return info;
			}
		}
		return null;
	}
	return { label, source_kind: sourceKind, file_names: fileNames };
}

/** The saved text a read names, from its short name in the arguments. */
export function savedTextOrdinalFromArgs(args: Record<string, unknown> | null | undefined) {
	return parseChatSavedTextRef(args?.ref);
}

/**
 * The activity line for one read of a saved text: "Reading your pasted text: <label>",
 * "Reading plan.xlsx" for an attached file, "Searching your pasted text: <label>" for a
 * look-up inside it. Never the short name in the arguments, never the tool name.
 */
export function savedTextReadDescriptor(
	args: Record<string, unknown> | null | undefined,
	info: ChatSavedTextActivityInfo | null
): { action: string; target?: string } {
	const searching = typeof args?.find === 'string' && args.find.trim().length > 0;
	const verb = searching ? 'Searching' : 'Reading';
	const file = info?.source_kind === 'attached_file' ? firstFileName(info.file_names) : null;
	if (file) return { action: `${verb} ${file}` };
	const label = cleanText(info?.label);
	return label
		? { action: `${verb} your pasted text`, target: label }
		: { action: `${verb} your pasted text` };
}
