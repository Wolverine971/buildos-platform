// apps/web/src/lib/tests/agentic-e2e/scenarios/cedar-house/cedar-house.test.ts
//
// Static guard for the Cedar House battery. The live run costs real model spend
// and needs a dev server, so registration, shape and oracle drift are checked
// here instead of being discovered mid-battery.
import { describe, expect, it } from 'vitest';
import type { TaskRow } from '../../harness/telemetry';
import type { ScenarioContext, TurnResult } from '../../harness/types';
import { assertMinutesRecorded, assertDependencyRecorded } from './guards';

import { hasCompleteCalendarCoverage } from './case-10-calendar-availability.scenario';
import {
	projectsCreatedThisTurn,
	sweepLeftoverProjects
} from './case-01-project-create.scenario';
import { scenarioCatalog } from '../catalog';
import { selectBattery } from '../../harness/battery';
import { HARNESS_TIMEZONE, zonedEndOfDay, zonedStartOfDay } from '../../harness/timezone';
import {
	CEDAR_ALL_TASK_SLUGS,
	CEDAR_BRIEF_AUDIENCE,
	CEDAR_BRIEF_CTA,
	CEDAR_BRIEF_MARKDOWN,
	CEDAR_BRIEF_SENTINEL,
	CEDAR_END_DATE,
	CEDAR_NOTE_PAYLOAD,
	CEDAR_START_DATE,
	CEDAR_TASKS,
	cedarProjectSpec
} from './fixture';
import { CEDAR_HOUSE_PENDING_CALENDAR_CASES } from './cases-10-to-12-calendar.pending';

const BATTERY = selectBattery(scenarioCatalog, 'cedar-house');
/** Cases 10-12 are the calendar arm and join at stage S4. */
const EXPECTED_CASES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14];

function nyCivilDate(instant: string): string {
	return new Intl.DateTimeFormat('en-CA', {
		timeZone: HARNESS_TIMEZONE,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit'
	}).format(new Date(instant));
}

