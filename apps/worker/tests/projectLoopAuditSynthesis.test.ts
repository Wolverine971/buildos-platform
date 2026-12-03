// apps/worker/tests/projectLoopAuditSynthesis.test.ts
import { describe, expect, it, vi } from 'vitest';
import {
	PROJECT_AUDIT_DECISION_CHANGES,
	type ProjectAuditEvidenceRef
} from '@buildos/shared-types';
import { THINKING_LOG_TYPE_KEY } from '@buildos/shared-agent-ops/ontology/thinking-log';

vi.mock('../src/config/projectLoops', () => ({
	PROJECT_LOOPS_ENABLED: true
}));

vi.mock('../src/lib/supabase', () => ({
	supabase: {}
}));

vi.mock('../src/lib/posthog', () => ({
	captureWorkerEvent: vi.fn()
}));

vi.mock('../src/lib/errorLogger', () => ({
	logWorkerError: vi.fn()
}));

vi.mock('../src/lib/services/smart-llm-service', () => ({
	SmartLLMService: vi.fn()
}));

vi.mock('../src/workers/project-loop/auditEnqueue', () => ({
	processProjectAuditTriggerEvaluationJob: vi.fn(),
	queueProjectAuditFromWorker: vi.fn()
}));

import {
	COMPLETE_AUDIT_SYNTHESIS_SYSTEM_PROMPT,
	applyCompleteAuditSynthesis,
	buildAuditChildSuggestionDrafts,
	describeAuditChildSuggestions,
	describeAuditEvidenceCatalog,
	describeAuditScaffold,
	settleAuditChangeDrafts
} from '../src/workers/project-loop/projectLoopWorker';
import {
	auditChangeKeys,
	buildAuditDecision,
	buildDecisionChange,
	isAskedByCheckIn,
	describeChoice,
	formatDueDate
} from '../src/workers/project-loop/auditChanges';
import type { AuditDecisionFacts } from '../src/workers/project-loop/auditDecisionContext';
import { buildCompleteAuditEvidenceCatalog } from '../src/workers/project-loop/auditEvidence';
import { sanitizeAuditDecisions } from '../src/workers/project-loop/auditSynthesisResult';
import { describeAuditDecisionFacts } from '../src/workers/project-loop/completeAuditSynthesis';
import type { LoopContext } from '../src/workers/project-loop/generators';
import type { OpenReviewRow } from '../src/workers/project-loop/reviewRollupStore';
import { declinedDecisionSubjectKey } from '../src/workers/project-loop/reviewDecisions';

function basePacket() {
	const evidence: ProjectAuditEvidenceRef[] = [
		{
			entity_type: 'task',
			entity_id: 'task-1',
			label: 'Ship launch page',
			reason: 'Open launch work'
		},
		{
			entity_type: 'document',
			entity_id: 'doc-1',
			label: 'Launch plan',
			reason: 'Project plan'
		}
	];

	return {
		deliveryConfidence: 'yellow',
		projectThesis: 'Original thesis',
		summary: 'Deterministic summary',
		topFindings: [],
		topActions: [],
		changeSummary: {},
		dimensions: [
			{
				key: 'risk_decision_quality',
				name: 'Risk and decision quality',
				rating: 'unknown',
				summary: 'No dedicated risk register was loaded.',
				evidence_refs: [evidence[1]],
				recommendations: [
					'Add explicit risks, blockers, or decision points where they exist.'
				]
			}
		],
		risks: [],
		openQuestions: [],
		evidenceRefs: evidence,
		recommendations: []
	} as any;
}

function loopContext(overrides: Partial<LoopContext> = {}): LoopContext {
	const doc = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
		id,
		title,
		type_key: 'document.note',
		state_key: 'draft',
		description: null,
		updated_at: '2026-06-01T00:00:00.000Z',
		parent_id: null,
		content_chars: 400,
		...extra
	});
	return {
		projectId: 'project-1',
		projectName: 'Launch',
		projectDescription: 'Ship the launch.',
		goals: [{ id: 'goal-1', name: 'Launch on time', description: null }],
		documents: [
			doc('doc-1', 'Launch plan'),
			doc('doc-old', 'Old launch draft', { content_chars: 0 }),
			doc('doc-hub', 'Research'),
			doc('doc-child', 'Interview notes', { parent_id: 'doc-hub' }),
			doc('doc-grandchild', 'Interview 3', { parent_id: 'doc-child' }),
			doc('doc-start', 'START HERE'),
			doc('doc-log', 'Thinking log', { type_key: THINKING_LOG_TYPE_KEY })
		],
		startHereDocumentId: 'doc-start',
		docStructureSummary: '',
		tasks: [
			{
				id: 'task-1',
				title: 'Ship launch page',
				description: null,
				state_key: 'todo',
				updated_at: '2026-06-01T00:00:00.000Z'
			}
		],
		priorDecisions: [],
		...overrides
	};
}

function openRow(overrides: Partial<OpenReviewRow> = {}): OpenReviewRow {
	return {
		id: 'row-1',
		run_id: 'run-0',
		kind: 'doc_outdated',
		title: 'Archive "Old launch draft"',
		rationale: null,
		why_now: null,
		evidence_refs: [],
		operations: [],
		preview: null,
		reversible: true,
		lineage_id: null,
		rollup: null,
		created_at: '2026-11-30T00:00:00.000Z',
		updated_at: '2026-11-30T00:00:00.000Z',
		...overrides
	};
}

const YOU = 'a0000000-0000-4000-8000-000000000001';
const PHIL = 'a0000000-0000-4000-8000-000000000002';
const OTHER_PROJECT = 'b0000000-0000-4000-8000-000000000001';

