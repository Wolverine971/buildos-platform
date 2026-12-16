// apps/worker/src/workers/chat/saved-text-label/savedTextLabelWorker.ts
//
// label_chat_saved_text (tasker 178): gives a long message saved for a chat its short label.
// The web queues it once per saved text, right after the row is written. One small model
// call reads the text (or its start, part list and end when it is very long) and returns a
// label, a "contains" line and a kind. Code checks lengths and the kind list only.
//
// Safe to run again: a row that is no longer pending is left alone with no model call, and
// the write only lands while the row is still pending. When the model gives no usable
// answer after two tries the row is marked failed and the job settles without a queue retry
// (the same rule as pick_project_emoji): the card keeps its "Starts:" line built by code.
// Database errors and an aborted job (timeout or shutdown) throw, so the queue retries those.
import {
	LABEL_CHAT_SAVED_TEXT_JOB_TYPE,
	type ChatSavedTextRowV1,
	type LabelChatSavedTextJobMetadata,
	type LabelChatSavedTextResult
} from '@buildos/shared-types';
import type { JSONRequestOptions } from '@buildos/smart-llm';
import { SmartLLMService } from '../../../lib/services/smart-llm-service';
import { supabase as defaultSupabase } from '../../../lib/supabase';
import type { ProcessingJob } from '../../../lib/supabaseQueue';
import {
	SAVED_TEXT_LABEL_SYSTEM_PROMPT,
	normalizeSavedTextLabel,
	savedTextLabelUserPrompt,
	type SavedTextLabel
} from './savedTextLabel';

/** About 2,500 tokens in and 100 out on the fast lane, near $0.0003; the cap allows the 2x reserve. */
const MAX_COST_PER_CALL_USD = 0.002;
const MAX_TOKENS = 400;
const MAX_ATTEMPTS = 2;

export type SavedTextLabelJsonCaller = {
	getJSONResponse<T>(options: JSONRequestOptions): Promise<T>;
};

type DbError = { message: string } | null;
type DbRow = Record<string, unknown>;

interface DbSelect {
	eq(column: string, value: string): DbSelect;
	maybeSingle(): PromiseLike<{ data: unknown; error: DbError }>;
}

interface DbUpdate {
	eq(column: string, value: string): DbUpdate;
	select(columns: string): PromiseLike<{ data: DbRow[] | null; error: DbError }>;
}

/**
 * The few calls this job makes. Narrow on purpose: `chat_saved_texts` may not be in the
 * generated database types yet, so the shared client is cast to this shape once below.
 */
export interface SavedTextLabelDb {
	from(table: 'chat_saved_texts' | 'chat_messages'): {
		select(columns: string): DbSelect;
		update(values: DbRow): DbUpdate;
	};
}

type Deps = {
	supabase: SavedTextLabelDb;
	llm: SavedTextLabelJsonCaller;
};

type SavedTextForLabel = Pick<
	ChatSavedTextRowV1,
	| 'id'
	| 'session_id'
	| 'user_id'
	| 'message_id'
	| 'source_kind'
	| 'file_names'
	| 'parts'
	| 'label_status'
>;

let sharedLlm: SmartLLMService | null = null;

/**
 * The worker timed out or is shutting down. Thrown, not settled, so the queue runs the job
 * again and the label does not stay pending (same rule as table_ai_fill).
 */
function abortedError(): Error {
	return new Error(`${LABEL_CHAT_SAVED_TEXT_JOB_TYPE} aborted (timeout or shutdown)`);
}

