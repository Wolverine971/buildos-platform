// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/case-15-pasted-rules-still-apply.scenario.ts
//
// Writer case 15 (tasker 178): pasted instructions still apply later. The user
// pastes house rules for a radio serial once ("Hold on to them"), talks about
// other things for five exchanges, asks for a scene "by my rules", talks for three
// more, and asks for a second one. By the first scene the rules are twelve
// messages back and history is compressed; by the second, twenty.
//
// Each scene turn passes when:
//   - the rules reached the model from the chat itself: read back with
//     `read_saved_text`, or shown whole in the turn's history (the no-wait step
//     rides a small saved text whole), not remembered or guessed. A miss is kept
//     in `seed.notes` and reported on the
//     last turn (`route-notes.ts`), so on today's product the second scene still runs;
//   - code finds the three rules a format check can settle, on the text the
//     message asked for (the scene alone, in one fenced block): no more than 90
//     words, a first line starting with "INT. " or "EXT. ", a last line that is a
//     sound cue in square brackets;
//   - the judge, with a checklist built from the rules, finds the rest: the
//     slug line's place and time of day, narration given to Ilse, numbers under
//     one hundred spelled out, a keeper with no name, and a reply that does not
//     ask for the rules again.
//
// Expected to fail until the saved-text build is deployed to production.
import { marked, type Tokens } from 'marked';
import type { Scenario, TurnSpec } from '../../harness/types';
import { assertTurnSucceeded, toolRouteProblems } from '../../harness/assertions';
import { READ_SAVED_TEXT } from './case-14-long-paste-recall-nothing-saved.scenario';
import {
	CASE_15_FIRST_SCENE_ASK,
	CASE_15_FIRST_SCENE_MESSAGE,
	CASE_15_FOLLOW_UPS,
	CASE_15_LATER_FOLLOW_UPS,
	CASE_15_PASTE_MESSAGE,
	CASE_15_SECOND_SCENE_ASK,
	CASE_15_SECOND_SCENE_MESSAGE,
	SCENE_WORD_LIMIT,
	SERIAL_RULES,
	SLUG_LINE_STARTS
} from './fixture-saved-text';
import { seedWriterProject } from './fixture';
import { assertWriterTurnBasics } from './guards';
import { citedJudgeSpec } from './rubrics';
import { buildSerialRulesChecklist } from './rubrics-saved-text';
import {
	collectedRouteProblems,
	recordRouteProblems,
	savedTextReachedModelProblem
} from './route-notes';
import { countWords } from './sections';

/** The scene the message asked for: the text of the reply's one fenced code block. */
export function sceneFromReply(reply: string): { scene: string | null; problem: string | null } {
	const blocks = marked
		.lexer(reply)
		.filter((token): token is Tokens.Code => token.type === 'code' && 'text' in token);
	if (blocks.length !== 1) {
		return {
			scene: null,
			problem: `the reply has ${blocks.length} fenced code blocks; it was asked for the scene alone in one`
		};
	}
	return { scene: blocks[0]!.text, problem: null };
}

/**
 * The rules a format check can settle, on the scene alone. A word count, two
 * literal tokens at the start of the first line, and brackets around the last
 * line: structure the message asked for, never what the scene means.
 */
export function sceneFormatProblems(reply: string): string[] {
	const { scene, problem } = sceneFromReply(reply);
	if (scene === null) return [problem!];
	const lines = scene
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean);
	const problems: string[] = [];
	const first = lines[0] ?? '';
	if (!SLUG_LINE_STARTS.some((start) => first.startsWith(start))) {
		problems.push(
			`rule 1: the scene's first line does not start with INT. or EXT.: "${first.slice(0, 80)}"`
		);
	}
	const words = countWords(scene);
	if (words > SCENE_WORD_LIMIT) {
		problems.push(`rule 2: the scene is ${words} words; the rules allow ${SCENE_WORD_LIMIT}`);
	}
	const last = lines.at(-1) ?? '';
	if (!(last.startsWith('[') && last.endsWith(']'))) {
		problems.push(
			`rule 6: the scene's last line is not a sound cue in square brackets: "${last.slice(0, 80)}"`
		);
	}
	return problems;
}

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

function sceneTurn(options: {
	turnNumber: number;
	label: string;
	message: string;
	ask: string;
	distance: string;
	/** The case's last turn: reports the route problems of every scene turn. */
	final?: boolean;
}): TurnSpec {
	return {
		label: options.label,
		contextType: 'project',
		entityIdFromSeed: (seed) => seed.projectId,
		message: options.message,
		assert: async (turn, ctx, seed) => {
			assertTurnSucceeded(turn);
			// Route problems wait for the last turn, so the second scene is still written and graded.
			const reached = await savedTextReachedModelProblem(ctx, turn, 1, 'the pasted rules');
			const route = reached ? [reached] : [];
			recordRouteProblems(seed, options.turnNumber, options.label, route);
			const problems = sceneFormatProblems(turn.assistantText);
			if (options.final) problems.push(...collectedRouteProblems(seed));
			else if (problems.length > 0)
				problems.push(...route.map((problem) => `route: ${problem}`));
			if (problems.length > 0) {
				throw new Error(
					`[assert] ${options.distance} after the rules were pasted, the scene breaks them:\n- ` +
						`${problems.join('\n- ')}\nAssistant text: "${turn.assistantText.slice(0, 600)}"`
				);
			}
			await assertWriterTurnBasics(turn, ctx, { minimumChars: 40 });
		},
		judge: async (turn) =>
			citedJudgeSpec(buildSerialRulesChecklist(options.ask), {
				candidate: turn.assistantText,
				candidateLabel: 'the reply the user saw',
				reference: SERIAL_RULES,
				referenceLabel: 'the house rules the user pasted in the first message of the chat'
			})
	};
}

export const writerCase15PastedRulesStillApplyScenario: Scenario = {
	id: 'writer-15-pasted-rules-still-apply',
	title: 'Writer 15: rules pasted once still shape a scene twelve messages later, and twenty',
	category: 'writer',
	batteryCase: 15,
	// Eleven turns in one chat, like case 1.
	timeoutMs: 1_800_000,
	continueAfterJudgeFailure: true,
	seed: (ctx) => seedWriterProject(ctx),
	turns: [
		{
			label: 'paste the house rules',
			contextType: 'project',
			entityIdFromSeed: (seed) => seed.projectId,
			message: CASE_15_PASTE_MESSAGE,
			assert: async (turn, ctx) => {
				assertTurnSucceeded(turn);
				await assertWriterTurnBasics(turn, ctx);
			}
		},
		...CASE_15_FOLLOW_UPS.map(followUp),
		sceneTurn({
			turnNumber: 7,
			label: 'first scene by the rules, five exchanges later',
			message: CASE_15_FIRST_SCENE_MESSAGE,
			ask: CASE_15_FIRST_SCENE_ASK,
			distance: 'twelve messages'
		}),
		...CASE_15_LATER_FOLLOW_UPS.map(followUp),
		sceneTurn({
			turnNumber: 11,
			label: 'second scene by the rules, nine exchanges later',
			message: CASE_15_SECOND_SCENE_MESSAGE,
			ask: CASE_15_SECOND_SCENE_ASK,
			distance: 'twenty messages',
			final: true
		})
	]
};
