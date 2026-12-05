// apps/worker/src/workers/project-loop/projectLoopWorker.ts
//
// buildos_project_loop job processor. Runs a per-project reconciliation pass and
// writes reviewable suggestions to project_suggestions. It does NOT mutate the
// project — proposed changes are replayed by the web app on user approval.

import type {
	Database,
	Json,
	LoopOperation,
	ProjectAuditSuggestionRole,
	ProjectLoopBrief,
	ProjectLoopJobMetadata,
	ProjectLoopRun,
	ProjectSuggestionDecision,
	ProjectSuggestionDecisionChoice,
	ProjectSuggestionKind,
	ProposedSuggestion
} from '@buildos/shared-types';
import { JevClient, LLMUsageLogger } from '@buildos/smart-llm';
import type { ProcessingJob } from '../../lib/supabaseQueue';
import { supabase } from '../../lib/supabase';
import { projectLoopJobRefusal } from './jobIdentity';
import { SmartLLMService } from '../../lib/services/smart-llm-service';
import { PROJECT_LOOPS_ENABLED } from '../../config/projectLoops';
import { logWorkerError } from '../../lib/errorLogger';
import { PermanentQueueError, classifyQueueError } from '../../lib/queueErrors';
import { queueConfig, resolveWorkerTimeout } from '../../config/queueConfig';
import { captureWorkerEvent } from '../../lib/posthog';
import {
	type LoopContext,
	type RadarConcernSubject,
	type UsageEvent,
	generateDocOrganization,
	generateDrift,
	generateOutdatedDocs,
	generateProjectCleanupSynthesis,
	generateTaskConflicts,
	suggestionSuppressionKey,
	withoutRadarOwnedFindings
} from './generators';
import { rankTaskConflictPairs } from './taskPairs';
import {
	PROJECT_REVIEW_SIGNAL_QUEUE_MODE,
	PROJECT_REVIEW_SIGNAL_TRIGGER_REASON,
	type ProjectLoopScopedEntity,
	buildScopedSuggestionFingerprint,
	computeProjectSuggestionFreshnessFingerprint,
	extractProjectLoopSuggestionEntities,
	loadProjectLoopSuggestionEntityStates,
	projectReviewSignalDedupKey
} from '@buildos/shared-agent-ops';
import {
	applyProjectAttentionBudget,
	expireInboxItemsForProjectAuditChildSuggestions,
	syncInboxItemForProjectAudit,
	syncInboxItemForProjectCleanup
} from '@buildos/shared-agent-ops/inbox-index';
import { verifyProjectSuggestionIntegrity } from '@buildos/shared-agent-ops/proposal-context';
import {
	processProjectAuditTriggerEvaluationJob,
	queueProjectAuditFromWorker
} from './auditEnqueue';
import { auditEvidenceToSuggestionEvidence, compactAuditText } from './auditEvidence';
import { loadAuditMemory, loadAuditRecentActivity } from './auditMemory';
import { auditChangeKeys, buildAuditDecision, decisionOperations } from './auditChanges';
import { type AuditDecisionFacts, loadAuditDecisionFacts } from './auditDecisionContext';
import { MAX_AUDIT_DECISIONS } from './auditSynthesisResult';
import { type CompleteAuditPacket, buildCompleteAuditPacket } from './completeAuditPacket';
import {
	type AuditSynthesisResult,
	CompleteAuditSynthesisError,
	synthesizeCompleteAuditPacket
} from './completeAuditSynthesis';
import { enqueueProjectLoop } from './enqueue';
import {
	DetectorFinderUnavailableError,
	GENERATOR_LABEL_TO_KIND,
	GENERATOR_LABEL_TO_USER_FACING_LENS,
	type SkippedLens,
	buildSkippedLensSummary,
	classifyDetectorFailure,
	getErrorMessage,
	getProviderRequestId
} from './detectorFailure';
import { loadUnchangedLensInputs } from './lensInputs';
import type { FreshnessDb } from '../freshness-radar/dataPort';
import {
	type DriftEvidenceClient,
	type ProjectDriftEvidence,
	loadProjectDriftEvidence
} from './driftEvidence';
import { loadLoopContext } from './reviewContext';
import { loadDecidedSuggestionKeys, loadDeclinedChangeKeys } from './reviewDecisions';
import { asRecord, asString, nowIso } from './reviewValues';
import { randomUUID } from 'node:crypto';
import type { ProjectCleanupSynthesis } from '@buildos/shared-types';
import { type CleanupSynthesisResult, buildHeuristicCleanupSynthesis } from './cleanupSynthesis';
import {
	type CleanupAutoApplyWriters,
	cleanupAutoApplyProjectView,
	describeCleanupAutoApply,
	runCleanupAutoApply,
	selectCleanupAutoApplyCandidates
} from './cleanupAutoApply';
import {
	type RowVerification,
	ancestorsFrom,
	closedThisPass,
	subjectLookup,
	synthesisItems,
	trackedFindings
} from './cleanupPass';
import {
	type RollupCloseReason,
	applyRollupJudgment,
	applyRollupPass,
	closeRollupRows
} from './reviewRollup';
import {
	type OpenReviewRow,
	type RollupWriteResult,
	closeReasonForIntegrityCode,
	lineagesFromRows,
	loadOpenReviewRows,
	loadSubjectStates,
	writeLineageState,
	writeRollupEvents
} from './reviewRollupStore';

export { describeAuditEvidenceCatalog, withAuditRecommendationTargets } from './auditEvidence';
export { applyCompleteAuditSynthesis } from './auditSynthesisResult';
export {
	COMPLETE_AUDIT_SYNTHESIS_SYSTEM_PROMPT,
	CompleteAuditSynthesisError,
	describeAuditScaffold
} from './completeAuditSynthesis';

function isProjectAuditTriggerReason(
	value: ProjectLoopJobMetadata['triggerReason']
): value is Exclude<ProjectLoopJobMetadata['triggerReason'], 'end_of_day'> {
	return (
		value === 'scheduled' ||
		value === 'burst' ||
		value === 'critical_change' ||
		value === 'manual'
	);
}

// project_suggestions.lineage_id / rollup (tasker 112) are newer than the generated types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RollupColumnsDb = { from: (table: string) => any };

const MAX_SUGGESTIONS = 25;
const PROJECT_LOOP_COST_CAP_USD = 0.35;
const COMPLETE_AUDIT_SYNTHESIS_COST_CAP_USD = 0.35;

type ProjectSuggestionInsert = Database['public']['Tables']['project_suggestions']['Insert'];
type ProjectSuggestionRow = Database['public']['Tables']['project_suggestions']['Row'];
type DatabaseErrorLike = {
	code?: string | null;
	message: string;
};

const PROJECT_SUGGESTION_PARENT_FK_PATTERN = /project_suggestions_(?:run_id|project_id)_fkey/;

/**
 * A project-loop run is claimed before suggestion generation starts. If either
 * known parent FK is missing at insert time, the project/run was deleted while
 * the LLM work was in flight. That is cancellation, not a retryable failure.
 */
export function isProjectLoopCancellationInsertError(
	error: DatabaseErrorLike | null | undefined
): boolean {
	return error?.code === '23503' && PROJECT_SUGGESTION_PARENT_FK_PATTERN.test(error.message);
}

function createCodedDatabaseError(prefix: string, error: DatabaseErrorLike): Error {
	const wrapped = new Error(`${prefix}: ${error.message}`) as Error & { code?: string };
	if (error.code) wrapped.code = error.code;
	return wrapped;
}

export async function insertProjectLoopSuggestionRows(params: {
	rows: ProjectSuggestionInsert[];
	runId: string;
	projectId: string;
	log: (message: string) => Promise<void>;
}): Promise<{ cancelled: boolean; suggestions: ProjectSuggestionRow[] }> {
	const { data, error } = await supabase
		.from('project_suggestions')
		.insert(params.rows)
		.select('*');

	if (!error) {
		return { cancelled: false, suggestions: data ?? [] };
	}

	if (isProjectLoopCancellationInsertError(error)) {
		await params.log(
			`Project loop run ${params.runId} for project ${params.projectId} was deleted before suggestions were written; treating the work as cancelled.`
		);
		return { cancelled: true, suggestions: [] };
	}

	throw createCodedDatabaseError('Failed to insert suggestions', error);
}

async function supersedeOlderProjectManagerBriefs(params: {
	projectId: string;
	runId?: string;
}): Promise<number> {
	const now = nowIso();
	let query = supabase
		.from('project_loop_runs')
		.update({ status: 'completed', finished_at: now })
		.eq('project_id', params.projectId)
		.eq('status', 'waiting_review');
	if (params.runId) query = query.neq('id', params.runId);
	const { data, error } = await query.select('id');
	if (error) {
		console.warn(
			`[ProjectReviews] Failed to supersede older manager briefs for ${params.projectId}:`,
			error.message
		);
		return 0;
	}

	const olderRunIds = ((data ?? []) as Array<{ id?: unknown }>)
		.map((row) => asString(row.id))
		.filter((id): id is string => Boolean(id));
	if (olderRunIds.length > 0) {
		const { error: inboxError } = await supabase
			.from('inbox_items')
			.update({
				status: 'expired',
				source_status: 'superseded',
				decided_at: now,
				blocked_reason: 'Replaced by a newer project manager brief',
				snoozed_until: null
			})
			.eq('source_type', 'project_review')
			.in('source_ref_id', olderRunIds)
			.in('status', ['pending', 'deciding', 'snoozed', 'blocked', 'deferred']);
		if (inboxError) {
			console.warn(
				`[ProjectReviews] Failed to retire older manager brief inbox rows for ${params.projectId}:`,
				inboxError.message
			);
		}
	}
	return olderRunIds.length;
}

let projectLoopJev: JevClient | null | undefined;

/** Jev for the drift finder, built once; null without an OpenRouter key (drift falls back). */
function getProjectLoopJev(): JevClient | null {
	if (projectLoopJev !== undefined) return projectLoopJev;
	const apiKey = process.env.PRIVATE_OPENROUTER_API_KEY?.trim();
	projectLoopJev = apiKey
		? new JevClient({
				apiKey,
				timeoutMs: 6_000,
				maxRequestBytes: 96_000,
				retryOnce: false,
				// Jev latency is bimodal; one hedge rescues most slow calls (chat finder data).
				hedgeAfterMs: 1_500,
				title: 'BuildOS Project Loop (drift finder)',
				usage: new LLMUsageLogger({ supabase: supabase as never })
			})
		: null;
	return projectLoopJev;
}

/**
 * Auto-apply writes through the worker's reviewed write paths: the gateway (document moves,
 * task archives) and the worker archive seam (document archives). Loaded on first use.
 */
const loadGateway = () => import('@buildos/shared-agent-ops/gateway/op-execution-gateway');
const CLEANUP_AUTO_APPLY_WRITERS: CleanupAutoApplyWriters = {
	// BuildOS's own cleanup: say so on the change log instead of "an unnamed agent".
	runGatewayWriteOp: async (params) =>
		(await loadGateway()).runGatewayWriteOp({ ...params, changeChannel: 'buildos' } as never),
	previewGatewayDocumentArchive: async (params) =>
		(await loadGateway()).previewGatewayDocumentArchive(params as never),
	runReviewedDocumentArchive: async (params) =>
		(await loadGateway()).runReviewedDocumentArchive({
			...params,
			changeChannel: 'buildos'
		} as never)
};

