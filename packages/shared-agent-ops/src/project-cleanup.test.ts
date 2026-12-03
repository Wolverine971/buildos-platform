// packages/shared-agent-ops/src/project-cleanup.test.ts
import { describe, expect, it } from 'vitest';
import {
	type ProjectCleanupRowRecord,
	autoAppliedFromRow,
	buildProjectCleanupView,
	cleanupAskKind,
	cleanupDecisionView,
	decisionChoiceStamp,
	openCleanupAsks,
	projectCleanupInboxCopy
} from './project-cleanup';

function row(overrides: Partial<ProjectCleanupRowRecord>): ProjectCleanupRowRecord {
	return {
		id: 'row-1',
		project_id: 'p1',
		run_id: 'run-1',
		kind: 'doc_outdated',
		status: 'pending',
		risk_tier: 1,
		title: 'Archive the old plan',
		rationale: 'A newer plan replaced it.',
		why_now: null,
		evidence_refs: [],
		preview: null,
		operations: [
			{
				tool: 'archive_onto_document',
				args: { project_id: 'p1', document_id: 'd1', children: 'archive_children' }
			}
		],
		reversible: true,
		lineage_id: null,
		rollup: null,
		created_at: '2026-09-04T00:00:00.000Z',
		updated_at: '2026-09-04T00:00:00.000Z',
		...overrides
	};
}

const verified = (headline: string) => ({
	ok: true as const,
	headline,
	fingerprint: `fp-${headline}`,
	operations: [],
	cautions: []
});

describe('buildProjectCleanupView', () => {
	it('shows one item per lineage, carrying its history, and drops changes that no longer apply', () => {
		const view = buildProjectCleanupView({
			projectId: 'p1',
			rows: [
				row({
					id: 'a1',
					lineage_id: 'lin-a',
					rollup: {
						first_seen_at: '2026-09-04T00:00:00.000Z',
						last_confirmed_at: '2026-09-19T00:00:00.000Z',
						seen_run_ids: ['r1', 'r2', 'r3'],
						passes_since_confirmed: 0,
						summary: 'Still cluttering the tree.',
						section: 'safe_cleanup'
					}
				}),
				row({
					id: 'a2',
					lineage_id: 'lin-a',
					created_at: '2026-09-19T00:00:00.000Z',
					updated_at: '2026-09-19T00:00:00.000Z',
					operations: [
						{
							tool: 'archive_onto_document',
							args: {
								project_id: 'p1',
								document_id: 'd2',
								children: 'archive_children'
							}
						}
					]
				}),
				row({ id: 'gone', lineage_id: 'lin-gone' })
			],
			verification: new Map([
				['a1', verified('Archive "Old plan"')],
				['a2', verified('Archive "Old notes"')],
				['gone', { ok: false, diagnostic: { code: 'NO_OP_OPERATION', message: 'done' } }]
			])
		});
		expect(view.items).toHaveLength(1);
		expect(view.items[0]).toMatchObject({
			id: 'lin-a',
			section: 'safe_cleanup',
			summary: 'Still cluttering the tree.',
			seen_count: 3,
			first_seen_at: '2026-09-04T00:00:00.000Z',
			executable: true
		});
		expect(view.items[0].rows.map((r) => r.verified_fingerprint)).toEqual([
			'fp-Archive "Old plan"',
			'fp-Archive "Old notes"'
		]);
		expect(view.counts).toEqual({ total: 1, safe_cleanup: 1, needs_call: 0, note: 0 });
	});

	it('holds the section floor under the synthesis and its stamped sections', () => {
		const view = buildProjectCleanupView({
			projectId: 'p1',
			rows: [
				row({
					id: 'rename',
					kind: 'drift',
					operations: [
						{
							tool: 'update_onto_goal',
							args: { project_id: 'p1', goal_id: 'g1', name: 'New' }
						}
					]
				}),
				row({ id: 'note', kind: 'drift', operations: [] }),
				row({
					id: 'bundle',
					kind: 'freshness_update',
					lineage_id: 'ignored',
					operations: [
						{
							tool: 'update_onto_task',
							args: { project_id: 'p1', task_id: 't1', state_key: 'done' }
						}
					]
				})
			],
			synthesis: {
				bottom_line: 'Two goals drifted.',
				recommendation: 'Rename the goal first.',
				groups: [
					{
						title: 'Just do it',
						section: 'safe_cleanup',
						item_ids: ['rename', 'note'],
						recommendation: null
					}
				],
				open_count: 3,
				closed_this_pass: [
					{
						lineage_id: 'old',
						title: 'Old drift',
						reason: 'subject_archived',
						detail: 'Its subject was archived.'
					}
				],
				generated_at: '2026-09-29T04:00:00.000Z',
				source: 'llm'
			}
		});
		const section = (id: string) => view.items.find((item) => item.id === id)?.section;
		// A goal rename is never "ready to apply"; a finding with no change is never either.
		expect(section('rename')).toBe('needs_call');
		expect(section('note')).toBe('note');
		// The radar bundle is its own item, keyed by its suggestion id.
		expect(section('bundle')).toBe('safe_cleanup');
		expect(view.groups.map((group) => [group.title, group.item_ids])).toEqual([
			['Ready to apply', ['bundle']],
			['Needs your call', ['rename']],
			['Worth knowing', ['note']]
		]);
		expect(view.recently_closed).toEqual([
			expect.objectContaining({ lineage_id: 'old', at: '2026-09-29T04:00:00.000Z' })
		]);
		expect(projectCleanupInboxCopy(view)).toEqual({
			title: 'Two goals drifted.',
			summary: 'Rename the goal first. (1 ready to apply · 1 needs your call · 1 to know)'
		});
	});
});

