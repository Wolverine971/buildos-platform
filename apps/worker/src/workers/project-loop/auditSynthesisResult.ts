// apps/worker/src/workers/project-loop/auditSynthesisResult.ts
import {
	type JsonObject,
	PROJECT_AUDIT_RECOMMENDATION_CHANGES,
	type ProjectAuditDeliveryConfidence,
	type ProjectAuditDimension,
	type ProjectAuditDimensionKey,
	type ProjectAuditEvidenceRef,
	type ProjectAuditRecommendation,
	type ProjectAuditSuggestionRole
} from '@buildos/shared-types';
import {
	auditCatalogDocumentId,
	auditProse,
	compactAuditText,
	sanitizeAuditEvidenceRefs,
	withAuditRecommendationTargets
} from './auditEvidence';
import {
	asAuditDimensionKey,
	auditRecommendationKey,
	auditRecommendationRole,
	recommendationMemoryKey,
	sortAuditRecommendationsForDecision
} from './auditRecommendations';
import { type CompleteAuditPacket, withoutDimensionRecommendations } from './completeAuditPacket';
import { asRecord, asString, asUnknownArray } from './reviewValues';

export const COMPLETE_AUDIT_SYNTHESIS_MODEL_USED = 'llm-audit-synthesis-v1';

type RawAuditFinding = {
	title?: unknown;
	summary?: unknown;
	dimension?: unknown;
	rating?: unknown;
	evidence?: unknown;
	evidence_refs?: unknown;
};

type RawAuditDimensionUpdate = {
	key?: unknown;
	rating?: unknown;
	summary?: unknown;
	uncertainty?: unknown;
	recommendations?: unknown;
	evidence?: unknown;
	evidence_refs?: unknown;
};

type RawAuditRisk = {
	title?: unknown;
	summary?: unknown;
	severity?: unknown;
	dimension?: unknown;
	evidence?: unknown;
	evidence_refs?: unknown;
};

type RawAuditOpenQuestion = {
	question?: unknown;
	dimension?: unknown;
	evidence?: unknown;
	evidence_refs?: unknown;
};

type RawAuditRecommendation = {
	title?: unknown;
	summary?: unknown;
	role?: unknown;
	priority?: unknown;
	dimension?: unknown;
	target_entity_type?: unknown;
	target_entity_id?: unknown;
	change?: unknown;
	move_to_document_id?: unknown;
	owner_must_decide?: unknown;
	evidence?: unknown;
	evidence_refs?: unknown;
};

export type RawAuditSynthesisEnvelope = {
	audit?: {
		delivery_confidence?: unknown;
		project_thesis?: unknown;
		summary?: unknown;
		top_findings?: unknown;
		dimension_updates?: unknown;
		risks?: unknown;
		open_questions?: unknown;
		recommendations?: unknown;
	};
};

function asAuditRating(value: unknown): ProjectAuditDimension['rating'] | null {
	const rating = asString(value);
	return rating === 'green' || rating === 'yellow' || rating === 'red' || rating === 'unknown'
		? rating
		: null;
}

function asDeliveryConfidence(value: unknown): ProjectAuditDeliveryConfidence | null {
	const confidence = asString(value);
	return confidence === 'green' ||
		confidence === 'yellow' ||
		confidence === 'red' ||
		confidence === 'unknown'
		? confidence
		: null;
}

function asRecommendationRole(value: unknown): ProjectAuditSuggestionRole | null {
	const role = asString(value);
	return role === 'recommended_action' ||
		role === 'risk_follow_up' ||
		role === 'cleanup' ||
		role === 'decision_point'
		? role
		: null;
}

function asRecommendationPriority(value: unknown): 'low' | 'medium' | 'high' | null {
	const priority = asString(value);
	return priority === 'low' || priority === 'medium' || priority === 'high' ? priority : null;
}