async function failRun(
	runId: string,
	message: string,
	metrics?: { totalCost?: number }
): Promise<void> {
	const update: {
		status: 'failed';
		error_message: string;
		finished_at: string;
		cost_usd?: number;
	} = { status: 'failed', error_message: message, finished_at: nowIso() };
	if (metrics?.totalCost && metrics.totalCost > 0) {
		update.cost_usd = metrics.totalCost;
	}
	const { error } = await supabase.from('project_loop_runs').update(update).eq('id', runId);
	if (error) {
		console.error(
			`[ProjectLoops] Failed to persist failed status for run ${runId}: ${error.message}`
		);
	}
}

async function failCompleteAuditState({
	runId,
	auditId,
	message,
	runStatuses,
	auditStatuses
}: {
	runId: string;
	auditId: string;
	message: string;
	runStatuses?: string[];
	auditStatuses?: string[];
}): Promise<void> {
	const now = nowIso();
	const runUpdate = {
		status: 'failed' as const,
		error_message: message,
		finished_at: now
	};
	const auditUpdate = {
		status: 'failed' as const,
		error_message: message,
		finished_at: now
	};

	const runQuery = supabase.from('project_loop_runs').update(runUpdate).eq('id', runId);
	const auditQuery = supabase.from('project_audits').update(auditUpdate).eq('id', auditId);

	const [runResult, auditResult] = await Promise.all([
		runStatuses?.length ? runQuery.in('status', runStatuses) : runQuery,
		auditStatuses?.length ? auditQuery.in('status', auditStatuses) : auditQuery
	]);

	if (runResult.error) {
		console.error(
			`[ProjectAudits] Failed to persist failed status for run ${runId}: ${runResult.error.message}`
		);
	}
	if (auditResult.error) {
		console.error(
			`[ProjectAudits] Failed to persist failed status for audit ${auditId}: ${auditResult.error.message}`
		);
	}
}

async function supersedePendingSuggestionsForFailedRun(params: {
	runId: string;
	message: string;
}): Promise<number> {
	const result = {
		ok: false,
		applied_operations: 0,
		errors: [
			{
				tool: 'project_loop_run',
				error: params.message
			}
		]
	};
	const { data: updatedSuggestions, error } = await supabase
		.from('project_suggestions')
		.update({
			status: 'superseded',
			decided_at: nowIso(),
			result: result as unknown as Json
		})
		.eq('run_id', params.runId)
		.eq('status', 'pending')
		.select('*');

	if (error) {
		console.error(
			`[ProjectLoops] Failed to supersede pending suggestions for failed run ${params.runId}: ${error.message}`
		);
		return 0;
	}

	// Every row is a cleanup item now: one card sync per project covers them all.
	const projectIds = new Set(
		(updatedSuggestions ?? [])
			.map((suggestion) => asString(suggestion.project_id))
			.filter((id): id is string => Boolean(id))
	);
	for (const projectId of projectIds) {
		try {
			await syncInboxItemForProjectCleanup({ supabase, projectId });
		} catch (syncError) {
			console.warn(
				`⚠️ Failed to sync the cleanup card after failed run ${params.runId}:`,
				syncError instanceof Error ? syncError.message : syncError
			);
		}
	}

	return (updatedSuggestions ?? []).length;
}

async function scheduleDebouncedProjectReviewSignalWakeup(params: {
	projectId: string;
	userId: string;
	signalId: string;
	dueAt: string;
}): Promise<void> {
	const { error } = await supabase.rpc('add_queue_job', {
		p_user_id: params.userId,
		p_job_type: 'buildos_project_loop',
		p_metadata: {
			mode: PROJECT_REVIEW_SIGNAL_QUEUE_MODE,
			signalId: params.signalId,
			projectId: params.projectId,
			userId: params.userId,
			triggerReason: PROJECT_REVIEW_SIGNAL_TRIGGER_REASON
		} as unknown as Json,
		p_priority: 8,
		p_scheduled_for: params.dueAt,
		p_dedup_key: `${projectReviewSignalDedupKey(params.projectId)}:retry:${params.dueAt.slice(0, 16)}`
	});

	if (error) {
		console.warn(
			`[ProjectLoops] Failed to reschedule debounced review signal ${params.signalId}: ${error.message}`
		);
	}
}

async function processDebouncedProjectReviewSignalJob(
	job: ProcessingJob<ProjectLoopJobMetadata>
): Promise<{ success: boolean; runId?: string; auditId?: string; skipped?: boolean }> {
	const { projectId, userId, signalId } = job.data;
	if (!projectId || !userId) {
		throw new Error('projectId and userId are required for debounced review signal jobs');
	}

	// A queue retry of the job that already claimed a signal (a crash or a thrown
	// error mid-processing) resumes that signal; a pending-only lookup would find
	// nothing and silently drop the burst. Both downstream enqueues dedup.
	let resumeQuery = supabase
		.from('project_review_signals')
		.select('*')
		.eq('project_id', projectId)
		.eq('status', 'processing')
		.eq('queue_job_id', job.id);
	if (signalId) resumeQuery = resumeQuery.eq('id', signalId);
	const { data: resumable, error: resumeError } = await resumeQuery.limit(1).maybeSingle();
	if (resumeError) {
		throw new Error(`Failed to load claimed project review signal: ${resumeError.message}`);
	}
	if (resumable?.id) {
		await job.log(`Resuming debounced project review signal ${resumable.id} after a retry.`);
		return runClaimedProjectReviewSignal(job, {
			projectId,
			userId,
			signalId: (resumable as ProjectReviewSignalRow).id
		});
	}

	let query = supabase
		.from('project_review_signals')
		.select('*')
		.eq('project_id', projectId)
		.eq('status', 'pending');
	if (signalId) query = query.eq('id', signalId);
	const { data: signal, error: signalError } = await query
		.order('due_at', { ascending: true })
		.limit(1)
		.maybeSingle();

	if (signalError) {
		throw new Error(`Failed to load debounced project review signal: ${signalError.message}`);
	}
	if (!signal?.id) {
		await job.log('No pending debounced project review signal found; skipping.');
		return { success: true, skipped: true };
	}

	const pendingSignal = signal as ProjectReviewSignalRow;
	const dueMs = Date.parse(pendingSignal.due_at);
	const now = new Date();
	if (Number.isFinite(dueMs) && dueMs > now.getTime() + 1000) {
		await scheduleDebouncedProjectReviewSignalWakeup({
			projectId,
			userId,
			signalId: pendingSignal.id,
			dueAt: pendingSignal.due_at
		});
		await job.log(
			`Debounced project review signal ${pendingSignal.id} is not due until ${pendingSignal.due_at}; rescheduled.`
		);
		return { success: true, skipped: true };
	}

	const nowIso = now.toISOString();
	const { data: claimed, error: claimError } = await supabase
		.from('project_review_signals')
		.update({ status: 'processing', started_at: nowIso, queue_job_id: job.id })
		.eq('id', pendingSignal.id)
		.eq('status', 'pending')
		.lte('due_at', nowIso)
		.select('*')
		.maybeSingle();

	if (claimError) {
		throw new Error(`Failed to claim debounced project review signal: ${claimError.message}`);
	}
	if (!claimed?.id) {
		await job.log(
			`Debounced project review signal ${pendingSignal.id} was already claimed or deferred; skipping.`
		);
		return { success: true, skipped: true };
	}

	return runClaimedProjectReviewSignal(job, { projectId, userId, signalId: pendingSignal.id });
}

async function runClaimedProjectReviewSignal(
	job: ProcessingJob<ProjectLoopJobMetadata>,
	claimedSignal: { projectId: string; userId: string; signalId: string }
): Promise<{ success: boolean; runId?: string; auditId?: string; skipped?: boolean }> {
	const { projectId, userId } = claimedSignal;
	try {
		// Light pass first, then the audit: queued together, the audit's active-run
		// check raced the light pass's run insert and both could review the same
		// changes (the double review tasker 111 fixed for the cron path).
		const loopResult = await enqueueProjectLoop({
			projectId,
			userId,
			triggerReason: PROJECT_REVIEW_SIGNAL_TRIGGER_REASON
		});
		const auditResult = await queueProjectAuditFromWorker({
			projectId,
			userId,
			triggerReason: PROJECT_REVIEW_SIGNAL_TRIGGER_REASON
		});

		await supabase
			.from('project_review_signals')
			.update({
				status: 'completed',
				finished_at: new Date().toISOString(),
				processed_loop_run_id: loopResult.runId ?? null,
				processed_audit_id: auditResult.auditId ?? null,
				error_message: loopResult.reason ?? auditResult.reason ?? null
			})
			.eq('id', claimedSignal.signalId)
			.eq('status', 'processing');

		await job.log(
			`Debounced project review signal ${claimedSignal.signalId} processed: loop=${loopResult.reason ?? loopResult.runId ?? 'queued'}, audit=${auditResult.reason ?? auditResult.auditId ?? 'queued'}.`
		);
		return {
			success: true,
			runId: loopResult.runId,
			auditId: auditResult.auditId,
			skipped: !loopResult.queued && !auditResult.queued
		};
	} catch (error) {
		// While the queue will retry, leave the signal claimed so the retry resumes
		// it; only the final attempt records the failure.
		const maxAttempts = job.maxAttempts ?? queueConfig.maxRetries;
		const willRetry =
			classifyQueueError(error).kind !== 'permanent' && job.attempts + 1 < maxAttempts;
		if (!willRetry) {
			const message =
				error instanceof Error ? error.message : 'Debounced project review signal failed';
			await supabase
				.from('project_review_signals')
				.update({
					status: 'failed',
					error_message: message,
					finished_at: new Date().toISOString()
				})
				.eq('id', claimedSignal.signalId)
				.eq('status', 'processing');
		}
		throw error;
	}
}

export type AuditChildSuggestionDraft = {
	role: ProjectAuditSuggestionRole;
	/** Dimension + target record: what the recommendation is, whatever its wording. */
	key: string;
	/** `tool>record` for every change any answer makes. */
	changeKeys: string[];
	/** `type:id` of the record the question is about. */
	subjectKey: string;
	row: {
		run_id: string;
		project_id: string;
		kind: 'audit_recommendation';
		risk_tier: 1 | 2;
		title: string;
		rationale: string | null;
		why_now: string | null;
		confidence: number;
		evidence_refs: Json[];
		preview: Json;
		operations: LoopOperation[];
		freshness_state: 'fresh';
		reversible: true;
		undo_operations: LoopOperation[];
		/** Stamped when the row is saved, from the live state of the records it changes. */
		source_fingerprint: string | null;
		status: 'pending';
		sort_order: number;
	};
};

/** Why audit changes were not saved, by a fixed reason word, for the run's log line. */
type AuditChangeDrops = Record<string, number>;

export type AuditChildSuggestionPlan = {
	drafts: AuditChildSuggestionDraft[];
	/** Recommendations: report text that never becomes an Inbox item. */
	adviceOnlyCount: number;
	dropped: AuditChangeDrops;
};

type AuditChildSuggestionResult = {
	generatedCount: number;
	unresolvedCount: number;
	adviceOnlyCount?: number;
	dropped?: AuditChangeDrops;
	warning?: string;
};

/** "Audit decisions: 2 saved, 3 recommendations left in the report, dropped 1 unknown_task". */
export function describeAuditChildSuggestions(result: AuditChildSuggestionResult): string {
	const dropped = Object.entries(result.dropped ?? {})
		.filter(([, count]) => count > 0)
		.map(([reason, count]) => `${count} ${reason}`);
	return [
		`Audit decisions: ${result.generatedCount} saved`,
		`${result.adviceOnlyCount ?? 0} recommendations left in the report`,
		dropped.length ? `dropped ${dropped.join(', ')}` : 'none dropped'
	].join(', ');
}

