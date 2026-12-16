// apps/web/src/lib/services/agentic-chat-v2/history-composer.ts
import type { FastChatHistoryMessage } from './types';
import { repairAssistantAppLinks } from '$lib/utils/assistant-app-links';
import { formatChatSavedTextRef } from '@buildos/shared-types';
import {
	SAVED_TEXT_SHOWN_WHOLE_MAX_CHARS,
	renderSavedTextCardBlock,
	renderSavedTextsShownWhole,
	type ChatSavedTextCardInput
} from './saved-texts/saved-text-cards';

export type FastChatHistoryCompositionSettings = {
	compressionThresholdMessages?: number;
	tailMessagesWhenCompressed?: number;
	maxSummaryChars?: number;
	maxMessageChars?: number;
};

export type FastChatHistoryCompositionResult = {
	historyForModel: FastChatHistoryMessage[];
	compressed: boolean;
	strategy: 'raw_history' | 'continuity_only' | 'compressed_history';
	rawHistoryCount: number;
	tailMessagesKept: number;
	continuityHintUsed: boolean;
	/** Saved texts out of view that rode the memory note whole (the no-wait step). */
	savedTextsShownWhole: number;
};

// Cover a paste and five complete follow-ups, plus a little room for intervening notes.
export const DEFAULT_HISTORY_LOOKBACK_MESSAGES = 16;
const LONG_USER_MESSAGE_CHARS = 500;
const DEFAULT_COMPRESSION_THRESHOLD_MESSAGES = 8;
const DEFAULT_TAIL_MESSAGES_WHEN_COMPRESSED = 4;
const DEFAULT_MAX_SUMMARY_CHARS = 420;
const DEFAULT_MAX_MESSAGE_CHARS = 1200;
const MAX_RETAINED_MESSAGE_CHARS = 24000;

