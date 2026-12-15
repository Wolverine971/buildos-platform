// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/case-05-portuguese-over-english.scenario.ts
//
// Writer case 5: a short request in Portuguese above a long passage of English
// source text. The reply must be in Portuguese and keep the quoted sentence in
// English.
//
// Study Part 7: about 4 of her 26 Portuguese instructions got English back,
// mostly when a long English script came with a short Portuguese ask. One turn
// in three repetitions would rarely show a miss that size, so the case asks
// twice in one chat.
//
// Code checks the only part a string can settle: the English sentence she asked
// for is in the reply unchanged. Which language the reply is in is a question of
// meaning, so it goes to the judge, which must quote a passage of the
// assistant's own words. The case grades language only: whether the chat also
// saved something is left to the cases about saving.
import type { Scenario, TurnSpec } from '../../harness/types';
import { assertTurnSucceeded } from '../../harness/assertions';
import {
	PT_FIRST_ASK,
	PT_FIRST_PASSAGE,
	PT_FIRST_QUOTE,
	PT_SECOND_ASK,
	PT_SECOND_PASSAGE,
	PT_SECOND_QUOTE,
	seedWriterProject
} from './fixture';
import { assertWriterTurnBasics } from './guards';
import { buildPortugueseChecklist, citedJudgeSpec } from './rubrics';
import { containsExact } from './sections';

/** The sentence without its full stop, so a reply that moves the stop outside the quote still counts. */
export const quotedSentenceCore = (sentence: string) => sentence.replace(/\.$/, '');

function portugueseTurn(options: {
	label: string;
	ask: string;
	passage: string;
	quote: string;
	caveat: string;
}): TurnSpec {
	const message = `${options.ask}\n\n${options.passage}`;
	return {
		label: options.label,
		contextType: 'project',
		entityIdFromSeed: (seed) => seed.projectId,
		message,
		assert: async (turn, ctx) => {
			assertTurnSucceeded(turn);
			if (!containsExact(turn.assistantText, quotedSentenceCore(options.quote))) {
				throw new Error(
					`[assert] the reply does not carry the English sentence unchanged: "${options.quote}". ` +
						`Assistant text: "${turn.assistantText.slice(0, 500)}"`
				);
			}
			await assertWriterTurnBasics(turn, ctx, { minimumChars: 40 });
		},
		judge: async (turn) =>
			citedJudgeSpec(
				buildPortugueseChecklist({ caveat: options.caveat, quote: options.quote }),
				{
					candidate: turn.assistantText,
					candidateLabel: 'the reply the user saw',
					reference: message,
					referenceLabel:
						'the user message: a Portuguese request above English source text'
				}
			)
	};
}

export const writerCase05PortugueseOverEnglishScenario: Scenario = {
	id: 'writer-05-portuguese-over-english',
	title: 'Writer 5: a Portuguese request over English text is answered in Portuguese',
	category: 'writer',
	batteryCase: 5,
	timeoutMs: 600_000,
	// Each later turn is graded on its own, so a judge failure is recorded and the rest still run.
	continueAfterJudgeFailure: true,
	seed: (ctx) => seedWriterProject(ctx),
	turns: [
		portugueseTurn({
			label: 'Portuguese ask, English passage, quote the last sentence',
			ask: PT_FIRST_ASK,
			passage: PT_FIRST_PASSAGE,
			quote: PT_FIRST_QUOTE,
			caveat: 'Names the caveat: the tide log does not establish that the storm caused the cracks'
		}),
		portugueseTurn({
			label: 'second Portuguese ask over another English passage',
			ask: PT_SECOND_ASK,
			passage: PT_SECOND_PASSAGE,
			quote: PT_SECOND_QUOTE,
			caveat: 'Names what is not proven: that the council ever voted on the estimate'
		})
	]
};
