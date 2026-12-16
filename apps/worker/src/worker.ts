// apps/worker/src/worker.ts
import type {
	AgentRunJobMetadata,
	AssetOcrJobMetadata,
	CycleQueueJobMetadata,
	EmbedOntoEntityJobMetadata,
	GenerateBriefAudioJobMetadata,
	PickProjectEmojiJobMetadata,
	ProjectContextSnapshotJobMetadata,
	ProjectLoopJobMetadata,
	QueueJobType,
	VoiceNoteTranscriptionJobMetadata,
	WorkspaceSuggestJobMetadata,
	LinkFilerJobMetadata
} from '@buildos/shared-types';
import { LABEL_CHAT_SAVED_TEXT_JOB_TYPE } from '@buildos/shared-types';
import type { ProcessingJob } from './lib/supabaseQueue';
import { processBriefJob } from './workers/brief/briefWorker';
import type { BriefJobData } from './workers/shared/queueUtils';
import { processSMSJob } from './workers/smsWorker';
import { processNotification } from './workers/notification/notificationWorker';
import { processProjectActivityBatchFlushJob } from './workers/notification/projectActivityBatchWorker';
import type {
	NotificationJobMetadata,
	ProjectActivityBatchFlushJobMetadata,
	SendSMSJobMetadata
} from '@buildos/shared-types';
import { type DailySMSJobData, processDailySMS } from './workers/dailySmsWorker';
import { processChatClassificationJob } from './workers/chat/chatSessionClassifier';
import type { ChatClassificationJobData } from './workers/shared/queueUtils';
import { processVoiceNoteTranscriptionJob } from './workers/voice-notes/voiceNoteTranscriptionWorker';
import { processAssetOcrJob } from './workers/assets/assetOcrWorker';
import { refreshDocumentOutline } from './workers/embeddings/documentOutlineRefresh';
import { processEmbedOntoEntity } from './workers/embeddings/embedEntityWorker';
import { processAgentRunJob } from './workers/agent-run/agentRunWorker';
import { processProjectContextSnapshotJob } from './workers/ontology/projectContextSnapshotWorker';
import { processPickProjectEmojiJob } from './workers/project-emoji/projectEmojiWorker';
import { processWorkspaceSuggestJob } from './workers/workspace-suggest/workspaceSuggestWorker';
import { processLinkFilerJob } from './workers/link-filer/linkFilerWorker';
import { processProjectLoopJob } from './workers/project-loop/projectLoopWorker';
import { processFreshnessRadarScanJob } from './workers/freshness-radar/signalJob';
import { processCaptureChatCheckpointJob } from './workers/chat/checkpoint/checkpointJob';
import { processLabelChatSavedTextJob } from './workers/chat/saved-text-label/savedTextLabelWorker';
import { processConsolidationRun } from './workers/consolidation/consolidationJob';
import { processUserDataExportJob } from './workers/export/userDataExportWorker';
import { processCalendarSyncJob } from './workers/calendar/calendarSyncWorker';
import {
	TABLE_AI_FILL_JOB_TYPE,
	TABLE_AI_FILL_WORKER_TIMEOUT_MS,
	processTableAiFillJob
} from './workers/tables/tableAiFillWorker';
import {
	EXTRACT_TASK_ENTITIES_JOB_TYPE,
	processExtractTaskEntitiesJob
} from './workers/task-entities/extractTaskEntitiesWorker';
import {
	KNOWLEDGE_ENRICH_JOB_TYPE,
	processKnowledgeEnrichJob
} from './workers/knowledge/knowledgeEnrichWorker';
import {
	KNOWLEDGE_LOCATE_JOB_TYPE,
	processKnowledgeLocateJob
} from './workers/knowledge/knowledgeLocateWorker';
import {
	KNOWLEDGE_DOC_MENTIONS_JOB_TYPE,
	enqueueDocumentMentions,
	processDocumentMentionsJob
} from './workers/knowledge/documentMentionsWorker';
import { processBriefAudio as processBriefAudioJob } from './workers/briefAudio/briefAudioWorker';
import { processCycleRun } from './workers/cycle/cycleWorker';
import { createLegacyJob } from './workers/shared/jobAdapter';
import { validateEnvironment } from './config/queueConfig';
import { cleanupStaleJobs } from './lib/utils/queueCleanup';
import { checkQueueAlerts, emitQueueAlerts } from './lib/queueAlerts';
import { supabase } from './lib/supabase';
import { queueRuntimeConfig as config, queue } from './lib/queue';
import { SMS_SENDING_DISABLED_REASON, SMS_SENDING_ENABLED } from './config/sms';
import {
	GeneralWorkerRuntimeLifecycle,
	type GeneralWorkerRuntimeLifecycleHealth
} from './lib/generalWorkerRuntimeLifecycle';

