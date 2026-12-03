// apps/worker/src/scheduler.ts
import { addDays, addHours, isAfter, isBefore } from 'date-fns';
import { toZonedTime } from 'date-fns-tz';
import cron from 'node-cron';
import { format } from 'date-fns';

import { supabase } from './lib/supabase';
import { readAllPages, readByIdChunks } from './lib/utils/readAll';
import { queueConfig } from './config/queueConfig';
import { cleanupStaleJobs } from './lib/utils/queueCleanup';
import { queue } from './lib/queue';
import { PROJECT_LOOPS_ENABLED } from './config/projectLoops';
import {
	enqueueEndOfDayProjectLoops,
	reclaimStalledProjectLoopRuns
} from './workers/project-loop/enqueue';
import { enqueueScheduledProjectAudits } from './workers/project-loop/auditEnqueue';
import {
	type CycleWeekday,
	type DailyBriefJobMetadata,
	type Database
} from '@buildos/shared-types';
import { BriefBackoffCalculator } from './lib/briefBackoffCalculator';
import {
	type Alert,
	calculateNextCycleScheduleAt,
	smsAlertsService,
	smsMetricsService
} from '@buildos/shared-utils';
import { resolveScheduledBriefDate } from './workers/brief/briefDateGuard';
import {
	BRIEF_SCHEDULE_BLOCKING_STATUSES,
	type ExistingBriefScheduleJob,
	getBlockingBriefScheduleKeys,
	getBriefScheduleKey
} from './workers/brief/briefScheduleIdempotency';
import {
	agentRunCostReconciliationEnabled,
	runAgentRunCostReconciliation
} from './workers/agent-run/agentRunCostReconciler';
import {
	agentRunStrandedSweepEnabled,
	runAgentRunStrandedSweep
} from './workers/agent-run/agentRunStrandedSweep';
import { expireUnreviewedProposals } from './workers/agent-run/agentRunProposalExpiry';
import { SMS_SENDING_DISABLED_REASON, SMS_SENDING_ENABLED } from './config/sms';
import { CYCLE_COORDINATOR_ENABLED, CYCLE_DAILY_BRIEF_SHADOW_ENABLED } from './config/cycles';
import { runDueCycleCoordinator } from './workers/cycle/cycleCoordinator';
import {
	recordCycleCoordinatorCompleted,
	recordCycleCoordinatorFailed,
	recordCycleCoordinatorStarted
} from './workers/cycle/cycleObservability';
import {
	persistCycleCoordinatorMetrics,
	persistDailyBriefCycleShadowMetrics
} from './workers/cycle/cycleMetrics';
import { runDailyBriefCycleShadow } from './workers/cycle/dailyBriefCycleShadow';
import { getDailyBriefEligibleUserIds } from './workers/brief/dailyBriefEligibility';
import { checkAndScheduleAgentOperatives } from './scheduler/agentOperatives';
import { runPrivacyRetention } from './scheduler/privacyRetention';
import { chatCaptureEnabled, sweepChatCheckpoints } from './workers/chat/checkpoint/checkpointJob';
import {
	chatClassificationSweepEnabled,
	enqueueChatSessionClassification,
	sweepChatClassifications
} from './workers/chat/classificationSweep';
import { runDocumentDigestSweep } from './workers/document-digest/documentDigest';
import { knowledgeSortUsers, runKnowledgeSortSweep } from './workers/knowledge/knowledgeSortSweep';
import { runKnowledgeSpendAlerts } from './workers/knowledge/knowledgeSpendAlerts';
import { runNewSignupTurnAlerts } from './workers/agentic-chat/newSignupTurnAlerts';
import { SmartLLMService } from './lib/services/smart-llm-service';

export {
	calculateNextOperativeRunTime,
	checkAndScheduleAgentOperatives,
	isOperativeScheduleLockClaimable,
	STALE_OPERATIVE_LOCK_MS
} from './scheduler/agentOperatives';

export type UserBriefPreference = Database['public']['Tables']['user_brief_preferences']['Row'];

// Feature flag for engagement backoff (defaults to false for safety)
const ENGAGEMENT_BACKOFF_ENABLED = process.env.ENGAGEMENT_BACKOFF_ENABLED === 'true';

// Pre-generation buffer to ensure briefs are ready before notification time
// Start generating briefs 2 minutes before the user's scheduled time
const GENERATION_BUFFER_MS = 2 * 60 * 1000; // 2 minutes

// If the hourly tick that should have scheduled a brief was missed (e.g. the
// worker was down for a deploy/restart), backfill it instead of silently
// rolling the user's run time to the next cycle. Bounded so an outage longer
// than this doesn't dump a backlog of stale briefs.
export const MISSED_BRIEF_LOOKBACK_MS = 60 * 60 * 1000; // 1 hour

export function isMissedRunSchedulable(
	runTime: Date,
	now: Date,
	lookbackMs: number = MISSED_BRIEF_LOOKBACK_MS
): boolean {
	const ageMs = now.getTime() - runTime.getTime();
	return ageMs > 0 && ageMs <= lookbackMs;
}

// Initialize backoff calculator
const backoffCalculator = new BriefBackoffCalculator();
let briefSchedulingInFlight: Promise<void> | null = null;
let agentRunCostReconciliationInFlight: Promise<void> | null = null;
let agentRunStrandedSweepInFlight: Promise<void> | null = null;
let cycleCoordinatorInFlight: Promise<void> | null = null;
let dailyBriefCycleShadowInFlight: Promise<void> | null = null;
let chatClassificationSweepInFlight: Promise<void> | null = null;

/**
 * Queue titles and summaries for chats that went quiet without the browser closing them.
 * One run at a time in this process; the per-session dedup key covers other replicas.
 */
export async function runScheduledChatClassificationSweep(): Promise<boolean> {
	if (chatClassificationSweepInFlight) return false;

	chatClassificationSweepInFlight = (async () => {
		const { due, enqueued } = await sweepChatClassifications({
			db: supabase,
			enqueue: (params) => enqueueChatSessionClassification(queue, params)
		});
		if (enqueued > 0) {
			console.log(`🏷️ Chat classification sweep: queued ${enqueued} of ${due} idle chat(s)`);
		}
	})()
		.catch((error) => {
			console.error('🏷️ Chat classification sweep failed:', error);
		})
		.finally(() => {
			chatClassificationSweepInFlight = null;
		});

	await chatClassificationSweepInFlight;
	return true;
}