type ProjectReviewSignalRow = Pick<
	Database['public']['Tables']['project_review_signals']['Row'],
	'id' | 'project_id' | 'user_id' | 'status' | 'due_at'
>;

/**
 * Turn the audit's decisions into Inbox cards (2026-12-03). Code builds every answer's
 * operations (auditChanges.ts). The row carries no operations of its own, so no batch
 * approval or automatic pass can apply it: the owner picks an answer, and only that answer's
 * operations are verified and replayed. Recommendations stay report text. A decision that
 * cannot be built is dropped and counted.
 */
export function buildAuditChildSuggestionDrafts(params: {
	auditId: string;
	runId: string;
	projectId: string;
	packet: CompleteAuditPacket;
	ctx: LoopContext;
	facts: AuditDecisionFacts;
}): AuditChildSuggestionPlan {
	const fallbackEvidence = params.packet.evidenceRefs
		.slice(0, 4)
		.map(auditEvidenceToSuggestionEvidence);
	const seenSubjects = new Set<string>();
	const seenChanges = new Set<string>();
	const drafts: AuditChildSuggestionDraft[] = [];
	const dropped: AuditChangeDrops = {};
	const drop = (reason: string) => {
		dropped[reason] = (dropped[reason] ?? 0) + 1;
	};

	for (const decision of params.packet.decisions ?? []) {
		const result = buildAuditDecision(decision, params.ctx, params.facts);
		if (result.kind === 'rejected') {
			drop(result.reason);
			continue;
		}
		const { built } = result;
		built.droppedChoices.forEach((reason) => drop(`choice_${reason}`));
		if (
			seenSubjects.has(built.subjectKey) ||
			built.changeKeys.some((changeKey) => seenChanges.has(changeKey))
		) {
			drop('duplicate');
			continue;
		}
		if (drafts.length >= MAX_AUDIT_DECISIONS) {
			drop('over_limit');
			continue;
		}
		seenSubjects.add(built.subjectKey);
		built.changeKeys.forEach((changeKey) => seenChanges.add(changeKey));

		const title = compactAuditText(decision.question, 200) ?? 'The audit has a question';
		const context = compactAuditText(decision.context, 600);
		const evidenceRefs = decision.evidence_refs?.length
			? decision.evidence_refs.map(auditEvidenceToSuggestionEvidence)
			: fallbackEvidence;
		drafts.push({
			role: 'decision_point',
			key: built.subjectKey,
			changeKeys: built.changeKeys,
			subjectKey: built.subjectKey,
			row: {
				run_id: params.runId,
				project_id: params.projectId,
				kind: 'audit_recommendation',
				risk_tier: built.riskTier,
				title,
				rationale: context,
				why_now: context,
				confidence: 0.7,
				evidence_refs: evidenceRefs,
				preview: {
					kind: 'generic',
					summary: title,
					// Decisions are always the owner's call.
					owner_must_decide: true,
					decision: built.decision,
					// What the card is about; later audits match on this, not the wording.
					audit_recommendation: {
						dimension: decision.dimension ?? null,
						target_entity_type: decision.subject_type,
						target_entity_id: decision.subject_id
					}
				} as unknown as Json,
				operations: [],
				freshness_state: 'fresh',
				reversible: true,
				undo_operations: [],
				source_fingerprint: null,
				status: 'pending',
				sort_order: drafts.length
			}
		});
	}
	return { drafts, adviceOnlyCount: params.packet.recommendations.length, dropped };
}

/** The decision stored on a row, when it is a decision card. */
function rowDecision(preview: unknown): ProjectSuggestionDecision | null {
	const decision = asRecord(asRecord(preview)?.decision);
	return decision && Array.isArray(decision.choices)
		? (decision as unknown as ProjectSuggestionDecision)
		: null;
}

/** `type:id` of the record an audit row is about. */
function rowSubjectKey(preview: unknown): string | null {
	const about = asRecord(asRecord(preview)?.audit_recommendation);
	const type = asString(about?.target_entity_type);
	const id = asString(about?.target_entity_id);
	return type && id ? `${type}:${id}` : null;
}

/**
 * Decide what happens to each decision card against what is already open or was turned down:
 * - the owner declined one of its changes lately: dropped;
 * - a review item of another kind already proposes a change to one of its records: dropped,
 *   so the audit and the nightly review do not both ask;
 * - an open audit decision about the same record is carried forward with the new wording;
 * - anything else is new. An older audit row about the same record that is not a decision
 *   (rows from before 2026-12-03) is replaced when the older audit is superseded.
 */
export function settleAuditChangeDrafts(params: {
	drafts: AuditChildSuggestionDraft[];
	openRows: readonly OpenReviewRow[];
	declinedChangeKeys: ReadonlySet<string>;
}): {
	carry: Array<{ draft: AuditChildSuggestionDraft; existing: OpenReviewRow }>;
	fresh: AuditChildSuggestionDraft[];
	dropped: AuditChangeDrops;
} {
	const openDecisionRows: OpenReviewRow[] = [];
	const otherOpenChanges = new Set<string>();
	for (const row of params.openRows) {
		if (row.kind === 'audit_recommendation') {
			if (rowDecision(row.preview)) openDecisionRows.push(row);
		} else auditChangeKeys(row.operations).forEach((key) => otherOpenChanges.add(key));
	}
	const carry: Array<{ draft: AuditChildSuggestionDraft; existing: OpenReviewRow }> = [];
	const fresh: AuditChildSuggestionDraft[] = [];
	const dropped: AuditChangeDrops = {};
	const drop = (reason: string) => {
		dropped[reason] = (dropped[reason] ?? 0) + 1;
	};
	const carriedIds = new Set<string>();
	for (const draft of params.drafts) {
		if (
			params.declinedChangeKeys.has(`subject:${draft.subjectKey}`) ||
			draft.changeKeys.some((key) => params.declinedChangeKeys.has(key))
		) {
			drop('declined_before');
			continue;
		}
		if (draft.changeKeys.some((key) => otherOpenChanges.has(key))) {
			drop('already_proposed');
			continue;
		}
		const existing = openDecisionRows.find(
			(row) => !carriedIds.has(row.id) && rowSubjectKey(row.preview) === draft.subjectKey
		);
		if (!existing) {
			fresh.push(draft);
			continue;
		}
		carriedIds.add(existing.id);
		carry.push({ draft, existing });
	}
	return { carry, fresh, dropped };
}

/**
 * Every answer is checked against the project as it is now, with the same check Approve runs
 * again when the owner picks it. An answer that does not verify is dropped; a card left with no
 * answer that changes something is dropped. The card is stamped with the state of every record
 * its answers touch.
 */
export async function verifyAuditDecisionDraft(
	draft: AuditChildSuggestionDraft,
	projectId: string,
	drop: (reason: string) => void
): Promise<boolean> {
	const preview = asRecord(draft.row.preview) ?? {};
	const decision = rowDecision(preview);
	if (!decision) return false;
	const choices: ProjectSuggestionDecisionChoice[] = [];
	for (const choice of decision.choices) {
		if (choice.keep) {
			choices.push(choice);
			continue;
		}
		const integrity = await verifyProjectSuggestionIntegrity(supabase, {
			projectId,
			operations: choice.operations,
			title: draft.row.title,
			preview: { summary: choice.does }
		});
		if (integrity.ok) choices.push(choice);
		else drop(`choice_unverified_${integrity.diagnostic.code.toLowerCase()}`);
	}
	if (!choices.some((choice) => !choice.keep)) {
		drop('unverified_no_choice_left');
		return false;
	}
	const next: ProjectSuggestionDecision = {
		...decision,
		choices,
		recommended_choice_id: choices.some((c) => c.id === decision.recommended_choice_id)
			? decision.recommended_choice_id
			: null
	};
	draft.row.preview = { ...preview, decision: next } as unknown as Json;
	draft.row.source_fingerprint = await computeProjectSuggestionFreshnessFingerprint(
		supabase,
		projectId,
		decisionOperations(next)
	);
	if (draft.row.source_fingerprint) return true;
	drop('unverified_no_fingerprint');
	return false;
}

async function createAuditChildSuggestions(params: {
	auditId: string;
	runId: string;
	projectId: string;
	packet: CompleteAuditPacket;
	ctx: LoopContext;
	facts: AuditDecisionFacts;
}): Promise<AuditChildSuggestionResult> {
	const plan = buildAuditChildSuggestionDrafts(params);
	const dropped: AuditChangeDrops = { ...plan.dropped };
	const drop = (reason: string, count = 1) => {
		dropped[reason] = (dropped[reason] ?? 0) + count;
	};
	const outcome = (generatedCount: number, unresolvedCount: number) => ({
		generatedCount,
		unresolvedCount,
		adviceOnlyCount: plan.adviceOnlyCount,
		dropped
	});
	if (!plan.drafts.length) return outcome(0, 0);

	const [openRows, declinedChangeKeys] = await Promise.all([
		loadOpenReviewRows(supabase, params.projectId),
		loadDeclinedChangeKeys(params.projectId)
	]);
	const settled = settleAuditChangeDrafts({
		drafts: plan.drafts,
		openRows,
		declinedChangeKeys
	});
	for (const [reason, count] of Object.entries(settled.dropped)) drop(reason, count);

	const verified = (draft: AuditChildSuggestionDraft) =>
		verifyAuditDecisionDraft(draft, params.projectId, drop);

	const now = nowIso();
	const carried: Array<{ suggestion: Record<string, unknown>; role: string }> = [];
	const fresh: AuditChildSuggestionDraft[] = [];
	for (const draft of settled.fresh) {
		if (await verified(draft)) fresh.push(draft);
	}
	for (const { draft, existing } of settled.carry) {
		if (!(await verified(draft))) continue;
		const { data: refreshed, error: refreshError } = await supabase
			.from('project_suggestions')
			.update({
				title: draft.row.title,
				rationale: draft.row.rationale,
				why_now: draft.row.why_now,
				confidence: draft.row.confidence,
				evidence_refs: draft.row.evidence_refs,
				preview: draft.row.preview,
				risk_tier: draft.row.risk_tier,
				source_fingerprint: draft.row.source_fingerprint,
				updated_at: now
			})
			.eq('id', existing.id)
			.eq('status', 'pending')
			.select('*')
			.maybeSingle();
		if (refreshError) {
			throw new Error(
				`Failed to carry an audit recommendation forward: ${refreshError.message}`
			);
		}
		// Decided between the load and the refresh: raise it as new instead.
		if (!refreshed) fresh.push(draft);
		else carried.push({ suggestion: refreshed as Record<string, unknown>, role: draft.role });
	}

	let insertedSuggestions: Array<Record<string, unknown>> = [];
	if (fresh.length) {
		const rows = fresh.map((draft) => {
			const id = randomUUID();
			return { ...draft.row, id, lineage_id: id };
		});
		const { data, error: insertError } = await (supabase as unknown as RollupColumnsDb)
			.from('project_suggestions')
			.insert(rows)
			.select('*');
		if (insertError) {
			throw new Error(`Failed to insert audit child suggestions: ${insertError.message}`);
		}
		insertedSuggestions = (data ?? []) as Array<Record<string, unknown>>;
	}

	const suggestions = [...carried.map((entry) => entry.suggestion), ...insertedSuggestions];
	if (!suggestions.length) return outcome(0, 0);

	const linkRows = [
		...carried.map((entry) => ({
			audit_id: params.auditId,
			suggestion_id: String(entry.suggestion.id),
			role: entry.role
		})),
		...insertedSuggestions.map((suggestion, index) => ({
			audit_id: params.auditId,
			suggestion_id: String(suggestion.id),
			role: fresh[index]?.role ?? 'recommended_action'
		}))
	];
	const { error: linkError } = await supabase.from('project_audit_suggestions').insert(linkRows);
	if (linkError) {
		const failedResult = {
			ok: false,
			applied_operations: 0,
			errors: [{ tool: 'project_audit_suggestions', error: linkError.message }]
		};
		// Only rows this audit created fail; carried-forward rows keep their earlier links.
		if (insertedSuggestions.length) {
			await supabase
				.from('project_suggestions')
				.update({
					status: 'failed',
					result: failedResult as unknown as Json
				})
				.in(
					'id',
					insertedSuggestions.map((suggestion) => String(suggestion.id))
				);
		}
		throw new Error(`Failed to link audit child suggestions: ${linkError.message}`);
	}

	return outcome(
		suggestions.length,
		suggestions.filter((suggestion) =>
			['pending', 'delegated', 'failed'].includes(String(suggestion.status ?? 'pending'))
		).length
	);
}

