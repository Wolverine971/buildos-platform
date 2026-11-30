// apps/worker/src/workers/voice-notes/voiceNoteTranscriptionWorker.ts
import {
	type Database,
	type Json,
	type VoiceNoteTranscriptionJobMetadata,
	isValidUUID
} from '@buildos/shared-types';
import { logWorkerError } from '../../lib/errorLogger';
import { SmartLLMService } from '../../lib/services/smart-llm-service';
import { supabase } from '../../lib/supabase';
import type { ProcessingJob } from '../../lib/supabaseQueue';
import { PermanentQueueError } from '../../lib/queueErrors';
import { isOwnVoiceNoteObject } from './voiceNoteStorage';

type VoiceNoteRecord = Pick<
	Database['public']['Tables']['voice_notes']['Row'],
	| 'id'
	| 'user_id'
	| 'storage_bucket'
	| 'storage_path'
	| 'mime_type'
	| 'transcript'
	| 'transcription_status'
	| 'metadata'
	| 'deleted_at'
	| 'updated_at'
>;

type JsonObject = { [key: string]: Json | undefined };

function getJsonObject(value: Json): JsonObject {
	return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function getTranscriptionSource(metadata: Json): string {
	const source = getJsonObject(metadata).transcription_source;
	return typeof source === 'string' && source ? source : 'audio';
}

const OPENROUTER_API_KEY =
	process.env.PRIVATE_OPENROUTER_API_KEY?.trim() || process.env.OPENROUTER_API_KEY?.trim();
const DEFAULT_TRANSCRIPTION_MODEL = 'openai/gpt-transcribe';
const TRANSCRIPTION_MODEL =
	process.env.TRANSCRIPTION_OPENROUTER_MODEL?.trim() || DEFAULT_TRANSCRIPTION_MODEL;
const BASE_VOCABULARY = 'BuildOS, ontology, daily brief, phase, project context';

function normalizeMimeType(mimeType: string | null): string {
	if (!mimeType) return 'audio/webm';
	return mimeType.split(';')[0]?.trim().toLowerCase() || 'audio/webm';
}

function getAudioFormat(mimeType: string): string {
	const formats: Record<string, string> = {
		'audio/webm': 'webm',
		'audio/ogg': 'ogg',
		'audio/wav': 'wav',
		'audio/mp4': 'm4a',
		'audio/mpeg': 'mp3',
		'audio/mp3': 'mp3',
		'audio/flac': 'flac',
		'audio/x-flac': 'flac',
		'audio/aac': 'm4a'
	};
	return formats[mimeType] || 'webm';
}

async function loadOwnedNote(voiceNoteId: string, userId: string) {
	const { data, error } = await supabase
		.from('voice_notes')
		.select(
			'id, user_id, storage_bucket, storage_path, mime_type, transcript, transcription_status, metadata, deleted_at, updated_at'
		)
		.eq('id', voiceNoteId)
		.eq('user_id', userId)
		.maybeSingle();
	if (error) throw new Error(error.message);
	return data;
}

function skipReason(note: VoiceNoteRecord) {
	if (note.deleted_at) return 'deleted';
	if (note.transcription_status === 'complete') return 'already_transcribed';
	if (note.transcription_status === 'skipped') return 'skipped';
	return null;
}

function updateUnchangedNote(
	note: VoiceNoteRecord,
	values: Database['public']['Tables']['voice_notes']['Update']
) {
	return supabase
		.from('voice_notes')
		.update(values)
		.eq('id', note.id)
		.eq('user_id', note.user_id)
		.is('deleted_at', null)
		.eq('updated_at', note.updated_at)
		.select('id')
		.maybeSingle();
}

export async function processVoiceNoteTranscriptionJob(
	job: ProcessingJob<VoiceNoteTranscriptionJobMetadata>
) {
	const userId = job.userId;
	const voiceNoteId = job.data?.voiceNoteId;
	if (
		typeof voiceNoteId !== 'string' ||
		!isValidUUID(voiceNoteId) ||
		typeof userId !== 'string' ||
		!isValidUUID(userId) ||
		job.data?.userId !== userId
	) {
		throw new PermanentQueueError('invalid_metadata', 'Invalid voice note transcription job');
	}
	let voiceNote: VoiceNoteRecord | null = null;
	let stage: 'validate' | 'fetch' | 'download' | 'claim' | 'transcribe' | 'update' = 'validate';
	let dispatchId: string | null = null;
	let errorType: 'validation_error' | 'database_error' | 'api_error' | 'llm_error' | 'unknown' =
		'unknown';
	let transcriptionStartTime: number | null = null;
	let transcriptionModel = TRANSCRIPTION_MODEL;
	console.log(`🎙️  Transcribing voice note ${voiceNoteId} for user ${userId}`);

	try {
		stage = 'fetch';
		errorType = 'database_error';
		voiceNote = await loadOwnedNote(voiceNoteId, userId);
		if (!voiceNote)
			throw new PermanentQueueError('voice_note_not_found', 'Voice note not found');
		const reason = skipReason(voiceNote);
		if (reason)
			return {
				success: true,
				voiceNoteId,
				skipped: true,
				reason,
				transcriptLength: voiceNote.transcript?.length
			};

		if (!OPENROUTER_API_KEY) {
			errorType = 'validation_error';
			throw new Error('Missing OpenRouter API key for voice note transcription');
		}
		if (!isOwnVoiceNoteObject(userId, voiceNote.storage_bucket, voiceNote.storage_path)) {
			throw new Error('Voice note audio is not in the owner storage folder');
		}

		stage = 'download';
		errorType = 'api_error';
		const { data: audioBlob, error: downloadError } = await supabase.storage
			.from(voiceNote.storage_bucket)
			.download(voiceNote.storage_path);

		if (downloadError || !audioBlob) {
			throw new Error(downloadError?.message || 'Failed to download voice note audio');
		}

		const mimeType = normalizeMimeType(voiceNote.mime_type || audioBlob.type);
		const audioBuffer = await audioBlob.arrayBuffer();
		stage = 'claim';
		errorType = 'database_error';
		job.signal.throwIfAborted();
		if (!job.queueRowId || !job.processingToken) {
			throw new PermanentQueueError(
				'missing_queue_claim',
				'Voice transcription requires a claimed queue job'
			);
		}
		const claim = await supabase.rpc('claim_voice_note_transcription', {
			p_voice_note_id: voiceNoteId,
			p_queue_row_id: job.queueRowId,
			p_processing_token: job.processingToken,
			p_note_updated_at: voiceNote.updated_at
		});
		if (claim.error) throw new Error(claim.error.message);
		dispatchId = claim.data;
		if (!dispatchId) {
			if (voiceNote.transcription_status === 'failed') {
				throw new PermanentQueueError(
					'transcription_held',
					'Transcription already attempted or no longer eligible'
				);
			}
			return { success: true, voiceNoteId, skipped: true, reason: 'dispatch_not_granted' };
		}

		job.signal.throwIfAborted();
		stage = 'transcribe';
		errorType = 'llm_error';
		transcriptionStartTime = Date.now();
		const llmService = new SmartLLMService({
			apiKey: OPENROUTER_API_KEY,
			supabase,
			appName: 'BuildOS Voice Note Transcription'
		});
		const transcription = await llmService.transcribeAudio({
			audio: {
				kind: 'buffer',
				data: new Uint8Array(audioBuffer),
				format: getAudioFormat(mimeType)
			},
			userId,
			vocabularyTerms: BASE_VOCABULARY,
			singleAttempt: true,
			models: [TRANSCRIPTION_MODEL]
		});
		const transcript = transcription.text.trim();
		if (!transcript) {
			throw new Error('No transcript returned from OpenRouter');
		}
		transcriptionModel = transcription.model;

		stage = 'update';
		errorType = 'database_error';
		// Linking a note or editing unrelated metadata also advances updated_at.
		// Reuse the paid result against those edits while the source audio still matches.
		const source = voiceNote;
		let saveFailure = 'Voice note changed during transcript save';
		for (let attempt = 0; attempt < 3; attempt++) {
			const { data, error } = await updateUnchangedNote(voiceNote, {
				transcript,
				transcription_status: 'complete',
				transcription_model: transcriptionModel,
				transcription_error: null,
				metadata: {
					...getJsonObject(voiceNote.metadata),
					transcription_source: getTranscriptionSource(voiceNote.metadata),
					transcription_service: 'openrouter',
					transcription_latency_ms: Date.now() - transcriptionStartTime
				}
			});
			// The reply can be lost on either side of commit. Read the durable
			// row before retrying this write with the transcript already in memory.
			if (error) saveFailure = error.message;
			if (!error && data)
				return { success: true, voiceNoteId, transcriptLength: transcript.length };
			const latest = await loadOwnedNote(voiceNoteId, userId);
			if (!latest)
				return { success: true, voiceNoteId, skipped: true, reason: 'unavailable' };
			const reason = skipReason(latest);
			if (reason)
				return {
					success: true,
					voiceNoteId,
					skipped: true,
					reason
				};
			if (
				source.storage_path !== latest.storage_path ||
				source.storage_bucket !== latest.storage_bucket ||
				source.mime_type !== latest.mime_type
			) {
				throw new Error('Voice note audio changed during transcription');
			}
			voiceNote = latest;
		}
		throw new Error(saveFailure);
	} catch (error) {
		const message = error instanceof Error ? error.message : 'Transcription failed';
		const previousMetadata = voiceNote?.metadata ?? {};
		const fallbackMetadata: Json = {
			...getJsonObject(previousMetadata),
			transcription_source: getTranscriptionSource(previousMetadata),
			transcription_service: 'openrouter'
		};

		const status = error instanceof Error && 'status' in error ? error.status : undefined;
		const providerRejected =
			stage === 'transcribe' &&
			error instanceof Error &&
			error.name === 'OpenRouterHTTPError' &&
			(status === 402 || status === 429);
		if (dispatchId && providerRejected) {
			const release = await supabase.rpc('release_rejected_voice_note_transcription', {
				p_voice_note_id: voiceNoteId,
				p_dispatch_id: dispatchId
			});
			if (release.error) throw new Error(release.error.message);
		}
		const retryingProviderLimit =
			providerRejected && job.maxAttempts !== undefined && job.attempts + 1 < job.maxAttempts;

		const heldFailure = dispatchId !== null && !providerRejected;
		if (voiceNote && stage !== 'claim' && !retryingProviderLimit) {
			await updateUnchangedNote(voiceNote, {
				transcription_status: 'failed',
				transcription_model: transcriptionModel,
				transcription_error: heldFailure
					? message + ' Automatic resubmission is disabled to prevent a second charge.'
					: message,
				metadata: fallbackMetadata
			});
		}

		await logWorkerError(error, {
			userId,
			tableName: 'voice_notes',
			recordId: voiceNoteId,
			operationType: 'transcribe_voice_note',
			llmProvider: 'openrouter',
			llmModel: transcriptionModel,
			responseTimeMs: transcriptionStartTime
				? Date.now() - transcriptionStartTime
				: undefined,
			errorType,
			metadata: {
				stage,
				queue_job_id: job.id,
				storage_bucket: voiceNote?.storage_bucket,
				storage_path: voiceNote?.storage_path
			}
		});

		if (heldFailure) throw new PermanentQueueError('transcription_dispatch_held', message);
		throw error;
	}
}