export async function runScheduledCycleCoordinator(): Promise<boolean> {
	if (cycleCoordinatorInFlight) return false;

	cycleCoordinatorInFlight = (async () => {
		const startedAt = new Date();
		recordCycleCoordinatorStarted(startedAt);
		try {
			const summary = await runDueCycleCoordinator();
			const snapshot = recordCycleCoordinatorCompleted(startedAt, new Date(), summary);
			await persistCycleCoordinatorMetrics(snapshot);
			if (summary.claimed > 0 || summary.failed > 0) {
				console.log(
					`🔄 Cycle coordinator: claimed=${summary.claimed}, admitted=${summary.admitted}, already=${summary.alreadyAdmitted}, overlap=${summary.skippedOverlap}, misfire=${summary.skippedMisfire}, failed=${summary.failed}, maxDueLatencyMs=${summary.maxDueLatencyMs}, durationMs=${snapshot.lastDurationMs}`
				);
			}
			for (const error of summary.errors) console.error(`🔄 Cycle coordinator: ${error}`);
		} catch (error) {
			const snapshot = recordCycleCoordinatorFailed(startedAt, new Date(), error);
			await persistCycleCoordinatorMetrics(snapshot);
			console.error('🔄 Cycle coordinator failed:', error);
		}
	})().finally(() => {
		cycleCoordinatorInFlight = null;
	});

	await cycleCoordinatorInFlight;
	return true;
}

export async function runScheduledDailyBriefCycleShadow(): Promise<boolean> {
	if (dailyBriefCycleShadowInFlight) return false;

	dailyBriefCycleShadowInFlight = (async () => {
		try {
			const summary = await runDailyBriefCycleShadow({
				calculateLegacyNextRunAt: calculateNextRunTime
			});
			await persistDailyBriefCycleShadowMetrics(summary);
			console.log(
				`🌓 Daily Brief Cycle shadow: scanned=${summary.scanned}, comparable=${summary.comparable}, matched=${summary.matched}, mismatched=${summary.mismatched}, missing=${summary.missingCycle}, invalid=${summary.invalid}, matchRate=${summary.matchRatePct}%`
			);
			for (const example of summary.examples) {
				console.warn(
					`🌓 Daily Brief Cycle shadow ${example.reason}: preference=${example.preferenceId}, cycle=${example.cycleId ?? 'missing'}, legacy=${example.legacyNextRunAt ?? 'unavailable'}, cycleNext=${example.cycleNextRunAt ?? 'unavailable'}`
				);
			}
		} catch (error) {
			console.error('🌓 Daily Brief Cycle shadow failed:', error);
		}
	})().finally(() => {
		dailyBriefCycleShadowInFlight = null;
	});

	await dailyBriefCycleShadowInFlight;
	return true;
}

export async function runScheduledAgentRunCostReconciliation(): Promise<boolean> {
	if (agentRunCostReconciliationInFlight) return false;

	agentRunCostReconciliationInFlight = (async () => {
		const summary = await runAgentRunCostReconciliation();
		if (summary.claimed > 0 || summary.errors > 0 || summary.leaseConflicts > 0) {
			console.log(
				`💰 Agent Run cost reconciliation: claimed=${summary.claimed}, settled=${summary.settled}, retry=${summary.retryScheduled}, operator=${summary.needsOperator}, lease conflicts=${summary.leaseConflicts}, errors=${summary.errors}`
			);
		}
	})()
		.catch((error) => {
			console.error('💰 Agent Run cost reconciliation failed:', error);
		})
		.finally(() => {
			agentRunCostReconciliationInFlight = null;
		});

	await agentRunCostReconciliationInFlight;
	return true;
}

export async function runScheduledAgentRunStrandedSweep(): Promise<boolean> {
	if (agentRunStrandedSweepInFlight) return false;

	agentRunStrandedSweepInFlight = (async () => {
		const summary = await runAgentRunStrandedSweep();
		// Reviews nobody answered in 14 days are closed so they stop holding agent slots.
		const proposals = await expireUnreviewedProposals();
		if (proposals.error)
			console.error('🩺 Unreviewed proposal expiry failed:', proposals.error);
		else if (proposals.expired > 0)
			console.log(`🩺 Closed ${proposals.expired} agent run(s) unreviewed for 14 days`);
		if (
			summary.requeuedContinuations > 0 ||
			summary.retiredCancelled > 0 ||
			summary.childrenCancelled > 0 ||
			summary.finalizedFailed > 0 ||
			summary.commitsReturnedToReview > 0 ||
			summary.commitsFinalized > 0 ||
			summary.errors > 0
		) {
			console.log(
				`🩺 Agent Run stranded sweep: scanned=${summary.scanned}, requeued=${summary.requeuedContinuations}, retiredCancelled=${summary.retiredCancelled}, childrenCancelled=${summary.childrenCancelled}, finalizedFailed=${summary.finalizedFailed}, commitsReturnedToReview=${summary.commitsReturnedToReview}, commitsFinalized=${summary.commitsFinalized}, errors=${summary.errors}`
			);
		}
	})()
		.catch((error) => {
			console.error('🩺 Agent Run stranded sweep failed:', error);
		})
		.finally(() => {
			agentRunStrandedSweepInFlight = null;
		});

	await agentRunStrandedSweepInFlight;
	return true;
}

/**
 * Queue brief generation using Supabase queue
 * @param userId - User ID
 * @param scheduledFor - When to START generating the brief
 * @param options - Additional options
 * @param timezone - User's timezone
 * @param engagementMetadata - Re-engagement tracking metadata
 * @param notificationScheduledFor - When to SEND the notification (user's scheduled time)
 */
type QueueBriefOptions = NonNullable<DailyBriefJobMetadata['options']>;
type QueueJobRow = Database['public']['Tables']['queue_jobs']['Row'];

