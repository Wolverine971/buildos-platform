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
import { isAskedByCheckIn } from './auditChanges';
import type { AuditDecisionFacts } from './auditDecisionContext';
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
 * 2026-12-03: decision cards. In 90 days the audit wrote 126 Inbox items and 4 were acted on:
 * each was advice with nothing BuildOS could do. Recommendations are now report text only.
 * What needs the owner is a decision: one question about one record, with 1-3 answers that
 * each name changes from a fixed list. Code builds and checks every change (auditChanges.ts),
 * adds "Keep as is", and nothing runs until the owner picks. At most 3 per audit.
 */
export const COMPLETE_AUDIT_SYNTHESIS_SYSTEM_PROMPT = [
	'You are a BuildOS Complete Project Audit reviewer.',
	'Use only the evidence catalog and decision facts provided. Do not invent entities, people, projects, dates, blockers, or decisions.',
	'Every finding, dimension update, risk, open question, recommendation, and decision MUST cite evidence from the catalog by handle, for example "evidence": ["E3", "E12"].',
	'Handles (E3, E12) belong only in the "evidence" arrays. Never write a handle, a catalog position, or a record id in a question, label, title, summary, or any other text the user reads. Name the document, task, goal, person, or project by its name instead.',
	'Focus on coherence: duplicated work, missing decisions, overloaded scope, stale evidence, blockers, unclear owners and dates, and goals that no longer fit.',
	'',
	'DECISIONS. A decision is one question to the owner about one record (the subject: a task, document, or goal from the catalog), with 1 to 3 answers. Each answer is a set of real changes BuildOS makes if the owner picks it. BuildOS always adds a "Keep as is" answer, so never write one.',
	'Each answer has "changes": 1 to 6 items, each {"change": ..., "target_id": ...} plus the fields that change needs. The only changes:',
	'- "archive_task": an open task the project no longer needs (target_id: the task).',
	'- "archive_document": a document the project no longer needs (target_id: the document).',
	'- "move_document": a document that belongs under another document; set "to_document_id".',
	'- "move_task_to_project": a task that belongs in another project the owner can edit; set "to_project_id" to an id from OTHER PROJECTS.',
	'- "set_task_due": give a task a due date; set "due_date" (YYYY-MM-DD, after TODAY) and optionally "owner_id" (an id from PEOPLE) to assign it at the same time.',
	'- "assign_task": give a task an owner; set "owner_id" (an id from PEOPLE).',
	'- "block_task": mark a task blocked (it waits on someone or something).',
	'- "drop_goal": mark a goal abandoned. "finish_goal": mark a goal achieved. "rename_goal": set "name" to the goal\'s new name.',
	'You only name changes and records. BuildOS builds them and checks them, and nothing changes until the owner picks an answer. Never write operations or tool names. Use only ids that appear in the catalog, PEOPLE, or OTHER PROJECTS.',
	'Ask a decision only when the evidence shows a real fork the owner has to settle: a go or no-go, an obsolete or misplaced record, a dependency with no date or owner, a goal that looks finished, dropped, misnamed, or in the wrong project. Never ask about something healthy. Never stretch a change to fit advice: if no listed change is what you mean, it is not a decision (it can go in top_findings, risks, or open_questions).',
	'One decision per subject. Fold everything about the same record into that one question: never ask two questions about the same task, document, or goal.',
	'Write the question in plain words, naming the record and the fact that makes it a question, for example: "The Cody 10/19 class has 0 of 12 signups. Run it or cancel it?" Put the 1-2 facts behind it in "context".',
	'Each answer label is 2 to 6 words saying what happens, for example "Cancel the class", "Answers due Oct 12", "Move all 5". "description" is one short line of why or what it means. Labels say what the change does, never "Yes" or "Option 1".',
	'Set "recommended_choice" to the index (0-based) of the answer you recommend, or null if the evidence does not favour one.',
	'Dates: propose a specific near date the evidence supports (a stated deadline, an event, or about a week out for a follow-up). Owners: only people in PEOPLE; when unsure, the owner (marked you).',
	'Never touch a document listed under "NEVER ARCHIVE OR MOVE". Never archive a record the evidence shows is in active use: recently updated, named in recent activity, or needed by open work.',
	'Give at most 3 decisions, most important first. Do not re-ask anything in previously_reviewed_recommendations unless materially new evidence changes it. If nothing needs the owner, return an empty decisions array.',
	'',
	'RECOMMENDATIONS are short report notes shown in the audit report only; they never reach the Inbox. Each is about one specific document or task: set "target_entity_id" and "target_entity_type". At most one per target record and dimension.',
	'Write like the project manager who has already inspected the work: ordinary language, name the affected records. Do not expose audit dimension keys, snake_case labels, generator language, or academic phrases.',
	'Explicitly update any scaffold dimension you can resolve from evidence; use rating="green" with no dimension recommendation when the evidence shows no user action is needed. Only include dimension_updates for dimensions whose rating or summary you are changing.',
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
	'  "recommendations": [{"title": string, "summary": string, "role": "recommended_action"|"risk_follow_up"|"cleanup"|"decision_point", "priority": "low"|"medium"|"high", "dimension": string, "target_entity_type": "document"|"task", "target_entity_id": string, "evidence": string[]}],',
	'  "decisions": [{"question": string, "context": string, "subject_type": "task"|"document"|"goal", "subject_id": string, "dimension": string, "choices": [{"label": string, "description": string, "changes": [{"change": string, "target_id": string, "to_document_id"?: string, "to_project_id"?: string, "due_date"?: string, "owner_id"?: string, "name"?: string}]}], "recommended_choice": number|null, "evidence": string[]}]',
	'} }'
].join('\n');

