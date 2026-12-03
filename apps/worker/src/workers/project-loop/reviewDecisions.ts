// apps/worker/src/workers/project-loop/reviewDecisions.ts
import type { LoopOperation, ProjectSuggestionEvidenceRef } from '@buildos/shared-types';
import { supabase } from '../../lib/supabase';
import { auditChangeKeys } from './auditChanges';
import { type LoopPriorDecision, suggestionSuppressionKey } from './generators';
import { asString, parseDecisionFeedback } from './reviewValues';

const PRIOR_DECISION_LOOKBACK_DAYS = 60;
// Only the user's own decisions teach the checks; superseded and delegated rows are not
// decisions (tasker 112: they read as "previously reviewed" and silenced true findings).
const PRIOR_DECISION_STATUSES = ['addressed', 'rejected', 'applied'];

const SUGGESTION_SUPPRESSION_LOOKBACK_DAYS = 60;
// Statuses whose suggestions suppress a fresh duplicate: what the user decided (rejected,
// addressed, applied) or handed to chat (delegated). Open findings are no longer suppressed:
// the roll-up confirms them in place (tasker 112). 'superseded' and 'failed' are excluded —
// the user never acted on those.
const SUGGESTION_SUPPRESSION_STATUSES = ['delegated', 'addressed', 'rejected', 'applied'];

export async function loadPriorDecisions(projectId: string): Promise<LoopPriorDecision[]> {
	const since = new Date(
		Date.now() - PRIOR_DECISION_LOOKBACK_DAYS * 24 * 60 * 60 * 1000
	).toISOString();
	// No user_feedback filter: dismissals now always carry synthetic feedback,
	// and applied cleanup carries none — but future runs still need to see that
	// work was already done so the model does not re-propose it.
	const { data, error } = await supabase
		.from('project_suggestions')
		.select('title, kind, status, user_feedback, decided_at, updated_at')
		.eq('project_id', projectId)
		.in('status', PRIOR_DECISION_STATUSES)
		.gte('updated_at', since)
		.order('updated_at', { ascending: false })
		.limit(30);

	if (error) {
		console.warn(
			`[ProjectLoops] Failed to load prior decisions for project ${projectId}:`,
			error.message
		);
		return [];
	}

	return ((data ?? []) as Record<string, unknown>[])
		.map((row): LoopPriorDecision | null => {
			const title = asString(row.title);
			const kind = asString(row.kind);
			const status = asString(row.status);
			if (!title || !kind || !status) return null;
			const feedback = parseDecisionFeedback(row.user_feedback);
			return {
				title,
				kind,
				status,
				reason: feedback.reason,
				note: feedback.note,
				decided_at: asString(row.decided_at) ?? asString(row.updated_at)
			};
		})
		.filter((decision): decision is LoopPriorDecision => Boolean(decision));
}

/**
 * Suppression keys for the project's recently decided suggestions, so a fresh run does not
 * re-raise what the user already acted on. `rejected` keys are tracked separately so the
 * caller can count how often the model tries to re-surface something the user dismissed
 * (repeated-after-dismissal telemetry — audit Tier 1 #6).
 */
export async function loadDecidedSuggestionKeys(
	projectId: string
): Promise<{ all: Set<string>; rejected: Set<string> }> {
	const since = new Date(
		Date.now() - SUGGESTION_SUPPRESSION_LOOKBACK_DAYS * 24 * 60 * 60 * 1000
	).toISOString();
	const { data, error } = await supabase
		.from('project_suggestions')
		.select('kind, operations, evidence_refs, title, status')
		.eq('project_id', projectId)
		.in('status', SUGGESTION_SUPPRESSION_STATUSES)
		.gte('created_at', since)
		.limit(500);

	if (error) {
		console.warn(
			`[ProjectLoops] Failed to load existing suggestion keys for project ${projectId}:`,
			error.message
		);
		return { all: new Set(), rejected: new Set() };
	}

	const all = new Set<string>();
	const rejected = new Set<string>();
	for (const row of (data ?? []) as Record<string, unknown>[]) {
		const key = suggestionSuppressionKey({
			kind: asString(row.kind) ?? '',
			operations: (row.operations as LoopOperation[] | null) ?? [],
			evidence_refs: (row.evidence_refs as ProjectSuggestionEvidenceRef[] | null) ?? null,
			title: asString(row.title)
		});
		if (!key) continue;
		all.add(key);
		if (asString(row.status) === 'rejected') rejected.add(key);
	}
	return { all, rejected };
}

/**
 * A decision card the owner answered "Keep as is" (or dismissed): its subject, as
 * `subject:type:id`, so the next audit does not ask about the same record again for the
 * 60-day lookback. Read from the structured preview only.
 */
export function declinedDecisionSubjectKey(preview: unknown): string | null {
	const record =
		preview && typeof preview === 'object' ? (preview as Record<string, unknown>) : null;
	if (!record?.decision || typeof record.decision !== 'object') return null;
	const about = record.audit_recommendation as Record<string, unknown> | undefined;
	const type = typeof about?.target_entity_type === 'string' ? about.target_entity_type : null;
	const id = typeof about?.target_entity_id === 'string' ? about.target_entity_id : null;
	return type && id ? `subject:${type}:${id}` : null;
}

/**
 * Changes the owner said no to lately (declined, or applied and then undone), as `tool>record`
 * keys, whatever kind of item proposed them. An audit never proposes one of these again, so a
 * change the owner turned down cannot come back and be applied without asking. A failed read
 * throws: the caller then saves no audit changes at all. Also holds the `subject:type:id` of
 * every decision card answered "Keep as is" (see declinedDecisionSubjectKey).
 */
export async function loadDeclinedChangeKeys(projectId: string): Promise<Set<string>> {
	const since = new Date(
		Date.now() - SUGGESTION_SUPPRESSION_LOOKBACK_DAYS * 24 * 60 * 60 * 1000
	).toISOString();
	const { data, error } = await supabase
		.from('project_suggestions')
		.select('operations, preview')
		.eq('project_id', projectId)
		.eq('status', 'rejected')
		.gte('updated_at', since)
		.limit(500);
	if (error) throw new Error(`Failed to load declined changes: ${error.message}`);
	const keys = new Set<string>();
	for (const row of (data ?? []) as Record<string, unknown>[]) {
		for (const key of auditChangeKeys(row.operations as LoopOperation[] | null)) keys.add(key);
		const subject = declinedDecisionSubjectKey(row.preview);
		if (subject) keys.add(subject);
	}
	return keys;
}