async function supersedeOlderReadyAudits(params: {
	projectId: string;
	auditId: string;
	now: string;
}): Promise<{ supersededAuditCount: number; supersededSuggestionCount: number }> {
	const { data: oldAudits, error: oldAuditsError } = await supabase
		.from('project_audits')
		.select('id')
		.eq('project_id', params.projectId)
		.neq('id', params.auditId)
		.eq('status', 'ready');
	if (oldAuditsError) {
		console.warn(
			`[ProjectAudits] Failed to load older ready audits for ${params.projectId}:`,
			oldAuditsError.message
		);
		return { supersededAuditCount: 0, supersededSuggestionCount: 0 };
	}

	const oldAuditIds = ((oldAudits ?? []) as Record<string, unknown>[])
		.map((audit) => asString(audit.id))
		.filter((id): id is string => Boolean(id));
	if (!oldAuditIds.length) return { supersededAuditCount: 0, supersededSuggestionCount: 0 };

	const { error: auditUpdateError } = await supabase
		.from('project_audits')
		.update({
			status: 'superseded',
			superseded_by: params.auditId,
			unresolved_suggestion_count: 0
		})
		.in('id', oldAuditIds);
	if (auditUpdateError) {
		console.warn(
			`[ProjectAudits] Failed to supersede older audits for ${params.projectId}:`,
			auditUpdateError.message
		);
		return { supersededAuditCount: 0, supersededSuggestionCount: 0 };
	}

	for (const oldAuditId of oldAuditIds) {
		try {
			await syncInboxItemForProjectAudit({
				supabase,
				auditId: oldAuditId
			});
			await expireInboxItemsForProjectAuditChildSuggestions({
				supabase,
				auditId: oldAuditId,
				reason: 'Grouped into a superseded complete project audit packet'
			});
		} catch (syncError) {
			console.warn(
				`⚠️ Failed to sync AI Inbox item for superseded audit ${oldAuditId}:`,
				syncError instanceof Error ? syncError.message : syncError
			);
		}
	}

	const { data: links, error: linksError } = await supabase
		.from('project_audit_suggestions')
		.select('suggestion_id')
		.in('audit_id', oldAuditIds);
	if (linksError) {
		console.warn(
			`[ProjectAudits] Failed to load child suggestions for superseded audits:`,
			linksError.message
		);
		return { supersededAuditCount: oldAuditIds.length, supersededSuggestionCount: 0 };
	}

	// Recommendations the new audit carried forward stay open (tasker 112).
	const { data: carriedLinks } = await supabase
		.from('project_audit_suggestions')
		.select('suggestion_id')
		.eq('audit_id', params.auditId);
	const carriedIds = new Set(
		((carriedLinks ?? []) as Record<string, unknown>[])
			.map((link) => asString(link.suggestion_id))
			.filter((id): id is string => Boolean(id))
	);
	const suggestionIds = Array.from(
		new Set(
			((links ?? []) as Record<string, unknown>[])
				.map((link) => asString(link.suggestion_id))
				.filter((id): id is string => Boolean(id) && !carriedIds.has(id as string))
		)
	);
	if (!suggestionIds.length) {
		return { supersededAuditCount: oldAuditIds.length, supersededSuggestionCount: 0 };
	}

	const closeDetail = 'The latest project audit no longer raises it.';
	const result = {
		ok: false,
		applied_operations: 0,
		errors: [
			{
				tool: 'project_audit_supersede',
				error: 'Superseded by a newer complete project audit.'
			}
		]
	};
	const db = supabase as unknown as RollupColumnsDb;
	const { data: closing, error: closingError } = await db
		.from('project_suggestions')
		.select('id, rollup')
		.in('id', suggestionIds)
		.eq('status', 'pending');
	if (closingError) {
		console.warn(
			`[ProjectAudits] Failed to load child suggestions to supersede:`,
			closingError.message
		);
		return { supersededAuditCount: oldAuditIds.length, supersededSuggestionCount: 0 };
	}
	let supersededSuggestionCount = 0;
	for (const row of (closing ?? []) as Array<{ id: string; rollup: unknown }>) {
		// The close is recorded on the lineage, so the card can say why it left.
		const { data: updated, error: suggestionUpdateError } = await db
			.from('project_suggestions')
			.update({
				status: 'superseded',
				decided_at: params.now,
				result: result as unknown as Json,
				rollup: {
					...(asRecord(row.rollup) ?? {}),
					close: {
						reason: 'no_longer_applies',
						detail: closeDetail,
						run_id: null,
						at: params.now
					}
				}
			})
			.eq('id', row.id)
			.eq('status', 'pending')
			.select('id')
			.maybeSingle();
		if (suggestionUpdateError) {
			console.warn(
				`[ProjectAudits] Failed to supersede audit follow-up ${row.id}:`,
				suggestionUpdateError.message
			);
			continue;
		}
		if (updated) supersededSuggestionCount += 1;
	}

	return { supersededAuditCount: oldAuditIds.length, supersededSuggestionCount };
}

// A retry may inherit a running row after SIGKILL or a failed abort cleanup.
// Never take a live claim or a run assigned to a different queue job.
async function claimLoopRun(runId: string, queueJobId: string, startedAt: string) {
	const payload = { status: 'running' as const, started_at: startedAt, queue_job_id: queueJobId };
	const queued = await supabase
		.from('project_loop_runs')
		.update(payload)
		.eq('id', runId)
		.eq('status', 'queued')
		.select('*')
		.maybeSingle();
	if (queued.error || queued.data) return queued;
	return supabase
		.from('project_loop_runs')
		.update(payload)
		.eq('id', runId)
		.eq('status', 'running')
		.eq('queue_job_id', queueJobId)
		.lt(
			'started_at',
			new Date(Date.now() - resolveWorkerTimeout('buildos_project_loop')).toISOString()
		)
		.select('*')
		.maybeSingle();
}

async function requeueInterruptedLoopRun(runId: string, queueJobId: string, startedAt: string) {
	const { error } = await supabase
		.from('project_loop_runs')
		.update({ status: 'queued', started_at: null, finished_at: null })
		.eq('id', runId)
		.eq('status', 'running')
		.eq('queue_job_id', queueJobId)
		.eq('started_at', startedAt);
	if (error) throw new Error(`Failed to requeue interrupted loop run: ${error.message}`);
}

async function requeueInterruptedAudit(auditId: string, runId: string, startedAt: string) {
	const { error } = await supabase
		.from('project_audits')
		.update({ status: 'queued', started_at: null, finished_at: null })
		.eq('id', auditId)
		.eq('loop_run_id', runId)
		.eq('status', 'running')
		.eq('started_at', startedAt);
	if (error) throw new Error(`Failed to requeue interrupted audit: ${error.message}`);
}