function facts(overrides: Partial<AuditDecisionFacts> = {}): AuditDecisionFacts {
	return {
		members: [
			{ actor_id: YOU, name: 'Dana Reyes', is_you: true },
			{ actor_id: PHIL, name: 'Phil', is_you: false }
		],
		otherProjects: [{ id: OTHER_PROJECT, name: 'LA Industrial Services' }],
		goals: [
			{
				id: 'goal-1',
				name: 'Launch on time',
				state_key: 'draft',
				updated_at: '2025-12-31T00:00:00.000Z',
				target_date: null,
				open_task_count: 0
			}
		],
		assigneesByTaskId: new Map([['task-1', [PHIL]]]),
		today: '2026-10-06',
		...overrides
	};
}

function decisionPacket(decisions: Array<Record<string, unknown>>) {
	const packet = basePacket();
	packet.decisions = decisions.map((decision) => ({
		question: 'Run the launch or drop it?',
		context: 'Nobody has touched it since June.',
		subject_type: 'task',
		subject_id: 'task-1',
		dimension: 'risk_decision_quality',
		recommended_choice: 0,
		choices: [
			{
				label: 'Drop the launch task',
				description: null,
				changes: [{ change: 'archive_task', target_id: 'task-1' }]
			}
		],
		...decision
	}));
	return packet;
}

function plan(
	decisions: Array<Record<string, unknown>>,
	ctx = loopContext(),
	decisionFacts = facts()
) {
	return buildAuditChildSuggestionDrafts({
		auditId: 'audit-1',
		runId: 'run-1',
		projectId: 'project-1',
		packet: decisionPacket(decisions),
		ctx,
		facts: decisionFacts
	});
}

describe('applyCompleteAuditSynthesis', () => {
	it('keeps LLM audit additions only when they cite catalog evidence', () => {
		const packet = basePacket();
		const result = applyCompleteAuditSynthesis(
			packet,
			{
				delivery_confidence: 'red',
				project_thesis: 'Launch is under-scoped for current commitments.',
				summary: 'The audit found overloaded launch work and missing decisions.',
				top_findings: [
					{
						title: 'Launch work is overloaded',
						summary: 'The same launch task carries page shipping and planning risk.',
						dimension: 'execution_health',
						rating: 'red',
						evidence_refs: [
							{
								entity_type: 'task',
								entity_id: 'task-1',
								label: 'Ship launch page'
							}
						]
					},
					{
						title: 'Unsupported finding',
						summary: 'This cites something outside the catalog.',
						evidence_refs: [
							{
								entity_type: 'task',
								entity_id: 'missing-task',
								label: 'Missing task'
							}
						]
					}
				],
				dimension_updates: [
					{
						key: 'risk_decision_quality',
						rating: 'red',
						summary: 'Launch risk is present but decisions are not explicit.',
						recommendations: ['Name the launch go/no-go decision.'],
						evidence_refs: [
							{
								entity_type: 'document',
								entity_id: 'doc-1',
								label: 'Launch plan'
							}
						]
					}
				],
				risks: [
					{
						title: 'Launch decision gap',
						summary: 'The plan has launch work but no explicit go/no-go owner.',
						severity: 'high',
						dimension: 'risk_decision_quality',
						evidence_refs: [
							{
								entity_type: 'document',
								entity_id: 'doc-1',
								label: 'Launch plan'
							}
						]
					}
				],
				recommendations: [
					{
						title: 'Define the launch go/no-go decision',
						summary: 'Create one clear decision point before more execution work.',
						role: 'decision_point',
						priority: 'high',
						dimension: 'risk_decision_quality',
						evidence_refs: [
							{
								entity_type: 'document',
								entity_id: 'doc-1',
								label: 'Launch plan'
							}
						]
					}
				]
			},
			packet.evidenceRefs
		);

		expect(result.deliveryConfidence).toBe('red');
		expect(result.summary).toContain('overloaded launch work');
		expect(result.topFindings).toHaveLength(1);
		expect(result.risks).toHaveLength(1);
		expect(result.recommendations[0]).toMatchObject({
			title: 'Define the launch go/no-go decision',
			priority: 'high',
			role: 'decision_point'
		});
		expect(result.dimensions[0]).toMatchObject({
			rating: 'red',
			summary: 'Launch risk is present but decisions are not explicit.',
			recommendations: ['Name the launch go/no-go decision.']
		});
		expect(result.changeSummary).toMatchObject({
			synthesis_model: 'llm-audit-synthesis-v1',
			finding_count: 1,
			risk_count: 1,
			recommendation_count: 1
		});
	});

	it('ignores the whole synthesis when no structured item has valid evidence', () => {
		const packet = basePacket();
		const result = applyCompleteAuditSynthesis(
			packet,
			{
				delivery_confidence: 'red',
				summary: 'Unsupported summary should not replace the deterministic packet.',
				recommendations: [
					{
						title: 'Unsupported recommendation',
						summary: 'No matching evidence.',
						evidence_refs: [
							{
								entity_type: 'external',
								entity_id: 'missing',
								label: 'Missing evidence'
							}
						]
					}
				]
			},
			packet.evidenceRefs
		);

		expect(result).toBe(packet);
	});

	it('promotes a grounded dimension recommendation into an actionable audit recommendation', () => {
		const packet = basePacket();
		const result = applyCompleteAuditSynthesis(
			packet,
			{
				dimension_updates: [
					{
						key: 'risk_decision_quality',
						rating: 'red',
						summary: 'The launch plan does not name a go/no-go owner.',
						recommendations: ['Choose the launch go/no-go owner.'],
						evidence_refs: [
							{
								entity_type: 'document',
								entity_id: 'doc-1',
								label: 'Launch plan'
							}
						]
					}
				]
			},
			packet.evidenceRefs
		);

		expect(result.recommendations[0]).toMatchObject({
			title: 'Choose the launch go/no-go owner.',
			summary: 'The launch plan does not name a go/no-go owner.',
			role: 'decision_point',
			priority: 'high',
			dimension: 'risk_decision_quality'
		});
		expect(result.changeSummary).toMatchObject({
			recommendation_count: 0,
			derived_recommendation_count: 1,
			actionable_recommendation_count: 1
		});
	});

	it('turns a grounded open question into the decisional fallback when no action exists', () => {
		const packet = basePacket();
		packet.dimensions[0].recommendations = [];
		const result = applyCompleteAuditSynthesis(
			packet,
			{
				open_questions: [
					{
						question: 'Should the launch wait until the page task is complete?',
						dimension: 'execution_health',
						evidence_refs: [
							{
								entity_type: 'task',
								entity_id: 'task-1',
								label: 'Ship launch page'
							}
						]
					}
				]
			},
			packet.evidenceRefs
		);

		expect(result.recommendations).toEqual([
			expect.objectContaining({
				title: 'Should the launch wait until the page task is complete?',
				role: 'decision_point',
				priority: 'medium',
				dimension: 'execution_health'
			})
		]);
	});

	it('clears a deterministic recommendation when grounded synthesis resolves it green', () => {
		const packet = basePacket();
		packet.recommendations = [
			{
				title: 'Name the launch decision.',
				summary: 'No decision was visible in the deterministic scaffold.',
				role: 'decision_point',
				priority: 'low',
				dimension: 'risk_decision_quality',
				evidence_refs: [packet.evidenceRefs[1]]
			}
		];

		const result = applyCompleteAuditSynthesis(
			packet,
			{
				dimension_updates: [
					{
						key: 'risk_decision_quality',
						rating: 'green',
						summary: 'The launch plan names the go/no-go owner and criteria.',
						evidence_refs: [
							{
								entity_type: 'document',
								entity_id: 'doc-1',
								label: 'Launch plan'
							}
						]
					}
				]
			},
			packet.evidenceRefs
		);

		expect(result.dimensions[0]).toMatchObject({
			rating: 'green',
			summary: 'The launch plan names the go/no-go owner and criteria.'
		});
		expect(result.dimensions[0].recommendations).toBeUndefined();
		expect(result.recommendations).toEqual([]);
		expect(result.topActions).toEqual([]);
		expect(result.changeSummary).toMatchObject({
			actionable_recommendation_count: 0,
			cleared_deterministic_recommendation_count: 1
		});
	});

	it('resolves evidence cited by catalog handle, and by the bare number older prompts used', () => {
		const packet = basePacket();
		const result = applyCompleteAuditSynthesis(
			packet,
			{
				recommendations: [
					{
						title: 'Decide which launch page ships first',
						summary: 'Recommend the launch page; the plan already names it.',
						role: 'decision_point',
						priority: 'high',
						dimension: 'execution_health',
						target_entity_type: 'document',
						target_entity_id: 'doc-1',
						evidence: ['E2', 1, 'E2', 'E99']
					}
				]
			},
			packet.evidenceRefs
		);
		const recommendation = result.recommendations.find(
			(item: { title: string }) => item.title === 'Decide which launch page ships first'
		);
		expect(
			(recommendation?.evidence_refs ?? []).map(
				(ref: { entity_id?: string }) => ref.entity_id
			)
		).toEqual(['doc-1', 'task-1']);
	});
});

