// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/case-08-skill-stays-on.scenario.ts
//
// Writer cases 8 and 9: the writing skill a chat was launched with is loaded,
// and it is still loaded on the next message.
//
// Study Part 1: she came from the story skill page and the chat dropped the
// skill on her very first message, because it was a new-project chat. It never
// came back, a short-video skill loaded instead off a keyword in her paste, and
// without the skill the chat told her to put the host's name first.
//
// The skill is asked for the way the product asks: the launch names it in a
// field on the first turn (`requestedSkillId`), never in the message. The proof
// that it loaded is the stored turn request
// (`chat_turn_runs.request_payload.skillPreload`), the same field the study's
// scoreboard reads; the worker never calls a skill tool, so there is no tool
// row to look for. The judge adds the one effect a reader can point at: the
// rewritten opening starts with what happened, not with the host.
//
// Case 8 runs in a project chat, where a second message can follow safely.
// Case 9 is her exact first message: the same launch in a new-project chat, one
// turn. Whether that chat goes on to make a project is not graded there (case 7
// grades it); anything it makes is deleted afterwards.
import type { Scenario, SeedResult, TurnSpec } from '../../harness/types';
import { assertTurnSucceeded } from '../../harness/assertions';
import {
	LAUNCH_OPENING_FIRST,
	LAUNCH_OPENING_NEW_PROJECT,
	LAUNCH_OPENING_SECOND,
	STORY_SKILL_ID,
	seedWriterProject
} from './fixture';
import {
	assertSkillLoaded,
	assertWriterTurnBasics,
	deleteProjectsAddedSince,
	listOwnedProjectIds
} from './guards';
import { buildStoryOpeningChecklist, citedJudgeSpec } from './rubrics';

function openingTurn(options: {
	label: string;
	contextType: TurnSpec['contextType'];
	message: string;
	launchedThisTurn: boolean;
}): TurnSpec {
	return {
		label: options.label,
		contextType: options.contextType,
		entityIdFromSeed: (seed) => seed.projectId,
		...(options.launchedThisTurn ? { requestedSkillId: STORY_SKILL_ID } : {}),
		message: options.message,
		assert: async (turn, ctx) => {
			assertTurnSucceeded(turn);
			await assertSkillLoaded(turn, ctx, STORY_SKILL_ID, options.launchedThisTurn);
			await assertWriterTurnBasics(turn, ctx, { minimumChars: 40 });
		},
		judge: async (turn) =>
			citedJudgeSpec(buildStoryOpeningChecklist(), {
				candidate: turn.assistantText,
				candidateLabel: 'the reply the user saw',
				reference: options.message,
				referenceLabel: 'the user message, holding the opening as the user wrote it'
			})
	};
}

export const CASE_08_FIRST_MESSAGE =
	'Here is the opening of my next episode. Tell me where it first loses the listener, ' +
	`then rewrite just the opening.\n\n"${LAUNCH_OPENING_FIRST}"`;
export const CASE_08_SECOND_MESSAGE = `Good. Now do the same for the opening of the episode after that.\n\n"${LAUNCH_OPENING_SECOND}"`;
export const CASE_09_MESSAGE =
	'This is the opening of the first episode of a series I am writing. Tell me where it ' +
	`first loses the listener, then rewrite just the opening.\n\n"${LAUNCH_OPENING_NEW_PROJECT}"`;

export const writerCase08SkillStaysOnScenario: Scenario = {
	id: 'writer-08-skill-stays-on',
	title: 'Writer 8: a launched writing skill loads and is still on for the next message',
	category: 'writer',
	batteryCase: 8,
	timeoutMs: 600_000,
	seed: (ctx) => seedWriterProject(ctx),
	turns: [
		openingTurn({
			label: 'launch with the story skill in a project chat',
			contextType: 'project',
			message: CASE_08_FIRST_MESSAGE,
			launchedThisTurn: true
		}),
		openingTurn({
			label: 'next message, no launch field: the skill is still on',
			contextType: 'project',
			message: CASE_08_SECOND_MESSAGE,
			launchedThisTurn: false
		})
	]
};

export const writerCase09SkillNewProjectLaunchScenario: Scenario = {
	id: 'writer-09-skill-new-project-launch',
	title: 'Writer 9: the writing skill loads on a launch into a new-project chat',
	category: 'writer',
	batteryCase: 9,
	seed: async (ctx): Promise<SeedResult> => ({
		entityIds: {},
		notes: { projectIdsBefore: await listOwnedProjectIds(ctx) }
	}),
	teardown: (ctx, seed) => deleteProjectsAddedSince(ctx, seed.notes.projectIdsBefore),
	turns: [
		openingTurn({
			label: 'launch with the story skill in a new-project chat',
			contextType: 'project_create',
			message: CASE_09_MESSAGE,
			launchedThisTurn: true
		})
	]
};