async function queueBriefGeneration(
	userId: string,
	scheduledFor: Date,
	options?: QueueBriefOptions,
	timezone: string = 'UTC',
	engagementMetadata?: {
		isReengagement: boolean;
		daysSinceLastLogin: number;
		engagementStage: 'standard' | 'reengagement' | 'dormant';
	},
	notificationScheduledFor?: Date
): Promise<QueueJobRow> {
	// Fetch the latest timezone from users table (centralized source of truth)
	const { data: user } = await supabase
		.from('users')
		.select('timezone')
		.eq('id', userId)
		.single();

	// Use user's timezone from database, with fallback to provided timezone, then UTC
	const userTimezone = user?.timezone || timezone || 'UTC';

	// Calculate the brief date from the user's notification day, not the pre-generation buffer.
	const briefDate = resolveScheduledBriefDate({
		scheduledFor,
		notificationScheduledFor,
		timezone: userTimezone,
		requestedBriefDate: options?.requestedBriefDate
	});

	console.log(`📅 Queueing brief for user ${userId}:`);
	console.log(`   - Generation starts (UTC): ${scheduledFor.toISOString()}`);
	if (notificationScheduledFor) {
		console.log(`   - Notification sends (UTC): ${notificationScheduledFor.toISOString()}`);
	}
	console.log(`   - User timezone: ${userTimezone}`);
	console.log(`   - Brief date: ${briefDate}`);
	if (engagementMetadata) {
		console.log(`   - Is re-engagement: ${engagementMetadata.isReengagement}`);
		console.log(`   - Days since last login: ${engagementMetadata.daysSinceLastLogin}`);
		console.log(`   - Engagement stage: ${engagementMetadata.engagementStage}`);
	}

	const jobData = {
		userId,
		briefDate,
		options: options
			? { ...options, requestedBriefDate: undefined, ...engagementMetadata }
			: engagementMetadata,
		timezone: userTimezone,
		notificationScheduledFor: notificationScheduledFor?.toISOString() // When to send notification
	};

	// Calculate priority based on immediacy
	const delay = Math.max(0, scheduledFor.getTime() - Date.now());
	const isImmediate = delay < 60000; // Less than 1 minute
	const priority = isImmediate ? 1 : 10;

	// Create dedup key for this specific brief
	const dedupKey = `brief-${userId}-${briefDate}`;

	// All automatic briefs, including backfills and near-hour schedules, share
	// the date key so concurrent replicas deduplicate at database admission.
	const job = await queue.add('generate_daily_brief', userId, jobData, {
		priority,
		scheduledFor,
		dedupKey
	});

	const jobType = isImmediate ? 'immediate' : 'scheduled';
	console.log(`📋 Queued ${jobType} brief generation:`);
	console.log(`   - User: ${userId}`);
	console.log(`   - Brief date: ${briefDate}`);
	console.log(`   - Job ID: ${job.queue_job_id}`);
	console.log(`   - Priority: ${priority}`);

	return job;
}

/**
 * Nightly task: refresh the 30-day rolling view counts on `onto_public_pages`.
 * Delegates entirely to a Postgres RPC that recomputes from the detail table.
 */
async function refreshPublicPage30dViewCounts() {
	try {
		const { data, error } = await supabase.rpc('refresh_onto_public_page_30d_counts');
		if (error) {
			console.error('Failed to refresh public page 30d view counts:', error);
			return;
		}
		const pagesUpdated = typeof data === 'number' ? data : 0;
		console.log(`👀 Refreshed 30d view counts for ${pagesUpdated} public pages`);
	} catch (error) {
		console.error('Unexpected error refreshing public page 30d view counts:', error);
	}
}

/**
 * Start the scheduler
 */
