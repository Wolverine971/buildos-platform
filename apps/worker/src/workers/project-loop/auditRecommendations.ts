// apps/worker/src/workers/project-loop/auditRecommendations.ts
import type {
	ProjectAuditDimensionKey,
	ProjectAuditRecommendation,
	ProjectAuditSuggestionRole
} from '@buildos/shared-types';
import { asRecord, asString } from './reviewValues';

export function auditRecommendationRole(
	dimensionKey: string | undefined,
	priority: ProjectAuditRecommendation['priority']
): ProjectAuditSuggestionRole {
	if (dimensionKey === 'risk_decision_quality') return 'decision_point';
	if (dimensionKey === 'documentation_quality' || dimensionKey === 'evidence_freshness') {
		return 'cleanup';
	}
	if (priority === 'high' || dimensionKey === 'dependency_readiness') return 'decision_point';
	return 'recommended_action';
}

export function recommendationRiskTier(recommendation: ProjectAuditRecommendation): 1 | 2 {
	if (recommendation.priority === 'low') return 1;
	return 2;
}

export function sortAuditRecommendationsForDecision(
	recommendations: ProjectAuditRecommendation[]
): ProjectAuditRecommendation[] {
	const priorityRank = { high: 3, medium: 2, low: 1 } as const;
	return recommendations
		.map((recommendation, index) => ({ recommendation, index }))
		.sort((left, right) => {
			const leftPriority = left.recommendation.priority
				? priorityRank[left.recommendation.priority]
				: 0;
			const rightPriority = right.recommendation.priority
				? priorityRank[right.recommendation.priority]
				: 0;
			if (leftPriority !== rightPriority) return rightPriority - leftPriority;
			const leftDecision = left.recommendation.role === 'decision_point' ? 1 : 0;
			const rightDecision = right.recommendation.role === 'decision_point' ? 1 : 0;
			if (leftDecision !== rightDecision) return rightDecision - leftDecision;
			return left.index - right.index;
		})
		.map(({ recommendation }) => recommendation);
}

/**
 * Exact-title identity, kept for the scaffold's fixed sentences and for recommendation rows
 * stored before 2026-11-14. Model-written recommendations are matched by
 * `auditRecommendationKey`: the model rewrites its titles on every audit.
 */
export function recommendationMemoryKey(value: string | null | undefined): string | null {
	const normalized = value
		?.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
	return normalized || null;
}

/**
 * Identity of a recommendation: the audit dimension it sits under and the one record it is
 * about. Wording never decides whether two recommendations are the same one.
 */
export function auditRecommendationKey(
	recommendation: Pick<ProjectAuditRecommendation, 'dimension' | 'target_entity_id'>
): string | null {
	const targetId = asString(recommendation.target_entity_id);
	return targetId ? `${recommendation.dimension ?? 'general'}:${targetId}` : null;
}

/** The identity stored on a recommendation's suggestion row, in `preview.audit_recommendation`. */
export function storedAuditRecommendationKey(preview: unknown): string | null {
	const stored = asRecord(asRecord(preview)?.audit_recommendation);
	if (!stored) return null;
	return auditRecommendationKey({
		dimension: asAuditDimensionKey(stored.dimension) ?? undefined,
		target_entity_id: asString(stored.target_entity_id) ?? undefined
	});
}

const AUDIT_DIMENSION_KEYS = new Set<ProjectAuditDimensionKey>([
	'intent_clarity',
	'documentation_quality',
	'plan_integrity',
	'execution_health',
	'drift_scope_control',
	'risk_decision_quality',
	'dependency_readiness',
	'evidence_freshness'
]);

export function asAuditDimensionKey(value: unknown): ProjectAuditDimensionKey | null {
	const key = asString(value);
	return key && AUDIT_DIMENSION_KEYS.has(key as ProjectAuditDimensionKey)
		? (key as ProjectAuditDimensionKey)
		: null;
}

/**
 * A draft's identity: dimension + target record. Every recommendation that reaches here went
 * through `withAuditRecommendationTargets`, so the title fallback only covers a packet built
 * some other way.
 */
export function auditChildSuggestionKey(
	recommendation: ProjectAuditRecommendation,
	title: string
): string | null {
	const key = auditRecommendationKey(recommendation);
	if (key) return key;
	const titleKey = recommendationMemoryKey(title);
	return titleKey ? `title:${titleKey}` : null;
}

/** The identity of an open audit recommendation row: its stored key, else its exact title. */
export function openAuditRecommendationKey(row: {
	title: string;
	preview: unknown;
}): string | null {
	const stored = storedAuditRecommendationKey(row.preview);
	if (stored) return stored;
	const titleKey = recommendationMemoryKey(row.title);
	return titleKey ? `title:${titleKey}` : null;
}