// Validate environment before starting
const { valid, errors } = validateEnvironment();
if (!valid) {
	console.error('❌ Environment validation failed:');
	errors.forEach((error) => console.error(`   - ${error}`));
	process.exit(1);
}

// Queue-monitoring interval; stored so graceful shutdown can clear it.
let queueMonitoringInterval: NodeJS.Timeout | null = null;
let generalWorkerRuntimeLifecycle: GeneralWorkerRuntimeLifecycle | null = null;
let queueConsumersDisabled = false;

function getErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Brief generation processor
 */
async function processBrief(job: ProcessingJob<BriefJobData>) {
	const startTime = Date.now();
	const jobType = job.priority === 1 ? '⚡ IMMEDIATE' : '📅 SCHEDULED';

	await job.log(`${jobType} brief started for user ${job.userId}`);
	await job.log(`Brief date: ${job.data.briefDate}`);

	try {
		// Convert ProcessingJob to type-safe legacy format
		const legacyJob = createLegacyJob(job);

		// Use existing brief processor with type-safe adapter
		await processBriefJob(legacyJob);

		const duration = Date.now() - startTime;
		await job.log(`✅ ${jobType} brief completed in ${duration}ms`);

		return { success: true, duration };
	} catch (error) {
		await job.log(`❌ ${jobType} brief failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * SMS sending processor
 */
async function processSMS(job: ProcessingJob<SendSMSJobMetadata>) {
	await job.log(`Sending SMS to ${job.data.phone_number}`);

	try {
		// Convert ProcessingJob to type-safe legacy format
		const legacyJob = createLegacyJob(job);

		await processSMSJob(legacyJob);
		await job.log('✅ SMS processing completed');

		return { success: true };
	} catch (error) {
		await job.log(`❌ SMS send failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * Notification processor (Multi-channel notifications)
 */
async function processNotificationWrapper(job: ProcessingJob<NotificationJobMetadata>) {
	const channel = job.data.channel || 'unknown';
	await job.log(`📬 Processing ${channel} notification`);

	try {
		// Process notification (already handles ProcessingJob type)
		await processNotification(job);
		await job.log(`✅ ${channel} notification sent successfully`);

		return { success: true };
	} catch (error) {
		await job.log(`❌ ${channel} notification failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * Project activity batch flush processor
 */
async function processProjectActivityBatchFlush(
	job: ProcessingJob<ProjectActivityBatchFlushJobMetadata>
) {
	const batchId = job.data.batch_id || job.data.batchId || 'unknown';
	await job.log(`🧩 Flushing project activity batch ${batchId}`);

	try {
		const result = await processProjectActivityBatchFlushJob(job);
		await job.log(
			`✅ Project activity batch ${batchId} flush result: ${result.status}${result.event_id ? ` (event ${result.event_id})` : ''}`
		);
		return result;
	} catch (error) {
		await job.log(`❌ Project activity batch flush failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * Daily SMS scheduler processor (Calendar event reminders)
 */
async function processScheduleDailySMS(job: ProcessingJob<DailySMSJobData>) {
	const { userId, date } = job.data;
	const startTime = Date.now();

	await job.log(`📱 Daily SMS scheduling started for user ${userId}, date ${date}`);

	try {
		// Convert ProcessingJob to type-safe legacy format
		const legacyJob = createLegacyJob(job);

		// Process daily SMS scheduling
		const result = await processDailySMS(legacyJob);

		const duration = Date.now() - startTime;
		await job.log(
			`✅ Daily SMS scheduling completed in ${duration}ms - ${result.scheduled_count || 0} messages scheduled`
		);

		return result;
	} catch (error) {
		await job.log(`❌ Daily SMS scheduling failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * Chat session classification processor
 * Generates titles and extracts topics from chat sessions
 */
async function processChatClassification(job: ProcessingJob<ChatClassificationJobData>) {
	const { sessionId } = job.data;
	const startTime = Date.now();

	await job.log(`🏷️  Chat classification started for session ${sessionId}`);

	try {
		// Convert ProcessingJob to type-safe legacy format
		const legacyJob = createLegacyJob(job);

		// Process chat classification
		const result = await processChatClassificationJob(legacyJob);

		const duration = Date.now() - startTime;
		await job.log(`✅ Chat classification completed in ${duration}ms`);

		return result;
	} catch (error) {
		await job.log(`❌ Chat classification failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * Voice note transcription processor (background for long recordings)
 */
async function processVoiceNoteTranscription(
	job: ProcessingJob<VoiceNoteTranscriptionJobMetadata>
) {
	await job.log('🎙️ Voice note transcription job received');

	try {
		const result = await processVoiceNoteTranscriptionJob(job);
		await job.log('✅ Voice note transcription completed');
		return result;
	} catch (error) {
		await job.log(`❌ Voice note transcription failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * Daily brief audio narration processor.
 */
async function processBriefAudio(job: ProcessingJob<GenerateBriefAudioJobMetadata>) {
	await job.log('Brief audio narration job received');

	try {
		const result = await processBriefAudioJob(job);
		await job.log('Brief audio narration job completed');
		return result;
	} catch (error) {
		await job.log(`Brief audio narration job failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * Ontology asset OCR processor
 */
async function processAssetOcr(job: ProcessingJob<AssetOcrJobMetadata>) {
	await job.log('Ontology asset OCR job received');
	try {
		const result = await processAssetOcrJob(job);
		await job.log('Ontology asset OCR job completed');
		return result;
	} catch (error) {
		await job.log(`Ontology asset OCR job failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * Semantic discovery embedding processor (embed_onto_entity)
 */
async function processEmbedEntity(job: ProcessingJob<EmbedOntoEntityJobMetadata>) {
	try {
		// Every document content change lands here, whoever wrote it; keep its heading
		// outline fresh for the context finder (tasker 150). Best effort, never throws.
		if (job.data.entityType === 'document') {
			await refreshDocumentOutline(supabase as never, job.data.entityId);
			// Names in the doc follow the edit ~5 min after typing stops (tasker 167).
			await enqueueDocumentMentions(supabase as never, job.data.entityId);
		}
		const legacyJob = createLegacyJob<EmbedOntoEntityJobMetadata>(job);
		return await processEmbedOntoEntity(legacyJob);
	} catch (error) {
		await job.log(`Entity embedding job failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

async function processAgentRun(job: ProcessingJob<AgentRunJobMetadata>) {
	await job.log('Agent Run job received');

	try {
		const result = await processAgentRunJob(job);
		await job.log('Agent Run job completed');
		return result;
	} catch (error) {
		await job.log(`Agent Run job failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * Project context snapshot processor
 */
async function processProjectContextSnapshot(
	job: ProcessingJob<ProjectContextSnapshotJobMetadata>
) {
	await job.log('Project context snapshot job received');

	try {
		const result = await processProjectContextSnapshotJob(job);
		await job.log('Project context snapshot job completed');
		return result;
	} catch (error) {
		await job.log(`Project context snapshot job failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * Project tile emoji processor (pick_project_emoji, queued on project insert)
 */
async function processPickProjectEmoji(job: ProcessingJob<PickProjectEmojiJobMetadata>) {
	try {
		const result = await processPickProjectEmojiJob(job);
		await job.log(
			`Project emoji: ${result.outcome}${result.glyphs ? ` ${result.glyphs.join('')}` : ''}`
		);
		return result;
	} catch (error) {
		await job.log(`Project emoji job failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * Workspace suggestions (workspace_suggest, queued a few minutes after a loose capture):
 * groupings and filings the person accepts or dismisses; nothing moves on its own.
 */
async function processWorkspaceSuggest(job: ProcessingJob<WorkspaceSuggestJobMetadata>) {
	try {
		const result = await processWorkspaceSuggestJob(job);
		await job.log(
			`Workspace suggestions: ${result.outcome}${result.reason ? ` (${result.reason})` : ''}`
		);
		return result;
	} catch (error) {
		await job.log(`Workspace suggestions job failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * Link filer (link_filer, queued 2 minutes after a task, plan or milestone lands in a project):
 * files unplaced new work under the plan, milestone or goal it belongs to.
 */
async function processLinkFiler(job: ProcessingJob<LinkFilerJobMetadata>) {
	try {
		const result = await processLinkFilerJob(job);
		await job.log(`Link filer: ${result.outcome}${result.reason ? ` (${result.reason})` : ''}`);
		return result;
	} catch (error) {
		await job.log(`Link filer job failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * Project loop (reconciliation suggestions) processor
 */
async function processProjectLoop(job: ProcessingJob<ProjectLoopJobMetadata>) {
	await job.log('Project loop job received');

	try {
		const result = await processProjectLoopJob(job);
		await job.log('Project loop job completed');
		return result;
	} catch (error) {
		await job.log(`Project loop job failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * Tables: AI question-column fill (table_ai_fill, queued by "Fill" on a column)
 */
async function processTableAiFill(job: ProcessingJob) {
	try {
		return await processTableAiFillJob(job);
	} catch (error) {
		await job.log(`Table AI fill job failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * Knowledge graph research ("Find more"): web search + cited facts for up to 25 entries,
 * two at a time, inside the run's budget (tasker 160).
 */
async function processKnowledgeEnrich(job: ProcessingJob) {
	try {
		const result = await processKnowledgeEnrichJob(job);
		await job.log(
			`Knowledge research ${result.runId}: ${result.status}, ${result.done} done, ${result.failed} failed, ${result.skipped} skipped, ${result.facts} facts, $${result.costUsd.toFixed(4)}`
		);
		return result;
	} catch (error) {
		await job.log(`Knowledge research failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * "Find where my companies are": free lookups of a user's organizations in the company
 * directory and public registers, with "Which one?" questions for shared names (tasker 170).
 */
async function processKnowledgeLocate(job: ProcessingJob) {
	try {
		const result = await processKnowledgeLocateJob(job);
		const { stats } = result;
		await job.log(
			`Company lookup ${result.runId}: ${result.status}, ${stats.done}/${stats.total} done, ${stats.placed} placed, ${stats.unconfirmed} unconfirmed, ${stats.ask} to ask, ${stats.none + stats.common} not found, ${stats.failed} failed`
		);
		return result;
	} catch (error) {
		await job.log(`Company lookup failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * Document mentions: re-anchor names after a doc edit with the free local name finder
 * (knowledge_doc_mentions, queued after the doc's embedding job; tasker 167)
 */
async function processDocumentMentions(job: ProcessingJob) {
	try {
		const result = await processDocumentMentionsJob(job, { db: supabase as never });
		const reports = result.reports ?? [];
		await job.log(
			`Doc mentions: ${result.outcome}${result.reason ? ` (${result.reason})` : ''}${reports
				.map(
					(r) =>
						` +${r.counts.added} ~${r.counts.moved} edited ${r.counts.edited} -${r.counts.deleted}; ${r.corrections.length} corrections, ${r.linksRemoved.length} links removed, ${r.hidden.length} hidden, ${r.questions.length} questions`
				)
				.join(' |')}`
		);
		return result;
	} catch (error) {
		await job.log(`Doc mentions job failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * Task entities: people, places, times, phones, emails and links read from a task's text
 * (extract_task_entities, queued by a trigger when a task's title or description changes)
 */
async function processExtractTaskEntities(job: ProcessingJob) {
	try {
		const result = await processExtractTaskEntitiesJob(job);
		await job.log(
			`Task entities: ${result.outcome}${result.reason ? ` (${result.reason})` : ''}${
				result.inserted !== undefined
					? ` +${result.inserted} ~${result.updated ?? 0} -${result.removed ?? 0}`
					: ''
			}`
		);
		return result;
	} catch (error) {
		await job.log(`Task entities job failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * Calendar sync projection processor
 */
async function processCalendarSync(job: ProcessingJob) {
	await job.log('Calendar sync job received');

	try {
		const result = await processCalendarSyncJob(job);
		await job.log('Calendar sync job completed');
		return result;
	} catch (error) {
		await job.log(`Calendar sync job failed: ${getErrorMessage(error)}`);
		throw error;
	}
}

/**
 * Start the Supabase-based worker. `scheduledWork` (config/scheduledWork.ts)
 * gates the startup queue purge and the queue alert monitor. `queueConsumers`
 * gates claiming jobs at all: off on a laptop, where the queue is production's.
 */
export async function startWorker({
	scheduledWork,
	queueConsumers = true
}: {
	scheduledWork: boolean;
	queueConsumers?: boolean;
}) {
	console.log('🚀 Starting worker...');
	const lifecycle = getOrCreateGeneralWorkerRuntimeLifecycle();

	// Register processors
	queue.process('generate_daily_brief', processBrief);
	queue.process('run_cycle', (job: ProcessingJob<CycleQueueJobMetadata>) => processCycleRun(job));

	// Register notification processor (multi-channel: push, email, in-app, SMS)
	queue.process('send_notification', processNotificationWrapper);
	queue.process('project_activity_batch_flush', processProjectActivityBatchFlush);

	// Register SMS processors
	queue.process('schedule_daily_sms', processScheduleDailySMS); // Daily calendar event SMS scheduling
	queue.process('send_sms', processSMS); // Send individual SMS (will fail gracefully if Twilio not configured)

	// Register chat session classification processor
	queue.process('classify_chat_session', processChatClassification);

	// Register voice note transcription processor
	queue.process('transcribe_voice_note', processVoiceNoteTranscription);

	// Register daily brief audio narration processor
	queue.process('generate_brief_audio', processBriefAudio);

	// Register ontology asset OCR processor
	queue.process('extract_onto_asset_ocr', processAssetOcr);

	// Register semantic discovery embedding processor
	queue.process('embed_onto_entity', processEmbedEntity);

	// Register Agent Run processor
	queue.process('agent_run', processAgentRun);

	// Register project context snapshot processor
	queue.process('build_project_context_snapshot', processProjectContextSnapshot);

	// Register project tile emoji processor
	queue.process('pick_project_emoji', processPickProjectEmoji);

	// Register Workspace suggestions (groupings and filings for loose items; suggest-only)
	queue.process('workspace_suggest', processWorkspaceSuggest);
	queue.process('link_filer', processLinkFiler);

	// Register project loop (reconciliation suggestions) processor
	queue.process('buildos_project_loop', processProjectLoop);

	// Register Jev freshness radar (Tasker 88) processor; FRESHNESS_RADAR_MODE gates it.
	queue.process('freshness_radar_scan', processFreshnessRadarScanJob);

	// Register chat checkpoint capture (tasker/95): thinking log + START HERE, off the turn path.
	queue.process('capture_chat_checkpoint', processCaptureChatCheckpointJob);

	// Saved long chat messages (tasker 178): one short label per saved text, off the turn path.
	// The cast goes away once `pnpm gen:all` picks up the queue_type value (migration
	// 20261215210000).
	queue.process(
		LABEL_CHAT_SAVED_TEXT_JOB_TYPE as string as QueueJobType,
		processLabelChatSavedTextJob
	);

	// Document consolidation runs: survey a project family, re-decide groups the owner answered in their own words, and draft merges.
	queue.process('consolidation_run', processConsolidationRun);

	// Register "Download my data" exports (Settings → Your data).
	queue.process('user_data_export', processUserDataExportJob);

	// Tables: AI question columns. Big research runs outlast the default queue timeout; a
	// timed-out run resumes on retry from the cells still pending. The cast goes away once
	// `pnpm gen:all` picks up the queue_type value (migration 20261004233000).
	queue.process(TABLE_AI_FILL_JOB_TYPE as string as QueueJobType, processTableAiFill, {
		workerTimeoutMs: TABLE_AI_FILL_WORKER_TIMEOUT_MS
	});

	// Task entities (chips on tasks). The cast goes away once `pnpm gen:all` picks up the
	// queue_type value (migration 20261007120000).
	queue.process(
		EXTRACT_TASK_ENTITIES_JOB_TYPE as string as QueueJobType,
		processExtractTaskEntities
	);

	// Document mentions (tasker 167). The cast goes away once `pnpm gen:all` picks up the
	// queue_type value (migration 20261118200000). Loads the local name finder (~150 MB) once
	// per process on first use; KNOWLEDGE_DOC_MENTIONS=off stops queueing new reads.
	queue.process(
		KNOWLEDGE_DOC_MENTIONS_JOB_TYPE as string as QueueJobType,
		processDocumentMentions
	);

	// Knowledge research runs. The cast goes away once `pnpm gen:all` picks up the queue_type
	// value (migration 20261116230000).
	// 25 entries, two at a time, ~30 s each: allow 20 minutes.
	queue.process(KNOWLEDGE_ENRICH_JOB_TYPE as string as QueueJobType, processKnowledgeEnrich, {
		workerTimeoutMs: 20 * 60 * 1000
	});

	// Company lookups after a contacts import (tasker 170). Free. The cast goes away once
	// `pnpm gen:all` picks up the queue_type value (migration 20261124010000). A job works for
	// about 8 minutes and then queues its own continuation, so 20 minutes is ample.
	queue.process(KNOWLEDGE_LOCATE_JOB_TYPE as string as QueueJobType, processKnowledgeLocate, {
		workerTimeoutMs: 20 * 60 * 1000
	});

	// Register calendar sync projection processor
	queue.process('sync_calendar', processCalendarSync);

	// Check if Twilio is configured
	const twilioEnabled = !!(
		SMS_SENDING_ENABLED &&
		process.env.PRIVATE_TWILIO_ACCOUNT_SID &&
		process.env.PRIVATE_TWILIO_AUTH_TOKEN &&
		process.env.PRIVATE_TWILIO_MESSAGING_SERVICE_SID
	);

	if (!twilioEnabled) {
		console.warn(
			SMS_SENDING_ENABLED
				? '⚠️  SMS functionality disabled - Twilio credentials not configured'
				: `⚠️  ${SMS_SENDING_DISABLED_REASON}`
		);
	}

	// Run queue cleanup on startup to cancel stale jobs and enforce retention
	// (a production purge, so deployed workers only).
	if (scheduledWork) {
		try {
			console.log('🧹 Running startup cleanup check...');
			const cleanupResult = await cleanupStaleJobs({
				staleThresholdHours: config.staleJobThresholdHours,
				oldFailedJobsDays: config.oldFailedJobsDays,
				completedJobsRetentionDays: config.completedJobsRetentionDays,
				maxDeletionBatchSize: config.cleanupBatchSize,
				dryRun: false
			});

			if (cleanupResult.staleCancelled > 0) {
				console.log(`✅ Cancelled ${cleanupResult.staleCancelled} stale job(s) on startup`);
			}
			if (cleanupResult.completedDeleted > 0) {
				console.log(
					`✅ Deleted ${cleanupResult.completedDeleted} completed job(s) on startup`
				);
			}
			if (cleanupResult.errors.length > 0) {
				console.warn('⚠️  Cleanup had errors:', cleanupResult.errors);
			}
		} catch (error) {
			console.error('❌ Startup cleanup failed:', getErrorMessage(error));
			// Continue startup even if cleanup fails - don't block the worker
		}
	}

	// Agentic Chat is owned exclusively by chat-worker.ts. This process starts
	// only the general queue and its registered processors.
	if (queueConsumers) {
		await lifecycle.start();
	} else {
		queueConsumersDisabled = true;
	}

	// Run actionable queue alert checks without dumping cumulative queue history
	// on every tick. The queue_jobs_stats view remains available for on-demand
	// diagnostics, while alerts cover recent failure spikes and runnable backlog.
	if (scheduledWork && config.enableHealthChecks) {
		queueMonitoringInterval = setInterval(async () => {
			// Alert tripwires: failed-job spikes + oldest runnable pending age.
			try {
				const alerts = await checkQueueAlerts(supabase);
				await emitQueueAlerts(alerts);
			} catch (error) {
				console.error(
					'⚠️ Queue alert check crashed:',
					error instanceof Error ? error.message : error
				);
			}
		}, config.statsUpdateInterval);

		console.log(`📈 Queue alert monitoring enabled (every ${config.statsUpdateInterval}ms)`);
	}

	// NOTE: signal handling lives in index.ts (single shutdown path). See
	// shutdownWorker() below, which index.ts's SIGTERM/SIGINT handler awaits.

	console.log('✅ Worker started successfully');

	// List enabled job types (derived from the processors actually registered above)
	const jobTypes = queue.getRegisteredJobTypes();

	console.log(`📋 Processing job types: ${jobTypes.join(', ')}`);

	return queue;
}

/**
 * Gracefully shut the worker down: stop queue monitoring and drain the
 * general queue (stop claiming, then wait for its bounded drain). Called from
 * index.ts's single SIGTERM/SIGINT/crash path.
 * Safe to call more than once.
 */
export async function shutdownWorker(): Promise<void> {
	if (queueMonitoringInterval) {
		clearInterval(queueMonitoringInterval);
		queueMonitoringInterval = null;
	}
	if (generalWorkerRuntimeLifecycle) {
		await generalWorkerRuntimeLifecycle.stop();
		return;
	}
	await queue.stop();
}

export function getWorkerHealth(): GeneralWorkerRuntimeLifecycleHealth {
	if (queueConsumersDisabled) {
		// A local worker that deliberately leaves the queue to the deployed
		// worker: its HTTP API is up and there is nothing to be unhealthy about.
		return {
			healthy: true,
			state: 'idle',
			reason: 'queue_consumers_disabled',
			queue: queue.getHealth()
		};
	}
	if (generalWorkerRuntimeLifecycle) return generalWorkerRuntimeLifecycle.getHealth();
	const queueHealth = queue.getHealth();
	return {
		healthy: false,
		state: 'idle',
		reason: 'worker_runtime_not_initialized',
		queue: queueHealth
	};
}

function getOrCreateGeneralWorkerRuntimeLifecycle(): GeneralWorkerRuntimeLifecycle {
	if (generalWorkerRuntimeLifecycle) return generalWorkerRuntimeLifecycle;
	generalWorkerRuntimeLifecycle = new GeneralWorkerRuntimeLifecycle(queue);
	return generalWorkerRuntimeLifecycle;
}

// Export queue instance for use in other modules
export { queue };