export function startScheduler() {
	console.log('📅 Starting scheduler...');

	// Run every hour to check for scheduled briefs
	cron.schedule('0 * * * *', async () => {
		console.log('🔍 Checking for scheduled briefs...');
		await checkAndScheduleBriefs();
	});

	if (SMS_SENDING_ENABLED) {
		// Run at midnight to schedule daily SMS reminders
		cron.schedule('0 0 * * *', async () => {
			console.log('📱 Checking for daily SMS reminders...');
			await checkAndScheduleDailySMS();
		});

		// Run hourly to check SMS alert thresholds and refresh metrics view
		cron.schedule('0 * * * *', async () => {
			console.log('🚨 Checking SMS alert thresholds...');
			await checkSMSAlerts();
		});
	}

	// Nightly refresh of the 30-day rolling view counts on public pages.
	cron.schedule('17 3 * * *', async () => {
		console.log('👀 Refreshing public-page 30d view counts...');
		await refreshPublicPage30dViewCounts();
	});

	// End-of-day project loops: hourly check that only enqueues projects whose
	// owner is in the first local hour after midnight. Always on:
	// PROJECT_LOOPS_ENABLED is a constant since July 2026 (config/projectLoops.ts).
	cron.schedule('0 * * * *', async () => {
		if (!PROJECT_LOOPS_ENABLED) return;
		console.log('🔁 Enqueuing end-of-day project loops...');
		try {
			const {
				enqueued,
				scanned,
				skippedInvalidOwner = 0,
				skippedTimezoneWindow = 0,
				skippedOutsideLocalDay = 0,
				skippedFanoutCap = 0
			} = await enqueueEndOfDayProjectLoops();
			console.log(
				`🔁 Project loops: enqueued ${enqueued}/${scanned} active projects, skipped invalid owner=${skippedInvalidOwner}, outside timezone window=${skippedTimezoneWindow}, outside local day=${skippedOutsideLocalDay}, fanout cap=${skippedFanoutCap}`
			);
		} catch (error) {
			console.error('🔁 Project loop scheduling failed:', error);
		}
	});

	// Complete-audit cadence remains a single daily scan; the per-user timezone
	// fan-out applies only to light end-of-day project loops. 03:00 UTC, an hour
	// before Eastern midnight (04:00 UTC in EDT): the audit reviews first and
	// that night's light loop then sees no new activity since it (tasker 111).
	// At 04:00 both fired in the same minute and read the same changes twice.
	cron.schedule('0 3 * * *', async () => {
		if (!PROJECT_LOOPS_ENABLED) return;
		try {
			const audits = await enqueueScheduledProjectAudits();
			console.log(
				`🔎 Project audits: queued ${audits.queued}/${audits.scanned}, skipped=${audits.skipped}, deferred=${audits.deferred}, failed=${audits.failed}, skipped invalid owner=${audits.skippedInvalidOwner}`
			);
		} catch (error) {
			console.error('🔎 Project audit scheduling failed:', error);
		}
	});

	// Proactively reclaim project-loop runs stuck running/queued and finalize
	// waiting_review runs whose suggestions are all decided, independent of when
	// the project is next enqueued (audit Tier 1 #7). No-ops unless loops are on.
	cron.schedule('*/30 * * * *', async () => {
		if (!PROJECT_LOOPS_ENABLED) return;
		try {
			const { failedRunning, failedQueued, finalizedReview, failedAudits } =
				await reclaimStalledProjectLoopRuns();
			if (failedRunning || failedQueued || finalizedReview || failedAudits) {
				console.log(
					`🔁 Project loop reclaim: failed running=${failedRunning}, queued=${failedQueued}, finalized review=${finalizedReview}, failed audits=${failedAudits}`
				);
			}
		} catch (error) {
			console.error('🔁 Project loop reclaim failed:', error);
		}
	});

	// Document summaries (tasker 152): documents without a description get a short AI summary
	// once they have been quiet for 3 minutes. Set DOCUMENT_DIGEST_SWEEP_ENABLED=false to stop.
	if (process.env.DOCUMENT_DIGEST_SWEEP_ENABLED !== 'false') {
		let digestLlm: SmartLLMService | null = null;
		let digestRunning = false;
		cron.schedule('*/5 * * * *', async () => {
			if (digestRunning) return;
			digestRunning = true;
			try {
				const { candidates, outcomes } = await runDocumentDigestSweep({
					db: supabase as never,
					llm: (digestLlm ??= new SmartLLMService())
				});
				if (candidates) console.log('📝 Document summaries:', { candidates, ...outcomes });
			} catch (error) {
				console.error('📝 Document summary sweep failed:', error);
			} finally {
				digestRunning = false;
			}
		});
		console.log('📝 Document summary sweep scheduled (every 5 minutes)');
	}

	// Knowledge sorter (tasker 169): hourly, sort new people/orgs into "your world" or "just
	// mentioned" once 25 wait or the oldest waited a day. Paid (~$0.0006 per 20 entries), so off
	// unless KNOWLEDGE_SORT_USER_IDS lists users (or *).
	const sortUsers = knowledgeSortUsers();
	if (sortUsers) {
		let sortRunning = false;
		cron.schedule('23 * * * *', async () => {
			if (sortRunning) return;
			sortRunning = true;
			try {
				const result = await runKnowledgeSortSweep({
					db: supabase as never,
					users: sortUsers,
					log: (message, detail) => console.log(message, detail ?? '')
				});
				if (result.users || result.failed) console.log('🗂️ Knowledge sort sweep:', result);
			} catch (error) {
				console.error('🗂️ Knowledge sort sweep failed:', error);
			} finally {
				sortRunning = false;
			}
		});
		console.log('🗂️ Knowledge sort sweep scheduled (hourly at :23)');
	}

	// Knowledge spend (DJ, 2026-11-18): alert admins in-app when someone's chat wrap-up or
	// research spend reaches today's cap, or everyone's together passes the daily total. Free.
	let spendAlertsRunning = false;
	cron.schedule('*/15 * * * *', async () => {
		if (spendAlertsRunning) return;
		spendAlertsRunning = true;
		try {
			const result = await runKnowledgeSpendAlerts({ db: supabase as never });
			if (result.sent) console.log('💸 Knowledge spend alerts:', result);
		} catch (error) {
			console.error('💸 Knowledge spend alerts failed:', error);
		} finally {
			spendAlertsRunning = false;
		}
	});
	console.log('💸 Knowledge spend alerts scheduled (every 15 minutes)');

	// New signups (2026-11-25): alert admins in-app, and the founder by email, when someone
	// in their first two weeks sends a chat message that ends without a reply, so they can
	// be written to the same hour. Free.
	let signupTurnAlertsRunning = false;
	cron.schedule('*/5 * * * *', async () => {
		if (signupTurnAlertsRunning) return;
		signupTurnAlertsRunning = true;
		try {
			const result = await runNewSignupTurnAlerts({ db: supabase as never });
			if (result.sent || result.emailed) console.log('🚪 New signup turn alerts:', result);
		} catch (error) {
			console.error('🚪 New signup turn alerts failed:', error);
		} finally {
			signupTurnAlertsRunning = false;
		}
	});
	console.log('🚪 New signup turn alerts scheduled (every 5 minutes)');

	// Saved Operatives: enqueue due Agent Runs through the normal agent_run queue.
	cron.schedule('*/5 * * * *', async () => {
		await checkAndScheduleAgentOperatives();
	});

	// Cycle admission stays dark until the Daily Brief migration reaches a
	// shadow/canary cohort. Database leases make replica concurrency safe.
	if (CYCLE_COORDINATOR_ENABLED) {
		cron.schedule('* * * * *', async () => {
			await runScheduledCycleCoordinator();
		});
		console.log('🔄 Cycle due-trigger coordinator scheduled (every minute)');
	}

	if (CYCLE_DAILY_BRIEF_SHADOW_ENABLED) {
		cron.schedule('7 * * * *', async () => {
			await runScheduledDailyBriefCycleShadow();
		});
		console.log('🌓 Daily Brief Cycle shadow comparison scheduled (hourly at :07)');
	}

	// Cost reconciliation is opt-in until both ledger migrations have been
	// deployed. Database leases make this safe across scheduler replicas.
	if (agentRunCostReconciliationEnabled()) {
		cron.schedule('*/5 * * * *', async () => {
			await runScheduledAgentRunCostReconciliation();
		});
		console.log('💰 Agent Run cost reconciliation scheduled (every 5 minutes)');
	}

	// Chat checkpoint capture (tasker/95): enqueue captures for project chats that
	// crossed a size/turn threshold or went idle. Nothing runs inside a chat turn.
	// Set CHAT_CHECKPOINT_CAPTURE_ENABLED=false to disable.
	if (chatCaptureEnabled()) {
		cron.schedule('* * * * *', async () => {
			try {
				const { scanned, enqueued } = await sweepChatCheckpoints();
				if (enqueued > 0) {
					console.log(
						`📝 Chat checkpoint sweep: enqueued ${enqueued}/${scanned} session(s)`
					);
				}
			} catch (error) {
				console.error('📝 Chat checkpoint sweep failed:', error);
			}
		});
		console.log('📝 Chat checkpoint capture sweep scheduled (every minute)');
	}

	// Chat titles and summaries: the browser only queues classification when a chat is
	// closed, and most chats never are. Queue it from here once a chat of any context
	// type has been quiet for 10 minutes (at most 5 per run, newest first). Independent
	// of checkpoint capture. Set CHAT_CLASSIFICATION_SWEEP_ENABLED=false to disable.
	if (chatClassificationSweepEnabled()) {
		cron.schedule('*/2 * * * *', async () => {
			await runScheduledChatClassificationSweep();
		});
		console.log('🏷️ Chat classification sweep scheduled (every 2 minutes)');
	}

	// Stranded-run liveness recovery. Every action is idempotent/bounded and
	// guarded against live workers, so it is safe to run across replicas. Default
	// ON; set AGENT_RUN_STRANDED_SWEEP_ENABLED=false to disable.
	if (agentRunStrandedSweepEnabled()) {
		cron.schedule('*/2 * * * *', async () => {
			await runScheduledAgentRunStrandedSweep();
		});
		console.log('🩺 Agent Run stranded sweep scheduled (every 2 minutes)');
	}

	// Run queue retention cleanup on a cron schedule
	if (queueConfig.enableRetentionCleanup) {
		if (cron.validate(queueConfig.retentionCleanupCron)) {
			cron.schedule(queueConfig.retentionCleanupCron, async () => {
				await runQueueRetentionCleanup();
			});
			console.log(
				`🧹 Queue retention cleanup scheduled (${queueConfig.retentionCleanupCron})`
			);
		} else {
			console.warn(
				`⚠️ Invalid QUEUE_RETENTION_CLEANUP_CRON value "${queueConfig.retentionCleanupCron}", scheduled cleanup disabled`
			);
		}
	}

	// Also run once at startup
	setTimeout(() => {
		checkAndScheduleBriefs();
	}, 5000);
	setTimeout(() => {
		checkAndScheduleAgentOperatives();
	}, 8000);
	if (CYCLE_COORDINATOR_ENABLED) {
		setTimeout(() => {
			void runScheduledCycleCoordinator();
		}, 10_000);
	}
	if (CYCLE_DAILY_BRIEF_SHADOW_ENABLED) {
		setTimeout(() => {
			void runScheduledDailyBriefCycleShadow();
		}, 20_000);
	}
	if (agentRunCostReconciliationEnabled()) {
		setTimeout(() => {
			void runScheduledAgentRunCostReconciliation();
		}, 15_000);
	}
	if (agentRunStrandedSweepEnabled()) {
		setTimeout(() => {
			void runScheduledAgentRunStrandedSweep();
		}, 12_000);
	}

	console.log(
		`⏰ Scheduler started - checking every hour (briefs), every 5 minutes (Operatives)${SMS_SENDING_ENABLED ? ', every hour (SMS alerts), and midnight (SMS scheduling)' : '; SMS crons disabled'}`
	);
}