describe("a waiting change's rating", () => {
	const scores = { about: 0.95, wanted: 0.6, review: 0.45, safe: 0.97 };
	const bar = { minAbout: 0.85, minWanted: 0.8, minSafe: 0.9, maxReview: 0.3 };
	const check = (extra: Record<string, unknown>) =>
		buildProjectCleanupView({
			projectId: 'p1',
			rows: [
				row({
					id: 'a1',
					lineage_id: 'lin-a',
					rollup: {
						first_seen_at: '2026-12-01T00:00:00.000Z',
						last_confirmed_at: '2026-12-02T00:00:00.000Z',
						seen_run_ids: ['r1'],
						passes_since_confirmed: 0,
						auto_check: {
							scores,
							bar,
							outcome: 'below_bar',
							at: '2026-12-02T05:01:00.000Z',
							run_id: 'r1',
							...extra
						} as never
					}
				})
			]
		});

	it('reaches the card with what held it back, and stays a waiting item', () => {
		const view = check({
			held_back_by: ['wanted', 'review'],
			model: 'typesafe/jev-1.13',
			question_set_version: 'cleanup_auto_apply.v2+abc'
		});
		expect(view.items).toHaveLength(1);
		expect(view.auto_applied).toEqual([]);
		// The card gets the rating; the worker's tuning facts stay on the row.
		expect(view.items[0]?.auto_check).toEqual({
			scores,
			bar,
			outcome: 'below_bar',
			held_back_by: ['wanted', 'review'],
			at: '2026-12-02T05:01:00.000Z',
			run_id: 'r1'
		});
	});

	it('keeps only the fixed keys and outcomes, and reads older ratings without keys', () => {
		expect(
			check({ held_back_by: ['review', 'made up', 'review', 'safe'], outcome: 'changed' })
				.items[0]?.auto_check
		).toMatchObject({ outcome: 'changed', held_back_by: ['review', 'safe'] });
		expect(check({ outcome: 'not_applied' }).items[0]?.auto_check?.outcome).toBe('not_applied');
		const older = check({ outcome: 'something else' }).items[0]?.auto_check;
		expect(older?.outcome).toBe('below_bar');
		expect(older).not.toHaveProperty('held_back_by');
	});
});