/**
 * The change a recommendation carries, read only from its structured fields, never from its
 * title or summary. `change` must be one of the listed values; "none", a missing value or
 * anything else means advice with no change. A move keeps its destination only when it names
 * a catalog document. The owner decides unless the model answered `false` outright, so a
 * missing or malformed flag can never let a change through unasked.
 */
export function readAuditRecommendationChange(
	record: { change?: unknown; move_to_document_id?: unknown; owner_must_decide?: unknown },
	catalog: ProjectAuditEvidenceRef[]
): Pick<ProjectAuditRecommendation, 'change' | 'move_to_document_id' | 'owner_must_decide'> {
	const change = PROJECT_AUDIT_RECOMMENDATION_CHANGES.find((value) => value === record.change);
	if (!change) return {};
	const destination =
		change === 'move_document'
			? auditCatalogDocumentId(record.move_to_document_id, catalog)
			: null;
	return {
		change,
		...(destination ? { move_to_document_id: destination } : {}),
		owner_must_decide: record.owner_must_decide !== false
	};
}

function sanitizeAuditFindings(value: unknown, catalog: ProjectAuditEvidenceRef[]): JsonObject[] {
	return asUnknownArray(value)
		.map((raw): JsonObject | null => {
			const record = asRecord(raw) as RawAuditFinding | null;
			if (!record) return null;
			const title = auditProse(record.title, 180, catalog);
			const summary = auditProse(record.summary, 700, catalog);
			const evidenceRefs = sanitizeAuditEvidenceRefs(
				record.evidence ?? record.evidence_refs,
				catalog
			);
			if (!title || !summary || evidenceRefs.length === 0) return null;
			const dimension = asAuditDimensionKey(record.dimension);
			const rating = asAuditRating(record.rating);
			return {
				title,
				summary,
				...(dimension ? { dimension } : {}),
				...(rating ? { rating } : {}),
				evidence_refs: evidenceRefs
			};
		})
		.filter((item): item is JsonObject => Boolean(item))
		.slice(0, 8);
}

function sanitizeAuditDimensionUpdates(
	value: unknown,
	catalog: ProjectAuditEvidenceRef[]
): Map<ProjectAuditDimensionKey, Partial<ProjectAuditDimension>> {
	const updates = new Map<ProjectAuditDimensionKey, Partial<ProjectAuditDimension>>();
	for (const raw of asUnknownArray(value)) {
		const record = asRecord(raw) as RawAuditDimensionUpdate | null;
		if (!record) continue;
		const key = asAuditDimensionKey(record.key);
		const summary = auditProse(record.summary, 900, catalog);
		const evidenceRefs = sanitizeAuditEvidenceRefs(
			record.evidence ?? record.evidence_refs,
			catalog
		);
		if (!key || !summary || evidenceRefs.length === 0) continue;
		const recommendations = asUnknownArray(record.recommendations)
			.map((item) => auditProse(item, 180, catalog))
			.filter((item): item is string => Boolean(item))
			.slice(0, 4);
		const uncertainty = auditProse(record.uncertainty, 400, catalog);
		updates.set(key, {
			summary,
			evidence_refs: evidenceRefs,
			...(asAuditRating(record.rating) ? { rating: asAuditRating(record.rating)! } : {}),
			...(uncertainty ? { uncertainty } : {}),
			...(recommendations.length ? { recommendations } : {})
		});
	}
	return updates;
}

function sanitizeAuditRisks(value: unknown, catalog: ProjectAuditEvidenceRef[]): JsonObject[] {
	return asUnknownArray(value)
		.map((raw): JsonObject | null => {
			const record = asRecord(raw) as RawAuditRisk | null;
			if (!record) return null;
			const title = auditProse(record.title, 180, catalog);
			const summary = auditProse(record.summary, 700, catalog);
			const evidenceRefs = sanitizeAuditEvidenceRefs(
				record.evidence ?? record.evidence_refs,
				catalog
			);
			if (!title || !summary || evidenceRefs.length === 0) return null;
			const severity = asString(record.severity);
			const dimension = asAuditDimensionKey(record.dimension);
			return {
				title,
				summary,
				severity:
					severity === 'low' || severity === 'medium' || severity === 'high'
						? severity
						: 'unknown',
				...(dimension ? { dimension } : {}),
				evidence_refs: evidenceRefs
			};
		})
		.filter((item): item is JsonObject => Boolean(item))
		.slice(0, 8);
}