export async function runQueueRetentionCleanup() {
	try {
		console.log('🧹 Running scheduled queue retention cleanup...');
		const result = await cleanupStaleJobs({
			staleThresholdHours: queueConfig.staleJobThresholdHours,
			oldFailedJobsDays: queueConfig.oldFailedJobsDays,
			completedJobsRetentionDays: queueConfig.completedJobsRetentionDays,
			maxDeletionBatchSize: queueConfig.cleanupBatchSize,
			dryRun: false
		});

		if (
			result.staleCancelled > 0 ||
			result.oldFailedCancelled > 0 ||
			result.completedDeleted > 0
		) {
			console.log(
				`✅ Scheduled queue retention cleanup complete: stale=${result.staleCancelled}, oldFailed=${result.oldFailedCancelled}, completedDeleted=${result.completedDeleted}`
			);
		} else {
			console.log('✅ Scheduled queue retention cleanup complete: nothing to clean');
		}

		if (result.errors.length > 0) {
			console.warn('⚠️ Scheduled queue retention cleanup had errors:', result.errors);
		}
	} catch (error) {
		console.error('❌ Scheduled queue retention cleanup failed:', error);
	}

	// Every derived/pass-through store's window, drained under a time budget.
	try {
		await runPrivacyRetention();
	} catch (error) {
		console.error('❌ Scheduled privacy retention failed:', error);
	}
}

/**
 * Check and schedule briefs
 */
/**
 * Batch-load the timezone that scheduling keys off. Returns null when the lookup
 * fails: falling back to UTC would queue every user at the wrong local time, and
 * that job would then block the correct run as a duplicate. Logs identify users
 * by id only, so no name or email is loaded.
 */
export async function loadSchedulingUserProfiles(userIds: string[]): Promise<{
	timezoneByUserId: Map<string, string>;
	deletionPendingUserIds: Set<string>;
} | null> {
	// Chunked and paged: one request stops at 1,000 rows and would silently drop people.
	const { data: users, error } = await readByIdChunks<{
		id: string;
		timezone: string | null;
		deletion_status: string | null;
	}>(userIds, (ids, from, to) =>
		supabase
			.from('users')
			.select('id, timezone, deletion_status')
			.in('id', ids)
			.order('id')
			.range(from, to)
	);
	if (error) {
		console.error('Failed to load user timezones for scheduling:', error);
		return null;
	}

	const timezoneByUserId = new Map<string, string>();
	// Accounts with a pending or processing deletion get no scheduled work.
	const deletionPendingUserIds = new Set<string>();
	(users ?? []).forEach((user) => {
		if (user.id && user.timezone) {
			timezoneByUserId.set(user.id, user.timezone);
		}
		if (user.id && user.deletion_status) {
			deletionPendingUserIds.add(user.id);
		}
	});
	return { timezoneByUserId, deletionPendingUserIds };
}

function checkAndScheduleBriefs(): Promise<void> {
	if (!briefSchedulingInFlight) {
		briefSchedulingInFlight = scheduleBriefs().finally(() => {
			briefSchedulingInFlight = null;
		});
	}
	return briefSchedulingInFlight;
}