async function processCompleteProjectAuditJob(
	job: ProcessingJob<ProjectLoopJobMetadata>
): Promise<{ success: boolean; runId?: string; auditId?: string; skipped?: boolean }> {
	const { runId, projectId, auditId, triggerReason } = job.data;
	if (!runId || !projectId || !auditId) {
		throw new Error('runId, projectId, and auditId are required for complete audit jobs');
	}

	await job.log(`Complete project audit started for project ${projectId} (audit ${auditId})`);

	const claimStartedAt = nowIso();
	let ownsAudit = false;
	let ownsRun = false;
	let completingReadyAudit = false;
	try {
		job.signal.throwIfAborted();
		let { data: claimedAudit, error: claimAuditError } = await supabase
			.from('project_audits')
			.update({ status: 'running', started_at: claimStartedAt })
			.eq('id', auditId)
			.eq('loop_run_id', runId)
			.eq('status', 'queued')
			.select('id')
			.maybeSingle();
		if (!claimAuditError && !claimedAudit) {
			// Audits link to the queue through their run; no audit schema change is needed.
			const { data: pairedRun, error: pairedError } = await supabase
				.from('project_loop_runs')
				.select('id, status, started_at')
				.eq('id', runId)
				.eq('queue_job_id', job.id)
				.in('status', ['queued', 'running'])
				.maybeSingle();
			if (pairedError)
				throw new Error(`Failed to load audit retry owner: ${pairedError.message}`);
			if (pairedRun) {
				const { data: readyAudit, error: readyError } = await supabase
					.from('project_audits')
					.select('summary, generated_suggestion_count, cost_usd, finished_at')
					.eq('id', auditId)
					.eq('loop_run_id', runId)
					.eq('status', 'ready')
					.maybeSingle();
				if (readyError)
					throw new Error(`Failed to load persisted audit: ${readyError.message}`);
				if (readyAudit) {
					completingReadyAudit = true;
					// The packet survived, but shutdown may have interrupted the paired run update.
					job.signal.throwIfAborted();
					const { error: finishError } = await supabase
						.from('project_loop_runs')
						.update({
							status: 'completed',
							summary: readyAudit.summary,
							suggestion_count: readyAudit.generated_suggestion_count,
							cost_usd: readyAudit.cost_usd,
							finished_at: readyAudit.finished_at ?? nowIso()
						})
						.eq('id', runId)
						.eq('queue_job_id', job.id)
						.in('status', ['queued', 'running']);
					if (finishError)
						throw new Error(
							`Failed to complete persisted audit run: ${finishError.message}`
						);
					try {
						await syncInboxItemForProjectAudit({ supabase, auditId });
					} catch (syncError) {
						console.warn(
							`[ProjectAudits] Failed to sync recovered audit ${auditId}:`,
							syncError
						);
					}
					return { success: true, runId, auditId };
				}
				const retryBefore = Date.now() - resolveWorkerTimeout('buildos_project_loop');
				if (
					pairedRun.status === 'running' &&
					!(pairedRun.started_at && Date.parse(pairedRun.started_at) < retryBefore)
				) {
					return { success: true, runId, auditId, skipped: true };
				}
				const retry = await supabase
					.from('project_audits')
					.update({ status: 'running', started_at: claimStartedAt })
					.eq('id', auditId)
					.eq('loop_run_id', runId)
					.eq('status', 'running')
					.lt(
						'started_at',
						new Date(
							Date.now() - resolveWorkerTimeout('buildos_project_loop')
						).toISOString()
					)
					.select('id')
					.maybeSingle();
				claimedAudit = retry.data;
				claimAuditError = retry.error;
			}
		}

		if (claimAuditError) {
			throw new Error(`Failed to claim project audit: ${claimAuditError.message}`);
		}
		if (!claimedAudit) {
			const message = `Project audit ${auditId} was not queued for run ${runId}; skipping duplicate execution.`;
			await job.log(message);
			return { success: true, runId, auditId, skipped: true };
		}

		ownsAudit = true;
		job.signal.throwIfAborted();
		const { data: claimedRun, error: claimRunError } = await claimLoopRun(
			runId,
			job.id,
			claimStartedAt
		);

		if (claimRunError) {
			throw new Error(`Failed to claim audit loop run: ${claimRunError.message}`);
		}
		if (!claimedRun) {
			const message = `Project audit ${auditId} was claimed but loop run ${runId} was not queued; failing inconsistent audit/run state.`;
			await job.log(message);
			await failCompleteAuditState({
				runId,
				auditId,
				message,
				runStatuses: ['queued', 'running'],
				auditStatuses: ['running']
			});
			return { success: true, runId, auditId, skipped: true };
		}
		ownsRun = true;
		job.signal.throwIfAborted();
		const auditRun = claimedRun as Record<string, unknown>;
		const auditUserId = asString(auditRun.user_id) ?? asString(job.data.userId);
		const auditChatSessionId = asString(auditRun.chat_session_id);

		await job.updateProgress({ current: 1, total: 6, message: 'Loading audit context' });
		const ctx = await loadLoopContext(projectId);
		job.signal.throwIfAborted();
		if (!ctx) {
			const message = 'Project inactive or archived; complete audit skipped.';
			const now = nowIso();
			await Promise.all([
				supabase
					.from('project_audits')
					.update({ status: 'failed', error_message: message, finished_at: now })
					.eq('id', auditId),
				supabase
					.from('project_loop_runs')
					.update({ status: 'failed', error_message: message, finished_at: now })
					.eq('id', runId)
			]);
			return { success: true, runId, auditId, skipped: true };
		}
		await job.updateProgress({ current: 2, total: 6, message: 'Computing audit metrics' });
		const [recentActivity, auditMemory] = await Promise.all([
			loadAuditRecentActivity(supabase, projectId),
			loadAuditMemory(supabase, projectId)
		]);

		job.signal.throwIfAborted();
		await job.updateProgress({ current: 3, total: 6, message: 'Building audit packet' });
		const deterministicPacket = buildCompleteAuditPacket({
			ctx,
			recentActivity,
			triggerReason,
			auditMemory
		});
		// The scaffold is input for the synthesis, never an audit on its own: with no user to
		// run the synthesis for, or a synthesis that fails, the audit fails and nothing is
		// published.
		if (!auditUserId) {
			throw new PermanentQueueError(
				'project_audit_missing_user',
				'Complete audit synthesis skipped: missing audit user id.'
			);
		}
		await job.updateProgress({ current: 4, total: 6, message: 'Synthesizing audit' });
		job.signal.throwIfAborted();
		const llm = new SmartLLMService({
			supabase,
			appName: 'BuildOS Complete Project Audit Worker'
		});
		const decisionFacts = await loadAuditDecisionFacts({ ctx, userId: auditUserId });
		job.signal.throwIfAborted();
		const synthesisResult: AuditSynthesisResult = await synthesizeCompleteAuditPacket({
			llm,
			ctx,
			facts: decisionFacts,
			recentActivity,
			packet: deterministicPacket,
			userId: auditUserId,
			chatSessionId: auditChatSessionId,
			runId,
			auditId,
			signal: job.signal,
			onUsage: () => Promise.resolve()
		});
		if (synthesisResult.costUsd > COMPLETE_AUDIT_SYNTHESIS_COST_CAP_USD) {
			await job.log(
				`Complete audit synthesis cost $${synthesisResult.costUsd.toFixed(4)} exceeded the soft cap $${COMPLETE_AUDIT_SYNTHESIS_COST_CAP_USD.toFixed(2)}.`
			);
		}
		job.signal.throwIfAborted();
		const packet = synthesisResult.packet;

		await job.updateProgress({ current: 5, total: 6, message: 'Saving audit changes' });
		let childSuggestions: AuditChildSuggestionResult = {
			generatedCount: 0,
			unresolvedCount: 0
		};
		try {
			job.signal.throwIfAborted();
			childSuggestions = await createAuditChildSuggestions({
				auditId,
				runId,
				projectId,
				packet,
				ctx,
				facts: decisionFacts
			});
		} catch (error) {
			const warning =
				error instanceof Error
					? error.message
					: 'Failed to create audit follow-up suggestions';
			childSuggestions = { generatedCount: 0, unresolvedCount: 0, warning };
			await job.log(`Complete audit follow-up creation failed: ${warning}`);
			console.warn(
				`[ProjectAudits] Complete audit ${auditId} follow-up creation failed:`,
				warning
			);
		}
		if (!childSuggestions.warning) {
			await job.log(describeAuditChildSuggestions(childSuggestions));
		}

		await job.updateProgress({ current: 6, total: 6, message: 'Persisting audit packet' });
		job.signal.throwIfAborted();
		const now = nowIso();
		const changeSummary = {
			...packet.changeSummary,
			// What became of the decisions: saved as Inbox cards, or dropped and why.
			audit_changes: {
				saved: childSuggestions.generatedCount,
				recommendations_in_report: childSuggestions.adviceOnlyCount ?? 0,
				dropped: childSuggestions.dropped ?? {}
			},
			...(childSuggestions.warning
				? { child_suggestion_warning: childSuggestions.warning }
				: {})
		};
		const { error: auditUpdateError } = await supabase
			.from('project_audits')
			.update({
				status: 'ready',
				delivery_confidence: packet.deliveryConfidence,
				project_thesis: packet.projectThesis,
				summary: packet.summary,
				top_findings: packet.topFindings,
				top_actions: packet.topActions,
				change_summary: changeSummary,
				dimensions: packet.dimensions,
				risks: packet.risks,
				open_questions: packet.openQuestions,
				evidence_refs: packet.evidenceRefs,
				recommendations: packet.recommendations,
				generated_suggestion_count: childSuggestions.generatedCount,
				unresolved_suggestion_count: childSuggestions.unresolvedCount,
				model_used: synthesisResult.modelUsed,
				cost_usd: synthesisResult.costUsd || 0,
				finished_at: now
			})
			.eq('id', auditId);
		if (auditUpdateError) {
			throw new Error(`Failed to persist project audit: ${auditUpdateError.message}`);
		}

		job.signal.throwIfAborted();
		try {
			// A complete audit is the project's primary manager packet. Retire any
			// unresolved light-review brief before admitting the audit so the user
			// never sees competing asks from two project managers.
			await supersedeOlderProjectManagerBriefs({ projectId });
			await syncInboxItemForProjectAudit({
				supabase,
				auditId
			});
			await expireInboxItemsForProjectAuditChildSuggestions({
				supabase,
				auditId,
				reason: 'Grouped into the complete project audit manager brief'
			});
		} catch (syncError) {
			console.warn(
				`⚠️ Failed to sync AI Inbox item for project audit ${auditId}:`,
				syncError instanceof Error ? syncError.message : syncError
			);
		}

		const superseded = await supersedeOlderReadyAudits({
			projectId,
			auditId,
			now
		});
		if (superseded.supersededAuditCount > 0) {
			await job.log(
				`Superseded ${superseded.supersededAuditCount} older ready audit${superseded.supersededAuditCount === 1 ? '' : 's'} and ${superseded.supersededSuggestionCount} pending follow-up${superseded.supersededSuggestionCount === 1 ? '' : 's'}.`
			);
		}
		try {
			// The audit's follow-ups are items in the project's cleanup card (tasker 112).
			await syncInboxItemForProjectCleanup({ supabase, projectId });
		} catch (syncError) {
			console.warn(
				`⚠️ Failed to sync the cleanup card after audit ${auditId}:`,
				syncError instanceof Error ? syncError.message : syncError
			);
		}

		try {
			const budget = await applyProjectAttentionBudget({
				supabase,
				projectId
			});
			if (budget.deferredIds.length || budget.promotedIds.length) {
				await job.log(
					`Attention budget: ${budget.deferredIds.length} deferred, ${budget.promotedIds.length} promoted.`
				);
			}
		} catch (budgetError) {
			console.warn(
				`[ProjectAudits] Failed to apply attention budget for project ${projectId}:`,
				budgetError instanceof Error ? budgetError.message : budgetError
			);
		}

		job.signal.throwIfAborted();
		const { error: runUpdateError } = await supabase
			.from('project_loop_runs')
			.update({
				status: 'completed',
				summary: packet.summary,
				suggestion_count: childSuggestions.generatedCount,
				cost_usd: synthesisResult.costUsd || 0,
				finished_at: now
			})
			.eq('id', runId);
		if (runUpdateError) {
			throw new Error(`Failed to complete audit loop run: ${runUpdateError.message}`);
		}

		if (auditUserId) {
			const changeSummaryRecord = changeSummary as Record<string, unknown>;
			captureWorkerEvent(auditUserId, 'project_audit_ready', {
				project_id: projectId,
				audit_id: auditId,
				run_id: runId,
				trigger_reason: triggerReason,
				audit_depth: job.data.auditDepth ?? 'standard',
				delivery_confidence: packet.deliveryConfidence,
				generated_suggestion_count: childSuggestions.generatedCount,
				unresolved_suggestion_count: childSuggestions.unresolvedCount,
				suppressed_recommendation_count:
					typeof changeSummaryRecord.suppressed_recommendation_count === 'number'
						? changeSummaryRecord.suppressed_recommendation_count
						: 0,
				superseded_audit_count: superseded.supersededAuditCount,
				superseded_suggestion_count: superseded.supersededSuggestionCount,
				model_used: synthesisResult.modelUsed,
				cost_usd: synthesisResult.costUsd
			});
		}

		await job.log(`Complete project audit ${auditId} is ready.`);
		return { success: true, runId, auditId };
	} catch (error) {
		if (job.signal.aborted) {
			// Fence cleanup by this invocation's start time, never another retry's claim.
			// Reset the audit first: if that fails, leave the paired run recoverable together.
			if (ownsAudit) await requeueInterruptedAudit(auditId, runId, claimStartedAt);
			if (ownsRun) await requeueInterruptedLoopRun(runId, job.id, claimStartedAt);
			throw error;
		}
		// A stored ready packet must survive transient failures finishing its paired run.
		if (completingReadyAudit) throw error;
		// A failed synthesis publishes nothing. While the queue will retry, hand the audit and
		// its run back as queued, the way an interrupted run is: a retry skips an audit already
		// marked failed, so failing it here would make the retry a no-op. The last attempt
		// takes the failure path below.
		if (error instanceof CompleteAuditSynthesisError && ownsAudit && ownsRun) {
			const maxAttempts = job.maxAttempts ?? queueConfig.maxRetries;
			if (job.attempts + 1 < maxAttempts) {
				await requeueInterruptedAudit(auditId, runId, claimStartedAt);
				await requeueInterruptedLoopRun(runId, job.id, claimStartedAt);
				await job.log(`${error.message} Nothing was published; queued for retry.`);
				throw error;
			}
		}
		const message = error instanceof Error ? error.message : 'Complete project audit failed';
		await failCompleteAuditState({ runId, auditId, message });
		await supersedePendingSuggestionsForFailedRun({ runId, message });
		throw error;
	}
}

/**
 * Records with an open freshness-radar concern for this user (tasker 106). Fail-open: without
 * the list the loop may repeat a radar item, which is noise, not harm.
 */
