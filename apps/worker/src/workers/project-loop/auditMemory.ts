// apps/worker/src/workers/project-loop/auditMemory.ts
import type { TypedSupabaseClient } from '@buildos/supabase-client';
import { storedAuditRecommendationKey } from './auditRecommendations';
import { asString, parseDecisionFeedback } from './reviewValues';

export const COMPLETE_AUDIT_ACTIVITY_LOOKBACK_DAYS = 30;
const AUDIT_MEMORY_LOOKBACK_DAYS = 90;

export type AuditActivityRow = {
	entity_type: string | null;
	entity_id: string | null;
	action: string | null;
	created_at: string | null;
};

type AuditRecommendationDecision = {
	title: string;
	status: string;
	reason?: string | null;
	note?: string | null;
	decided_at?: string | null;
	/** Dimension + target record it was about; rows from before 2026-11-14 stored none. */
	key?: string | null;
};

type PriorAuditSummary = {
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

export async function loadAuditRecentActivity(
	supabase: TypedSupabaseClient,
	projectId: string
): Promise<AuditActivityRow[]> {
	const since = new Date(
		Date.now() - COMPLETE_AUDIT_ACTIVITY_LOOKBACK_DAYS * 24 * 60 * 60 * 1000
	).toISOString();
	const { data, error } = await supabase
		.from('onto_project_logs')
		.select('entity_type, entity_id, action, created_at')
		.eq('project_id', projectId)
		.gte('created_at', since)
		.order('created_at', { ascending: false })
		.limit(100);
	if (error) {
		console.warn(
			`[ProjectAudits] Failed to load recent activity for ${projectId}:`,
			error.message
		);
		return [];
	}
	return (data ?? []) as AuditActivityRow[];
}

export async function loadAuditMemory(
	supabase: TypedSupabaseClient,
	projectId: string
): Promise<AuditMemory> {
	const since = new Date(
		Date.now() - AUDIT_MEMORY_LOOKBACK_DAYS * 24 * 60 * 60 * 1000
	).toISOString();
	const [priorAuditsRes, priorRecommendationsRes, unresolvedRecommendationsRes, inboxRes] =
		await Promise.all([
			supabase
				.from('project_audits')
				.select(
					'id, status, delivery_confidence, summary, finished_at, created_at, unresolved_suggestion_count'
				)
				.eq('project_id', projectId)
				.in('status', ['ready', 'reviewed', 'superseded'])
				.order('created_at', { ascending: false })
				.limit(5),
			supabase
				.from('project_suggestions')
				.select('title, status, user_feedback, decided_at, updated_at, preview')
				.eq('project_id', projectId)
				.eq('kind', 'audit_recommendation')
				.in('status', ['addressed', 'rejected', 'applied'])
				.gte('updated_at', since)
				.order('updated_at', { ascending: false })
				.limit(40),
			supabase
				.from('project_suggestions')
				.select('id')
				.eq('project_id', projectId)
				.eq('kind', 'audit_recommendation')
				.in('status', ['pending', 'delegated', 'failed'])
				.limit(100),
			supabase
				.from('inbox_items')
				.select('id')
				.eq('project_id', projectId)
				.in('status', ['pending', 'deciding', 'blocked'])
				.limit(100)
		]);

	if (priorAuditsRes.error) {
		console.warn(
			`[ProjectAudits] Failed to load prior audit summaries for ${projectId}:`,
			priorAuditsRes.error.message
		);
	}
	if (priorRecommendationsRes.error) {
		console.warn(
			`[ProjectAudits] Failed to load prior audit recommendation decisions for ${projectId}:`,
			priorRecommendationsRes.error.message
		);
	}
	if (unresolvedRecommendationsRes.error) {
		console.warn(
			`[ProjectAudits] Failed to load unresolved audit recommendations for ${projectId}:`,
			unresolvedRecommendationsRes.error.message
		);
	}
	if (inboxRes.error) {
		console.warn(
			`[ProjectAudits] Failed to load open inbox count for ${projectId}:`,
			inboxRes.error.message
		);
	}

	const priorRecommendationDecisions = (
		(priorRecommendationsRes.error ? [] : (priorRecommendationsRes.data ?? [])) as Record<
			string,
			unknown
		>[]
	)
		.map((row): AuditRecommendationDecision | null => {
			const title = asString(row.title);
			const status = asString(row.status);
			if (!title || !status) return null;
			const feedback = parseDecisionFeedback(row.user_feedback);
			return {
				title,
				status,
				reason: feedback.reason,
				note: feedback.note,
				decided_at: asString(row.decided_at) ?? asString(row.updated_at),
				key: storedAuditRecommendationKey(row.preview)
			};
		})
		.filter((item): item is AuditRecommendationDecision => Boolean(item));

	return {
		priorAudits: (priorAuditsRes.error
			? []
			: (priorAuditsRes.data ?? [])) as PriorAuditSummary[],
		priorRecommendationDecisions,
		unresolvedAuditRecommendationCount: unresolvedRecommendationsRes.error
			? 0
			: (unresolvedRecommendationsRes.data ?? []).length,
		openInboxCount: inboxRes.error ? 0 : (inboxRes.data ?? []).length
	};
}