const titles = (items: Array<{ title: string }>) => items.map((item) => item.title);

describe('audit recommendations point at one real record (F2)', () => {
	it('drops recommendations without a target record and resolves a target named by handle', () => {
		const packet = basePacket();
		const result = applyCompleteAuditSynthesis(
			packet,
			{
				recommendations: [
					{
						title: 'Create a risk register for the project',
						summary: 'Recommend a register; the project names no risks.',
						dimension: 'risk_decision_quality',
						evidence: ['E1', 'E2']
					},
					{
						title: 'Decide whether the launch page ships before the plan is final',
						summary: 'Recommend shipping it first; the plan already depends on it.',
						role: 'decision_point',
						priority: 'high',
						dimension: 'execution_health',
						target_entity_type: 'task',
						target_entity_id: 'E1',
						evidence: ['E2']
					},
					{
						title: 'Assign owners to every external dependency',
						summary: 'Recommend owners for each dependency.',
						dimension: 'dependency_readiness',
						target_entity_id: 'not-a-record',
						evidence: ['E1', 'E2']
					}
				]
			},
			packet.evidenceRefs
		);

		expect(titles(result.recommendations)).toEqual([
			'Decide whether the launch page ships before the plan is final'
		]);
		expect(result.recommendations[0]).toMatchObject({
			target_entity_type: 'task',
			target_entity_id: 'task-1'
		});
		// The target is added to the evidence so the light review can close it with the record.
		expect(
			(result.recommendations[0].evidence_refs ?? []).map(
				(ref: { entity_id?: string }) => ref.entity_id
			)
		).toEqual(['task-1', 'doc-1']);
		expect(result.changeSummary).toMatchObject({
			recommendation_count: 3,
			actionable_recommendation_count: 1
		});
	});

	it('keeps always-unknown dimensions, their questions and untargeted recommendations out of the prompt', () => {
		const packet = basePacket();
		packet.dimensions = [
			packet.dimensions[0],
			{
				key: 'dependency_readiness',
				name: 'Dependency readiness',
				rating: 'unknown',
				summary: 'The available project evidence does not name external owners.',
				evidence_refs: [],
				recommendations: []
			},
			{
				key: 'execution_health',
				name: 'Execution health',
				rating: 'yellow',
				summary: 'The launch page task is open past its window.',
				evidence_refs: [packet.evidenceRefs[0]],
				recommendations: ['Finish the launch page.']
			}
		];
		packet.openQuestions = [
			{ dimension: 'risk_decision_quality', question: 'Who owns the launch decision?' },
			{ dimension: 'dependency_readiness', question: 'Who owns each handoff?' },
			{ dimension: 'execution_health', question: 'Is the launch page still first?' }
		];
		packet.topFindings = [
			{ dimension: 'risk_decision_quality', rating: 'unknown', title: 'Risk', summary: 'x' },
			{ dimension: 'execution_health', rating: 'yellow', title: 'Execution', summary: 'y' }
		];
		packet.recommendations = [
			{
				title: 'Decide which stale documents to refresh and which to archive.',
				summary: 'Several documents look stale.',
				dimension: 'evidence_freshness',
				evidence_refs: packet.evidenceRefs
			},
			{
				title: 'Finish the launch page.',
				summary: 'The launch page task is open past its window.',
				dimension: 'execution_health',
				evidence_refs: [packet.evidenceRefs[0]]
			}
		];

		const scaffold = JSON.parse(describeAuditScaffold(packet));

		expect(scaffold.dimensions.map((dimension: { key: string }) => dimension.key)).toEqual([
			'execution_health'
		]);
		expect(scaffold.dimensions[0].recommendations).toBeUndefined();
		expect(
			scaffold.open_questions.map((question: { question: string }) => question.question)
		).toEqual(['Is the launch page still first?']);
		expect(scaffold.top_findings).toHaveLength(1);
		expect(scaffold.recommendations).toEqual([
			expect.objectContaining({
				title: 'Finish the launch page.',
				target_entity_type: 'task',
				target_entity_id: 'task-1'
			})
		]);
	});

	it('no longer tells the model to mirror questions or gaps as recommendations', () => {
		expect(COMPLETE_AUDIT_SYNTHESIS_SYSTEM_PROMPT).not.toContain('mirror it as a top-level');
		expect(COMPLETE_AUDIT_SYNTHESIS_SYSTEM_PROMPT).not.toContain(
			'pair it with a decision_point'
		);
		expect(COMPLETE_AUDIT_SYNTHESIS_SYSTEM_PROMPT).toContain('target_entity_id');
	});

	it('asks decisions with answers from a fixed list, and keeps recommendations as report text', () => {
		const prompt = COMPLETE_AUDIT_SYNTHESIS_SYSTEM_PROMPT;
		expect(prompt).not.toContain('Do not create mutation operations');
		expect(prompt).not.toContain('review follow-ups');
		expect(prompt).not.toContain('"owner_must_decide"');
		expect(prompt).toContain('"decisions": [{"question": string');
		expect(prompt).toContain('"recommended_choice": number|null');
		expect(prompt).toContain('BuildOS always adds a "Keep as is" answer');
		expect(prompt).toContain('One decision per subject');
		expect(prompt).toContain('Give at most 3 decisions');
		expect(prompt).toContain('they never reach the Inbox');
		expect(prompt).toContain('Never archive a record the evidence shows is in active use');
		expect(prompt).toContain('previously_reviewed_recommendations');
		expect(prompt).not.toContain('\u2014');
	});
});

