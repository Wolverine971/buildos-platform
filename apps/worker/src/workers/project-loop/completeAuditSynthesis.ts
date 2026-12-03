// apps/worker/src/workers/project-loop/completeAuditSynthesis.ts
import type { ProjectAuditDimensionKey } from '@buildos/shared-types';
import { PROJECT_LOOP_JSON_PROVIDER_ORDER_RESOLVED } from '../../config/projectLoops';
import { TransientQueueError } from '../../lib/queueErrors';
import type { SmartLLMService } from '../../lib/services/smart-llm-service';
import {
	buildCompleteAuditEvidenceCatalog,
	describeAuditEvidenceCatalog,
	withAuditRecommendationTargets
} from './auditEvidence';
import type { AuditActivityRow } from './auditMemory';
import { asAuditDimensionKey } from './auditRecommendations';
import {
	COMPLETE_AUDIT_SYNTHESIS_MODEL_USED,
	type RawAuditSynthesisEnvelope,
	applyCompleteAuditSynthesis
} from './auditSynthesisResult';
import type { CompleteAuditPacket } from './completeAuditPacket';
import { type LoopContext, protectedDocumentIds, type UsageEvent } from './generators';
import { PROJECT_REVIEW_CLIPPED_TEXT_RULE } from './promptText';
import { asString, asUnknownArray } from './reviewValues';

export type AuditSynthesisResult = {
	packet: CompleteAuditPacket;
	modelUsed: string;
	costUsd: number;
};

/**
 * The synthesis call failed. The scaffold on its own is never published as an audit (it was:
 * templated homework stored as a finished audit), so the audit fails and the queue retries.
 */
export class CompleteAuditSynthesisError extends TransientQueueError {
	constructor(detail: string) {
		super('project_audit_synthesis_failed', `Complete audit synthesis failed: ${detail}`);
		this.name = 'CompleteAuditSynthesisError';
	}
}

const AUDIT_REVIEWED_RECOMMENDATIONS_IN_PROMPT = 20;

/**
 * Dimensions the scaffold can never rate: no risks or dependencies are loaded, so both are
 * always "unknown" with the same sentence about owners and due dates. Shown to the model,
 * they came back as the same homework on every project ("create a risk register", "assign
 * owners"), so an unknown one stays out of the prompt.
 */
const AUDIT_UNSEEN_DIMENSION_KEYS = new Set<ProjectAuditDimensionKey>([
	'risk_decision_quality',
	'dependency_readiness'
]);

export function describeAuditScaffold(packet: CompleteAuditPacket): string {
	const hidden = new Set<ProjectAuditDimensionKey>(
		packet.dimensions
			.filter(
				(dimension) =>
					AUDIT_UNSEEN_DIMENSION_KEYS.has(dimension.key) && dimension.rating === 'unknown'
			)
			.map((dimension) => dimension.key)
	);
	const shown = (item: Record<string, unknown>): boolean => {
		const key = asAuditDimensionKey(item.dimension);
		return !key || !hidden.has(key);
	};
	const reviewedTitles = [
		...asUnknownArray(packet.changeSummary.suppressed_recommendations).map(asString),
		...(packet.reviewedRecommendations ?? []).map((decision) => decision.title)
	].filter((title): title is string => Boolean(title));
	// Only scaffold recommendations about one real record reach the model. The scaffold's
	// dimension-level sentences ("Decide which stale documents to refresh…") point at no record
	// and came back reworded as homework, so they are left out too.
	const targetedRecommendations = withAuditRecommendationTargets(
		packet.recommendations,
		packet.evidenceRefs
	).filter(
		(recommendation) => !recommendation.dimension || !hidden.has(recommendation.dimension)
	);
	return JSON.stringify(
		{
			delivery_confidence: packet.deliveryConfidence,
			project_thesis: packet.projectThesis,
			dimensions: packet.dimensions
				.filter((dimension) => !hidden.has(dimension.key))
				.map((dimension) => ({
					key: dimension.key,
					rating: dimension.rating,
					summary: dimension.summary
				})),
			top_findings: packet.topFindings.filter(shown),
			recommendations: targetedRecommendations.map((recommendation) => ({
				title: recommendation.title,
				priority: recommendation.priority,
				dimension: recommendation.dimension,
				target_entity_type: recommendation.target_entity_type,
				target_entity_id: recommendation.target_entity_id
			})),
			open_questions: packet.openQuestions.filter(shown),
			previously_reviewed_recommendations: [...new Set(reviewedTitles)].slice(
				0,
				AUDIT_REVIEWED_RECOMMENDATIONS_IN_PROMPT
			)
		},
		null,
		2
	);
}