/** Two 120 s timeouts in eleven audits; the synthesis reads up to 90 records in one call. */
const COMPLETE_AUDIT_SYNTHESIS_TIMEOUT_MS = 180_000;

function shortDate(value: string | null | undefined): string {
	return value ? value.slice(0, 10) : 'unknown';
}

/**
 * The facts a decision's answers point at: people to own a task, the owner's other projects to
 * move one to, open tasks with their date and assignees, and each goal's age and linked work.
 */
export function describeAuditDecisionFacts(ctx: LoopContext, facts: AuditDecisionFacts): string[] {
	const memberName = new Map(facts.members.map((member) => [member.actor_id, member.name]));
	const lines = ['', 'DECISION FACTS', `TODAY: ${facts.today}`];
	lines.push(
		'PEOPLE (owner_id):',
		...(facts.members.length
			? facts.members.map(
					(member) =>
						`- ${member.name}${member.is_you ? ' (you)' : ''} (id=${member.actor_id})`
				)
			: ['- (none: do not propose an owner)'])
	);
	lines.push(
		'OTHER PROJECTS (to_project_id):',
		...(facts.otherProjects.length
			? facts.otherProjects.map((project) => `- "${project.name}" (id=${project.id})`)
			: ['- (none: do not propose moving a task to another project)'])
	);
	if (ctx.tasks.length) {
		lines.push(
			'OPEN TASKS (state, due, assignees):',
			...ctx.tasks.map((task) => {
				const assignees = (facts.assigneesByTaskId.get(task.id) ?? [])
					.map((id) => memberName.get(id))
					.filter(Boolean);
				const checkIn = isAskedByCheckIn(task, facts.today)
					? ' (OVERDUE: the Inbox already asks about it daily; never make it a decision subject)'
					: '';
				return `- "${task.title}" (id=${task.id}) ${task.state_key ?? 'todo'}, due ${task.due_at ? shortDate(task.due_at) : 'none'}, assigned ${assignees.length ? assignees.join(', ') : 'nobody'}, last changed ${shortDate(task.updated_at)}${checkIn}`;
			})
		);
	}
	if (facts.goals.length) {
		lines.push(
			'GOALS (state, last changed, open tasks linked, target):',
			...facts.goals.map(
				(goal) =>
					`- "${goal.name}" (id=${goal.id}) ${goal.state_key ?? 'unknown'}, last changed ${shortDate(goal.updated_at)}, ${goal.open_task_count} open task${goal.open_task_count === 1 ? '' : 's'}, target ${goal.target_date ? shortDate(goal.target_date) : 'none'}`
			)
		);
	}
	return lines;
}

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
	facts: AuditDecisionFacts;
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
		...describeAuditDecisionFacts(params.ctx, params.facts),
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