describe('one recommendation per dimension and record (F3)', () => {
	it('ignores dimension-update copies when explicit recommendations exist', () => {
		const packet = basePacket();
		const result = applyCompleteAuditSynthesis(
			packet,
			{
				dimension_updates: [
					{
						key: 'execution_health',
						rating: 'red',
						summary: 'The launch page task has stalled.',
						recommendations: ['Unblock the launch page task.'],
						evidence: ['E1']
					}
				],
				recommendations: [
					{
						title: 'Decide who finishes the launch page this week',
						summary: 'Recommend finishing it before launch prep continues.',
						role: 'decision_point',
						priority: 'high',
						dimension: 'execution_health',
						target_entity_type: 'task',
						target_entity_id: 'task-1',
						evidence: ['E1']
					},
					{
						title: 'Assign an owner to the launch page task',
						summary: 'Recommend one owner for the launch page.',
						priority: 'medium',
						dimension: 'execution_health',
						target_entity_type: 'task',
						target_entity_id: 'task-1',
						evidence: ['E1']
					}
				]
			},
			packet.evidenceRefs
		);

		expect(titles(result.recommendations)).toEqual([
			'Decide who finishes the launch page this week'
		]);
	});

	it('drops a recommendation the user already decided, however it is reworded', () => {
		const packet = basePacket();
		packet.reviewedRecommendations = [
			// Rejected after 2026-11-14: matched on dimension + record.
			{ title: 'Review the launch page task', key: 'execution_health:task-1' },
			// Rejected before keys were stored: only its exact title can match.
			{ title: 'Update the launch plan.', key: null }
		];
		const result = applyCompleteAuditSynthesis(
			packet,
			{
				recommendations: [
					{
						title: 'Decide whether to finish the launch page this week',
						summary: 'Recommend finishing it first.',
						dimension: 'execution_health',
						target_entity_id: 'task-1',
						evidence: ['E1']
					},
					{
						title: 'Update the launch plan',
						summary: 'Recommend updating the plan.',
						dimension: 'documentation_quality',
						target_entity_id: 'doc-1',
						evidence: ['E2']
					},
					{
						title: 'Retire the launch page task once the plan ships',
						summary: 'Recommend closing it after launch.',
						dimension: 'plan_integrity',
						target_entity_id: 'task-1',
						evidence: ['E1']
					}
				]
			},
			packet.evidenceRefs
		);

		// Same record, different dimension: a different recommendation, so it stays.
		expect(titles(result.recommendations)).toEqual([
			'Retire the launch page task once the plan ships'
		]);
	});
});

describe('evidence handles never reach the user (F4)', () => {
	it('lists the catalog by handle', () => {
		const packet = basePacket();
		expect(describeAuditEvidenceCatalog(packet.evidenceRefs).split('\n')).toEqual([
			'E1 task id=task-1: "Ship launch page" — Open launch work',
			'E2 document id=doc-1: "Launch plan" — Project plan'
		]);
		expect(COMPLETE_AUDIT_SYNTHESIS_SYSTEM_PROMPT).toContain('Never write a handle');
	});

	it('scrubs handles out of titles and prose, and leaves unknown ones as written', () => {
		const packet = basePacket();
		const result = applyCompleteAuditSynthesis(
			packet,
			{
				summary: 'Launch is close; see E1 and E9.',
				recommendations: [
					{
						title: 'Finish the launch page task (E1)',
						summary: 'E2 already names E1 as the first launch step.',
						dimension: 'execution_health',
						target_entity_id: 'task-1',
						evidence: ['E1', 'E2']
					}
				]
			},
			packet.evidenceRefs
		);

		expect(result.summary).toBe('Launch is close; see "Ship launch page" and E9.');
		expect(result.recommendations[0]).toMatchObject({
			title: 'Finish the launch page task',
			summary: '"Launch plan" already names "Ship launch page" as the first launch step.'
		});
	});
});