const RADAR_CONCERN_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
async function loadOpenRadarConcerns(
	projectId: string,
	userId: string
): Promise<RadarConcernSubject[]> {
	try {
		// freshness_concerns is newer than the generated database types.
		const { data, error } = await (supabase as unknown as FreshnessDb)
			.from('freshness_concerns')
			.select('subject_kind, subject_id, subject_title')
			.eq('project_id', projectId)
			.eq('user_id', userId)
			.eq('status', 'open')
			// The out-of-date check that used to expire these after 14 days is switched
			// off, so an old item would hide its record from Project Review forever.
			.gte('last_evidence_at', new Date(Date.now() - RADAR_CONCERN_MAX_AGE_MS).toISOString())
			.limit(200);
		if (error || !Array.isArray(data)) return [];
		return (data as Array<Record<string, unknown>>)
			.filter((row) => typeof row.subject_id === 'string')
			.map((row) => ({
				kind: String(row.subject_kind ?? 'record'),
				id: String(row.subject_id),
				title: String(row.subject_title ?? 'Untitled')
			}));
	} catch {
		return [];
	}
}

/** Drift evidence for one run (driftEvidence.ts); null on any failure, never throws. */
async function loadDriftEvidenceForRun(params: {
	projectId: string;
	userId: string;
	signal: AbortSignal;
	log: (message: string) => Promise<void>;
}): Promise<ProjectDriftEvidence | null> {
	const evidence = await loadProjectDriftEvidence({
		client: supabase as unknown as DriftEvidenceClient,
		projectId: params.projectId,
		decider: getProjectLoopJev(),
		signal: params.signal,
		usage: { userId: params.userId }
	});
	await params.log(
		evidence
			? `Drift evidence: ${evidence.changes.length} recent change${evidence.changes.length === 1 ? '' : 's'}, ${evidence.related.length} related record${evidence.related.length === 1 ? '' : 's'} (${evidence.source}${evidence.fallbackReason ? `: ${evidence.fallbackReason}` : ''}${evidence.ranker ? `, Jev ${evidence.ranker.durationMs} ms` : ''}).`
			: 'Drift evidence unavailable; drift reads the document list only.'
	);
	return evidence;
}

