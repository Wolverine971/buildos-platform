// apps/web/src/lib/components/agent/agent-chat-saved-texts.svelte.ts
//
// Tasker 178: one chat's saved texts in the browser, for the "Saved for this chat" line under a
// long message and the read wording in the activity line.
//
// - Loads once when a chat opens.
// - After the person sends a long message from this page, asks again with backoff until that
//   message's row appears, then until its label is no longer pending, and gives up after about
//   45 seconds either way. The row is written a moment after the send is accepted, and the label
//   a few seconds later by a background job.
// - Once the server says the feature is off (switch off, or the table is not there yet), it
//   never asks again for the rest of the page.
// - No realtime subscription: the table is not in the realtime publication, and one table the
//   publication does not know breaks the whole channel.
import { CHAT_SAVED_TEXT_MIN_CHARS } from '@buildos/shared-types';
import type { UIMessage } from './agent-chat.types';
import {
	findSavedTextForMessage,
	type ChatSavedTextActivityInfo,
	type ChatSavedTextDestination,
	type ChatSavedTextEntry,
	type ChatSavedTextSaveResponse,
	type ChatSavedTextSaveState,
	type ChatSavedTextsResponse,
	type ChatSavedTextsView
} from './chat-saved-texts';

export const SAVED_TEXTS_ENDPOINT = '/api/agent/v2/saved-texts';
/** Stop asking about one sent message after this long. */
export const SAVED_TEXT_POLL_CAP_MS = 45_000;
/** Waits between asks after a long send; the last one repeats until the cap. */
export const SAVED_TEXT_POLL_DELAYS_MS = [1_500, 2_500, 4_000, 6_000, 8_000, 10_000] as const;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ChatSavedTextsOptions {
	fetch?: FetchLike;
	now?: () => number;
	setTimeout?: (fn: () => void, ms: number) => unknown;
	clearTimeout?: (handle: unknown) => void;
	/** Shared "the server said off" flag; defaults to one for the whole page. */
	page?: { disabled: boolean };
}

/** One flag per page load: once the server says off, no chat on this page asks again. */
const PAGE_STATE = { disabled: false };

/** Tests only: a fresh page. */
export function resetSavedTextsPageForTests(): void {
	PAGE_STATE.disabled = false;
}

type Chase = { key: string; messageId: string; clientTurnId: string | null; startedAt: number };

function clientTurnIdOf(message: UIMessage): string | null {
	const value = (message.metadata as Record<string, unknown> | undefined)?.client_turn_id;
	return typeof value === 'string' && value.length > 0 ? value : null;
}

function readEnvelope<T>(body: unknown): T | null {
	if (!body || typeof body !== 'object') return null;
	const record = body as { success?: unknown; data?: unknown };
	if (record.success !== true || !record.data || typeof record.data !== 'object') return null;
	return record.data as T;
}

export class ChatSavedTexts implements ChatSavedTextsView {
	entries = $state<ChatSavedTextEntry[]>([]);
	destination = $state<ChatSavedTextDestination | null>(null);
	#saveStates = $state<Record<string, ChatSavedTextSaveState>>({});

	#sessionId: string | null = null;
	#chases = new Map<string, Chase>();
	#attempt = 0;
	#timer: unknown = null;
	#inFlight = false;
	#generation = 0;
	#fetch: FetchLike;
	#now: () => number;
	#setTimeout: (fn: () => void, ms: number) => unknown;
	#clearTimeout: (handle: unknown) => void;
	#page: { disabled: boolean };

	constructor(options: ChatSavedTextsOptions = {}) {
		this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
		this.#now = options.now ?? (() => Date.now());
		this.#setTimeout = options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
		this.#clearTimeout =
			options.clearTimeout ??
			((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
		this.#page = options.page ?? PAGE_STATE;
	}

	get sessionId(): string | null {
		return this.#sessionId;
	}

	/** True while the client is waiting to ask again. */
	get polling(): boolean {
		return this.#timer !== null || this.#inFlight;
	}

	forMessage(message: UIMessage): ChatSavedTextEntry | null {
		return findSavedTextForMessage(this.entries, message);
	}

	/** The label and file names behind a read's short name, for the activity line. */
	byOrdinal(ordinal: number | null): ChatSavedTextActivityInfo | null {
		if (ordinal === null) return null;
		const entry = this.entries.find((candidate) => candidate.ordinal === ordinal);
		return entry
			? { label: entry.label, source_kind: entry.source_kind, file_names: entry.file_names }
			: null;
	}

	saveState(savedTextId: string): ChatSavedTextSaveState {
		return this.#saveStates[savedTextId] ?? { status: 'idle' };
	}

	/**
	 * Call whenever the chat or its messages change. Opening a chat loads it once; a long
	 * message sent from this page starts the short wait for its row and label.
	 */
	sync(sessionId: string | null, messages: readonly UIMessage[]): void {
		if (this.#page.disabled) return;
		if (sessionId !== this.#sessionId) {
			this.#reset();
			this.#sessionId = sessionId;
			if (sessionId) {
				const generation = this.#generation;
				void this.#request().then(() => {
					if (generation === this.#generation) this.#schedule();
				});
			}
		}
		if (!sessionId) return;
		// A send the server refused removes its bubble: stop asking about that message.
		const present = new Set<string>();
		for (const message of messages) {
			if (message.type !== 'user') continue;
			present.add(message.id);
			const clientTurnId = clientTurnIdOf(message);
			if (clientTurnId) present.add(clientTurnId);
		}
		for (const [key, chase] of this.#chases) {
			if (!present.has(key) && !present.has(chase.messageId)) this.#chases.delete(key);
		}
		if (this.#chases.size === 0 && this.#timer !== null) {
			this.#clearTimeout(this.#timer);
			this.#timer = null;
		}

		let added = false;
		for (const message of messages) {
			if (message.type !== 'user' || message.delivery === undefined) continue;
			if ((message.content?.length ?? 0) < CHAT_SAVED_TEXT_MIN_CHARS) continue;
			const clientTurnId = clientTurnIdOf(message);
			const key = clientTurnId ?? message.id;
			const known = this.#chases.get(key);
			if (known) {
				// The bubble's id changes to the stored one when the send is accepted.
				known.messageId = message.id;
				continue;
			}
			this.#chases.set(key, {
				key,
				messageId: message.id,
				clientTurnId,
				startedAt: this.#now()
			});
			added = true;
		}
		if (added) {
			this.#attempt = 0;
			this.#schedule();
		}
	}