const T1 = 'c0000000-0000-4000-8000-000000000001';
const T2 = 'c0000000-0000-4000-8000-000000000002';
const G1 = 'd0000000-0000-4000-8000-000000000001';

describe('the audit asks decisions (2026-12-03)', () => {
	const catalog: ProjectAuditEvidenceRef[] = [
		{ entity_type: 'task', entity_id: T1, label: 'Cody 10/19 class', reason: 'Open task' }
	];

	it('reads a question, its subject and answers from the structured fields only', () => {
		const [decision, ...rest] = sanitizeAuditDecisions(
			[
				{
					question: 'The Cody 10/19 class has 0 of 12 signups. Run it or cancel it?',
					context: 'The task is still a draft.',
					subject_type: 'task',
					subject_id: T1,
					dimension: 'risk_decision_quality',
					recommended_choice: 1,
					evidence: ['E1'],
					choices: [
						{
							label: 'Decide by Oct 12',
							description: 'One more week.',
							changes: [
								{
									change: 'set_task_due',
									target_id: T1,
									due_date: '2026-10-12',
									owner_id: YOU,
									// Fields another change uses are not kept.
									to_project_id: OTHER_PROJECT,
									name: 'ignored'
								}
							]
						},
						{
							label: 'Cancel the class',
							description: null,
							changes: [{ change: 'archive_task', target_id: T1 }]
						}
					]
				}
			],
			catalog
		);
		expect(rest).toEqual([]);
		expect(decision).toMatchObject({
			question: 'The Cody 10/19 class has 0 of 12 signups. Run it or cancel it?',
			subject_type: 'task',
			subject_id: T1,
			recommended_choice: 1,
			choices: [
				{
					label: 'Decide by Oct 12',
					changes: [
						{
							change: 'set_task_due',
							target_id: T1,
							due_date: '2026-10-12',
							owner_id: YOU
						}
					]
				},
				{ label: 'Cancel the class', changes: [{ change: 'archive_task', target_id: T1 }] }
			]
		});
		expect(decision!.choices[0]!.changes[0]).not.toHaveProperty('to_project_id');
		expect(decision!.choices[0]!.changes[0]).not.toHaveProperty('name');
	});

	it('drops an answer with any malformed change, and a question with no answer left', () => {
		const decisions = sanitizeAuditDecisions(
			[
				{
					question: 'Keep this task?',
					subject_type: 'task',
					subject_id: T1,
					recommended_choice: 1,
					choices: [
						{
							label: 'Move all 2',
							changes: [
								{
									change: 'move_task_to_project',
									target_id: T1,
									to_project_id: OTHER_PROJECT
								},
								{ change: 'delete_task', target_id: T2 }
							]
						},
						{ label: 'Drop it', changes: [{ change: 'archive_task', target_id: T1 }] }
					]
				},
				{
					question: 'Not an id',
					subject_type: 'task',
					subject_id: 'task-1',
					choices: [
						{ label: 'Drop it', changes: [{ change: 'archive_task', target_id: T1 }] }
					]
				},
				{
					question: 'Advice only',
					subject_type: 'goal',
					subject_id: G1,
					choices: [{ label: 'Think about it', changes: [] }]
				}
			],
			catalog
		);
		expect(decisions).toHaveLength(1);
		expect(decisions[0]!.choices.map((choice) => choice.label)).toEqual(['Drop it']);
		// The recommended answer is found again after the one before it was dropped.
		expect(decisions[0]!.recommended_choice).toBe(0);
	});

	it('asks one question per subject and at most three per audit', () => {
		const ask = (subjectId: string, question: string) => ({
			question,
			subject_type: 'task',
			subject_id: subjectId,
			choices: [
				{ label: 'Drop it', changes: [{ change: 'archive_task', target_id: subjectId }] }
			]
		});
		const ids = [
			T1,
			T2,
			'c0000000-0000-4000-8000-000000000003',
			'c0000000-0000-4000-8000-000000000004'
		];
		const decisions = sanitizeAuditDecisions(
			[
				ask(T1, 'First'),
				ask(T1, 'Same task again'),
				...ids.slice(1).map((id) => ask(id, id))
			],
			catalog
		);
		expect(decisions.map((decision) => decision.question)).toEqual(['First', T2, ids[2]]);
	});

	it('carries decisions through the synthesis', () => {
		const packet = basePacket();
		const result = applyCompleteAuditSynthesis(
			packet,
			{
				summary: 'One fork.',
				decisions: [
					{
						question: 'Drop the launch task?',
						subject_type: 'task',
						subject_id: T1,
						choices: [
							{
								label: 'Drop it',
								changes: [{ change: 'archive_task', target_id: T1 }]
							}
						]
					}
				]
			},
			packet.evidenceRefs
		);
		expect(result.decisions).toHaveLength(1);
		expect(result.changeSummary).toMatchObject({ decision_count: 1 });
	});
});