/**
 * The synthesis call's rules. Two were removed on 2026-11-14: "mirror an open question or a
 * dimension recommendation as a top-level recommendation" and "pair an open question with a
 * decision_point recommendation". They turned every gap the audit could not see into
 * homework for the user.
 *
 * 2026-12-02: a recommendation is now a change, not advice. In 90 days the audit wrote 126
 * recommendations and 4 were acted on: each was homework with nothing BuildOS could apply.
 * The model names one change from a fixed list plus whether the owner has to decide it; code
 * builds the operation (auditChanges.ts). "none" stays in the list so advice is never
 * stretched into an archive: it is kept in the report and never becomes an Inbox item.
 */
export const COMPLETE_AUDIT_SYNTHESIS_SYSTEM_PROMPT = [
	'You are a BuildOS Complete Project Audit reviewer.',
	'Use only the evidence catalog provided. Do not invent entities, dates, blockers, or decisions.',
	'Every finding, dimension update, risk, open question, and recommendation MUST cite evidence from the catalog by handle, for example "evidence": ["E3", "E12"].',
	'Handles (E3, E12) belong only in the "evidence" arrays. Never write a handle, a catalog position, or a record id in a title, summary, question, or any other text the user reads. Name the document, task, or goal by its title instead.',
	'Focus on coherence: duplicated work, missing decisions, overloaded scope, stale evidence, blockers, and unclear dependencies.',
	'A recommendation is one change BuildOS can make to one record. It is not advice. Set "change" to the one that applies, from this list only: "archive_document" (the target is a document the project no longer needs, such as an empty placeholder, a duplicate, or a draft a newer document replaced), "archive_task" (the target is an open task that is obsolete: already done elsewhere, replaced by another task, or about a direction the project dropped), "move_document" (the target is a document that belongs under another document; set "move_to_document_id" to that document\'s id, the id= value on its catalog line).',
	'You only name the change. BuildOS builds it, checks it against the project, and it can be undone. Never write operations, tool names, or arguments.',
	'If what you would recommend is not on that list (write or update something, assign an owner, set a date, create a register, review a set of records), it is advice, not a change. Leave it out of "recommendations". What you noticed can still go in top_findings, risks, or open_questions, which are part of the report. Never stretch a listed change to fit advice: when none of them is exactly what you mean, the change is "none", and a recommendation with "none" is not shown to the user.',
	'Never propose a change to a document listed under "NEVER ARCHIVE OR MOVE". Those are how the project works (its START HERE page, its thinking log, the folder its sub-projects share), however empty or old they look.',
	'Never propose archiving a record the evidence shows is in active use: recently updated, named in recent activity, or needed by open work.',
	'Set "owner_must_decide" to true when the change is a judgment call only the owner can make, for example whether a document still belongs in the project, or whether a task should be finished or dropped. Set it to false only when the evidence already settles it, for example an empty placeholder or an exact duplicate. When unsure, use true.',
	'Lead with the bottom line: put the single most important change first in recommendations.',
	'Write like the project manager who has already inspected the work: use ordinary language, name the affected documents or tasks, and make a concrete recommendation.',
	'Do not expose audit dimension keys, snake_case labels, generator language, or academic phrases such as "choose the canonical documents".',
	'Do not ask the user to invent the next step. If judgment is required, frame one bounded choice and state which option you recommend.',
	'Each recommendation must be about one specific document or task from the catalog: the record the change is made to. Set "target_entity_id" to that record\'s id (the id= value on its catalog line) and "target_entity_type" to its type. A recommendation about the project in general, about a goal, or with no target record, is discarded, so leave it out.',
	'Give at most one recommendation per target record and dimension. Put each recommendation in the top-level "recommendations" array once; "dimension_updates[].recommendations" are short notes shown beside that dimension in the report and never reach the user as actions.',
	'Each recommendation title must state exactly what will change, for example: Archive "Q1 launch plan". Never use a status-only or category-only title.',
	'Each recommendation summary must state your recommended stance and the 2-3 evidence-backed factors that should drive the decision.',
	'Explicitly update any scaffold dimension you can resolve from evidence; use rating="green" with no dimension recommendation when the evidence shows no user action is needed.',
	'Do not re-raise anything listed in previously_reviewed_recommendations, in the same or different words, unless materially new evidence changes the proposed action.',
	'If the project is healthy and nothing warrants user attention, return an empty recommendations array. Do not invent work merely to create an inbox item.',
	'Only include dimension_updates for dimensions whose rating or summary you are changing.',
	PROJECT_REVIEW_CLIPPED_TEXT_RULE,
	'',
	'Return ONLY JSON:',
	'{ "audit": {',
	'  "delivery_confidence": "green"|"yellow"|"red"|"unknown",',
	'  "project_thesis": string|null,',
	'  "summary": string,',
	'  "top_findings": [{"title": string, "summary": string, "dimension": string, "rating": "green"|"yellow"|"red"|"unknown", "evidence": string[]}],',
	'  "dimension_updates": [{"key": string, "rating": "green"|"yellow"|"red"|"unknown", "summary": string, "uncertainty": string|null, "recommendations": string[], "evidence": string[]}],',
	'  "risks": [{"title": string, "summary": string, "severity": "low"|"medium"|"high", "dimension": string, "evidence": string[]}],',
	'  "open_questions": [{"question": string, "dimension": string, "evidence": string[]}],',
	'  "recommendations": [{"title": string, "summary": string, "change": "archive_document"|"archive_task"|"move_document"|"none", "move_to_document_id": string|null, "owner_must_decide": boolean, "role": "recommended_action"|"risk_follow_up"|"cleanup"|"decision_point", "priority": "low"|"medium"|"high", "dimension": string, "target_entity_type": "document"|"task", "target_entity_id": string, "evidence": string[]}]',
	'} }'
].join('\n');

