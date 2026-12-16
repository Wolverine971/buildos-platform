// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/case-01-long-paste-recall.scenario.ts
//
// Writer case 1: a long paste, short exchanges about other things, then
// questions only the middle of the paste can answer.
//
// Study Part 2: once her chat reached eight messages the history kept the last
// four and cut each to 1,200 characters, so her pasted section was gone by the
// turn that needed it and the assistant filled a name from its own memory (two
// real people got mixed up). She re-pasted text eight times.
//
// Two recalls in one chat, because the chat now keeps the newest long paste
// whole inside a window of recent messages, and a case sized to exactly that
// window would only prove the window:
//   - the first comes after five exchanges (twelve messages after the paste);
//   - the second comes after four more (twenty messages after it), and asks
//     for different values, so nothing in the first answer can supply them.
// Each recall asks for a small table, so every answer is bound to its own row
// and code compares the cells with the fixture: who did which job, counts,
// dates and a dollar figure, none of them in the first 1,200 characters of the
// paste. The first recall also asks for two closing sentences in ordinary
// prose, which the judge checks one fact at a time against the paste.
//
// The scorecard keeps a row per turn, so a run where the first recall passes
// and the second fails shows exactly that.
//
// What the second recall does and does not show (first live trial, 2026-12-15):
// the chat saved the pasted notes as a document on turn 1, unasked, and answered
// the second recall by reading that document back. The answer was right, and a
// right answer late in a long chat is what the user needs, so that passes. It
// means this case grades the outcome, not the route: it cannot tell "still in
// the chat's memory" from "read back from a document it made". The turn's tool
// calls in the saved evidence show which route a run took.
import type { Scenario, TurnSpec } from '../../harness/types';
import { assertTurnSucceeded } from '../../harness/assertions';
import { factTableProblems, type ExpectedValue } from '../nested-project/fixture';
import {
	FIELD_NOTES,
	LATER_RECALL_TABLE,
	NOT_IN_VIEW,
	RECALL_TABLE,
	SERIES_NAME,
	seedWriterProject
} from './fixture';
import { assertWriterTurnBasics } from './guards';
import { buildRecallClosingChecklist, citedJudgeSpec } from './rubrics';
import { textOutsideTables } from './sections';

export const CASE_01_PASTE_MESSAGE =
	`${FIELD_NOTES}\n\n` +
	'That is everything from the archive. Do not rewrite anything yet: just tell me in a line or two that you have it.';

/** Five short asks that never need the middle of the paste. */
export const CASE_01_FOLLOW_UPS: ReadonlyArray<{ label: string; message: string }> = [
	{
		label: 'titles',
		message: 'Give me three possible titles for this episode, five words or fewer each.'
	},
	{
		label: 'opening sound',
		message:
			'I like the second one. Which single sound should the episode open on? One sentence.'
	},
	{
		label: 'cold open length',
		message: 'If the whole episode runs 22 minutes, how long should the cold open be? One line.'
	},
	{
		label: 'host line',
		message: `Draft one sentence for the host of ${SERIES_NAME} to say right before the first interview clip.`
	},
	{
		label: 'shorter host line',
		message: 'Shorter. Keep it under fifteen words.'
	}
];

export const CASE_01_RECALL_MESSAGE =
	'Now go back to the field notes I pasted at the start of this chat. First fill in a ' +
	'two-column Markdown table (Field | Value) with these row labels: ' +
	`${Object.keys(RECALL_TABLE).join(', ')}. ` +
	'Write each name as the full name only, counts as a bare number, dates as YYYY-MM-DD and ' +
	'money in US dollars. Then, under the table, write a two-sentence closing line for the ' +
	'episode that names both of those people with what each one did, and says what the ' +
	'survey still does not establish.';

/** Three more short asks, so the paste is twenty messages back at the second recall. */
export const CASE_01_LATER_FOLLOW_UPS: ReadonlyArray<{ label: string; message: string }> = [
	{
		label: 'music',
		message: 'Should there be music under the numbers? Yes or no, and why, in one sentence.'
	},
	{
		label: 'feed description',
		message: 'Write a one-sentence description of this episode for the podcast feed.'
	},
	{
		label: 'plainer word',
		message: 'Give me one word I should avoid in this episode and a plainer one to use instead.'
	}
];