describe('cleanupAskKind', () => {
	it('sorts items by what they ask of the user, from structure only', () => {
		expect(cleanupAskKind({ source: 'audit', section: 'needs_call', executable: false })).toBe(
			'offer'
		);
		expect(cleanupAskKind({ source: 'radar', section: 'safe_cleanup', executable: true })).toBe(
			'stale'
		);
		expect(
			cleanupAskKind({ source: 'review', section: 'safe_cleanup', executable: true })
		).toBe('tidy');
		expect(cleanupAskKind({ source: 'review', section: 'needs_call', executable: true })).toBe(
			'path'
		);
		expect(cleanupAskKind({ source: 'review', section: 'note', executable: false })).toBe(
			'stale'
		);
	});

	it('treats an audit item that carries a change as a change, not an offer', () => {
		// Rows audits wrote before 2026-12-02 have nothing to apply and stay offers.
		expect(cleanupAskKind({ source: 'audit', section: 'needs_call', executable: false })).toBe(
			'offer'
		);
		expect(cleanupAskKind({ source: 'audit', section: 'safe_cleanup', executable: true })).toBe(
			'tidy'
		);
		expect(cleanupAskKind({ source: 'audit', section: 'needs_call', executable: true })).toBe(
			'path'
		);
	});

	it('stamps audit rows in the view by whether they carry operations', () => {
		const view = buildProjectCleanupView({
			projectId: 'p1',
			rows: [
				row({ id: 'change', lineage_id: 'change', kind: 'audit_recommendation' }),
				row({
					id: 'advice',
					lineage_id: 'advice',
					kind: 'audit_recommendation',
					operations: [],
					reversible: false
				}),
				row({ id: 'call', lineage_id: 'call', kind: 'audit_recommendation' })
			],
			verification: new Map([
				[
					'call',
					{
						ok: true,
						headline: 'Archive "Old plan"',
						fingerprint: 'fp',
						operations: [],
						cautions: ['This one is your call.']
					}
				]
			])
		});
		const byId = new Map(view.items.map((item) => [item.id, item]));
		expect(byId.get('change')).toMatchObject({ source: 'audit', ask_kind: 'tidy' });
		expect(byId.get('advice')).toMatchObject({ source: 'audit', ask_kind: 'offer' });
		// The owner's own decision never sits under "Ready to apply".
		expect(byId.get('call')).toMatchObject({ section: 'needs_call', ask_kind: 'path' });
	});

	it('stamps every item in the view', () => {
		const view = buildProjectCleanupView({
			projectId: 'p1',
			rows: [row({ id: 'a', lineage_id: 'a' })]
		});
		expect(view.items[0]?.ask_kind).toBe('tidy');
		expect(view.asks).toEqual([]);
		expect(view.auto_applied).toEqual([]);
	});
});

describe('openCleanupAsks', () => {
	const archive = row({ id: 'a', lineage_id: 'a' });
	const note = row({ id: 'b', lineage_id: 'b', kind: 'drift', operations: [] });
	const view = buildProjectCleanupView({ projectId: 'p1', rows: [archive, note] });
	const answers = [
		{
			label: 'Archive it',
			effect: 'Archives the plan.',
			action: 'apply' as const,
			recommended: true
		},
		{ label: 'Keep it', effect: null, action: 'dismiss' as const, recommended: false },
		{ label: 'Tell me more', effect: null, action: 'chat' as const, recommended: false }
	];

	it('keeps asks on open items and narrows them to what is still open', () => {
		const asks = openCleanupAsks(
			[
				{
					id: 'q1',
					question: 'Archive the old plan?',
					context: null,
					item_ids: ['a', 'gone'],
					answers
				},
				{ id: 'q2', question: 'Gone?', context: null, item_ids: ['gone'], answers }
			],
			view.items
		);
		expect(asks).toHaveLength(1);
		expect(asks[0]?.item_ids).toEqual(['a']);
		expect(asks[0]?.answers).toHaveLength(3);
	});

	it('drops an ask whose apply answer covers an item with nothing to apply', () => {
		const asks = openCleanupAsks(
			[
				{ id: 'q1', question: 'Both?', context: null, item_ids: ['a', 'b'], answers },
				{
					id: 'q2',
					question: 'Handled?',
					context: null,
					item_ids: ['b'],
					answers: answers.slice(1)
				}
			],
			view.items
		);
		// q1 would have kept only "Keep it" and "Tell me more"; b is free for q2.
		expect(asks.map((ask) => ask.id)).toEqual(['q2']);
	});

	it('gives each item to one ask and drops asks left with fewer than two answers', () => {
		const asks = openCleanupAsks(
			[
				{ id: 'q1', question: 'First', context: null, item_ids: ['a'], answers },
				{ id: 'q2', question: 'Second', context: null, item_ids: ['a'], answers },
				{
					id: 'q3',
					question: 'Only apply',
					context: null,
					item_ids: ['b'],
					answers: [answers[0]!, answers[1]!].map((answer) => ({
						...answer,
						action: 'apply' as const
					}))
				}
			],
			view.items
		);
		expect(asks.map((ask) => ask.id)).toEqual(['q1']);
	});
});