/** Two 120 s timeouts in eleven audits; the synthesis reads up to 90 records in one call. */
const COMPLETE_AUDIT_SYNTHESIS_TIMEOUT_MS = 180_000;

/** The documents no change may touch, named so the model does not spend a proposal on one. */
function describeProtectedDocuments(ctx: LoopContext): string[] {
	const protectedIds = protectedDocumentIds(ctx);
	const lines = [...ctx.documents, ...(ctx.moreDocuments ?? [])]
		.filter((doc) => protectedIds.has(doc.id))
		.map((doc) => `- "${doc.title}" (id=${doc.id})`);
	return lines.length ? ['', 'NEVER ARCHIVE OR MOVE:', ...lines] : [];
}

export async function synthesizeCompleteAuditPacket(params: {
	llm: SmartLLMService;
	ctx: LoopContext;
	recentActivity: AuditActivityRow[];
	packet: CompleteAuditPacket;
	userId: string;
	chatSessionId?: string | null;
	runId: string;
	auditId: string;
	signal?: AbortSignal;
	onUsage: (event: UsageEvent) => Promise<void>;
}): Promise<AuditSynthesisResult> {
	let costUsd = 0;
	const onUsage = async (event: UsageEvent): Promise<void> => {
		costUsd += event.totalCost ?? 0;
		await params.onUsage(event);
	};
	const evidenceCatalog = buildCompleteAuditEvidenceCatalog({
		ctx: params.ctx,
		recentActivity: params.recentActivity,
		packet: params.packet
	});
	const systemPrompt = COMPLETE_AUDIT_SYNTHESIS_SYSTEM_PROMPT;
	const userPrompt = [
		`Project: ${params.ctx.projectName}`,
		`Description: ${params.ctx.projectDescription ?? '(none)'}`,
		'',
		'Deterministic audit scaffold:',
		describeAuditScaffold(params.packet),
		'',
		'Evidence catalog:',
		describeAuditEvidenceCatalog(evidenceCatalog),
		...describeProtectedDocuments(params.ctx),
		'',
		'Recent activity:',
		params.recentActivity.length
			? params.recentActivity
					.slice(0, 30)
					.map(
						(row) =>
							`- ${row.created_at ?? 'unknown'} ${row.entity_type ?? 'entity'}:${row.entity_id ?? 'unknown'} ${row.action ?? 'changed'}`
					)
					.join('\n')
			: '(none)'
	].join('\n');

	try {
		const raw = await params.llm.getJSONResponse<RawAuditSynthesisEnvelope>({
			systemPrompt,
			userPrompt,
			userId: params.userId,
			profile: 'balanced',
			// The same fast JSON hosts as the light review; unsteered, this call landed on
			// slow hosts and timed out at 120 s (2 of 4 runs, tasker 107).
			providerRouting:
				Array.isArray(PROJECT_LOOP_JSON_PROVIDER_ORDER_RESOLVED) &&
				PROJECT_LOOP_JSON_PROVIDER_ORDER_RESOLVED.length
					? { order: PROJECT_LOOP_JSON_PROVIDER_ORDER_RESOLVED, allow_fallbacks: true }
					: undefined,
			validation: { retryOnParseError: true, maxRetries: 2 },
			timeoutMs: COMPLETE_AUDIT_SYNTHESIS_TIMEOUT_MS,
			operationType: 'project_audit_synthesis',
			projectId: params.ctx.projectId,
			chatSessionId: params.chatSessionId ?? undefined,
			metadata: {
				project_loop: true,
				project_audit: true,
				project_loop_run_id: params.runId,
				project_audit_id: params.auditId,
				project_loop_generator: 'project_audit_synthesis',
				onto_project_id: params.ctx.projectId
			},
			signal: params.signal,
			onUsage
		});
		params.signal?.throwIfAborted();
		return {
			packet: applyCompleteAuditSynthesis(params.packet, raw?.audit, evidenceCatalog),
			modelUsed: COMPLETE_AUDIT_SYNTHESIS_MODEL_USED,
			costUsd
		};
	} catch (error) {
		if (params.signal?.aborted) throw params.signal.reason;
		// No fallback packet: the caller fails the audit and publishes nothing.
		throw new CompleteAuditSynthesisError(
			error instanceof Error ? error.message : 'the model call did not return an audit'
		);
	}
}