describe('code builds every answer, never the model', () => {
	const ctx = () =>
		loopContext({
			sharedFolderDocumentId: 'doc-hub',
			tasks: [
				{
					id: 'task-1',
					title: 'Ship launch page',
					description: null,
					state_key: 'todo',
					due_at: null,
					updated_at: '2026-06-01T00:00:00.000Z'
				},
				{
					id: 'task-2',
					title: 'Order shirts',
					description: null,
					state_key: 'todo',
					updated_at: '2026-06-01T00:00:00.000Z'
				}
			]
		});

	it('sets a due date at noon UTC and assigns the owner, saying who it replaces', () => {
		const result = buildDecisionChange(
			{ change: 'set_task_due', target_id: 'task-1', due_date: '2026-10-12', owner_id: YOU },
			ctx(),
			facts()
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.built.operation).toMatchObject({
			tool: 'update_onto_task',
			args: {
				task_id: 'task-1',
				due_at: '2026-10-12T12:00:00.000Z',
				assignee_actor_ids: [YOU]
			}
		});
		expect(result.built.undo).toEqual([
			{
				tool: 'update_onto_task',
				args: {
					project_id: 'project-1',
					task_id: 'task-1',
					due_at: null,
					assignee_actor_ids: [PHIL]
				}
			}
		]);
		expect(result.built.line).toBe(
			'Sets "Ship launch page" due Oct 12 and assigns it to Dana Reyes instead of Phil.'
		);
	});

	it('refuses a date in the past, an impossible date, and an owner not on the project', () => {
		const build = (change: Record<string, unknown>) =>
			buildDecisionChange({ target_id: 'task-1', ...change } as never, ctx(), facts());
		expect(build({ change: 'set_task_due', due_date: '2026-10-01' })).toEqual({
			ok: false,
			reason: 'date_in_past'
		});
		expect(build({ change: 'set_task_due', due_date: '2026-02-31' })).toEqual({
			ok: false,
			reason: 'invalid_date'
		});
		expect(build({ change: 'assign_task', owner_id: OTHER_PROJECT })).toEqual({
			ok: false,
			reason: 'unknown_owner'
		});
		expect(build({ change: 'assign_task', owner_id: PHIL })).toEqual({
			ok: false,
			reason: 'already_assigned'
		});
	});

	it("moves a task only to one of the owner's other projects, with the move back as undo", () => {
		const moved = buildDecisionChange(
			{ change: 'move_task_to_project', target_id: 'task-2', to_project_id: OTHER_PROJECT },
			ctx(),
			facts()
		);
		expect(moved.ok && moved.built.operation).toMatchObject({
			tool: 'move_onto_task_to_project',
			args: {
				project_id: 'project-1',
				task_id: 'task-2',
				destination_project_id: OTHER_PROJECT
			}
		});
		expect(moved.ok && moved.built.undo[0]!.args).toEqual({
			project_id: OTHER_PROJECT,
			task_id: 'task-2',
			destination_project_id: 'project-1'
		});
		expect(
			buildDecisionChange(
				{ change: 'move_task_to_project', target_id: 'task-2', to_project_id: YOU },
				ctx(),
				facts()
			)
		).toEqual({ ok: false, reason: 'unknown_project' });
	});

	it('drops, finishes and renames a goal, each with the old value as undo', () => {
		const dropped = buildDecisionChange(
			{ change: 'drop_goal', target_id: 'goal-1' },
			ctx(),
			facts()
		);
		expect(dropped.ok && dropped.built.operation.args).toEqual({
			project_id: 'project-1',
			goal_id: 'goal-1',
			state_key: 'abandoned'
		});
		expect(dropped.ok && dropped.built.undo[0]!.args).toEqual({
			project_id: 'project-1',
			goal_id: 'goal-1',
			state_key: 'draft'
		});
		expect(dropped.ok && dropped.built.line).toBe('Marks the goal "Launch on time" abandoned.');
		const renamed = buildDecisionChange(
			{ change: 'rename_goal', target_id: 'goal-1', name: '  Launch  by spring ' },
			ctx(),
			facts()
		);
		expect(renamed.ok && renamed.built.operation.args).toEqual({
			project_id: 'project-1',
			goal_id: 'goal-1',
			name: 'Launch by spring'
		});
		expect(
			buildDecisionChange({ change: 'finish_goal', target_id: 'nope' }, ctx(), facts())
		).toEqual({
			ok: false,
			reason: 'unknown_goal'
		});
	});

	it('never archives or moves the START HERE, the thinking log or the shared folder', () => {
		for (const target of ['doc-start', 'doc-log', 'doc-hub']) {
			const result = buildDecisionChange(
				{ change: 'archive_document', target_id: target },
				ctx(),
				facts()
			);
			expect(result.ok).toBe(false);
		}
		expect(
			buildDecisionChange(
				{ change: 'move_document', target_id: 'doc-hub', to_document_id: 'doc-1' },
				ctx(),
				facts()
			)
		).toEqual({ ok: false, reason: 'protected' });
	});

	it('marks a task blocked with its old state as undo', () => {
		const result = buildDecisionChange(
			{ change: 'block_task', target_id: 'task-2' },
			ctx(),
			facts()
		);
		expect(result.ok && result.built.operation.args).toEqual({
			project_id: 'project-1',
			task_id: 'task-2',
			state_key: 'blocked'
		});
		expect(result.ok && result.built.undo[0]!.args).toEqual({
			project_id: 'project-1',
			task_id: 'task-2',
			state_key: 'todo'
		});
	});

	// The answer check refuses any change that does not name the project it runs in
	// (OPERATION_PROJECT_MISMATCH). Found live 2026-12-03: date, block and goal answers left it
	// out and every one of them was dropped before reaching the Inbox.
	it('every kind of change names the project, so the answer check can accept it', () => {
		const changes = [
			{ change: 'archive_task', target_id: 'task-1' },
			{ change: 'archive_document', target_id: 'doc-1' },
			{ change: 'move_document', target_id: 'doc-old', to_document_id: 'doc-1' },
			{ change: 'move_task_to_project', target_id: 'task-1', to_project_id: OTHER_PROJECT },
			{ change: 'set_task_due', target_id: 'task-1', due_date: '2026-10-12' },
			{ change: 'assign_task', target_id: 'task-2', owner_id: PHIL },
			{ change: 'block_task', target_id: 'task-2' },
			{ change: 'drop_goal', target_id: 'goal-1' },
			{ change: 'finish_goal', target_id: 'goal-1' },
			{ change: 'rename_goal', target_id: 'goal-1', name: 'Launch by spring' }
		];
		const kinds = new Set(changes.map((change) => change.change));
		expect([...kinds].sort()).toEqual([...PROJECT_AUDIT_DECISION_CHANGES].sort());
		for (const change of changes) {
			const result = buildDecisionChange(change as never, ctx(), facts());
			expect(result.ok, change.change).toBe(true);
			if (!result.ok) continue;
			expect(result.built.operation.args?.project_id, change.change).toBe('project-1');
			for (const undo of result.built.undo) {
				// A move's undo runs from the project the task landed in.
				expect(undo.args?.project_id, `${change.change} undo`).toBe(
					change.change === 'move_task_to_project' ? OTHER_PROJECT : 'project-1'
				);
			}
		}
	});

	it('drops an answer whole when any change fails, adds Keep as is, and keeps the pick', () => {
		const result = buildAuditDecision(
			{
				question: 'Ship it or drop it?',
				context: null,
				subject_type: 'task',
				subject_id: 'task-1',
				recommended_choice: 2,
				choices: [
					{
						label: 'Move both',
						description: null,
						changes: [
							{
								change: 'move_task_to_project',
								target_id: 'task-1',
								to_project_id: OTHER_PROJECT
							},
							{
								change: 'move_task_to_project',
								target_id: 'task-404',
								to_project_id: OTHER_PROJECT
							}
						]
					},
					{
						label: 'Due Friday',
						description: null,
						changes: [
							{ change: 'set_task_due', target_id: 'task-1', due_date: '2026-10-09' }
						]
					},
					{
						label: 'Drop it',
						description: null,
						changes: [{ change: 'archive_task', target_id: 'task-1' }]
					}
				]
			},
			ctx(),
			facts()
		);
		expect(result.kind).toBe('built');
		if (result.kind !== 'built') return;
		const { decision } = result.built;
		expect(decision.choices.map((choice) => [choice.id, choice.label])).toEqual([
			['c1', 'Due Friday'],
			['c2', 'Drop it'],
			['keep', 'Keep as is']
		]);
		expect(decision.recommended_choice_id).toBe('c2');
		expect(decision.choices[2]).toMatchObject({ keep: true, operations: [] });
		expect(result.built.droppedChoices).toEqual(['unknown_task']);
		expect(result.built.riskTier).toBe(2);
		expect(result.built.subjectKey).toBe('task:task-1');
	});

	it('rejects a question about a record the audit was not shown, or with no answer left', () => {
		const ask = (subjectId: string, target: string) =>
			buildAuditDecision(
				{
					question: 'Drop it?',
					context: null,
					subject_type: 'task',
					subject_id: subjectId,
					recommended_choice: null,
					choices: [
						{
							label: 'Drop it',
							description: null,
							changes: [{ change: 'archive_task', target_id: target }]
						}
					]
				},
				ctx(),
				facts()
			);
		expect(ask('task-404', 'task-1')).toEqual({ kind: 'rejected', reason: 'unknown_subject' });
		expect(ask('task-1', 'task-404')).toEqual({ kind: 'rejected', reason: 'unknown_task' });
	});

	it('says what an answer does in one line, grouping changes of a kind', () => {
		const moves = ['task-1', 'task-2'].map((id) => {
			const result = buildDecisionChange(
				{ change: 'move_task_to_project', target_id: id, to_project_id: OTHER_PROJECT },
				ctx(),
				facts()
			);
			if (!result.ok) throw new Error(result.reason);
			return result.built;
		});
		expect(describeChoice(moves)).toBe(
			'Moves 2 tasks to LA Industrial Services ("Ship launch page", "Order shirts").'
		);
		expect(describeChoice([moves[0]!])).toBe(
			'Moves the task "Ship launch page" to LA Industrial Services.'
		);
		expect(formatDueDate('2027-01-04', '2026-10-06')).toBe('Jan 4, 2027');
	});

	it('keys every change by tool and record, goals included', () => {
		expect(
			auditChangeKeys([
				{ tool: 'update_onto_goal', args: { goal_id: 'goal-1', state_key: 'abandoned' } },
				{ tool: 'archive_onto_task', args: { task_id: 'task-1' } }
			])
		).toEqual(['update_onto_goal>goal-1', 'archive_onto_task>task-1']);
	});
});

