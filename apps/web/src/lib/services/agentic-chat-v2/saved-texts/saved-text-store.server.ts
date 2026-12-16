// apps/web/src/lib/services/agentic-chat-v2/saved-texts/saved-text-store.server.ts
//
// Tasker 178: saving and loading a chat's saved texts. The text itself stays in
// chat_messages.content; a chat_saved_texts row is a pointer, a label, and a part list.
//
// Nothing here ever fails a turn: a save, a load, or a label that does not happen leaves a
// chat that behaves as it did before saved texts existed.
import type { SupabaseClient } from '@supabase/supabase-js';
import {
	LABEL_CHAT_SAVED_TEXT_JOB_TYPE,
	chatSavedTextLabelDedupKey,
	isChatSavedTextCandidate,
	type ChatSavedTextRowV1,
	type ChatSavedTextSourceKind,
	type Database,
	type Json,
	type LabelChatSavedTextJobMetadata
} from '@buildos/shared-types';
import { addQueueJobWithPublicId } from '$lib/server/queue-job-id';
import { createLogger } from '$lib/utils/logger';
import { cutSavedTextParts } from './part-cutter';
import { savedTextSourceFromMessageMetadata } from './attached-files';

const logger = createLogger('AgenticChat:SavedTexts');

const SAVED_TEXTS_TABLE = 'chat_saved_texts';
const SAVE_FUNCTION = 'save_chat_saved_text_v1';
const LABEL_JOB_PRIORITY = 5;
/** A label still pending this long after its row was saved is queued again by the self-heal. */
export const SAVED_TEXT_LABEL_RETRY_AFTER_MS = 3 * 60_000;

type SavedTextClient = SupabaseClient<Database>;

/**
 * The generated database types may not know the saved-text table and function yet. This is
 * the one narrow untyped view used for them; results are typed as ChatSavedTextRowV1.
 */
type UntypedSavedTextClient = {
	rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
	from(table: string): {
		select(columns: string): {
			eq(
				column: string,
				value: string
			): {
				eq(
					column: string,
					value: string
				): {
					order(
						column: string,
						options: { ascending: boolean }
					): PromiseLike<{ data: unknown; error: unknown }>;
				};
			};
		};
	};
};

function untyped(client: SavedTextClient): UntypedSavedTextClient {
	return client as unknown as UntypedSavedTextClient;
}

export type EnqueueSavedTextLabel = (input: {
	adminClient: SavedTextClient;
	userId: string;
	row: Pick<ChatSavedTextRowV1, 'id' | 'session_id'>;
}) => Promise<void>;

/**
 * Saves one long user message as a saved text of its chat, then queues its label job when the
 * row still needs a label. Safe to repeat: the database function returns the existing row for
 * a message that already has one. Never throws.
 */
export async function saveChatSavedText(params: {
	adminClient: SavedTextClient;
	userId: string;
	messageId: string;
	/** Exactly the string stored in chat_messages.content; part offsets index into it. */
	content: string;
	sourceKind?: ChatSavedTextSourceKind;
	fileNames?: string[];
	assetId?: string | null;
	enqueueLabel?: EnqueueSavedTextLabel;
}): Promise<ChatSavedTextRowV1 | null> {
	if (!isChatSavedTextCandidate(params.content)) return null;
	let row: ChatSavedTextRowV1;
	try {
		const { data, error } = await untyped(params.adminClient).rpc(SAVE_FUNCTION, {
			p_message_id: params.messageId,
			p_user_id: params.userId,
			p_char_count: params.content.length,
			p_parts: cutSavedTextParts(params.content) as unknown as Json,
			p_source_kind: params.sourceKind ?? 'pasted_text',
			p_file_names: params.fileNames ?? [],
			p_asset_id: params.assetId ?? null
		});
		if (error) throw error;
		const saved = (Array.isArray(data) ? data[0] : data) as ChatSavedTextRowV1 | null;
		if (!saved || typeof saved.id !== 'string') {
			throw new Error('Saving the long message returned no row');
		}
		row = saved;
	} catch (error) {
		logger.warn('Could not save a long chat message for later reads', {
			error,
			messageId: params.messageId,
			userId: params.userId
		});
		return null;
	}

	if (row.label_status === 'pending') {
		try {
			await (params.enqueueLabel ?? enqueueSavedTextLabel)({
				adminClient: params.adminClient,
				userId: params.userId,
				row
			});
		} catch (error) {
			// The card falls back to the text's own first words until a label lands.
			logger.warn('Could not queue the label job for a saved chat text', {
				error,
				savedTextId: row.id,
				userId: params.userId
			});
		}
	}
	return row;
}

export const enqueueSavedTextLabel: EnqueueSavedTextLabel = async ({
	adminClient,
	userId,
	row
}) => {
	const metadata: LabelChatSavedTextJobMetadata = {
		savedTextId: row.id,
		sessionId: row.session_id
	};
	await addQueueJobWithPublicId(adminClient, {
		p_user_id: userId,
		p_job_type: LABEL_CHAT_SAVED_TEXT_JOB_TYPE,
		p_metadata: metadata as unknown as Json,
		p_priority: LABEL_JOB_PRIORITY,
		p_scheduled_for: new Date().toISOString(),
		p_dedup_key: chatSavedTextLabelDedupKey(row.id)
	});
};