export async function processLabelChatSavedTextJob(
	job: ProcessingJob<LabelChatSavedTextJobMetadata>,
	deps: Partial<Deps> = {}
): Promise<LabelChatSavedTextResult> {
	const db = deps.supabase ?? (defaultSupabase as unknown as SavedTextLabelDb);
	const savedTextId = typeof job.data?.savedTextId === 'string' ? job.data.savedTextId : '';
	const sessionId = typeof job.data?.sessionId === 'string' ? job.data.sessionId : '';
	// The queue row owner is authoritative; the row must belong to them.
	const userId = job.userId;
	if (!savedTextId || !userId) {
		throw new Error(`${LABEL_CHAT_SAVED_TEXT_JOB_TYPE} needs savedTextId and userId`);
	}
	const skipped = (reason: string): LabelChatSavedTextResult => ({
		success: true,
		savedTextId,
		outcome: 'skipped',
		reason
	});

	const { data: rowData, error: rowError } = await db
		.from('chat_saved_texts')
		.select('id, session_id, user_id, message_id, source_kind, file_names, parts, label_status')
		.eq('id', savedTextId)
		.maybeSingle();
	if (rowError) throw new Error(`Could not load saved text: ${rowError.message}`);
	const row = rowData as SavedTextForLabel | null;
	if (!row) return skipped('saved text gone');
	if (row.user_id !== userId) return skipped('not the owner');
	if (sessionId && row.session_id !== sessionId) return skipped('session mismatch');
	if (row.label_status !== 'pending') return skipped(`already ${row.label_status}`);

	const { data: message, error: messageError } = await db
		.from('chat_messages')
		.select('content')
		.eq('id', row.message_id)
		.eq('session_id', row.session_id)
		.eq('user_id', userId)
		.maybeSingle();
	if (messageError) throw new Error(`Could not load saved message: ${messageError.message}`);
	const content = (message as { content?: unknown } | null)?.content;
	const text = typeof content === 'string' ? content : '';
	if (!text.trim()) return skipped('message gone or empty');

	const userPrompt = savedTextLabelUserPrompt({
		text,
		sourceKind: row.source_kind,
		fileNames: Array.isArray(row.file_names) ? row.file_names : [],
		parts: Array.isArray(row.parts) ? row.parts : []
	});

	const llm = deps.llm ?? (sharedLlm ??= new SmartLLMService());
	const notes: string[] = [];
	let labelled: SavedTextLabel | null = null;
	for (let attempt = 1; attempt <= MAX_ATTEMPTS && !labelled; attempt++) {
		if (job.signal.aborted) throw abortedError();
		let raw: unknown;
		try {
			raw = await llm.getJSONResponse<unknown>({
				systemPrompt: SAVED_TEXT_LABEL_SYSTEM_PROMPT,
				userPrompt,
				userId,
				profile: 'fast',
				temperature: 0.1,
				// A label is a short read; hidden reasoning only slows it down.
				reasoning: { enabled: false },
				// A budgeted call is one reserved attempt (no service-side repair), so the
				// second try is the loop above, each one under the same cap.
				validation: { retryOnParseError: true, maxRetries: 1 },
				maxTokens: MAX_TOKENS,
				timeoutMs: 30_000,
				operationType: 'chat_saved_text_label',
				chatSessionId: row.session_id,
				metadata: { savedTextId, queueJobId: job.queueRowId ?? job.id },
				signal: job.signal,
				spendLimit: { maxCostUsd: MAX_COST_PER_CALL_USD }
			});
		} catch (error) {
			notes.push(
				`try ${attempt}: ${error instanceof Error ? error.message : 'request failed'}`
			);
			continue;
		}
		const checked = normalizeSavedTextLabel(raw);
		if (checked.ok) labelled = checked.value;
		else notes.push(`try ${attempt}: ${checked.problem}`);
	}
	if (job.signal.aborted) throw abortedError();
	if (notes.length) await job.log(`Saved text ${savedTextId}: ${notes.join(' | ')}`);

	if (!labelled) {
		// Only the status changes: the card keeps its "Starts:" line built by code.
		const { error } = await db
			.from('chat_saved_texts')
			.update({ label_status: 'failed' })
			.eq('id', savedTextId)
			.eq('label_status', 'pending')
			.select('id');
		if (error) throw new Error(`Could not mark saved text failed: ${error.message}`);
		return { success: false, savedTextId, outcome: 'failed', reason: notes.join(' | ') };
	}

	const { data: written, error: writeError } = await db
		.from('chat_saved_texts')
		.update({
			label: labelled.label,
			contains: labelled.contains,
			label_kind: labelled.labelKind,
			label_status: 'labelled',
			labelled_at: new Date().toISOString()
		})
		.eq('id', savedTextId)
		.eq('label_status', 'pending')
		.select('id');
	if (writeError) throw new Error(`Could not save label: ${writeError.message}`);
	if (!written?.length) return skipped('labelled meanwhile');
	return { success: true, savedTextId, outcome: 'labelled', label: labelled.label };
}