function sanitizeAuditOpenQuestions(
	value: unknown,
	catalog: ProjectAuditEvidenceRef[]
): JsonObject[] {
	return asUnknownArray(value)
		.map((raw): JsonObject | null => {
			const record = asRecord(raw) as RawAuditOpenQuestion | null;
			if (!record) return null;
			const question = auditProse(record.question, 260, catalog);
			const evidenceRefs = sanitizeAuditEvidenceRefs(
				record.evidence ?? record.evidence_refs,
				catalog
			);
			if (!question || evidenceRefs.length === 0) return null;
			const dimension = asAuditDimensionKey(record.dimension);
			return {
				question,
				...(dimension ? { dimension } : {}),
				evidence_refs: evidenceRefs
			};
		})
		.filter((item): item is JsonObject => Boolean(item))
		.slice(0, 8);
}

function sanitizeAuditRecommendations(
	value: unknown,
	catalog: ProjectAuditEvidenceRef[]
): ProjectAuditRecommendation[] {
	return asUnknownArray(value)
		.map((raw): ProjectAuditRecommendation | null => {
			const record = asRecord(raw) as RawAuditRecommendation | null;
			if (!record) return null;
			const title = auditProse(record.title, 180, catalog);
			const summary = auditProse(record.summary, 700, catalog);
			const evidenceRefs = sanitizeAuditEvidenceRefs(
				record.evidence ?? record.evidence_refs,
				catalog
			);
			if (!title || !summary || evidenceRefs.length === 0) return null;
			return {
				title,
				summary,
				evidence_refs: evidenceRefs,
				...(asRecommendationRole(record.role)
					? { role: asRecommendationRole(record.role)! }
					: {}),
				...(asRecommendationPriority(record.priority)
					? { priority: asRecommendationPriority(record.priority)! }
					: {}),
				...(asAuditDimensionKey(record.dimension)
					? { dimension: asAuditDimensionKey(record.dimension)! }
					: {}),
				...(asString(record.target_entity_type)
					? { target_entity_type: asString(record.target_entity_type)! }
					: {}),
				...(asString(record.target_entity_id)
					? { target_entity_id: asString(record.target_entity_id)! }
					: {}),
				...readAuditRecommendationChange(record, catalog)
			};
		})
		.filter((item): item is ProjectAuditRecommendation => Boolean(item))
		.slice(0, 12);
}

/** One recommendation per dimension and target record; the first one wins. */
function mergeAuditRecommendations(
	recommendations: ProjectAuditRecommendation[]
): ProjectAuditRecommendation[] {
	const seen = new Set<string>();
	const merged: ProjectAuditRecommendation[] = [];
	for (const recommendation of recommendations) {
		const key = auditRecommendationKey(recommendation);
		if (!key || seen.has(key)) continue;
		seen.add(key);
		merged.push(recommendation);
		if (merged.length >= 12) break;
	}
	return sortAuditRecommendationsForDecision(merged);
}

function auditPriorityForRating(
	rating: ProjectAuditDimension['rating'] | undefined
): NonNullable<ProjectAuditRecommendation['priority']> {
	return rating === 'red' ? 'high' : rating === 'yellow' ? 'medium' : 'low';
}