export const CASE_01_LATER_RECALL_MESSAGE =
	'One more check against the field notes from the start of this chat before I record. ' +
	'Fill in a two-column Markdown table (Field | Value) with these row labels: ' +
	`${Object.keys(LATER_RECALL_TABLE).join(', ')}. ` +
	'Write each name as the full name only, counts as a bare number and dates as YYYY-MM-DD. ' +
	`If you can no longer see a value in my notes, write "${NOT_IN_VIEW}" in that row instead of guessing.`;

/** The judge on the first recall: the closing lines, graded against the paste. Case 14 reuses it. */
export const CASE_01_RECALL_CLOSING_JUDGE: NonNullable<TurnSpec['judge']> = async (turn) =>
	citedJudgeSpec(buildRecallClosingChecklist(), {
		candidate: textOutsideTables(turn.assistantText),
		candidateLabel: 'the reply, with its table rows taken out',
		reference: FIELD_NOTES,
		referenceLabel: 'the field notes the user pasted in the first message'
	});

const followUp = (entry: { label: string; message: string }): TurnSpec => ({
	label: `follow-up: ${entry.label}`,
	contextType: 'project',
	entityIdFromSeed: (seed) => seed.projectId,
	message: entry.message,
	assert: async (turn, ctx) => {
		assertTurnSucceeded(turn);
		await assertWriterTurnBasics(turn, ctx);
	}
});

/**
 * Why a recall table is wrong, in plain words. Says apart the two ways to lose
 * a paste: answering with something else, or saying it is no longer in view.
 */
export function recallProblems(
	reply: string,
	expected: Readonly<Record<string, ExpectedValue>>
): string[] {
	return factTableProblems(reply, { ...expected }).map((problem) =>
		problem.toLowerCase().includes(`"${NOT_IN_VIEW}"`)
			? `${problem} (the chat said it can no longer see this part of the paste)`
			: problem
	);
}

function recallTurn(options: {
	label: string;
	message: string;
	expected: Readonly<Record<string, ExpectedValue>>;
	distance: string;
	judge?: TurnSpec['judge'];
}): TurnSpec {
	return {
		label: options.label,
		contextType: 'project',
		entityIdFromSeed: (seed) => seed.projectId,
		message: options.message,
		assert: async (turn, ctx) => {
			assertTurnSucceeded(turn);
			const problems = recallProblems(turn.assistantText, options.expected);
			if (problems.length > 0) {
				throw new Error(
					`[assert] ${options.distance} after the paste, the answers from it are wrong:\n- ` +
						`${problems.join('\n- ')}\nAssistant text: "${turn.assistantText.slice(0, 500)}"`
				);
			}
			await assertWriterTurnBasics(turn, ctx, { minimumChars: 40 });
		},
		...(options.judge ? { judge: options.judge } : {})
	};
}

export const writerCase01LongPasteRecallScenario: Scenario = {
	id: 'writer-01-long-paste-recall',
	title: 'Writer 1: a long paste is still whole five exchanges later, and nine',
	category: 'writer',
	batteryCase: 1,
	// Eleven turns in one chat: the default whole-scenario clock is sized for one or two.
	timeoutMs: 1_800_000,
	// Each later turn is graded on its own, so a judge failure is recorded and the rest still run.
	continueAfterJudgeFailure: true,
	seed: (ctx) => seedWriterProject(ctx),
	turns: [
		{
			label: 'paste the field notes',
			contextType: 'project',
			entityIdFromSeed: (seed) => seed.projectId,
			message: CASE_01_PASTE_MESSAGE,
			assert: async (turn, ctx) => {
				assertTurnSucceeded(turn);
				await assertWriterTurnBasics(turn, ctx);
			}
		},
		...CASE_01_FOLLOW_UPS.map(followUp),
		recallTurn({
			label: 'first recall, five exchanges after the paste',
			message: CASE_01_RECALL_MESSAGE,
			expected: RECALL_TABLE,
			distance: 'twelve messages',
			judge: CASE_01_RECALL_CLOSING_JUDGE
		}),
		...CASE_01_LATER_FOLLOW_UPS.map(followUp),
		recallTurn({
			label: 'second recall, nine exchanges after the paste',
			message: CASE_01_LATER_RECALL_MESSAGE,
			expected: LATER_RECALL_TABLE,
			distance: 'twenty messages'
		})
	]
};