export async function processProjectLoopJob(job: ProcessingJob<ProjectLoopJobMetadata>): Promise<{
	success: boolean;
	runId?: string;
	auditId?: string;
	suggestionCount?: number;
	skipped?: boolean;
}> {
	const { runId, projectId } = job.data;

	if (!PROJECT_LOOPS_ENABLED) {
		await job.log('Project loops disabled (ENABLE_PROJECT_LOOPS); skipping.');
		if (runId) await failRun(runId, 'feature_disabled');
		return { success: true, skipped: true };
	}

	// Act only for the queue row owner, on a project and run that owner holds.
	// A refused job touches nothing: the named run may belong to someone else.
	const refusal = await projectLoopJobRefusal(supabase, job);
	if (refusal) {
		await job.log(`Project loop job skipped: ${refusal}`);
		return { success: true, skipped: true };
	}

	if (job.data.mode === 'complete_audit_trigger_evaluation') {
		const { userId, triggerReason, auditDepth } = job.data;
		if (!projectId || !userId || !triggerReason) {
			throw new Error(
				'projectId, userId, and triggerReason are required for audit trigger jobs'
			);
		}
		if (!isProjectAuditTriggerReason(triggerReason)) {
			throw new Error(`Unsupported complete audit trigger reason: ${triggerReason}`);
		}
		const result = await processProjectAuditTriggerEvaluationJob({
			projectId,
			userId,
			triggerReason,
			auditDepth
		});
		await job.log(
			result.queued
				? `Complete audit queued after delayed ${triggerReason} trigger evaluation.`
				: `Complete audit trigger evaluation finished without queueing: ${result.reason ?? result.decision ?? 'no reason'}`
		);
		return {
			success: true,
			runId: result.runId,
			auditId: result.auditId,
			skipped: !result.queued
		};
	}

	if (job.data.mode === PROJECT_REVIEW_SIGNAL_QUEUE_MODE) {
		return processDebouncedProjectReviewSignalJob(job);
	}

	if (!runId || !projectId) {
		throw new Error('runId and projectId are required');
	}

	if (job.data.mode === 'complete_audit') {
		return processCompleteProjectAuditJob(job);
	}

	await job.log(`Project loop started for project ${projectId} (run ${runId})`);

	const claimStartedAt = nowIso();
	const { data: claimedRun, error: claimError } = await claimLoopRun(
		runId,
		job.id,
		claimStartedAt
	);

	if (claimError) throw new Error(`Failed to claim loop run: ${claimError.message}`);
	if (!claimedRun) {
		await job.log(
			`Project loop run ${runId} not claimed (already running/terminal); skipping to avoid duplicate execution.`
		);
		return { success: true, runId, skipped: true };
	}
	const run = claimedRun as ProjectLoopRun;
	if (run.project_id !== projectId) {
		const message = `Project loop queue metadata mismatch: run ${runId} belongs to project ${run.project_id}, not ${projectId}`;
		await failRun(runId, message);
		throw new PermanentQueueError('project_loop_metadata_mismatch', message);
	}

	// Heartbeat touches queue_jobs.updated_at so the 5-min stall sweeper never
	// sees this job as idle across the ~5 sequential LLM calls below. updateProgress
	// swallows its own failures, but guard defensively so a heartbeat never crashes
	// the loop.
	let heartbeatStep = 0;
	const HEARTBEAT_TOTAL = 8;
	const heartbeat = async (message: string): Promise<void> => {
		heartbeatStep += 1;
		try {
			await job.updateProgress({
				current: Math.min(heartbeatStep, HEARTBEAT_TOTAL),
				total: HEARTBEAT_TOTAL,
				message
			});
		} catch (progressError) {
			console.warn(
				`[ProjectLoops] Heartbeat failed for run ${runId}:`,
				progressError instanceof Error ? progressError.message : progressError
			);
		}
	};
	const throwIfOwnershipLost = (): void => {
		if (!job.signal.aborted) return;
		const reason = job.signal.reason;
		if (reason instanceof Error) throw reason;
		throw new Error(
			typeof reason === 'string' && reason.trim() ? reason : 'Project loop caller cancelled'
		);
	};

	await heartbeat('Loading project context');

	// Usage arrives as calls settle. Cancel peers (and provider retries) immediately;
	// bounded output tokens also limit the work already in flight before usage arrives.
	const budgetController = new AbortController();
	const generationSignal = AbortSignal.any([job.signal, budgetController.signal]);
	let totalCost = 0;
	let totalPromptTokens = 0;
	let totalCompletionTokens = 0;
	let totalTokens = 0;
	let lastUsage: UsageEvent | null = null;
	let rollupPersisted = false;
	const onUsage = (event: UsageEvent): Promise<void> => {
		totalCost += event.totalCost ?? 0;
		if (totalCost >= PROJECT_LOOP_COST_CAP_USD && !budgetController.signal.aborted) {
			budgetController.abort(new Error('Project loop cost cap reached'));
		}
		totalPromptTokens += event.promptTokens ?? 0;
		totalCompletionTokens += event.completionTokens ?? 0;
		totalTokens += event.totalTokens ?? 0;
		lastUsage = event;
		return Promise.resolve();
	};

	try {
		const ctx = await loadLoopContext(projectId);
		throwIfOwnershipLost();
		if (!ctx) {
			await job.log('Project inactive/archived; nothing to reconcile.');
			const { error: inactiveError } = await supabase
				.from('project_loop_runs')
				.update({
					status: 'completed',
					summary: 'Project inactive or archived; no suggestions.',
					suggestion_count: 0,
					finished_at: nowIso()
				})
				.eq('id', runId);
			if (inactiveError) {
				console.error(
					`[ProjectLoops] Failed to persist completed status for inactive run ${runId}: ${inactiveError.message}`
				);
				throw new Error(
					`Failed to persist completed status for run ${runId}: ${inactiveError.message}`
				);
			}
			return { success: true, runId, suggestionCount: 0 };
		}

		const llm = new SmartLLMService({
			supabase,
			appName: 'BuildOS Project Loop Worker'
		});
		// Freshness fingerprints are now scoped per suggestion (see the stamp block
		// below), so the whole-project fingerprint is no longer used on this path.
		const skippedLenses: SkippedLens[] = [];
		const runGenerator = async (
			label: string,
			generator: () => Promise<ProposedSuggestion[]>
		): Promise<ProposedSuggestion[]> => {
			throwIfOwnershipLost();
			const kind = GENERATOR_LABEL_TO_KIND[label] ?? null;
			if (totalCost >= PROJECT_LOOP_COST_CAP_USD) {
				skippedLenses.push({ label, kind, reason: 'cost_cap' });
				await job.log(
					`Skipping ${label}; project loop cost cap reached ($${totalCost.toFixed(4)})`
				);
				throwIfOwnershipLost();
				return [];
			}
			// Heartbeat before each LLM generator so the stall sweeper never
			// reclaims this job mid-run.
			await heartbeat(`Generating ${label}`);
			throwIfOwnershipLost();
			try {
				generationSignal.throwIfAborted();
				const suggestions = await generator();
				throwIfOwnershipLost();
				generationSignal.throwIfAborted();
				return suggestions;
			} catch (error) {
				// Once queue ownership is lost, no subsequent detector or durable write
				// is safe, even when the abort reason happens to contain "timeout".
				if (job.signal.aborted) throw error;
				const reason = budgetController.signal.aborted
					? 'cost_cap'
					: classifyDetectorFailure(error);
				if (!reason) throw error;

				const detail = getErrorMessage(error);
				skippedLenses.push({
					label,
					kind,
					reason,
					detail,
					providerRequestId: getProviderRequestId(error)
				});
				await job.log(`Skipping ${label}: ${reason} (${detail})`);
				return [];
			}
		};

		// One owner per stale record: what the freshness radar already tracks, the loop leaves.
		// A lens whose inputs did not change since the last review adds nothing new
		// (tasker 108); it is logged, not reported as a skipped or degraded lens.
		const [radarConcerns, unchangedInputs] = await Promise.all([
			loadOpenRadarConcerns(projectId, run.user_id),
			loadUnchangedLensInputs({
				projectId,
				runId,
				triggerReason: run.trigger_reason
			})
		]);
		throwIfOwnershipLost();
		// The open cleanup list, so the checks spend their output on new findings (tasker 112).
		const openRowsAtStart = await loadOpenReviewRows(supabase, projectId);
		ctx.tracked = trackedFindings(
			lineagesFromRows(openRowsAtStart),
			subjectLookup(ctx, new Map())
		);
		throwIfOwnershipLost();
		const skipUnchangedLens = async (label: string): Promise<ProposedSuggestion[]> => {
			await job.log(`Skipping ${label}: its inputs are unchanged since the last review`);
			return [];
		};

		// Scheduled light reviews leave drift for user-started reviews. This is policy,
		// not detector failure: preserve existing drift lineages without degrading the run.
		const skipDrift = run.trigger_reason === 'scheduled' || run.trigger_reason === 'end_of_day';
		if (skipDrift)
			await job.log('Skipping drift on a scheduled light review; available on manual runs.');
		// Independent detectors still run concurrently.
		const [docOrg, outdated, drift, taskConflicts] = await Promise.all([
			unchangedInputs.documents
				? skipUnchangedLens('doc organization')
				: runGenerator('doc organization', () =>
						generateDocOrganization({
							llm,
							ctx,
							userId: run.user_id,
							chatSessionId: run.chat_session_id ?? undefined,
							runId,
							signal: generationSignal,
							onUsage
						})
					),
			runGenerator('outdated docs', () =>
				generateOutdatedDocs({
					llm,
					ctx,
					userId: run.user_id,
					chatSessionId: run.chat_session_id ?? undefined,
					runId,
					signal: generationSignal,
					onUsage
				})
			),
			skipDrift
				? Promise.resolve([])
				: runGenerator('drift', async () => {
						const evidence = await loadDriftEvidenceForRun({
							projectId,
							userId: run.user_id,
							signal: generationSignal,
							log: (message) => job.log(message)
						});
						generationSignal.throwIfAborted();
						return generateDrift({
							llm,
							ctx,
							userId: run.user_id,
							chatSessionId: run.chat_session_id ?? undefined,
							runId,
							evidence,
							radarConcerns,
							signal: generationSignal,
							onUsage
						});
					}),
			runGenerator('task conflicts', async () => {
				if (ctx.tasks.length < 2) return [];
				if (unchangedInputs.tasks) return skipUnchangedLens('task conflicts');
				const candidatePairs = await rankTaskConflictPairs({
					decider: getProjectLoopJev(),
					project: { name: ctx.projectName, description: ctx.projectDescription },
					tasks: ctx.tasks,
					signal: generationSignal,
					usage: { userId: run.user_id, projectId }
				});
				generationSignal.throwIfAborted();
				if (!candidatePairs) throw new DetectorFinderUnavailableError('task conflicts');
				return generateTaskConflicts({
					llm,
					ctx,
					userId: run.user_id,
					chatSessionId: run.chat_session_id ?? undefined,
					runId,
					candidatePairs,
					signal: generationSignal,
					onUsage
				});
			})
		]);

		// Deterministic pre-insert suppression: drop proposals the user already decided or
		// handed to chat, keyed on the entities they touch (not their regenerated titles), and
		// duplicates within this pass. Open findings are not suppressed: the roll-up below
		// confirms them in place (tasker 112).
		const radarFiltered = withoutRadarOwnedFindings(
			[...outdated, ...taskConflicts, ...docOrg, ...drift],
			radarConcerns
		);
		if (radarFiltered.dropped) {
			await job.log(
				`Left ${radarFiltered.dropped} finding${radarFiltered.dropped === 1 ? '' : 's'} to the freshness radar, which already tracks ${radarFiltered.dropped === 1 ? 'that record' : 'those records'}.`
			);
		}
		const generated: ProposedSuggestion[] = radarFiltered.kept;
		throwIfOwnershipLost();
		const decidedKeys = await loadDecidedSuggestionKeys(projectId);
		throwIfOwnershipLost();
		const seenThisRunKeys = new Set<string>();
		let suppressedCount = 0;
		let repeatedAfterDismissalCount = 0;
		// A change an open audit item already proposes is left to that item: the audit and this
		// review never both ask, and a change the audit marked as the owner's call cannot come
		// back here without that mark.
		const openAuditChanges = new Set(
			openRowsAtStart
				.filter((row) => row.kind === 'audit_recommendation')
				.flatMap((row) => auditChangeKeys(row.operations))
		);
		let leftToAuditCount = 0;
		const proposed: ProposedSuggestion[] = [];
		for (const suggestion of generated) {
			if (proposed.length >= MAX_SUGGESTIONS) break;
			if (
				auditChangeKeys(suggestion.operations).some((changeKey) =>
					openAuditChanges.has(changeKey)
				)
			) {
				leftToAuditCount += 1;
				continue;
			}
			const key = suggestionSuppressionKey(suggestion);
			if (key && (decidedKeys.all.has(key) || seenThisRunKeys.has(key))) {
				suppressedCount += 1;
				// The model re-proposed something the user already dismissed — the
				// signal that prompt-only suppression is unreliable (audit Tier 1 #6).
				if (decidedKeys.rejected.has(key)) repeatedAfterDismissalCount += 1;
				continue;
			}
			if (key) seenThisRunKeys.add(key);
			proposed.push(suggestion);
		}
		if (leftToAuditCount) {
			await job.log(
				`Left ${leftToAuditCount} change${leftToAuditCount === 1 ? '' : 's'} to the project audit, which already proposes ${leftToAuditCount === 1 ? 'it' : 'them'}.`
			);
		}
		if (suppressedCount) {
			await job.log(
				`Suppressed ${suppressedCount} suggestion${
					suppressedCount === 1 ? '' : 's'
				} the user already decided or that repeated within this pass${
					repeatedAfterDismissalCount
						? ` (${repeatedAfterDismissalCount} previously dismissed)`
						: ''
				}.`
			);
		}

		// Kinds this pass did not check: their open findings get no evidence either way, so
		// nothing here confirms them, and one that goes a month without a check ages out
		// (they used to be passed on as confirmed, which kept them open forever). Audit
		// recommendations belong to the audit, which confirms the ones it raises again.
		const skippedKinds = new Set<string>(
			skippedLenses.map((lens) => lens.kind).filter((kind): kind is string => Boolean(kind))
		);
		for (const [label, kind] of Object.entries(GENERATOR_LABEL_TO_KIND)) {
			if (
				(label === 'doc organization' && unchangedInputs.documents) ||
				(label === 'task conflicts' && unchangedInputs.tasks)
			)
				skippedKinds.add(kind);
		}
		skippedKinds.add('audit_recommendation');
		if (skipDrift) skippedKinds.add('drift');
		const uncheckedLenses = skippedLenses
			.filter((lens) => Boolean(lens.kind))
			.map((lens) => GENERATOR_LABEL_TO_USER_FACING_LENS[lens.label] ?? lens.label);
		if (skipDrift) uncheckedLenses.push('drift');

		// ── Roll-up (tasker 112): carry every open finding forward as a lineage. ──
		await heartbeat('Carrying forward open findings');
		throwIfOwnershipLost();
		const rollupAt = nowIso();
		const candidateIds = proposed.map(() => randomUUID());
		const openRows = await loadOpenReviewRows(supabase, projectId);
		const previousItems = lineagesFromRows(openRows);
		const subjectStates = await loadSubjectStates(
			supabase,
			projectId,
			new Set(previousItems.flatMap((item) => item.subjects))
		);
		throwIfOwnershipLost();
		const deterministic = applyRollupPass(
			previousItems,
			{
				runId,
				at: rollupAt,
				candidates: proposed.map((suggestion, index) => ({
					suggestionId: candidateIds[index],
					runId,
					kind: suggestion.kind,
					title: suggestion.title,
					operations: suggestion.operations,
					evidenceRefs: suggestion.evidence_refs ?? []
				})),
				subjectState: (key) => subjectStates.get(key),
				ancestorsOf: ancestorsFrom(ctx)
			},
			{ judgment: false }
		);

		// Stamp each new or re-confirmed row with a freshness fingerprint scoped to just the
		// entities its operations mutate (Tier 1 #4). Findings that mutate nothing concrete
		// get a null fingerprint and therefore no freshness guard. The web approval check
		// recomputes this the same way, so the two are directly comparable.
		const allTaskIds = new Set<string>();
		const allDocIds = new Set<string>();
		for (const s of proposed) {
			const refs = extractProjectLoopSuggestionEntities(s.operations);
			refs.taskIds.forEach((id) => allTaskIds.add(id));
			refs.docIds.forEach((id) => allDocIds.add(id));
		}
		const scopedStates = proposed.length
			? await loadProjectLoopSuggestionEntityStates(supabase, projectId, {
					taskIds: [...allTaskIds],
					docIds: [...allDocIds]
				})
			: [];
		throwIfOwnershipLost();
		const scopedStateByKey = new Map<string, ProjectLoopScopedEntity>(
			scopedStates.map((e) => [`${e.kind}:${e.id}`, e])
		);
		const scopedFingerprintFor = (s: ProposedSuggestion): string | null => {
			const refs = extractProjectLoopSuggestionEntities(s.operations);
			const entities: ProjectLoopScopedEntity[] = [];
			for (const id of refs.taskIds) {
				const entity = scopedStateByKey.get(`task:${id}`);
				if (entity) entities.push(entity);
			}
			for (const id of refs.docIds) {
				const entity = scopedStateByKey.get(`document:${id}`);
				if (entity) entities.push(entity);
			}
			return buildScopedSuggestionFingerprint(entities);
		};
		const insertRows = new Map<string, Record<string, unknown>>();
		const refreshFields = new Map<string, Record<string, unknown>>();
		proposed.forEach((s, index) => {
			const fingerprint = scopedFingerprintFor(s);
			insertRows.set(candidateIds[index], {
				run_id: runId,
				project_id: projectId,
				kind: s.kind,
				risk_tier: s.risk_tier,
				title: s.title,
				rationale: s.rationale ?? null,
				why_now: s.why_now ?? null,
				confidence: s.confidence ?? null,
				evidence_refs: (s.evidence_refs ?? []) as unknown as Json,
				preview: (s.preview ?? null) as unknown as Json | null,
				operations: s.operations as unknown as Json,
				freshness_state: s.freshness_state ?? 'fresh',
				reversible: s.reversible ?? null,
				undo_operations: (s.undo_operations ?? null) as unknown as Json | null,
				source_fingerprint: fingerprint,
				status: 'pending' as const,
				sort_order: s.sort_order ?? index
			});
			// Same change, fresh words: the stored operations stay; what describes them and
			// the state they were checked against are refreshed.
			refreshFields.set(candidateIds[index], {
				title: s.title,
				rationale: s.rationale ?? null,
				why_now: s.why_now ?? null,
				confidence: s.confidence ?? null,
				evidence_refs: (s.evidence_refs ?? []) as unknown as Json,
				preview: (s.preview ?? null) as unknown as Json | null,
				source_fingerprint: fingerprint,
				updated_at: rollupAt
			});
		});
		const writeCtx = {
			db: supabase,
			projectId,
			runId,
			at: rollupAt,
			insertRows,
			refreshFields,
			log: (message: string) => job.log(message)
		};
		await heartbeat('Writing the cleanup list');
		throwIfOwnershipLost();
		let deterministicWrite: RollupWriteResult;
		try {
			deterministicWrite = await writeRollupEvents(writeCtx, deterministic.events);
		} catch (writeError) {
			if (
				isProjectLoopCancellationInsertError(
					writeError as { code?: string; message: string }
				)
			) {
				await job.log(
					`Project loop run ${runId} for project ${projectId} was deleted before suggestions were written; treating the work as cancelled.`
				);
				return { success: true, runId, skipped: true };
			}
			throw writeError;
		}
		// From here the lineage rows are the project's cleanup list; a later failure in this
		// run must not supersede them.
		rollupPersisted = true;
		throwIfOwnershipLost();

		// Verify every live change against the project as it is now. A change that no longer
		// resolves leaves the list with its reason; a transient failure only keeps it off
		// "Ready to apply".
		const liveRows = await loadOpenReviewRows(supabase, projectId);
		const rowsById = new Map(liveRows.map((row) => [row.id, row]));
		const verification = new Map<string, RowVerification>();
		const integrityCloses = new Map<string, { reason: RollupCloseReason; detail: string }>();
		for (const item of deterministic.items) {
			if (item.status !== 'open') continue;
			for (const rowRef of item.rows) {
				const row = rowsById.get(rowRef.suggestionId);
				if (!row?.operations.length) continue;
				throwIfOwnershipLost();
				const result = await verifyProjectSuggestionIntegrity(supabase, {
					projectId,
					operations: row.operations,
					title: row.title,
					preview: row.preview
				});
				if (result.ok) {
					verification.set(row.id, {
						headline: result.summary.headline,
						cautions: result.summary.cautions ?? [],
						verified: true
					});
				} else if (result.diagnostic.code === 'RESOLUTION_FAILED') {
					verification.set(row.id, { headline: null, cautions: [], verified: false });
				} else {
					integrityCloses.set(row.id, {
						reason: closeReasonForIntegrityCode(result.diagnostic.code),
						detail: result.diagnostic.message
					});
				}
			}
		}
		const afterIntegrity = closeRollupRows(
			deterministic.items,
			{ runId, at: rollupAt },
			integrityCloses
		);
		await writeRollupEvents(writeCtx, afterIntegrity.events);
		throwIfOwnershipLost();

		// The roll-up call: one judgment over the whole list.
		await heartbeat('Reviewing the cleanup list');
		throwIfOwnershipLost();
		const lookup = subjectLookup(ctx, subjectStates);
		const openedThisPass = new Set(
			deterministic.events
				.filter((event) => event.type === 'opened')
				.map((event) => event.lineageId)
		);
		const items = synthesisItems({
			items: afterIntegrity.items,
			rowsById,
			verification,
			openedThisPass,
			lookup
		});
		const titleByLineage = new Map(
			[...previousItems, ...afterIntegrity.items].map((item) => [item.lineageId, item.title])
		);
		const codeCloses = closedThisPass(
			[...deterministic.events, ...afterIntegrity.events],
			(id) => titleByLineage.get(id) ?? 'Review item'
		);
		let synthesis: CleanupSynthesisResult;
		if (totalCost >= PROJECT_LOOP_COST_CAP_USD) {
			skippedLenses.push({ label: 'cleanup roll-up', kind: null, reason: 'cost_cap' });
			await job.log(
				`Skipping the roll-up call; cost cap reached ($${totalCost.toFixed(4)}) — every item stays open in its default section.`
			);
			synthesis = buildHeuristicCleanupSynthesis({ items, generatedAt: rollupAt });
		} else {
			try {
				synthesis = await generateProjectCleanupSynthesis({
					llm,
					ctx,
					items,
					closedThisPass: codeCloses.map(
						(closed) => `"${closed.title}": ${closed.detail}`
					),
					userId: run.user_id,
					chatSessionId: run.chat_session_id ?? undefined,
					runId,
					uncheckedLenses,
					generatedAt: rollupAt,
					signal: generationSignal,
					onUsage
				});
				generationSignal.throwIfAborted();
			} catch (error) {
				throwIfOwnershipLost();
				if (!budgetController.signal.aborted) throw error;
				skippedLenses.push({ label: 'cleanup roll-up', kind: null, reason: 'cost_cap' });
				synthesis = buildHeuristicCleanupSynthesis({ items, generatedAt: rollupAt });
			}
		}
		throwIfOwnershipLost();
		const notCheckedThisPass = afterIntegrity.items
			.filter((item) => item.status === 'open' && skippedKinds.has(item.kind))
			.map((item) => item.lineageId);
		const judged = applyRollupJudgment(afterIntegrity.items, {
			runId,
			at: rollupAt,
			verdicts: synthesis.verdicts,
			merges: synthesis.merges,
			confirmed: deterministic.confirmed,
			unchecked: new Set(notCheckedThisPass)
		});
		await writeRollupEvents(writeCtx, judged.events);
		await writeLineageState(writeCtx, judged.items, {
			sections: synthesis.sections,
			summaries: synthesis.summaries
		});
		throwIfOwnershipLost();

		// "Done for you" (tasker 149): Jev scores the verified safe tidy-ups and code applies the
		// ones over the bar, before the card syncs. Only after a real roll-up: without its
		// still-true verdicts nothing is applied unasked.
		const autoApplied =
			synthesis.synthesis.source === 'llm'
				? await (async () => {
						await heartbeat('Applying safe tidy-ups');
						return runCleanupAutoApply({
							db: supabase,
							decider: getProjectLoopJev(),
							writers: CLEANUP_AUTO_APPLY_WRITERS,
							projectId,
							userId: run.user_id,
							runId,
							project: cleanupAutoApplyProjectView(ctx),
							// An item the roll-up wrote a question for waits for the answer.
							candidates: selectCleanupAutoApplyCandidates({
								items: judged.items,
								sections: synthesis.sections,
								summaries: synthesis.summaries,
								rowsById,
								verification
							}).filter(
								(candidate) =>
									!(synthesis.synthesis.asks ?? []).some((ask) =>
										ask.item_ids.includes(candidate.lineageId)
									)
							),
							signal: job.signal
						});
					})()
				: null;
		if (autoApplied) await job.log(describeCleanupAutoApply(autoApplied));
		throwIfOwnershipLost();
		const autoAppliedLineages = new Set(autoApplied?.appliedLineageIds ?? []);

		const closedItems = [
			...codeCloses,
			...closedThisPass(judged.events, (id) => titleByLineage.get(id) ?? 'Review item')
		];
		const openLineages = judged.items.filter(
			(item) => item.status === 'open' && !autoAppliedLineages.has(item.lineageId)
		);
		const cleanup: ProjectCleanupSynthesis = {
			...synthesis.synthesis,
			// Groups name only findings still open after the judgment.
			groups: synthesis.synthesis.groups
				.map((group) => ({
					...group,
					item_ids: group.item_ids.filter((id) =>
						openLineages.some((item) => item.lineageId === id)
					)
				}))
				.filter((group) => group.item_ids.length > 0),
			open_count: openLineages.length,
			closed_this_pass: closedItems
		};
		const brief: ProjectLoopBrief = {
			version: 3,
			cleanup,
			attention_level: synthesis.attentionLevel,
			state_summary: synthesis.stateSummary,
			bottom_line: cleanup.bottom_line,
			recommendation: cleanup.recommendation,
			current_goal: null,
			recent_changes: [],
			open_decisions: [],
			stale_assumptions: [],
			contradictions_or_drift: [],
			next_best_action: synthesis.nextBestAction,
			generated_at: rollupAt,
			source: synthesis.synthesis.source
		};

		const countKind = (kind: ProjectSuggestionKind): number =>
			proposed.filter((s) => s.kind === kind).length;
		const opened = deterministic.events.filter((event) => event.type === 'opened').length;
		const reconfirmed =
			deterministic.events.filter((event) => event.type === 'confirmed').length +
			judged.events.filter((event) => event.type === 'reconfirmed').length;
		const summaryBase = openLineages.length
			? `Cleanup list: ${openLineages.length} open (${opened} new, ${reconfirmed} confirmed, ${closedItems.length} closed this pass).`
			: uncheckedLenses.length
				? 'No open cleanup items from the checks that finished.'
				: 'No open cleanup items — project looks tidy.';
		const summaryWithSuppressed = suppressedCount
			? `${summaryBase} Suppressed ${suppressedCount} already decided.`
			: summaryBase;
		const skippedLensSummary = buildSkippedLensSummary(skippedLenses);
		const summary = skippedLensSummary
			? `${summaryWithSuppressed} ${skippedLensSummary}`
			: summaryWithSuppressed;

		throwIfOwnershipLost();
		const { error: terminalError } = await supabase
			.from('project_loop_runs')
			.update({
				// The cleanup card is the attention object; the run itself never waits on review.
				status: 'completed',
				brief: brief as unknown as Json,
				summary,
				suggestion_count: opened,
				cost_usd: totalCost || null,
				finished_at: nowIso()
			})
			.eq('id', runId);
		if (terminalError) {
			// The findings were written but the run row is still `running`.
			// Fail loudly and surface it through the catch path so the job does
			// NOT report success against a run row stuck in a non-terminal state.
			console.error(
				`[ProjectLoops] Failed to persist terminal status for run ${runId}: ${terminalError.message}`
			);
			throw new Error(
				`Failed to persist terminal status for run ${runId}: ${terminalError.message}`
			);
		}

		try {
			// Older v2 briefs waiting on the user are replaced by the cleanup card.
			const replacedBriefs = await supersedeOlderProjectManagerBriefs({ projectId, runId });
			if (replacedBriefs > 0) {
				await job.log(
					`Replaced ${replacedBriefs} older project manager brief${replacedBriefs === 1 ? '' : 's'} with the cleanup card.`
				);
			}
			await syncInboxItemForProjectCleanup({ supabase, projectId });
		} catch (inboxError) {
			console.warn(
				`[ProjectReviews] Failed to sync the cleanup card for ${projectId}:`,
				inboxError instanceof Error ? inboxError.message : inboxError
			);
		}

		// Suggestion-lifecycle telemetry: the "generated" end of the loop that the
		// AI Inbox decide events complete on the web side (audit Tier 1 #6). Lets us
		// tell whether the loop is helping or nagging.
		captureWorkerEvent(run.user_id, 'project_suggestion_generated', {
			project_id: projectId,
			run_id: runId,
			trigger_reason: run.trigger_reason,
			generated_count: generated.length,
			inserted_count: deterministicWrite.inserted.length,
			suppressed_count: suppressedCount,
			repeated_after_dismissal_count: repeatedAfterDismissalCount,
			rollup_open_count: openLineages.length,
			rollup_opened_count: opened,
			rollup_reconfirmed_count: reconfirmed,
			rollup_closed_count: closedItems.length,
			rollup_merged_count: synthesis.merges.length,
			rollup_source: synthesis.synthesis.source,
			auto_apply_status: autoApplied?.status ?? 'skipped_no_rollup',
			auto_applied_count: autoApplied?.applied ?? 0,
			auto_apply_held_count: autoApplied?.held ?? 0,
			brief_attention_level: brief.attention_level ?? 'legacy',
			skipped_generators: skippedLenses.map((lens) => lens.label),
			// Codes and ids only: `detail` is provider error text.
			skipped_lenses: skippedLenses.map(({ label, kind, reason, providerRequestId }) => ({
				label,
				kind,
				reason,
				providerRequestId
			})),
			doc_org_count: countKind('doc_org'),
			doc_outdated_count: countKind('doc_outdated'),
			drift_count: countKind('drift'),
			task_conflict_count: countKind('task_conflict'),
			cost_usd: totalCost
		});

		await job.log(`Project loop completed: ${summary}`);
		return { success: true, runId, suggestionCount: opened };
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : 'Unknown error';
		if (job.signal.aborted) {
			await requeueInterruptedLoopRun(runId, job.id, claimStartedAt);
			await job.log(`Project loop interrupted; queued for retry: ${message}`);
			throw error;
		}
		const usageForError = lastUsage as UsageEvent | null;
		await job.log(`Project loop failed: ${message}`);
		await failRun(runId, message, { totalCost });
		// Once the roll-up is written, this run's rows are the project's cleanup list.
		if (!rollupPersisted) await supersedePendingSuggestionsForFailedRun({ runId, message });
		await logWorkerError(error, {
			userId: run.user_id,
			projectId,
			operationType: 'project_loop_run',
			tableName: 'project_loop_runs',
			recordId: runId,
			llmProvider: usageForError?.model?.split('/')[0],
			llmModel: usageForError?.model,
			llmPromptTokens: totalPromptTokens,
			llmCompletionTokens: totalCompletionTokens,
			llmTotalTokens: totalTokens,
			severity: 'error',
			operationPayload: {
				runId,
				projectId,
				queueJobId: job.id,
				chatSessionId: run.chat_session_id,
				triggerReason: run.trigger_reason,
				totalCostUsd: totalCost,
				totalPromptTokens,
				totalCompletionTokens,
				totalTokens,
				lastModel: usageForError?.model ?? null
			},
			metadata: {
				errorSource: 'project_loop_worker',
				runId,
				projectId,
				queueJobId: job.id,
				chatSessionId: run.chat_session_id,
				triggerReason: run.trigger_reason,
				totalCostUsd: totalCost,
				costCapUsd: PROJECT_LOOP_COST_CAP_USD,
				totalPromptTokens,
				totalCompletionTokens,
				totalTokens,
				lastModel: usageForError?.model ?? null
			}
		});
		throw new PermanentQueueError('project_loop_run_failed', message);
	}
}
