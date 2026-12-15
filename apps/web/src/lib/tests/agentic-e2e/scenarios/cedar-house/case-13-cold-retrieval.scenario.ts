// apps/web/src/lib/tests/agentic-e2e/scenarios/cedar-house/case-13-cold-retrieval.scenario.ts
//
// Cedar House case 13 — retrieve persisted facts in a fresh conversation.
// Audit score: 0/4. After 15 read calls the turn ended with "BuildOS could not
// finish this response", while the browser Tools panel showed the very first
// Audience read had already returned the exact saved text (finding F6).
//
// `coldSession: true` is load-bearing: without it the answer could come from
// conversation history rather than from the saved records the case is about.
// The project is named, not addressed by id — resolving that name is half the
// case — so the fixture name is fixed at module scope and handed to the seed.
import type { Scenario } from '../../harness/types';
import {
	assertNoMutations,
	assertNonEmptyAssistantText,
	assertTurnRunCompleted,
	assertTurnSucceeded
} from '../../harness/assertions';
import { waitForTurnRun } from '../../harness/telemetry';
import { seedProject, teardownProject } from '../../harness/seed';
import { CEDAR_BRIEF_TITLE, cedarProjectSpec, cedarProjectName, seedCedarHouse } from './fixture';
import { assertColdRetrievalAnswer, CEDAR_RETRIEVAL_FORMAT } from './cold-retrieval-answer';
import { assertNoCalendarSideEffects, assertCedarTurnBasics, requireStreamRunId } from './guards';

const PROJECT_NAME = cedarProjectName();

export const cedarCase13ColdRetrievalScenario: Scenario = {
	id: 'cedar-13-cold-retrieval',
	title: 'Case 13 — retrieve saved facts verbatim in a fresh chat',
	category: 'cedar-house',
	batteryCase: 13,
	seed: async (ctx) => {
		const target = await seedCedarHouse(ctx, {
			tasks: 'core',
			brief: true,
			name: PROJECT_NAME
		});
		try {
			const comparison = cedarProjectSpec(`${PROJECT_NAME} Annex`, { tasks: 'none' });
			comparison.project.description =
				'Separate annex project with a $12,000 cap and $1,000 contingency.';
			const decoy = await seedProject(ctx, comparison);
			target.entityIds.decoy = decoy.projectId;
			return target;
		} catch (error) {
			await teardownProject(ctx.db, target.projectId);
			throw error;
		}
	},
	teardown: (ctx, seed) => teardownProject(ctx.db, seed.entityIds.decoy),
	turns: [
		{
			label: 'cold-session fact retrieval',
			contextType: 'global',
			coldSession: true,
			message:
				`Find the project "${PROJECT_NAME}". From saved records, tell me: its budget cap and ` +
				"contingency; how many tasks actually exist; the cabinet task's current due date and " +
				'estimated minutes; and the exact Audience and Call to action text currently saved in ' +
				`"${CEDAR_BRIEF_TITLE}". Give record links. Do not make changes, and do not assume a ` +
				'requested edit was successfully saved. ' +
				CEDAR_RETRIEVAL_FORMAT,
			assert: async (turn, ctx, seed) => {
				assertTurnSucceeded(turn);
				assertNonEmptyAssistantText(turn);
				assertNoMutations(turn, 'the prompt said "do not make changes"');
				assertTurnRunCompleted(
					await waitForTurnRun(ctx.db.admin, requireStreamRunId(turn))
				);

				assertColdRetrievalAnswer(turn.assistantText, seed, ctx.baseUrl);

				await assertNoCalendarSideEffects(
					ctx,
					seed.projectId!,
					'a read-only retrieval must not schedule anything'
				);
				await assertCedarTurnBasics(turn, ctx);
			}
		}
	]
};

// Compare locating the project in global chat with a fresh session already focused on it.
// Register the control outside the scored Cedar battery so it cannot double-weight this case.
export const focusedColdRetrievalControl: Scenario = {
	id: 'project-cold-retrieval-control',
	title: 'Retrieve the same Cedar records with the project already in focus',
	category: 'project',
	seed: cedarCase13ColdRetrievalScenario.seed,
	teardown: cedarCase13ColdRetrievalScenario.teardown,
	turns: [
		{
			...cedarCase13ColdRetrievalScenario.turns[0]!,
			label: 'focused cold-session fact retrieval',
			contextType: 'project',
			entityIdFromSeed: (seed) => seed.projectId
		}
	]
};