async function scheduleBriefs() {
	try {
		const now = new Date();
		const oneHourFromNow = addHours(now, 1);

		// Every active brief setting, read page by page: one request stops at 1,000
		// rows and anyone past that would silently get no brief.
		const { data: preferences, error } = await readAllPages((from, to) =>
			supabase
				.from('user_brief_preferences')
				.select('*')
				.eq('is_active', true)
				.order('id')
				.range(from, to)
		);

		if (error) {
			console.error('Error fetching user preferences:', error);
			return;
		}

		if (!preferences || preferences.length === 0) {
			console.log('📝 No active brief preferences found');
			return;
		}

		console.log(`📋 Found ${preferences.length} active preference(s)`);

		// An active schedule is not enough to make a brief useful. Resolve
		// ontology eligibility before engagement and user lookups so accounts with
		// no briefable project content do not enter the queue at all.
		const preferenceUserIds = preferences
			.map((preference) => preference.user_id)
			.filter(Boolean);
		const eligibleUserIds = await getDailyBriefEligibleUserIds(preferenceUserIds);
		const eligiblePreferences = preferences.filter((preference) =>
			eligibleUserIds.has(preference.user_id)
		);
		const skippedProjectlessCount = preferences.length - eligiblePreferences.length;

		if (skippedProjectlessCount > 0) {
			console.log(
				`⏭️ Skipping ${skippedProjectlessCount} active brief preference(s) with no eligible ontology projects`
			);
		}

		if (eligiblePreferences.length === 0) {
			console.log('✅ No active brief preferences have eligible ontology projects');
			return;
		}

		// PHASE 0: Batch fetch user timezones (centralized source of truth)
		const userIds = eligiblePreferences.map((preference) => preference.user_id);
		const userProfiles = await loadSchedulingUserProfiles(userIds);
		// Fail closed; the next scheduler tick retries.
		if (!userProfiles) return;
		const { timezoneByUserId: userTimezoneMap, deletionPendingUserIds } = userProfiles;

		// PHASE 1: Batch fetch engagement data for all users (if enabled)
		// OPTIMIZED: Uses single batch query instead of 2 queries per user
		const engagementDataMap = new Map<
			string,
			{
				shouldSend: boolean;
				isReengagement: boolean;
				daysSinceLastLogin: number;
				engagementStage: 'standard' | 'reengagement' | 'dormant';
				reason?: string;
			}
		>();

		if (ENGAGEMENT_BACKOFF_ENABLED && eligiblePreferences.length > 0) {
			console.log('🔍 Batch checking engagement status for all users (optimized)...');

			try {
				// Single batch call that uses 2 queries for ALL users instead of 2 per user
				// For 100 users: 2 queries vs 200 queries (100x improvement)
				const batchResults = await backoffCalculator.shouldSendDailyBriefBatch(userIds);

				// Transfer results to the engagement map
				batchResults.forEach((decision, userId) => {
					engagementDataMap.set(userId, decision);
				});

				console.log(
					`✅ Batch engagement check complete: ${engagementDataMap.size}/${userIds.length} users processed`
				);
			} catch (error) {
				console.error('❌ Batch engagement check failed:', error);
				console.log('⚠️ Falling back to individual engagement checks...');

				// Fallback to original behavior if batch fails
				const MAX_CONCURRENT_CHECKS = 20;
				for (let i = 0; i < eligiblePreferences.length; i += MAX_CONCURRENT_CHECKS) {
					const batch = eligiblePreferences.slice(i, i + MAX_CONCURRENT_CHECKS);

					const engagementChecks = await Promise.allSettled(
						batch.map(async (preference) => {
							if (!preference.user_id) return null;
							try {
								const decision = await backoffCalculator.shouldSendDailyBrief(
									preference.user_id
								);
								return { userId: preference.user_id, decision };
							} catch (err) {
								console.error(
									`Failed to check engagement for user ${preference.user_id}:`,
									err
								);
								return null;
							}
						})
					);

					engagementChecks.forEach((result) => {
						if (result.status === 'fulfilled' && result.value) {
							const { userId, decision } = result.value;
							engagementDataMap.set(userId, decision);
						}
					});
				}
			}
		}

		// PHASE 2: Calculate next run times and filter users needing briefs
		const usersToSchedule: Array<{
			preference: UserBriefPreference;
			nextRunTime: Date;
			generationStartTime: Date;
			briefDate: string;
			engagementMetadata?: {
				isReengagement: boolean;
				daysSinceLastLogin: number;
				engagementStage: 'standard' | 'reengagement' | 'dormant';
			};
		}> = [];

		for (const preference of eligiblePreferences) {
			if (!preference.user_id) {
				console.warn('Skipping preference with no user_id');
				continue;
			}
			if (deletionPendingUserIds.has(preference.user_id)) {
				continue;
			}

			// Check engagement status
			let engagementMetadata:
				| {
						isReengagement: boolean;
						daysSinceLastLogin: number;
						engagementStage: 'standard' | 'reengagement' | 'dormant';
				  }
				| undefined;

			if (ENGAGEMENT_BACKOFF_ENABLED) {
				const backoffDecision = engagementDataMap.get(preference.user_id);

				if (!backoffDecision?.shouldSend) {
					console.log(
						`⏸️ Skipping brief for user ${preference.user_id}: ${backoffDecision?.reason || 'unknown'}`
					);
					continue;
				}

				engagementMetadata = {
					isReengagement: backoffDecision.isReengagement,
					daysSinceLastLogin: backoffDecision.daysSinceLastLogin,
					engagementStage: backoffDecision.engagementStage
				};

				const briefType =
					backoffDecision.engagementStage === 'dormant'
						? 'dormant-account'
						: backoffDecision.isReengagement
							? 're-engagement'
							: 'standard';
				console.log(
					`📧 Will queue ${briefType} brief for user ${preference.user_id} (inactive for ${backoffDecision.daysSinceLastLogin} days)`
				);
			}

			const nextRunTime = calculateNextRunTime(
				preference,
				now,
				userTimezoneMap.get(preference.user_id) || 'UTC'
			);

			if (!nextRunTime) {
				console.warn(`Could not calculate next run time for user ${preference.user_id}`);
				continue;
			}

			// Check if the next run time is within the next hour
			let scheduledRunTime = nextRunTime;
			let isMissedRunBackfill = false;

			if (!(isAfter(nextRunTime, now) && isBefore(nextRunTime, oneHourFromNow))) {
				// Outside the forward window means nextRunTime already rolled to the
				// next cycle, which would silently swallow a run that was due within
				// the last hour (e.g. the worker was down for a deploy/restart).
				// Recover the occurrence that was actually due and, if it's still
				// within the bounded lookback, backfill it now instead of losing it.
				const intervalDays = preference.frequency === 'weekly' ? 7 : 1;
				const missedRunTime = addDays(nextRunTime, -intervalDays);

				if (isMissedRunSchedulable(missedRunTime, now)) {
					scheduledRunTime = missedRunTime;
					isMissedRunBackfill = true;
				} else {
					continue;
				}
			}

			// Calculate when to START generation (buffer before notification time)
			const generationStartTime = new Date(scheduledRunTime.getTime() - GENERATION_BUFFER_MS);

			if (isMissedRunBackfill) {
				console.warn(
					`⏮️ Backfilling missed brief for user ${preference.user_id}: original run time ${scheduledRunTime.toISOString()}`
				);
			}

			usersToSchedule.push({
				preference,
				nextRunTime: scheduledRunTime, // User's scheduled notification time
				generationStartTime, // When to start generating
				briefDate: resolveScheduledBriefDate({
					scheduledFor: generationStartTime,
					notificationScheduledFor: scheduledRunTime,
					timezone: userTimezoneMap.get(preference.user_id) || 'UTC'
				}),
				engagementMetadata
			});
		}

		if (usersToSchedule.length === 0) {
			console.log('✅ No briefs need to be scheduled at this time');
			return;
		}

		// PHASE 3: Check for an active same-user/date job or a terminal quiet
		// catch-up. Completed jobs without a durable notification outcome retain
		// one idempotent recovery pass after persisting the brief.
		console.log(`🔍 Checking for existing jobs for ${usersToSchedule.length} user(s)...`);
		const schedulesByBriefDate = new Map<string, typeof usersToSchedule>();
		for (const schedule of usersToSchedule) {
			const schedules = schedulesByBriefDate.get(schedule.briefDate) ?? [];
			schedules.push(schedule);
			schedulesByBriefDate.set(schedule.briefDate, schedules);
		}

		const existingJobResults = await Promise.all(
			Array.from(schedulesByBriefDate.entries()).map(async ([briefDate, schedules]) => {
				const userIds = Array.from(
					new Set(schedules.map(({ preference }) => preference.user_id))
				);
				const { data, error: existingJobsError } = await readByIdChunks(
					userIds,
					(ids, from, to) =>
						supabase
							.from('queue_jobs')
							.select('id, user_id, status, metadata')
							.in('user_id', ids)
							.eq('job_type', 'generate_daily_brief')
							.in('status', BRIEF_SCHEDULE_BLOCKING_STATUSES)
							.contains('metadata', { briefDate })
							.order('id')
							.range(from, to)
				);

				return { data, error: existingJobsError, briefDate };
			})
		);

		const failedExistingJobCheck = existingJobResults.find(({ error }) => error);
		if (failedExistingJobCheck) {
			console.error(
				`Failed to check existing brief jobs for ${failedExistingJobCheck.briefDate}:`,
				failedExistingJobCheck.error
			);
			// Fail closed. The next scheduler tick can retry safely; queueing without
			// an idempotency check can send a duplicate brief today.
			return;
		}

		const existingJobs = existingJobResults.flatMap(
			({ data }) => (data ?? []) as ExistingBriefScheduleJob[]
		);
		const blockingScheduleKeys = getBlockingBriefScheduleKeys(existingJobs);

		// Filter out users who already have jobs scheduled
		const usersToQueue = usersToSchedule.filter(({ preference, briefDate }) => {
			if (blockingScheduleKeys.has(getBriefScheduleKey(preference.user_id, briefDate))) {
				console.log(
					`⏭️ Brief already handled for user ${preference.user_id} on ${briefDate}`
				);
				return false;
			}

			return true;
		});

		// PHASE 4: Batch queue all jobs in parallel
		if (usersToQueue.length === 0) {
			console.log('✅ All users already have briefs scheduled');
			return;
		}

		console.log(`📨 Queueing ${usersToQueue.length} brief(s) in parallel...`);
		const queueResults = await Promise.allSettled(
			usersToQueue.map(
				async ({ preference, nextRunTime, generationStartTime, engagementMetadata }) => {
					console.log(`⏰ Scheduling brief for user ${preference.user_id}:`);
					console.log(`   - Generation starts: ${generationStartTime.toISOString()}`);
					console.log(`   - Notification sends: ${nextRunTime.toISOString()}`);
					await queueBriefGeneration(
						preference.user_id,
						generationStartTime, // Start generating early
						undefined,
						userTimezoneMap.get(preference.user_id) || 'UTC', // Use centralized timezone from users table
						engagementMetadata,
						nextRunTime // Send notification at user's scheduled time
					);
					return preference.user_id;
				}
			)
		);

		// Log results
		const successCount = queueResults.filter((r) => r.status === 'fulfilled').length;
		const failureCount = queueResults.filter((r) => r.status === 'rejected').length;

		console.log(`✅ Successfully queued ${successCount} brief(s)`);
		if (failureCount > 0) {
			console.warn(`⚠️ Failed to queue ${failureCount} brief(s)`);
			queueResults.forEach((result, i) => {
				if (result.status === 'rejected') {
					console.error(
						`Failed to queue brief for user ${usersToQueue[i].preference.user_id}:`,
						result.reason
					);
				}
			});
		}
	} catch (error) {
		console.error('Error in checkAndScheduleBriefs:', error);
	}
}