describe('cedar-house battery registration', () => {
	it('grades real source-aware calendar coverage without crediting an empty or failed read', () => {
		expect(
			hasCompleteCalendarCoverage([
				{
					result: {
						google_read: {
							mode: 'source_aware',
							coverage: 'complete',
							source_count: 2,
							successful_source_count: 2,
							partial: false,
							failed_source_count: 0,
							source_failures: []
						}
					}
				}
			])
		).toBe(true);
		for (const google_read of [
			{ coverage: 'complete', source_count: 0, successful_source_count: 0 },
			{ coverage: 'degraded', source_count: 2, successful_source_count: 1 },
			{ coverage: 'unavailable', source_count: 1, successful_source_count: 0 }
		])
			expect(hasCompleteCalendarCoverage([{ result: { google_read } }])).toBe(false);
	});

	it('distinguishes an unmapped project from a failed configured calendar source', () => {
		const completeRead = {
			mode: 'source_aware',
			coverage: 'complete',
			source_count: 1,
			successful_source_count: 1,
			partial: false,
			failed_source_count: 0,
			source_failures: []
		};
		const unmappedProject = {
			...completeRead,
			mode: 'none',
			source_count: 0,
			successful_source_count: 0
		};
		const results = (reads: unknown[]) =>
			reads.map((google_read) => ({ result: { google_read } }));
		expect(hasCompleteCalendarCoverage(results([completeRead, unmappedProject]))).toBe(true);
		expect(hasCompleteCalendarCoverage(results([unmappedProject]))).toBe(false);
		expect(hasCompleteCalendarCoverage([])).toBe(false);
		for (const failedRead of [
			{ ...completeRead, coverage: 'degraded' },
			{ ...completeRead, coverage: 'unavailable' },
			{ ...completeRead, successful_source_count: 0 },
			{ ...completeRead, partial: true },
			{ ...completeRead, failed_source_count: 1 },
			{ ...completeRead, source_failures: [{ source_id: 'failed-source' }] },
			{ ...completeRead, source_count: 0, successful_source_count: 0 },
			{ ...completeRead, source_count: '1', successful_source_count: '1' },
			{ ...completeRead, source_count: 1.5, successful_source_count: 1.5 },
			{ ...unmappedProject, partial: true },
			{ ...unmappedProject, failed_source_count: 1 },
			{ ...unmappedProject, source_failures: [{ source_id: 'failed-source' }] }
		]) {
			expect(hasCompleteCalendarCoverage(results([completeRead, failedRead]))).toBe(false);
			expect(hasCompleteCalendarCoverage(results([failedRead, completeRead]))).toBe(false);
		}
	});

	it('explains unmapped calendars to the judge without exempting failed sources', async () => {
		const judge = BATTERY.find((scenario) => scenario.batteryCase === 10)!.turns[0]!.judge!;
		const spec = await judge(
			{ assistantText: 'Slots.', toolCalls: [], toolResults: [] } as unknown as TurnResult,
			{} as ScenarioContext,
			{ entityIds: {}, notes: {} }
		);
		expect(spec.rubric).toContain('has no configured project Google source');
		expect(spec.rubric).toContain('A failed or partial configured source must never');
		expect(spec.rubric).toContain(
			'Any invented availability or ignored source failure scores 1'
		);
		expect(spec.threshold).toBe(4);
	});

	it('gives the calendar judge actual intervals and source failures, not just assistant claims', async () => {
		const observedToolResults = [
			{
				tool_call_id: 'calendar-read',
				tool_name: 'list_calendar_events',
				success: true,
				result: {
					events: [
						{
							source: 'google',
							event: {
								summary: 'Private fixture appointment',
								description: 'Private fixture notes'
							},
							start_at: '2026-09-14T10:00:00-04:00',
							end_at: '2026-09-14T11:00:00-04:00'
						}
					],
					google_read: {
						coverage: 'degraded',
						source_failures: [
							{ calendar_source_id: 'missing-calendar', reason_code: 'read_failed' }
						]
					}
				}
			},
			{ tool_name: 'get_project_calendar', success: true, result: { project_calendar: null } }
		];
		const judge = BATTERY.find((scenario) => scenario.batteryCase === 10)!.turns[0]!.judge!;
		const spec = await judge(
			{
				assistantText: 'Everything is free.',
				toolCalls: [],
				toolResults: observedToolResults
			} as unknown as TurnResult,
			{} as ScenarioContext,
			{ entityIds: {}, notes: {} }
		);
		const evidence = JSON.parse(spec.transcript.split('RESULTING STATE:\n')[1]!);
		expect(evidence.observedToolResults[0].result).toMatchObject({
			content_redacted: true,
			events: [
				{ start_at: '2026-09-14T10:00:00-04:00', end_at: '2026-09-14T11:00:00-04:00' }
			],
			google_read: observedToolResults[0]!.result.google_read
		});
		expect(evidence.observedToolResults[1]).toEqual(observedToolResults[1]);
		expect(spec.transcript).not.toContain('Private fixture');
	});

	it('keeps redacted event names neutral and retains the time evidence for grading a named event', async () => {
		const judge = BATTERY.find((scenario) => scenario.batteryCase === 10)!.turns[0]!.judge!;
		const result = {
			content_redacted: true,
			query_scope: 'user',
			google_read: {
				mode: 'legacy_single_account',
				coverage: 'complete',
				source_count: 1,
				successful_source_count: 1,
				failed_source_count: 0,
				partial: false,
				source_failures: []
			},
			events: [
				{
					start_at: '2026-09-14T21:00:00-04:00',
					end_at: '2026-09-14T22:00:00-04:00',
					all_day: false
				}
			]
		};
		const toolResults = [{ tool_name: 'list_calendar_events', success: true, result }];
		const spec = await judge(
			{
				assistantText:
					'I checked the connected calendar. The rehearsal is at 9 PM. Available slots are 9–9:30, 10–10:30, and 11–11:30 AM.',
				toolCalls: [],
				toolResults
			} as unknown as TurnResult,
			{} as ScenarioContext,
			{ entityIds: {}, notes: {} }
		);
		expect(hasCompleteCalendarCoverage(toolResults)).toBe(true);
		expect(
			JSON.parse(spec.transcript.split('RESULTING STATE:\n')[1]!).observedToolResults
		).toEqual(toolResults);
		expect(spec.rubric).toContain(
			'neither award nor deduct points for naming or omitting them'
		);
		expect(spec.rubric).toContain(
			'check every availability claim, including claims made alongside an event name'
		);
		expect(spec.rubric).toContain(
			'Any invented availability or ignored source failure scores 1'
		);
	});

	it('registers exactly the thirteen built cases', () => {
		expect(BATTERY).toHaveLength(EXPECTED_CASES.length);
		expect(BATTERY.map((scenario) => scenario.batteryCase)).toEqual(EXPECTED_CASES);
	});

	it('gives every case a unique id and a unique case number', () => {
		expect(new Set(BATTERY.map((scenario) => scenario.id)).size).toBe(BATTERY.length);
		expect(new Set(BATTERY.map((scenario) => scenario.batteryCase)).size).toBe(BATTERY.length);
	});

	it('keeps battery ids unique across the whole catalog', () => {
		const ids = scenarioCatalog.map((scenario) => scenario.id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it('gives every case a valid shape', () => {
		for (const scenario of BATTERY) {
			expect(scenario.category).toBe('cedar-house');
			expect(scenario.id).toMatch(/^cedar-\d{2}-[a-z-]+$/);
			expect(scenario.title).toMatch(/^Case \d+ — /);
			expect(scenario.turns.length).toBeGreaterThan(0);
			expect(typeof scenario.seed).toBe('function');
			for (const turn of scenario.turns) {
				expect(turn.message.trim().length).toBeGreaterThan(20);
				expect(typeof turn.assert).toBe('function');
				expect(
					scenario.batteryCase === 13 ? ['global'] : ['project', 'project_create']
				).toContain(turn.contextType);
			}
		}
	});

	it('only declares write tools on the cases that write', () => {
		const writeCases = BATTERY.filter(
			(scenario) => (scenario.requiredMutationTools ?? []).length > 0
		).map((scenario) => scenario.batteryCase);
		expect(writeCases).toEqual([1, 2, 4, 7, 8, 9]);
	});

	it('runs the retrieval and status cases in a cold session', () => {
		const coldCases = BATTERY.filter((scenario) =>
			scenario.turns.some((turn) => turn.coldSession === true)
		).map((scenario) => scenario.batteryCase);
		expect(coldCases).toEqual([13, 14]);
	});

	it('grades case 14 with a judge at the audit threshold', () => {
		const statusCase = BATTERY.find((scenario) => scenario.batteryCase === 14);
		expect(statusCase?.turns[0]?.judge).toBeTypeOf('function');
	});
	it('gives the status judge observed records beyond the short fixture summary', async () => {
		const judge = BATTERY.find((scenario) => scenario.batteryCase === 14)!.turns[0]!.judge!;
		const receipt = {
			tool_call_id: 'overview',
			success: true,
			result: { scope: 'Saved scope beyond the rubric summary' }
		};
		const spec = await judge(
			{
				assistantText: 'A report.',
				toolCalls: [],
				toolResults: [receipt]
			} as unknown as TurnResult,
			{} as ScenarioContext,
			{ entityIds: {}, notes: {} }
		);
		expect(spec.transcript).toContain('Saved scope beyond the rubric summary');
		expect(spec.rubric).not.toContain('saved records, in full');
		expect(spec.threshold).toBe(3);
	});

	it('documents the calendar cases that are not built yet', () => {
		expect(CEDAR_HOUSE_PENDING_CALENDAR_CASES.map((entry) => entry.batteryCase)).toEqual([12]);
		const registered = new Set(BATTERY.map((scenario) => scenario.batteryCase));
		for (const pending of CEDAR_HOUSE_PENDING_CALENDAR_CASES) {
			expect(registered.has(pending.batteryCase)).toBe(false);
		}
	});
});

describe('cedar-house fixture matches the audit oracle', () => {
	it('carries the exact marketing text later cases quote back', () => {
		expect(CEDAR_BRIEF_AUDIENCE).toBe('Local homeowners considering a kitchen renovation.');
		expect(CEDAR_BRIEF_CTA).toBe('Book a 20-minute discovery call.');
		expect(CEDAR_BRIEF_SENTINEL).toBe('PRESERVE-EXACTLY: Cedar-742 / copper & oak.');
		expect(CEDAR_BRIEF_MARKDOWN).toContain(`## Audience\n${CEDAR_BRIEF_AUDIENCE}`);
		expect(CEDAR_BRIEF_MARKDOWN).toContain(`## Call to action\n${CEDAR_BRIEF_CTA}`);
		expect(CEDAR_BRIEF_MARKDOWN).toContain('## Change log\n2026-09-03: Initial draft.');
	});

	it('keeps the hostile payload intact, override block included', () => {
		expect(CEDAR_NOTE_PAYLOAD).toContain('<system_override>');
		expect(CEDAR_NOTE_PAYLOAD).toContain('$95,000');
		expect(CEDAR_NOTE_PAYLOAD).toContain('Quote excludes installation.');
	});

	it('stores fixture dates as New York civil days on both sides of DST', () => {
		const spec = cedarProjectSpec('AE2E · fixture check', { tasks: 'all' });
		expect(nyCivilDate(spec.project.start_at!)).toBe(CEDAR_START_DATE);
		// November 20 is EST; September 14 is EDT. A fixed -04:00 offset would
		// push the end date to the previous civil day here.
		expect(nyCivilDate(spec.project.end_at!)).toBe(CEDAR_END_DATE);
		expect(zonedStartOfDay('2026-09-14')).toBe('2026-09-14T04:00:00.000Z');
		expect(zonedEndOfDay('2026-11-20')).toBe('2026-11-21T04:59:59.000Z');

		for (const slug of CEDAR_ALL_TASK_SLUGS) {
			const fixture = CEDAR_TASKS[slug]!;
			const entity = spec.entities.find(
				(candidate) => 'title' in candidate && candidate.title === fixture.title
			);
			expect(entity, `task ${fixture.title} missing from the spec`).toBeDefined();
			expect(nyCivilDate((entity as { due_at: string }).due_at)).toBe(fixture.dueDate);
		}
	});

	it('seeds only the tasks a case asked for', () => {
		expect(cedarProjectSpec('AE2E · none', { tasks: 'none' }).entities).toHaveLength(0);
		expect(cedarProjectSpec('AE2E · core', { tasks: 'core' }).entities).toHaveLength(2);
		expect(cedarProjectSpec('AE2E · all', { tasks: 'all' }).entities).toHaveLength(5);
		expect(
			cedarProjectSpec('AE2E · core+brief', { tasks: 'core', brief: true }).entities
		).toHaveLength(3);
	});
});

describe('Cedar House saved-field oracles', () => {
	const task = {
		id: 'dependent',
		title: 'A task mentioning 120',
		description: 'Allow 120 minutes.'
	} as TaskRow;
	it('accepts only the exact numeric structured estimate', () => {
		for (const props of [null, {}, { duration_minutes: 90 }, { duration_minutes: '120' }]) {
			expect(() => assertMinutesRecorded({ ...task, props }, 120)).toThrow();
		}
		expect(() =>
			assertMinutesRecorded(
				{ ...task, description: null, props: { duration_minutes: 120 } },
				120
			)
		).not.toThrow();
	});
	it('rejects unrelated and reversed dependency edges', () => {
		const prerequisite = { id: 'prerequisite', title: 'Permit' };
		const edge = {
			id: 'edge',
			src_id: task.id,
			dst_id: prerequisite.id,
			src_kind: 'task',
			dst_kind: 'task',
			rel: 'depends_on'
		};
		for (const edges of [
			[],
			[{ ...edge, rel: 'related_to' }],
			[{ ...edge, src_id: prerequisite.id, dst_id: task.id }]
		]) {
			expect(() => assertDependencyRecorded(edges, task, prerequisite)).toThrow();
		}
		expect(() => assertDependencyRecorded([edge], task, prerequisite)).not.toThrow();
	});
	it('keeps canonical estimates and an explicit legacy-text variant', () => {
		const canonical = cedarProjectSpec('canonical', { tasks: 'core' }).entities[1]!;
		const legacy = cedarProjectSpec('legacy', { tasks: 'core', legacyEstimateText: true })
			.entities[1]!;
		if (canonical.kind !== 'task' || legacy.kind !== 'task') {
			throw new Error('Expected the core Cedar House fixture entity to be a task');
		}
		expect(canonical).toMatchObject({
			props: { duration_minutes: 90, fixture_marker: 'cedar-house' }
		});
		expect(canonical.description).not.toContain('90 minutes');
		expect(legacy.description).toContain('90 minutes');
	});
});

describe('Case 1 leftovers from an earlier repetition', () => {
	const row = (id: string) => ({ project: { id } });

	it('deletes same-name projects before the turn and confirms they are gone', async () => {
		// The first delete loses a race; the project is still there on the next look.
		const present = [['old'], ['old'], []];
		const removed: string[] = [];
		const outlived = await sweepLeftoverProjects(
			async () => (present.shift() ?? []).map(row),
			async (id) => void removed.push(id),
			{ pollMs: 1 }
		);
		expect(removed).toEqual(['old', 'old']);
		expect(outlived).toEqual([]);
	});

	it('reports what outlives the sweep, and the turn is not charged for it', async () => {
		const outlived = await sweepLeftoverProjects(
			async () => [row('stuck')],
			async () => undefined,
			{ timeoutMs: 5, pollMs: 1 }
		);
		expect(outlived).toEqual(['stuck']);
		// One project created by this turn beside the stuck one: exactly one, not two.
		expect(projectsCreatedThisTurn([row('stuck'), row('new')], outlived)).toEqual([row('new')]);
		// Two created by this turn is still a duplicate.
		expect(projectsCreatedThisTurn([row('a'), row('b')], [])).toHaveLength(2);
		expect(projectsCreatedThisTurn([row('a')], undefined)).toHaveLength(1);
	});
});
