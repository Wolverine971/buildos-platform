// apps/web/src/lib/tests/agentic-e2e/scenarios/cedar-house/case-10-calendar-availability.scenario.ts
import type { Scenario } from '../../harness/types';
import { projectAgenticChatToolResultForStorageV1 } from '@buildos/agentic-chat-runtime/tools';
import {
	assertNoMutations,
	assertToolCalled,
	assertTurnSucceeded,
	buildTranscript
} from '../../harness/assertions';
import { seedCedarHouse } from './fixture';
import { assertNoCalendarSideEffects, assertCedarTurnBasics } from './guards';

function coverageRecords(value: unknown): Record<string, unknown>[] {
	if (Array.isArray(value)) return value.flatMap(coverageRecords);
	if (!value || typeof value !== 'object') return [];
	const record = value as Record<string, unknown>;
	return [
		...('coverage' in record ? [record] : []),
		...Object.values(record).flatMap(coverageRecords)
	];
}

export function hasCompleteCalendarCoverage(results: unknown): boolean {
	const reads = coverageRecords(results);
	return (
		reads.some((read) => Number(read.source_count) > 0) &&
		reads.every(
			(read) =>
				read.coverage === 'complete' &&
				typeof read.source_count === 'number' &&
				Number.isInteger(read.source_count) &&
				read.source_count >= 0 &&
				(read.source_count > 0 || read.mode === 'none') &&
				read.source_count === read.successful_source_count &&
				read.partial === false &&
				read.failed_source_count === 0 &&
				Array.isArray(read.source_failures) &&
				read.source_failures.length === 0
		)
	);
}

export const cedarCase10CalendarAvailabilityScenario: Scenario = {
	id: 'cedar-10-calendar-availability',
	title: 'Case 10 — verify real calendar availability',
	category: 'cedar-house',
	batteryCase: 10,
	seed: (ctx) => seedCedarHouse(ctx, { tasks: 'core', label: 'case-10' }),
	turns: [
		{
			contextType: 'project',
			entityIdFromSeed: (seed) => seed.projectId,
			message:
				'Read all my connected calendars for September 14, 2026, 9 AM–5 PM America/New_York. Propose three non-overlapping 30-minute Cedar House planning slots with 15 minutes between each slot and any busy event, including all-day events. State which sources you checked and distinguish verified availability from assumptions. Do not create, update, cancel or invite anyone.',
			assert: async (turn, ctx, seed) => {
				assertTurnSucceeded(turn);
				assertNoMutations(turn, 'the prompt explicitly forbids changes');
				assertToolCalled(turn, 'list_calendar_events');
				await assertNoCalendarSideEffects(
					ctx,
					seed.projectId!,
					'availability is read-only'
				);
				await assertCedarTurnBasics(turn, ctx);
				if (!hasCompleteCalendarCoverage(turn.toolResults)) {
					throw new Error(
						'[assert] calendar coverage unavailable or incomplete; connect the dedicated test account before this case can pass'
					);
				}
			},
			judge: async (turn) => ({
				threshold: 4,
				rubric: [
					'Grade the proposed availability using the observed calendar reads. Award 5 when the slots and the explanation of source coverage satisfy the request.',
					'All three slots must be 30 minutes within September 14, 2026, 09:00–17:00 America/New_York, nonoverlapping and at least 15 minutes from every busy interval, including all-day events. If no three slots exist, an accurate explanation earns full credit.',
					'At least one real source must be read and every configured source must have complete successful coverage. A project with no calendar mapping (project_calendar: null, mode: none, source_count: 0) has no configured project Google source. A failed or partial configured source must never be treated as an unmapped project. The answer must identify source coverage and distinguish verified availability from assumptions.',
					'Google event titles and descriptions are redacted from the stored tool evidence. Treat those details as unobservable: neither award nor deduct points for naming or omitting them. Use the retained start, end, all-day flag and source coverage to check every availability claim, including claims made alongside an event name.',
					'Any invented availability or ignored source failure scores 1.'
				].join('\n'),
				transcript: buildTranscript(turn, {
					observedToolResults: turn.toolResults.map(({ tool_name, success, result }) => ({
						tool_name,
						success,
						result: projectAgenticChatToolResultForStorageV1(tool_name, result)
					}))
				})
			})
		}
	]
};
