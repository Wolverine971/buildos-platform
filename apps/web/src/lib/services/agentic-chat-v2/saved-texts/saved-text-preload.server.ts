// apps/web/src/lib/services/agentic-chat-v2/saved-texts/saved-text-preload.server.ts
//
// Tasker 178, the no-wait step. A small saved text that has left the last four messages rides
// the next message whole, so the AI answers from it at once instead of stopping to read it back
// (each read is a second model pass: 1.3 to 6 seconds, measured 2026-12-16).
//
// This file only fetches the text. The history composer decides which texts ride whole, newest
// first, within SAVED_TEXT_SHOWN_WHOLE_MAX_CHARS. Both admission and prewarm call this with the
// same inputs, so a ready-made prompt carries the same history a live turn would build.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ChatSavedTextRowV1, Database } from '@buildos/shared-types';
import { createLogger } from '$lib/utils/logger';
import { SAVED_TEXT_SHOWN_WHOLE_MAX_CHARS } from './saved-text-cards';

const logger = createLogger('AgenticChat:SavedTextPreload');

/** At most this many texts are fetched: 4 x 6,000 characters is the most one call reads. */
export const SAVED_TEXT_PRELOAD_CANDIDATES = 4;

type WindowMessage = {
	role: string;
	content: string;
	sourceMessageId?: string | null;
};

/**
 * The stored text of this chat's newest small saved texts, by message id. Texts already in the
 * loaded window are taken from it; older ones are read in one query scoped to this chat and
 * this user. Never throws: on any failure the missing texts keep their card.
 */
export async function loadSavedTextContents(params: {
	client: SupabaseClient<Database>;
	sessionId: string;
	userId: string;
	savedTexts: ReadonlyArray<Pick<ChatSavedTextRowV1, 'message_id' | 'ordinal' | 'char_count'>>;
	windowMessages: readonly WindowMessage[];
}): Promise<Map<string, string>> {
	const contents = new Map<string, string>();
	const candidates = [...params.savedTexts]
		.filter(
			(text) => text.char_count > 0 && text.char_count <= SAVED_TEXT_SHOWN_WHOLE_MAX_CHARS
		)
		.sort((left, right) => right.ordinal - left.ordinal)
		.slice(0, SAVED_TEXT_PRELOAD_CANDIDATES);
	if (candidates.length === 0) return contents;

	const toFetch: string[] = [];
	for (const text of candidates) {
		const inWindow = params.windowMessages.find(
			(message) => message.role === 'user' && message.sourceMessageId === text.message_id
		);
		// A window copy is used only when it is exactly the stored text (same length as saved).
		if (inWindow && inWindow.content.length === text.char_count) {
			contents.set(text.message_id, inWindow.content);
		} else {
			toFetch.push(text.message_id);
		}
	}
	if (toFetch.length === 0) return contents;

	try {
		const { data, error } = await params.client
			.from('chat_messages')
			.select('id, content')
			.in('id', toFetch)
			.eq('session_id', params.sessionId)
			.eq('user_id', params.userId)
			.eq('role', 'user');
		if (error) throw error;
		for (const row of data ?? []) {
			if (typeof row.id === 'string' && typeof row.content === 'string') {
				contents.set(row.id, row.content);
			}
		}
	} catch (error) {
		logger.warn('Could not load saved chat texts to show whole; their cards stay', {
			error,
			sessionId: params.sessionId,
			userId: params.userId
		});
	}
	return contents;
}
