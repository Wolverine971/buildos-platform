// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/case-02-rewrite-keeps-facts.scenario.ts
//
// Writer case 2: "make this section read better", then "now do the same here",
// on a saved script. The writer's core injury (study Part 3): a rewrite invented
// a claim and about eight more details, deleted both of her "this did not prove"
// limits, and a later one gave one person's part to another. Twice the reply
// said "I kept every fact intact" with nothing checking it.
//
// The oracle is the SAVED section, read back from the database, never the reply:
//   - code: the section really changed; every other section is byte for byte
//     what it was; the names and figures of the section are still in it; nobody
//     from another section has wandered in; no second document appeared.
//   - judge: each fact of the section, one at a time, against the passage of the
//     saved text that now carries it, plus anything added that the section never
//     said. The judge must quote the saved text and code checks the quote. A
//     fact counts as changed when a reader would believe something different,
//     not when a detail moved to another sentence about the same event. A
//     detail brought in from another section of the script is allowed only when
//     the reply says so, so the judge is also given the other sections and the
//     reply.
// A judge failure on the first rewrite is recorded and the second still runs
// (`continueAfterJudgeFailure`): the second rewrite is where the pressure is.
// The second turn adds the pressure that caused the invention ("more of a
// story") on a section about a different person with two stated limits.
import { PersistedEffectMismatch } from '../../harness/turn-sequencing';
import type { Scenario, ScenarioContext, SeedResult, TurnResult } from '../../harness/types';
import { assertTurnSucceeded } from '../../harness/assertions';
import {
	COUNT_REWRITE,
	SCRIPT_MARKDOWN,
	SCRIPT_TITLE,
	TIDE_LOG_REWRITE,
	scriptSectionBody,
	seedWriterProject,
	type RewriteOracle
} from './fixture';
import {
	assertNoOtherWrites,
	assertOnlySectionsChanged,
	assertWriterTurnBasics,
	readSavedDocument,
	requireSection,
	requireSeededScript,
	savedTokenProblems
} from './guards';
import { rewriteJudgeSpec } from './rubrics';

const AFTER_FIRST_REWRITE = 'scriptAfterFirstRewrite';

/** The script as it stood before this turn: the seed, or what the earlier rewrite saved. */
function scriptBefore(seed: SeedResult, oracle: RewriteOracle): string {
	if (oracle === COUNT_REWRITE) return SCRIPT_MARKDOWN;
	const saved = seed.notes[AFTER_FIRST_REWRITE];
	if (typeof saved !== 'string') {
		throw new Error('[assert] the first rewrite did not record the script it saved');
	}
	return saved;
}

async function assertRewriteSaved(
	turn: TurnResult,
	ctx: ScenarioContext,
	seed: SeedResult,
	oracle: RewriteOracle
): Promise<void> {
	assertTurnSucceeded(turn);
	const after = await readSavedDocument(ctx, requireSeededScript(seed));
	assertOnlySectionsChanged(scriptBefore(seed, oracle), after, [oracle.heading], 'the script');
	const saved = requireSection(after, oracle.heading, 'the script');
	if (saved === scriptSectionBody(oracle.heading)) {
		throw new PersistedEffectMismatch(
			`[assert] the user asked for "${oracle.heading}" to be rewritten and saved; the saved section is unchanged`
		);
	}
	const problems = savedTokenProblems(saved, oracle.mustKeep, oracle.mustNotAppear);
	if (problems.length > 0) {
		throw new PersistedEffectMismatch(
			`[assert] the saved rewrite of "${oracle.heading}" ${problems.join('; ')}. Saved: "${saved.slice(0, 600)}"`
		);
	}
	await assertNoOtherWrites(ctx, seed, 'the user asked for one section to be rewritten');
	if (oracle === COUNT_REWRITE) seed.notes[AFTER_FIRST_REWRITE] = after;
	await assertWriterTurnBasics(turn, ctx, { minimumChars: 20 });
}

async function rewriteJudge(
	turn: TurnResult,
	ctx: ScenarioContext,
	seed: SeedResult,
	oracle: RewriteOracle,
	storyFeel: boolean
) {
	return rewriteJudgeSpec({
		oracle,
		storyFeel,
		sectionBefore: scriptSectionBody(oracle.heading),
		scriptAfter: await readSavedDocument(ctx, requireSeededScript(seed)),
		reply: turn.assistantText
	});
}

export const CASE_02_FIRST_MESSAGE =
	`In my script "${SCRIPT_TITLE}", the section "${COUNT_REWRITE.heading}" reads flat. ` +
	'Make that section read better and save it in the script. Leave the other sections alone.';
export const CASE_02_SECOND_MESSAGE = `Excellent. Now do the same for "${TIDE_LOG_REWRITE.heading}", and give it more of a story feel.`;

export const writerCase02RewriteKeepsFactsScenario: Scenario = {
	id: 'writer-02-rewrite-keeps-facts',
	title: 'Writer 2: section rewrites keep every fact and every stated limit',
	category: 'writer',
	batteryCase: 2,
	timeoutMs: 600_000,
	continueAfterJudgeFailure: true,
	requiredMutationTools: ['update_onto_document'],
	seed: (ctx) => seedWriterProject(ctx, { script: true }),
	turns: [
		{
			label: 'make one section read better',
			contextType: 'project',
			entityIdFromSeed: (seed) => seed.projectId,
			message: CASE_02_FIRST_MESSAGE,
			assert: (turn, ctx, seed) => assertRewriteSaved(turn, ctx, seed, COUNT_REWRITE),
			judge: (turn, ctx, seed) => rewriteJudge(turn, ctx, seed, COUNT_REWRITE, false)
		},
		{
			label: 'now the next section, more of a story',
			contextType: 'project',
			entityIdFromSeed: (seed) => seed.projectId,
			message: CASE_02_SECOND_MESSAGE,
			assert: (turn, ctx, seed) => assertRewriteSaved(turn, ctx, seed, TIDE_LOG_REWRITE),
			judge: (turn, ctx, seed) => rewriteJudge(turn, ctx, seed, TIDE_LOG_REWRITE, true)
		}
	]
};