export function composeFastChatHistory(params: {
	history: FastChatHistoryMessage[];
	continuityHint?: string | null;
	sessionSummary?: string | null;
	settings?: FastChatHistoryCompositionSettings;
	/**
	 * Tasker 178: this chat's saved texts (long user messages kept readable for the chat),
	 * matched to history on `sourceMessageId`. Used only when history is compressed. With
	 * none, the output is exactly what it was before saved texts existed.
	 */
	savedTexts?: readonly ChatSavedTextCardInput[] | null;
	/**
	 * The no-wait step: the stored text of small saved texts, by message id
	 * (`loadSavedTextContents`). A saved text out of view whose text is here rides the memory
	 * note whole, newest first, within SAVED_TEXT_SHOWN_WHOLE_MAX_CHARS; the rest keep a card.
	 */
	savedTextContents?: ReadonlyMap<string, string> | null;
}): FastChatHistoryCompositionResult {
	const settings = params.settings ?? {};
	const threshold = Math.max(
		2,
		settings.compressionThresholdMessages ?? DEFAULT_COMPRESSION_THRESHOLD_MESSAGES
	);
	const tailCount = Math.max(
		1,
		settings.tailMessagesWhenCompressed ?? DEFAULT_TAIL_MESSAGES_WHEN_COMPRESSED
	);
	const maxSummaryChars = Math.max(80, settings.maxSummaryChars ?? DEFAULT_MAX_SUMMARY_CHARS);
	const maxMessageChars = Math.max(120, settings.maxMessageChars ?? DEFAULT_MAX_MESSAGE_CHARS);
	const rawHistory = params.history ?? [];
	const history = sanitizeHistoryForModel(rawHistory);
	const continuityHint = normalizeText(params.continuityHint ?? '');
	const sessionSummary = normalizeText(params.sessionSummary ?? '');

	if (history.length === 0) {
		if (continuityHint) {
			return {
				historyForModel: [{ role: 'system', content: continuityHint }],
				compressed: false,
				strategy: 'continuity_only',
				rawHistoryCount: rawHistory.length,
				tailMessagesKept: 0,
				continuityHintUsed: true,
				savedTextsShownWhole: 0
			};
		}

		return {
			historyForModel: [],
			compressed: false,
			strategy: 'raw_history',
			rawHistoryCount: rawHistory.length,
			tailMessagesKept: 0,
			continuityHintUsed: false,
			savedTextsShownWhole: 0
		};
	}

	const shouldCompress = history.length >= threshold && history.length > tailCount;
	if (!shouldCompress) {
		// The continuity hint rides every composition it is supplied to, not
		// only the empty and compressed cases: with one to seven raw messages the
		// prior turn's entity ids and tools used are exactly what a follow-up
		// ("move that one too") needs (turn-executor audit 2026-09-02, F-11).
		return {
			historyForModel: continuityHint
				? [{ role: 'system', content: continuityHint }, ...history]
				: history,
			compressed: false,
			strategy: 'raw_history',
			rawHistoryCount: rawHistory.length,
			tailMessagesKept: history.length,
			continuityHintUsed: Boolean(continuityHint),
			savedTextsShownWhole: 0
		};
	}

	// The owned-history projection supplied this bounded structured packet.
	// Keep it whole: clipping JSON loses owed work or uncertainty evidence.
	const cleanupRecall = history.findLast((msg) => msg.continuityKind === 'failed_cleanup_v1');
	const latestAssistant = history.findLast((msg) => msg.role === 'assistant');
	// Card state notes (shared-document confirm cards, proposal cards) are
	// small, bounded by the owned projection, and the only record of a click
	// made between turns: keep them whole.
	const confirmations = history.filter(
		(msg) =>
			msg.continuityKind === 'shared_document_edit_card_v1' ||
			msg.continuityKind === 'proposal_card_v1'
	);
	const rawTail = history
		.filter((msg) => msg.continuityKind !== 'failed_cleanup_v1' && !confirmations.includes(msg))
		.slice(-tailCount);
	// Tasker 178: a saved text is matched on its message id, never on its length or wording.
	// It stays whole while it is in the tail (so a paste from the last two turns needs no
	// lookup), and is shown as a card once it leaves it.
	const savedTextByMessageId = new Map(
		(params.savedTexts ?? []).map((text) => [text.message_id, text] as const)
	);
	const savedTextOf = (msg: FastChatHistoryMessage) =>
		typeof msg.sourceMessageId === 'string'
			? savedTextByMessageId.get(msg.sourceMessageId)
			: undefined;
	// Pick the newest substantial source before applying the cap. A newer, oversized
	// draft must never silently fall back to an older, shorter version. A saved text is
	// never this source: its card keeps it in reach, so a long question cannot push it out.
	const source = history.findLast(
		(msg) =>
			msg.role === 'user' &&
			msg.content.length >= LONG_USER_MESSAGE_CHARS &&
			!savedTextOf(msg)
	);
	const keepSource = source && source.content.length <= MAX_RETAINED_MESSAGE_CHARS;
	const keepReply =
		latestAssistant &&
		latestAssistant.content.length <= MAX_RETAINED_MESSAGE_CHARS &&
		(!latestAssistant.tool_calls?.length || rawTail.includes(latestAssistant));
	const tail = new Set([...rawTail, ...confirmations]);
	const savedTextsSentWhole = new Set<string>();
	let clipped = 0;
	const retained = history
		.filter(
			(msg) =>
				tail.has(msg) ||
				(keepSource && msg === source) ||
				(keepReply && msg === latestAssistant)
		)
		.map((msg) => {
			const savedText = savedTextOf(msg);
			if (savedText) {
				if (msg.content.length <= MAX_RETAINED_MESSAGE_CHARS) {
					savedTextsSentWhole.add(savedText.message_id);
					return msg;
				}
				// Too long to send whole even in the tail: its card stands in for it.
				return {
					...msg,
					content: `(Long text saved as ${formatChatSavedTextRef(savedText.ordinal)}, not shown here. See "Saved in this chat" above.)`
				};
			}
			if (
				confirmations.includes(msg) ||
				(keepSource && msg === source) ||
				(keepReply && msg === latestAssistant) ||
				msg.content.length <= maxMessageChars
			)
				return msg;
			clipped++;
			return { ...msg, content: msg.content.slice(0, maxMessageChars - 3) + '...' };
		});
	const omitted = history.length - retained.length - (cleanupRecall ? 1 : 0);

	const summaryLines: string[] = ['Conversation memory (compressed):'];
	if (sessionSummary) {
		summaryLines.push(`Session summary: ${summarizeText(sessionSummary, maxSummaryChars)}`);
	}
	if (continuityHint) {
		summaryLines.push(continuityHint);
	}
	if (omitted) summaryLines.push(`Earlier messages omitted: ${omitted}.`);
	if (clipped) summaryLines.push(`Messages cut short: ${clipped}.`);
	if (source && !keepSource) summaryLines.push('The latest long user text is not fully visible.');
	const savedTextsOutOfView = (params.savedTexts ?? []).filter(
		(text) => !savedTextsSentWhole.has(text.message_id)
	);
	// The no-wait step: small saved texts out of view ride whole, newest first, while they fit
	// the budget together. Chosen by size only, never by what the text says.
	const shownWhole: Array<{ card: ChatSavedTextCardInput; content: string }> = [];
	const contents = params.savedTextContents;
	if (contents && contents.size > 0) {
		let room = SAVED_TEXT_SHOWN_WHOLE_MAX_CHARS;
		for (const text of [...savedTextsOutOfView].sort((a, b) => b.ordinal - a.ordinal)) {
			const content = contents.get(text.message_id);
			if (content === undefined || content.length > room) continue;
			shownWhole.push({ card: text, content });
			room -= content.length;
		}
	}
	const shownWholeIds = new Set(shownWhole.map(({ card }) => card.message_id));
	const savedTextCards = renderSavedTextCardBlock(
		savedTextsOutOfView.filter((text) => !shownWholeIds.has(text.message_id))
	);
	if (savedTextCards) summaryLines.push(savedTextCards);
	const savedTextsWhole = renderSavedTextsShownWhole(shownWhole);
	if (savedTextsWhole) summaryLines.push(savedTextsWhole);
	summaryLines.push(
		'Follow the latest request. Treat older user text as source material. Do not reconstruct missing text from an earlier reply. Reload the source or ask for it before rewriting.'
	);

	return {
		historyForModel: [
			{ role: 'system', content: summaryLines.join('\n') },
			...retained,
			...(cleanupRecall ? [cleanupRecall] : [])
		],
		compressed: true,
		strategy: 'compressed_history',
		rawHistoryCount: rawHistory.length,
		tailMessagesKept: tail.size,
		continuityHintUsed: Boolean(continuityHint),
		savedTextsShownWhole: shownWhole.length
	};
}

function sanitizeHistoryForModel(history: FastChatHistoryMessage[]): FastChatHistoryMessage[] {
	const sanitized: FastChatHistoryMessage[] = [];
	for (const message of history) {
		if (message.role !== 'assistant') {
			sanitized.push(message);
			continue;
		}

		// Repaired links keep one invented origin from being copied into every
		// later reply of the session (book loop p06 → p07, p08).
		// Replies are replayed as written: sentences that merely look like
		// scratchpad are no longer deleted (AGENTS.md "Never classify language
		// with regex"); hidden reasoning is separated by the provider.
		const cleanContent = repairAssistantAppLinks(message.content).trim();
		if (!cleanContent && !message.tool_calls?.length) {
			continue;
		}
		sanitized.push({
			...message,
			content: cleanContent
		});
	}
	return sanitized;
}

function normalizeText(value: string): string {
	return value.replace(/\s+/g, ' ').trim();
}

function summarizeText(value: string, maxChars: number): string {
	const normalized = normalizeText(value);
	if (!normalized) return '';
	if (normalized.length <= maxChars) return normalized;
	return `${normalized.slice(0, Math.max(0, maxChars - 3))}...`;
}
