// apps/worker/tests/projectLoopAuditSynthesis.test.ts
import { describe, expect, it, vi } from 'vitest';
import type { ProjectAuditEvidenceRef } from '@buildos/shared-types';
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
	buildAuditChange,
	sameAuditChange
} from '../src/workers/project-loop/auditChanges';
import { buildCompleteAuditEvidenceCatalog } from '../src/workers/project-loop/auditEvidence';
import { readAuditRecommendationChange } from '../src/workers/project-loop/auditSynthesisResult';
import type { LoopContext } from '../src/workers/project-loop/generators';
import type { OpenReviewRow } from '../src/workers/project-loop/reviewRollupStore';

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

function changePacket(recommendations: Array<Record<string, unknown>>) {
	const packet = basePacket();
	packet.recommendations = recommendations.map((recommendation) => ({
		title: 'Archive it',
		summary: 'The project moved past it.',
		priority: 'low',
		dimension: 'documentation_quality',
		evidence_refs: [packet.evidenceRefs[1]],
		...recommendation
	}));
	return packet;
}

function plan(recommendations: Array<Record<string, unknown>>, ctx = loopContext()) {
	return buildAuditChildSuggestionDrafts({
		auditId: 'audit-1',
		runId: 'run-1',
		projectId: 'project-1',
		packet: changePacket(recommendations),
		ctx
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

	it('asks for a change from a fixed list instead of advice', () => {
		const prompt = COMPLETE_AUDIT_SYNTHESIS_SYSTEM_PROMPT;
		expect(prompt).not.toContain('Do not create mutation operations');
		expect(prompt).not.toContain('review follow-ups');
		expect(prompt).toContain(
			'"change": "archive_document"|"archive_task"|"move_document"|"none"'
		);
		expect(prompt).toContain('"owner_must_decide": boolean');
		expect(prompt).toContain('"move_to_document_id": string|null');
		expect(prompt).toContain('Leave it out of "recommendations"');
		expect(prompt).toContain(
			'Never propose archiving a record the evidence shows is in active use'
		);
		// The rules that stay.
		expect(prompt).toContain('return an empty recommendations array');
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

	it('writes one inbox row per dimension and record, storing what it is about', () => {
		const packet = basePacket();
		packet.recommendations = [
			{
				title: 'Archive the launch page task',
				summary: 'The launch shipped without it.',
				priority: 'high',
				dimension: 'execution_health',
				target_entity_type: 'task',
				target_entity_id: 'task-1',
				change: 'archive_task',
				owner_must_decide: false,
				evidence_refs: [packet.evidenceRefs[0]]
			},
			{
				title: 'Retire the launch page task',
				summary: 'Same change, new words.',
				priority: 'medium',
				dimension: 'execution_health',
				target_entity_type: 'task',
				target_entity_id: 'task-1',
				change: 'archive_task',
				owner_must_decide: false,
				evidence_refs: [packet.evidenceRefs[0]]
			}
		];

		const plan = buildAuditChildSuggestionDrafts({
			auditId: 'audit-1',
			runId: 'run-1',
			projectId: 'project-1',
			packet,
			ctx: loopContext()
		});

		expect(plan.drafts).toHaveLength(1);
		expect(plan.dropped).toEqual({ duplicate: 1 });
		expect(plan.drafts[0].key).toBe('execution_health:task-1');
		expect(plan.drafts[0].row.preview).toMatchObject({
			audit_recommendation: {
				dimension: 'execution_health',
				target_entity_type: 'task',
				target_entity_id: 'task-1'
			}
		});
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

describe('a recommendation carries a change (2026-12-02)', () => {
	const catalog = basePacket().evidenceRefs as ProjectAuditEvidenceRef[];

	it('reads the change and the owner flag from the structured fields only', () => {
		expect(readAuditRecommendationChange({ change: 'archive_task' }, catalog)).toEqual({
			change: 'archive_task',
			owner_must_decide: true
		});
		expect(
			readAuditRecommendationChange(
				{ change: 'archive_document', owner_must_decide: false },
				catalog
			)
		).toEqual({ change: 'archive_document', owner_must_decide: false });
		// Only the boolean false clears the flag: a malformed answer waits for the owner.
		expect(
			readAuditRecommendationChange(
				{ change: 'archive_document', owner_must_decide: 'false' },
				catalog
			)
		).toEqual({ change: 'archive_document', owner_must_decide: true });
	});

	it('treats "none", a missing change and an unknown change as advice with no change', () => {
		for (const change of ['none', undefined, null, 'delete_document', 'ARCHIVE_TASK', 7]) {
			expect(
				readAuditRecommendationChange({ change, owner_must_decide: false }, catalog)
			).toEqual({});
		}
	});

	it('keeps a move destination only when it names a catalog document, by id or handle', () => {
		expect(
			readAuditRecommendationChange(
				{ change: 'move_document', move_to_document_id: 'doc-1' },
				catalog
			)
		).toMatchObject({ change: 'move_document', move_to_document_id: 'doc-1' });
		expect(
			readAuditRecommendationChange(
				{ change: 'move_document', move_to_document_id: 'E2' },
				catalog
			)
		).toMatchObject({ move_to_document_id: 'doc-1' });
		// A task, an invented id, or nothing: the move has no destination and cannot be built.
		for (const destination of ['task-1', 'E1', 'doc-made-up', undefined]) {
			const read = readAuditRecommendationChange(
				{ change: 'move_document', move_to_document_id: destination },
				catalog
			);
			expect(read.change).toBe('move_document');
			expect(read.move_to_document_id).toBeUndefined();
		}
		// A destination on any other change is ignored.
		expect(
			readAuditRecommendationChange(
				{ change: 'archive_document', move_to_document_id: 'doc-1' },
				catalog
			).move_to_document_id
		).toBeUndefined();
	});

	it('carries the change through the synthesis and still drops a recommendation with no target', () => {
		const packet = basePacket();
		const result = applyCompleteAuditSynthesis(
			packet,
			{
				recommendations: [
					{
						title: 'Archive the launch plan',
						summary: 'A newer plan replaced it.',
						dimension: 'documentation_quality',
						target_entity_type: 'document',
						target_entity_id: 'doc-1',
						change: 'archive_document',
						owner_must_decide: true,
						evidence: ['E2']
					},
					{
						title: 'Archive the launch page task',
						summary: 'The page shipped another way.',
						dimension: 'execution_health',
						target_entity_id: 'task-1',
						change: 'archive_task',
						owner_must_decide: false,
						evidence: ['E1']
					},
					{
						// Names a change but no record it applies to. Its only cited record is
						// the plan that replaced the draft, which must never become the target.
						title: 'Archive the old launch draft',
						summary: 'The launch plan replaced it.',
						dimension: 'evidence_freshness',
						change: 'archive_document',
						owner_must_decide: false,
						evidence: ['E2']
					},
					{
						// Names a record the audit was never shown.
						title: 'Archive the kickoff notes',
						summary: 'The launch plan replaced them.',
						dimension: 'intent_clarity',
						target_entity_id: 'doc-made-up',
						change: 'archive_document',
						owner_must_decide: false,
						evidence: ['E2']
					},
					{
						title: 'Create a risk register',
						summary: 'The project names no risks.',
						dimension: 'plan_integrity',
						target_entity_id: 'doc-1',
						change: 'none',
						evidence: ['E2']
					}
				]
			},
			packet.evidenceRefs
		);

		const byTitle = new Map(
			result.recommendations.map((item: { title: string }) => [item.title, item])
		);
		expect(byTitle.get('Archive the launch plan')).toMatchObject({
			change: 'archive_document',
			owner_must_decide: true
		});
		expect(byTitle.get('Archive the launch page task')).toMatchObject({
			change: 'archive_task',
			owner_must_decide: false
		});
		expect(byTitle.has('Archive the old launch draft')).toBe(false);
		expect(byTitle.has('Archive the kickoff notes')).toBe(false);
		// Advice stays in the report data, without a change.
		expect(byTitle.get('Create a risk register')).toBeDefined();
		expect(
			(byTitle.get('Create a risk register') as { change?: string }).change
		).toBeUndefined();
		expect(result.changeSummary).toMatchObject({ change_recommendation_count: 2 });
	});

	it('tells the model whether a document is empty and where it sits', () => {
		const catalog = buildCompleteAuditEvidenceCatalog({
			ctx: loopContext(),
			recentActivity: [],
			packet: { evidenceRefs: [] }
		});
		const reasonOf = (id: string) => catalog.find((ref) => ref.entity_id === id)?.reason;
		expect(reasonOf('doc-old')).toBe('Document state: draft, empty');
		expect(reasonOf('doc-child')).toBe(
			'Document state: draft, 400 characters, under "Research"'
		);
	});
});

describe('code builds the change, never the model', () => {
	const ctx = loopContext();

	it('archives a task the audit was shown', () => {
		const built = buildAuditChange(
			{ change: 'archive_task', target_entity_id: 'task-1', owner_must_decide: false },
			ctx
		);
		expect(built).toMatchObject({
			kind: 'built',
			change: {
				operations: [
					{
						tool: 'archive_onto_task',
						args: { project_id: 'project-1', task_id: 'task-1' },
						label: 'Archive task "Ship launch page"'
					}
				],
				undoOperations: [],
				reversible: true,
				riskTier: 1,
				ownerMustDecide: false,
				preview: { kind: 'outdated_flag', summary: 'Archive task "Ship launch page"' }
			}
		});
	});

	it('archives one document and never the documents under it', () => {
		const leaf = buildAuditChange(
			{ change: 'archive_document', target_entity_id: 'doc-old', owner_must_decide: false },
			ctx
		);
		expect(leaf).toMatchObject({
			kind: 'built',
			change: {
				operations: [
					{
						tool: 'archive_onto_document',
						args: {
							project_id: 'project-1',
							document_id: 'doc-old',
							children: 'promote_children'
						},
						label: 'Archive "Old launch draft"'
					}
				],
				reversible: true,
				ownerMustDecide: false
			}
		});

		// Something sits under it: it moves up a level and stays, and the owner decides,
		// whatever the model answered.
		const hub = buildAuditChange(
			{ change: 'archive_document', target_entity_id: 'doc-hub', owner_must_decide: false },
			ctx
		);
		expect(hub).toMatchObject({
			kind: 'built',
			change: {
				operations: [{ args: { document_id: 'doc-hub', children: 'promote_children' } }],
				ownerMustDecide: true
			}
		});
	});

	it('never archives or moves the folder sub-projects share, however empty it looks', () => {
		// A 2026-12-03 dry run proposed archiving this 90-character folder in two projects.
		const shared = { ...ctx, sharedFolderDocumentId: 'doc-old' };
		expect(
			buildAuditChange(
				{
					change: 'archive_document',
					target_entity_id: 'doc-old',
					owner_must_decide: false
				},
				shared
			).kind
		).toBe('rejected');
		expect(
			buildAuditChange(
				{
					change: 'move_document',
					target_entity_id: 'doc-old',
					move_to_document_id: 'doc-hub',
					owner_must_decide: false
				},
				shared
			).kind
		).toBe('rejected');
		// The same document in a project where it is not the shared folder can still go.
		expect(
			buildAuditChange(
				{
					change: 'archive_document',
					target_entity_id: 'doc-old',
					owner_must_decide: false
				},
				ctx
			).kind
		).toBe('built');
	});

	it('treats a missing owner flag as the owner deciding', () => {
		const built = buildAuditChange({ change: 'archive_task', target_entity_id: 'task-1' }, ctx);
		expect(built).toMatchObject({ kind: 'built', change: { ownerMustDecide: true } });
	});

	it('moves a document under another with an exact way back', () => {
		const built = buildAuditChange(
			{
				change: 'move_document',
				target_entity_id: 'doc-old',
				move_to_document_id: 'doc-hub',
				owner_must_decide: false
			},
			ctx
		);
		expect(built).toMatchObject({
			kind: 'built',
			change: {
				operations: [
					{
						tool: 'move_document_in_tree',
						args: {
							project_id: 'project-1',
							document_id: 'doc-old',
							new_parent_id: 'doc-hub',
							new_position: 0
						},
						label: 'Move "Old launch draft" under "Research"'
					}
				],
				undoOperations: [
					{
						tool: 'move_document_in_tree',
						args: { document_id: 'doc-old', new_parent_id: null }
					}
				],
				reversible: true,
				riskTier: 2,
				preview: {
					kind: 'doc_tree',
					before: ['"Old launch draft" is at the top level'],
					after: ['"Old launch draft" is under "Research"']
				}
			}
		});
	});

	it('rejects a change that cannot be made as named, with a fixed reason', () => {
		const reason = (recommendation: Parameters<typeof buildAuditChange>[0]) => {
			const built = buildAuditChange(recommendation, ctx);
			return built.kind === 'rejected' ? built.reason : built.kind;
		};
		expect(reason({ change: 'archive_document' })).toBe('no_target');
		expect(reason({ change: 'archive_document', target_entity_id: 'doc-gone' })).toBe(
			'unknown_record'
		);
		// The change does not fit the record's type.
		expect(reason({ change: 'archive_document', target_entity_id: 'task-1' })).toBe(
			'unknown_record'
		);
		expect(reason({ change: 'archive_task', target_entity_id: 'doc-1' })).toBe(
			'unknown_record'
		);
		expect(reason({ change: 'archive_task', target_entity_id: 'goal-1' })).toBe(
			'unknown_record'
		);
		// START HERE and thinking logs are never archived or moved.
		expect(reason({ change: 'archive_document', target_entity_id: 'doc-start' })).toBe(
			'protected'
		);
		expect(reason({ change: 'archive_document', target_entity_id: 'doc-log' })).toBe(
			'protected'
		);
		expect(
			reason({
				change: 'move_document',
				target_entity_id: 'doc-start',
				move_to_document_id: 'doc-hub'
			})
		).toBe('protected');
		expect(reason({ change: 'move_document', target_entity_id: 'doc-old' })).toBe(
			'unknown_destination'
		);
		expect(
			reason({
				change: 'move_document',
				target_entity_id: 'doc-old',
				move_to_document_id: 'doc-gone'
			})
		).toBe('unknown_destination');
		expect(
			reason({
				change: 'move_document',
				target_entity_id: 'doc-child',
				move_to_document_id: 'doc-hub'
			})
		).toBe('already_there');
		expect(
			reason({
				change: 'move_document',
				target_entity_id: 'doc-hub',
				move_to_document_id: 'doc-hub'
			})
		).toBe('moves_into_itself');
		expect(
			reason({
				change: 'move_document',
				target_entity_id: 'doc-hub',
				move_to_document_id: 'doc-grandchild'
			})
		).toBe('moves_into_itself');
		// No change at all is advice, not a rejection.
		expect(reason({ target_entity_id: 'doc-1' })).toBe('none');
	});

	it('keys a change by tool and record, and compares changes by their arguments', () => {
		const archive = {
			tool: 'archive_onto_document',
			args: { project_id: 'project-1', document_id: 'doc-old', children: 'promote_children' },
			label: 'Archive "Old launch draft"'
		};
		expect(auditChangeKeys([archive])).toEqual(['archive_onto_document>doc-old']);
		expect(
			auditChangeKeys([
				{ tool: 'archive_onto_task', args: { project_id: 'project-1', task_id: 'task-1' } }
			])
		).toEqual(['archive_onto_task>task-1']);
		expect(auditChangeKeys(null)).toEqual([]);
		expect(auditChangeKeys({ not: 'a list' } as never)).toEqual([]);
		// The label is wording; the arguments are the change.
		expect(sameAuditChange([archive], [{ ...archive, label: 'Retire the old draft' }])).toBe(
			true
		);
		expect(
			sameAuditChange(
				[archive],
				[{ ...archive, args: { ...archive.args, children: 'archive_children' } }]
			)
		).toBe(false);
		expect(sameAuditChange([], [])).toBe(false);
	});
});

describe('audit rows carry real changes', () => {
	it('saves a row in the shape the nightly review uses for the same change', () => {
		const { drafts, adviceOnlyCount, dropped } = plan([
			{
				title: 'Archive the old launch draft',
				summary: 'It is empty and the launch plan replaced it.',
				target_entity_type: 'document',
				target_entity_id: 'doc-old',
				change: 'archive_document',
				owner_must_decide: false
			}
		]);

		expect(adviceOnlyCount).toBe(0);
		expect(dropped).toEqual({});
		expect(drafts).toHaveLength(1);
		expect(drafts[0].changeKeys).toEqual(['archive_onto_document>doc-old']);
		expect(drafts[0].row).toMatchObject({
			kind: 'audit_recommendation',
			risk_tier: 1,
			title: 'Archive the old launch draft',
			rationale: 'It is empty and the launch plan replaced it.',
			operations: [
				{
					tool: 'archive_onto_document',
					args: {
						project_id: 'project-1',
						document_id: 'doc-old',
						children: 'promote_children'
					}
				}
			],
			reversible: true,
			undo_operations: [],
			status: 'pending',
			preview: {
				kind: 'outdated_flag',
				summary: 'Archive "Old launch draft"',
				impact: 'It leaves the document tree. It can be restored from the archive.'
			}
		});
		// A plain tidy-up carries no owner mark, so it can be rated and applied.
		expect(drafts[0].row.preview).not.toHaveProperty('owner_must_decide');
	});

	it('marks an owner decision on the row, which is what the caution is read from', () => {
		const { drafts } = plan([
			{
				// The wording says nothing about whose call it is; only the flag does.
				title: 'Archive the old launch draft',
				target_entity_id: 'doc-old',
				change: 'archive_document',
				owner_must_decide: true
			},
			{
				title: 'This one is your call: archive the launch page task',
				dimension: 'execution_health',
				target_entity_id: 'task-1',
				change: 'archive_task',
				owner_must_decide: false
			}
		]);

		expect(drafts).toHaveLength(2);
		expect(drafts[0].row.preview).toMatchObject({ owner_must_decide: true });
		expect(drafts[1].row.preview).not.toHaveProperty('owner_must_decide');
	});

	it('creates no row for a recommendation with no change', () => {
		const { drafts, adviceOnlyCount, dropped } = plan([
			{ title: 'Create a risk register', target_entity_id: 'doc-1' },
			{ title: 'Assign owners and due dates', target_entity_id: 'task-1' }
		]);

		expect(drafts).toEqual([]);
		expect(adviceOnlyCount).toBe(2);
		expect(dropped).toEqual({});
	});

	it('drops and counts a change that cannot be built', () => {
		const { drafts, adviceOnlyCount, dropped } = plan([
			{
				title: 'Archive START HERE',
				target_entity_id: 'doc-start',
				change: 'archive_document'
			},
			{
				title: 'Archive a missing doc',
				target_entity_id: 'doc-gone',
				change: 'archive_document'
			},
			{
				title: 'Move the draft somewhere',
				target_entity_id: 'doc-old',
				change: 'move_document'
			},
			{ title: 'Update the plan', target_entity_id: 'doc-1' },
			{
				title: 'Archive the launch page task',
				dimension: 'execution_health',
				target_entity_id: 'task-1',
				change: 'archive_task',
				owner_must_decide: false
			}
		]);

		expect(drafts.map((draft) => draft.row.title)).toEqual(['Archive the launch page task']);
		expect(adviceOnlyCount).toBe(1);
		expect(dropped).toEqual({ protected: 1, unknown_record: 1, unknown_destination: 1 });
		expect(
			describeAuditChildSuggestions({
				generatedCount: 1,
				unresolvedCount: 1,
				adviceOnlyCount,
				dropped
			})
		).toBe(
			'Audit changes: 1 saved, 1 advice-only left in the report, dropped 1 protected, 1 unknown_record, 1 unknown_destination'
		);
	});

	it('keeps one row per change when two dimensions ask for it, and at most eight rows', () => {
		const twice = plan([
			{
				dimension: 'documentation_quality',
				target_entity_id: 'doc-old',
				change: 'archive_document'
			},
			{
				dimension: 'evidence_freshness',
				target_entity_id: 'doc-old',
				change: 'archive_document'
			}
		]);
		expect(twice.drafts).toHaveLength(1);
		expect(twice.dropped).toEqual({ duplicate: 1 });

		const documents = Array.from({ length: 10 }, (_, index) => ({
			id: `doc-${index}`,
			title: `Draft ${index}`,
			type_key: 'document.note',
			state_key: 'draft',
			description: null,
			updated_at: null,
			parent_id: null
		}));
		const many = plan(
			[
				// Advice ahead of the changes does not use up the limit.
				...Array.from({ length: 3 }, (_, index) => ({
					title: `Advice ${index}`,
					target_entity_id: `doc-${index}`
				})),
				...documents.map((doc) => ({
					title: `Archive ${doc.title}`,
					dimension: 'evidence_freshness',
					target_entity_id: doc.id,
					change: 'archive_document'
				}))
			],
			loopContext({ documents })
		);
		expect(many.drafts).toHaveLength(8);
		expect(many.adviceOnlyCount).toBe(3);
		expect(many.dropped).toEqual({ over_limit: 2 });
	});
});

describe('the audit and the nightly review do not both ask', () => {
	const archiveOld = {
		tool: 'archive_onto_document',
		args: { project_id: 'project-1', document_id: 'doc-old', children: 'promote_children' },
		label: 'Archive "Old launch draft"'
	};
	const drafts = () =>
		plan([
			{ target_entity_id: 'doc-old', change: 'archive_document', owner_must_decide: false },
			{
				dimension: 'execution_health',
				target_entity_id: 'task-1',
				change: 'archive_task',
				owner_must_decide: false
			}
		]).drafts;

	it('skips a change an open item of another kind already proposes for the same record', () => {
		const settled = settleAuditChangeDrafts({
			drafts: drafts(),
			openRows: [
				openRow({
					id: 'review-row',
					kind: 'doc_outdated',
					// The nightly review's own wording and children mode; same tool, same record.
					operations: [
						{
							tool: 'archive_onto_document',
							args: {
								project_id: 'project-1',
								document_id: 'doc-old',
								children: 'archive_children'
							},
							label: 'Archive "Old launch draft"'
						}
					]
				}),
				// Another tool on the same record is a different change.
				openRow({
					id: 'flag-row',
					kind: 'task_conflict',
					operations: [
						{
							tool: 'update_onto_task',
							args: { project_id: 'project-1', task_id: 'task-1', props: {} }
						}
					]
				})
			],
			declinedChangeKeys: new Set()
		});

		expect(settled.dropped).toEqual({ already_proposed: 1 });
		expect(settled.carry).toEqual([]);
		expect(settled.fresh.map((draft) => draft.changeKeys[0])).toEqual([
			'archive_onto_task>task-1'
		]);
	});

	it('carries an open audit row forward when it already asks for exactly this change', () => {
		const settled = settleAuditChangeDrafts({
			drafts: drafts(),
			openRows: [
				openRow({ id: 'audit-row', kind: 'audit_recommendation', operations: [archiveOld] })
			],
			declinedChangeKeys: new Set()
		});

		expect(settled.dropped).toEqual({});
		expect(settled.carry.map((entry) => entry.existing.id)).toEqual(['audit-row']);
		expect(settled.carry[0].draft.row.preview).not.toHaveProperty('owner_must_decide');
		expect(settled.fresh).toHaveLength(1);
	});

	it("keeps a carried change the owner's call once an audit marked it so", () => {
		const settled = settleAuditChangeDrafts({
			// This audit answered owner_must_decide: false for the same change.
			drafts: drafts(),
			openRows: [
				openRow({
					id: 'audit-row',
					kind: 'audit_recommendation',
					operations: [archiveOld],
					preview: { kind: 'outdated_flag', owner_must_decide: true }
				})
			],
			declinedChangeKeys: new Set()
		});

		expect(settled.carry).toHaveLength(1);
		expect(settled.carry[0].draft.row.preview).toMatchObject({
			kind: 'outdated_flag',
			owner_must_decide: true,
			audit_recommendation: { target_entity_id: 'doc-old' }
		});
	});

	it('does not carry an old advice row, so the new change replaces it', () => {
		const settled = settleAuditChangeDrafts({
			drafts: drafts(),
			openRows: [
				openRow({
					id: 'advice-row',
					kind: 'audit_recommendation',
					operations: [],
					reversible: false,
					preview: {
						audit_recommendation: {
							dimension: 'documentation_quality',
							target_entity_id: 'doc-old'
						}
					}
				})
			],
			declinedChangeKeys: new Set()
		});

		expect(settled.carry).toEqual([]);
		expect(settled.fresh).toHaveLength(2);
	});

	it('never raises a change the owner already turned down', () => {
		const settled = settleAuditChangeDrafts({
			drafts: drafts(),
			openRows: [],
			declinedChangeKeys: new Set(['archive_onto_document>doc-old'])
		});

		expect(settled.dropped).toEqual({ declined_before: 1 });
		expect(settled.fresh.map((draft) => draft.changeKeys[0])).toEqual([
			'archive_onto_task>task-1'
		]);
	});
});