/**
 * Every saved text of one chat for one user, oldest first. One read. Fails closed to an
 * empty list: a chat without its cards and tool behaves as it did before saved texts.
 */
export async function loadChatSavedTexts(
	adminClient: SavedTextClient,
	sessionId: string,
	userId: string
): Promise<ChatSavedTextRowV1[]> {
	try {
		const { data, error } = await untyped(adminClient)
			.from(SAVED_TEXTS_TABLE)
			.select('*')
			.eq('session_id', sessionId)
			.eq('user_id', userId)
			.order('ordinal', { ascending: true });
		if (error) throw error;
		return Array.isArray(data) ? (data as ChatSavedTextRowV1[]) : [];
	} catch (error) {
		logger.warn('Could not load saved chat texts; continuing without them', {
			error,
			sessionId,
			userId
		});
		return [];
	}
}

export type ScheduleAfterResponse = (promise: Promise<unknown>, label: string) => void;

/**
 * After a turn is newly admitted: save its message when it is long enough. Runs after the
 * response, so the person never waits on it. Returns whether a save was scheduled.
 */
export function scheduleSavedTextForAdmittedTurn(params: {
	outcome: string;
	adminClient: SavedTextClient;
	userId: string;
	userMessageId: string | null | undefined;
	/** The admitted args' p_user_message_content: the string chat_messages.content stores. */
	storedContent: string;
	/** The admitted args' p_user_message_metadata: names the attached files, if any. */
	storedMetadata?: unknown;
	schedule: ScheduleAfterResponse;
	save?: typeof saveChatSavedText;
}): boolean {
	if (params.outcome !== 'newly_admitted') return false;
	if (!params.userMessageId || !isChatSavedTextCandidate(params.storedContent)) return false;
	params.schedule(
		(params.save ?? saveChatSavedText)({
			adminClient: params.adminClient,
			userId: params.userId,
			messageId: params.userMessageId,
			content: params.storedContent,
			...savedTextSourceFromMessageMetadata(params.storedMetadata)
		}),
		'agentic chat saved text save'
	);
	return true;
}

/**
 * Self-heal, run by admission and by prewarm on the rows they already loaded (no extra query):
 * - a long user message in the loaded window with no saved-text row (a save that did not run,
 *   or a chat from before saved texts) is saved the same way, after the response;
 * - a row whose label is still `pending` three minutes after it was saved (the job was lost,
 *   or queueing it failed) gets its label job queued again. The dedup key stops duplicates.
 *   Never for `labelled` or `failed`.
 * Repeating it is safe. Returns the message ids it scheduled a save for.
 */
export function scheduleMissingSavedTexts(params: {
	adminClient: SavedTextClient;
	userId: string;
	/** The loaded rows as stored; `metadata` names the attached files, if any. */
	messages: ReadonlyArray<{
		id: string;
		role: string;
		content: string | null;
		metadata?: unknown;
	}>;
	savedTexts: ReadonlyArray<
		Pick<ChatSavedTextRowV1, 'id' | 'message_id' | 'session_id' | 'label_status' | 'created_at'>
	>;
	schedule: ScheduleAfterResponse;
	save?: typeof saveChatSavedText;
	enqueueLabel?: EnqueueSavedTextLabel;
	nowMs?: number;
}): string[] {
	const nowMs = params.nowMs ?? Date.now();
	for (const row of params.savedTexts) {
		const savedAtMs = Date.parse(row.created_at);
		if (row.label_status !== 'pending' || !Number.isFinite(savedAtMs)) continue;
		if (nowMs - savedAtMs < SAVED_TEXT_LABEL_RETRY_AFTER_MS) continue;
		params.schedule(
			retryLabel({
				adminClient: params.adminClient,
				userId: params.userId,
				row,
				enqueueLabel: params.enqueueLabel ?? enqueueSavedTextLabel
			}),
			'agentic chat saved text label retry'
		);
	}
	const saved = new Set(params.savedTexts.map((text) => text.message_id));
	const missing = params.messages.filter(
		(message) =>
			message.role === 'user' &&
			!saved.has(message.id) &&
			isChatSavedTextCandidate(message.content)
	);
	for (const message of missing) {
		params.schedule(
			(params.save ?? saveChatSavedText)({
				adminClient: params.adminClient,
				userId: params.userId,
				messageId: message.id,
				content: message.content as string,
				...savedTextSourceFromMessageMetadata(message.metadata)
			}),
			'agentic chat saved text self-heal'
		);
	}
	return missing.map((message) => message.id);
}

async function retryLabel(params: {
	adminClient: SavedTextClient;
	userId: string;
	row: Pick<ChatSavedTextRowV1, 'id' | 'session_id'>;
	enqueueLabel: EnqueueSavedTextLabel;
}): Promise<void> {
	try {
		await params.enqueueLabel({
			adminClient: params.adminClient,
			userId: params.userId,
			row: params.row
		});
	} catch (error) {
		logger.warn('Could not queue a saved chat text label again', {
			error,
			savedTextId: params.row.id,
			userId: params.userId
		});
	}
}