describe('a decision becomes one Inbox card that nothing applies on its own', () => {
	it('stores the answers on the preview and no operations on the row', () => {
		const result = plan([{}]);
		expect(result.drafts).toHaveLength(1);
		const row = result.drafts[0]!.row;
		expect(row).toMatchObject({
			kind: 'audit_recommendation',
			title: 'Run the launch or drop it?',
			operations: [],
			undo_operations: [],
			status: 'pending'
		});
		expect(row.preview).toMatchObject({
			owner_must_decide: true,
			decision: {
				question: 'Run the launch or drop it?',
				recommended_choice_id: 'c1',
				choices: [
					{
						id: 'c1',
						label: 'Drop the launch task',
						does: 'Archives the task "Ship launch page".'
					},
					{ id: 'keep', keep: true }
				]
			},
			audit_recommendation: { target_entity_type: 'task', target_entity_id: 'task-1' }
		});
		expect(result.drafts[0]!.changeKeys).toEqual(['archive_onto_task>task-1']);
		expect(result.drafts[0]!.role).toBe('decision_point');
	});

	it('drops and counts a decision that cannot be built, and a second one about the same record', () => {
		const result = plan([
			{},
			{ question: 'Same task, other words' },
			{
				question: 'Unknown task',
				subject_id: 'task-404',
				choices: [
					{
						label: 'Drop',
						description: null,
						changes: [{ change: 'archive_task', target_id: 'task-404' }]
					}
				]
			}
		]);
		expect(result.drafts.map((draft) => draft.row.title)).toEqual([
			'Run the launch or drop it?'
		]);
		expect(result.dropped).toEqual({ duplicate: 1, unknown_subject: 1 });
	});

	it('counts recommendations as report text, never as Inbox items', () => {
		const result = plan([]);
		expect(result.drafts).toEqual([]);
		expect(
			describeAuditChildSuggestions({
				generatedCount: 0,
				unresolvedCount: 0,
				adviceOnlyCount: 2
			})
		).toBe('Audit decisions: 0 saved, 2 recommendations left in the report, none dropped');
	});
});

