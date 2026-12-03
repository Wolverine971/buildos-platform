// apps/worker/src/workers/project-loop/auditSynthesisResult.ts
import {
	type JsonObject,
	PROJECT_AUDIT_DECISION_CHANGES,
	type ProjectAuditDecision,
	type ProjectAuditDecisionChange,
	type ProjectAuditDecisionChoice,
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
	evidence?: unknown;
	evidence_refs?: unknown;
};

type RawAuditDecision = {
	question?: unknown;
	context?: unknown;
	subject_type?: unknown;
	subject_id?: unknown;
	dimension?: unknown;
	choices?: unknown;
	recommended_choice?: unknown;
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
		decisions?: unknown;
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
					: {})
			};
		})
		.filter((item): item is ProjectAuditRecommendation => Boolean(item))
		.slice(0, 12);
}

/** Model ids are UUIDs; anything else is not a record the audit was shown. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function asId(value: unknown): string | null {
	const id = asString(value)?.trim();
	return id && UUID_PATTERN.test(id) ? id.toLowerCase() : null;
}

/** At most this many cards per audit, so the Inbox does not fill up again. */
export const MAX_AUDIT_DECISIONS = 3;

/**
 * One change inside an answer, read only from its structured fields. Shape only: whether the
 * records exist and the change can be made is checked when it is built (auditChanges.ts).
 */
function sanitizeDecisionChange(raw: unknown): ProjectAuditDecisionChange | null {
	const record = asRecord(raw);
	if (!record) return null;
	const change = PROJECT_AUDIT_DECISION_CHANGES.find((value) => value === record.change);
	const targetId = asId(record.target_id);
	if (!change || !targetId) return null;
	const toDocumentId = asId(record.to_document_id);
	const toProjectId = asId(record.to_project_id);
	const ownerId = asId(record.owner_id);
	const dueDate = asString(record.due_date)?.trim();
	const name = compactAuditText(asString(record.name), 200);
	return {
		change,
		target_id: targetId,
		...(change === 'move_document' && toDocumentId ? { to_document_id: toDocumentId } : {}),
		...(change === 'move_task_to_project' && toProjectId ? { to_project_id: toProjectId } : {}),
		...(change === 'set_task_due' && dueDate ? { due_date: dueDate } : {}),
		...((change === 'set_task_due' || change === 'assign_task') && ownerId
			? { owner_id: ownerId }
			: {}),
		...(change === 'rename_goal' && name ? { name } : {})
	};
}

/**
 * The audit's questions. A question needs words, a subject record and at least one answer
 * that names a change; a malformed change drops its whole answer, since the label promised it.
 */
export function sanitizeAuditDecisions(
	value: unknown,
	catalog: ProjectAuditEvidenceRef[]
): ProjectAuditDecision[] {
	const decisions: ProjectAuditDecision[] = [];
	const subjects = new Set<string>();
	for (const raw of asUnknownArray(value)) {
		const record = asRecord(raw) as RawAuditDecision | null;
		if (!record) continue;
		const question = auditProse(record.question, 240, catalog);
		const subjectType = asString(record.subject_type);
		const subjectId = asId(record.subject_id);
		if (!question || !subjectId) continue;
		if (subjectType !== 'task' && subjectType !== 'document' && subjectType !== 'goal')
			continue;
		// One card per subject: lines about the same record fold into one question.
		const subjectKey = `${subjectType}:${subjectId}`;
		if (subjects.has(subjectKey)) continue;
		const rawChoices = asUnknownArray(record.choices);
		const kept: Array<{ index: number; choice: ProjectAuditDecisionChoice }> = [];
		rawChoices.forEach((rawChoice, index) => {
			const choiceRecord = asRecord(rawChoice);
			const label = auditProse(choiceRecord?.label, 80, catalog);
			const rawChanges = asUnknownArray(choiceRecord?.changes);
			const changes = rawChanges.map(sanitizeDecisionChange);
			if (!label || !changes.length || changes.some((change) => !change)) return;
			kept.push({
				index,
				choice: {
					label,
					description: auditProse(choiceRecord?.description, 200, catalog),
					changes: changes as ProjectAuditDecisionChange[]
				}
			});
		});
		if (!kept.length) continue;
		const rawRecommended = record.recommended_choice;
		const recommendedIndex =
			typeof rawRecommended === 'number' && Number.isInteger(rawRecommended)
				? kept.findIndex((entry) => entry.index === rawRecommended)
				: -1;
		const dimension = asAuditDimensionKey(record.dimension);
		const evidenceRefs = sanitizeAuditEvidenceRefs(
			record.evidence ?? record.evidence_refs,
			catalog
		);
		subjects.add(subjectKey);
		decisions.push({
			question,
			context: auditProse(record.context, 400, catalog),
			subject_type: subjectType,
			subject_id: subjectId,
			...(dimension ? { dimension } : {}),
			choices: kept.map((entry) => entry.choice),
			recommended_choice: recommendedIndex >= 0 ? recommendedIndex : null,
			...(evidenceRefs.length ? { evidence_refs: evidenceRefs } : {})
		});
		if (decisions.length >= MAX_AUDIT_DECISIONS) break;
	}
	return decisions;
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
	const decisions = sanitizeAuditDecisions(audit.decisions, evidenceCatalog);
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
		// Questions for the owner; only these can become Inbox items.
		decision_count: decisions.length,
		cleared_deterministic_recommendation_count:
			packet.recommendations.length - retainedDeterministicRecommendations.length
	};
	const hasGroundedSynthesis =
		synthesisCounts.finding_count +
			synthesisCounts.dimension_update_count +
			synthesisCounts.risk_count +
			synthesisCounts.open_question_count +
			synthesisCounts.recommendation_count +
			synthesisCounts.decision_count >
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
		decisions,
		topActions: recommendations.slice(0, 5),
		changeSummary: {
			...packet.changeSummary,
			synthesis_model: COMPLETE_AUDIT_SYNTHESIS_MODEL_USED,
			...synthesisCounts
		}
	};
}