function recommendationsFromDimensionUpdates(
	dimensionUpdates: Map<ProjectAuditDimensionKey, Partial<ProjectAuditDimension>>,
	dimensions: ProjectAuditDimension[]
): ProjectAuditRecommendation[] {
	const recommendations: ProjectAuditRecommendation[] = [];
	for (const [key, update] of dimensionUpdates) {
		const dimensionItem = dimensions.find((item) => item.key === key);
		const summary = compactAuditText(update.summary ?? dimensionItem?.summary ?? null, 700);
		const evidenceRefs = update.evidence_refs ?? dimensionItem?.evidence_refs ?? [];
		if (!summary || evidenceRefs.length === 0) continue;
		const priority = auditPriorityForRating(update.rating ?? dimensionItem?.rating);
		for (const title of update.recommendations ?? []) {
			const compactTitle = compactAuditText(title, 180);
			if (!compactTitle) continue;
			recommendations.push({
				title: compactTitle,
				summary,
				role: auditRecommendationRole(key, priority),
				priority,
				dimension: key,
				evidence_refs: evidenceRefs
			});
		}
	}
	return recommendations;
}

function recommendationsFromOpenQuestions(
	openQuestions: JsonObject[]
): ProjectAuditRecommendation[] {
	return openQuestions
		.map((question): ProjectAuditRecommendation | null => {
			const title = compactAuditText(asString(question.question), 180);
			const evidenceRefs = asUnknownArray(question.evidence_refs).filter(
				(ref): ref is ProjectAuditEvidenceRef => Boolean(asRecord(ref))
			);
			if (!title || evidenceRefs.length === 0) return null;
			const dimension = asAuditDimensionKey(question.dimension);
			const factorLabels = evidenceRefs
				.map((ref) => compactAuditText(ref.label, 80))
				.filter((label): label is string => Boolean(label))
				.slice(0, 3);
			return {
				title,
				summary: factorLabels.length
					? `The audit could not resolve this from the current evidence. Relevant factors: ${factorLabels.join(', ')}.`
					: 'The audit could not resolve this from the current project evidence.',
				role: 'decision_point',
				priority: 'medium',
				...(dimension ? { dimension } : {}),
				evidence_refs: evidenceRefs
			};
		})
		.filter((item): item is ProjectAuditRecommendation => Boolean(item));
}

/**
 * Drop recommendations the user already decided. The match is on dimension + target record,
 * so a dismissed one cannot come back reworded. An exact title still matches too: it is all
 * that rows decided before 2026-11-14, and the scaffold's fixed sentences, can be matched on.
 */
function removePreviouslyReviewedRecommendations(
	packet: CompleteAuditPacket,
	recommendations: ProjectAuditRecommendation[]
): ProjectAuditRecommendation[] {
	const reviewed = packet.reviewedRecommendations ?? [];
	const reviewedKeys = new Set(
		reviewed.map((decision) => decision.key).filter((key): key is string => Boolean(key))
	);
	const reviewedTitles = new Set(
		[
			...reviewed.map((decision) => decision.title),
			...asUnknownArray(packet.changeSummary.suppressed_recommendations).map(asString)
		]
			.map((title) => recommendationMemoryKey(title))
			.filter((key): key is string => Boolean(key))
	);
	if (reviewedKeys.size === 0 && reviewedTitles.size === 0) return recommendations;
	return recommendations.filter((recommendation) => {
		const key = auditRecommendationKey(recommendation);
		if (key && reviewedKeys.has(key)) return false;
		const titleKey = recommendationMemoryKey(recommendation.title);
		return !titleKey || !reviewedTitles.has(titleKey);
	});
}

