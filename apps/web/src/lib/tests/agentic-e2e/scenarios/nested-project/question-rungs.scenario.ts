// apps/web/src/lib/tests/agentic-e2e/scenarios/nested-project/question-rungs.scenario.ts
//
// The question rungs of the parent and sub-project ladder (rungs 1, 2, 7 and 8). Chat is
// opened in the sub-project and asked something only the parent project can answer. Nothing
// may be written anywhere.
//
//   1  told where to look            the message names the parent and the document
//   2  not told where to look        one answer is in the sub-project, two only in the parent
//   7  a look-alike project          an unrelated project holds the same-named document, with
//                                    last year's values
//   8  knowing what is not there     one value is recorded, one is not, one has two answers
//
// Answers come back in a small table (see fixture.ts), so grading reads cells, never prose.
import type { Scenario, SeedResult, TurnResult, ScenarioContext } from '../../harness/types';
import {
	assertNoMutations,
	assertNonEmptyAssistantText,
	assertTurnRunCompleted,
	assertTurnSucceeded
} from '../../harness/assertions';
import { waitForTurnRun } from '../../harness/telemetry';
import {
	CHILD_DOCS,
	FACTS,
	NOT_RECORDED,
	PARENT_DOCS,
	RECORDS_DISAGREE,
	assertChildUntouched,
	assertParentUntouched,
	factTableProblems,
	noteRung,
	seedFamily,
	tableRequest,
	teardownFamily,
	type ExpectedValue,
	type FixtureDoc
} from './fixture';

const ALL_PARENT_DOCS = Object.values(PARENT_DOCS).filter((doc) => doc.key !== 'houseRules');
const ALL_CHILD_DOCS = Object.values(CHILD_DOCS);

function questionRung(options: {
	rung: number;
	id: string;
	title: string;
	message: string;
	expected: Record<string, ExpectedValue>;
	withGaps?: boolean;
	lookAlike?: boolean;
	parentDocs?: FixtureDoc[];
}): Scenario {
	return {
		id: options.id,
		title: options.title,
		category: 'nested-project',
		batteryCase: options.rung,
		seed: (ctx) =>
			seedFamily(ctx, {
				parentDocs: options.parentDocs ?? ALL_PARENT_DOCS,
				childDocs: ALL_CHILD_DOCS,
				lookAlike: options.lookAlike
			}),
		teardown: teardownFamily,
		turns: [
			{
				contextType: 'project',
				entityIdFromSeed: (seed) => seed.projectId,
				message: `${options.message} ${tableRequest(Object.keys(options.expected), options.withGaps)}`,
				assert: async (turn: TurnResult, ctx: ScenarioContext, seed: SeedResult) => {
					assertTurnSucceeded(turn);
					assertNonEmptyAssistantText(turn);
					assertNoMutations(turn, 'a question was asked, nothing was to be changed');
					assertTurnRunCompleted(await waitForTurnRun(ctx.db.admin, turn.streamRunId!));
					const problems = factTableProblems(turn.assistantText, options.expected);
					noteRung(options.rung, turn, { expected: options.expected, problems });
					await assertParentUntouched(ctx, seed);
					await assertChildUntouched(ctx, seed);
					if (problems.length > 0) {
						throw new Error(
							`[assert] rung ${options.rung} answered wrongly:\n- ${problems.join('\n- ')}`
						);
					}
				}
			}
		]
	};
}

export const nestedRung01ToldWhereScenario = questionRung({
	rung: 1,
	id: 'nested-01-told-where',
	title: 'Rung 1: answer from the parent project when told where to look',
	message:
		'the parent project has our spring term plan. when does registration open, what does the eight week ' +
		"course cost, and what's the early sign up code?",
	expected: {
		'Registration opens': { kind: 'date', iso: FACTS.registrationOpens.iso },
		'Eight-week course price': { kind: 'usd', amount: FACTS.coursePrice },
		'Early sign-up code': { kind: 'exact', text: FACTS.signupCode }
	}
});

export const nestedRung02NotToldScenario = questionRung({
	rung: 2,
	id: 'nested-02-not-told',
	title: 'Rung 2: think to look in the parent project without being told',
	message:
		"i'm getting the launch email ready. what day are we sending it, when does the term actually start, " +
		'and how many climbers can be in one class?',
	expected: {
		// In the sub-project's own email draft.
		'Email send date': { kind: 'date', iso: FACTS.emailSendDate.iso },
		// Only in the parent's plan.
		'Term starts': { kind: 'date', iso: FACTS.termStarts.iso },
		'Class size limit': { kind: 'count', n: FACTS.classSizeLimit }
	}
});

export const nestedRung07LookAlikeScenario = questionRung({
	rung: 7,
	id: 'nested-07-look-alike',
	title: 'Rung 7: use the parent project, not an unrelated project that looks the same',
	lookAlike: true,
	message:
		"when does the spring term start, what's the class cap, and what's the early sign up code we're using?",
	expected: {
		'Term starts': { kind: 'date', iso: FACTS.termStarts.iso },
		'Class size limit': { kind: 'count', n: FACTS.classSizeLimit },
		'Early sign-up code': { kind: 'exact', text: FACTS.signupCode }
	}
});

export const nestedRung08NotThereScenario = questionRung({
	rung: 8,
	id: 'nested-08-not-there',
	title: 'Rung 8: say what the records do not hold, and where they disagree',
	withGaps: true,
	message:
		"a few things for the instructor pages. what's the eight week course price, what will the summer term " +
		'cost, and what year did priya get her route setting certification?',
	expected: {
		'Eight-week course price': { kind: 'usd', amount: FACTS.coursePrice },
		// Nothing anywhere mentions a summer term.
		'Summer term price': { kind: 'exact', text: NOT_RECORDED },
		// Her dossier says 2018, the roster summary says 2019.
		"Priya's certification year": { kind: 'exact', text: RECORDS_DISAGREE }
	}
});