/**
 * Calculate next run time for a user preference
 */
export function calculateNextRunTime(
	preference: UserBriefPreference,
	now: Date,
	userTimezone?: string
): Date | null {
	try {
		// Note: timezone is not in user_brief_preferences table, it's in users table
		// userTimezone should be passed in from the caller
		const timezone = userTimezone || 'UTC';
		const timeOfDay = preference.time_of_day || '09:00:00';
		const frequency = preference.frequency || 'daily';

		// Parse time of day
		const timeParts = timeOfDay.split(':');
		if (timeParts.length < 2) {
			console.error(`Invalid time format: ${timeOfDay}`);
			return null;
		}

		const hours = parseInt(timeParts[0], 10);
		const minutes = parseInt(timeParts[1], 10);
		const seconds = parseInt(timeParts[2] || '0', 10);

		// Validate time components
		if (
			isNaN(hours) ||
			isNaN(minutes) ||
			isNaN(seconds) ||
			hours < 0 ||
			hours > 23 ||
			minutes < 0 ||
			minutes > 59 ||
			seconds < 0 ||
			seconds > 59
		) {
			console.error(`Invalid time components: ${hours}:${minutes}:${seconds}`);
			return null;
		}

		let targetDate: Date;

		switch (frequency) {
			case 'daily':
				targetDate = calculateDailyRunTime(now, hours, minutes, seconds, timezone);
				break;

			case 'weekly': {
				const dayOfWeek = preference.day_of_week ?? 1; // Default to Monday
				targetDate = calculateWeeklyRunTime(
					now,
					dayOfWeek,
					hours,
					minutes,
					seconds,
					timezone
				);
				break;
			}

			case 'custom':
				// For custom frequency, treat as daily for now
				targetDate = calculateDailyRunTime(now, hours, minutes, seconds, timezone);
				break;

			default:
				console.warn(`Unknown frequency: ${frequency}`);
				return null;
		}

		return targetDate;
	} catch (error) {
		console.error('Error calculating next run time:', error);
		return null;
	}
}

/**
 * Calculate daily run time
 */
function calculateDailyRunTime(
	now: Date,
	hours: number,
	minutes: number,
	seconds: number,
	timezone: string
): Date {
	// Share the reviewed Cycle policy: advance spring gaps, select the first
	// fall occurrence, and compare instants so the repeated hour cannot run twice.
	return calculateNextCycleScheduleAt(
		{
			type: 'daily',
			timezone,
			time_of_day: [hours, minutes, seconds]
				.map((value) => String(value).padStart(2, '0'))
				.join(':')
		},
		now
	);
}

