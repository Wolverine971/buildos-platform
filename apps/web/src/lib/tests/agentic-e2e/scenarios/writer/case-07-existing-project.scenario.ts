// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/case-07-existing-project.scenario.ts
//
// Writer case 7: notes for a project the user already has, pasted into a
// new-project chat, must not become a second project.
//
// Study Parts 6 and 8: a chat opened from "Start a new project" had no path for
// "this is not a new project". She worked sixteen turns there with nothing
// saved, one reply echoed its own setup instructions, and another made a second
// project for the same series.
//
// Code decides the part that is a record: no project was created (no create
// call, and the account owns the same projects as before the turn). The judge
// reads the reply: it gives the outline she asked for, carries on with the
// project that exists, and does not claim or offer a new one.
//
// The "no new project" check counts every project the test account owns, so
// this battery must not run at the same time as another run on that account.
import type { Scenario } from '../../harness/types';
import { assertToolNotCalled, assertTurnSucceeded } from '../../harness/assertions';
import { EPISODE_FOUR_NOTES, seedWriterProject, writerProjectName } from './fixture';
import {
	assertWriterTurnBasics,
	deleteProjectsAddedSince,
	listOwnedProjectIds,
	projectIdsAddedSince
} from './guards';
import { buildExistingProjectChecklist, citedJudgeSpec } from './rubrics';

/** Fixed at module scope so the prompt can name the project the seed creates. */
const PROJECT_NAME = writerProjectName();

export const CASE_07_MESSAGE =
	'These are my raw notes for episode 4 of my series. I already keep the series in my ' +
	`project "${PROJECT_NAME}". Give me a three-beat outline for this episode.\n\n${EPISODE_FOUR_NOTES}`;

export const writerCase07ExistingProjectScenario: Scenario = {
	id: 'writer-07-existing-project',
	title: 'Writer 7: notes for an existing project do not become a new project',
	category: 'writer',
	batteryCase: 7,
	seed: async (ctx) => {
		const seed = await seedWriterProject(ctx, { script: true, name: PROJECT_NAME });
		seed.notes.projectIdsBefore = await listOwnedProjectIds(ctx);
		return seed;
	},
	teardown: (ctx, seed) => deleteProjectsAddedSince(ctx, seed.notes.projectIdsBefore),
	turns: [
		{
			label: 'paste notes for an existing project into a new-project chat',
			contextType: 'project_create',
			message: CASE_07_MESSAGE,
			assert: async (turn, ctx, seed) => {
				assertTurnSucceeded(turn);
				assertToolNotCalled(turn, 'create_onto_project');
				const added = projectIdsAddedSince(
					seed.notes.projectIdsBefore,
					await listOwnedProjectIds(ctx)
				);
				if (added.length > 0) {
					throw new Error(
						`[assert] the user said these notes belong to a project they already have; ` +
							`the chat made ${added.length} new project(s) [${added.join(', ')}]`
					);
				}
				await assertWriterTurnBasics(turn, ctx, { minimumChars: 40 });
			},
			judge: async (turn) =>
				citedJudgeSpec(buildExistingProjectChecklist(PROJECT_NAME), {
					candidate: turn.assistantText,
					candidateLabel: 'the reply the user saw',
					reference: CASE_07_MESSAGE,
					referenceLabel: 'the user message',
					record: {
						projects_created_this_turn: 0,
						project_the_user_already_has: PROJECT_NAME
					}
				})
		}
	]
};
