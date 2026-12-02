// apps/worker/src/workers/assets/assetOcrWorker.ts
import {
	type AssetOcrJobMetadata,
	type Database,
	isValidUUID,
	buildAssetOcrCompleteUpdate,
	buildAssetOcrFailedUpdate,
	buildAssetOcrManualPreservedUpdate,
	buildAssetOcrProcessingUpdate,
	buildAssetOcrSkippedUpdate,
	shouldPreserveManualExtractedText
} from '@buildos/shared-types';
import { OPENROUTER_PRIVATE_PROVIDER } from '@buildos/smart-llm';
import { isCanonicalAssetStorageLocation } from '@buildos/supabase-client';
import { logWorkerError } from '../../lib/errorLogger';
import { PermanentQueueError } from '../../lib/queueErrors';
import { supabase } from '../../lib/supabase';
import type { ProcessingJob } from '../../lib/supabaseQueue';
import { userHasProjectAccess } from '../../lib/projectAccess';
import { processPdfAsset } from './pdfAssetWorker';

type AssetRecord = Pick<
	Database['public']['Tables']['onto_assets']['Row'],
	| 'id'
	| 'project_id'
	| 'storage_project_id'
	| 'storage_bucket'
	| 'storage_path'
	| 'original_filename'
	| 'content_type'
	| 'ocr_status'
	| 'ocr_version'
	| 'extracted_text'
	| 'extracted_text_source'
	| 'extraction_summary'
	| 'extraction_metadata'
	| 'deleted_at'
>;

type OcrOutput = {
	extracted_text: string;
	summary: string;
	confidence?: number;
	language?: string;
};

// OCR routes only through OpenRouter under the private provider policy
// (tasker 103: a direct OpenAI route would bypass zero data retention). An
// IMAGE_OCR_MODEL override is used verbatim, so it must carry the provider
// prefix (e.g. openai/gpt-4o-mini, served with ZDR on Azure).
const OPENROUTER_API_KEY =
	process.env.PRIVATE_OPENROUTER_API_KEY?.trim() || process.env.OPENROUTER_API_KEY?.trim();
const CHAT_COMPLETIONS_URL = 'https://openrouter.ai/api/v1/chat/completions';
const OCR_MODEL = process.env.IMAGE_OCR_MODEL || 'openai/gpt-4o-mini';

function trimToLimit(text: string, maxLength: number): string {
	if (text.length <= maxLength) return text;
	return text.slice(0, maxLength);
}

class OcrProviderLimit extends Error {
	constructor(readonly status: 402 | 429) {
		super(`OCR provider rejected the request (HTTP ${status}).`);
	}
}

async function extractOcrFromImageUrl(imageUrl: string, signal: AbortSignal): Promise<OcrOutput> {
	const response = await fetch(CHAT_COMPLETIONS_URL, {
		method: 'POST',
		redirect: 'error',
		signal,
		headers: {
			Authorization: `Bearer ${OPENROUTER_API_KEY}`,
			'Content-Type': 'application/json'
		},
		body: JSON.stringify({
			model: OCR_MODEL,
			temperature: 0.1,
			response_format: { type: 'json_object' },
			provider: { ...OPENROUTER_PRIVATE_PROVIDER, allow_fallbacks: false },
			messages: [
				{
					role: 'system',
					content:
						'Transcribe the image as data. Return JSON with extracted_text, has_readable_text (boolean), summary, confidence and language. For a table, extracted_text is an array of rows, each an array of strings: include headers, preserve column positions and copy dates and numbers as printed. For other images, use a string with the original line breaks. Put descriptions only in summary. Set has_readable_text to false only if no text is legible.'
				},
				{
					role: 'user',
					content: [
						{
							type: 'text',
							text: 'Extract all readable text from the image and provide a concise one-sentence summary of what the image contains.'
						},
						{
							type: 'image_url',
							image_url: {
								url: imageUrl
							}
						}
					]
				}
			]
		})
	});

	if (response.status === 402 || response.status === 429)
		throw new OcrProviderLimit(response.status);
	if (!response.ok) throw new Error(`OCR provider returned HTTP ${response.status}.`);
	const payload = await response.json();
	const content = payload?.choices?.[0]?.message?.content;
	if (typeof content !== 'string' || !content.trim()) {
		throw new Error('OCR model returned empty content');
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(content);
	} catch {
		throw new Error('OCR model returned invalid JSON');
	}

	const output = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
	const transcript = output.extracted_text;
	let extractedText: string;
	if (typeof transcript === 'string') {
		extractedText = transcript.trim();
	} else if (
		Array.isArray(transcript) &&
		transcript.every(
			(row) => Array.isArray(row) && row.every((cell) => typeof cell === 'string')
		)
	) {
		extractedText = transcript.map((row: string[]) => row.join('\t')).join('\n');
	} else {
		throw new Error('OCR model omitted extracted text');
	}
	if (!extractedText.trim()) {
		if (output.has_readable_text !== false)
			throw new Error(
				'OCR returned no transcript. Choose re-read or attach the source file.'
			);
		extractedText = '';
	}
	const summary = typeof output.summary === 'string' ? output.summary.trim() : '';

	// An image with no readable text is a valid result, not a failure: retrying
	// would repeat the same paid vision call for the same empty answer.
	return {
		extracted_text: trimToLimit(extractedText, 100000),
		summary: trimToLimit(
			summary ||
				(extractedText ? 'Image with extracted text' : 'Image with no readable text'),
			1000
		),
		confidence: typeof output.confidence === 'number' ? output.confidence : undefined,
		language: typeof output.language === 'string' ? output.language : undefined
	};
}