describe('autoAppliedFromRow', () => {
	const base = {
		id: 's1',
		kind: 'doc_org',
		title: 'Move brief',
		lineage_id: 'lin-1',
		applied_at: '2026-10-29T10:00:00Z',
		reversible: true,
		result: {
			ok: true,
			applied_via: 'auto',
			headline: 'Move "LA Industrial Services brief" under "Client Work"',
			auto_apply: { reason: 'Fits the project and nothing is lost; you can undo it' }
		}
	};

	it('reads the auto-apply contract', () => {
		expect(autoAppliedFromRow(base)).toEqual({
			item_id: 'lin-1',
			suggestion_id: 's1',
			title: 'Move "LA Industrial Services brief" under "Client Work"',
			applied_at: '2026-10-29T10:00:00Z',
			reason: 'Fits the project and nothing is lost; you can undo it',
			undoable: true,
			scores: null,
			bar: null
		});
	});

	it('carries the scores and the bar they met', () => {
		const bar = { minAbout: 0.85, minWanted: 0.75, minSafe: 0.85, maxReview: 0.65 };
		const scores = { about: 0.86, wanted: 0.85, review: 0.35, safe: 0.94 };
		const entry = autoAppliedFromRow({
			...base,
			result: { ...base.result, auto_apply: { ...base.result.auto_apply, scores, bar } }
		});
		expect(entry?.scores).toEqual(scores);
		expect(entry?.bar).toEqual(bar);
	});

	it('skips undone rows and ones the user applied', () => {
		expect(
			autoAppliedFromRow({
				...base,
				result: { ...base.result, undone_at: '2026-10-29T11:00:00Z' }
			})
		).toBeNull();
		expect(autoAppliedFromRow({ ...base, result: { ok: true } })).toBeNull();
	});
});

describe('audit decision cards (2026-12-03)', () => {
	const decisionPreview = {
		kind: 'generic',
		summary: 'Drop the goal?',
		owner_must_decide: true,
		decision: {
			question: 'Drop the goal "Increase mail chimp open rates"?',
			context: 'Untouched since Dec 31, 2025.',
			recommended_choice_id: 'c1',
			choices: [
				{
					id: 'c1',
					label: 'Drop the goal',
					description: null,
					does: 'Marks the goal "Increase mail chimp open rates" abandoned.',
					operations: [
						{
							tool: 'update_onto_goal',
							args: { goal_id: 'g1', state_key: 'abandoned' }
						}
					],
					undo_operations: []
				},
				{
					id: 'keep',
					label: 'Keep as is',
					description: null,
					does: 'Nothing changes.',
					operations: [],
					undo_operations: [],
					keep: true
				}
			]
		}
	};

	it('shows a decision card as a path to pick, with answers and no raw operations', () => {
		const view = buildProjectCleanupView({
			projectId: 'p1',
			rows: [
				row({
					id: 'dec-1',
					kind: 'audit_recommendation',
					title: 'Drop the goal "Increase mail chimp open rates"?',
					preview: decisionPreview as never,
					operations: []
				})
			]
		});
		const [item] = view.items;
		expect(item).toMatchObject({
			source: 'audit',
			executable: false,
			ask_kind: 'path',
			section: 'needs_call',
			decision: {
				question: 'Drop the goal "Increase mail chimp open rates"?',
				recommended_choice_id: 'c1',
				choices: [
					{ id: 'c1', label: 'Drop the goal' },
					{ id: 'keep', keep: true }
				]
			}
		});
		expect(JSON.stringify(item!.decision)).not.toContain('operations');
	});

	it('stamps each answer so a pick of an answer rewritten since it was shown is caught', () => {
		const view = cleanupDecisionView(decisionPreview);
		const stamp = view?.choices[0]?.stamp;
		expect(stamp).toMatch(/^[0-9a-f]{16}$/);
		expect(stamp).toBe(decisionChoiceStamp(decisionPreview.decision.choices[0]));
		// Same id and wording, different change: a different stamp.
		const rewritten = {
			...decisionPreview.decision.choices[0],
			operations: [{ tool: 'archive_onto_task', args: { task_id: 't1' } }]
		};
		expect(decisionChoiceStamp(rewritten)).not.toBe(stamp);
	});

	it('is no decision without an answer that changes something, or with a bad pick', () => {
		expect(cleanupDecisionView(null)).toBeNull();
		expect(
			cleanupDecisionView({
				decision: {
					...decisionPreview.decision,
					choices: [decisionPreview.decision.choices[1]]
				}
			})
		).toBeNull();
		expect(
			cleanupDecisionView({
				decision: { ...decisionPreview.decision, recommended_choice_id: 'c9' }
			})?.recommended_choice_id
		).toBeNull();
	});
});