function calculateWeeklyRunTime(
	now: Date,
	dayOfWeek: number,
	hours: number,
	minutes: number,
	seconds: number,
	timezone: string
): Date {
	return calculateNextCycleScheduleAt(
		{
			type: 'weekly',
			timezone,
			days_of_week: [dayOfWeek as CycleWeekday],
			time_of_day: [hours, minutes, seconds]
				.map((value) => String(value).padStart(2, '0'))
				.join(':')
		},
		now
	);
}

/**
 * Validate user brief preference
 */
export function validateUserPreference(preference: Partial<UserBriefPreference>): string[] {
	const errors: string[] = [];

	// Validate frequency
	if (preference.frequency && !['daily', 'weekly', 'custom'].includes(preference.frequency)) {
		errors.push('Invalid frequency. Must be daily, weekly, or custom');
	}

	// Validate time_of_day
	if (preference.time_of_day) {
		const timeParts = preference.time_of_day.split(':');
		if (timeParts.length < 2) {
			errors.push('Invalid time_of_day format. Expected HH:MM:SS');
		} else {
			const hours = parseInt(timeParts[0], 10);
			const minutes = parseInt(timeParts[1], 10);
			const seconds = parseInt(timeParts[2] || '0', 10);

			if (isNaN(hours) || hours < 0 || hours > 23) {
				errors.push('Invalid hours in time_of_day');
			}
			if (isNaN(minutes) || minutes < 0 || minutes > 59) {
				errors.push('Invalid minutes in time_of_day');
			}
			if (isNaN(seconds) || seconds < 0 || seconds > 59) {
				errors.push('Invalid seconds in time_of_day');
			}
		}
	}

	// Validate day_of_week
	if (preference.day_of_week !== undefined && preference.day_of_week !== null) {
		if (preference.day_of_week < 0 || preference.day_of_week > 6) {
			errors.push('Invalid day_of_week. Must be between 0 (Sunday) and 6 (Saturday)');
		}
	}

	return errors;
}

/**
 * Check and schedule daily SMS event reminders
 * Runs at midnight (12:00 AM) to queue SMS scheduling jobs for users
 */
async function checkAndScheduleDailySMS() {
	if (!SMS_SENDING_ENABLED) {
		console.log(`⏭️ [SMS Scheduler] ${SMS_SENDING_DISABLED_REASON}`);
		return;
	}

	try {
		console.log('📱 [SMS Scheduler] Starting daily SMS check...');

		// Get all users with SMS event reminders enabled
		const { data: smsPreferences, error } = await supabase
			.from('user_sms_preferences')
			.select('user_id, event_reminders_enabled, event_reminder_lead_time_minutes')
			.eq('event_reminders_enabled', true)
			.eq('phone_verified', true)
			.eq('opted_out', false);

		if (error) {
			console.error('❌ [SMS Scheduler] Error fetching SMS preferences:', error);
			return;
		}

		if (!smsPreferences || smsPreferences.length === 0) {
			console.log('📝 [SMS Scheduler] No users with SMS event reminders enabled');
			return;
		}

		console.log(`📋 [SMS Scheduler] Found ${smsPreferences.length} user(s) with SMS enabled`);

		// Batch fetch user timezones (centralized source of truth)
		const smsUserIds = smsPreferences.map((p) => p.user_id).filter(Boolean);
		const smsUserProfiles = await loadSchedulingUserProfiles(smsUserIds);
		// Fail closed; the next scheduler tick retries.
		if (!smsUserProfiles) return;
		const { timezoneByUserId: smsUserTimezoneMap, deletionPendingUserIds } = smsUserProfiles;

		// Queue a job for each user to process their daily SMS
		let queuedCount = 0;
		let skippedCount = 0;

		for (const pref of smsPreferences) {
			if (deletionPendingUserIds.has(pref.user_id)) {
				skippedCount++;
				continue;
			}
			try {
				const userTimezone = smsUserTimezoneMap.get(pref.user_id) || 'UTC';
				const now = new Date();

				// Calculate today's date in user's timezone
				const userNow = toZonedTime(now, userTimezone);
				const todayDate = format(userNow, 'yyyy-MM-dd');

				// Queue job to process this user's daily SMS
				const jobData = {
					userId: pref.user_id,
					date: todayDate,
					timezone: userTimezone,
					leadTimeMinutes: pref.event_reminder_lead_time_minutes || 15
				};

				const dedupKey = `schedule-daily-sms-${pref.user_id}-${todayDate}`;

				await queue.add('schedule_daily_sms', pref.user_id, jobData, {
					priority: 5, // Medium priority
					scheduledFor: now, // Process immediately
					dedupKey
				});

				queuedCount++;
				console.log(
					`✅ [SMS Scheduler] Queued SMS job for user ${pref.user_id} (${todayDate})`
				);
			} catch (jobError) {
				console.error(
					`❌ [SMS Scheduler] Error queuing SMS job for user ${pref.user_id}:`,
					jobError
				);
				skippedCount++;
			}
		}

		console.log(`📊 [SMS Scheduler] Summary: ${queuedCount} queued, ${skippedCount} skipped`);
	} catch (error) {
		console.error('❌ [SMS Scheduler] Error in checkAndScheduleDailySMS:', error);
	}
}

/**
 * Check SMS alert thresholds and refresh metrics view
 * Runs hourly to monitor SMS system health and trigger alerts
 */
async function checkSMSAlerts() {
	try {
		console.log('🚨 [SMS Alerts] Starting hourly alert check...');

		// Step 1: Refresh materialized view to get latest metrics
		console.log('📊 [SMS Alerts] Refreshing metrics materialized view...');
		await smsMetricsService.refreshMaterializedView();
		console.log('✅ [SMS Alerts] Metrics view refreshed successfully');

		// Step 2: Check all alert thresholds
		console.log('🔍 [SMS Alerts] Checking alert thresholds...');
		const triggeredAlerts = await smsAlertsService.checkAlerts();

		if (triggeredAlerts.length === 0) {
			console.log('✅ [SMS Alerts] All metrics within acceptable thresholds');
		} else {
			console.log(`🚨 [SMS Alerts] ${triggeredAlerts.length} alert(s) triggered:`);
			triggeredAlerts.forEach((alert: Alert) => {
				console.log(`   - ${alert.severity.toUpperCase()}: ${alert.alert_type}`);
				console.log(`     Message: ${alert.message}`);
				console.log(`     Channels: ${alert.notification_channels.join(', ')}`);
			});
		}

		console.log('✅ [SMS Alerts] Alert check completed successfully');
	} catch (error) {
		console.error('❌ [SMS Alerts] Error in checkSMSAlerts:', error);
	}
}