	async saveToProject(savedTextId: string): Promise<void> {
		const current = this.saveState(savedTextId);
		if (current.status === 'saving' || current.status === 'saved') return;
		this.#setSaveState(savedTextId, { status: 'saving' });
		try {
			const response = await this.#fetch(
				`${SAVED_TEXTS_ENDPOINT}/${encodeURIComponent(savedTextId)}/save-to-project`,
				{ method: 'POST' }
			);
			const body = await response.json().catch(() => null);
			const data = response.ok ? readEnvelope<ChatSavedTextSaveResponse>(body) : null;
			if (!data?.document?.id) throw new Error('Save to project failed');
			this.#setSaveState(savedTextId, {
				status: 'saved',
				documentId: data.document.id,
				warning: data.version_warning ?? null
			});
			this.entries = this.entries.map((entry) =>
				entry.id === savedTextId ? { ...entry, saved_document_id: data.document.id } : entry
			);
			if (data.destination) this.destination = data.destination;
		} catch {
			this.#setSaveState(savedTextId, { status: 'failed' });
		}
	}

	dispose(): void {
		this.#reset();
		this.#sessionId = null;
	}

	#setSaveState(savedTextId: string, state: ChatSavedTextSaveState): void {
		this.#saveStates = { ...this.#saveStates, [savedTextId]: state };
	}

	#reset(): void {
		this.#generation += 1;
		if (this.#timer !== null) this.#clearTimeout(this.#timer);
		this.#timer = null;
		this.#inFlight = false;
		this.#chases.clear();
		this.#attempt = 0;
		this.entries = [];
		this.destination = null;
		this.#saveStates = {};
	}

	/** The sent messages still worth asking about: no row yet, or a label still pending. */
	#openChases(): Chase[] {
		const now = this.#now();
		const open: Chase[] = [];
		for (const chase of this.#chases.values()) {
			if (now - chase.startedAt >= SAVED_TEXT_POLL_CAP_MS) continue;
			const entry = this.entries.find(
				(candidate) =>
					(chase.clientTurnId !== null &&
						candidate.client_turn_id === chase.clientTurnId) ||
					candidate.message_id === chase.messageId
			);
			if (!entry || entry.label_status === 'pending') open.push(chase);
		}
		return open;
	}

	#schedule(): void {
		if (this.#page.disabled || !this.#sessionId) return;
		if (this.#timer !== null || this.#inFlight) return;
		const open = this.#openChases();
		if (open.length === 0) return;
		const now = this.#now();
		const remaining = Math.max(
			...open.map((chase) => SAVED_TEXT_POLL_CAP_MS - (now - chase.startedAt))
		);
		const step =
			SAVED_TEXT_POLL_DELAYS_MS[
				Math.min(this.#attempt, SAVED_TEXT_POLL_DELAYS_MS.length - 1)
			] ?? 10_000;
		if (step >= remaining) return;
		this.#attempt += 1;
		const generation = this.#generation;
		this.#timer = this.#setTimeout(() => {
			this.#timer = null;
			if (generation !== this.#generation) return;
			void this.#request().then(() => {
				if (generation === this.#generation) this.#schedule();
			});
		}, step);
	}

	async #request(): Promise<void> {
		const sessionId = this.#sessionId;
		if (!sessionId || this.#page.disabled || this.#inFlight) return;
		const generation = this.#generation;
		this.#inFlight = true;
		try {
			const params = new URLSearchParams({ session_id: sessionId });
			if (!this.destination) params.set('include', 'destination');
			const response = await this.#fetch(`${SAVED_TEXTS_ENDPOINT}?${params.toString()}`);
			if (generation !== this.#generation) return;
			if (!response.ok) return;
			const data = readEnvelope<ChatSavedTextsResponse>(
				await response.json().catch(() => null)
			);
			if (generation !== this.#generation || !data) return;
			if (data.enabled === false) {
				this.#page.disabled = true;
				this.#reset();
				return;
			}
			this.entries = Array.isArray(data.savedTexts) ? data.savedTexts : [];
			if (data.destination) this.destination = data.destination;
		} catch {
			// A failed ask shows nothing; the next send or the cap decides what happens.
		} finally {
			if (generation === this.#generation) this.#inFlight = false;
		}
	}
}

export function createChatSavedTexts(options?: ChatSavedTextsOptions): ChatSavedTexts {
	return new ChatSavedTexts(options);
}