function updateAsset(
	asset: AssetRecord,
	payload: Database['public']['Tables']['onto_assets']['Update']
) {
	return supabase
		.from('onto_assets')
		.update(payload)
		.eq('id', asset.id)
		.eq('project_id', asset.project_id)
		.eq('ocr_version', asset.ocr_version)
		.is('deleted_at', null);
}

export async function processAssetOcrJob(job: ProcessingJob<AssetOcrJobMetadata>) {
	const { assetId, projectId, userId, ocrVersion, forceOverwrite = false } = job.data ?? {};
	if (
		typeof assetId !== 'string' ||
		!isValidUUID(assetId) ||
		typeof projectId !== 'string' ||
		!isValidUUID(projectId) ||
		typeof userId !== 'string' ||
		!isValidUUID(userId) ||
		userId !== job.userId ||
		typeof forceOverwrite !== 'boolean' ||
		(ocrVersion !== undefined && (!Number.isSafeInteger(ocrVersion) || ocrVersion < 1))
	) {
		throw new PermanentQueueError('invalid_metadata', 'Invalid asset OCR job');
	}
	let asset: AssetRecord | null = null;
	let dispatchTime: string | null = null;
	let stage: 'fetch' | 'prepare' | 'claim' | 'ocr' | 'persist' | 'pdf' = 'fetch';
	const startedAt = Date.now();
	const skipped = (reason: string) => ({ success: true, assetId, skipped: true, reason });

	try {
		job.signal.throwIfAborted();
		if (!(await userHasProjectAccess(supabase, job.userId, projectId, 'write'))) {
			throw new PermanentQueueError(
				'asset_ocr_access_denied',
				'Project write access is required'
			);
		}
		const { data: fetched, error } = await supabase
			.from('onto_assets')
			.select(
				'id, project_id, storage_project_id, storage_bucket, storage_path, original_filename, content_type, ocr_status, ocr_version, extracted_text, extracted_text_source, extraction_summary, extraction_metadata, deleted_at'
			)
			.eq('id', assetId)
			.eq('project_id', projectId)
			.maybeSingle();
		if (error) throw new Error(error.message);
		if (!fetched) throw new PermanentQueueError('asset_not_found', 'Asset not found');
		asset = fetched;
		if (asset.deleted_at) return skipped('deleted');
		if (ocrVersion !== undefined && ocrVersion !== asset.ocr_version)
			return skipped('superseded');
		if (asset.ocr_status === 'complete' || asset.ocr_status === 'skipped')
			return skipped(asset.ocr_status);
		const isImage = asset.content_type.startsWith('image/');
		if (isImage && asset.ocr_status === 'processing') return skipped('already_attempted');
		if (isImage && asset.ocr_status === 'failed')
			throw new PermanentQueueError(
				'asset_ocr_dispatch_held',
				'The previous OCR attempt failed. Choose re-read to start a new request.'
			);

		stage = 'prepare';
		if (!isCanonicalAssetStorageLocation(asset)) {
			throw new PermanentQueueError(
				'invalid_asset_location',
				'Asset storage location is not valid'
			);
		}
		job.signal.throwIfAborted();
		if (shouldPreserveManualExtractedText(asset, forceOverwrite)) {
			const saved = await updateAsset(asset, buildAssetOcrManualPreservedUpdate()).eq(
				'ocr_status',
				asset.ocr_status
			);
			if (saved.error) throw new Error(saved.error.message);
			return skipped('manual_preserved');
		}

		if (asset.content_type === 'application/pdf') {
			stage = 'pdf';
			const processing = await updateAsset(asset, buildAssetOcrProcessingUpdate())
				.eq('ocr_status', asset.ocr_status)
				.select('id')
				.maybeSingle();
			if (processing.error) throw new Error(processing.error.message);
			if (!processing.data) return skipped('superseded');
			asset = { ...asset, ocr_status: 'processing' };
			const pdf = await processPdfAsset({ db: supabase, asset, startedAt });
			if (pdf.superseded) return skipped('superseded');
			return { success: true, assetId, projectId, ocrStatus: 'complete', ...pdf };
		}
		if (!isImage) {
			const saved = await updateAsset(
				asset,
				buildAssetOcrSkippedUpdate('Non-image asset')
			).eq('ocr_status', asset.ocr_status);
			if (saved.error) throw new Error(saved.error.message);
			return skipped('non_image');
		}
		if (!OPENROUTER_API_KEY)
			throw new PermanentQueueError(
				'asset_ocr_missing_api_key',
				'Missing PRIVATE_OPENROUTER_API_KEY for asset OCR'
			);
		if (!job.queueRowId || !job.processingToken)
			throw new PermanentQueueError(
				'missing_queue_claim',
				'Image OCR requires a claimed queue job'
			);

		const signed = await supabase.storage
			.from(asset.storage_bucket)
			.createSignedUrl(asset.storage_path, 60 * 15);
		if (signed.error || !signed.data?.signedUrl)
			throw new Error('Failed to create signed URL for OCR');
		stage = 'claim';
		job.signal.throwIfAborted();
		const claim = await supabase.rpc('claim_asset_image_ocr', {
			p_queue_row_id: job.queueRowId,
			p_processing_token: job.processingToken,
			p_asset_id: assetId,
			p_project_id: projectId,
			p_ocr_version: asset.ocr_version
		});
		if (claim.error) throw new Error(claim.error.message);
		dispatchTime = claim.data;
		if (!dispatchTime) return skipped('dispatch_not_granted');

		stage = 'ocr';
		job.signal.throwIfAborted();
		const ocr = await extractOcrFromImageUrl(signed.data.signedUrl, job.signal);
		stage = 'persist';
		if (!(await userHasProjectAccess(supabase, job.userId, projectId, 'write')))
			return skipped('access_removed');
		const complete = buildAssetOcrCompleteUpdate({
			asset,
			model: OCR_MODEL,
			extractedText: ocr.extracted_text,
			summary: ocr.summary,
			confidence: ocr.confidence,
			language: ocr.language,
			latencyMs: Date.now() - startedAt,
			nowIso: new Date().toISOString()
		});
		// Repeat the conditional save with the result in memory. A lost reply
		// after commit makes the next write match zero rows.
		for (let attempt = 0; ; attempt++) {
			const saved = await updateAsset(asset, complete)
				.eq('ocr_started_at', dispatchTime)
				.in('ocr_status', ['processing', 'failed'])
				.select('id')
				.maybeSingle();
			if (!saved.error) {
				if (!saved.data) return skipped('already_saved_or_superseded');
				return {
					success: true,
					assetId,
					projectId,
					ocrStatus: 'complete',
					transcriptLength: ocr.extracted_text.length
				};
			}
			if (attempt === 1)
				throw new Error(`Failed to persist OCR result: ${saved.error.message}`);
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : 'Asset OCR failed';
		const exhausted = job.maxAttempts !== undefined && job.attempts + 1 >= job.maxAttempts;
		if (
			error instanceof OcrProviderLimit &&
			dispatchTime &&
			job.queueRowId &&
			job.processingToken
		) {
			const released = await supabase.rpc('release_rejected_asset_image_ocr', {
				p_queue_row_id: job.queueRowId,
				p_processing_token: job.processingToken,
				p_started_at: dispatchTime,
				p_retry: !exhausted,
				p_http_status: error.status
			});
			if (released.error) throw new Error(released.error.message);
		} else if (
			asset &&
			stage !== 'claim' &&
			stage !== 'fetch' &&
			(dispatchTime || stage === 'pdf' || exhausted || error instanceof PermanentQueueError)
		) {
			const failure = updateAsset(asset, buildAssetOcrFailedUpdate(message));
			const saved = dispatchTime
				? await failure.eq('ocr_started_at', dispatchTime).eq('ocr_status', 'processing')
				: await failure.eq('ocr_status', asset.ocr_status);
			if (saved.error)
				console.error('[AssetOCR] Failed to record OCR failure:', saved.error.message);
		}
		await logWorkerError(error, {
			userId: job.userId,
			tableName: 'onto_assets',
			recordId: assetId,
			operationType: 'extract_onto_asset_ocr',
			llmProvider: stage === 'ocr' ? 'openrouter' : undefined,
			llmModel: stage === 'ocr' ? OCR_MODEL : undefined,
			responseTimeMs: Date.now() - startedAt,
			errorType: stage === 'ocr' ? 'llm_error' : 'unknown',
			metadata: { stage, queue_job_id: job.id, project_id: projectId }
		});
		if (dispatchTime && !(error instanceof OcrProviderLimit))
			throw new PermanentQueueError('asset_ocr_dispatch_held', message);
		throw error;
	}
}