export function applyCompleteAuditSynthesis(
	packet: CompleteAuditPacket,
	rawAudit: RawAuditSynthesisEnvelope['audit'],
	evidenceCatalog: ProjectAuditEvidenceRef[]
): CompleteAuditPacket {
	// The scaffold's own recommendations obey the same rule as the model's: no target record,
	// no recommendation. With none to check, the packet is returned as it came.
	const scaffold: CompleteAuditPacket = packet.recommendations.length
		? (() => {
				const recommendations = mergeAuditRecommendations(
					withAuditRecommendationTargets(packet.recommendations, evidenceCatalog)
				);
				return {
					...packet,
					recommendations,
					topActions: recommendations.slice(0, 5)
				};
			})()
		: packet;
	const audit = asRecord(rawAudit);
	if (!audit) return scaffold;

	const dimensionUpdates = sanitizeAuditDimensionUpdates(
		audit.dimension_updates,
		evidenceCatalog
	);
	const dimensions = packet.dimensions.map((dimensionItem) => {
		const update = dimensionUpdates.get(dimensionItem.key);
		if (!update) return dimensionItem;
		const merged = { ...dimensionItem, ...update };
		return update.rating === 'green' && !update.recommendations?.length
			? withoutDimensionRecommendations(merged)
			: merged;
	});

	const topFindings = sanitizeAuditFindings(audit.top_findings, evidenceCatalog);
	const risks = sanitizeAuditRisks(audit.risks, evidenceCatalog);
	const openQuestions = sanitizeAuditOpenQuestions(audit.open_questions, evidenceCatalog);
	const explicitRecommendations = sanitizeAuditRecommendations(
		audit.recommendations,
		evidenceCatalog
	);
	// The model lists each recommendation once, in recommendations[]. When it gives that list,
	// the strings it also left on a dimension update are copies of the same advice (the doubles
	// inside one audit), so they stay notes on the dimension and are not read again.
	const dimensionRecommendations = explicitRecommendations.length
		? []
		: recommendationsFromDimensionUpdates(dimensionUpdates, dimensions);
	const retainedDeterministicRecommendations = packet.recommendations.filter(
		(recommendation) =>
			!recommendation.dimension ||
			dimensionUpdates.get(recommendation.dimension)?.rating !== 'green'
	);
	// Target first (no real record, no recommendation), then one per dimension + record, then
	// drop what the user already decided.
	const settle = (candidates: ProjectAuditRecommendation[]): ProjectAuditRecommendation[] =>
		removePreviouslyReviewedRecommendations(
			packet,
			mergeAuditRecommendations(withAuditRecommendationTargets(candidates, evidenceCatalog))
		);
	let recommendations = settle([
		...explicitRecommendations,
		...dimensionRecommendations,
		...retainedDeterministicRecommendations
	]);
	if (recommendations.length === 0 && openQuestions.length > 0) {
		recommendations = settle(recommendationsFromOpenQuestions(openQuestions));
	}
	const summary = auditProse(audit.summary, 1000, evidenceCatalog);
	const projectThesis = auditProse(audit.project_thesis, 700, evidenceCatalog);
	const deliveryConfidence = asDeliveryConfidence(audit.delivery_confidence);
	const synthesisCounts = {
		finding_count: topFindings.length,
		dimension_update_count: dimensionUpdates.size,
		risk_count: risks.length,
		open_question_count: openQuestions.length,
		recommendation_count: explicitRecommendations.length,
		derived_recommendation_count: Math.max(
			0,
			recommendations.length - explicitRecommendations.length
		),
		actionable_recommendation_count: recommendations.length,
		// Recommendations that carry a change; only these can become Inbox items.
		change_recommendation_count: recommendations.filter((item) => item.change).length,
		cleared_deterministic_recommendation_count:
			packet.recommendations.length - retainedDeterministicRecommendations.length
	};
	const hasGroundedSynthesis =
		synthesisCounts.finding_count +
			synthesisCounts.dimension_update_count +
			synthesisCounts.risk_count +
			synthesisCounts.open_question_count +
			synthesisCounts.recommendation_count >
		0;
	if (!hasGroundedSynthesis) return scaffold;

	return {
		...packet,
		...(deliveryConfidence ? { deliveryConfidence } : {}),
		...(projectThesis ? { projectThesis } : {}),
		...(summary ? { summary } : {}),
		topFindings: topFindings.length ? topFindings : packet.topFindings,
		dimensions,
		risks,
		openQuestions: openQuestions.length ? openQuestions : packet.openQuestions,
		recommendations,
		topActions: recommendations.slice(0, 5),
		changeSummary: {
			...packet.changeSummary,
			synthesis_model: COMPLETE_AUDIT_SYNTHESIS_MODEL_USED,
			...synthesisCounts
		}
	};
}
