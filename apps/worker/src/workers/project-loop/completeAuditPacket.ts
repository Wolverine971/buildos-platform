// apps/worker/src/workers/project-loop/completeAuditPacket.ts
import type {
	ProjectAuditDeliveryConfidence,
	ProjectAuditDimension,
	ProjectAuditDimensionKey,
	ProjectAuditRecommendation
} from '@buildos/shared-types';
import { type AuditActivityRow, auditEvidenceRef, compactAuditText } from './auditEvidence';
import {
	auditRecommendationRole,
	recommendationMemoryKey,
	sortAuditRecommendationsForDecision
} from './auditRecommendations';
import type { LoopContext } from './generators';
import { parseDateMs } from './reviewValues';

export const COMPLETE_AUDIT_ACTIVITY_LOOKBACK_DAYS = 30;

type AuditMetricSummary = {
	documentCount: number;
	taskCount: number;
	goalCount: number;
	openTaskCount: number;
	blockedTaskCount: number;
	staleDocumentCount: number;
	recentActivityCount: number;
};

export type AuditRecommendationDecision = {
	title: string;
	status: string;
	reason?: string | null;
	note?: string | null;
	decided_at?: string | null;
	/** Dimension + target record it was about; rows from before 2026-11-14 stored none. */
	key?: string | null;
};

export type PriorAuditSummary = {
	id: string;
	status: string | null;
	delivery_confidence: string | null;
	summary: string | null;
	finished_at: string | null;
	created_at: string | null;
	unresolved_suggestion_count: number | null;
};

export type AuditMemory = {
	priorAudits: PriorAuditSummary[];
	priorRecommendationDecisions: AuditRecommendationDecision[];
	unresolvedAuditRecommendationCount: number;
	openInboxCount: number;
};

function computeAuditMetrics(
	ctx: LoopContext,
	recentActivity: AuditActivityRow[]
): AuditMetricSummary {
	const nowMs = Date.now();
	const staleDocumentCount = ctx.documents.filter((doc) => {
		const updatedMs = parseDateMs(doc.updated_at);
		if (updatedMs === null) return true;
		return nowMs - updatedMs > 30 * 24 * 60 * 60 * 1000;
	}).length;
	const openTasks = ctx.tasks.filter((task) => task.state_key !== 'done');
	return {
		documentCount: ctx.documents.length,
		taskCount: ctx.tasks.length,
		goalCount: ctx.goals.length,
		openTaskCount: openTasks.length,
		blockedTaskCount: openTasks.filter((task) => task.state_key === 'blocked').length,
		staleDocumentCount,
		recentActivityCount: recentActivity.length
	};
}

function dimension(params: {
	key: ProjectAuditDimensionKey;
	name: string;
	rating: ProjectAuditDimension['rating'];
	summary: string;
	evidence_refs?: ReturnType<typeof auditEvidenceRef>[];
	recommendations?: string[];
	uncertainty?: string | null;
}): ProjectAuditDimension {
	return {
		key: params.key,
		name: params.name,
		rating: params.rating,
		summary: params.summary,
		evidence_refs: params.evidence_refs ?? [],
		...(params.recommendations?.length ? { recommendations: params.recommendations } : {}),
		...(params.uncertainty ? { uncertainty: params.uncertainty } : {})
	};
}

export function withoutDimensionRecommendations(
	item: ProjectAuditDimension
): ProjectAuditDimension {
	const next = { ...item };
	delete next.recommendations;
	return next;
}