describe('the audit and the nightly review do not both ask', () => {
	const draft = () => plan([{}]).drafts[0]!;
	const decisionRow = (overrides: Partial<OpenReviewRow> = {}) =>
		openRow({
			id: 'row-audit',
			kind: 'audit_recommendation',
			title: 'Older question',
			preview: {
				decision: { question: 'Older question', choices: [], recommended_choice_id: null },
				audit_recommendation: { target_entity_type: 'task', target_entity_id: 'task-1' }
			},
			...overrides
		});

	it('skips a card when another open item already proposes a change to one of its records', () => {
		const settled = settleAuditChangeDrafts({
			drafts: [draft()],
			openRows: [
				openRow({
					kind: 'task_conflict',
					operations: [{ tool: 'archive_onto_task', args: { task_id: 'task-1' } }]
				})
			],
			declinedChangeKeys: new Set()
		});
		expect(settled.fresh).toEqual([]);
		expect(settled.dropped).toEqual({ already_proposed: 1 });
	});

	it('never raises a change the owner already turned down', () => {
		const settled = settleAuditChangeDrafts({
			drafts: [draft()],
			openRows: [],
			declinedChangeKeys: new Set(['archive_onto_task>task-1'])
		});
		expect(settled.dropped).toEqual({ declined_before: 1 });
	});

	it('does not ask again about a record the owner answered "Keep as is" on', () => {
		const settled = settleAuditChangeDrafts({
			drafts: [draft()],
			openRows: [],
			declinedChangeKeys: new Set(['subject:task:task-1'])
		});
		expect(settled.fresh).toEqual([]);
		expect(settled.dropped).toEqual({ declined_before: 1 });
		expect(
			declinedDecisionSubjectKey({
				decision: { question: 'Drop it?' },
				audit_recommendation: { target_entity_type: 'task', target_entity_id: 'task-1' }
			})
		).toBe('subject:task:task-1');
		expect(
			declinedDecisionSubjectKey({
				audit_recommendation: { target_entity_type: 'task', target_entity_id: 'task-1' }
			})
		).toBeNull();
	});

	it('carries an open decision about the same record forward with the new wording', () => {
		const settled = settleAuditChangeDrafts({
			drafts: [draft()],
			openRows: [decisionRow()],
			declinedChangeKeys: new Set()
		});
		expect(settled.fresh).toEqual([]);
		expect(settled.carry.map((entry) => entry.existing.id)).toEqual(['row-audit']);
	});

	it('does not carry an older audit row that is not a decision, so the card replaces it', () => {
		const settled = settleAuditChangeDrafts({
			drafts: [draft()],
			openRows: [
				decisionRow({
					preview: {
						audit_recommendation: {
							target_entity_type: 'task',
							target_entity_id: 'task-1'
						}
					}
				})
			],
			declinedChangeKeys: new Set()
		});
		expect(settled.carry).toEqual([]);
		expect(settled.fresh).toHaveLength(1);
	});
});

describe('the facts the decisions point at', () => {
	it('lists people with the owner marked, other projects, open tasks and goal ages', () => {
		const text = describeAuditDecisionFacts(loopContext(), facts()).join('\n');
		expect(text).toContain('TODAY: 2026-10-06');
		expect(text).toContain(`- Dana Reyes (you) (id=${YOU})`);
		expect(text).toContain(`- "LA Industrial Services" (id=${OTHER_PROJECT})`);
		expect(text).toContain('"Ship launch page" (id=task-1) todo, due none, assigned Phil');
		expect(text).toContain(
			'"Launch on time" (id=goal-1) draft, last changed 2025-12-31, 0 open tasks, target none'
		);
	});

	// The Inbox asks about overdue open tasks every day ("Did this happen?"). Seen live
	// 2026-12-03: the same task showed as a check-in and as an audit question.
	it('leaves overdue open tasks to the daily check-in: marked for the model, dropped in code', () => {
		const base = loopContext();
		const overdue = {
			...base,
			tasks: base.tasks.map((task) =>
				task.id === 'task-1' ? { ...task, due_at: '2026-10-01T12:00:00.000Z' } : task
			)
		};
		const text = describeAuditDecisionFacts(overdue, facts()).join('\n');
		expect(text).toContain('(id=task-1) todo, due 2026-10-01');
		expect(text).toContain('OVERDUE: the Inbox already asks about it daily');
		const question = {
			question: 'Ship it?',
			context: null,
			subject_type: 'task' as const,
			subject_id: 'task-1',
			recommended_choice: 0,
			choices: [
				{
					label: 'Block it',
					description: null,
					changes: [{ change: 'block_task' as const, target_id: 'task-1' }]
				}
			]
		};
		expect(buildAuditDecision(question, overdue, facts())).toEqual({
			kind: 'rejected',
			reason: 'asked_by_check_in'
		});
		// Due today is not overdue yet, and a finished task is never asked about by a check-in.
		expect(
			isAskedByCheckIn({ state_key: 'todo', due_at: '2026-10-06T23:00:00Z' }, '2026-10-06')
		).toBe(false);
		expect(
			isAskedByCheckIn({ state_key: 'done', due_at: '2026-10-01T12:00:00Z' }, '2026-10-06')
		).toBe(false);
		expect(buildAuditDecision(question, loopContext(), facts()).kind).toBe('built');
	});

	it('tells the model when there is nobody to assign and nowhere to move a task', () => {
		const text = describeAuditDecisionFacts(
			loopContext(),
			facts({ members: [], otherProjects: [] })
		).join('\n');
		expect(text).toContain('(none: do not propose an owner)');
		expect(text).toContain('(none: do not propose moving a task to another project)');
	});
});