export function buildCompleteAuditPacket(params: {
	ctx: LoopContext;
	recentActivity: AuditActivityRow[];
	triggerReason: string;
	auditMemory?: AuditMemory;
}): {
	deliveryConfidence: ProjectAuditDeliveryConfidence;
	projectThesis: string | null;
	summary: string;
	topFindings: Record<string, unknown>[];
	topActions: Record<string, unknown>[];
	changeSummary: Record<string, unknown>;
	dimensions: ProjectAuditDimension[];
	risks: Record<string, unknown>[];
	openQuestions: Record<string, unknown>[];
	evidenceRefs: ReturnType<typeof auditEvidenceRef>[];
	recommendations: ProjectAuditRecommendation[];
	/** Recommendations the user already decided, so none comes back reworded. */
	reviewedRecommendations?: Array<{ title: string; key: string | null }>;
} {
	const { ctx, recentActivity } = params;
	const metrics = computeAuditMetrics(ctx, recentActivity);
	const projectEvidence = [
		auditEvidenceRef({
			entity_type: 'project',
			entity_id: ctx.projectId,
			label: ctx.projectName,
			reason: 'Project record'
		})
	];
	const goalEvidence = ctx.goals.slice(0, 3).map((goal) =>
		auditEvidenceRef({
			entity_type: 'goal',
			entity_id: goal.id,
			label: goal.name,
			reason: goal.description ?? 'Project goal'
		})
	);
	const docEvidence = ctx.documents.slice(0, 5).map((doc) =>
		auditEvidenceRef({
			entity_type: 'document',
			entity_id: doc.id,
			label: doc.title,
			reason: doc.state_key ? `Document state: ${doc.state_key}` : 'Project document',
			updated_at: doc.updated_at
		})
	);
	const taskEvidence = ctx.tasks.slice(0, 5).map((task) =>
		auditEvidenceRef({
			entity_type: 'task',
			entity_id: task.id,
			label: task.title,
			reason: task.state_key ? `Task state: ${task.state_key}` : 'Project task',
			updated_at: task.updated_at
		})
	);
	const documentNames = ctx.documents
		.slice(0, 3)
		.map((document) => document.title)
		.filter(Boolean);
	const documentationRecommendation =
		documentNames.length === 0
			? 'Create one project brief that explains the goal, current plan, and next decision.'
			: documentNames.length === 1
				? `Use ${documentNames[0]} as the main project brief and add the current goal, plan, and next decision.`
				: `Review ${documentNames.join(', ')} together. Keep the most current one as the main project brief and fold useful material from the others into it.`;

	const dimensions: ProjectAuditDimension[] = [
		dimension({
			key: 'intent_clarity',
			name: 'Intent clarity',
			rating: ctx.goals.length || ctx.projectDescription ? 'green' : 'yellow',
			summary:
				ctx.goals.length || ctx.projectDescription
					? 'The project has a stated goal or description to anchor review.'
					: 'The project needs a clearer stated goal before a high-confidence audit.',
			evidence_refs: [...projectEvidence, ...goalEvidence].slice(0, 4),
			recommendations:
				ctx.goals.length || ctx.projectDescription
					? []
					: [
							"Decide the project's primary outcome and write it as a one-sentence thesis."
						]
		}),
		dimension({
			key: 'documentation_quality',
			name: 'Documentation quality',
			rating:
				metrics.documentCount >= 5
					? 'green'
					: metrics.documentCount > 0
						? 'yellow'
						: 'unknown',
			summary:
				metrics.documentCount >= 5
					? 'The project has enough active documents for a collaborator to inspect.'
					: metrics.documentCount > 0
						? 'The project has some documentation, but the document set is still thin.'
						: 'No project documents were available in the audit context.',
			evidence_refs: docEvidence,
			recommendations: metrics.documentCount >= 5 ? [] : [documentationRecommendation]
		}),
		dimension({
			key: 'plan_integrity',
			name: 'Plan integrity',
			rating:
				metrics.goalCount > 0 && metrics.taskCount > 0
					? 'green'
					: metrics.goalCount > 0 || metrics.taskCount > 0
						? 'yellow'
						: 'unknown',
			summary:
				metrics.goalCount > 0 && metrics.taskCount > 0
					? 'Goals and tasks are both present, so the plan has checkable structure.'
					: 'The audit needs both goals and task-level work to verify plan integrity.',
			evidence_refs: [...goalEvidence, ...taskEvidence].slice(0, 6),
			recommendations:
				metrics.goalCount > 0 && metrics.taskCount > 0
					? []
					: ['Decide the next milestone and connect it to concrete tasks.']
		}),
		dimension({
			key: 'execution_health',
			name: 'Execution health',
			rating:
				metrics.blockedTaskCount >= 3
					? 'red'
					: metrics.openTaskCount > 0
						? 'green'
						: metrics.taskCount > 0
							? 'yellow'
							: 'unknown',
			summary:
				metrics.blockedTaskCount >= 3
					? `${metrics.blockedTaskCount} open tasks appear blocked.`
					: metrics.openTaskCount > 0
						? `${metrics.openTaskCount} open tasks are available for execution.`
						: 'No active task flow was visible in the audit context.',
			evidence_refs: taskEvidence,
			recommendations:
				metrics.blockedTaskCount >= 3
					? [
							'Choose which blocked tasks to unblock, re-scope, or drop before adding work.'
						]
					: metrics.openTaskCount > 0
						? []
						: [
								'Decide the next executable outcome and create the tasks needed to reach it.'
							]
		}),
		dimension({
			key: 'drift_scope_control',
			name: 'Drift and scope control',
			rating: metrics.recentActivityCount >= 20 ? 'yellow' : 'green',
			summary:
				metrics.recentActivityCount >= 20
					? 'Recent project activity is high enough that scope drift should be checked explicitly.'
					: 'Recent activity volume does not indicate obvious scope churn.',
			evidence_refs: recentActivity.slice(0, 5).map((row) =>
				auditEvidenceRef({
					entity_type: 'project_log',
					entity_id: row.entity_id,
					label: `${row.entity_type ?? 'entity'} ${row.action ?? 'changed'}`,
					reason: row.created_at ?? undefined
				})
			),
			recommendations:
				metrics.recentActivityCount >= 20
					? [
							'Confirm which recent changes belong in the current scope and defer the rest.'
						]
					: []
		}),
		dimension({
			key: 'risk_decision_quality',
			name: 'Risk and decision quality',
			rating: 'unknown',
			summary:
				'The available project evidence does not name a current decision, risk, or blocker.',
			evidence_refs: projectEvidence,
			uncertainty:
				'A decision owner and decision criteria were not visible in the loaded project evidence.',
			// No recommendation: these two checks cannot see risks or dependencies, so a
			// recommendation here was the same homework on every project (2026-10-29). What the
			// audit could not see stays an open question; the synthesis may still raise a
			// grounded recommendation from evidence it did see.
			recommendations: []
		}),
		dimension({
			key: 'dependency_readiness',
			name: 'Dependency readiness',
			rating: 'unknown',
			summary:
				'The available project evidence does not name external owners, handoffs, or due dates.',
			evidence_refs: projectEvidence,
			uncertainty:
				'Dependency ownership and timing were not visible in the loaded project evidence.',
			recommendations: []
		}),
		dimension({
			key: 'evidence_freshness',
			name: 'Evidence freshness',
			rating:
				metrics.staleDocumentCount === 0
					? 'green'
					: metrics.staleDocumentCount >= Math.max(3, metrics.documentCount / 2)
						? 'yellow'
						: 'green',
			summary:
				metrics.staleDocumentCount === 0
					? 'Visible documents appear recently touched or newly created.'
					: `${metrics.staleDocumentCount} documents look stale based on updated_at timestamps.`,
			evidence_refs: docEvidence,
			recommendations:
				metrics.staleDocumentCount === 0
					? []
					: ['Decide which stale documents to refresh and which to archive.']
		})
	];

	const suppressedRecommendationKeys = new Set(
		(params.auditMemory?.priorRecommendationDecisions ?? [])
			.map((decision) => recommendationMemoryKey(decision.title))
			.filter((key): key is string => Boolean(key))
	);
	const suppressedRecommendations: string[] = [];
	const memoryAdjustedDimensions = dimensions.map((item): ProjectAuditDimension => {
		const recommendations = item.recommendations ?? [];
		if (!recommendations.length) return item;
		const kept = recommendations.filter((recommendation) => {
			const key = recommendationMemoryKey(recommendation);
			if (key && suppressedRecommendationKeys.has(key)) {
				suppressedRecommendations.push(recommendation);
				return false;
			}
			return true;
		});
		if (kept.length === recommendations.length) return item;
		return kept.length
			? { ...item, recommendations: kept }
			: withoutDimensionRecommendations(item);
	});

	const nonGreen = memoryAdjustedDimensions.filter((item) => item.rating !== 'green');
	const redCount = memoryAdjustedDimensions.filter((item) => item.rating === 'red').length;
	const yellowCount = memoryAdjustedDimensions.filter((item) => item.rating === 'yellow').length;
	const unknownCount = memoryAdjustedDimensions.filter(
		(item) => item.rating === 'unknown'
	).length;
	const deliveryConfidence: ProjectAuditDeliveryConfidence =
		redCount > 0 ? 'red' : yellowCount > 0 ? 'yellow' : unknownCount >= 3 ? 'unknown' : 'green';
	const projectThesis =
		compactAuditText(ctx.projectDescription, 500) ??
		(ctx.goals[0]
			? compactAuditText(`${ctx.goals[0].name}: ${ctx.goals[0].description ?? ''}`, 500)
			: null);
	const topFindings = nonGreen.slice(0, 5).map((item) => ({
		dimension: item.key,
		rating: item.rating,
		title: item.name,
		summary: item.summary
	}));
	const recommendations = sortAuditRecommendationsForDecision(
		nonGreen.flatMap((item) =>
			(item.recommendations ?? []).slice(0, 2).map((recommendation) => {
				const priority: NonNullable<ProjectAuditRecommendation['priority']> =
					item.rating === 'red' ? 'high' : item.rating === 'yellow' ? 'medium' : 'low';
				return {
					title: recommendation,
					summary: item.summary,
					priority,
					role: auditRecommendationRole(item.key, priority),
					evidence_refs: item.evidence_refs.slice(0, 4),
					dimension: item.key
				};
			})
		)
	);
	const topActions = recommendations.slice(0, 5) as unknown as Record<string, unknown>[];
	const summary =
		nonGreen.length > 0
			? `Complete audit generated ${nonGreen.length} non-green dimension${nonGreen.length === 1 ? '' : 's'} for ${ctx.projectName}.`
			: `Complete audit found no immediate non-green dimensions for ${ctx.projectName}.`;

	return {
		deliveryConfidence,
		projectThesis,
		summary,
		topFindings,
		topActions,
		changeSummary: {
			trigger_reason: params.triggerReason,
			recent_activity_count: metrics.recentActivityCount,
			recent_activity_window_days: COMPLETE_AUDIT_ACTIVITY_LOOKBACK_DAYS,
			document_count: metrics.documentCount,
			task_count: metrics.taskCount,
			goal_count: metrics.goalCount,
			prior_audit_count: params.auditMemory?.priorAudits.length ?? 0,
			prior_ready_audit_count:
				params.auditMemory?.priorAudits.filter((audit) => audit.status === 'ready')
					.length ?? 0,
			unresolved_audit_recommendation_count:
				params.auditMemory?.unresolvedAuditRecommendationCount ?? 0,
			open_inbox_count: params.auditMemory?.openInboxCount ?? 0,
			suppressed_recommendation_count: suppressedRecommendations.length,
			...(suppressedRecommendations.length
				? { suppressed_recommendations: suppressedRecommendations.slice(0, 8) }
				: {}),
			...(params.auditMemory?.priorAudits[0]?.summary
				? {
						previous_audit_summary: compactAuditText(
							params.auditMemory.priorAudits[0].summary,
							400
						)
					}
				: {})
		},
		dimensions: memoryAdjustedDimensions,
		risks: [],
		openQuestions: memoryAdjustedDimensions
			.filter((item) => item.rating === 'unknown')
			.map((item) => ({
				dimension: item.key,
				question: item.uncertainty ?? `More evidence needed for ${item.name}.`
			})),
		evidenceRefs: [...projectEvidence, ...goalEvidence, ...docEvidence, ...taskEvidence],
		recommendations,
		reviewedRecommendations: (params.auditMemory?.priorRecommendationDecisions ?? []).map(
			(decision) => ({ title: decision.title, key: decision.key ?? null })
		)
	};
}

export type CompleteAuditPacket = ReturnType<typeof buildCompleteAuditPacket>;
